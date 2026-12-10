/**
 * Pure helpers of the funnel screens: periods in the viewer's time zone, how a rate is written (always the counts, the
 * percentage only when the sample allows it), and the drill-down link into the Outreach view.
 */
import type { FunnelAnchor, FunnelBreakdown, FunnelRate, FunnelRequest, FunnelState, FunnelTimeBlock, TrendBucket } from "@/lib/api/funnel-api";

export const STAGE_LABELS: Record<string, string> = {
  added: "Lead imported",
  profile_viewed: "Profile viewed",
  request_sent: "Request sent",
  accepted: "Accepted",
  first_message: "First message",
  replied: "Replied",
  qualified: "Qualified",
  meeting_booked: "Meeting booked",
  meeting_held: "Meeting held",
  deal_won: "Deal won",
};
/** The stages that come from the bot, the calendar and the CRM; the others come from the lead rows. */
export const EVENT_STAGE_KEYS = ["qualified", "meeting_booked", "meeting_held", "deal_won"];
export const STATE_LABELS: Record<FunnelState, string> = { reached: "reached", moved_on: "moved on", waiting: "still waiting", ended: "ended" };
export const ANCHOR_LABELS: Record<FunnelAnchor, string> = { contacted_in_period: "Contacted in period", added_in_period: "Added in period" };
export const ANCHOR_SHORT: Record<FunnelAnchor, string> = { contacted_in_period: "contacted cohort", added_in_period: "added cohort" };

export const viewerTimeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

/** The viewer's calendar date (YYYY-MM-DD) of an instant in a zone, without a date library. */
export function localDate(instant: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export type RangeKey = "7d" | "30d" | "90d" | "all" | "custom";
export const RANGES: Array<{ value: RangeKey; label: string }> = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom" },
];
export const DEFAULT_RANGE: RangeKey = "30d";
const DAYS: Record<string, number> = { "7d": 7, "30d": 30, "90d": 90 };

/** The inclusive local dates of a preset ending today in `tz`. "all" has no period; "custom" is the caller's. */
export function presetPeriod(range: Exclude<RangeKey, "custom">, tz: string, now = new Date()): { from: string; to: string } | null {
  if (range === "all") return null;
  const n = DAYS[range]!;
  return { from: localDate(new Date(now.getTime() - (n - 1) * 86_400_000), tz), to: localDate(now, tz) };
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A rate as the screens write it: the counts first, then the percentage when the sample allows one. */
export function describeRate(r: FunnelRate | null | undefined): { counts: string; percent: string | null; directional: boolean } {
  if (!r) return { counts: "", percent: null, directional: false };
  const counts = `${r.numerator.toLocaleString()} of ${r.denominator.toLocaleString()}`;
  return { counts, percent: r.rate === null ? null : `${Math.round(r.rate * 100)}%`, directional: r.directional && r.denominator > 0 };
}

/** How long, in the unit a person would say it: "42 min", "5.5 hours", "2.1 days". */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return "under a minute";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  const trim = (v: number) => String(Math.round(v * 10) / 10);
  if (seconds < 48 * 3600) return `${trim(seconds / 3600)} hours`;
  return `${trim(seconds / 86_400)} days`;
}

/** What a time cell says: the median with its sample, or why there is no number. Never a zero for "not known". */
export function describeTime(t: FunnelTimeBlock | undefined, reached: number): { main: string; sub: string; muted: boolean; directional: boolean } {
  if (!t || t.coverage.n === 0) {
    return { main: "Not tracked yet", sub: reached > 0 ? "No exact times recorded for these leads" : "", muted: true, directional: false };
  }
  const sample = `${t.n.toLocaleString()} of ${reached.toLocaleString()} leads have exact times`;
  if (t.median_seconds === null) return { main: "Too few", sub: sample, muted: true, directional: false };
  return { main: formatDuration(t.median_seconds), sub: sample, muted: false, directional: t.directional };
}

export interface FunnelDrill {
  campaign?: string | null;
  sheet?: string | null;
  stage: string;
  state?: FunnelState;
  from?: string | null;
  to?: string | null;
  anchor?: FunnelAnchor;
  tz?: string;
}

/** The Outreach view URL of the people behind one funnel bar. The funnel count and that list's total are the same query. */
export function drillUrl(d: FunnelDrill): string {
  const sp = new URLSearchParams({ view: "outreach" });
  if (d.campaign) sp.set("campaign", d.campaign);
  else if (d.sheet) sp.set("sheet", d.sheet);
  sp.set("stage", d.stage);
  sp.set("state", d.state ?? "reached");
  if (d.from && d.to) {
    sp.set("from", d.from);
    sp.set("to", d.to);
    sp.set("anchor", d.anchor ?? "contacted_in_period");
    if (d.tz) sp.set("tz", d.tz);
  }
  return `/crm/people?${sp.toString()}`;
}

/** "Oct 1 to Oct 31" for two local dates. */
export function periodLabel(from: string, to: string): string {
  const fmt = (v: string) => {
    const [y, m, d] = v.split("-").map(Number) as [number, number, number];
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  };
  return from === to ? fmt(from) : `${fmt(from)} to ${fmt(to)}`;
}

// ---------------------------------------------------------------------------------------------- controls

export interface FunnelControls {
  campaign: string | null;
  sheet: string | null;
  range: RangeKey;
  from: string;
  to: string;
  anchor: FunnelAnchor;
  breakdown: FunnelBreakdown;
  /** Compare with the previous period of the same length (needs a period). */
  compare: boolean;
  bucket: TrendBucket;
}

export const TREND_BUCKETS: Array<{ value: TrendBucket; label: string }> = [
  { value: "day", label: "Days" },
  { value: "week", label: "Weeks" },
  { value: "month", label: "Months" },
];

export const DEFAULT_CONTROLS: FunnelControls = { campaign: null, sheet: null, range: DEFAULT_RANGE, from: "", to: "", anchor: "contacted_in_period", breakdown: "none", compare: false, bucket: "week" };

/** The API request of a set of controls. `custom` with an incomplete period is all time until both dates are valid. */
export function toRequest(c: FunnelControls, campaignId: string | undefined, tz: string, now = new Date()): FunnelRequest {
  const campaign = campaignId ?? c.campaign;
  const period = c.range === "custom" ? (DATE_RE.test(c.from) && DATE_RE.test(c.to) && c.from <= c.to ? { from: c.from, to: c.to } : null) : presetPeriod(c.range, tz, now);
  return {
    scope: { ...(campaign ? { campaign_id: campaign } : c.sheet ? { lead_sheet_id: c.sheet } : {}) },
    // the viewer's zone is always sent: the period and the trend buckets are local days
    tz,
    ...(period ? { ...period, anchor: c.anchor } : {}),
    ...(c.breakdown !== "none" ? { breakdown: c.breakdown } : {}),
    trend: c.bucket,
    ...(c.compare && period ? { compare: "previous_period" as const } : {}),
  };
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const BREAKDOWN_VALUES: FunnelBreakdown[] = ["campaign", "lead_sheet", "account", "actor"];

/** /funnels?campaign=<id>&range=30d&anchor=contacted_in_period&by=campaign: bad values fall back to the defaults. */
export function controlsFromParams(sp: URLSearchParams): FunnelControls {
  const rawCampaign = sp.get("campaign");
  const campaign = rawCampaign && ID_RE.test(rawCampaign) ? rawCampaign : null;
  const sheet = sp.get("sheet");
  const range = sp.get("range");
  const anchor = sp.get("anchor");
  const by = sp.get("by");
  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";
  return {
    ...DEFAULT_CONTROLS,
    campaign,
    sheet: !campaign && sheet && ID_RE.test(sheet) ? sheet : null,
    range: RANGES.some((r) => r.value === range) ? (range as RangeKey) : DEFAULT_RANGE,
    from: DATE_RE.test(from) ? from : "",
    to: DATE_RE.test(to) ? to : "",
    anchor: anchor === "added_in_period" ? "added_in_period" : "contacted_in_period",
    breakdown: BREAKDOWN_VALUES.includes(by as FunnelBreakdown) ? (by as FunnelBreakdown) : "none",
    compare: sp.get("cmp") === "1",
    bucket: TREND_BUCKETS.some((b) => b.value === sp.get("trend")) ? (sp.get("trend") as TrendBucket) : "week",
  };
}

export function paramsFromControls(c: FunnelControls): URLSearchParams {
  const sp = new URLSearchParams();
  if (c.campaign) sp.set("campaign", c.campaign);
  else if (c.sheet) sp.set("sheet", c.sheet);
  if (c.range !== DEFAULT_RANGE) sp.set("range", c.range);
  if (c.range === "custom") {
    if (c.from) sp.set("from", c.from);
    if (c.to) sp.set("to", c.to);
  }
  if (c.anchor !== "contacted_in_period" && c.range !== "all") sp.set("anchor", c.anchor);
  if (c.breakdown !== "none") sp.set("by", c.breakdown);
  if (c.compare && c.range !== "all") sp.set("cmp", "1");
  if (c.bucket !== "week") sp.set("trend", c.bucket);
  return sp;
}
