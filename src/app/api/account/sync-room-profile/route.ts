import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { supabase as anonSupabase } from "@/lib/supabase";
import {
  invalidateJunctionsCache,
  invalidatePlatformProfileCache,
} from "@/lib/junctions-store";
import { updateLiveKitParticipantMetadata } from "@/lib/livekit-server";

export const dynamic = "force-dynamic";

function getAdminOrAnonClient() {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  if (serviceKey && url) {
    return createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }
  return anonSupabase;
}

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get("authorization");
    const token = authHeader?.replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const client = getAdminOrAnonClient();
    const {
      data: { user: authUser },
      error: authErr,
    } = await client.auth.getUser(token);

    if (authErr || !authUser) {
      return NextResponse.json({ error: "Invalid session" }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const requestedJunctionId =
      typeof body?.junctionId === "string" ? body.junctionId.trim() : null;

    // Always read authoritative profile fields from DB
    const { data: profile } = await client
      .from("profiles")
      .select("id, username, display_name, avatar, card_bg_color, social_links")
      .eq("id", authUser.id)
      .maybeSingle();

    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 });
    }

    const resolvedDisplayName =
      profile.display_name || profile.social_links?.display_name || profile.username;
    const resolvedAvatar = profile.avatar || "zap";
    const resolvedCardBg =
      (profile.card_bg_color && profile.card_bg_color !== "#465B73"
        ? profile.card_bg_color
        : profile.social_links?.card_bg_color || profile.card_bg_color) || "#465B73";

    invalidatePlatformProfileCache([profile.id, profile.username]);
    invalidateJunctionsCache();

    // Locate active junction memberships for this user
    const { data: activeRows } = await client
      .from("junction_participants")
      .select("id, junction_id, identity, color")
      .or(`id.eq.${profile.id},identity.ilike.${profile.username}`);

    const affectedJunctionIds = new Set<string>();
    if (requestedJunctionId) affectedJunctionIds.add(requestedJunctionId);

    for (const row of activeRows || []) {
      if (row.junction_id) affectedJunctionIds.add(row.junction_id);

      // Keep junction_participants row in sync (preserves color accent if encoded)
      const baseColor =
        typeof row.color === "string" && row.color.includes("|")
          ? row.color.split("|")[0]
          : row.color || "#6366F1";

      await client
        .from("junction_participants")
        .update({
          avatar: resolvedAvatar,
          name: resolvedDisplayName,
          card_bg_color: resolvedCardBg,
          color: `${baseColor}|${resolvedCardBg}`,
          identity: profile.username,
        })
        .eq("id", row.id);
    }

    // Update LiveKit metadata & broadcast instant room update to all peers
    await Promise.all(
      Array.from(affectedJunctionIds).map(async (jId) => {
        await updateLiveKitParticipantMetadata(jId, profile.username, {
          avatar: resolvedAvatar,
          name: resolvedDisplayName,
          displayName: resolvedDisplayName,
          cardBgColor: resolvedCardBg,
          username: profile.username,
        });

        try {
          const ch = client.channel(`room_realtime_${jId}`);
          await ch.send({
            type: "broadcast",
            event: "room_updated",
            payload: {
              type: "participant_profile_updated",
              payload: {
                id: profile.id,
                identity: profile.username,
                username: profile.username,
                name: resolvedDisplayName,
                displayName: resolvedDisplayName,
                avatar: resolvedAvatar,
                cardBgColor: resolvedCardBg,
              },
            },
          });
        } catch {}
      })
    );

    return NextResponse.json({
      success: true,
      syncedJunctions: Array.from(affectedJunctionIds),
    });
  } catch (err: any) {
    console.error("POST /api/account/sync-room-profile error:", err);
    return NextResponse.json(
      { error: "Failed to sync room profile." },
      { status: 500 }
    );
  }
}
