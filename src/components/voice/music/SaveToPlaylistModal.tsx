"use client";

import React, { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  BookmarkPlus,
  Check,
  Loader2,
  Plus,
  X,
  Lock,
  Globe,
  Sparkles,
} from "lucide-react";
import { MusicTrack, UserPlaylist } from "@/lib/music-types";
import { PlaylistCoverCollage } from "./PlaylistCoverCollage";

interface SaveToPlaylistModalProps {
  isOpen: boolean;
  track: MusicTrack | null;
  playlists: UserPlaylist[];
  isLoadingPlaylists: boolean;
  onClose: () => void;
  onSaveToPlaylist: (playlistId: string, track: MusicTrack) => Promise<void>;
  onRemoveFromPlaylist: (playlistId: string, videoId: string) => Promise<void>;
  onCreatePlaylistAndSave: (name: string, track: MusicTrack) => Promise<void>;
}

export function SaveToPlaylistModal({
  isOpen,
  track,
  playlists,
  isLoadingPlaylists,
  onClose,
  onSaveToPlaylist,
  onRemoveFromPlaylist,
  onCreatePlaylistAndSave,
}: SaveToPlaylistModalProps) {
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [pendingPlaylistId, setPendingPlaylistId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (isOpen) {
      setFeedback(null);
      setNewPlaylistName("");
    }
  }, [isOpen, track?.id]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen || !track || typeof document === "undefined") return null;

  const handleTogglePlaylist = async (playlist: UserPlaylist) => {
    const alreadySaved = playlist.tracks.some((t) => t.id === track.id);
    setPendingPlaylistId(playlist.id);
    setFeedback(null);
    try {
      if (alreadySaved) {
        await onRemoveFromPlaylist(playlist.id, track.id);
        setFeedback({ type: "success", text: `Removed from "${playlist.name}"` });
      } else {
        await onSaveToPlaylist(playlist.id, track);
        setFeedback({ type: "success", text: `Saved to "${playlist.name}"` });
      }
    } catch (err: any) {
      setFeedback({ type: "error", text: err?.message || "Could not update playlist" });
    } finally {
      setPendingPlaylistId(null);
    }
  };

  const handleQuickCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newPlaylistName.trim();
    if (!clean || isCreating) return;
    setIsCreating(true);
    setFeedback(null);
    try {
      await onCreatePlaylistAndSave(clean, track);
      setNewPlaylistName("");
      setFeedback({ type: "success", text: `Created "${clean}" & saved song!` });
    } catch (err: any) {
      setFeedback({ type: "error", text: err?.message || "Could not create playlist" });
    } finally {
      setIsCreating(false);
    }
  };

  return createPortal(
    <AnimatePresence>
      <div
        className="fixed inset-0 z-[260] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80 backdrop-blur-md"
        onClick={onClose}
      >
        <motion.div
          initial={{ opacity: 0, y: 36, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 36, scale: 0.98 }}
          transition={{ duration: 0.18, ease: "easeOut" }}
          onClick={(e) => e.stopPropagation()}
          className="w-full sm:max-w-md bg-[#0E1017] border border-white/10 rounded-t-[2rem] sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh] pb-4 sm:pb-0"
        >
          {/* Mobile handle */}
          <div className="sm:hidden w-12 h-1 rounded-full bg-white/20 mx-auto mt-2.5 mb-1" />

          {/* Header */}
          <div className="px-4 sm:px-5 py-3.5 border-b border-white/5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shrink-0">
                <BookmarkPlus size={16} />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-white truncate">Save to Playlist</h3>
                <p className="text-[11px] text-slate-400 truncate">
                  Keep this song for instant 1-tap play
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="w-9 h-9 rounded-full bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>

          {/* Track preview pill */}
          <div className="px-4 sm:px-5 py-3 bg-white/[0.02] border-b border-white/5 flex items-center gap-3">
            <div className="w-12 h-9 rounded-lg overflow-hidden bg-black border border-white/10 shrink-0">
              <img
                src={track.thumbnail || `https://img.youtube.com/vi/${track.id}/hqdefault.jpg`}
                alt={track.title}
                className="w-full h-full object-cover"
              />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold text-white truncate">{track.title}</p>
              <p className="text-[10px] text-slate-400 truncate">
                {track.artist || "YouTube Track"}
              </p>
            </div>
          </div>

          {feedback && (
            <div
              className={`px-4 py-2 text-xs font-semibold flex items-center gap-2 border-b ${
                feedback.type === "success"
                  ? "bg-emerald-500/15 border-emerald-500/25 text-emerald-300"
                  : "bg-rose-500/15 border-rose-500/25 text-rose-300"
              }`}
            >
              {feedback.type === "success" && <Check size={14} />}
              <span className="truncate">{feedback.text}</span>
            </div>
          )}

          {/* Playlist Selection List */}
          <div className="p-4 sm:p-5 overflow-y-auto space-y-2.5 max-h-[45vh]">
            {isLoadingPlaylists ? (
              <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 size={16} className="animate-spin text-indigo-400" />
                <span>Loading your playlists...</span>
              </div>
            ) : playlists.length === 0 ? (
              <div className="py-6 px-3 text-center rounded-2xl bg-white/[0.02] border border-white/5">
                <Sparkles size={20} className="mx-auto text-indigo-400 mb-1.5" />
                <p className="text-xs font-semibold text-white">No playlists yet</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Create your first playlist below to save this track.
                </p>
              </div>
            ) : (
              playlists.map((pl) => {
                const isSaved = pl.tracks.some((t) => t.id === track.id);
                const isBusy = pendingPlaylistId === pl.id;

                return (
                  <button
                    key={pl.id}
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleTogglePlaylist(pl)}
                    className={`w-full min-h-[56px] p-2.5 rounded-2xl border flex items-center justify-between gap-3 transition-all text-left cursor-pointer active:scale-[0.99] ${
                      isSaved
                        ? "bg-indigo-600/15 border-indigo-500/40 hover:bg-indigo-600/20"
                        : "bg-white/[0.03] border-white/10 hover:bg-white/[0.06]"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <PlaylistCoverCollage tracks={pl.tracks} size="sm" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold text-white truncate">{pl.name}</span>
                          {pl.isPublic ? (
                            <Globe size={11} className="text-slate-500 shrink-0" />
                          ) : (
                            <Lock size={11} className="text-slate-500 shrink-0" />
                          )}
                        </div>
                        <p className="text-[10px] text-slate-400 mt-0.5">
                          {pl.tracks.length} {pl.tracks.length === 1 ? "song" : "songs"}
                        </p>
                      </div>
                    </div>

                    <div
                      className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                        isSaved
                          ? "bg-indigo-600 text-white"
                          : "bg-white/5 text-slate-400 border border-white/10"
                      }`}
                    >
                      {isBusy ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : isSaved ? (
                        <Check size={15} />
                      ) : (
                        <Plus size={15} />
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Quick-Create New Playlist */}
          <form
            onSubmit={handleQuickCreate}
            className="px-4 sm:px-5 py-3.5 bg-[#090A0E] border-t border-white/5 flex items-center gap-2"
          >
            <input
              type="text"
              value={newPlaylistName}
              onChange={(e) => setNewPlaylistName(e.target.value)}
              placeholder="New playlist name..."
              maxLength={60}
              className="flex-1 min-h-[42px] px-3 py-2 rounded-xl bg-black/50 border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              disabled={!newPlaylistName.trim() || isCreating}
              className="min-h-[42px] px-3 sm:px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shrink-0 active:scale-95"
            >
              {isCreating ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Plus size={14} />
              )}
              <span className="sm:hidden">Save</span>
              <span className="hidden sm:inline">Create & Save</span>
            </button>
          </form>
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body
  );
}
