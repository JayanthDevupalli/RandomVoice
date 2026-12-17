"use client";

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from "react";
import { supabase } from "@/lib/supabase";
import { useGuestUser } from "@/hooks/useGuestUser";
import { generateRandomGuest } from "@/lib/guest-utils";

export type UserRole = "super_admin" | "admin" | "manager" | "user";

export interface HybridUser {
  id: string;
  name: string; // Friendly Shown Name (e.g. "Jay")
  username: string; // Unique handle (e.g. "devdallii")
  displayName?: string; // Display Name (e.g. "Jay")
  avatar: string;
  color: string;
  cardBgColor?: string;
  bio: string;
  isRegistered: boolean;
  role: UserRole;
  createdAt?: number;
  isBanned?: boolean;
  bannedReason?: string;
}

export interface UserContextType {
  user: HybridUser | null;
  isRegistered: boolean;
  hasCompletedOnboarding: boolean;
  isLoaded: boolean;
  signOut: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

function resolveUserRole(username?: string, dbRole?: string): UserRole {
  if (dbRole === "super_admin" || dbRole === "admin" || dbRole === "manager") {
    return dbRole;
  }
  return "user";
}

function recordPreviousGuestIdentity(explicitId?: string | null) {
  if (typeof window === "undefined") return;
  try {
    const candidates: string[] = [];
    if (typeof explicitId === "string" && explicitId.startsWith("guest_")) {
      candidates.push(explicitId);
    }
    const raw = localStorage.getItem("junction_guest_profile");
    if (raw) {
      const prevGuest = JSON.parse(raw);
      for (const v of [prevGuest?.id, prevGuest?.username]) {
        if (typeof v === "string" && v.startsWith("guest_")) {
          candidates.push(v);
        }
      }
    }
    if (candidates.length === 0) return;

    const existingRaw = sessionStorage.getItem("yapclub_prev_guest_ids");
    const existingList: string[] = existingRaw ? JSON.parse(existingRaw) : [];
    const merged = Array.from(new Set([...existingList, ...candidates]));
    sessionStorage.setItem("yapclub_prev_guest_ids", JSON.stringify(merged));
  } catch {}
}

function buildHybridUserFromProfile(profile: any): {
  hybridUser: HybridUser;
  displayName: string;
  cardBg: string;
} {
  const cardBg = (profile.card_bg_color && profile.card_bg_color !== "#465B73")
    ? profile.card_bg_color
    : (profile.social_links?.card_bg_color || profile.card_bg_color || "#465B73");

  const rawRole = profile.role || profile.social_links?.role;
  const userRole = resolveUserRole(profile.username, rawRole);
  const isUserBanned = userRole === "super_admin" ? false : Boolean(profile.is_banned ?? profile.social_links?.is_banned);
  const userBannedReason = profile.banned_reason || profile.social_links?.banned_reason || undefined;
  const displayName = profile.display_name || profile.social_links?.display_name || profile.username;
  const parsedCreatedAt = profile.created_at ? Date.parse(profile.created_at) : NaN;

  return {
    hybridUser: {
      id: profile.id,
      name: displayName,
      username: profile.username,
      displayName: displayName,
      avatar: profile.avatar,
      color: "#6366F1",
      cardBgColor: cardBg,
      bio: profile.bio || "",
      isRegistered: true,
      role: userRole,
      createdAt: Number.isFinite(parsedCreatedAt) ? parsedCreatedAt : undefined,
      isBanned: isUserBanned,
      bannedReason: userBannedReason,
    },
    displayName,
    cardBg,
  };
}

async function fetchProfileWithRetry(userId: string, maxAttempts = 1, delayMs = 300): Promise<any | null> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .maybeSingle();

    if (profile) return profile;
    if (attempt < maxAttempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return null;
}

function syncGuestStorageWithProfile(profile: any, displayName: string, cardBg: string) {
  if (typeof window === "undefined") return;
  try {
    // Preserve any prior guest_ IDs so the next room join can atomically replace them
    recordPreviousGuestIdentity();
    const syncGuest = {
      id: profile.id,
      name: profile.username || displayName,
      username: profile.username,
      displayName: displayName,
      avatar: profile.avatar || "sparkles",
      color: "#6366F1",
      cardBgColor: cardBg,
      bio: profile.bio || "",
    };
    localStorage.setItem("junction_guest_profile", JSON.stringify(syncGuest));
    localStorage.setItem("junction_onboarding_completed", "true");
    window.dispatchEvent(
      new CustomEvent("yapclub_guest_profile_sync", { detail: { guest: syncGuest, onboarded: true } })
    );
  } catch (e) {
    console.warn("Failed to sync guest storage with profile:", e);
  }
}

const UserContext = createContext<UserContextType | null>(null);

export function UserProvider({ children }: { children: React.ReactNode }) {
  const { guest, hasCompletedOnboarding, isLoaded: guestLoaded } = useGuestUser();
  const [user, setUser] = useState<HybridUser | null>(null);
  const [isAuthLoaded, setIsAuthLoaded] = useState(false);

  useEffect(() => {
    let mounted = true;

    async function checkAuth() {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        
        if (session?.user) {
          const profile = await fetchProfileWithRetry(session.user.id, 3, 250);

          if (profile && mounted) {
            const { hybridUser, displayName, cardBg } = buildHybridUserFromProfile(profile);
            setUser(hybridUser);

            // Ensure guest local storage and sync events strictly align with registered account identity
            syncGuestStorageWithProfile(profile, displayName, cardBg);
          }
        } else {
          // User is logged out / guest.
          // If localStorage still holds a registered profile ID (not a guest_ ID) from an expired session, reset to a fresh guest.
          try {
            const raw = localStorage.getItem("junction_guest_profile");
            if (raw) {
              const parsed = JSON.parse(raw);
              if (parsed?.id && !String(parsed.id).startsWith("guest_")) {
                const freshGuest = generateRandomGuest();
                localStorage.setItem("junction_guest_profile", JSON.stringify(freshGuest));
                window.dispatchEvent(
                  new CustomEvent("yapclub_guest_profile_sync", { detail: { guest: freshGuest, onboarded: true } })
                );
              }
            }
          } catch {}
        }
      } catch (err) {
        console.warn("Failed to check auth in UserProvider:", err);
      } finally {
        if (mounted) setIsAuthLoaded(true);
      }
    }

    checkAuth();

    // Listen for auth changes (e.g. login/logout)
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') && session?.user) {
        try {
          // Retry briefly during sign-up since Supabase fires SIGNED_IN before profiles.insert() completes
          const profile = await fetchProfileWithRetry(session.user.id, 6, 300);

          if (profile && mounted) {
            const { hybridUser, displayName, cardBg } = buildHybridUserFromProfile(profile);
            setUser(hybridUser);

            // Immediately synchronize guest profile cache so legacy guest callers receive registered identity
            syncGuestStorageWithProfile(profile, displayName, cardBg);
          }
        } catch (err) {
          console.warn("Error fetching profile on auth state change:", err);
        }
      } else if (event === "SIGNED_OUT") {
        if (mounted) {
          setUser(null);
          const newGuest = generateRandomGuest();
          try {
            localStorage.setItem("junction_guest_profile", JSON.stringify(newGuest));
          } catch {}
          window.dispatchEvent(
            new CustomEvent("yapclub_guest_profile_sync", { detail: { guest: newGuest, onboarded: true } })
          );
        }
      }
    });

    // Real-time broadcast listener for instant cross-tab / cross-window user updates
    const existingBroadcast = supabase.getChannels().find(
      (c) => c.topic === "realtime:user_updates_broadcast" || c.topic === "user_updates_broadcast"
    );
    if (existingBroadcast) {
      supabase.removeChannel(existingBroadcast);
    }

    const broadcastChannel = supabase
      .channel("user_updates_broadcast")
      .on("broadcast", { event: "profile_updated" }, (msg: any) => {
        if (!mounted || !msg?.payload) return;
        const { targetUserId, targetUsername, newRole, isBanned, displayName, newUsername, avatar, cardBgColor } = msg.payload;
        setUser((prev) => {
          if (!prev) return prev;
          const match = (targetUserId && prev.id === targetUserId) ||
                        (targetUsername && prev.username.toLowerCase() === targetUsername.toLowerCase());
          if (!match) return prev;
          return {
            ...prev,
            username: newUsername !== undefined ? newUsername : prev.username,
            name: displayName !== undefined ? displayName : prev.name,
            displayName: displayName !== undefined ? displayName : prev.displayName,
            avatar: avatar !== undefined ? avatar : prev.avatar,
            cardBgColor: cardBgColor !== undefined ? cardBgColor : prev.cardBgColor,
            role: newRole || prev.role,
            isBanned: isBanned !== undefined ? isBanned : prev.isBanned,
          };
        });
      })
      .subscribe();

    const handleLocalProfileUpdate = (e: any) => {
      const updatedDisplayName = e?.detail?.displayName;
      const updatedAvatar = e?.detail?.avatar;
      const updatedUsername = e?.detail?.username;
      const updatedCardBgColor = e?.detail?.cardBgColor;
      if (updatedDisplayName || updatedAvatar || updatedUsername || updatedCardBgColor) {
        setUser((prev) => {
          if (!prev) return prev;
          const next = {
            ...prev,
            ...(updatedUsername ? { username: updatedUsername } : {}),
            ...(updatedDisplayName ? { name: updatedDisplayName, displayName: updatedDisplayName } : {}),
            ...(updatedAvatar ? { avatar: updatedAvatar } : {}),
            ...(updatedCardBgColor ? { cardBgColor: updatedCardBgColor } : {}),
          };
          if (prev.isRegistered) {
            syncGuestStorageWithProfile(
              {
                id: next.id,
                username: next.username,
                avatar: next.avatar,
                bio: next.bio,
              },
              next.displayName || next.name || next.username,
              next.cardBgColor || "#465B73"
            );
          }
          return next;
        });
      }
    };
    window.addEventListener("yapclub_profile_updated", handleLocalProfileUpdate);

    return () => {
      mounted = false;
      subscription.unsubscribe();
      window.removeEventListener("yapclub_profile_updated", handleLocalProfileUpdate);
      supabase.removeChannel(broadcastChannel);
    };
  }, []);

  // Capture in-memory guest_ ID when upgrading to a registered user so rooms can replace it atomically
  useEffect(() => {
    if (user?.isRegistered && guest?.id && guest.id.startsWith("guest_")) {
      recordPreviousGuestIdentity(guest.id);
    }
  }, [user?.isRegistered, guest?.id]);

  // Targeted Real-time subscription to update profile & ban status strictly for the active user
  useEffect(() => {
    if (!user?.id || !user.isRegistered) return;

    // Use a unique channel ID with random suffix to avoid collision with any previous or concurrent channel
    const channelId = `user_profile_${user.id}_${Math.random().toString(36).substring(2, 9)}`;

    const profileChannel = supabase
      .channel(channelId)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "profiles",
          filter: `id=eq.${user.id}`,
        },
        (payload: any) => {
          const updated = payload.new;
          if (!updated) return;
          setUser((prev) => {
            if (!prev || prev.id !== updated.id) return prev;
            const cardBg =
              updated.card_bg_color && updated.card_bg_color !== "#465B73"
                ? updated.card_bg_color
                : updated.social_links?.card_bg_color || updated.card_bg_color || "#465B73";

            const rawRole = updated.role || updated.social_links?.role;
            const userRole = resolveUserRole(updated.username, rawRole);
            const isUserBanned =
              userRole === "super_admin"
                ? false
                : Boolean(updated.is_banned ?? updated.social_links?.is_banned);
            const userBannedReason =
              updated.banned_reason || updated.social_links?.banned_reason || undefined;
            const displayName = updated.display_name || updated.social_links?.display_name || updated.username;
            const updatedCreatedAt = updated.created_at ? Date.parse(updated.created_at) : NaN;

            syncGuestStorageWithProfile(updated, displayName, cardBg);

            return {
              ...prev,
              name: displayName,
              username: updated.username,
              displayName: displayName,
              avatar: updated.avatar,
              cardBgColor: cardBg,
              bio: updated.bio || "",
              role: userRole,
              createdAt: Number.isFinite(updatedCreatedAt) ? updatedCreatedAt : prev.createdAt,
              isBanned: isUserBanned,
              bannedReason: userBannedReason,
            };
          });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(profileChannel);
    };
  }, [user?.id, user?.isRegistered]);

  const refreshUser = useCallback(async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        const profile = await fetchProfileWithRetry(session.user.id, 4, 250);

        if (profile) {
          const { hybridUser, displayName, cardBg } = buildHybridUserFromProfile(profile);
          setUser(hybridUser);
          syncGuestStorageWithProfile(profile, displayName, cardBg);
        }
      }
    } catch (e) {
      console.warn("Failed to refresh user:", e);
    }
  }, []);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    setUser(null);
    const newGuest = generateRandomGuest();
    try {
      localStorage.setItem("junction_guest_profile", JSON.stringify(newGuest));
    } catch {}
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("yapclub_guest_profile_sync", { detail: { guest: newGuest, onboarded: true } })
      );
    }
  }, []);

  const isLoaded = guestLoaded && isAuthLoaded;

  const activeProfile: HybridUser | null = useMemo(() => {
    if (user) return user;
    if (guest) {
      return {
        id: guest.id,
        name: guest.displayName || guest.name,
        username: guest.username || guest.name.toLowerCase().replace(/\s+/g, ""),
        displayName: guest.displayName || guest.name,
        avatar: guest.avatar || "zap",
        color: guest.color || "#6366F1",
        cardBgColor: guest.cardBgColor || "#465B73",
        bio: "",
        isRegistered: false,
        role: "user" as UserRole,
        isBanned: false,
      };
    }
    return null;
  }, [user, guest]);

  const value = useMemo(
    () => ({
      user: activeProfile,
      isRegistered: user !== null,
      hasCompletedOnboarding,
      isLoaded,
      signOut,
      refreshUser,
    }),
    [activeProfile, user, hasCompletedOnboarding, isLoaded, signOut, refreshUser]
  );

  return <UserContext.Provider value={value}>{children}</UserContext.Provider>;
}

export function useUser(): UserContextType {
  const context = useContext(UserContext);
  if (!context) {
    return {
      user: null,
      isRegistered: false,
      hasCompletedOnboarding: false,
      isLoaded: false,
      signOut: async () => {},
      refreshUser: async () => {},
    };
  }
  return context;
}
