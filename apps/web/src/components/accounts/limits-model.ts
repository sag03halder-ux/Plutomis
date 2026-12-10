/**
 * Pure logic for the settings modals: presets, the safety note, pacing estimates and "did anything change". No React,
 * no network. The numbers come from the shared LIMITS registry (the server enforces the same ranges) and, for email,
 * from the ranges the old dialog already used.
 */
import { LIMITS, LINKEDIN_WEEKLY_LIMIT_KEYS, clampLimit, dailyFromWeekly, type LimitKey } from "@plutomis/shared-constants";
import type { LinkedInDelays, Tone } from "./types";

/* ─── LinkedIn weekly limits ────────────────────────────────────────────────────────────────────────────────────── */

export type LinkedInKind = "connection" | "message" | "inmail";
export const LINKEDIN_KINDS: readonly LinkedInKind[] = ["connection", "message", "inmail"] as const;

export const KIND_KEY: Record<LinkedInKind, LimitKey> = {
  connection: LINKEDIN_WEEKLY_LIMIT_KEYS.weekly_connection_limit,
  message: LINKEDIN_WEEKLY_LIMIT_KEYS.weekly_message_limit,
  inmail: LINKEDIN_WEEKLY_LIMIT_KEYS.weekly_inmail_limit,
};

/** The field name the update call uses for each kind. */
export const KIND_FIELD = {
  connection: "weekly_connection_limit",
  message: "weekly_message_limit",
  inmail: "weekly_inmail_limit",
} as const;

export const KIND_COPY: Record<LinkedInKind, { title: string; noun: string; plain: string; short: string }> = {
  connection: { title: "Connection requests", noun: "connection requests", plain: "invitations", short: "requests" },
  message: { title: "Messages", noun: "messages", plain: "messages", short: "messages" },
  inmail: { title: "InMails", noun: "InMails", plain: "InMails", short: "InMails" },
};

export type WeeklyLimits = Record<LinkedInKind, number>;

export const SLIDER_STEP = 10;

export type PresetId = "gentle" | "balanced" | "faster";
export const PRESET_IDS: readonly PresetId[] = ["gentle", "balanced", "faster"] as const;

export interface PresetCopy {
  id: PresetId;
  name: string;
  blurb: string;
}

export const PRESET_COPY: Record<PresetId, PresetCopy> = {
  gentle: { id: "gentle", name: "Gentle", blurb: "Half the usual pace. Good for new accounts." },
  balanced: { id: "balanced", name: "Balanced", blurb: "The standard pace most accounts handle well." },
  faster: { id: "faster", name: "Faster", blurb: "More reach. LinkedIn may restrict heavy senders." },
};

function roundTo(n: number, step: number) {
  return Math.round(n / step) * step;
}

/** The value a preset sets for one limit: half of the default, the default, or halfway between the default and the maximum. Never outside the range. */
export function presetValue(key: LimitKey, id: PresetId): number {
  const { default: def, max } = LIMITS[key];
  const raw = id === "gentle" ? def / 2 : id === "balanced" ? def : (def + max) / 2;
  return clampLimit(key, roundTo(raw, SLIDER_STEP));
}

export function linkedInPreset(id: PresetId): WeeklyLimits {
  return {
    connection: presetValue(KIND_KEY.connection, id),
    message: presetValue(KIND_KEY.message, id),
    inmail: presetValue(KIND_KEY.inmail, id),
  };
}

/** Which preset these numbers match exactly, or null when they are custom. */
export function matchingPreset(limits: WeeklyLimits): PresetId | null {
  for (const id of PRESET_IDS) {
    const p = linkedInPreset(id);
    if (LINKEDIN_KINDS.every((k) => p[k] === limits[k])) return id;
  }
  return null;
}

/* ─── Safety note ───────────────────────────────────────────────────────────────────────────────────────────────── */

export type SafetyLevel = "steady" | "raised" | "high";

export interface SafetyNote {
  level: SafetyLevel;
  tone: Tone;
  title: string;
  detail: string;
}

/** The ceiling of the comfortable range for one limit: its default in the registry. */
export function safeCeiling(key: LimitKey): number {
  return LIMITS[key].default;
}

/** Above the default but not past halfway to the maximum is "raised"; past that is "high". */
export function levelFor(value: number, safe: number, max: number): SafetyLevel {
  if (value <= safe) return "steady";
  return value <= (safe + max) / 2 ? "raised" : "high";
}

const RANK: Record<SafetyLevel, number> = { steady: 0, raised: 1, high: 2 };

function worst(levels: SafetyLevel[]): SafetyLevel {
  return levels.reduce<SafetyLevel>((a, b) => (RANK[b] > RANK[a] ? b : a), "steady");
}

/**
 * The note under the limits. It compares the numbers with the documented range (default and maximum from the registry).
 * It is guidance, not a measurement of anyone's account, and the wording never claims otherwise.
 */
export function linkedInSafetyNote(limits: WeeklyLimits): SafetyNote {
  const level = worst(
    LINKEDIN_KINDS.map((k) => {
      const key = KIND_KEY[k];
      return levelFor(limits[k], safeCeiling(key), LIMITS[key].max);
    }),
  );
  return safetyCopy(level, `${safeCeiling(KIND_KEY.connection)} a week`);
}

function safetyCopy(level: SafetyLevel, usual: string): SafetyNote {
  if (level === "steady") {
    return { level, tone: "success", title: "Within the range most accounts handle well", detail: `At or under the usual ${usual}. This is guidance, not a measurement of your account.` };
  }
  if (level === "raised") {
    return { level, tone: "warning", title: "Higher than most accounts handle", detail: `Above the usual ${usual}. LinkedIn may restrict an account that sends a lot, so watch for warnings after you save. This is guidance, not a measurement of your account.` };
  }
  return { level, tone: "danger", title: "Much higher than most accounts handle", detail: `Close to the most Plutomis allows. LinkedIn is more likely to restrict an account at this pace. This is guidance, not a measurement of your account.` };
}

/**
 * Does saving need the extra "are you sure"? Only when a limit ends up above its comfortable range AND was raised by this
 * edit. An account that already sat at a high number is not asked again for an unrelated change.
 */
export function linkedInNeedsRiskConfirm(initial: WeeklyLimits, next: WeeklyLimits): boolean {
  return LINKEDIN_KINDS.some((k) => next[k] > safeCeiling(KIND_KEY[k]) && next[k] > initial[k]);
}

/** The limits that tipped the confirmation, for the sentence in the dialog. */
export function raisedBeyondSafe(initial: WeeklyLimits, next: WeeklyLimits): LinkedInKind[] {
  return LINKEDIN_KINDS.filter((k) => next[k] > safeCeiling(KIND_KEY[k]) && next[k] > initial[k]);
}

/* ─── Pacing ────────────────────────────────────────────────────────────────────────────────────────────────────── */

export const DEFAULT_DELAYS: LinkedInDelays = {
  connection_min_delay: 10,
  connection_max_delay: 200,
  message_min_delay: 10,
  message_max_delay: 200,
  inmail_min_delay: 10,
  inmail_max_delay: 200,
};

/**
 * The api-server stores the six delay fields as sent and its senders do not read them yet ("stored as sent and not enforced
 * anywhere" in routes/linkedin-accounts). While this is false the Pacing tab says so. Set it to true when the senders use them.
 */
export const PACING_IS_APPLIED = false;

export const DELAY_BOUNDS = { min: 1, max: 600, step: 1 } as const;

export type DelayRange = [number, number];

export const DELAY_FIELDS: Record<LinkedInKind, { min: keyof LinkedInDelays; max: keyof LinkedInDelays }> = {
  connection: { min: "connection_min_delay", max: "connection_max_delay" },
  message: { min: "message_min_delay", max: "message_max_delay" },
  inmail: { min: "inmail_min_delay", max: "inmail_max_delay" },
};

/** The stored delays, filling anything the API did not return with the defaults, and never min above max. */
export function resolveDelays(stored: Partial<LinkedInDelays>): LinkedInDelays {
  const out = { ...DEFAULT_DELAYS, ...stored };
  for (const k of LINKEDIN_KINDS) {
    const f = DELAY_FIELDS[k];
    if (out[f.min] > out[f.max]) {
      const lo = out[f.max];
      out[f.max] = out[f.min];
      out[f.min] = lo;
    }
  }
  return out;
}

/** "about 14 a day": the same floor(weekly / 7) the server uses for its daily budget. */
export function perDayEstimate(weekly: number): number {
  return dailyFromWeekly(weekly);
}

function seconds(n: number) {
  return n === 1 ? "1 second" : `${n} seconds`;
}

/** The plain sentence under a pacing range. */
export function pacingSentence(kind: LinkedInKind, range: DelayRange): string {
  const [lo, hi] = range;
  const what = KIND_COPY[kind].plain;
  if (lo === hi) return `Waits ${seconds(lo)} between ${what}.`;
  return `Waits a random ${lo} to ${seconds(hi)} between ${what}, so the timing does not look like a machine.`;
}

/* ─── Dirty checks ──────────────────────────────────────────────────────────────────────────────────────────────── */

export function sameWeekly(a: WeeklyLimits, b: WeeklyLimits): boolean {
  return LINKEDIN_KINDS.every((k) => a[k] === b[k]);
}

export function sameDelays(a: LinkedInDelays, b: LinkedInDelays): boolean {
  return (Object.keys(DEFAULT_DELAYS) as (keyof LinkedInDelays)[]).every((k) => a[k] === b[k]);
}

/* ─── Email ─────────────────────────────────────────────────────────────────────────────────────────────────────── */

/** The daily send limit range the email settings always had. The server only requires a whole number of at least 1. */
export const EMAIL_DAILY = { min: 1, max: 500, default: 50, step: 1 } as const;

/** Warmup ramps the daily limit from 2 to 50 over 14 days (the schedule the connect dialog already describes). */
export const EMAIL_WARMUP = { from: 2, to: 50, days: 14 } as const;

export const EMAIL_PRESET_COPY: Record<PresetId, PresetCopy> = {
  gentle: { id: "gentle", name: "Gentle", blurb: "A light daily volume. Good for new mailboxes." },
  balanced: { id: "balanced", name: "Balanced", blurb: "The standard volume for a warmed mailbox." },
  faster: { id: "faster", name: "Faster", blurb: "More sends. Providers may flag fast ramp-ups." },
};

export function emailPresetValue(id: PresetId): number {
  return id === "gentle" ? 25 : id === "balanced" ? EMAIL_DAILY.default : 100;
}

export function matchingEmailPreset(daily: number): PresetId | null {
  return PRESET_IDS.find((id) => emailPresetValue(id) === daily) ?? null;
}

export function clampEmailDaily(n: unknown): number {
  const v = typeof n === "number" ? n : Number.parseInt(String(n), 10);
  if (!Number.isFinite(v)) return EMAIL_DAILY.default;
  return Math.min(EMAIL_DAILY.max, Math.max(EMAIL_DAILY.min, Math.floor(v)));
}

export function emailSafetyNote(daily: number): SafetyNote {
  // Comfortable up to the top of the warmup ramp; past twice that is "high".
  const level = levelFor(daily, EMAIL_WARMUP.to, EMAIL_WARMUP.to * 2);
  const usual = `${EMAIL_WARMUP.to} a day`;
  if (level === "steady") {
    return { level, tone: "success", title: "Within the range most mailboxes handle well", detail: `At or under ${usual}. This is guidance, not a measurement of your mailbox.` };
  }
  if (level === "raised") {
    return { level, tone: "warning", title: "Higher than most mailboxes handle", detail: `Above ${usual}. Mail providers may flag a mailbox that sends a lot, so watch for bounces. This is guidance, not a measurement of your mailbox.` };
  }
  return { level, tone: "danger", title: "Much higher than most mailboxes handle", detail: `Well above ${usual}. Mail providers are more likely to flag or block a mailbox at this volume. This is guidance, not a measurement of your mailbox.` };
}

export function emailNeedsRiskConfirm(initialDaily: number, nextDaily: number): boolean {
  return nextDaily > EMAIL_WARMUP.to && nextDaily > initialDaily;
}
