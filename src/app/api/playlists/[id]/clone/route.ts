import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { MAX_PLAYLISTS_PER_USER } from "@/lib/music-types";
import {
  fetchSinglePlaylistWithTracks,
  getAuthenticatedRegisteredUserId,
  isBlockedBetweenUsers,
  isValidUuid,
} from "@/lib/playlist-server";

export const dynamic = "force-dynamic";

// POST /api/playlists/[id]/clone
export async function POST(
  request: NextRequest,
  context: { params: { id: string } }
) {
  try {
    const authedUserId = await getAuthenticatedRegisteredUserId(request);
    if (!authedUserId) {
      return NextResponse.json(
        { error: "Please sign in with a registered account to clone playlists." },
        { status: 401 }
      );
    }

    const sourceId = context.params?.id;
    if (!isValidUuid(sourceId)) {
      return NextResponse.json({ error: "Invalid playlist id" }, { status: 400 });
    }

    const rateLimit = checkRateLimit(`playlist_clone:${authedUserId}:${getClientIp(request)}`, 15, 60_000);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Too many clone requests. Please slow down." },
        { status: 429, headers: { "Retry-After": String(rateLimit.retryAfterSeconds) } }
      );
    }

    const source = await fetchSinglePlaylistWithTracks(sourceId);
    if (!source) {
      return NextResponse.json({ error: "Playlist not found" }, { status: 404 });
    }

    if (!source.isPublic && source.userId !== authedUserId) {
      return NextResponse.json({ error: "This playlist is private." }, { status: 403 });
    }

    if (source.userId !== authedUserId) {
      const blocked = await isBlockedBetweenUsers(authedUserId, source.userId);
      if (blocked) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    const { count } = await supabaseAdmin
      .from("user_playlists")
      .select("id", { count: "exact", head: true })
      .eq("user_id", authedUserId);

    if ((count || 0) >= MAX_PLAYLISTS_PER_USER) {
      return NextResponse.json(
        { error: `Playlist limit reached (${MAX_PLAYLISTS_PER_USER} max).` },
        { status: 400 }
      );
    }

    const clonedName =
      source.userId === authedUserId
        ? `${source.name} (Copy)`.slice(0, 60)
        : source.name.slice(0, 60);

    const { data: created, error: createErr } = await supabaseAdmin
      .from("user_playlists")
      .insert({
        user_id: authedUserId,
        name: clonedName,
        description: source.description,
        is_public: true,
      })
      .select("*")
      .single();

    if (createErr || !created) {
      throw createErr || new Error("Could not clone playlist");
    }

    if (source.tracks.length > 0) {
      const trackInserts = source.tracks.map((t, index) => ({
        playlist_id: created.id,
        video_id: t.id,
        source: t.source,
        url: t.url,
        title: t.title,
        artist: t.artist || "",
        thumbnail: t.thumbnail || `https://img.youtube.com/vi/${t.id}/hqdefault.jpg`,
        duration: t.duration || 0,
        duration_formatted: t.durationFormatted || "",
        is_live: Boolean(t.isLive),
        position: index,
      }));

      const { error: trackErr } = await supabaseAdmin
        .from("user_playlist_tracks")
        .insert(trackInserts);

      if (trackErr) throw trackErr;
    }

    const cloned = await fetchSinglePlaylistWithTracks(created.id);
    return NextResponse.json({ playlist: cloned }, { status: 201 });
  } catch (error: any) {
    console.error("POST /api/playlists/[id]/clone error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to clone playlist" },
      { status: 500 }
    );
  }
}
