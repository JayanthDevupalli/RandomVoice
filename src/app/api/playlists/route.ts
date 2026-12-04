import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { MAX_PLAYLISTS_PER_USER } from "@/lib/music-types";
import {
  fetchUserPlaylistsWithTracks,
  getAuthenticatedRegisteredUserId,
  isBlockedBetweenUsers,
  isValidUuid,
  mapPlaylistRow,
} from "@/lib/playlist-server";

export const dynamic = "force-dynamic";

// GET /api/playlists?userId=<optional-uuid>
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const requestedUserId = searchParams.get("userId")?.trim() || null;
    const authedUserId = await getAuthenticatedRegisteredUserId(request);

    if (requestedUserId && !isValidUuid(requestedUserId)) {
      return NextResponse.json({ error: "Invalid userId" }, { status: 400 });
    }

    const targetUserId = requestedUserId || authedUserId;
    if (!targetUserId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (authedUserId && authedUserId !== targetUserId) {
      const blocked = await isBlockedBetweenUsers(authedUserId, targetUserId);
      if (blocked) {
        return NextResponse.json({ playlists: [] });
      }
    }

    const includePrivate = Boolean(authedUserId && authedUserId === targetUserId);
    const playlists = await fetchUserPlaylistsWithTracks(targetUserId, includePrivate);

    return NextResponse.json({ playlists });
  } catch (error: any) {
    console.error("GET /api/playlists error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to load playlists" },
      { status: 500 }
    );
  }
}

// POST /api/playlists
export async function POST(request: NextRequest) {
  try {
    const authedUserId = await getAuthenticatedRegisteredUserId(request);
    if (!authedUserId) {
      return NextResponse.json(
        { error: "Please sign in with a registered account to create playlists." },
        { status: 401 }
      );
    }

    const rateLimit = checkRateLimit(`playlist_create:${authedUserId}:${getClientIp(request)}`, 20, 60_000);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(rateLimit.retryAfterSeconds) } }
      );
    }

    const body = await request.json();
    const name = typeof body?.name === "string" ? body.name.trim().slice(0, 60) : "";
    const description = typeof body?.description === "string" ? body.description.trim().slice(0, 200) : "";
    const isPublic = typeof body?.isPublic === "boolean" ? body.isPublic : true;

    if (!name) {
      return NextResponse.json({ error: "Playlist name is required." }, { status: 400 });
    }

    const { count, error: countErr } = await supabaseAdmin
      .from("user_playlists")
      .select("id", { count: "exact", head: true })
      .eq("user_id", authedUserId);

    if (countErr) {
      throw countErr;
    }

    if ((count || 0) >= MAX_PLAYLISTS_PER_USER) {
      return NextResponse.json(
        { error: `Playlist limit reached (${MAX_PLAYLISTS_PER_USER} max per user).` },
        { status: 400 }
      );
    }

    const { data: created, error: insertErr } = await supabaseAdmin
      .from("user_playlists")
      .insert({
        user_id: authedUserId,
        name,
        description,
        is_public: isPublic,
      })
      .select("*")
      .single();

    if (insertErr || !created) {
      throw insertErr || new Error("Could not create playlist");
    }

    return NextResponse.json({ playlist: mapPlaylistRow(created, []) }, { status: 201 });
  } catch (error: any) {
    console.error("POST /api/playlists error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to create playlist" },
      { status: 500 }
    );
  }
}
