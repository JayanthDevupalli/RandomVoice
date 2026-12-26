import { supabaseAdmin } from "@/lib/supabase-admin";
import { getAllJunctions } from "@/lib/junctions-store";
import { isProfileBanned } from "@/lib/profile-constants";
import {
  GuestIdentityLinkRecord,
  IdentityLinkSignal,
  LinkConfidenceTier,
  LinkedRegisteredMatch,
  RegisteredAltPair,
  UserLinkedSummary,
  UserRole,
} from "@/lib/types";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UPSERT_THROTTLE_MS = 60_000;
const recentLinkWrites = new Map<string, number>();

// Remember briefly if table hasn't been created yet to avoid spamming failing queries
let tableMissingUntil = 0;

function isMissingTableError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  const msg = String(error.message || "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("could not find the table")
  );
}

/**
 * Parses a coarse Browser / OS label (e.g. "Chrome / Windows") so we never store raw User-Agent strings.
 */
export function parseUaFamily(ua?: string | null): string | null {
  if (!ua || typeof ua !== "string") return null;
  const s = ua.toLowerCase();

  let browser = "Browser";
  if (s.includes("edg/")) browser = "Edge";
  else if (s.includes("opr/") || s.includes("opera")) browser = "Opera";
  else if (s.includes("samsungbrowser")) browser = "Samsung";
  else if (s.includes("firefox/") || s.includes("fxios")) browser = "Firefox";
  else if (s.includes("crios") || (s.includes("chrome/") && !s.includes("edg/"))) browser = "Chrome";
  else if (s.includes("safari/") && !s.includes("chrome/")) browser = "Safari";

  let os = "Device";
  if (s.includes("iphone") || s.includes("ipad") || s.includes("ipod")) os = "iOS";
  else if (s.includes("android")) os = "Android";
  else if (s.includes("windows")) os = "Windows";
  else if (s.includes("mac os x") || s.includes("macintosh")) os = "macOS";
  else if (s.includes("cros")) os = "ChromeOS";
  else if (s.includes("linux")) os = "Linux";

  return `${browser} / ${os}`;
}

/**
 * Non-destructively records a user or guest identity observation in `public.identity_links`.
 * Never overwrites prior user <-> guest associations. Fails silently if migration isn't applied yet.
 */
export async function recordIdentityLink(params: {
  deviceHash?: string | null;
  deviceToken?: string | null;
  hwHash?: string | null;
  ipHash?: string | null;
  subnetHash?: string | null;
  userId?: string | null;
  guestId?: string | null;
  displayName?: string | null;
  userAgent?: string | null;
  currentJunctionId?: string | null;
}) {
  if (Date.now() < tableMissingUntil) return;

  const isRegistered = Boolean(params.userId && UUID_REGEX.test(params.userId));
  const identityType: "user" | "guest" = isRegistered ? "user" : "guest";
  const identityKey = isRegistered
    ? params.userId!
    : (params.guestId || "").trim();

  if (!identityKey) return;

  const deviceHash = (params.deviceHash || "").trim().slice(0, 80);
  const deviceToken = (params.deviceToken || "").trim().slice(0, 80);
  const hwHash = (params.hwHash || "").trim().slice(0, 80);
  const ipHash = (params.ipHash || "").trim().slice(0, 64);
  const subnetHash = (params.subnetHash || "").trim().slice(0, 64);

  // Need at least one correlation signal
  if (!deviceHash && !deviceToken && !hwHash && !ipHash) return;

  const junctionId = params.currentJunctionId ? params.currentJunctionId.slice(0, 128) : null;
  const throttleKey = `${identityType}|${identityKey}|${deviceToken}|${hwHash}|${ipHash}|${junctionId || ""}`;
  const now = Date.now();
  const prevAt = recentLinkWrites.get(throttleKey);
  if (prevAt && now - prevAt < UPSERT_THROTTLE_MS) return;

  const nowIso = new Date(now).toISOString();
  const uaFamily = parseUaFamily(params.userAgent);
  const displayName = params.displayName ? params.displayName.slice(0, 64) : null;

  try {
    const { data: existing, error: selErr } = await supabaseAdmin
      .from("identity_links")
      .select("id, seen_count")
      .eq("identity_type", identityType)
      .eq("identity_key", identityKey)
      .eq("device_token", deviceToken)
      .eq("hw_hash", hwHash)
      .eq("ip_hash", ipHash)
      .maybeSingle();

    if (selErr) {
      if (isMissingTableError(selErr)) {
        tableMissingUntil = now + 5 * 60_000;
      }
      return;
    }

    if (existing?.id) {
      const { error: updErr } = await supabaseAdmin
        .from("identity_links")
        .update({
          last_seen_at: nowIso,
          seen_count: (existing.seen_count || 1) + 1,
          ...(displayName ? { display_name: displayName } : {}),
          ...(deviceHash ? { device_hash: deviceHash } : {}),
          ...(subnetHash ? { subnet_hash: subnetHash } : {}),
          ...(uaFamily ? { ua_family: uaFamily } : {}),
          ...(junctionId ? { last_junction_id: junctionId } : {}),
        })
        .eq("id", existing.id);

      if (!updErr) {
        recentLinkWrites.set(throttleKey, now);
      }
      return;
    }

    const { error: insErr } = await supabaseAdmin.from("identity_links").insert({
      identity_type: identityType,
      identity_key: identityKey,
      user_id: isRegistered ? identityKey : null,
      guest_id: !isRegistered ? identityKey : null,
      display_name: displayName,
      device_hash: deviceHash,
      device_token: deviceToken,
      hw_hash: hwHash,
      ip_hash: ipHash,
      subnet_hash: subnetHash,
      ua_family: uaFamily,
      last_junction_id: junctionId,
      first_seen_at: nowIso,
      last_seen_at: nowIso,
      seen_count: 1,
    });

    if (insErr) {
      if (isMissingTableError(insErr)) {
        tableMissingUntil = now + 5 * 60_000;
      }
      return;
    }

    recentLinkWrites.set(throttleKey, now);
  } catch {
    // Never interrupt heartbeats or room joins
  }

  // Keep in-memory throttle map bounded
  if (recentLinkWrites.size > 5000) {
    const cutoff = now - UPSERT_THROTTLE_MS;
    for (const [k, ts] of Array.from(recentLinkWrites.entries())) {
      if (ts < cutoff) recentLinkWrites.delete(k);
    }
  }
}

interface NormalizedRow {
  identityType: "user" | "guest";
  identityKey: string;
  displayName: string | null;
  deviceHash: string;
  deviceToken: string;
  hwHash: string;
  ipHash: string;
  subnetHash: string;
  uaFamily: string | null;
  lastJunctionId: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  seenCount: number;
}

interface GroupData {
  key: string;
  displayName: string;
  rows: NormalizedRow[];
  deviceTokens: Set<string>;
  deviceHashes: Set<string>;
  hwHashes: Set<string>;
  ipHashes: Set<string>;
  subnetHashes: Set<string>;
  uaFamilies: Set<string>;
  junctionIds: Set<string>;
  firstSeenMs: number;
  lastSeenMs: number;
  firstSeenAt: string;
  lastSeenAt: string;
  seenCount: number;
  primaryUaFamily: string | null;
}

function buildGroups(rows: NormalizedRow[], targetType: "user" | "guest"): Map<string, GroupData> {
  const map = new Map<string, GroupData>();

  for (const r of rows) {
    if (r.identityType !== targetType || !r.identityKey) continue;
    const firstMs = Date.parse(r.firstSeenAt) || 0;
    const lastMs = Date.parse(r.lastSeenAt) || 0;

    let g = map.get(r.identityKey);
    if (!g) {
      g = {
        key: r.identityKey,
        displayName: r.displayName || r.identityKey,
        rows: [],
        deviceTokens: new Set(),
        deviceHashes: new Set(),
        hwHashes: new Set(),
        ipHashes: new Set(),
        subnetHashes: new Set(),
        uaFamilies: new Set(),
        junctionIds: new Set(),
        firstSeenMs: firstMs || Date.now(),
        lastSeenMs: lastMs || 0,
        firstSeenAt: r.firstSeenAt,
        lastSeenAt: r.lastSeenAt,
        seenCount: 0,
        primaryUaFamily: r.uaFamily,
      };
      map.set(r.identityKey, g);
    }

    g.rows.push(r);
    g.seenCount += r.seenCount || 1;
    if (r.deviceToken) g.deviceTokens.add(r.deviceToken);
    if (r.deviceHash) g.deviceHashes.add(r.deviceHash);
    if (r.hwHash) g.hwHashes.add(r.hwHash);
    if (r.ipHash) g.ipHashes.add(r.ipHash);
    if (r.subnetHash) g.subnetHashes.add(r.subnetHash);
    if (r.uaFamily) g.uaFamilies.add(r.uaFamily);
    if (r.lastJunctionId) g.junctionIds.add(r.lastJunctionId);

    if (firstMs && firstMs < g.firstSeenMs) {
      g.firstSeenMs = firstMs;
      g.firstSeenAt = r.firstSeenAt;
    }
    if (lastMs >= g.lastSeenMs) {
      g.lastSeenMs = lastMs;
      g.lastSeenAt = r.lastSeenAt;
      if (r.displayName) g.displayName = r.displayName;
      if (r.uaFamily) g.primaryUaFamily = r.uaFamily;
    }
  }

  return map;
}

function hasIntersection(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const val of Array.from(small)) {
    if (big.has(val)) return true;
  }
  return false;
}

function computePairScore(
  a: GroupData,
  b: GroupData,
  extra?: { sameRoomNow?: boolean }
): {
  confidence: LinkConfidenceTier;
  score: number;
  signals: IdentityLinkSignal[];
  timeDeltaMs: number | null;
  sameRoomEver: boolean;
  sameRoomNow: boolean;
} | null {
  const tokenMatch = hasIntersection(a.deviceTokens, b.deviceTokens);
  const legacyDeviceMatch = !tokenMatch && hasIntersection(a.deviceHashes, b.deviceHashes);
  const hwMatch = hasIntersection(a.hwHashes, b.hwHashes);
  const ipMatch = hasIntersection(a.ipHashes, b.ipHashes);
  const subnetMatch = !ipMatch && hasIntersection(a.subnetHashes, b.subnetHashes);

  if (!tokenMatch && !legacyDeviceMatch && !hwMatch && !ipMatch && !subnetMatch) {
    return null;
  }

  const uaMatch = hasIntersection(a.uaFamilies, b.uaFamilies);
  const sameRoomNow = Boolean(extra?.sameRoomNow);
  const sameRoomEver = sameRoomNow || hasIntersection(a.junctionIds, b.junctionIds);
  const timeDeltaMs =
    a.lastSeenMs && b.lastSeenMs ? Math.abs(a.lastSeenMs - b.lastSeenMs) : null;

  const signals: IdentityLinkSignal[] = [];
  let score = 0;

  if (tokenMatch) {
    score += 75;
    signals.push({ key: "device_token", label: "Device Token" });
  } else if (legacyDeviceMatch) {
    score += 55;
    signals.push({ key: "device_hash", label: "Device ID" });
  }

  if (hwMatch) {
    score += 35;
    signals.push({ key: "hw_hash", label: "Hardware" });
  }

  if (ipMatch) {
    score += 30;
    signals.push({ key: "ip_hash", label: "Exact IP" });
  } else if (subnetMatch) {
    score += 12;
    signals.push({ key: "subnet_hash", label: "Subnet /24" });
  }

  if (uaMatch && (hwMatch || ipMatch || tokenMatch || legacyDeviceMatch)) {
    score += 12;
    signals.push({ key: "ua_family", label: "Same Browser" });
  }

  if (timeDeltaMs !== null && timeDeltaMs <= 72 * 3600_000) {
    if (timeDeltaMs <= 2 * 3600_000) {
      score += 15;
      signals.push({ key: "time_close", label: "Active Together" });
    } else if (timeDeltaMs <= 24 * 3600_000) {
      score += 10;
      signals.push({ key: "time_close", label: "Same Day" });
    } else {
      score += 5;
    }
  }

  if (sameRoomEver) {
    score += 10;
    signals.push({ key: "same_room", label: sameRoomNow ? "Same Room Now" : "Same Room" });
  }

  const clampedScore = Math.min(99, score);

  let confidence: LinkConfidenceTier = "low";
  if (
    tokenMatch ||
    (legacyDeviceMatch && ipMatch) ||
    (hwMatch && ipMatch && timeDeltaMs !== null && timeDeltaMs <= 48 * 3600_000) ||
    clampedScore >= 80
  ) {
    confidence = "high";
  } else if (
    hwMatch ||
    legacyDeviceMatch ||
    (ipMatch && uaMatch && timeDeltaMs !== null && timeDeltaMs <= 6 * 3600_000) ||
    clampedScore >= 50
  ) {
    confidence = "medium";
  }

  return {
    confidence,
    score: clampedScore,
    signals,
    timeDeltaMs,
    sameRoomEver,
    sameRoomNow,
  };
}

const CONFIDENCE_RANK: Record<LinkConfidenceTier | "none", number> = {
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
};

export interface IdentityLinksResult {
  guests: GuestIdentityLinkRecord[];
  registeredAlts: RegisteredAltPair[];
  userSummaries: Record<string, UserLinkedSummary>;
  stats: {
    totalGuests: number;
    inRoomGuests: number;
    highMatches: number;
    mediumMatches: number;
    lowMatches: number;
    unlinkedGuests: number;
    altPairs: number;
    sameRoomConflicts: number;
  };
  migrationRequired: boolean;
  windowHours: number;
}

export async function computeIdentityLinks(options?: {
  windowHours?: number;
}): Promise<IdentityLinksResult> {
  const windowHours = options?.windowHours && options.windowHours > 0 ? options.windowHours : 168; // 7d default
  const sinceIso = new Date(Date.now() - windowHours * 3600_000).toISOString();

  let migrationRequired = false;
  let normalizedRows: NormalizedRow[] = [];

  // 1. Primary source: non-destructive public.identity_links table
  const linksRes = await supabaseAdmin
    .from("identity_links")
    .select("*")
    .gte("last_seen_at", sinceIso)
    .order("last_seen_at", { ascending: false })
    .limit(3000);

  if (!linksRes.error && Array.isArray(linksRes.data)) {
    normalizedRows = linksRes.data.map((r: any) => ({
      identityType: r.identity_type === "user" ? "user" : "guest",
      identityKey: String(r.identity_key || r.user_id || r.guest_id || ""),
      displayName: r.display_name || null,
      deviceHash: String(r.device_hash || ""),
      deviceToken: String(r.device_token || ""),
      hwHash: String(r.hw_hash || ""),
      ipHash: String(r.ip_hash || ""),
      subnetHash: String(r.subnet_hash || ""),
      uaFamily: r.ua_family || null,
      lastJunctionId: r.last_junction_id || null,
      firstSeenAt: r.first_seen_at || r.last_seen_at || new Date().toISOString(),
      lastSeenAt: r.last_seen_at || new Date().toISOString(),
      seenCount: typeof r.seen_count === "number" ? r.seen_count : 1,
    }));
  } else {
    migrationRequired = isMissingTableError(linksRes.error);

    // Graceful fallback: correlate from existing device_sessions rows until migration is run
    const devRes = await supabaseAdmin
      .from("device_sessions")
      .select("*")
      .gte("last_seen_at", sinceIso)
      .order("last_seen_at", { ascending: false })
      .limit(1000);

    if (!devRes.error && Array.isArray(devRes.data)) {
      normalizedRows = devRes.data
        .filter((d: any) => d.user_id || d.guest_id)
        .map((d: any) => {
          const isUser = Boolean(d.user_id);
          return {
            identityType: isUser ? "user" : "guest",
            identityKey: String(isUser ? d.user_id : d.guest_id),
            displayName: d.display_name || null,
            deviceHash: String(d.device_hash || ""),
            deviceToken: "",
            hwHash: "",
            ipHash: String(d.ip_hash || ""),
            subnetHash: String(d.subnet_hash || ""),
            uaFamily: parseUaFamily(d.user_agent),
            lastJunctionId: d.current_junction_id || null,
            firstSeenAt: d.first_seen_at || d.last_seen_at || new Date().toISOString(),
            lastSeenAt: d.last_seen_at || new Date().toISOString(),
            seenCount: 1,
          };
        });
    }
  }

  // 2. Fetch live rooms & registered profiles in parallel
  const [rooms, profilesRes] = await Promise.all([
    getAllJunctions().catch(() => []),
    supabaseAdmin
      .from("profiles")
      .select("id, username, display_name, avatar, role, is_banned, social_links, last_seen_at")
      .limit(2000),
  ]);

  const profilesById = new Map<
    string,
    {
      id: string;
      username: string;
      displayName: string;
      avatar: string;
      role: UserRole;
      isBanned: boolean;
      lastSeenAt: string | null;
    }
  >();

  if (!profilesRes.error && Array.isArray(profilesRes.data)) {
    for (const p of profilesRes.data as any[]) {
      const rawRole = p.role || p.social_links?.role || "user";
      profilesById.set(p.id, {
        id: p.id,
        username: p.username || "user",
        displayName: p.display_name || p.social_links?.display_name || p.username || "User",
        avatar: p.avatar || "user",
        role: (rawRole === "super_admin" || rawRole === "admin" || rawRole === "manager"
          ? rawRole
          : "user") as UserRole,
        isBanned: isProfileBanned(p),
        lastSeenAt: p.last_seen_at || p.social_links?.last_seen_at || null,
      });
    }
  }

  // Map live room participants (both guests & registered users)
  const activeGuestRoomMap = new Map<
    string,
    { roomId: string; roomName: string; isLocked: boolean; displayName: string }
  >();
  const activeUserRoomMap = new Map<string, Set<string>>();

  for (const room of rooms) {
    for (const p of room.participants || []) {
      const isGuest =
        Boolean(p.isGuest) ||
        !p.id ||
        p.id.startsWith("guest_") ||
        p.id.startsWith("p_") ||
        (p.identity || "").startsWith("guest_");

      if (isGuest) {
        const entry = {
          roomId: room.id,
          roomName: room.name,
          isLocked: Boolean(room.isLocked),
          displayName: p.name || p.identity || "Guest",
        };
        if (p.id) activeGuestRoomMap.set(p.id, entry);
        if (p.identity) activeGuestRoomMap.set(p.identity, entry);
      } else {
        const addRoom = (k?: string) => {
          if (!k) return;
          const set = activeUserRoomMap.get(k) || new Set<string>();
          set.add(room.id);
          activeUserRoomMap.set(k, set);
        };
        addRoom(p.id);
      }
    }
  }

  // 3. Group observations by identity
  const userGroups = buildGroups(normalizedRows, "user");
  const guestGroups = buildGroups(normalizedRows, "guest");

  // Track user summaries for inline badges on Members tab
  const userSummaries: Record<string, UserLinkedSummary> = {};
  const ensureSummary = (uid: string) => {
    if (!userSummaries[uid]) {
      userSummaries[uid] = { linkedGuestCount: 0, highGuestCount: 0, linkedAltCount: 0 };
    }
    return userSummaries[uid];
  };

  // 4. Score every Guest -> Registered Users
  const guests: GuestIdentityLinkRecord[] = [];
  let inRoomGuests = 0;
  let highMatches = 0;
  let mediumMatches = 0;
  let lowMatches = 0;
  let unlinkedGuests = 0;
  let sameRoomConflicts = 0;

  for (const g of Array.from(guestGroups.values())) {
    const liveRoom = activeGuestRoomMap.get(g.key) || null;
    if (liveRoom) inRoomGuests++;

    const linkedUsers: LinkedRegisteredMatch[] = [];

    for (const u of Array.from(userGroups.values())) {
      const prof = profilesById.get(u.key);
      if (!prof) continue;

      const userRoomsNow = activeUserRoomMap.get(u.key);
      const sameRoomNow = Boolean(liveRoom && userRoomsNow && userRoomsNow.has(liveRoom.roomId));

      const match = computePairScore(g, u, { sameRoomNow });
      if (!match) continue;

      linkedUsers.push({
        userId: prof.id,
        username: prof.username,
        displayName: prof.displayName,
        avatar: prof.avatar,
        role: prof.role,
        isBanned: prof.isBanned,
        confidence: match.confidence,
        score: match.score,
        signals: match.signals,
        timeDeltaMs: match.timeDeltaMs,
        lastSeenAt: u.lastSeenAt || prof.lastSeenAt,
        userUaFamily: u.primaryUaFamily,
        sameRoomEver: match.sameRoomEver,
        sameRoomNow: match.sameRoomNow,
      });

      if (match.confidence === "high" || match.confidence === "medium") {
        const s = ensureSummary(prof.id);
        s.linkedGuestCount++;
        if (match.confidence === "high") s.highGuestCount++;
      }
    }

    linkedUsers.sort((a, b) => {
      const rDiff = CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence];
      if (rDiff !== 0) return rDiff;
      return b.score - a.score;
    });

    const top = linkedUsers[0];
    const topConfidence: LinkConfidenceTier | "none" = top ? top.confidence : "none";
    const topScore = top ? top.score : 0;
    const isLinkedToBanned = linkedUsers.some(
      (lu) => lu.isBanned && (lu.confidence === "high" || lu.confidence === "medium")
    );
    const hasSameRoomConflict = linkedUsers.some(
      (lu) => lu.sameRoomNow && (lu.confidence === "high" || lu.confidence === "medium")
    );

    if (topConfidence === "high") highMatches++;
    else if (topConfidence === "medium") mediumMatches++;
    else if (topConfidence === "low") lowMatches++;
    else unlinkedGuests++;
    if (hasSameRoomConflict) sameRoomConflicts++;

    guests.push({
      guestId: g.key,
      displayName: liveRoom?.displayName || g.displayName || "Guest",
      uaFamily: g.primaryUaFamily,
      deviceCount: Math.max(g.deviceTokens.size, g.hwHashes.size, g.deviceHashes.size, 1),
      ipCount: g.ipHashes.size,
      firstSeenAt: g.firstSeenAt,
      lastSeenAt: g.lastSeenAt,
      seenCount: g.seenCount,
      inRoomNow: Boolean(liveRoom),
      currentRoomId: liveRoom?.roomId || null,
      currentRoomName: liveRoom?.roomName || null,
      currentRoomIsLocked: Boolean(liveRoom?.isLocked),
      topConfidence,
      topScore,
      isLinkedToBanned,
      hasSameRoomConflict,
      linkedUsers: linkedUsers.slice(0, 6),
    });
  }

  // Sort guests: in-room & high-confidence conflicts first, then most recently seen
  guests.sort((a, b) => {
    if (a.hasSameRoomConflict !== b.hasSameRoomConflict) return a.hasSameRoomConflict ? -1 : 1;
    if (a.inRoomNow !== b.inRoomNow) return a.inRoomNow ? -1 : 1;
    const rDiff = CONFIDENCE_RANK[b.topConfidence] - CONFIDENCE_RANK[a.topConfidence];
    if (rDiff !== 0) return rDiff;
    return (Date.parse(b.lastSeenAt) || 0) - (Date.parse(a.lastSeenAt) || 0);
  });

  // 5. Score Registered <-> Registered alt account pairs (High & Medium only to avoid shared-Wi-Fi noise)
  const userGroupList = Array.from(userGroups.values()).filter((u) => profilesById.has(u.key));
  const registeredAlts: RegisteredAltPair[] = [];

  for (let i = 0; i < userGroupList.length; i++) {
    for (let j = i + 1; j < userGroupList.length; j++) {
      const a = userGroupList[i];
      const b = userGroupList[j];
      const match = computePairScore(a, b);
      if (!match || match.confidence === "low") continue;

      const profA = profilesById.get(a.key)!;
      const profB = profilesById.get(b.key)!;

      registeredAlts.push({
        pairKey: `${profA.id}:${profB.id}`,
        confidence: match.confidence,
        score: match.score,
        signals: match.signals,
        timeDeltaMs: match.timeDeltaMs,
        userA: {
          id: profA.id,
          username: profA.username,
          displayName: profA.displayName,
          avatar: profA.avatar,
          role: profA.role,
          isBanned: profA.isBanned,
          lastSeenAt: a.lastSeenAt || profA.lastSeenAt,
        },
        userB: {
          id: profB.id,
          username: profB.username,
          displayName: profB.displayName,
          avatar: profB.avatar,
          role: profB.role,
          isBanned: profB.isBanned,
          lastSeenAt: b.lastSeenAt || profB.lastSeenAt,
        },
      });

      ensureSummary(profA.id).linkedAltCount++;
      ensureSummary(profB.id).linkedAltCount++;
    }
  }

  registeredAlts.sort((a, b) => {
    const rDiff = CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence];
    if (rDiff !== 0) return rDiff;
    return b.score - a.score;
  });

  return {
    guests: guests.slice(0, 200),
    registeredAlts: registeredAlts.slice(0, 100),
    userSummaries,
    stats: {
      totalGuests: guests.length,
      inRoomGuests,
      highMatches,
      mediumMatches,
      lowMatches,
      unlinkedGuests,
      altPairs: registeredAlts.length,
      sameRoomConflicts,
    },
    migrationRequired,
    windowHours,
  };
}
