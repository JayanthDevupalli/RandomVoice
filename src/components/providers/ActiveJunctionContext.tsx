"use client";

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import { useRouter, usePathname } from "next/navigation";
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

interface ActiveJunctionContextType {
  activeJunctionId: string | null;
  setActiveJunctionId: (id: string | null) => void;
  isMinimized: boolean;
  setIsMinimized: (val: boolean) => void;
  minimize: () => void;
  maximize: () => void;
  leaveJunction: () => void;
  supersededNotice: string | null;
  dismissSupersededNotice: () => void;
}

const ActiveJunctionContext = createContext<ActiveJunctionContextType>({
  activeJunctionId: null,
  setActiveJunctionId: () => {},
  isMinimized: false,
  setIsMinimized: () => {},
  minimize: () => {},
  maximize: () => {},
  leaveJunction: () => {},
  supersededNotice: null,
  dismissSupersededNotice: () => {},
});

export function ActiveJunctionProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();

  const [activeJunctionId, setActiveJunctionIdState] = useState<string | null>(() => {
    if (typeof window !== "undefined") {
      try {
        const isJunctionPath = window.location.pathname.startsWith("/junction/");
        const stored = sessionStorage.getItem("yapclub_active_junction_id");

        // Verify if another tab is currently the active owner
        const activeCrossTab = getActiveTabSession();
        const myTabId = getTabId();

        // If another tab has claimed this session, this tab starts inactive
        if (activeCrossTab && activeCrossTab.tabId !== myTabId) {
          sessionStorage.removeItem("yapclub_active_junction_id");
          return null;
        }

        // Only restore active junction if user is actively on a /junction/ URL.
        // Non-junction pages must not resurrect killed/crashed sessions when the browser reopens.
        if (stored && isJunctionPath) {
          return stored;
        } else {
          sessionStorage.removeItem("yapclub_active_junction_id");
          return null;
        }
      } catch {
        return null;
      }
    }
    return null;
  });

  const [isMinimized, setIsMinimized] = useState<boolean>(false);
  const [supersededNotice, setSupersededNotice] = useState<string | null>(null);
  const activeJunctionIdRef = useRef<string | null>(activeJunctionId);
  activeJunctionIdRef.current = activeJunctionId;

  // Broadcast active junction status to GlobalPresenceProvider (covers minimized voice rooms)
  useEffect(() => {
    if (typeof window === "undefined") return;
    window.dispatchEvent(
      new CustomEvent("yapclub_activity_signal", {
        detail: { activeJunctionId },
      })
    );
  }, [activeJunctionId]);

  const dismissSupersededNotice = useCallback(() => {
    setSupersededNotice(null);
  }, []);

  // Listen to cross-tab session events (takeovers from new tabs)
  useEffect(() => {
    const unsubscribe = listenToTabSessionEvents({
      onSuperseded: (event) => {
        // Another browser tab claimed a junction session!
        if (activeJunctionIdRef.current) {
          const prevId = activeJunctionIdRef.current;
          setActiveJunctionIdState(null);
          setIsMinimized(false);
          if (typeof window !== "undefined") {
            sessionStorage.removeItem("yapclub_active_junction_id");
          }
          const roomLabel = event.junctionName && event.junctionName.trim() && event.junctionName !== "Junction"
            ? `"${event.junctionName}"`
            : "another tab";
          setSupersededNotice(
            `Voice call moved to ${roomLabel}. Audio in this tab has been disconnected.`
          );
        }
      },
      onSessionReleased: () => {
        // Cross-tab session was closed
      },
    });

    return () => unsubscribe();
  }, []);

  // Clear active junction on tab close or navigation away
  useEffect(() => {
    const handleUnload = () => {
      try {
        sessionStorage.removeItem("yapclub_active_junction_id");
        const junctionId = activeJunctionIdRef.current;
        // ONLY release the cross-tab session lock if THIS tab is the active owner!
        if (junctionId && isCurrentTabActiveOwner(junctionId)) {
          const myTabId = getTabId();
          const activeSession = getActiveTabSession();
          const identity = activeSession?.identity;
          if (
            identity &&
            identity !== "User" &&
            !hasLeaveBeaconBeenSent(junctionId, activeSession?.joinNonce)
          ) {
            markLeaveBeaconSent(junctionId, activeSession?.joinNonce);
            sendLeaveBeacon(junctionId, {
              action: "leave",
              identity,
              participantId: activeSession?.participantId,
              userId: activeSession?.userId,
              identities: activeSession?.identities,
              tabSessionId: myTabId,
              joinNonce: activeSession?.joinNonce,
            });
          }
          releaseJunctionSession(junctionId);
        }
      } catch {}
    };

    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted && typeof window !== "undefined") {
        if (window.location.pathname.startsWith("/junction/")) {
          const urlId = window.location.pathname.split("/junction/")[1]?.split("/")[0];
          if (urlId) {
            clearLeaveBeaconMark(urlId);
            sessionStorage.setItem("yapclub_active_junction_id", urlId);
            setActiveJunctionIdState(urlId);
          }
        } else {
          setActiveJunctionIdState(null);
        }
      }
    };

    window.addEventListener("pagehide", handleUnload);
    window.addEventListener("unload", handleUnload);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      window.removeEventListener("pagehide", handleUnload);
      window.removeEventListener("unload", handleUnload);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, []);

  const setActiveJunctionId = useCallback((id: string | null) => {
    setActiveJunctionIdState(id);
    if (typeof window !== "undefined") {
      if (id) {
        sessionStorage.setItem("yapclub_active_junction_id", id);
        claimJunctionSession(id, "User");
        setSupersededNotice(null);
      } else {
        sessionStorage.removeItem("yapclub_active_junction_id");
        releaseJunctionSession();
      }
    }
  }, []);

  const isMinimizingRef = React.useRef(false);

  // Minimize current active room and navigate to explorer or previous page
  const minimize = useCallback(() => {
    isMinimizingRef.current = true;
    setIsMinimized(true);
    if (pathname.startsWith("/junction/")) {
      router.push("/junctions");
    }
  }, [pathname, router]);

  // Maximize room back to full-screen stage
  const maximize = useCallback(() => {
    isMinimizingRef.current = false;
    setIsMinimized(false);
    if (activeJunctionId) {
      router.push(`/junction/${activeJunctionId}`);
    }
  }, [activeJunctionId, router]);

  // Completely leave the junction
  const leaveJunction = useCallback(() => {
    const leftId = activeJunctionId;
    isMinimizingRef.current = false;
    releaseJunctionSession(leftId || undefined);
    setActiveJunctionIdState(null);
    setIsMinimized(false);
    if (typeof window !== "undefined") {
      sessionStorage.removeItem("yapclub_active_junction_id");
      window.dispatchEvent(
        new CustomEvent("yapclub_junction_left", { detail: { junctionId: leftId } })
      );
    }
    if (pathname.startsWith("/junction/")) {
      router.replace("/junctions");
    }
  }, [pathname, router, activeJunctionId]);

  // Auto-sync minimization with current route:
  useEffect(() => {
    if (!activeJunctionId) return;

    if (!pathname.startsWith("/junction/")) {
      isMinimizingRef.current = false;
      if (!isMinimized) {
        setIsMinimized(true);
      }
    } else {
      // Whenever the user is on any junction room URL, ensure the room is un-minimized and fully visible
      if (isMinimized && !isMinimizingRef.current) {
        setIsMinimized(false);
      }
    }
  }, [pathname, activeJunctionId, isMinimized]);

  return (
    <ActiveJunctionContext.Provider
      value={{
        activeJunctionId,
        setActiveJunctionId,
        isMinimized,
        setIsMinimized,
        minimize,
        maximize,
        leaveJunction,
        supersededNotice,
        dismissSupersededNotice,
      }}
    >
      {children}
    </ActiveJunctionContext.Provider>
  );
}

export function useActiveJunction() {
  return useContext(ActiveJunctionContext);
}
