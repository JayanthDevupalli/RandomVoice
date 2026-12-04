import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  MusicTrack,
  extractYouTubeId,
  extractYouTubePlaylistId,
} from "@/lib/music-types";

export const dynamic = "force-dynamic";

function parseDurationSeconds(durationStr?: string): number {
  if (!durationStr) return 0;
  const parts = durationStr.split(":").map(Number);
  if (parts.some(isNaN)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

// GET /api/music/youtube-meta?url=<youtube-video-or-playlist-url>
export async function GET(request: NextRequest) {
  try {
    const rateLimit = checkRateLimit(`yt_meta:${getClientIp(request)}`, 30, 60_000);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Too many link lookups. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(rateLimit.retryAfterSeconds) } }
      );
    }

    const { searchParams } = new URL(request.url);
    const rawUrl = (searchParams.get("url") || "").trim().slice(0, 500);

    if (!rawUrl) {
      return NextResponse.json({ error: "Missing url parameter" }, { status: 400 });
    }

    const playlistId = extractYouTubePlaylistId(rawUrl)?.slice(0, 64) || null;
    const videoId = extractYouTubeId(rawUrl);

    // 1. Playlist import (when URL has list=... and no explicit videoId, or user explicitly pasted a playlist URL)
    if (playlistId && (!videoId || rawUrl.includes("/playlist?"))) {
      try {
        const ytRes = await fetch(
          `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`,
          {
            headers: {
              "User-Agent":
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
              "Accept-Language": "en-US,en;q=0.9",
            },
            cache: "no-store",
          }
        );

        if (ytRes.ok) {
          const html = await ytRes.text();
          const match =
            html.match(/var ytInitialData = ({.*?});<\/script>/) ||
            html.match(/window\["ytInitialData"\] = ({.*?});<\/script>/);

          if (match && match[1]) {
            const data = JSON.parse(match[1]);
            const playlistTitle =
              data?.metadata?.playlistMetadataRenderer?.title ||
              data?.header?.playlistHeaderRenderer?.title?.simpleText ||
              "Imported YouTube Playlist";

            const tabs = data?.contents?.twoColumnBrowseResultsRenderer?.tabs || [];
            const contents =
              tabs[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]
                ?.itemSectionRenderer?.contents?.[0]?.playlistVideoListRenderer?.contents || [];

            const tracks: MusicTrack[] = [];
            for (const item of contents) {
              const pvr = item?.playlistVideoRenderer;
              if (!pvr?.videoId) continue;
              const title =
                pvr.title?.runs?.map((r: any) => r.text).join("") ||
                pvr.title?.simpleText ||
                `YouTube Track (${pvr.videoId.slice(0, 6)})`;
              const artist =
                pvr.shortBylineText?.runs?.[0]?.text || "YouTube Creator";
              const durationFormatted = pvr.lengthText?.simpleText || "";
              const thumbnail =
                pvr.thumbnail?.thumbnails?.slice(-1)[0]?.url ||
                `https://img.youtube.com/vi/${pvr.videoId}/hqdefault.jpg`;

              tracks.push({
                id: pvr.videoId,
                source: "youtube",
                url: `https://www.youtube.com/watch?v=${pvr.videoId}`,
                title,
                artist,
                thumbnail,
                duration: parseDurationSeconds(durationFormatted),
                durationFormatted: durationFormatted || undefined,
                isLive: false,
              });

              if (tracks.length >= 25) break;
            }

            if (tracks.length > 0) {
              return NextResponse.json({
                type: "playlist",
                title: playlistTitle,
                tracks,
              });
            }
          }
        }
      } catch (err) {
        console.warn("YouTube playlist parse failed:", err);
      }
    }

    // 2. Single video metadata via YouTube oEmbed (fast & reliable)
    if (videoId) {
      const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
      try {
        const oembedRes = await fetch(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
          { cache: "no-store" }
        );
        if (oembedRes.ok) {
          const data = await oembedRes.json();
          const track: MusicTrack = {
            id: videoId,
            source: "youtube",
            url: canonicalUrl,
            title: data.title || `YouTube Track (${videoId.slice(0, 6)})`,
            artist: data.author_name || "YouTube Creator",
            thumbnail: data.thumbnail_url || `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
            isLive: false,
          };
          return NextResponse.json({ type: "video", track });
        }
      } catch {}

      return NextResponse.json({
        type: "video",
        track: {
          id: videoId,
          source: "youtube",
          url: canonicalUrl,
          title: `YouTube Track (${videoId.slice(0, 6)})`,
          artist: "YouTube Creator",
          thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
          isLive: false,
        } satisfies MusicTrack,
      });
    }

    return NextResponse.json({ error: "Could not resolve YouTube link." }, { status: 400 });
  } catch (error) {
    console.error("GET /api/music/youtube-meta error:", error);
    return NextResponse.json({ error: "Failed to resolve YouTube metadata" }, { status: 500 });
  }
}
