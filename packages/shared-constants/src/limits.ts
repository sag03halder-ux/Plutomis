/**
 * Plutomis v2 — Limit registry
 *
 * One definition of every numeric range the product enforces, shared by the
 * sitev2 controls and the api-server validators. Data and tiny pure functions
 * only: no zod here, because sitev2 uses zod 4 and api-server zod 3. The
 * api-server builds its zod schemas from this file (lib/limits-zod.ts).
 *
 * Rule from the owner: the ranges the UI already sets are the ranges the server
 * enforces. `0` is never special; pausing is how a channel is turned off.
 * Changing a maximum is a code change in this file, never a setting.
 */

export interface LimitSpec {
  /** Registry key, also used in violation messages */
  key: string;
  /** Human unit, used in messages ("per week") */
  unit: string;
  min: number;
  max: number;
  default: number;
}

export const LIMITS = {
  "linkedin.weekly_connection_limit": {
    key: "linkedin.weekly_connection_limit",
    unit: "connection requests per week",
    min: 10,
    max: 200,
    default: 100,
  },
  "linkedin.weekly_message_limit": {
    key: "linkedin.weekly_message_limit",
    unit: "messages per week",
    min: 10,
    max: 200,
    default: 100,
  },
  "linkedin.weekly_inmail_limit": {
    key: "linkedin.weekly_inmail_limit",
    unit: "InMails per week",
    min: 10,
    max: 200,
    default: 100,
  },
  "feed.daily_interaction_limit": {
    key: "feed.daily_interaction_limit",
    unit: "interactions per day",
    min: 1,
    max: 14,
    default: 10,
  },
  "content.daily_comment_limit": {
    key: "content.daily_comment_limit",
    unit: "comments per day",
    min: 1,
    max: 14,
    default: 10,
  },
  // Per-campaign cap on sends per day, stored on the campaign (campaigns.daily_limit). The campaign service validates it for every writer,
  // the Campaigns API and Pluto alike. The sender accounts keep their own, lower, daily and weekly limits above it.
  "campaign.daily_limit": {
    key: "campaign.daily_limit",
    unit: "sends per day for one campaign",
    min: 1,
    max: 100,
    default: 25,
  },
  // File storage. The upload route enforces `max`; the Files page shows the same number.
  "files.max_upload_mb": {
    key: "files.max_upload_mb",
    unit: "MB per uploaded file",
    min: 1,
    max: 50,
    default: 25,
  },
  // Attachments imported automatically from email or LinkedIn chat (Unipile allows 15 MB per attachment).
  "files.max_import_mb": {
    key: "files.max_import_mb",
    unit: "MB per imported attachment",
    min: 1,
    max: 15,
    default: 15,
  },
  // AI reply bot (phase B0). The hourly cap sits inside the daily message cap that sendChatMessage claims.
  "bot.messages_per_account_per_hour": {
    key: "bot.messages_per_account_per_hour",
    unit: "bot messages per account per hour",
    min: 1,
    max: 30,
    default: 6,
  },
  // Bot replies per conversation window (a new window starts after a stretch of silence). The campaign's
  // "Maximum Exchanges" (1 to 20 in the UI) is clamped into this range.
  "bot.turns_per_conversation": {
    key: "bot.turns_per_conversation",
    unit: "bot replies per conversation window",
    min: 1,
    max: 20,
    default: 8,
  },
  // Assist and guard rails (phase B2/B4). Daily counters reset at 00:00 UTC. The campaign settings can only go lower than these.
  "bot.auto_sends_per_workspace_per_day": {
    key: "bot.auto_sends_per_workspace_per_day",
    unit: "automatically sent bot replies per workspace per day",
    min: 1,
    max: 500,
    default: 60,
  },
  // The bot config's "new conversations per day" cap (campaigns can only lower the workspace value) is validated against this range.
  "bot.new_conversations_per_day": {
    key: "bot.new_conversations_per_day",
    unit: "new bot conversations per workspace per day",
    min: 1,
    max: 200,
    default: 40,
  },
  // Model budgets. A turn that would exceed its call budget goes to a person instead of looping.
  "bot.calls_per_turn": {
    key: "bot.calls_per_turn",
    unit: "model calls per bot turn",
    min: 1,
    max: 6,
    default: 4,
  },
  "bot.daily_calls_per_workspace": {
    key: "bot.daily_calls_per_workspace",
    unit: "model calls for bot replies per workspace per day",
    min: 20,
    max: 20000,
    default: 600,
  },
  "bot.daily_tokens_per_workspace": {
    key: "bot.daily_tokens_per_workspace",
    unit: "model tokens (in plus out) for bot replies per workspace per day",
    min: 20000,
    max: 20000000,
    default: 1500000,
  },
} as const satisfies Record<string, LimitSpec>;

export type LimitKey = keyof typeof LIMITS;

/** Weekly LinkedIn limit column name -> registry key. */
export const LINKEDIN_WEEKLY_LIMIT_KEYS = {
  weekly_connection_limit: "linkedin.weekly_connection_limit",
  weekly_message_limit: "linkedin.weekly_message_limit",
  weekly_inmail_limit: "linkedin.weekly_inmail_limit",
} as const satisfies Record<string, LimitKey>;

export type LinkedInWeeklyLimitField = keyof typeof LINKEDIN_WEEKLY_LIMIT_KEYS;

export interface LimitViolation {
  /** Request field (or registry key when no field is known) */
  field: string;
  key: LimitKey;
  min: number;
  max: number;
  message: string;
}

/** Message the 400 response and the UI show for a rejected value. */
export function limitMessage(key: LimitKey): string {
  const spec = LIMITS[key];
  return `must be a whole number from ${spec.min} to ${spec.max} (${spec.unit})`;
}

/**
 * Is `value` an acceptable value for `key`? Only a real integer number inside
 * the range passes: "100", null, 1.5, NaN, 0 (below the minimum) all fail.
 */
export function isWithinLimit(key: LimitKey, value: unknown): boolean {
  const spec = LIMITS[key];
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= spec.min &&
    value <= spec.max
  );
}

/** Returns a violation for an out-of-range value, or null when it is fine. */
export function checkLimit(
  key: LimitKey,
  value: unknown,
  field: string = key,
): LimitViolation | null {
  if (isWithinLimit(key, value)) return null;
  const spec = LIMITS[key];
  return {
    field,
    key,
    min: spec.min,
    max: spec.max,
    message: `${field} ${limitMessage(key)}`,
  };
}

/**
 * Read a stored value defensively. Stored rows may predate the range (the
 * webhook created accounts with other numbers, old rows hold 0 or 5000), so
 * reading never trusts the column: an unset or non-numeric value becomes the
 * default, anything else is rounded down to a whole number and clamped into
 * the range. `adjusted` is true when the stored value was not used as is, so
 * the caller can log it.
 */
export function resolveLimit(
  key: LimitKey,
  stored: unknown,
): { value: number; adjusted: boolean; unset: boolean } {
  const spec = LIMITS[key];
  const n =
    typeof stored === "string" && stored.trim() !== ""
      ? Number(stored)
      : stored;
  if (n === null || n === undefined || n === "") {
    return { value: spec.default, adjusted: false, unset: true };
  }
  if (typeof n !== "number" || !Number.isFinite(n)) {
    return { value: spec.default, adjusted: true, unset: false };
  }
  const whole = Math.floor(n);
  const value = Math.min(spec.max, Math.max(spec.min, whole));
  return { value, adjusted: value !== n, unset: false };
}

/** Clamp a typed or stored value into the range (default when not a number). */
export function clampLimit(key: LimitKey, value: unknown): number {
  return resolveLimit(key, value).value;
}

/**
 * Daily budget derived from a weekly limit: floor(weekly / 7). Weekly values
 * are 10 to 200, so the result is always 1 to 28 and never silently 0.
 */
export function dailyFromWeekly(weekly: number): number {
  return Math.floor(weekly / 7);
}

/**
 * The one place the per-day number for a weekly limit is computed. An unset
 * value uses the default, an out-of-range stored value is clamped, and
 * `adjusted` tells the caller to log it.
 */
export function effectiveDailyFromWeekly(
  key: LimitKey,
  storedWeekly: unknown,
): { daily: number; weekly: number; adjusted: boolean } {
  const { value, adjusted } = resolveLimit(key, storedWeekly);
  return { daily: dailyFromWeekly(value), weekly: value, adjusted };
}
