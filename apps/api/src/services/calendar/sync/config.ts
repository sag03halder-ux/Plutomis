/**
 * Settings of the Google two-way sync, read from the environment on every call.
 *
 *   CALENDAR_WEBHOOK_URL            the public HTTPS address Google posts push notifications to. Default: the origin of
 *                                   GOOGLE_OAUTH_REDIRECT_URI plus WEBHOOK_PATH. Without an HTTPS address no channel is
 *                                   created and the calendars are kept fresh by polling only (sync_status says "polling").
 *   CALENDAR_WATCH_TTL_SECONDS      channel lifetime asked from Google (default 7 days, the Google default).
 *   CALENDAR_SYNC_ENABLED           "false" turns the whole sync off (no channels, no polling); default on whenever the Google
 *                                   connector is enabled.
 */
import { getCalendarConfig } from "../config.js";

export const WEBHOOK_PATH = "/api/v1/webhooks/google-calendar";

/** The mirror keeps events from 30 days back to 120 days ahead. */
export const MIRROR_DAYS_BACK = 30;
export const MIRROR_DAYS_AHEAD = 120;
/** A full resync once a week lets the window roll forward (a sync token cannot carry a time window). */
export const FULL_RESYNC_AFTER_DAYS = 7;
/** Channels with less than this left are renewed (a new channel, then the old one is stopped). */
export const RENEW_BEFORE_EXPIRY_MS = 48 * 3600_000;
/** The safety net for lost notifications: a calendar not synced for this long is synced by the cron. */
export const FALLBACK_POLL_MS = 15 * 60_000;
/** A mirror younger than this is trusted as a fallback when free/busy is unavailable. */
export const MIRROR_FRESH_MS = 30 * 60_000;
/** A sync lease; a crashed worker's lease frees itself after this. */
export const LOCK_MS = 5 * 60_000;
/** The webhook debounce: notifications within this window cost one sync. */
export const DEBOUNCE_MS = 5_000;
/** The cron picks up a requested sync that the queue did not run within this time. */
export const REQUEST_GRACE_MS = 30_000;

export function syncEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return (env.CALENDAR_SYNC_ENABLED ?? "true").toLowerCase() !== "false";
}

export function watchTtlSeconds(env: NodeJS.ProcessEnv = process.env): number {
    const n = Number(env.CALENDAR_WATCH_TTL_SECONDS);
    return Number.isFinite(n) && n >= 3600 ? Math.floor(n) : 7 * 24 * 3600;
}

/** The HTTPS address for Google, or null when there is none (then polling only). */
export function webhookAddress(env: NodeJS.ProcessEnv = process.env): string | null {
    const explicit = (env.CALENDAR_WEBHOOK_URL ?? "").trim();
    let candidate = explicit;
    if (!candidate) {
        try {
            const u = new URL(getCalendarConfig().redirectUri);
            candidate = `${u.origin}${WEBHOOK_PATH}`;
        } catch {
            return null;
        }
    }
    try {
        const u = new URL(candidate);
        return u.protocol === "https:" ? u.toString() : null;
    } catch {
        return null;
    }
}

/** Exponential backoff after consecutive failures: 1, 2, 4 ... capped at 30 minutes, with up to 20 percent jitter. */
export function backoffSeconds(failures: number, random: () => number = Math.random): number {
    const base = Math.min(60 * 2 ** Math.max(0, failures - 1), 30 * 60);
    return Math.round(base * (1 + random() * 0.2));
}
