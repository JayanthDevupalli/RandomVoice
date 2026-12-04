"use client";

import React from "react";
import { ListMusic } from "lucide-react";
import { UserPlaylistTrack } from "@/lib/music-types";

interface PlaylistCoverCollageProps {
  tracks: UserPlaylistTrack[];
  size?: "sm" | "md" | "lg";
  className?: string;
}

export function PlaylistCoverCollage({
  tracks = [],
  size = "md",
  className = "",
}: PlaylistCoverCollageProps) {
  const uniqueThumbs = Array.from(
    new Set((tracks || []).map((t) => t?.thumbnail).filter(Boolean))
  ).slice(0, 4);

  const sizeClass =
    size === "sm"
      ? "w-11 h-11 rounded-xl"
      : size === "lg"
        ? "w-20 h-20 sm:w-24 sm:h-24 rounded-2xl"
        : "w-14 h-14 rounded-2xl";

  if (uniqueThumbs.length === 0) {
    return (
      <div
        className={`${sizeClass} shrink-0 bg-gradient-to-br from-indigo-600/30 via-violet-600/20 to-slate-900 border border-indigo-500/30 flex items-center justify-center text-indigo-300 select-none shadow-inner ${className}`}
      >
        <ListMusic size={size === "lg" ? 28 : size === "sm" ? 18 : 22} />
      </div>
    );
  }

  if (uniqueThumbs.length < 4) {
    return (
      <div
        className={`${sizeClass} shrink-0 overflow-hidden bg-black border border-white/10 relative shadow-md ${className}`}
      >
        <img
          src={uniqueThumbs[0]}
          alt="Playlist cover"
          className="w-full h-full object-cover"
        />
      </div>
    );
  }

  return (
    <div
      className={`${sizeClass} shrink-0 overflow-hidden bg-black border border-white/10 grid grid-cols-2 grid-rows-2 gap-0.5 shadow-md ${className}`}
    >
      {uniqueThumbs.map((src, idx) => (
        <img
          key={`${src}-${idx}`}
          src={src}
          alt="Track thumbnail"
          className="w-full h-full object-cover"
        />
      ))}
    </div>
  );
}
