"use client";

import React, { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import Link from "next/link";
import {
  X,
  Headphones,
  Search,
  Loader2,
  ExternalLink,
  ListMusic,
  Plus,
  Play,
  Trash2,
  Sparkles,
  AlertCircle,
  ArrowLeft,
  Disc3,
  Check,
  Square,
  Clock,
  BookmarkPlus,
  Shuffle,
  FolderHeart,
  ChevronRight,
} from "lucide-react";
import {
  MusicTrack,
  RoomMusicState,
  QueuedTrack,
  UserPlaylist,
  extractYouTubeId,
} from "@/lib/music-types";
import { JunctionParticipant } from "@/lib/types";
import { PlaylistCoverCollage } from "./PlaylistCoverCollage";

export interface MusicModalProps {
  isOpen: boolean;
  onClose: () => void;
  musicState: RoomMusicState;
  participants: JunctionParticipant[];
  currentIdentity: string;
  currentName: string;
  canModerateAux?: boolean;
  onClaimAux: () => void;
  onReleaseAux: () => void;
  onPassAux: (targetIdentity: string, targetName: string) => void;
  onSelectTrack: (track: MusicTrack) => void;
  onStopMusic: () => void;
  onAddToQueue: (track: MusicTrack) => void;
  onRemoveFromQueue: (queueId: string) => void;
  onPlayQueuedTrack: (queueId: string) => void;
  initialTab?: "playlists" | "youtube" | "queue" | "pass_dj";
  isRegistered?: boolean;
  playlists?: UserPlaylist[];
  isLoadingPlaylists?: boolean;
  onPlayPlaylist?: (playlist: UserPlaylist, shuffle?: boolean) => void;
  onQueuePlaylist?: (playlist: UserPlaylist, shuffle?: boolean) => void;
  onSaveTrack?: (track: MusicTrack) => void;
}

const QUICK_SEARCH_TAGS = [
  "Chill Lofi",
  "Synthwave",
  "Top Hits",
  "Acoustic Pop",
  "Piano Chill",
  "Gaming OST",
];

export function MusicModal({
  isOpen,
  onClose,
  musicState,
  participants,
  currentIdentity,
  currentName,
  canModerateAux = false,
  onClaimAux,
  onReleaseAux,
  onPassAux,
  onSelectTrack,
  onStopMusic,
  onAddToQueue,
  onRemoveFromQueue,
  onPlayQueuedTrack,
  initialTab = "youtube",
  isRegistered = false,
  playlists = [],
  isLoadingPlaylists = false,
  onPlayPlaylist,
  onQueuePlaylist,
  onSaveTrack,
}: MusicModalProps) {
  const [activeTab, setActiveTab] = useState<"playlists" | "youtube" | "queue" | "pass_dj">(initialTab);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [playlistFilter, setPlaylistFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [searchResults, setSearchResults] = useState<MusicTrack[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const searchDebounceRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (isOpen && initialTab) {
      setActiveTab(initialTab);
      setSelectedPlaylistId(null);
      setPlaylistFilter("");
    }
  }, [isOpen, initialTab]);

  const selectedPlaylist = useMemo(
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

  useEffect(() => {
    return () => {
      if (searchDebounceRef.current) {
        clearTimeout(searchDebounceRef.current);
      }
    };
  }, []);

  const isDJ =
    Boolean(musicState.auxHolderIdentity) &&
    musicState.auxHolderIdentity?.toLowerCase().trim() === currentIdentity.toLowerCase().trim();

  // Verify if the active DJ is currently present in this room
  const isHolderInRoom = useMemo(() => {
    if (!musicState.auxHolderIdentity && !musicState.auxHolderName) return false;
    if (isDJ) return true;
    const cleanHolderId = (musicState.auxHolderIdentity || "").toLowerCase().trim();
    const cleanHolderName = (musicState.auxHolderName || "").toLowerCase().trim();

    return participants.some((p) => {
      const pIdent = (p.identity || "").toLowerCase().trim();
      const pId = (p.id || "").toLowerCase().trim();
      const pName = (p.name || p.displayName || "").toLowerCase().trim();
      return (
        (cleanHolderId && (pIdent === cleanHolderId || pId === cleanHolderId)) ||
        (cleanHolderName && (pName === cleanHolderName || pIdent === cleanHolderName))
      );
    });
  }, [musicState.auxHolderIdentity, musicState.auxHolderName, isDJ, participants]);

  // If nobody holds DJ or the person who claimed it is no longer in the room, DJ control is open!
  const isDJFree = !musicState.auxHolderIdentity || !isHolderInRoom;
  const canControlMusic = isDJ || isDJFree || canModerateAux;

  // Filter other participants for passing DJ
  const otherParticipants = participants.filter(
    (p) =>
      p.identity &&
      p.identity.toLowerCase().trim() !== currentIdentity.toLowerCase().trim()
  );

  const queue: QueuedTrack[] = musicState.queue || [];
  const userQueuedSongs = queue.filter(
    (q) => q.addedByIdentity?.toLowerCase().trim() === currentIdentity.toLowerCase().trim()
  );
  const userQueuedCount = userQueuedSongs.length;
  // Non-DJ users are restricted to maximum 2 songs in queue at a time
  const isQueueLimitReached = !isDJ && userQueuedCount >= 2;

  const detectedVideoId = useMemo(() => {
    if (!searchQuery.trim()) return null;
    return extractYouTubeId(searchQuery.trim());
  }, [searchQuery]);

  const performSearch = useCallback(async (query: string) => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      setHasSearched(false);
      return;
    }

    if (extractYouTubeId(trimmed)) {
      return;
    }

    setIsSearching(true);
    setSearchError(null);

    try {
      const res = await fetch(`/api/music/search?q=${encodeURIComponent(trimmed)}`);
      if (!res.ok) {
        throw new Error(`Search failed with status ${res.status}`);
      }
      const data = await res.json();
      setSearchResults(data.results || []);
      setHasSearched(true);
    } catch (err: any) {
      console.error("Music search error:", err);
      setSearchError("Failed to search. You can also paste a direct YouTube video URL.");
    } finally {
      setIsSearching(false);
    }
  }, []);

  const handleQueryChange = (val: string) => {
    setSearchQuery(val);
    setInputError(null);
    setSearchError(null);

    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
    }

    const trimmed = val.trim();
    if (trimmed.length >= 2 && !extractYouTubeId(trimmed)) {
      searchDebounceRef.current = setTimeout(() => {
        performSearch(trimmed);
      }, 450);
    } else if (!trimmed) {
      setSearchResults([]);
      setHasSearched(false);
    }
  };

  const handleSelectQuickTag = (tag: string) => {
    setSearchQuery(tag);
    performSearch(tag);
  };

  const handlePlayTrack = (track: MusicTrack) => {
    // onSelectTrack atomically claims AUX and broadcasts music_track_change
    onSelectTrack(track);
    setToastMessage(`Now playing: ${track.title}`);
    setTimeout(() => setToastMessage(null), 3000);
    onClose();
  };

  const handleQueueTrack = (track: MusicTrack) => {
    if (isQueueLimitReached) {
      setInputError("Queue limit reached! You can have at most 2 songs in the queue at a time.");
      return;
    }
    onAddToQueue(track);
    setToastMessage(`Added "${track.title}" to queue!`);
    setTimeout(() => setToastMessage(null), 3000);
    setActiveTab("queue");
  };

  const handlePlayDirect = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setInputError(null);

    const videoId = detectedVideoId || extractYouTubeId(searchQuery);
    if (!videoId) {
      setInputError("Please enter a valid YouTube video or song link");
      return;
    }

    // onSelectTrack atomically claims AUX and broadcasts music_track_change
    const title = customTitle.trim() || `YouTube Track (${videoId.substring(0, 6)}...)`;
    const newTrack: MusicTrack = {
      id: videoId,
      source: "youtube",
      url: searchQuery.trim(),
      title,
      artist: `Started by ${currentName}`,
      thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
      isLive: false,
    };

    onSelectTrack(newTrack);
    setSearchQuery("");
    setCustomTitle("");
    onClose();
  };

  const handleQueueDirect = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setInputError(null);

    const videoId = detectedVideoId || extractYouTubeId(searchQuery);
    if (!videoId) {
      setInputError("Please enter a valid YouTube video or song link");
      return;
    }

    if (isQueueLimitReached) {
      setInputError("Queue limit reached! You can have at most 2 songs in the queue at a time.");
      return;
    }

    const title = customTitle.trim() || `YouTube Track (${videoId.substring(0, 6)}...)`;
    const newTrack: MusicTrack = {
      id: videoId,
      source: "youtube",
      url: searchQuery.trim(),
      title,
      artist: `Requested by ${currentName}`,
      thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
      isLive: false,
    };

    onAddToQueue(newTrack);
    setSearchQuery("");
    setCustomTitle("");
    setToastMessage("Added to queue!");
    setTimeout(() => setToastMessage(null), 3000);
    setActiveTab("queue");
  };

  if (!isOpen) return null;

  return createPortal(
    <AnimatePresence>
      <div
        className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80 backdrop-blur-md"
        onClick={onClose}
      >
        <motion.div
          initial={{ opacity: 0, y: 40, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 40, scale: 0.98 }}
          transition={{ duration: 0.2, ease: "easeOut" }}
          onClick={(e) => e.stopPropagation()}
          className="relative w-full sm:max-w-xl bg-[#0E1017] border border-white/10 rounded-t-[2rem] sm:rounded-3xl shadow-[0_20px_60px_rgba(0,0,0,0.85)] overflow-hidden flex flex-col max-h-[88dvh] pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-0"
        >
          {/* Mobile Drag Indicator */}
          <div className="sm:hidden w-12 h-1 rounded-full bg-white/20 mx-auto mt-2.5 mb-1" />

          {/* Header */}
          <div className="px-4 sm:px-5 py-3 border-b border-white/5 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
                <Headphones size={17} />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white tracking-wide">
                  Music & Media Player
                </h3>
                <p className="text-[11px] text-slate-400">
                  Synchronized room audio & video
                </p>
              </div>
            </div>

            <button
              onClick={onClose}
              className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition-all cursor-pointer shrink-0"
              title="Close"
            >
              <X size={16} />
            </button>
          </div>

          {/* Toast Notice */}
          {toastMessage && (
            <div className="px-4 py-2 bg-emerald-500/20 border-b border-emerald-500/30 text-emerald-300 text-xs font-semibold flex items-center gap-2 animate-in fade-in">
              <Check size={14} className="text-emerald-400" />
              <span>{toastMessage}</span>
            </div>
          )}

          {/* DJ Status Banner */}
          <div className="px-3.5 sm:px-5 py-2.5 bg-indigo-950/25 border-b border-indigo-500/20 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <span className="text-sm shrink-0">🎧</span>
              <div className="text-xs min-w-0">
                {isDJFree ? (
                  <span className="text-emerald-400 font-medium flex items-center gap-1.5 min-w-0">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                    <span className="sm:hidden truncate">DJ is open — tap to play</span>
                    <span className="hidden sm:inline truncate">
                      DJ is free — anyone can play or queue music
                    </span>
                  </span>
                ) : isDJ ? (
                  <span className="text-indigo-300 font-semibold flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                    <span>You are the DJ</span>
                  </span>
                ) : (
                  <span className="text-slate-300 flex items-center gap-1.5 min-w-0">
                    <span className="shrink-0">DJ:</span>
                    <strong className="text-white font-semibold truncate">
                      {musicState.auxHolderName || "Room"}
                    </strong>
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {isDJFree ? (
                <button
                  type="button"
                  onClick={onClaimAux}
                  className="px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] transition-all active:scale-95 flex items-center gap-1 cursor-pointer shadow-xs shadow-emerald-500/20"
                >
                  <Sparkles size={11} />
                  Become DJ
                </button>
              ) : isDJ ? (
                <>
                  {otherParticipants.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveTab(activeTab === "pass_dj" ? "youtube" : "pass_dj")}
                      className={`px-2 py-0.5 rounded-lg text-[10px] font-semibold transition-all cursor-pointer border ${
                        activeTab === "pass_dj"
                          ? "bg-indigo-600 text-white border-indigo-400"
                          : "bg-indigo-500/20 hover:bg-indigo-500/30 border-indigo-500/40 text-indigo-300"
                      }`}
                    >
                      Pass DJ
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onReleaseAux}
                    className="px-2 py-0.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-[10px] font-semibold transition-all cursor-pointer"
                  >
                    Step Down
                  </button>
                </>
              ) : canModerateAux ? (
                <button
                  type="button"
                  onClick={onClaimAux}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 text-[11px] font-semibold transition-all active:scale-95 flex items-center gap-1 cursor-pointer"
                  title="Moderator Takeover"
                >
                  Take DJ
                </button>
              ) : null}

              {/* End Music Player Button */}
              {musicState.isActive && (isDJ || canModerateAux || isDJFree) && (
                <button
                  type="button"
                  onClick={() => {
                    onStopMusic();
                    onClose();
                  }}
                  className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 hover:text-white text-[11px] font-semibold flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer shadow-xs ml-1"
                  title="Turn off the music player for everyone"
                >
                  <Square size={10} className="fill-current text-rose-400" />
                  <span>End Music</span>
                </button>
              )}
            </div>
          </div>

          {/* Segmented Tabs (My Playlists | Search & Add | Queue) */}
          <div className="p-2 bg-white/[0.02] border-b border-white/5 px-3 sm:px-5">
            <div className="grid grid-cols-3 gap-1.5 bg-black/30 p-1 rounded-2xl border border-white/5">
              <button
                type="button"
                onClick={() => {
                  setActiveTab("playlists");
                  setSelectedPlaylistId(null);
                }}
                className={`min-h-[38px] py-1.5 px-2 sm:px-3 text-[11px] sm:text-xs font-semibold rounded-xl transition-all flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer min-w-0 ${
                  activeTab === "playlists"
                    ? "bg-indigo-600 text-white shadow-sm"
                    : "text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]"
                }`}
              >
                <FolderHeart size={13} className="shrink-0" />
                <span className="sm:hidden truncate">Playlists</span>
                <span className="hidden sm:inline truncate">My Playlists</span>
                {isRegistered && playlists.length > 0 && (
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold shrink-0 ${
                      activeTab === "playlists"
                        ? "bg-white text-indigo-700"
                        : "bg-white/10 text-slate-300"
                    }`}
                  >
                    {playlists.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("youtube")}
                className={`min-h-[38px] py-1.5 px-2 sm:px-3 text-[11px] sm:text-xs font-semibold rounded-xl transition-all flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer min-w-0 ${
                  activeTab === "youtube"
                    ? "bg-indigo-600 text-white shadow-sm"
                    : "text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]"
                }`}
              >
                <Search size={13} className="shrink-0" />
                <span className="sm:hidden truncate">Search</span>
                <span className="hidden sm:inline truncate">Search & Add</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("queue")}
                className={`min-h-[38px] py-1.5 px-2 sm:px-3 text-[11px] sm:text-xs font-semibold rounded-xl transition-all flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer min-w-0 ${
                  activeTab === "queue"
                    ? "bg-indigo-600 text-white shadow-sm"
                    : "text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]"
                }`}
              >
                <ListMusic size={13} className="shrink-0" />
                <span className="truncate">Queue</span>
                {queue.length > 0 && (
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold shrink-0 ${
                      activeTab === "queue"
                        ? "bg-white text-indigo-700"
                        : "bg-indigo-500/30 text-indigo-300"
                    }`}
                  >
                    {queue.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Tab Content */}
          <div className="p-4 sm:p-5 overflow-y-auto space-y-3 min-h-[280px]">
            {/* 0. My Playlists Tab */}
            {activeTab === "playlists" && (
              <div className="space-y-3 animate-in fade-in duration-150">
                {!isRegistered ? (
                  <div className="py-8 px-4 text-center rounded-2xl bg-white/[0.02] border border-white/10 space-y-3">
                    <div className="w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 flex items-center justify-center mx-auto">
                      <FolderHeart size={22} />
                    </div>
                    <div className="space-y-1">
                      <h4 className="text-sm font-bold text-white">Save & Play Personal Playlists</h4>
                      <p className="text-[11px] text-slate-400 max-w-xs mx-auto leading-relaxed">
                        Sign in with a registered account to build playlists on your profile and launch them in 1 tap inside any Voice Room.
                      </p>
                    </div>
                    <div className="flex items-center justify-center gap-2">
                      <Link
                        href="/login"
                        onClick={onClose}
                        className="min-h-[40px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-all"
                      >
                        <Sparkles size={13} />
                        <span>Register / Sign In</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => setActiveTab("youtube")}
                        className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-semibold cursor-pointer"
                      >
                        Search Songs
                      </button>
                    </div>
                  </div>
                ) : isLoadingPlaylists ? (
                  <div className="space-y-2.5 py-2">
                    {[1, 2, 3].map((i) => (
                      <div
                        key={i}
                        className="p-3 rounded-2xl bg-white/[0.03] border border-white/5 flex items-center gap-3 animate-pulse"
                      >
                        <div className="w-12 h-12 rounded-xl bg-white/10 shrink-0" />
                        <div className="flex-1 space-y-1.5">
                          <div className="h-3 bg-white/10 rounded w-1/2" />
                          <div className="h-2.5 bg-white/5 rounded w-1/3" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : selectedPlaylist ? (
                  /* Playlist Track Drill-Down */
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/5">
                      <div className="flex items-center gap-2 min-w-0">
                        <button
                          type="button"
                          onClick={() => setSelectedPlaylistId(null)}
                          className="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer shrink-0"
                          title="Back to playlists"
                        >
                          <ArrowLeft size={14} />
                        </button>
                        <div className="min-w-0">
                          <h4 className="text-xs sm:text-sm font-bold text-white truncate">
                            {selectedPlaylist.name}
                          </h4>
                          <p className="text-[10px] text-slate-400">
                            {selectedPlaylist.tracks.length}{" "}
                            {selectedPlaylist.tracks.length === 1 ? "song" : "songs"}
                          </p>
                        </div>
                      </div>

                      {selectedPlaylist.tracks.length > 0 && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          {(isDJ || isDJFree) && onPlayPlaylist && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  onPlayPlaylist(selectedPlaylist, false);
                                  onClose();
                                }}
                                className="min-h-[34px] px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer active:scale-95"
                                title="Play track 1 and queue the rest"
                              >
                                <Play size={12} />
                                <span>Play All</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  onPlayPlaylist(selectedPlaylist, true);
                                  onClose();
                                }}
                                className="min-h-[34px] px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer active:scale-95"
                                title="Shuffle & Play All"
                              >
                                <Shuffle size={12} />
                                <span className="hidden xs:inline">Shuffle</span>
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {selectedPlaylist.tracks.length === 0 ? (
                      <div className="py-8 text-center rounded-2xl bg-white/[0.02] border border-white/5 space-y-2.5">
                        <Disc3 size={22} className="mx-auto text-slate-500" />
                        <p className="text-xs text-slate-300 font-semibold">
                          This playlist is empty
                        </p>
                        <div className="flex items-center justify-center gap-2">
                          <button
                            type="button"
                            onClick={() => setActiveTab("youtube")}
                            className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer"
                          >
                            Search & Save Songs
                          </button>
                          <Link
                            href="/profile/me?tab=playlists"
                            target="_blank"
                            className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 text-xs font-semibold"
                          >
                            Edit on Profile
                          </Link>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1.5 max-h-[45dvh] sm:max-h-[340px] overflow-y-auto pr-0.5">
                        {selectedPlaylist.tracks.map((track) => {
                          const canPlayNow = isDJ || isDJFree;
                          return (
                            <div
                              key={track.trackId}
                              onClick={() => {
                                if (canPlayNow) handlePlayTrack(track);
                              }}
                              className={`p-2 rounded-2xl bg-white/[0.03] hover:bg-white/[0.07] border border-white/10 flex items-center justify-between gap-2.5 transition-all group ${
                                canPlayNow ? "cursor-pointer active:scale-[0.99]" : ""
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                <div className="relative w-11 h-11 rounded-xl overflow-hidden bg-black shrink-0 border border-white/10">
                                  <img
                                    src={track.thumbnail}
                                    alt={track.title}
                                    className="w-full h-full object-cover"
                                  />
                                  {canPlayNow && (
                                    <div className="absolute inset-0 bg-black/30 flex items-center justify-center opacity-85 group-hover:opacity-100 transition-opacity">
                                      <Play size={14} className="text-white fill-white drop-shadow" />
                                    </div>
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <h5 className="text-xs font-semibold text-white line-clamp-1 leading-snug group-hover:text-indigo-300 transition-colors">
                                    {track.title}
                                  </h5>
                                  <p className="text-[10px] text-slate-400 truncate mt-0.5">
                                    {track.artist || "YouTube Track"}
                                    {track.durationFormatted ? ` • ${track.durationFormatted}` : ""}
                                  </p>
                                </div>
                              </div>

                              <div
                                className="flex items-center gap-1.5 shrink-0"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {canPlayNow && (
                                  <button
                                    type="button"
                                    onClick={() => handlePlayTrack(track)}
                                    className="w-8 h-8 sm:w-auto sm:h-8 sm:px-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-[11px] transition-all flex items-center justify-center gap-1 active:scale-95 cursor-pointer shadow-sm"
                                    title="Play Now"
                                  >
                                    <Play size={12} className="fill-current" />
                                    <span className="hidden sm:inline">Play</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleQueueTrack(track)}
                                  disabled={isQueueLimitReached}
                                  className={`w-8 h-8 sm:w-auto sm:h-8 sm:px-2.5 rounded-xl border text-[11px] font-semibold transition-all flex items-center justify-center gap-1 active:scale-95 cursor-pointer ${
                                    isQueueLimitReached
                                      ? "bg-white/5 text-slate-500 border-white/5 cursor-not-allowed"
                                      : canPlayNow
                                        ? "bg-white/5 hover:bg-white/10 text-slate-200 border-white/10"
                                        : "bg-indigo-600 hover:bg-indigo-500 border-indigo-500/40 text-white"
                                  }`}
                                  title={isQueueLimitReached ? "Queue limit reached (2/2)" : "Add to room queue"}
                                >
                                  <Plus size={13} />
                                  <span className="hidden sm:inline">
                                    {isQueueLimitReached ? "2/2" : "Queue"}
                                  </span>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : playlists.length === 0 ? (
                  <div className="py-8 px-4 text-center rounded-2xl bg-white/[0.02] border border-white/5 space-y-3">
                    <div className="w-12 h-12 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 flex items-center justify-center mx-auto">
                      <FolderHeart size={22} />
                    </div>
                    <div className="space-y-1">
                      <h4 className="text-xs sm:text-sm font-bold text-white">No Playlists Yet</h4>
                      <p className="text-[11px] text-slate-400 max-w-xs mx-auto leading-relaxed">
                        Create playlists on your Profile page—or tap the Save icon on any song in Search, Queue, or the Player bar!
                      </p>
                    </div>
                    <div className="flex items-center justify-center gap-2 flex-wrap">
                      <Link
                        href="/profile/me?tab=playlists"
                        target="_blank"
                        className="min-h-[38px] px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center gap-1.5"
                      >
                        <Plus size={13} />
                        <span>Create on Profile</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => setActiveTab("youtube")}
                        className="min-h-[38px] px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 text-xs font-semibold cursor-pointer"
                      >
                        Search & Save
                      </button>
                    </div>
                  </div>
                ) : (
                  /* Playlist List View */
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      {playlists.length > 3 ? (
                        <div className="relative flex-1">
                          <Search
                            size={13}
                            className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                          />
                          <input
                            type="text"
                            value={playlistFilter}
                            onChange={(e) => setPlaylistFilter(e.target.value)}
                            placeholder="Filter your playlists or songs..."
                            className="w-full pl-8 pr-3 py-2 rounded-xl bg-black/40 border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                          />
                        </div>
                      ) : (
                        <span className="text-[11px] font-semibold text-slate-400">
                          Tap a playlist or launch straight into the room
                        </span>
                      )}

                      <Link
                        href="/profile/me?tab=playlists"
                        target="_blank"
                        className="px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-indigo-300 hover:text-white flex items-center gap-1 shrink-0 transition-colors"
                      >
                        <ExternalLink size={11} />
                        <span>Manage</span>
                      </Link>
                    </div>

                    <div className="space-y-2 max-h-[310px] overflow-y-auto pr-0.5">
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
                          className="p-2.5 rounded-2xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/10 hover:border-indigo-500/40 flex items-center justify-between gap-2.5 transition-all cursor-pointer group"
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <PlaylistCoverCollage
                              tracks={pl.tracks}
                              size="sm"
                            />
                            <div className="min-w-0 flex-1">
                              <h5 className="text-xs font-bold text-white truncate group-hover:text-indigo-300 transition-colors">
                                {pl.name}
                              </h5>
                              <p className="text-[10px] text-slate-400 mt-0.5">
                                {pl.tracks.length} {pl.tracks.length === 1 ? "song" : "songs"}
                              </p>
                            </div>
                          </div>

                            <div
                              className="flex items-center gap-1.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {pl.tracks.length > 0 && (isDJ || isDJFree) && onPlayPlaylist ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onPlayPlaylist(pl, false);
                                      onClose();
                                    }}
                                    className="min-h-[34px] px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer active:scale-95"
                                    title="Play Playlist"
                                  >
                                    <Play size={12} />
                                    <span>Play</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onPlayPlaylist(pl, true);
                                      onClose();
                                    }}
                                    className="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer active:scale-95"
                                    title="Shuffle Play"
                                  >
                                    <Shuffle size={12} />
                                  </button>
                                </>
                              ) : pl.tracks.length > 0 && !isQueueLimitReached && onQueuePlaylist ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onQueuePlaylist(pl, false);
                                    setActiveTab("queue");
                                  }}
                                  className="min-h-[34px] px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                                  title="Queue next songs from this playlist"
                                >
                                  <Plus size={12} />
                                  <span>Queue</span>
                                </button>
                              ) : null}

                              <button
                                type="button"
                                onClick={() => setSelectedPlaylistId(pl.id)}
                                className="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
                                title="View tracks"
                              >
                                <ChevronRight size={14} />
                              </button>
                            </div>
                          </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 1. Search & Direct YouTube Tab */}
            {activeTab === "youtube" && (
              <div className="space-y-3.5 animate-in fade-in duration-150">
                {/* Search / URL input bar */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (searchDebounceRef.current) {
                      clearTimeout(searchDebounceRef.current);
                    }
                    if (detectedVideoId) {
                      if (isDJ || isDJFree) {
                        handlePlayDirect(e);
                      } else {
                        handleQueueDirect(e);
                      }
                    } else if (searchQuery.trim().length >= 2) {
                      performSearch(searchQuery.trim());
                    }
                  }}
                  className="space-y-3"
                >
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                      {isSearching ? (
                        <Loader2 size={16} className="animate-spin text-indigo-400" />
                      ) : (
                        <Search size={16} />
                      )}
                    </div>
                    <input
                      type="text"
                      placeholder="Search songs, artists, or paste YouTube link..."
                      value={searchQuery}
                      onChange={(e) => handleQueryChange(e.target.value)}
                      className="w-full pl-9 pr-9 py-2.5 rounded-xl bg-black/40 border border-white/10 text-white placeholder-slate-500 text-xs focus:outline-none focus:border-indigo-500 transition-colors"
                      autoFocus
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery("");
                          setSearchResults([]);
                          setHasSearched(false);
                          setInputError(null);
                          setSearchError(null);
                        }}
                        className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-white cursor-pointer"
                        title="Clear"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>

                  {/* Direct YouTube Video Preview Card */}
                  {detectedVideoId && (
                    <div className="space-y-3 animate-in fade-in duration-150">
                      <div className="p-3 rounded-2xl bg-indigo-950/30 border border-indigo-500/30 flex items-center gap-3">
                        <div className="relative w-20 h-14 rounded-lg overflow-hidden bg-black shrink-0 border border-white/10">
                          <img
                            src={`https://img.youtube.com/vi/${detectedVideoId}/hqdefault.jpg`}
                            alt="YouTube Preview"
                            className="w-full h-full object-cover"
                          />
                          <div className="absolute inset-0 bg-black/20 flex items-center justify-center">
                            <Play size={16} className="text-white drop-shadow" />
                          </div>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-white truncate">
                            {customTitle.trim() || `YouTube Track (${detectedVideoId.substring(0, 8)})`}
                          </p>
                          <p className="text-[10px] text-emerald-400 mt-0.5">
                            ✓ Direct YouTube Video Detected
                          </p>
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                          Song Title <span className="text-slate-500 font-normal">(Optional)</span>
                        </label>
                        <input
                          type="text"
                          placeholder="Enter a friendly title for the room..."
                          value={customTitle}
                          onChange={(e) => setCustomTitle(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-white placeholder-slate-500 text-xs focus:outline-none focus:border-indigo-500 transition-colors"
                        />
                      </div>

                      {/* Action buttons for Direct Link */}
                      <div className="flex items-center gap-2 pt-1">
                        {(isDJ || isDJFree) && (
                          <button
                            type="button"
                            onClick={handlePlayDirect}
                            className="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-all shadow-md shadow-indigo-600/30 cursor-pointer flex items-center justify-center gap-1.5 active:scale-95"
                          >
                            <Play size={14} />
                            <span>Play Now</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleQueueDirect}
                          disabled={isQueueLimitReached}
                          className={`flex-1 py-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 active:scale-95 ${
                            isQueueLimitReached
                              ? "bg-amber-500/10 border-amber-500/25 text-amber-300 opacity-60 cursor-not-allowed"
                              : isDJ || isDJFree
                                ? "bg-white/5 hover:bg-white/10 border-white/10 text-white"
                                : "bg-indigo-600 hover:bg-indigo-500 border-indigo-500/40 text-white shadow-md shadow-indigo-600/30"
                          }`}
                        >
                          <Plus size={14} />
                          <span>{isQueueLimitReached ? "Queue Full (2/2)" : "Add to Queue"}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </form>

                {inputError && (
                  <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                    <AlertCircle size={14} className="shrink-0 text-rose-400" />
                    <span>{inputError}</span>
                  </div>
                )}

                {searchError && (
                  <div className="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs flex items-center gap-2">
                    <AlertCircle size={14} className="shrink-0 text-amber-400" />
                    <span>{searchError}</span>
                  </div>
                )}

                {/* Search Results List (when not in direct URL mode) */}
                {!detectedVideoId && (
                  <div className="space-y-2">
                    {/* Searching Loader Skeletons */}
                    {isSearching && (
                      <div className="space-y-2">
                        {[1, 2, 3].map((i) => (
                          <div
                            key={i}
                            className="p-2.5 rounded-2xl bg-white/[0.03] border border-white/5 flex items-center gap-3 animate-pulse"
                          >
                            <div className="w-16 h-11 rounded-xl bg-white/10 shrink-0" />
                            <div className="flex-1 space-y-1.5 min-w-0">
                              <div className="h-3 bg-white/10 rounded-md w-3/4" />
                              <div className="h-2.5 bg-white/5 rounded-md w-1/3" />
                            </div>
                            <div className="w-16 h-8 bg-white/10 rounded-xl shrink-0" />
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Results Available */}
                    {!isSearching && searchResults.length > 0 && (
                      <div className="space-y-1.5 max-h-[45dvh] sm:max-h-[340px] overflow-y-auto pr-0.5">
                        <div className="flex items-center justify-between pb-1">
                          <span className="text-[11px] font-semibold text-slate-400">
                            Search Results ({searchResults.length})
                          </span>
                          <span className="text-[10px] text-slate-500">
                            Tap song to play • + to queue
                          </span>
                        </div>

                        {searchResults.map((track) => {
                          const canPlayNow = isDJ || isDJFree;
                          return (
                            <div
                              key={track.id}
                              onClick={() => {
                                if (canPlayNow) handlePlayTrack(track);
                              }}
                              className={`p-2 rounded-2xl bg-white/[0.03] hover:bg-white/[0.07] border border-white/10 flex items-center justify-between gap-2.5 transition-all group ${
                                canPlayNow ? "cursor-pointer active:scale-[0.99]" : ""
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                <div className="relative w-11 h-11 rounded-xl overflow-hidden bg-black shrink-0 border border-white/10">
                                  <img
                                    src={track.thumbnail || `https://img.youtube.com/vi/${track.id}/hqdefault.jpg`}
                                    alt={track.title}
                                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                  />
                                  {canPlayNow && (
                                    <div className="absolute inset-0 bg-black/30 flex items-center justify-center opacity-85 group-hover:opacity-100 transition-opacity">
                                      <Play size={14} className="text-white fill-white drop-shadow" />
                                    </div>
                                  )}
                                </div>

                                <div className="min-w-0 flex-1">
                                  <h5 className="text-xs font-semibold text-white line-clamp-1 group-hover:text-indigo-300 transition-colors leading-snug">
                                    {track.title}
                                  </h5>
                                  <p className="text-[10px] text-slate-400 truncate mt-0.5">
                                    {track.artist || "YouTube Track"}
                                    {track.durationFormatted ? (
                                      <span className={track.isLive ? " text-rose-400 font-semibold" : ""}>
                                        {` • ${track.durationFormatted}`}
                                      </span>
                                    ) : null}
                                  </p>
                                </div>
                              </div>

                              <div
                                className="flex items-center gap-1.5 shrink-0"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {isRegistered && onSaveTrack && (
                                  <button
                                    type="button"
                                    onClick={() => onSaveTrack(track)}
                                    className="w-8 h-8 rounded-xl bg-white/5 hover:bg-indigo-500/20 border border-white/10 hover:border-indigo-500/35 text-slate-300 hover:text-indigo-300 flex items-center justify-center transition-all active:scale-95 cursor-pointer"
                                    title="Save to playlist"
                                  >
                                    <BookmarkPlus size={14} />
                                  </button>
                                )}

                                {canPlayNow && (
                                  <button
                                    type="button"
                                    onClick={() => handlePlayTrack(track)}
                                    className="hidden sm:flex h-8 px-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-[11px] transition-all items-center gap-1 shadow-sm active:scale-95 cursor-pointer"
                                    title="Play Now"
                                  >
                                    <Play size={12} className="fill-current" />
                                    <span>Play</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => handleQueueTrack(track)}
                                  disabled={isQueueLimitReached}
                                  className={`w-8 h-8 sm:w-auto sm:h-8 sm:px-2.5 rounded-xl border text-[11px] font-semibold transition-all flex items-center justify-center gap-1 active:scale-95 cursor-pointer ${
                                    isQueueLimitReached
                                      ? "bg-white/5 text-slate-500 border-white/5 cursor-not-allowed"
                                      : canPlayNow
                                        ? "bg-white/5 hover:bg-white/10 text-slate-200 border-white/10"
                                        : "bg-indigo-600 hover:bg-indigo-500 border-indigo-500/40 text-white shadow-sm"
                                  }`}
                                  title={isQueueLimitReached ? "Queue limit reached (2/2)" : "Add to upcoming songs queue"}
                                >
                                  <Plus size={13} />
                                  <span className="hidden sm:inline">
                                    {isQueueLimitReached ? "Limit (2/2)" : "Queue"}
                                  </span>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* No Results Empty State */}
                    {!isSearching && hasSearched && searchResults.length === 0 && (
                      <div className="text-center py-8 px-4 bg-white/[0.02] rounded-2xl border border-white/5">
                        <Search size={24} className="mx-auto text-slate-500 mb-2" />
                        <p className="text-xs font-semibold text-slate-300">
                          No songs found for &ldquo;{searchQuery}&rdquo;
                        </p>
                        <p className="text-[11px] text-slate-500 mt-1 max-w-xs mx-auto">
                          Try searching by artist name, or paste a direct YouTube video link.
                        </p>
                      </div>
                    )}

                    {/* Quick Inspiration Tags (when query is empty) */}
                    {!searchQuery && !hasSearched && (
                      <div className="pt-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400 mb-2">
                          <Sparkles size={12} className="text-amber-400" />
                          <span>Popular quick searches:</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {QUICK_SEARCH_TAGS.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => handleSelectQuickTag(tag)}
                              className="px-2.5 py-1 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 hover:border-indigo-500/40 text-[11px] text-slate-300 hover:text-white transition-all cursor-pointer active:scale-95 flex items-center gap-1"
                            >
                              <Search size={10} className="text-indigo-400" />
                              <span>{tag}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* 3. Queue Tab */}
            {activeTab === "queue" && (
              <div className="space-y-2.5 animate-in fade-in duration-150">
                <div className="flex items-center justify-between pb-1 border-b border-white/5">
                  <span className="text-xs font-bold text-white flex items-center gap-1.5">
                    <ListMusic size={14} className="text-indigo-400" />
                    <span>Upcoming Songs ({queue.length})</span>
                  </span>

                  {!isDJ && (
                    <span className="text-[10px] text-slate-400">
                      Your songs: <strong className="text-indigo-300">{userQueuedCount}/2</strong>
                    </span>
                  )}
                </div>

                {queue.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 px-4 text-center">
                    <div className="w-12 h-12 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 flex items-center justify-center mb-2.5 shadow-inner">
                      <ListMusic size={22} />
                    </div>
                    <h4 className="text-xs font-bold text-white">Queue is Empty</h4>
                    <p className="text-[11px] text-slate-400 mt-1 max-w-xs">
                      Search for any song or paste a YouTube link to queue music for the room!
                    </p>
                    <div className="flex items-center gap-2 mt-3.5">
                      <button
                        type="button"
                        onClick={() => setActiveTab("youtube")}
                        className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer shadow-md shadow-indigo-600/30"
                      >
                        <Search size={13} />
                        <span>Search & Add Songs</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-[45dvh] sm:max-h-[340px] overflow-y-auto pr-0.5">
                    {queue.map((track, index) => {
                      const isOwner =
                        track.addedByIdentity?.toLowerCase().trim() ===
                        currentIdentity.toLowerCase().trim();
                      const canPlayNow = isDJ || isDJFree;

                      return (
                        <div
                          key={track.queueId || `q-${index}`}
                          onClick={() => {
                            if (canPlayNow) onPlayQueuedTrack(track.queueId);
                          }}
                          className={`p-2 rounded-2xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/10 flex items-center justify-between gap-2 transition-all group ${
                            canPlayNow ? "cursor-pointer active:scale-[0.99]" : ""
                          }`}
                        >
                          {/* Left: Index + Thumbnail + Title */}
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <span className="w-5 text-center text-[11px] font-mono font-bold text-slate-500 shrink-0">
                              {index + 1}
                            </span>

                            <div className="relative w-11 h-11 rounded-xl overflow-hidden bg-black shrink-0 border border-white/10">
                              {track.thumbnail ? (
                                <img
                                  src={track.thumbnail}
                                  alt={track.title}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center text-slate-500">
                                  <Disc3 size={16} />
                                </div>
                              )}
                              {canPlayNow && (
                                <div className="absolute inset-0 bg-black/30 flex items-center justify-center opacity-85 group-hover:opacity-100 transition-opacity">
                                  <Play size={13} className="text-white fill-white drop-shadow" />
                                </div>
                              )}
                            </div>

                            <div className="min-w-0 flex-1">
                              <h5 className="text-xs font-semibold text-white line-clamp-1 leading-snug">
                                {track.title}
                              </h5>
                              <p className="text-[10px] text-slate-400 truncate mt-0.5">
                                {isOwner ? (
                                  <span className="text-indigo-300 font-semibold">Added by you</span>
                                ) : (
                                  <span>By {track.addedByName || "Guest"}</span>
                                )}
                                {track.durationFormatted ? ` • ${track.durationFormatted}` : ""}
                              </p>
                            </div>
                          </div>

                          {/* Right: Save, DJ Play Button & Remove Controls */}
                          <div
                            className="flex items-center gap-1 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {isRegistered && onSaveTrack && (
                              <button
                                type="button"
                                onClick={() => onSaveTrack(track)}
                                className="w-8 h-8 rounded-xl bg-white/5 hover:bg-indigo-500/20 text-slate-300 hover:text-indigo-300 border border-white/10 hover:border-indigo-500/35 transition-all cursor-pointer flex items-center justify-center active:scale-95"
                                title="Save song to my playlist"
                              >
                                <BookmarkPlus size={13} />
                              </button>
                            )}

                            {/* Play button: desktop pill */}
                            {canPlayNow && (
                              <button
                                type="button"
                                onClick={() => onPlayQueuedTrack(track.queueId)}
                                className="hidden sm:flex h-8 px-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold transition-all cursor-pointer items-center gap-1 shadow-sm active:scale-95"
                                title="Play this song now"
                              >
                                <Play size={12} className="fill-current" />
                                <span>Play</span>
                              </button>
                            )}

                            {/* Remove button */}
                            {(isDJ || isOwner || canModerateAux || isDJFree) && (
                              <button
                                type="button"
                                onClick={() => onRemoveFromQueue(track.queueId)}
                                className="w-8 h-8 rounded-xl bg-white/5 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 border border-white/5 hover:border-rose-500/30 transition-all cursor-pointer flex items-center justify-center active:scale-95"
                                title={isOwner ? "Cancel your song" : "Remove from queue"}
                              >
                                <Trash2 size={13} />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* 3. Pass DJ Sub-View */}
            {activeTab === "pass_dj" && isDJ && (
              <div className="space-y-3 animate-in fade-in duration-150">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab("youtube")}
                    className="p-1 rounded-lg bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white"
                  >
                    <ArrowLeft size={14} />
                  </button>
                  <h4 className="text-xs font-bold text-white">
                    Pass DJ Controls to a Friend
                  </h4>
                </div>

                <p className="text-[11px] text-slate-400">
                  Select a participant in this room to hand over DJ control:
                </p>

                <div className="space-y-1.5 max-h-[260px] overflow-y-auto">
                  {otherParticipants.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-500">
                      No other participants currently in the room.
                    </div>
                  ) : (
                    otherParticipants.map((p) => (
                      <button
                        key={p.identity || p.id}
                        type="button"
                        onClick={() => {
                          onPassAux(p.identity || p.id, p.name || p.displayName || "Guest");
                          setActiveTab("youtube");
                        }}
                        className="w-full p-2.5 rounded-xl bg-white/[0.03] hover:bg-white/[0.08] border border-white/10 flex items-center justify-between text-left transition-all cursor-pointer group"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-2 h-2 rounded-full bg-emerald-400" />
                          <span className="text-xs font-bold text-white truncate">
                            {p.name || p.displayName}
                          </span>
                        </div>
                        <span className="text-[10px] font-semibold text-indigo-400 group-hover:text-indigo-300">
                          Make DJ →
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body
  );
}
