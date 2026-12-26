"use client";

import { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { GuestUser, Junction, JunctionParticipant, RoomChatMessage, UserRole, WaitingGuest } from "@/lib/types";
import { useUser } from "@/hooks/useUser";
import { UserAvatar, AVATAR_ICON_MAP } from "@/components/ui/UserAvatar";
import { ProfilePreviewModal } from "@/components/profile/ProfilePreviewModal";
import { InviteFriendsModal } from "./InviteFriendsModal";
import confetti from "canvas-confetti";
import { getCardThemeStyle } from "@/lib/card-themes";
import { supabase } from "@/lib/supabase";
import { useScreenWakeLock } from "@/hooks/useScreenWakeLock";
import { useBackgroundVoiceKeepAlive } from "@/hooks/useBackgroundVoiceKeepAlive";
import { LiveKitBackgroundAudioGuard } from "./LiveKitBackgroundAudioGuard";
import { useActiveJunction } from "@/components/providers/ActiveJunctionContext";
import { LiveKitRoom, useTracks, useLocalParticipant, useRemoteParticipants, useRoomContext, useConnectionState, AudioTrack, StartAudio } from "@livekit/components-react";
import { Track, RoomEvent, ConnectionState, DisconnectReason } from "livekit-client";
import {
  getTabId,
  getActiveTabSession,
  isCurrentTabActiveOwner,
  claimJunctionSession,
  releaseJunctionSession,
  listenToTabSessionEvents,
  sendLeaveBeacon,
  markLeaveBeaconSent,
  hasLeaveBeaconBeenSent,
  clearLeaveBeaconMark,
} from "@/lib/junction-tab-coordinator";
import {
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  PhoneOff,
  MessageSquare,
  MessageCircle,
  Smile,
  Users,
  Share2,
  AlertCircle,
  Radio,
  Send,
  X,
  Volume1,
  UserPlus,
  GripVertical,
  Flame,
  Rocket,
  Heart,
  Sparkles,
  Crown,
  Shield,
  ThumbsUp,
  Activity,
  MoreVertical,
  Reply,
  Edit2,
  Trash2,
  ChevronDown,
  Lock,
  Unlock,
  Loader2,
  Check,
  ArrowLeftRight,
  LogIn,
  RotateCw,
  Search,
  Bell,
  BellOff,
  Eye,
  EyeOff,
  Minimize2,
  Maximize2,
  Ban,
  ShieldCheck,
  Zap,
  UserX,
  UserMinus,
  Disc3,
  Headphones,
  Clock,
} from "lucide-react";
import { MusicDeck } from "./music/MusicDeck";
import { MusicModal } from "./music/MusicModal";
import { SaveToPlaylistModal } from "./music/SaveToPlaylistModal";
import { RoomMusicState, MusicTrack, QueuedTrack, UserPlaylist } from "@/lib/music-types";
import { useUserPlaylists } from "@/hooks/useUserPlaylists";
import { parseMessageContent } from "@/lib/chat-utils";
import { detectSafetyConcern, hasBlockedMaliciousLink } from "@/lib/safety-utils";
import { RotatingVibeBanner, SafetyComposerNudge, SafeMessageText } from "@/components/safety/SafetyNudges";
import { RoleBadge, RoleAvatarDot } from "@/components/ui/RoleBadge";
import { TenureBadge } from "@/components/ui/TenureBadge";
import { isGuestAccount } from "@/lib/tenure-badge";
import {
  VectorReaction,
  EmojiReactionItem,
  FRIENDS_EMOJI_REACTIONS,
} from "@/components/voice/reactions/friendsEmojis";
import { FloatingReactionOverlay } from "@/components/voice/reactions/FloatingReactionOverlay";
import { FriendReactionPicker } from "@/components/voice/reactions/FriendReactionPicker";
import { socialService } from "@/lib/social-service";

interface JunctionRoomProps {
  junctionId: string;
  guest: GuestUser;
  isMinimized?: boolean;
  onMinimize?: () => void;
  onMaximize?: () => void;
  onLeave?: () => void;
}

interface InRoomPopupMessage {
  id: string;
  senderName: string;
  avatar?: string;
  color?: string;
  text: string;
  isWhisper: boolean;
  targetIdentity?: string;
  timestamp: number;
}

// Backward compatible alias
const EMOJI_REACTIONS = FRIENDS_EMOJI_REACTIONS;

const LIVEKIT_ROOM_OPTIONS = {
  dynacast: false,
  adaptiveStream: false,
  singlePeerConnection: true,
  disconnectOnPageLeave: true,
  publishDefaults: {
    stopMicTrackOnMute: false,
    dtx: true,
    red: true,
  },
  audioCaptureDefaults: {
    noiseSuppression: true,
    echoCancellation: true,
    autoGainControl: true,
  },
};

const LIVEKIT_CONNECT_OPTIONS = {
  autoSubscribe: true,
  maxRetries: 3,
  peerConnectionTimeout: 10000,
  websocketTimeout: 10000,
};

function RemoteAudioPipeline({
  participantVolumes,
  isDeafened,
  roomBlockedSet,
}: {
  participantVolumes: Record<string, number>;
  isDeafened: boolean;
  roomBlockedSet: Set<string>;
}) {
  const room = useRoomContext();

  // STRICTLY filter out local participant so own voice is NEVER looped back to oneself
  const audioTracks = useTracks(
    [Track.Source.Microphone, Track.Source.ScreenShareAudio],
    { onlySubscribed: true }
  ).filter((trackRef) => !trackRef.participant.isLocal && trackRef.publication?.kind === Track.Kind.Audio);

  const getSafeVolume = (identity?: string, ...uniqueIds: (string | undefined)[]) => {
    if (isDeafened) return 0;
    const cleanId = (identity || "").trim().toLowerCase();

    // Strictly mute blocked users in room by unique ID/identity (NEVER casual display name)
    if (roomBlockedSet.size > 0) {
      if (cleanId && roomBlockedSet.has(cleanId)) return 0;
      for (const extra of uniqueIds) {
        if (extra && roomBlockedSet.has(extra.trim().toLowerCase())) return 0;
      }
    }

    let vol = 100;
    if (cleanId && participantVolumes[cleanId] !== undefined) {
      vol = participantVolumes[cleanId];
    } else if (cleanId && participantVolumes[cleanId.toLowerCase()] !== undefined) {
      vol = participantVolumes[cleanId.toLowerCase()];
    }
    for (const extra of uniqueIds) {
      if (extra) {
        const cExtra = extra.trim().toLowerCase();
        if (participantVolumes[cExtra] !== undefined) {
          vol = participantVolumes[cExtra];
          break;
        }
      }
    }
    return Math.min(1, Math.max(0, vol / 100));
  };

  // Sync LiveKit native volume controller across all remote participants and tracks
  useEffect(() => {
    if (!room) return;

    try {
      room.remoteParticipants.forEach((remoteParticipant) => {
        let meta: any = {};
        if (remoteParticipant.metadata) {
          try {
            meta = JSON.parse(remoteParticipant.metadata);
          } catch { }
        }
        const safeVolume = getSafeVolume(
          remoteParticipant.identity,
          meta.id,
          meta.username
        );

        // 1. Direct LiveKit RemoteParticipant setVolume API (Microphone & ScreenShare)
        try {
          if (typeof remoteParticipant.setVolume === "function") {
            remoteParticipant.setVolume(safeVolume, Track.Source.Microphone);
            remoteParticipant.setVolume(safeVolume, Track.Source.ScreenShareAudio);
          }
        } catch (e) { }

        // 2. Set on each track publication and any attached media elements
        remoteParticipant.audioTrackPublications.forEach((pub) => {
          const track = pub.track;
          if (track) {
            try {
              if (typeof (track as any).setVolume === "function") {
                (track as any).setVolume(safeVolume);
              }
            } catch (e) { }

            try {
              const attached = (track as any).attachedElements;
              if (attached) {
                const els = Array.isArray(attached) ? attached : Array.from(attached);
                for (const el of els as HTMLMediaElement[]) {
                  if (el) {
                    el.volume = safeVolume;
                    el.muted = isDeafened || safeVolume === 0;
                  }
                }
              }
            } catch (e) { }
          }
        });
      });
    } catch (err) {
      console.warn("LiveKit native volume sync error:", err);
    }
  }, [room, participantVolumes, isDeafened, audioTracks, roomBlockedSet]);

  return (
    <div style={{ display: "none" }} aria-hidden="true">
      {audioTracks.map((trackRef) => {
        const id = trackRef.participant.identity;
        let meta: any = {};
        if (trackRef.participant.metadata) {
          try {
            meta = JSON.parse(trackRef.participant.metadata);
          } catch { }
        }
        const safeVolume = getSafeVolume(id, meta.id, meta.username);
        return (
          <AudioTrack
            key={trackRef.publication?.trackSid || `${id}_${trackRef.source}`}
            trackRef={trackRef}
            volume={safeVolume}
            muted={isDeafened || safeVolume === 0}
            ref={(element) => {
              if (element) {
                element.setAttribute("playsinline", "true");
                element.setAttribute("webkit-playsinline", "true");
                element.autoplay = true;
                element.volume = safeVolume;
                element.muted = isDeafened || safeVolume === 0;
              }
            }}
          />
        );
      })}
      <StartAudio label="Tap to enable room audio" />
    </div>
  );
}

function LiveKitDataSync({
  junctionId,
  localParticipantData,
  onMessage,
  publishRef,
  onSpeakingChange,
  onParticipantSync,
  onRemoteParticipantsChange,
  onParticipantLeave,
  onParticipantJoin,
}: {
  junctionId?: string;
  localParticipantData?: JunctionParticipant | null;
  onMessage: (data: any) => void;
  publishRef: React.MutableRefObject<((data: any) => void) | null>;
  onSpeakingChange: (speakingIdentities: string[]) => void;
  onParticipantSync?: () => void;
  onRemoteParticipantsChange?: (participants: JunctionParticipant[]) => void;
  onParticipantLeave?: (identity: string, extraId?: string) => void;
  onParticipantJoin?: (identity: string, extraId?: string) => void;
}) {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const remoteParticipants = useRemoteParticipants();
  const connectionState = useConnectionState();
  const pendingDisconnectTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const localParticipantDataRef = useRef(localParticipantData);
  localParticipantDataRef.current = localParticipantData;
  const hasAnnouncedJoinForStateRef = useRef<string | null>(null);

  const mapRemoteParticipantsList = useCallback((rps: any[]): JunctionParticipant[] => {
    return rps.map((rp) => {
      let meta: any = {};
      if (rp.metadata) {
        try {
          meta = JSON.parse(rp.metadata);
        } catch { }
      }
      return {
        id: meta.id || rp.sid || rp.identity,
        identity: rp.identity,
        username: meta.username || rp.identity,
        name: rp.name || meta.displayName || meta.name || rp.identity,
        displayName: rp.name || meta.displayName || meta.name || rp.identity,
        avatar: meta.avatar || "zap",
        color: meta.color || "#6366F1",
        cardBgColor: meta.cardBgColor || "#465B73",
        role: meta.role || "speaker",
        userRole: meta.userRole || "user",
        accountCreatedAt: typeof meta.accountCreatedAt === "number" && meta.accountCreatedAt > 0 ? meta.accountCreatedAt : undefined,
        isGuest: meta.isGuest !== undefined ? Boolean(meta.isGuest) : isGuestAccount({ id: meta.id, identity: rp.identity, username: meta.username }),
        isMuted: !rp.isMicrophoneEnabled,
        isMutedByMod: meta.isMutedByMod !== undefined ? Boolean(meta.isMutedByMod) : undefined,
        isSpeaking: rp.isSpeaking,
        connectionQuality: rp.connectionQuality === "poor" ? "poor" : "excellent",
        joinedAt: typeof meta.joinedAt === "number" && meta.joinedAt > 0 ? meta.joinedAt : 0,
      };
    });
  }, []);

  // Instant real-time sync of all WebRTC peers: anyone connected to voice will immediately have their card visible
  useEffect(() => {
    if (!onRemoteParticipantsChange) return;
    onRemoteParticipantsChange(mapRemoteParticipantsList(remoteParticipants));
  }, [remoteParticipants, onRemoteParticipantsChange, mapRemoteParticipantsList]);

  useEffect(() => {
    if (!room) return;
    const syncRoomRemoteParticipants = () => {
      if (onRemoteParticipantsChange && room.remoteParticipants) {
        onRemoteParticipantsChange(mapRemoteParticipantsList(Array.from(room.remoteParticipants.values())));
      }
    };

    const handleData = (
      payload: Uint8Array,
      participant?: any,
      kind?: any,
      topic?: string
    ) => {
      try {
        const strData = new TextDecoder().decode(payload);
        const parsed = JSON.parse(strData);
        onMessage(parsed);
      } catch (err) { }
    };
    room.on(RoomEvent.DataReceived, handleData);

    const handleActiveSpeakers = (speakers: any[]) => {
      onSpeakingChange(speakers.map(s => s.identity));
    };
    room.on(RoomEvent.ActiveSpeakersChanged, handleActiveSpeakers);

    const handleParticipantChange = () => {
      syncRoomRemoteParticipants();
      onParticipantSync?.();
    };

    const handleParticipantConnected = (remotePeer: any) => {
      const cleanIdent = (remotePeer?.identity || "").toLowerCase().trim();
      if (cleanIdent) {
        const pendingTimer = pendingDisconnectTimersRef.current.get(cleanIdent);
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          pendingDisconnectTimersRef.current.delete(cleanIdent);
        }
      }
      if (remotePeer?.identity || remotePeer?.sid) {
        let meta: any = {};
        if (remotePeer?.metadata) {
          try {
            meta = JSON.parse(remotePeer.metadata);
          } catch { }
        }
        onParticipantJoin?.(remotePeer.identity, meta.id || remotePeer.sid);
      }
      syncRoomRemoteParticipants();
      onParticipantSync?.();
    };

    const handleParticipantDisconnected = (remotePeer: any) => {
      const pIdentity = remotePeer?.identity;
      const pSid = remotePeer?.sid;
      const cleanIdent = (pIdentity || "").toLowerCase().trim();

      // If LiveKit already holds another active connection with the same identity (e.g. DUPLICATE_IDENTITY
      // during refresh or tab switch), do NOT mark them departed or fire peer eviction!
      const hasReplacement =
        Boolean(cleanIdent) &&
        Array.from(room.remoteParticipants.values()).some(
          (rp) => (rp.identity || "").toLowerCase().trim() === cleanIdent && rp.sid !== pSid
        );
      if (hasReplacement) {
        syncRoomRemoteParticipants();
        onParticipantSync?.();
        return;
      }

      let metaId: string | undefined;
      if (remotePeer?.metadata) {
        try {
          metaId = JSON.parse(remotePeer.metadata)?.id;
        } catch { }
      }

      if (pIdentity || pSid) {
        onParticipantLeave?.(pIdentity, metaId || pSid);
        const timerKey = cleanIdent || (pSid || "").toLowerCase();
        const existingTimer = pendingDisconnectTimersRef.current.get(timerKey);
        if (existingTimer) clearTimeout(existingTimer);

        // Wait 1.5s before sending peer_eviction / room_participant_left so brief WebRTC reconnects
        // or fast reloads don't falsely evict an active participant from the DB or room UI.
        const evictionTimer = setTimeout(() => {
          pendingDisconnectTimersRef.current.delete(timerKey);
          if (!room || room.state === ConnectionState.Disconnected) return;
          const stillAbsent =
            !cleanIdent ||
            !Array.from(room.remoteParticipants.values()).some(
              (rp) => (rp.identity || "").toLowerCase().trim() === cleanIdent
            );
          if (!stillAbsent) {
            onParticipantJoin?.(pIdentity, metaId || pSid);
            syncRoomRemoteParticipants();
            onParticipantSync?.();
            return;
          }

          fetch(`/api/junctions/${junctionId}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "leave",
              identity: pIdentity,
              participantId: metaId || pSid,
              source: "peer_eviction",
            }),
          })
            .catch(() => { })
            .finally(() => {
              onParticipantSync?.();
            });

          if (room.state === ConnectionState.Connected) {
            publishRef.current?.({
              type: "room_participant_left",
              payload: { identity: pIdentity, id: metaId || pSid },
            });
          }
        }, 1500);
        pendingDisconnectTimersRef.current.set(timerKey, evictionTimer);
      } else {
        onParticipantSync?.();
      }
      syncRoomRemoteParticipants();
    };

    const handleMetadataChange = () => {
      syncRoomRemoteParticipants();
      onParticipantSync?.();
    };

    room.on(RoomEvent.Connected, handleParticipantChange);
    room.on(RoomEvent.Reconnected, handleParticipantChange);
    room.on(RoomEvent.ParticipantConnected, handleParticipantConnected);
    room.on(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
    room.on(RoomEvent.ParticipantMetadataChanged, handleMetadataChange);

    const pendingDisconnectTimers = pendingDisconnectTimersRef.current;
    return () => {
      pendingDisconnectTimers.forEach((t) => clearTimeout(t));
      pendingDisconnectTimers.clear();
      room.off(RoomEvent.DataReceived, handleData);
      room.off(RoomEvent.ActiveSpeakersChanged, handleActiveSpeakers);
      room.off(RoomEvent.Connected, handleParticipantChange);
      room.off(RoomEvent.Reconnected, handleParticipantChange);
      room.off(RoomEvent.ParticipantConnected, handleParticipantConnected);
      room.off(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
      room.off(RoomEvent.ParticipantMetadataChanged, handleMetadataChange);
    };
  }, [room, junctionId, onMessage, onSpeakingChange, onParticipantSync, onParticipantLeave, onParticipantJoin, onRemoteParticipantsChange, mapRemoteParticipantsList, publishRef]);

  useEffect(() => {
    if (localParticipant) {
      publishRef.current = async (data: any) => {
        try {
          if (!room || room.state !== ConnectionState.Connected) return;
          const strData = JSON.stringify(data);
          const encoded = new TextEncoder().encode(strData);
          await localParticipant.publishData(encoded, { reliable: true });
        } catch (err: any) {
          if (
            err?.message?.includes("PC manager is closed") ||
            err?.message?.includes("closed") ||
            err?.name === "UnexpectedConnectionState"
          ) {
            return;
          }
          console.warn("LiveKit publish notice:", err);
        }
      };
    }
    return () => {
      publishRef.current = null;
    };
  }, [room, localParticipant, publishRef]);

  useEffect(() => {
    if (!room || !localParticipant || connectionState !== ConnectionState.Connected) {
      if (connectionState !== ConnectionState.Connected) {
        hasAnnouncedJoinForStateRef.current = null;
      }
      return;
    }

    const announceKey = `${room.name || ""}:${localParticipant.sid || localParticipant.identity}`;
    if (hasAnnouncedJoinForStateRef.current !== announceKey) {
      hasAnnouncedJoinForStateRef.current = announceKey;
      const pData = localParticipantDataRef.current;
      const payloadData = pData
        ? {
            type: "room_participant_joined",
            payload: { participant: pData },
          }
        : { type: "room_participants_updated" };

      localParticipant
        .publishData(new TextEncoder().encode(JSON.stringify(payloadData)), {
          reliable: true,
        })
        .catch(() => {});

      onParticipantSync?.();
    }
  }, [room, connectionState, localParticipant, onParticipantSync]);

  return null;
}

function RoomLifecycleListener({
  onRoomInstance,
  onSignalConnected,
  onConnected,
  onDisconnected,
  onConnectionStateChange,
}: {
  onRoomInstance: (room: any) => void;
  onSignalConnected?: () => void;
  onConnected: () => void;
  onDisconnected?: (reason?: DisconnectReason) => void;
  onConnectionStateChange?: (state: ConnectionState) => void;
}) {
  const room = useRoomContext();
  const connectionState = useConnectionState();

  const onRoomInstanceRef = useRef(onRoomInstance);
  onRoomInstanceRef.current = onRoomInstance;
  const onSignalConnectedRef = useRef(onSignalConnected);
  onSignalConnectedRef.current = onSignalConnected;
  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;
  const onDisconnectedRef = useRef(onDisconnected);
  onDisconnectedRef.current = onDisconnected;
  const onConnectionStateChangeRef = useRef(onConnectionStateChange);
  onConnectionStateChangeRef.current = onConnectionStateChange;

  useEffect(() => {
    if (!room) return;
    onRoomInstanceRef.current(room);

    const handleSignalConnected = () => {
      onSignalConnectedRef.current?.();
    };
    const handleDisconnected = (reason?: DisconnectReason) => {
      onDisconnectedRef.current?.(reason);
    };

    room.on(RoomEvent.SignalConnected, handleSignalConnected);
    room.on(RoomEvent.Disconnected, handleDisconnected);
    return () => {
      room.off(RoomEvent.SignalConnected, handleSignalConnected);
      room.off(RoomEvent.Disconnected, handleDisconnected);
    };
  }, [room]);

  useEffect(() => {
    onConnectionStateChangeRef.current?.(connectionState);
    if (connectionState === ConnectionState.Connected) {
      onConnectedRef.current();
    }
  }, [connectionState]);

  return null;
}

function RoomConnectionOverlay() {
  const connectionState = useConnectionState();
  if (connectionState === ConnectionState.Reconnecting) {
    return (
      <div className="fixed inset-0 z-[100] bg-background/95 backdrop-blur-md flex flex-col items-center justify-center animate-fadeIn text-white pointer-events-auto">
        <Activity size={32} className="animate-pulse text-indigo-400 mb-4" />
        <h2 className="text-xl font-bold mb-2 tracking-tight">Reconnecting...</h2>
        <p className="text-sm text-slate-400 font-light">Restoring your secure audio connection</p>
      </div>
    );
  }
  return null;
}

export function JunctionRoom({
  junctionId,
  guest,
  isMinimized = false,
  onMinimize,
  onMaximize,
  onLeave,
}: JunctionRoomProps) {
  const router = useRouter();
  const { setActiveJunctionId } = useActiveJunction();

  // Secure connection staging & clean exit state
  const [isConnectingOverlayOpen, setIsConnectingOverlayOpen] = useState(true);
  const [connectionStep, setConnectionStep] = useState<"auth" | "allocating" | "handshaking" | "connected" | "error">("auth");
  const [connectionProgress, setConnectionProgress] = useState<number>(15);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [connectionElapsedMs, setConnectionElapsedMs] = useState<number>(0);
  const [isLeaving, setIsLeaving] = useState(false);
  const [exitStep, setExitStep] = useState<"disconnecting" | "ended">("disconnecting");
  const [leaveElapsedMs, setLeaveElapsedMs] = useState<number>(0);
  const liveKitRoomRef = useRef<any>(null);
  const isLiveKitConnectedRef = useRef(false);
  const isLiveKitConfiguredRef = useRef(true);
  const connectStartedAtRef = useRef<number>(Date.now());
  const leaveStartedAtRef = useRef<number>(0);
  const connectRetryCountRef = useRef<number>(0);
  const connectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const overlayCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const musicSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chatSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isRetryingConnectionRef = useRef<boolean>(false);
  const liveKitDisconnectResolveRef = useRef<(() => void) | null>(null);

  const clearConnectionTimers = useCallback(() => {
    if (connectTimeoutRef.current) {
      clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }
    if (overlayCloseTimerRef.current) {
      clearTimeout(overlayCloseTimerRef.current);
      overlayCloseTimerRef.current = null;
    }
    if (musicSyncTimerRef.current) {
      clearTimeout(musicSyncTimerRef.current);
      musicSyncTimerRef.current = null;
    }
    if (chatSyncTimerRef.current) {
      clearTimeout(chatSyncTimerRef.current);
      chatSyncTimerRef.current = null;
    }
  }, []);

  // Live elapsed timer for connecting overlay (updates only while actively connecting)
  useEffect(() => {
    if (!isConnectingOverlayOpen || connectionStep === "connected" || connectionStep === "error") {
      return;
    }
    const tick = () => {
      setConnectionElapsedMs(Math.max(0, Date.now() - connectStartedAtRef.current));
    };
    tick();
    const id = setInterval(tick, 100);
    return () => clearInterval(id);
  }, [isConnectingOverlayOpen, connectionStep]);

  // Live elapsed timer for leaving overlay (updates only while actively disconnecting)
  useEffect(() => {
    if (!isLeaving || exitStep !== "disconnecting") {
      return;
    }
    const tick = () => {
      setLeaveElapsedMs(Math.max(0, Date.now() - leaveStartedAtRef.current));
    };
    tick();
    const id = setInterval(tick, 100);
    return () => clearInterval(id);
  }, [isLeaving, exitStep]);

  // LiveKit real-time remote participants state for zero-latency card synchronization
  const [liveKitRemoteParticipants, setLiveKitRemoteParticipants] = useState<JunctionParticipant[]>([]);

  // Room & participants state with instant cache retrieval
  const [junction, setJunction] = useState<Junction | null>(() => {
    if (typeof window !== "undefined") {
      try {
        const cached = sessionStorage.getItem("yapclub_cached_junctions");
        if (cached) {
          const list: Junction[] = JSON.parse(cached);
          const found = list.find((j) => j.id === junctionId);
          if (found) return found;
        }
      } catch { }
    }
    return null;
  });
  const [participants, setParticipants] = useState<JunctionParticipant[]>(() => {
    if (typeof window !== "undefined") {
      try {
        const cached = sessionStorage.getItem("yapclub_cached_junctions");
        if (cached) {
          const list: Junction[] = JSON.parse(cached);
          const found = list.find((j) => j.id === junctionId);
          if (found?.participants) return found.participants;
        }
      } catch { }
    }
    return [];
  });
  const [isLoading, setIsLoading] = useState(() => {
    if (typeof window !== "undefined") {
      try {
        const cached = sessionStorage.getItem("yapclub_cached_junctions");
        if (cached) {
          const list: Junction[] = JSON.parse(cached);
          if (list.some((j) => j.id === junctionId)) return false;
        }
      } catch { }
    }
    return true;
  });
  const [error, setError] = useState<string | null>(null);
  const [kickedNotice, setKickedNotice] = useState<string | null>(null);

  // Audio state - initial join is ALWAYS MUTED by default
  const [isMuted, setIsMuted] = useState(true);
  const [isDeafened, setIsDeafened] = useState(false);
  const [isAudioPlaybackBlocked, setIsAudioPlaybackBlocked] = useState(false);
  const kickstartBackgroundAudioRef = useRef<(() => void) | null>(null);
  const [isMutedByMod, setIsMutedByMod] = useState(() => {
    if (typeof window !== "undefined") {
      return sessionStorage.getItem(`junction_mod_muted_${junctionId}`) === "true";
    }
    return false;
  });
  const [mediaStream, setMediaStream] = useState<MediaStream | null>(null);
  const { user, isRegistered, refreshUser } = useUser();

  const myId = (isRegistered && user?.id) || guest?.id || "guest_" + Date.now();
  // Unique canonical identity: registered username for authenticated accounts, unique guest ID for guests.
  // NEVER use guest display name as identity, so registered users and guests with the same name never collide!
  const myIdentity = (isRegistered && user?.username)
    ? user.username
    : (isRegistered && user?.id ? user.id : (guest?.id || myId));
  const myDisplayName = (isRegistered && (user?.displayName || user?.name))
    || user?.displayName
    || user?.name
    || guest?.displayName
    || guest?.name
    || "Guest";

  const [localRoleOverride, setLocalRoleOverride] = useState<UserRole | null>(null);
  const localRoleOverrideRef = useRef<UserRole | null>(null);
  localRoleOverrideRef.current = localRoleOverride;

  const isLocalIdentity = useCallback((target?: string | null) => {
    if (!target) return false;
    const clean = target.trim().toLowerCase();
    const myIdClean = myId.trim().toLowerCase();
    const myIdentityClean = myIdentity.trim().toLowerCase();
    if (clean === myIdentityClean || clean === myIdClean) return true;
    if (user?.id && clean === user.id.trim().toLowerCase()) return true;
    if (user?.username && clean === user.username.trim().toLowerCase()) return true;
    if (guest?.id && clean === guest.id.trim().toLowerCase()) return true;
    return false;
  }, [myIdentity, myId, user?.id, user?.username, guest?.id]);

  const isLocalParticipant = useCallback((p?: { id?: string; identity?: string; name?: string; username?: string; displayName?: string } | null) => {
    if (!p) return false;
    if (p.id && isLocalIdentity(p.id)) return true;
    if (p.identity && isLocalIdentity(p.identity)) return true;
    if (p.username && isLocalIdentity(p.username)) return true;
    return false;
  }, [isLocalIdentity]);

  const joinedJunctionIdRef = useRef<string | null>(null);
  const isJoiningRef = useRef<boolean>(false);
  const hasJoinedSuccessfullyRef = useRef<boolean>(false);
  const hasAttemptedAuthRefreshRef = useRef<boolean>(false);
  const localJoinedAtRef = useRef<number>(Date.now());
  const hasSentUnloadBeacon = useRef<boolean>(false);
  const joinNonceRef = useRef<string>("");
  const isLeavingRef = useRef<boolean>(false);
  isLeavingRef.current = isLeaving;
  const departedMapRef = useRef<Map<string, { at: number; reason: "leave" | "kick" }>>(new Map());
  const [departedRevision, setDepartedRevision] = useState(0);
  const joinedAtMapRef = useRef<Map<string, number>>(new Map());

  const latestSessionRef = useRef({
    junctionId,
    myIdentity,
    myId,
    userId: user?.id,
    username: user?.username,
    guestId: guest?.id,
  });
  latestSessionRef.current = {
    junctionId,
    myIdentity,
    myId,
    userId: user?.id,
    username: user?.username,
    guestId: guest?.id,
  };

  const getAllLocalIdentities = useCallback(() => {
    const s = latestSessionRef.current;
    return Array.from(
      new Set([s.myIdentity, s.myId, s.userId, s.username, s.guestId].filter(Boolean) as string[])
    );
  }, []);

  const markParticipantDeparted = useCallback((...identifiers: (string | undefined | null)[]) => {
    const now = Date.now();
    let changed = false;
    identifiers.forEach((id) => {
      if (id) {
        const clean = id.toLowerCase().trim();
        if (clean) {
          const existing = departedMapRef.current.get(clean);
          // Preserve kick reason if recently kicked
          const reason = existing && existing.reason === "kick" && now - existing.at < 12000 ? "kick" : "leave";
          departedMapRef.current.set(clean, { at: now, reason });
          changed = true;
        }
      }
    });
    if (changed) setDepartedRevision((v) => v + 1);
  }, []);

  const markParticipantKicked = useCallback((...identifiers: (string | undefined | null)[]) => {
    const now = Date.now();
    let changed = false;
    identifiers.forEach((id) => {
      if (id) {
        const clean = id.toLowerCase().trim();
        if (clean) {
          departedMapRef.current.set(clean, { at: now, reason: "kick" });
          changed = true;
        }
      }
    });
    if (changed) setDepartedRevision((v) => v + 1);
  }, []);

  const unmarkParticipantDeparted = useCallback((...identifiers: (string | undefined | null)[]) => {
    let changed = false;
    identifiers.forEach((id) => {
      if (id) {
        const clean = id.toLowerCase().trim();
        if (clean && departedMapRef.current.delete(clean)) {
          changed = true;
        }
      }
    });
    if (changed) setDepartedRevision((v) => v + 1);
  }, []);

  const getDepartureEntry = useCallback((p?: { id?: string; identity?: string; username?: string; name?: string } | null) => {
    if (!p || isLocalParticipant(p)) return null;
    const map = departedMapRef.current;
    if (map.size === 0) return null;
    const now = Date.now();
    const keys = [p.identity, p.username, p.id, p.name]
      .filter(Boolean)
      .map((s) => s!.toLowerCase().trim());

    for (const k of keys) {
      const entry = map.get(k);
      if (!entry) continue;
      const ttl = entry.reason === "kick" ? 12_000 : 8_000;
      if (now - entry.at > ttl) {
        map.delete(k);
        continue;
      }
      return entry;
    }
    return null;
  }, [isLocalParticipant]);

  const isDeparted = useCallback((p?: { id?: string; identity?: string; username?: string; name?: string } | null) => {
    return Boolean(getDepartureEntry(p));
  }, [getDepartureEntry]);

  // User platform clearance & identity - guests NEVER receive elevated platform roles
  const myParticipant = participants.find((p) => isLocalParticipant(p));
  const myEffectiveRole: UserRole =
    isRegistered && user?.id
      ? (localRoleOverride || user.role || (myParticipant?.userRole && myParticipant.userRole !== "user" ? myParticipant.userRole : "user"))
      : "user";

  const myPlatformRole = myEffectiveRole;
  const isSuperAdmin = myEffectiveRole === "super_admin";
  const isAdmin = isSuperAdmin || myEffectiveRole === "admin";
  const isManager = isAdmin || myEffectiveRole === "manager";
  const isStaff = isManager;

  const getAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.access_token) {
        headers["Authorization"] = `Bearer ${session.access_token}`;
      }
    } catch (e) {
      console.warn("Failed to retrieve supabase session in JunctionRoom:", e);
    }
    const callerUser = user?.username || myIdentity;
    if (callerUser) {
      headers["x-requester-username"] = callerUser;
    }
    if (myPlatformRole) {
      headers["x-requester-role"] = myPlatformRole;
    }
    return headers;
  }, [user?.username, myIdentity, myPlatformRole]);

  // Prefetch junctions hub so minimize transition is instantaneous
  useEffect(() => {
    router.prefetch("/junctions");
  }, [router]);

  const [isLeaveModalOpen, setIsLeaveModalOpen] = useState(false);

  // ─── Music & Media Mode State (The AUX Cord & Shared Jukebox) ───
  const [musicState, setMusicState] = useState<RoomMusicState>({
    isActive: false,
    auxHolderIdentity: null,
    auxHolderName: null,
    auxStartedAt: null,
    currentTrack: null,
    isPlaying: false,
    seekTime: 0,
    lastSyncTime: Date.now(),
    queue: [],
  });
  const musicStateRef = useRef(musicState);
  musicStateRef.current = musicState;
  const [isMusicModalOpen, setIsMusicModalOpen] = useState(false);
  const [musicModalInitialTab, setMusicModalInitialTab] = useState<"playlists" | "youtube" | "queue" | "pass_dj">("youtube");
  const [isMusicExpanded, setIsMusicExpanded] = useState(false);
  const [hasJoinedMusic, setHasJoinedMusic] = useState(false);
  const [saveModalTrack, setSaveModalTrack] = useState<MusicTrack | null>(null);

  const {
    playlists: userPlaylists,
    isLoading: isLoadingPlaylists,
    createPlaylist,
    updatePlaylist,
    addTracksToPlaylist,
    removeTrackFromPlaylist,
  } = useUserPlaylists({
    isRegistered,
    autoLoad: isRegistered,
  });

  const handleToggleMusicExpand = useCallback(() => {
    setIsMusicExpanded((prev) => !prev);
  }, []);

  const handleJoinMusic = useCallback(() => {
    setHasJoinedMusic(true);
  }, []);

  const handleLeaveMusic = useCallback(() => {
    setHasJoinedMusic(false);
  }, []);

  const handleRequestSaveTrack = useCallback((track: MusicTrack) => {
    setSaveModalTrack(track);
  }, []);

  const handleOpenMusicModal = useCallback((tab?: "playlists" | "youtube" | "queue" | "pass_dj") => {
    const resolvedTab =
      tab ??
      (musicStateRef.current.isActive
        ? "queue"
        : isRegistered && userPlaylists.length > 0
          ? "playlists"
          : "youtube");
    setMusicModalInitialTab(resolvedTab);
    setIsMusicModalOpen(true);
  }, [isRegistered, userPlaylists.length]);

  // Floating Minimized Draggable Pill State & Handlers
  const [minimizedPillPos, setMinimizedPillPos] = useState<{ x: number; y: number } | null>(null);
  const [isDraggingPill, setIsDraggingPill] = useState(false);
  const pillDragRef = useRef<{
    startX: number;
    startY: number;
    initialX: number;
    initialY: number;
    hasMoved: boolean;
    pillWidth: number;
    pillHeight: number;
  }>({ startX: 0, startY: 0, initialX: 0, initialY: 0, hasMoved: false, pillWidth: 0, pillHeight: 0 });
  const minimizedPillRef = useRef<HTMLDivElement | null>(null);

  const handlePillPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const rect = minimizedPillRef.current?.getBoundingClientRect();
    if (!rect) return;

    pillDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      initialX: rect.left,
      initialY: rect.top,
      hasMoved: false,
      pillWidth: rect.width,
      pillHeight: rect.height,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePillPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const dx = e.clientX - pillDragRef.current.startX;
    const dy = e.clientY - pillDragRef.current.startY;

    if (!pillDragRef.current.hasMoved && Math.hypot(dx, dy) > 4) {
      pillDragRef.current.hasMoved = true;
      setIsDraggingPill(true);
    }

    if (pillDragRef.current.hasMoved) {
      const margin = 12;
      const maxX = Math.max(margin, window.innerWidth - pillDragRef.current.pillWidth - margin);
      const maxY = Math.max(margin, window.innerHeight - pillDragRef.current.pillHeight - margin);

      const newX = Math.max(margin, Math.min(maxX, pillDragRef.current.initialX + dx));
      const newY = Math.max(margin, Math.min(maxY, pillDragRef.current.initialY + dy));
      setMinimizedPillPos({ x: newX, y: newY });
    }
  };

  const handlePillPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch { }
    }
    if (isDraggingPill) {
      setIsDraggingPill(false);
    }
  };

  const handlePillClick = (e: React.MouseEvent) => {
    if (pillDragRef.current.hasMoved) {
      pillDragRef.current.hasMoved = false;
      return;
    }
    setMinimizedUnreadCount(0);
    onMaximize?.();
  };

  useEffect(() => {
    const handleResize = () => {
      setMinimizedPillPos((prev) => {
        if (!prev) return null;
        const margin = 12;
        const width = minimizedPillRef.current?.offsetWidth || 300;
        const height = minimizedPillRef.current?.offsetHeight || 52;
        const maxX = Math.max(margin, window.innerWidth - width - margin);
        const maxY = Math.max(margin, window.innerHeight - height - margin);
        return {
          x: Math.max(margin, Math.min(prev.x, maxX)),
          y: Math.max(margin, Math.min(prev.y, maxY)),
        };
      });
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);
  const [participantVolumes, setParticipantVolumes] = useState<Record<string, number>>(() => {
    if (typeof window !== "undefined") {
      try {
        const stored = localStorage.getItem("yapclub_participant_volumes");
        if (stored) return JSON.parse(stored);
      } catch (e) { }
    }
    return {};
  });

  useEffect(() => {
    try {
      localStorage.setItem("yapclub_participant_volumes", JSON.stringify(participantVolumes));
    } catch (e) { }
  }, [participantVolumes]);

  // In-Room Blocked Users state (mutes voice, messages, and reactions for this user across all junctions)
  const [roomBlockedIdentities, setRoomBlockedIdentities] = useState<string[]>(() => {
    if (typeof window !== "undefined") {
      try {
        const stored = localStorage.getItem(`yapclub_room_blocks_${myId}`);
        const globalStored = localStorage.getItem("yapclub_room_blocks_global");
        const set = new Set<string>();
        if (stored) {
          const arr = JSON.parse(stored);
          if (Array.isArray(arr)) arr.forEach((i: string) => i && set.add(i.toLowerCase()));
        }
        if (globalStored) {
          const arr = JSON.parse(globalStored);
          if (Array.isArray(arr)) arr.forEach((i: string) => i && set.add(i.toLowerCase()));
        }
        return Array.from(set);
      } catch (e) { }
    }
    return [];
  });

  // Re-sync local storage whenever myId changes or resolves
  useEffect(() => {
    if (typeof window === "undefined" || !myId) return;
    try {
      const stored = localStorage.getItem(`yapclub_room_blocks_${myId}`);
      if (stored) {
        const arr: string[] = JSON.parse(stored);
        if (Array.isArray(arr) && arr.length > 0) {
          setRoomBlockedIdentities((prev) => {
            const nextSet = new Set(prev.map((k) => k.toLowerCase()));
            let changed = false;
            arr.forEach((item) => {
              if (item && !nextSet.has(item.toLowerCase())) {
                nextSet.add(item.toLowerCase());
                changed = true;
              }
            });
            return changed ? Array.from(nextSet) : prev;
          });
        }
      }
    } catch (e) { }
  }, [myId]);

  // Sync with social block lists if authenticated user, fetching their full profiles so all aliases are covered
  useEffect(() => {
    if (!user?.id || !isRegistered) return;
    socialService
      .getBlockLists(user.id)
      .then(async ({ blockedByMeIds }) => {
        if (blockedByMeIds && blockedByMeIds.length > 0) {
          let blockedProfiles: any[] = [];
          try {
            const { data } = await supabase
              .from("profiles")
              .select("id, username")
              .in("id", blockedByMeIds);
            if (data) blockedProfiles = data;
          } catch (e) { }

          setRoomBlockedIdentities((prev) => {
            const nextSet = new Set(prev.map((k) => k.toLowerCase()));
            let changed = false;
            blockedByMeIds.forEach((id) => {
              const lower = id.toLowerCase();
              if (!nextSet.has(lower)) {
                nextSet.add(lower);
                changed = true;
              }
            });
            blockedProfiles.forEach((p) => {
              if (p.username && !nextSet.has(p.username.toLowerCase())) {
                nextSet.add(p.username.toLowerCase());
                changed = true;
              }
            });
            return changed ? Array.from(nextSet) : prev;
          });
        }
      })
      .catch(() => { });
  }, [user?.id, isRegistered]);

  // Persist room blocked users in localStorage both per-user and globally across junctions
  useEffect(() => {
    if (typeof window !== "undefined") {
      try {
        if (myId) {
          localStorage.setItem(`yapclub_room_blocks_${myId}`, JSON.stringify(roomBlockedIdentities));
        }
        localStorage.setItem("yapclub_room_blocks_global", JSON.stringify(roomBlockedIdentities));
      } catch (e) { }
    }
  }, [roomBlockedIdentities, myId]);

  const roomBlockedSet = useMemo(() => {
    return new Set(roomBlockedIdentities.map((k) => k.trim().toLowerCase()));
  }, [roomBlockedIdentities]);

  // Strictly check unique IDs / identities — NEVER casual display names!
  const isBlockedInRoom = useCallback(
    (
      target?:
        | JunctionParticipant
        | { id?: string; identity?: string; username?: string }
        | string
        | null,
      ...extraUniqueIdentifiers: (string | undefined | null)[]
    ) => {
      if (!target && extraUniqueIdentifiers.length === 0) return false;
      if (roomBlockedSet.size === 0) return false;

      const identifiers: string[] = [];
      if (typeof target === "string") {
        identifiers.push(target);
      } else if (target) {
        if (target.id) identifiers.push(target.id);
        if (target.identity) identifiers.push(target.identity);
        if (target.username) identifiers.push(target.username);
      }
      extraUniqueIdentifiers.forEach((id) => {
        if (id) identifiers.push(id);
      });

      return identifiers.some((ident) => {
        if (!ident) return false;
        const clean = ident.trim().toLowerCase();
        if (!clean) return false;
        return roomBlockedSet.has(clean);
      });
    },
    [roomBlockedSet]
  );

  const [activeSpeakers, setActiveSpeakers] = useState<string[]>([]);
  const handleActiveSpeakersChange = useCallback((nextSpeakers: string[]) => {
    const normalized = nextSpeakers.slice().sort();
    setActiveSpeakers((prev) => {
      if (
        prev.length === normalized.length &&
        prev.every((id, idx) => id === normalized[idx])
      ) {
        return prev;
      }
      return normalized;
    });
  }, []);

  // Instant platform suspension guard
  useEffect(() => {
    if (user?.isBanned || (guest as any)?.isBanned) {
      setKickedNotice("Your account has been suspended by YapClub moderation.");
      if (onLeave) onLeave();
    }
  }, [user?.isBanned, guest, onLeave]);

  // LiveKit state
  const [liveKitToken, setLiveKitToken] = useState<string | null>(null);
  const [liveKitUrl, setLiveKitUrl] = useState<string | null>(null);

  // Prevent device screen from sleeping while in room voice call
  const isRoomCallActive = !isLeaving && (hasJoinedSuccessfullyRef.current || !!liveKitToken);
  useScreenWakeLock(isRoomCallActive);

  // Moderation state
  const [isModDeckOpen, setIsModDeckOpen] = useState(false);
  const [activeModMenuParticipant, setActiveModMenuParticipant] = useState<string | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    participantIdentity: string;
  } | null>(null);

  // Participant Report Modal state
  const [reportingTarget, setReportingTarget] = useState<JunctionParticipant | null>(null);
  const [reportCategory, setReportCategory] = useState<string>("Inappropriate Audio");
  const [reportReasonText, setReportReasonText] = useState<string>("");
  const [isSubmittingReport, setIsSubmittingReport] = useState<boolean>(false);

  // Close participant moderation dropdown on Escape key or window resize
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuAnchor(null);
        setActiveModMenuParticipant(null);
      }
    };
    const handleDismiss = () => {
      setMenuAnchor(null);
      setActiveModMenuParticipant(null);
    };

    if (menuAnchor) {
      window.addEventListener("keydown", handleKeyDown);
      window.addEventListener("resize", handleDismiss);
      return () => {
        window.removeEventListener("keydown", handleKeyDown);
        window.removeEventListener("resize", handleDismiss);
      };
    }
  }, [menuAnchor]);

  // 3-Minute Moderator Claim Timer State
  const [claimTimerSeconds, setClaimTimerSeconds] = useState<number>(180);
  const [canClaimMod, setCanClaimMod] = useState<boolean>(false);
  const [isClaimingMod, setIsClaimingMod] = useState<boolean>(false);
  const [modNoticeToast, setModNoticeToast] = useState<string | null>(null);

  // Auto-dismiss modNoticeToast after 3.5 seconds
  useEffect(() => {
    if (modNoticeToast) {
      const timer = setTimeout(() => {
        setModNoticeToast(null);
      }, 3500);
      return () => clearTimeout(timer);
    }
  }, [modNoticeToast]);

  // Chat & Reactions state
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [rightPanelTab, setRightPanelTab] = useState<"chat" | "junctions">("chat");
  const [chatMessages, setChatMessages] = useState<RoomChatMessage[]>([]);
  const chatMessagesRef = useRef<RoomChatMessage[]>(chatMessages);
  chatMessagesRef.current = chatMessages;
  const hasSyncedChatHistoryRef = useRef<boolean>(false);
  const pendingChatSyncTimersRef = useRef<Map<string, NodeJS.Timeout>>(new Map());
  const [syncedHistoryCount, setSyncedHistoryCount] = useState<number>(0);
  const visibleChatMessages = useMemo(() => {
    return chatMessages.filter((msg) => {
      if (msg.senderId === "system") return true;
      return !isBlockedInRoom(msg.senderId, (msg as any).senderIdentity, (msg as any).identity);
    });
  }, [chatMessages, isBlockedInRoom]);
  const [inputMessage, setInputMessage] = useState("");
  const [dismissedSafetyKind, setDismissedSafetyKind] = useState<string | null>(null);
  const chatSafetyDetection = useMemo(
    () => detectSafetyConcern(inputMessage, "room"),
    [inputMessage]
  );
  useEffect(() => {
    if (!chatSafetyDetection) setDismissedSafetyKind(null);
  }, [chatSafetyDetection]);
  const [privateRecipient, setPrivateRecipient] = useState<string>("all");
  const [reactions, setReactions] = useState<VectorReaction[]>([]);
  const recentReactionPositionsRef = useRef<{ x: number; time: number }[]>([]);

  // Room Chat Typing Indicator state
  const [typingUsers, setTypingUsers] = useState<Record<string, { identity: string; name: string; timestamp: number; isWhisper?: boolean }>>({});
  const lastTypingBroadcastRef = useRef<number>(0);
  const stopTypingTimerRef = useRef<any>(null);

  const activeTypingList = useMemo(() => {
    return Object.values(typingUsers);
  }, [typingUsers]);

  // Auto-expire typing users after 4.5s of inactivity
  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      setTypingUsers((prev) => {
        let changed = false;
        const next: typeof prev = {};
        for (const [key, user] of Object.entries(prev)) {
          if (now - user.timestamp < 4500) {
            next[key] = user;
          } else {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 1500);

    return () => {
      clearInterval(interval);
      if (stopTypingTimerRef.current) clearTimeout(stopTypingTimerRef.current);
    };
  }, []);
  const [isReactionsOpen, setIsReactionsOpen] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false);

  // In-Room Whisper Chat: Show msgs / Not show msgs toggle state
  const [showInRoomPopups, setShowInRoomPopups] = useState<boolean>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("yapclub_show_inroom_popups");
      if (saved !== null) return saved === "true";
    }
    return true; // Default to Show msgs enabled
  });
  const [inRoomPopups, setInRoomPopups] = useState<InRoomPopupMessage[]>([]);

  // Refs for real-time LiveKit handlers to avoid stale closures
  const participantsRef = useRef(participants);
  participantsRef.current = participants;
  const isChatOpenRef = useRef(isChatOpen);
  isChatOpenRef.current = isChatOpen;
  const rightPanelTabRef = useRef(rightPanelTab);
  rightPanelTabRef.current = rightPanelTab;
  const showInRoomPopupsRef = useRef(showInRoomPopups);
  showInRoomPopupsRef.current = showInRoomPopups;
  const privateRecipientRef = useRef(privateRecipient);
  privateRecipientRef.current = privateRecipient;

  // Minimized Mode: Unread Chat Badge & State
  const [minimizedUnreadCount, setMinimizedUnreadCount] = useState<number>(0);
  const isMinimizedRef = useRef(isMinimized);
  isMinimizedRef.current = isMinimized;
  const seenIncomingMessageIdsRef = useRef<Set<string>>(new Set());

  // Automatically reset minimized unread counter whenever the room is expanded / maximized
  useEffect(() => {
    if (!isMinimized) {
      setMinimizedUnreadCount(0);
    }
  }, [isMinimized]);

  // Waiting Room state for locked rooms
  const [isWaitingRoom, setIsWaitingRoom] = useState(false);
  const [waitingStatus, setWaitingStatus] = useState<"waiting" | "admitted" | "denied">("waiting");
  const [joinAttempt, setJoinAttempt] = useState(0);
  const retryJoin = useCallback(() => {
    isJoiningRef.current = false;
    joinedJunctionIdRef.current = null;
    setIsWaitingRoom(false);
    setWaitingStatus("admitted");
    setJoinAttempt((c) => c + 1);
  }, []);

  // Host knock management queue
  const [waitingKnocks, setWaitingKnocks] = useState<WaitingGuest[]>([]);

  // Room Expiration Countdown (1s tick) & Duration Extension
  const [timeLeftMs, setTimeLeftMs] = useState<number | null>(null);
  const hasWarnedExpirationRef = useRef(false);
  const [isExpirationWarningOpen, setIsExpirationWarningOpen] = useState(false);
  const [isExtendMenuOpen, setIsExtendMenuOpen] = useState(false);
  const [isExtendingDuration, setIsExtendingDuration] = useState(false);

  useEffect(() => {
    if (!junction?.expiresAt) {
      setTimeLeftMs(null);
      setIsExpirationWarningOpen(false);
      return;
    }
    let timeoutId: ReturnType<typeof setTimeout>;
    let cancelled = false;

    const updateTime = () => {
      if (cancelled) return;
      const now = Date.now();
      const diff = junction.expiresAt! - now;
      if (diff <= 0) {
        setTimeLeftMs(0);
        setIsExpirationWarningOpen(false);
        setKickedNotice("This room's scheduled duration has ended. Returning to lobby...");
        return;
      }

      if (diff > 5 * 60 * 1000) {
        hasWarnedExpirationRef.current = false;
        setIsExpirationWarningOpen(false);
      } else if (diff <= 5 * 60 * 1000 && !hasWarnedExpirationRef.current) {
        hasWarnedExpirationRef.current = true;
        setIsExpirationWarningOpen(true);
      }

      // Above 90s remaining, UI only displays minutes ("54m left") so quantize updates
      // to minute boundaries to avoid re-rendering the entire 8k-line room every second.
      const quantizedDiff =
        diff > 90 * 1000 ? Math.ceil(diff / 60000) * 60000 : diff;
      setTimeLeftMs((prev) => (prev === quantizedDiff ? prev : quantizedDiff));

      const nextTickMs = diff > 90 * 1000 ? 15000 : 1000;
      timeoutId = setTimeout(updateTime, nextTickMs);
    };

    updateTime();
    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [junction?.expiresAt]);

  // Formatted duration string for countdown pill
  const formattedDurationRemaining = useMemo(() => {
    if (!junction) return "";
    if (timeLeftMs !== null) {
      if (timeLeftMs <= 0) return "Ending...";
      if (timeLeftMs < 60 * 1000) {
        return `${Math.max(1, Math.ceil(timeLeftMs / 1000))}s left`;
      }
      const hours = Math.floor(timeLeftMs / 3600000);
      const mins = Math.floor((timeLeftMs % 3600000) / 60000);
      return hours > 0 ? `${hours}h ${mins}m left` : `${mins}m left`;
    }
    if (junction.expiresAt) {
      const diff = Math.max(1, Math.floor((junction.expiresAt - Date.now()) / 60000));
      const hours = Math.floor(diff / 60);
      const mins = diff % 60;
      return hours > 0 ? `${hours}h ${mins}m left` : `${mins}m left`;
    }
    if (junction.durationType === "permanent") return "Permanent ♾️";
    return `${junction.durationType || "1h"} left`;
  }, [timeLeftMs, junction]);

  const handleAdmitKnock = async (targetIdentity: string) => {
    setWaitingKnocks((prev) => prev.filter((g) => g.identity !== targetIdentity));
    try {
      await fetch(`/api/junctions/${junctionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "admit",
          hostIdentity: myIdentity,
          targetIdentity,
        }),
      });
      setModNoticeToast("Admitted user into room.");
    } catch (e) {
      console.warn("Failed to admit waiting guest:", e);
    }
  };

  const handleDenyKnock = async (targetIdentity: string) => {
    setWaitingKnocks((prev) => prev.filter((g) => g.identity !== targetIdentity));
    try {
      await fetch(`/api/junctions/${junctionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "deny",
          hostIdentity: myIdentity,
          targetIdentity,
        }),
      });
    } catch (e) {
      console.warn("Failed to deny waiting guest:", e);
    }
  };

  const toggleShowInRoomPopups = useCallback(() => {
    setShowInRoomPopups((prev) => {
      const next = !prev;
      if (typeof window !== "undefined") {
        localStorage.setItem("yapclub_show_inroom_popups", String(next));
      }
      if (!next) {
        setInRoomPopups([]);
      }
      return next;
    });
  }, []);

  // Other Live Junctions Explorer state
  const [otherJunctions, setOtherJunctions] = useState<Junction[]>([]);
  const [isLoadingJunctions, setIsLoadingJunctions] = useState(false);
  const [junctionSearchQuery, setJunctionSearchQuery] = useState("");
  const [isSwitchingRoomId, setIsSwitchingRoomId] = useState<string | null>(null);
  const [switchingRoomName, setSwitchingRoomName] = useState<string | null>(null);

  // Fetch Other Public Junctions
  const fetchOtherJunctions = useCallback(async () => {
    try {
      setIsLoadingJunctions(true);
      const res = await fetch("/api/junctions");
      const data = await res.json();
      if (data?.junctions) {
        const others = (data.junctions as Junction[])
          .filter(
            (j) =>
              j.id !== junctionId &&
              !j.isLocked &&
              !j.isCustom &&
              !j.creatorId &&
              typeof j.id === "string" &&
              !j.id.startsWith("junc_")
          )
          .sort((a, b) => {
            const countA = a.participants?.length ?? a.currentCount ?? 0;
            const countB = b.participants?.length ?? b.currentCount ?? 0;
            if (countB !== countA) return countB - countA;
            return a.name.localeCompare(b.name);
          });
        setOtherJunctions(others);
      }
    } catch (err) {
      console.warn("Failed to fetch other junctions:", err);
    } finally {
      setIsLoadingJunctions(false);
    }
  }, [junctionId]);

  useEffect(() => {
    fetchOtherJunctions();
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetchOtherJunctions();
    }, 45000);
    return () => clearInterval(interval);
  }, [fetchOtherJunctions]);

  // Direct Instant Junction Shifting
  const handleShiftJunction = (targetJunctionId: string, targetName: string) => {
    if (targetJunctionId === junctionId || isSwitchingRoomId || isLeavingRef.current) return;

    isLeavingRef.current = true;
    hasJoinedSuccessfullyRef.current = false;
    joinedJunctionIdRef.current = null;
    isLiveKitConnectedRef.current = false;
    clearConnectionTimers();

    setIsSwitchingRoomId(targetJunctionId);
    setSwitchingRoomName(targetName);

    // 1. Immediately mute and disconnect old LiveKit room so audio ceases immediately
    try {
      if (liveKitRoomRef.current) {
        const local = liveKitRoomRef.current.localParticipant;
        if (local) {
          try {
            local.setMicrophoneEnabled(false).catch(() => { });
          } catch { }
          local.audioTrackPublications?.forEach((pub: any) => {
            try {
              pub.track?.stop();
              pub.audioTrack?.stop();
              local.unpublishTrack(pub.track).catch(() => { });
            } catch { }
          });
        }
        liveKitRoomRef.current.disconnect();
      }
    } catch { }

    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
    }

    setLiveKitToken(null);
    setLiveKitUrl(null);

    // 2. Broadcast departure to current room peers so user card disappears right away
    broadcastRoomUpdate({
      type: "room_participant_left",
      payload: { identity: myIdentity, id: myId },
    });

    if (typeof window !== "undefined") {
      sessionStorage.removeItem(`junction_mod_muted_${junctionId}`);
      sessionStorage.removeItem(`junction_role_${junctionId}`);
      try {
        const cachedStr = sessionStorage.getItem("yapclub_cached_junctions");
        if (cachedStr) {
          const list: Junction[] = JSON.parse(cachedStr);
          const updatedList = list.map((j) => {
            if (j.id === junctionId) {
              const remaining = (j.participants || []).filter(
                (p) =>
                  (p.identity || "").toLowerCase().trim() !== myIdentity.toLowerCase().trim() &&
                  (p.id || "").toLowerCase().trim() !== (myId || "").toLowerCase().trim()
              );
              return {
                ...j,
                participants: remaining,
                currentCount: remaining.length,
                moderatorIdentity: remaining.length === 0 ? "" : j.moderatorIdentity,
              };
            }
            return j;
          });
          sessionStorage.setItem("yapclub_cached_junctions", JSON.stringify(updatedList));
        }
      } catch { }
    }

    // 3. Fire-and-forget database leave request in the background
    const myTabId = getTabId();
    hasSentUnloadBeacon.current = true;
    markLeaveBeaconSent(junctionId, joinNonceRef.current);
    sendLeaveBeacon(junctionId, {
      action: "leave",
      identity: myIdentity,
      participantId: myId,
      userId: user?.id,
      identities: getAllLocalIdentities(),
      tabSessionId: myTabId,
      joinNonce: joinNonceRef.current,
    });

    // 4. Instantly switch active junction session & route without waiting
    setActiveJunctionId(targetJunctionId);
    router.replace(`/junction/${targetJunctionId}`);
  };

  // Whisper Chat: Reply, Edit & Auto-Scroll state
  const [replyingToMessage, setReplyingToMessage] = useState<RoomChatMessage | null>(null);
  const [editingMessage, setEditingMessage] = useState<RoomChatMessage | null>(null);
  const chatMessagesEndRef = useRef<HTMLDivElement>(null);

  // Custom Styled Recipient Dropdown state
  const [isRecipientMenuOpen, setIsRecipientMenuOpen] = useState(false);
  const recipientMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (recipientMenuRef.current && !recipientMenuRef.current.contains(e.target as Node)) {
        setIsRecipientMenuOpen(false);
      }
    };
    if (isRecipientMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isRecipientMenuOpen]);

  const chatScrollContainerRef = useRef<HTMLDivElement>(null);
  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const [newMessagesWhileScrolledUp, setNewMessagesWhileScrolledUp] = useState(0);

  const scrollChatToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    if (chatMessagesEndRef.current) {
      chatMessagesEndRef.current.scrollIntoView({ behavior, block: "end" });
    }
    if (chatScrollContainerRef.current) {
      chatScrollContainerRef.current.scrollTo({
        top: chatScrollContainerRef.current.scrollHeight,
        behavior,
      });
    }
  }, []);

  const handleChatScroll = useCallback(() => {
    const el = chatScrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const scrolledUp = distanceFromBottom > 65;
    setIsScrolledUp(scrolledUp);
    if (!scrolledUp) {
      setNewMessagesWhileScrolledUp(0);
    }
  }, []);

  const [lastReadChatCount, setLastReadChatCount] = useState(0);

  useEffect(() => {
    if (isChatOpen && rightPanelTab === "chat") {
      setLastReadChatCount(visibleChatMessages.length);
    }
  }, [isChatOpen, rightPanelTab, visibleChatMessages.length]);

  // When a new message arrives: if user is scrolled up, increment unread badge; otherwise auto-scroll
  useEffect(() => {
    if (isChatOpen && rightPanelTab === "chat" && !isMinimized) {
      if (isScrolledUp) {
        setNewMessagesWhileScrolledUp((prev) => prev + 1);
      } else {
        scrollChatToBottom("smooth");
      }
    }
  }, [visibleChatMessages.length]);

  // Auto-scroll to latest messages when opening chat, switching tabs, or maximizing
  useEffect(() => {
    if (isChatOpen && rightPanelTab === "chat" && !isMinimized) {
      scrollChatToBottom("auto");
      const t1 = setTimeout(() => scrollChatToBottom("auto"), 50);
      const t2 = setTimeout(() => scrollChatToBottom("smooth"), 180);
      const t3 = setTimeout(() => scrollChatToBottom("smooth"), 320);
      setIsScrolledUp(false);
      setNewMessagesWhileScrolledUp(0);

      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
        clearTimeout(t3);
      };
    }
  }, [isChatOpen, rightPanelTab, isMinimized, scrollChatToBottom]);

  // Scroll to bottom when typing status changes and user is not scrolled up
  useEffect(() => {
    if (isChatOpen && !isScrolledUp && activeTypingList.length > 0) {
      scrollChatToBottom("smooth");
    }
  }, [activeTypingList.length, isChatOpen, isScrolledUp, scrollChatToBottom]);

  // LiveKit Data Publish Ref & Supabase Realtime Channel
  const liveKitPublishRef = useRef<((data: any) => void) | null>(null);
  const supabaseChannelRef = useRef<any>(null);

  // Unified Dual-Channel Broadcaster: publishes across LiveKit WebRTC peer-to-peer AND Supabase Realtime WebSocket in parallel
  const broadcastRoomUpdate = useCallback((eventData: any) => {
    // 1. Peer-to-peer over LiveKit WebRTC Data Channel (<10ms latency)
    try {
      liveKitPublishRef.current?.(eventData);
    } catch (e) {
      console.warn("LiveKit broadcast error", e);
    }

    // 2. High-reliability WebSocket broadcast via Supabase Realtime Channel
    try {
      if (supabaseChannelRef.current) {
        supabaseChannelRef.current.send({
          type: "broadcast",
          event: "room_updated",
          payload: eventData,
        });
      }
    } catch (e) {
      console.warn("Supabase broadcast error", e);
    }
  }, []);

  // Room Chat typing input handler with throttled broadcasts
  const handleChatInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setInputMessage(val);

    if (val.trim()) {
      const now = Date.now();
      if (now - lastTypingBroadcastRef.current > 1800) {
        lastTypingBroadcastRef.current = now;
        broadcastRoomUpdate({
          type: "chat_typing",
          payload: {
            identity: myIdentity,
            name: myDisplayName,
            isTyping: true,
            targetIdentity: privateRecipient !== "all" ? privateRecipient : undefined,
          },
        });
      }

      if (stopTypingTimerRef.current) clearTimeout(stopTypingTimerRef.current);
      stopTypingTimerRef.current = setTimeout(() => {
        broadcastRoomUpdate({
          type: "chat_typing",
          payload: {
            identity: myIdentity,
            name: myDisplayName,
            isTyping: false,
            targetIdentity: privateRecipient !== "all" ? privateRecipient : undefined,
          },
        });
      }, 3500);
    } else {
      if (stopTypingTimerRef.current) clearTimeout(stopTypingTimerRef.current);
      broadcastRoomUpdate({
        type: "chat_typing",
        payload: {
          identity: myIdentity,
          name: myDisplayName,
          isTyping: false,
          targetIdentity: privateRecipient !== "all" ? privateRecipient : undefined,
        },
      });
    }
  }, [broadcastRoomUpdate, myIdentity, myDisplayName, privateRecipient]);

  // In private rooms, the creator is the moderator (host)
  const isPrivateRoom = Boolean(
    junction?.isCustom ||
    junction?.creatorId ||
    (typeof junction?.id === "string" && junction.id.startsWith("junc_"))
  );

  const isRoomCreator = Boolean(
    isPrivateRoom &&
    !isWaitingRoom &&
    (junction?.creatorId || junction?.moderatorIdentity) &&
    (isLocalIdentity(junction.creatorId) ||
      isLocalIdentity(junction.moderatorIdentity) ||
      (myIdentity && junction.creatorId && junction.creatorId.toLowerCase() === myIdentity.toLowerCase()) ||
      (myIdentity && junction.moderatorIdentity && junction.moderatorIdentity.toLowerCase() === myIdentity.toLowerCase()) ||
      (user?.username && junction.creatorId && junction.creatorId.toLowerCase() === user.username.toLowerCase()) ||
      (user?.displayName && junction.creatorId && junction.creatorId.toLowerCase() === user.displayName.toLowerCase()) ||
      (user?.name && junction.creatorId && junction.creatorId.toLowerCase() === user.name.toLowerCase()) ||
      (user?.id && junction.creatorId && junction.creatorId.toLowerCase() === user.id.toLowerCase()) ||
      (guest?.name && junction.creatorId && junction.creatorId.toLowerCase() === guest.name.toLowerCase()) ||
      (guest?.displayName && junction.creatorId && junction.creatorId.toLowerCase() === guest.displayName.toLowerCase()) ||
      (guest?.id && junction.creatorId && junction.creatorId.toLowerCase() === guest.id.toLowerCase()))
  );

  const isHost = Boolean(
    isPrivateRoom && !isWaitingRoom && isRoomCreator
  );
  const isHostRef = useRef(isHost);
  isHostRef.current = isHost;
  const isWaitingRoomRef = useRef(isWaitingRoom);
  isWaitingRoomRef.current = isWaitingRoom;

  const canLockUnlock = Boolean(
    isPrivateRoom && (isHost || isSuperAdmin)
  );

  // Only Super Admin can delete public Junctions.
  // In private rooms, can delete by room creator or Super Admin.
  const canDeleteRoom = isPrivateRoom ? (isSuperAdmin || isRoomCreator) : isSuperAdmin;

  // Active waiting knocks filtered strictly for the host inside the room:
  // - Never active for someone who is waiting outside in the waiting room
  // - Never includes knocks from the local user themselves
  const activeKnocksForHost = useMemo(() => {
    if (!isHost || isWaitingRoom) return [];
    return waitingKnocks.filter((guestKnock) => {
      const cleanIdent = (guestKnock.identity || "").trim().toLowerCase();
      const cleanName = (guestKnock.name || "").trim().toLowerCase();
      const cleanId = (guestKnock.id || "").trim().toLowerCase();
      return (
        !isLocalIdentity(cleanIdent) &&
        !isLocalIdentity(cleanName) &&
        !isLocalIdentity(cleanId) &&
        cleanIdent !== (myIdentity || "").trim().toLowerCase() &&
        cleanName !== (myDisplayName || "").trim().toLowerCase()
      );
    });
  }, [isHost, isWaitingRoom, waitingKnocks, isLocalIdentity, myIdentity, myDisplayName]);

  const isCurrentModerator = isPrivateRoom && isHost;
  const canModerateAux = isCurrentModerator || isStaff;

  // ─── Music Mode Action Handlers (The AUX Cord) ───
  // Helper to determine if the recorded AUX holder is currently present in the room
  const isAuxHolderInRoom = useCallback(() => {
    const holderId = musicStateRef.current.auxHolderIdentity;
    const holderName = musicStateRef.current.auxHolderName;
    if (!holderId && !holderName) return false;
    if (holderId && isLocalIdentity(holderId)) return true;

    const cleanHolderId = (holderId || "").toLowerCase().trim();
    const cleanHolderName = (holderName || "").toLowerCase().trim();

    return participants.some((p) => {
      const pIdent = (p.identity || "").toLowerCase().trim();
      const pId = (p.id || "").toLowerCase().trim();
      const pName = (p.name || p.displayName || "").toLowerCase().trim();
      return (
        (cleanHolderId && (pIdent === cleanHolderId || pId === cleanHolderId)) ||
        (cleanHolderName && (pName === cleanHolderName || pIdent === cleanHolderName))
      );
    });
  }, [isLocalIdentity, participants]);

  // Self-healing AUX cord reconciliation:
  // If the recorded AUX holder is no longer present in room participants, automatically free the AUX cord!
  useEffect(() => {
    if (!musicState.auxHolderIdentity && !musicState.auxHolderName) return;
    if (isLocalIdentity(musicState.auxHolderIdentity || "")) return;

    const holderInRoom = isAuxHolderInRoom();
    if (!holderInRoom) {
      console.log(`[Music] AUX holder "${musicState.auxHolderName || musicState.auxHolderIdentity}" has left the junction. Automatically freeing AUX cord.`);
      setMusicState((prev) => ({
        ...prev,
        auxHolderIdentity: null,
        auxHolderName: null,
        auxStartedAt: null,
      }));
      broadcastRoomUpdate({
        type: "music_aux_release",
        payload: { previousIdentity: musicState.auxHolderIdentity || "" },
      });
    }
  }, [participants, musicState.auxHolderIdentity, musicState.auxHolderName, isLocalIdentity, isAuxHolderInRoom, broadcastRoomUpdate]);

  // Rule: When one person grabs AUX, others cannot change or control the music unless holder left or user has moderator clearance.
  const handleClaimAux = useCallback((force = false) => {
    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const holderInRoom = isAuxHolderInRoom();
    const hasModClearance = isCurrentModerator || isStaff;

    // Disallow only if another participant is currently present in the room and user has no mod clearance
    if (currentHolder && !isLocalIdentity(currentHolder) && holderInRoom && !hasModClearance && !force) {
      console.warn("AUX cord is already held by another participant");
      return;
    }

    const update: RoomMusicState = {
      ...musicStateRef.current,
      auxHolderIdentity: myIdentity,
      auxHolderName: myDisplayName,
      auxStartedAt: Date.now(),
    };
    musicStateRef.current = update;
    setMusicState(update);
    setHasJoinedMusic(true);
    broadcastRoomUpdate({
      type: "music_aux_claim",
      payload: { identity: myIdentity, name: myDisplayName },
    });
  }, [myIdentity, myDisplayName, broadcastRoomUpdate, isAuxHolderInRoom, isLocalIdentity, isCurrentModerator, isStaff]);

  const handleReleaseAux = useCallback(() => {
    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const hasModClearance = isCurrentModerator || isStaff;
    if (currentHolder && !isLocalIdentity(currentHolder) && isAuxHolderInRoom() && !hasModClearance) {
      return;
    }

    const update: RoomMusicState = {
      ...musicStateRef.current,
      auxHolderIdentity: null,
      auxHolderName: null,
      auxStartedAt: null,
    };
    musicStateRef.current = update;
    setMusicState(update);
    broadcastRoomUpdate({
      type: "music_aux_release",
      payload: { previousIdentity: currentHolder || myIdentity },
    });
  }, [myIdentity, broadcastRoomUpdate, isAuxHolderInRoom, isLocalIdentity, isCurrentModerator, isStaff]);

  const handlePassAux = useCallback((targetIdentity: string, targetName: string) => {
    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const hasModClearance = isCurrentModerator || isStaff;
    if (currentHolder && !isLocalIdentity(currentHolder) && isAuxHolderInRoom() && !hasModClearance) {
      return;
    }

    const update: RoomMusicState = {
      ...musicStateRef.current,
      auxHolderIdentity: targetIdentity,
      auxHolderName: targetName,
      auxStartedAt: Date.now(),
    };
    musicStateRef.current = update;
    setMusicState(update);
    broadcastRoomUpdate({
      type: "music_aux_pass",
      payload: { targetIdentity, targetName },
    });
  }, [myIdentity, broadcastRoomUpdate, isAuxHolderInRoom, isLocalIdentity, isCurrentModerator, isStaff]);

  const handleSelectMusicTrack = useCallback((track: MusicTrack) => {
    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const hasModClearance = isCurrentModerator || isStaff;
    const isHolder = Boolean(currentHolder && isLocalIdentity(currentHolder));
    const holderInRoom = isAuxHolderInRoom();
    const isDJFree = !currentHolder || !holderInRoom;

    // Allowed if user is current DJ, OR if DJ is free, OR user has mod clearance
    if (!isHolder && !isDJFree && !hasModClearance) {
      console.warn("AUX cord is already held by another participant");
      return;
    }

    const activeHolderId = isHolder ? currentHolder : myIdentity;
    const activeHolderName = isHolder ? musicStateRef.current.auxHolderName : myDisplayName;
    const update: RoomMusicState = {
      isActive: true,
      auxHolderIdentity: activeHolderId,
      auxHolderName: activeHolderName,
      auxStartedAt: musicStateRef.current.auxStartedAt || Date.now(),
      currentTrack: track,
      isPlaying: true,
      seekTime: 0,
      lastSyncTime: Date.now(),
      queue: musicStateRef.current.queue || [],
    };
    musicStateRef.current = update;
    setMusicState(update);
    setHasJoinedMusic(true);
    broadcastRoomUpdate({
      type: "music_track_change",
      payload: { track, auxHolderIdentity: activeHolderId, auxHolderName: activeHolderName },
    });
  }, [myIdentity, myDisplayName, broadcastRoomUpdate, isLocalIdentity, isAuxHolderInRoom, isCurrentModerator, isStaff]);

  const handleToggleMusicPlayback = useCallback((isPlaying: boolean, currentSeek: number) => {
    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const hasModClearance = isCurrentModerator || isStaff;
    const isHolder = Boolean(currentHolder && isLocalIdentity(currentHolder));
    const holderInRoom = isAuxHolderInRoom();
    const isDJFree = !currentHolder || !holderInRoom;

    if (!isHolder && !isDJFree && !hasModClearance) {
      return;
    }

    const activeHolderId = isHolder ? currentHolder : myIdentity;
    const activeHolderName = isHolder ? musicStateRef.current.auxHolderName : myDisplayName;

    const update: RoomMusicState = {
      ...musicStateRef.current,
      auxHolderIdentity: activeHolderId,
      auxHolderName: activeHolderName,
      isPlaying,
      seekTime: currentSeek,
      lastSyncTime: Date.now(),
    };
    musicStateRef.current = update;
    setMusicState(update);
    broadcastRoomUpdate({
      type: "music_playback_toggle",
      payload: { isPlaying, seekTime: currentSeek, timestamp: Date.now(), senderIdentity: myIdentity },
    });
  }, [myIdentity, myDisplayName, broadcastRoomUpdate, isLocalIdentity, isAuxHolderInRoom, isCurrentModerator, isStaff]);

  const handleSeekMusic = useCallback((seekTime: number) => {
    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const hasModClearance = isCurrentModerator || isStaff;
    const isHolder = Boolean(currentHolder && isLocalIdentity(currentHolder));
    const holderInRoom = isAuxHolderInRoom();
    const isDJFree = !currentHolder || !holderInRoom;

    if (!isHolder && !isDJFree && !hasModClearance) {
      return;
    }

    const update: RoomMusicState = {
      ...musicStateRef.current,
      seekTime,
      lastSyncTime: Date.now(),
    };
    musicStateRef.current = update;
    setMusicState(update);
    broadcastRoomUpdate({
      type: "music_seek",
      payload: { seekTime, timestamp: Date.now(), senderIdentity: myIdentity },
    });
  }, [myIdentity, broadcastRoomUpdate, isLocalIdentity, isAuxHolderInRoom, isCurrentModerator, isStaff]);

  const handleStopMusic = useCallback(() => {
    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const hasModClearance = isCurrentModerator || isStaff;
    const isHolder = Boolean(currentHolder && isLocalIdentity(currentHolder));
    const holderInRoom = isAuxHolderInRoom();
    const isDJFree = !currentHolder || !holderInRoom;

    // Allowed if current user is the DJ, OR if there is no active DJ, OR if user has mod clearance
    if (!isHolder && !isDJFree && !hasModClearance) {
      return;
    }

    const update: RoomMusicState = {
      isActive: false,
      auxHolderIdentity: null,
      auxHolderName: null,
      auxStartedAt: null,
      currentTrack: null,
      isPlaying: false,
      seekTime: 0,
      lastSyncTime: Date.now(),
      queue: musicStateRef.current.queue || [],
    };
    musicStateRef.current = update;
    setMusicState(update);
    setHasJoinedMusic(false);
    broadcastRoomUpdate({
      type: "music_stop",
      payload: { senderIdentity: myIdentity },
    });
    setIsMusicExpanded(false);
  }, [myIdentity, broadcastRoomUpdate, isLocalIdentity, isAuxHolderInRoom, isCurrentModerator, isStaff]);

  const handleHeartbeatSync = useCallback((liveSeek: number) => {
    const currentHolder = musicStateRef.current.auxHolderIdentity;
    if (!currentHolder || !isLocalIdentity(currentHolder)) {
      return;
    }
    // Update local state without triggering full React re-render during smooth playback
    musicStateRef.current = {
      ...musicStateRef.current,
      seekTime: liveSeek,
      lastSyncTime: Date.now(),
    };
    broadcastRoomUpdate({
      type: "music_sync_heartbeat",
      payload: {
        seekTime: liveSeek,
        timestamp: Date.now(),
        senderIdentity: myIdentity,
        isPlaying: musicStateRef.current.isPlaying,
      },
    });
  }, [myIdentity, isLocalIdentity, broadcastRoomUpdate]);

  const handleAddToQueue = useCallback((track: MusicTrack) => {
    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const isDJ = Boolean(currentHolder && isLocalIdentity(currentHolder));
    const currentQueue = musicStateRef.current.queue || [];

    // Rule: Non-DJ participants can only keep 2 songs in the queue at a time!
    if (!isDJ) {
      const userCount = currentQueue.filter(
        (q) => q.addedByIdentity?.toLowerCase().trim() === myIdentity.toLowerCase().trim()
      ).length;
      if (userCount >= 2) {
        console.warn("Queue limit reached: Non-DJ participants can only keep 2 songs in queue at a time.");
        return;
      }
    }

    const queuedTrack: QueuedTrack = {
      ...track,
      queueId: `queue_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      addedByIdentity: myIdentity,
      addedByName: myDisplayName,
      addedAt: Date.now(),
    };

    const updatedQueue = [...currentQueue, queuedTrack];
    setMusicState((prev) => {
      const updated = {
        ...prev,
        queue: [...(prev.queue || []).filter((q) => q.queueId !== queuedTrack.queueId), queuedTrack],
      };
      musicStateRef.current = updated;
      return updated;
    });
    broadcastRoomUpdate({
      type: "music_queue_add",
      payload: { track: queuedTrack },
    });
  }, [myIdentity, myDisplayName, isLocalIdentity, broadcastRoomUpdate]);

  const handlePlayPlaylist = useCallback((playlist: UserPlaylist, shuffle = false) => {
    if (!playlist.tracks || playlist.tracks.length === 0) return;

    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const hasModClearance = isCurrentModerator || isStaff;
    const isHolder = Boolean(currentHolder && isLocalIdentity(currentHolder));
    const holderInRoom = isAuxHolderInRoom();
    const isDJFree = !currentHolder || !holderInRoom;

    if (!isHolder && !isDJFree && !hasModClearance) {
      return;
    }

    const orderedTracks = [...playlist.tracks];
    if (shuffle) {
      for (let i = orderedTracks.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [orderedTracks[i], orderedTracks[j]] = [orderedTracks[j], orderedTracks[i]];
      }
    }

    const [firstTrack, ...restTracks] = orderedTracks;
    const activeHolderId = isHolder ? currentHolder : myIdentity;
    const activeHolderName = isHolder ? musicStateRef.current.auxHolderName : myDisplayName;

    const batchLimit = 20;
    const baseQueue = musicStateRef.current.queue || [];
    const now = Date.now();
    const batchQueued: QueuedTrack[] = restTracks.slice(0, batchLimit).map((t, idx) => ({
      id: t.id,
      source: t.source,
      url: t.url,
      title: t.title,
      artist: t.artist,
      thumbnail: t.thumbnail,
      duration: t.duration,
      durationFormatted: t.durationFormatted,
      isLive: t.isLive,
      queueId: `queue_${now}_${idx}_${Math.random().toString(36).substring(2, 6)}`,
      addedByIdentity: myIdentity,
      addedByName: myDisplayName,
      addedAt: now + idx,
    }));

    const firstClean: MusicTrack = {
      id: firstTrack.id,
      source: firstTrack.source,
      url: firstTrack.url,
      title: firstTrack.title,
      artist: firstTrack.artist,
      thumbnail: firstTrack.thumbnail,
      duration: firstTrack.duration,
      durationFormatted: firstTrack.durationFormatted,
      isLive: firstTrack.isLive,
    };

    const nextState: RoomMusicState = {
      isActive: true,
      auxHolderIdentity: activeHolderId,
      auxHolderName: activeHolderName,
      auxStartedAt: musicStateRef.current.auxStartedAt || now,
      currentTrack: firstClean,
      isPlaying: true,
      seekTime: 0,
      lastSyncTime: now,
      queue: [...baseQueue, ...batchQueued],
    };

    musicStateRef.current = nextState;
    setMusicState(nextState);
    setHasJoinedMusic(true);

    broadcastRoomUpdate({
      type: "music_track_change",
      payload: {
        track: firstClean,
        auxHolderIdentity: activeHolderId,
        auxHolderName: activeHolderName,
      },
    });

    if (batchQueued.length > 0) {
      broadcastRoomUpdate({
        type: "music_queue_batch_add",
        payload: { tracks: batchQueued },
      });
    }

    // Touch lastPlayedAt silently in background
    updatePlaylist(playlist.id, { markPlayed: true }).catch(() => {});
  }, [myIdentity, myDisplayName, isCurrentModerator, isStaff, isLocalIdentity, isAuxHolderInRoom, broadcastRoomUpdate, updatePlaylist]);

  const handleQueuePlaylist = useCallback((playlist: UserPlaylist, shuffle = false) => {
    if (!playlist.tracks || playlist.tracks.length === 0) return;

    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const isDJ = Boolean(currentHolder && isLocalIdentity(currentHolder));
    const currentQueue = musicStateRef.current.queue || [];

    const existingUserCount = currentQueue.filter(
      (q) => q.addedByIdentity?.toLowerCase().trim() === myIdentity.toLowerCase().trim()
    ).length;

    const allowedCount = isDJ ? 20 : Math.max(0, 2 - existingUserCount);
    if (allowedCount <= 0) return;

    const orderedTracks = [...playlist.tracks];
    if (shuffle) {
      for (let i = orderedTracks.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [orderedTracks[i], orderedTracks[j]] = [orderedTracks[j], orderedTracks[i]];
      }
    }

    const now = Date.now();
    const batchQueued: QueuedTrack[] = orderedTracks.slice(0, allowedCount).map((t, idx) => ({
      id: t.id,
      source: t.source,
      url: t.url,
      title: t.title,
      artist: t.artist,
      thumbnail: t.thumbnail,
      duration: t.duration,
      durationFormatted: t.durationFormatted,
      isLive: t.isLive,
      queueId: `queue_${now}_${idx}_${Math.random().toString(36).substring(2, 6)}`,
      addedByIdentity: myIdentity,
      addedByName: myDisplayName,
      addedAt: now + idx,
    }));

    if (batchQueued.length === 0) return;

    setMusicState((prev) => {
      const updated = {
        ...prev,
        queue: [...(prev.queue || []), ...batchQueued],
      };
      musicStateRef.current = updated;
      return updated;
    });

    broadcastRoomUpdate({
      type: "music_queue_batch_add",
      payload: { tracks: batchQueued },
    });
  }, [myIdentity, myDisplayName, isLocalIdentity, broadcastRoomUpdate]);

  const handleRemoveFromQueue = useCallback((queueId: string) => {
    const currentQueue = musicStateRef.current.queue || [];
    const targetTrack = currentQueue.find((q) => q.queueId === queueId);
    if (!targetTrack) return;

    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const isDJ = Boolean(currentHolder && isLocalIdentity(currentHolder));
    const isOwner = targetTrack.addedByIdentity?.toLowerCase().trim() === myIdentity.toLowerCase().trim();
    const hasModClearance = isCurrentModerator || isStaff;

    if (!isDJ && !isOwner && !hasModClearance) {
      return;
    }

    setMusicState((prev) => {
      const updated = {
        ...prev,
        queue: (prev.queue || []).filter((q) => q.queueId !== queueId),
      };
      musicStateRef.current = updated;
      return updated;
    });
    broadcastRoomUpdate({
      type: "music_queue_remove",
      payload: { queueId, senderIdentity: myIdentity },
    });
  }, [myIdentity, isLocalIdentity, isCurrentModerator, isStaff, broadcastRoomUpdate]);

  const handlePlayQueuedTrack = useCallback((queueId: string) => {
    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const isDJ = Boolean(currentHolder && isLocalIdentity(currentHolder));
    const hasModClearance = isCurrentModerator || isStaff;
    const holderInRoom = isAuxHolderInRoom();
    const isDJFree = !currentHolder || !holderInRoom;

    if (!isDJ && !isDJFree && !hasModClearance) {
      return;
    }

    const currentQueue = musicStateRef.current.queue || [];
    const targetTrack = currentQueue.find((q) => q.queueId === queueId);
    if (!targetTrack) return;

    // Removes track from queue so the submitting user's slot is cleared
    const updatedQueue = currentQueue.filter((q) => q.queueId !== queueId);
    const activeHolderId = isDJ ? currentHolder : myIdentity;
    const activeHolderName = isDJ ? musicStateRef.current.auxHolderName : myDisplayName;

    const updatedMusicState: RoomMusicState = {
      isActive: true,
      auxHolderIdentity: activeHolderId,
      auxHolderName: activeHolderName,
      auxStartedAt: musicStateRef.current.auxStartedAt || Date.now(),
      currentTrack: targetTrack,
      isPlaying: true,
      seekTime: 0,
      lastSyncTime: Date.now(),
      queue: updatedQueue,
    };

    musicStateRef.current = updatedMusicState;
    setMusicState(updatedMusicState);
    setHasJoinedMusic(true);
    broadcastRoomUpdate({
      type: "music_queue_play",
      payload: {
        queueId,
        track: targetTrack,
        senderIdentity: myIdentity,
        auxHolderIdentity: activeHolderId || undefined,
        auxHolderName: activeHolderName || undefined,
      },
    });
  }, [myIdentity, myDisplayName, isLocalIdentity, isAuxHolderInRoom, isCurrentModerator, isStaff, broadcastRoomUpdate]);

  const lastAutoAdvanceAtRef = useRef<number>(0);

  const handleAutoAdvanceQueue = useCallback(() => {
    const now = Date.now();
    if (now - lastAutoAdvanceAtRef.current < 1000) return;

    const currentHolder = musicStateRef.current.auxHolderIdentity;
    const isDJ = Boolean(currentHolder && isLocalIdentity(currentHolder));
    const holderInRoom = isAuxHolderInRoom();
    const isDJFree = !currentHolder || !holderInRoom;

    // Allowed if current user is DJ, OR if AUX is free (any peer in room can auto-advance queue)
    if (!isDJ && !isDJFree) return;

    lastAutoAdvanceAtRef.current = now;

    const currentQueue = musicStateRef.current.queue || [];
    if (currentQueue.length > 0) {
      const nextTrack = currentQueue[0];
      const remainingQueue = currentQueue.slice(1);

      // When AUX was free, assign DJ to the active listener whose player is actually advancing the queue
      const activeHolderId = isDJ ? (currentHolder || myIdentity) : myIdentity;
      const activeHolderName = isDJ ? (musicStateRef.current.auxHolderName || myDisplayName) : myDisplayName;

      const update: RoomMusicState = {
        ...musicStateRef.current,
        isActive: true,
        auxHolderIdentity: activeHolderId,
        auxHolderName: activeHolderName,
        currentTrack: nextTrack,
        isPlaying: true,
        seekTime: 0,
        lastSyncTime: now,
        queue: remainingQueue,
      };

      musicStateRef.current = update;
      setMusicState(update);
      broadcastRoomUpdate({
        type: "music_queue_play",
        payload: {
          queueId: nextTrack.queueId,
          track: nextTrack,
          senderIdentity: myIdentity,
          auxHolderIdentity: activeHolderId || undefined,
          auxHolderName: activeHolderName || undefined,
        },
      });
    } else {
      const update: RoomMusicState = {
        ...musicStateRef.current,
        isPlaying: false,
        seekTime: 0,
        lastSyncTime: now,
      };
      musicStateRef.current = update;
      setMusicState(update);
      broadcastRoomUpdate({
        type: "music_playback_toggle",
        payload: { isPlaying: false, seekTime: 0, timestamp: now, senderIdentity: myIdentity },
      });
    }
  }, [myIdentity, myDisplayName, isLocalIdentity, isAuxHolderInRoom, broadcastRoomUpdate]);

  // Profile Preview Modal State
  const [previewParticipant, setPreviewParticipant] = useState<JunctionParticipant | null>(null);

  const isParticipantHost = useCallback((p?: { id?: string; identity?: string; name?: string; username?: string; role?: string } | null) => {
    if (!p || !isPrivateRoom || !junction?.creatorId) return false;
    const cleanCreator = junction.creatorId.trim().toLowerCase();
    return Boolean(
      p.role === "moderator" ||
      (p.identity && p.identity.trim().toLowerCase() === cleanCreator) ||
      (p.username && p.username.trim().toLowerCase() === cleanCreator) ||
      (p.name && p.name.trim().toLowerCase() === cleanCreator)
    );
  }, [isPrivateRoom, junction?.creatorId]);

  const [isCapacityMenuOpen, setIsCapacityMenuOpen] = useState(false);
  const [isUpdatingCapacity, setIsUpdatingCapacity] = useState(false);

  const handleUpdateCapacity = async (newCapacity: number) => {
    if (isUpdatingCapacity || !isPrivateRoom || !isHost) return;
    if (newCapacity < participants.length) {
      setModNoticeToast(`⚠️ Cannot reduce capacity below ${participants.length} current participants`);
      setTimeout(() => setModNoticeToast(null), 3000);
      return;
    }
    setIsUpdatingCapacity(true);
    try {
      const res = await fetch(`/api/junctions/${junctionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_details",
          moderatorIdentity: myIdentity,
          updates: { maxParticipants: newCapacity },
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to update room capacity");
      }

      setJunction((prev) => (prev ? { ...prev, maxParticipants: newCapacity } : prev));

      broadcastRoomUpdate({
        type: "room_capacity_updated",
        payload: { maxParticipants: newCapacity },
      });
      broadcastRoomUpdate({ type: "room_participants_updated" });

      setModNoticeToast(`✨ Room capacity set to ${newCapacity} seats!`);
      setTimeout(() => setModNoticeToast(null), 3000);
    } catch (err: any) {
      console.error("Error updating capacity:", err);
      setModNoticeToast(err.message || "Failed to update capacity");
      setTimeout(() => setModNoticeToast(null), 3000);
    } finally {
      setIsUpdatingCapacity(false);
      setIsCapacityMenuOpen(false);
    }
  };

  const [isTogglingLock, setIsTogglingLock] = useState(false);

  const handleToggleLock = async () => {
    if (isTogglingLock || !canLockUnlock) return;
    const targetLockedState = !junction?.isLocked;
    setIsTogglingLock(true);
    try {
      const authHeaders = await getAuthHeaders();
      const res = await fetch(`/api/junctions/${junctionId}`, {
        method: "POST",
        headers: {
          ...authHeaders,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "lock",
          moderatorIdentity: myIdentity,
          moderatorUserId: user?.id,
          requesterRole: myPlatformRole,
          isLocked: targetLockedState,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to toggle room lock");
      }

      setJunction((prev) => (prev ? { ...prev, isLocked: targetLockedState } : prev));

      broadcastRoomUpdate({
        type: "room_lock_updated",
        payload: { isLocked: targetLockedState },
      });

      setModNoticeToast(
        targetLockedState
          ? "🔒 Room locked — new participants cannot join"
          : "🔓 Room unlocked — new participants can join"
      );
      setTimeout(() => setModNoticeToast(null), 3000);
    } catch (err: any) {
      console.error("Error toggling room lock:", err);
      setModNoticeToast(err.message || "Failed to toggle room lock");
      setTimeout(() => setModNoticeToast(null), 3000);
    } finally {
      setIsTogglingLock(false);
    }
  };

  const handleExtendDuration = async (extraMinutes: 30 | 60) => {
    if (isExtendingDuration || !isPrivateRoom || (!isHost && !isSuperAdmin) || !junction?.expiresAt) {
      return;
    }
    setIsExtendingDuration(true);
    try {
      const authHeaders = await getAuthHeaders();
      const res = await fetch(`/api/junctions/${junctionId}`, {
        method: "POST",
        headers: {
          ...authHeaders,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "extend_duration",
          extraMinutes,
          moderatorIdentity: myIdentity,
          moderatorUserId: user?.id,
          requesterRole: myPlatformRole,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to extend room duration");
      }

      const newExpiresAt = Number(data.expiresAt || data.junction?.expiresAt);
      if (data.junction) {
        setJunction(data.junction);
      } else if (newExpiresAt && !isNaN(newExpiresAt)) {
        setJunction((prev) => (prev ? { ...prev, expiresAt: newExpiresAt } : prev));
      }

      if (newExpiresAt && newExpiresAt - Date.now() > 5 * 60 * 1000) {
        hasWarnedExpirationRef.current = false;
        setIsExpirationWarningOpen(false);
      }
      setIsExtendMenuOpen(false);

      broadcastRoomUpdate({
        type: "room_duration_extended",
        payload: {
          expiresAt: newExpiresAt,
          addedMinutes: extraMinutes,
          extendedBy: myDisplayName,
        },
      });

      setModNoticeToast(
        `⏳ Room extended by ${extraMinutes === 60 ? "+1 hour" : "+30 minutes"}!`
      );
    } catch (err: any) {
      console.error("Error extending room duration:", err);
      setModNoticeToast(err.message || "Failed to extend room duration");
    } finally {
      setIsExtendingDuration(false);
    }
  };

  const handleClaimModerator = async () => {
    if (isClaimingMod || isCurrentModerator) return;
    try {
      setIsClaimingMod(true);
      const res = await fetch(`/api/junctions/${junctionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "claim_mod",
          identity: myIdentity,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setModNoticeToast(data.error || "Failed to claim moderator role");
        setTimeout(() => setModNoticeToast(null), 3000);
        return;
      }

      if (typeof window !== "undefined") {
        sessionStorage.setItem(`junction_role_${junctionId}`, "moderator");
      }

      if (data.junction) {
        setJunction(data.junction);
        setParticipants(data.junction.participants || []);
      }

      // Broadcast moderation promotion across all peers in real-time
      broadcastRoomUpdate({
        type: "moderation_event",
        payload: { targetIdentity: myIdentity, action: "promote_mod" },
      });

      setModNoticeToast("👑 You are now a Moderator of this room!");
      setTimeout(() => setModNoticeToast(null), 4000);

      confetti({ particleCount: 60, spread: 70, origin: { y: 0.6 } });
    } catch (err: any) {
      console.error("Claim mod error:", err);
      setModNoticeToast(err.message || "Failed to claim moderator");
      setTimeout(() => setModNoticeToast(null), 3000);
    } finally {
      setIsClaimingMod(false);
    }
  };

  const formatTimerMinutes = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  };

  // We no longer manually request getUserMedia here because LiveKitRoom with audio={true}
  // will capture the microphone automatically. Double capturing causes ducking and conflicts.
  useEffect(() => {
    // MediaStream is disabled to prevent WebRTC half-duplex conflicts with LiveKit.
    return () => {
      if (mediaStream) {
        mediaStream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [mediaStream]);

  // Refs to avoid re-triggering the main effect on polling state changes
  const kickedNoticeRef = useRef(kickedNotice);
  kickedNoticeRef.current = kickedNotice;
  const isMutedByModRef = useRef(isMutedByMod);
  isMutedByModRef.current = isMutedByMod;
  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;
  const isRealUnmount = useRef(false);

  const lastPollTimeRef = useRef<number>(0);
  const pollTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Smart debounced poll junction data from server (clean read-only, no recursive database writes)
  const pollJunction = useCallback(async (immediate = false) => {
    if (isRealUnmount.current) return;
    const now = Date.now();
    if (!immediate && now - lastPollTimeRef.current < 1500) {
      if (!pollTimerRef.current) {
        pollTimerRef.current = setTimeout(() => {
          pollTimerRef.current = null;
          pollJunction(true);
        }, 1500);
      }
      return;
    }
    lastPollTimeRef.current = now;

    try {
      const pollStartedAt = Date.now();
      const pollParams = new URLSearchParams();
      if (myIdentity) pollParams.set("identity", myIdentity);
      pollParams.set("tabSessionId", getTabId());
      if (joinNonceRef.current) pollParams.set("joinNonce", joinNonceRef.current);
      const pollUrl = `/api/junctions/${junctionId}?${pollParams.toString()}`;
      const pollRes = await fetch(pollUrl, {
        cache: "no-store",
        headers: { "Cache-Control": "no-cache" },
      });
      if (!pollRes.ok) {
        if (pollRes.status === 404 && !isRealUnmount.current) {
          setKickedNotice("This junction room has ended.");
        }
        return;
      }
      const pollData = await pollRes.json();
      if (pollData.junction && !isRealUnmount.current) {
        setJunction((prev) => {
          if (JSON.stringify(prev) === JSON.stringify(pollData.junction)) return prev;
          return pollData.junction;
        });
        if (!isWaitingRoom && isHost && Array.isArray(pollData.waitingGuests)) {
          setWaitingKnocks(pollData.waitingGuests);
        } else if (isWaitingRoom || !isHost) {
          setWaitingKnocks([]);
        }
        setParticipants((prev) => {
          const rawServerParticipants: JunctionParticipant[] = pollData.junction.participants || [];
          // If a fresh poll started AFTER a "leave" event still shows the participant in DB,
          // clear any stale departure mark so they never stay hidden.
          for (const sp of rawServerParticipants) {
            const dep = getDepartureEntry(sp);
            if (dep && dep.reason === "leave" && pollStartedAt - dep.at > 1500) {
              unmarkParticipantDeparted(sp.identity, sp.id, sp.username, sp.name);
            }
          }
          const serverParticipants = rawServerParticipants.filter((sp) => !isDeparted(sp));
          const localInServer = serverParticipants.some((sp) => isLocalParticipant(sp));

          let updated = serverParticipants.map((sp: JunctionParticipant) => {
            if (isLocalParticipant(sp)) {
              if (typeof sp.joinedAt === "number" && sp.joinedAt > 0) {
                localJoinedAtRef.current = sp.joinedAt;
              }
              return {
                ...sp,
                isMuted: isMutedRef.current,
                isMutedByMod: isMutedByModRef.current,
                userRole: localRoleOverrideRef.current || (sp.userRole && sp.userRole !== "user" ? sp.userRole : undefined) || sp.userRole,
              };
            }
            return sp;
          });

          // Self-healing: if I am in this junction, keep myself in participants locally
          if (
            hasJoinedSuccessfullyRef.current &&
            joinedJunctionIdRef.current === junctionId &&
            !localInServer &&
            !isLeavingRef.current &&
            !hasSentUnloadBeacon.current &&
            !hasLeaveBeaconBeenSent(junctionId, joinNonceRef.current)
          ) {
            const localFromPrev = prev.find((p) => isLocalParticipant(p));
            const originalJoinedAt = localFromPrev?.joinedAt || localJoinedAtRef.current || Date.now();
            const selfParticipant: JunctionParticipant = localFromPrev || {
              id: myId,
              identity: myIdentity,
              name: myDisplayName,
              displayName: myDisplayName,
              username: (isRegistered && user?.username) || guest?.username || myIdentity,
              avatar: user?.avatar || guest?.avatar || "zap",
              color: user?.color || guest?.color || "#6366F1",
              cardBgColor: user?.cardBgColor || guest?.cardBgColor || "#465B73",
              role: (typeof window !== "undefined" && (sessionStorage.getItem(`junction_role_${junctionId}`) as any)) || "speaker",
              userRole: myEffectiveRole,
              accountCreatedAt: isRegistered ? user?.createdAt : undefined,
              isGuest: !isRegistered,
              isMuted: isMutedRef.current,
              isMutedByMod: isMutedByModRef.current,
              isSpeaking: false,
              joinedAt: originalJoinedAt,
              connectionQuality: "excellent",
            };

            updated = [selfParticipant, ...updated];

            // Re-sync with server DB if dropped (unless superseded by another tab) and notify all peers
            const activeTabSession = getActiveTabSession();
            const isSupersededByOtherTab = Boolean(activeTabSession && activeTabSession.tabId !== getTabId());
            if (!isSupersededByOtherTab && (isCurrentTabActiveOwner(junctionId) || isLiveKitConnectedRef.current)) {
              getAuthHeaders().then((authHeaders) => {
                fetch(`/api/junctions/${junctionId}`, {
                  method: "POST",
                  headers: authHeaders,
                  body: JSON.stringify({
                    action: "join",
                    tabSessionId: getTabId(),
                    joinNonce: joinNonceRef.current,
                    participant: {
                      id: myId,
                      identity: myIdentity,
                      name: myDisplayName,
                      username: (isRegistered && user?.username) || guest?.username || myIdentity,
                      displayName: myDisplayName,
                      avatar: user?.avatar || guest?.avatar || "zap",
                      color: user?.color || guest?.color || "#6366F1",
                      cardBgColor: user?.cardBgColor || guest?.cardBgColor || "#465B73",
                      role: (typeof window !== "undefined" && (sessionStorage.getItem(`junction_role_${junctionId}`) as any)) || "speaker",
                      isMuted: isMutedRef.current,
                      isMutedByMod: isMutedByModRef.current,
                      isSpeaking: false,
                      connectionQuality: "excellent",
                    },
                  }),
                })
                  .then((r) => (r.ok ? r.json() : null))
                  .then((rejoinData) => {
                    if (rejoinData?.junction?.participants && !isRealUnmount.current) {
                      const rejoinedSelf =
                        rejoinData.junction.participants.find((p: any) => isLocalParticipant(p)) || selfParticipant;
                      broadcastRoomUpdateRef.current({
                        type: "room_participant_joined",
                        payload: { participant: rejoinedSelf },
                      });
                    }
                  })
                  .catch(() => { });
              }).catch(() => { });
            }
          }

          if (JSON.stringify(prev) === JSON.stringify(updated)) return prev;
          return updated;
        });

        // Check if user is mod-muted
        const myParticipant = pollData.junction.participants?.find(
          (p: JunctionParticipant) => isLocalParticipant(p)
        );
        if (myParticipant?.isMutedByMod && !isMutedByModRef.current) {
          setIsMutedByMod(true);
          setIsMuted(true);
          if (typeof window !== "undefined") {
            sessionStorage.setItem(`junction_mod_muted_${junctionId}`, "true");
          }
        } else if (myParticipant && !myParticipant.isMutedByMod && isMutedByModRef.current) {
          setIsMutedByMod(false);
          if (typeof window !== "undefined") {
            sessionStorage.removeItem(`junction_mod_muted_${junctionId}`);
          }
        }
      }
    } catch (err: any) {
      if (err?.name !== "AbortError") {
        console.warn("Polling error:", err);
      }
    }
  }, [junctionId, isLocalParticipant, myIdentity, myDisplayName, user, guest, myEffectiveRole]);

  const onRoomMessage = useCallback((data: any) => {
    try {
      if (!data) return;
      const { type, payload } = data;

      if (type === "chat_message" && payload) {
        if (payload.targetIdentity && !isLocalIdentity(payload.targetIdentity) && !isLocalIdentity(payload.senderName)) {
          return;
        }

        // Mute messages from blocked users inside room
        if (isBlockedInRoom(payload.senderId, payload.senderIdentity, payload.identity)) {
          return;
        }
        setChatMessages((prev) => {
          if (
            prev.some(
              (m) =>
                (payload.id && m.id === payload.id) ||
                (m.senderName === payload.senderName &&
                  m.text === payload.text &&
                  Math.abs((m.timestamp || 0) - (payload.timestamp || 0)) < 3000)
            )
          ) {
            return prev;
          }
          return [...prev, payload];
        });

        // Clear typing indicator for this sender immediately upon receiving their message
        const cleanSender = (payload.senderName || payload.identity || "").toLowerCase().trim();
        setTypingUsers((prev) => {
          if (!prev[cleanSender]) return prev;
          const next = { ...prev };
          delete next[cleanSender];
          return next;
        });

        // Trigger pop-up message ONLY if:
        // 1. Message is NOT from self
        // 2. Chat drawer is completely closed
        // 3. showInRoomPopups setting is enabled
        const isSelf = isLocalIdentity(payload.senderName) || payload.senderId === guest.id || (user?.id && payload.senderId === user.id);

        // Track unread messages for minimized floating bar icon badge
        const msgId = payload.id;
        const isNewMessage = msgId ? !seenIncomingMessageIdsRef.current.has(msgId) : true;
        if (msgId) {
          seenIncomingMessageIdsRef.current.add(msgId);
          if (seenIncomingMessageIdsRef.current.size > 200) {
            const firstItems = Array.from(seenIncomingMessageIdsRef.current).slice(0, 50);
            firstItems.forEach((id) => seenIncomingMessageIdsRef.current.delete(id));
          }
        }

        if (!isSelf && !isBlockedInRoom(payload.senderId, payload.senderIdentity, payload.identity) && isMinimizedRef.current && isNewMessage) {
          setMinimizedUnreadCount((prev) => prev + 1);
        }

        if (!isSelf && !isBlockedInRoom(payload.senderId, payload.senderIdentity, payload.identity) && !isChatOpenRef.current && showInRoomPopupsRef.current && isNewMessage) {
          const isWhisper = Boolean(payload.targetIdentity && isLocalIdentity(payload.targetIdentity));
          let popupText = payload.text || "";
          try {
            const parsed = parseMessageContent(payload.text || "");
            if (parsed.type === "gif") {
              popupText = "🖼️ GIF";
            } else if (parsed.type === "voice") {
              popupText = "🎵 Voice Note";
            } else if (parsed.text) {
              popupText = parsed.text;
            }
          } catch { }

          const popupId = payload.id || `popup_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
          const newPopup: InRoomPopupMessage = {
            id: popupId,
            senderName: payload.senderName || "Room Participant",
            avatar: payload.avatar,
            color: payload.color,
            text: popupText,
            isWhisper,
            targetIdentity: payload.targetIdentity,
            timestamp: Date.now(),
          };

          // For every user message there should be new bubble pop up without duplicates
          setInRoomPopups((prev) => {
            if (
              prev.some(
                (p) =>
                  p.id === newPopup.id ||
                  (p.senderName === newPopup.senderName &&
                    p.text === newPopup.text &&
                    Math.abs(p.timestamp - newPopup.timestamp) < 3000)
              )
            ) {
              return prev;
            }
            return [...prev.slice(-2), newPopup];
          });

          // Auto-dismiss in 4.5s so it gives comfortable time to read clearly
          setTimeout(() => {
            setInRoomPopups((prev) => prev.filter((p) => p.id !== newPopup.id));
          }, 4500);
        }
      } else if (type === "chat_edit" && payload) {
        const { id, text } = payload;
        setChatMessages((prev) =>
          prev.map((m) => (m.id === id ? { ...m, text, isEdited: true } : m))
        );
      } else if (type === "chat_delete" && payload) {
        const { id } = payload;
        setChatMessages((prev) => prev.filter((m) => m.id !== id));
      } else if (type === "chat_typing" && payload) {
        const { identity, name, isTyping, targetIdentity } = payload;
        // Ignore self broadcasts
        if (isLocalIdentity(identity) || isLocalIdentity(name)) return;
        // If it's a private whisper typing, only show if targetIdentity is ME
        if (targetIdentity && !isLocalIdentity(targetIdentity)) return;
        // Mute typing indicators from blocked users inside room
        if (isBlockedInRoom(identity)) return;

        setTypingUsers((prev) => {
          const cleanKey = (identity || name || "").toLowerCase().trim();
          if (!cleanKey) return prev;

          if (isTyping) {
            return {
              ...prev,
              [cleanKey]: {
                identity: identity || name,
                name: name || identity,
                timestamp: Date.now(),
                isWhisper: Boolean(targetIdentity),
              },
            };
          } else {
            if (!prev[cleanKey]) return prev;
            const next = { ...prev };
            delete next[cleanKey];
            return next;
          }
        });
      } else if (type === "reaction" && payload) {
        const reactionId = payload.id;
        if (!reactionId) return;

        // Mute reactions from blocked users inside room
        if (isBlockedInRoom(payload.senderIdentity, payload.senderId)) {
          return;
        }

        const resolvedEmoji =
          payload.emoji ||
          FRIENDS_EMOJI_REACTIONS.find((er) => er.id === payload.iconName)?.emoji ||
          "❤️";
        const now = Date.now();
        recentReactionPositionsRef.current = recentReactionPositionsRef.current.filter(
          (p) => now - p.time < 3000
        );
        // Anchor to dedicated right-hand stream corridor (78% to 92%)
        const rawX = typeof payload.x === "number" ? payload.x : 84;
        const resolvedX = Math.max(78, Math.min(92, rawX));
        recentReactionPositionsRef.current.push({ x: resolvedX, time: now });

        // Resolve accurate sender name for every peer
        let resolvedSenderName = payload.senderName;
        if (!resolvedSenderName || resolvedSenderName === "Friend") {
          const senderIdent = payload.senderIdentity || payload.senderId;
          if (senderIdent) {
            const match = participantsRef.current.find(
              (p) =>
                p.identity?.toLowerCase() === senderIdent.toLowerCase() ||
                p.username?.toLowerCase() === senderIdent.toLowerCase() ||
                p.id?.toLowerCase() === senderIdent.toLowerCase()
            );
            if (match) {
              resolvedSenderName = match.displayName || match.name || match.username;
            }
          }
        }
        resolvedSenderName = resolvedSenderName || "Friend";

        const resolvedDuration = payload.duration || 5.8;
        const resolvedReaction: VectorReaction = {
          ...payload,
          id: reactionId,
          emoji: resolvedEmoji,
          x: resolvedX,
          sway: payload.sway || "center",
          scale: 1.0,
          duration: resolvedDuration,
          senderName: resolvedSenderName,
          hideSender: false,
        };

        // Hard cap pool to 10 reactions max and prevent duplicate rendering from dual-channels
        setReactions((prev) => {
          if (prev.some((r) => r.id === reactionId)) return prev;
          return [...prev.slice(-9), resolvedReaction];
        });

        setTimeout(() => {
          setReactions((prev) => prev.filter((r) => r.id !== reactionId));
        }, (resolvedDuration + 0.3) * 1000);
      } else if (type === "clear_chat") {
        setChatMessages([]);
        setSyncedHistoryCount(0);
        setTypingUsers({});
      } else if (type === "chat_sync_request" && payload?.requesterIdentity) {
        const requester = String(payload.requesterIdentity).trim();
        if (!requester || isLocalIdentity(requester) || isWaitingRoomRef.current || !hasJoinedSuccessfullyRef.current) {
          return;
        }
        const publicMessages = chatMessagesRef.current
          .filter((m) => !m.targetIdentity && m.senderId !== "system")
          .slice(-15);
        if (publicMessages.length === 0) return;

        const cleanReq = requester.toLowerCase();
        const existingTimer = pendingChatSyncTimersRef.current.get(cleanReq);
        if (existingTimer) {
          clearTimeout(existingTimer);
          pendingChatSyncTimersRef.current.delete(cleanReq);
        }

        // Elect host or earliest-joined non-requester peer to respond immediately;
        // other peers wait briefly as fault-tolerant fallback if no sync is observed.
        const activePeers = participantsRef.current
          .filter((p) => {
            const pId = (p.identity || p.id || "").toLowerCase().trim();
            return pId && pId !== cleanReq && !isDeparted(p);
          })
          .sort((a, b) => {
            const ta = typeof a.joinedAt === "number" ? a.joinedAt : Number(a.joinedAt) || 0;
            const tb = typeof b.joinedAt === "number" ? b.joinedAt : Number(b.joinedAt) || 0;
            if (ta !== tb) return ta - tb;
            return (a.identity || a.id || "").localeCompare(b.identity || b.id || "");
          });

        const isPrimaryResponder =
          isHostRef.current ||
          (activePeers.length > 0 && isLocalParticipant(activePeers[0]));

        const sendChatSync = () => {
          broadcastRoomUpdate({
            type: "chat_sync",
            payload: {
              targetIdentity: requester,
              messages: publicMessages,
              senderIdentity: myIdentity,
            },
          });
        };

        if (isPrimaryResponder) {
          sendChatSync();
        } else {
          const fallbackTimer = setTimeout(() => {
            pendingChatSyncTimersRef.current.delete(cleanReq);
            if (!isWaitingRoomRef.current && hasJoinedSuccessfullyRef.current) {
              sendChatSync();
            }
          }, 450);
          pendingChatSyncTimersRef.current.set(cleanReq, fallbackTimer);
        }
      } else if (type === "chat_sync" && payload) {
        // Cancel any fallback timer if another peer already fulfilled this requester's sync
        const targetIdent = String(payload.targetIdentity || "").trim();
        if (targetIdent) {
          const cleanTarget = targetIdent.toLowerCase();
          const pendingTimer = pendingChatSyncTimersRef.current.get(cleanTarget);
          if (pendingTimer) {
            clearTimeout(pendingTimer);
            pendingChatSyncTimersRef.current.delete(cleanTarget);
          }
        }

        if (!targetIdent || !isLocalIdentity(targetIdent) || !Array.isArray(payload.messages) || isWaitingRoomRef.current) {
          return;
        }

        hasSyncedChatHistoryRef.current = true;
        const incomingPublic: RoomChatMessage[] = payload.messages
          .filter(
            (m: any) =>
              m &&
              typeof m.id === "string" &&
              typeof m.text === "string" &&
              !m.targetIdentity &&
              m.senderId !== "system" &&
              !isBlockedInRoom(m.senderId, m.senderIdentity, m.identity)
          )
          .slice(-15);

        if (incomingPublic.length === 0) return;

        incomingPublic.forEach((m) => {
          if (m.id) seenIncomingMessageIdsRef.current.add(m.id);
        });

        setChatMessages((prev) => {
          const byId = new Map<string, RoomChatMessage>();
          for (const m of incomingPublic) {
            byId.set(m.id, m);
          }
          for (const m of prev) {
            byId.set(m.id, m);
          }
          return Array.from(byId.values()).sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
        });
        setSyncedHistoryCount((prev) => (prev > 0 ? prev : incomingPublic.length));
      } else if (type === "moderation_event" && payload) {
        const { targetIdentity, action } = payload;

        // Immediately reflect in room participants state for all users in parallel
        setParticipants((prev) =>
          prev.map((p) => {
            if (p.identity?.toLowerCase() === targetIdentity?.toLowerCase() || (isLocalIdentity(targetIdentity) && isLocalParticipant(p))) {
              if (action === "mute") {
                return { ...p, isMuted: true, isMutedByMod: true };
              } else if (action === "unmute") {
                return { ...p, isMutedByMod: false };
              } else if (action === "promote_mod") {
                return { ...p, role: "moderator" };
              } else if (action === "demote_mod") {
                return { ...p, role: "speaker" };
              }
            }
            return p;
          })
        );

        if (isLocalIdentity(targetIdentity)) {
          if (action === "mute") {
            setIsMutedByMod(true);
            setIsMuted(true);
            if (typeof window !== "undefined") {
              sessionStorage.setItem(`junction_mod_muted_${junctionId}`, "true");
            }
          } else if (action === "unmute") {
            setIsMutedByMod(false);
            // Lift force-mute restriction. User remains self-muted until they click unmute.
            if (typeof window !== "undefined") {
              sessionStorage.removeItem(`junction_mod_muted_${junctionId}`);
            }
          } else if (action === "promote_mod") {
            if (typeof window !== "undefined") {
              sessionStorage.setItem(`junction_role_${junctionId}`, "moderator");
            }
          } else if (action === "demote_mod") {
            if (typeof window !== "undefined") {
              sessionStorage.setItem(`junction_role_${junctionId}`, "speaker");
            }
          } else if (action === "kick" || action === "ban") {
            if (typeof window !== "undefined") {
              sessionStorage.removeItem(`junction_mod_muted_${junctionId}`);
              sessionStorage.removeItem(`junction_role_${junctionId}`);
              sessionStorage.removeItem("yapclub_active_junction_id");
            }
            if (liveKitRoomRef.current) {
              try {
                liveKitRoomRef.current.disconnect();
              } catch { }
            }
            if (mediaStream) {
              mediaStream.getTracks().forEach((t) => t.stop());
            }
            setKickedNotice(
              action === "ban"
                ? "You have been banned by YapClub moderation staff."
                : (isPrivateRoom
                  ? "You were kicked from this private room by the host."
                  : "You were removed from this junction by platform staff.")
            );
          }
        }

        // Instant room ejection for all peers with zero lag
        if (action === "kick" || action === "ban") {
          markParticipantKicked(targetIdentity);
          setParticipants((prev) => prev.filter((p) => p.identity?.toLowerCase() !== targetIdentity?.toLowerCase()));
          setLiveKitRemoteParticipants((prev) => prev.filter((p) => p.identity?.toLowerCase() !== targetIdentity?.toLowerCase()));
        }

        pollJunction();
      } else if (type === "role_change_event" && payload) {
        const { targetIdentity, targetUsername, targetName, newRole } = payload;
        const cleanTarget = (targetIdentity || "").toLowerCase();
        const cleanUser = (targetUsername || "").toLowerCase();
        const cleanN = (targetName || "").toLowerCase();
        setParticipants((prev) =>
          prev.map((p) =>
            (cleanTarget && p.identity?.toLowerCase() === cleanTarget) ||
              (cleanUser && p.username?.toLowerCase() === cleanUser) ||
              (cleanN && p.name?.toLowerCase() === cleanN) ||
              (cleanTarget && isLocalIdentity(cleanTarget) && isLocalParticipant(p)) ||
              (cleanUser && isLocalIdentity(cleanUser) && isLocalParticipant(p))
              ? { ...p, userRole: newRole }
              : p
          )
        );
        if (
          isLocalIdentity(targetIdentity) ||
          (cleanUser && isLocalIdentity(cleanUser)) ||
          (cleanN && isLocalIdentity(cleanN))
        ) {
          setLocalRoleOverride(newRole);
          localRoleOverrideRef.current = newRole;
          refreshUser?.();
          setModNoticeToast(`🎖️ Your platform role was updated to: ${newRole.toUpperCase()}`);
          setTimeout(() => setModNoticeToast(null), 4000);
        }
        pollJunction();
      } else if (type === "participant_mute_change" && payload) {
        const { identity: targetId, isMuted: targetMute } = payload;
        setParticipants((prev) =>
          prev.map((p) =>
            p.identity?.toLowerCase() === targetId?.toLowerCase() || (isLocalIdentity(targetId) && isLocalParticipant(p))
              ? { ...p, isMuted: targetMute }
              : p
          )
        );
      } else if (type === "room_ended") {
        setKickedNotice("This junction was closed by YapClub administration.");
      } else if (type === "room_capacity_updated" && payload) {
        const newCap = Number(payload.maxParticipants);
        if (newCap && !isNaN(newCap)) {
          setJunction((prev) => (prev ? { ...prev, maxParticipants: newCap } : prev));
        }
        pollJunction();
      } else if (type === "room_duration_extended" && payload?.expiresAt) {
        const nextExpiresAt = Number(payload.expiresAt);
        if (nextExpiresAt && !isNaN(nextExpiresAt)) {
          setJunction((prev) => (prev ? { ...prev, expiresAt: nextExpiresAt } : prev));
          if (nextExpiresAt - Date.now() > 5 * 60 * 1000) {
            hasWarnedExpirationRef.current = false;
            setIsExpirationWarningOpen(false);
          }
          if (!payload.extendedBy || !isLocalIdentity(payload.extendedBy)) {
            const label = payload.addedMinutes === 60 ? "+1 hour" : `+${payload.addedMinutes || 30} minutes`;
            setModNoticeToast(`⏳ Room extended by ${label}`);
          }
        }
      } else if (type === "room_lock_updated" && payload) {
        const locked = Boolean(payload.isLocked);
        setJunction((prev) => (prev ? { ...prev, isLocked: locked } : prev));
        if (!locked && isWaitingRoom) {
          retryJoin();
        }
        pollJunction();
      } else if (type === "waiting_room_knock" && payload?.guest) {
        if (!isWaitingRoom && (isHost || isCurrentModerator)) {
          const incomingGuest: WaitingGuest = payload.guest;
          const cleanIncomingIdent = (incomingGuest.identity || "").toLowerCase().trim();
          const cleanIncomingName = (incomingGuest.name || "").toLowerCase().trim();
          if (
            isLocalIdentity(cleanIncomingIdent) ||
            isLocalIdentity(cleanIncomingName) ||
            cleanIncomingIdent === (myIdentity || "").toLowerCase().trim() ||
            cleanIncomingName === (myDisplayName || "").toLowerCase().trim()
          ) {
            return;
          }
          setWaitingKnocks((prev) => {
            if (prev.some((g) => g.identity?.toLowerCase() === incomingGuest.identity?.toLowerCase())) {
              return prev;
            }
            return [...prev, incomingGuest];
          });
          setModNoticeToast(`🔔 @${incomingGuest.name || incomingGuest.identity} is waiting to join.`);
        }
      } else if (type === "waiting_room_admitted" && payload?.targetIdentity) {
        const target = (payload.targetIdentity || "").toLowerCase().trim();
        const myTargets = [myIdentity, myId, user?.username, guest?.username].filter(Boolean).map((s) => s!.toLowerCase().trim());
        if (myTargets.includes(target)) {
          retryJoin();
        } else {
          setWaitingKnocks((prev) => prev.filter((g) => (g.identity || "").toLowerCase() !== target && (g.id || "").toLowerCase() !== target));
        }
      } else if (type === "waiting_room_denied" && payload?.targetIdentity) {
        const target = (payload.targetIdentity || "").toLowerCase().trim();
        const myTargets = [myIdentity, myId, user?.username, guest?.username].filter(Boolean).map((s) => s!.toLowerCase().trim());
        if (myTargets.includes(target)) {
          setWaitingStatus("denied");
        } else {
          setWaitingKnocks((prev) => prev.filter((g) => (g.identity || "").toLowerCase() !== target && (g.id || "").toLowerCase() !== target));
        }
      } else if (type === "room_participant_joined" && payload?.participant) {
        const newP: JunctionParticipant = payload.participant;
        unmarkParticipantDeparted(newP.identity, newP.id, newP.username, newP.name);
        const cleanTarget = (newP.identity || "").toLowerCase().trim();
        const cleanId = (newP.id || "").toLowerCase().trim();
        if (cleanTarget || cleanId) {
          setParticipants((prev) => {
            const exists = prev.some((p) => {
              const pIdent = (p.identity || "").toLowerCase().trim();
              const pId = (p.id || "").toLowerCase().trim();
              return (cleanTarget && pIdent === cleanTarget) || (cleanId && pId === cleanId);
            });
            if (exists) {
              return prev.map((p) => {
                const pIdent = (p.identity || "").toLowerCase().trim();
                const pId = (p.id || "").toLowerCase().trim();
                if ((cleanTarget && pIdent === cleanTarget) || (cleanId && pId === cleanId)) {
                  return { ...p, ...newP };
                }
                return p;
              });
            }
            return [...prev, newP];
          });
        }
      } else if (type === "participant_profile_updated" && payload) {
        const matchKeys = [
          payload.id,
          payload.identity,
          payload.oldUsername,
          payload.username,
        ]
          .filter(Boolean)
          .map((s: string) => String(s).toLowerCase().trim());

        if (matchKeys.length > 0) {
          const matchesPeer = (p: JunctionParticipant) => {
            const candidates = [p.id, p.identity, p.username]
              .filter(Boolean)
              .map((s) => String(s).toLowerCase().trim());
            return candidates.some((c) => matchKeys.includes(c));
          };

          const patchPeer = (p: JunctionParticipant): JunctionParticipant => ({
            ...p,
            ...(payload.avatar !== undefined ? { avatar: payload.avatar } : {}),
            ...(payload.displayName !== undefined
              ? { displayName: payload.displayName, name: payload.displayName }
              : payload.name !== undefined
              ? { name: payload.name, displayName: payload.name }
              : {}),
            ...(payload.cardBgColor !== undefined ? { cardBgColor: payload.cardBgColor } : {}),
            ...(payload.username !== undefined ? { username: payload.username, identity: payload.username } : {}),
          });

          setParticipants((prev) => prev.map((p) => (matchesPeer(p) ? patchPeer(p) : p)));
          setLiveKitRemoteParticipants((prev) => prev.map((p) => (matchesPeer(p) ? patchPeer(p) : p)));
        }
      } else if (type === "room_participant_left" && payload) {
        const cleanTarget = (payload.identity || "").toLowerCase().trim();
        const cleanId = (payload.id || "").toLowerCase().trim();
        // Never let a stale departure broadcast for the local user hide or evict ourselves
        if (isLocalIdentity(cleanTarget) || isLocalIdentity(cleanId)) {
          return;
        }
        if (cleanTarget || cleanId) {
          markParticipantDeparted(cleanTarget, cleanId);
          setParticipants((prev) =>
            prev.filter((p) => {
              const pIdent = (p.identity || "").toLowerCase().trim();
              const pId = (p.id || "").toLowerCase().trim();
              const pUser = (p.username || "").toLowerCase().trim();
              if (cleanTarget && (pIdent === cleanTarget || pId === cleanTarget || pUser === cleanTarget)) return false;
              if (cleanId && (pIdent === cleanId || pId === cleanId || pUser === cleanId)) return false;
              return true;
            })
          );

          // If departing participant was holding the AUX cord, free the AUX cord immediately
          const cleanHolderId = (musicStateRef.current.auxHolderIdentity || "").toLowerCase().trim();
          const cleanHolderName = (musicStateRef.current.auxHolderName || "").toLowerCase().trim();
          if (
            (cleanHolderId && (cleanHolderId === cleanTarget || cleanHolderId === cleanId)) ||
            (cleanHolderName && (cleanHolderName === cleanTarget || cleanHolderName === cleanId))
          ) {
            setMusicState((prev) => ({
              ...prev,
              auxHolderIdentity: null,
              auxHolderName: null,
              auxStartedAt: null,
            }));
          }
        }
      } else if (type === "room_participants_updated") {
        pollJunction(true);
      } else if (type === "music_sync_request") {
        const isHolder = isLocalIdentity(musicStateRef.current.auxHolderIdentity || "");
        const holderInRoom = isAuxHolderInRoom();
        const shouldRespond =
          musicStateRef.current.isActive &&
          Boolean(musicStateRef.current.currentTrack) &&
          (isHolder || !holderInRoom);

        if (shouldRespond) {
          const now = Date.now();
          const elapsed = musicStateRef.current.isPlaying
            ? (now - (musicStateRef.current.lastSyncTime || now)) / 1000
            : 0;
          const liveSeek = Math.max(0, (musicStateRef.current.seekTime || 0) + elapsed);

          broadcastRoomUpdate({
            type: "music_sync",
            payload: {
              ...musicStateRef.current,
              seekTime: liveSeek,
              lastSyncTime: now,
            },
          });
        }
      } else if (type === "music_sync" && payload) {
        if (!payload.currentTrack) return;
        const holderIdent = payload.auxHolderIdentity || null;
        const holderName = payload.auxHolderName || null;
        // Do NOT falsely null out auxHolderIdentity on a fresh join before `participants` finishes hydrating.
        // The self-healing reconciliation effect will free the AUX cord once participants are loaded if the DJ left.
        const syncedState: RoomMusicState = {
          ...payload,
          isActive: Boolean(payload.isActive && payload.currentTrack),
          queue: Array.isArray(payload.queue) ? payload.queue : (musicStateRef.current.queue || []),
          auxHolderIdentity: holderIdent,
          auxHolderName: holderName,
          auxStartedAt: holderIdent ? payload.auxStartedAt : null,
          lastSyncTime: payload.lastSyncTime || Date.now(),
        };
        musicStateRef.current = syncedState;
        setMusicState(syncedState);
      } else if (type === "music_sync_heartbeat" && payload) {
        const currentHolder = musicStateRef.current.auxHolderIdentity;
        // Verify heartbeat is from AUX holder
        if (currentHolder && payload.senderIdentity && currentHolder.toLowerCase().trim() === payload.senderIdentity.toLowerCase().trim()) {
          const hasIsPlaying = typeof payload.isPlaying === "boolean";
          musicStateRef.current = {
            ...musicStateRef.current,
            isPlaying: hasIsPlaying ? payload.isPlaying : musicStateRef.current.isPlaying,
            seekTime: payload.seekTime,
            lastSyncTime: payload.timestamp || Date.now(),
          };
          setMusicState((prev) => ({
            ...prev,
            isPlaying: hasIsPlaying ? payload.isPlaying : prev.isPlaying,
            seekTime: payload.seekTime,
            lastSyncTime: payload.timestamp || Date.now(),
          }));
        }
      } else if (type === "music_aux_claim" && payload) {
        // Allow claiming if AUX is free, or holder is not in room, or sent by current holder
        const currentHolder = musicStateRef.current.auxHolderIdentity;
        const holderInRoom = isAuxHolderInRoom();
        if (!currentHolder || !holderInRoom || currentHolder.toLowerCase().trim() === payload.identity?.toLowerCase().trim()) {
          const nextState: RoomMusicState = {
            ...musicStateRef.current,
            auxHolderIdentity: payload.identity,
            auxHolderName: payload.name,
            auxStartedAt: Date.now(),
          };
          musicStateRef.current = nextState;
          setMusicState(nextState);
        }
      } else if (type === "music_aux_release") {
        const nextState: RoomMusicState = {
          ...musicStateRef.current,
          auxHolderIdentity: null,
          auxHolderName: null,
          auxStartedAt: null,
        };
        musicStateRef.current = nextState;
        setMusicState(nextState);
      } else if (type === "music_aux_pass" && payload) {
        const nextState: RoomMusicState = {
          ...musicStateRef.current,
          auxHolderIdentity: payload.targetIdentity,
          auxHolderName: payload.targetName,
          auxStartedAt: Date.now(),
        };
        musicStateRef.current = nextState;
        setMusicState(nextState);
        if (payload.targetIdentity && isLocalIdentity(payload.targetIdentity)) {
          setHasJoinedMusic(true);
        }
      } else if (type === "music_track_change" && payload) {
        const currentHolder = musicStateRef.current.auxHolderIdentity;
        const holderInRoom = isAuxHolderInRoom();
        // If someone grabbed AUX and is still in the room, others cannot change the music unless sender is AUX holder
        if (currentHolder && holderInRoom && payload.auxHolderIdentity && currentHolder.toLowerCase().trim() !== payload.auxHolderIdentity.toLowerCase().trim()) {
          console.warn("Ignored unauthorized music change from non-AUX holder");
        } else {
          const nextState: RoomMusicState = {
            ...musicStateRef.current,
            isActive: true,
            auxHolderIdentity: payload.auxHolderIdentity || musicStateRef.current.auxHolderIdentity,
            auxHolderName: payload.auxHolderName || musicStateRef.current.auxHolderName,
            currentTrack: payload.track,
            isPlaying: true,
            seekTime: 0,
            lastSyncTime: Date.now(),
          };
          musicStateRef.current = nextState;
          setMusicState(nextState);
        }
      } else if (type === "music_playback_toggle" && payload) {
        const currentHolder = musicStateRef.current.auxHolderIdentity;
        if (currentHolder && payload.senderIdentity && currentHolder.toLowerCase().trim() !== payload.senderIdentity.toLowerCase().trim()) {
          console.warn("Ignored playback toggle from non-AUX holder");
        } else {
          const nextState: RoomMusicState = {
            ...musicStateRef.current,
            isPlaying: payload.isPlaying,
            seekTime: payload.seekTime,
            lastSyncTime: payload.timestamp || Date.now(),
          };
          musicStateRef.current = nextState;
          setMusicState(nextState);
        }
      } else if (type === "music_seek" && payload) {
        const currentHolder = musicStateRef.current.auxHolderIdentity;
        if (currentHolder && payload.senderIdentity && currentHolder.toLowerCase().trim() !== payload.senderIdentity.toLowerCase().trim()) {
          console.warn("Ignored seek from non-AUX holder");
        } else {
          const nextState: RoomMusicState = {
            ...musicStateRef.current,
            seekTime: payload.seekTime,
            lastSyncTime: payload.timestamp || Date.now(),
          };
          musicStateRef.current = nextState;
          setMusicState(nextState);
        }
      } else if (type === "music_queue_add" && payload?.track) {
        setMusicState((prev) => {
          const currentQueue = prev.queue || [];
          if (currentQueue.some((q) => q.queueId === payload.track.queueId)) {
            return prev;
          }
          const updated = {
            ...prev,
            queue: [...currentQueue, payload.track],
          };
          musicStateRef.current = updated;
          return updated;
        });
      } else if (type === "music_queue_batch_add" && Array.isArray(payload?.tracks)) {
        setMusicState((prev) => {
          const currentQueue = prev.queue || [];
          const existingIds = new Set(currentQueue.map((q) => q.queueId));
          const remainingCapacity = Math.max(0, 50 - currentQueue.length);
          if (remainingCapacity === 0) return prev;
          const incoming = payload.tracks
            .slice(0, 20)
            .filter((t: QueuedTrack) => t?.queueId && t?.id && !existingIds.has(t.queueId))
            .slice(0, remainingCapacity)
            .map((t: QueuedTrack) => {
              const safeUrl =
                typeof t.url === "string" && t.url.startsWith("https://")
                  ? t.url
                  : `https://www.youtube.com/watch?v=${encodeURIComponent(t.id)}`;
              const safeThumb =
                typeof t.thumbnail === "string" && t.thumbnail.startsWith("https://")
                  ? t.thumbnail
                  : `https://img.youtube.com/vi/${encodeURIComponent(t.id)}/hqdefault.jpg`;
              return { ...t, url: safeUrl, thumbnail: safeThumb };
            });
          if (incoming.length === 0) return prev;
          const updated = {
            ...prev,
            queue: [...currentQueue, ...incoming],
          };
          musicStateRef.current = updated;
          return updated;
        });
      } else if (type === "music_queue_remove" && payload?.queueId) {
        setMusicState((prev) => {
          const updated = {
            ...prev,
            queue: (prev.queue || []).filter((q) => q.queueId !== payload.queueId),
          };
          musicStateRef.current = updated;
          return updated;
        });
      } else if (type === "music_queue_play" && payload?.track) {
        const nextState: RoomMusicState = {
          ...musicStateRef.current,
          isActive: true,
          auxHolderIdentity: payload.auxHolderIdentity || musicStateRef.current.auxHolderIdentity,
          auxHolderName: payload.auxHolderName || musicStateRef.current.auxHolderName,
          currentTrack: payload.track,
          isPlaying: true,
          seekTime: 0,
          lastSyncTime: Date.now(),
          queue: (musicStateRef.current.queue || []).filter((q) => q.queueId !== payload.queueId),
        };
        musicStateRef.current = nextState;
        setMusicState(nextState);
      } else if (type === "music_queue_clear") {
        const nextState: RoomMusicState = {
          ...musicStateRef.current,
          queue: [],
        };
        musicStateRef.current = nextState;
        setMusicState(nextState);
      } else if (type === "music_stop") {
        const currentHolder = musicStateRef.current.auxHolderIdentity;
        const holderInRoom = isAuxHolderInRoom();
        const isDJFree = !currentHolder || !holderInRoom;
        if (currentHolder && !isDJFree && payload?.senderIdentity && currentHolder.toLowerCase().trim() !== payload.senderIdentity.toLowerCase().trim()) {
          console.warn("Ignored stop from non-DJ participant");
        } else {
          const nextState: RoomMusicState = {
            isActive: false,
            auxHolderIdentity: null,
            auxHolderName: null,
            auxStartedAt: null,
            currentTrack: null,
            isPlaying: false,
            seekTime: 0,
            lastSyncTime: Date.now(),
            queue: musicStateRef.current.queue || [],
          };
          musicStateRef.current = nextState;
          setMusicState(nextState);
          setHasJoinedMusic(false);
          setIsMusicExpanded(false);
        }
      }
    } catch (err) {
      console.error("Error processing room message", err);
    }
  }, [isLocalIdentity, isLocalParticipant, junctionId, user?.id, guest?.id, refreshUser, pollJunction, isPrivateRoom, mediaStream, broadcastRoomUpdate, isBlockedInRoom]);

  const handleParticipantLeave = useCallback((ident?: string, extraId?: string) => {
    const clean = (ident || "").toLowerCase().trim();
    const cleanExtra = (extraId || "").toLowerCase().trim();
    if (!clean && !cleanExtra) return;

    markParticipantDeparted(clean, cleanExtra);
    if (clean) joinedAtMapRef.current.delete(clean);
    if (cleanExtra) joinedAtMapRef.current.delete(cleanExtra);

    setParticipants((prev) =>
      prev.filter((p) => {
        const pIdent = (p.identity || "").toLowerCase().trim();
        const pId = (p.id || "").toLowerCase().trim();
        const pUser = (p.username || "").toLowerCase().trim();
        if (clean && (pIdent === clean || pId === clean || pUser === clean)) return false;
        if (cleanExtra && (pIdent === cleanExtra || pId === cleanExtra || pUser === cleanExtra)) return false;
        return true;
      })
    );

    setLiveKitRemoteParticipants((prev) =>
      prev.filter((p) => {
        const pIdent = (p.identity || "").toLowerCase().trim();
        const pId = (p.id || "").toLowerCase().trim();
        const pUser = (p.username || "").toLowerCase().trim();
        if (clean && (pIdent === clean || pId === clean || pUser === clean)) return false;
        if (cleanExtra && (pIdent === cleanExtra || pId === cleanExtra || pUser === cleanExtra)) return false;
        return true;
      })
    );

    // Release AUX cord if the participant who left was holding it
    const cleanHolderId = (musicStateRef.current.auxHolderIdentity || "").toLowerCase().trim();
    const cleanHolderName = (musicStateRef.current.auxHolderName || "").toLowerCase().trim();
    if (
      (cleanHolderId && (cleanHolderId === clean || (cleanExtra && cleanHolderId === cleanExtra))) ||
      (cleanHolderName && (cleanHolderName === clean || (cleanExtra && cleanHolderName === cleanExtra)))
    ) {
      setMusicState((prev) => ({
        ...prev,
        auxHolderIdentity: null,
        auxHolderName: null,
        auxStartedAt: null,
      }));
      broadcastRoomUpdate({
        type: "music_aux_release",
        payload: { previousIdentity: musicStateRef.current.auxHolderIdentity || clean || cleanExtra },
      });
    }
  }, [broadcastRoomUpdate, markParticipantDeparted]);

  const handleParticipantJoin = useCallback((ident?: string, extraId?: string) => {
    unmarkParticipantDeparted(ident, extraId);
  }, [unmarkParticipantDeparted]);

  const handleLiveKitSignalConnected = useCallback(() => {
    if (isLeavingRef.current || isRealUnmount.current) return;
    setConnectionStep((prev) => (prev === "connected" ? prev : "handshaking"));
    setConnectionProgress((prev) => (prev < 90 ? 90 : prev));
  }, []);

  const handleLiveKitConnected = useCallback(() => {
    if (isLeavingRef.current || isRealUnmount.current) return;
    if (connectTimeoutRef.current) {
      clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }
    if (overlayCloseTimerRef.current) {
      clearTimeout(overlayCloseTimerRef.current);
      overlayCloseTimerRef.current = null;
    }
    if (musicSyncTimerRef.current) {
      clearTimeout(musicSyncTimerRef.current);
      musicSyncTimerRef.current = null;
    }

    isLiveKitConnectedRef.current = true;
    isRetryingConnectionRef.current = false;
    connectRetryCountRef.current = 0;
    setConnectionError(null);
    setConnectionElapsedMs(Math.max(0, Date.now() - connectStartedAtRef.current));
    setConnectionStep("connected");
    setConnectionProgress(100);

    overlayCloseTimerRef.current = setTimeout(() => {
      overlayCloseTimerRef.current = null;
      if (isRealUnmount.current || isLeavingRef.current) return;
      setIsConnectingOverlayOpen(false);
      // Ask peers for current room music state and recent chat context upon connecting
      broadcastRoomUpdate({ type: "music_sync_request" });
      // Retry once after 1.2s in case the peer data channel / Supabase subscription wasn't ready yet
      musicSyncTimerRef.current = setTimeout(() => {
        musicSyncTimerRef.current = null;
        if (!musicStateRef.current.isActive && !isLeavingRef.current && !isRealUnmount.current) {
          broadcastRoomUpdate({ type: "music_sync_request" });
        }
      }, 1200);
      if (!hasSyncedChatHistoryRef.current && !isWaitingRoomRef.current) {
        broadcastRoomUpdate({
          type: "chat_sync_request",
          payload: { requesterIdentity: myIdentity },
        });
      }
    }, 140);
  }, [broadcastRoomUpdate, myIdentity]);

  const handleLiveKitConnectionFailure = useCallback((reasonMessage?: string) => {
    if (isLeavingRef.current || isRealUnmount.current || isWaitingRoomRef.current || kickedNoticeRef.current) {
      return;
    }
    if (connectTimeoutRef.current) {
      clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }

    if (connectRetryCountRef.current < 2) {
      connectRetryCountRef.current += 1;
      isRetryingConnectionRef.current = true;
      setLiveKitToken(null);
      setLiveKitUrl(null);
      setConnectionError(null);
      setConnectionStep("handshaking");
      setConnectionProgress(65);
      setIsConnectingOverlayOpen(true);
      retryJoin();
      return;
    }

    isRetryingConnectionRef.current = false;
    setConnectionStep("error");
    setConnectionError(reasonMessage || "Unable to establish voice connection. Please check your network and retry.");
    setIsConnectingOverlayOpen(true);
  }, [retryJoin]);

  const handleLiveKitDisconnected = useCallback((reason?: DisconnectReason) => {
    if (liveKitDisconnectResolveRef.current) {
      liveKitDisconnectResolveRef.current();
      liveKitDisconnectResolveRef.current = null;
    }
    const wasConnected = isLiveKitConnectedRef.current;
    isLiveKitConnectedRef.current = false;

    if (
      isLeavingRef.current ||
      isRealUnmount.current ||
      isRetryingConnectionRef.current ||
      isSwitchingRoomId ||
      kickedNoticeRef.current ||
      isWaitingRoomRef.current
    ) {
      return;
    }

    if (reason === DisconnectReason.PARTICIPANT_REMOVED || reason === DisconnectReason.ROOM_DELETED) {
      pollJunctionRef.current(true);
      return;
    }

    if (reason === DisconnectReason.DUPLICATE_IDENTITY) {
      if (!isCurrentTabActiveOwner(junctionId)) {
        return;
      }
    }

    if (!isLiveKitConfiguredRef.current) {
      return;
    }

    if (wasConnected) {
      // Mid-call unexpected disconnect after LiveKit exhausted built-in retries: recover cleanly
      connectStartedAtRef.current = Date.now();
      setConnectionElapsedMs(0);
      connectRetryCountRef.current = 0;
    }
    handleLiveKitConnectionFailure("Voice connection interrupted. Reconnecting...");
  }, [junctionId, isSwitchingRoomId, handleLiveKitConnectionFailure]);

  const handleManualRetryConnection = useCallback(() => {
    connectStartedAtRef.current = Date.now();
    setConnectionElapsedMs(0);
    connectRetryCountRef.current = 0;
    isRetryingConnectionRef.current = true;
    setConnectionError(null);
    setConnectionStep("auth");
    setConnectionProgress(15);
    setLiveKitToken(null);
    setLiveKitUrl(null);
    setIsConnectingOverlayOpen(true);
    retryJoin();
  }, [retryJoin]);

  const pollJunctionRef = useRef(pollJunction);
  pollJunctionRef.current = pollJunction;
  const onRoomMessageRef = useRef(onRoomMessage);
  onRoomMessageRef.current = onRoomMessage;
  const broadcastRoomUpdateRef = useRef(broadcastRoomUpdate);
  broadcastRoomUpdateRef.current = broadcastRoomUpdate;

  // Continuous Room Sync Effect: 8s lightweight heartbeat & Shared Supabase Realtime channel
  useEffect(() => {
    let isMounted = true;
    let timerId: NodeJS.Timeout;
    let heartbeatTimerId: NodeJS.Timeout;
    let debounceTimer: NodeJS.Timeout | null = null;

    const sendHeartbeat = () => {
      if (
        !isMounted ||
        !hasJoinedSuccessfullyRef.current ||
        joinedJunctionIdRef.current !== junctionId ||
        isJoiningRef.current ||
        isLeavingRef.current ||
        isWaitingRoomRef.current ||
        hasSentUnloadBeacon.current
      ) {
        return;
      }
      const s = latestSessionRef.current;
      if (!s.myIdentity) return;
      fetch(`/api/junctions/${junctionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "heartbeat",
          identity: s.myIdentity,
          participantId: s.myId,
          userId: s.userId,
          identities: getAllLocalIdentities(),
          tabSessionId: getTabId(),
          joinNonce: joinNonceRef.current,
        }),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((hbData) => {
          // If server reports our DB row disappeared while we are still inside the room, immediately self-heal!
          if (hbData && hbData.present === false && isMounted && !isLeavingRef.current) {
            pollJunctionRef.current(true);
          }
        })
        .catch(() => {});
    };

    const triggerDebouncedPoll = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (isMounted && hasJoinedSuccessfullyRef.current && joinedJunctionIdRef.current === junctionId) {
          pollJunctionRef.current();
        }
      }, 1000);
    };

    const runPoll = async () => {
      if (hasJoinedSuccessfullyRef.current && joinedJunctionIdRef.current === junctionId && !isJoiningRef.current) {
        await pollJunctionRef.current();
      }
      if (isMounted) {
        timerId = setTimeout(runPoll, 20000);
      }
    };

    // Fast 8s heartbeat keeps DB session alive while tab is open (detects killed mobile apps quickly)
    heartbeatTimerId = setInterval(sendHeartbeat, 8000);
    // Periodic safety sync (20s) - real-time sync is handled instantly by Supabase Realtime & LiveKit WebRTC
    timerId = setTimeout(runPoll, 20000);

    const roomChannelId = `room_realtime_${junctionId}`;
    const existingRoomCh = supabase.getChannels().find(
      (c) => c.topic === `realtime:${roomChannelId}` || c.topic === roomChannelId
    );
    if (existingRoomCh) {
      supabase.removeChannel(existingRoomCh);
    }
    const roomChannel = supabase
      .channel(roomChannelId)
      .on("broadcast", { event: "room_updated" }, (msg: any) => {
        if (msg?.payload) {
          onRoomMessageRef.current(msg.payload);
        } else {
          triggerDebouncedPoll();
        }
      })
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "junction_participants",
          filter: `junction_id=eq.${junctionId}`,
        },
        () => {
          triggerDebouncedPoll();
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "junctions",
          filter: `id=eq.${junctionId}`,
        },
        () => {
          triggerDebouncedPoll();
        }
      )
      .subscribe();

    supabaseChannelRef.current = roomChannel;

    // Listen to global user profile / role updates broadcast from admin & account actions
    const userUpdatesChannelId = `room_user_updates_${junctionId}`;
    const userUpdatesChannel = supabase
      .channel(userUpdatesChannelId)
      .on("broadcast", { event: "profile_updated" }, (msg: any) => {
        const p = msg?.payload;
        if (!p) return;
        const { targetUserId, targetUsername, newRole, newUsername, avatar, displayName, cardBgColor } = p;
        const cleanU = targetUsername ? String(targetUsername).toLowerCase() : "";
        const cleanId = targetUserId ? String(targetUserId).toLowerCase() : "";
        if (cleanU || cleanId) {
          setParticipants((prev) =>
            prev.map((part) => {
              const isMatch =
                (cleanId && (part.id || "").toLowerCase() === cleanId) ||
                (cleanU &&
                  (part.username?.toLowerCase() === cleanU ||
                    part.identity?.toLowerCase() === cleanU ||
                    part.name?.toLowerCase() === cleanU));
              if (!isMatch) return part;
              return {
                ...part,
                ...(newRole ? { userRole: newRole } : {}),
                ...(newUsername ? { username: newUsername, identity: newUsername } : {}),
                ...(avatar !== undefined ? { avatar } : {}),
                ...(displayName !== undefined ? { displayName, name: displayName } : {}),
                ...(cardBgColor !== undefined ? { cardBgColor } : {}),
              };
            })
          );
        }
        triggerDebouncedPoll();
      })
      .subscribe();

    // Instant local profile update bridge (avatar, displayName, card theme, username) without rejoining
    const handleLocalRoomProfileSync = (e: any) => {
      if (!hasJoinedSuccessfullyRef.current || joinedJunctionIdRef.current !== junctionId) return;
      const detail = e?.detail;
      if (!detail) return;
      const { avatar, displayName, cardBgColor, username: updatedUsername } = detail;
      if (!avatar && !displayName && !cardBgColor && !updatedUsername) return;

      const s = latestSessionRef.current;
      const myMatchIds = [s.myId, s.myIdentity, s.userId]
        .filter(Boolean)
        .map((val) => String(val).toLowerCase().trim());

      setParticipants((prev) =>
        prev.map((part) => {
          const partIds = [part.id, part.identity, part.username]
            .filter(Boolean)
            .map((val) => String(val).toLowerCase().trim());
          if (!partIds.some((pid) => myMatchIds.includes(pid))) return part;
          return {
            ...part,
            ...(avatar !== undefined ? { avatar } : {}),
            ...(displayName !== undefined ? { displayName, name: displayName } : {}),
            ...(cardBgColor !== undefined ? { cardBgColor } : {}),
            ...(updatedUsername !== undefined ? { username: updatedUsername, identity: updatedUsername } : {}),
          };
        })
      );

      broadcastRoomUpdateRef.current({
        type: "participant_profile_updated",
        payload: {
          id: s.myId,
          identity: updatedUsername || s.myIdentity,
          oldUsername: s.myIdentity,
          username: updatedUsername || s.myIdentity,
          ...(displayName !== undefined ? { name: displayName, displayName } : {}),
          ...(avatar !== undefined ? { avatar } : {}),
          ...(cardBgColor !== undefined ? { cardBgColor } : {}),
        },
      });
    };
    window.addEventListener("yapclub_profile_updated", handleLocalRoomProfileSync);

    return () => {
      isMounted = false;
      clearTimeout(timerId);
      clearInterval(heartbeatTimerId);
      if (debounceTimer) clearTimeout(debounceTimer);
      window.removeEventListener("yapclub_profile_updated", handleLocalRoomProfileSync);
      supabaseChannelRef.current = null;
      supabase.removeChannel(roomChannel);
      supabase.removeChannel(userUpdatesChannel);
    };
  }, [junctionId, getAllLocalIdentities]);

  // Join Room & LiveKit Connection Effect
  useEffect(() => {
    let isMounted = true;
    isRealUnmount.current = false;
    const wasRetry = isRetryingConnectionRef.current;
    isRetryingConnectionRef.current = false;

    if (joinedJunctionIdRef.current === junctionId || isJoiningRef.current || isLeavingRef.current) {
      return;
    }
    const currentJoinNonce = `jn_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    joinNonceRef.current = currentJoinNonce;
    hasSentUnloadBeacon.current = false;
    isJoiningRef.current = true;
    hasJoinedSuccessfullyRef.current = false;
    isLiveKitConnectedRef.current = false;
    if (!wasRetry) {
      connectStartedAtRef.current = Date.now();
      setConnectionElapsedMs(0);
    }

    async function loadAndJoinJunction() {
      try {
        clearConnectionTimers();
        setConnectionError(null);
        setConnectionStep("auth");
        setConnectionProgress(15);
        setIsConnectingOverlayOpen(true);

        // If a Supabase Auth session exists while UserProvider hasn't hydrated yet (e.g. right after signup),
        // wait for refreshUser() instead of joining as a duplicate guest_ identity.
        if (!isRegistered && !hasAttemptedAuthRefreshRef.current) {
          try {
            const { data: { session } } = await supabase.auth.getSession();
            if (session?.user) {
              hasAttemptedAuthRefreshRef.current = true;
              await refreshUser?.();
              if (isMounted) {
                isRetryingConnectionRef.current = true;
                setJoinAttempt((c) => c + 1);
              }
              return false;
            }
          } catch {}
        }

        // Read stored session flags to survive page reloads
        const storedModMuted = typeof window !== "undefined" && sessionStorage.getItem(`junction_mod_muted_${junctionId}`) === "true";
        const storedRole = typeof window !== "undefined" ? sessionStorage.getItem(`junction_role_${junctionId}`) : null;

        const joinIdentity = myIdentity;
        const joinDisplayName = myDisplayName;
        const participantAvatar = isRegistered && user ? user.avatar : (guest.avatar || "zap");
        const participantColor = isRegistered && user ? user.color : (guest.color || "#6366F1");
        const participantCardBg = isRegistered && user ? user.cardBgColor : (guest.cardBgColor || "#465B73");

        // Claim exclusive tab session across browser tabs
        const myTabId = getTabId();
        const joinIdentities = Array.from(
          new Set([joinIdentity, myId, user?.id, user?.username, guest?.id].filter(Boolean) as string[])
        );
        claimJunctionSession(junctionId, joinIdentity, junction?.name, {
          participantId: myId,
          userId: user?.id,
          identities: joinIdentities,
          joinNonce: currentJoinNonce,
        });

        const selfParticipant: JunctionParticipant = {
          id: myId,
          identity: joinIdentity,
          name: joinDisplayName,
          username: (isRegistered && user?.username) || guest?.username || myIdentity,
          displayName: joinDisplayName,
          avatar: participantAvatar,
          color: participantColor,
          cardBgColor: participantCardBg,
          role: (storedRole as any) || "speaker",
          userRole: myEffectiveRole,
          accountCreatedAt: isRegistered ? user?.createdAt : undefined,
          isGuest: !isRegistered,
          isMuted: true, // Always start MUTED by default
          isMutedByMod: storedModMuted,
          isSpeaking: false,
          joinedAt: localJoinedAtRef.current || Date.now(),
          connectionQuality: "excellent",
        };

        // Run auth header & device fingerprint resolution concurrently
        const [authHeaders, deviceSignals] = await Promise.all([
          getAuthHeaders(),
          import("@/lib/device-fingerprint")
            .then((mod) => mod.getDeviceSignals())
            .catch(() => null),
        ]);
        if (!isMounted || isLeavingRef.current) return false;

        if (deviceSignals?.deviceHash) {
          (authHeaders as Record<string, string>)["x-device-id"] = deviceSignals.deviceHash;
        }
        if (deviceSignals?.deviceToken) {
          (authHeaders as Record<string, string>)["x-device-token"] = deviceSignals.deviceToken;
        }
        if (deviceSignals?.hwHash) {
          (authHeaders as Record<string, string>)["x-hw-hash"] = deviceSignals.hwHash;
        }

        let replaceGuestIds: string[] = [];
        if (isRegistered && typeof window !== "undefined") {
          try {
            const rawPrevGuests = sessionStorage.getItem("yapclub_prev_guest_ids");
            if (rawPrevGuests) {
              const parsed = JSON.parse(rawPrevGuests);
              if (Array.isArray(parsed)) {
                replaceGuestIds = parsed.filter((id): id is string => typeof id === "string" && id.startsWith("guest_"));
              }
            }
          } catch {}
        }

        setConnectionStep("allocating");
        setConnectionProgress(45);

        const joinPromise = fetch(`/api/junctions/${junctionId}`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            action: "join",
            tabSessionId: myTabId,
            joinNonce: currentJoinNonce,
            participant: selfParticipant,
            ...(replaceGuestIds.length > 0 ? { replaceGuestIds } : {}),
          }),
        });

        const tokenPromise = fetch(
          `/api/token?room=${junctionId}&username=${encodeURIComponent(
            joinIdentity
          )}&displayName=${encodeURIComponent(
            joinDisplayName
          )}&avatar=${encodeURIComponent(participantAvatar)}&color=${encodeURIComponent(
            participantColor
          )}&cardBgColor=${encodeURIComponent(participantCardBg || "#465B73")}&userRole=${encodeURIComponent(
            myEffectiveRole
          )}&userId=${encodeURIComponent(
            myId
          )}&role=${encodeURIComponent(storedRole || "speaker")}`,
          { headers: authHeaders }
        );

        // Fetch seating and voice credentials in parallel without artificial delays!
        const [joinRes, lkRes] = await Promise.all([joinPromise, tokenPromise]);
        if (!isMounted || isLeavingRef.current) return false;

        const [joinData, lkData] = await Promise.all([joinRes.json(), lkRes.json()]);
        if (!isMounted || isLeavingRef.current) return false;

        if (!joinRes.ok || !joinData.junction) {
          if (joinData.isLocked) {
            setIsWaitingRoom(true);
            setWaitingStatus("waiting");
            setIsConnectingOverlayOpen(false);
            isJoiningRef.current = false;
            fetch(`/api/junctions/${junctionId}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "knock",
                guest: {
                  id: myId,
                  identity: joinIdentity,
                  name: joinDisplayName,
                  username: (isRegistered && user?.username) || guest?.username || joinIdentity,
                  avatar: participantAvatar,
                  color: participantColor,
                },
              }),
            }).catch(() => { });
            return false;
          }
          const errMsg = joinData.error || "Unable to join this junction.";
          setError(errMsg);
          setKickedNotice(errMsg);
          setIsConnectingOverlayOpen(false);
          isJoiningRef.current = false;
          return false;
        }

        if (!lkRes.ok || !lkData.token) {
          const tokenErr = lkData.error || "Failed to obtain voice credentials.";
          setError(tokenErr);
          setKickedNotice(tokenErr);
          setIsConnectingOverlayOpen(false);
          return false;
        }

        const isRealLiveKit = lkData.isConfigured !== false;
        isLiveKitConfiguredRef.current = isRealLiveKit;

        // WebRTC Handshake
        setConnectionStep("handshaking");
        setConnectionProgress(75);

        const myJoinedParticipant = joinData.junction.participants?.find((p: any) => isLocalParticipant(p));
        if (isRegistered && typeof window !== "undefined") {
          try {
            sessionStorage.removeItem("yapclub_prev_guest_ids");
          } catch {}
        }
        if (!myJoinedParticipant && !isRegistered) {
          // Server upgraded our identity via Bearer token while client state was still guest; sync UserProvider
          refreshUser?.();
        }
        if (typeof myJoinedParticipant?.joinedAt === "number" && myJoinedParticipant.joinedAt > 0) {
          localJoinedAtRef.current = myJoinedParticipant.joinedAt;
        }
        // Clear any stale cached arrival timestamps before hydrating from live server state
        joinedAtMapRef.current.clear();
        lastPollTimeRef.current = Date.now();

        setJunction(joinData.junction);
        setParticipants(joinData.junction.participants || []);
        setChatMessages([]);
        setSyncedHistoryCount(0);
        hasSyncedChatHistoryRef.current = false;
        setLiveKitToken(lkData.token);
        setLiveKitUrl(lkData.serverUrl);
        setKickedNotice(null);
        joinedJunctionIdRef.current = junctionId;
        hasJoinedSuccessfullyRef.current = true;
        hasSentUnloadBeacon.current = false;

        // Broadcast join across both channels using the authoritative server participant record
        broadcastRoomUpdate({
          type: "room_participant_joined",
          payload: { participant: myJoinedParticipant || selfParticipant },
        });

        // Fallback catch-up request over Supabase Realtime if LiveKit takes longer
        chatSyncTimerRef.current = setTimeout(() => {
          chatSyncTimerRef.current = null;
          if (isMounted && !isLeavingRef.current && hasJoinedSuccessfullyRef.current && !hasSyncedChatHistoryRef.current && !isWaitingRoomRef.current) {
            broadcastRoomUpdate({
              type: "chat_sync_request",
              payload: { requesterIdentity: joinIdentity },
            });
          }
        }, 450);

        // Sync local state if participant is mod-muted or has specific role in DB or session
        const myParticipant = joinData.junction.participants?.find((p: any) => isLocalParticipant(p));
        const resolvedModMuted = myParticipant ? Boolean(myParticipant.isMutedByMod) : storedModMuted;
        if (resolvedModMuted) {
          setIsMutedByMod(true);
          setIsMuted(true);
          if (typeof window !== "undefined") {
            sessionStorage.setItem(`junction_mod_muted_${junctionId}`, "true");
          }
        } else {
          setIsMutedByMod(false);
          if (typeof window !== "undefined") {
            sessionStorage.removeItem(`junction_mod_muted_${junctionId}`);
          }
        }
        if (myParticipant?.role && typeof window !== "undefined") {
          sessionStorage.setItem(`junction_role_${junctionId}`, myParticipant.role);
        }

        if (!isRealLiveKit) {
          // Local dev fallback without LiveKit server keys: complete immediately
          setConnectionElapsedMs(Math.max(0, Date.now() - connectStartedAtRef.current));
          setConnectionStep("connected");
          setConnectionProgress(100);
          overlayCloseTimerRef.current = setTimeout(() => {
            overlayCloseTimerRef.current = null;
            if (isMounted && !isLeavingRef.current) setIsConnectingOverlayOpen(false);
          }, 120);
        } else {
          // Real LiveKit mode: wait for genuine ConnectionState.Connected from RoomLifecycleListener.
          // Enforce a real handshake timeout so stalled WebRTC negotiations retry cleanly instead of hanging.
          connectTimeoutRef.current = setTimeout(() => {
            connectTimeoutRef.current = null;
            if (isMounted && !isLiveKitConnectedRef.current && !isLeavingRef.current && !isWaitingRoomRef.current) {
              handleLiveKitConnectionFailure("Voice handshake timed out. Retrying...");
            }
          }, 10000);
        }

        return true;
      } catch (err: any) {
        if (isMounted && !isLeavingRef.current) {
          setError(err.message);
          setIsConnectingOverlayOpen(false);
        }
        return false;
      } finally {
        isJoiningRef.current = false;
        if (isMounted) setIsLoading(false);
      }
    }

    loadAndJoinJunction();
    const pendingChatSyncTimers = pendingChatSyncTimersRef.current;

    return () => {
      isMounted = false;
      isJoiningRef.current = false;
      clearConnectionTimers();

      if (isRetryingConnectionRef.current) {
        // Retry in progress: cleanly close the old LiveKit socket without leaving the DB room
        isLiveKitConnectedRef.current = false;
        joinedJunctionIdRef.current = null;
        if (liveKitRoomRef.current) {
          try {
            liveKitRoomRef.current.disconnect();
          } catch { }
          liveKitRoomRef.current = null;
        }
        return;
      }

      const wasJoinedOrJoining =
        hasJoinedSuccessfullyRef.current ||
        joinedJunctionIdRef.current === junctionId;
      isRealUnmount.current = true;
      hasJoinedSuccessfullyRef.current = false;
      joinedJunctionIdRef.current = null;
      isLiveKitConnectedRef.current = false;

      pendingChatSyncTimers.forEach((t) => clearTimeout(t));
      pendingChatSyncTimers.clear();

      // Emergency hardware & connection release if unmounted without handleLeave
      if (liveKitRoomRef.current) {
        try {
          const local = liveKitRoomRef.current.localParticipant;
          if (local) {
            local.audioTrackPublications?.forEach((pub: any) => {
              try {
                pub.track?.stop();
                pub.audioTrack?.stop();
              } catch { }
            });
          }
          liveKitRoomRef.current.disconnect();
        } catch { }
      }

      if (mediaStream) {
        mediaStream.getTracks().forEach((t) => t.stop());
      }

      // If local user holds AUX cord, release it before unmounting
      if (wasJoinedOrJoining && isLocalIdentity(musicStateRef.current.auxHolderIdentity || "")) {
        broadcastRoomUpdate({
          type: "music_aux_release",
          payload: { previousIdentity: myIdentity },
        });
      }

      // If user navigated away without clicking Leave button, guarantee database exit
      if (
        wasJoinedOrJoining &&
        !hasSentUnloadBeacon.current &&
        !hasLeaveBeaconBeenSent(junctionId, currentJoinNonce)
      ) {
        const myTabId = getTabId();
        const activeSession = getActiveTabSession();
        // If another active tab explicitly claimed the session, don't evict the other tab
        if (!activeSession || activeSession.tabId === myTabId) {
          hasSentUnloadBeacon.current = true;
          markLeaveBeaconSent(junctionId, currentJoinNonce);
          releaseJunctionSession(junctionId);
          const s = latestSessionRef.current;
          sendLeaveBeacon(junctionId, {
            action: "leave",
            identity: myIdentity,
            participantId: myId,
            userId: s.userId,
            identities: Array.from(
              new Set([myIdentity, myId, s.userId, s.username, s.guestId].filter(Boolean) as string[])
            ),
            tabSessionId: myTabId,
            joinNonce: currentJoinNonce,
          });
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [junctionId, myIdentity, myId, joinAttempt]);

  // Clean disconnect on tab close, window reload, or pagehide (including mobile browsers)
  useEffect(() => {
    const handleUnload = () => {
      const s = latestSessionRef.current;
      const activeNonce = joinNonceRef.current;

      // Cancel waiting room knock if departing while waiting for host admission
      if (isWaitingRoomRef.current && !hasJoinedSuccessfullyRef.current) {
        sendLeaveBeacon(junctionId, {
          action: "cancel_knock",
          identity: s.myIdentity,
        });
      }

      if (
        !hasJoinedSuccessfullyRef.current &&
        !isJoiningRef.current &&
        joinedJunctionIdRef.current !== junctionId
      ) {
        return;
      }

      const myTabId = getTabId();
      const activeSession = getActiveTabSession();
      // Only abort if another active tab explicitly took over this room!
      if (activeSession && activeSession.tabId !== myTabId) {
        return;
      }

      try {
        if (typeof window !== "undefined") {
          sessionStorage.removeItem("yapclub_active_junction_id");
          sessionStorage.removeItem(`junction_mod_muted_${junctionId}`);
          sessionStorage.removeItem(`junction_role_${junctionId}`);
        }

        if (liveKitRoomRef.current) {
          try {
            const local = liveKitRoomRef.current.localParticipant;
            if (local) {
              local.audioTrackPublications?.forEach((pub: any) => {
                try {
                  pub.track?.stop();
                  pub.audioTrack?.stop();
                } catch { }
              });
            }
            liveKitRoomRef.current.disconnect();
          } catch { }
        }
        if (mediaStream) {
          try {
            mediaStream.getTracks().forEach((t) => t.stop());
          } catch { }
        }

        // Release AUX cord if this departing tab held it
        if (isLocalIdentity(musicStateRef.current.auxHolderIdentity || "")) {
          broadcastRoomUpdate({
            type: "music_aux_release",
            payload: { previousIdentity: s.myIdentity },
          });
        }

        if (!hasSentUnloadBeacon.current && !hasLeaveBeaconBeenSent(junctionId, activeNonce)) {
          hasSentUnloadBeacon.current = true;
          markLeaveBeaconSent(junctionId, activeNonce);
          sendLeaveBeacon(junctionId, {
            action: "leave",
            identity: s.myIdentity,
            participantId: s.myId,
            userId: s.userId,
            identities: getAllLocalIdentities(),
            tabSessionId: myTabId,
            joinNonce: activeNonce,
          });
        }

        releaseJunctionSession(junctionId);
      } catch (e) { }
    };

    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted && typeof window !== "undefined") {
        hasSentUnloadBeacon.current = false;
        clearLeaveBeaconMark(junctionId, joinNonceRef.current);
        if (
          window.location.pathname.startsWith("/junction/") ||
          hasJoinedSuccessfullyRef.current
        ) {
          retryJoin();
        }
      }
    };

    const handleVisibility = () => {
      if (hasJoinedSuccessfullyRef.current) {
        const s = latestSessionRef.current;
        if (document.visibilityState === "visible" && !isLeavingRef.current && hasSentUnloadBeacon.current) {
          // Page is still alive after a cancelled unload / bfcache restore: recover session immediately
          hasSentUnloadBeacon.current = false;
          clearLeaveBeaconMark(junctionId, joinNonceRef.current);
          if (s.myIdentity) {
            claimJunctionSession(junctionId, s.myIdentity, undefined, {
              participantId: s.myId,
              userId: s.userId,
              identities: getAllLocalIdentities(),
              joinNonce: joinNonceRef.current,
            });
          }
        }
        if (s.myIdentity && !isLeavingRef.current && !hasSentUnloadBeacon.current) {
          fetch(`/api/junctions/${junctionId}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "heartbeat",
              identity: s.myIdentity,
              participantId: s.myId,
              userId: s.userId,
              identities: getAllLocalIdentities(),
              tabSessionId: getTabId(),
              joinNonce: joinNonceRef.current,
            }),
          })
            .then((res) => (res.ok ? res.json() : null))
            .then((hbData) => {
              if (hbData && hbData.present === false && !isLeavingRef.current) {
                pollJunctionRef.current(true);
              }
            })
            .catch(() => {});
        }
        if (document.visibilityState === "visible") {
          pollJunctionRef.current(true);
        }
      }
    };

    window.addEventListener("pagehide", handleUnload);
    window.addEventListener("unload", handleUnload);
    window.addEventListener("pageshow", handlePageShow);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      window.removeEventListener("pagehide", handleUnload);
      window.removeEventListener("unload", handleUnload);
      window.removeEventListener("pageshow", handlePageShow);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [junctionId, myIdentity, myId, joinAttempt, getAllLocalIdentities, isLocalIdentity, broadcastRoomUpdate, mediaStream, retryJoin]);

  // Listen to cross-tab session takeover events
  useEffect(() => {
    const unsubscribe = listenToTabSessionEvents({
      onSuperseded: () => {
        // Another browser tab claimed a junction session!
        // Immediately disconnect hardware and WebRTC so no dual-streaming occurs!
        if (liveKitRoomRef.current) {
          try {
            const local = liveKitRoomRef.current.localParticipant;
            if (local) {
              local.audioTrackPublications?.forEach((pub: any) => {
                try {
                  pub.track?.stop();
                  pub.audioTrack?.stop();
                } catch { }
              });
            }
            liveKitRoomRef.current.disconnect();
          } catch { }
        }

        if (mediaStream) {
          mediaStream.getTracks().forEach((t) => t.stop());
        }

        hasJoinedSuccessfullyRef.current = false;
        joinedJunctionIdRef.current = null;
        if (onLeave) onLeave();
      },
    });

    return () => unsubscribe();
  }, [onLeave, mediaStream]);

  // Sync local speaking state is no longer needed since LiveKit tracks speaking for all participants including local.

  // Handle Moderator & Staff Operations
  const handleModerateParticipant = async (
    targetIdentity: string,
    modAction: "mute" | "unmute" | "kick" | "ban" | "unban" | "promote_mod" | "demote_mod"
  ) => {
    if (!isCurrentModerator && !isStaff) return;

    const targetParticipant = participants.find(
      (p) => (p.identity || "").toLowerCase() === (targetIdentity || "").toLowerCase()
    );
    const targetRole = targetParticipant?.userRole || "user";

    // Staff clearance for banning (Super Admin, Admin, and Manager)
    if (modAction === "ban") {
      if (!isStaff) {
        alert("Unauthorized: Staff clearance required to ban participants.");
        return;
      }
      if (targetRole === "super_admin") {
        alert("Protected: The Main Admin cannot be banned.");
        return;
      }
      if (targetRole === "admin" && !isSuperAdmin) {
        alert("Only the Main Admin has authority to ban an Admin.");
        return;
      }
      if (targetRole === "manager" && !isAdmin) {
        alert("Admin clearance required to ban a Manager.");
        return;
      }
    }

    // Clearance for kicking (Room Host or Staff)
    if (modAction === "kick") {
      if (!isCurrentModerator && !isStaff) {
        alert("Unauthorized: Only the room Host or official Staff can kick participants.");
        return;
      }
      if (targetRole === "super_admin") {
        alert("Protected: The Main Admin cannot be kicked.");
        return;
      }
      if (targetRole === "admin" && !isSuperAdmin && !isCurrentModerator) {
        alert("Only the Main Admin has authority to kick an Admin.");
        return;
      }
      if (targetRole === "manager" && !isAdmin && !isCurrentModerator) {
        alert("Admin clearance required to kick a Manager.");
        return;
      }
    }

    if (modAction === "promote_mod" && isPrivateRoom) {
      alert("In private rooms, only the room creator can be the host.");
      return;
    }

    // Optimistically update participants state case-insensitively
    const cleanTarget = targetIdentity.toLowerCase();
    if (modAction === "kick" || modAction === "ban") {
      markParticipantKicked(cleanTarget);
      setLiveKitRemoteParticipants((prev) => prev.filter((p) => p.identity?.toLowerCase() !== cleanTarget));
    }
    setParticipants((prev) =>
      modAction === "kick" || modAction === "ban"
        ? prev.filter((p) => p.identity?.toLowerCase() !== cleanTarget)
        : prev.map((p) => {
          if (p.identity?.toLowerCase() === cleanTarget || (isLocalIdentity(targetIdentity) && isLocalParticipant(p))) {
            if (modAction === "mute") {
              return { ...p, isMuted: true, isMutedByMod: true };
            } else if (modAction === "unmute") {
              return { ...p, isMutedByMod: false };
            } else if (modAction === "promote_mod") {
              return { ...p, role: "moderator" };
            } else if (modAction === "demote_mod") {
              return { ...p, role: "speaker" };
            }
          }
          return p;
        })
    );

    try {
      const res = await fetch(`/api/junctions/${junctionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "moderate",
          moderatorIdentity: myIdentity,
          moderatorUserId: user?.id,
          moderatorUsername: user?.username || myIdentity,
          requesterRole: myPlatformRole,
          targetIdentity,
          modAction,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Moderation action failed");
      }

      if (data.junction) {
        setJunction(data.junction);
        setParticipants(data.junction.participants || []);
      }

      // Broadcast moderation event across all peers in parallel
      broadcastRoomUpdate({
        type: "moderation_event",
        payload: { targetIdentity, action: modAction },
      });

      const actionLabels: Record<string, string> = {
        mute: `Muted @${targetIdentity}`,
        unmute: `Unmuted @${targetIdentity}`,
        kick: `Kicked @${targetIdentity} from junction`,
        ban: `Banned @${targetIdentity} from junction`,
        promote_mod: `Promoted @${targetIdentity} to Host`,
        demote_mod: `Removed Host role from @${targetIdentity}`,
      };
      setModNoticeToast(`🛡️ ${actionLabels[modAction] || "Action completed"}`);
      setTimeout(() => setModNoticeToast(null), 3500);
    } catch (err: any) {
      console.error("Moderation error:", err);
      alert(err.message || "Failed to perform action");
    } finally {
      setActiveModMenuParticipant(null);
    }
  };

  // Staff Action: Platform Suspend / Ban Account (Admins Only)
  const handlePlatformBanParticipant = async (targetParticipant: JunctionParticipant) => {
    if (!isAdmin && !isSuperAdmin) {
      alert("Unauthorized: Only Admins can suspend accounts platform-wide. Managers can ban users from junctions.");
      return;
    }

    const targetRole = targetParticipant.userRole || "user";

    if (targetRole === "super_admin") {
      alert("Protected: The Main Admin cannot be banned or suspended.");
      return;
    }
    if (targetRole === "admin" && !isSuperAdmin) {
      alert("Only the Main Admin has authority to suspend an Admin.");
      return;
    }
    if (targetRole === "manager" && !isAdmin) {
      alert("Admin clearance required to suspend a Manager.");
      return;
    }

    const confirmed = window.confirm(
      `Are you sure you want to suspend @${targetParticipant.username || targetParticipant.identity}?\nThis will ban their account from YapClub and disconnect them immediately.`
    );
    if (!confirmed) return;

    setActiveModMenuParticipant(null);

    // 1. Instantly remove from room & broadcast kick/ban
    handleModerateParticipant(targetParticipant.identity, "ban");

    const isParticipantUuid = Boolean(
      targetParticipant.id &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetParticipant.id)
    );

    try {
      const authHeaders = await getAuthHeaders();
      const targetUser = targetParticipant.username || targetParticipant.identity;
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          action: "toggle_ban",
          targetUserId: isParticipantUuid ? targetParticipant.id : undefined,
          targetUsername: targetUser,
          isBanned: true,
          bannedReason: `Suspended by ${myPlatformRole} @${myIdentity} from room "${junction?.name || ""}"`,
          requesterUsername: user?.username || myIdentity,
          requesterRole: myPlatformRole,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to suspend account");
      }

      // Broadcast ban event across both LiveKit and Supabase Realtime
      broadcastRoomUpdate({
        type: "moderation_event",
        payload: { targetIdentity: targetParticipant.identity, action: "ban" },
      });

      setModNoticeToast(`🚫 Account @${targetParticipant.username || targetParticipant.identity} has been suspended.`);
      setTimeout(() => setModNoticeToast(null), 4000);
    } catch (err: any) {
      console.error("Ban error:", err);
      alert(err.message || "Failed to suspend account");
    }
  };

  // Staff Action: Role Promotion & Demotion
  const handleSetRoleParticipant = async (
    targetParticipant: JunctionParticipant,
    newRole: "admin" | "manager" | "user"
  ) => {
    const targetRole = targetParticipant.userRole || "user";

    if (targetRole === "super_admin") {
      alert("Protected: The Main Admin cannot be demoted.");
      return;
    }
    if (newRole === "admin" && !isSuperAdmin) {
      alert("Only the Main Admin can appoint Admins.");
      return;
    }
    if (targetRole === "admin" && !isSuperAdmin) {
      alert("Only the Main Admin can demote an Admin.");
      return;
    }
    if (newRole === "manager" && !isAdmin) {
      alert("Admin clearance required to appoint a Manager.");
      return;
    }
    if (targetRole === "manager" && newRole === "user" && !isAdmin) {
      alert("Admin clearance required to demote a Manager.");
      return;
    }

    const actionLabel = newRole === "user" ? "Demote" : "Promote";
    const confirmed = window.confirm(
      `${actionLabel} @${targetParticipant.username || targetParticipant.name || targetParticipant.identity} to ${newRole.toUpperCase()}?`
    );
    if (!confirmed) return;

    setActiveModMenuParticipant(null);

    // Optimistically update participant role locally (case-insensitive & local-aware)
    const cleanTarget = targetParticipant.identity?.toLowerCase();
    const cleanUsername = targetParticipant.username?.toLowerCase();
    const cleanName = targetParticipant.name?.toLowerCase();
    setParticipants((prev) =>
      prev.map((p) =>
        p.identity?.toLowerCase() === cleanTarget ||
          (cleanUsername && p.username?.toLowerCase() === cleanUsername) ||
          (cleanName && p.name?.toLowerCase() === cleanName) ||
          (isLocalIdentity(targetParticipant.identity) && isLocalParticipant(p))
          ? { ...p, userRole: newRole }
          : p
      )
    );
    if (isLocalIdentity(targetParticipant.identity)) {
      setLocalRoleOverride(newRole);
      localRoleOverrideRef.current = newRole;
      refreshUser?.();
    }

    const isParticipantUuid = Boolean(
      targetParticipant.id &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetParticipant.id)
    );

    try {
      const authHeaders = await getAuthHeaders();
      const targetUser = targetParticipant.username || targetParticipant.name || targetParticipant.identity;
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          action: "set_role",
          role: newRole,
          targetUserId: isParticipantUuid ? targetParticipant.id : undefined,
          targetUsername: targetUser,
          requesterUsername: user?.username || myIdentity,
          requesterRole: myPlatformRole,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to update role");
      }

      // Broadcast role change event over both LiveKit and Supabase Realtime in parallel
      broadcastRoomUpdate({
        type: "role_change_event",
        payload: {
          targetIdentity: targetParticipant.identity,
          targetUsername: targetParticipant.username,
          targetName: targetParticipant.name,
          newRole,
        },
      });

      setModNoticeToast(`🎖️ Updated @${targetParticipant.username || targetParticipant.name || targetParticipant.identity} role to ${newRole.toUpperCase()}`);
      setTimeout(() => setModNoticeToast(null), 4000);

      confetti({ particleCount: 50, spread: 60, origin: { y: 0.6 } });
    } catch (err: any) {
      console.error("Set role error:", err);
      alert(err.message || "Failed to update role");
      // Revert optimistic role update on failure
      const cleanTarget = targetParticipant.identity?.toLowerCase();
      const cleanUsername = targetParticipant.username?.toLowerCase();
      const cleanName = targetParticipant.name?.toLowerCase();
      setParticipants((prev) =>
        prev.map((p) =>
          p.identity?.toLowerCase() === cleanTarget ||
            (cleanUsername && p.username?.toLowerCase() === cleanUsername) ||
            (cleanName && p.name?.toLowerCase() === cleanName) ||
            (isLocalIdentity(targetParticipant.identity) && isLocalParticipant(p))
            ? { ...p, userRole: targetParticipant.userRole }
            : p
        )
      );
    }
  };

  // Main Admin Only Action: Permanently Delete Account
  const handleDeleteAccountParticipant = async (targetParticipant: JunctionParticipant) => {
    if (!isSuperAdmin) {
      alert("Only the Main Admin has authority to permanently delete accounts.");
      return;
    }

    const confirmed = window.confirm(
      `⚠️ PERMANENT ACCOUNT DELETION:\nAre you sure you want to permanently delete the account of @${targetParticipant.username || targetParticipant.identity}? This will remove all their profiles, rooms, connections, and login data permanently.`
    );
    if (!confirmed) return;

    setActiveModMenuParticipant(null);

    // Immediately kick from room
    handleModerateParticipant(targetParticipant.identity, "kick");

    const isParticipantUuid = Boolean(
      targetParticipant.id &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetParticipant.id)
    );

    try {
      const authHeaders = await getAuthHeaders();
      const targetUser = targetParticipant.username || targetParticipant.identity;
      const res = await fetch(
        `/api/admin/users?${isParticipantUuid ? `targetUserId=${encodeURIComponent(targetParticipant.id)}&` : ""}targetUsername=${encodeURIComponent(targetUser)}&requesterRole=${encodeURIComponent(myPlatformRole)}&requesterUsername=${encodeURIComponent(user?.username || myIdentity)}`,
        {
          method: "DELETE",
          headers: authHeaders,
        }
      );

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete account");
      }

      setModNoticeToast(`🗑️ Account @${targetParticipant.username || targetParticipant.identity} was permanently deleted.`);
      setTimeout(() => setModNoticeToast(null), 4000);
    } catch (err: any) {
      console.error("Delete account error:", err);
      alert(err.message || "Failed to delete account");
    }
  };

  // Action: Terminate / Delete Junction Room (Super Admin for all rooms, Room Creator for private rooms)
  const handleForceDeleteRoom = async () => {
    if (!canDeleteRoom) return;

    const confirmed = window.confirm(
      `Terminate and delete "${junction?.name || "this room"}" immediately?\nAll participants will be disconnected.`
    );
    if (!confirmed) return;

    try {
      // 1. Broadcast room ended to disconnect all peers across all channels
      broadcastRoomUpdate({ type: "room_ended" });

      // 2. Call delete API with callerRole and auth headers
      const authHeaders = await getAuthHeaders();
      const creatorParam = user?.username || user?.displayName || user?.name || guest?.name || myIdentity;
      await fetch(`/api/junctions/${junctionId}?callerRole=${myPlatformRole}&moderatorIdentity=${encodeURIComponent(myIdentity)}&creatorId=${encodeURIComponent(creatorParam)}`, {
        method: "DELETE",
        headers: authHeaders,
      });

      // 3. Clean local storage flags
      if (typeof window !== "undefined") {
        sessionStorage.removeItem(`junction_mod_muted_${junctionId}`);
        sessionStorage.removeItem(`junction_role_${junctionId}`);
      }

      router.push("/junctions");
    } catch (err: any) {
      console.error("Failed to force delete room:", err);
      alert(err.message || "Failed to end room");
    }
  };

  const handleReportParticipant = async (targetIdentity: string, reason: string) => {
    setActiveModMenuParticipant(null);
    if (!reason || !reason.trim()) {
      alert("Please provide a reason for the report.");
      return;
    }
    setIsSubmittingReport(true);
    try {
      const res = await fetch(`/api/junctions/${junctionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "report",
          identity: myIdentity,
          targetIdentity,
          reason: reason.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        console.error(data.error || "Failed to report user");
        alert(data.error || "Failed to report user");
      } else {
        alert("Report submitted successfully. Thank you for keeping YapClub safe.");
        setReportingTarget(null);
        setReportReasonText("");
        if (data.banned) {
          broadcastRoomUpdate({
            type: "moderation_event",
            payload: { targetIdentity, action: "ban" },
          });
        }
      }
    } catch (err) {
      console.error("Report error:", err);
      alert("Failed to submit report. Please check your connection.");
    } finally {
      setIsSubmittingReport(false);
    }
  };


  const handleClearChat = () => {
    setChatMessages([]);
    setSyncedHistoryCount(0);
    broadcastRoomUpdate({ type: "clear_chat" });
  };

  const handleUpdateJunctionDetails = async (updates: { name?: string; maxParticipants?: number }) => {
    try {
      const res = await fetch(`/api/junctions/${junctionId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_details",
          moderatorIdentity: myIdentity,
          updates,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setJunction(data.junction);
      broadcastRoomUpdate({ type: "JUNCTION_UPDATE", updates });
    } catch (err: any) {
      throw new Error(err.message);
    }
  };

  const handleToggleRoomLock = async (isLocked: boolean) => {
    if (!isCurrentModerator && !isSuperAdmin) return;
    const authHeaders = await getAuthHeaders();
    const res = await fetch(`/api/junctions/${junctionId}`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action: "lock",
        moderatorIdentity: myIdentity,
        moderatorUserId: user?.id,
        requesterRole: myPlatformRole,
        isLocked,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || "Failed to toggle room lock");
    }
    if (data.junction) {
      setJunction(data.junction);
    }
    // Optionally we can broadcast a lock event if we want a global toast, but it's not strictly necessary.
  };

  const handleEndJunction = async () => {
    if (!canDeleteRoom) return;

    const authHeaders = await getAuthHeaders();
    const creatorParam = user?.username || user?.displayName || user?.name || guest?.name || myIdentity;
    await fetch(`/api/junctions/${junctionId}?creatorId=${encodeURIComponent(creatorParam)}&callerRole=${encodeURIComponent(myPlatformRole)}`, {
      method: "DELETE",
      headers: authHeaders,
    });

    broadcastRoomUpdate({ type: "room_ended" });
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
    }
    router.push("/junctions");
  };

  // Send or Edit Chat Message
  const handleSendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputMessage.trim()) return;
    if (hasBlockedMaliciousLink(inputMessage)) return;

    if (editingMessage) {
      const ageMs = Date.now() - (editingMessage.timestamp || 0);
      if (ageMs > 5 * 60 * 1000) {
        alert("Messages can only be edited within 5 minutes of sending.");
        setEditingMessage(null);
        setInputMessage("");
        return;
      }
      const updatedText = inputMessage.trim();
      setChatMessages((prev) =>
        prev.map((m) => (m.id === editingMessage.id ? { ...m, text: updatedText, isEdited: true } : m))
      );
      broadcastRoomUpdate({
        type: "chat_edit",
        payload: { id: editingMessage.id, text: updatedText },
      });
      if (stopTypingTimerRef.current) clearTimeout(stopTypingTimerRef.current);
      broadcastRoomUpdate({
        type: "chat_typing",
        payload: {
          identity: myIdentity,
          name: myDisplayName,
          isTyping: false,
          targetIdentity: privateRecipient !== "all" ? privateRecipient : undefined,
        },
      });
      setEditingMessage(null);
      setInputMessage("");
      return;
    }

    const newMsg: RoomChatMessage = {
      id: "msg_" + Date.now() + "_" + Math.random().toString(36).substring(2, 6),
      senderId: myId,
      senderIdentity: myIdentity,
      senderName: myDisplayName,
      senderAvatar: (isRegistered && user?.avatar) || guest?.avatar || "zap",
      senderColor: (isRegistered && user?.color) || guest?.color || "#6366F1",
      text: inputMessage.trim(),
      timestamp: Date.now(),
      isModerator: isCurrentModerator,
      targetIdentity: privateRecipient !== "all" ? privateRecipient : undefined,
      replyTo: replyingToMessage ? {
        id: replyingToMessage.id,
        senderName: replyingToMessage.senderName,
        text: replyingToMessage.text.slice(0, 100),
      } : undefined,
    };

    setChatMessages((prev) => [...prev, newMsg]);
    broadcastRoomUpdate({ type: "chat_message", payload: newMsg });
    if (stopTypingTimerRef.current) clearTimeout(stopTypingTimerRef.current);
    broadcastRoomUpdate({
      type: "chat_typing",
      payload: {
        identity: myIdentity,
        name: myDisplayName,
        isTyping: false,
        targetIdentity: privateRecipient !== "all" ? privateRecipient : undefined,
      },
    });
    setInputMessage("");
    setReplyingToMessage(null);
  };

  // Delete message (available to ALL participants for community safety/moderation)
  const handleDeleteMessage = (msgId: string) => {
    setChatMessages((prev) => prev.filter((m) => m.id !== msgId));
    broadcastRoomUpdate({
      type: "chat_delete",
      payload: { id: msgId },
    });
    if (editingMessage?.id === msgId) {
      setEditingMessage(null);
      setInputMessage("");
    }
    if (replyingToMessage?.id === msgId) {
      setReplyingToMessage(null);
    }
  };

  const lastReactionTimeRef = useRef<number>(0);
  const lastReactionIdRef = useRef<string>("");

  // Send Floating Emoji Reaction - Clean & Smooth with Natural Dispersal
  const handleSendReaction = (
    itemOrId: EmojiReactionItem | string,
    fallbackLabel?: string,
    fallbackColor?: string
  ) => {
    const item: EmojiReactionItem =
      typeof itemOrId === "object"
        ? itemOrId
        : FRIENDS_EMOJI_REACTIONS.find((er) => er.id === itemOrId) || {
          id: itemOrId,
          emoji: "❤️",
          label: fallbackLabel || "Love",
          color: fallbackColor || "#EF4444",
        };

    const now = Date.now();
    // 1. Client-side click throttle: min 280ms between reaction sends (prevents screen freeze & spam flooding)
    if (now - lastReactionTimeRef.current < 280) {
      return;
    }
    lastReactionTimeRef.current = now;
    lastReactionIdRef.current = item.id;

    // Purge reaction positions older than 3000ms
    recentReactionPositionsRef.current = recentReactionPositionsRef.current.filter(
      (p) => now - p.time < 3000
    );

    // 2. Dedicated Right-Hand Stream Corridor (78% to 92%)
    // Emojis stream on the right edge so participant/speaker cards remain 100% clean and visible
    const candidateLanes = [84, 88, 80, 86, 82, 90];
    let chosenX = 84;

    if (recentReactionPositionsRef.current.length === 0) {
      chosenX = Math.round(84 + (Math.random() - 0.5) * 6);
    } else {
      let maxMinDist = -1;
      for (const lane of candidateLanes) {
        const minDist = recentReactionPositionsRef.current.reduce(
          (min, r) => Math.min(min, Math.abs(r.x - lane)),
          100
        );
        if (minDist > maxMinDist) {
          maxMinDist = minDist;
          chosenX = lane;
        }
      }
      chosenX = Math.round(Math.max(78, Math.min(92, chosenX + (Math.random() - 0.5) * 3)));
    }

    recentReactionPositionsRef.current.push({ x: chosenX, time: now });

    // 3. Gentle trajectory sway tailored to the right-side corridor
    type SwayType = "left" | "right" | "center" | "wide-left" | "wide-right" | "wave";
    const sways: SwayType[] = ["center", "left", "right", "wave"];
    const sway = sways[Math.floor(Math.random() * sways.length)];

    // 4. Calm, relaxed floating velocity (5.5s to 6.2s duration)
    const duration = +(5.5 + Math.random() * 0.7).toFixed(2);

    // Resolve accurate sender name for local user
    const resolvedSenderName =
      myDisplayName ||
      user?.displayName ||
      user?.name ||
      guest?.displayName ||
      guest?.name ||
      myIdentity ||
      "Friend";

    const newReaction: VectorReaction = {
      id: "react_" + now + "_" + Math.random().toString(36).slice(2, 6),
      iconName: item.id,
      emoji: item.emoji,
      label: item.label,
      color: item.color,
      senderName: resolvedSenderName,
      senderIdentity: myIdentity,
      x: chosenX,
      sway,
      scale: 1.0,
      duration,
      hideSender: false,
    };

    // 5. Hard concurrency cap: max 10 active reactions on screen to eliminate lag/freeze
    setReactions((prev) => {
      if (prev.some((r) => r.id === newReaction.id)) return prev;
      return [...prev.slice(-9), newReaction];
    });
    broadcastRoomUpdate({ type: "reaction", payload: newReaction });

    setTimeout(() => {
      setReactions((prev) => prev.filter((r) => r.id !== newReaction.id));
    }, (duration + 0.3) * 1000);
  };

  const handleCopyLink = () => {
    navigator.clipboard.writeText(window.location.href);
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2000);
  };

  const handleLeave = async () => {
    if (isLeavingRef.current) return;
    isLeavingRef.current = true;
    hasJoinedSuccessfullyRef.current = false;
    joinedJunctionIdRef.current = null;
    isLiveKitConnectedRef.current = false;
    isRetryingConnectionRef.current = false;
    clearConnectionTimers();

    leaveStartedAtRef.current = Date.now();
    setLeaveElapsedMs(0);
    setIsLeaving(true);
    setExitStep("disconnecting");

    let exitedCleanly = false;

    try {
      // Release AUX cord if this departing user held it
      if (isLocalIdentity(musicStateRef.current.auxHolderIdentity || "")) {
        broadcastRoomUpdate({
          type: "music_aux_release",
          payload: { previousIdentity: myIdentity },
        });
      }

      // 1. Broadcast immediate peer-level departure so UI cards vanish instantly
      broadcastRoomUpdate({
        type: "room_participant_left",
        payload: { identity: myIdentity, id: myId },
      });

      // 2. Immediate hardware mic teardown (stop tracks synchronously so OS mic indicator turns off at once)
      const room = liveKitRoomRef.current;
      try {
        const local = room?.localParticipant;
        if (local) {
          local.setMicrophoneEnabled(false).catch(() => {});
          local.audioTrackPublications?.forEach((pub: any) => {
            try {
              pub.track?.stop();
              pub.audioTrack?.stop();
              local.unpublishTrack(pub.track).catch(() => {});
            } catch {}
          });
        }
      } catch (e) {
        console.warn("LiveKit mic teardown notice:", e);
      }

      if (mediaStream) {
        try {
          mediaStream.getTracks().forEach((t) => t.stop());
        } catch {}
      }

      // 3. Remove all session storage keys & claim/beacon state
      if (typeof window !== "undefined") {
        sessionStorage.removeItem(`junction_mod_muted_${junctionId}`);
        sessionStorage.removeItem(`junction_role_${junctionId}`);
        sessionStorage.removeItem("yapclub_active_junction_id");
      }
      hasSentUnloadBeacon.current = true;
      markLeaveBeaconSent(junctionId, joinNonceRef.current);

      const myTabId = getTabId();
      releaseJunctionSession(junctionId);

      const leavePayloadObj = {
        action: "leave",
        identity: myIdentity,
        participantId: myId,
        userId: user?.id,
        identities: getAllLocalIdentities(),
        tabSessionId: myTabId,
        joinNonce: joinNonceRef.current,
      };
      const leavePayload = JSON.stringify(leavePayloadObj);

      // 4. Disconnect LiveKit WebRTC & remove DB seat in parallel with a bounded timeout
      const disconnectLiveKitPromise = (async () => {
        if (!room) return;
        try {
          await Promise.race([
            (async () => {
              if (room.state !== ConnectionState.Disconnected) {
                const disconnectedPromise = new Promise<void>((resolve) => {
                  liveKitDisconnectResolveRef.current = resolve;
                });
                await room.disconnect(true);
                await Promise.race([
                  disconnectedPromise,
                  new Promise<void>((r) => setTimeout(r, 250)),
                ]);
              } else {
                await room.disconnect(true);
              }
            })(),
            new Promise<void>((r) => setTimeout(r, 2500)),
          ]);
        } catch {}
        finally {
          liveKitDisconnectResolveRef.current = null;
        }
      })();

      const leaveApiPromise = (async (): Promise<boolean> => {
        const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
        const timeoutId = controller ? setTimeout(() => controller.abort(), 3500) : null;
        try {
          const leaveRes = await fetch(`/api/junctions/${junctionId}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: leavePayload,
            keepalive: true,
            signal: controller?.signal,
          });
          return leaveRes.ok;
        } catch {
          return false;
        } finally {
          if (timeoutId) clearTimeout(timeoutId);
        }
      })();

      const [, leaveApiResult] = await Promise.allSettled([
        disconnectLiveKitPromise,
        leaveApiPromise,
      ]);

      const leaveSucceeded = leaveApiResult.status === "fulfilled" && leaveApiResult.value === true;
      if (!leaveSucceeded) {
        sendLeaveBeacon(junctionId, leavePayloadObj);
      }

      setLiveKitToken(null);
      setLiveKitUrl(null);

      // 5. Update cached lobby state in sessionStorage so leaving user disappears from lobby immediately
      if (typeof window !== "undefined") {
        try {
          const cachedStr = sessionStorage.getItem("yapclub_cached_junctions");
          if (cachedStr) {
            const list: Junction[] = JSON.parse(cachedStr);
            const updatedList = list.map((j) => {
              if (j.id === junctionId) {
                const remaining = (j.participants || []).filter(
                  (p) =>
                    (p.identity || "").toLowerCase().trim() !== myIdentity.toLowerCase().trim() &&
                    (p.id || "").toLowerCase().trim() !== (myId || "").toLowerCase().trim()
                );
                return { ...j, participants: remaining, currentCount: remaining.length, moderatorIdentity: remaining.length === 0 ? "" : j.moderatorIdentity };
              }
              return j;
            });
            sessionStorage.setItem("yapclub_cached_junctions", JSON.stringify(updatedList));
            const newTotal = updatedList.reduce((acc, it) => acc + (it.participants?.length || it.currentCount || 0), 0);
            sessionStorage.setItem("yapclub_cached_total_online", String(newTotal));
          }
        } catch { }
      }

      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("yapclub_junction_left", { detail: { junctionId } }));
      }

      setLeaveElapsedMs(Math.max(0, Date.now() - leaveStartedAtRef.current));
      setExitStep("ended");
      exitedCleanly = true;

      // Brief confirmation so user sees accurate "Disconnected" state before unmounting
      await new Promise((r) => setTimeout(r, 140));

      // 6. Navigate / unmount cleanly
      if (onLeave) {
        onLeave();
      } else {
        router.replace("/junctions");
      }
    } finally {
      if (!exitedCleanly) {
        isLeavingRef.current = false;
        setIsLeaving(false);
        setIsLeaveModalOpen(false);
      }
    }
  };

  const handleMinimize = () => {
    if (onMinimize) {
      onMinimize();
    } else {
      router.push("/junctions");
    }
  };

  const handleVolumeChange = (targetUser: JunctionParticipant | string, vol: number) => {
    const clamped = Math.min(100, Math.max(0, Math.round(vol)));
    const keys: string[] = [];
    if (typeof targetUser === "string") {
      keys.push(targetUser, targetUser.toLowerCase());
    } else if (targetUser) {
      if (targetUser.identity) {
        keys.push(targetUser.identity, targetUser.identity.toLowerCase());
      }
      if (targetUser.username) {
        keys.push(targetUser.username, targetUser.username.toLowerCase());
      }
      if (targetUser.id) {
        keys.push(targetUser.id, targetUser.id.toLowerCase());
      }
    }

    setParticipantVolumes((prev) => {
      const next = { ...prev };
      for (const k of keys) {
        next[k] = clamped;
      }
      return next;
    });
  };

  const handleToggleBlockUserInRoom = async (target: JunctionParticipant) => {
    if (!target || isLocalParticipant(target)) return;

    // Use strictly unique identifiers to avoid blocking other users sharing the same display name
    const uniqueId = target.identity || target.id || target.username || "";
    const isGuest = uniqueId.toLowerCase().startsWith("guest_") || (target as any).isGuest;
    const displayName = target.displayName || target.name || uniqueId;
    const targetLabel = isGuest
      ? `${displayName} (${uniqueId})`
      : `@${target.username || uniqueId}${displayName && displayName !== target.username ? ` (${displayName})` : ""}`;

    const isAlreadyBlocked = isBlockedInRoom(target);

    if (isAlreadyBlocked) {
      // Unblock user inside room using strictly unique keys
      const keysToRemove = new Set(
        [
          target.id?.toLowerCase(),
          target.identity?.toLowerCase(),
          target.username?.toLowerCase(),
        ].filter(Boolean) as string[]
      );

      setRoomBlockedIdentities((prev) => prev.filter((k) => !keysToRemove.has(k.toLowerCase())));

      // Restore volume to 100
      handleVolumeChange(target, 100);

      // If registered user with UUID, also unblock in social service in background
      if (user?.id && target.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target.id)) {
        socialService.unblockUser(user.id, target.id).catch(() => { });
      }

      setInRoomPopups((prev) => [
        ...prev.slice(-2),
        {
          id: `unblocked_${Date.now()}`,
          senderName: "System",
          avatar: "shield",
          color: "#10B981",
          text: `Unblocked ${targetLabel} in this room.`,
          isWhisper: false,
          timestamp: Date.now(),
        },
      ]);
    } else {
      // Block user inside room
      const confirmed = window.confirm(
        `Block ${targetLabel} inside this room?\n\nTheir voice, chat messages, and emoji reactions will be muted for you.`
      );
      if (!confirmed) return;

      // ONLY add strictly unique keys: id, identity, and username (NEVER casual display name!)
      const keysToAdd: string[] = [
        target.id,
        target.identity,
        target.username,
      ].filter(Boolean) as string[];

      setRoomBlockedIdentities((prev) => {
        const next = new Set(prev.map((i) => i.toLowerCase()));
        keysToAdd.forEach((k) => next.add(k.toLowerCase()));
        return Array.from(next);
      });

      // Mute volume immediately to 0
      handleVolumeChange(target, 0);

      // Clear any active reactions currently floating from this blocked user
      setReactions((prev) =>
        prev.filter((r) => !isBlockedInRoom(r.senderIdentity, (r as any).senderId))
      );

      // Clear popups from this blocked user
      setInRoomPopups((prev) =>
        prev.filter((p) => !isBlockedInRoom((p as any).senderId, (p as any).targetIdentity))
      );

      // If registered user with UUID, also block in social service in background
      if (user?.id && target.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target.id)) {
        socialService.blockUser(user.id, target.id).catch(() => { });
      }

      setInRoomPopups((prev) => [
        ...prev.slice(-2),
        {
          id: `blocked_${Date.now()}`,
          senderName: "System",
          avatar: "user-x",
          color: "#EF4444",
          text: `Blocked ${targetLabel} inside this room. Their voice, messages, and reactions are muted for you.`,
          isWhisper: false,
          timestamp: Date.now(),
        },
      ]);
    }
  };

  const handleToggleMic = () => {
    if (isMutedByMod) return;
    kickstartBackgroundAudioRef.current?.();
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);

    // Optimistically update local participant in participants array
    setParticipants((prev) =>
      prev.map((p) =>
        isLocalParticipant(p) ? { ...p, isMuted: nextMuted } : p
      )
    );

    // Broadcast mute change immediately across both LiveKit and Supabase Realtime
    broadcastRoomUpdate({
      type: "participant_mute_change",
      payload: { identity: myIdentity, isMuted: nextMuted },
    });

    // Persist to database in background
    fetch(`/api/junctions/${junctionId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "update_participant",
        identity: myIdentity,
        updates: { isMuted: nextMuted },
      }),
    }).catch((err) => console.error("Failed to sync mute state to DB", err));
  };


  // Compute speech & effective participants with useMemo unconditionally (React Rules of Hooks)
  const isLocalSpeaking = activeSpeakers.some((s) => isLocalIdentity(s));
  const isSomeoneSpeaking = activeSpeakers.length > 0;
  const isLocalInParticipants = participants.some((p) => isLocalParticipant(p)) || liveKitRemoteParticipants.some((p) => isLocalParticipant(p));
  const effectiveParticipants: JunctionParticipant[] = useMemo(() => {
    void departedRevision;
    type TaggedParticipant = { data: JunctionParticipant; isAuthoritative: boolean };
    const list: TaggedParticipant[] = [];

    // 1. Add local participant if joined and not yet present in server list
    if (hasJoinedSuccessfullyRef.current && !isLocalInParticipants && !isDeparted({ id: myId, identity: myIdentity, username: (isRegistered && user?.username) || guest?.username || myId })) {
      list.push({
        isAuthoritative: false,
        data: {
          id: myId,
          identity: myIdentity,
          name: myDisplayName,
          displayName: myDisplayName,
          username: (isRegistered && user?.username) || guest?.username || myIdentity,
          avatar: user?.avatar || guest?.avatar || "zap",
          color: user?.color || guest?.color || "#6366F1",
          cardBgColor: user?.cardBgColor || guest?.cardBgColor || "#465B73",
          role: "speaker",
          userRole: myEffectiveRole,
          accountCreatedAt: isRegistered ? user?.createdAt : undefined,
          isGuest: !isRegistered,
          isMuted: isMuted,
          isMutedByMod: isMutedByMod,
          isSpeaking: isLocalSpeaking,
          joinedAt: localJoinedAtRef.current,
          connectionQuality: "excellent",
        },
      });
    }

    // 2. Add database participants (authoritative server joinedAt)
    participants.filter((p) => !isDeparted(p)).forEach((p) => {
      list.push({ isAuthoritative: true, data: p });
    });

    // 3. Add LiveKit real-time remote participants (provisional fallback until DB syncs)
    liveKitRemoteParticipants.filter((p) => !isDeparted(p)).forEach((p) => {
      list.push({ isAuthoritative: false, data: p });
    });

    // 4. Deduplicate and merge by canonical identity with authoritative server joinedAt
    const map = new Map<string, JunctionParticipant>();
    const authoritativeKeys = new Set<string>();
    const authoritativeDataKeys = new Set<string>();
    for (const entry of list) {
      const p = entry.data;
      if (isDeparted(p)) continue;

      const isLocal = isLocalParticipant(p);
      const rawKey = isLocal
        ? "__local_participant__"
        : (p.identity || p.id || "").toLowerCase().trim();
      if (!rawKey) continue;

      // Find existing match by canonical key or cross-checking id/identity
      let matchedKey = map.has(rawKey) ? rawKey : undefined;
      if (!matchedKey && !isLocal) {
        const pIdent = (p.identity || "").toLowerCase().trim();
        const pId = (p.id || "").toLowerCase().trim();
        for (const [k, existing] of Array.from(map.entries())) {
          if (k === "__local_participant__") continue;
          const eIdent = (existing.identity || "").toLowerCase().trim();
          const eId = (existing.id || "").toLowerCase().trim();
          if (
            (pIdent && (pIdent === eIdent || pIdent === eId)) ||
            (pId && (pId === eIdent || pId === eId))
          ) {
            matchedKey = k;
            break;
          }
        }
      }

      const key = matchedKey || rawKey;
      const existing = map.get(key);
      if (entry.isAuthoritative) {
        authoritativeDataKeys.add(key);
      }

      // Authoritative DB/broadcast joinedAt always supersedes provisional LiveKit/local fallback timestamps
      const parsedTime = typeof p.joinedAt === "number" && p.joinedAt > 0 ? p.joinedAt : Number(p.joinedAt);
      const hasValidTime = Boolean(parsedTime && !isNaN(parsedTime) && parsedTime > 0);
      let stableJoinedAt: number;
      if (entry.isAuthoritative && hasValidTime) {
        stableJoinedAt = parsedTime;
        joinedAtMapRef.current.set(key, stableJoinedAt);
        authoritativeKeys.add(key);
      } else if (authoritativeKeys.has(key) && joinedAtMapRef.current.has(key)) {
        stableJoinedAt = joinedAtMapRef.current.get(key)!;
      } else if (joinedAtMapRef.current.has(key)) {
        stableJoinedAt = joinedAtMapRef.current.get(key)!;
      } else {
        stableJoinedAt = hasValidTime
          ? parsedTime
          : (isLocal ? localJoinedAtRef.current : Date.now());
        joinedAtMapRef.current.set(key, stableJoinedAt);
      }

      if (!existing) {
        if (isLocal) {
          map.set(key, {
            ...p,
            id: myId,
            identity: myIdentity,
            name: myDisplayName,
            displayName: myDisplayName,
            avatar: user?.avatar || guest?.avatar || p.avatar || "zap",
            color: user?.color || guest?.color || p.color || "#6366F1",
            cardBgColor: user?.cardBgColor || guest?.cardBgColor || p.cardBgColor || "#465B73",
            userRole: myEffectiveRole,
            accountCreatedAt: isRegistered ? user?.createdAt : undefined,
            isGuest: !isRegistered,
            isMuted: isMuted || isMutedByMod,
            isMutedByMod,
            isSpeaking: isLocalSpeaking,
            joinedAt: stableJoinedAt,
          });
        } else {
          map.set(key, {
            ...p,
            joinedAt: stableJoinedAt,
          });
        }
      } else {
        if (isLocal) {
          map.set(key, {
            ...existing,
            ...p,
            id: myId,
            identity: myIdentity,
            name: myDisplayName,
            displayName: myDisplayName,
            avatar: user?.avatar || guest?.avatar || existing.avatar || p.avatar || "zap",
            color: user?.color || guest?.color || existing.color || p.color || "#6366F1",
            cardBgColor: user?.cardBgColor || guest?.cardBgColor || existing.cardBgColor || p.cardBgColor || "#465B73",
            userRole: myEffectiveRole,
            accountCreatedAt: isRegistered ? user?.createdAt : undefined,
            isGuest: !isRegistered,
            isMuted: isMuted || isMutedByMod,
            isMutedByMod,
            isSpeaking: isLocalSpeaking,
            joinedAt: stableJoinedAt,
          });
        } else {
          // Authoritative DB/moderation state must not be overwritten by provisional LiveKit peer metadata
          const keepExistingModState = authoritativeDataKeys.has(key) && !entry.isAuthoritative;
          const resolvedMutedByMod = keepExistingModState
            ? existing.isMutedByMod
            : (p.isMutedByMod ?? existing.isMutedByMod);
          const resolvedMuted =
            Boolean(resolvedMutedByMod) ||
            (p.isMuted !== undefined ? p.isMuted : existing.isMuted);
          map.set(key, {
            ...existing,
            ...p,
            id: existing.id || p.id,
            identity: existing.identity || p.identity,
            username: existing.username || p.username,
            name: keepExistingModState ? (existing.name || p.name) : (p.name || existing.name),
            displayName: keepExistingModState ? (existing.displayName || p.displayName) : (p.displayName || existing.displayName),
            role: existing.role && existing.role !== "speaker" ? existing.role : (p.role || existing.role),
            isMuted: resolvedMuted,
            isMutedByMod: resolvedMutedByMod,
            isSpeaking: activeSpeakers.some(s => s.toLowerCase() === key || s.toLowerCase() === (p.identity || "").toLowerCase()) || p.isSpeaking || existing.isSpeaking,
            avatar: keepExistingModState ? (existing.avatar || p.avatar) : (p.avatar && p.avatar !== "zap" ? p.avatar : existing.avatar),
            cardBgColor: keepExistingModState ? (existing.cardBgColor || p.cardBgColor) : (p.cardBgColor && p.cardBgColor !== "#465B73" ? p.cardBgColor : existing.cardBgColor),
            userRole: keepExistingModState ? (existing.userRole || p.userRole) : (p.userRole && p.userRole !== "user" ? p.userRole : existing.userRole),
            accountCreatedAt: p.accountCreatedAt ?? existing.accountCreatedAt,
            isGuest: p.isGuest !== undefined ? p.isGuest : existing.isGuest,
            joinedAt: stableJoinedAt,
          });
        }
      }
    }

    const deduped = Array.from(map.values()).filter((p) => !isDeparted(p));

    // Deterministic first-come first-served sequential sort by pinned immutable arrival time
    return deduped.sort((a, b) => {
      const timeA = typeof a.joinedAt === "number" ? a.joinedAt : Number(a.joinedAt) || 0;
      const timeB = typeof b.joinedAt === "number" ? b.joinedAt : Number(b.joinedAt) || 0;
      if (timeA !== timeB) return timeA - timeB;
      const keyA = (a.identity || a.id || "").toLowerCase().trim();
      const keyB = (b.identity || b.id || "").toLowerCase().trim();
      return keyA.localeCompare(keyB);
    });
  }, [
    isLocalInParticipants,
    participants,
    liveKitRemoteParticipants,
    myIdentity,
    myDisplayName,
    myId,
    isRegistered,
    user,
    guest,
    myEffectiveRole,
    isMuted,
    isMutedByMod,
    isLocalSpeaking,
    activeSpeakers,
    isLocalParticipant,
    isDeparted,
    departedRevision,
  ]);

  // Self-healing reconciliation: if a participant is actively connected in LiveKit WebRTC,
  // never let a stale "leave" mark keep them hidden on screen.
  useEffect(() => {
    if (liveKitRemoteParticipants.length === 0 || departedMapRef.current.size === 0) return;
    const now = Date.now();
    let shortestWaitMs: number | null = null;
    const toUnmark: string[] = [];

    for (const lp of liveKitRemoteParticipants) {
      const dep = getDepartureEntry(lp);
      if (!dep || dep.reason !== "leave") continue;
      const elapsed = now - dep.at;
      if (elapsed >= 1500) {
        if (lp.identity) toUnmark.push(lp.identity);
        if (lp.id) toUnmark.push(lp.id);
        if (lp.username) toUnmark.push(lp.username);
        if (lp.name) toUnmark.push(lp.name);
      } else {
        const remaining = 1550 - elapsed;
        shortestWaitMs = shortestWaitMs === null ? remaining : Math.min(shortestWaitMs, remaining);
      }
    }

    if (toUnmark.length > 0) {
      unmarkParticipantDeparted(...toUnmark);
    }

    if (shortestWaitMs !== null) {
      const timer = setTimeout(() => {
        setDepartedRevision((v) => v + 1);
      }, shortestWaitMs);
      return () => clearTimeout(timer);
    }
  }, [liveKitRemoteParticipants, departedRevision, getDepartureEntry, unmarkParticipantDeparted]);

  const speakingParticipant = effectiveParticipants.find((p) => activeSpeakers.some((s) => s.toLowerCase() === (p.identity || p.id || "").toLowerCase())) || effectiveParticipants[0];

  // Only active participants are displayed on the stage.
  // Open / vacant seat slots are removed; the stage dynamically adapts to the exact participant count.
  const seatedParticipants: JunctionParticipant[] = useMemo(() => {
    const maxSeats = junction?.maxParticipants || (isPrivateRoom ? 2 : 10);
    const getPKey = (p: JunctionParticipant) =>
      (p.identity || p.id || "").toLowerCase().trim();

    // 1. Filter out any departed participants & deterministically sort all active participants by pinned arrival time (FCFS)
    const valid = effectiveParticipants.filter((p) => !isDeparted(p));
    const sorted = [...valid].sort((a, b) => {
      const timeA = typeof a.joinedAt === "number" ? a.joinedAt : Number(a.joinedAt) || 0;
      const timeB = typeof b.joinedAt === "number" ? b.joinedAt : Number(b.joinedAt) || 0;
      if (timeA !== timeB) return timeA - timeB;
      return getPKey(a).localeCompare(getPKey(b));
    });

    if (sorted.length <= maxSeats) return sorted;

    // Never silently hide an active local or LiveKit-connected participant on stage
    const liveKitKeys = new Set(
      liveKitRemoteParticipants.flatMap((lp) =>
        [lp.identity, lp.id, lp.username].filter(Boolean).map((s) => s!.toLowerCase().trim())
      )
    );
    return sorted.filter((p, idx) => {
      if (idx < maxSeats || isLocalParticipant(p)) return true;
      const pKeys = [p.identity, p.id, p.username].filter(Boolean).map((s) => s!.toLowerCase().trim());
      return pKeys.some((k) => liveKitKeys.has(k));
    });
  }, [effectiveParticipants, liveKitRemoteParticipants, junction?.maxParticipants, isPrivateRoom, isDeparted, isLocalParticipant]);

  const handleAudioRecovery = useCallback(() => {
    const room = liveKitRoomRef.current;
    if (room && !isDeafened && !room.canPlaybackAudio) {
      room.startAudio().catch(() => {});
    }
  }, [isDeafened]);

  const { kickstartBackgroundAudio } = useBackgroundVoiceKeepAlive({
    enabled: isRoomCallActive && !isWaitingRoom,
    title: junction?.name || "YapClub Voice Room",
    artist: isDeafened
      ? "Speaker Off • YapClub"
      : isMuted || isMutedByMod
      ? "Mic Muted • YapClub"
      : "Mic Live • YapClub",
    isMuted: isMuted || isMutedByMod,
    isDeafened,
    onToggleMute: handleToggleMic,
    onHangup: handleLeave,
    onAudioRecovery: handleAudioRecovery,
  });
  kickstartBackgroundAudioRef.current = kickstartBackgroundAudio;

  // Kicked / Banned / Ended Modal (Rendered strictly AFTER all hooks to adhere to React Rules of Hooks)
  if (kickedNotice) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center p-4 bg-background">
        <div className="p-6 rounded-3xl bg-card max-w-md w-full text-center border border-rose-500/40 shadow-2xl">
          <div className="w-14 h-14 rounded-2xl bg-rose-600/20 text-rose-400 flex items-center justify-center mx-auto mb-3 border border-rose-500/30">
            <Shield size={28} />
          </div>
          <h2 className="text-lg font-bold text-white mb-1">Junction Notice</h2>
          <p className="text-xs text-rose-300 mb-6">{kickedNotice}</p>
          <button
            onClick={() => {
              if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop());
              setKickedNotice(null);
              if (onLeave) onLeave();
              router.push("/junctions");
            }}
            className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs transition-all cursor-pointer shadow-lg"
          >
            Return to Junctions Hub
          </button>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center p-4 bg-background">
        <div className="p-6 rounded-2xl bg-card max-w-md w-full text-center border border-rose-500/30">
          <div className="w-12 h-12 rounded-full bg-rose-600/20 text-rose-400 flex items-center justify-center mx-auto mb-3">
            <AlertCircle size={24} />
          </div>
          <h2 className="text-lg font-bold text-white mb-1">Cannot Join Junction</h2>
          <p className="text-xs text-rose-300 mb-6">{error}</p>
          <button
            onClick={() => router.push("/junctions")}
            className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition-all cursor-pointer"
          >
            Back to Junctions Hub
          </button>
        </div>
      </div>
    );
  }

  // Account Suspension Check
  if (user?.isBanned) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center p-4 bg-background">
        <div className="p-8 rounded-3xl bg-[#12131A] max-w-md w-full text-center border border-rose-500/30 shadow-2xl backdrop-blur-xl">
          <div className="w-16 h-16 rounded-2xl bg-rose-500/10 text-rose-400 flex items-center justify-center mx-auto mb-4 border border-rose-500/20">
            <Ban size={30} />
          </div>
          <h2 className="text-xl font-bold text-white mb-2">Account Suspended</h2>
          <p className="text-xs text-rose-300 mb-3">
            Your account (@{user.name}) has been suspended by YapClub moderation.
          </p>
          {user.bannedReason && (
            <p className="text-xs text-slate-400 bg-black/40 border border-white/5 rounded-xl p-3 mb-6">
              Reason: &quot;{user.bannedReason}&quot;
            </p>
          )}
          <button
            onClick={() => router.push("/junctions")}
            className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition-all cursor-pointer"
          >
            Back to Junctions Hub
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Persistent LiveKit Audio Pipeline - ALWAYS MOUNTED, NEVER UNMOUNTS */}
      {liveKitToken && liveKitUrl && (
        <LiveKitRoom
          token={liveKitToken}
          serverUrl={liveKitUrl}
          connect={!isLeaving}
          audio={!isMuted && !isMutedByMod && !isDeafened}
          video={false}
          options={LIVEKIT_ROOM_OPTIONS}
          connectOptions={LIVEKIT_CONNECT_OPTIONS}
          onDisconnected={handleLiveKitDisconnected}
          onError={(err) => {
            if (!isLiveKitConnectedRef.current && !isLeavingRef.current && !isRealUnmount.current) {
              handleLiveKitConnectionFailure(err?.message || "Voice connection error. Retrying...");
            }
          }}
          style={{ display: "none" }}
        >
          <RoomLifecycleListener
            onRoomInstance={(r) => {
              liveKitRoomRef.current = r;
            }}
            onSignalConnected={handleLiveKitSignalConnected}
            onConnected={handleLiveKitConnected}
            onDisconnected={handleLiveKitDisconnected}
          />
          <RoomConnectionOverlay />
          <LiveKitBackgroundAudioGuard
            shouldMicBeEnabled={!(isMuted || isMutedByMod || isDeafened)}
            isDeafened={isDeafened}
            onReconnected={pollJunction}
            onAudioPlaybackBlockedChange={setIsAudioPlaybackBlocked}
          />
          <LiveKitDataSync
            junctionId={junctionId}
            localParticipantData={myParticipant}
            onMessage={onRoomMessage}
            publishRef={liveKitPublishRef}
            onSpeakingChange={handleActiveSpeakersChange}
            onParticipantSync={pollJunction}
            onRemoteParticipantsChange={setLiveKitRemoteParticipants}
            onParticipantLeave={handleParticipantLeave}
            onParticipantJoin={handleParticipantJoin}
          />
          <RemoteAudioPipeline
            participantVolumes={participantVolumes}
            isDeafened={isDeafened}
            roomBlockedSet={roomBlockedSet}
          />
        </LiveKitRoom>
      )}

      {isAudioPlaybackBlocked && !isDeafened && !isMinimized && isRoomCallActive && !isWaitingRoom && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-[150] pointer-events-auto">
          <button
            type="button"
            onClick={() => {
              kickstartBackgroundAudio();
              const room = liveKitRoomRef.current;
              if (room) {
                room.startAudio().then(() => setIsAudioPlaybackBlocked(false)).catch(() => {});
              }
            }}
            className="flex items-center gap-2 px-4 py-2 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-xl border border-indigo-400/40 animate-bounce cursor-pointer"
          >
            <Volume2 size={14} />
            <span>Tap to enable room &amp; background audio</span>
          </button>
        </div>
      )}

      {/* Accurate Real-Time Connecting Screen (Mobile & Desktop) */}
      {isConnectingOverlayOpen && (
        <div className="fixed inset-0 h-[100dvh] z-[200] bg-[#0A0B10]/95 backdrop-blur-2xl flex flex-col items-center justify-center p-4 select-none animate-in fade-in duration-200">
          <div className="relative max-w-xs w-full bg-[#12131D]/90 border border-white/10 rounded-3xl p-6 sm:p-7 shadow-2xl text-center flex flex-col items-center">

            {/* Top ambient glow */}
            <div className={`absolute -top-10 inset-x-0 mx-auto w-28 h-28 rounded-full blur-3xl pointer-events-none transition-colors duration-500 ${
              connectionStep === "connected"
                ? "bg-emerald-500/25"
                : connectionStep === "error"
                ? "bg-rose-500/25"
                : "bg-indigo-600/20"
            }`} />

            {/* Icon */}
            <div className={`w-14 h-14 rounded-2xl flex items-center justify-center border mb-4 transition-all duration-300 ${
              connectionStep === "connected"
                ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-400 shadow-[0_0_25px_rgba(16,185,129,0.3)]"
                : connectionStep === "error"
                ? "bg-rose-500/15 border-rose-500/40 text-rose-400 shadow-[0_0_25px_rgba(244,63,94,0.25)]"
                : "bg-indigo-600/15 border-indigo-500/30 text-indigo-400 shadow-[0_0_20px_rgba(99,102,241,0.25)]"
            }`}>
              {connectionStep === "connected" ? (
                <Check size={28} className="text-emerald-400 animate-in zoom-in-75 duration-200" strokeWidth={3} />
              ) : connectionStep === "error" ? (
                <AlertCircle size={26} className="text-rose-400" />
              ) : (
                <Radio size={26} className="text-indigo-400 animate-pulse" />
              )}
            </div>

            {/* Connecting Title */}
            <h3 className="text-lg font-bold text-white tracking-tight mb-1">
              {connectionStep === "connected"
                ? "Connected"
                : connectionStep === "error"
                ? "Connection Failed"
                : "Connecting..."}
            </h3>

            <p className="text-xs text-slate-400 font-normal mb-5 truncate max-w-full px-2">
              {junction?.name || "Voice Junction"}
            </p>

            {connectionStep === "error" ? (
              <div className="w-full flex flex-col gap-2.5">
                <p className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-xl px-3 py-2.5 leading-relaxed">
                  {connectionError || "Could not connect to voice server."}
                </p>
                <button
                  type="button"
                  onClick={handleManualRetryConnection}
                  className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition-all cursor-pointer flex items-center justify-center gap-1.5 shadow-lg"
                >
                  <RotateCw size={14} />
                  <span>Retry Connection</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    clearConnectionTimers();
                    if (onLeave) {
                      onLeave();
                    } else {
                      router.replace("/junctions");
                    }
                  }}
                  className="w-full py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white font-medium text-xs transition-colors cursor-pointer"
                >
                  Back to Lobby
                </button>
              </div>
            ) : (
              <>
                {/* Accurate Progress Bar */}
                <div className="w-full bg-white/10 rounded-full h-2 p-0.5 overflow-hidden mb-3.5">
                  <div
                    className={`h-full rounded-full transition-all duration-200 ease-out ${connectionStep === "connected"
                      ? "bg-gradient-to-r from-emerald-500 to-teal-400 shadow-[0_0_12px_rgba(16,185,129,0.6)]"
                      : "bg-gradient-to-r from-indigo-500 to-purple-500 shadow-[0_0_12px_rgba(99,102,241,0.5)]"
                      }`}
                    style={{ width: `${connectionProgress}%` }}
                  />
                </div>

                {/* Real Stage & Live Elapsed Time */}
                <div className="flex items-center justify-between w-full text-[11px] font-mono px-1 gap-2">
                  <span className="flex items-center gap-1.5 text-slate-400 truncate">
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${connectionStep === "connected" ? "bg-emerald-400" : "bg-indigo-400 animate-ping"
                      }`} />
                    <span className="truncate">
                      {connectionStep === "connected"
                        ? "Voice Ready"
                        : connectionStep === "handshaking"
                        ? "Securing audio..."
                        : connectionStep === "allocating"
                        ? "Reserving seat..."
                        : "Verifying session..."}
                    </span>
                  </span>
                  <span className={`shrink-0 ${connectionStep === "connected" ? "text-emerald-400 font-bold" : "text-slate-300"}`}>
                    {(connectionElapsedMs / 1000).toFixed(1)}s • {connectionProgress}%
                  </span>
                </div>
              </>
            )}

          </div>
        </div>
      )}

      {/* Clean Exit Disconnection Screen (Mobile & Desktop) */}
      {isLeaving && (
        <div className="fixed inset-0 h-[100dvh] z-[200] bg-[#0A0B10]/95 backdrop-blur-2xl flex flex-col items-center justify-center p-4 select-none animate-in fade-in duration-150">
          <div className="relative max-w-xs w-full bg-[#12131D]/90 border border-white/10 rounded-3xl p-6 sm:p-7 shadow-2xl text-center flex flex-col items-center">

            <div className={`w-14 h-14 rounded-2xl flex items-center justify-center border mb-4 transition-all duration-200 ${exitStep === "ended"
              ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-400 shadow-[0_0_25px_rgba(16,185,129,0.25)] animate-in zoom-in-75 duration-200"
              : "bg-rose-500/15 border border-rose-500/30 text-rose-400 shadow-[0_0_25px_rgba(244,63,94,0.25)]"
              }`}>
              {exitStep === "ended" ? (
                <Check size={28} className="text-emerald-400" strokeWidth={3} />
              ) : (
                <PhoneOff size={26} className="animate-pulse" />
              )}
            </div>

            <h3 className="text-lg font-bold text-white tracking-tight mb-1">
              {exitStep === "ended" ? "Disconnected" : "Leaving Junction..."}
            </h3>

            <p className="text-xs text-slate-400 font-light mb-5">
              {exitStep === "ended"
                ? "Microphone released & room seat freed safely"
                : "Closing encrypted audio channels & freeing seat"}
            </p>

            <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full border text-[11px] font-mono ${exitStep === "ended"
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
              : "bg-white/5 border-white/10 text-slate-300"
              }`}>
              <span className={`w-1.5 h-1.5 rounded-full ${exitStep === "ended" ? "bg-emerald-400" : "bg-rose-400 animate-ping"
                }`} />
              <span>
                {exitStep === "ended"
                  ? `Safely Ended (${(leaveElapsedMs / 1000).toFixed(1)}s)`
                  : `Disconnecting... ${(leaveElapsedMs / 1000).toFixed(1)}s`}
              </span>
            </div>

          </div>
        </div>
      )}

      {isMinimized && (
        /* Floating Picture-in-Picture Mini-Player Capsule (Draggable & Circled Fluid) */
        <div
          ref={minimizedPillRef}
          onPointerDown={handlePillPointerDown}
          onPointerMove={handlePillPointerMove}
          onPointerUp={handlePillPointerUp}
          onPointerCancel={handlePillPointerUp}
          onClick={handlePillClick}
          style={
            minimizedPillPos
              ? { left: `${minimizedPillPos.x}px`, top: `${minimizedPillPos.y}px`, transform: "none" }
              : { bottom: "24px", left: "50%", transform: "translateX(-50%)" }
          }
          className={`fixed z-[120] pointer-events-auto touch-none select-none transition-transform duration-100 animate-in fade-in zoom-in-95 duration-200 ${isDraggingPill ? "cursor-grabbing scale-[1.04]" : "cursor-grab hover:scale-[1.01]"
            }`}
          title="Drag to reposition, tap to expand"
        >
          <div
            className={`flex items-center gap-2 sm:gap-2.5 py-1.5 pl-2 pr-2.5 rounded-full bg-[#0B0C15]/95 hover:bg-[#101220]/95 backdrop-blur-2xl border border-white/15 hover:border-indigo-500/40 shadow-[0_12px_40px_rgba(0,0,0,0.85)] transition-shadow duration-200 ${isDraggingPill ? "shadow-[0_16px_50px_rgba(99,102,241,0.35)] ring-2 ring-indigo-500/60" : ""
              }`}
          >
            {/* Drag Grip Handle */}
            <div className="pl-0.5 text-slate-500 hover:text-slate-300 transition-colors shrink-0">
              <GripVertical size={13} />
            </div>

            {/* Speaker Avatar + Live Ripple */}
            <div className="relative shrink-0">
              <div
                className={`w-9 h-9 rounded-full flex items-center justify-center overflow-hidden transition-all duration-300 ${isSomeoneSpeaking
                  ? "ring-2 ring-emerald-400 shadow-[0_0_15px_rgba(52,211,153,0.6)] animate-pulse"
                  : "ring-1 ring-white/15"
                  }`}
                style={{ backgroundColor: speakingParticipant?.color || "#6366F1" }}
              >
                <UserAvatar
                  avatar={speakingParticipant?.avatar}
                  color={speakingParticipant?.color}
                  size="sm"
                  isSpeaking={isSomeoneSpeaking}
                />
              </div>

              {/* Live Badge or Mic Status */}
              {isMuted ? (
                <div className="absolute -bottom-0.5 -right-0.5 p-0.5 rounded-full bg-rose-600 text-white border border-black shadow-xs">
                  <MicOff size={7} />
                </div>
              ) : (
                <div className="absolute -top-0.5 -right-0.5 px-1 py-[1px] bg-emerald-500 text-[7px] font-black tracking-wider text-slate-950 rounded-full border border-black shadow-xs flex items-center gap-0.5">
                  <span className="w-1 h-1 rounded-full bg-slate-950 animate-ping" />
                  <span>LIVE</span>
                </div>
              )}
            </div>

            {/* Room & Occupant / Speaking Status */}
            <div className="min-w-0 flex flex-col justify-center pr-1">
              <span className="font-bold text-xs text-white truncate max-w-[95px] sm:max-w-[130px] leading-tight group-hover:text-indigo-300 transition-colors">
                {junction?.name || "Voice Room"}
              </span>

              <div className="flex items-center gap-1 text-[10px] leading-none mt-0.5">
                {isSomeoneSpeaking ? (
                  <div className="flex items-center gap-1 text-emerald-400 font-medium">
                    <div className="flex items-center gap-0.5 h-2">
                      <span className="w-0.5 h-2 bg-emerald-400 rounded-full soundwave-bar-1" />
                      <span className="w-0.5 h-2 bg-emerald-400 rounded-full soundwave-bar-2" />
                      <span className="w-0.5 h-2 bg-emerald-400 rounded-full soundwave-bar-3" />
                    </div>
                    <span className="truncate max-w-[70px] sm:max-w-[90px]">
                      {isLocalSpeaking ? "You" : speakingParticipant?.name || "Talking"}
                    </span>
                  </div>
                ) : (
                  <span className="text-slate-400 flex items-center gap-1 font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    <span>{effectiveParticipants.length}/{junction?.maxParticipants || 10}</span>
                  </span>
                )}
              </div>
            </div>

            {/* Micro Divider */}
            <div className="h-5 w-px bg-white/10 shrink-0" />

            {/* Circular Action Buttons */}
            <div className="flex items-center gap-1 shrink-0">
              {/* Mic Toggle Button */}
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  handleToggleMic();
                }}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition-all active:scale-90 cursor-pointer ${isMuted || isMutedByMod
                  ? "bg-rose-500/25 text-rose-300 border border-rose-500/40 hover:bg-rose-500/35 ring-1 ring-rose-500/20"
                  : "bg-white/10 text-emerald-300 border border-white/10 hover:bg-white/15"
                  }`}
                title={isMuted ? "Unmute Microphone" : "Mute Microphone"}
              >
                {isMuted || isMutedByMod ? <MicOff size={13} /> : <Mic size={13} />}
              </button>

              {/* Deafen Toggle Button */}
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setIsDeafened(!isDeafened);
                }}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition-all active:scale-90 cursor-pointer ${isDeafened
                  ? "bg-amber-500/25 text-amber-300 border border-amber-500/40 hover:bg-amber-500/35"
                  : "bg-white/5 text-slate-400 hover:text-white hover:bg-white/10 border border-white/5"
                  }`}
                title={isDeafened ? "Undeafen Audio" : "Deafen Audio"}
              >
                {isDeafened ? <VolumeX size={13} /> : <Volume2 size={13} />}
              </button>

              {/* Minimized Music Button & Playing Indicator */}
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenMusicModal();
                }}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition-all active:scale-90 cursor-pointer relative ${musicState.isActive
                  ? "bg-indigo-600 text-white shadow-[0_0_12px_rgba(99,102,241,0.6)] ring-1 ring-indigo-400/70"
                  : "bg-white/5 text-slate-400 hover:text-white hover:bg-white/10 border border-white/5"
                  }`}
                title={
                  musicState.isActive
                    ? `Music: ${musicState.currentTrack?.title || "Playing"}`
                    : "Music Player"
                }
              >
                {musicState.isPlaying ? (
                  <Disc3 size={14} className="animate-spin [animation-duration:3s] text-emerald-300" />
                ) : (
                  <Headphones size={13} className={musicState.isActive ? "text-indigo-300" : "text-slate-400"} />
                )}
                {musicState.isActive && (
                  <span className="absolute -top-0.5 -right-0.5 w-2 h-2 bg-emerald-400 rounded-full ring-1 ring-[#0B0C15] animate-pulse" />
                )}
              </button>

              {/* Room Chat Button with Live Unread Badge */}
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setMinimizedUnreadCount(0);
                  setRightPanelTab("chat");
                  setIsChatOpen(true);
                  setInRoomPopups([]);
                  onMaximize?.();
                }}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition-all active:scale-90 cursor-pointer relative ${minimizedUnreadCount > 0
                  ? "bg-indigo-600 text-white shadow-[0_0_18px_rgba(99,102,241,0.65)] ring-2 ring-indigo-400/80"
                  : "bg-indigo-600 hover:bg-indigo-500 text-white shadow-md shadow-indigo-600/30"
                  }`}
                title={
                  minimizedUnreadCount > 0
                    ? `${minimizedUnreadCount} new message${minimizedUnreadCount > 1 ? "s" : ""} - Open Room Chat`
                    : "Open Room Chat"
                }
                aria-label="Open Room Chat"
              >
                <MessageSquare size={13} className={minimizedUnreadCount > 0 ? "animate-pulse" : ""} />
                {minimizedUnreadCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[9px] font-black border-2 border-[#0B0C15] shadow-lg flex items-center justify-center animate-in zoom-in-75 duration-150">
                    {minimizedUnreadCount > 9 ? "9+" : minimizedUnreadCount}
                  </span>
                )}
              </button>

              {/* Leave Room Button */}
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setIsLeaveModalOpen(true);
                }}
                className="w-8 h-8 rounded-full bg-white/5 hover:bg-rose-600/20 text-slate-400 hover:text-rose-400 border border-white/5 hover:border-rose-500/30 transition-all active:scale-90 cursor-pointer flex items-center justify-center"
                title="Leave Room"
              >
                <PhoneOff size={13} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Full Room Layout — permanently mounted in DOM so Music Player & WebRTC connections never get destroyed */}
      <div className={isMinimized ? "hidden" : "relative h-[calc(100vh-3.5rem)] sm:h-[calc(100vh-4rem)] flex flex-col lg:flex-row overflow-hidden bg-background"}>

        {/* Mod Mute Alert Banner - Floating Centered Toast Notification */}
        {isMutedByMod && (
          <div className="fixed top-16 sm:top-20 inset-x-4 max-w-md mx-auto bg-rose-950/95 border border-rose-500/50 text-rose-200 px-4 py-2.5 rounded-2xl text-center text-xs font-semibold flex items-center justify-center gap-2 shadow-2xl backdrop-blur-xl z-50 animate-fadeIn pointer-events-auto">
            <AlertCircle size={16} className="text-rose-400 shrink-0" />
            <span>You have been force-muted by YapClub Moderation.</span>
          </div>
        )}

        {/* 5-Minute Expiration Warning Toast with 1-Click Extend */}
        {isPrivateRoom && !isWaitingRoom && isExpirationWarningOpen && timeLeftMs !== null && timeLeftMs > 0 && timeLeftMs <= 5 * 60 * 1000 && (
          <div className="fixed top-16 sm:top-20 inset-x-3 sm:inset-x-auto sm:right-6 max-w-md mx-auto sm:mx-0 bg-[#1B1308]/95 border border-amber-500/50 text-amber-100 px-3.5 py-2.5 rounded-2xl text-xs font-semibold flex items-center justify-between gap-2.5 shadow-2xl backdrop-blur-2xl z-[125] animate-fadeIn pointer-events-auto">
            <div className="flex items-center gap-2 min-w-0">
              <Clock size={15} className="text-amber-400 shrink-0 animate-pulse" />
              <div className="min-w-0">
                <div className="truncate font-bold text-amber-200">
                  Closing in {formatTimerMinutes(Math.ceil(timeLeftMs / 1000))}
                </div>
                <div className="text-[10px] text-amber-300/80 font-normal truncate">
                  {isHost || isSuperAdmin
                    ? "Extend room time to keep the conversation going"
                    : "Room will close automatically when timer hits zero"}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {(isHost || isSuperAdmin) && (
                <>
                  <button
                    type="button"
                    disabled={isExtendingDuration}
                    onClick={() => handleExtendDuration(30)}
                    className="px-2.5 py-1 rounded-lg bg-amber-500/25 hover:bg-amber-500/40 border border-amber-400/50 text-amber-200 text-[11px] font-bold transition-all active:scale-95 cursor-pointer disabled:opacity-50"
                    title="Extend room by 30 minutes"
                  >
                    {isExtendingDuration ? "..." : "+30m"}
                  </button>
                  <button
                    type="button"
                    disabled={isExtendingDuration}
                    onClick={() => handleExtendDuration(60)}
                    className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-bold transition-all active:scale-95 cursor-pointer disabled:opacity-50"
                    title="Extend room by 1 hour"
                  >
                    {isExtendingDuration ? "..." : "+1h"}
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setIsExpirationWarningOpen(false)}
                className="text-amber-400/70 hover:text-amber-200 p-1 rounded-lg hover:bg-amber-800/40 shrink-0 transition-colors cursor-pointer"
                title="Dismiss warning"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        {/* Toast notice for Mod claim / info */}
        {modNoticeToast && (
          <div
            onClick={() => setModNoticeToast(null)}
            className="fixed top-3.5 sm:top-5 inset-x-3 sm:inset-x-auto sm:right-6 max-w-sm mx-auto sm:mx-0 bg-[#161208]/95 border border-amber-500/50 text-amber-200 px-3.5 py-2 rounded-2xl text-xs font-semibold flex items-center justify-between gap-2.5 shadow-2xl backdrop-blur-2xl z-[120] animate-fadeIn pointer-events-auto cursor-pointer group hover:bg-amber-950/90 transition-all"
            title="Click to dismiss"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles size={15} className="text-amber-400 shrink-0 animate-pulse" />
              <span className="truncate">{modNoticeToast}</span>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setModNoticeToast(null);
              }}
              className="text-amber-400/70 hover:text-amber-200 p-1 rounded-lg hover:bg-amber-800/40 shrink-0 transition-colors"
              title="Dismiss"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Floating Emoji Reactions Overlay - Clean & Smooth */}
        <FloatingReactionOverlay reactions={reactions} />

        {/* Main Left Content Area */}
        <div className={`flex-1 flex flex-col pb-20 lg:pb-0 overflow-y-auto overflow-x-hidden transition-all duration-300`}>
          {/* Top Room Header - Lightweight & Fluid */}
          <div className="w-full max-w-7xl mx-auto px-3.5 sm:px-6 pt-2.5 sm:pt-3 pb-2 sm:pb-3 relative">
            {/* Dynamic Room Capacity Dropdown / Modal (Shared between Desktop & Mobile) */}
            {isCapacityMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-40 bg-black/60 sm:bg-black/30 backdrop-blur-sm"
                  onClick={() => setIsCapacityMenuOpen(false)}
                />
                <div className="fixed sm:absolute top-20 sm:top-14 left-4 right-4 sm:left-6 sm:right-auto max-w-xs w-full mx-auto sm:mx-0 p-3.5 rounded-2xl bg-[#12131F]/98 border border-white/20 shadow-2xl z-50 animate-fadeIn backdrop-blur-2xl">
                  <div className="flex items-center justify-between mb-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                      <Users size={13} className="text-indigo-400" />
                      <span>Dynamic Room Capacity</span>
                    </div>
                    <span className="text-[10px] text-slate-400 font-mono">
                      {participants.length} seated
                    </span>
                  </div>

                  <p className="text-[10px] text-slate-400 font-light mb-3">
                    Dynamically expand or shrink seat capacity for this private room.
                  </p>

                  <div className="flex items-center justify-between p-2 rounded-xl bg-white/5 border border-white/10 mb-3">
                    <button
                      type="button"
                      disabled={isUpdatingCapacity || (junction?.maxParticipants || 2) <= 2 || (junction?.maxParticipants || 2) <= participants.length}
                      onClick={() => handleUpdateCapacity(Math.max(2, (junction?.maxParticipants || 2) - 2))}
                      className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-30 disabled:cursor-not-allowed text-white font-bold flex items-center justify-center transition-all cursor-pointer text-sm"
                      title="Decrease by 2 seats"
                    >
                      -
                    </button>

                    <div className="text-center">
                      <div className="text-sm font-black text-white">
                        {junction?.maxParticipants || 2} Seats
                      </div>
                      <div className="text-[9px] text-indigo-300 font-medium">
                        {isUpdatingCapacity ? "Updating..." : "Active Room Limit"}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isUpdatingCapacity || (junction?.maxParticipants || 2) >= 12}
                      onClick={() => handleUpdateCapacity(Math.min(12, (junction?.maxParticipants || 2) + 2))}
                      className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-30 disabled:cursor-not-allowed text-white font-bold flex items-center justify-center transition-all cursor-pointer text-sm"
                      title="Increase by 2 seats"
                    >
                      +
                    </button>
                  </div>

                  <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1.5">
                    Quick Seat Presets
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[2, 4, 6, 8, 10, 12].map((size) => {
                      const isActive = (junction?.maxParticipants || 2) === size;
                      const isBelowOccupied = size < participants.length;
                      return (
                        <button
                          key={size}
                          type="button"
                          disabled={isUpdatingCapacity || isBelowOccupied}
                          onClick={() => {
                            if (size !== (junction?.maxParticipants || 2)) {
                              handleUpdateCapacity(size);
                            }
                          }}
                          className={`py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex flex-col items-center justify-center ${isActive
                            ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/30 ring-1 ring-white/30"
                            : isBelowOccupied
                              ? "bg-white/5 text-slate-600 border border-white/5 cursor-not-allowed opacity-40"
                              : "bg-white/5 hover:bg-white/15 text-slate-300 border border-white/10"
                            }`}
                          title={isBelowOccupied ? `Cannot set below ${participants.length} current participants` : `${size} seats`}
                        >
                          <span>{size}</span>
                          <span className="text-[8px] opacity-75 font-normal">seats</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Room Lock Quick Row */}
                  <div className="mt-3 pt-2.5 border-t border-white/10 flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      {junction?.isLocked ? (
                        <Lock size={12} className="text-amber-400 shrink-0" />
                      ) : (
                        <Unlock size={12} className="text-slate-400 shrink-0" />
                      )}
                      <div className="flex flex-col">
                        <span className="text-[11px] font-bold text-white leading-tight">
                          {junction?.isLocked ? "Room Locked" : "Room Open"}
                        </span>
                        <span className="text-[9px] text-slate-400 leading-tight">
                          {junction?.isLocked ? "New users blocked" : "Open to invitees"}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleToggleLock}
                      disabled={isTogglingLock}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${junction?.isLocked
                        ? "bg-amber-500 text-black shadow-sm hover:bg-amber-400"
                        : "bg-white/10 text-slate-300 hover:bg-white/20 border border-white/10"
                        }`}
                    >
                      {isTogglingLock ? "..." : (junction?.isLocked ? "Unlock" : "Lock")}
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* Shared Extend Duration Dropdown / Modal (Desktop & Mobile) */}
            {isExtendMenuOpen && isPrivateRoom && (isHost || isSuperAdmin) && junction?.expiresAt && (
              <>
                <div
                  className="fixed inset-0 z-40 bg-black/60 sm:bg-black/30 backdrop-blur-sm"
                  onClick={() => setIsExtendMenuOpen(false)}
                />
                <div className="fixed sm:absolute top-20 sm:top-14 left-4 right-4 sm:left-auto sm:right-6 max-w-xs w-full mx-auto sm:mx-0 p-3.5 rounded-2xl bg-[#12131F]/98 border border-white/20 shadow-2xl z-50 animate-fadeIn backdrop-blur-2xl">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-bold text-white flex items-center gap-1.5">
                      <Clock size={13} className="text-indigo-400" />
                      <span>Extend Room Duration</span>
                    </span>
                    <span className="text-[10px] text-slate-400 font-mono">
                      {new Date(junction.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-400 mb-3">
                    Add extra time so active conversations stay live.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={isExtendingDuration}
                      onClick={() => handleExtendDuration(30)}
                      className="py-2 px-3 rounded-xl bg-white/10 hover:bg-indigo-600/30 border border-white/10 hover:border-indigo-400/40 text-white text-xs font-bold transition-all cursor-pointer disabled:opacity-50"
                    >
                      {isExtendingDuration ? "..." : "Extend +30m"}
                    </button>
                    <button
                      type="button"
                      disabled={isExtendingDuration}
                      onClick={() => handleExtendDuration(60)}
                      className="py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-all cursor-pointer disabled:opacity-50"
                    >
                      {isExtendingDuration ? "..." : "Extend +1h"}
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* DESKTOP HEADER (sm:flex hidden) */}
            <div className="hidden sm:flex items-center justify-between gap-4">
              {/* Left: Title / Occupant Count / Role in one compact, clean row */}
              <div className="min-w-0 flex items-center gap-3">
                <div className="min-w-0 flex flex-col justify-center">
                  <div className="min-w-0 flex items-center gap-2 flex-wrap">
                    <h1 className="text-sm sm:text-base font-bold text-white tracking-tight truncate drop-shadow-sm leading-tight">
                      {junction?.name || "Junction Room"}
                    </h1>

                    {/* Participant Count / Capacity Pill */}
                    {isPrivateRoom && (isHost || isSuperAdmin) ? (
                      <button
                        type="button"
                        onClick={() => setIsCapacityMenuOpen(!isCapacityMenuOpen)}
                        className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/40 text-xs font-bold transition-all shadow-sm cursor-pointer active:scale-95 shrink-0"
                        title="Dynamic Room Capacity"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                        <span>{effectiveParticipants.length}/{junction?.maxParticipants || 2} Seats</span>
                        <ChevronDown size={11} className={`transition-transform duration-200 ${isCapacityMenuOpen ? "rotate-180" : ""}`} />
                      </button>
                    ) : (
                      <div className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-xs font-semibold text-slate-300 shrink-0">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                        <span>{effectiveParticipants.length}/{junction?.maxParticipants || (isPrivateRoom ? 2 : 10)} Seats</span>
                      </div>
                    )}

                    {/* User's Role Badge */}
                    {myPlatformRole !== "user" && (
                      <RoleBadge role={myPlatformRole} size="xs" />
                    )}
                  </div>

                  {/* Room Description as clean subtitle */}
                  {junction?.description && (
                    <p className="text-[11px] text-slate-400 font-normal truncate max-w-xs sm:max-w-md mt-0.5 leading-tight">
                      {junction.description}
                    </p>
                  )}
                </div>
              </div>

              {/* Right: Clean, Spacious Controls */}
              <div className="flex items-center justify-end gap-1.5 shrink-0">
                {/* Waiting Knocks Indicator for Host */}
                {!isWaitingRoom && isHost && activeKnocksForHost.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleAdmitKnock(activeKnocksForHost[0].identity)}
                    className="h-8 sm:h-9 px-2.5 rounded-full flex items-center gap-1.5 bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-[11px] font-bold cursor-pointer transition-all shrink-0 animate-pulse"
                    title={`Click to admit @${activeKnocksForHost[0].name}`}
                  >
                    <Bell size={12} className="text-emerald-400" />
                    <span>Waiting ({activeKnocksForHost.length})</span>
                  </button>
                )}

                {/* Lock / Unlock Room Control - Host Feature & Super Admin Clearance */}
                {isPrivateRoom && (isHost || isSuperAdmin) && (
                  <button
                    type="button"
                    onClick={handleToggleLock}
                    disabled={isTogglingLock}
                    className={`h-8 sm:h-9 px-2.5 sm:px-3 rounded-full flex items-center gap-1.5 border transition-all cursor-pointer shadow-sm active:scale-95 shrink-0 ${junction?.isLocked
                      ? "bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border-amber-400/50 shadow-amber-500/10"
                      : "bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border-white/10"
                      }`}
                    title={junction?.isLocked ? "Room is Locked (Click to Unlock)" : "Room is Open (Click to Lock Room)"}
                  >
                    {junction?.isLocked ? (
                      <>
                        <Lock size={13} className="text-amber-400" />
                        <span className="text-[11px] font-bold">Locked</span>
                      </>
                    ) : (
                      <>
                        <Unlock size={13} className="text-slate-400" />
                        <span className="text-[11px] font-semibold text-slate-300">Lock Room</span>
                      </>
                    )}
                  </button>
                )}

                {/* Room Locked indicator for fellow users in private room */}
                {isPrivateRoom && !isHost && !isSuperAdmin && junction?.isLocked && (
                  <div
                    className="h-8 sm:h-9 px-2.5 sm:px-3 rounded-full flex items-center gap-1.5 bg-amber-500/15 border border-amber-400/30 text-amber-300 text-[11px] font-semibold shrink-0"
                    title="This private room is locked by the host"
                  >
                    <Lock size={12} className="text-amber-400" />
                    <span>Locked</span>
                  </div>
                )}

                {/* Duration / Expiration Countdown Pill (Private Rooms Only) */}
                {isPrivateRoom && junction && (
                  <div className="relative shrink-0 flex items-center gap-1">
                    {isHost || isSuperAdmin ? (
                      junction.expiresAt ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setIsExtendMenuOpen((prev) => !prev)}
                            className={`h-8 sm:h-9 px-2.5 sm:px-3 rounded-full flex items-center gap-1.5 border text-xs font-medium shrink-0 transition-all cursor-pointer active:scale-95 ${timeLeftMs !== null && timeLeftMs < 10 * 60 * 1000
                              ? "bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/40 text-amber-300 animate-pulse"
                              : "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-slate-200"
                              }`}
                            title={`Room closes at ${new Date(junction.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} — Click to extend`}
                          >
                            <Clock
                              size={12}
                              className={timeLeftMs !== null && timeLeftMs < 10 * 60 * 1000 ? "text-amber-400" : "text-indigo-400"}
                            />
                            <span className="font-semibold text-xs">
                              {formattedDurationRemaining}
                            </span>
                            <ChevronDown size={11} className={`transition-transform duration-200 ${isExtendMenuOpen ? "rotate-180" : ""}`} />
                          </button>

                          {timeLeftMs !== null && timeLeftMs > 0 && timeLeftMs <= 5 * 60 * 1000 && (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                disabled={isExtendingDuration}
                                onClick={() => handleExtendDuration(30)}
                                className="h-8 px-2 rounded-full bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/50 text-amber-200 text-[11px] font-bold transition-all active:scale-95 cursor-pointer disabled:opacity-50"
                                title="Extend room by 30 minutes"
                              >
                                +30m
                              </button>
                              <button
                                type="button"
                                disabled={isExtendingDuration}
                                onClick={() => handleExtendDuration(60)}
                                className="h-8 px-2 rounded-full bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-bold transition-all active:scale-95 cursor-pointer disabled:opacity-50"
                                title="Extend room by 1 hour"
                              >
                                +1h
                              </button>
                            </div>
                          )}
                        </>
                      ) : (
                        <div
                          className="h-8 sm:h-9 px-2.5 sm:px-3 rounded-full flex items-center gap-1.5 border text-xs font-medium shrink-0 bg-purple-500/10 border-purple-500/20 text-purple-300"
                          title="Permanent Room (Does not auto-expire)"
                        >
                          <Clock size={12} className="text-purple-400" />
                          <span className="font-semibold text-xs">{formattedDurationRemaining}</span>
                        </div>
                      )
                    ) : (
                      <div
                        className={`h-8 sm:h-9 px-2.5 sm:px-3 rounded-full flex items-center gap-1.5 border text-xs font-medium shrink-0 transition-all ${timeLeftMs !== null && timeLeftMs < 10 * 60 * 1000
                          ? "bg-amber-500/15 border-amber-500/30 text-amber-300 animate-pulse"
                          : junction.expiresAt
                            ? "bg-white/[0.04] border-white/10 text-slate-200"
                            : "bg-purple-500/10 border-purple-500/20 text-purple-300"
                          }`}
                        title={
                          junction.expiresAt
                            ? `Room closes at ${new Date(junction.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                            : "Permanent Room (Does not auto-expire)"
                        }
                      >
                        <Clock
                          size={12}
                          className={
                            timeLeftMs !== null && timeLeftMs < 10 * 60 * 1000
                              ? "text-amber-400"
                              : junction.expiresAt
                                ? "text-indigo-400"
                                : "text-purple-400"
                          }
                        />
                        <span className="font-semibold text-xs">
                          {formattedDurationRemaining}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Terminate Junction Button (Super Admin for all rooms, Room Creator for private rooms) */}
                {canDeleteRoom && (
                  <button
                    type="button"
                    onClick={handleForceDeleteRoom}
                    className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 flex items-center justify-center transition-all cursor-pointer shadow-sm active:scale-95 shrink-0"
                    title={isPrivateRoom ? "Delete Room (Room Creator / Super Admin)" : "Terminate Junction (Super Admin Only)"}
                  >
                    <Trash2 size={14} className="text-rose-400" />
                  </button>
                )}

                {/* Music Mode Trigger Button */}
                <button
                  type="button"
                  onClick={() => handleOpenMusicModal()}
                  className={`w-8 h-8 sm:w-9 sm:h-9 rounded-full flex items-center justify-center transition-all cursor-pointer shadow-sm shrink-0 active:scale-95 relative ${musicState.isActive
                    ? "bg-indigo-600 text-white border border-indigo-400/50 shadow-[0_0_15px_rgba(99,102,241,0.5)]"
                    : "bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10"
                    }`}
                  title={musicState.isActive ? `Music: ${musicState.currentTrack?.title || "Playing"}` : "Music Player & DJ"}
                >
                  {musicState.isPlaying ? (
                    <Disc3 size={15} className="text-white animate-spin [animation-duration:3s]" />
                  ) : (
                    <Headphones size={15} className={musicState.isActive ? "text-white" : "text-indigo-400"} />
                  )}
                  {musicState.isActive && (
                    <span className="absolute top-0 right-0 w-2.5 h-2.5 bg-emerald-400 rounded-full ring-2 ring-[#0E0F17] animate-pulse" />
                  )}
                </button>

                {/* Invite Friends */}
                <button
                  type="button"
                  onClick={() => setIsInviteModalOpen(true)}
                  className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10 flex items-center justify-center transition-all cursor-pointer shadow-sm shrink-0 active:scale-95"
                  title="Invite Friends to Hangout"
                >
                  <Share2 size={14} className="text-indigo-400" />
                </button>

                {/* Minimize Room */}
                <button
                  type="button"
                  className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10 flex items-center justify-center transition-all cursor-pointer shadow-sm shrink-0 active:scale-95"
                  title="Minimize Room (Browse YapClub while in voice)"
                  onClick={handleMinimize}
                >
                  <Minimize2 size={14} className="text-indigo-400" />
                </button>
              </div>
            </div>

            {/* MOBILE HEADER (flex sm:hidden flex-col gap-1.5) */}
            <div className="flex sm:hidden flex-col gap-1.5">
              {/* Row 1: Room Title & Compact Action Cluster */}
              <div className="flex items-center justify-between gap-2">
                {/* Room Name with live pulse */}
                <div className="min-w-0 flex-1 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0 animate-pulse" />
                  <h1 className="text-sm font-bold text-white tracking-tight truncate drop-shadow-sm leading-tight">
                    {junction?.name || "Junction Room"}
                  </h1>
                </div>

                {/* Compact Quick Actions Cluster */}
                <div className="flex items-center gap-1 shrink-0">
                  {/* Waiting Knocks button on mobile */}
                  {!isWaitingRoom && isHost && activeKnocksForHost.length > 0 && (
                    <button
                      type="button"
                      onClick={() => handleAdmitKnock(activeKnocksForHost[0].identity)}
                      className="h-8 px-2 rounded-full flex items-center gap-1 bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-[10px] font-bold active:scale-95 transition-all animate-pulse"
                      title={`Admit @${activeKnocksForHost[0].name}`}
                    >
                      <Bell size={11} className="text-emerald-400" />
                      <span>{activeKnocksForHost.length}</span>
                    </button>
                  )}

                  {/* Delete Room button (if authorized) */}
                  {canDeleteRoom && (
                    <button
                      type="button"
                      onClick={handleForceDeleteRoom}
                      className="w-8 h-8 rounded-full bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 flex items-center justify-center transition-all cursor-pointer shadow-sm active:scale-95 shrink-0"
                      title={isPrivateRoom ? "Delete Room" : "Terminate Junction"}
                    >
                      <Trash2 size={13} className="text-rose-400" />
                    </button>
                  )}

                  {/* Music DJ button */}
                  <button
                    type="button"
                    onClick={() => handleOpenMusicModal()}
                    className={`w-8 h-8 rounded-full flex items-center justify-center transition-all cursor-pointer shadow-sm shrink-0 active:scale-95 relative ${musicState.isActive
                      ? "bg-indigo-600 text-white border border-indigo-400/50 shadow-[0_0_15px_rgba(99,102,241,0.5)]"
                      : "bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10"
                      }`}
                    title="Music Player & DJ"
                  >
                    {musicState.isPlaying ? (
                      <Disc3 size={13} className="text-white animate-spin [animation-duration:3s]" />
                    ) : (
                      <Headphones size={13} className={musicState.isActive ? "text-white" : "text-indigo-400"} />
                    )}
                    {musicState.isActive && (
                      <span className="absolute top-0 right-0 w-2 h-2 bg-emerald-400 rounded-full ring-2 ring-[#0E0F17] animate-pulse" />
                    )}
                  </button>

                  {/* Invite Friends button */}
                  <button
                    type="button"
                    onClick={() => setIsInviteModalOpen(true)}
                    className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10 flex items-center justify-center transition-all cursor-pointer shadow-sm shrink-0 active:scale-95"
                    title="Invite Friends"
                  >
                    <Share2 size={13} className="text-indigo-400" />
                  </button>

                  {/* Minimize Room button */}
                  <button
                    type="button"
                    className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10 flex items-center justify-center transition-all cursor-pointer shadow-sm shrink-0 active:scale-95"
                    title="Minimize Room"
                    onClick={handleMinimize}
                  >
                    <Minimize2 size={13} className="text-indigo-400" />
                  </button>
                </div>
              </div>

              {/* Row 2: Status & Settings Ribbon (Fluid horizontal strip, no collision!) */}
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                {/* Capacity Pill */}
                {isPrivateRoom && (isHost || isSuperAdmin) ? (
                  <button
                    type="button"
                    onClick={() => setIsCapacityMenuOpen(!isCapacityMenuOpen)}
                    className="h-6 px-2 rounded-full flex items-center gap-1 bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/40 text-[10px] font-bold transition-all shadow-sm shrink-0 active:scale-95"
                    title="Dynamic Room Capacity"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    <span>{effectiveParticipants.length}/{junction?.maxParticipants || 2} Seats</span>
                    <ChevronDown size={9} className={`transition-transform duration-200 ${isCapacityMenuOpen ? "rotate-180" : ""}`} />
                  </button>
                ) : (
                  <div className="h-6 px-2 rounded-full flex items-center gap-1 bg-white/5 border border-white/10 text-[10px] font-semibold text-slate-300 shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    <span>{effectiveParticipants.length}/{junction?.maxParticipants || (isPrivateRoom ? 2 : 10)} Seats</span>
                  </div>
                )}

                {/* Lock Status / Toggle Pill */}
                {isPrivateRoom && (isHost || isSuperAdmin) && (
                  <button
                    type="button"
                    onClick={handleToggleLock}
                    disabled={isTogglingLock}
                    className={`h-6 px-2 rounded-full flex items-center gap-1 border transition-all cursor-pointer shadow-sm active:scale-95 shrink-0 text-[10px] font-bold ${junction?.isLocked
                      ? "bg-amber-500/20 text-amber-300 border-amber-400/50 shadow-amber-500/10"
                      : "bg-white/5 text-slate-300 hover:text-white border-white/10"
                      }`}
                    title={junction?.isLocked ? "Room is Locked (Tap to Unlock)" : "Room is Open (Tap to Lock)"}
                  >
                    {junction?.isLocked ? (
                      <>
                        <Lock size={10} className="text-amber-400" />
                        <span>Locked</span>
                      </>
                    ) : (
                      <>
                        <Unlock size={10} className="text-slate-400" />
                        <span>Open</span>
                      </>
                    )}
                  </button>
                )}

                {isPrivateRoom && !isHost && !isSuperAdmin && junction?.isLocked && (
                  <div
                    className="h-6 px-2 rounded-full flex items-center gap-1 bg-amber-500/15 border border-amber-400/30 text-amber-300 text-[10px] font-semibold shrink-0"
                    title="Room locked by host"
                  >
                    <Lock size={10} className="text-amber-400" />
                    <span>Locked</span>
                  </div>
                )}

                {/* Duration / Expiration Countdown Pill */}
                {isPrivateRoom && junction && (
                  (isHost || isSuperAdmin) && junction.expiresAt ? (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setIsExtendMenuOpen((prev) => !prev)}
                        className={`h-6 px-2 rounded-full flex items-center gap-1 border text-[10px] font-medium shrink-0 transition-all cursor-pointer active:scale-95 ${timeLeftMs !== null && timeLeftMs < 10 * 60 * 1000
                          ? "bg-amber-500/15 border-amber-500/40 text-amber-300 animate-pulse"
                          : "bg-white/[0.04] border-white/10 text-slate-200"
                          }`}
                        title={`Closes at ${new Date(junction.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} — Tap to extend`}
                      >
                        <Clock
                          size={10}
                          className={timeLeftMs !== null && timeLeftMs < 10 * 60 * 1000 ? "text-amber-400" : "text-indigo-400"}
                        />
                        <span className="font-semibold text-[10px]">
                          {formattedDurationRemaining}
                        </span>
                        <ChevronDown size={9} className={`transition-transform duration-200 ${isExtendMenuOpen ? "rotate-180" : ""}`} />
                      </button>

                      {timeLeftMs !== null && timeLeftMs > 0 && timeLeftMs <= 5 * 60 * 1000 && (
                        <>
                          <button
                            type="button"
                            disabled={isExtendingDuration}
                            onClick={() => handleExtendDuration(30)}
                            className="h-6 px-2 rounded-full bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/50 text-amber-200 text-[10px] font-bold active:scale-95 cursor-pointer disabled:opacity-50"
                          >
                            +30m
                          </button>
                          <button
                            type="button"
                            disabled={isExtendingDuration}
                            onClick={() => handleExtendDuration(60)}
                            className="h-6 px-2 rounded-full bg-amber-500 hover:bg-amber-400 text-slate-950 text-[10px] font-bold active:scale-95 cursor-pointer disabled:opacity-50"
                          >
                            +1h
                          </button>
                        </>
                      )}
                    </div>
                  ) : (
                    <div
                      className={`h-6 px-2 rounded-full flex items-center gap-1 border text-[10px] font-medium shrink-0 transition-all ${timeLeftMs !== null && timeLeftMs < 10 * 60 * 1000
                        ? "bg-amber-500/15 border-amber-500/30 text-amber-300 animate-pulse"
                        : junction.expiresAt
                          ? "bg-white/[0.04] border-white/10 text-slate-200"
                          : "bg-purple-500/10 border-purple-500/20 text-purple-300"
                        }`}
                      title={
                        junction.expiresAt
                          ? `Closes at ${new Date(junction.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                          : "Permanent Room"
                      }
                    >
                      <Clock
                        size={10}
                        className={
                          timeLeftMs !== null && timeLeftMs < 10 * 60 * 1000
                            ? "text-amber-400"
                            : junction.expiresAt
                              ? "text-indigo-400"
                              : "text-purple-400"
                        }
                      />
                      <span className="font-semibold text-[10px]">
                        {formattedDurationRemaining}
                      </span>
                    </div>
                  )
                )}

                {/* Role Badge */}
                {myPlatformRole !== "user" && (
                  <div className="shrink-0 scale-90 origin-left">
                    <RoleBadge role={myPlatformRole} size="xs" />
                  </div>
                )}
              </div>

              {/* Row 3: Description if present */}
              {junction?.description && (
                <p className="text-[10px] text-slate-400 font-normal truncate leading-tight mt-0.5">
                  {junction.description}
                </p>
              )}
            </div>
          </div>

          {/* Synchronized Music & Media Stage (DJ Deck) */}
          <div className="relative z-30">
            <MusicDeck
              musicState={musicState}
              participants={participants}
              currentIdentity={myIdentity}
              currentName={myDisplayName}
              canModerateAux={isCurrentModerator || isStaff}
              isExpanded={isMusicExpanded}
              isDeafened={isDeafened}
              isRoomMinimized={isMinimized}
              isRegistered={isRegistered}
              hasJoinedMusic={hasJoinedMusic}
              onJoinMusic={handleJoinMusic}
              onLeaveMusic={handleLeaveMusic}
              onToggleExpand={handleToggleMusicExpand}
              onOpenMusicModal={handleOpenMusicModal}
              onSaveTrack={handleRequestSaveTrack}
              onTogglePlayback={handleToggleMusicPlayback}
              onSeek={handleSeekMusic}
              onReleaseAux={handleReleaseAux}
              onClaimAux={handleClaimAux}
              onStopMusic={handleStopMusic}
              onHeartbeatSync={handleHeartbeatSync}
              onAutoAdvanceQueue={handleAutoAdvanceQueue}
            />
          </div>

          {/* Dynamic Adaptive Voice Stage */}
          {(() => {
            const participantCount = seatedParticipants.length;
            return (
              <div className="relative z-10 w-full mx-auto px-2.5 sm:px-6 my-auto py-2 sm:py-4 transition-all duration-300 flex items-center justify-center">
                {participantCount === 0 ? (
                  <div className="flex flex-col items-center justify-center py-12 px-4 text-center my-auto animate-fadeIn">
                    <div className="w-16 h-16 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-center mb-3 shadow-inner">
                      <Users className="w-8 h-8 text-slate-500" />
                    </div>
                    <p className="text-sm font-semibold text-slate-300">No participants in the room</p>
                    <p className="text-xs text-slate-500 mt-1 max-w-xs">
                      Invite friends to start chatting, or wait for others to join.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        handleCopyLink();
                        setIsInviteModalOpen(true);
                      }}
                      className="mt-4 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-2 transition-all shadow-lg shadow-indigo-600/30 active:scale-95 cursor-pointer"
                    >
                      <UserPlus size={14} />
                      <span>Invite Friends</span>
                    </button>
                  </div>
                ) : (
                  <div className={`w-full max-w-5xl mx-auto transition-all duration-300 ${participantCount === 1
                    ? "flex items-center justify-center"
                    : "grid grid-cols-2 sm:flex sm:flex-wrap items-center justify-center gap-2 sm:gap-4.5"
                    }`}>
                    {seatedParticipants.map((participant, index) => {
                      const isLocal = isLocalParticipant(participant);
                      const isParticipantMod = participant?.role === "moderator";
                      const participantRole = isLocal
                        ? myPlatformRole
                        : (participant?.userRole || "user");
                      const isTargetBlocked = !isLocal && isBlockedInRoom(participant);
                      const speaking = !isTargetBlocked && (isLocal ? isLocalSpeaking : activeSpeakers.some((s) => s.toLowerCase() === participant.identity?.toLowerCase()));
                      const muted = isLocal ? (isMuted || isMutedByMod) : (isTargetBlocked || participant.isMuted || participant.isMutedByMod);
                      const activeCardBg = (isLocal && user?.cardBgColor && user.cardBgColor !== "#465B73")
                        ? user.cardBgColor
                        : (participant.cardBgColor || participant.color);
                      const cardThemeStyle = getCardThemeStyle(activeCardBg);
                      const participantAvatar = (isLocal && user?.avatar)
                        ? user.avatar
                        : (participant.avatar || "zap");

                      const isParticipantAuxHolder = Boolean(
                        musicState.isActive &&
                        musicState.auxHolderIdentity && (
                          (participant.identity && participant.identity.toLowerCase().trim() === musicState.auxHolderIdentity.toLowerCase().trim()) ||
                          (participant.username && participant.username.toLowerCase().trim() === musicState.auxHolderIdentity.toLowerCase().trim()) ||
                          (participant.name && participant.name.toLowerCase().trim() === musicState.auxHolderIdentity.toLowerCase().trim())
                        )
                      );
                      const isListeningToMusic = Boolean(
                        musicState.isActive &&
                        musicState.isPlaying &&
                        !(isLocal && isDeafened) &&
                        !(isLocal && !hasJoinedMusic)
                      );

                      return (
                        <div
                          key={participant.identity || participant.username || participant.id || `seat-${index}`}
                          style={cardThemeStyle}
                          className={`relative min-w-0 rounded-2xl sm:rounded-[1.4rem] flex flex-col justify-between items-center text-center transition-colors duration-200 border overflow-hidden sm:backdrop-blur-xl group/card shadow-[0_10px_28px_-8px_rgba(0,0,0,0.6)] ${participantCount === 1
                            ? "p-3.5 sm:p-4.5 w-[220px] xs:w-[240px] sm:w-[260px] min-h-[195px] sm:min-h-[225px]"
                            : `p-2 sm:p-4 w-full sm:w-[220px] md:w-[235px] max-w-[250px] min-h-[170px] sm:min-h-[215px] ${participantCount % 2 === 1 && index === participantCount - 1
                              ? "col-span-2 max-w-[180px] xs:max-w-[220px] justify-self-center"
                              : ""
                            }`
                            } ${participantRole === "super_admin"
                              ? "ring-1.5 ring-amber-400/80 shadow-[0_0_20px_rgba(245,158,11,0.22)]"
                              : participantRole === "admin"
                                ? "ring-1.5 ring-rose-400/80 shadow-[0_0_20px_rgba(244,63,94,0.22)]"
                                : participantRole === "manager"
                                  ? "ring-1.5 ring-cyan-400/80 shadow-[0_0_20px_rgba(6,182,212,0.22)]"
                                  : speaking
                                    ? "ring-2 ring-emerald-400/90 shadow-[0_0_18px_rgba(52,211,153,0.3)]"
                                    : "border-white/10 hover:border-white/20"
                            }`}
                        >
                          {/* Lightweight Ambient Card Backlight (zero GPU blur pass) */}
                          <div
                            className="absolute -top-10 -right-10 w-36 h-36 rounded-full opacity-25 pointer-events-none"
                            style={{
                              background: `radial-gradient(circle, ${activeCardBg.includes("gradient") ? "#6366F1" : activeCardBg} 0%, transparent 70%)`,
                            }}
                          />

                          {/* Top Hairline Light Reflection */}
                          <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-white/25 to-transparent pointer-events-none" />

                          {/* Top Card Header */}
                          <div className="w-full flex items-center justify-between gap-1 z-10 min-h-[22px]">
                            <div className="flex items-center gap-1 min-w-0 shrink-0">
                              <div className="px-1.5 sm:px-2 py-0.5 rounded-full bg-black/50 border border-white/10 text-[9px] sm:text-[10px] font-mono font-medium text-slate-300 shadow-xs flex items-center gap-1 sm:gap-1.5 shrink-0">
                                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 shrink-0" />
                                <span>#{index + 1}</span>
                              </div>

                              {/* Small Icon on Top of User Card when Listening to Music */}
                              {isListeningToMusic && (
                                isParticipantAuxHolder ? (
                                  <span
                                    className="h-5 w-5 sm:w-auto sm:px-1.5 rounded-full bg-indigo-500/30 border border-indigo-400/50 text-indigo-300 text-[9px] font-bold flex items-center justify-center sm:gap-1 shadow-xs shrink-0"
                                    title={`AUX DJ — Playing: ${musicState.currentTrack?.title || "Music"}`}
                                  >
                                    <Headphones size={10} className="text-indigo-300 shrink-0" />
                                    <span className="hidden sm:inline text-[8px] font-black uppercase text-indigo-200">AUX</span>
                                  </span>
                                ) : (
                                  <span
                                    className="w-5 h-5 rounded-full bg-indigo-500/20 border border-indigo-400/30 text-indigo-300 flex items-center justify-center shadow-xs shrink-0"
                                    title={`Listening to ${musicState.currentTrack?.title || "Music"}`}
                                  >
                                    <Headphones size={10} className="text-indigo-300" />
                                  </span>
                                )
                              )}
                              {!isLocal && (() => {
                                const pIdent = participant.identity || "";
                                const pName = participant.name || "";
                                if (isTargetBlocked) {
                                  return (
                                    <span
                                      className="px-1.5 py-0.5 rounded-full bg-rose-500/25 text-rose-300 border border-rose-500/40 text-[8px] sm:text-[9px] font-bold flex items-center gap-1 shadow-xs"
                                      title="Blocked inside room — voice, chat, and reactions are muted"
                                    >
                                      <UserX size={9} className="text-rose-400" />
                                      <span>Blocked</span>
                                    </span>
                                  );
                                }
                                const vol = participantVolumes[pIdent] ?? participantVolumes[pIdent.toLowerCase()] ?? (pName ? participantVolumes[pName] ?? participantVolumes[pName.toLowerCase()] : undefined) ?? 100;
                                if (vol === 0) {
                                  return (
                                    <span
                                      className="px-1.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/30 text-[8px] sm:text-[9px] font-bold flex items-center gap-0.5"
                                      title="You muted this user"
                                    >
                                      <VolumeX size={9} />
                                    </span>
                                  );
                                }
                                return null;
                              })()}
                            </div>

                            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0 justify-end">
                              {isPrivateRoom && isParticipantHost(participant) && (
                                <span className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-amber-500/20 border border-amber-400/45 text-amber-300 flex items-center justify-center shadow-xs shrink-0" title="Room Host">
                                  <Shield size={11} className="fill-amber-400/40 text-amber-400" />
                                </span>
                              )}
                              <TenureBadge
                                accountCreatedAt={isLocal ? (isRegistered ? user?.createdAt : undefined) : participant.accountCreatedAt}
                                isGuest={isLocal ? !isRegistered : isGuestAccount({ isGuest: participant.isGuest, id: participant.id, identity: participant.identity, username: participant.username })}
                                variant="emoji-pill"
                              />
                              {isLocal ? (
                                <span className="h-5 sm:h-6 px-2 rounded-full bg-indigo-500/25 text-indigo-300 border border-indigo-500/40 text-[8px] sm:text-[9px] font-extrabold tracking-wider inline-flex items-center justify-center shrink-0 shadow-xs uppercase">
                                  YOU
                                </span>
                              ) : (
                                /* Action Trigger for Remote Participants */
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isLocal) return;
                                    const targetActionId = participant.identity || participant.id || participant.username || "";
                                    if (!targetActionId) return;
                                    if (menuAnchor?.participantIdentity?.toLowerCase() === targetActionId.toLowerCase()) {
                                      setMenuAnchor(null);
                                      setActiveModMenuParticipant(null);
                                      return;
                                    }
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    const screenW = window.innerWidth;
                                    const screenH = window.innerHeight;

                                    const DROPDOWN_WIDTH = 216;
                                    const PADDING = 10;

                                    // Preferred: align right edge of dropdown with the button's right edge
                                    let calculatedLeft = rect.right - DROPDOWN_WIDTH;

                                    // If aligning to right edge would push dropdown off the left screen edge:
                                    if (calculatedLeft < PADDING) {
                                      calculatedLeft = rect.left;
                                    }

                                    // Strictly clamp within viewport bounds so it never bleeds off either edge
                                    calculatedLeft = Math.max(PADDING, Math.min(calculatedLeft, screenW - DROPDOWN_WIDTH - PADDING));

                                    // Vertical placement:
                                    const spaceBelow = screenH - rect.bottom;
                                    const spaceAbove = rect.top;
                                    const isUpward = spaceBelow < 340 && spaceAbove > spaceBelow;

                                    setMenuAnchor({
                                      top: isUpward ? undefined : Math.round(rect.bottom + 6),
                                      bottom: isUpward ? Math.round(screenH - rect.top + 6) : undefined,
                                      left: Math.round(calculatedLeft),
                                      participantIdentity: targetActionId,
                                    });
                                    setActiveModMenuParticipant(targetActionId);
                                  }}
                                  className={`p-1 sm:p-1.5 rounded-lg border transition-all active:scale-95 cursor-pointer shrink-0 touch-manipulation ${menuAnchor?.participantIdentity?.toLowerCase() === (participant.identity || participant.id || participant.username || "").toLowerCase()
                                    ? "bg-indigo-600 text-white border-indigo-400 shadow-md"
                                    : "text-slate-400 hover:text-white bg-black/40 hover:bg-black/60 border-white/10"
                                    }`}
                                  title={`Participant Actions for ${participant.name}`}
                                >
                                  <MoreVertical size={13} className="sm:w-3.5 sm:h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Center Squircle Avatar */}
                          <div
                            className={`relative shrink-0 my-1.5 sm:my-3 cursor-pointer transition-transform duration-200 hover:scale-105 active:scale-95 group rounded-2xl sm:rounded-[1.4rem] ${speaking
                              ? "ring-2.5 ring-emerald-400 ring-offset-2 ring-offset-[#0E1017] shadow-[0_0_20px_rgba(52,211,153,0.4)]"
                              : "ring-1.5 ring-white/15 shadow-xl hover:ring-white/30"
                              }`}
                            onClick={() => {
                              const effectiveAvatar = isLocal
                                ? (user?.avatar || guest?.avatar || participant.avatar || "zap")
                                : (participant.avatar || "zap");
                              const effectiveName = isLocal
                                ? (user?.displayName || user?.name || guest?.displayName || guest?.name || participant.name)
                                : participant.name;
                              const effectiveColor = isLocal
                                ? (user?.color || guest?.color || participant.color || "#6366F1")
                                : (participant.color || "#6366F1");
                              const effectiveRole = isLocal
                                ? myPlatformRole
                                : (participant.userRole || "user");
                              setPreviewParticipant({
                                ...participant,
                                avatar: effectiveAvatar,
                                name: effectiveName,
                                color: effectiveColor,
                                userRole: effectiveRole,
                                accountCreatedAt: isLocal ? (isRegistered ? user?.createdAt : undefined) : participant.accountCreatedAt,
                                isGuest: isLocal ? !isRegistered : isGuestAccount({ isGuest: participant.isGuest, id: participant.id, identity: participant.identity, username: participant.username }),
                              });
                            }}
                          >
                            <div
                              className="w-14 h-14 xs:w-16 xs:h-16 sm:w-20 sm:h-20 shrink-0 rounded-2xl sm:rounded-[1.4rem] overflow-hidden flex items-center justify-center transition-colors shadow-inner"
                              style={{
                                backgroundColor: participant.color ? `${participant.color}22` : "rgba(0,0,0,0.45)",
                                border: `1.5px solid ${participant.color ? `${participant.color}45` : "rgba(255,255,255,0.12)"}`,
                                boxShadow: participant.color ? `0 4px 18px ${participant.color}18` : undefined,
                              }}
                            >
                              {participantAvatar?.includes("http") ? (
                                <img
                                  src={participantAvatar}
                                  alt={participant.name}
                                  className="w-full h-full object-cover rounded-2xl sm:rounded-[1.4rem] aspect-square"
                                />
                              ) : (
                                (() => {
                                  const normalizedKey = participantAvatar?.toLowerCase().replace(/[^a-z0-9]/g, "") || "zap";
                                  const IconComponent = AVATAR_ICON_MAP[normalizedKey] || AVATAR_ICON_MAP[participantAvatar || ""] || Sparkles;
                                  return (
                                    <IconComponent
                                      className="w-7 h-7 xs:w-8 xs:h-8 sm:w-10 sm:h-10 shrink-0 transition-transform duration-300 group-hover:scale-110 drop-shadow-md"
                                      style={{ color: speaking ? "#34D399" : (participant.color || "#6366F1") }}
                                    />
                                  );
                                })()
                              )}
                            </div>

                            {/* Mic Mute Indicator */}
                            {muted && (
                              <div className="absolute -bottom-1 -right-1 w-5 h-5 sm:w-5.5 sm:h-5.5 rounded-lg bg-gradient-to-br from-rose-500 to-rose-600 border-2 border-[#0E1017] text-white flex items-center justify-center shadow-md shrink-0">
                                <MicOff size={11} />
                              </div>
                            )}
                          </div>

                          {/* Name & Audio Wave Status */}
                          <div
                            className="w-full flex flex-col items-center gap-1 z-10 px-1 cursor-pointer group/name"
                            onClick={() => {
                              const effectiveAvatar = isLocal
                                ? (user?.avatar || guest?.avatar || participant.avatar || "zap")
                                : (participant.avatar || "zap");
                              const effectiveName = isLocal
                                ? (isRegistered && user?.isRegistered ? (user?.displayName || user?.name) : (guest?.displayName || guest?.name || participant.name))
                                : participant.name;
                              const effectiveColor = isLocal
                                ? (user?.color || guest?.color || participant.color || "#6366F1")
                                : (participant.color || "#6366F1");
                              const effectiveRole = isLocal
                                ? myPlatformRole
                                : (participant.userRole || "user");
                              setPreviewParticipant({
                                ...participant,
                                avatar: effectiveAvatar,
                                name: effectiveName,
                                color: effectiveColor,
                                userRole: effectiveRole,
                                accountCreatedAt: isLocal ? (isRegistered ? user?.createdAt : undefined) : participant.accountCreatedAt,
                                isGuest: isLocal ? !isRegistered : isGuestAccount({ isGuest: participant.isGuest, id: participant.id, identity: participant.identity, username: participant.username }),
                              });
                            }}
                          >
                            <div className="flex items-center justify-center gap-1.5 max-w-full">
                              <span className="font-bold text-xs sm:text-sm text-white tracking-tight truncate max-w-[105px] xs:max-w-[145px] sm:max-w-[175px] group-hover/name:underline decoration-white/40">
                                {isLocal
                                  ? (isRegistered && user?.isRegistered ? (user?.displayName || user?.name) : (guest?.displayName || guest?.name || participant.name))
                                  : participant.name}
                              </span>
                              {participantRole !== "user" && (
                                <RoleBadge role={participantRole} size="xs" showLabel={false} />
                              )}
                            </div>

                            {/* Fixed Height Soundwave Bar or Status Pill */}
                            <div className="h-5 flex items-center justify-center mt-0.5">
                              {speaking ? (
                                <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/30 shadow-xs">
                                  <div className="flex items-center gap-0.5 h-2">
                                    <span className="w-0.5 bg-emerald-300 rounded-full soundwave-bar-1" />
                                    <span className="w-0.5 bg-emerald-300 rounded-full soundwave-bar-2" />
                                    <span className="w-0.5 bg-emerald-300 rounded-full soundwave-bar-3" />
                                    <span className="w-0.5 bg-emerald-300 rounded-full soundwave-bar-4" />
                                  </div>
                                  <span className="text-[8px] sm:text-[9px] text-emerald-300 font-bold uppercase tracking-wider leading-none">
                                    Speaking
                                  </span>
                                </div>
                              ) : participant.isMutedByMod ? (
                                <span className="px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-[9px] text-rose-300 font-semibold">
                                  Mod Muted
                                </span>
                              ) : muted ? (
                                <span className="px-2 py-0.5 rounded-full bg-black/50 border border-white/10 text-[9px] text-slate-400 font-medium flex items-center gap-1">
                                  <MicOff size={9} className="text-rose-400" />
                                  <span>Muted</span>
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full bg-black/50 border border-white/10 text-[9px] text-slate-300/80 font-medium flex items-center gap-1">
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400/80" />
                                  <span>Listening</span>
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {/* Slide-out In-Room Whisper Chat Drawer / Right Sidebar */}
        <div
          className={`
          fixed inset-x-2.5 bottom-20 top-14 sm:inset-x-auto sm:right-3 sm:top-16 sm:bottom-24 sm:w-[400px] rounded-3xl border border-white/[0.1] overflow-hidden z-40 bg-[#0C0D14] flex flex-col shadow-2xl transition-all duration-300
          ${isChatOpen ? "translate-y-0 translate-x-0 opacity-100" : "translate-y-[150%] sm:translate-y-0 sm:translate-x-full opacity-0 pointer-events-none"}
          lg:relative lg:inset-auto lg:my-3 lg:mr-3 lg:rounded-3xl lg:border lg:border-white/[0.1] lg:z-10 lg:w-[410px] xl:w-[450px] lg:bg-[#0C0D14] lg:shadow-2xl lg:transform-none lg:transition-none lg:opacity-100 lg:pointer-events-auto
          ${!isChatOpen && 'lg:hidden'}
        `}
        >
          {/* Top Header & Tab Switcher */}
          <div className="px-3.5 py-3 border-b border-white/[0.07] bg-[#0F111A] flex flex-col gap-2.5 shrink-0">
            <div className="flex items-center justify-between gap-2">
              {/* Tab Pill Buttons */}
              <div className="flex items-center gap-1 p-1 bg-white/[0.04] border border-white/[0.08] rounded-xl">
                <button
                  type="button"
                  onClick={() => setRightPanelTab("chat")}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${rightPanelTab === "chat"
                    ? "bg-indigo-600 text-white shadow-sm shadow-indigo-600/30"
                    : "text-slate-400 hover:text-white hover:bg-white/[0.05]"
                    }`}
                >
                  <MessageSquare size={13} />
                  <span>Chat</span>
                  {chatMessages.length > 0 && rightPanelTab !== "chat" && (
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRightPanelTab("junctions");
                    fetchOtherJunctions();
                  }}
                  className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${rightPanelTab === "junctions"
                    ? "bg-indigo-600 text-white shadow-sm shadow-indigo-600/30"
                    : "text-slate-400 hover:text-white hover:bg-white/[0.05]"
                    }`}
                >
                  <ArrowLeftRight size={13} />
                  <span><span className="hidden xs:inline">Switch </span>Junctions</span>
                  {otherJunctions.some((j) => j.currentCount > 0) && (
                    <span className="flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold leading-none">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                      {otherJunctions.filter((j) => j.currentCount > 0).length}
                    </span>
                  )}
                </button>
              </div>

              <div className="flex items-center gap-1">
                {rightPanelTab === "chat" && chatMessages.length > 1 && (
                  <button
                    type="button"
                    onClick={handleClearChat}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                    title="Clear chat"
                  >
                    Clear
                  </button>
                )}
                {rightPanelTab === "junctions" && (
                  <button
                    type="button"
                    onClick={fetchOtherJunctions}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                    title="Refresh junctions"
                  >
                    <RotateCw size={14} className={isLoadingJunctions ? "animate-spin text-indigo-400" : ""} />
                  </button>
                )}
                <button
                  onClick={() => setIsChatOpen(false)}
                  className="w-7 h-7 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer"
                  title="Close panel"
                  aria-label="Close panel"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {/* Subheader info depending on tab */}
            {rightPanelTab === "chat" ? (
              <div className="flex items-center gap-2">
                {/* Private Message Recipient Selector */}
                <div className="relative flex-1 min-w-0" ref={recipientMenuRef}>
                  <button
                    type="button"
                    onClick={() => setIsRecipientMenuOpen(!isRecipientMenuOpen)}
                    className={`w-full flex items-center justify-between gap-2 rounded-xl px-3 py-1.5 border transition-colors cursor-pointer active:scale-[0.99] ${
                      privateRecipient !== "all"
                        ? "bg-purple-500/12 hover:bg-purple-500/18 border-purple-500/35 text-purple-100"
                        : "bg-white/[0.04] hover:bg-white/[0.07] border-white/[0.08] hover:border-white/15 text-white"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {privateRecipient !== "all" ? (
                        <Lock size={11} className="text-purple-400 shrink-0" />
                      ) : (
                        <Users size={11} className="text-indigo-400 shrink-0" />
                      )}
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider shrink-0">
                        To:
                      </span>
                      <span className="text-xs font-semibold truncate">
                        {privateRecipient === "all" ? "Everyone" : privateRecipient}
                      </span>
                    </div>
                    <ChevronDown
                      size={13}
                      className={`text-slate-400 shrink-0 transition-transform duration-200 ${isRecipientMenuOpen ? "rotate-180 text-white" : ""}`}
                    />
                  </button>

                  {/* Custom Dropdown Menu */}
                  {isRecipientMenuOpen && (
                    <div className="absolute left-0 right-0 top-full mt-1.5 bg-[#141622] border border-white/12 rounded-xl shadow-2xl p-1.5 z-50 flex flex-col gap-0.5 max-h-56 overflow-y-auto">
                      <button
                        type="button"
                        onClick={() => {
                          setPrivateRecipient("all");
                          setIsRecipientMenuOpen(false);
                        }}
                        className={`w-full px-2.5 py-2 rounded-lg text-left text-xs font-semibold flex items-center justify-between transition-colors cursor-pointer ${privateRecipient === "all"
                          ? "bg-indigo-600/20 text-indigo-300 border border-indigo-500/30"
                          : "text-slate-300 hover:text-white hover:bg-white/5"
                          }`}
                      >
                        <div className="flex items-center gap-2">
                          <Users size={13} className="text-indigo-400" />
                          <span>Everyone in Room</span>
                        </div>
                        {privateRecipient === "all" && <Check size={14} className="text-indigo-400" />}
                      </button>

                      {participants
                        .filter((p) => !isLocalParticipant(p) && !isBlockedInRoom(p))
                        .map((p) => {
                          const isSelected = privateRecipient === p.identity;
                          return (
                            <button
                              key={p.identity}
                              type="button"
                              onClick={() => {
                                setPrivateRecipient(p.identity);
                                setIsRecipientMenuOpen(false);
                              }}
                              className={`w-full px-2.5 py-2 rounded-lg text-left text-xs font-semibold flex items-center justify-between transition-colors cursor-pointer ${isSelected
                                ? "bg-purple-600/20 text-purple-200 border border-purple-500/30"
                                : "text-slate-300 hover:text-white hover:bg-white/5"
                                }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <UserAvatar avatar={p.avatar} color={p.color} size="sm" className="!w-5 !h-5 !rounded-full shrink-0" />
                                <span className="truncate">{p.name}</span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <Lock size={10} className="text-purple-400/70" />
                                {isSelected && <Check size={14} className="text-purple-400" />}
                              </div>
                            </button>
                          );
                        })}
                    </div>
                  )}
                </div>

                {/* Feature: Show msgs / Not show msgs Toggle */}
                <button
                  type="button"
                  onClick={toggleShowInRoomPopups}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-medium transition-colors cursor-pointer shrink-0 active:scale-95 ${showInRoomPopups
                    ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/25 hover:bg-emerald-500/15"
                    : "bg-white/[0.03] text-slate-400 border-white/[0.08] hover:text-slate-200 hover:bg-white/[0.06]"
                    }`}
                  title={
                    showInRoomPopups
                      ? "Pop-up message previews are ON when chat is closed (Click to hide)"
                      : "Pop-up message previews are OFF (Click to show)"
                  }
                >
                  {showInRoomPopups ? (
                    <>
                      <Eye size={12} className="text-emerald-400" />
                      <span>Previews</span>
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    </>
                  ) : (
                    <>
                      <EyeOff size={12} className="text-slate-500" />
                      <span>Hidden</span>
                    </>
                  )}
                </button>
              </div>
            ) : (
              <p className="text-[11px] text-slate-400 flex items-center justify-between px-0.5">
                <span>Shift directly between active junctions</span>
                <span className="text-indigo-300 font-semibold tabular-nums">{otherJunctions.length} available</span>
              </p>
            )}
          </div>

          {/* TAB 1: WHISPER CHAT */}
          {rightPanelTab === "chat" && (
            <div className="flex-1 flex flex-col min-h-0 relative overflow-hidden">
              <RotatingVibeBanner />
              {/* Chat Messages Log */}
              <div
                ref={chatScrollContainerRef}
                onScroll={handleChatScroll}
                className="flex-1 p-3 sm:p-4 overflow-y-auto scroll-smooth flex flex-col"
              >
                {visibleChatMessages.length > 0 && syncedHistoryCount > 0 && (
                  <div className="flex items-center justify-center mb-2.5 select-none">
                    <span className="px-2.5 py-0.5 rounded-full bg-white/[0.04] border border-white/[0.08] text-[10px] font-medium text-slate-400">
                      Caught up on last {syncedHistoryCount} message{syncedHistoryCount === 1 ? "" : "s"}
                    </span>
                  </div>
                )}
                {visibleChatMessages.length === 0 ? (
                  <div className="flex flex-col items-center justify-center m-auto text-center py-6 px-4 select-none animate-in fade-in zoom-in-95 duration-200">
                    <div className="relative mb-3.5">
                      <div className="absolute inset-0 rounded-2xl bg-indigo-500/20 blur-xl" />
                      <div className="relative w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-300 shadow-lg">
                        <MessageSquare size={22} />
                      </div>
                    </div>
                    <span className="text-sm font-semibold text-white tracking-tight">
                      {privateRecipient !== "all"
                        ? `Whisper to ${privateRecipient}`
                        : "Start the conversation"}
                    </span>
                    <p className="text-xs text-slate-400 mt-1 max-w-[240px] leading-relaxed">
                      {privateRecipient !== "all"
                        ? "Only you and them can see private whispers."
                        : "Say hello to the room or switch \"To:\" above to whisper privately."}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-1.5 mt-4 max-w-[280px]">
                      {["Hey everyone! 👋", "What's the vibe?", "Good to be here ✨"].map((starter) => (
                        <button
                          key={starter}
                          type="button"
                          onClick={() => setInputMessage(starter)}
                          className="px-2.5 py-1 rounded-full bg-white/[0.04] hover:bg-indigo-500/15 border border-white/[0.08] hover:border-indigo-500/35 text-[11px] font-medium text-slate-300 hover:text-indigo-200 transition-colors cursor-pointer active:scale-95"
                        >
                          {starter}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : visibleChatMessages.map((msg, idx) => {
                  // System Announcement Card
                  if (msg.senderId === "system") {
                    return (
                      <div key={msg.id} className="w-full flex justify-center py-2 px-1 my-1">
                        <div className="max-w-[95%] px-3.5 py-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-200 text-xs text-center flex items-center gap-2 shadow-sm">
                          <Sparkles size={13} className="text-indigo-400 shrink-0" />
                          <p className="leading-relaxed font-medium">{msg.text}</p>
                        </div>
                      </div>
                    );
                  }

                  const isMe = isLocalIdentity(msg.senderName) || (!!msg.senderId && (msg.senderId === guest.id || (!!user?.id && msg.senderId === user.id)));
                  const isPrivate = msg.targetIdentity !== undefined;
                  const senderParticipant = effectiveParticipants.find(
                    (p) =>
                      (msg.senderId && p.id === msg.senderId) ||
                      (msg.senderIdentity && p.identity === msg.senderIdentity) ||
                      p.identity === msg.senderName ||
                      p.name === msg.senderName
                  );
                  const senderRole = isMe ? myPlatformRole : (senderParticipant?.userRole || undefined);

                  const prevMsg = idx > 0 ? visibleChatMessages[idx - 1] : null;
                  const isSameSenderAsPrev = Boolean(
                    prevMsg &&
                    prevMsg.senderId !== "system" &&
                    prevMsg.senderName === msg.senderName &&
                    prevMsg.targetIdentity === msg.targetIdentity &&
                    Math.abs((msg.timestamp || 0) - (prevMsg.timestamp || 0)) < 2 * 60 * 1000
                  );

                  const nextMsg = idx < visibleChatMessages.length - 1 ? visibleChatMessages[idx + 1] : null;
                  const isSameSenderAsNext = Boolean(
                    nextMsg &&
                    nextMsg.senderId !== "system" &&
                    nextMsg.senderName === msg.senderName &&
                    nextMsg.targetIdentity === msg.targetIdentity &&
                    Math.abs((nextMsg.timestamp || 0) - (msg.timestamp || 0)) < 2 * 60 * 1000
                  );

                  return (
                    <div
                      key={msg.id}
                      className={`group/msg relative flex flex-col ${isMe ? 'items-end' : 'items-start'} ${
                        isSameSenderAsPrev ? 'mt-0.5' : 'mt-3 first:mt-0'
                      }`}
                    >
                      {/* Sender Header for Incoming Messages (only on first in group) */}
                      {!isMe && !isSameSenderAsPrev && (
                        <div className="flex items-center gap-1.5 mb-1 pl-0.5">
                          <div className="w-5 h-5 rounded-full overflow-hidden shrink-0 border border-white/10 bg-slate-800">
                            <UserAvatar avatar={msg.senderAvatar} size="sm" className="!w-full !h-full" badgeRole={senderRole} />
                          </div>
                          <span className="text-[11px] font-semibold text-slate-300">{msg.senderName}</span>
                          <TenureBadge
                            accountCreatedAt={senderParticipant?.accountCreatedAt}
                            isGuest={isGuestAccount({
                              isGuest: senderParticipant?.isGuest,
                              id: msg.senderId,
                              identity: senderParticipant?.identity || msg.senderName,
                              username: senderParticipant?.username,
                            })}
                            variant="icon"
                            size="xs"
                          />
                          {isPrivateRoom && isParticipantHost(senderParticipant) && (
                            <span className="flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[9px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                              <Shield size={8} className="fill-amber-400/40" /> Host
                            </span>
                          )}
                          {senderRole && senderRole !== "user" && (
                            <RoleBadge role={senderRole} size="xs" />
                          )}
                          {isPrivate && (
                            <span className="flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[9px] font-bold bg-purple-500/20 text-purple-300 border border-purple-500/30">
                              <Lock size={9} /> Whisper
                            </span>
                          )}
                        </div>
                      )}

                      {/* Header for own whisper (only on first in group) */}
                      {isMe && isPrivate && !isSameSenderAsPrev && (
                        <div className="flex items-center gap-1 mb-1 pr-0.5 text-[10px] font-bold text-purple-300 uppercase tracking-wider">
                          <Lock size={10} /> Whisper to {msg.targetIdentity}
                        </div>
                      )}

                      {/* Quoted Message Preview if Reply */}
                      {msg.replyTo && (
                        <div className={`mb-1 px-3 py-1.5 rounded-xl border-l-2 max-w-[85%] text-xs flex flex-col ${isMe
                          ? 'bg-indigo-950/50 border-indigo-400 text-indigo-200'
                          : 'bg-[#141622] border-purple-400 text-purple-200'
                          }`}>
                          <span className="text-[10px] font-bold opacity-80 flex items-center gap-1">
                            <Reply size={10} /> Replying to {msg.replyTo.senderName}
                          </span>
                          <span className="truncate opacity-75 italic text-[11px]">
                            &ldquo;{msg.replyTo.text}&rdquo;
                          </span>
                        </div>
                      )}

                      {/* Bubble Container with Non-Overlapping Action Toolbar Beside It */}
                      <div className="relative group/bubble max-w-[85%] flex items-center">
                        {/* Action Bar for isMe: Placed to the LEFT of the bubble in open row space */}
                        {isMe && (
                          <div className="absolute right-full mr-2 top-1/2 -translate-y-1/2 opacity-0 group-hover/msg:opacity-100 transition-opacity duration-150 flex items-center gap-0.5 bg-[#161826] border border-white/12 rounded-full px-1.5 py-1 shadow-xl z-20 pointer-events-none group-hover/msg:pointer-events-auto">
                            <button
                              type="button"
                              onClick={() => {
                                setReplyingToMessage(msg);
                                setEditingMessage(null);
                              }}
                              className="w-6 h-6 rounded-full text-slate-400 hover:text-white hover:bg-white/15 flex items-center justify-center transition-colors cursor-pointer"
                              title="Reply"
                              aria-label="Reply"
                            >
                              <Reply size={12} />
                            </button>
                            {/* 5-minute limit message edit */}
                            {isMe && (Date.now() - (msg.timestamp || 0) <= 5 * 60 * 1000) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMessage(msg);
                                  setInputMessage(msg.text);
                                  setReplyingToMessage(null);
                                }}
                                className="w-6 h-6 rounded-full text-slate-400 hover:text-amber-300 hover:bg-amber-400/15 flex items-center justify-center transition-colors cursor-pointer"
                                title="Edit message (within 5 min)"
                                aria-label="Edit"
                              >
                                <Edit2 size={12} />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDeleteMessage(msg.id)}
                              className="w-6 h-6 rounded-full text-slate-400 hover:text-rose-400 hover:bg-rose-400/15 flex items-center justify-center transition-colors cursor-pointer"
                              title="Delete message"
                              aria-label="Delete"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        )}

                        {/* Message Bubble */}
                        <div className={`
                    px-3.5 py-2 text-[13.5px] leading-relaxed shadow-md break-words transition-colors
                    ${isMe
                            ? (isPrivate
                              ? `text-white bg-gradient-to-br from-purple-600 to-fuchsia-600 shadow-purple-600/20 ${isSameSenderAsPrev ? 'rounded-2xl rounded-r-md' : 'rounded-2xl rounded-tr-xs'}`
                              : `text-white bg-gradient-to-br from-indigo-600 to-indigo-500 shadow-indigo-600/20 ${isSameSenderAsPrev ? 'rounded-2xl rounded-r-md' : 'rounded-2xl rounded-tr-xs'}`)
                            : (isPrivate
                              ? `border border-purple-500/30 bg-[#231430] text-purple-100 shadow-purple-950/20 ${isSameSenderAsPrev ? 'rounded-2xl rounded-l-md' : 'rounded-2xl rounded-tl-xs'}`
                              : `border border-white/[0.08] bg-[#161824] text-slate-100 shadow-black/20 ${isSameSenderAsPrev ? 'rounded-2xl rounded-l-md' : 'rounded-2xl rounded-tl-xs'}`)
                          }
                  `}>
                          <SafeMessageText text={msg.text} isMe={isMe} />
                          {msg.isEdited && (
                            <span className="text-[10px] opacity-70 ml-1.5 italic select-none">
                              (edited)
                            </span>
                          )}
                        </div>

                        {/* Action Bar for other users: Placed to the RIGHT of the bubble in open row space */}
                        {!isMe && (
                          <div className="absolute left-full ml-2 top-1/2 -translate-y-1/2 opacity-0 group-hover/msg:opacity-100 transition-opacity duration-150 flex items-center gap-0.5 bg-[#161826] border border-white/12 rounded-full px-1.5 py-1 shadow-xl z-20 pointer-events-none group-hover/msg:pointer-events-auto">
                            <button
                              type="button"
                              onClick={() => {
                                setReplyingToMessage(msg);
                                setEditingMessage(null);
                              }}
                              className="w-6 h-6 rounded-full text-slate-400 hover:text-white hover:bg-white/15 flex items-center justify-center transition-colors cursor-pointer"
                              title="Reply"
                              aria-label="Reply"
                            >
                              <Reply size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteMessage(msg.id)}
                              className="w-6 h-6 rounded-full text-slate-400 hover:text-rose-400 hover:bg-rose-400/15 flex items-center justify-center transition-colors cursor-pointer"
                              title="Delete message"
                              aria-label="Delete"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        )}
                      </div>

                      {!isSameSenderAsNext && (
                        <span className="text-[9.5px] text-slate-500 mt-1 px-1 select-none tabular-nums">
                          {new Date(msg.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </span>
                      )}
                    </div>
                  );
                })}
                <div ref={chatMessagesEndRef} />
              </div>

              {/* Floating "Tap to Recent Chat" Down Arrow Button */}
              {isScrolledUp && (
                <div className="absolute bottom-20 right-4 sm:right-6 z-30 pointer-events-auto animate-in fade-in slide-in-from-bottom-2 duration-200">
                  <button
                    type="button"
                    onClick={() => {
                      scrollChatToBottom("smooth");
                      setIsScrolledUp(false);
                      setNewMessagesWhileScrolledUp(0);
                    }}
                    className="group flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-indigo-600/95 hover:bg-indigo-600 active:scale-95 text-white text-xs font-semibold shadow-xl shadow-indigo-600/50 border border-indigo-400/40 backdrop-blur-xl transition-all cursor-pointer select-none"
                    title="Scroll to recent chat"
                    aria-label="Scroll to recent chat"
                  >
                    <span>Recent chat</span>
                    <div className="w-4 h-4 rounded-full bg-white/20 flex items-center justify-center group-hover:translate-y-0.5 transition-transform">
                      <ChevronDown size={13} className="text-white" />
                    </div>
                    {newMessagesWhileScrolledUp > 0 && (
                      <span className="px-1.5 py-0.2 rounded-full bg-rose-500 text-white text-[10px] font-bold">
                        {newMessagesWhileScrolledUp}
                      </span>
                    )}
                  </button>
                </div>
              )}

              {/* Real-time Typing Indicator Bar */}
              {activeTypingList.length > 0 && (
                <div className="px-4 py-1.5 bg-[#0C0D14]/90 border-t border-white/[0.06] flex items-center gap-2 text-xs text-slate-400 shrink-0 select-none animate-in fade-in slide-in-from-bottom-1 duration-150">
                  <div className="flex items-center gap-1 py-1 px-1.5 bg-indigo-500/10 rounded-full border border-indigo-500/20 shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce [animation-delay:-0.3s]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce [animation-delay:-0.15s]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce" />
                  </div>
                  <span className="truncate text-[11px] text-slate-300">
                    {activeTypingList.length === 1 ? (
                      <>
                        <strong className="font-semibold text-indigo-300">
                          {activeTypingList[0].name}
                        </strong>{" "}
                        {activeTypingList[0].isWhisper
                          ? "is whispering..."
                          : "is typing..."}
                      </>
                    ) : activeTypingList.length === 2 ? (
                      <>
                        <strong className="font-semibold text-indigo-300">
                          {activeTypingList[0].name}
                        </strong>{" "}
                        and{" "}
                        <strong className="font-semibold text-indigo-300">
                          {activeTypingList[1].name}
                        </strong>{" "}
                        are typing...
                      </>
                    ) : (
                      <>
                        <strong className="font-semibold text-indigo-300">
                          {activeTypingList[0].name}
                        </strong>
                        ,{" "}
                        <strong className="font-semibold text-indigo-300">
                          {activeTypingList[1].name}
                        </strong>{" "}
                        and {activeTypingList.length - 2} others are typing...
                      </>
                    )}
                  </span>
                </div>
              )}

              {/* Reply Context Banner */}
              {replyingToMessage && (
                <div className="px-3.5 py-2 bg-indigo-950/70 border-t border-indigo-500/30 flex items-center justify-between gap-2 shrink-0 animate-in fade-in duration-150">
                  <div className="flex items-center gap-2 min-w-0 text-xs">
                    <div className="w-5 h-5 rounded-full bg-indigo-500/20 flex items-center justify-center text-indigo-400 shrink-0">
                      <Reply size={11} />
                    </div>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-indigo-300 font-semibold truncate">
                        Replying to {replyingToMessage.senderName}:
                      </span>
                      <span className="text-slate-400 truncate italic text-[11px]">
                        &ldquo;{replyingToMessage.text}&rdquo;
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyingToMessage(null)}
                    className="w-6 h-6 rounded-full text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0 cursor-pointer"
                    title="Cancel reply"
                  >
                    <X size={13} />
                  </button>
                </div>
              )}

              {/* Edit Context Banner */}
              {editingMessage && (
                <div className="px-3.5 py-2 bg-amber-950/70 border-t border-amber-500/30 flex items-center justify-between gap-2 shrink-0 animate-in fade-in duration-150">
                  <div className="flex items-center gap-2 min-w-0 text-xs">
                    <div className="w-5 h-5 rounded-full bg-amber-500/20 flex items-center justify-center text-amber-400 shrink-0">
                      <Edit2 size={11} />
                    </div>
                    <span className="text-amber-300 font-semibold truncate">
                      Editing your message (allowed within 5 min &bull; Enter to save, Esc to cancel)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingMessage(null);
                      setInputMessage("");
                    }}
                    className="w-6 h-6 rounded-full text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0 cursor-pointer"
                    title="Cancel edit"
                  >
                    <X size={13} />
                  </button>
                </div>
              )}

              {/* Smart PII / Link Safety Nudge */}
              <SafetyComposerNudge
                detection={chatSafetyDetection}
                dismissed={Boolean(
                  chatSafetyDetection && dismissedSafetyKind === chatSafetyDetection.kind
                )}
                onDismiss={() =>
                  chatSafetyDetection && setDismissedSafetyKind(chatSafetyDetection.kind)
                }
                className="mx-3 mt-2"
              />

              {/* Chat Input Area */}
              <form onSubmit={handleSendMessage} className="p-3 sm:p-3.5 border-t border-white/[0.07] bg-[#0F111A] shrink-0">
                <div
                  className={`relative flex items-center bg-white/[0.04] border rounded-2xl p-1 transition-colors shadow-inner ${
                    privateRecipient !== "all"
                      ? "border-purple-500/35 focus-within:border-purple-400/70 focus-within:bg-purple-500/[0.06] focus-within:ring-2 focus-within:ring-purple-500/20"
                      : "border-white/[0.09] focus-within:border-indigo-500/60 focus-within:bg-white/[0.06] focus-within:ring-2 focus-within:ring-indigo-500/20"
                  }`}
                >
                  {privateRecipient !== "all" && !editingMessage && (
                    <span className="ml-2 px-1.5 py-0.5 rounded-md bg-purple-500/20 border border-purple-500/30 text-[10px] font-semibold text-purple-300 flex items-center gap-1 shrink-0 select-none">
                      <Lock size={9} />
                      <span className="hidden xs:inline">Whisper</span>
                    </span>
                  )}
                  <input
                    type="text"
                    value={inputMessage}
                    onChange={handleChatInputChange}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        if (editingMessage) {
                          setEditingMessage(null);
                          setInputMessage("");
                        } else if (replyingToMessage) {
                          setReplyingToMessage(null);
                        }
                      }
                    }}
                    placeholder={
                      editingMessage
                        ? "Edit message..."
                        : privateRecipient !== "all"
                          ? `Message ${privateRecipient}...`
                          : "Send a message..."
                    }
                    maxLength={200}
                    className="flex-1 min-w-0 bg-transparent px-3 py-2 text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none"
                  />
                  {inputMessage.length >= 150 && (
                    <span
                      className={`text-[10px] font-medium tabular-nums mr-1.5 shrink-0 ${
                        inputMessage.length >= 190 ? "text-amber-400" : "text-slate-500"
                      }`}
                    >
                      {inputMessage.length}/200
                    </span>
                  )}
                  <button
                    type="submit"
                    disabled={!inputMessage.trim() || chatSafetyDetection?.severity === "block"}
                    className={`w-8 h-8 rounded-xl flex items-center justify-center active:scale-95 disabled:bg-white/5 disabled:text-slate-600 text-white transition-colors shadow-md cursor-pointer disabled:cursor-not-allowed shrink-0 ${
                      privateRecipient !== "all"
                        ? "bg-purple-600 hover:bg-purple-500 shadow-purple-600/20"
                        : "bg-indigo-600 hover:bg-indigo-500 shadow-indigo-600/20"
                    }`}
                    aria-label="Send message"
                  >
                    <Send size={14} className={inputMessage.trim() ? "translate-x-0.5 -translate-y-0.5 transition-transform" : ""} />
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* TAB 2: OTHER JUNCTIONS EXPLORER */}
          {rightPanelTab === "junctions" && (
            <div className="flex-1 flex flex-col overflow-hidden">
              {/* Search Input */}
              <div className="p-3 border-b border-white/[0.06] bg-white/[0.02]">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-500" />
                  <input
                    type="text"
                    value={junctionSearchQuery}
                    onChange={(e) => setJunctionSearchQuery(e.target.value)}
                    placeholder="Search live junctions..."
                    className="w-full pl-8 pr-3 py-1.5 bg-black/40 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500/50 transition-colors"
                  />
                </div>
              </div>

              {/* Junctions List */}
              <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                {isLoadingJunctions && otherJunctions.length === 0 ? (
                  <div className="flex items-center justify-center h-48 text-slate-500 text-xs">
                    <span className="w-4 h-4 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin mr-2" />
                    Scanning active voice junctions...
                  </div>
                ) : otherJunctions.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-52 text-center px-4 text-slate-500">
                    <div className="w-12 h-12 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center text-slate-400 mb-2.5">
                      <Radio size={22} />
                    </div>
                    <h4 className="text-xs font-semibold text-slate-300">No Other Public Junctions</h4>
                    <p className="text-[11px] text-slate-500 mt-1 max-w-[200px]">
                      You are currently in the only active public voice junction.
                    </p>
                  </div>
                ) : (
                  otherJunctions
                    .filter((j) =>
                      j.name.toLowerCase().includes(junctionSearchQuery.toLowerCase()) ||
                      j.category.toLowerCase().includes(junctionSearchQuery.toLowerCase()) ||
                      (j.tags && j.tags.some((t) => t.toLowerCase().includes(junctionSearchQuery.toLowerCase())))
                    )
                    .sort((a, b) => {
                      const countA = a.participants?.length ?? a.currentCount ?? 0;
                      const countB = b.participants?.length ?? b.currentCount ?? 0;
                      if (countB !== countA) return countB - countA;
                      return a.name.localeCompare(b.name);
                    })
                    .map((j) => {
                      const jCount = j.participants?.length ?? j.currentCount;
                      const maxCap = j.maxParticipants || 10;
                      const isOccupied = jCount > 0;
                      const isSwitching = isSwitchingRoomId === j.id;

                      return (
                        <div
                          key={j.id}
                          className={`p-3.5 rounded-2xl border transition-all duration-200 ${isOccupied
                            ? "bg-white/[0.04] hover:bg-white/[0.07] border-white/10 hover:border-indigo-500/30"
                            : "bg-white/[0.02] border-white/5 opacity-80 hover:opacity-100"
                            }`}
                        >
                          <div className="flex items-start justify-between gap-2 mb-2">
                            <div className="min-w-0">
                              <h4 className="text-xs font-bold text-white truncate max-w-[190px]">
                                {j.name}
                              </h4>
                              <span className="text-[10px] font-medium text-slate-400 capitalize">
                                {j.category}
                              </span>
                            </div>

                            {/* Live Occupancy Status Badge */}
                            <div
                              className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${isOccupied
                                ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                                : "bg-white/5 text-slate-400 border border-white/10"
                                }`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${isOccupied ? "bg-emerald-400 animate-pulse shadow-[0_0_6px_rgba(52,211,153,0.8)]" : "bg-slate-500"
                                  }`}
                              />
                              <span>
                                {jCount}/{maxCap} {isOccupied ? "live" : "empty"}
                              </span>
                            </div>
                          </div>

                          {/* Avatars Preview if participants exist */}
                          {j.participants && j.participants.length > 0 && (
                            <div className="flex items-center gap-1 mb-2.5">
                              <div className="flex -space-x-1.5 overflow-hidden">
                                {j.participants.slice(0, 4).map((p, idx) => (
                                  <div
                                    key={p.id || idx}
                                    className="w-5 h-5 rounded-full border border-black/40 overflow-hidden bg-slate-800"
                                    title={p.name}
                                  >
                                    <UserAvatar avatar={p.avatar} color={p.color} size="sm" className="!w-full !h-full" />
                                  </div>
                                ))}
                              </div>
                              <span className="text-[10px] text-slate-400 ml-1.5">
                                {j.participants[0]?.name}
                                {j.participants.length > 1 && ` +${j.participants.length - 1} more`}
                              </span>
                            </div>
                          )}

                          {/* Tags */}
                          {j.tags && j.tags.length > 0 && (
                            <div className="flex flex-wrap gap-1 mb-3">
                              {j.tags.slice(0, 3).map((tag, tIdx) => (
                                <span
                                  key={tIdx}
                                  className="px-1.5 py-0.2 rounded-md bg-white/5 text-[9px] text-slate-400 font-medium"
                                >
                                  #{tag}
                                </span>
                              ))}
                            </div>
                          )}

                          {/* Switch Room Action Button */}
                          <button
                            type="button"
                            disabled={isSwitching || !!isSwitchingRoomId}
                            onClick={() => handleShiftJunction(j.id, j.name)}
                            className="w-full py-1.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:scale-98 disabled:bg-indigo-900/50 disabled:text-indigo-300/50 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-md shadow-indigo-600/20 transition-all cursor-pointer disabled:cursor-wait"
                          >
                            {isSwitching ? (
                              <>
                                <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                <span>Switching...</span>
                              </>
                            ) : (
                              <>
                                <LogIn size={13} />
                                <span>Switch to this Junction</span>
                              </>
                            )}
                          </button>
                        </div>
                      );
                    })
                )}
              </div>
            </div>
          )}
        </div>

        {/* Floating Bottom Audio Dock Controls */}
        <div className="fixed bottom-3 sm:bottom-6 inset-x-0 z-50 flex flex-col items-center pointer-events-none pb-[env(safe-area-inset-bottom)]">
          {/* Floating Friends Emoji Reaction Picker - Always directly above the dock, never clipped */}
          {isReactionsOpen && (
            <div className="pointer-events-auto mb-2.5 sm:mb-3.5">
              <FriendReactionPicker
                isOpen={isReactionsOpen}
                onClose={() => setIsReactionsOpen(false)}
                onSelectReaction={handleSendReaction}
              />
            </div>
          )}

          <div className="pointer-events-auto p-1 sm:p-2 px-2 sm:px-4 rounded-full bg-[#0E0F17]/95 sm:bg-[#0E0F17]/90 sm:backdrop-blur-3xl border border-white/15 shadow-[0_16px_50px_rgba(0,0,0,0.85),inset_0_1px_1px_rgba(255,255,255,0.18)] flex items-center gap-1.5 sm:gap-3 max-w-[98vw] overflow-x-auto no-scrollbar">
            {/* Mute / Unmute Mic (Hero Circular Voice Call Button) */}
            <button
              onClick={handleToggleMic}
              disabled={isMutedByMod}
              className={`w-11 h-11 sm:w-12 sm:h-12 rounded-full flex items-center justify-center transition-all duration-200 hover:scale-105 active:scale-90 cursor-pointer ${isMutedByMod
                ? "bg-rose-950/80 text-rose-400 border border-rose-800/80 cursor-not-allowed opacity-80"
                : isMuted
                  ? "bg-gradient-to-tr from-rose-600 to-rose-500 hover:from-rose-500 hover:to-rose-400 text-white shadow-[0_4px_18px_rgba(244,63,94,0.45)] ring-2 ring-rose-400/30"
                  : "bg-gradient-to-tr from-emerald-500 to-teal-400 hover:from-emerald-400 text-white shadow-[0_4px_20px_rgba(16,185,129,0.5)] ring-2 ring-emerald-400/40"
                }`}
              title={isMutedByMod ? "Muted by Moderation" : isMuted ? "Unmute Mic" : "Mute Mic"}
            >
              {isMuted || isMutedByMod ? <MicOff size={19} /> : <Mic size={19} />}
            </button>

            {/* Deafen / Listen */}
            <button
              onClick={() => setIsDeafened(!isDeafened)}
              className={`w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all duration-200 hover:scale-105 active:scale-90 cursor-pointer ${isDeafened
                ? "bg-rose-600 text-white shadow-[0_4px_16px_rgba(244,63,94,0.45)] ring-2 ring-rose-400/30"
                : "bg-white/10 hover:bg-white/20 text-slate-200 hover:text-white border border-white/10"
                }`}
              title={isDeafened ? "Undeafen Audio" : "Deafen Audio"}
            >
              {isDeafened ? <VolumeX size={18} /> : <Volume2 size={18} />}
            </button>

            <div className="h-6 w-px bg-gradient-to-b from-transparent via-white/25 to-transparent mx-0.5" />

            {/* Reactions Button */}
            <button
              data-reaction-trigger="true"
              onClick={() => setIsReactionsOpen(!isReactionsOpen)}
              className={`w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all duration-200 hover:scale-105 active:scale-90 cursor-pointer ${isReactionsOpen
                ? "bg-indigo-600 text-white shadow-[0_4px_16px_rgba(99,102,241,0.5)] ring-2 ring-indigo-400/40"
                : "bg-white/10 hover:bg-white/20 text-slate-200 hover:text-white border border-white/10"
                }`}
              title="Reactions (Friends & Close Friends)"
            >
              <Smile size={18} />
            </button>

            {/* Chat Toggle Button */}
            <button
              onClick={() => {
                if (isChatOpen && rightPanelTab === "chat") {
                  setIsChatOpen(false);
                } else {
                  setRightPanelTab("chat");
                  setIsChatOpen(true);
                  setInRoomPopups([]);
                }
              }}
              className={`w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all duration-200 hover:scale-105 active:scale-90 cursor-pointer relative ${isChatOpen && rightPanelTab === "chat"
                ? "bg-indigo-600 text-white shadow-[0_4px_16px_rgba(99,102,241,0.5)] ring-2 ring-indigo-400/40"
                : "bg-white/10 hover:bg-white/20 text-slate-200 hover:text-white border border-white/10"
                }`}
              title={showInRoomPopups ? "Room Chat (Show msgs active)" : "Room Chat (Not show msgs)"}
            >
              <MessageSquare size={18} />
              {visibleChatMessages.length > lastReadChatCount && (!isChatOpen || rightPanelTab !== "chat") && (
                <span className="absolute top-0.5 right-0.5 w-2.5 h-2.5 bg-indigo-400 rounded-full ring-2 ring-[#0E0F17] animate-pulse" />
              )}
            </button>

            {/* Other Junctions Explorer Toggle Button */}
            <button
              onClick={() => {
                if (isChatOpen && rightPanelTab === "junctions") {
                  setIsChatOpen(false);
                } else {
                  setRightPanelTab("junctions");
                  setIsChatOpen(true);
                  fetchOtherJunctions();
                }
              }}
              className={`w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all duration-200 hover:scale-105 active:scale-90 cursor-pointer relative ${isChatOpen && rightPanelTab === "junctions"
                ? "bg-indigo-600 text-white shadow-[0_4px_16px_rgba(99,102,241,0.5)] ring-2 ring-indigo-400/40"
                : "bg-white/10 hover:bg-white/20 text-slate-200 hover:text-white border border-white/10"
                }`}
              title="Switch Junction"
            >
              <ArrowLeftRight size={18} />
              {otherJunctions.some((j) => j.currentCount > 0) && (
                <span className="absolute top-0.5 right-0.5 w-2.5 h-2.5 bg-emerald-400 rounded-full ring-2 ring-[#0E0F17] animate-pulse shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
              )}
            </button>

            <div className="h-6 w-px bg-gradient-to-b from-transparent via-white/25 to-transparent mx-0.5" />

            {/* Disconnect & Leave Junction (Hero Circular End Call Button) */}
            <button
              onClick={() => setIsLeaveModalOpen(true)}
              className="w-11 h-11 sm:w-12 sm:h-12 rounded-full bg-gradient-to-tr from-rose-600 via-rose-600 to-red-500 hover:from-rose-500 hover:to-red-400 text-white shadow-[0_4px_20px_rgba(244,63,94,0.45)] ring-2 ring-rose-400/30 flex items-center justify-center active:scale-90 hover:scale-105 transition-all duration-200 cursor-pointer"
              title="Leave Junction"
            >
              <PhoneOff size={19} />
            </button>
          </div>
        </div>


        {/* Profile Preview Popover */}
        <ProfilePreviewModal
          isOpen={previewParticipant !== null}
          onClose={() => setPreviewParticipant(null)}
          participant={previewParticipant}
          isBlockedInRoom={previewParticipant ? isBlockedInRoom(previewParticipant) : false}
          onToggleBlockInRoom={previewParticipant ? () => handleToggleBlockUserInRoom(previewParticipant) : undefined}
        />

        {/* Anchored Participant Dropdown Menu */}
        {menuAnchor && typeof document !== "undefined" && (() => {
          const anchorKey = (menuAnchor.participantIdentity || "").trim().toLowerCase();
          const matchesAnchor = (p: JunctionParticipant) => {
            if (!anchorKey) return false;
            return (
              (p.identity || "").trim().toLowerCase() === anchorKey ||
              (p.id || "").trim().toLowerCase() === anchorKey ||
              (p.username || "").trim().toLowerCase() === anchorKey
            );
          };
          const target = effectiveParticipants.find(matchesAnchor) || participants.find(matchesAnchor);
          if (!target) return null;

          // Never open dropdown menu for self
          const isTargetLocal = isLocalParticipant(target);
          if (isTargetLocal) return null;

          const targetRole = target.userRole || "user";
          const targetVolume = target
            ? (participantVolumes[target.identity] ??
              participantVolumes[target.identity?.toLowerCase()] ??
              participantVolumes[target.username || ""] ??
              participantVolumes[(target.username || "").toLowerCase()] ??
              participantVolumes[target.name || ""] ??
              participantVolumes[(target.name || "").toLowerCase()] ??
              100)
            : 100;

          const canStaffKick = isStaff && (
            isSuperAdmin ||
            (isAdmin && targetRole !== "super_admin" && targetRole !== "admin") ||
            (isManager && targetRole === "user")
          );

          const canHostKick = isPrivateRoom && isHost && targetRole !== "super_admin" && targetRole !== "admin";
          const canKick = canStaffKick || canHostKick;

          const canStaffBan = isStaff && targetRole !== "super_admin" && (
            isSuperAdmin ||
            (isAdmin && targetRole !== "admin") ||
            (isManager && targetRole === "user")
          );

          const canStaffSuspendAccount = (isAdmin || isSuperAdmin) && targetRole !== "super_admin" && targetRole !== "admin";

          const canMute = (isStaff && (
            isSuperAdmin ||
            (isAdmin && targetRole !== "super_admin") ||
            (isManager && targetRole !== "super_admin" && targetRole !== "admin")
          )) || (isPrivateRoom && isHost && targetRole !== "super_admin" && targetRole !== "admin");

          const closeMenu = () => {
            setMenuAnchor(null);
            setActiveModMenuParticipant(null);
          };

          return createPortal(
            <>
              {/* Transparent backdrop overlay to dismiss on outside click */}
              <div
                className="fixed inset-0 z-[140] cursor-default bg-black/10 touch-manipulation"
                onClick={(e) => {
                  e.stopPropagation();
                  closeMenu();
                }}
                onTouchStart={(e) => {
                  e.stopPropagation();
                  closeMenu();
                }}
              />

              {/* Anchored Dropdown Menu */}
              <div
                style={{
                  top: menuAnchor.top !== undefined ? `${menuAnchor.top}px` : undefined,
                  bottom: menuAnchor.bottom !== undefined ? `${menuAnchor.bottom}px` : undefined,
                  left: `${menuAnchor.left}px`,
                }}
                onClick={(e) => e.stopPropagation()}
                className="fixed w-[216px] max-w-[calc(100vw-20px)] rounded-2xl bg-[#12131F]/98 border border-white/20 shadow-2xl p-1.5 z-[145] flex flex-col gap-1 text-left animate-fadeIn backdrop-blur-2xl max-h-[min(80vh,420px)] overflow-y-auto overscroll-contain touch-manipulation"
              >
                {/* Header Info */}
                <div className="px-2 py-1.5 border-b border-white/10 flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <div className="w-5 h-5 rounded-full overflow-hidden shrink-0">
                      <UserAvatar avatar={target.avatar} color={target.color} size="sm" className="!w-5 !h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white truncate">{target.name || target.identity}</div>
                      {target.username && target.username.toLowerCase() !== (target.name || "").toLowerCase() && (
                        <div className="text-[10px] text-slate-400 font-semibold truncate">@{target.username}</div>
                      )}
                    </div>
                  </div>
                  {isPrivateRoom && isParticipantHost(target) ? (
                    <span className="px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-400/40 text-[9px] font-bold">Host</span>
                  ) : (
                    <RoleBadge role={targetRole} size="xs" showLabel={false} />
                  )}
                </div>

                {/* Section 1: Room Voice Control */}
                {canMute && (
                  <button
                    type="button"
                    onClick={() => {
                      handleModerateParticipant(target.identity, target.isMutedByMod ? "unmute" : "mute");
                      closeMenu();
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-slate-200 hover:bg-white/10 flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    {target.isMutedByMod ? (
                      <Mic size={13} className="text-emerald-400 shrink-0" />
                    ) : (
                      <MicOff size={13} className="text-amber-400 shrink-0" />
                    )}
                    <span>{target.isMutedByMod ? "Allow Mic (Remove Mod Mute)" : "Force Mute"}</span>
                  </button>
                )}

                {/* Kick from Room */}
                {canKick && (
                  <button
                    type="button"
                    onClick={() => {
                      const confirmed = window.confirm(
                        `Kick @${target.name || target.identity} from this room?`
                      );
                      if (!confirmed) return;
                      handleModerateParticipant(target.identity, "kick");
                      closeMenu();
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-rose-400 hover:bg-rose-950/60 flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <PhoneOff size={13} className="shrink-0" />
                    <span>{isPrivateRoom ? "Kick from Room" : "Kick from Junction"}</span>
                  </button>
                )}

                {/* Ban from Room - Official Staff Only (Admin/Super Admin only) */}
                {canStaffBan && (
                  <button
                    type="button"
                    onClick={() => {
                      const confirmed = window.confirm(
                        `Ban @${target.identity} from this junction?\nThey will be disconnected and blocked from re-entering this room.`
                      );
                      if (!confirmed) return;
                      handleModerateParticipant(target.identity, "ban");
                      closeMenu();
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-rose-300 hover:bg-rose-950/70 flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <UserX size={13} className="text-rose-400 shrink-0" />
                    <span>Ban from Junction</span>
                  </button>
                )}

                {/* Suspend Account - Admins & Super Admin Only */}
                {canStaffSuspendAccount && (
                  <button
                    type="button"
                    onClick={() => {
                      handlePlatformBanParticipant(target);
                      closeMenu();
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-rose-300 hover:bg-rose-950/80 flex items-center gap-2 transition-colors cursor-pointer border border-rose-500/20"
                  >
                    <Ban size={13} className="text-rose-400 shrink-0" />
                    <span>Suspend Account</span>
                  </button>
                )}

                {/* Section 2: Staff Hierarchy Management */}
                {isAdmin && (
                  <div className="pt-1 mt-0.5 border-t border-white/10 flex flex-col gap-0.5">
                    <span className="px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-slate-400">
                      Staff Hierarchy
                    </span>

                    {/* Super Admin: Appoint Admin */}
                    {isSuperAdmin && targetRole !== "admin" && targetRole !== "super_admin" && (
                      <button
                        type="button"
                        onClick={() => {
                          handleSetRoleParticipant(target, "admin");
                          closeMenu();
                        }}
                        className="w-full px-2 py-1.5 rounded-lg text-[11px] font-semibold text-amber-300 hover:bg-amber-950/60 flex items-center gap-2 transition-colors cursor-pointer"
                      >
                        <Crown size={13} className="text-amber-400 shrink-0" />
                        <span>Make Admin</span>
                      </button>
                    )}

                    {/* Admin or Super Admin: Appoint Manager */}
                    {isAdmin && targetRole === "user" && (
                      <button
                        type="button"
                        onClick={() => {
                          handleSetRoleParticipant(target, "manager");
                          closeMenu();
                        }}
                        className="w-full px-2 py-1.5 rounded-lg text-[11px] font-semibold text-cyan-300 hover:bg-cyan-950/60 flex items-center gap-2 transition-colors cursor-pointer"
                      >
                        <Zap size={13} className="text-cyan-400 shrink-0" />
                        <span>Make Manager</span>
                      </button>
                    )}

                    {/* Super Admin: Demote Admin */}
                    {isSuperAdmin && targetRole === "admin" && (
                      <button
                        type="button"
                        onClick={() => {
                          handleSetRoleParticipant(target, "user");
                          closeMenu();
                        }}
                        className="w-full px-2 py-1.5 rounded-lg text-[11px] font-semibold text-rose-400 hover:bg-rose-950/60 flex items-center gap-2 transition-colors cursor-pointer"
                      >
                        <UserMinus size={13} className="shrink-0" />
                        <span>Demote to User</span>
                      </button>
                    )}

                    {/* Admin or Super Admin: Demote Manager */}
                    {isAdmin && targetRole === "manager" && (
                      <button
                        type="button"
                        onClick={() => {
                          handleSetRoleParticipant(target, "user");
                          closeMenu();
                        }}
                        className="w-full px-2 py-1.5 rounded-lg text-[11px] font-semibold text-rose-400 hover:bg-rose-950/60 flex items-center gap-2 transition-colors cursor-pointer"
                      >
                        <UserMinus size={13} className="shrink-0" />
                        <span>Demote Manager</span>
                      </button>
                    )}

                    {/* Super Admin: Delete Account Permanently */}
                    {isSuperAdmin && targetRole !== "super_admin" && (
                      <button
                        type="button"
                        onClick={() => {
                          handleDeleteAccountParticipant(target);
                          closeMenu();
                        }}
                        className="w-full px-2 py-1.5 rounded-lg text-[11px] font-semibold text-rose-400 hover:bg-rose-900/60 flex items-center gap-2 transition-colors cursor-pointer border border-rose-600/30"
                      >
                        <Trash2 size={13} className="shrink-0" />
                        <span>Delete Account</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Section 4: Inline Volume Slider */}
                <div className="px-2.5 py-2 border-t border-white/10 flex items-center gap-2">
                  <button
                    type="button"
                    title={targetVolume === 0 ? "Unmute user" : "Mute user"}
                    onClick={() => {
                      handleVolumeChange(target, targetVolume === 0 ? 100 : 0);
                    }}
                    className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                  >
                    {targetVolume === 0 ? (
                      <VolumeX size={14} className="text-rose-400" />
                    ) : targetVolume <= 50 ? (
                      <Volume1 size={14} className="text-slate-300" />
                    ) : (
                      <Volume2 size={14} className="text-indigo-400" />
                    )}
                  </button>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="5"
                    value={targetVolume}
                    onChange={(e) => handleVolumeChange(target, Number(e.target.value))}
                    className="w-full h-1.5 bg-white/20 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                  />
                  <span className="text-[10px] text-slate-300 font-mono w-7 text-right shrink-0">
                    {targetVolume}%
                  </span>
                </div>

                {/* Section: Block / Unblock User Inside Room (Available to EVERY user) */}
                <div className="pt-1 mt-0.5 border-t border-white/10 flex flex-col gap-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      handleToggleBlockUserInRoom(target);
                      closeMenu();
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-2 transition-colors cursor-pointer ${isBlockedInRoom(target)
                      ? "text-emerald-300 hover:bg-emerald-950/60 border border-emerald-500/25"
                      : "text-rose-400 hover:bg-rose-950/60 border border-rose-500/25"
                      }`}
                    title={
                      isBlockedInRoom(target)
                        ? "Unblock this user in this room"
                        : "Block this user inside room (mutes their voice, messages, and reactions)"
                    }
                  >
                    {isBlockedInRoom(target) ? (
                      <>
                        <ShieldCheck size={13} className="text-emerald-400 shrink-0" />
                        <span>Unblock user inside room</span>
                      </>
                    ) : (
                      <>
                        <UserX size={13} className="text-rose-400 shrink-0" />
                        <span>Block the user inside room</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Section 5: Profile & Report */}
                <div className="pt-1 mt-0.5 border-t border-white/10 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewParticipant(target);
                      closeMenu();
                    }}
                    className="flex-1 px-2 py-1 rounded-lg text-[10px] font-semibold text-slate-300 hover:text-white hover:bg-white/10 flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  >
                    <Users size={11} />
                    <span>Profile</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReportingTarget(target);
                      setReportCategory("Inappropriate Audio");
                      setReportReasonText("");
                      closeMenu();
                    }}
                    className="px-2 py-1 rounded-lg text-[10px] font-semibold text-slate-400 hover:text-rose-400 hover:bg-white/10 flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  >
                    <AlertCircle size={11} />
                    <span>Report</span>
                  </button>
                </div>
              </div>
            </>,
            document.body
          );
        })()}

        {/* Participant Report Modal with Required Reason */}
        {reportingTarget && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-fadeIn">
            <div className="w-full max-w-md bg-[#131522] border border-white/15 rounded-3xl p-5 shadow-2xl flex flex-col gap-4 text-left">
              {/* Modal Header */}
              <div className="flex items-center justify-between pb-3 border-b border-white/10">
                <div className="flex items-center gap-2">
                  <div className="w-9 h-9 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
                    <AlertCircle size={18} />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">Report Participant</h3>
                    <p className="text-[11px] text-slate-400">Reporting <span className="font-semibold text-rose-300">@{reportingTarget.name || reportingTarget.identity}</span></p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setReportingTarget(null);
                    setReportReasonText("");
                  }}
                  className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>

              {/* Common Category Chips */}
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Reason Category
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    "Inappropriate Audio",
                    "Harassment / Abuse",
                    "Spam / Echo / Noise",
                    "Hate Speech",
                    "Underage Concern",
                    "Other",
                  ].map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setReportCategory(cat)}
                      className={`px-2.5 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer ${reportCategory === cat
                        ? "bg-rose-500/25 text-rose-300 border border-rose-500/50 shadow-sm"
                        : "bg-white/5 text-slate-400 border border-white/10 hover:bg-white/10 hover:text-slate-200"
                        }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              </div>

              {/* Description Textarea (Required) */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Detailed Reason <span className="text-rose-400">*</span>
                  </label>
                  <span className="text-[10px] text-slate-500 font-mono">Required</span>
                </div>
                <textarea
                  value={reportReasonText}
                  onChange={(e) => setReportReasonText(e.target.value)}
                  placeholder="Please describe why you are reporting this participant (e.g. offensive language, loud disturbance)..."
                  rows={3}
                  className="w-full px-3 py-2.5 rounded-xl bg-black/40 border border-white/15 focus:border-rose-500/60 focus:ring-1 focus:ring-rose-500/50 text-white placeholder-slate-500 text-xs resize-none outline-none transition-all"
                />
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => {
                    setReportingTarget(null);
                    setReportReasonText("");
                  }}
                  disabled={isSubmittingReport}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSubmittingReport || !reportReasonText.trim()}
                  onClick={() => {
                    const fullReason = `[${reportCategory}] ${reportReasonText.trim()}`;
                    handleReportParticipant(reportingTarget.identity, fullReason);
                  }}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${!reportReasonText.trim() || isSubmittingReport
                    ? "bg-rose-500/30 text-rose-300/50 border border-rose-500/20 cursor-not-allowed"
                    : "bg-rose-600 hover:bg-rose-500 text-white shadow-lg shadow-rose-600/30 active:scale-95"
                    }`}
                >
                  {isSubmittingReport ? (
                    <>
                      <Loader2 size={13} className="animate-spin" />
                      <span>Submitting...</span>
                    </>
                  ) : (
                    <>
                      <AlertCircle size={13} />
                      <span>Submit Report</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Direct Room Invite to Friends Modal */}
        {isInviteModalOpen && junction && (
          <InviteFriendsModal
            isOpen={isInviteModalOpen}
            onClose={() => setIsInviteModalOpen(false)}
            junctionId={junctionId}
            junctionName={junction.name}
            description={junction.description}
            participantCount={participants.length}
            maxParticipants={junction.maxParticipants || 10}
            currentUserId={user?.id || guest?.id}
            currentUsername={user?.name || guest?.name}
          />
        )}

        {/* Junction Switching Transition Overlay */}
        {isSwitchingRoomId && (
          <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/85 backdrop-blur-md animate-in fade-in duration-200 select-none">
            <div className="p-6 rounded-3xl bg-[#12131A] border border-white/10 shadow-2xl flex flex-col items-center text-center max-w-xs mx-4">
              <div className="w-13 h-13 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400 mb-4 shadow-inner">
                <ArrowLeftRight size={24} className="animate-pulse" />
              </div>
              <h3 className="text-base font-bold text-white mb-1">
                Switching Junction
              </h3>
              <p className="text-xs text-indigo-300 font-semibold truncate max-w-[220px] mb-2">
                {switchingRoomName || "Connecting..."}
              </p>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Disconnecting from current voice audio and entering the new junction...
              </p>
            </div>
          </div>
        )}
        {/* Floating Pop-up Notification (In-Room Whisper Chat Preview) - Positioned right above bottom controls dock */}
        {!isChatOpen && showInRoomPopups && inRoomPopups.length > 0 && (
          <div className="fixed bottom-20 left-3 right-3 sm:left-auto sm:right-6 sm:bottom-24 z-40 max-w-sm sm:max-w-[340px] mx-auto sm:mx-0 pointer-events-none flex flex-col gap-2 transition-all duration-200">
            {inRoomPopups.map((popup) => (
              <div
                key={popup.id}
                onClick={() => {
                  setIsChatOpen(true);
                  setRightPanelTab("chat");
                  if (popup.isWhisper && popup.senderName) {
                    setPrivateRecipient(popup.senderName);
                  }
                  setInRoomPopups([]);
                }}
                className="pointer-events-auto rounded-2xl p-3 sm:p-3.5 bg-[#12131C]/95 backdrop-blur-2xl border border-white/15 shadow-2xl shadow-black/80 transition-all duration-200 animate-in slide-in-from-bottom-3 sm:slide-in-from-right-3 fade-in group cursor-pointer hover:border-white/25 active:scale-[0.99]"
              >
                {/* Top Header */}
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-5 h-5 rounded-full overflow-hidden shrink-0 border border-white/15">
                      <UserAvatar avatar={popup.avatar || "zap"} color={popup.color || "#8B5CF6"} size="sm" className="!w-full !h-full" />
                    </div>
                    <span className="text-xs font-bold text-white truncate max-w-[120px] sm:max-w-[150px]">
                      {popup.senderName}
                    </span>
                    {popup.isWhisper && (
                      <span className="text-[10px] text-slate-300 bg-white/10 px-1.5 py-0.2 rounded-full font-medium flex items-center gap-0.5 shrink-0">
                        <Lock size={9} /> Whisper
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setInRoomPopups([]);
                      }}
                      className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                      title="Dismiss"
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>

                {/* Message text */}
                <p className="text-xs text-slate-200 font-medium line-clamp-2 leading-relaxed break-words pl-0.5 mt-0.5">
                  {popup.text}
                </p>

                {/* Action Footer */}
                <div className="mt-2 pt-1.5 border-t border-white/[0.08] flex items-center justify-between text-[11px] text-slate-400">
                  <span className="text-indigo-400 font-semibold group-hover:text-indigo-300 transition-colors flex items-center gap-1">
                    Tap to reply <span className="group-hover:translate-x-0.5 transition-transform">→</span>
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleShowInRoomPopups();
                    }}
                    className="text-[10px] text-slate-500 hover:text-slate-300 transition-colors cursor-pointer"
                    title="Silence future pop-up messages"
                  >
                    Not show msgs
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Leave Voice Junction Confirmation Modal - Rendered at Root (Works in Both Full & Minimized Mode) */}
      {isLeaveModalOpen && (
        <div
          className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-fadeIn"
          onClick={() => {
            if (!isLeaving) setIsLeaveModalOpen(false);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-[#121320] border border-white/15 rounded-3xl p-5 sm:p-6 shadow-2xl flex flex-col gap-4 text-center animate-in zoom-in-95 duration-200"
          >
            <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-400 flex items-center justify-center mx-auto shadow-inner">
              <PhoneOff size={22} />
            </div>

            <div>
              <h3 className="text-base font-bold text-white">Leave Voice Junction?</h3>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                Are you sure you want to disconnect from <span className="font-semibold text-white">{junction?.name || "this room"}</span>?
              </p>
            </div>

            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                disabled={isLeaving}
                onClick={() => {
                  handleLeave();
                }}
                className="w-full py-2.5 rounded-xl bg-gradient-to-r from-rose-600 to-red-600 hover:from-rose-500 hover:to-red-500 text-white font-bold text-xs sm:text-sm shadow-lg shadow-rose-600/30 active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {isLeaving ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    <span>Leaving Junction...</span>
                  </>
                ) : (
                  <>
                    <PhoneOff size={15} />
                    <span>Leave Call</span>
                  </>
                )}
              </button>

              {!isMinimized && onMinimize && (
                <button
                  type="button"
                  disabled={isLeaving}
                  onClick={() => {
                    setIsLeaveModalOpen(false);
                    handleMinimize();
                  }}
                  className="w-full py-2.5 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/30 text-indigo-300 font-semibold text-xs sm:text-sm active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <Minimize2 size={15} />
                  <span>Minimize Call (Stay Connected)</span>
                </button>
              )}

              {isMinimized && onMaximize && (
                <button
                  type="button"
                  disabled={isLeaving}
                  onClick={() => {
                    setIsLeaveModalOpen(false);
                    onMaximize();
                  }}
                  className="w-full py-2.5 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/30 text-indigo-300 font-semibold text-xs sm:text-sm active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <Maximize2 size={15} />
                  <span>Open Full Room</span>
                </button>
              )}

              <button
                type="button"
                disabled={isLeaving}
                onClick={() => setIsLeaveModalOpen(false)}
                className="w-full py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
              >
                {isMinimized ? "Keep Minimized" : "Stay in Room"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Host Admission Notification Banner (Host Inside Room Only) */}
      {!isWaitingRoom && isHost && activeKnocksForHost.length > 0 && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[200] max-w-md w-[calc(100%-2rem)] animate-slideDown">
          <div className="bg-[#151722]/95 backdrop-blur-xl border border-amber-500/40 rounded-2xl p-3.5 shadow-2xl flex items-center justify-between gap-3 text-white">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center shrink-0 border border-amber-500/30">
                <Bell size={16} className="animate-bounce" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold truncate">
                  {activeKnocksForHost[0].name} wants to enter
                </p>
                <p className="text-[10px] text-slate-400">
                  {activeKnocksForHost.length > 1 ? `+${activeKnocksForHost.length - 1} more waiting` : "Waiting for admission"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => handleDenyKnock(activeKnocksForHost[0].identity)}
                className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-medium transition-colors cursor-pointer"
              >
                Deny
              </button>
              <button
                type="button"
                onClick={() => handleAdmitKnock(activeKnocksForHost[0].identity)}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-md shadow-emerald-600/30 transition-all flex items-center gap-1 cursor-pointer"
              >
                <Check size={12} />
                <span>Admit</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Waiting Room Screen for Locked Rooms */}
      {isWaitingRoom && (
        <div className="fixed inset-0 z-[150] bg-[#0B0C10] flex flex-col items-center justify-center p-4 text-center">
          <div className="max-w-md w-full p-8 rounded-3xl bg-[#12131A] border border-white/10 shadow-2xl flex flex-col items-center animate-fadeIn">
            <div className="relative mb-6">
              <div className="w-20 h-20 rounded-full bg-indigo-600/20 text-indigo-400 flex items-center justify-center border border-indigo-500/30 shadow-[0_0_30px_rgba(99,102,241,0.25)]">
                <Clock size={36} className="animate-pulse text-indigo-400" />
              </div>
              <span className="absolute -top-1 -right-1 flex h-4 w-4">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-4 w-4 bg-indigo-500"></span>
              </span>
            </div>

            {waitingStatus === "denied" ? (
              <>
                <h2 className="text-xl font-bold text-white mb-2">Request Declined</h2>
                <p className="text-xs text-slate-400 mb-6 leading-relaxed">
                  The host was unable to let you into this room at this time.
                </p>
                <button
                  type="button"
                  onClick={() => onLeave?.()}
                  className="w-full py-3 rounded-xl bg-white/10 hover:bg-white/15 text-white font-medium text-xs transition-all cursor-pointer"
                >
                  Return to Lobby
                </button>
              </>
            ) : (
              <>
                <h2 className="text-xl font-bold text-white mb-1.5">You're in the Waiting Room</h2>
                <p className="text-xs text-indigo-300 font-medium mb-3">
                  {junction?.name || "Private Junction"}
                </p>
                <p className="text-xs text-slate-400 mb-6 leading-relaxed">
                  This room is currently locked by the host. We notified the host that you're waiting outside. You'll join automatically once admitted!
                </p>

                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-white/5 border border-white/10 mb-6">
                  <UserAvatar
                    avatar={guest?.avatar || "zap"}
                    color={guest?.color || "#6366F1"}
                    size="sm"
                  />
                  <span className="text-xs text-slate-300">
                    Waiting as <strong className="text-white">{myDisplayName}</strong>
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    fetch(`/api/junctions/${junctionId}`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "cancel_knock", identity: myIdentity }),
                    }).catch(() => { });
                    onLeave?.();
                  }}
                  className="w-full py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white font-medium text-xs transition-all cursor-pointer border border-white/10"
                >
                  Cancel & Return to Lobby
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Music & Media Mode Modal */}
      <MusicModal
        isOpen={isMusicModalOpen}
        onClose={() => setIsMusicModalOpen(false)}
        musicState={musicState}
        participants={participants}
        currentIdentity={myIdentity}
        currentName={myDisplayName}
        canModerateAux={isCurrentModerator || isStaff}
        onClaimAux={handleClaimAux}
        onReleaseAux={handleReleaseAux}
        onPassAux={handlePassAux}
        onSelectTrack={handleSelectMusicTrack}
        onStopMusic={handleStopMusic}
        onAddToQueue={handleAddToQueue}
        onRemoveFromQueue={handleRemoveFromQueue}
        onPlayQueuedTrack={handlePlayQueuedTrack}
        initialTab={musicModalInitialTab}
        isRegistered={isRegistered}
        playlists={userPlaylists}
        isLoadingPlaylists={isLoadingPlaylists}
        onPlayPlaylist={handlePlayPlaylist}
        onQueuePlaylist={handleQueuePlaylist}
        onSaveTrack={(track) => setSaveModalTrack(track)}
      />

      {/* Save Any Playing / Queued / Searched Song to Personal Playlist */}
      <SaveToPlaylistModal
        isOpen={Boolean(saveModalTrack)}
        track={saveModalTrack}
        playlists={userPlaylists}
        isLoadingPlaylists={isLoadingPlaylists}
        onClose={() => setSaveModalTrack(null)}
        onSaveToPlaylist={async (playlistId, track) => {
          await addTracksToPlaylist(playlistId, [track]);
        }}
        onRemoveFromPlaylist={async (playlistId, videoId) => {
          await removeTrackFromPlaylist(playlistId, { videoId });
        }}
        onCreatePlaylistAndSave={async (name, track) => {
          const created = await createPlaylist({ name });
          await addTracksToPlaylist(created.id, [track]);
        }}
      />
    </>
  );
}
