/**
 * Google Calendar connector configuration, read from the environment on every call (so tests and ops changes take effect
 * without a restart of the module graph).
 *
 *   CALENDAR_GOOGLE_ENABLED     "true" turns the connector on; default off: every /api/v1/calendar route answers 503.
 *   GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_OAUTH_REDIRECT_URI   the web OAuth client (exact redirect URI).
 *   GOOGLE_CALENDAR_SCOPES      space or comma separated; default = option A.
 *   CALENDAR_ALLOWED_RETURN_ORIGINS   extra app origins the browser may be sent back to (APP_URL is always allowed).
 */

import { appUrlList, primaryAppUrl } from "../../lib/app-url.js";
export const GOOGLE_SCOPE_BASE = "https://www.googleapis.com/auth/";

/**
 * Option A (default, least privilege): events only on calendars the user owns, availability on every calendar they can
 * see, and the calendar list. UNVERIFIED: the sensitivity tier of the two narrow scopes in Google's Console (week-0 check
 * in docs/agentic/google-verification-pack.md).
 */
export const SCOPES_OPTION_A = ["calendar.events.owned", "calendar.events.freebusy", "calendar.calendarlist.readonly"].map((s) => GOOGLE_SCOPE_BASE + s);

/** Option B (fallback if the narrow scopes are missing from the Console picker or classified differently). */
export const SCOPES_OPTION_B = ["calendar.events", "calendar.freebusy", "calendar.calendarlist.readonly"].map((s) => GOOGLE_SCOPE_BASE + s);

export interface CalendarConfig {
    enabled: boolean;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    scopes: string[];
    appUrl: string;
    allowedReturnOrigins: string[];
}

function list(raw: string | undefined): string[] {
    return (raw ?? "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

/** A scope given short ("calendar.events") or in full. */
export function normalizeScope(scope: string): string {
    return scope.startsWith("https://") ? scope : GOOGLE_SCOPE_BASE + scope;
}

export function originOf(url: string): string | null {
    try {
        const u = new URL(url);
        return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
    } catch {
        return null;
    }
}

export function getCalendarConfig(): CalendarConfig {
    const env = process.env;
    const configured = list(env.GOOGLE_CALENDAR_SCOPES).map(normalizeScope);
    const appUrl = primaryAppUrl(env);
    const origins = new Set<string>();
    // every listed app address is an allowed return origin, not only the first
    for (const u of appUrlList(env)) {
        const own = originOf(u);
        if (own) origins.add(own);
    }
    for (const o of list(env.CALENDAR_ALLOWED_RETURN_ORIGINS)) {
        const origin = originOf(o);
        if (origin) origins.add(origin);
    }
    return {
        enabled: (env.CALENDAR_GOOGLE_ENABLED ?? "").toLowerCase() === "true" || env.CALENDAR_GOOGLE_ENABLED === "1",
        clientId: env.GOOGLE_OAUTH_CLIENT_ID ?? "",
        clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET ?? "",
        redirectUri: env.GOOGLE_OAUTH_REDIRECT_URI ?? "",
        scopes: configured.length > 0 ? configured : SCOPES_OPTION_A,
        appUrl,
        allowedReturnOrigins: [...origins],
    };
}

/** Why the connector cannot be used, or null when it can. */
export function calendarUnavailableReason(cfg: CalendarConfig = getCalendarConfig()): { code: "calendar_disabled" | "calendar_not_configured"; message: string } | null {
    if (!cfg.enabled) return { code: "calendar_disabled", message: "Google Calendar is not enabled on this server yet." };
    if (!cfg.clientId || !cfg.clientSecret || !cfg.redirectUri) {
        return { code: "calendar_not_configured", message: "Google Calendar is enabled but the Google OAuth client is not configured on this server." };
    }
    return null;
}

/** The scope families the connector needs to work: write events, read availability, list calendars. */
export function missingRequiredScopes(granted: string[]): string[] {
    const has = (...names: string[]) => names.some((n) => granted.includes(GOOGLE_SCOPE_BASE + n) || granted.includes(n));
    const missing: string[] = [];
    if (!has("calendar.events.owned", "calendar.events", "calendar")) missing.push("events");
    if (!has("calendar.events.freebusy", "calendar.freebusy", "calendar.readonly", "calendar")) missing.push("free/busy");
    if (!has("calendar.calendarlist.readonly", "calendar.calendarlist", "calendar.readonly", "calendar")) missing.push("calendar list");
    return missing;
}

/**
 * Google's built-in calendars (holidays, birthdays, week numbers, weather, sports) are not real people's calendars: the free/busy
 * API answers "notFound" for them, and one unreadable calendar fails every availability check on purpose (an unchecked calendar must
 * never read as free). So they are never used for availability, and cannot be ticked.
 */
export const supportsAvailability = (externalId: string): boolean => !/#(holiday|contacts|weeknum|weather|sports)@group\.v\.calendar\.google\.com$/i.test(externalId);
