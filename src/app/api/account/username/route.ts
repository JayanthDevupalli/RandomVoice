import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  invalidateJunctionsCache,
  invalidatePlatformProfileCache,
} from "@/lib/junctions-store";
import {
  MAX_USERNAME_CHANGES_PER_MONTH,
  USERNAME_CHANGE_WINDOW_DAYS,
  validateUsernameFormat,
} from "@/lib/username-utils";

export const dynamic = "force-dynamic";

function getServiceAdminClient() {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  if (!serviceKey || !url) return null;
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function authenticateCaller(request: NextRequest, adminClient: any) {
  const authHeader = request.headers.get("authorization");
  const token = authHeader?.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const {
    data: { user },
    error,
  } = await adminClient.auth.getUser(token);
  if (error || !user) return null;
  return user;
}

async function getQuotaStats(adminClient: any, userId: string) {
  const windowStartIso = new Date(
    Date.now() - USERNAME_CHANGE_WINDOW_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();

  const { data, error } = await adminClient
    .from("username_changes")
    .select("changed_at")
    .eq("user_id", userId)
    .gte("changed_at", windowStartIso)
    .order("changed_at", { ascending: true });

  if (error) {
    // Migration may not be applied yet in local/dev environments
    if (error.message?.includes("username_changes") || error.code === "42P01") {
      return {
        migrationPending: true,
        changesUsed: 0,
        remaining: MAX_USERNAME_CHANGES_PER_MONTH,
        nextAvailableAt: null as string | null,
      };
    }
    throw error;
  }

  const rows = data || [];
  const changesUsed = rows.length;
  const remaining = Math.max(0, MAX_USERNAME_CHANGES_PER_MONTH - changesUsed);
  let nextAvailableAt: string | null = null;
  if (remaining === 0 && rows[0]?.changed_at) {
    const oldestMs = Date.parse(rows[0].changed_at);
    if (Number.isFinite(oldestMs)) {
      nextAvailableAt = new Date(
        oldestMs + USERNAME_CHANGE_WINDOW_DAYS * 24 * 60 * 60 * 1000
      ).toISOString();
    }
  }

  return {
    migrationPending: false,
    changesUsed,
    remaining,
    nextAvailableAt,
  };
}

export async function GET(request: NextRequest) {
  try {
    const adminClient = getServiceAdminClient();
    if (!adminClient) {
      return NextResponse.json(
        { error: "Server configuration unavailable." },
        { status: 500 }
      );
    }

    const authUser = await authenticateCaller(request, adminClient);
    if (!authUser) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const checkCandidate = searchParams.get("check");

    const { data: profile } = await adminClient
      .from("profiles")
      .select("id, username")
      .eq("id", authUser.id)
      .maybeSingle();

    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }

    // Optional live availability check
    if (checkCandidate !== null) {
      const checkLimit = checkRateLimit(`username_check:${authUser.id}`, 40, 60_000);
      if (!checkLimit.allowed) {
        return NextResponse.json(
          { available: false, reason: "Too many checks. Please wait a moment." },
          { status: 429 }
        );
      }

      const validation = validateUsernameFormat(checkCandidate);
      if (!validation.valid) {
        return NextResponse.json({
          available: false,
          reason: validation.error,
        });
      }

      if (validation.clean === profile.username) {
        return NextResponse.json({
          available: false,
          reason: "That is already your current username.",
        });
      }

      if (validation.clean.toLowerCase() === profile.username.toLowerCase()) {
        return NextResponse.json({ available: true });
      }

      const { data: existing } = await adminClient
        .from("profiles")
        .select("id")
        .ilike("username", validation.clean)
        .neq("id", authUser.id)
        .limit(1)
        .maybeSingle();

      return NextResponse.json({
        available: !existing,
        reason: existing ? "This username is already taken." : undefined,
      });
    }

    const stats = await getQuotaStats(adminClient, authUser.id);
    return NextResponse.json({
      currentUsername: profile.username,
      maxChanges: MAX_USERNAME_CHANGES_PER_MONTH,
      windowDays: USERNAME_CHANGE_WINDOW_DAYS,
      ...stats,
    });
  } catch (err: any) {
    console.error("GET /api/account/username error:", err);
    return NextResponse.json(
      { error: "Could not load username settings." },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const adminClient = getServiceAdminClient();
    if (!adminClient) {
      return NextResponse.json(
        { error: "Username editing is temporarily unavailable." },
        { status: 500 }
      );
    }

    const authUser = await authenticateCaller(request, adminClient);
    if (!authUser) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const ip = getClientIp(request);
    const rate = checkRateLimit(`username_patch:${authUser.id}:${ip}`, 10, 5 * 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many username update attempts. Please try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } }
      );
    }

    const body = await request.json().catch(() => ({}));
    const rawNewUsername = typeof body?.newUsername === "string" ? body.newUsername : "";
    const validation = validateUsernameFormat(rawNewUsername);

    if (!validation.valid) {
      return NextResponse.json(
        { error: validation.error || "Invalid username." },
        { status: 400 }
      );
    }

    const newUsername = validation.clean;

    const { data: profile, error: profileErr } = await adminClient
      .from("profiles")
      .select("*")
      .eq("id", authUser.id)
      .maybeSingle();

    if (profileErr) {
      console.error("PATCH /api/account/username profile lookup error:", profileErr);
      return NextResponse.json({ error: "Could not load profile." }, { status: 500 });
    }

    if (!profile) {
      return NextResponse.json({ error: "Profile not found." }, { status: 404 });
    }

    const userRole = profile.role || profile.social_links?.role || "user";
    const isBanned =
      userRole !== "super_admin" &&
      Boolean(profile.is_banned ?? profile.social_links?.is_banned);
    if (isBanned) {
      return NextResponse.json(
        { error: "Suspended accounts cannot change usernames." },
        { status: 403 }
      );
    }

    const oldUsername = profile.username;
    if (newUsername === oldUsername) {
      return NextResponse.json(
        { error: "That is already your current username." },
        { status: 400 }
      );
    }

    // Pre-check quota before modifying Auth user
    const quota = await getQuotaStats(adminClient, authUser.id);
    if (quota.migrationPending) {
      return NextResponse.json(
        { error: "Username change migration is pending on the database." },
        { status: 503 }
      );
    }

    if (quota.remaining <= 0) {
      return NextResponse.json(
        {
          error: `Monthly limit reached (${MAX_USERNAME_CHANGES_PER_MONTH}/${MAX_USERNAME_CHANGES_PER_MONTH} changes used).`,
          remaining: 0,
          nextAvailableAt: quota.nextAvailableAt,
        },
        { status: 429 }
      );
    }

    // Pre-check case-insensitive uniqueness
    if (newUsername.toLowerCase() !== oldUsername.toLowerCase()) {
      const { data: collision } = await adminClient
        .from("profiles")
        .select("id")
        .ilike("username", newUsername)
        .neq("id", authUser.id)
        .limit(1)
        .maybeSingle();

      if (collision) {
        return NextResponse.json(
          { error: "This username is already taken." },
          { status: 409 }
        );
      }
    }

    // Phase 1: Sync Supabase Auth email & metadata so login/recovery continue working
    const oldEmail = authUser.email || `${oldUsername.toLowerCase()}@users.yapclub.com`;
    const newEmail = `${newUsername.toLowerCase()}@users.yapclub.com`;
    const emailChanged = oldEmail.toLowerCase() !== newEmail.toLowerCase();

    const { error: authUpdateErr } = await adminClient.auth.admin.updateUserById(
      authUser.id,
      {
        ...(emailChanged ? { email: newEmail, email_confirm: true } : {}),
        user_metadata: {
          ...(authUser.user_metadata || {}),
          username: newUsername,
        },
      }
    );

    if (authUpdateErr) {
      const msg = authUpdateErr.message?.toLowerCase() || "";
      if (msg.includes("already") || msg.includes("exists") || msg.includes("duplicate")) {
        return NextResponse.json(
          { error: "This username is already registered." },
          { status: 409 }
        );
      }
      console.error("Auth email update failed during username change:", authUpdateErr);
      return NextResponse.json(
        { error: "Could not update login credentials. Please try again." },
        { status: 500 }
      );
    }

    // Phase 2: Atomic DB commit with row lock & cascades
    const { data: rpcResult, error: rpcErr } = await adminClient.rpc(
      "commit_username_change",
      {
        p_user_id: authUser.id,
        p_new_username: newUsername,
        p_window_days: USERNAME_CHANGE_WINDOW_DAYS,
        p_max_changes: MAX_USERNAME_CHANGES_PER_MONTH,
      }
    );

    if (rpcErr || !rpcResult?.ok) {
      // Roll back Auth user email/metadata so Auth and profiles never diverge
      try {
        await adminClient.auth.admin.updateUserById(authUser.id, {
          ...(emailChanged ? { email: oldEmail, email_confirm: true } : {}),
          user_metadata: {
            ...(authUser.user_metadata || {}),
            username: oldUsername,
          },
        });
      } catch (rollbackErr) {
        console.error("CRITICAL: Failed to roll back Auth email after RPC error:", rollbackErr);
      }

      const code = rpcResult?.error;
      if (code === "QUOTA_EXCEEDED") {
        return NextResponse.json(
          {
            error: `Monthly limit reached (${MAX_USERNAME_CHANGES_PER_MONTH}/${MAX_USERNAME_CHANGES_PER_MONTH} changes used).`,
            remaining: 0,
            nextAvailableAt: rpcResult?.next_available_at || null,
          },
          { status: 429 }
        );
      }
      if (code === "USERNAME_TAKEN") {
        return NextResponse.json(
          { error: "This username is already taken." },
          { status: 409 }
        );
      }
      if (code === "ACCOUNT_SUSPENDED") {
        return NextResponse.json(
          { error: "Suspended accounts cannot change usernames." },
          { status: 403 }
        );
      }
      if (code === "UNCHANGED_USERNAME") {
        return NextResponse.json(
          { error: "That is already your current username." },
          { status: 400 }
        );
      }

      console.error("commit_username_change RPC failed:", rpcErr || rpcResult);
      return NextResponse.json(
        { error: "Could not save new username. Please try again." },
        { status: 500 }
      );
    }

    // Invalidate server caches so active rooms & lobby see the new username immediately
    invalidatePlatformProfileCache([authUser.id, oldUsername, newUsername]);
    invalidateJunctionsCache();

    // Broadcast profile update across connected tabs/rooms
    try {
      const ch = adminClient.channel("user_updates_broadcast");
      await ch.send({
        type: "broadcast",
        event: "profile_updated",
        payload: {
          targetUserId: authUser.id,
          targetUsername: oldUsername,
          newUsername,
        },
      });
    } catch {}

    return NextResponse.json({
      success: true,
      oldUsername,
      newUsername,
      changesUsed: rpcResult.changes_used,
      remaining: rpcResult.remaining,
      maxChanges: MAX_USERNAME_CHANGES_PER_MONTH,
    });
  } catch (err: any) {
    console.error("PATCH /api/account/username error:", err);
    return NextResponse.json(
      { error: "Unexpected error while updating username." },
      { status: 500 }
    );
  }
}
