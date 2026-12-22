"use client";

import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Disc3,
  Headphones,
  Maximize2,
  Minimize2,
  Sparkles,
  X,
  ExternalLink,
  ListMusic,
  Square,
  Plus,
  AlertCircle,
  Volume1,
  BookmarkPlus,
} from "lucide-react";
import { MusicTrack, RoomMusicState } from "@/lib/music-types";
import { JunctionParticipant } from "@/lib/types";

interface MusicDeckProps {
  musicState: RoomMusicState;
  participants?: JunctionParticipant[];
  currentIdentity: string;
  currentName: string;
  canModerateAux?: boolean;
  isExpanded: boolean;
  isDeafened?: boolean;
  isRoomMinimized?: boolean;
  isRegistered?: boolean;
  hasJoinedMusic?: boolean;
  onJoinMusic?: () => void;
  onLeaveMusic?: () => void;
  onToggleExpand: () => void;
  onOpenMusicModal: (tab?: "playlists" | "youtube" | "queue") => void;
  onSaveTrack?: (track: MusicTrack) => void;
  onTogglePlayback: (isPlaying: boolean, currentSeek: number) => void;
  onSeek: (seekTime: number) => void;
  onReleaseAux: () => void;
  onClaimAux: () => void;
  onStopMusic: () => void;
  onHeartbeatSync?: (liveSeek: number) => void;
  onAutoAdvanceQueue?: () => void;
}

declare global {
  interface Window {
    YT: any;
    onYouTubeIframeAPIReady: any;
  }
}

export const MusicDeck = React.memo(function MusicDeck({
  musicState,
  participants = [],
  currentIdentity,
  currentName,
  canModerateAux = false,
  isExpanded,
  isDeafened = false,
  isRoomMinimized = false,
  isRegistered = false,
  hasJoinedMusic = true,
  onJoinMusic,
  onLeaveMusic,
  onToggleExpand,
  onOpenMusicModal,
  onSaveTrack,
  onTogglePlayback,
  onSeek,
  onReleaseAux,
  onClaimAux,
  onStopMusic,
  onHeartbeatSync,
  onAutoAdvanceQueue,
}: MusicDeckProps) {
  // Local volume control (0-100) and mute
  const [localVolume, setLocalVolume] = useState<number>(() => {
    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("yapclub_music_volume");
      return stored ? Number(stored) : 75;
    }
    return 75;
  });
  const [isLocalMuted, setIsLocalMuted] = useState<boolean>(false);
  const [isVolumeSliderOpen, setIsVolumeSliderOpen] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [playbackNotice, setPlaybackNotice] = useState<string | null>(null);

  // YouTube player state
  const playerRef = useRef<any>(null);
  const playerHostWrapperRef = useRef<HTMLDivElement | null>(null);
  const activeVideoIdRef = useRef<string>("");
  const activeTrackObjRef = useRef<MusicTrack | null>(null);
  const musicStateRef = useRef(musicState);
  musicStateRef.current = musicState;
  const hasJoinedMusicRef = useRef(hasJoinedMusic);
  hasJoinedMusicRef.current = hasJoinedMusic;
  const localVolumeRef = useRef(localVolume);
  localVolumeRef.current = localVolume;
  const initRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoplayCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoplayRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSeekTimeRef = useRef<number>(0);
  const trackTransitionUntilRef = useRef<number>(0);
  const justLoadedTrackRef = useRef<boolean>(false);
  const lastEndedKeyRef = useRef<string>("");
  const onTogglePlaybackRef = useRef(onTogglePlayback);
  onTogglePlaybackRef.current = onTogglePlayback;
  const onHeartbeatSyncRef = useRef(onHeartbeatSync);
  onHeartbeatSyncRef.current = onHeartbeatSync;
  const onAutoAdvanceQueueRef = useRef(onAutoAdvanceQueue);
  onAutoAdvanceQueueRef.current = onAutoAdvanceQueue;
  const [isPlayerReady, setIsPlayerReady] = useState(false);
  const isPlayerReadyRef = useRef(false);
  isPlayerReadyRef.current = isPlayerReady;
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const progressIntervalRef = useRef<NodeJS.Timeout | null>(null);

  const isAuxHolder =
    Boolean(musicState.auxHolderIdentity) &&
    musicState.auxHolderIdentity?.toLowerCase().trim() === currentIdentity.toLowerCase().trim();

  // Verify if the recorded AUX holder is actually present in the room
  const isHolderPresent = useMemo(() => {
    if (!musicState.auxHolderIdentity && !musicState.auxHolderName) return false;
    if (isAuxHolder) return true;
    const cleanHolderId = (musicState.auxHolderIdentity || "").toLowerCase().trim();
    const cleanHolderName = (musicState.auxHolderName || "").toLowerCase().trim();

    return (participants || []).some((p) => {
      const pIdent = (p.identity || "").toLowerCase().trim();
      const pId = (p.id || "").toLowerCase().trim();
      const pName = (p.name || p.displayName || "").toLowerCase().trim();
      return (
        (cleanHolderId && (pIdent === cleanHolderId || pId === cleanHolderId)) ||
        (cleanHolderName && (pName === cleanHolderName || pIdent === cleanHolderName))
      );
    });
  }, [musicState.auxHolderIdentity, musicState.auxHolderName, isAuxHolder, participants]);

  // If nobody holds AUX or the holder left the room, AUX cord is open for anyone
  const isAuxFree = !musicState.auxHolderIdentity || !isHolderPresent;
  const canControlPlayback = isAuxHolder || isAuxFree || canModerateAux;

  const isAuxHolderRef = useRef(isAuxHolder);
  isAuxHolderRef.current = isAuxHolder;
  const isAuxFreeRef = useRef(isAuxFree);
  isAuxFreeRef.current = isAuxFree;
  const canControlPlaybackRef = useRef(canControlPlayback);
  canControlPlaybackRef.current = canControlPlayback;

  // Persist volume in local storage
  const handleVolumeChange = (newVol: number) => {
    setLocalVolume(newVol);
    if (isLocalMuted && newVol > 0) setIsLocalMuted(false);
    try {
      localStorage.setItem("yapclub_music_volume", String(newVol));
    } catch {}
  };

  const toggleMute = () => {
    setIsLocalMuted((prev) => !prev);
  };

  // Effective muted state (local mute OR room deafened)
  const isEffectiveMuted = isLocalMuted || isDeafened;
  const isEffectiveMutedRef = useRef(isEffectiveMuted);
  isEffectiveMutedRef.current = isEffectiveMuted;

  // Sync volume to YouTube Player
  useEffect(() => {
    if (playerRef.current && isPlayerReady) {
      try {
        if (typeof playerRef.current.setVolume === "function") {
          playerRef.current.setVolume(isEffectiveMuted ? 0 : localVolume);
        }
        if (typeof playerRef.current.isMuted === "function") {
          if (isEffectiveMuted) {
            playerRef.current.mute();
          } else {
            playerRef.current.unMute();
          }
        }
      } catch (e) {}
    }
  }, [localVolume, isEffectiveMuted, isPlayerReady]);

  // Load YouTube IFrame API script once safely
  useEffect(() => {
    if (typeof window === "undefined") return;

    if (!window.YT) {
      const existingScript = document.getElementById("yapclub_yt_iframe_api");
      if (!existingScript) {
        const tag = document.createElement("script");
        tag.id = "yapclub_yt_iframe_api";
        tag.src = "https://www.youtube.com/iframe_api";
        const firstScriptTag = document.getElementsByTagName("script")[0];
        firstScriptTag?.parentNode?.insertBefore(tag, firstScriptTag);
      }
    }
  }, []);

  const videoId = musicState.isActive && musicState.currentTrack?.id ? musicState.currentTrack.id : "";

  const clearAutoplayCheck = useCallback(() => {
    if (autoplayCheckTimerRef.current) {
      clearTimeout(autoplayCheckTimerRef.current);
      autoplayCheckTimerRef.current = null;
    }
    if (autoplayRetryTimerRef.current) {
      clearTimeout(autoplayRetryTimerRef.current);
      autoplayRetryTimerRef.current = null;
    }
  }, []);

  const triggerAutoAdvance = useCallback(() => {
    const latestState = musicStateRef.current;
    const currentId = latestState.currentTrack?.id || "";
    const instanceKey = `${currentId}_${latestState.lastSyncTime || 0}`;
    if (!currentId || lastEndedKeyRef.current === instanceKey) return;
    if (!(isAuxHolderRef.current || isAuxFreeRef.current)) return;

    lastEndedKeyRef.current = instanceKey;
    clearAutoplayCheck();

    if (onAutoAdvanceQueueRef.current) {
      onAutoAdvanceQueueRef.current();
    } else {
      onTogglePlaybackRef.current(false, 0);
    }
  }, [clearAutoplayCheck]);

  const scheduleAutoplayCheck = useCallback((target: any) => {
    clearAutoplayCheck();
    autoplayCheckTimerRef.current = setTimeout(() => {
      try {
        if (!musicStateRef.current.isPlaying || !hasJoinedMusicRef.current) return;
        const pState = target?.getPlayerState?.();
        // YT.PlayerState: -1=UNSTARTED, 0=ENDED, 1=PLAYING, 2=PAUSED, 3=BUFFERING, 5=CUED
        if (pState === 5 || pState === 2) {
          // Gently retry playVideo once (YouTube often enters CUED=5 on loadVideoById transitions)
          try {
            target?.playVideo?.();
          } catch {}
          autoplayRetryTimerRef.current = setTimeout(() => {
            try {
              if (!musicStateRef.current.isPlaying || !hasJoinedMusicRef.current) return;
              const nextState = target?.getPlayerState?.();
              if (nextState === -1 || nextState === 5 || nextState === 2) {
                setAutoplayBlocked(true);
              }
            } catch {}
          }, 1200);
        } else if (pState === -1) {
          setAutoplayBlocked(true);
        }
      } catch {}
    }, 2200);
  }, [clearAutoplayCheck]);

  // Destroy YouTube player cleanly on component unmount
  useEffect(() => {
    return () => {
      clearAutoplayCheck();
      if (initRetryTimerRef.current) {
        clearTimeout(initRetryTimerRef.current);
        initRetryTimerRef.current = null;
      }
      if (playerRef.current) {
        try {
          playerRef.current.destroy();
        } catch {}
        playerRef.current = null;
      }
    };
  }, [clearAutoplayCheck]);

  // Initialize or update YouTube Player ONLY when track or hasJoinedMusic changes
  // (Never recreate/destroy on heartbeats, volume, mute, or play/pause updates!)
  useEffect(() => {
    if (initRetryTimerRef.current) {
      clearTimeout(initRetryTimerRef.current);
      initRetryTimerRef.current = null;
    }

    // If user hasn't joined music (opt-in) or there is no active track, do NOT run audio
    if (!videoId || !hasJoinedMusic) {
      clearAutoplayCheck();
      setAutoplayBlocked(false);
      if (!videoId) {
        setCurrentTime(0);
        setDuration(0);
      }
      if (playerRef.current) {
        try {
          playerRef.current.pauseVideo?.();
        } catch {}
        if (!hasJoinedMusic) {
          try {
            playerRef.current.destroy?.();
          } catch {}
          playerRef.current = null;
          setIsPlayerReady(false);
          isPlayerReadyRef.current = false;
          activeVideoIdRef.current = "";
          activeTrackObjRef.current = null;
        }
      }
      if (!videoId) {
        activeVideoIdRef.current = "";
        activeTrackObjRef.current = null;
        lastEndedKeyRef.current = "";
      }
      return;
    }

    let destroyed = false;

    // If player already exists and is ready, smoothly load new video (or restart same videoId if re-queued)
    if (playerRef.current && typeof playerRef.current.loadVideoById === "function" && activeVideoIdRef.current) {
      if (!isPlayerReadyRef.current) {
        // Player is still booting; onReady will inspect musicStateRef and load the latest track
        return;
      }

      const isDifferentVideo = activeVideoIdRef.current !== videoId;
      const isNewTrackInstance = activeTrackObjRef.current !== musicState.currentTrack;

      if (isDifferentVideo || isNewTrackInstance) {
        activeVideoIdRef.current = videoId;
        activeTrackObjRef.current = musicState.currentTrack;
        lastEndedKeyRef.current = "";
        trackTransitionUntilRef.current = Date.now() + 2500;
        justLoadedTrackRef.current = true;

        const latestState = musicStateRef.current;
        const isLive = Boolean(latestState.currentTrack?.isLive);
        const now = Date.now();
        const elapsed = latestState.isPlaying
          ? (now - (latestState.lastSyncTime || now)) / 1000
          : 0;
        const expectedTime = Math.max(0, (latestState.seekTime || 0) + elapsed);

        try {
          setAutoplayBlocked(false);
          if (isLive) {
            playerRef.current.loadVideoById({ videoId });
          } else {
            playerRef.current.loadVideoById({ videoId, startSeconds: expectedTime });
          }
          if (!latestState.isPlaying) {
            playerRef.current.pauseVideo?.();
          } else {
            scheduleAutoplayCheck(playerRef.current);
          }
        } catch (err) {
          console.warn("Smooth video load notice:", err);
        }
      }
      return;
    }

    // First-time player initialization (or re-init after leaving/rejoining music)
    const initPlayer = () => {
      if (destroyed) return;
      if (!window.YT || !window.YT.Player) {
        initRetryTimerRef.current = setTimeout(initPlayer, 150);
        return;
      }

      const wrapper = playerHostWrapperRef.current;
      if (!wrapper || destroyed) return;

      try {
        if (playerRef.current) {
          try {
            playerRef.current.destroy();
          } catch {}
          playerRef.current = null;
        }

        // Always mount a fresh host element so YT.Player never hits a stale/replaced DOM node
        wrapper.innerHTML = "";
        const hostEl = document.createElement("div");
        hostEl.id = "yapclub_yt_player_host";
        hostEl.className = "w-full h-full";
        wrapper.appendChild(hostEl);

        activeVideoIdRef.current = videoId;
        activeTrackObjRef.current = musicStateRef.current.currentTrack;
        lastEndedKeyRef.current = "";
        trackTransitionUntilRef.current = Date.now() + 2500;
        justLoadedTrackRef.current = true;
        setIsPlayerReady(false);
        isPlayerReadyRef.current = false;

        playerRef.current = new window.YT.Player(hostEl, {
          videoId,
          playerVars: {
            autoplay: musicStateRef.current.isPlaying ? 1 : 0,
            controls: 1,
            modestbranding: 1,
            rel: 0,
            playsinline: 1,
            enablejsapi: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: (event: any) => {
              if (destroyed) return;
              isPlayerReadyRef.current = true;
              setIsPlayerReady(true);
              const target = event.target;
              const latestState = musicStateRef.current;
              const muted = isEffectiveMutedRef.current;
              const vol = localVolumeRef.current;

              try {
                target.setVolume(muted ? 0 : vol);
                if (muted) target.mute();
                else target.unMute();
              } catch {}

              const latestVideoId = latestState.currentTrack?.id || "";
              const isLive = Boolean(latestState.currentTrack?.isLive);

              if (latestVideoId && latestVideoId !== activeVideoIdRef.current) {
                activeVideoIdRef.current = latestVideoId;
                activeTrackObjRef.current = latestState.currentTrack;
                trackTransitionUntilRef.current = Date.now() + 2500;
                try {
                  if (isLive) {
                    target.loadVideoById({ videoId: latestVideoId });
                  } else {
                    const now = Date.now();
                    const elapsed = latestState.isPlaying
                      ? (now - (latestState.lastSyncTime || now)) / 1000
                      : 0;
                    const expectedTime = Math.max(0, (latestState.seekTime || 0) + elapsed);
                    target.loadVideoById({ videoId: latestVideoId, startSeconds: expectedTime });
                    lastSeekTimeRef.current = now;
                  }
                  if (latestState.isPlaying) {
                    scheduleAutoplayCheck(target);
                  } else {
                    target.pauseVideo?.();
                  }
                } catch {}
                return;
              }

              if (isLive) {
                try {
                  const dur = target.getDuration?.() || 0;
                  if (dur > 0) target.seekTo(dur, true);
                } catch {}
              } else {
                const now = Date.now();
                const elapsed = latestState.isPlaying
                  ? (now - (latestState.lastSyncTime || now)) / 1000
                  : 0;
                const expectedTime = Math.max(0, (latestState.seekTime || 0) + elapsed);
                try {
                  if (expectedTime > 0.5) {
                    target.seekTo(expectedTime, true);
                    lastSeekTimeRef.current = now;
                  }
                } catch {}
              }

              if (latestState.isPlaying) {
                trackTransitionUntilRef.current = Date.now() + 2000;
                try {
                  target.playVideo();
                  scheduleAutoplayCheck(target);
                } catch {
                  setAutoplayBlocked(true);
                }
              } else {
                try {
                  target.pauseVideo();
                } catch {}
              }

              try {
                setDuration(target.getDuration() || 0);
              } catch {}
            },
            onStateChange: (event: any) => {
              if (destroyed) return;
              // YT.PlayerState: -1=UNSTARTED, 0=ENDED, 1=PLAYING, 2=PAUSED, 3=BUFFERING, 5=CUED
              const state = event.data;
              const target = event.target;
              const currentPos = target?.getCurrentTime?.() || 0;
              const dur = target?.getDuration?.() || 0;
              const latestState = musicStateRef.current;

              if (state === 0) {
                triggerAutoAdvance();
              } else if (state === 5) {
                // YouTube often lands in CUED (5) after loadVideoById on mobile/background tabs
                if (latestState.isPlaying && hasJoinedMusicRef.current) {
                  try {
                    target?.playVideo?.();
                    scheduleAutoplayCheck(target);
                  } catch {}
                }
              } else if (state === 1) {
                clearAutoplayCheck();
                setAutoplayBlocked(false);
                if (dur > 0) {
                  setDuration(dur);
                }
                if (
                  isAuxHolderRef.current &&
                  !latestState.isPlaying &&
                  Date.now() >= trackTransitionUntilRef.current
                ) {
                  onTogglePlaybackRef.current(true, currentPos);
                }
              } else if (state === 2) {
                // If YouTube paused right at the end of a non-live track instead of emitting ENDED(0), advance!
                if (!latestState.currentTrack?.isLive && dur > 5 && currentPos >= dur - 0.8) {
                  triggerAutoAdvance();
                  return;
                }

                // Ignore transient PAUSED events emitted during track loads or while tab is backgrounded
                const inTransition = Date.now() < trackTransitionUntilRef.current;
                const isTabHidden = typeof document !== "undefined" && document.hidden;
                if (inTransition || isTabHidden) {
                  if (latestState.isPlaying && hasJoinedMusicRef.current) {
                    try {
                      target?.playVideo?.();
                    } catch {}
                  }
                  return;
                }

                if (isAuxHolderRef.current && latestState.isPlaying && currentPos > 0.5) {
                  onTogglePlaybackRef.current(false, currentPos);
                }
              }
            },
            onError: (event: any) => {
              if (destroyed) return;
              const code = event.data;
              console.warn("YouTube player error code:", code);
              if (code === 100 || code === 101 || code === 150) {
                const canAdvance = isAuxHolderRef.current || isAuxFreeRef.current;
                setPlaybackNotice(
                  canAdvance
                    ? "This track is restricted by YouTube publisher for embeds. Skipping..."
                    : "This track couldn't be played on your device (embed restricted)."
                );
                setTimeout(() => setPlaybackNotice(null), 4000);
                if (canAdvance) {
                  setTimeout(() => {
                    triggerAutoAdvance();
                  }, 1200);
                }
              }
            },
          },
        });
      } catch (err) {
        console.warn("Error initializing YouTube Player:", err);
      }
    };

    initPlayer();

    return () => {
      destroyed = true;
      if (initRetryTimerRef.current) {
        clearTimeout(initRetryTimerRef.current);
        initRetryTimerRef.current = null;
      }
      clearAutoplayCheck();
    };
  }, [videoId, musicState.currentTrack, hasJoinedMusic, clearAutoplayCheck, scheduleAutoplayCheck, triggerAutoAdvance]);

  // Synchronize playback state changes from room
  useEffect(() => {
    if (!playerRef.current || !isPlayerReady || !hasJoinedMusic) return;

    // Avoid firing redundant playVideo() on the exact render where loadVideoById() was just called
    if (justLoadedTrackRef.current) {
      justLoadedTrackRef.current = false;
      if (!musicState.isPlaying) {
        try {
          clearAutoplayCheck();
          setAutoplayBlocked(false);
          playerRef.current.pauseVideo();
        } catch {}
      }
      return;
    }

    try {
      if (musicState.isPlaying) {
        const pState = playerRef.current.getPlayerState?.();
        if (pState !== 1 && pState !== 3) {
          playerRef.current.playVideo();
          scheduleAutoplayCheck(playerRef.current);
        }
      } else {
        clearAutoplayCheck();
        setAutoplayBlocked(false);
        playerRef.current.pauseVideo();
      }

      // Gentle drift correction for listeners ONLY when actively playing (never during buffering/unstarted)
      if (!isAuxHolder && !musicState.currentTrack?.isLive) {
        const pState = playerRef.current.getPlayerState?.();
        if (pState === 1) {
          const now = Date.now();
          const elapsed = musicState.isPlaying
            ? (now - (musicState.lastSyncTime || now)) / 1000
            : 0;
          const expectedTime = Math.max(0, (musicState.seekTime || 0) + elapsed);
          const actualTime = playerRef.current.getCurrentTime?.() || 0;

          if (Math.abs(actualTime - expectedTime) > 2.5 && now - lastSeekTimeRef.current > 4500) {
            playerRef.current.seekTo(expectedTime, true);
            lastSeekTimeRef.current = now;
          }
        }
      }
    } catch (e) {}
  }, [musicState.isPlaying, musicState.seekTime, musicState.lastSyncTime, isPlayerReady, isAuxHolder, musicState.currentTrack?.isLive, hasJoinedMusic, scheduleAutoplayCheck, clearAutoplayCheck]);

  // Periodic heartbeat broadcast from AUX holder to all peers (every 3 seconds)
  useEffect(() => {
    if (!isAuxHolder || !musicState.isPlaying || !isPlayerReady || !hasJoinedMusic) return;

    const heartbeatTimer = setInterval(() => {
      if (playerRef.current && typeof playerRef.current.getCurrentTime === "function") {
        try {
          const liveSec = playerRef.current.getCurrentTime() || 0;
          onHeartbeatSyncRef.current?.(liveSec);
        } catch {}
      }
    }, 3000);

    return () => clearInterval(heartbeatTimer);
  }, [isAuxHolder, musicState.isPlaying, isPlayerReady, hasJoinedMusic]);

  // Track progress ticker, background end-of-track fallback, & continuous listener drift correction (every 1000ms)
  useEffect(() => {
    if (progressIntervalRef.current) clearInterval(progressIntervalRef.current);

    if (musicState.isPlaying && isPlayerReady && hasJoinedMusic) {
      progressIntervalRef.current = setInterval(() => {
        if (!playerRef.current) return;
        try {
          const current = playerRef.current.getCurrentTime?.() || 0;
          const dur = playerRef.current.getDuration?.() || 0;
          const pState = playerRef.current.getPlayerState?.();
          if (typeof document === "undefined" || !document.hidden) {
            setCurrentTime(current);
            if (dur > 0) setDuration(dur);
          }

          const isLive = Boolean(musicState.currentTrack?.isLive);

          // Fallback end-of-track & transition recovery (works even if tab is hidden or screen is off)
          if ((isAuxHolder || isAuxFree) && !isLive) {
            if (pState === 0 || (dur > 5 && current >= dur - 0.35 && pState !== 1 && pState !== 3)) {
              triggerAutoAdvance();
              return;
            }
            if (pState === 5 || (pState === 2 && Date.now() < trackTransitionUntilRef.current)) {
              playerRef.current.playVideo?.();
            }
          }

          // Listeners: Only drift-correct when actively PLAYING (state === 1) with cooldown
          if (!isAuxHolder && pState === 1) {
            const now = Date.now();
            if (isLive) {
              if (dur > 0 && dur - current > 6 && now - lastSeekTimeRef.current > 4500) {
                playerRef.current.seekTo(dur, true);
                lastSeekTimeRef.current = now;
              }
            } else {
              const elapsed = (now - (musicState.lastSyncTime || now)) / 1000;
              const expectedTime = Math.max(0, (musicState.seekTime || 0) + elapsed);
              if (Math.abs(current - expectedTime) > 2.5 && now - lastSeekTimeRef.current > 4500) {
                playerRef.current.seekTo(expectedTime, true);
                lastSeekTimeRef.current = now;
              }
            }
          }
        } catch {}
      }, 1000);
    }

    return () => {
      if (progressIntervalRef.current) clearInterval(progressIntervalRef.current);
    };
  }, [musicState.isPlaying, musicState.lastSyncTime, musicState.seekTime, musicState.currentTrack?.isLive, isPlayerReady, isAuxHolder, isAuxFree, hasJoinedMusic, triggerAutoAdvance]);

  const formatSeconds = (sec: number) => {
    if (!sec || isNaN(sec) || sec <= 0) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? "0" : ""}${s}`;
  };

  const handleSeekChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newSeek = Number(e.target.value);
    setCurrentTime(newSeek);
    if (canControlPlayback) {
      if (playerRef.current?.seekTo) {
        playerRef.current.seekTo(newSeek, true);
      }
      onSeek(newSeek);
    }
  };

  const handleTogglePlay = () => {
    if (!canControlPlayback) return;
    if (isAuxFree) {
      onClaimAux();
    }
    const nextPlay = !musicState.isPlaying;
    const current = playerRef.current?.getCurrentTime() || currentTime;
    onTogglePlayback(nextPlay, current);
  };

  const handleUnblockAudio = () => {
    try {
      if (playerRef.current) {
        playerRef.current.unMute?.();
        playerRef.current.setVolume?.(localVolume);
        playerRef.current.playVideo?.();
      }
    } catch {}
    setAutoplayBlocked(false);
  };

  const isMusicActive = Boolean(musicState.isActive && musicState.currentTrack);
  const track = musicState.currentTrack;

  const progressPercent =
    !track?.isLive && duration > 0
      ? Math.min(100, Math.max(0, (currentTime / duration) * 100))
      : 0;

  const renderVolumePopover = (alignClass = "right-0") =>
    isVolumeSliderOpen ? (
      <>
        <div
          className="fixed inset-0 z-40"
          onClick={() => setIsVolumeSliderOpen(false)}
        />
        <div
          className={`absolute ${alignClass} top-full mt-2 z-50 p-3 bg-[#11131C] border border-white/10 rounded-2xl shadow-2xl w-48 animate-in fade-in zoom-in-95`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between text-[11px] mb-2 text-slate-300">
            <span>My Music Volume</span>
            <button
              type="button"
              onClick={toggleMute}
              className="text-[10px] text-indigo-400 hover:underline cursor-pointer font-medium"
            >
              {isLocalMuted ? "Unmute" : "Mute"}
            </button>
          </div>
          <input
            type="range"
            min="0"
            max="100"
            value={isEffectiveMuted ? 0 : localVolume}
            onChange={(e) => handleVolumeChange(Number(e.target.value))}
            className="w-full accent-indigo-500 h-1.5 bg-white/10 rounded-lg cursor-pointer"
          />
          <div className="flex justify-between text-[9px] text-slate-500 mt-1 font-mono">
            <span>0%</span>
            <span className="text-indigo-300 font-semibold">
              {isEffectiveMuted ? "Muted" : `${localVolume}%`}
            </span>
            <span>100%</span>
          </div>
          {isDeafened && (
            <p className="text-[10px] text-amber-300 mt-1.5 text-center">
              Room audio is deafened
            </p>
          )}
        </div>
      </>
    ) : null;

  return (
    <div className="w-full transition-all duration-300 relative z-30">
      {/* ─── PERMANENT YOUTUBE PLAYER CONTAINER ─── */}
      {/* ALWAYS kept mounted in the DOM so React never unmounts the YouTube iframe */}
      <div
        className={
          isMusicActive && isExpanded && !isRoomMinimized
            ? "relative z-30 w-full max-w-4xl mx-auto px-2 sm:px-4 mt-2 sm:mt-4 mb-2.5 sm:mb-3 block animate-in fade-in zoom-in-95 duration-200"
            : "fixed -bottom-[320px] -right-[320px] w-[240px] h-[135px] overflow-hidden opacity-[0.01] pointer-events-none -z-50"
        }
        aria-hidden={!isMusicActive || !isExpanded || isRoomMinimized}
      >
        <div className="bg-[#0B0C12]/98 sm:bg-[#0B0C12]/95 border border-indigo-500/25 rounded-2xl sm:rounded-3xl overflow-hidden shadow-[0_12px_45px_rgba(0,0,0,0.7)] sm:backdrop-blur-2xl">
          {/* Expanded Theatre Header */}
          <div className="px-3 sm:px-4 py-2 sm:py-2.5 bg-white/[0.03] border-b border-white/5 flex items-center justify-between gap-2">
            {/* Left: DJ Status Pill */}
            <div className="flex items-center gap-2 min-w-0">
              {isAuxHolder ? (
                <button
                  type="button"
                  onClick={onReleaseAux}
                  className="px-2.5 py-1 rounded-full bg-indigo-500/20 hover:bg-rose-500/20 border border-indigo-500/35 hover:border-rose-500/40 text-indigo-300 hover:text-rose-300 font-bold text-xs flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer shrink-0 group/dj"
                  title="You are the DJ — Tap to step down"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                  <span>You (DJ)</span>
                  <X size={12} className="text-indigo-400/70 group-hover/dj:text-rose-300 shrink-0" />
                </button>
              ) : isAuxFree ? (
                <button
                  type="button"
                  onClick={onClaimAux}
                  className="px-2.5 py-1 rounded-full bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer shadow-xs shrink-0"
                  title="Become DJ to control music"
                >
                  <Sparkles size={12} className="shrink-0 text-emerald-400" />
                  <span>Become DJ</span>
                </button>
              ) : (
                <div className="flex items-center gap-1.5 text-xs text-slate-300 truncate">
                  <span className="text-slate-500 shrink-0 font-medium">DJ:</span>
                  <span className="text-amber-300 font-semibold truncate max-w-[130px] sm:max-w-none">
                    {musicState.auxHolderName || "Room"}
                  </span>
                </div>
              )}
            </div>

            {/* Right: Personal Volume & Minimize Stage */}
            <div className="flex items-center gap-1.5 shrink-0">
              {/* Autoplay unblock button */}
              {hasJoinedMusic && autoplayBlocked && (
                <button
                  type="button"
                  onClick={handleUnblockAudio}
                  className="px-2 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11px] font-bold flex items-center gap-1 animate-pulse cursor-pointer"
                >
                  <Volume1 size={13} />
                  <span>Tap to Listen</span>
                </button>
              )}

              {/* Leave Music button (opt out without ending room music) */}
              {hasJoinedMusic && onLeaveMusic && !isAuxHolder && (
                <button
                  type="button"
                  onClick={onLeaveMusic}
                  className="h-7.5 px-2.5 rounded-xl bg-white/5 hover:bg-rose-500/15 text-slate-400 hover:text-rose-300 text-[11px] font-medium transition-all cursor-pointer shrink-0 border border-white/5"
                  title="Stop listening locally (keeps music playing for others)"
                >
                  Leave
                </button>
              )}

              {/* Personal Volume Dropdown */}
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setIsVolumeSliderOpen(!isVolumeSliderOpen)}
                  className="h-7.5 px-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer border border-white/5"
                  title="My Music Volume"
                >
                  {isEffectiveMuted || localVolume === 0 ? (
                    <VolumeX size={13} className="text-rose-400 shrink-0" />
                  ) : (
                    <Volume2 size={13} className="text-indigo-400 shrink-0" />
                  )}
                  <span className="text-[11px] font-mono text-slate-400">
                    {isEffectiveMuted ? "0%" : `${localVolume}%`}
                  </span>
                </button>
                {renderVolumePopover("right-0")}
              </div>

              {/* Minimize Theatre to Audio Bar */}
              <button
                type="button"
                onClick={onToggleExpand}
                className="w-7.5 h-7.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition-all cursor-pointer shrink-0 border border-white/5"
                title="Minimize to Audio Bar"
              >
                <Minimize2 size={13} />
              </button>
            </div>
          </div>

          {/* Video Viewport: THE SINGLE PERMANENT HOST WRAPPER */}
          <div className="relative aspect-video w-full bg-black/95 flex items-center justify-center overflow-hidden">
            <div ref={playerHostWrapperRef} className="w-full h-full" />
            {!hasJoinedMusic && isMusicActive && track && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-5 text-center bg-gradient-to-b from-black/80 via-[#0B0C12]/92 to-black/90 backdrop-blur-sm">
                <div className="relative w-20 h-20 sm:w-24 sm:h-24 rounded-2xl overflow-hidden border border-indigo-500/40 shadow-2xl mb-3 bg-indigo-950/40 flex items-center justify-center">
                  {track.thumbnail ? (
                    <img
                      src={track.thumbnail}
                      alt={track.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Headphones size={32} className="text-indigo-400" />
                  )}
                </div>
                <h4 className="text-sm sm:text-base font-bold text-white max-w-md line-clamp-1">
                  {track.title}
                </h4>
                <p className="text-xs text-slate-400 mt-1 max-w-sm">
                  {musicState.auxHolderName ? `${musicState.auxHolderName} is playing music` : "Music is playing in this room"} — join whenever you want to listen.
                </p>
                <button
                  type="button"
                  onClick={onJoinMusic}
                  className="mt-4 px-5 py-2.5 rounded-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs sm:text-sm font-bold flex items-center gap-2 transition-all active:scale-95 shadow-lg shadow-emerald-500/25 cursor-pointer"
                >
                  <Headphones size={16} />
                  <span>Join Music</span>
                </button>
              </div>
            )}
          </div>

          {/* Error Notice */}
          {playbackNotice && (
            <div className="p-2.5 bg-amber-500/20 border-t border-amber-500/30 text-amber-300 text-xs flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0 text-amber-400" />
              <span>{playbackNotice}</span>
            </div>
          )}

          {/* Scrub / Progress Bar */}
          {track && !track.isLive && duration > 0 && (
            <div className="w-full px-3 sm:px-4 pt-2.5 pb-1 bg-[#0E1017] flex items-center gap-2">
              <span className="text-[10px] text-slate-400 font-mono w-8 sm:w-9 text-right shrink-0">
                {formatSeconds(currentTime)}
              </span>
              <input
                type="range"
                min="0"
                max={duration}
                value={currentTime}
                onChange={handleSeekChange}
                disabled={!canControlPlayback}
                className={`w-full h-1.5 rounded-lg accent-indigo-500 bg-white/10 ${
                  canControlPlayback ? "cursor-pointer" : "cursor-default opacity-80"
                }`}
              />
              <span className="text-[10px] text-slate-400 font-mono w-8 sm:w-9 shrink-0">
                {formatSeconds(duration)}
              </span>
            </div>
          )}

          {/* Expanded Theatre Track Info Row */}
          {track && (
            <div className="px-3 sm:px-4 py-2 sm:py-2.5 bg-[#0E1017] border-t border-white/5 flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
                {canControlPlayback ? (
                  <button
                    type="button"
                    onClick={handleTogglePlay}
                    className="w-8 h-8 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white flex items-center justify-center transition-all shadow-md shadow-indigo-600/30 active:scale-95 shrink-0 cursor-pointer"
                    title={musicState.isPlaying ? "Pause" : "Play"}
                  >
                    {musicState.isPlaying ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
                  </button>
                ) : (
                  <div className="w-8 h-8 rounded-full bg-white/5 flex items-center justify-center text-slate-400 shrink-0">
                    <Disc3
                      size={16}
                      className={musicState.isPlaying ? "animate-spin [animation-duration:4s] text-indigo-400" : ""}
                    />
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  <h4 className="text-xs sm:text-sm font-semibold text-white truncate" title={track.title}>
                    {track.title}
                  </h4>
                  <p className="text-[10px] sm:text-xs text-slate-400 truncate">
                    {track.artist || "Shared Media"}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/25">
                  {track.isLive ? "LIVE" : "SYNC"}
                </span>
                {isRegistered && onSaveTrack && (
                  <button
                    type="button"
                    onClick={() => onSaveTrack(track)}
                    className="h-7 px-2 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-indigo-300 hover:text-white flex items-center gap-1 text-[10px] font-semibold transition-all cursor-pointer active:scale-95"
                    title="Save this song to one of your playlists"
                  >
                    <BookmarkPlus size={12} />
                    <span className="hidden xs:inline">Save</span>
                  </button>
                )}
                {track.url && (
                  <a
                    href={track.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition-all"
                    title="Open on YouTube"
                  >
                    <ExternalLink size={12} />
                  </a>
                )}
              </div>
            </div>
          )}

          {/* Stage Action Bar — Queue, Add Song, and End Music */}
          <div className="px-3 sm:px-4 py-2 sm:py-2.5 bg-[#090A0E] border-t border-white/5 flex items-center gap-2">
            {/* Queue Button */}
            <button
              type="button"
              onClick={() => onOpenMusicModal("queue")}
              className="flex-1 sm:flex-initial h-8 sm:h-9 px-3 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/35 text-indigo-200 border border-indigo-500/30 text-xs font-semibold transition-all flex items-center justify-center gap-1.5 active:scale-95 cursor-pointer"
              title="View Song Queue"
            >
              <ListMusic size={14} className="text-indigo-400 shrink-0" />
              <span>Queue</span>
              {Boolean(musicState.queue?.length) && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-indigo-500 text-white font-bold ml-0.5">
                  {musicState.queue?.length}
                </span>
              )}
            </button>

            {/* Add Song Button */}
            <button
              type="button"
              onClick={() => onOpenMusicModal(isRegistered ? "playlists" : "youtube")}
              className="flex-1 sm:flex-initial h-8 sm:h-9 px-3 rounded-xl bg-white/10 hover:bg-white/15 text-white border border-white/10 text-xs font-semibold transition-all flex items-center justify-center gap-1.5 active:scale-95 cursor-pointer"
              title="Browse playlists or add YouTube track"
            >
              <Plus size={14} className="text-emerald-400 shrink-0" />
              <span>{isAuxHolder ? "Change Song" : "+ Add Song"}</span>
            </button>

            {/* End Music Button */}
            {(isAuxHolder || canModerateAux || isAuxFree) && (
              <button
                type="button"
                onClick={onStopMusic}
                className="h-8 sm:h-9 px-2.5 sm:px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 hover:text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-all active:scale-95 cursor-pointer shrink-0 ml-auto"
                title="Turn off music player for the room"
              >
                <Square size={11} className="fill-current text-rose-400 shrink-0" />
                <span className="hidden xs:inline">End Music</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ─── COMPACT MINI-BAR / ADAPTIVE AUDIO DECK ─── */}
      {/* Visible when isMusicActive is true, isExpanded is FALSE, and room is NOT minimized */}
      {isMusicActive && !isExpanded && !isRoomMinimized && track && (
        <div className="relative z-30 w-full max-w-7xl mx-auto px-2.5 sm:px-6 mt-2.5 sm:mt-4 mb-2 animate-in fade-in duration-200">
          {/* MOBILE 2-ROW MINI-PLAYER CARD (< sm) */}
          <div className="sm:hidden relative z-30 bg-[#0E1017]/98 border border-white/10 rounded-2xl p-2.5 shadow-[0_10px_30px_rgba(0,0,0,0.65)] space-y-2">
            {/* Row 1: Thumbnail + Full Readable Title + Primary Play/Expand */}
            <div className="flex items-center justify-between gap-2.5">
              <div
                onClick={() => onOpenMusicModal?.(isRegistered ? "playlists" : "queue")}
                className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer active:opacity-85"
              >
                <div className="relative w-10 h-10 rounded-xl overflow-hidden shrink-0 bg-indigo-950/40 border border-indigo-500/30 flex items-center justify-center">
                  {track.thumbnail ? (
                    <img
                      src={track.thumbnail}
                      alt={track.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Headphones size={16} className="text-indigo-400" />
                  )}
                  {musicState.isPlaying && (
                    <div className="absolute inset-0 bg-black/40 flex items-center justify-center gap-0.5">
                      <span className="w-0.5 h-3 bg-emerald-400 rounded-full animate-bounce [animation-delay:-0.3s]" />
                      <span className="w-0.5 h-4 bg-emerald-400 rounded-full animate-bounce [animation-delay:-0.15s]" />
                      <span className="w-0.5 h-2 bg-emerald-400 rounded-full animate-bounce" />
                    </div>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <h4 className="text-xs font-bold text-white truncate leading-snug">
                    {track.title}
                  </h4>
                  <div className="flex items-center gap-1.5 text-[10px] text-slate-400 mt-0.5 min-w-0">
                    <span className="text-amber-300 font-semibold truncate">
                      {isAuxHolder ? "DJ: You 🎧" : isAuxFree ? "DJ: Open" : `DJ: ${musicState.auxHolderName || "Room"}`}
                    </span>
                    {!track.isLive && duration > 0 ? (
                      <>
                        <span className="text-slate-600 shrink-0">•</span>
                        <span className="font-mono text-slate-400 shrink-0">
                          {formatSeconds(currentTime)}/{formatSeconds(duration)}
                        </span>
                      </>
                    ) : track.isLive ? (
                      <span className="px-1 rounded text-[9px] font-bold bg-rose-500/20 text-rose-300">
                        LIVE
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {!hasJoinedMusic ? (
                  <button
                    type="button"
                    onClick={onJoinMusic}
                    className="h-8 px-3 rounded-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11px] font-bold flex items-center gap-1.5 transition-all active:scale-95 shadow-md shadow-emerald-500/25 cursor-pointer"
                    title="Join Music to start listening"
                  >
                    <Headphones size={12} />
                    <span>Join</span>
                  </button>
                ) : (
                  <>
                    {autoplayBlocked && (
                      <button
                        type="button"
                        onClick={handleUnblockAudio}
                        className="h-8 px-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11px] font-bold flex items-center gap-1 animate-pulse cursor-pointer"
                      >
                        <Volume1 size={12} />
                        <span>Listen</span>
                      </button>
                    )}

                    {canControlPlayback && (
                      <button
                        type="button"
                        onClick={handleTogglePlay}
                        className="w-9 h-9 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white flex items-center justify-center transition-all active:scale-95 shadow-md shadow-indigo-600/30 shrink-0 cursor-pointer"
                        title={musicState.isPlaying ? "Pause" : "Play"}
                      >
                        {musicState.isPlaying ? <Pause size={15} /> : <Play size={15} className="ml-0.5" />}
                      </button>
                    )}
                  </>
                )}

                <button
                  type="button"
                  onClick={onToggleExpand}
                  className="w-9 h-9 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white flex items-center justify-center transition-all active:scale-95 shrink-0 cursor-pointer"
                  title="Expand Video Player"
                >
                  <Maximize2 size={14} />
                </button>
              </div>
            </div>

            {/* Subtle Progress Bar */}
            {!track.isLive && duration > 0 && (
              <div className="w-full h-1 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-indigo-500 rounded-full transition-[width] duration-300"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            )}

            {/* Row 2: Clear Labeled Action Strip */}
            <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-white/5">
              <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => onOpenMusicModal?.(isRegistered ? "playlists" : "youtube")}
                  className="h-8 px-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 text-[11px] font-semibold flex items-center gap-1 shrink-0 cursor-pointer active:scale-95"
                >
                  <Headphones size={12} className="text-indigo-400 shrink-0" />
                  <span>{isRegistered ? "Playlists" : "Songs"}</span>
                </button>

                <button
                  type="button"
                  onClick={() => onOpenMusicModal("queue")}
                  className="h-8 px-2.5 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-indigo-200 text-[11px] font-semibold flex items-center gap-1 shrink-0 cursor-pointer active:scale-95"
                >
                  <ListMusic size={12} className="text-indigo-400 shrink-0" />
                  <span>Queue{musicState.queue?.length ? ` (${musicState.queue.length})` : ""}</span>
                </button>

                {isRegistered && onSaveTrack && (
                  <button
                    type="button"
                    onClick={() => onSaveTrack(track)}
                    className="h-8 px-2.5 rounded-xl bg-white/5 hover:bg-indigo-500/20 border border-white/10 text-slate-200 text-[11px] font-semibold flex items-center gap-1 shrink-0 cursor-pointer active:scale-95"
                  >
                    <BookmarkPlus size={12} className="text-indigo-400 shrink-0" />
                    <span>Save</span>
                  </button>
                )}

                {isAuxFree && (
                  <button
                    type="button"
                    onClick={onClaimAux}
                    className="h-8 px-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-[11px] font-bold flex items-center gap-1 shrink-0 cursor-pointer active:scale-95"
                  >
                    <Sparkles size={11} className="shrink-0" />
                    <span>Be DJ</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {/* Mobile Volume Control */}
                <div className="relative z-40">
                  <button
                    type="button"
                    onClick={() => setIsVolumeSliderOpen(!isVolumeSliderOpen)}
                    className="h-8 px-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 flex items-center gap-1 text-[10px] font-mono cursor-pointer active:scale-95"
                    title="My Music Volume"
                  >
                    {isEffectiveMuted || localVolume === 0 ? (
                      <VolumeX size={13} className="text-rose-400" />
                    ) : (
                      <Volume2 size={13} className="text-indigo-400" />
                    )}
                    <span>{isEffectiveMuted ? "0%" : `${localVolume}%`}</span>
                  </button>
                  {renderVolumePopover("right-0")}
                </div>

                {/* End Music */}
                {(isAuxHolder || canModerateAux || isAuxFree) && (
                  <button
                    type="button"
                    onClick={onStopMusic}
                    className="w-8 h-8 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 flex items-center justify-center shrink-0 cursor-pointer active:scale-95"
                    title="End Music (Turn Off Player)"
                  >
                    <Square size={11} className="fill-current" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* DESKTOP / TABLET SINGLE-ROW PILL BAR (sm+) */}
          <div className="hidden sm:flex relative z-30 bg-[#0E1017]/95 backdrop-blur-2xl border border-white/10 rounded-full px-4 py-2 shadow-[0_8px_30px_rgba(0,0,0,0.6)] items-center justify-between gap-3">
            {/* Track Info (Clickable to open Music Modal) */}
            <div
              onClick={() => onOpenMusicModal?.(isRegistered ? "playlists" : "queue")}
              className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer group/track"
              title="Click to view playlists, queue, or change songs"
            >
              {/* Thumbnail / Animated Equalizer Bars */}
              <div className="relative w-9 h-9 rounded-full overflow-hidden shrink-0 bg-indigo-950/40 border border-indigo-500/30 flex items-center justify-center">
                {track.thumbnail ? (
                  <img
                    src={track.thumbnail}
                    alt={track.title}
                    className="w-full h-full object-cover group-hover/track:scale-105 transition-transform"
                  />
                ) : (
                  <Headphones size={15} className="text-indigo-400" />
                )}
                {musicState.isPlaying && (
                  <div className="absolute inset-0 bg-black/40 backdrop-blur-[0.5px] flex items-center justify-center gap-0.5">
                    <span className="w-0.5 h-3 bg-emerald-400 rounded-full animate-bounce [animation-delay:-0.3s]" />
                    <span className="w-0.5 h-4 bg-emerald-400 rounded-full animate-bounce [animation-delay:-0.15s]" />
                    <span className="w-0.5 h-2 bg-emerald-400 rounded-full animate-bounce" />
                  </div>
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <h4 className="text-xs font-semibold text-white truncate group-hover/track:text-indigo-300 transition-colors">
                    {track.title}
                  </h4>
                  <span className="px-1.5 py-0.2 rounded text-[9px] font-semibold bg-indigo-500/15 text-indigo-300 border border-indigo-500/20 shrink-0">
                    {track.isLive ? "LIVE" : "SYNC"}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[10px] text-slate-400 mt-0.5 min-w-0">
                  <span className="shrink-0 text-slate-500">DJ:</span>
                  <span className="text-amber-300 font-medium truncate shrink-0">
                    {isAuxHolder ? "You 🎧" : isAuxFree ? "Open" : musicState.auxHolderName || "Room"}
                  </span>
                  {!track.isLive && duration > 0 && (
                    <>
                      <span className="text-slate-600">•</span>
                      <span className="font-mono text-slate-500 text-[9px]">
                        {formatSeconds(currentTime)} / {formatSeconds(duration)}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Right Controls */}
            <div className="flex items-center gap-1.5 shrink-0">
              {/* Join Music (opt-in) when user hasn't joined playback yet */}
              {!hasJoinedMusic ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onJoinMusic?.();
                  }}
                  className="px-3 py-1 rounded-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11px] font-bold flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer shrink-0 shadow-md shadow-emerald-500/25"
                  title="Join Music to listen in sync with the room"
                >
                  <Headphones size={12} className="shrink-0" />
                  <span>Join Music</span>
                </button>
              ) : (
                autoplayBlocked && (
                  <button
                    type="button"
                    onClick={handleUnblockAudio}
                    className="px-2 py-0.5 rounded-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[10px] font-bold flex items-center gap-1 animate-pulse shadow-xs cursor-pointer"
                  >
                    <Volume1 size={11} />
                    <span>Unmute</span>
                  </button>
                )
              )}

              {/* Save Playing Track to Personal Playlist */}
              {isRegistered && onSaveTrack && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSaveTrack(track);
                  }}
                  className="w-8 h-8 rounded-full bg-indigo-500/15 hover:bg-indigo-500/30 border border-indigo-500/30 text-indigo-300 hover:text-white transition-all flex items-center justify-center shrink-0 cursor-pointer active:scale-95"
                  title="Save song to my playlist"
                >
                  <BookmarkPlus size={13} />
                </button>
              )}

              {/* Queue Button */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenMusicModal("queue");
                }}
                className="px-2.5 py-1 rounded-full bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/35 text-indigo-300 text-[10px] font-semibold flex items-center gap-1 transition-all active:scale-95 cursor-pointer shrink-0"
                title="View Song Queue"
              >
                <ListMusic size={11} className="shrink-0" />
                <span>Queue</span>
                {Boolean(musicState.queue?.length) && (
                  <span className="font-bold">({musicState.queue.length})</span>
                )}
              </button>

              {/* Become DJ Quick Action (when DJ is free) */}
              {isAuxFree && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onClaimAux();
                  }}
                  className="px-2.5 py-1 rounded-full bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-[10px] font-bold flex items-center gap-1 transition-all active:scale-95 cursor-pointer shrink-0 shadow-xs shadow-emerald-500/20"
                  title="Become DJ to control music"
                >
                  <Sparkles size={10} className="shrink-0 text-emerald-400" />
                  <span>Become DJ</span>
                </button>
              )}

              {/* Play/Pause (only when joined and AUX holder or free DJ) */}
              {hasJoinedMusic && canControlPlayback && (
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  className="w-8 h-8 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white flex items-center justify-center transition-all active:scale-95 shadow-md shadow-indigo-600/30 shrink-0 cursor-pointer"
                  title={musicState.isPlaying ? "Pause" : "Play"}
                >
                  {musicState.isPlaying ? <Pause size={13} /> : <Play size={13} className="ml-0.5" />}
                </button>
              )}

              {/* Leave Music (stop listening locally without ending music for the room) */}
              {hasJoinedMusic && onLeaveMusic && !isAuxHolder && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onLeaveMusic();
                  }}
                  className="px-2 py-1 rounded-full bg-white/5 hover:bg-rose-500/15 border border-white/10 hover:border-rose-500/30 text-slate-400 hover:text-rose-300 text-[10px] font-semibold transition-all shrink-0 cursor-pointer"
                  title="Stop listening locally (keeps music playing for others)"
                >
                  Leave
                </button>
              )}

              {/* Personal Volume Dropdown */}
              <div className="relative z-40">
                <button
                  type="button"
                  onClick={() => setIsVolumeSliderOpen(!isVolumeSliderOpen)}
                  className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white transition-all flex items-center justify-center shrink-0 cursor-pointer"
                  title="My Music Volume"
                >
                  {isEffectiveMuted || localVolume === 0 ? (
                    <VolumeX size={14} className="text-rose-400" />
                  ) : (
                    <Volume2 size={14} className="text-indigo-400" />
                  )}
                </button>
                {renderVolumePopover("right-0")}
              </div>

              {/* Expand to Video Stage */}
              <button
                type="button"
                onClick={onToggleExpand}
                className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-all flex items-center justify-center shrink-0 cursor-pointer"
                title="Expand Theatre Video"
              >
                <Maximize2 size={14} />
              </button>

              {/* End Music Button */}
              {(isAuxHolder || canModerateAux || isAuxFree) && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onStopMusic();
                  }}
                  className="w-8 h-8 rounded-full bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 hover:text-rose-200 transition-all flex items-center justify-center shrink-0 cursor-pointer"
                  title="End Music (Turn Off Player)"
                >
                  <Square size={11} className="fill-current" />
                </button>
              )}

              {/* Browse Tracks / Playlists Modal Button */}
              <button
                type="button"
                onClick={() => onOpenMusicModal?.()}
                className="flex w-8 h-8 rounded-full bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/30 text-indigo-300 hover:text-white items-center justify-center transition-all shrink-0 cursor-pointer"
                title="Open Music Player & Playlists"
              >
                <Headphones size={13} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
