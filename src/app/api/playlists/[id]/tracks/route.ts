import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { MAX_TRACKS_PER_PLAYLIST, MusicTrack, extractYouTubeId } from "@/lib/music-types";
import {
  fetchSinglePlaylistWithTracks,
  getAuthenticatedRegisteredUserId,
  isValidUuid,
  isValidVideoId,
  sanitizeSafeHttpsUrl,
} from "@/lib/playlist-server";

export const dynamic = "force-dynamic";

function sanitizeTrackInput(raw: any) {
  const rawId =
    (typeof raw?.id === "string" && raw.id.trim()) ||
    (typeof raw?.url === "string" && extractYouTubeId(raw.url)) ||
    "";

  if (!isValidVideoId(rawId)) return null;
  const videoId = rawId.trim();

  const fallbackUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  const fallbackThumb = `https://img.youtube.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;

  return {
    video_id: videoId,
    source: raw?.source === "radio" || raw?.source === "custom" ? raw.source : "youtube",
    url: sanitizeSafeHttpsUrl(raw?.url, fallbackUrl),
    title:
      typeof raw?.title === "string" && raw.title.trim()
        ? raw.title.trim().slice(0, 160)
        : `YouTube Track (${videoId.slice(0, 8)})`,
    artist: typeof raw?.artist === "string" ? raw.artist.trim().slice(0, 100) : "",
    thumbnail: sanitizeSafeHttpsUrl(raw?.thumbnail, fallbackThumb),
    duration: typeof raw?.duration === "number" && Number.isFinite(raw.duration) ? Math.max(0, Math.round(raw.duration)) : 0,
    duration_formatted:
      typeof raw?.durationFormatted === "string" ? raw.durationFormatted.trim().slice(0, 20) : "",
    is_live: Boolean(raw?.isLive),
  };
}

// POST /api/playlists/[id]/tracks
// Body: { track: MusicTrack } OR { tracks: MusicTrack[] }
export async function POST(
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

    const rateLimit = checkRateLimit(`playlist_tracks_add:${authedUserId}:${getClientIp(request)}`, 40, 60_000);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Too many track updates. Please slow down." },
        { status: 429, headers: { "Retry-After": String(rateLimit.retryAfterSeconds) } }
      );
    }

    const { data: playlistRow, error: plErr } = await supabaseAdmin
      .from("user_playlists")
      .select("id, user_id")
      .eq("id", playlistId)
      .maybeSingle();

    if (plErr || !playlistRow) {
      return NextResponse.json({ error: "Playlist not found" }, { status: 404 });
    }

    if (playlistRow.user_id !== authedUserId) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await request.json();
    const rawTracks: MusicTrack[] = Array.isArray(body?.tracks)
      ? body.tracks
      : body?.track
        ? [body.track]
        : [];

    const sanitized = rawTracks
      .map(sanitizeTrackInput)
      .filter((t): t is NonNullable<ReturnType<typeof sanitizeTrackInput>> => Boolean(t));

    if (sanitized.length === 0) {
      return NextResponse.json({ error: "No valid tracks provided." }, { status: 400 });
    }

    const { data: existingTracks, error: existingErr } = await supabaseAdmin
      .from("user_playlist_tracks")
      .select("video_id, position")
      .eq("playlist_id", playlistId)
      .order("position", { ascending: true });

    if (existingErr) throw existingErr;

    const existingVideoIds = new Set((existingTracks || []).map((t) => t.video_id));
    let nextPosition =
      existingTracks && existingTracks.length > 0
        ? Math.max(...existingTracks.map((t) => t.position || 0)) + 1
        : 0;

    const availableSlots = Math.max(0, MAX_TRACKS_PER_PLAYLIST - (existingTracks?.length || 0));
    const toInsert: any[] = [];
    let skippedDuplicates = 0;

    for (const item of sanitized) {
      if (existingVideoIds.has(item.video_id)) {
        skippedDuplicates += 1;
        continue;
      }
      if (toInsert.length >= availableSlots) {
        break;
      }
      existingVideoIds.add(item.video_id);
      toInsert.push({
        ...item,
        playlist_id: playlistId,
        position: nextPosition++,
      });
    }

    if (toInsert.length === 0 && availableSlots === 0) {
      return NextResponse.json(
        { error: `Playlist is full (${MAX_TRACKS_PER_PLAYLIST} tracks max).` },
        { status: 400 }
      );
    }

    if (toInsert.length > 0) {
      const { error: insertErr } = await supabaseAdmin
        .from("user_playlist_tracks")
        .insert(toInsert);

      if (insertErr) throw insertErr;
    }

    const playlist = await fetchSinglePlaylistWithTracks(playlistId);
    return NextResponse.json({
      playlist,
      addedCount: toInsert.length,
      skippedDuplicates,
    });
  } catch (error: any) {
    console.error("POST /api/playlists/[id]/tracks error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to add tracks to playlist" },
      { status: 500 }
    );
  }
}

// DELETE /api/playlists/[id]/tracks?trackId=... OR ?videoId=...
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
    const { searchParams } = new URL(request.url);
    const trackId = searchParams.get("trackId");
    const videoId = searchParams.get("videoId");

    if (!isValidUuid(playlistId) || (!trackId && !videoId)) {
      return NextResponse.json({ error: "Invalid playlist or track identifier" }, { status: 400 });
    }
    if (trackId && !isValidUuid(trackId)) {
      return NextResponse.json({ error: "Invalid trackId" }, { status: 400 });
    }

    const { data: playlistRow } = await supabaseAdmin
      .from("user_playlists")
      .select("id, user_id")
      .eq("id", playlistId)
      .maybeSingle();

    if (!playlistRow) {
      return NextResponse.json({ error: "Playlist not found" }, { status: 404 });
    }

    if (playlistRow.user_id !== authedUserId) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    let delQuery = supabaseAdmin
      .from("user_playlist_tracks")
      .delete()
      .eq("playlist_id", playlistId);

    if (trackId) {
      delQuery = delQuery.eq("id", trackId);
    } else if (videoId) {
      delQuery = delQuery.eq("video_id", videoId);
    }

    const { error: delErr } = await delQuery;
    if (delErr) throw delErr;

    const playlist = await fetchSinglePlaylistWithTracks(playlistId);
    return NextResponse.json({ playlist });
  } catch (error: any) {
    console.error("DELETE /api/playlists/[id]/tracks error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to remove track" },
      { status: 500 }
    );
  }
}
