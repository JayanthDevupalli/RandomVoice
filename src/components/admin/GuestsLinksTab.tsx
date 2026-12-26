"use client";

import React, { useMemo } from "react";
import Link from "next/link";
import {
  Link2,
  Search,
  X,
  Radio,
  ShieldAlert,
  AlertTriangle,
  ExternalLink,
  Ban,
  Info,
  Clock,
  Monitor,
  Users,
  Lock,
  RefreshCw,
  Fingerprint,
} from "lucide-react";
import { UserAvatar } from "@/components/ui/UserAvatar";
import {
  GuestIdentityLinkRecord,
  LinkConfidenceTier,
  RegisteredAltPair,
} from "@/lib/types";

export interface IdentityLinksStats {
  totalGuests: number;
  inRoomGuests: number;
  highMatches: number;
  mediumMatches: number;
  lowMatches: number;
  unlinkedGuests: number;
  altPairs: number;
  sameRoomConflicts: number;
}

interface GuestsLinksTabProps {
  guests: GuestIdentityLinkRecord[];
  registeredAlts: RegisteredAltPair[];
  stats: IdentityLinksStats;
  migrationRequired: boolean;
  windowParam: "24h" | "7d" | "30d";
  onChangeWindow: (w: "24h" | "7d" | "30d") => void;
  isLoading: boolean;
  onRefresh: () => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  filter: "all" | "in_room" | "high" | "medium" | "low" | "unlinked" | "alts";
  onFilterChange: (
    f: "all" | "in_room" | "high" | "medium" | "low" | "unlinked" | "alts"
  ) => void;
  onRequestSuspendUser: (userId: string, username: string, reason: string) => void;
}

function formatRelative(ts?: string | null): string {
  if (!ts) return "Unknown";
  const ms = Date.parse(ts);
  if (!ms) return "Unknown";
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < 60) return "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function formatTimeDelta(deltaMs: number | null): string {
  if (deltaMs === null || deltaMs < 0) return "";
  const mins = Math.floor(deltaMs / 60_000);
  if (mins < 2) return "Active at same time";
  if (mins < 60) return `${mins}m apart`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h apart`;
  const days = Math.floor(hrs / 24);
  return `${days}d apart`;
}

function confidenceBadge(tier: LinkConfidenceTier | "none") {
  if (tier === "high") {
    return {
      label: "High Match",
      cls: "bg-rose-500/20 text-rose-300 border-rose-500/40",
      dot: "bg-rose-400",
    };
  }
  if (tier === "medium") {
    return {
      label: "Medium Match",
      cls: "bg-amber-500/20 text-amber-300 border-amber-500/35",
      dot: "bg-amber-400",
    };
  }
  if (tier === "low") {
    return {
      label: "Same Network",
      cls: "bg-sky-500/15 text-sky-300 border-sky-500/25",
      dot: "bg-sky-400",
    };
  }
  return {
    label: "Unlinked",
    cls: "bg-white/5 text-slate-400 border-white/10",
    dot: "bg-slate-500",
  };
}

function signalChipClass(key: string): string {
  switch (key) {
    case "device_token":
      return "bg-rose-500/15 text-rose-200 border-rose-500/30";
    case "device_hash":
    case "hw_hash":
      return "bg-amber-500/15 text-amber-200 border-amber-500/30";
    case "same_room":
      return "bg-violet-500/15 text-violet-200 border-violet-500/30";
    case "ip_hash":
      return "bg-sky-500/15 text-sky-200 border-sky-500/30";
    default:
      return "bg-white/5 text-slate-300 border-white/10";
  }
}

export function GuestsLinksTab({
  guests,
  registeredAlts,
  stats,
  migrationRequired,
  windowParam,
  onChangeWindow,
  isLoading,
  onRefresh,
  searchQuery,
  onSearchChange,
  filter,
  onFilterChange,
  onRequestSuspendUser,
}: GuestsLinksTabProps) {
  const filteredGuests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return guests.filter((g) => {
      if (filter === "in_room" && !g.inRoomNow) return false;
      if (filter === "high" && g.topConfidence !== "high") return false;
      if (filter === "medium" && g.topConfidence !== "medium") return false;
      if (filter === "low" && g.topConfidence !== "low") return false;
      if (filter === "unlinked" && g.topConfidence !== "none") return false;
      if (filter === "alts") return false;

      if (!q) return true;
      return (
        g.displayName.toLowerCase().includes(q) ||
        g.guestId.toLowerCase().includes(q) ||
        (g.currentRoomName || "").toLowerCase().includes(q) ||
        (g.uaFamily || "").toLowerCase().includes(q) ||
        g.linkedUsers.some(
          (u) =>
            u.username.toLowerCase().includes(q) ||
            u.displayName.toLowerCase().includes(q)
        )
      );
    });
  }, [guests, filter, searchQuery]);

  const filteredAlts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return registeredAlts.filter((pair) => {
      if (!q) return true;
      return (
        pair.userA.username.toLowerCase().includes(q) ||
        pair.userA.displayName.toLowerCase().includes(q) ||
        pair.userB.username.toLowerCase().includes(q) ||
        pair.userB.displayName.toLowerCase().includes(q)
      );
    });
  }, [registeredAlts, searchQuery]);

  return (
    <div className="space-y-4">
      {/* Privacy & Shared Network Disclaimer + Migration Notice */}
      {migrationRequired && (
        <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-start gap-2.5">
          <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-bold">Database migration recommended for full history</p>
            <p className="text-amber-200/80 leading-relaxed">
              Showing fallback correlations from <code className="text-amber-100">device_sessions</code> (which overwrites prior identity on logout/login). Run{" "}
              <code className="text-amber-100">supabase/migrations/20261226_identity_links.sql</code> in Supabase SQL Editor to enable non-destructive Guest ↔ Registered tracking with separated device token &amp; hardware signals.
            </p>
          </div>
        </div>
      )}

      <div className="p-3 rounded-2xl bg-indigo-950/30 border border-indigo-500/20 text-xs text-indigo-200 flex items-start gap-2">
        <Info size={15} className="text-indigo-400 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <strong>Super Admin Only (Privacy-Safe):</strong> Matches use salted SHA-256 hashes (no raw IPs stored). <strong>High</strong> matches indicate the same browser token or hardware + IP; <strong>Same Network (Low)</strong> can occur on shared Wi-Fi, hostels, colleges, or mobile carrier NAT — do not suspend solely on an IP-only match.
        </p>
      </div>

      {/* Mini Summary KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="bg-[#11121A] border border-white/10 rounded-2xl p-3">
          <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <Radio size={12} className="text-violet-400" />
            <span>Guests In Rooms</span>
          </div>
          <div className="text-xl font-bold text-white mt-0.5">
            {stats.inRoomGuests}
            <span className="text-xs text-slate-500 font-normal ml-1.5">
              / {stats.totalGuests} total
            </span>
          </div>
        </div>

        <div className="bg-[#11121A] border border-rose-500/20 rounded-2xl p-3">
          <div className="text-[11px] text-rose-300/90 flex items-center gap-1.5">
            <Fingerprint size={12} className="text-rose-400" />
            <span>High Confidence</span>
          </div>
          <div className="text-xl font-bold text-rose-300 mt-0.5">
            {stats.highMatches}
          </div>
        </div>

        <div className="bg-[#11121A] border border-amber-500/20 rounded-2xl p-3">
          <div className="text-[11px] text-amber-300/90 flex items-center gap-1.5">
            <Link2 size={12} className="text-amber-400" />
            <span>Medium / Conflicts</span>
          </div>
          <div className="text-xl font-bold text-amber-300 mt-0.5">
            {stats.mediumMatches}
            {stats.sameRoomConflicts > 0 && (
              <span className="text-[10px] font-bold bg-rose-500/20 border border-rose-500/30 text-rose-300 px-1.5 py-0.5 rounded-full ml-1.5 align-middle">
                {stats.sameRoomConflicts} same room
              </span>
            )}
          </div>
        </div>

        <div className="bg-[#11121A] border border-white/10 rounded-2xl p-3">
          <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <Users size={12} className="text-purple-400" />
            <span>Registered Alts</span>
          </div>
          <div className="text-xl font-bold text-purple-300 mt-0.5">
            {stats.altPairs}
          </div>
        </div>
      </div>

      {/* Search, Window Selector & Filter Chips */}
      <div className="bg-[#11121A] border border-white/10 p-3.5 rounded-2xl shadow-md space-y-3">
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search guest name, ID, matched @username, room, or browser..."
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              className="w-full pl-9 pr-8 py-2 bg-black/40 border border-white/10 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
            />
            {searchQuery && (
              <button
                onClick={() => onSearchChange("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 p-0.5 cursor-pointer"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {(["24h", "7d", "30d"] as const).map((w) => (
              <button
                key={w}
                onClick={() => onChangeWindow(w)}
                className={`px-3 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                  windowParam === w
                    ? "bg-indigo-600 text-white"
                    : "bg-black/40 border border-white/10 text-slate-400 hover:text-white"
                }`}
              >
                {w}
              </button>
            ))}
            <button
              onClick={onRefresh}
              disabled={isLoading}
              className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 cursor-pointer disabled:opacity-50"
              title="Refresh identity links"
            >
              <RefreshCw size={14} className={isLoading ? "animate-spin text-indigo-400" : ""} />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar pt-1 border-t border-white/5">
          {(
            [
              { id: "all", label: "All Guests", count: stats.totalGuests },
              { id: "in_room", label: "In Room Now", count: stats.inRoomGuests },
              { id: "high", label: "High Match", count: stats.highMatches },
              { id: "medium", label: "Medium", count: stats.mediumMatches },
              { id: "low", label: "Same Network", count: stats.lowMatches },
              { id: "unlinked", label: "Unlinked", count: stats.unlinkedGuests },
              { id: "alts", label: "Alt Accounts", count: stats.altPairs },
            ] as const
          ).map((chip) => (
            <button
              key={chip.id}
              onClick={() => onFilterChange(chip.id)}
              className={`px-2.5 py-1 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer shrink-0 flex items-center gap-1.5 ${
                filter === chip.id
                  ? chip.id === "high"
                    ? "bg-rose-600 text-white"
                    : chip.id === "medium"
                    ? "bg-amber-600 text-white"
                    : chip.id === "alts"
                    ? "bg-purple-600 text-white"
                    : "bg-indigo-600 text-white"
                  : "bg-black/30 text-slate-400 hover:text-slate-200"
              }`}
            >
              <span>{chip.label}</span>
              <span
                className={`text-[10px] px-1.5 rounded-full ${
                  filter === chip.id ? "bg-white/20 text-white" : "bg-white/5 text-slate-500"
                }`}
              >
                {chip.count}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Loading State */}
      {isLoading && guests.length === 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-36 rounded-2xl bg-[#11121A] border border-white/5 animate-pulse" />
          ))}
        </div>
      )}

      {/* Alt Accounts View */}
      {filter === "alts" && (
        <div className="space-y-3">
          {filteredAlts.length === 0 ? (
            <div className="p-10 rounded-2xl bg-[#11121A] border border-white/5 text-center text-xs text-slate-500">
              No high/medium-confidence registered alt account pairs detected in the last {windowParam}.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredAlts.map((pair) => {
                const badge = confidenceBadge(pair.confidence);
                return (
                  <div
                    key={pair.pairKey}
                    className="bg-[#11121A] border border-purple-500/25 rounded-2xl p-4 space-y-3 shadow-lg"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold border ${badge.cls}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${badge.dot}`} />
                        {badge.label} • {pair.score}%
                      </span>
                      {pair.timeDeltaMs !== null && (
                        <span className="text-[10px] text-slate-400 flex items-center gap-1">
                          <Clock size={10} />
                          {formatTimeDelta(pair.timeDeltaMs)}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      {[pair.userA, pair.userB].map((u) => (
                        <Link
                          key={u.id}
                          href={`/profile/${u.id}`}
                          className="flex items-center gap-2 p-2.5 rounded-xl bg-black/40 border border-white/5 hover:border-purple-500/40 transition-colors min-w-0"
                        >
                          <UserAvatar avatar={u.avatar || "user"} color="#8B5CF6" size="sm" className="!rounded-full shrink-0" />
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-white truncate">{u.displayName}</div>
                            <div className="text-[10px] text-indigo-300 truncate">@{u.username}</div>
                            {u.isBanned && (
                              <span className="text-[9px] font-bold text-rose-400">Suspended</span>
                            )}
                          </div>
                        </Link>
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      {pair.signals.map((sig, i) => (
                        <span
                          key={i}
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${signalChipClass(sig.key)}`}
                        >
                          {sig.label}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Guests List */}
      {filter !== "alts" && !isLoading && filteredGuests.length === 0 && (
        <div className="p-10 rounded-2xl bg-[#11121A] border border-white/5 text-center text-xs text-slate-500">
          No guest sessions match this filter in the last {windowParam}.
        </div>
      )}

      {filter !== "alts" && filteredGuests.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          {filteredGuests.map((g) => {
            const topBadge = confidenceBadge(g.topConfidence);
            const borderCls = g.hasSameRoomConflict
              ? "border-rose-500/50 shadow-[0_0_20px_rgba(244,63,94,0.12)]"
              : g.isLinkedToBanned
              ? "border-amber-500/40"
              : g.topConfidence === "high"
              ? "border-rose-500/25"
              : g.topConfidence === "medium"
              ? "border-amber-500/20"
              : "border-white/10";

            return (
              <div
                key={g.guestId}
                className={`bg-[#11121A] border ${borderCls} rounded-2xl p-4 space-y-3 shadow-lg flex flex-col justify-between`}
              >
                {/* Guest Header */}
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-full bg-slate-800 border border-white/10 flex items-center justify-center text-slate-300 text-xs font-bold shrink-0">
                        {(g.displayName || "G").slice(0, 1).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-bold text-white truncate max-w-[160px]">
                            {g.displayName}
                          </span>
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/25">
                            Guest
                          </span>
                          {g.isLinkedToBanned && (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/35">
                              ⚠ Matches Suspended
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono truncate">
                          {g.guestId.length > 26 ? `${g.guestId.slice(0, 26)}…` : g.guestId}
                        </div>
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${topBadge.cls}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${topBadge.dot}`} />
                      {topBadge.label}
                      {g.topScore > 0 ? ` • ${g.topScore}%` : ""}
                    </span>
                  </div>

                  {/* Metadata Strip */}
                  <div className="flex items-center gap-2 flex-wrap text-[10px] text-slate-400">
                    {g.inRoomNow && g.currentRoomId ? (
                      <Link
                        href={`/junction/${g.currentRoomId}`}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-500/15 border border-violet-500/35 text-violet-200 font-semibold hover:bg-violet-500/25"
                      >
                        <Radio size={10} className="animate-pulse" />
                        <span>In Room: {g.currentRoomName || "Room"}</span>
                        {g.currentRoomIsLocked && <Lock size={9} className="text-amber-300" />}
                      </Link>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/5 border border-white/5 text-slate-400">
                        <Clock size={10} />
                        Seen {formatRelative(g.lastSeenAt)}
                      </span>
                    )}

                    {g.uaFamily && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/5 border border-white/5">
                        <Monitor size={10} />
                        {g.uaFamily}
                      </span>
                    )}

                    <span className="text-slate-500">
                      {g.seenCount} {g.seenCount === 1 ? "visit" : "visits"}
                    </span>
                  </div>

                  {g.hasSameRoomConflict && (
                    <div className="px-2.5 py-1.5 rounded-xl bg-rose-950/40 border border-rose-500/35 text-[11px] text-rose-200 flex items-center gap-1.5">
                      <ShieldAlert size={13} className="text-rose-400 shrink-0" />
                      <span>
                        <strong>Same-room alert:</strong> Linked registered account is in this exact room right now!
                      </span>
                    </div>
                  )}

                  {/* Linked Registered Candidates */}
                  {g.linkedUsers.length === 0 ? (
                    <div className="p-2.5 rounded-xl bg-black/30 border border-white/5 text-[11px] text-slate-500 italic">
                      No registered accounts matched this guest&apos;s device or network in the last {windowParam}.
                    </div>
                  ) : (
                    <div className="space-y-2 pt-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Linked Registered Account{g.linkedUsers.length > 1 ? "s" : ""}
                      </div>
                      {g.linkedUsers.map((lu) => {
                        const b = confidenceBadge(lu.confidence);
                        return (
                          <div
                            key={lu.userId}
                            className="p-2.5 rounded-xl bg-black/40 border border-white/5 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <Link
                                href={`/profile/${lu.userId}`}
                                className="flex items-center gap-2 min-w-0 group"
                              >
                                <UserAvatar
                                  avatar={lu.avatar || "user"}
                                  color="#6366F1"
                                  size="sm"
                                  className="!rounded-full shrink-0"
                                />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="text-xs font-bold text-white group-hover:text-indigo-300 truncate max-w-[130px]">
                                      {lu.displayName}
                                    </span>
                                    <span className="text-[10px] text-indigo-300 flex items-center gap-0.5 truncate">
                                      @{lu.username}
                                      <ExternalLink size={9} />
                                    </span>
                                    {lu.isBanned && (
                                      <span className="text-[9px] font-bold px-1 py-0.2 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30">
                                        Suspended
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[10px] text-slate-500 flex items-center gap-1.5 flex-wrap">
                                    <span>Seen {formatRelative(lu.lastSeenAt)}</span>
                                    {lu.timeDeltaMs !== null && (
                                      <span>• {formatTimeDelta(lu.timeDeltaMs)}</span>
                                    )}
                                    {lu.userUaFamily && <span>• {lu.userUaFamily}</span>}
                                  </div>
                                </div>
                              </Link>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[9px] font-bold border ${b.cls}`}
                                >
                                  {lu.score}%
                                </span>
                                {!lu.isBanned &&
                                  lu.role !== "super_admin" &&
                                  (lu.confidence === "high" || lu.confidence === "medium") && (
                                    <button
                                      onClick={() =>
                                        onRequestSuspendUser(
                                          lu.userId,
                                          lu.username,
                                          `Linked guest stalking/evasion (${g.displayName} • ${lu.score}% ${lu.confidence} match)`
                                        )
                                      }
                                      className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/25 border border-rose-500/25 text-rose-300 cursor-pointer"
                                      title={`Suspend @${lu.username}`}
                                    >
                                      <Ban size={11} />
                                    </button>
                                  )}
                              </div>
                            </div>

                            <div className="flex items-center gap-1 flex-wrap">
                              {lu.signals.map((sig, idx) => (
                                <span
                                  key={idx}
                                  className={`text-[9px] font-semibold px-1.5 py-0.5 rounded-full border ${signalChipClass(sig.key)}`}
                                >
                                  {sig.label}
                                </span>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
