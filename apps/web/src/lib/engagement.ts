/**
 * Pure helpers of the Engagement page (feed automation): the settings form and its payload, dirty checks, the plain sentences for
 * the status strip, the wording of skip and failure reasons, the rule sentence shown when turning it on, and what "copy settings"
 * copies. No React, no network. Comments post automatically: nothing here describes or models an approval step.
 */
import {
  COMMENT_STRATEGY_PRESETS,
  defaultWorkingHours,
  timezones,
  type WorkingHours,
} from "@/constants/commentStrategyPresets";
import { LIMITS, clampLimit } from "@plutomis/shared-constants";
import type { FeedState } from "@/lib/api/engagement-api";
import type { FeedAutomationSettingApiResponse } from "@/lib/api/feed-api";

const DAILY_LIMIT_KEY = "feed.daily_interaction_limit" as const;
export const DAILY_LIMIT = LIMITS[DAILY_LIMIT_KEY];

/**
 * The settings of ONE account. The keywords are not part of it: there is one keyword list for the workspace (components/keywords/SharedKeywordsCard),
 * so an account's draft never holds, saves or copies keywords.
 */
export interface FeedForm {
  min_likes: number;
  max_likes?: number;
  min_comments: number;
  max_comments?: number;
  daily_interaction_limit: number;
  schedule_timezone: string;
  working_hours: WorkingHours;
  ai_prompt: string;
  /** start each comment with a LinkedIn mention of the post's author (off unless the person turns it on) */
  tag_author: boolean;
  lead_sheet_id: string;
}

/** The browser's own zone when the list offers it, otherwise UTC: the select is never blank. */
export function defaultTimezone(detected?: string): string {
  let zone = detected;
  if (zone === undefined) {
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      zone = "UTC";
    }
  }
  return timezones.some((t) => t.value === zone) ? (zone as string) : "UTC";
}

export function defaultForm(detectedZone?: string): FeedForm {
  return {
    min_likes: 1,
    max_likes: undefined,
    min_comments: 0,
    max_comments: undefined,
    daily_interaction_limit: DAILY_LIMIT.default,
    schedule_timezone: defaultTimezone(detectedZone),
    working_hours: structuredCloneHours(defaultWorkingHours),
    ai_prompt: COMMENT_STRATEGY_PRESETS[0].prompt,
    tag_author: false,
    lead_sheet_id: "",
  };
}

const structuredCloneHours = (h: WorkingHours): WorkingHours => JSON.parse(JSON.stringify(h));

/** The form of an account: its saved settings over the defaults (an account with no row is all defaults). */
export function formFromSettings(s: FeedAutomationSettingApiResponse | null | undefined, detectedZone?: string): FeedForm {
  const base = defaultForm(detectedZone);
  if (!s) return base;
  let hours = base.working_hours;
  if (s.working_hours) {
    try {
      const parsed = typeof s.working_hours === "string" ? JSON.parse(s.working_hours) : s.working_hours;
      if (parsed && typeof parsed === "object") hours = { ...hours, ...(parsed as Partial<WorkingHours>) } as WorkingHours;
    } catch {
      /* keep defaults */
    }
  }
  return {
    min_likes: s.min_likes ?? base.min_likes,
    max_likes: s.max_likes ?? undefined,
    min_comments: s.min_comments ?? base.min_comments,
    max_comments: s.max_comments ?? undefined,
    daily_interaction_limit: clampLimit(DAILY_LIMIT_KEY, s.daily_interaction_limit ?? base.daily_interaction_limit),
    schedule_timezone: s.schedule_timezone || base.schedule_timezone,
    working_hours: hours,
    ai_prompt: s.ai_prompt ?? base.ai_prompt,
    tag_author: s.tag_author === true,
    lead_sheet_id: s.lead_sheet_id ?? "",
  };
}

/**
 * Body of POST and PUT /feed-automation-settings. An empty lead sheet is omitted (a missing maximum too), except when the
 * account had a lead sheet saved and the person chose "Do not save authors": then it is sent as null, which clears it
 * (it used to be omitted, so the old sheet stayed).
 * `sheetGone`: the lead sheet in the form no longer exists, so it is not sent (the server answers 404 "Lead sheet not
 * found" for an id that is not in the workspace) and whatever is stored stays until the person picks another or none.
 */
export function formToPayload(f: FeedForm, opts: { savedSheetId?: string | null; sheetGone?: boolean } = {}) {
  const sheet = opts.sheetGone ? undefined : f.lead_sheet_id || (opts.savedSheetId ? null : undefined);
  return {
    min_likes: f.min_likes,
    max_likes: f.max_likes,
    min_comments: f.min_comments,
    max_comments: f.max_comments,
    daily_interaction_limit: f.daily_interaction_limit,
    schedule_timezone: f.schedule_timezone,
    working_hours: f.working_hours as unknown as Record<string, unknown>,
    ai_prompt: f.ai_prompt,
    tag_author: f.tag_author,
    lead_sheet_id: sheet,
  };
}

export const formsEqual = (a: FeedForm | undefined, b: FeedForm | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// ─── Copy settings between accounts ──────────────────────────────────────────────────────────────

export type CopyGroup = "targeting" | "limit_hours" | "voice" | "lead_sheet";
export const COPY_GROUPS: Array<{ value: CopyGroup; label: string; hint: string }> = [
  { value: "targeting", label: "What to comment on", hint: "The likes and comments ranges (keywords are one list for the whole workspace)" },
  { value: "limit_hours", label: "How many and when", hint: "Comments per day, time zone and working hours" },
  { value: "voice", label: "How comments sound", hint: "The comment style and prompt" },
  { value: "lead_sheet", label: "Lead sheet", hint: "Where authors are saved as leads" },
];

/** The part of the source form that goes to the targets. Everything not chosen is left exactly as it is on the target. */
export function copyFields(source: FeedForm, groups: CopyGroup[]): Partial<ReturnType<typeof formToPayload>> {
  const p = formToPayload(source);
  const out: Partial<ReturnType<typeof formToPayload>> = {};
  if (groups.includes("targeting")) Object.assign(out, { min_likes: p.min_likes, max_likes: p.max_likes, min_comments: p.min_comments, max_comments: p.max_comments });
  if (groups.includes("limit_hours")) Object.assign(out, { daily_interaction_limit: p.daily_interaction_limit, schedule_timezone: p.schedule_timezone, working_hours: p.working_hours });
  if (groups.includes("voice")) Object.assign(out, { ai_prompt: p.ai_prompt, tag_author: p.tag_author });
  if (groups.includes("lead_sheet")) Object.assign(out, { lead_sheet_id: p.lead_sheet_id });
  return out;
}

// ─── Words ───────────────────────────────────────────────────────────────────────────────────────

const DAY_SHORT: Record<string, string> = { monday: "Mon", tuesday: "Tue", wednesday: "Wed", thursday: "Thu", friday: "Fri", saturday: "Sat", sunday: "Sun" };
const DAY_ORDER = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;

/** "Mon to Fri, 09:00 to 17:00", or one line per distinct hours, or "No days" when every day is off. */
export function summarizeHours(hours: WorkingHours): string {
  const groups = new Map<string, string[]>();
  for (const d of DAY_ORDER) {
    const day = hours[d];
    if (!day?.active) continue;
    const key = `${day.from} to ${day.to}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  if (groups.size === 0) return "No days switched on";
  return [...groups.entries()]
    .map(([range, days]) => {
      const consecutive = days.every((d, i) => i === 0 || DAY_ORDER.indexOf(d as any) === DAY_ORDER.indexOf(days[i - 1] as any) + 1);
      const names = days.length > 2 && consecutive ? `${DAY_SHORT[days[0]]} to ${DAY_SHORT[days[days.length - 1]]}` : days.map((d) => DAY_SHORT[d]).join(", ");
      return `${names}, ${range}`;
    })
    .join("; ");
}

export function timezoneLabel(value: string): string {
  return timezones.find((t) => t.value === value)?.label ?? value;
}

/** The rule in one sentence, shown when turning engagement on (a confirmation of the rule, not an approval of each comment). */
export function ruleSentence(f: FeedForm, keywords: string[] = []): string {
  const n = f.daily_interaction_limit;
  const about = keywords.length > 0 ? `on posts mentioning ${keywords.map((k) => `"${k}"`).join(" or ")}` : "on any post in your feed that fits the likes and comments ranges";
  return `Up to ${n} ${n === 1 ? "comment" : "comments"} a day, ${summarizeHours(f.working_hours)} (${timezoneLabel(f.schedule_timezone)}), ${about}. Each comment also likes the post. Comments post to LinkedIn automatically. You can pause at any time.`;
}

export const SKIP_WORDS: Record<string, string> = {
  outside_working_hours: "Outside your working hours",
  daily_limit_reached: "Daily limit reached",
  account_daily_limit_reached: "LinkedIn account limit reached for today",
  no_posts_in_feed: "Your feed had no posts",
  no_recent_posts: "No recent posts in your feed",
  no_matching_posts: "No posts matched your keywords or ranges",
  account_not_active: "LinkedIn account needs attention",
};
export const FAILURE_WORDS: Record<string, string> = {
  feed_fetch_failed: "Could not read your LinkedIn feed",
  comment_generation_failed: "Could not write a comment",
  comment_failed: "LinkedIn did not accept the comment",
  settings_deactivated: "Switched off because the LinkedIn account was not found",
  unexpected_error: "Something went wrong",
};

export function reasonWords(outcome: string, code: string | null): string {
  if (!code) return outcome === "posted" ? "Posted" : outcome === "failed" ? "Failed" : "Skipped";
  return (outcome === "failed" ? FAILURE_WORDS : SKIP_WORDS)[code] ?? code.replace(/_/g, " ").replace(/^\w/, (m) => m.toUpperCase());
}

export type StripTone = "success" | "info" | "warning" | "danger" | "neutral";
export interface StripView {
  tone: StripTone;
  label: string;
  sentence: string;
}

export interface StripInput {
  /** null: the account has no settings row yet. */
  status: { state: FeedState; comments_today: number; daily_limit: number; last_checked_at: string | null } | null;
  hoursText: string;
  timezone: string;
  now?: Date;
}

export function checkedAgo(iso: string | null, now: Date = new Date()): string | null {
  if (!iso) return null;
  const mins = Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (Number.isNaN(mins)) return null;
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  return h < 24 ? `${h} h ago` : `${Math.floor(h / 24)} days ago`;
}

/** Badge and sentence of the status strip: the first thing a returning user sees, the truth about what is happening. */
export function describeStrip(i: StripInput): StripView {
  const s = i.status;
  if (!s) return { tone: "neutral", label: "Not set up", sentence: "Engagement is off. Set your limits and turn it on." };
  const of = `${s.comments_today} of ${s.daily_limit}`;
  const checked = checkedAgo(s.last_checked_at, i.now);
  switch (s.state) {
    case "paused":
      return { tone: "neutral", label: "Paused", sentence: "Paused. Nothing will post until you resume." };
    case "running":
      return { tone: "success", label: "Running", sentence: `Running. ${of} comments today.${checked ? ` Last checked ${checked}.` : " The first check runs within 15 minutes."}` };
    case "outside_hours":
      return { tone: "info", label: "Waiting for working hours", sentence: `Waiting for working hours (${i.hoursText}, ${timezoneLabel(i.timezone)}).` };
    case "daily_limit":
      return { tone: "info", label: "Daily limit reached", sentence: `Daily limit reached (${of}). Counts start again at 00:00 UTC.` };
    case "account_limit":
      return { tone: "info", label: "Account limit reached", sentence: "LinkedIn account limit reached for today. Messages and comments share one daily budget." };
    case "nothing_to_engage":
      return { tone: "info", label: "Nothing to engage with", sentence: `No posts in your feed match your filters right now.${checked ? ` Checked ${checked}.` : ""}` };
    case "needs_attention":
      return { tone: "danger", label: "Needs attention", sentence: "The LinkedIn account is disconnected or not active. Reconnect it to continue." };
  }
}

export const PERIODS: Array<{ value: string; label: string; days: number | null }> = [
  { value: "1", label: "Last 24 hours", days: 1 },
  { value: "7", label: "Last 7 days", days: 7 },
  { value: "30", label: "Last 30 days", days: 30 },
  { value: "all", label: "All time", days: null },
];

/** The calendar day a log row belongs to in the viewer's time zone, for the day headings. */
export function dayHeading(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, now)) return "Today";
  const y = new Date(now.getTime() - 86_400_000);
  if (same(d, y)) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}
