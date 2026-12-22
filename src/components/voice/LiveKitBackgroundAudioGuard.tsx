"use client";

import { useEffect, useRef, useCallback } from "react";
import { useRoomContext, useLocalParticipant, useConnectionState } from "@livekit/components-react";
import { AudioCaptureOptions, ConnectionState, LocalAudioTrack, RoomEvent, Track } from "livekit-client";

interface LiveKitBackgroundAudioGuardProps {
  /** Whether the local microphone should currently be unmuted and publishing */
  shouldMicBeEnabled: boolean;
  /** Whether the user has turned speaker off (deafened) */
  isDeafened: boolean;
  /** Audio capture options passed when enabling/restarting the mic */
  audioCaptureOptions?: AudioCaptureOptions;
  /** Whether to stop published local mic tracks when this guard unmounts */
  stopMicOnUnmount?: boolean;
  /** Optional callback fired when LiveKit finishes reconnecting */
  onReconnected?: () => void;
  /** Optional callback notified whenever LiveKit's canPlaybackAudio status changes */
  onAudioPlaybackBlockedChange?: (blocked: boolean) => void;
}

const DEFAULT_AUDIO_CAPTURE_OPTIONS: AudioCaptureOptions = {
  noiseSuppression: true,
  echoCancellation: true,
  autoGainControl: true,
};

/**
 * LiveKitBackgroundAudioGuard
 * Ensures LiveKit WebRTC audio playback and microphone capture remain resilient
 * when the device screen turns off or the browser transitions between foreground/background:
 * - Syncs local microphone state cleanly once connected (without tearing down tracks on mute toggles).
 * - Monitors the underlying MediaStreamTrack for OS-initiated "ended" or stuck "muted" states and restarts it.
 * - Keeps remote <audio> elements marked playsInline, resumes them if paused by the OS on screen lock,
 *   and calls room.startAudio() on playback status changes, track subscriptions, visibility transitions, and gestures.
 */
export function LiveKitBackgroundAudioGuard({
  shouldMicBeEnabled,
  isDeafened,
  audioCaptureOptions = DEFAULT_AUDIO_CAPTURE_OPTIONS,
  stopMicOnUnmount = false,
  onReconnected,
  onAudioPlaybackBlockedChange,
}: LiveKitBackgroundAudioGuardProps) {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const connectionState = useConnectionState();

  const shouldMicRef = useRef(shouldMicBeEnabled);
  shouldMicRef.current = shouldMicBeEnabled;
  const isDeafenedRef = useRef(isDeafened);
  isDeafenedRef.current = isDeafened;
  const captureOptsRef = useRef(audioCaptureOptions);
  captureOptsRef.current = audioCaptureOptions;
  const onReconnectedRef = useRef(onReconnected);
  onReconnectedRef.current = onReconnected;
  const onBlockedChangeRef = useRef(onAudioPlaybackBlockedChange);
  onBlockedChangeRef.current = onAudioPlaybackBlockedChange;

  const isUnmountingRef = useRef(false);
  const micRecoveryInFlightRef = useRef(false);
  const audioBlockedByPolicyRef = useRef(false);
  const localParticipantRef = useRef(localParticipant);
  localParticipantRef.current = localParticipant;

  const elementPauseCleanupsRef = useRef<Map<HTMLMediaElement, () => void>>(new Map());
  const lastElementResumeAtRef = useRef<WeakMap<HTMLMediaElement, number>>(new WeakMap());

  const ensureRemoteAudioPlaying = useCallback(
    async (fromUserGesture = false) => {
      if (!room || isUnmountingRef.current || isDeafenedRef.current) return;

      if (fromUserGesture) {
        audioBlockedByPolicyRef.current = false;
      }

      if (!room.canPlaybackAudio && (!audioBlockedByPolicyRef.current || fromUserGesture)) {
        try {
          await room.startAudio();
          audioBlockedByPolicyRef.current = false;
          onBlockedChangeRef.current?.(false);
        } catch (err: any) {
          if (err?.name === "NotAllowedError") {
            audioBlockedByPolicyRef.current = true;
            onBlockedChangeRef.current?.(true);
          }
        }
      }

      room.remoteParticipants.forEach((rp) => {
        rp.audioTrackPublications.forEach((pub) => {
          const track = pub.track;
          if (!track) return;
          const attached = (track as any).attachedElements as HTMLMediaElement[] | undefined;
          if (!attached) return;

          for (const el of attached) {
            if (!el) continue;
            el.setAttribute("playsinline", "true");
            el.setAttribute("webkit-playsinline", "true");
            el.autoplay = true;

            if (!elementPauseCleanupsRef.current.has(el)) {
              const onPause = () => {
                if (isUnmountingRef.current || isDeafenedRef.current) return;
                if (el.muted || el.volume === 0) return;
                const now = Date.now();
                const last = lastElementResumeAtRef.current.get(el) || 0;
                if (now - last < 350) return;
                lastElementResumeAtRef.current.set(el, now);

                setTimeout(() => {
                  if (isUnmountingRef.current || isDeafenedRef.current) return;
                  if (el.paused && !el.muted && el.volume > 0) {
                    el.play().catch(() => {});
                  }
                }, 80);
              };
              el.addEventListener("pause", onPause);
              elementPauseCleanupsRef.current.set(el, () => {
                el.removeEventListener("pause", onPause);
              });
            }

            if (el.paused && !el.muted && el.volume > 0 && (!audioBlockedByPolicyRef.current || fromUserGesture)) {
              el.play().catch((err: any) => {
                if (err?.name === "NotAllowedError") {
                  audioBlockedByPolicyRef.current = true;
                  onBlockedChangeRef.current?.(true);
                }
              });
            }
          }
        });
      });
    },
    [room]
  );

  const ensureMicHealth = useCallback(
    async (allowRestartMutedTrack = false) => {
      if (
        !room ||
        room.state !== ConnectionState.Connected ||
        !localParticipantRef.current ||
        !shouldMicRef.current ||
        isUnmountingRef.current ||
        micRecoveryInFlightRef.current
      ) {
        return;
      }

      micRecoveryInFlightRef.current = true;
      try {
        const lp = localParticipantRef.current;
        const micPub = lp.getTrackPublication(Track.Source.Microphone);
        const localTrack = micPub?.track as LocalAudioTrack | undefined;
        const mediaTrack = localTrack?.mediaStreamTrack;

        if (!micPub || !localTrack || !mediaTrack) {
          await lp.setMicrophoneEnabled(true, captureOptsRef.current);
          return;
        }

        if (mediaTrack.readyState === "ended") {
          await localTrack.restartTrack(captureOptsRef.current);
          return;
        }

        if (!mediaTrack.enabled) {
          mediaTrack.enabled = true;
        }

        if (micPub.isMuted || localTrack.isMuted) {
          await lp.setMicrophoneEnabled(true, captureOptsRef.current);
          return;
        }

        // If the OS hardware-muted the MediaStreamTrack (e.g. interruption) and it remains
        // muted after returning to foreground, reacquire a fresh microphone track.
        if (allowRestartMutedTrack && mediaTrack.muted) {
          await localTrack.restartTrack(captureOptsRef.current);
        }
      } catch (err) {
        console.warn("LiveKit mic recovery notice:", err);
      } finally {
        micRecoveryInFlightRef.current = false;
      }
    },
    [room]
  );

  // 1. Sync local microphone enabled state whenever connection is live or mute/deafen changes
  useEffect(() => {
    if (!room || !localParticipant || connectionState !== ConnectionState.Connected) {
      return;
    }

    localParticipant
      .setMicrophoneEnabled(shouldMicBeEnabled, captureOptsRef.current)
      .catch((err) => {
        console.warn("LiveKit setMicrophoneEnabled notice:", err);
      });
  }, [room, localParticipant, connectionState, shouldMicBeEnabled]);

  // 2. Unmount-only hardware mic cleanup (never triggered on mute/deafen toggles)
  useEffect(() => {
    isUnmountingRef.current = false;
    const pauseCleanups = elementPauseCleanupsRef.current;
    return () => {
      isUnmountingRef.current = true;
      pauseCleanups.forEach((cleanup) => cleanup());
      pauseCleanups.clear();

      if (stopMicOnUnmount && localParticipantRef.current) {
        try {
          localParticipantRef.current.setMicrophoneEnabled(false).catch(() => {});
          localParticipantRef.current.audioTrackPublications?.forEach((pub: any) => {
            try {
              pub.track?.stop();
              pub.audioTrack?.stop();
            } catch {}
          });
        } catch {}
      }
    };
  }, [stopMicOnUnmount]);

  // 3. Room events, track health listeners, visibility recovery, and gesture auto-unlock
  useEffect(() => {
    if (!room) return;

    const recoveryTimers = new Set<ReturnType<typeof setTimeout>>();
    const schedule = (fn: () => void, ms: number) => {
      const id = setTimeout(() => {
        recoveryTimers.delete(id);
        fn();
      }, ms);
      recoveryTimers.add(id);
    };

    let detachMicTrackListeners: (() => void) | null = null;

    const bindLocalMicTrackListeners = () => {
      detachMicTrackListeners?.();
      detachMicTrackListeners = null;

      const micPub = localParticipantRef.current?.getTrackPublication(Track.Source.Microphone);
      const mediaTrack = micPub?.track?.mediaStreamTrack;
      if (!mediaTrack) return;

      const handleTrackEnded = () => {
        if (shouldMicRef.current && !isUnmountingRef.current) {
          void ensureMicHealth(false);
        }
      };

      const handleTrackUnmute = () => {
        if (shouldMicRef.current && !isUnmountingRef.current) {
          mediaTrack.enabled = true;
        }
      };

      mediaTrack.addEventListener("ended", handleTrackEnded);
      mediaTrack.addEventListener("unmute", handleTrackUnmute);

      detachMicTrackListeners = () => {
        mediaTrack.removeEventListener("ended", handleTrackEnded);
        mediaTrack.removeEventListener("unmute", handleTrackUnmute);
      };
    };

    bindLocalMicTrackListeners();
    void ensureRemoteAudioPlaying(false);

    const handleConnected = () => {
      bindLocalMicTrackListeners();
      void ensureRemoteAudioPlaying(false);
      if (shouldMicRef.current) {
        void ensureMicHealth(false);
      }
    };

    const handleReconnected = () => {
      bindLocalMicTrackListeners();
      void ensureRemoteAudioPlaying(false);
      if (shouldMicRef.current) {
        void ensureMicHealth(true);
      }
      onReconnectedRef.current?.();
    };

    const handleAudioPlaybackStatusChanged = () => {
      onBlockedChangeRef.current?.(!room.canPlaybackAudio);
      if (!room.canPlaybackAudio && !isDeafenedRef.current) {
        void ensureRemoteAudioPlaying(false);
      }
    };

    const handleTrackSubscribed = (track: Track) => {
      if (track.kind === Track.Kind.Audio) {
        schedule(() => {
          void ensureRemoteAudioPlaying(false);
        }, 60);
      }
    };

    const handleLocalTrackPublished = () => {
      bindLocalMicTrackListeners();
    };

    const handleMediaDevicesChanged = () => {
      schedule(() => {
        void ensureRemoteAudioPlaying(false);
        if (shouldMicRef.current) {
          void ensureMicHealth(false);
        }
      }, 200);
    };

    const handleVisibilityChange = () => {
      const isVisible = document.visibilityState === "visible";
      void ensureRemoteAudioPlaying(false);
      if (shouldMicRef.current) {
        void ensureMicHealth(isVisible);
      }
      schedule(() => {
        void ensureRemoteAudioPlaying(false);
        if (shouldMicRef.current) {
          void ensureMicHealth(isVisible);
        }
      }, 200);
      schedule(() => {
        void ensureRemoteAudioPlaying(false);
        if (shouldMicRef.current) {
          void ensureMicHealth(isVisible);
        }
      }, 700);
    };

    const handleUserGesture = () => {
      if (isUnmountingRef.current) return;
      void ensureRemoteAudioPlaying(true);
      if (shouldMicRef.current) {
        void ensureMicHealth(false);
      }
    };

    room.on(RoomEvent.Connected, handleConnected);
    room.on(RoomEvent.Reconnected, handleReconnected);
    room.on(RoomEvent.AudioPlaybackStatusChanged, handleAudioPlaybackStatusChanged);
    room.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    room.on(RoomEvent.LocalTrackPublished, handleLocalTrackPublished);
    room.on(RoomEvent.MediaDevicesChanged, handleMediaDevicesChanged);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pointerdown", handleUserGesture, { capture: true, passive: true });
    window.addEventListener("touchend", handleUserGesture, { capture: true, passive: true });
    window.addEventListener("keydown", handleUserGesture, { capture: true, passive: true });

    return () => {
      recoveryTimers.forEach((t) => clearTimeout(t));
      recoveryTimers.clear();
      detachMicTrackListeners?.();

      room.off(RoomEvent.Connected, handleConnected);
      room.off(RoomEvent.Reconnected, handleReconnected);
      room.off(RoomEvent.AudioPlaybackStatusChanged, handleAudioPlaybackStatusChanged);
      room.off(RoomEvent.TrackSubscribed, handleTrackSubscribed);
      room.off(RoomEvent.LocalTrackPublished, handleLocalTrackPublished);
      room.off(RoomEvent.MediaDevicesChanged, handleMediaDevicesChanged);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pointerdown", handleUserGesture, { capture: true });
      window.removeEventListener("touchend", handleUserGesture, { capture: true });
      window.removeEventListener("keydown", handleUserGesture, { capture: true });
    };
  }, [room, ensureRemoteAudioPlaying, ensureMicHealth]);

  return null;
}
