"use client";

import { useEffect, useRef, useCallback } from "react";

export interface BackgroundVoiceKeepAliveOptions {
  /** Whether a voice call or voice room session is currently active */
  enabled: boolean;
  /** Title displayed in OS lock-screen / media notification */
  title?: string;
  /** Subtitle / artist displayed in OS lock-screen / media notification */
  artist?: string;
  /** Current local microphone mute state */
  isMuted?: boolean;
  /** Current local speaker deafen state */
  isDeafened?: boolean;
  /** Callback to toggle microphone mute (triggered by supported lock-screen / headset controls) */
  onToggleMute?: () => void;
  /** Callback to end / leave the call (triggered by supported lock-screen hangup controls) */
  onHangup?: () => void;
  /** Optional callback invoked when OS/browser triggers resume or visibility recovery */
  onAudioRecovery?: () => void;
}

/**
 * Generates an in-memory 1-second silent mono PCM WAV Blob URL (8 kHz, 16-bit).
 * Using a real unmuted WAV stream (with 0-amplitude samples) instead of a muted
 * element ensures mobile browsers (Android Chrome & iOS Safari) grant background
 * audio focus and keep WebRTC + microphone capture alive when the screen turns off,
 * while remaining completely inaudible even on iOS where element.volume is ignored.
 */
function createSilentWavBlobUrl(): string | null {
  if (typeof window === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined") {
    return null;
  }

  try {
    const sampleRate = 8000;
    const numChannels = 1;
    const bitsPerSample = 16;
    const numSamples = sampleRate; // 1 second loop
    const dataSize = numSamples * numChannels * (bitsPerSample / 8);
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    const writeString = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeString(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeString(8, "WAVE");
    writeString(12, "fmt ");
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true); // PCM format
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * (bitsPerSample / 8), true);
    view.setUint16(32, numChannels * (bitsPerSample / 8), true);
    view.setUint16(34, bitsPerSample, true);
    writeString(36, "data");
    view.setUint32(40, dataSize, true);
    // Remaining bytes are zero-initialized -> 100% silent PCM samples

    const blob = new Blob([buffer], { type: "audio/wav" });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

/**
 * useBackgroundVoiceKeepAlive
 * Keeps voice calls and WebRTC audio/mic sessions alive when the device screen
 * turns off or the browser moves to the background by:
 * 1. Maintaining an active, unmuted silent HTMLAudioElement anchor so mobile OSes
 *    do not freeze the tab or suspend WebRTC audio/mic threads on screen lock.
 * 2. Registering MediaSession metadata and action handlers so lock-screen / headset
 *    audio focus remains active and users can even toggle mic from supported lock screens.
 * 3. Recovering playback immediately on user gestures, OS pause events, and visibility changes.
 */
export function useBackgroundVoiceKeepAlive({
  enabled,
  title = "Live Voice Room",
  artist,
  isMuted = false,
  isDeafened = false,
  onToggleMute,
  onHangup,
  onAudioRecovery,
}: BackgroundVoiceKeepAliveOptions) {
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const isCleaningUpRef = useRef(false);
  const needsUserGestureRef = useRef(false);
  const lastPlayAttemptRef = useRef(0);

  const onToggleMuteRef = useRef(onToggleMute);
  onToggleMuteRef.current = onToggleMute;
  const onHangupRef = useRef(onHangup);
  onHangupRef.current = onHangup;
  const onAudioRecoveryRef = useRef(onAudioRecovery);
  onAudioRecoveryRef.current = onAudioRecovery;

  const titleRef = useRef(title);
  titleRef.current = title;
  const artistRef = useRef(artist);
  artistRef.current = artist;
  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;
  const isDeafenedRef = useRef(isDeafened);
  isDeafenedRef.current = isDeafened;

  const syncMediaSessionMetadata = useCallback(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator) || !enabledRef.current) {
      return;
    }

    try {
      const ms = navigator.mediaSession as any;
      const muted = isMutedRef.current;
      const deafened = isDeafenedRef.current;
      const statusArtist =
        artistRef.current ||
        (deafened
          ? "Speaker Off • YapClub"
          : muted
          ? "Mic Muted • YapClub"
          : "Mic Live • YapClub");

      if (typeof MediaMetadata !== "undefined") {
        ms.metadata = new MediaMetadata({
          title: titleRef.current,
          artist: statusArtist,
          album: "YapClub Voice",
          artwork: [
            { src: "/webIcon.png", sizes: "192x192", type: "image/png" },
            { src: "/webIcon.png", sizes: "512x512", type: "image/png" },
          ],
        });
      }

      ms.playbackState = "playing";

      if (typeof ms.setMicrophoneActive === "function") {
        try {
          ms.setMicrophoneActive(!muted && !deafened);
        } catch {}
      }
    } catch {}
  }, []);

  const syncMediaSessionMetadataRef = useRef(syncMediaSessionMetadata);
  syncMediaSessionMetadataRef.current = syncMediaSessionMetadata;

  const ensureKeepAlivePlaying = useCallback(async (fromUserGesture = false) => {
    if (!enabledRef.current || isCleaningUpRef.current) return;
    const audio = audioElRef.current;
    if (!audio) return;

    if (fromUserGesture) {
      needsUserGestureRef.current = false;
    } else if (needsUserGestureRef.current) {
      return;
    }

    const now = Date.now();
    if (!fromUserGesture && now - lastPlayAttemptRef.current < 250) {
      return;
    }
    lastPlayAttemptRef.current = now;

    try {
      audio.muted = false;
      audio.volume = 0.01;
      if (audio.paused) {
        await audio.play();
      }
      needsUserGestureRef.current = false;
      syncMediaSessionMetadataRef.current();
    } catch (err: any) {
      if (err?.name === "NotAllowedError") {
        needsUserGestureRef.current = true;
      }
    }
  }, []);

  // Expose synchronous kickstart for user click handlers (e.g. Unmute / Join / Accept)
  const kickstartBackgroundAudio = useCallback(() => {
    if (!enabledRef.current) return;
    void ensureKeepAlivePlaying(true);
    onAudioRecoveryRef.current?.();
  }, [ensureKeepAlivePlaying]);

  useEffect(() => {
    if (typeof window === "undefined" || !enabled) {
      return;
    }

    isCleaningUpRef.current = false;
    needsUserGestureRef.current = false;

    const blobUrl = createSilentWavBlobUrl();
    blobUrlRef.current = blobUrl;

    const audio = document.createElement("audio");
    audio.setAttribute("playsinline", "true");
    audio.setAttribute("webkit-playsinline", "true");
    audio.setAttribute("aria-hidden", "true");
    audio.loop = true;
    audio.preload = "auto";
    audio.muted = false;
    audio.volume = 0.01;
    audio.style.position = "fixed";
    audio.style.width = "1px";
    audio.style.height = "1px";
    audio.style.opacity = "0";
    audio.style.pointerEvents = "none";
    audio.style.bottom = "0";
    audio.style.left = "0";

    if (blobUrl) {
      audio.src = blobUrl;
    }

    const recoveryTimers = new Set<ReturnType<typeof setTimeout>>();
    const scheduleTimer = (fn: () => void, ms: number) => {
      const t = setTimeout(() => {
        recoveryTimers.delete(t);
        fn();
      }, ms);
      recoveryTimers.add(t);
    };

    const handleAudioPaused = () => {
      if (!enabledRef.current || isCleaningUpRef.current) return;
      // Mobile OS / lock screen may briefly pause HTMLAudioElement on screen lock or route change.
      // Resume immediately so the background audio session stays active.
      scheduleTimer(() => {
        if (!enabledRef.current || isCleaningUpRef.current) return;
        void ensureKeepAlivePlaying(false);
        onAudioRecoveryRef.current?.();
      }, 100);
    };

    audio.addEventListener("pause", handleAudioPaused);
    document.body.appendChild(audio);
    audioElRef.current = audio;

    // Register MediaSession handlers for lock-screen / background audio focus
    const ms = "mediaSession" in navigator ? (navigator.mediaSession as any) : null;
    const registeredActions: string[] = [];

    const setHandler = (action: string, handler: (() => void) | null) => {
      if (!ms || typeof ms.setActionHandler !== "function") return;
      try {
        ms.setActionHandler(action, handler);
        if (handler) registeredActions.push(action);
      } catch {
        // Ignore actions unsupported on this browser
      }
    };

    if (ms) {
      syncMediaSessionMetadata();

      setHandler("play", () => {
        void ensureKeepAlivePlaying(true);
        onAudioRecoveryRef.current?.();
      });

      // Keep audio session alive even if OS/headset sends a pause event during a voice call
      setHandler("pause", () => {
        void ensureKeepAlivePlaying(true);
        onAudioRecoveryRef.current?.();
      });

      setHandler("togglemicrophone", () => {
        void ensureKeepAlivePlaying(true);
        onToggleMuteRef.current?.();
      });

      if (onHangupRef.current) {
        setHandler("hangup", () => {
          onHangupRef.current?.();
        });
      }
    }

    // Attempt immediate playback
    void ensureKeepAlivePlaying(false);

    const handleUserGesture = () => {
      if (!enabledRef.current || isCleaningUpRef.current) return;
      if (needsUserGestureRef.current || audio.paused) {
        void ensureKeepAlivePlaying(true);
      }
      onAudioRecoveryRef.current?.();
    };

    const handleVisibilityChange = () => {
      if (!enabledRef.current || isCleaningUpRef.current) return;
      // Check both when screen turns off ("hidden") and turns back on ("visible")
      void ensureKeepAlivePlaying(false);
      onAudioRecoveryRef.current?.();
      scheduleTimer(() => {
        if (!enabledRef.current || isCleaningUpRef.current) return;
        void ensureKeepAlivePlaying(false);
        onAudioRecoveryRef.current?.();
      }, 200);
      scheduleTimer(() => {
        if (!enabledRef.current || isCleaningUpRef.current) return;
        void ensureKeepAlivePlaying(false);
        onAudioRecoveryRef.current?.();
      }, 750);
    };

    window.addEventListener("pointerdown", handleUserGesture, { capture: true, passive: true });
    window.addEventListener("touchend", handleUserGesture, { capture: true, passive: true });
    window.addEventListener("keydown", handleUserGesture, { capture: true, passive: true });
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      isCleaningUpRef.current = true;
      recoveryTimers.forEach((t) => clearTimeout(t));
      recoveryTimers.clear();

      window.removeEventListener("pointerdown", handleUserGesture, { capture: true });
      window.removeEventListener("touchend", handleUserGesture, { capture: true });
      window.removeEventListener("keydown", handleUserGesture, { capture: true });
      document.removeEventListener("visibilitychange", handleVisibilityChange);

      audio.removeEventListener("pause", handleAudioPaused);
      try {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        if (audio.parentNode) {
          audio.parentNode.removeChild(audio);
        }
      } catch {}
      audioElRef.current = null;

      if (blobUrlRef.current) {
        try {
          URL.revokeObjectURL(blobUrlRef.current);
        } catch {}
        blobUrlRef.current = null;
      }

      if (ms) {
        for (const action of registeredActions) {
          try {
            ms.setActionHandler(action, null);
          } catch {}
        }
        try {
          ms.metadata = null;
          ms.playbackState = "none";
          if (typeof ms.setMicrophoneActive === "function") {
            ms.setMicrophoneActive(false);
          }
        } catch {}
      }
    };
  }, [enabled, ensureKeepAlivePlaying, syncMediaSessionMetadata]);

  // Keep MediaSession metadata & mic indicator updated as mute/deafen/title changes
  useEffect(() => {
    if (enabled) {
      syncMediaSessionMetadata();
    }
  }, [enabled, title, artist, isMuted, isDeafened, syncMediaSessionMetadata]);

  return { kickstartBackgroundAudio };
}
