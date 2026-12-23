"use client";

export interface ActiveTabSession {
  tabId: string;
  junctionId: string;
  junctionName?: string;
  identity: string;
  participantId?: string;
  userId?: string;
  identities?: string[];
  joinNonce?: string;
  lastHeartbeat: number;
}

export type TabSessionBusEvent =
  | {
      type: "SESSION_CLAIMED";
      tabId: string;
      junctionId: string;
      junctionName?: string;
      identity: string;
      timestamp: number;
    }
  | {
      type: "SESSION_RELEASED";
      tabId: string;
      junctionId?: string;
      timestamp: number;
    }
  | {
      type: "HEARTBEAT";
      tabId: string;
      junctionId: string;
      timestamp: number;
    };

const STORAGE_KEY = "yapclub_active_junction_session";
const CHANNEL_NAME = "yapclub_junction_session_bus";
const HEARTBEAT_INTERVAL_MS = 3000;
const HEARTBEAT_EXPIRY_MS = 120000; // 2m expiry so backgrounded/screen-off tabs are never prematurely invalidated

let cachedTabId: string | null = null;
let heartbeatTimer: any = null;
let visibilityCleanup: (() => void) | null = null;
let broadcastChannel: BroadcastChannel | null = null;
let inMemoryClaimedSession: ActiveTabSession | null = null;

/**
 * Get or initialize a stable tab ID for this browser tab.
 * Persists in sessionStorage so page reloads inside the same tab maintain the same tabId.
 */
export function getTabId(): string {
  if (typeof window === "undefined") return "server_tab";
  if (cachedTabId) return cachedTabId;

  try {
    const existing = sessionStorage.getItem("yapclub_tab_id");
    if (existing) {
      cachedTabId = existing;
      return existing;
    }
    const newId = "tab_" + Math.random().toString(36).substring(2, 9) + "_" + Date.now();
    sessionStorage.setItem("yapclub_tab_id", newId);
    cachedTabId = newId;
    return newId;
  } catch {
    const fallbackId = "tab_" + Math.random().toString(36).substring(2, 9) + "_" + Date.now();
    cachedTabId = fallbackId;
    return fallbackId;
  }
}

function getChannel(): BroadcastChannel | null {
  if (typeof window === "undefined") return null;
  if (!broadcastChannel && typeof BroadcastChannel !== "undefined") {
    try {
      broadcastChannel = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      broadcastChannel = null;
    }
  }
  return broadcastChannel;
}

/**
 * Read the current active junction session across all tabs from localStorage.
 */
export function getActiveTabSession(): ActiveTabSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const session: ActiveTabSession = JSON.parse(raw);
    const now = Date.now();
    // If heartbeat expired, the session tab was abruptly closed or crashed
    if (now - (session.lastHeartbeat || 0) > HEARTBEAT_EXPIRY_MS) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

/**
 * Check if the current tab is the active owner of the given junction (or any junction).
 * Self-heals if the localStorage heartbeat aged while this tab was backgrounded or screen-locked,
 * as long as no other tab superseded it.
 */
export function isCurrentTabActiveOwner(junctionId?: string): boolean {
  if (typeof window === "undefined") return false;
  const myTabId = getTabId();

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed: ActiveTabSession = JSON.parse(raw);
      const now = Date.now();
      if (parsed.tabId && parsed.tabId !== myTabId) {
        if (now - (parsed.lastHeartbeat || 0) <= HEARTBEAT_EXPIRY_MS) {
          return false;
        }
        // Expired foreign session
        localStorage.removeItem(STORAGE_KEY);
      } else if (parsed.tabId === myTabId) {
        if (junctionId && parsed.junctionId !== junctionId) return false;
        parsed.lastHeartbeat = now;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
        inMemoryClaimedSession = parsed;
        return true;
      }
    }
  } catch {}

  if (
    inMemoryClaimedSession &&
    inMemoryClaimedSession.tabId === myTabId &&
    (!junctionId || inMemoryClaimedSession.junctionId === junctionId)
  ) {
    const restored: ActiveTabSession = {
      ...inMemoryClaimedSession,
      lastHeartbeat: Date.now(),
    };
    inMemoryClaimedSession = restored;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(restored));
    } catch {}
    return true;
  }

  return false;
}

const sentLeaveBeacons = new Set<string>();

function getLeaveBeaconKey(junctionId: string, joinNonce?: string): string {
  return `${junctionId}:${joinNonce || "default"}`;
}

export function markLeaveBeaconSent(junctionId: string, joinNonce?: string): void {
  sentLeaveBeacons.add(getLeaveBeaconKey(junctionId, joinNonce));
  if (joinNonce) {
    sentLeaveBeacons.add(getLeaveBeaconKey(junctionId));
  }
}

export function hasLeaveBeaconBeenSent(junctionId: string, joinNonce?: string): boolean {
  if (joinNonce && sentLeaveBeacons.has(getLeaveBeaconKey(junctionId, joinNonce))) {
    return true;
  }
  return sentLeaveBeacons.has(getLeaveBeaconKey(junctionId));
}

export function clearLeaveBeaconMark(junctionId: string, joinNonce?: string): void {
  sentLeaveBeacons.delete(getLeaveBeaconKey(junctionId));
  if (joinNonce) {
    sentLeaveBeacons.delete(getLeaveBeaconKey(junctionId, joinNonce));
  }
}

/**
 * Send a reliable fire-and-forget leave beacon during tab close or unload.
 * Falls back to keepalive fetch if sendBeacon is unavailable or returns false.
 */
export function sendLeaveBeacon(junctionId: string, payloadObj: Record<string, any>): void {
  if (typeof window === "undefined" || !junctionId) return;
  const payload = JSON.stringify(payloadObj);
  const url = `/api/junctions/${junctionId}`;

  let beaconQueued = false;
  if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
    try {
      beaconQueued = navigator.sendBeacon(url, new Blob([payload], { type: "text/plain" }));
    } catch {
      beaconQueued = false;
    }
  }

  if (!beaconQueued && typeof fetch === "function") {
    try {
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    } catch {}
  }
}

/**
 * Claim exclusive voice session for this tab.
 * Broadcasts to all other tabs to immediately yield and shut down any active audio.
 */
export function claimJunctionSession(
  junctionId: string,
  identity: string,
  junctionName?: string,
  meta?: {
    participantId?: string;
    userId?: string;
    identities?: string[];
    joinNonce?: string;
  }
): void {
  if (typeof window === "undefined") return;
  const myTabId = getTabId();
  const existingSameTab = getActiveTabSession();
  const isSameTabAndRoom =
    existingSameTab && existingSameTab.tabId === myTabId && existingSameTab.junctionId === junctionId;

  // Never downgrade an already-resolved participant identity back to placeholder "User"
  const resolvedIdentity =
    identity === "User" && isSameTabAndRoom && existingSameTab.identity && existingSameTab.identity !== "User"
      ? existingSameTab.identity
      : identity;

  const session: ActiveTabSession = {
    tabId: myTabId,
    junctionId,
    junctionName: junctionName || (isSameTabAndRoom ? existingSameTab.junctionName : undefined),
    identity: resolvedIdentity,
    participantId: meta?.participantId ?? (isSameTabAndRoom ? existingSameTab.participantId : undefined),
    userId: meta?.userId ?? (isSameTabAndRoom ? existingSameTab.userId : undefined),
    identities: meta?.identities ?? (isSameTabAndRoom ? existingSameTab.identities : undefined),
    joinNonce: meta?.joinNonce ?? (isSameTabAndRoom ? existingSameTab.joinNonce : undefined),
    lastHeartbeat: Date.now(),
  };

  clearLeaveBeaconMark(junctionId, session.joinNonce);
  inMemoryClaimedSession = session;

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {}

  // Broadcast claim to all other tabs
  const channel = getChannel();
  const event: TabSessionBusEvent = {
    type: "SESSION_CLAIMED",
    tabId: myTabId,
    junctionId,
    junctionName: session.junctionName,
    identity: resolvedIdentity,
    timestamp: Date.now(),
  };

  try {
    channel?.postMessage(event);
  } catch {}

  const refreshOwnHeartbeat = () => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const active = JSON.parse(raw) as ActiveTabSession;
        if (active && active.tabId === myTabId && active.junctionId === junctionId) {
          active.lastHeartbeat = Date.now();
          inMemoryClaimedSession = active;
          localStorage.setItem(STORAGE_KEY, JSON.stringify(active));
          return;
        }
        if (active && active.tabId !== myTabId && Date.now() - (active.lastHeartbeat || 0) <= HEARTBEAT_EXPIRY_MS) {
          // Another tab actively owns the session now
          inMemoryClaimedSession = null;
          if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
          }
          visibilityCleanup?.();
          visibilityCleanup = null;
          return;
        }
      }
      if (inMemoryClaimedSession && inMemoryClaimedSession.tabId === myTabId && inMemoryClaimedSession.junctionId === junctionId) {
        const refreshed = { ...inMemoryClaimedSession, lastHeartbeat: Date.now() };
        inMemoryClaimedSession = refreshed;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(refreshed));
      }
    } catch {}
  };

  // Start heartbeat interval
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(refreshOwnHeartbeat, HEARTBEAT_INTERVAL_MS);

  visibilityCleanup?.();
  const onWake = () => {
    if (document.visibilityState === "visible") {
      refreshOwnHeartbeat();
    }
  };
  document.addEventListener("visibilitychange", onWake);
  window.addEventListener("focus", refreshOwnHeartbeat);
  visibilityCleanup = () => {
    document.removeEventListener("visibilitychange", onWake);
    window.removeEventListener("focus", refreshOwnHeartbeat);
  };
}

/**
 * Release active voice session for this tab.
 */
export function releaseJunctionSession(junctionId?: string): void {
  if (typeof window === "undefined") return;
  const myTabId = getTabId();

  if (!junctionId || inMemoryClaimedSession?.junctionId === junctionId) {
    inMemoryClaimedSession = null;
  }

  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  visibilityCleanup?.();
  visibilityCleanup = null;

  const current = getActiveTabSession();
  if (current && current.tabId === myTabId) {
    if (!junctionId || current.junctionId === junctionId) {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {}

      const channel = getChannel();
      try {
        channel?.postMessage({
          type: "SESSION_RELEASED",
          tabId: myTabId,
          junctionId: current.junctionId,
          timestamp: Date.now(),
        });
      } catch {}
    }
  }
}

/**
 * Listen to cross-tab session events (takeovers, releases).
 */
export function listenToTabSessionEvents(callbacks: {
  onSuperseded: (event: TabSessionBusEvent & { type: "SESSION_CLAIMED" }) => void;
  onSessionReleased?: (event: TabSessionBusEvent & { type: "SESSION_RELEASED" }) => void;
}): () => void {
  if (typeof window === "undefined") return () => {};

  const myTabId = getTabId();
  const channel = getChannel();

  const handleMessage = (e: MessageEvent) => {
    const data = e.data as TabSessionBusEvent;
    if (!data || !data.type) return;

    if (data.type === "SESSION_CLAIMED") {
      if (data.tabId !== myTabId) {
        inMemoryClaimedSession = null;
        callbacks.onSuperseded(data);
      }
    } else if (data.type === "SESSION_RELEASED") {
      if (data.tabId !== myTabId) {
        callbacks.onSessionReleased?.(data);
      }
    }
  };

  const handleStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      if (!e.newValue) {
        callbacks.onSessionReleased?.({
          type: "SESSION_RELEASED",
          tabId: "unknown",
          timestamp: Date.now(),
        });
      } else {
        try {
          const session = JSON.parse(e.newValue) as ActiveTabSession;
          if (session && session.tabId !== myTabId) {
            inMemoryClaimedSession = null;
            callbacks.onSuperseded({
              type: "SESSION_CLAIMED",
              tabId: session.tabId,
              junctionId: session.junctionId,
              junctionName: session.junctionName,
              identity: session.identity,
              timestamp: Date.now(),
            });
          }
        } catch {}
      }
    }
  };

  channel?.addEventListener("message", handleMessage);
  window.addEventListener("storage", handleStorage);

  return () => {
    channel?.removeEventListener("message", handleMessage);
    window.removeEventListener("storage", handleStorage);
  };
}

