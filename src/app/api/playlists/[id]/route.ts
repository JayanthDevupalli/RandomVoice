import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { MAX_TRACKS_PER_PLAYLIST } from "@/lib/music-types";
import {
  fetchSinglePlaylistWithTracks,
  getAuthenticatedRegisteredUserId,
  isValidUuid,
} from "@/lib/playlist-server";

export const dynamic = "force-dynamic";

// PATCH /api/playlists/[id]
export async function PATCH(
  request: NextRequest,
  context: { params: { id: string } }
) {
  try {
    const authedUserId = await getAuthenticatedRegisteredUserId(request);
    if (!authedUserId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const playlistId = context.params?.id;
    if (!isValidUuid(playlistId)) {
      return NextResponse.json({ error: "Invalid playlist id" }, { status: 400 });
    }

    const rateLimit = checkRateLimit(`playlist_patch:${authedUserId}:${getClientIp(request)}`, 40, 60_000);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Too many updates. Please slow down." },
        { status: 429, headers: { "Retry-After": String(rateLimit.retryAfterSeconds) } }
      );
    }

    const { data: existing, error: fetchErr } = await supabaseAdmin
      .from("user_playlists")
      .select("id, user_id")
      .eq("id", playlistId)
      .maybeSingle();

    if (fetchErr || !existing) {
      return NextResponse.json({ error: "Playlist not found" }, { status: 404 });
    }

    if (existing.user_id !== authedUserId) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await request.json();
    const updates: Record<string, unknown> = {};

    if (typeof body?.name === "string") {
      const cleanName = body.name.trim().slice(0, 60);
      if (!cleanName) {
        return NextResponse.json({ error: "Playlist name cannot be empty." }, { status: 400 });
      }
      updates.name = cleanName;
    }

    if (typeof body?.description === "string") {
      updates.description = body.description.trim().slice(0, 200);
    }

    if (typeof body?.isPublic === "boolean") {
      updates.is_public = body.isPublic;
    }

    if (body?.markPlayed === true) {
      updates.last_played_at = new Date().toISOString();
    }

    if (Object.keys(updates).length > 0) {
      const { error: updateErr } = await supabaseAdmin
        .from("user_playlists")
        .update(updates)
        .eq("id", playlistId)
        .eq("user_id", authedUserId);

      if (updateErr) throw updateErr;
    }

    // Optional track reordering: orderedTrackIds is an array of user_playlist_tracks.id
    if (Array.isArray(body?.orderedTrackIds) && body.orderedTrackIds.length > 0) {
      const ids: string[] = body.orderedTrackIds
        .filter((id: unknown): id is string => typeof id === "string" && isValidUuid(id))
        .slice(0, MAX_TRACKS_PER_PLAYLIST);
      await Promise.all(
        ids.map((trackId, index) =>
          supabaseAdmin
            .from("user_playlist_tracks")
            .update({ position: index })
            .eq("id", trackId)
            .eq("playlist_id", playlistId)
        )
      );
    }

    const playlist = await fetchSinglePlaylistWithTracks(playlistId);
    return NextResponse.json({ playlist });
  } catch (error: any) {
    console.error("PATCH /api/playlists/[id] error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to update playlist" },
      { status: 500 }
    );
  }
}

// DELETE /api/playlists/[id]
export async function DELETE(
  request: NextRequest,
  context: { params: { id: string } }
) {
  try {
    const authedUserId = await getAuthenticatedRegisteredUserId(request);
    if (!authedUserId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const playlistId = context.params?.id;
    if (!isValidUuid(playlistId)) {
      return NextResponse.json({ error: "Invalid playlist id" }, { status: 400 });
    }

    const rateLimit = checkRateLimit(`playlist_del:${authedUserId}:${getClientIp(request)}`, 20, 60_000);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please slow down." },
        { status: 429, headers: { "Retry-After": String(rateLimit.retryAfterSeconds) } }
      );
    }

    const { error: delErr } = await supabaseAdmin
      .from("user_playlists")
      .delete()
      .eq("id", playlistId)
      .eq("user_id", authedUserId);

    if (delErr) throw delErr;

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("DELETE /api/playlists/[id] error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to delete playlist" },
      { status: 500 }
    );
  }
}
