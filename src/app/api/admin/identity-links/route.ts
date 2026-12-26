import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { supabase as anonSupabase } from "@/lib/supabase";
import { computeIdentityLinks } from "@/lib/identity-linking";

export const dynamic = "force-dynamic";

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

async function verifySuperAdminAuth(request: NextRequest): Promise<boolean> {
  const secretKey = request.headers.get("x-admin-key");
  const expectedSecret = process.env.ADMIN_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (secretKey && expectedSecret && secretKey === expectedSecret) {
    return true;
  }

  const token = getBearerToken(request);
  if (!token) return false;

  try {
    const adminClient = getAdminClient(token);
    const {
      data: { user: authUser },
      error,
    } = await adminClient.auth.getUser(token);
    if (error || !authUser) return false;

    const { data: profile } = await adminClient
      .from("profiles")
      .select("role, username, social_links")
      .eq("id", authUser.id)
      .maybeSingle();

    const dbRole = profile?.role || profile?.social_links?.role;
    return dbRole === "super_admin";
  } catch (e) {
    console.error("verifySuperAdminAuth error in admin/identity-links:", e);
    return false;
  }
}

const WINDOW_HOURS_MAP: Record<string, number> = {
  "24h": 24,
  "7d": 168,
  "30d": 720,
};

// GET: Retrieve ranked Guest <-> Registered account & Alt-Account links (Super Admin ONLY)
export async function GET(request: NextRequest) {
  try {
    const authorized = await verifySuperAdminAuth(request);
    if (!authorized) {
      return NextResponse.json(
        { error: "Unauthorized: Main Admin (super_admin) clearance required." },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const windowParam = (searchParams.get("window") || "7d").toLowerCase();
    const windowHours = WINDOW_HOURS_MAP[windowParam] || 168;

    const result = await computeIdentityLinks({ windowHours });

    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
    });
  } catch (err: any) {
    console.error("Admin identity-links GET error:", err);
    return NextResponse.json({ error: err?.message || "Failed to load identity links" }, { status: 500 });
  }
}
