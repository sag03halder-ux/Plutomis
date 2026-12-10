/**
 * The Google Calendar implementation of the CalendarProvider contract (services/calendar/provider.ts).
 *
 * REST over `fetch` (no Google SDK). Tokens are resolved from the encrypted store by connection id, so callers pass only
 * a CalendarConnectionRef. Behaviour worth knowing:
 *
 *  - Token refresh is single-flight per connection (one refresh request however many callers need a token) and starts 60
 *    seconds before the cached access token expires. `invalid_grant` means the user revoked access or the grant expired:
 *    the connection is marked revoked (all tokens wiped) and the call fails with `auth_revoked`. Two server processes could
 *    still refresh at the same time; Google then issues two independent valid tokens, which is harmless.
 *  - Every call takes a token from a per-connection bucket (burst 20, 5 per second = about half of Google's 600 per minute
 *    per user), then retries 429, 5xx, rate-limit 403s and network errors with exponential backoff and jitter
 *    (`min(2^n * 500 ms + jitter, 32 s)`, honouring Retry-After), at most 4 retries. A 401 refreshes the token once.
 *  - Event ids sent to Google are lowercase base32hex (0-9, a-v), 5 to 1024 characters; see toGoogleEventId.
 *  - createEvent is idempotent on the event id: a 409 (duplicate id) is resolved with a GET and the existing event is
 *    returned, and a plain repeat that succeeds returns the event too. Google's exact duplicate-id behaviour is UNVERIFIED
 *    in our research, so both paths are handled and tested.
 *  - Nothing here logs a token, a request body or an event body; log lines carry connection id, endpoint name and status.
 */
import { createHash } from "node:crypto";
import { ProviderError } from "../provider.js";
import type {
    BusyInterval, CalendarConnectionRef, CalendarSyncProvider, CreateEventInput, ProviderCalendar, ProviderErrorCode, ProviderEvent, SyncPage, SyncRequest, UpdateEventPatch, WatchChannelInfo,
} from "../provider.js";
import type { CalendarProvider, CalendarMeetingsProvider, UpcomingEventsRequest } from "../provider.js";
import type { RawCalendarEvent } from "../../../lib/meeting-calendar.js";
import { stopGoogleChannel, syncGoogleEvents, watchGoogleEvents } from "./google-watch.js";
import { calendarUnavailableReason, getCalendarConfig } from "../config.js";
import type { CalendarConfig } from "../config.js";
import { getCalendarStore } from "../token-store.js";
import type { CalendarStore } from "../token-store.js";
import { defaultFetch, GoogleGrantError, refreshAccessToken } from "./google-oauth.js";
import type { FetchLike } from "./google-oauth.js";

export const GOOGLE_API_BASE = "https://www.googleapis.com/calendar/v3";

const REFRESH_MARGIN_MS = 60_000;
const MAX_RETRIES = 4;
const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 32_000;
const FREEBUSY_MAX_CALENDARS = 50;
const MEET_POLL_DELAYS_MS = [300, 700, 1500];

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────

const GOOGLE_ID_RE = /^[0-9a-v]{5,1024}$/;

/**
 * Google event ids must be lowercase base32hex (digits and a-v) of 5 to 1024 characters. A booking UUID without its
 * dashes is hex and therefore valid as it is; anything else (other letters, too short) is replaced by a deterministic
 * 52-character hex digest, so the same input always yields the same id.
 */
export function toGoogleEventId(input: string): string {
    const lowered = String(input).toLowerCase().replace(/-/g, "");
    if (GOOGLE_ID_RE.test(lowered)) return lowered;
    return createHash("sha256").update(String(input)).digest("hex").slice(0, 52);
}

const isoUtc = (value: string | Date) => new Date(value).toISOString();

/** Maps a Google events resource to our ProviderEvent. */
export function mapGoogleEvent(e: any): ProviderEvent {
    const entry = Array.isArray(e?.conferenceData?.entryPoints) ? e.conferenceData.entryPoints.find((p: any) => p?.entryPointType === "video") : null;
    const at = (t: any) => (t?.dateTime ? isoUtc(t.dateTime) : t?.date ? `${t.date}T00:00:00.000Z` : "");
    const status = e?.status === "cancelled" || e?.status === "tentative" ? e.status : "confirmed";
    return {
        externalEventId: String(e?.id ?? ""),
        htmlLink: typeof e?.htmlLink === "string" ? e.htmlLink : null,
        meetUrl: typeof e?.hangoutLink === "string" ? e.hangoutLink : typeof entry?.uri === "string" ? entry.uri : null,
        etag: typeof e?.etag === "string" ? e.etag : null,
        status,
        startsAt: at(e?.start),
        endsAt: at(e?.end),
        attendeeEmails: Array.isArray(e?.attendees) ? e.attendees.map((a: any) => a?.email).filter((x: unknown): x is string => typeof x === "string") : [],
    };
}

const RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyLimitExceeded", "calendarUsageLimitsExceeded", "limitExceeded"]);

function errorReason(body: any): string {
    const first = body?.error?.errors?.[0]?.reason;
    if (typeof first === "string") return first;
    return typeof body?.error?.status === "string" ? body.error.status : "";
}

/** Whether a failed response is worth retrying. */
function isRetryable(status: number, reason: string): boolean {
    return status === 429 || status >= 500 || (status === 403 && RATE_REASONS.has(reason));
}

/** Google status + reason to a ProviderError. The message carries status and reason only, never Google's text (it can quote event content). */
export function mapGoogleError(status: number, reason: string, op: string): ProviderError {
    const tag = `${status}${reason ? ` ${reason}` : ""}`;
    let code: ProviderErrorCode;
    if (status === 401) code = "auth_revoked";
    else if (status === 403) code = RATE_REASONS.has(reason) ? "rate_limited" : "invalid";
    else if (status === 404 || status === 410) code = "not_found";
    else if (status === 409 || status === 412) code = "conflict";
    else if (status === 429) code = "rate_limited";
    else if (status >= 500) code = "transient";
    else code = "invalid";
    const detail = code === "invalid" && status === 403 ? "Google denied this request (missing permission or no access to that calendar)" : `Google Calendar ${op} failed`;
    return new ProviderError(code, `${detail} (${tag})`, code === "rate_limited" || code === "transient", status);
}

/** Maps calendarList items (skipping deleted entries) to ProviderCalendar. */
export function mapCalendarItems(items: any[]): ProviderCalendar[] {
    const out: ProviderCalendar[] = [];
    for (const c of items) {
        if (typeof c?.id !== "string" || c.deleted) continue;
        out.push({
            id: c.id,
            summary: String(c.summaryOverride || c.summary || c.id),
            primary: Boolean(c.primary),
            timeZone: typeof c.timeZone === "string" ? c.timeZone : null,
            accessRole: typeof c.accessRole === "string" ? c.accessRole : "reader",
        });
    }
    return out;
}

/**
 * calendarList with a raw access token, for the OAuth callback: the connection row does not exist yet (its identity is
 * the account email, which is the id of the primary calendar), so the provider's token store cannot be used.
 */
export async function listCalendarsWithToken(fetchImpl: FetchLike, accessToken: string): Promise<ProviderCalendar[]> {
    const out: ProviderCalendar[] = [];
    let pageToken: string | undefined;
    do {
        const qs = new URLSearchParams({ maxResults: "250", ...(pageToken ? { pageToken } : {}) });
        // The person has just approved the consent screen: one network blip or a 5xx here must not throw the grant away. A GET is safe to
        // repeat, so try up to three times (400 ms, then 1.2 s apart) on a network failure, a 5xx or a 429 before giving up.
        let res: Response | undefined;
        let body: any = null;
        let networkDetail = "";
        for (let attempt = 0; attempt < 3; attempt++) {
            res = undefined;
            body = null;
            try {
                res = await fetchImpl(`${GOOGLE_API_BASE}/users/me/calendarList?${qs.toString()}`, {
                    method: "GET",
                    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
                    signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(15_000) : undefined,
                });
                try {
                    body = await res.json();
                } catch {
                    /* no body */
                }
                if (res.ok || (res.status < 500 && res.status !== 429)) break;
            } catch (err: any) {
                networkDetail = String(err?.cause?.code ?? err?.code ?? err?.name ?? "network_error").slice(0, 60);
                res = undefined;
            }
            if (attempt < 2) await new Promise((r) => setTimeout(r, attempt === 0 ? 400 : 1200));
        }
        if (!res) {
            // the underlying cause (ETIMEDOUT, ECONNRESET, ENOTFOUND, EAI_AGAIN, an abort) goes to the log, not to the person
            throw Object.assign(new ProviderError("transient", "Could not reach Google Calendar (calendarList)", true), { detail: networkDetail });
        }
        if (!res.ok) throw Object.assign(mapGoogleError(res.status, errorReason(body), "calendarList"), { status: res.status, reason: errorReason(body) });
        out.push(...mapCalendarItems(body?.items ?? []));
        pageToken = typeof body?.nextPageToken === "string" ? body.nextPageToken : undefined;
    } while (pageToken);
    return out;
}

export class TokenBucket {
    private tokens: number;
    private last: number;
    constructor(private cfg: { capacity: number; refillPerSec: number; maxWaitMs: number }, private now: () => number, private sleep: (ms: number) => Promise<void>) {
        this.tokens = cfg.capacity;
        this.last = now();
    }
    /** Takes one token, waiting for a refill when empty; throws rate_limited when the wait would exceed maxWaitMs. */
    async take(): Promise<void> {
        for (;;) {
            const t = this.now();
            this.tokens = Math.min(this.cfg.capacity, this.tokens + ((t - this.last) / 1000) * this.cfg.refillPerSec);
            this.last = t;
            if (this.tokens >= 1) {
                this.tokens -= 1;
                return;
            }
            const waitMs = Math.ceil(((1 - this.tokens) / this.cfg.refillPerSec) * 1000);
            if (waitMs > this.cfg.maxWaitMs) throw new ProviderError("rate_limited", "Too many calendar requests for this connection, try again shortly", true);
            await this.sleep(waitMs);
        }
    }
}

// ── provider ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface GoogleProviderOptions {
    store?: CalendarStore;
    fetchImpl?: FetchLike;
    config?: () => CalendarConfig;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    random?: () => number;
    log?: { warn?: (obj: any, msg?: string) => void; info?: (obj: any, msg?: string) => void };
    bucket?: { capacity: number; refillPerSec: number; maxWaitMs: number };
}

export interface CallSpec {
    op: string;
    method: "GET" | "POST" | "PATCH" | "DELETE";
    path: string;
    query?: Record<string, string | undefined>;
    body?: unknown;
}

/** The fields of an event that automatic meeting recording needs, and nothing else (no description, no attendee names, no creator). */
export const UPCOMING_EVENT_FIELDS =
    "nextPageToken,items(id,summary,status,eventType,start,end,hangoutLink,location,organizer/self,attendees(email,self,responseStatus,resource),attendeesOmitted,conferenceData/entryPoints(entryPointType,uri))";

export class GoogleCalendarProvider implements CalendarSyncProvider, CalendarMeetingsProvider {
    readonly name = "google" as const;
    private store: () => CalendarStore;
    private fetchImpl: FetchLike;
    private config: () => CalendarConfig;
    private sleep: (ms: number) => Promise<void>;
    private now: () => number;
    private random: () => number;
    private log: NonNullable<GoogleProviderOptions["log"]>;
    private bucketCfg: { capacity: number; refillPerSec: number; maxWaitMs: number };
    private buckets = new Map<string, TokenBucket>();
    private inflight = new Map<string, Promise<string>>();

    constructor(opts: GoogleProviderOptions = {}) {
        this.store = () => opts.store ?? getCalendarStore();
        this.fetchImpl = opts.fetchImpl ?? defaultFetch;
        this.config = opts.config ?? getCalendarConfig;
        this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
        this.now = opts.now ?? Date.now;
        this.random = opts.random ?? Math.random;
        this.log = opts.log ?? {};
        this.bucketCfg = opts.bucket ?? { capacity: 20, refillPerSec: 5, maxWaitMs: 10_000 };
    }

    // ── tokens ──

    private bucket(connectionId: string): TokenBucket {
        let b = this.buckets.get(connectionId);
        if (!b) {
            b = new TokenBucket(this.bucketCfg, this.now, this.sleep);
            this.buckets.set(connectionId, b);
        }
        return b;
    }

    /** A usable access token for the connection, refreshing it when it is missing, about to expire, or `force`d. */
    async getAccessToken(conn: CalendarConnectionRef, force = false, rejectedToken: string | null = null): Promise<string> {
        const tokens = await this.store().readTokens(conn.workspaceId, conn.id);
        if (!tokens || tokens.status !== "active" || !tokens.refreshToken) {
            throw new ProviderError("auth_revoked", "This calendar connection is not active. Reconnect it in Settings.", false);
        }
        const fresh = tokens.accessToken && tokens.accessTokenExpiresAt && tokens.accessTokenExpiresAt.getTime() - this.now() > REFRESH_MARGIN_MS;
        if (fresh && !(force && tokens.accessToken === rejectedToken)) return tokens.accessToken as string;
        return this.refresh(conn, tokens.accessToken);
    }

    private refresh(conn: CalendarConnectionRef, staleToken: string | null): Promise<string> {
        const existing = this.inflight.get(conn.id);
        if (existing) return existing;
        // The map entry is set synchronously (before any await), so concurrent callers always find it.
        const flight = this.doRefresh(conn, staleToken).finally(() => this.inflight.delete(conn.id));
        this.inflight.set(conn.id, flight);
        return flight;
    }

    private async doRefresh(conn: CalendarConnectionRef, staleToken: string | null): Promise<string> {
        const store = this.store();
        // Someone (another request that finished just before us, or another process) may have refreshed already.
        const current = await store.readTokens(conn.workspaceId, conn.id);
        if (!current || current.status !== "active" || !current.refreshToken) {
            throw new ProviderError("auth_revoked", "This calendar connection is not active. Reconnect it in Settings.", false);
        }
        if (current.accessToken && current.accessToken !== staleToken && current.accessTokenExpiresAt && current.accessTokenExpiresAt.getTime() - this.now() > REFRESH_MARGIN_MS) {
            return current.accessToken;
        }
        const cfg = this.config();
        for (let attempt = 0; ; attempt++) {
            try {
                const res = await refreshAccessToken(this.fetchImpl, cfg, current.refreshToken);
                await store.saveAccessToken(conn.workspaceId, conn.id, {
                    accessToken: res.accessToken,
                    expiresAt: new Date(this.now() + res.expiresInSeconds * 1000),
                    refreshToken: res.refreshToken ?? undefined,
                });
                return res.accessToken;
            } catch (err) {
                if (err instanceof GoogleGrantError) {
                    await store.markRevoked(conn.workspaceId, conn.id, "auth_revoked");
                    this.log.warn?.({ connectionId: conn.id }, "[CALENDAR] Google refused the refresh token (invalid_grant); connection marked revoked");
                    throw new ProviderError("auth_revoked", "Google access was revoked or has expired. Reconnect the calendar in Settings.", false);
                }
                if (err instanceof ProviderError && err.retryable && attempt < 3) {
                    await this.sleep(this.backoff(attempt));
                    continue;
                }
                if (err instanceof ProviderError && err.code === "invalid") {
                    await store.markError(conn.workspaceId, conn.id, "oauth_client_error");
                }
                throw err;
            }
        }
    }

    // ── transport ──

    private backoff(attempt: number, retryAfterMs?: number): number {
        const exp = Math.min(2 ** attempt * BACKOFF_BASE_MS + this.random() * 1000, BACKOFF_CAP_MS);
        return retryAfterMs !== undefined ? Math.min(Math.max(retryAfterMs, exp), BACKOFF_CAP_MS) : exp;
    }

    private async call(conn: CalendarConnectionRef, spec: CallSpec): Promise<any> {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(spec.query ?? {})) if (v !== undefined) qs.set(k, v);
        const url = `${GOOGLE_API_BASE}${spec.path}${qs.toString() ? `?${qs.toString()}` : ""}`;
        let refreshedOnce = false;
        let usedToken: string | null = null;
        for (let attempt = 0; ; ) {
            await this.bucket(conn.id).take(); // every attempt counts against Google's per-user quota
            const token = await this.getAccessToken(conn, refreshedOnce, usedToken);
            usedToken = token;
            let res: Response | null = null;
            try {
                res = await this.fetchImpl(url, {
                    method: spec.method,
                    headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(spec.body !== undefined ? { "content-type": "application/json" } : {}) },
                    body: spec.body !== undefined ? JSON.stringify(spec.body) : undefined,
                });
            } catch {
                // network failure or lost response: the request may or may not have been applied. Every call we make is safe to repeat.
                if (attempt >= MAX_RETRIES) throw new ProviderError("transient", `Could not reach Google Calendar (${spec.op})`, true);
                await this.sleep(this.backoff(attempt++));
                continue;
            }
            if (res.ok) {
                if (res.status === 204) return null;
                try {
                    return await res.json();
                } catch {
                    throw new ProviderError("transient", `Google Calendar ${spec.op} returned an unreadable answer`, true);
                }
            }
            let body: any = null;
            try {
                body = await res.json();
            } catch {
                /* no body */
            }
            const reason = errorReason(body);
            if (res.status === 401 && !refreshedOnce) {
                refreshedOnce = true; // the cached token was refused: get a new one once, then retry the call
                continue;
            }
            if (isRetryable(res.status, reason) && attempt < MAX_RETRIES) {
                const ra = Number(res.headers?.get?.("retry-after"));
                this.log.warn?.({ connectionId: conn.id, op: spec.op, status: res.status, reason, attempt }, "[CALENDAR] Google call will be retried");
                await this.sleep(this.backoff(attempt++, Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined));
                continue;
            }
            this.log.warn?.({ connectionId: conn.id, op: spec.op, status: res.status, reason }, "[CALENDAR] Google call failed");
            throw mapGoogleError(res.status, reason, spec.op);
        }
    }

    /** One authorised, rate-limited, retried Google call. Used by the sync and watch code (providers/google-watch.ts). */
    apiCall(conn: CalendarConnectionRef, spec: CallSpec): Promise<any> {
        return this.call(conn, spec);
    }

    // ── CalendarSyncProvider (stage K3) ──

    syncEvents(conn: CalendarConnectionRef, req: SyncRequest): Promise<SyncPage> {
        return syncGoogleEvents(this, conn, req);
    }

    watchEvents(conn: CalendarConnectionRef, calendarId: string, opts: { channelId: string; token: string; address: string; ttlSeconds?: number }): Promise<WatchChannelInfo> {
        return watchGoogleEvents(this, conn, calendarId, opts, this.now());
    }

    stopChannel(conn: CalendarConnectionRef, channel: { channelId: string; resourceId: string }): Promise<void> {
        return stopGoogleChannel(this, conn, channel);
    }

    /** Refreshes the access token now (the daily health check). `invalid_grant` marks the connection revoked and throws auth_revoked. */
    async checkAuth(conn: CalendarConnectionRef): Promise<void> {
        const tokens = await this.store().readTokens(conn.workspaceId, conn.id);
        if (!tokens || tokens.status !== "active" || !tokens.refreshToken) {
            throw new ProviderError("auth_revoked", "This calendar connection is not active. Reconnect it in Settings.", false);
        }
        await this.refresh(conn, tokens.accessToken);
    }

    /**
     * The events of the person's own calendar between two instants, recurring events expanded (singleEvents), for automatic meeting recording.
     * A 403 here means the grant does not allow reading events (the caller turns it into "no_event_access"). At most 4 pages of 50.
     */
    async listUpcomingEvents(conn: CalendarConnectionRef, req: UpcomingEventsRequest): Promise<RawCalendarEvent[]> {
        const out: RawCalendarEvent[] = [];
        let pageToken: string | undefined;
        for (let page = 0; page < 4; page++) {
            const res = await this.call(conn, {
                op: "events.list",
                method: "GET",
                path: `/calendars/${encodeURIComponent(req.calendarId ?? "primary")}/events`,
                query: { singleEvents: "true", orderBy: "startTime", timeMin: isoUtc(req.timeMin), timeMax: isoUtc(req.timeMax), maxResults: "50", showDeleted: "false", fields: UPCOMING_EVENT_FIELDS, pageToken },
            });
            if (Array.isArray(res?.items)) out.push(...res.items);
            pageToken = typeof res?.nextPageToken === "string" ? res.nextPageToken : undefined;
            if (!pageToken) break;
        }
        return out;
    }

    // ── CalendarProvider ──

    async listCalendars(conn: CalendarConnectionRef): Promise<ProviderCalendar[]> {
        const out: ProviderCalendar[] = [];
        let pageToken: string | undefined;
        do {
            const page = await this.call(conn, { op: "calendarList", method: "GET", path: "/users/me/calendarList", query: { maxResults: "250", pageToken } });
            out.push(...mapCalendarItems(page?.items ?? []));
            pageToken = typeof page?.nextPageToken === "string" ? page.nextPageToken : undefined;
        } while (pageToken);
        return out;
    }

    async freeBusy(conn: CalendarConnectionRef, input: { calendarIds: string[]; timeMin: string; timeMax: string }): Promise<Record<string, BusyInterval[]>> {
        const ids = [...new Set(input.calendarIds)];
        const result: Record<string, BusyInterval[]> = {};
        const failures: { reason: string }[] = [];
        for (let i = 0; i < ids.length; i += FREEBUSY_MAX_CALENDARS) {
            const chunk = ids.slice(i, i + FREEBUSY_MAX_CALENDARS);
            const res = await this.call(conn, {
                op: "freeBusy",
                method: "POST",
                path: "/freeBusy",
                body: { timeMin: isoUtc(input.timeMin), timeMax: isoUtc(input.timeMax), timeZone: "UTC", items: chunk.map((id) => ({ id })) },
            });
            for (const id of chunk) {
                const entry = res?.calendars?.[id];
                if (!entry) {
                    failures.push({ reason: "missing" });
                    continue;
                }
                if (Array.isArray(entry.errors) && entry.errors.length > 0) {
                    failures.push({ reason: String(entry.errors[0]?.reason ?? "unknown") });
                    continue;
                }
                result[id] = (entry.busy ?? []).map((b: any) => ({ start: isoUtc(b.start), end: isoUtc(b.end) }));
            }
        }
        if (failures.length > 0) {
            // A calendar that could not be checked must never read as free: fail the whole query.
            const notFound = failures.every((f) => f.reason === "notFound");
            throw new ProviderError(notFound ? "not_found" : "transient", `Free/busy could not be read for ${failures.length} calendar(s) (${[...new Set(failures.map((f) => f.reason))].join(", ")})`, !notFound);
        }
        return result;
    }

    async createEvent(conn: CalendarConnectionRef, input: CreateEventInput): Promise<ProviderEvent> {
        const id = toGoogleEventId(input.eventId);
        const attendee = input.attendeeEmail ? [{ email: input.attendeeEmail }] : [];
        const body: Record<string, unknown> = {
            id,
            summary: input.summary,
            ...(input.description ? { description: input.description } : {}),
            ...(input.location ? { location: input.location } : {}),
            start: { dateTime: isoUtc(input.startsAt), timeZone: input.timeZone },
            end: { dateTime: isoUtc(input.endsAt), timeZone: input.timeZone },
            ...(attendee.length > 0 ? { attendees: attendee } : {}),
            reminders: { useDefault: true },
            // the lead can neither forward the invitation nor change the event
            guestsCanInviteOthers: false,
            guestsCanModify: false,
            ...(input.addMeet ? { conferenceData: { createRequest: { requestId: input.requestId, conferenceSolutionKey: { type: "hangoutsMeet" } } } } : {}),
        };
        const query = {
            ...(input.addMeet ? { conferenceDataVersion: "1" } : {}),
            // without an attendee there is nobody to notify; with one, the caller decides
            sendUpdates: attendee.length > 0 ? input.sendUpdates : "none",
        };
        let raw: any;
        try {
            raw = await this.call(conn, { op: "events.insert", method: "POST", path: `/calendars/${encodeURIComponent(input.calendarId)}/events`, query, body });
        } catch (err) {
            if (err instanceof ProviderError && err.code === "conflict") {
                // The id exists: our own earlier insert (a lost response, a retried job) is the expected cause. Return it.
                const existing = await this.getEvent(conn, input.calendarId, id);
                if (existing && existing.status !== "cancelled") return existing;
                throw new ProviderError("conflict", "An event with this id already exists on the calendar and has been cancelled", false);
            }
            throw err;
        }
        let event = mapGoogleEvent(raw);
        if (input.addMeet && !event.meetUrl && raw?.conferenceData?.createRequest?.status?.statusCode !== "failure") {
            // Meet creation is asynchronous: read the event again until the join link is there.
            for (const delay of MEET_POLL_DELAYS_MS) {
                await this.sleep(delay);
                const again = await this.getEvent(conn, input.calendarId, id);
                if (again) event = again;
                if (event.meetUrl) break;
            }
        }
        return event;
    }

    async updateEvent(conn: CalendarConnectionRef, calendarId: string, eventId: string, patch: UpdateEventPatch): Promise<ProviderEvent> {
        const body: Record<string, unknown> = {};
        if (patch.summary !== undefined) body.summary = patch.summary;
        if (patch.description !== undefined) body.description = patch.description;
        if (patch.startsAt !== undefined) body.start = { dateTime: isoUtc(patch.startsAt), ...(patch.timeZone ? { timeZone: patch.timeZone } : {}) };
        if (patch.endsAt !== undefined) body.end = { dateTime: isoUtc(patch.endsAt), ...(patch.timeZone ? { timeZone: patch.timeZone } : {}) };
        const raw = await this.call(conn, {
            op: "events.patch",
            method: "PATCH",
            path: `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(toGoogleEventId(eventId))}`,
            query: { sendUpdates: patch.sendUpdates ?? "none" },
            body,
        });
        return mapGoogleEvent(raw);
    }

    /**
     * Cancels with events.delete rather than patching `status: cancelled`: delete is the documented way to remove an event,
     * it takes `sendUpdates` so the attendee gets Google's cancellation notice, and it leaves a cancelled tombstone under
     * the same id (so a retry of the booking cannot silently re-create it). An event that is already gone (404 or 410)
     * counts as cancelled, which makes the call idempotent.
     */
    async cancelEvent(conn: CalendarConnectionRef, calendarId: string, eventId: string, opts: { sendUpdates: "all" | "none" }): Promise<void> {
        try {
            await this.call(conn, {
                op: "events.delete",
                method: "DELETE",
                path: `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(toGoogleEventId(eventId))}`,
                query: { sendUpdates: opts.sendUpdates },
            });
        } catch (err) {
            if (err instanceof ProviderError && err.code === "not_found") return;
            throw err;
        }
    }

    async getEvent(conn: CalendarConnectionRef, calendarId: string, eventId: string): Promise<ProviderEvent | null> {
        try {
            const raw = await this.call(conn, { op: "events.get", method: "GET", path: `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(toGoogleEventId(eventId))}` });
            return mapGoogleEvent(raw);
        } catch (err) {
            if (err instanceof ProviderError && err.code === "not_found") return null;
            throw err;
        }
    }
}

/** Registers the Google provider when the connector is enabled and configured. Returns whether it did. */
export function registerGoogleProviderIfEnabled(register: (p: CalendarProvider) => void, log?: GoogleProviderOptions["log"]): boolean {
    if (calendarUnavailableReason()) return false;
    register(new GoogleCalendarProvider({ log }));
    return true;
}
