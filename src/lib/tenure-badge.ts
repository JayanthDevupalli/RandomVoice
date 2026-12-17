export type TenureTierId =
  | "hatchling"
  | "mouse"
  | "bunny"
  | "fox"
  | "wolf"
  | "leopard"
  | "tiger"
  | "lion"
  | "elephant"
  | "eagle";

export interface TenureTierConfig {
  id: TenureTierId;
  stage: number;
  minAgeMs: number;
  emoji: string;
  shortCaption: string;
  fullCaption: string;
  ageLabel: string;
  pillClass: string;
  pillSizeClass: string;
  emojiSizeClass: string;
  animClass: string;
}

export interface ResolvedTenureBadge extends TenureTierConfig {
  totalStages: number;
  isGuest: boolean;
  tooltip: string;
  joinedAgoText: string | null;
  nextMilestoneLabel: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_MS = 30 * DAY_MS;

/**
 * "Wild Pack" species progression from small to large animals across early
 * milestones and every odd month (1m, 3m, 5m, 7m, 9m, 11m, and 1y+ OG).
 */
export const TENURE_TIERS: TenureTierConfig[] = [
  {
    id: "eagle",
    stage: 10,
    minAgeMs: 365 * DAY_MS,
    emoji: "🦅",
    shortCaption: "Eagle OG",
    fullCaption: "Sky King Eagle",
    ageLabel: "1 Year+",
    pillClass:
      "bg-gradient-to-br from-amber-500/30 via-yellow-500/20 to-indigo-500/25 text-amber-200 border-amber-400/60",
    pillSizeClass: "w-[26px] h-[26px]",
    emojiSizeClass: "text-[14px]",
    animClass: "pack-anim-apex",
  },
  {
    id: "elephant",
    stage: 9,
    minAgeMs: 11 * MONTH_MS,
    emoji: "🐘",
    shortCaption: "11m+ Titan",
    fullCaption: "Titan Elephant",
    ageLabel: "11 Months+",
    pillClass: "bg-yellow-500/25 text-amber-200 border-yellow-400/55",
    pillSizeClass: "w-6 h-6",
    emojiSizeClass: "text-[13.5px]",
    animClass: "pack-anim-apex",
  },
  {
    id: "lion",
    stage: 8,
    minAgeMs: 9 * MONTH_MS,
    emoji: "🦁",
    shortCaption: "9m+ Lion",
    fullCaption: "Pride Lion",
    ageLabel: "9 Months+",
    pillClass: "bg-amber-500/25 text-amber-200 border-amber-400/50",
    pillSizeClass: "w-6 h-6",
    emojiSizeClass: "text-[13px]",
    animClass: "pack-anim-grow",
  },
  {
    id: "tiger",
    stage: 7,
    minAgeMs: 7 * MONTH_MS,
    emoji: "🐯",
    shortCaption: "7m+ Tiger",
    fullCaption: "Bold Tiger",
    ageLabel: "7 Months+",
    pillClass: "bg-orange-500/20 text-orange-200 border-orange-400/45",
    pillSizeClass: "w-[23px] h-[23px]",
    emojiSizeClass: "text-[12.5px]",
    animClass: "pack-anim-grow",
  },
  {
    id: "leopard",
    stage: 6,
    minAgeMs: 5 * MONTH_MS,
    emoji: "🐆",
    shortCaption: "5m+ Leopard",
    fullCaption: "Shadow Leopard",
    ageLabel: "5 Months+",
    pillClass: "bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-400/40",
    pillSizeClass: "w-[22px] h-[22px]",
    emojiSizeClass: "text-[12px]",
    animClass: "pack-anim-grow",
  },
  {
    id: "wolf",
    stage: 5,
    minAgeMs: 3 * MONTH_MS,
    emoji: "🐺",
    shortCaption: "3m+ Wolf",
    fullCaption: "Pack Wolf",
    ageLabel: "3 Months+",
    pillClass: "bg-indigo-500/20 text-indigo-200 border-indigo-400/40",
    pillSizeClass: "w-[21px] h-[21px]",
    emojiSizeClass: "text-[11.5px]",
    animClass: "pack-anim-breath",
  },
  {
    id: "fox",
    stage: 4,
    minAgeMs: 1 * MONTH_MS,
    emoji: "🦊",
    shortCaption: "1m+ Fox",
    fullCaption: "Clever Fox",
    ageLabel: "1 Month+",
    pillClass: "bg-emerald-500/20 text-emerald-200 border-emerald-400/35",
    pillSizeClass: "w-5 h-5",
    emojiSizeClass: "text-[11px]",
    animClass: "pack-anim-breath",
  },
  {
    id: "bunny",
    stage: 3,
    minAgeMs: 7 * DAY_MS,
    emoji: "🐰",
    shortCaption: "1w+ Bunny",
    fullCaption: "Swift Bunny",
    ageLabel: "1 Week+",
    pillClass: "bg-cyan-500/15 text-cyan-200 border-cyan-400/30",
    pillSizeClass: "w-5 h-5",
    emojiSizeClass: "text-[10.5px]",
    animClass: "pack-anim-breath",
  },
  {
    id: "mouse",
    stage: 2,
    minAgeMs: 1 * DAY_MS,
    emoji: "🐭",
    shortCaption: "1d+ Mouse",
    fullCaption: "Little Mouse",
    ageLabel: "1 Day+",
    pillClass: "bg-sky-500/15 text-sky-200 border-sky-400/30",
    pillSizeClass: "w-[19px] h-[19px]",
    emojiSizeClass: "text-[10px]",
    animClass: "",
  },
  {
    id: "hatchling",
    stage: 1,
    minAgeMs: 0,
    emoji: "🐣",
    shortCaption: "Hatchling",
    fullCaption: "Fresh Hatchling",
    ageLabel: "Just Joined",
    pillClass: "bg-yellow-500/15 text-yellow-200 border-yellow-400/30",
    pillSizeClass: "w-[18px] h-[18px]",
    emojiSizeClass: "text-[9.5px]",
    animClass: "",
  },
];

const ENTRY_TIER = TENURE_TIERS[TENURE_TIERS.length - 1];
const TOTAL_STAGES = TENURE_TIERS.length;

export function parseAccountCreatedAt(
  value?: number | string | null
): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return asNumber;
    }
    const parsedDate = Date.parse(value);
    return Number.isFinite(parsedDate) && parsedDate > 0 ? parsedDate : null;
  }
  return null;
}

export function isGuestAccount(options?: {
  isGuest?: boolean;
  id?: string | null;
  identity?: string | null;
  username?: string | null;
}): boolean {
  if (!options) return false;
  if (options.isGuest) return true;
  const candidates = [options.id, options.identity, options.username];
  return candidates.some((val) => {
    if (!val) return false;
    const clean = val.trim().toLowerCase();
    return clean.startsWith("guest_") || clean.startsWith("p_");
  });
}

export function formatAccountAge(
  createdAtMs: number,
  now: number = Date.now()
): string {
  const ageMs = Math.max(0, now - createdAtMs);
  const hours = Math.floor(ageMs / (60 * 60 * 1000));
  if (hours < 1) return "Joined just now";
  if (hours < 24) return `Joined ${hours}h ago`;
  const days = Math.floor(ageMs / DAY_MS);
  if (days < 7) return `Joined ${days}d ago`;
  if (days < 30) {
    const weeks = Math.floor(days / 7);
    return `Joined ${weeks}w ago`;
  }
  if (days < 365) {
    const months = Math.floor(days / 30);
    return `Joined ${months}mo ago`;
  }
  const years = Math.floor(days / 365);
  return `Joined ${years}y ago`;
}

export function getAccountTenureBadge(
  accountCreatedAt?: number | string | null,
  options?: { isGuest?: boolean; now?: number }
): ResolvedTenureBadge {
  const isGuest = Boolean(options?.isGuest);
  const now = options?.now ?? Date.now();
  const parsedCreatedAt = !isGuest ? parseAccountCreatedAt(accountCreatedAt) : null;

  if (isGuest || !parsedCreatedAt) {
    const label = isGuest
      ? "Guest • Fresh Hatchling"
      : `${ENTRY_TIER.ageLabel} • ${ENTRY_TIER.fullCaption}`;
    return {
      ...ENTRY_TIER,
      totalStages: TOTAL_STAGES,
      isGuest,
      joinedAgoText: null,
      nextMilestoneLabel: isGuest ? "Sign up to evolve" : TENURE_TIERS[TOTAL_STAGES - 2].ageLabel,
      tooltip: label,
    };
  }

  const ageMs = Math.max(0, now - parsedCreatedAt);
  const matchedIndex = TENURE_TIERS.findIndex((tier) => ageMs >= tier.minAgeMs);
  const resolvedIndex = matchedIndex >= 0 ? matchedIndex : TOTAL_STAGES - 1;
  const matchedTier = TENURE_TIERS[resolvedIndex];
  const nextTier = resolvedIndex > 0 ? TENURE_TIERS[resolvedIndex - 1] : null;
  const joinedAgoText = formatAccountAge(parsedCreatedAt, now);

  return {
    ...matchedTier,
    totalStages: TOTAL_STAGES,
    isGuest: false,
    joinedAgoText,
    nextMilestoneLabel: nextTier ? `Next: ${nextTier.ageLabel}` : "Max Pack Rank",
    tooltip: `${matchedTier.ageLabel} • ${matchedTier.fullCaption} (${joinedAgoText})`,
  };
}
