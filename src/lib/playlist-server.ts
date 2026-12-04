import { NextRequest } from "next/server";
import { supabase } from "@/lib/supabase";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { UserPlaylist, UserPlaylistTrack } from "@/lib/music-types";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;

export function isValidUuid(value?: string | null): value is string {
  return Boolean(value && UUID_REGEX.test(value.trim()));
}

export function isValidVideoId(value?: string | null): value is string {
  return Boolean(value && SAFE_VIDEO_ID_REGEX.test(value.trim()));
}

export function sanitizeSafeHttpsUrl(rawUrl: unknown, fallbackUrl: string): string {
  if (typeof rawUrl !== "string") return fallbackUrl;
  const trimmed = rawUrl.trim().slice(0, 500);
  if (!trimmed) return fallbackUrl;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    // Ignore malformed URLs and use fallback
  }
  return fallbackUrl;
}

export async function getAuthenticatedRegisteredUserId(request: NextRequest): Promise<string | null> {
  const authHeader = request.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  try {
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser(token);
    if (error || !user) return null;

    // Confirm user has a registered profile row (excludes ephemeral guests)
    const { data: profile, error: profileErr } = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("id", user.id)
      .maybeSingle();

    if (profileErr || !profile) return null;
    return user.id;
  } catch {
    return null;
  }
}

export async function isBlockedBetweenUsers(userA: string, userB: string): Promise<boolean> {
  if (!isValidUuid(userA) || !isValidUuid(userB) || userA === userB) return false;
  const { data } = await supabaseAdmin
    .from("connections")
    .select("id")
    .eq("status", "blocked")
    .or(
      `and(requester_id.eq.${userA},receiver_id.eq.${userB}),and(requester_id.eq.${userB},receiver_id.eq.${userA})`
    )
    .limit(1);

  return Boolean(data && data.length > 0);
}

export function mapTrackRow(row: any): UserPlaylistTrack {
  const safeId = isValidVideoId(row.video_id) ? row.video_id.trim() : "invalid";
  const fallbackUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(safeId)}`;
  const fallbackThumb = `https://img.youtube.com/vi/${encodeURIComponent(safeId)}/hqdefault.jpg`;

  return {
    trackId: row.id,
    playlistId: row.playlist_id,
    id: safeId,
    source: row.source === "radio" || row.source === "custom" ? row.source : "youtube",
    url: sanitizeSafeHttpsUrl(row.url, fallbackUrl),
    title: row.title,
    artist: row.artist || "",
    thumbnail: sanitizeSafeHttpsUrl(row.thumbnail, fallbackThumb),
    duration: typeof row.duration === "number" ? row.duration : 0,
    durationFormatted: row.duration_formatted || undefined,
    isLive: Boolean(row.is_live),
    position: typeof row.position === "number" ? row.position : 0,
    addedAt: row.added_at,
  };
}

export function mapPlaylistRow(row: any, trackRows: any[]): UserPlaylist {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    description: row.description || "",
    isPublic: row.is_public !== false,
    lastPlayedAt: row.last_played_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    tracks: trackRows.map(mapTrackRow),
  };
}

export async function fetchUserPlaylistsWithTracks(
  userId: string,
  includePrivate: boolean
): Promise<UserPlaylist[]> {
  let query = supabaseAdmin
    .from("user_playlists")
    .select("*")
    .eq("user_id", userId)
    .order("last_played_at", { ascending: false, nullsFirst: false })
    .order("updated_at", { ascending: false });

  if (!includePrivate) {
    query = query.eq("is_public", true);
  }

  const { data: playlists, error } = await query;
  if (error) {
    throw error;
  }

  if (!playlists || playlists.length === 0) {
    return [];
  }

  const playlistIds = playlists.map((p) => p.id);
  const { data: tracks, error: tracksErr } = await supabaseAdmin
    .from("user_playlist_tracks")
    .select("*")
    .in("playlist_id", playlistIds)
    .order("position", { ascending: true })
    .order("added_at", { ascending: true });

  if (tracksErr) {
    throw tracksErr;
  }

  const tracksByPlaylist = new Map<string, any[]>();
  for (const t of tracks || []) {
    const existing = tracksByPlaylist.get(t.playlist_id) || [];
    existing.push(t);
    tracksByPlaylist.set(t.playlist_id, existing);
  }

  return playlists.map((pl) => mapPlaylistRow(pl, tracksByPlaylist.get(pl.id) || []));
}

export async function fetchSinglePlaylistWithTracks(playlistId: string): Promise<UserPlaylist | null> {
  const { data: playlist, error } = await supabaseAdmin
    .from("user_playlists")
    .select("*")
    .eq("id", playlistId)
    .maybeSingle();

  if (error || !playlist) return null;

  const { data: tracks, error: tracksErr } = await supabaseAdmin
    .from("user_playlist_tracks")
    .select("*")
    .eq("playlist_id", playlistId)
    .order("position", { ascending: true })
    .order("added_at", { ascending: true });

  if (tracksErr) throw tracksErr;

  return mapPlaylistRow(playlist, tracks || []);
}
