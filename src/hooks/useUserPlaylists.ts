"use client";

import { useState, useCallback, useEffect } from "react";
import { supabase } from "@/lib/supabase";
import { MusicTrack, UserPlaylist } from "@/lib/music-types";

async function getAuthHeaders(): Promise<Record<string, string>> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (session?.access_token) {
    headers.Authorization = `Bearer ${session.access_token}`;
  }
  return headers;
}

interface UseUserPlaylistsOptions {
  /** If set, loads playlists for this profile user (public only unless owner). */
  targetUserId?: string | null;
  /** Whether current viewer is a registered user (enables mutating own playlists). */
  isRegistered?: boolean;
  /** Automatically fetch when mounted / targetUserId changes. */
  autoLoad?: boolean;
}

export function useUserPlaylists({
  targetUserId,
  isRegistered = false,
  autoLoad = true,
}: UseUserPlaylistsOptions = {}) {
  const [playlists, setPlaylists] = useState<UserPlaylist[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchPlaylists = useCallback(async () => {
    if (!targetUserId && !isRegistered) {
      setPlaylists([]);
      return [];
    }

    setIsLoading(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      const query = targetUserId ? `?userId=${encodeURIComponent(targetUserId)}` : "";
      const res = await fetch(`/api/playlists${query}`, {
        headers,
        cache: "no-store",
      });

      if (!res.ok) {
        if (res.status === 401) {
          setPlaylists([]);
          return [];
        }
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to load playlists");
      }

      const data = await res.json();
      const loaded: UserPlaylist[] = Array.isArray(data.playlists) ? data.playlists : [];
      setPlaylists(loaded);
      return loaded;
    } catch (err: any) {
      console.error("useUserPlaylists fetch error:", err);
      setError(err?.message || "Could not load playlists");
      return [];
    } finally {
      setIsLoading(false);
    }
  }, [targetUserId, isRegistered]);

  useEffect(() => {
    if (autoLoad) {
      fetchPlaylists();
    }
  }, [autoLoad, fetchPlaylists]);

  const createPlaylist = useCallback(
    async (input: {
      name: string;
      description?: string;
      isPublic?: boolean;
    }) => {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/playlists", {
        method: "POST",
        headers,
        body: JSON.stringify(input),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Could not create playlist");
      }
      const created: UserPlaylist = data.playlist;
      setPlaylists((prev) => [created, ...prev]);
      return created;
    },
    []
  );

  const updatePlaylist = useCallback(
    async (
      playlistId: string,
      updates: {
        name?: string;
        description?: string;
        isPublic?: boolean;
        markPlayed?: boolean;
        orderedTrackIds?: string[];
      }
    ) => {
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/playlists/${encodeURIComponent(playlistId)}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify(updates),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Could not update playlist");
      }
      const updated: UserPlaylist = data.playlist;
      setPlaylists((prev) => prev.map((p) => (p.id === playlistId ? updated : p)));
      return updated;
    },
    []
  );

  const deletePlaylist = useCallback(async (playlistId: string) => {
    const headers = await getAuthHeaders();
    const res = await fetch(`/api/playlists/${encodeURIComponent(playlistId)}`, {
      method: "DELETE",
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || "Could not delete playlist");
    }
    setPlaylists((prev) => prev.filter((p) => p.id !== playlistId));
  }, []);

  const addTracksToPlaylist = useCallback(
    async (playlistId: string, tracks: MusicTrack[]) => {
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/playlists/${encodeURIComponent(playlistId)}/tracks`, {
        method: "POST",
        headers,
        body: JSON.stringify({ tracks }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Could not add track(s)");
      }
      const updated: UserPlaylist = data.playlist;
      setPlaylists((prev) => prev.map((p) => (p.id === playlistId ? updated : p)));
      return {
        playlist: updated,
        addedCount: Number(data.addedCount || 0),
        skippedDuplicates: Number(data.skippedDuplicates || 0),
      };
    },
    []
  );

  const removeTrackFromPlaylist = useCallback(
    async (playlistId: string, opts: { trackId?: string; videoId?: string }) => {
      const headers = await getAuthHeaders();
      const params = new URLSearchParams();
      if (opts.trackId) params.set("trackId", opts.trackId);
      if (opts.videoId) params.set("videoId", opts.videoId);

      const res = await fetch(
        `/api/playlists/${encodeURIComponent(playlistId)}/tracks?${params.toString()}`,
        {
          method: "DELETE",
          headers,
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Could not remove track");
      }
      const updated: UserPlaylist = data.playlist;
      setPlaylists((prev) => prev.map((p) => (p.id === playlistId ? updated : p)));
      return updated;
    },
    []
  );

  const clonePlaylist = useCallback(async (sourcePlaylistId: string) => {
    const headers = await getAuthHeaders();
    const res = await fetch(`/api/playlists/${encodeURIComponent(sourcePlaylistId)}/clone`, {
      method: "POST",
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || "Could not clone playlist");
    }
    return data.playlist as UserPlaylist;
  }, []);

  return {
    playlists,
    setPlaylists,
    isLoading,
    error,
    fetchPlaylists,
    createPlaylist,
    updatePlaylist,
    deletePlaylist,
    addTracksToPlaylist,
    removeTrackFromPlaylist,
    clonePlaylist,
  };
}
