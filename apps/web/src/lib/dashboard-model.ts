/**
 * The Today page, as pure functions: the KPI tiles, the one chart, the campaign rows, capacity bars, and how the
 * "Needs you" list is cut. Nothing here fetches; every number keeps its count so the page never shows a bare rate.
 */
import { rateStat, type RateStat } from "@/lib/metrics";
import { counterOrDerived, leadDerivedCounts } from "@/lib/campaign-progress";

export type TimeRange = "7d" | "30d" | "all";
export const RANGE_OPTIONS: { value: TimeRange; label: string }[] = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "all", label: "All time" },
];
export const RANGE_PHRASE: Record<TimeRange, string> = { "7d": "in the last 7 days", "30d": "in the last 30 days", all: "all time" };
/** The window written on every tile and on the funnel, so no number is read against the wrong period. */
export const RANGE_LABEL: Record<TimeRange, string> = { "7d": "Last 7 days", "30d": "Last 30 days", all: "All time" };

export interface RawStats {
  profileViews: number;
  invitesSent: number;
  accepted: number;
  messagesSent: number;
  inMails: number;
  replies: number;
}

export interface KpiModel {
  invites: { value: number };
  /** From the funnel (see acceptanceFromFunnel); null while the funnel is loading or failed, so the tile never shows a different number than the funnel. */
  acceptance: RateStat | null;
  reply: RateStat;
  campaigns: { sending: number; total: number };
}

/**
 * The acceptance tile, defined exactly as the funnel defines it: of the leads whose connection request was sent in the range ("Request sent"),
 * how many are connected so far ("Accepted"). The daily counters behind the other tiles count events per day instead, which can disagree
 * with the funnel (an acceptance that lands after the range, or a counter that was never written), so they are not used for this rate.
 */
export function acceptanceFromFunnel(stages: ReadonlyArray<{ key: string; tracked?: boolean; reached?: number }> | undefined | null): RateStat | null {
  if (!stages) return null;
  const sent = stages.find((s) => s.key === "request_sent" && s.tracked !== false);
  const accepted = stages.find((s) => s.key === "accepted" && s.tracked !== false);
  if (!sent || !accepted) return null;
  const den = Math.max(0, Number(sent.reached) || 0);
  return rateStat(Math.min(Math.max(0, Number(accepted.reached) || 0), den), den);
}

export function buildKpis(stats: RawStats, campaigns: { status?: string }[], acceptance: RateStat | null = null): KpiModel {
  const sending = campaigns.filter((c) => String(c.status ?? "").toLowerCase() === "active").length;
  return {
    invites: { value: stats.invitesSent },
    acceptance,
    reply: rateStat(stats.replies, stats.messagesSent),
    campaigns: { sending, total: campaigns.length },
  };
}

// ---- chart -----------------------------------------------------------------------------------------------------------

export type SeriesKey = "invitesSent" | "accepted" | "messagesSent" | "replies" | "profileViews" | "inMails";
export const SERIES: { key: SeriesKey; label: string }[] = [
  { key: "invitesSent", label: "Invites sent" },
  { key: "accepted", label: "Accepted" },
  { key: "messagesSent", label: "Messages sent" },
  { key: "replies", label: "Replies" },
  { key: "profileViews", label: "Profile views" },
  { key: "inMails", label: "InMails" },
];

export interface ChartPoint {
  /** YYYY-MM-DD, a UTC day. */
  date: string;
  value: number;
}

const finite = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** One series, oldest first, negative or broken values read as zero. */
export function seriesPoints(chartData: Partial<Record<SeriesKey, { name: string; value: number }[]>> | undefined, key: SeriesKey): ChartPoint[] {
  const raw = chartData?.[key] ?? [];
  return raw
    .map((p) => ({ date: p.name, value: finite(p.value) }))
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
}

/** No points, or every point zero: the chart shows a calm message instead of a flat line. */
export const isQuiet = (points: ChartPoint[]) => points.length === 0 || points.every((p) => p.value === 0);

/**
 * Recharts `interval`: label every day up to 14 days, then about one a week. On a narrow screen about four labels fit,
 * so every other (or every n-th) day is labelled instead of letting the labels run into each other.
 */
export const tickInterval = (count: number, narrow = false) => {
  if (narrow) return Math.max(1, Math.ceil(count / 4)) - 1;
  return count <= 14 ? 0 : 6;
};

/** "31 Oct" for a UTC day, independent of the viewer's time zone. */
export function shortDay(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

// ---- campaigns -------------------------------------------------------------------------------------------------------

export interface CampaignRow {
  id: string;
  name: string;
  status: string;
  /** "18 of 60", or null when nothing was sent yet. */
  accepted: { n: number; of: number } | null;
  replied: { n: number; of: number } | null;
  leads: number;
  updatedAt: string | null;
}

const count = (v: unknown) => Math.max(0, Number(v) || 0);

/** The lead counts of one campaign from the campaign overview (GET /campaigns/overview), by campaign id. */
export type LeadCountsById = Map<string, { total: number; by_status: Record<string, number> }>;

/**
 * `leadCounts` (optional) is the overview's lead counts per campaign. Where the row's own counter is missing (zero or absent) the
 * count derived from the leads is used instead of a dash, so a campaign with data never reads as "nothing sent".
 */
export function campaignRows(campaigns: any[], limit = 5, leadCounts?: LeadCountsById): CampaignRow[] {
  const rows = campaigns.map((c): CampaignRow => {
    const lc = leadCounts?.get(String(c.id));
    const derived = leadDerivedCounts(lc?.by_status);
    const sent = counterOrDerived(c.sent_count ?? c.sentCount, derived.invitesSent);
    const messaged = counterOrDerived(c.messages_sent_count ?? c.messagesSentCount, derived.messagesSent);
    return {
      id: String(c.id),
      name: c.name || "Untitled campaign",
      status: String(c.status || "draft").toLowerCase(),
      accepted: sent > 0 ? { n: Math.min(counterOrDerived(c.accepted_count ?? c.acceptedCount, derived.accepted), sent), of: sent } : null,
      replied: messaged > 0 ? { n: Math.min(counterOrDerived(c.replies_received_count ?? c.repliesReceivedCount, derived.replies), messaged), of: messaged } : null,
      leads: count(c.total_leads ?? c.totalLeads) || lc?.total || 0,
      updatedAt: c.updated_at ?? c.updatedAt ?? null,
    };
  });
  const rank = (s: string) => (s === "active" ? 0 : s === "paused" ? 1 : s === "draft" ? 3 : 2);
  return rows
    .sort((a, b) => rank(a.status) - rank(b.status) || Date.parse(b.updatedAt ?? "") - Date.parse(a.updatedAt ?? "") || (a.id < b.id ? -1 : 1))
    .slice(0, limit);
}

export type CampaignTone = "success" | "info" | "warning" | "danger" | "neutral";
const CAMPAIGN_TONE: Record<string, [CampaignTone, string]> = {
  active: ["success", "Active"],
  paused: ["warning", "Paused"],
  completed: ["info", "Completed"],
  draft: ["neutral", "Draft"],
  stopped: ["danger", "Stopped"],
  archived: ["neutral", "Archived"],
};
/** Anything unknown is neutral with its own name; it is never shown as "Active". */
export function campaignStatus(status: string): { tone: CampaignTone; label: string } {
  const hit = CAMPAIGN_TONE[status];
  if (hit) return { tone: hit[0], label: hit[1] };
  return { tone: "neutral", label: status.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) };
}

// ---- capacity --------------------------------------------------------------------------------------------------------

export interface Capacity {
  percent: number;
  /** At or over the budget: shown as "Daily limit reached" (waiting, not broken). */
  atLimit: boolean;
}

export function capacityOf(sent: number, limit: number): Capacity {
  const s = count(sent);
  const l = count(limit);
  if (l === 0) return { percent: 0, atLimit: false };
  return { percent: Math.min(100, Math.round((s / l) * 100)), atLimit: s >= l };
}

// ---- needs you -------------------------------------------------------------------------------------------------------

export const NEEDS_YOU_VISIBLE = 5;

/** The first five rows, or all of them once expanded; `hidden` is how many "View all" would add. */
export function visibleAttention<T>(items: T[], expanded: boolean, max = NEEDS_YOU_VISIBLE): { shown: T[]; hidden: number } {
  if (expanded || items.length <= max) return { shown: items, hidden: 0 };
  return { shown: items.slice(0, max), hidden: items.length - max };
}

// ---- header ----------------------------------------------------------------------------------------------------------

/** "Sunday 1 November, Europe/Amsterdam" for the page header. */
export function todayLine(now: Date, timeZone: string): string {
  try {
    const day = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone });
    return `${day}, ${timeZone}`;
  } catch {
    return now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  }
}

export function timeAgo(dateStr: string | null | undefined, now = Date.now()): string {
  if (!dateStr) return "-";
  const t = Date.parse(dateStr);
  if (Number.isNaN(t)) return "-";
  const mins = Math.floor((now - t) / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
