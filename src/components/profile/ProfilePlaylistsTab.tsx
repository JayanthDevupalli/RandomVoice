"use client";

import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronRight,
  CopyPlus,
  Disc3,
  Edit3,
  ExternalLink,
  Globe,
  Headphones,
  ListMusic,
  Loader2,
  Lock,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  MAX_PLAYLISTS_PER_USER,
  MAX_TRACKS_PER_PLAYLIST,
  MusicTrack,
  UserPlaylist,
  extractYouTubeId,
  extractYouTubePlaylistId,
} from "@/lib/music-types";
import { useUserPlaylists } from "@/hooks/useUserPlaylists";
import { PlaylistCoverCollage } from "@/components/voice/music/PlaylistCoverCollage";

interface ProfilePlaylistsTabProps {
  profileId: string;
  profileName: string;
  isOwner: boolean;
  isProfileRegistered: boolean;
  isViewerRegistered: boolean;
  onShowToast: (type: "success" | "error", message: string) => void;
}

const QUICK_SEARCH_TAGS = ["Chill Lofi", "Top Hits", "Synthwave", "Acoustic Pop", "Gaming OST"];

export function ProfilePlaylistsTab({
  profileId,
  profileName,
  isOwner,
  isProfileRegistered,
  isViewerRegistered,
  onShowToast,
}: ProfilePlaylistsTabProps) {
  const canEdit = isOwner && isProfileRegistered;

  const {
    playlists,
    isLoading,
    createPlaylist,
    updatePlaylist,
    deletePlaylist,
    addTracksToPlaylist,
    removeTrackFromPlaylist,
    clonePlaylist,
  } = useUserPlaylists({
    targetUserId: isProfileRegistered ? profileId : null,
    isRegistered: canEdit,
    autoLoad: isProfileRegistered,
  });

  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [playlistFilter, setPlaylistFilter] = useState("");
  const selectedPlaylist: UserPlaylist | null = useMemo(
    () => playlists.find((p) => p.id === selectedPlaylistId) || null,
    [playlists, selectedPlaylistId]
  );

  const filteredPlaylists = useMemo(() => {
    const q = playlistFilter.trim().toLowerCase();
    if (!q) return playlists;
    return playlists.filter(
      (pl) =>
        pl.name.toLowerCase().includes(q) ||
        pl.tracks.some((t) => t.title.toLowerCase().includes(q))
    );
  }, [playlists, playlistFilter]);

  // Detail view UX toggles
  const [isAddSongsOpen, setIsAddSongsOpen] = useState(false);
  const [isReorderMode, setIsReorderMode] = useState(false);
  const [isTogglingVisibility, setIsTogglingVisibility] = useState(false);

  // Create / Edit modal state
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingPlaylistId, setEditingPlaylistId] = useState<string | null>(null);
  const [formName, setFormName] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formPublic, setFormPublic] = useState(true);
  const [isSavingForm, setIsSavingForm] = useState(false);

  // Delete confirmation state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Song search / URL / playlist import state inside selected playlist
  const [songQuery, setSongQuery] = useState("");
  const [searchResults, setSearchResults] = useState<MusicTrack[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [isImportingUrl, setIsImportingUrl] = useState(false);
  const [addingVideoId, setAddingVideoId] = useState<string | null>(null);
  const [cloningId, setCloningId] = useState<string | null>(null);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, []);

  // Reset selection when switching profiles
  useEffect(() => {
    setSelectedPlaylistId(null);
    setPlaylistFilter("");
  }, [profileId]);

  // Reset search & modes when switching playlists
  useEffect(() => {
    setSongQuery("");
    setSearchResults([]);
    setHasSearched(false);
    setConfirmDeleteId(null);
    setIsReorderMode(false);
  }, [selectedPlaylistId]);

  // Auto-open Add Songs when an owner opens an empty playlist
  const selectedTrackCount = selectedPlaylist ? selectedPlaylist.tracks.length : null;
  useEffect(() => {
    if (canEdit && selectedPlaylistId && selectedTrackCount === 0) {
      setIsAddSongsOpen(true);
    }
  }, [canEdit, selectedPlaylistId, selectedTrackCount]);

  const detectedVideoId = useMemo(() => extractYouTubeId(songQuery), [songQuery]);
  const detectedPlaylistUrlId = useMemo(
    () => extractYouTubePlaylistId(songQuery),
    [songQuery]
  );

  const openCreateForm = () => {
    setEditingPlaylistId(null);
    setFormName("");
    setFormDesc("");
    setFormPublic(true);
    setIsFormOpen(true);
  };

  const openEditForm = (pl: UserPlaylist) => {
    setEditingPlaylistId(pl.id);
    setFormName(pl.name);
    setFormDesc(pl.description || "");
    setFormPublic(pl.isPublic);
    setIsFormOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = formName.trim();
    if (!cleanName || isSavingForm) return;

    setIsSavingForm(true);
    try {
      if (editingPlaylistId) {
        await updatePlaylist(editingPlaylistId, {
          name: cleanName,
          description: formDesc.trim(),
          isPublic: formPublic,
        });
        onShowToast("success", "Playlist updated.");
      } else {
        const created = await createPlaylist({
          name: cleanName,
          description: formDesc.trim(),
          isPublic: formPublic,
        });
        setSelectedPlaylistId(created.id);
        setIsAddSongsOpen(true);
        onShowToast("success", `Created "${created.name}". Now add songs!`);
      }
      setIsFormOpen(false);
    } catch (err: any) {
      onShowToast("error", err?.message || "Failed to save playlist.");
    } finally {
      setIsSavingForm(false);
    }
  };

  const handleQuickToggleVisibility = async (pl: UserPlaylist) => {
    if (!canEdit || isTogglingVisibility) return;
    setIsTogglingVisibility(true);
    try {
      const nextPublic = !pl.isPublic;
      await updatePlaylist(pl.id, { isPublic: nextPublic });
      onShowToast(
        "success",
        nextPublic ? "Playlist is now public." : "Playlist is now private."
      );
    } catch (err: any) {
      onShowToast("error", err?.message || "Could not update visibility.");
    } finally {
      setIsTogglingVisibility(false);
    }
  };

  const handleConfirmDelete = async (playlistId: string) => {
    setIsDeleting(true);
    try {
      await deletePlaylist(playlistId);
      if (selectedPlaylistId === playlistId) {
        setSelectedPlaylistId(null);
      }
      setConfirmDeleteId(null);
      onShowToast("success", "Playlist deleted.");
    } catch (err: any) {
      onShowToast("error", err?.message || "Could not delete playlist.");
    } finally {
      setIsDeleting(false);
    }
  };

  const performSongSearch = useCallback(async (query: string) => {
    const trimmed = query.trim();
    if (trimmed.length < 2 || extractYouTubeId(trimmed) || extractYouTubePlaylistId(trimmed)) {
      setSearchResults([]);
      setHasSearched(false);
      return;
    }

    setIsSearching(true);
    try {
      const res = await fetch(`/api/music/search?q=${encodeURIComponent(trimmed)}`);
      if (!res.ok) throw new Error("Search failed");
      const data = await res.json();
      setSearchResults(data.results || []);
      setHasSearched(true);
    } catch {
      onShowToast("error", "Search failed. Try pasting a direct YouTube link.");
    } finally {
      setIsSearching(false);
    }
  }, [onShowToast]);

  const handleSongQueryChange = (val: string) => {
    setSongQuery(val);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);

    const trimmed = val.trim();
    if (
      trimmed.length >= 2 &&
      !extractYouTubeId(trimmed) &&
      !extractYouTubePlaylistId(trimmed)
    ) {
      searchDebounceRef.current = setTimeout(() => {
        performSongSearch(trimmed);
      }, 450);
    } else if (!trimmed) {
      setSearchResults([]);
      setHasSearched(false);
    }
  };

  const handleAddSingleTrack = async (track: MusicTrack) => {
    if (!selectedPlaylist) return;
    setAddingVideoId(track.id);
    try {
      const res = await addTracksToPlaylist(selectedPlaylist.id, [track]);
      if (res.skippedDuplicates > 0 && res.addedCount === 0) {
        onShowToast("success", "Already in this playlist.");
      } else {
        onShowToast("success", `Added "${track.title}"`);
      }
    } catch (err: any) {
      onShowToast("error", err?.message || "Could not add track.");
    } finally {
      setAddingVideoId(null);
    }
  };

  const handleResolveAndImportUrl = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!selectedPlaylist || !songQuery.trim() || isImportingUrl) return;

    setIsImportingUrl(true);
    try {
      const res = await fetch(
        `/api/music/youtube-meta?url=${encodeURIComponent(songQuery.trim())}`
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Could not read YouTube link");
      }

      if (data.type === "playlist" && Array.isArray(data.tracks)) {
        const result = await addTracksToPlaylist(selectedPlaylist.id, data.tracks);
        onShowToast(
          "success",
          `Imported ${result.addedCount} song${result.addedCount === 1 ? "" : "s"}!`
        );
        setSongQuery("");
      } else if (data.type === "video" && data.track) {
        const result = await addTracksToPlaylist(selectedPlaylist.id, [data.track]);
        if (result.skippedDuplicates > 0 && result.addedCount === 0) {
          onShowToast("success", "That song is already in this playlist.");
        } else {
          onShowToast("success", `Added "${data.track.title}"`);
        }
        setSongQuery("");
      }
    } catch (err: any) {
      onShowToast("error", err?.message || "Could not import YouTube link.");
    } finally {
      setIsImportingUrl(false);
    }
  };

  const handleMoveTrack = async (index: number, direction: -1 | 1) => {
    if (!selectedPlaylist || !canEdit) return;
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= selectedPlaylist.tracks.length) return;

    const reordered = [...selectedPlaylist.tracks];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIdx, 0, moved);

    try {
      await updatePlaylist(selectedPlaylist.id, {
        orderedTrackIds: reordered.map((t) => t.trackId),
      });
    } catch (err: any) {
      onShowToast("error", err?.message || "Could not reorder track.");
    }
  };

  const handleClone = async (pl: UserPlaylist) => {
    setCloningId(pl.id);
    try {
      const cloned = await clonePlaylist(pl.id);
      onShowToast("success", `Saved "${cloned.name}" to your playlists!`);
    } catch (err: any) {
      onShowToast("error", err?.message || "Could not save playlist.");
    } finally {
      setCloningId(null);
    }
  };

  // Guest profile notice
  if (!isProfileRegistered) {
    return (
      <div className="bg-[#12131A]/95 border border-white/10 rounded-3xl p-6 sm:p-8 text-center space-y-4 shadow-xl backdrop-blur-xl">
        <div className="w-14 h-14 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 flex items-center justify-center mx-auto">
          <ListMusic size={26} />
        </div>
        <div className="max-w-md mx-auto space-y-1.5">
          <h3 className="text-lg font-bold text-white">Personal Music Playlists</h3>
          <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
            Create your own playlists on your profile and play them directly inside any Voice Room without searching every time. Register a free account to unlock playlists!
          </p>
        </div>
        <Link
          href="/login"
          className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs sm:text-sm font-bold transition-all shadow-lg shadow-indigo-600/25"
        >
          <Sparkles size={15} />
          <span>Create Free Account</span>
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!selectedPlaylist ? (
        /* ─── PLAYLISTS LIBRARY VIEW ─── */
        <div className="bg-[#12131A]/95 border border-white/10 rounded-3xl p-4 sm:p-6 shadow-xl backdrop-blur-xl space-y-4">
          {/* Header */}
          <div className="flex items-center justify-between gap-3 pb-3.5 border-b border-white/10">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shrink-0">
                <ListMusic size={18} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-base sm:text-lg font-bold text-white truncate">
                    {canEdit ? "My Playlists" : `${profileName}'s Playlists`}
                  </h2>
                  {canEdit && (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-slate-400 shrink-0">
                      {playlists.length}/{MAX_PLAYLISTS_PER_USER}
                    </span>
                  )}
                </div>
                <p className="text-[11px] sm:text-xs text-slate-400 truncate">
                  {canEdit
                    ? "1-tap access inside every Voice Room"
                    : "Public playlists for Voice Rooms"}
                </p>
              </div>
            </div>

            {canEdit && (
              <button
                type="button"
                onClick={openCreateForm}
                disabled={playlists.length >= MAX_PLAYLISTS_PER_USER}
                className="min-h-[40px] px-3.5 sm:px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 transition-all active:scale-95 shadow-lg shadow-indigo-600/25 cursor-pointer shrink-0"
              >
                <Plus size={15} />
                <span>New</span>
              </button>
            )}
          </div>

          {/* Search filter when user has 4+ playlists */}
          {playlists.length > 3 && (
            <div className="relative">
              <Search
                size={14}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
              />
              <input
                type="text"
                value={playlistFilter}
                onChange={(e) => setPlaylistFilter(e.target.value)}
                placeholder="Filter playlists or songs..."
                className="w-full min-h-[40px] pl-9 pr-9 py-2 rounded-xl bg-black/40 border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              />
              {playlistFilter && (
                <button
                  type="button"
                  onClick={() => setPlaylistFilter("")}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          )}

          {/* Loading Skeleton */}
          {isLoading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[1, 2, 3, 4].map((n) => (
                <div
                  key={n}
                  className="p-3 rounded-2xl bg-white/[0.03] border border-white/5 flex items-center gap-3 animate-pulse"
                >
                  <div className="w-14 h-14 rounded-2xl bg-white/10 shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 bg-white/10 rounded w-2/3" />
                    <div className="h-2.5 bg-white/5 rounded w-1/2" />
                  </div>
                </div>
              ))}
            </div>
          ) : playlists.length === 0 ? (
            /* Empty State */
            <div className="py-10 px-4 text-center rounded-2xl bg-white/[0.02] border border-dashed border-white/10 space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 flex items-center justify-center mx-auto">
                <Headphones size={22} />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-white">
                  {canEdit ? "Create Your First Playlist" : "No Public Playlists Yet"}
                </h3>
                <p className="text-xs text-slate-400 max-w-sm mx-auto leading-relaxed">
                  {canEdit
                    ? "Save your favorite songs once and play them in 1 tap inside any Voice Room."
                    : `${profileName} hasn't shared any public playlists yet.`}
                </p>
              </div>
              {canEdit && (
                <button
                  type="button"
                  onClick={openCreateForm}
                  className="inline-flex items-center gap-1.5 min-h-[42px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-all cursor-pointer active:scale-95"
                >
                  <Plus size={15} />
                  <span>Create Playlist</span>
                </button>
              )}
            </div>
          ) : filteredPlaylists.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-8">
              No playlists match &ldquo;{playlistFilter}&rdquo;
            </p>
          ) : (
            /* Playlist Cards Grid */
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
              {filteredPlaylists.map((pl) => (
                <div
                  key={pl.id}
                  onClick={() => setSelectedPlaylistId(pl.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedPlaylistId(pl.id);
                    }
                  }}
                  className="group p-3 rounded-2xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/10 hover:border-indigo-500/40 flex items-center justify-between gap-3 transition-all cursor-pointer active:scale-[0.99] text-left"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <PlaylistCoverCollage tracks={pl.tracks} size="md" />

                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-bold text-white truncate group-hover:text-indigo-300 transition-colors">
                        {pl.name}
                      </h3>

                      <div className="flex items-center gap-1.5 mt-1">
                        <span className="text-[11px] font-medium text-slate-400">
                          {pl.tracks.length} {pl.tracks.length === 1 ? "song" : "songs"}
                        </span>
                        {canEdit && (
                          <>
                            <span className="text-slate-600">•</span>
                            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-400">
                              {pl.isPublic ? (
                                <>
                                  <Globe size={10} className="text-emerald-400" />
                                  <span>Public</span>
                                </>
                              ) : (
                                <>
                                  <Lock size={10} className="text-amber-400" />
                                  <span>Private</span>
                                </>
                              )}
                            </span>
                          </>
                        )}
                      </div>

                      {pl.description && (
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          {pl.description}
                        </p>
                      )}
                    </div>
                  </div>

                  {!canEdit && isViewerRegistered ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleClone(pl);
                      }}
                      disabled={cloningId === pl.id}
                      className="min-h-[36px] px-2.5 py-1.5 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/30 text-indigo-300 text-[11px] font-semibold flex items-center gap-1 shrink-0 cursor-pointer transition-all"
                      title="Copy playlist to your library"
                    >
                      {cloningId === pl.id ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <CopyPlus size={13} />
                      )}
                      <span>Save</span>
                    </button>
                  ) : (
                    <div className="w-8 h-8 rounded-xl bg-white/[0.04] group-hover:bg-indigo-500/20 text-slate-400 group-hover:text-indigo-300 flex items-center justify-center shrink-0 transition-colors">
                      <ChevronRight size={15} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* ─── PLAYLIST DETAIL & STUDIO VIEW ─── */
        <div className="bg-[#12131A]/95 border border-white/10 rounded-3xl p-4 sm:p-6 shadow-xl backdrop-blur-xl space-y-4 animate-in fade-in duration-150">
          {/* Top Navigation & Quick Actions Row */}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setSelectedPlaylistId(null)}
              className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer active:scale-95"
            >
              <ArrowLeft size={14} />
              <span>Playlists</span>
            </button>

            <div className="flex items-center gap-1.5 shrink-0">
              {canEdit ? (
                <>
                  <button
                    type="button"
                    disabled={isTogglingVisibility}
                    onClick={() => handleQuickToggleVisibility(selectedPlaylist)}
                    className={`min-h-[38px] px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer transition-all ${
                      selectedPlaylist.isPublic
                        ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-300 hover:bg-emerald-500/15"
                        : "bg-amber-500/10 border-amber-500/25 text-amber-300 hover:bg-amber-500/15"
                    }`}
                    title="Tap to switch Public / Private"
                  >
                    {selectedPlaylist.isPublic ? <Globe size={12} /> : <Lock size={12} />}
                    <span>{selectedPlaylist.isPublic ? "Public" : "Private"}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => openEditForm(selectedPlaylist)}
                    className="w-9 h-9 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer transition-all"
                    title="Edit playlist details"
                    aria-label="Edit playlist details"
                  >
                    <Edit3 size={14} />
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setConfirmDeleteId((prev) =>
                        prev === selectedPlaylist.id ? null : selectedPlaylist.id
                      )
                    }
                    className={`w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer transition-all ${
                      confirmDeleteId === selectedPlaylist.id
                        ? "bg-rose-600 border-rose-500 text-white"
                        : "bg-rose-500/10 hover:bg-rose-500/20 border-rose-500/25 text-rose-300"
                    }`}
                    title="Delete playlist"
                    aria-label="Delete playlist"
                  >
                    <Trash2 size={14} />
                  </button>
                </>
              ) : isViewerRegistered ? (
                <button
                  type="button"
                  onClick={() => handleClone(selectedPlaylist)}
                  disabled={cloningId === selectedPlaylist.id}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-all"
                >
                  {cloningId === selectedPlaylist.id ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <CopyPlus size={14} />
                  )}
                  <span>Save to My Playlists</span>
                </button>
              ) : null}
            </div>
          </div>

          {/* Inline Delete Confirmation Banner */}
          {canEdit && confirmDeleteId === selectedPlaylist.id && (
            <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-between gap-3 animate-in fade-in duration-150">
              <p className="text-xs font-semibold text-rose-200">
                Delete &ldquo;{selectedPlaylist.name}&rdquo;?
              </p>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(null)}
                  className="min-h-[34px] px-3 py-1 rounded-xl bg-white/5 text-slate-300 text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => handleConfirmDelete(selectedPlaylist.id)}
                  className="min-h-[34px] px-3 py-1 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer flex items-center gap-1"
                >
                  {isDeleting && <Loader2 size={12} className="animate-spin" />}
                  <span>Delete</span>
                </button>
              </div>
            </div>
          )}

          {/* Spotify-Style Hero Header */}
          <div className="flex items-center gap-3.5 sm:gap-5 pb-4 border-b border-white/10">
            <PlaylistCoverCollage tracks={selectedPlaylist.tracks} size="lg" />

            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="text-lg sm:text-2xl font-extrabold text-white tracking-tight line-clamp-2 leading-tight">
                {selectedPlaylist.name}
              </h2>
              {selectedPlaylist.description && (
                <p className="text-xs text-slate-400 line-clamp-2">
                  {selectedPlaylist.description}
                </p>
              )}
              <div className="flex items-center gap-2 pt-0.5 flex-wrap">
                <span className="text-[11px] font-semibold text-indigo-300 bg-indigo-500/15 border border-indigo-500/25 px-2 py-0.5 rounded-full">
                  {selectedPlaylist.tracks.length}/{MAX_TRACKS_PER_PLAYLIST} songs
                </span>
                <span className="text-[11px] text-slate-500">
                  Ready in Voice Room Music Player
                </span>
              </div>
            </div>
          </div>

          {/* Primary Action Toolbar (Add Songs + Reorder Mode) */}
          {canEdit && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsAddSongsOpen((prev) => !prev)}
                className={`flex-1 sm:flex-initial min-h-[42px] px-4 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-all active:scale-95 ${
                  isAddSongsOpen
                    ? "bg-indigo-600/20 border border-indigo-500/40 text-indigo-200"
                    : "bg-indigo-600 hover:bg-indigo-500 text-white shadow-md shadow-indigo-600/25"
                }`}
              >
                {isAddSongsOpen ? <X size={14} /> : <Plus size={15} />}
                <span>{isAddSongsOpen ? "Hide Song Search" : "Add Songs"}</span>
              </button>

              {selectedPlaylist.tracks.length > 1 && (
                <button
                  type="button"
                  onClick={() => setIsReorderMode((prev) => !prev)}
                  className={`min-h-[42px] px-3.5 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all shrink-0 ${
                    isReorderMode
                      ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-300"
                      : "bg-white/5 hover:bg-white/10 border-white/10 text-slate-300"
                  }`}
                >
                  {isReorderMode ? <Check size={14} /> : <ArrowUpDown size={14} />}
                  <span>{isReorderMode ? "Done" : "Reorder"}</span>
                </button>
              )}
            </div>
          )}

          {/* Collapsible Add Songs Drawer (Search, YouTube Link, or Playlist Import) */}
          {canEdit && isAddSongsOpen && (
            <div className="p-3 sm:p-4 rounded-2xl bg-black/40 border border-indigo-500/25 space-y-3 animate-in fade-in duration-150">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (detectedVideoId || detectedPlaylistUrlId) {
                    handleResolveAndImportUrl(e);
                  } else if (songQuery.trim().length >= 2) {
                    performSongSearch(songQuery);
                  }
                }}
                className="flex flex-col sm:flex-row gap-2"
              >
                <div className="relative flex-1">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                    {isSearching ? (
                      <Loader2 size={15} className="animate-spin text-indigo-400" />
                    ) : (
                      <Search size={15} />
                    )}
                  </div>
                  <input
                    type="text"
                    value={songQuery}
                    onChange={(e) => handleSongQueryChange(e.target.value)}
                    placeholder="Search song, artist, or paste YouTube / playlist link..."
                    className="w-full min-h-[44px] pl-9 pr-9 py-2.5 rounded-xl bg-[#0E1017] border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                  {songQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setSongQuery("");
                        setSearchResults([]);
                        setHasSearched(false);
                      }}
                      className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>

                {(detectedVideoId || detectedPlaylistUrlId) && (
                  <button
                    type="submit"
                    disabled={isImportingUrl}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shrink-0 transition-all active:scale-95"
                  >
                    {isImportingUrl ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Plus size={14} />
                    )}
                    <span>
                      {detectedPlaylistUrlId && !detectedVideoId
                        ? "Import Playlist"
                        : "Add Link"}
                    </span>
                  </button>
                )}
              </form>

              {/* Quick search tags */}
              {!songQuery && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {QUICK_SEARCH_TAGS.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => {
                        setSongQuery(tag);
                        performSongSearch(tag);
                      }}
                      className="px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] text-slate-300 hover:text-white whitespace-nowrap cursor-pointer transition-colors shrink-0"
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              )}

              {/* Search Results */}
              {searchResults.length > 0 && (
                <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-0.5 pt-1">
                  {searchResults.map((track) => {
                    const isAlreadyAdded = selectedPlaylist.tracks.some(
                      (t) => t.id === track.id
                    );
                    const isAddingThis = addingVideoId === track.id;

                    return (
                      <div
                        key={track.id}
                        className="p-2 rounded-2xl bg-white/[0.03] border border-white/10 flex items-center justify-between gap-2.5"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <div className="w-11 h-11 rounded-xl overflow-hidden bg-black shrink-0 border border-white/10">
                            <img
                              src={track.thumbnail}
                              alt={track.title}
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-white truncate">
                              {track.title}
                            </p>
                            <p className="text-[10px] text-slate-400 truncate mt-0.5">
                              {track.artist || "YouTube Track"}
                              {track.durationFormatted ? ` • ${track.durationFormatted}` : ""}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={isAlreadyAdded || isAddingThis}
                          onClick={() => handleAddSingleTrack(track)}
                          className={`h-8 px-3 rounded-xl text-[11px] font-bold flex items-center gap-1 shrink-0 transition-all cursor-pointer ${
                            isAlreadyAdded
                              ? "bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 cursor-default"
                              : "bg-indigo-600 hover:bg-indigo-500 text-white active:scale-95"
                          }`}
                        >
                          {isAddingThis ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : isAlreadyAdded ? (
                            <Check size={13} />
                          ) : (
                            <Plus size={13} />
                          )}
                          <span>{isAlreadyAdded ? "Added" : "Add"}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {!isSearching && hasSearched && searchResults.length === 0 && (
                <p className="text-xs text-slate-400 text-center py-3">
                  No results found. Try pasting a direct YouTube link!
                </p>
              )}
            </div>
          )}

          {/* Track List */}
          <div className="space-y-2">
            {selectedPlaylist.tracks.length === 0 ? (
              <div className="py-8 px-4 text-center rounded-2xl bg-white/[0.02] border border-white/5 space-y-1.5">
                <Disc3 size={22} className="mx-auto text-slate-500" />
                <p className="text-xs font-semibold text-slate-300">
                  No songs in this playlist yet
                </p>
                {canEdit && (
                  <p className="text-[11px] text-slate-500">
                    Search for a track above or save songs live while listening in a room.
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                {selectedPlaylist.tracks.map((track, idx) => (
                  <div
                    key={track.trackId}
                    className="p-2 sm:p-2.5 rounded-2xl bg-white/[0.03] hover:bg-white/[0.05] border border-white/10 flex items-center justify-between gap-2 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span className="w-5 text-center text-[11px] font-mono font-bold text-slate-500 shrink-0">
                        {idx + 1}
                      </span>
                      <div className="w-11 h-11 rounded-xl overflow-hidden bg-black border border-white/10 shrink-0">
                        <img
                          src={track.thumbnail}
                          alt={track.title}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs sm:text-sm font-semibold text-white truncate leading-snug">
                          {track.title}
                        </p>
                        <p className="text-[10px] sm:text-[11px] text-slate-400 truncate mt-0.5">
                          {track.artist || "YouTube Track"}
                          {track.durationFormatted ? ` • ${track.durationFormatted}` : ""}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {canEdit && isReorderMode ? (
                        <>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveTrack(idx, -1)}
                            className="w-9 h-9 rounded-xl bg-white/5 hover:bg-white/10 disabled:opacity-30 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer transition-colors"
                            title="Move up"
                          >
                            <ArrowUp size={14} />
                          </button>
                          <button
                            type="button"
                            disabled={idx === selectedPlaylist.tracks.length - 1}
                            onClick={() => handleMoveTrack(idx, 1)}
                            className="w-9 h-9 rounded-xl bg-white/5 hover:bg-white/10 disabled:opacity-30 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer transition-colors"
                            title="Move down"
                          >
                            <ArrowDown size={14} />
                          </button>
                        </>
                      ) : (
                        <>
                          {track.url && (
                            <a
                              href={track.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="hidden sm:flex w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white items-center justify-center transition-colors"
                              title="Open on YouTube"
                            >
                              <ExternalLink size={13} />
                            </a>
                          )}

                          {canEdit && (
                            <button
                              type="button"
                              onClick={() =>
                                removeTrackFromPlaylist(selectedPlaylist.id, {
                                  trackId: track.trackId,
                                })
                              }
                              className="w-8 h-8 rounded-xl bg-white/5 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 flex items-center justify-center cursor-pointer transition-colors"
                              title="Remove from playlist"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Create / Edit Playlist Modal */}
      {isFormOpen && (
        <div
          className="fixed inset-0 z-[220] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80 backdrop-blur-md"
          onClick={() => setIsFormOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-[#0E1017] border border-white/10 rounded-t-[2rem] sm:rounded-3xl p-5 sm:p-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-6 shadow-2xl space-y-4 animate-in fade-in zoom-in-95 duration-150"
          >
            <div className="sm:hidden w-12 h-1 rounded-full bg-white/20 mx-auto mb-1" />

            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">
                {editingPlaylistId ? "Edit Playlist" : "Create New Playlist"}
              </h3>
              <button
                type="button"
                onClick={() => setIsFormOpen(false)}
                className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X size={15} />
              </button>
            </div>

            <form onSubmit={handleSaveForm} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Playlist Name
                </label>
                <input
                  type="text"
                  required
                  maxLength={60}
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="e.g., Late Night Chill, Gaming Hype"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-black/50 border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Description <span className="text-slate-500 font-normal">(Optional)</span>
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  placeholder="What is this playlist about?"
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-black/50 border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <button
                type="button"
                onClick={() => setFormPublic((prev) => !prev)}
                className="w-full min-h-[48px] p-3 rounded-2xl bg-white/[0.03] border border-white/10 flex items-center justify-between gap-3 cursor-pointer"
              >
                <div className="flex items-center gap-2.5 text-left">
                  {formPublic ? (
                    <Globe size={16} className="text-emerald-400 shrink-0" />
                  ) : (
                    <Lock size={16} className="text-amber-400 shrink-0" />
                  )}
                  <div>
                    <p className="text-xs font-bold text-white">
                      {formPublic ? "Public Playlist" : "Private Playlist"}
                    </p>
                    <p className="text-[10px] text-slate-400">
                      {formPublic
                        ? "Friends & profile visitors can view and clone"
                        : "Only visible to you in Music Player & Profile"}
                    </p>
                  </div>
                </div>
                <span
                  className={`w-10 h-6 rounded-full p-0.5 transition-colors flex items-center shrink-0 ${
                    formPublic ? "bg-emerald-500 justify-end" : "bg-slate-700 justify-start"
                  }`}
                >
                  <span className="w-5 h-5 rounded-full bg-white shadow-xs" />
                </span>
              </button>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setIsFormOpen(false)}
                  className="flex-1 min-h-[44px] py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!formName.trim() || isSavingForm}
                  className="flex-1 min-h-[44px] py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-bold text-white flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {isSavingForm && <Loader2 size={14} className="animate-spin" />}
                  <span>{editingPlaylistId ? "Save Changes" : "Create Playlist"}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
