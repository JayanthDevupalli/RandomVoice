import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/rate-limit";
import { checkBanEvasion, recordDeviceSession } from "@/lib/ban-evasion";
import { supabaseAdmin } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    let body: any = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    const ip = getClientIp(request);
    const deviceHash =
      (typeof body.deviceHash === "string" && body.deviceHash.trim()) ||
      request.headers.get("x-device-id")?.trim() ||
      null;
    const deviceToken =
      (typeof body.deviceToken === "string" && body.deviceToken.trim()) ||
      request.headers.get("x-device-token")?.trim() ||
      null;
    const hwHash =
      (typeof body.hwHash === "string" && body.hwHash.trim()) ||
      request.headers.get("x-hw-hash")?.trim() ||
      null;

    let verifiedUserId: string | null = null;
    let isRegistered = Boolean(body.isRegistered);

    const authHeader = request.headers.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      if (token) {
        try {
          const { data: { user } } = await supabaseAdmin.auth.getUser(token);
          if (user?.id) {
            verifiedUserId = user.id;
            isRegistered = true;
          }
        } catch {}
      }
    }

    const userId = verifiedUserId || (isRegistered && typeof body.userId === "string" ? body.userId : null);
    const guestId = !isRegistered && typeof body.guestId === "string" ? body.guestId : null;
    const displayName = typeof body.displayName === "string" ? body.displayName.slice(0, 64) : null;
    const currentJunctionId =
      typeof body.currentJunctionId === "string" ? body.currentJunctionId.slice(0, 128) : null;
    const VALID_ACTIVITIES = new Set(["online", "in_room", "in_chat", "in_call", "browsing", "profile", "admin"]);
    const activity =
      typeof body.activity === "string" && VALID_ACTIVITIES.has(body.activity)
        ? body.activity
        : currentJunctionId
        ? "in_room"
        : "online";

    await recordDeviceSession({
      deviceHash,
      deviceToken,
      hwHash,
      ip,
      userId,
      guestId,
      displayName,
      userAgent: request.headers.get("user-agent"),
      currentJunctionId,
      activity,
    });

    const banCheck = await checkBanEvasion({
      deviceHash,
      ip,
      isRegistered,
    });

    return NextResponse.json({
      ok: true,
      blocked: banCheck.blocked,
      reason: banCheck.reason || null,
      matchedBy: banCheck.matchedBy || null,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || "Heartbeat error" }, { status: 500 });
  }
}
