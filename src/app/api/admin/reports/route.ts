import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { supabase as anonSupabase } from "@/lib/supabase";
import { getGlobalReports, updateGlobalReportStatus, deleteGlobalReport } from "@/lib/junctions-store";
import { UserReportRecord, UserRole } from "@/lib/types";

export const dynamic = "force-dynamic";

type ReportStatus = "pending" | "resolved" | "dismissed";

interface ReportStatusOverride {
  status: ReportStatus;
  updatedAt: number;
}

function getBearerToken(request: NextRequest): string | undefined {
  const authHeader = request.headers.get("authorization");
  return (
    authHeader?.replace(/^Bearer\s+/i, "") ||
    request.nextUrl.searchParams.get("token") ||
    request.headers.get("x-supabase-token") ||
    undefined
  );
}

function getAdminClient(authToken?: string) {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  if (serviceKey && url) {
    return createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  if (authToken && url && anonKey) {
    return createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${authToken}` } },
    });
  }
  return anonSupabase;
}

/**
 * Deterministic report ID so entries lacking an explicit `id` field never get a
 * random Date.now() ID on every GET (which previously made PATCH/DELETE miss them).
 */
function getStableReportId(r: any, fallbackUsername?: string): string {
  if (r?.id && typeof r.id === "string" && r.id.trim()) {
    return r.id.trim();
  }
  const rawTs =
    typeof r?.timestamp === "number"
      ? r.timestamp
      : r?.createdAt
      ? new Date(r.createdAt).getTime() || 0
      : 0;
  const target = (r?.targetIdentity || r?.targetUsername || fallbackUsername || "user")
    .toString()
    .trim()
    .toLowerCase();
  const reporter = (r?.reporterIdentity || r?.reporter || "anon")
    .toString()
    .trim()
    .toLowerCase();
  return `rep_${rawTs}_${target}_${reporter}`;
}

/**
 * Finds all canonical super_admin profile rows resiliently (handles environments
 * where either the native `role` column or `social_links.role` is used).
 */
async function findSuperAdminProfiles(
  adminClient: any
): Promise<Array<{ id: string; social_links: Record<string, any> }>> {
  const results = new Map<string, { id: string; social_links: Record<string, any> }>();

  const primary = await adminClient
    .from("profiles")
    .select("id, social_links")
    .or("role.eq.super_admin,username.ilike.jayanthadmin")
    .order("created_at", { ascending: true });

  if (!primary.error && Array.isArray(primary.data)) {
    for (const row of primary.data) {
      if (row?.id) {
        results.set(row.id, {
          id: row.id,
          social_links: row.social_links && typeof row.social_links === "object" ? row.social_links : {},
        });
      }
    }
  } else {
    const fallback = await adminClient
      .from("profiles")
      .select("id, social_links")
      .ilike("username", "jayanthadmin")
      .order("created_at", { ascending: true });

    if (!fallback.error && Array.isArray(fallback.data)) {
      for (const row of fallback.data) {
        if (row?.id) {
          results.set(row.id, {
            id: row.id,
            social_links: row.social_links && typeof row.social_links === "object" ? row.social_links : {},
          });
        }
      }
    }
  }

  return Array.from(results.values());
}

function getEffectiveUpdatedAt(r: Partial<UserReportRecord>): number {
  if (typeof r.updatedAt === "number" && r.updatedAt > 0) return r.updatedAt;
  return 0;
}

function mergeReportEntry(
  reportsMap: Map<string, UserReportRecord>,
  incoming: UserReportRecord
) {
  const existing = reportsMap.get(incoming.id);
  if (!existing) {
    reportsMap.set(incoming.id, incoming);
    return;
  }

  const existingUpdated = getEffectiveUpdatedAt(existing);
  const incomingUpdated = getEffectiveUpdatedAt(incoming);

  if (incomingUpdated > existingUpdated) {
    reportsMap.set(incoming.id, { ...existing, ...incoming });
  } else if (incomingUpdated === existingUpdated) {
    // Prefer non-pending reviewed status over stale pending when timestamps tie
    const existingReviewed = existing.status !== "pending";
    const incomingReviewed = incoming.status !== "pending";
    if (!existingReviewed && incomingReviewed) {
      reportsMap.set(incoming.id, { ...existing, ...incoming });
    }
  }
}

async function verifyAdminAuth(
  request: NextRequest,
  fallbackUser?: { username?: string; role?: string }
): Promise<{ authorized: boolean; role?: UserRole; username?: string }> {
  const secretKey = request.headers.get("x-admin-key");

  const expectedSecret = process.env.ADMIN_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (secretKey && expectedSecret && secretKey === expectedSecret) {
    return { authorized: true, role: "super_admin", username: "super_admin" };
  }

  const token = getBearerToken(request);
  const adminClient = getAdminClient(token);

  if (token) {
    try {
      const {
        data: { user: authUser },
        error,
      } = await adminClient.auth.getUser(token);
      if (!error && authUser) {
        const { data: profile } = await adminClient
          .from("profiles")
          .select("*")
          .eq("id", authUser.id)
          .maybeSingle();

        const username = profile?.username || authUser.user_metadata?.username || "";
        const dbRole = profile?.role || profile?.social_links?.role;
        if (dbRole === "super_admin" || dbRole === "admin" || dbRole === "manager") {
          return { authorized: true, role: dbRole as UserRole, username };
        }
      }
    } catch (e) {
      console.error("verifyAdminAuth error in admin/reports:", e);
    }
  }

  return { authorized: false };
}

// GET: Retrieve all persistent and live reports
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const requesterUsername = searchParams.get("requesterUsername");
    const requesterRole = searchParams.get("requesterRole");

    const auth = await verifyAdminAuth(request, {
      username: requesterUsername || undefined,
      role: requesterRole || undefined,
    });
    if (!auth.authorized) {
      return NextResponse.json({ error: "Unauthorized: Staff access required." }, { status: 403 });
    }

    const adminClient = getAdminClient(getBearerToken(request));
    const reportsMap = new Map<string, UserReportRecord>();

    // 1. Load active in-memory reports
    const inMemoryReports = getGlobalReports();
    for (const r of inMemoryReports) {
      if (r && r.id) {
        mergeReportEntry(reportsMap, r);
      }
    }

    // 2. Load platform reports, deleted IDs, and authoritative status overrides across Super Admin profiles
    const deletedReportIds = new Set<string>();
    const statusOverrides = new Map<string, ReportStatusOverride>();

    try {
      const adminProfiles = await findSuperAdminProfiles(adminClient);
      for (const adminProf of adminProfiles) {
        const links = adminProf.social_links || {};

        if (Array.isArray(links.deleted_report_ids)) {
          for (const id of links.deleted_report_ids) {
            if (typeof id === "string" && id.trim()) {
              deletedReportIds.add(id.trim());
            }
          }
        }

        if (links.report_status_overrides && typeof links.report_status_overrides === "object") {
          for (const [id, rawVal] of Object.entries(links.report_status_overrides)) {
            const val = rawVal as any;
            if (
              val &&
              typeof val === "object" &&
              ["pending", "resolved", "dismissed"].includes(val.status)
            ) {
              const updatedAt = typeof val.updatedAt === "number" ? val.updatedAt : 0;
              const prev = statusOverrides.get(id);
              if (!prev || updatedAt >= prev.updatedAt) {
                statusOverrides.set(id, { status: val.status, updatedAt });
              }
            }
          }
        }

        const platformReports = links.platform_reports;
        if (Array.isArray(platformReports)) {
          for (const r of platformReports) {
            if (!r) continue;
            const repId = getStableReportId(r);
            if (!deletedReportIds.has(repId)) {
              mergeReportEntry(reportsMap, {
                ...r,
                id: repId,
                status: (["pending", "resolved", "dismissed"].includes(r.status)
                  ? r.status
                  : "pending") as ReportStatus,
              });
            }
          }
        }
      }
    } catch (e) {
      console.error("Error fetching admin platform_reports:", e);
    }

    // 3. Scan user profiles for any reports stored directly in social_links.reports
    try {
      const { data: userProfiles } = await adminClient
        .from("profiles")
        .select("id, username, social_links")
        .not("social_links", "is", null)
        .limit(1000);

      if (userProfiles) {
        for (const u of userProfiles) {
          const links = u.social_links;
          if (links && Array.isArray(links.reports)) {
            for (const r of links.reports) {
              if (!r) continue;
              const repId = getStableReportId(r, u.username);
              if (deletedReportIds.has(repId)) continue;

              const ts =
                typeof r.timestamp === "number"
                  ? r.timestamp
                  : r.createdAt
                  ? new Date(r.createdAt).getTime() || Date.now()
                  : Date.now();

              mergeReportEntry(reportsMap, {
                id: repId,
                reporterIdentity: r.reporter || r.reporterIdentity || "Anonymous",
                reporterName: r.reporterName || r.reporter || "Anonymous",
                targetIdentity: r.targetIdentity || u.username,
                targetName: r.targetName || u.username,
                targetUsername: r.targetUsername || u.username,
                targetAvatar: r.targetAvatar || "user",
                targetIsGuest: Boolean(r.targetIsGuest),
                junctionId: r.junctionId || "",
                junctionName: r.junctionName || "Voice Room",
                category: r.category || "General",
                reason: r.reason || "Reported for community violation",
                timestamp: ts,
                createdAt: r.createdAt || new Date(ts).toISOString(),
                updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : undefined,
                status: (["pending", "resolved", "dismissed"].includes(r.status)
                  ? r.status
                  : "pending") as ReportStatus,
              });
            }
          }
        }
      }
    } catch (e) {
      console.error("Error fetching user reports from profiles:", e);
    }

    // 4. Remove deleted reports & apply authoritative status overrides so stale copies never revert
    const mergedReports: UserReportRecord[] = [];
    for (const [id, entry] of Array.from(reportsMap.entries())) {
      if (deletedReportIds.has(id)) continue;
      const override = statusOverrides.get(id);
      if (override && override.updatedAt >= getEffectiveUpdatedAt(entry)) {
        mergedReports.push({
          ...entry,
          status: override.status,
          updatedAt: override.updatedAt,
        });
      } else {
        mergedReports.push(entry);
      }
    }

    mergedReports.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

    return NextResponse.json(
      { reports: mergedReports },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  } catch (err: any) {
    console.error("Admin reports GET error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

// PATCH: Update report status (resolve, dismiss, or reopen report)
export async function PATCH(request: NextRequest) {
  try {
    const auth = await verifyAdminAuth(request);
    if (!auth.authorized) {
      return NextResponse.json({ error: "Unauthorized: Staff access required." }, { status: 403 });
    }

    const body = await request.json();
    const { reportId, status } = body as { reportId?: string; status?: ReportStatus };

    if (!reportId || !status || !["pending", "resolved", "dismissed"].includes(status)) {
      return NextResponse.json(
        { error: "Missing or invalid report update parameters." },
        { status: 400 }
      );
    }

    const updatedAt = Date.now();

    // 1. Update in-memory log immediately
    updateGlobalReportStatus(reportId, status, updatedAt);

    const adminClient = getAdminClient(getBearerToken(request));
    let persistedCount = 0;
    const errors: string[] = [];

    // 2. Update platform_reports AND record authoritative override on all Super Admin profiles
    try {
      const adminProfiles = await findSuperAdminProfiles(adminClient);
      for (const adminProf of adminProfiles) {
        const links = adminProf.social_links || {};
        const platformReports = Array.isArray(links.platform_reports) ? links.platform_reports : [];
        const updatedPlatformReports = platformReports.map((r: any) =>
          getStableReportId(r) === reportId ? { ...r, id: reportId, status, updatedAt } : r
        );

        const existingOverrides =
          links.report_status_overrides && typeof links.report_status_overrides === "object"
            ? links.report_status_overrides
            : {};

        // Cap overrides map to the 500 most recently updated entries
        const nextOverridesEntries = Object.entries({
          ...existingOverrides,
          [reportId]: { status, updatedAt },
        })
          .sort((a: any, b: any) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
          .slice(0, 500);
        const nextOverrides = Object.fromEntries(nextOverridesEntries);

        const { error: updateErr, data: updatedRows } = await adminClient
          .from("profiles")
          .update({
            social_links: {
              ...links,
              platform_reports: updatedPlatformReports,
              report_status_overrides: nextOverrides,
            },
          })
          .eq("id", adminProf.id)
          .select("id");

        if (updateErr) {
          console.error("Error updating platform_reports in admin profile:", updateErr);
          errors.push(updateErr.message);
        } else if (updatedRows && updatedRows.length > 0) {
          persistedCount += updatedRows.length;
        }
      }
    } catch (e: any) {
      console.error("Error updating platform_reports in admin profile:", e);
      errors.push(e?.message || "Failed to update admin report store");
    }

    // 3. ALSO update in any user profiles that store a copy of this report
    try {
      const { data: userProfiles, error: fetchUsersErr } = await adminClient
        .from("profiles")
        .select("id, username, social_links")
        .not("social_links", "is", null)
        .limit(1000);

      if (!fetchUsersErr && userProfiles) {
        for (const u of userProfiles) {
          const links = u.social_links;
          if (links && Array.isArray(links.reports)) {
            const hasMatch = links.reports.some(
              (r: any) => r && getStableReportId(r, u.username) === reportId
            );
            if (hasMatch) {
              const updatedReports = links.reports.map((r: any) =>
                r && getStableReportId(r, u.username) === reportId
                  ? { ...r, id: reportId, status, updatedAt }
                  : r
              );
              const { error: userUpdateErr, data: userUpdatedRows } = await adminClient
                .from("profiles")
                .update({
                  social_links: {
                    ...links,
                    reports: updatedReports,
                  },
                })
                .eq("id", u.id)
                .select("id");

              if (userUpdateErr) {
                console.error("Error updating report in user profile:", u.id, userUpdateErr);
                errors.push(userUpdateErr.message);
              } else if (userUpdatedRows && userUpdatedRows.length > 0) {
                persistedCount += userUpdatedRows.length;
              }
            }
          }
        }
      }
    } catch (e: any) {
      console.error("Error updating report in user profiles:", e);
      errors.push(e?.message || "Failed to update user report copy");
    }

    if (persistedCount === 0) {
      return NextResponse.json(
        {
          success: false,
          error:
            errors[0] ||
            "Could not persist report status update to the database. Please check server permissions.",
        },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        reportId,
        status,
        updatedAt,
        message: `Report status updated to ${status}.`,
      },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  } catch (err: any) {
    console.error("Admin reports PATCH error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

// DELETE: Remove a report entry permanently
export async function DELETE(request: NextRequest) {
  try {
    const auth = await verifyAdminAuth(request);
    if (!auth.authorized || (auth.role !== "super_admin" && auth.role !== "admin")) {
      return NextResponse.json(
        { error: "Unauthorized: Admin clearance required to delete reports." },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const reportId = searchParams.get("reportId");

    if (!reportId) {
      return NextResponse.json({ error: "Missing reportId parameter." }, { status: 400 });
    }

    // 1. Delete in-memory
    deleteGlobalReport(reportId);

    const adminClient = getAdminClient(getBearerToken(request));
    let persistedCount = 0;
    const errors: string[] = [];

    // 2. Remove from all Super Admin profiles and track in deleted_report_ids
    try {
      const adminProfiles = await findSuperAdminProfiles(adminClient);
      for (const adminProf of adminProfiles) {
        const links = adminProf.social_links || {};
        const platformReports = Array.isArray(links.platform_reports) ? links.platform_reports : [];
        const filtered = platformReports.filter((r: any) => r && getStableReportId(r) !== reportId);
        const existingDeleted = Array.isArray(links.deleted_report_ids)
          ? links.deleted_report_ids
          : [];
        const updatedDeleted = Array.from(new Set([...existingDeleted, reportId])).slice(-1000);

        const existingOverrides =
          links.report_status_overrides && typeof links.report_status_overrides === "object"
            ? { ...links.report_status_overrides }
            : {};
        delete existingOverrides[reportId];

        const { error: deleteErr, data: updatedRows } = await adminClient
          .from("profiles")
          .update({
            social_links: {
              ...links,
              platform_reports: filtered,
              deleted_report_ids: updatedDeleted,
              report_status_overrides: existingOverrides,
            },
          })
          .eq("id", adminProf.id)
          .select("id");

        if (deleteErr) {
          console.error("Error removing report from admin profile:", deleteErr);
          errors.push(deleteErr.message);
        } else if (updatedRows && updatedRows.length > 0) {
          persistedCount += updatedRows.length;
        }
      }
    } catch (e: any) {
      console.error("Error removing report from admin profile:", e);
      errors.push(e?.message || "Failed to delete report from admin profile");
    }

    // 3. Remove from any user profiles storing this report
    try {
      const { data: userProfiles } = await adminClient
        .from("profiles")
        .select("id, username, social_links")
        .not("social_links", "is", null)
        .limit(1000);

      if (userProfiles) {
        for (const u of userProfiles) {
          const links = u.social_links;
          if (links && Array.isArray(links.reports)) {
            const hasMatch = links.reports.some(
              (r: any) => r && getStableReportId(r, u.username) === reportId
            );
            if (hasMatch) {
              const filteredReports = links.reports.filter(
                (r: any) => r && getStableReportId(r, u.username) !== reportId
              );
              const { error: userDelErr, data: userUpdatedRows } = await adminClient
                .from("profiles")
                .update({
                  social_links: {
                    ...links,
                    reports: filteredReports,
                  },
                })
                .eq("id", u.id)
                .select("id");
              if (userDelErr) {
                errors.push(userDelErr.message);
              } else if (userUpdatedRows && userUpdatedRows.length > 0) {
                persistedCount += userUpdatedRows.length;
              }
            }
          }
        }
      }
    } catch (e: any) {
      console.error("Error removing report from user profiles:", e);
      errors.push(e?.message || "Failed to delete report copy from user profile");
    }

    if (persistedCount === 0) {
      return NextResponse.json(
        {
          success: false,
          error:
            errors[0] ||
            "Could not permanently delete report from the database. Please check server permissions.",
        },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { success: true, reportId, message: "Report deleted permanently." },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  } catch (err: any) {
    console.error("Admin reports DELETE error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
