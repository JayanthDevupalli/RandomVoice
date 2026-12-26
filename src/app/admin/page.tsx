"use client";

import { useEffect, useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useUser, UserRole } from "@/hooks/useUser";
import { Navbar } from "@/components/layout/Navbar";
import { UserAvatar } from "@/components/ui/UserAvatar";
import {
  Shield,
  ShieldCheck,
  ShieldAlert,
  Crown,
  Ban,
  Trash2,
  Lock,
  Unlock,
  Radio,
  Users,
  Search,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Sparkles,
  ExternalLink,
  Info,
  Edit3,
  Wrench,
  Power,
  Eye,
  EyeOff,
  ChevronDown,
  ChevronUp,
  X,
  Flag,
  Filter,
  SlidersHorizontal,
  MessageCircle,
  Phone,
  Compass,
  User as UserIcon,
  Mic,
  MicOff,
  Link2,
} from "lucide-react";
import Link from "next/link";
import { useMaintenanceMode } from "@/hooks/useMaintenanceMode";
import { useGlobalPresence } from "@/components/providers/GlobalPresenceProvider";
import {
  UserReportRecord,
  UserActivityStatus,
  GuestIdentityLinkRecord,
  RegisteredAltPair,
  UserLinkedSummary,
} from "@/lib/types";
import { GuestsLinksTab, IdentityLinksStats } from "@/components/admin/GuestsLinksTab";
import { AdminSelect } from "@/components/admin/AdminSelect";

interface AdminUserRecord {
  id: string;
  username: string;
  displayName?: string;
  avatar: string;
  bio?: string;
  card_bg_color?: string;
  role: UserRole;
  is_banned: boolean;
  banned_reason?: string;
  created_at?: string;
  last_seen_at?: string | null;
  current_junction_id?: string | null;
  last_activity?: Exclude<UserActivityStatus, "offline"> | null;
  last_activity_at?: string | null;
  device_count?: number;
  linked_banned_alt?: boolean;
}

interface AdminRoomRecord {
  id: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  isCustom?: boolean;
  isLocked?: boolean;
  creatorId?: string;
  currentCount: number;
  maxParticipants: number;
  participants: Array<{
    id?: string;
    identity: string;
    username?: string;
    name: string;
    avatar: string;
    role: string;
    isMuted?: boolean;
    isSpeaking?: boolean;
    reportedBy?: string[];
  }>;
  createdAt: number;
  bannedIdentities?: string[];
}

interface ResolvedUserPresence {
  status: UserActivityStatus;
  label: string;
  shortLabel: string;
  roomId?: string | null;
  roomName?: string | null;
  isLockedRoom?: boolean;
  isSpeaking?: boolean;
  isMuted?: boolean;
  source: "room" | "realtime" | "heartbeat" | "offline";
}

export default function AdminPortalPage() {
  const router = useRouter();
  const { user, isLoaded, isRegistered } = useUser();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const [activeTab, setActiveTab] = useState<"users" | "rooms" | "desk" | "links" | "stats">("users");
  const [users, setUsers] = useState<AdminUserRecord[]>([]);
  const [rooms, setRooms] = useState<AdminRoomRecord[]>([]);
  const [reports, setReports] = useState<UserReportRecord[]>([]);
  const [guestLinks, setGuestLinks] = useState<GuestIdentityLinkRecord[]>([]);
  const [registeredAlts, setRegisteredAlts] = useState<RegisteredAltPair[]>([]);
  const [userLinkSummaries, setUserLinkSummaries] = useState<Record<string, UserLinkedSummary>>({});
  const [linkStats, setLinkStats] = useState<IdentityLinksStats>({
    totalGuests: 0,
    inRoomGuests: 0,
    highMatches: 0,
    mediumMatches: 0,
    lowMatches: 0,
    unlinkedGuests: 0,
    altPairs: 0,
    sameRoomConflicts: 0,
  });
  const [linksMigrationRequired, setLinksMigrationRequired] = useState(false);
  const [linksWindow, setLinksWindow] = useState<"24h" | "7d" | "30d">("7d");
  const [linksFilter, setLinksFilter] = useState<"all" | "in_room" | "high" | "medium" | "low" | "unlinked" | "alts">("all");
  const [linksSearch, setLinksSearch] = useState("");
  const [isLoadingLinks, setIsLoadingLinks] = useState(false);
  const [isLoadingData, setIsLoadingData] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [toastMessage, setToastMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Filters
  const [userSearch, setUserSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | UserRole>("all");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "online" | "in_room" | "in_chat" | "in_call" | "offline" | "active" | "suspended"
  >("all");
  const [userSort, setUserSort] = useState<"live" | "newest" | "name">("live");
  const { onlineUserIds, onlineUserPresence } = useGlobalPresence();
  const [blockDeviceAndIp, setBlockDeviceAndIp] = useState(true);
  const [roomFilter, setRoomFilter] = useState<"all" | "active" | "locked" | "public">("all");
  const [roomSearch, setRoomSearch] = useState("");
  const [deskSubFilter, setDeskSubFilter] = useState<"all" | "platform" | "rooms" | "reports">("all");
  const [reportFilter, setReportFilter] = useState<"all" | "pending" | "resolved" | "dismissed">("all");
  const [deskSearch, setDeskSearch] = useState("");
  const [isActioningReport, setIsActioningReport] = useState<string | null>(null);
  const [isSanitizingBans, setIsSanitizingBans] = useState(false);
  const [unlockingRoomId, setUnlockingRoomId] = useState<string | null>(null);

  // Confirmation Modals
  const [pendingAction, setPendingAction] = useState<{
    type: "role_change" | "toggle_ban" | "delete_user" | "delete_room";
    targetId: string;
    targetName: string;
    newRole?: UserRole;
    newBanState?: boolean;
    linkedReportId?: string;
  } | null>(null);
  const [isSubmittingAction, setIsSubmittingAction] = useState(false);
  const [banReasonInput, setBanReasonInput] = useState("Violation of community guidelines");

  // Display Name Edit Modal
  const [pendingNameEdit, setPendingNameEdit] = useState<{
    targetId: string;
    targetUsername: string;
    currentDisplayName: string;
  } | null>(null);
  const [newDisplayNameInput, setNewDisplayNameInput] = useState("");
  const [isSavingName, setIsSavingName] = useState(false);

  // Determine permissions - strictly require registered authenticated user with verified role
  const isMainAdmin = Boolean(isRegistered && user && user.role === "super_admin");
  const isStaffAdmin = Boolean(isRegistered && user && user.role === "admin");
  const isManager = Boolean(isRegistered && user && user.role === "manager");
  const hasAdminAccess = isMainAdmin || isStaffAdmin || isManager;

  // Platform suspension clearance: Admins and Main Admin only. Managers cannot suspend platform accounts.
  const canSuspendPlatformUser = (target: AdminUserRecord) => {
    if (target.role === "super_admin") return false;
    if (target.role === "admin") return isMainAdmin;
    return isMainAdmin || isStaffAdmin;
  };

  // Maintenance Mode hook & local state
  const {
    isMaintenance,
    maintenanceData,
    isUpdating: isMaintenanceUpdating,
    toggleMaintenance,
  } = useMaintenanceMode();

  const [maintenanceMessageInput, setMaintenanceMessageInput] = useState("");
  const [maintenanceTitleInput, setMaintenanceTitleInput] = useState("");
  const [isEditingMaintenanceMsg, setIsEditingMaintenanceMsg] = useState(false);
  const [showMaintenancePreview, setShowMaintenancePreview] = useState(false);

  useEffect(() => {
    if (maintenanceData) {
      setMaintenanceMessageInput(maintenanceData.message || "");
      setMaintenanceTitleInput(maintenanceData.title || "");
    }
  }, [maintenanceData]);

  const handleToggleMaintenance = async (nextState: boolean) => {
    if (!isMainAdmin) {
      showToast("error", "Only Main Admin (jayanthadmin) has clearance to toggle maintenance mode.");
      return;
    }

    const res = await toggleMaintenance(nextState, maintenanceMessageInput, maintenanceTitleInput);
    if (res.success) {
      showToast(
        "success",
        nextState
          ? "⚠️ Platform Maintenance Mode ACTIVATED across the entire website!"
          : "✅ Maintenance Mode turned OFF. Normal platform operations restored."
      );
    } else {
      showToast("error", res.error || "Failed to toggle maintenance mode");
    }
  };

  const handleSaveMaintenanceAnnouncement = async () => {
    if (!isMainAdmin) {
      showToast("error", "Only Main Admin can update announcements.");
      return;
    }
    const res = await toggleMaintenance(isMaintenance, maintenanceMessageInput, maintenanceTitleInput);
    if (res.success) {
      showToast("success", "Maintenance announcement updated!");
      setIsEditingMaintenanceMsg(false);
    } else {
      showToast("error", res.error || "Failed to update announcement");
    }
  };

  const handleResetMaintenanceDefault = () => {
    setMaintenanceTitleInput("Maintenance in Progress");
    setMaintenanceMessageInput("Platform updates in progress. Voice rooms & features remain active!");
  };

  const showToast = (type: "success" | "error", text: string) => {
    setToastMessage({ type, text });
    setTimeout(() => {
      setToastMessage(null);
    }, 4000);
  };

  const getAuthHeaders = async () => {
    const { data: { session } } = await supabase.auth.getSession();
    return {
      "Content-Type": "application/json",
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
      ...(user?.name ? { "x-requester-username": user.name } : {}),
      ...(user?.username ? { "x-requester-username": user.username } : {}),
      ...(user?.role ? { "x-requester-role": user.role } : {}),
    };
  };

  const fetchIdentityLinks = async (windowOverride?: "24h" | "7d" | "30d") => {
    if (!isMainAdmin) return;
    setIsLoadingLinks(true);
    try {
      const headers = await getAuthHeaders();
      const targetWindow = windowOverride || linksWindow;
      const res = await fetch(`/api/admin/identity-links?window=${targetWindow}`, {
        headers,
        cache: "no-store",
      });
      if (res.ok) {
        const data = await res.json();
        setGuestLinks(data.guests || []);
        setRegisteredAlts(data.registeredAlts || []);
        setUserLinkSummaries(data.userSummaries || {});
        if (data.stats) setLinkStats(data.stats);
        setLinksMigrationRequired(Boolean(data.migrationRequired));
      }
    } catch (e) {
      console.error("Failed to load identity links:", e);
    } finally {
      setIsLoadingLinks(false);
    }
  };

  const fetchData = async () => {
    setIsRefreshing(true);
    try {
      const headers = await getAuthHeaders();
      const [usersRes, roomsRes, reportsRes] = await Promise.all([
        fetch("/api/admin/users", { headers, cache: "no-store" }),
        fetch("/api/admin/rooms", { headers, cache: "no-store" }),
        fetch("/api/admin/reports", { headers, cache: "no-store" }),
      ]);

      if (usersRes.ok) {
        const uData = await usersRes.json();
        setUsers(uData.users || []);
      } else {
        const errData = await usersRes.json().catch(() => ({}));
        showToast("error", errData.error || "Failed to load user list");
      }
      if (roomsRes.ok) {
        const rData = await roomsRes.json();
        setRooms(rData.rooms || []);
      }
      if (reportsRes.ok) {
        const repData = await reportsRes.json();
        setReports(repData.reports || []);
      }
      if (isMainAdmin) {
        fetchIdentityLinks();
      }
    } catch (e) {
      console.error("Failed to load admin data:", e);
      showToast("error", "Failed to fetch platform data");
    } finally {
      setIsLoadingData(false);
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    if (!isLoaded) return;
    if (!user || !isRegistered || !hasAdminAccess) {
      return;
    }
    fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded, user?.id, hasAdminAccess, isRegistered]);

  // Handle Role Change
  const handleRoleChange = async (targetUserId: string, newRole: UserRole) => {
    if (newRole === "admin" && !isMainAdmin) {
      showToast("error", "Only Main Admin (jayanthadmin) can appoint Admins.");
      return;
    }

    setPendingAction(null);

    const prevUsers = [...users];
    setUsers((prev) =>
      prev.map((u) => (u.id === targetUserId ? { ...u, role: newRole } : u))
    );
    showToast("success", `Role updated to ${newRole}`);

    try {
      setIsSubmittingAction(true);
      const headers = await getAuthHeaders();
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          targetUserId,
          action: "set_role",
          role: newRole,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to update role");
      }
    } catch (err: any) {
      setUsers(prevUsers);
      showToast("error", err.message || "Failed to update role");
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Handle Ban / Unban (wait for server confirmation before showing success or closing modal)
  const handleToggleBan = async (targetUserId: string, shouldBan: boolean, reason?: string) => {
    if (isSubmittingAction) return;

    const targetUser = users.find((u) => u.id === targetUserId);
    const targetUsername = targetUser?.username?.toLowerCase();

    try {
      setIsSubmittingAction(true);
      const headers = await getAuthHeaders();
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers,
        cache: "no-store",
        body: JSON.stringify({
          targetUserId,
          action: "toggle_ban",
          isBanned: shouldBan,
          bannedReason: reason,
          blockDeviceAndIp: shouldBan ? blockDeviceAndIp : false,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to toggle ban status");
      }

      const confirmedBanned = typeof data.is_banned === "boolean" ? data.is_banned : shouldBan;

      setUsers((prev) =>
        prev.map((u) =>
          u.id === targetUserId
            ? {
                ...u,
                is_banned: confirmedBanned,
                banned_reason: confirmedBanned ? (data.banned_reason || reason) : undefined,
                linked_banned_alt: confirmedBanned ? u.linked_banned_alt : false,
              }
            : u
        )
      );

      if (targetUsername) {
        setRooms((prev) =>
          prev.map((r) => ({
            ...r,
            bannedIdentities: (r.bannedIdentities || []).filter(
              (b) => (b || "").trim().toLowerCase() !== targetUsername
            ),
          }))
        );
      }

      const linkedReportId = pendingAction?.linkedReportId;
      setPendingAction(null);
      if (confirmedBanned && linkedReportId) {
        await handleUpdateReportStatus(linkedReportId, "resolved");
      }
      showToast(
        "success",
        data.message || (confirmedBanned ? "User account suspended" : "User suspension lifted")
      );
    } catch (err: any) {
      showToast("error", err.message || "Failed to update ban status");
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Handle Display Name Update
  const handleUpdateDisplayName = async (targetUserId: string, newDisplayName: string) => {
    const trimmed = newDisplayName.trim();
    if (!trimmed) {
      showToast("error", "Display name cannot be empty");
      return;
    }

    setPendingNameEdit(null);

    const prevUsers = [...users];
    setUsers((prev) =>
      prev.map((u) => (u.id === targetUserId ? { ...u, displayName: trimmed } : u))
    );
    showToast("success", `Shown name updated to "${trimmed}"`);

    try {
      setIsSubmittingAction(true);
      const headers = await getAuthHeaders();
      const res = await fetch("/api/admin/users", {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          targetUserId,
          action: "update_display_name",
          displayName: trimmed,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to update shown name");
      }
    } catch (err: any) {
      setUsers(prevUsers);
      showToast("error", err.message || "Failed to update shown name");
    } finally {
      setIsSavingName(false);
    }
  };

  // Handle User Account Deletion
  const handleDeleteUser = async (targetUserId: string) => {
    setIsSubmittingAction(true);
    try {
      setIsSubmittingAction(true);
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/admin/users?targetUserId=${encodeURIComponent(targetUserId)}`,
        { method: "DELETE", headers }
      );

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete user");
      }

      showToast("success", data.message || "User account deleted");
      setUsers((prev) => prev.filter((u) => u.id !== targetUserId));
      setPendingAction(null);
    } catch (err: any) {
      showToast("error", err.message);
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Handle Room Deletion
  const handleDeleteRoom = async (junctionId: string) => {
    setIsSubmittingAction(true);
    try {
      setIsSubmittingAction(true);
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/admin/rooms?junctionId=${encodeURIComponent(junctionId)}`,
        { method: "DELETE", headers }
      );

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to terminate room");
      }

      showToast("success", "Room terminated successfully");
      setRooms((prev) => prev.filter((r) => r.id !== junctionId));
      setPendingAction(null);
    } catch (err: any) {
      showToast("error", err.message);
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Handle Room Unlock (Super Admin & Admin Clearance)
  const handleUnlockRoom = async (junctionId: string) => {
    if (unlockingRoomId) return;
    setUnlockingRoomId(junctionId);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/admin/rooms", {
        method: "PATCH",
        headers: {
          ...headers,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          junctionId,
          isLocked: false,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to unlock room");
      }

      showToast("success", "Room unlocked successfully");
      setRooms((prev) =>
        prev.map((r) => (r.id === junctionId ? { ...r, isLocked: false } : r))
      );
    } catch (err: any) {
      showToast("error", err.message || "Failed to unlock room");
    } finally {
      setUnlockingRoomId(null);
    }
  };

  // Handle Room-Level Unban
  const handleRoomUnban = async (roomId: string, targetIdentity: string) => {
    try {
      const res = await fetch(`/api/junctions/${roomId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "moderate",
          modAction: "unban",
          targetIdentity,
          moderatorIdentity: user?.username || user?.name || "admin",
          moderatorUserId: user?.id,
          requesterRole: user?.role,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to unban from room");
      }
      setRooms((prev) =>
        prev.map((r) =>
          r.id === roomId
            ? {
                ...r,
                bannedIdentities: (r.bannedIdentities || []).filter(
                  (b) => (b || "").trim().toLowerCase() !== targetIdentity.trim().toLowerCase()
                ),
              }
            : r
        )
      );
      showToast("success", `Unbanned @${targetIdentity} from room`);
    } catch (err: any) {
      showToast("error", err.message || "Failed to unban from room");
    }
  };

  // Moderation Desk: Platform Banned or Device-Blocked Users
  const platformBannedUsers = useMemo(() => {
    return users.filter((u) => u.is_banned || u.linked_banned_alt);
  }, [users]);

  // Fast lookup set of platform-suspended usernames
  const platformBannedUsernames = useMemo(() => {
    const set = new Set<string>();
    users.forEach((u) => {
      if (u.is_banned && u.username) {
        set.add(u.username.toLowerCase());
      }
    });
    return set;
  }, [users]);

  // Moderation Desk: Room-level bans grouped by user identity
  // STRICT POLICY: Users who are platform-suspended are excluded because they are already blocked platform-wide.
  const groupedRoomBans = useMemo(() => {
    const map = new Map<
      string,
      {
        bannedIdentity: string;
        user?: AdminUserRecord;
        rooms: Array<{ roomId: string; roomName: string; roomCategory: string }>;
      }
    >();

    rooms.forEach((r) => {
      (r.bannedIdentities || []).forEach((b) => {
        const cleanB = (b || "").trim();
        if (!cleanB) return;
        const lowerB = cleanB.toLowerCase();

        // Exclude accounts that are already platform-suspended
        if (platformBannedUsernames.has(lowerB)) {
          return;
        }

        if (!map.has(lowerB)) {
          const matchedUser = users.find(
            (u) => (u.username || "").toLowerCase() === lowerB || (u.displayName || "").toLowerCase() === lowerB
          );
          map.set(lowerB, {
            bannedIdentity: cleanB,
            user: matchedUser,
            rooms: [],
          });
        }

        const entry = map.get(lowerB)!;
        if (!entry.rooms.some((existing) => existing.roomId === r.id)) {
          entry.rooms.push({
            roomId: r.id,
            roomName: r.name,
            roomCategory: r.category,
          });
        }
      });
    });

    return Array.from(map.values());
  }, [rooms, users, platformBannedUsernames]);

  // Handle Room-Level Unban across ALL rooms for an identity
  const handleRoomUnbanAll = async (targetIdentity: string, roomIds: string[]) => {
    try {
      showToast("success", `Unbanning @${targetIdentity} from ${roomIds.length} room${roomIds.length > 1 ? "s" : ""}...`);
      setRooms((prev) =>
        prev.map((r) =>
          roomIds.includes(r.id)
            ? {
                ...r,
                bannedIdentities: (r.bannedIdentities || []).filter(
                  (b) => (b || "").trim().toLowerCase() !== targetIdentity.trim().toLowerCase()
                ),
              }
            : r
        )
      );

      await Promise.allSettled(
        roomIds.map((roomId) =>
          fetch(`/api/junctions/${roomId}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "moderate",
              modAction: "unban",
              targetIdentity,
              moderatorIdentity: user?.username || user?.name || "admin",
              moderatorUserId: user?.id,
              requesterRole: user?.role,
            }),
          })
        )
      );
      showToast("success", `Successfully unbanned @${targetIdentity} from all rooms!`);
    } catch (err: any) {
      showToast("error", err.message || "Failed to unban from all rooms");
    }
  };

  // One-click utility to scrub any stale room bans belonging to platform-suspended users across all junctions
  const handleSanitizeStaleRoomBans = async () => {
    try {
      setIsSanitizingBans(true);
      showToast("success", "Sanitizing room bans across all junctions...");

      const roomsToClean = rooms.filter((r) =>
        (r.bannedIdentities || []).some((b) => platformBannedUsernames.has((b || "").trim().toLowerCase()))
      );

      if (roomsToClean.length === 0) {
        showToast("success", "All junction ban lists are 100% clean and synchronized!");
        return;
      }

      for (const r of roomsToClean) {
        const staleIdentities = (r.bannedIdentities || []).filter((b) =>
          platformBannedUsernames.has((b || "").trim().toLowerCase())
        );
        for (const identity of staleIdentities) {
          await fetch(`/api/junctions/${r.id}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "moderate",
              modAction: "unban",
              targetIdentity: identity,
              moderatorIdentity: user?.username || user?.name || "admin",
              moderatorUserId: user?.id,
              requesterRole: user?.role,
            }),
          });
        }
      }

      setRooms((prev) =>
        prev.map((r) => ({
          ...r,
          bannedIdentities: (r.bannedIdentities || []).filter(
            (b) => !platformBannedUsernames.has((b || "").trim().toLowerCase())
          ),
        }))
      );
      showToast("success", `Sanitized room bans across ${roomsToClean.length} room${roomsToClean.length > 1 ? "s" : ""}!`);
    } catch (err: any) {
      showToast("error", err.message || "Failed to sanitize room bans");
    } finally {
      setIsSanitizingBans(false);
    }
  };

  // Moderation Desk: Report Actions (verify DB persistence from server response)
  const handleUpdateReportStatus = async (reportId: string, status: "pending" | "resolved" | "dismissed") => {
    try {
      setIsActioningReport(reportId);
      const headers = await getAuthHeaders();
      const res = await fetch("/api/admin/reports", {
        method: "PATCH",
        headers,
        cache: "no-store",
        body: JSON.stringify({ reportId, status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to update report status");
      }
      const confirmedStatus: "pending" | "resolved" | "dismissed" = data.status || status;
      const confirmedUpdatedAt: number = typeof data.updatedAt === "number" ? data.updatedAt : Date.now();
      setReports((prev) =>
        prev.map((r) =>
          r.id === reportId
            ? { ...r, status: confirmedStatus, updatedAt: confirmedUpdatedAt }
            : r
        )
      );
      showToast("success", `Report marked as ${confirmedStatus}`);
    } catch (err: any) {
      showToast("error", err.message || "Failed to update report");
    } finally {
      setIsActioningReport(null);
    }
  };

  const handleDeleteReport = async (reportId: string) => {
    try {
      setIsActioningReport(reportId);
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/admin/reports?reportId=${encodeURIComponent(reportId)}`, {
        method: "DELETE",
        headers,
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to delete report");
      }
      setReports((prev) => prev.filter((r) => r.id !== reportId));
      showToast("success", "Report permanently removed from desk");
    } catch (err: any) {
      showToast("error", err.message || "Failed to delete report");
    } finally {
      setIsActioningReport(null);
    }
  };

  // Moderation Desk: Filtered persistent reports
  const filteredReports = useMemo(() => {
    return reports.filter((r) => {
      if (reportFilter !== "all" && r.status !== reportFilter) return false;
      if (!deskSearch.trim()) return true;
      const q = deskSearch.toLowerCase();
      return (
        (r.targetName || "").toLowerCase().includes(q) ||
        (r.targetUsername || "").toLowerCase().includes(q) ||
        (r.targetIdentity || "").toLowerCase().includes(q) ||
        (r.reporterName || "").toLowerCase().includes(q) ||
        (r.reporterIdentity || "").toLowerCase().includes(q) ||
        (r.junctionName || "").toLowerCase().includes(q) ||
        (r.category || "").toLowerCase().includes(q) ||
        (r.reason || "").toLowerCase().includes(q)
      );
    });
  }, [reports, reportFilter, deskSearch]);

  const guestLinkByGuestId = useMemo(() => {
    const map = new Map<string, GuestIdentityLinkRecord>();
    guestLinks.forEach((g) => {
      map.set(g.guestId.toLowerCase(), g);
    });
    return map;
  }, [guestLinks]);

  const totalDeskCount = platformBannedUsers.length + groupedRoomBans.length + reports.filter((r) => r.status === "pending").length;

  // User Filter Live Counts
  const roleCounts = useMemo(() => {
    return {
      all: users.length,
      super_admin: users.filter((u) => u.role === "super_admin").length,
      admin: users.filter((u) => u.role === "admin").length,
      manager: users.filter((u) => u.role === "manager").length,
      user: users.filter((u) => u.role === "user" || !u.role).length,
    };
  }, [users]);

  // Lookup maps for live room metadata and active participants
  const roomById = useMemo(() => {
    const map = new Map<string, AdminRoomRecord>();
    rooms.forEach((r) => map.set(r.id, r));
    return map;
  }, [rooms]);

  const activeParticipantRoomMap = useMemo(() => {
    const map = new Map<
      string,
      {
        roomId: string;
        roomName: string;
        isLocked: boolean;
        isSpeaking?: boolean;
        isMuted?: boolean;
      }
    >();
    rooms.forEach((r) => {
      (r.participants || []).forEach((p) => {
        const entry = {
          roomId: r.id,
          roomName: r.name,
          isLocked: Boolean(r.isLocked),
          isSpeaking: Boolean(p.isSpeaking),
          isMuted: Boolean(p.isMuted),
        };
        if (p.id) map.set(p.id.toLowerCase(), entry);
        if (p.identity) map.set(p.identity.toLowerCase(), entry);
        if (p.username) map.set(p.username.toLowerCase(), entry);
      });
    });
    return map;
  }, [rooms]);

  const getActivityLabels = (
    status: UserActivityStatus,
    roomName?: string | null
  ): { label: string; shortLabel: string } => {
    switch (status) {
      case "in_call":
        return { label: "Online • In Call", shortLabel: "In Call" };
      case "in_room":
        return {
          label: roomName ? `Online • In Room: ${roomName}` : "Online • In Room",
          shortLabel: "In Room",
        };
      case "in_chat":
        return { label: "Online • In Chat", shortLabel: "In Chat" };
      case "browsing":
        return { label: "Online • Lobby", shortLabel: "Lobby" };
      case "profile":
        return { label: "Online • Profile", shortLabel: "Profile" };
      case "admin":
        return { label: "Online • Admin", shortLabel: "Admin" };
      case "online":
        return { label: "Online", shortLabel: "Online" };
      default:
        return { label: "Offline", shortLabel: "Offline" };
    }
  };

  const getUserLivePresence = (u: AdminUserRecord): ResolvedUserPresence => {
    // 1. Authoritative check: user is currently connected inside a live voice room
    const roomHit =
      activeParticipantRoomMap.get((u.id || "").toLowerCase()) ||
      activeParticipantRoomMap.get((u.username || "").toLowerCase());
    if (roomHit) {
      const labels = getActivityLabels("in_room", roomHit.roomName);
      return {
        status: "in_room",
        ...labels,
        roomId: roomHit.roomId,
        roomName: roomHit.roomName,
        isLockedRoom: roomHit.isLocked,
        isSpeaking: roomHit.isSpeaking,
        isMuted: roomHit.isMuted,
        source: "room",
      };
    }

    // 2. Real-time Supabase Presence (0ms live tracking across app)
    const rt = onlineUserPresence.get(u.id);
    if (rt || onlineUserIds.has(u.id)) {
      const act: Exclude<UserActivityStatus, "offline"> = rt?.activity || "online";
      const rId = rt?.junctionId || (act === "in_room" ? u.current_junction_id : null);
      const rName =
        rt?.junctionName || (rId ? roomById.get(rId)?.name || null : null);
      const labels = getActivityLabels(act, rName);
      return {
        status: act,
        ...labels,
        roomId: rId,
        roomName: rName,
        isLockedRoom: rId ? Boolean(roomById.get(rId)?.isLocked) : false,
        source: "realtime",
      };
    }

    // 3. Persistent heartbeat fallback (covers users with Show Online toggled off)
    if (u.last_seen_at) {
      const diff = Date.now() - new Date(u.last_seen_at).getTime();
      if (diff >= 0 && diff < 2 * 60 * 1000) {
        const hbAct: Exclude<UserActivityStatus, "offline"> =
          u.last_activity || (u.current_junction_id ? "in_room" : "online");
        const rId = hbAct === "in_room" ? u.current_junction_id : null;
        const rName = rId ? roomById.get(rId)?.name || null : null;
        const labels = getActivityLabels(hbAct, rName);
        return {
          status: hbAct,
          ...labels,
          roomId: rId,
          roomName: rName,
          isLockedRoom: rId ? Boolean(roomById.get(rId)?.isLocked) : false,
          source: "heartbeat",
        };
      }
    }

    // 4. Offline
    return {
      status: "offline",
      label: "Offline",
      shortLabel: "Offline",
      source: "offline",
    };
  };

  const isUserActiveNow = (u: AdminUserRecord) => {
    return getUserLivePresence(u).status !== "offline";
  };

  const getPresenceDotClass = (u: AdminUserRecord) => {
    const s = getUserLivePresence(u).status;
    switch (s) {
      case "in_room":
        return "bg-violet-400";
      case "in_call":
        return "bg-amber-400";
      case "in_chat":
        return "bg-sky-400";
      case "browsing":
        return "bg-teal-400";
      case "profile":
        return "bg-cyan-400";
      case "admin":
        return "bg-indigo-400";
      case "online":
        return "bg-emerald-400";
      default:
        return "bg-slate-600";
    }
  };

  const renderPresenceBadge = (u: AdminUserRecord, compact = false) => {
    const p = getUserLivePresence(u);

    if (p.status === "offline") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/[0.04] border border-white/[0.07] text-[10px] font-medium text-slate-400">
          <span className="w-1.5 h-1.5 rounded-full bg-slate-500 shrink-0" />
          <span>Offline • {formatLastSeen(u.last_seen_at)}</span>
        </span>
      );
    }

    if (p.status === "in_room") {
      const inner = (
        <>
          <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-pulse shrink-0" />
          <Radio size={10} className="text-violet-300 shrink-0" />
          <span className="truncate max-w-[160px]">
            {compact ? "Online • In Room" : p.roomName ? `Online • ${p.roomName}` : "Online • In Room"}
          </span>
          {p.isLockedRoom && <Lock size={9} className="text-amber-300 shrink-0" />}
          {p.source === "room" &&
            (p.isMuted ? (
              <MicOff size={9} className="text-rose-300 shrink-0" />
            ) : p.isSpeaking ? (
              <Mic size={9} className="text-emerald-300 shrink-0" />
            ) : null)}
        </>
      );
      const cls =
        "inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-500/15 border border-violet-500/35 text-[10px] font-semibold text-violet-200 hover:bg-violet-500/25 transition-colors";
      if (p.roomId) {
        return (
          <Link
            href={`/junction/${p.roomId}`}
            className={cls}
            title={p.roomName ? `In voice room: ${p.roomName}` : "In a voice room"}
          >
            {inner}
          </Link>
        );
      }
      return (
        <span className={cls} title={p.label}>
          {inner}
        </span>
      );
    }

    if (p.status === "in_call") {
      return (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-[10px] font-semibold text-amber-200"
          title="Currently on a DM voice call"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shrink-0" />
          <Phone size={10} className="text-amber-300 shrink-0" />
          <span>Online • In Call</span>
        </span>
      );
    }

    if (p.status === "in_chat") {
      return (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/35 text-[10px] font-semibold text-sky-200"
          title="Active in Direct Messages / Group Chat"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse shrink-0" />
          <MessageCircle size={10} className="text-sky-300 shrink-0" />
          <span>Online • In Chat</span>
        </span>
      );
    }

    if (p.status === "browsing") {
      return (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-500/15 border border-teal-500/30 text-[10px] font-semibold text-teal-200"
          title="Browsing voice rooms lobby"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-teal-400 animate-pulse shrink-0" />
          <Compass size={10} className="text-teal-300 shrink-0" />
          <span>Online • Lobby</span>
        </span>
      );
    }

    if (p.status === "profile") {
      return (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-[10px] font-semibold text-cyan-200"
          title="Viewing a member profile"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse shrink-0" />
          <UserIcon size={10} className="text-cyan-300 shrink-0" />
          <span>Online • Profile</span>
        </span>
      );
    }

    if (p.status === "admin") {
      return (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-[10px] font-semibold text-indigo-200"
          title="Active in Admin Console"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse shrink-0" />
          <Shield size={10} className="text-indigo-300 shrink-0" />
          <span>Online • Admin</span>
        </span>
      );
    }

    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-[10px] font-semibold text-emerald-300">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
        <span>Online</span>
      </span>
    );
  };

  const formatLastSeen = (ts?: string | null) => {
    if (!ts) return "Never seen";
    const diffSec = Math.floor((Date.now() - new Date(ts).getTime()) / 1000);
    if (diffSec < 60) return "Just now";
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  };

  const statusCounts = useMemo(() => {
    let online = 0;
    let in_room = 0;
    let in_chat = 0;
    let in_call = 0;
    let offline = 0;
    let active = 0;
    let suspended = 0;

    users.forEach((u) => {
      if (u.is_banned) suspended++;
      else active++;
      const p = getUserLivePresence(u);
      if (p.status === "offline") {
        offline++;
      } else {
        online++;
        if (p.status === "in_room") in_room++;
        if (p.status === "in_chat") in_chat++;
        if (p.status === "in_call") in_call++;
      }
    });

    return {
      all: users.length,
      online,
      in_room,
      in_chat,
      in_call,
      offline,
      active,
      suspended,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [users, onlineUserIds, onlineUserPresence, activeParticipantRoomMap, roomById]);

  // Report Filter Live Counts
  const reportCounts = useMemo(() => {
    return {
      all: reports.length,
      pending: reports.filter((r) => r.status === "pending").length,
      resolved: reports.filter((r) => r.status === "resolved").length,
      dismissed: reports.filter((r) => r.status === "dismissed").length,
    };
  }, [reports]);

  // Filtered & sorted Users with orthogonal multi-dimensional filtering
  const filteredUsers = useMemo(() => {
    const q = (userSearch || "").toLowerCase().trim();
    const list = users.filter((u) => {
      if (q) {
        const uName = (u.username || "").toLowerCase();
        const uDisplay = (u.displayName || "").toLowerCase();
        const uBio = (u.bio || "").toLowerCase();
        const uId = (u.id || "").toLowerCase();
        const matchesSearch =
          uName.includes(q) ||
          uDisplay.includes(q) ||
          uBio.includes(q) ||
          uId.includes(q);
        if (!matchesSearch) return false;
      }

      if (roleFilter !== "all") {
        const uRole = u.role || "user";
        if (uRole !== roleFilter) return false;
      }

      const liveStatus = getUserLivePresence(u).status;
      if (statusFilter === "active" && u.is_banned) return false;
      if (statusFilter === "online" && liveStatus === "offline") return false;
      if (statusFilter === "in_room" && liveStatus !== "in_room") return false;
      if (statusFilter === "in_chat" && liveStatus !== "in_chat") return false;
      if (statusFilter === "in_call" && liveStatus !== "in_call") return false;
      if (statusFilter === "offline" && liveStatus !== "offline") return false;
      if (statusFilter === "suspended" && !u.is_banned) return false;

      return true;
    });

    const LIVE_RANK: Record<UserActivityStatus, number> = {
      in_call: 7,
      in_room: 6,
      in_chat: 5,
      admin: 4,
      browsing: 3,
      profile: 3,
      online: 2,
      offline: 0,
    };

    const sorted = [...list];
    if (userSort === "live") {
      sorted.sort((a, b) => {
        const rDiff =
          LIVE_RANK[getUserLivePresence(b).status] -
          LIVE_RANK[getUserLivePresence(a).status];
        if (rDiff !== 0) return rDiff;
        const tA = a.last_seen_at ? Date.parse(a.last_seen_at) || 0 : 0;
        const tB = b.last_seen_at ? Date.parse(b.last_seen_at) || 0 : 0;
        return tB - tA;
      });
    } else if (userSort === "name") {
      sorted.sort((a, b) =>
        (a.displayName || a.username || "").localeCompare(
          b.displayName || b.username || ""
        )
      );
    } else {
      sorted.sort((a, b) => {
        const tA = a.created_at ? Date.parse(a.created_at) || 0 : 0;
        const tB = b.created_at ? Date.parse(b.created_at) || 0 : 0;
        return tB - tA;
      });
    }
    return sorted;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [users, userSearch, roleFilter, statusFilter, userSort, onlineUserIds, onlineUserPresence, activeParticipantRoomMap, roomById]);

  // Filtered Rooms with search and status filters
  const filteredRooms = useMemo(() => {
    const q = (roomSearch || "").toLowerCase().trim();
    return rooms.filter((r) => {
      if (q) {
        const matches =
          (r.name || "").toLowerCase().includes(q) ||
          (r.category || "").toLowerCase().includes(q) ||
          (r.description || "").toLowerCase().includes(q);
        if (!matches) return false;
      }
      if (roomFilter === "active") return (r.currentCount || 0) > 0;
      if (roomFilter === "locked") return Boolean(r.isLocked);
      if (roomFilter === "public") return !r.isLocked;
      return true;
    });
  }, [rooms, roomFilter, roomSearch]);

  // Stats
  const totalUsersCount = users.length;
  const adminCount = users.filter((u) => u.role === "admin" || u.role === "super_admin").length;
  const managerCount = users.filter((u) => u.role === "manager").length;
  const bannedCount = users.filter((u) => u.is_banned).length;
  const lockedRoomsCount = rooms.filter((r) => r.isLocked).length;

  // Loading screen while verifying auth & mounting
  if (!mounted || !isLoaded) {
    return (
      <div className="min-h-screen bg-[#0A0B10] text-slate-100 flex flex-col font-sans">
        <Navbar />
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="flex flex-col items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
              <RefreshCw size={22} className="animate-spin" />
            </div>
            <p className="text-xs text-slate-400 font-medium">Verifying Administrator Clearance...</p>
          </div>
        </main>
      </div>
    );
  }

  // Access denied screen
  if (!user || !isRegistered || !hasAdminAccess) {
    return (
      <div className="min-h-screen bg-[#0A0B10] text-slate-100 flex flex-col">
        <Navbar />
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#12131A] border border-rose-500/20 rounded-3xl p-8 text-center shadow-2xl backdrop-blur-xl">
            <div className="w-16 h-16 rounded-2xl bg-rose-500/10 border border-rose-500/20 flex items-center justify-center mx-auto mb-4 text-rose-400">
              <ShieldAlert size={32} />
            </div>
            <h1 className="text-xl font-bold text-white mb-2">Access Restricted</h1>
            <p className="text-slate-400 text-sm mb-6 leading-relaxed">
              This area is strictly reserved for YapClub Main Administrators and staff. You do not possess
              administrative clearance.
            </p>
            <button
              onClick={() => router.push("/junctions")}
              className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-sm transition-colors cursor-pointer"
            >
              Return to Voice Hangouts
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#090A0F] text-slate-100 flex flex-col font-sans selection:bg-indigo-500 selection:text-white">
      <Navbar />

      {/* Floating Notification Toast */}
      {toastMessage && (
        <div
          className={`fixed bottom-6 right-6 z-50 flex items-center gap-3 px-4 sm:px-5 py-3 rounded-2xl shadow-2xl border backdrop-blur-xl text-xs sm:text-sm font-semibold animate-in slide-in-from-bottom-5 duration-300 ${
            toastMessage.type === "success"
              ? "bg-emerald-950/90 border-emerald-500/40 text-emerald-200"
              : "bg-rose-950/90 border-rose-500/40 text-rose-200"
          }`}
        >
          {toastMessage.type === "success" ? (
            <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle size={16} className="text-rose-400 shrink-0" />
          )}
          <span>{toastMessage.text}</span>
        </div>
      )}

      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 py-6 sm:py-8 space-y-6">
        
        {/* UNIFIED EXECUTIVE COMMAND HUB (HERO + MAINTENANCE TOGGLE + QUICK METRICS) */}
        <section className="relative rounded-3xl bg-gradient-to-br from-[#12131F] via-[#10111A] to-[#14121F] border border-white/10 p-5 sm:p-7 shadow-2xl overflow-hidden">
          <div className="absolute top-0 right-0 w-80 h-80 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute bottom-0 left-1/3 w-64 h-64 bg-amber-500/5 rounded-full blur-3xl pointer-events-none" />

          <div className="relative z-10 space-y-6">
            
            {/* Header Top Row: Badges, Title & Refresh Action */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 flex items-center gap-1.5">
                    <ShieldCheck size={13} />
                    Executive Console
                  </span>

                  {isMainAdmin ? (
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 border border-amber-500/30 text-amber-300 flex items-center gap-1.5 shadow-[0_0_12px_rgba(245,158,11,0.15)]">
                      <Crown size={13} className="text-amber-400" />
                      Founder: @jayanthadmin
                    </span>
                  ) : isStaffAdmin ? (
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-purple-500/15 border border-purple-500/30 text-purple-300 flex items-center gap-1.5">
                      <Shield size={13} />
                      Administrator
                    </span>
                  ) : (
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 flex items-center gap-1.5">
                      <Sparkles size={13} />
                      Community Manager
                    </span>
                  )}
                </div>

                <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
                  Control & Moderation Console
                </h1>
                <p className="text-slate-400 text-xs sm:text-sm max-w-2xl leading-relaxed">
                  {isMainAdmin ? (
                    <>
                      Platform root control active. You can manage roles, terminate hangouts, moderate users, and toggle platform maintenance.
                    </>
                  ) : isStaffAdmin ? (
                    <>
                      Administrator mode. Moderate users, terminate public & private rooms, and appoint managers.
                    </>
                  ) : (
                    <>
                      Manager mode. Oversee deck stages, ban or unban disruptive participants from rooms, and review the Moderation Desk.
                    </>
                  )}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0 self-start sm:self-center">
                <button
                  onClick={fetchData}
                  disabled={isRefreshing}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 text-xs font-semibold transition-all active:scale-95 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw size={13} className={isRefreshing ? "animate-spin text-indigo-400" : ""} />
                  <span>{isRefreshing ? "Refreshing..." : "Refresh"}</span>
                </button>
              </div>
            </div>

            {/* INTEGRATED SYSTEM MAINTENANCE SWITCH BAR */}
            <div
              className={`rounded-2xl p-4 border transition-all ${
                isMaintenance
                  ? "bg-amber-950/20 border-amber-500/30 shadow-[0_0_20px_rgba(245,158,11,0.1)]"
                  : "bg-black/30 border-white/5"
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
                <div className="flex items-start sm:items-center gap-3 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5 sm:mt-0 ${
                      isMaintenance
                        ? "bg-amber-500/20 text-amber-400 border border-amber-500/40"
                        : "bg-white/5 text-slate-400 border border-white/10"
                    }`}
                  >
                    <Wrench size={16} className={isMaintenance ? "animate-bounce" : ""} />
                  </div>

                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs sm:text-sm font-bold text-white">
                        Platform Maintenance Notice
                      </span>

                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider flex items-center gap-1 ${
                          isMaintenance
                            ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                            : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                        }`}
                      >
                        {isMaintenance ? (
                          <>
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping" />
                            Live Alert Active
                          </>
                        ) : (
                          <>
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                            Normal Operations
                          </>
                        )}
                      </span>
                    </div>

                    <p className="text-[11px] text-slate-400 truncate max-w-xl mt-0.5">
                      {isMaintenance
                        ? `Live notice: "${maintenanceData.message}"`
                        : "When turned on, a slim top notice informs visitors without blocking site access."}
                    </p>
                  </div>
                </div>

                {/* Right: Switch & Edit Button */}
                <div className="flex items-center gap-2.5 shrink-0 self-end sm:self-center">
                  {isMainAdmin ? (
                    <>
                      <button
                        onClick={() => setIsEditingMaintenanceMsg(!isEditingMaintenanceMsg)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 text-xs font-medium transition-colors cursor-pointer flex items-center gap-1"
                        title="Customize Notice Text"
                      >
                        <Edit3 size={13} className="text-amber-400" />
                        <span className="text-[11px] hidden sm:inline">Customize</span>
                        {isEditingMaintenanceMsg ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                      </button>

                      <div className="flex items-center gap-2 bg-black/40 border border-white/10 px-2.5 py-1 rounded-xl">
                        <span className="text-[11px] font-bold text-slate-300">
                          {isMaintenance ? "Active" : "Off"}
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isMaintenance}
                          disabled={isMaintenanceUpdating}
                          onClick={() => handleToggleMaintenance(!isMaintenance)}
                          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 transition-colors duration-200 ease-in-out focus:outline-none disabled:opacity-50 ${
                            isMaintenance
                              ? "bg-amber-600 border-amber-400 shadow-[0_0_10px_rgba(245,158,11,0.4)]"
                              : "bg-slate-800 border-white/10"
                          }`}
                          title="Toggle Maintenance Mode"
                        >
                          <span
                            aria-hidden="true"
                            className={`pointer-events-none inline-flex items-center justify-center h-5 w-5 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
                              isMaintenance ? "translate-x-5 text-amber-600" : "translate-x-0 text-slate-500"
                            }`}
                          >
                            <Power size={10} className={isMaintenance ? "text-amber-600 font-bold" : "text-slate-500"} />
                          </span>
                        </button>
                      </div>
                    </>
                  ) : (
                    <span className="text-[10px] text-slate-500 italic bg-white/5 px-2 py-1 rounded-lg">
                      Super Admin Only
                    </span>
                  )}
                </div>
              </div>

              {/* Expandable Custom Message Drawer */}
              {isMainAdmin && isEditingMaintenanceMsg && (
                <div className="mt-3 pt-3 border-t border-white/10 space-y-3 animate-in fade-in duration-200">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Maintenance Notice Text (compact one-liner recommended):
                    </label>
                    <input
                      type="text"
                      value={maintenanceMessageInput}
                      onChange={(e) => setMaintenanceMessageInput(e.target.value)}
                      placeholder="e.g. Platform updates in progress. Voice rooms & features remain active!"
                      maxLength={120}
                      className="w-full px-3 py-1.5 bg-black/60 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={handleResetMaintenanceDefault}
                      className="text-[11px] text-slate-400 hover:text-slate-200 underline cursor-pointer"
                    >
                      Reset Default
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setShowMaintenancePreview(!showMaintenancePreview)}
                        className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-slate-300 cursor-pointer flex items-center gap-1"
                      >
                        {showMaintenancePreview ? <EyeOff size={11} /> : <Eye size={11} />}
                        <span>{showMaintenancePreview ? "Hide Preview" : "Preview"}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isMaintenanceUpdating}
                        onClick={handleSaveMaintenanceAnnouncement}
                        className="px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-black font-bold text-[11px] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isMaintenanceUpdating ? "Saving..." : "Save Text"}
                      </button>
                    </div>
                  </div>

                  {showMaintenancePreview && (
                    <div className="rounded-xl border border-amber-500/30 bg-[#161008] p-2 text-amber-100 flex items-center gap-2 text-xs">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping shrink-0" />
                      <span className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase bg-amber-500/20 text-amber-300 border border-amber-500/30 shrink-0">
                        Maintenance
                      </span>
                      <span className="text-[11px] text-amber-200 truncate">
                        {maintenanceMessageInput || "Platform updates in progress. Voice rooms & features remain active!"}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Quick Metrics Bar: 4 Clean Stat Tiles */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3.5 pt-2">
              <div className="bg-black/30 border border-white/5 rounded-2xl p-3 sm:p-3.5 flex flex-col justify-between">
                <div className="text-[11px] text-slate-400 font-medium flex items-center gap-1.5 mb-1">
                  <Users size={13} className="text-indigo-400" />
                  <span>Total Members</span>
                </div>
                <div className="flex items-baseline gap-2 flex-wrap">
                  <span className="text-lg sm:text-2xl font-bold text-white">{totalUsersCount}</span>
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded-full">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    {statusCounts.online} online
                  </span>
                </div>
                {(statusCounts.in_room > 0 || statusCounts.in_chat > 0 || statusCounts.in_call > 0) && (
                  <div className="flex items-center gap-1.5 flex-wrap mt-1 text-[10px]">
                    {statusCounts.in_room > 0 && (
                      <span className="text-violet-300">{statusCounts.in_room} room</span>
                    )}
                    {statusCounts.in_chat > 0 && (
                      <span className="text-sky-300">{statusCounts.in_chat} chat</span>
                    )}
                    {statusCounts.in_call > 0 && (
                      <span className="text-amber-300">{statusCounts.in_call} call</span>
                    )}
                  </div>
                )}
              </div>

              <div className="bg-black/30 border border-white/5 rounded-2xl p-3 sm:p-3.5 flex flex-col justify-between">
                <div className="text-[11px] text-slate-400 font-medium flex items-center gap-1.5 mb-1">
                  <Radio size={13} className="text-emerald-400" />
                  <span>Active Rooms</span>
                </div>
                <div className="text-lg sm:text-2xl font-bold text-emerald-400">
                  {rooms.length}{" "}
                  <span className="text-[10px] text-slate-400 font-normal">
                    ({lockedRoomsCount} pvt)
                  </span>
                </div>
              </div>

              <div className="bg-black/30 border border-white/5 rounded-2xl p-3 sm:p-3.5 flex flex-col justify-between">
                <div className="text-[11px] text-slate-400 font-medium flex items-center gap-1.5 mb-1">
                  <Shield size={13} className="text-amber-400" />
                  <span>Staff Elevated</span>
                </div>
                <div className="text-base sm:text-xl font-bold text-amber-300">
                  {adminCount} Adm / {managerCount} Mgr
                </div>
              </div>

              <div className="bg-black/30 border border-white/5 rounded-2xl p-3 sm:p-3.5 flex flex-col justify-between">
                <div className="text-[11px] text-slate-400 font-medium flex items-center gap-1.5 mb-1">
                  <Ban size={13} className="text-rose-400" />
                  <span>Suspensions</span>
                </div>
                <div className="text-lg sm:text-2xl font-bold text-rose-400">{bannedCount}</div>
              </div>
            </div>

          </div>
        </section>

        {/* MODERN SEGMENTED TABS NAVIGATION (all tabs visible with zero horizontal scroll on mobile & desktop) */}
        <div
          className={`grid ${
            isMainAdmin ? "grid-cols-5" : "grid-cols-4"
          } gap-1 sm:gap-1.5 bg-[#12131C]/90 backdrop-blur-md border border-white/10 p-1 sm:p-1.5 rounded-2xl shadow-lg`}
        >
          <button
            onClick={() => setActiveTab("users")}
            className={`relative flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 py-2 px-1 sm:px-3 sm:py-2.5 rounded-xl text-[10px] sm:text-sm font-semibold transition-all cursor-pointer min-w-0 ${
              activeTab === "users"
                ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-600/25"
                : "text-slate-400 hover:text-white hover:bg-white/[0.06]"
            }`}
          >
            <Users size={15} className="shrink-0 sm:w-3.5 sm:h-3.5" />
            <span className="truncate">Members</span>
            <span className={`hidden sm:inline text-[10px] px-1.5 py-0.5 rounded-full font-bold ${
              activeTab === "users" ? "bg-white/20 text-white" : "bg-white/[0.06] text-slate-400"
            }`}>
              {users.length}
            </span>
          </button>

          <button
            onClick={() => setActiveTab("rooms")}
            className={`relative flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 py-2 px-1 sm:px-3 sm:py-2.5 rounded-xl text-[10px] sm:text-sm font-semibold transition-all cursor-pointer min-w-0 ${
              activeTab === "rooms"
                ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-600/25"
                : "text-slate-400 hover:text-white hover:bg-white/[0.06]"
            }`}
          >
            <Radio size={15} className="shrink-0 sm:w-3.5 sm:h-3.5" />
            <span className="truncate">Rooms</span>
            <span className={`hidden sm:inline text-[10px] px-1.5 py-0.5 rounded-full font-bold ${
              activeTab === "rooms" ? "bg-white/20 text-white" : "bg-white/[0.06] text-slate-400"
            }`}>
              {rooms.length}
            </span>
          </button>

          <button
            onClick={() => setActiveTab("desk")}
            className={`relative flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 py-2 px-1 sm:px-3 sm:py-2.5 rounded-xl text-[10px] sm:text-sm font-semibold transition-all cursor-pointer min-w-0 ${
              activeTab === "desk"
                ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-600/25"
                : "text-slate-400 hover:text-white hover:bg-white/[0.06]"
            }`}
          >
            <ShieldAlert size={15} className="shrink-0 sm:w-3.5 sm:h-3.5 text-rose-400" />
            <span className="truncate">Desk</span>
            {totalDeskCount > 0 && (
              <>
                <span className="sm:hidden absolute top-1 right-1.5 min-w-[14px] h-[14px] px-1 rounded-full text-[9px] font-black leading-[14px] bg-rose-500 text-white text-center">
                  {totalDeskCount}
                </span>
                <span className="hidden sm:inline px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30">
                  {totalDeskCount}
                </span>
              </>
            )}
          </button>

          {isMainAdmin && (
            <button
              onClick={() => {
                setActiveTab("links");
                if (guestLinks.length === 0 && !isLoadingLinks) {
                  fetchIdentityLinks();
                }
              }}
              className={`relative flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 py-2 px-1 sm:px-3 sm:py-2.5 rounded-xl text-[10px] sm:text-sm font-semibold transition-all cursor-pointer min-w-0 ${
                activeTab === "links"
                  ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-600/25"
                  : "text-slate-400 hover:text-white hover:bg-white/[0.06]"
              }`}
            >
              <Link2 size={15} className="shrink-0 sm:w-3.5 sm:h-3.5 text-amber-400" />
              <span className="truncate">Links</span>
              {(linkStats.highMatches > 0 || linkStats.sameRoomConflicts > 0) && (
                <>
                  <span className="sm:hidden absolute top-1 right-1.5 min-w-[14px] h-[14px] px-1 rounded-full text-[9px] font-black leading-[14px] bg-amber-500 text-black text-center">
                    {linkStats.sameRoomConflicts > 0 ? "!" : linkStats.highMatches}
                  </span>
                  <span className="hidden sm:inline px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/35">
                    {linkStats.sameRoomConflicts > 0
                      ? `${linkStats.sameRoomConflicts}!`
                      : linkStats.highMatches}
                  </span>
                </>
              )}
            </button>
          )}

          <button
            onClick={() => setActiveTab("stats")}
            className={`relative flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 py-2 px-1 sm:px-3 sm:py-2.5 rounded-xl text-[10px] sm:text-sm font-semibold transition-all cursor-pointer min-w-0 ${
              activeTab === "stats"
                ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-600/25"
                : "text-slate-400 hover:text-white hover:bg-white/[0.06]"
            }`}
          >
            <Sparkles size={15} className="shrink-0 sm:w-3.5 sm:h-3.5" />
            <span className="truncate">Rules</span>
          </button>
        </div>

        {/* TAB 1: USERS MANAGEMENT */}
        {activeTab === "users" && (
          <div className="space-y-4">
            
            {/* Search Bar & Zero-Scroll Filter Controls (compact dropdowns on mobile, full pill rows on desktop) */}
            <div className="bg-[#11121A] border border-white/10 p-3.5 sm:p-4 rounded-2xl shadow-lg space-y-3">
              {/* Row 1: Search + Desktop Sort */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <div className="relative flex-1">
                  <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Search name, @handle, or ID..."
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    className="w-full pl-9 pr-8 py-2.5 bg-black/40 border border-white/10 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500/80 transition-colors"
                  />
                  {userSearch && (
                    <button
                      onClick={() => setUserSearch("")}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 p-1 cursor-pointer"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>

                {/* Desktop Sort dropdown */}
                <div className="hidden sm:block shrink-0">
                  <AdminSelect
                    value={userSort}
                    onChange={(val) => setUserSort(val)}
                    leadingIcon={<SlidersHorizontal size={12} />}
                    align="right"
                    ariaLabel="Sort members"
                    triggerClassName="py-2.5 min-w-[152px]"
                    options={[
                      { value: "live", label: "Sort: Live First", dotClass: "bg-emerald-400" },
                      { value: "newest", label: "Sort: Newest", dotClass: "bg-indigo-400" },
                      { value: "name", label: "Sort: A – Z", dotClass: "bg-slate-400" },
                    ]}
                  />
                </div>
              </div>

              {/* MOBILE ONLY: Zero-scroll 2-column custom dark dropdowns + count/sort row */}
              <div className="sm:hidden space-y-2 pt-2 border-t border-white/[0.06]">
                <div className="grid grid-cols-2 gap-2">
                  <AdminSelect
                    label="Role"
                    value={roleFilter}
                    onChange={(val) => setRoleFilter(val)}
                    fullWidth
                    align="left"
                    options={[
                      { value: "all", label: "All Roles", count: roleCounts.all, dotClass: "bg-indigo-400" },
                      { value: "super_admin", label: "Founders", count: roleCounts.super_admin, icon: <Crown size={11} className="text-amber-400" /> },
                      { value: "admin", label: "Admins", count: roleCounts.admin, icon: <Shield size={11} className="text-indigo-400" /> },
                      { value: "manager", label: "Managers", count: roleCounts.manager, icon: <Sparkles size={11} className="text-emerald-400" /> },
                      { value: "user", label: "Members", count: roleCounts.user, dotClass: "bg-slate-400" },
                    ]}
                  />

                  <AdminSelect
                    label="Status"
                    value={statusFilter}
                    onChange={(val) => setStatusFilter(val)}
                    fullWidth
                    align="right"
                    options={[
                      { value: "all", label: "All", count: statusCounts.all, dotClass: "bg-slate-400" },
                      { value: "online", label: "Online", count: statusCounts.online, dotClass: "bg-emerald-400" },
                      { value: "in_room", label: "In Room", count: statusCounts.in_room, icon: <Radio size={11} className="text-violet-400" /> },
                      { value: "in_chat", label: "In Chat", count: statusCounts.in_chat, icon: <MessageCircle size={11} className="text-sky-400" /> },
                      { value: "in_call", label: "In Call", count: statusCounts.in_call, icon: <Phone size={11} className="text-amber-400" /> },
                      { value: "offline", label: "Offline", count: statusCounts.offline, dotClass: "bg-slate-500" },
                      { value: "active", label: "Allowed", count: statusCounts.active, dotClass: "bg-indigo-400" },
                      { value: "suspended", label: "Suspended", count: statusCounts.suspended, icon: <Ban size={11} className="text-rose-400" /> },
                    ]}
                  />
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="text-[11px] text-slate-400">
                    Showing <strong className="text-white">{filteredUsers.length}</strong> of {users.length}
                  </span>
                  <AdminSelect
                    value={userSort}
                    onChange={(val) => setUserSort(val)}
                    leadingIcon={<SlidersHorizontal size={11} />}
                    size="sm"
                    align="right"
                    ariaLabel="Sort members"
                    options={[
                      { value: "live", label: "Live First", dotClass: "bg-emerald-400" },
                      { value: "newest", label: "Newest", dotClass: "bg-indigo-400" },
                      { value: "name", label: "A – Z", dotClass: "bg-slate-400" },
                    ]}
                  />
                </div>
              </div>

              {/* DESKTOP ONLY: Full wrapped Role & Status pill rows */}
              <div className="hidden sm:flex items-center gap-2 pt-2.5 border-t border-white/[0.06]">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 w-12 shrink-0 flex items-center gap-1">
                  <Filter size={10} />
                  <span>Role</span>
                </span>
                <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-0">
                  {(
                    [
                      { id: "all", label: "All Roles", count: roleCounts.all },
                      { id: "super_admin", label: "Founders", count: roleCounts.super_admin },
                      { id: "admin", label: "Admins", count: roleCounts.admin },
                      { id: "manager", label: "Managers", count: roleCounts.manager },
                      { id: "user", label: "Members", count: roleCounts.user },
                    ] as const
                  ).map((rf) => (
                    <button
                      key={rf.id}
                      onClick={() => setRoleFilter(rf.id)}
                      className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer shrink-0 flex items-center gap-1.5 border ${
                        roleFilter === rf.id
                          ? "bg-indigo-600 border-indigo-500 text-white shadow-sm shadow-indigo-600/20"
                          : "bg-black/30 border-white/[0.06] text-slate-400 hover:text-slate-100 hover:border-white/15"
                      }`}
                    >
                      <span>{rf.label}</span>
                      <span className={`text-[10px] px-1.5 py-0.2 rounded-full tabular-nums ${
                        roleFilter === rf.id ? "bg-white/20 text-white" : "bg-white/[0.06] text-slate-500"
                      }`}>
                        {rf.count}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="hidden sm:flex items-center gap-2 pt-2 border-t border-white/[0.04]">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 w-12 shrink-0">
                  Status
                </span>
                <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-0">
                  {(
                    [
                      { id: "all", label: "All", count: statusCounts.all, activeCls: "bg-white/15 border-white/25 text-white", dotCls: "" },
                      { id: "online", label: "Online", count: statusCounts.online, activeCls: "bg-emerald-600 border-emerald-500 text-white", dotCls: "bg-emerald-400 animate-pulse" },
                      { id: "in_room", label: "In Room", count: statusCounts.in_room, activeCls: "bg-violet-600 border-violet-500 text-white", icon: "room" },
                      { id: "in_chat", label: "In Chat", count: statusCounts.in_chat, activeCls: "bg-sky-600 border-sky-500 text-white", icon: "chat" },
                      { id: "in_call", label: "In Call", count: statusCounts.in_call, activeCls: "bg-amber-600 border-amber-500 text-white", icon: "call" },
                      { id: "offline", label: "Offline", count: statusCounts.offline, activeCls: "bg-slate-600 border-slate-500 text-white", dotCls: "bg-slate-500" },
                      { id: "active", label: "Allowed", count: statusCounts.active, activeCls: "bg-indigo-600 border-indigo-500 text-white", dotCls: "" },
                      { id: "suspended", label: "Suspended", count: statusCounts.suspended, activeCls: "bg-rose-600 border-rose-500 text-white", icon: "ban" },
                    ] as const
                  ).map((sf) => {
                    const isActive = statusFilter === sf.id;
                    return (
                      <button
                        key={sf.id}
                        onClick={() => setStatusFilter(sf.id)}
                        className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer shrink-0 flex items-center gap-1.5 border ${
                          isActive
                            ? `${sf.activeCls} shadow-sm`
                            : "bg-black/30 border-white/[0.06] text-slate-400 hover:text-slate-100 hover:border-white/15"
                        }`}
                      >
                        {"dotCls" in sf && sf.dotCls && (
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${isActive ? "bg-white" : sf.dotCls}`} />
                        )}
                        {"icon" in sf && sf.icon === "room" && (
                          <Radio size={11} className={isActive ? "text-white" : "text-violet-400"} />
                        )}
                        {"icon" in sf && sf.icon === "chat" && (
                          <MessageCircle size={11} className={isActive ? "text-white" : "text-sky-400"} />
                        )}
                        {"icon" in sf && sf.icon === "call" && (
                          <Phone size={11} className={isActive ? "text-white" : "text-amber-400"} />
                        )}
                        {"icon" in sf && sf.icon === "ban" && (
                          <Ban size={11} className={isActive ? "text-white" : "text-rose-400"} />
                        )}
                        <span>{sf.label}</span>
                        <span className={`text-[10px] px-1.5 py-0.2 rounded-full tabular-nums ${
                          isActive ? "bg-white/20 text-white" : "bg-white/[0.06] text-slate-500"
                        }`}>
                          {sf.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Active Filter Summary Bar */}
              {(userSearch.trim() || roleFilter !== "all" || statusFilter !== "all") && (
                <div className="flex items-center justify-between text-xs text-slate-400 bg-black/30 px-3 py-2 rounded-xl border border-white/[0.06]">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span>Showing <strong className="text-white">{filteredUsers.length}</strong> of {users.length} members</span>
                    {roleFilter !== "all" && (
                      <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 text-[10px] font-bold uppercase">
                        {roleFilter.replace("_", " ")}
                      </span>
                    )}
                    {statusFilter !== "all" && (
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        statusFilter === "suspended" ? "bg-rose-500/20 text-rose-300" : "bg-emerald-500/20 text-emerald-300"
                      }`}>
                        {statusFilter.replace("_", " ")}
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => {
                      setUserSearch("");
                      setRoleFilter("all");
                      setStatusFilter("all");
                    }}
                    className="text-xs font-semibold text-indigo-400 hover:text-indigo-300 cursor-pointer shrink-0 ml-2 flex items-center gap-1"
                  >
                    <X size={12} />
                    <span>Clear</span>
                  </button>
                </div>
              )}
            </div>

            {/* Read-only note for non-main admins */}
            {!isMainAdmin && (
              <div className="px-3.5 py-2.5 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-200 text-xs flex items-center gap-2">
                <Info size={14} className="text-amber-400 shrink-0" />
                <span>
                  {isManager ? (
                    <>
                      <strong>Manager View:</strong> You have moderation authority inside voice junctions to ban and unban participants from rooms. Platform-level user suspensions and deletions require Administrator clearance.
                    </>
                  ) : (
                    <>
                      <strong>Admin View:</strong> You can suspend accounts, delete users, and terminate rooms. Role promotions are restricted to Main Admin.
                    </>
                  )}
                </span>
              </div>
            )}

            {/* Loading Skeleton */}
            {isLoadingData && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {[1, 2, 3, 4, 5, 6].map((i) => (
                  <div key={i} className="h-36 rounded-2xl bg-[#11121A] border border-white/5 animate-pulse p-4 space-y-3" />
                ))}
              </div>
            )}

            {/* Empty state */}
            {!isLoadingData && filteredUsers.length === 0 && (
              <div className="py-14 text-center text-slate-500 bg-[#11121A] border border-white/5 rounded-3xl text-sm space-y-2">
                <Users size={28} className="mx-auto text-slate-600 mb-1" />
                <p className="font-semibold text-slate-400">
                  {userSearch ? `No members found matching "${userSearch}"` : "No members match the selected filters"}
                </p>
                {(userSearch || roleFilter !== "all" || statusFilter !== "all") && (
                  <button
                    onClick={() => {
                      setUserSearch("");
                      setRoleFilter("all");
                      setStatusFilter("all");
                    }}
                    className="text-xs text-indigo-400 hover:text-indigo-300 underline cursor-pointer inline-block"
                  >
                    Clear active filters
                  </button>
                )}
              </div>
            )}

            {/* MOBILE VIEW: RESPONSIVE CARDS (ZERO HORIZONTAL SCROLL) */}
            {!isLoadingData && (
              <div className="grid grid-cols-1 gap-3 md:hidden">
                {filteredUsers.map((u) => {
                const isThisUserMainAdmin = u.role === "super_admin";

                return (
                  <div
                    key={u.id}
                    className={`rounded-2xl p-4 space-y-3 shadow-lg border transition-colors ${
                      u.is_banned
                        ? "bg-rose-950/15 border-rose-500/30"
                        : "bg-[#11121A] border-white/10"
                    }`}
                  >
                    {/* Top row: Avatar with live corner dot + Name + Handle + Role/Suspended Pill */}
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="relative shrink-0">
                          <div className="w-11 h-11 rounded-full overflow-hidden bg-indigo-900/40 border border-white/10 flex items-center justify-center">
                            {u.avatar && typeof u.avatar === "string" && u.avatar.includes("http") ? (
                              <img src={u.avatar} alt={u.username || "user"} className="w-full h-full object-cover" />
                            ) : (
                              <UserAvatar avatar={u.avatar || "user"} color="#6366F1" size="md" className="!rounded-full" />
                            )}
                          </div>
                          <span
                            className={`absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-[#11121A] ${getPresenceDotClass(u)}`}
                          />
                        </div>

                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold text-white text-sm truncate max-w-[150px]">
                              {u.displayName || u.username}
                            </span>
                            <button
                              onClick={() => {
                                setPendingNameEdit({
                                  targetId: u.id,
                                  targetUsername: u.username,
                                  currentDisplayName: u.displayName || u.username,
                                });
                                setNewDisplayNameInput(u.displayName || u.username);
                              }}
                              className="p-1 rounded text-slate-500 hover:text-white"
                              title="Edit name"
                            >
                              <Edit3 size={11} />
                            </button>
                          </div>

                          <Link
                            href={`/profile/${u.id}`}
                            className="text-xs text-indigo-300 hover:underline inline-flex items-center gap-0.5 truncate"
                          >
                            <span>@{u.username}</span>
                            <ExternalLink size={10} className="text-slate-500 shrink-0" />
                          </Link>
                        </div>
                      </div>

                      {/* Role or Suspended Badge (compact, zero clutter) */}
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        {u.is_banned ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 border border-rose-500/35 text-rose-300">
                            <Ban size={10} />
                            Suspended
                          </span>
                        ) : isThisUserMainAdmin ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 border border-amber-500/30 text-amber-300">
                            <Crown size={10} />
                            Founder
                          </span>
                        ) : u.role === "admin" ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/15 border border-indigo-500/30 text-indigo-300">
                            <Shield size={10} />
                            Admin
                          </span>
                        ) : u.role === "manager" ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                            <Sparkles size={10} />
                            Manager
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {/* Live Presence & Link Badges Row */}
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {renderPresenceBadge(u, false)}
                      {u.linked_banned_alt && (
                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                          ⚠ Linked Alt
                        </span>
                      )}
                      {isMainAdmin && userLinkSummaries[u.id]?.linkedGuestCount > 0 && (
                        <button
                          onClick={() => {
                            setLinksFilter("all");
                            setLinksSearch(u.username);
                            setActiveTab("links");
                          }}
                          className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30 hover:bg-rose-500/25 cursor-pointer"
                          title="View linked guest sessions for this member"
                        >
                          <Link2 size={8} className="inline mr-0.5" />
                          {userLinkSummaries[u.id].linkedGuestCount} Guest{userLinkSummaries[u.id].linkedGuestCount > 1 ? "s" : ""}
                        </button>
                      )}
                      {isMainAdmin && userLinkSummaries[u.id]?.linkedAltCount > 0 && (
                        <button
                          onClick={() => {
                            setLinksFilter("alts");
                            setLinksSearch(u.username);
                            setActiveTab("links");
                          }}
                          className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-purple-500/15 text-purple-300 border border-purple-500/30 hover:bg-purple-500/25 cursor-pointer"
                        >
                          {userLinkSummaries[u.id].linkedAltCount} Alt
                        </button>
                      )}
                    </div>

                    {/* Bio Snippet (only if present) */}
                    {u.bio && (
                      <p className="text-[11px] text-slate-400 line-clamp-2 bg-black/25 px-2.5 py-2 rounded-xl border border-white/[0.05]">
                        {u.bio}
                      </p>
                    )}

                    {/* Bottom Action Bar: Styled Role Select + Touch-Friendly Action Buttons */}
                    <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-white/[0.06]">
                      <div className="flex-1 min-w-0">
                        {isThisUserMainAdmin ? (
                          <span className="text-[11px] font-bold text-amber-300/90 flex items-center gap-1.5">
                            <Crown size={12} className="text-amber-400" />
                            Root Main Admin
                          </span>
                        ) : isMainAdmin ? (
                          <AdminSelect
                            value={(u.role || "user") as UserRole}
                            onChange={(nextRole) => {
                              setPendingAction({
                                type: "role_change",
                                targetId: u.id,
                                targetName: u.username,
                                newRole: nextRole,
                              });
                            }}
                            fullWidth
                            align="left"
                            ariaLabel={`Assign role for ${u.username}`}
                            options={[
                              { value: "user", label: "Member", dotClass: "bg-slate-400" },
                              { value: "manager", label: "Manager", icon: <Sparkles size={11} className="text-emerald-400" />, accentClass: "text-emerald-200" },
                              { value: "admin", label: "Admin", icon: <Shield size={11} className="text-indigo-400" />, accentClass: "text-indigo-200" },
                            ]}
                          />
                        ) : (
                          <span className="text-xs text-slate-400 capitalize">
                            Role: {u.role || "Member"}
                          </span>
                        )}
                      </div>

                      {!isThisUserMainAdmin && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          {canSuspendPlatformUser(u) && (
                            <>
                              {!u.is_banned && u.linked_banned_alt && (
                                <button
                                  onClick={() => {
                                    setPendingAction({
                                      type: "toggle_ban",
                                      targetId: u.id,
                                      targetName: u.username,
                                      newBanState: false,
                                    });
                                  }}
                                  className="px-2.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1 bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                                  title="Unblock Device / Lift Restrictions"
                                >
                                  <Unlock size={13} />
                                </button>
                              )}
                              <button
                                onClick={() => {
                                  setPendingAction({
                                    type: "toggle_ban",
                                    targetId: u.id,
                                    targetName: u.username,
                                    newBanState: !u.is_banned,
                                  });
                                }}
                                className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                                  u.is_banned
                                    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                                    : "bg-rose-500/15 text-rose-300 border border-rose-500/30"
                                }`}
                              >
                                {u.is_banned ? (
                                  <>
                                    <Unlock size={12} />
                                    <span>Lift</span>
                                  </>
                                ) : (
                                  <>
                                    <Ban size={12} />
                                    <span>Suspend</span>
                                  </>
                                )}
                              </button>
                            </>
                          )}

                          {(isMainAdmin || isStaffAdmin) && (
                            <button
                              onClick={() => {
                                setPendingAction({
                                  type: "delete_user",
                                  targetId: u.id,
                                  targetName: u.username,
                                });
                              }}
                              className="p-2 rounded-xl bg-white/[0.04] hover:bg-rose-500/20 border border-white/[0.06] text-slate-400 hover:text-rose-300 transition-colors"
                              title="Delete Account"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}

                          {isManager && !isStaffAdmin && !isMainAdmin && (
                            <span className="text-[10px] text-slate-500 italic">View Only</span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            )}

            {/* DESKTOP VIEW: POLISHED MODERN DATA TABLE */}
            {!isLoadingData && (
              <div className="hidden md:block bg-[#11121A] border border-white/10 rounded-3xl overflow-visible shadow-xl">
              <div className="overflow-x-auto lg:overflow-visible">
                <table className="w-full text-left text-xs sm:text-sm border-collapse">
                  <thead>
                    <tr className="border-b border-white/[0.07] bg-white/[0.02] text-slate-400/90 text-[11px] font-bold uppercase tracking-wider">
                      <th className="px-5 py-3.5 rounded-tl-3xl">Member</th>
                      <th className="px-4 py-3.5">Role</th>
                      <th className="px-4 py-3.5">Live Presence</th>
                      <th className="px-4 py-3.5 text-center">Assign Role</th>
                      <th className="px-5 py-3.5 text-right rounded-tr-3xl">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {filteredUsers.map((u) => {
                      const isThisUserMainAdmin = u.role === "super_admin";

                      return (
                        <tr
                          key={u.id}
                          className={`transition-colors ${
                            u.is_banned
                              ? "bg-rose-950/10 hover:bg-rose-950/20"
                              : "hover:bg-white/[0.025]"
                          }`}
                        >
                          {/* Member Info */}
                          <td className="px-5 py-3.5">
                            <div className="flex items-center gap-3">
                              <div className="relative shrink-0">
                                <div className="w-10 h-10 rounded-full overflow-hidden bg-indigo-900/40 border border-white/10 flex items-center justify-center">
                                  {u.avatar && typeof u.avatar === "string" && u.avatar.includes("http") ? (
                                    <img src={u.avatar} alt={u.username || "user"} className="w-full h-full object-cover" />
                                  ) : (
                                    <UserAvatar avatar={u.avatar || "user"} color="#6366F1" size="md" className="!rounded-full" />
                                  )}
                                </div>
                                <span
                                  className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-[#11121A] ${getPresenceDotClass(u)}`}
                                />
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-bold text-white truncate max-w-[180px]">
                                    {u.displayName || u.username}
                                  </span>
                                  <button
                                    onClick={() => {
                                      setPendingNameEdit({
                                        targetId: u.id,
                                        targetUsername: u.username,
                                        currentDisplayName: u.displayName || u.username,
                                      });
                                      setNewDisplayNameInput(u.displayName || u.username);
                                    }}
                                    className="p-1 rounded-lg text-slate-500 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                                    title="Edit Shown Name"
                                  >
                                    <Edit3 size={11} />
                                  </button>
                                  <Link
                                    href={`/profile/${u.id}`}
                                    className="text-xs text-indigo-300/90 hover:text-indigo-200 transition-colors truncate inline-flex items-center gap-0.5"
                                    title="View Profile"
                                  >
                                    <span>@{u.username}</span>
                                    <ExternalLink size={10} className="text-slate-500" />
                                  </Link>
                                  {isThisUserMainAdmin && (
                                    <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 tracking-wide">
                                      FOUNDER
                                    </span>
                                  )}
                                </div>
                                {(u.bio || u.linked_banned_alt || (isMainAdmin && (userLinkSummaries[u.id]?.linkedGuestCount > 0 || userLinkSummaries[u.id]?.linkedAltCount > 0))) && (
                                  <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                    {u.bio && (
                                      <p className="text-[11px] text-slate-400/90 truncate max-w-[200px]">
                                        {u.bio}
                                      </p>
                                    )}
                                    {u.linked_banned_alt && (
                                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                                        ⚠ Linked Alt
                                      </span>
                                    )}
                                    {isMainAdmin && userLinkSummaries[u.id]?.linkedGuestCount > 0 && (
                                      <button
                                        onClick={() => {
                                          setLinksFilter("all");
                                          setLinksSearch(u.username);
                                          setActiveTab("links");
                                        }}
                                        className="inline-flex items-center gap-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30 hover:bg-rose-500/25 cursor-pointer"
                                        title="View linked guest sessions for this member"
                                      >
                                        <Link2 size={8} />
                                        {userLinkSummaries[u.id].linkedGuestCount} Guest{userLinkSummaries[u.id].linkedGuestCount > 1 ? "s" : ""}
                                      </button>
                                    )}
                                    {isMainAdmin && userLinkSummaries[u.id]?.linkedAltCount > 0 && (
                                      <button
                                        onClick={() => {
                                          setLinksFilter("alts");
                                          setLinksSearch(u.username);
                                          setActiveTab("links");
                                        }}
                                        className="inline-flex items-center gap-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-purple-500/15 text-purple-300 border border-purple-500/30 hover:bg-purple-500/25 cursor-pointer"
                                        title="View linked registered alt accounts"
                                      >
                                        {userLinkSummaries[u.id].linkedAltCount} Alt
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>

                          {/* Role Badge */}
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            {isThisUserMainAdmin || u.role === "super_admin" ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-500/15 border border-amber-500/30 text-amber-300">
                                <Crown size={11} className="text-amber-400" />
                                Main Admin
                              </span>
                            ) : u.role === "admin" ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-500/15 border border-indigo-500/30 text-indigo-300">
                                <Shield size={11} className="text-indigo-400" />
                                Admin
                              </span>
                            ) : u.role === "manager" ? (
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                                <Sparkles size={11} className="text-emerald-400" />
                                Manager
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-white/[0.04] border border-white/10 text-slate-400">
                                Member
                              </span>
                            )}
                          </td>

                          {/* Live Presence (shows Suspended badge only when banned) */}
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {renderPresenceBadge(u, false)}
                              {u.is_banned && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 border border-rose-500/35 text-rose-300">
                                  <Ban size={10} className="text-rose-400" />
                                  Suspended
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Role Select Dropdown */}
                          <td className="px-4 py-3.5 text-center whitespace-nowrap">
                            {isThisUserMainAdmin ? (
                              <span className="text-[11px] text-slate-500 italic">Root Authority</span>
                            ) : isMainAdmin ? (
                              <AdminSelect
                                value={(u.role || "user") as UserRole}
                                onChange={(nextRole) => {
                                  setPendingAction({
                                    type: "role_change",
                                    targetId: u.id,
                                    targetName: u.username,
                                    newRole: nextRole,
                                  });
                                }}
                                align="right"
                                triggerClassName="min-w-[132px]"
                                ariaLabel={`Assign role for ${u.username}`}
                                options={[
                                  { value: "user", label: "Member", dotClass: "bg-slate-400" },
                                  { value: "manager", label: "Manager", icon: <Sparkles size={11} className="text-emerald-400" />, accentClass: "text-emerald-200" },
                                  { value: "admin", label: "Admin", icon: <Shield size={11} className="text-indigo-400" />, accentClass: "text-indigo-200" },
                                ]}
                              />
                            ) : (isStaffAdmin || isManager) && (u.role === "user" || !u.role) ? (
                              <AdminSelect
                                value={(u.role || "user") as UserRole}
                                onChange={(nextRole) => {
                                  setPendingAction({
                                    type: "role_change",
                                    targetId: u.id,
                                    targetName: u.username,
                                    newRole: nextRole,
                                  });
                                }}
                                align="right"
                                triggerClassName="min-w-[138px] border-emerald-500/30 text-emerald-300"
                                ariaLabel={`Appoint role for ${u.username}`}
                                options={[
                                  { value: "user", label: "Member", dotClass: "bg-slate-400" },
                                  { value: "manager", label: "Appoint Manager", icon: <Sparkles size={11} className="text-emerald-400" />, accentClass: "text-emerald-200" },
                                ]}
                              />
                            ) : (
                              <span
                                className="text-[11px] text-slate-500 border border-white/5 px-2 py-1 rounded-lg bg-black/20"
                                title="Only Main Admin can modify Admin & Manager roles"
                              >
                                Locked (Main Admin Only)
                              </span>
                            )}
                          </td>

                          {/* Actions */}
                          <td className="px-5 py-4 text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-2">
                              {!isThisUserMainAdmin && (
                                <>
                                  {canSuspendPlatformUser(u) && (
                                    <>
                                      {!u.is_banned && u.linked_banned_alt && (
                                        <button
                                          onClick={() => {
                                            setPendingAction({
                                              type: "toggle_ban",
                                              targetId: u.id,
                                              targetName: u.username,
                                              newBanState: false,
                                            });
                                          }}
                                          className="px-2.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/20"
                                          title="Clear device/IP block and restore normal access"
                                        >
                                          <Unlock size={12} />
                                          <span>Unblock</span>
                                        </button>
                                      )}
                                      <button
                                        onClick={() => {
                                          setPendingAction({
                                            type: "toggle_ban",
                                            targetId: u.id,
                                            targetName: u.username,
                                            newBanState: !u.is_banned,
                                          });
                                        }}
                                        className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                                          u.is_banned
                                            ? "bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/20"
                                            : "bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/20"
                                        }`}
                                      >
                                        {u.is_banned ? (
                                          <>
                                            <Unlock size={12} />
                                            <span>Lift Ban</span>
                                          </>
                                        ) : (
                                          <>
                                            <Ban size={12} />
                                            <span>Suspend</span>
                                          </>
                                        )}
                                      </button>
                                    </>
                                  )}

                                  {(isMainAdmin || isStaffAdmin) && (
                                    <button
                                      onClick={() => {
                                        setPendingAction({
                                          type: "delete_user",
                                          targetId: u.id,
                                          targetName: u.username,
                                        });
                                      }}
                                      className="p-1.5 rounded-xl bg-white/5 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition-colors cursor-pointer"
                                      title="Permanently remove user"
                                    >
                                      <Trash2 size={14} />
                                    </button>
                                  )}

                                  {isManager && !isStaffAdmin && !isMainAdmin && (
                                    <span className="text-[11px] text-slate-500 italic">View Only</span>
                                  )}
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            )}

          </div>
        )}

        {/* TAB 2: ACTIVE ROOMS & PRIVATE HANGOUTS */}
        {activeTab === "rooms" && (
          <div className="space-y-4">
            
            {/* Filter & Search controls */}
            <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 bg-[#11121A] border border-white/10 p-3 sm:p-3.5 rounded-2xl shadow-md">
              {/* Search rooms */}
              <div className="relative flex-1 max-w-sm">
                <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  placeholder="Search rooms by name or category..."
                  value={roomSearch}
                  onChange={(e) => setRoomSearch(e.target.value)}
                  className="w-full pl-9 pr-8 py-1.5 bg-black/40 border border-white/10 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                />
                {roomSearch && (
                  <button
                    onClick={() => setRoomSearch("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 p-0.5 cursor-pointer"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>

              {/* Status chips */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0 no-scrollbar">
                {(
                  [
                    { id: "all", label: "All Rooms", count: rooms.length },
                    { id: "active", label: "🟢 Active", count: rooms.filter((r) => r.currentCount > 0).length },
                    { id: "public", label: "🌐 Public", count: rooms.filter((r) => !r.isLocked).length },
                    { id: "locked", label: "🔒 Locked", count: lockedRoomsCount },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setRoomFilter(f.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer flex items-center gap-1.5 ${
                      roomFilter === f.id
                        ? "bg-indigo-600 text-white shadow-sm"
                        : "bg-black/30 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <span>{f.label}</span>
                    <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                      roomFilter === f.id ? "bg-white/20 text-white" : "bg-white/5 text-slate-500"
                    }`}>
                      {f.count}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Rooms Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredRooms.length === 0 ? (
                <div className="col-span-full py-14 text-center text-slate-500 bg-[#11121A] border border-white/5 rounded-3xl text-sm">
                  No active voice hangouts matching this filter.
                </div>
              ) : (
                filteredRooms.map((room) => {
                  const isLocked = Boolean(room.isLocked);

                  return (
                    <div
                      key={room.id}
                      className="bg-[#11121A] border border-white/10 rounded-2xl p-4 sm:p-5 shadow-xl flex flex-col justify-between hover:border-white/20 transition-all group"
                    >
                      <div>
                        {/* Top Bar: Category & Privacy Badge */}
                        <div className="flex items-center justify-between gap-2 mb-2.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded-full border border-indigo-500/20">
                            {room.category}
                          </span>

                          {isLocked ? (
                            <span className="flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300">
                              <Lock size={10} className="text-amber-400" />
                              Private
                            </span>
                          ) : (
                            <span className="flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-300">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                              Public
                            </span>
                          )}
                        </div>

                        {/* Title & Description */}
                        <h2 className="text-base font-bold text-white group-hover:text-indigo-300 transition-colors mb-1 truncate">
                          {room.name}
                        </h2>
                        <p className="text-xs text-slate-400 line-clamp-2 mb-3 leading-relaxed">
                          {room.description || "Voice hangout space"}
                        </p>

                        {/* Live Participant Avatars */}
                        <div className="bg-black/30 border border-white/5 rounded-xl p-2.5 mb-3">
                          <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1.5">
                            <span>Live Speakers</span>
                            <span className="font-semibold text-white">
                              {room.currentCount} / {room.maxParticipants}
                            </span>
                          </div>

                          <div className="flex items-center gap-1 flex-wrap min-h-[28px]">
                            {room.participants && room.participants.length > 0 ? (
                              room.participants.map((p, idx) => {
                                const linkMatch = isMainAdmin
                                  ? guestLinkByGuestId.get((p.id || "").toLowerCase()) ||
                                    guestLinkByGuestId.get((p.identity || "").toLowerCase())
                                  : undefined;
                                const isFlaggedGuest =
                                  linkMatch &&
                                  (linkMatch.topConfidence === "high" ||
                                    linkMatch.topConfidence === "medium");
                                const topLinkedUser = linkMatch?.linkedUsers?.[0];
                                const avatarTitle = isFlaggedGuest && topLinkedUser
                                  ? `${p.name} (Guest • ${linkMatch.topScore}% match to @${topLinkedUser.username})`
                                  : `${p.name} (${p.role})`;

                                return (
                                  <button
                                    key={idx}
                                    type="button"
                                    onClick={() => {
                                      if (isFlaggedGuest) {
                                        setLinksFilter("all");
                                        setLinksSearch(p.name || p.identity);
                                        setActiveTab("links");
                                      }
                                    }}
                                    className={`relative w-6 h-6 rounded-full bg-indigo-900/40 overflow-hidden flex items-center justify-center text-[9px] ${
                                      isFlaggedGuest
                                        ? linkMatch.topConfidence === "high"
                                          ? "ring-2 ring-rose-500 cursor-pointer"
                                          : "ring-2 ring-amber-400 cursor-pointer"
                                        : "border border-white/10"
                                    }`}
                                    title={avatarTitle}
                                  >
                                    {p.avatar && typeof p.avatar === "string" && p.avatar.includes("http") ? (
                                      <img src={p.avatar} alt={p.name || "speaker"} className="w-full h-full object-cover" />
                                    ) : (
                                      <UserAvatar avatar={p.avatar || "user"} color="#6366F1" size="sm" className="!rounded-full" />
                                    )}
                                  </button>
                                );
                              })
                            ) : (
                              <span className="text-[10px] text-slate-500 italic">No speakers connected</span>
                            )}
                          </div>
                        </div>

                        <div className="text-[10px] text-slate-500 mb-3 truncate">
                          Creator: <strong className="text-slate-400">{room.creatorId || "System"}</strong>
                        </div>
                      </div>

                      {/* Action Buttons: Unlock (Super Admin) & Force Terminate */}
                      <div className="flex items-center gap-2 mt-2">
                        {isLocked && (
                          <button
                            onClick={() => handleUnlockRoom(room.id)}
                            disabled={unlockingRoomId === room.id}
                            className="flex-1 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                            title="Unlock this room as Super Admin"
                          >
                            <Unlock size={12} />
                            <span>{unlockingRoomId === room.id ? "Unlocking..." : "Unlock Room"}</span>
                          </button>
                        )}
                        <button
                          onClick={() => {
                            setPendingAction({
                              type: "delete_room",
                              targetId: room.id,
                              targetName: room.name,
                            });
                          }}
                          className={`${isLocked ? "flex-1" : "w-full"} py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 text-rose-300 font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer`}
                        >
                          <Trash2 size={12} />
                          <span>Force Terminate</span>
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

          </div>
        )}

        {/* TAB: MODERATION DESK (MANAGERS, ADMINS & SUPER ADMINS) */}
        {activeTab === "desk" && (
          <div className="space-y-4">
            {/* Desk Top Navigation Bar & Sub-Filters */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-[#11121A] border border-white/10 p-3.5 rounded-2xl shadow-md">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
                <button
                  onClick={() => setDeskSubFilter("all")}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                    deskSubFilter === "all"
                      ? "bg-indigo-600 text-white shadow-sm"
                      : "bg-black/30 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  All Infractions ({totalDeskCount})
                </button>
                <button
                  onClick={() => setDeskSubFilter("platform")}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                    deskSubFilter === "platform"
                      ? "bg-rose-600 text-white shadow-sm"
                      : "bg-black/30 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Platform Suspensions ({platformBannedUsers.length})
                </button>
                <button
                  onClick={() => setDeskSubFilter("rooms")}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                    deskSubFilter === "rooms"
                      ? "bg-amber-600 text-white shadow-sm"
                      : "bg-black/30 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Room-Level Bans ({groupedRoomBans.length})
                </button>
                <button
                  onClick={() => setDeskSubFilter("reports")}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer flex items-center gap-1.5 ${
                    deskSubFilter === "reports"
                      ? "bg-purple-600 text-white shadow-sm"
                      : "bg-black/30 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <span>Reports</span>
                  <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                    deskSubFilter === "reports" ? "bg-white/20 text-white" : "bg-white/5 text-slate-400"
                  }`}>
                    {reportCounts.pending} pending
                  </span>
                </button>
              </div>

              {/* Search Box */}
              <div className="relative w-full md:w-64">
                <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  placeholder="Search desk by handle or room..."
                  value={deskSearch}
                  onChange={(e) => setDeskSearch(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 bg-black/40 border border-white/10 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            {/* Clearance Notice for Managers */}
            {isManager && !isStaffAdmin && !isMainAdmin && (
              <div className="p-3.5 rounded-2xl bg-indigo-950/30 border border-indigo-500/20 flex items-center gap-2.5 text-xs text-indigo-200">
                <Info size={16} className="text-indigo-400 shrink-0" />
                <span>
                  <strong>Manager Clearance:</strong> You have full visibility into platform infractions and the ability to unban users from rooms. Lifting platform-level suspensions requires Admin or Super Admin clearance.
                </span>
              </div>
            )}

            {/* SECTION 1: PLATFORM SUSPENSIONS */}
            {(deskSubFilter === "all" || deskSubFilter === "platform") && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <ShieldAlert size={16} className="text-rose-400" />
                    <span>Platform Suspensions</span>
                    <span className="text-[11px] font-normal text-slate-400">({platformBannedUsers.length})</span>
                  </h3>
                </div>

                {platformBannedUsers
                  .filter((u) => {
                    if (!deskSearch) return true;
                    const q = deskSearch.toLowerCase();
                    return (
                      (u.username || "").toLowerCase().includes(q) ||
                      (u.displayName || "").toLowerCase().includes(q) ||
                      (u.banned_reason || "").toLowerCase().includes(q)
                    );
                  })
                  .length === 0 ? (
                  <div className="p-6 rounded-2xl bg-[#11121A] border border-white/5 text-center text-xs text-slate-500">
                    No platform-level suspensions matching this view.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {platformBannedUsers
                      .filter((u) => {
                        if (!deskSearch) return true;
                        const q = deskSearch.toLowerCase();
                        return (
                          (u.username || "").toLowerCase().includes(q) ||
                          (u.displayName || "").toLowerCase().includes(q) ||
                          (u.banned_reason || "").toLowerCase().includes(q)
                        );
                      })
                      .map((bannedUser) => (
                        <div
                          key={bannedUser.id}
                          className="bg-[#11121A] border border-rose-500/20 rounded-2xl p-4 shadow-lg flex flex-col justify-between gap-3 hover:border-rose-500/40 transition-all"
                        >
                          <div className="flex items-start gap-3">
                            <div className="relative shrink-0">
                              <UserAvatar
                                avatar={bannedUser.avatar || "user"}
                                color="#F43F5E"
                                size="md"
                                className="!rounded-full border border-rose-500/30"
                              />
                              <div className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-rose-600 border border-black flex items-center justify-center text-white">
                                <Ban size={10} />
                              </div>
                            </div>

                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 mb-0.5">
                                <span className="text-sm font-bold text-white truncate">
                                  {bannedUser.displayName || bannedUser.username}
                                </span>
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30 shrink-0 uppercase">
                                  {bannedUser.is_banned ? "Suspended" : "Device Blocked"}
                                </span>
                              </div>
                              <div className="text-xs text-slate-400 font-mono">@{bannedUser.username}</div>

                              {/* Ban Reason */}
                              <div className="mt-2 p-2 rounded-xl bg-black/40 border border-white/5 text-xs text-rose-200/90 leading-relaxed">
                                <span className="font-semibold text-rose-400">Reason: </span>
                                {bannedUser.banned_reason || "Violation of YapClub community guidelines"}
                              </div>
                            </div>
                          </div>

                          {/* Action row */}
                          <div className="flex items-center justify-between border-t border-white/5 pt-2 text-[11px] text-slate-500">
                            <span>UID: {(bannedUser.id || "").slice(0, 8)}...</span>

                            {canSuspendPlatformUser(bannedUser) ? (
                              <button
                                onClick={() =>
                                  setPendingAction({
                                    type: "toggle_ban",
                                    targetId: bannedUser.id,
                                    targetName: bannedUser.username,
                                    newBanState: false,
                                  })
                                }
                                className="px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold cursor-pointer active:scale-95 transition-all flex items-center gap-1.5"
                              >
                                <CheckCircle2 size={13} />
                                <span>Lift Suspension</span>
                              </button>
                            ) : (
                              <span className="text-[10px] text-slate-400 italic">
                                Admin clearance required to unban
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}

            {/* SECTION 2: ROOM-LEVEL BANS */}
            {(deskSubFilter === "all" || deskSubFilter === "rooms") && (
              <div className="space-y-3 pt-2">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Radio size={16} className="text-amber-400" />
                    <span>Room-Level Bans</span>
                    <span className="text-[11px] font-normal text-slate-400">
                      ({groupedRoomBans.length} distinct {groupedRoomBans.length === 1 ? "user" : "users"})
                    </span>
                  </h3>

                  {/* Clean up utility button */}
                  {(isMainAdmin || isStaffAdmin) && (
                    <button
                      onClick={handleSanitizeStaleRoomBans}
                      disabled={isSanitizingBans}
                      className="px-2.5 py-1 rounded-xl bg-white/5 hover:bg-amber-500/15 border border-white/10 hover:border-amber-500/30 text-slate-400 hover:text-amber-300 text-xs font-medium flex items-center gap-1.5 transition-all cursor-pointer self-start sm:self-auto"
                      title="Sync and remove platform-suspended accounts from room-level lists"
                    >
                      <RefreshCw size={12} className={isSanitizingBans ? "animate-spin text-amber-400" : ""} />
                      <span>{isSanitizingBans ? "Syncing..." : "Sync & Sanitize Lists"}</span>
                    </button>
                  )}
                </div>

                {groupedRoomBans
                  .filter((b) => {
                    if (!deskSearch) return true;
                    const q = deskSearch.toLowerCase();
                    return (
                      (b.bannedIdentity || "").toLowerCase().includes(q) ||
                      (b.user?.displayName || "").toLowerCase().includes(q) ||
                      b.rooms.some((r) => (r.roomName || "").toLowerCase().includes(q))
                    );
                  })
                  .length === 0 ? (
                  <div className="p-6 rounded-2xl bg-[#11121A] border border-white/5 text-center text-xs text-slate-500">
                    No active room-level bans across live junctions.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {groupedRoomBans
                      .filter((b) => {
                        if (!deskSearch) return true;
                        const q = deskSearch.toLowerCase();
                        return (
                          (b.bannedIdentity || "").toLowerCase().includes(q) ||
                          (b.user?.displayName || "").toLowerCase().includes(q) ||
                          b.rooms.some((r) => (r.roomName || "").toLowerCase().includes(q))
                        );
                      })
                      .map((banItem) => (
                        <div
                          key={banItem.bannedIdentity}
                          className="bg-[#11121A] border border-amber-500/20 rounded-2xl p-4 shadow-lg flex flex-col justify-between gap-3 hover:border-amber-500/40 transition-all"
                        >
                          <div>
                            {/* Header: User avatar + identity + room count */}
                            <div className="flex items-start justify-between gap-2.5 mb-2.5">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div className="relative shrink-0">
                                  <UserAvatar
                                    avatar={banItem.user?.avatar || "user"}
                                    color="#F59E0B"
                                    size="md"
                                    className="!rounded-full border border-amber-500/30"
                                  />
                                  <div className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-amber-600 border border-black flex items-center justify-center text-white">
                                    <Radio size={9} />
                                  </div>
                                </div>
                                <div className="min-w-0">
                                  <div className="text-sm font-bold text-white truncate">
                                    {banItem.user?.displayName || banItem.bannedIdentity}
                                  </div>
                                  <div className="text-xs text-slate-400 font-mono">@{banItem.bannedIdentity}</div>
                                </div>
                              </div>

                              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20 shrink-0">
                                {banItem.rooms.length} {banItem.rooms.length === 1 ? "Room" : "Rooms"}
                              </span>
                            </div>

                            {/* Rooms list tags with quick individual unban (x) */}
                            <div className="mt-1">
                              <div className="text-[10px] font-semibold text-slate-400 mb-1.5 flex items-center gap-1">
                                <span>Banned in Junctions:</span>
                              </div>
                              <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto pr-1">
                                {banItem.rooms.map((r) => (
                                  <div
                                    key={r.roomId}
                                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-black/40 border border-white/10 text-xs text-slate-200"
                                  >
                                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                                    <span className="truncate max-w-[120px]">{r.roomName}</span>
                                    <button
                                      onClick={() => handleRoomUnban(r.roomId, banItem.bannedIdentity)}
                                      className="text-slate-400 hover:text-rose-400 p-0.5 rounded transition-colors cursor-pointer"
                                      title={`Unban from ${r.roomName}`}
                                    >
                                      <X size={11} />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </div>

                          {/* Bottom unban button */}
                          <div className="pt-2 border-t border-white/5 flex items-center gap-2">
                            <button
                              onClick={() => handleRoomUnbanAll(banItem.bannedIdentity, banItem.rooms.map((r) => r.roomId))}
                              className="w-full py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-all active:scale-95"
                            >
                              <Unlock size={12} />
                              <span>Unban from All {banItem.rooms.length} {banItem.rooms.length === 1 ? "Room" : "Rooms"}</span>
                            </button>
                          </div>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}

            {/* SECTION 3: REPORTS & FLAGGED ACTIVITY */}
            {(deskSubFilter === "all" || deskSubFilter === "reports") && (
              <div className="space-y-3 pt-2">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Flag size={16} className="text-purple-400" />
                    <span>Reported Users & Infractions</span>
                    <span className="text-[11px] font-normal text-slate-400">({filteredReports.length})</span>
                  </h3>

                  {/* Status filter chips for reports */}
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
                    {(
                      [
                        { id: "all", label: `All (${reportCounts.all})` },
                        { id: "pending", label: `Pending (${reportCounts.pending})` },
                        { id: "dismissed", label: `Dismissed (${reportCounts.dismissed})` },
                        { id: "resolved", label: `Resolved (${reportCounts.resolved})` },
                      ] as const
                    ).map((st) => (
                      <button
                        key={st.id}
                        onClick={() => setReportFilter(st.id)}
                        className={`px-2.5 py-1 rounded-xl text-[11px] font-semibold whitespace-nowrap transition-all cursor-pointer ${
                          reportFilter === st.id
                            ? "bg-purple-600 text-white shadow-sm"
                            : "bg-white/5 text-slate-400 hover:text-slate-200 hover:bg-white/10"
                        }`}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Moderator Action Guide Notice */}
                <div className="px-3.5 py-2 rounded-xl bg-purple-950/25 border border-purple-500/20 text-xs text-purple-200 flex items-center gap-2">
                  <Info size={14} className="text-purple-400 shrink-0" />
                  <span>
                    <strong>Action Guide:</strong> <strong>Dismiss</strong> marks non-violating or false reports as reviewed without penalizing the user. <strong>Delete</strong> permanently purges the entry. <strong>Suspend Account</strong> penalizes the reported user.
                  </span>
                </div>

                {filteredReports.length === 0 ? (
                  <div className="p-8 rounded-2xl bg-[#11121A] border border-white/5 text-center text-xs text-slate-500">
                    <Flag size={24} className="mx-auto mb-2 text-slate-600 opacity-60" />
                    <p className="font-semibold text-slate-400">No reports found matching this view</p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      When participants report users in voice rooms with proper reasons, they will be listed here for review.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {filteredReports.map((r) => {
                      const isPending = r.status === "pending";
                      const isResolved = r.status === "resolved";
                      const isBusy = isActioningReport === r.id;

                      const category = r.category || "General";
                      const rawReason = r.reason || "Reported for community guidelines violation";
                      const displayReason = rawReason.startsWith(`[${category}]`)
                        ? rawReason.replace(`[${category}]`, "").trim()
                        : rawReason;

                      return (
                        <div
                          key={r.id}
                          className="bg-[#11121A] border border-purple-500/20 rounded-2xl p-4 shadow-lg flex flex-col justify-between gap-3 hover:border-purple-500/40 transition-all"
                        >
                          <div>
                            {/* Card Top: Target User + Status Badge */}
                            <div className="flex items-start justify-between gap-2.5 mb-2.5">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div className="relative shrink-0">
                                  <UserAvatar
                                    avatar={r.targetAvatar || "user"}
                                    color="#A855F7"
                                    size="md"
                                    className="!rounded-full border border-purple-500/30"
                                  />
                                  <div className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-rose-600 border border-black flex items-center justify-center text-white">
                                    <AlertTriangle size={9} />
                                  </div>
                                </div>

                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="text-sm font-bold text-white truncate">{r.targetName}</span>
                                    {r.targetIsGuest ? (
                                      <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/25">
                                        Guest
                                      </span>
                                    ) : (
                                      <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/25">
                                        Member
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-xs text-slate-400 font-mono">@{r.targetUsername || r.targetIdentity}</div>
                                </div>
                              </div>

                              {/* Status Badge */}
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 uppercase tracking-wider ${
                                  isPending
                                    ? "bg-amber-500/20 text-amber-300 border border-amber-500/30 animate-pulse"
                                    : isResolved
                                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                                    : "bg-white/10 text-slate-400 border border-white/10"
                                }`}
                              >
                                {r.status}
                              </span>
                            </div>

                            {/* Room & Reporter metadata */}
                            <div className="grid grid-cols-2 gap-2 p-2.5 rounded-xl bg-black/40 border border-white/5 text-[11px] text-slate-400 mb-2.5">
                              <div>
                                <span className="text-slate-500 block text-[10px]">Room:</span>
                                <strong className="text-purple-300 truncate block">{r.junctionName}</strong>
                              </div>
                              <div>
                                <span className="text-slate-500 block text-[10px]">Reported by:</span>
                                <strong className="text-slate-200 truncate block">@{r.reporterName}</strong>
                              </div>
                            </div>

                            {/* Reason with Category Pill */}
                            <div className="p-3 rounded-xl bg-rose-950/20 border border-rose-500/20 text-xs text-rose-200 leading-relaxed">
                              <div className="flex items-center gap-1.5 mb-1">
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-rose-500/25 text-rose-300 border border-rose-500/30">
                                  {category}
                                </span>
                              </div>
                              <p className="whitespace-pre-wrap select-text break-words mt-1">{displayReason}</p>
                            </div>

                            {/* Timestamp */}
                            <div className="text-[10px] text-slate-500 mt-2 flex items-center justify-between gap-2 flex-wrap">
                              <span>
                                Reported on:{" "}
                                {new Date(r.timestamp).toLocaleString([], {
                                  month: "short",
                                  day: "numeric",
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </span>
                              {!isPending && r.updatedAt && (
                                <span className="text-slate-400">
                                  {r.status === "dismissed" ? "Dismissed" : "Resolved"}:{" "}
                                  {new Date(r.updatedAt).toLocaleString([], {
                                    month: "short",
                                    day: "numeric",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Action Buttons */}
                          <div className="flex items-center justify-between gap-2 border-t border-white/5 pt-2.5 mt-1">
                            <div className="flex items-center gap-2">
                              {isPending ? (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleUpdateReportStatus(r.id, "dismissed")}
                                  className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-emerald-500/20 border border-white/10 hover:border-emerald-500/30 text-slate-300 hover:text-emerald-300 text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                                  title="Dismiss report as not a violation (clears from Pending queue)"
                                >
                                  <CheckCircle2 size={12} className="text-emerald-400" />
                                  <span>Dismiss</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleUpdateReportStatus(r.id, "pending")}
                                  className="px-3 py-1.5 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-300 text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                                  title="Reopen report back into Pending review"
                                >
                                  <RefreshCw size={11} />
                                  <span>Reopen</span>
                                </button>
                              )}

                              {(isMainAdmin || isStaffAdmin) && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleDeleteReport(r.id)}
                                  className="px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-rose-500/20 border border-white/10 hover:border-rose-500/30 text-slate-400 hover:text-rose-300 text-xs font-medium transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                                  title="Permanently delete this report entry"
                                >
                                  <Trash2 size={12} />
                                  <span>Delete</span>
                                </button>
                              )}
                            </div>

                            {(isMainAdmin || isStaffAdmin) && (
                              <button
                                type="button"
                                onClick={() => {
                                  const matchedUser = users.find(
                                    (u) =>
                                      (r.targetUsername && (u.username || "").toLowerCase() === r.targetUsername.toLowerCase()) ||
                                      (r.targetIdentity && (u.username || "").toLowerCase() === r.targetIdentity.toLowerCase()) ||
                                      u.id === r.targetIdentity
                                  );
                                  const resolvedId = matchedUser?.id || r.targetIdentity;

                                  setPendingAction({
                                    type: "toggle_ban",
                                    targetId: resolvedId,
                                    targetName: r.targetName || r.targetUsername || r.targetIdentity,
                                    newBanState: true,
                                    linkedReportId: r.id,
                                  });
                                  setBanReasonInput(`[${category}] ${displayReason}`);
                                }}
                                className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition-all shadow-md shadow-rose-600/20 active:scale-95 cursor-pointer flex items-center gap-1.5"
                              >
                                <Ban size={12} />
                                <span>Suspend Account</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB: GUESTS & IDENTITY LINKS (SUPER ADMIN ONLY) */}
        {activeTab === "links" && isMainAdmin && (
          <GuestsLinksTab
            guests={guestLinks}
            registeredAlts={registeredAlts}
            stats={linkStats}
            migrationRequired={linksMigrationRequired}
            windowParam={linksWindow}
            onChangeWindow={(w) => {
              setLinksWindow(w);
              fetchIdentityLinks(w);
            }}
            isLoading={isLoadingLinks}
            onRefresh={() => fetchIdentityLinks()}
            searchQuery={linksSearch}
            onSearchChange={setLinksSearch}
            filter={linksFilter}
            onFilterChange={setLinksFilter}
            onRequestSuspendUser={(userId, username, reason) => {
              setBanReasonInput(reason);
              setPendingAction({
                type: "toggle_ban",
                targetId: userId,
                targetName: username,
                newBanState: true,
              });
            }}
          />
        )}

        {/* TAB 3: SYSTEM RULES & SECURITY POLICY */}
        {activeTab === "stats" && (
          <div className="space-y-4">
            <div className="bg-[#11121A] border border-white/10 rounded-3xl p-5 sm:p-7 space-y-4">
              <div>
                <h2 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
                  <ShieldCheck size={18} className="text-indigo-400" />
                  Administrative Hierarchy & Platform Policy
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  YapClub operates with a strict role hierarchy to protect members and preserve platform stability.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-amber-500/5 border border-amber-500/20 rounded-2xl p-4 space-y-2">
                  <div className="flex items-center gap-1.5 text-amber-300 font-bold text-xs sm:text-sm">
                    <Crown size={15} className="text-amber-400" />
                    Main Admin (jayanthadmin)
                  </div>
                  <ul className="text-[11px] sm:text-xs text-slate-300 space-y-1.5 list-disc pl-4 leading-relaxed">
                    <li>Absolute platform root authority.</li>
                    <li>Exclusive right to promote/demote Admins.</li>
                    <li>Exclusive right to toggle Platform Maintenance Mode.</li>
                    <li>Cannot be banned, demoted, or deleted.</li>
                    <li>Can terminate any room (public or private).</li>
                  </ul>
                </div>

                <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-2xl p-4 space-y-2">
                  <div className="flex items-center gap-1.5 text-indigo-300 font-bold text-xs sm:text-sm">
                    <Shield size={15} className="text-indigo-400" />
                    Appointed Admins
                  </div>
                  <ul className="text-[11px] sm:text-xs text-slate-300 space-y-1.5 list-disc pl-4 leading-relaxed">
                    <li>Platform moderation authority.</li>
                    <li>Can terminate private and public rooms.</li>
                    <li>Can suspend abusive regular users.</li>
                    <li><strong>Strict restriction:</strong> Cannot appoint fellow admins.</li>
                    <li>Cannot ban or demote fellow staff or root admin.</li>
                  </ul>
                </div>

                <div className="bg-emerald-500/5 border border-emerald-500/20 rounded-2xl p-4 space-y-2">
                  <div className="flex items-center gap-1.5 text-emerald-300 font-bold text-xs sm:text-sm">
                    <Sparkles size={15} className="text-emerald-400" />
                    Managers
                  </div>
                  <ul className="text-[11px] sm:text-xs text-slate-300 space-y-1.5 list-disc pl-4 leading-relaxed">
                    <li>Deck and speaker moderation authority.</li>
                    <li>Can mute, kick, and organize stage speakers.</li>
                    <li>Distinguished with a ⭐ Manager profile badge.</li>
                    <li>Access to Staff Desk to inspect bans and unban from rooms.</li>
                  </ul>
                </div>
              </div>
            </div>
          </div>
        )}

      </main>

      {/* CONFIRMATION ACTION MODAL */}
      {pendingAction && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-[#12131A] border border-white/15 rounded-3xl max-w-sm sm:max-w-md w-full p-5 sm:p-6 shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="w-11 h-11 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center mb-3 text-indigo-400">
              {pendingAction.type === "delete_room" || pendingAction.type === "delete_user" ? (
                <Trash2 size={22} className="text-rose-400" />
              ) : pendingAction.type === "toggle_ban" ? (
                <Ban size={22} className="text-amber-400" />
              ) : (
                <Crown size={22} className="text-amber-400" />
              )}
            </div>

            <h3 className="text-base sm:text-lg font-bold text-white mb-1.5">
              {pendingAction.type === "role_change" && `Promote / Demote @${pendingAction.targetName}`}
              {pendingAction.type === "toggle_ban" &&
                (pendingAction.newBanState ? `Suspend @${pendingAction.targetName}` : `Lift Suspension on @${pendingAction.targetName}`)}
              {pendingAction.type === "delete_user" && `Permanently Delete @${pendingAction.targetName}`}
              {pendingAction.type === "delete_room" && `Terminate "${pendingAction.targetName}"`}
            </h3>

            <p className="text-xs text-slate-400 mb-4 leading-relaxed">
              {pendingAction.type === "role_change" && (
                <>
                  Change @{pendingAction.targetName}&apos;s role to{" "}
                  <strong className="text-amber-300 uppercase">{pendingAction.newRole}</strong>?
                </>
              )}
              {pendingAction.type === "toggle_ban" &&
                (pendingAction.newBanState
                  ? "This user will be disconnected from voice rooms and blocked from participating."
                  : "This user will regain full access to voice hangouts and messaging.")}
              {pendingAction.type === "delete_user" &&
                "Irreversible action. Messages, rooms, and profile data will be deleted."}
              {pendingAction.type === "delete_room" &&
                "This hangout will terminate immediately and all speakers will be ejected."}
            </p>

            {pendingAction.type === "toggle_ban" && pendingAction.newBanState && (
              <div className="mb-4 space-y-3">
                <div>
                  <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                    Reason for Suspension:
                  </label>
                  <input
                    type="text"
                    value={banReasonInput}
                    onChange={(e) => setBanReasonInput(e.target.value)}
                    className="w-full px-3 py-2 bg-black/40 border border-white/10 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={blockDeviceAndIp}
                    onChange={(e) => setBlockDeviceAndIp(e.target.checked)}
                    className="mt-0.5 accent-rose-500"
                  />
                  <div className="text-xs">
                    <span className="font-semibold text-rose-200 block">
                      Block Device &amp; IP (Prevent Alt / Guest Evasion)
                    </span>
                    <span className="text-[10.5px] text-rose-300/80">
                      Blocks this device from creating new accounts or joining as a guest.
                    </span>
                  </div>
                </label>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                onClick={() => setPendingAction(null)}
                disabled={isSubmittingAction}
                className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>

              <button
                disabled={isSubmittingAction}
                onClick={() => {
                  if (pendingAction.type === "role_change" && pendingAction.newRole) {
                    handleRoleChange(pendingAction.targetId, pendingAction.newRole);
                  } else if (pendingAction.type === "toggle_ban") {
                    handleToggleBan(
                      pendingAction.targetId,
                      Boolean(pendingAction.newBanState),
                      banReasonInput
                    );
                  } else if (pendingAction.type === "delete_user") {
                    handleDeleteUser(pendingAction.targetId);
                  } else if (pendingAction.type === "delete_room") {
                    handleDeleteRoom(pendingAction.targetId);
                  }
                }}
                className={`px-4 py-2 rounded-xl text-white text-xs font-semibold cursor-pointer transition-colors ${
                  pendingAction.type === "delete_room" || pendingAction.type === "delete_user"
                    ? "bg-rose-600 hover:bg-rose-500"
                    : "bg-indigo-600 hover:bg-indigo-500"
                }`}
              >
                {isSubmittingAction ? "Processing..." : "Confirm"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SHOWN NAME EDIT MODAL */}
      {pendingNameEdit && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-[#12131A] border border-white/15 rounded-3xl max-w-sm w-full p-5 sm:p-6 shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="w-10 h-10 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center mb-3 text-indigo-400">
              <Edit3 size={20} />
            </div>

            <h3 className="text-base sm:text-lg font-bold text-white mb-1">
              Edit Shown Name
            </h3>
            <p className="text-xs text-slate-400 mb-3.5">
              Update display name for <strong className="text-slate-200">@{pendingNameEdit.targetUsername}</strong>.
            </p>

            <div className="mb-4">
              <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                Display Name:
              </label>
              <input
                type="text"
                value={newDisplayNameInput}
                onChange={(e) => setNewDisplayNameInput(e.target.value)}
                maxLength={32}
                placeholder="e.g. John Doe"
                className="w-full px-3 py-2 bg-black/40 border border-white/10 rounded-xl text-xs sm:text-sm text-white focus:outline-none focus:border-indigo-500 font-medium"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    handleUpdateDisplayName(pendingNameEdit.targetId, newDisplayNameInput);
                  }
                }}
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                onClick={() => setPendingNameEdit(null)}
                className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>

              <button
                disabled={isSavingName || !newDisplayNameInput.trim()}
                onClick={() => handleUpdateDisplayName(pendingNameEdit.targetId, newDisplayNameInput)}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer transition-colors disabled:opacity-50"
              >
                {isSavingName ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
