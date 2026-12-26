"use client";

import React, { createContext, useContext, useEffect, useState, useRef, useCallback } from "react";
import { usePathname } from "next/navigation";
import { useUser } from "@/hooks/useUser";
import { supabase } from "@/lib/supabase";
import { getDeviceSignals } from "@/lib/device-fingerprint";
import { UserActivityStatus, UserPresenceInfo } from "@/lib/types";

type ActiveActivityType = Exclude<UserActivityStatus, "offline">;

interface ActivitySnapshot {
  activity: ActiveActivityType;
  junctionId: string | null;
}

function resolveCurrentActivity(
  pathname: string | null,
  activeJunctionId: string | null,
  isInCall: boolean
): ActivitySnapshot {
  if (isInCall) {
    return { activity: "in_call", junctionId: activeJunctionId };
  }
  if (pathname && pathname.startsWith("/junction/")) {
    const id = pathname.split("/junction/")[1]?.split("/")[0] || activeJunctionId;
    return { activity: "in_room", junctionId: id || null };
  }
  if (activeJunctionId) {
    return { activity: "in_room", junctionId: activeJunctionId };
  }
  if (pathname && pathname.startsWith("/messages")) {
    return { activity: "in_chat", junctionId: null };
  }
  if (pathname && pathname.startsWith("/junctions")) {
    return { activity: "browsing", junctionId: null };
  }
  if (pathname && pathname.startsWith("/profile")) {
    return { activity: "profile", junctionId: null };
  }
  if (pathname && pathname.startsWith("/admin")) {
    return { activity: "admin", junctionId: null };
  }
  return { activity: "online", junctionId: null };
}

const VALID_ACTIVITIES = new Set<string>([
  "online",
  "in_room",
  "in_chat",
  "in_call",
  "browsing",
  "profile",
  "admin",
]);

interface GlobalPresenceContextType {
  onlineUserIds: Set<string>;
  onlineUserPresence: Map<string, UserPresenceInfo>;
  isUserOnline: (userId?: string) => boolean;
  showOnline: boolean;
  setShowOnline: (show: boolean) => void;
}

const GlobalPresenceContext = createContext<GlobalPresenceContextType>({
  onlineUserIds: new Set(),
  onlineUserPresence: new Map(),
  isUserOnline: () => false,
  showOnline: true,
  setShowOnline: () => {},
});

export function GlobalPresenceProvider({ children }: { children: React.ReactNode }) {
  const { user, isRegistered } = useUser();
  const pathname = usePathname();
  const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set());
  const [onlineUserPresence, setOnlineUserPresence] = useState<Map<string, UserPresenceInfo>>(
    new Map()
  );
  const channelRef = useRef<any>(null);
  const isSubscribedRef = useRef(false);

  const [showOnline, setShowOnlineState] = useState<boolean>(true);
  const [activeJunctionIdSignal, setActiveJunctionIdSignal] = useState<string | null>(null);
  const [isInDMCallSignal, setIsInDMCallSignal] = useState<boolean>(false);

  // Sync initial active junction from sessionStorage (for minimized room state)
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const stored = sessionStorage.getItem("yapclub_active_junction_id");
      if (stored) setActiveJunctionIdSignal(stored);
    } catch {}
  }, []);

  // Listen to lightweight activity signals dispatched by ActiveJunctionProvider / DMVoiceCallProvider
  useEffect(() => {
    const handleActivitySignal = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (!detail || typeof detail !== "object") return;
      if ("activeJunctionId" in detail) {
        setActiveJunctionIdSignal(detail.activeJunctionId || null);
      }
      if ("isInCall" in detail) {
        setIsInDMCallSignal(Boolean(detail.isInCall));
      }
    };
    const handleJunctionLeft = () => {
      setActiveJunctionIdSignal(null);
    };
    window.addEventListener("yapclub_activity_signal", handleActivitySignal);
    window.addEventListener("yapclub_junction_left", handleJunctionLeft);
    return () => {
      window.removeEventListener("yapclub_activity_signal", handleActivitySignal);
      window.removeEventListener("yapclub_junction_left", handleJunctionLeft);
    };
  }, []);

  const currentSnapshot = resolveCurrentActivity(
    pathname,
    activeJunctionIdSignal,
    isInDMCallSignal
  );
  const currentSnapshotRef = useRef<ActivitySnapshot>(currentSnapshot);
  currentSnapshotRef.current = currentSnapshot;

  // Sync stored preference once user is loaded
  useEffect(() => {
    if (!user?.id) return;
    const key = `yapclub_show_online_${user.id}`;
    const stored = localStorage.getItem(key);
    const profileShowOnline = (user as any)?.social_links?.show_online;
    if (stored !== null) {
      setShowOnlineState(stored === "true");
    } else if (typeof profileShowOnline === "boolean") {
      setShowOnlineState(profileShowOnline);
      localStorage.setItem(key, String(profileShowOnline));
    }
  }, [user?.id, (user as any)?.social_links?.show_online]);

  // Listen to cross-tab / window sync events
  useEffect(() => {
    const handleEvent = (e: any) => {
      if (typeof e.detail === "boolean") {
        setShowOnlineState(e.detail);
      }
    };
    window.addEventListener("yapclub_show_online_changed", handleEvent);
    return () => window.removeEventListener("yapclub_show_online_changed", handleEvent);
  }, []);

  const setShowOnline = useCallback(async (val: boolean) => {
    setShowOnlineState(val);
    if (user?.id) {
      const key = `yapclub_show_online_${user.id}`;
      try {
        localStorage.setItem(key, String(val));
      } catch (e) {}

      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("yapclub_show_online_changed", { detail: val }));
      }

      // Persist to Supabase profiles.social_links
      try {
        const { data } = await supabase.from("profiles").select("social_links").eq("id", user.id).maybeSingle();
        const existingLinks = data?.social_links || {};
        await supabase.from("profiles").update({
          social_links: { ...existingLinks, show_online: val }
        }).eq("id", user.id);
      } catch (e) {
        console.error("Failed to persist show_online preference:", e);
      }
    }

    // Immediately track or untrack on the active presence channel
    if (channelRef.current) {
      try {
        if (val && user?.id) {
          const snap = currentSnapshotRef.current;
          await channelRef.current.track({
            user_id: user.id,
            online_at: Date.now(),
            activity: snap.activity,
            junction_id: snap.junctionId,
          });
        } else {
          await channelRef.current.untrack();
        }
      } catch (e) {
        console.error("Failed to update presence state on toggle:", e);
      }
    }
  }, [user?.id]);

  // Subscribe to global realtime presence channel
  useEffect(() => {
    if (!user?.id || !isRegistered) {
      setOnlineUserIds(new Set());
      setOnlineUserPresence(new Map());
      isSubscribedRef.current = false;
      return;
    }

    const channelId = "global_user_presence";
    const existing = supabase.getChannels().find(
      (c) => c.topic === `realtime:${channelId}` || c.topic === channelId
    );
    if (existing) {
      supabase.removeChannel(existing);
    }
    const channel = supabase.channel(channelId, {
      config: { presence: { key: user.id } },
    });
    channelRef.current = channel;
    isSubscribedRef.current = false;

    const ACTIVITY_PRIORITY: Record<ActiveActivityType, number> = {
      in_call: 6,
      in_room: 5,
      in_chat: 4,
      admin: 3,
      browsing: 2,
      profile: 2,
      online: 1,
    };

    const updatePresenceState = () => {
      const state = channel.presenceState();
      const activeIds = new Set<string>();
      const presenceMap = new Map<string, UserPresenceInfo>();

      for (const key of Object.keys(state)) {
        if (key) {
          activeIds.add(key);
        }
        const presences = state[key] as any[];
        if (Array.isArray(presences)) {
          for (const p of presences) {
            const uid = p?.user_id || key;
            if (!uid) continue;
            activeIds.add(uid);

            const rawActivity =
              typeof p?.activity === "string" && VALID_ACTIVITIES.has(p.activity)
                ? (p.activity as ActiveActivityType)
                : "online";
            const onlineAt = typeof p?.online_at === "number" ? p.online_at : Date.now();
            const junctionId = typeof p?.junction_id === "string" ? p.junction_id : null;
            const junctionName = typeof p?.junction_name === "string" ? p.junction_name : null;

            const existingInfo = presenceMap.get(uid);
            if (
              !existingInfo ||
              ACTIVITY_PRIORITY[rawActivity] > ACTIVITY_PRIORITY[existingInfo.activity] ||
              (ACTIVITY_PRIORITY[rawActivity] === ACTIVITY_PRIORITY[existingInfo.activity] &&
                onlineAt >= existingInfo.onlineAt)
            ) {
              presenceMap.set(uid, {
                userId: uid,
                activity: rawActivity,
                junctionId: junctionId || existingInfo?.junctionId || null,
                junctionName: junctionName || existingInfo?.junctionName || null,
                onlineAt,
              });
            }
          }
        }
      }

      setOnlineUserIds(activeIds);
      setOnlineUserPresence(presenceMap);
    };

    channel
      .on("presence", { event: "sync" }, updatePresenceState)
      .on("presence", { event: "join" }, updatePresenceState)
      .on("presence", { event: "leave" }, updatePresenceState)
      .subscribe(async (status) => {
        if (status === "SUBSCRIBED") {
          isSubscribedRef.current = true;
          if (showOnline) {
            const snap = currentSnapshotRef.current;
            await channel.track({
              user_id: user.id,
              online_at: Date.now(),
              activity: snap.activity,
              junction_id: snap.junctionId,
            });
          }
        }
      });

    return () => {
      isSubscribedRef.current = false;
      supabase.removeChannel(channel);
      channelRef.current = null;
    };
  }, [user?.id, isRegistered, showOnline]);

  // Instantly re-track activity when route, room, or DM call state changes
  useEffect(() => {
    if (!user?.id || !isRegistered || !showOnline) return;
    if (!channelRef.current || !isSubscribedRef.current) return;

    channelRef.current
      .track({
        user_id: user.id,
        online_at: Date.now(),
        activity: currentSnapshot.activity,
        junction_id: currentSnapshot.junctionId,
      })
      .catch(() => {});
  }, [
    user?.id,
    isRegistered,
    showOnline,
    currentSnapshot.activity,
    currentSnapshot.junctionId,
  ]);

  // Persistent heartbeat for ALL users (Registered + Guests) to power Active/Offline tracking & device binding
  const sendHeartbeatRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (!user?.id) return;

    let cancelled = false;
    let intervalId: NodeJS.Timeout | null = null;

    const sendHeartbeat = async () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      try {
        const { deviceHash, deviceToken, hwHash } = await getDeviceSignals();
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (deviceHash) headers["x-device-id"] = deviceHash;
        if (deviceToken) headers["x-device-token"] = deviceToken;
        if (hwHash) headers["x-hw-hash"] = hwHash;
        if (isRegistered) {
          try {
            const { data: { session } } = await supabase.auth.getSession();
            if (session?.access_token) {
              headers["Authorization"] = `Bearer ${session.access_token}`;
            }
          } catch {}
        }

        const snap = currentSnapshotRef.current;

        await fetch("/api/presence/heartbeat", {
          method: "POST",
          headers,
          body: JSON.stringify({
            userId: isRegistered ? user.id : null,
            guestId: !isRegistered ? user.id : null,
            displayName: user.displayName || user.name || user.username,
            deviceHash,
            deviceToken,
            hwHash,
            isRegistered,
            currentJunctionId: snap.junctionId,
            activity: snap.activity,
          }),
        });
      } catch {}
    };

    sendHeartbeatRef.current = sendHeartbeat;
    sendHeartbeat();
    intervalId = setInterval(sendHeartbeat, 60_000);

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        sendHeartbeat();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      cancelled = true;
      sendHeartbeatRef.current = null;
      if (intervalId) clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [user?.id, user?.name, user?.displayName, user?.username, isRegistered]);

  // Send a quick debounced heartbeat when user switches activity/room so admin fallback stays accurate
  const lastActivitySigRef = useRef<string>("");
  useEffect(() => {
    if (!user?.id) return;
    const sig = `${currentSnapshot.activity}|${currentSnapshot.junctionId || ""}`;
    if (!lastActivitySigRef.current) {
      lastActivitySigRef.current = sig;
      return;
    }
    if (lastActivitySigRef.current === sig) return;
    lastActivitySigRef.current = sig;

    const timer = setTimeout(() => {
      sendHeartbeatRef.current?.();
    }, 1500);
    return () => clearTimeout(timer);
  }, [user?.id, currentSnapshot.activity, currentSnapshot.junctionId]);

  const isUserOnline = useCallback(
    (userId?: string) => {
      if (!userId) return false;
      return onlineUserIds.has(userId);
    },
    [onlineUserIds]
  );

  return (
    <GlobalPresenceContext.Provider
      value={{ onlineUserIds, onlineUserPresence, isUserOnline, showOnline, setShowOnline }}
    >
      {children}
    </GlobalPresenceContext.Provider>
  );
}

export function useGlobalPresence() {
  return useContext(GlobalPresenceContext);
}
