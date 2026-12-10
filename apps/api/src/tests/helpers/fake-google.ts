/**
 * An in-process fake of Google, at the HTTP level: a `fetch` that answers like oauth2.googleapis.com and
 * www.googleapis.com/calendar/v3 with Google's real response shapes (token, revoke, calendarList, freeBusy, events.insert,
 * get, patch, delete including conferenceData, the 409 on a duplicate id, 429, 401, `invalid_grant`, and a lost response
 * after a successful write). Never talks to the network.
 *
 *   const google = new FakeGoogle();
 *   google.addAccount("host@example.com");
 *   const restore = google.install();          // replaces globalThis.fetch; or pass `google.fetch` to a provider
 *   const code = google.issueCode("host@example.com", { codeChallenge, redirectUri });   // "the user consented"
 *
 * Failure injection (each applies to the next `times` matching requests):
 *   google.failNext("POST /freeBusy", { status: 429, reason: "rateLimitExceeded" }, 2);
 *   google.loseResponse("POST /calendars/primary/events");      // the write happens, the client sees a network error
 *   google.revokeGrant("host@example.com");                      // the user removed access: refresh gives invalid_grant
 * Behaviour switches: `duplicateInsert` ("409" is Google's commonly documented behaviour; "return-existing" models a plain
 * repeat that succeeds), `deletedGet` ("cancelled" or "gone"), `meetPendingReads`, `calendarListPageSize`.
 *
 * Sync and push (stage K3, additive): events.list with syncToken / pageToken / timeMin / timeMax (incremental changes since the
 * token, tombstones for deleted events, 410 Gone after `invalidateSyncTokens()`), events.watch and channels.stop, and a queue of
 * push notifications (`drainNotifications()`) that tests deliver to the webhook in any order, duplicated or not at all. Host-side
 * edits as if made in the Google Calendar UI: `moveEvent`, `deleteEvent`, `respond`, `seedEvent` (all-day, event type, attendees).
 * Switches: `eventsPageSize`, `tombstoneMinimal`, `restrictEventsToOwned` (the narrow `calendar.events.owned` scope refuses events.list
 * and events.watch on calendars the user does not own), `watchTtlCapSeconds`.
 *
 * `requests` records method, path, query and the parsed body of every call (test-only: assert on shapes, e.g. that at most
 * one attendee was sent, or that no request carried a token other than an issued one).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

export interface FakeRequest {
    method: string;
    host: string;
    /** For www.googleapis.com the path after /calendar/v3, otherwise the path ("/token"). */
    path: string;
    query: Record<string, string>;
    body: any;
    authorization: string | null;
}

export interface FakeCalendar {
    id: string;
    summary: string;
    accessRole: "owner" | "writer" | "reader" | "freeBusyReader";
    timeZone: string;
    primary?: boolean;
}

interface Account {
    email: string;
    calendars: FakeCalendar[];
    refreshTokens: Set<string>;
}

export interface FakeChannel {
    id: string;
    resourceId: string;
    calendarId: string;
    address: string;
    token: string | null;
    expiration: number;
    stopped: boolean;
    messages: number;
}

export interface FakeNotification {
    channelId: string;
    headers: Record<string, string>;
}

interface Rule {
    match: string | ((r: FakeRequest) => boolean);
    times: number;
    kind: "fail" | "lose";
    status?: number;
    reason?: string;
    errorBody?: any;
    headers?: Record<string, string>;
}

const BASE = "https://www.googleapis.com/calendar/v3";
const EVENT_ID_RE = /^[0-9a-v]{5,1024}$/;

export const FAKE_SCOPES_A = [
    "https://www.googleapis.com/auth/calendar.events.owned",
    "https://www.googleapis.com/auth/calendar.events.freebusy",
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
];

export function googleErrorBody(status: number, reason: string, message = "error") {
    return { error: { code: status, message, errors: [{ message, domain: "global", reason }], ...(status === 401 ? { status: "UNAUTHENTICATED" } : {}) } };
}

export class FakeGoogle {
    clientId = "fake-client-id.apps.googleusercontent.com";
    clientSecret = "GOCSPX-fake-client-secret";
    accounts = new Map<string, Account>();
    requests: FakeRequest[] = [];
    duplicateInsert: "409" | "return-existing" = "409";
    deletedGet: "cancelled" | "gone" = "cancelled";
    /** How many GETs of a new event answer "pending" for the Meet request before it succeeds (0 = success on insert). */
    meetPendingReads = 1;
    calendarListPageSize = 0;
    accessTokenLifetimeSeconds = 3599;
    now: () => number = () => Date.now();

    /** 0 = honour maxResults. */
    eventsPageSize = 0;
    /** Deleted events come back as `{ id, status: "cancelled" }` only, as Google often sends them. */
    tombstoneMinimal = true;
    restrictEventsToOwned = true;
    watchTtlCapSeconds = Infinity;
    channels: FakeChannel[] = [];
    private notifications: FakeNotification[] = [];
    private syncEpoch = 1;
    private calVersion = new Map<string, number>();
    private evVersion = new Map<string, Map<string, number>>();
    private lastStamp = 0;

    private codes = new Map<string, { email: string; scopes: string[]; challenge: string | null; redirectUri: string | null }>();
    private accessTokens = new Map<string, { email: string; expiresAt: number }>();
    private events = new Map<string, Map<string, any>>();
    private pendingMeet = new Map<string, number>();
    private manualBusy = new Map<string, { start: string; end: string }[]>();
    private rules: Rule[] = [];
    private counter = 0;

    // ── setup ──

    addAccount(email: string, opts: { calendars?: FakeCalendar[]; timeZone?: string } = {}): Account {
        const tz = opts.timeZone ?? "Europe/Berlin";
        const calendars = opts.calendars ?? [{ id: email, summary: email, accessRole: "owner", timeZone: tz, primary: true }];
        const acc: Account = { email, calendars, refreshTokens: new Set() };
        this.accounts.set(email, acc);
        return acc;
    }

    /** The user finished the consent screen: returns the authorisation code Google would redirect with. */
    issueCode(email: string, opts: { scopes?: string[]; codeChallenge?: string; redirectUri?: string } = {}): string {
        if (!this.accounts.has(email)) throw new Error(`unknown fake account ${email}`);
        const code = `4/0A${randomBytes(24).toString("base64url")}`;
        this.codes.set(code, { email, scopes: opts.scopes ?? FAKE_SCOPES_A, challenge: opts.codeChallenge ?? null, redirectUri: opts.redirectUri ?? null });
        return code;
    }

    /** The user removed the app in their Google account: every refresh token of the account stops working. */
    revokeGrant(email: string): void {
        this.accounts.get(email)?.refreshTokens.clear();
        for (const [t, v] of this.accessTokens) if (v.email === email) this.accessTokens.delete(t);
    }

    /** Access tokens stop being valid (as after an hour) without any grant change. */
    expireAccessTokens(): void {
        this.accessTokens.clear();
    }

    addBusy(calendarId: string, start: string, end: string): void {
        const list = this.manualBusy.get(calendarId) ?? [];
        list.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString() });
        this.manualBusy.set(calendarId, list);
    }

    failNext(match: Rule["match"], response: { status: number; reason?: string; body?: any; headers?: Record<string, string> }, times = 1): void {
        this.rules.push({ match, times, kind: "fail", status: response.status, reason: response.reason, errorBody: response.body, headers: response.headers });
    }

    loseResponse(match: Rule["match"], times = 1): void {
        this.rules.push({ match, times, kind: "lose" });
    }

    clearRules(): void {
        this.rules = [];
    }

    // ── inspection ──

    count(match: string | ((r: FakeRequest) => boolean)): number {
        return this.requests.filter((r) => matches(match, r)).length;
    }

    refreshTokenOf(email: string): string | null {
        return [...(this.accounts.get(email)?.refreshTokens ?? [])].pop() ?? null;
    }

    liveAccessTokens(): string[] {
        return [...this.accessTokens.keys()];
    }

    eventsOf(calendarId: string): any[] {
        return [...(this.events.get(this.calId(calendarId))?.values() ?? [])];
    }

    event(calendarId: string, id: string): any | undefined {
        return this.events.get(this.calId(calendarId))?.get(id);
    }

    /** Puts an event on a calendar as if the host created it in Google (for busy computation). */
    seedEvent(
        calendarId: string,
        e: {
            id?: string; start: string; end: string; summary?: string; transparency?: "opaque" | "transparent";
            /** start and end are dates ("2026-11-03") */
            allDay?: boolean; eventType?: string; attendees?: { email: string; responseStatus?: string; self?: boolean }[]; status?: "confirmed" | "tentative";
        },
    ): any {
        const id = e.id ?? randomBytes(8).toString("hex");
        const when = e.allDay ? { start: { date: e.start }, end: { date: e.end } } : { start: { dateTime: e.start }, end: { dateTime: e.end } };
        const ev = this.resource(id, { summary: e.summary ?? "Busy", ...when, transparency: e.transparency }, null);
        if (e.eventType) ev.eventType = e.eventType;
        if (e.status) ev.status = e.status;
        if (e.attendees) ev.attendees = e.attendees.map((a) => ({ email: a.email, responseStatus: a.responseStatus ?? "needsAction", ...(a.self ? { self: true } : {}) }));
        this.bucket(calendarId).set(id, ev);
        this.touch(calendarId, ev);
        return ev;
    }

    /** The host moves an event in the Google Calendar UI. */
    moveEvent(calendarId: string, id: string, to: { start: string; end: string }): any {
        const { cal, ev } = this.locate(calendarId, id);
        if (!ev) throw new Error(`no event ${id} on ${calendarId}`);
        ev.start = { dateTime: to.start };
        ev.end = { dateTime: to.end };
        ev.sequence += 1;
        this.touch(cal, ev);
        return ev;
    }

    /** The host deletes an event in the Google Calendar UI. */
    deleteEvent(calendarId: string, id: string): void {
        const { cal, ev } = this.locate(calendarId, id);
        if (!ev) throw new Error(`no event ${id} on ${calendarId}`);
        ev.status = "cancelled";
        this.touch(cal, ev);
    }

    /** An attendee answers the invitation (accepted, declined, tentative, needsAction). */
    respond(calendarId: string, id: string, email: string, responseStatus: string): any {
        const { cal, ev } = this.locate(calendarId, id);
        if (!ev) throw new Error(`no event ${id} on ${calendarId}`);
        const a = (ev.attendees ?? []).find((x: any) => x.email.toLowerCase() === email.toLowerCase());
        if (!a) throw new Error(`${email} is not an attendee of ${id}`);
        a.responseStatus = responseStatus;
        this.touch(cal, ev);
        return ev;
    }

    // ── sync and push helpers ──

    /** Every sync token handed out so far stops working: the next incremental sync answers 410 Gone. */
    invalidateSyncTokens(): void {
        this.syncEpoch++;
    }

    liveChannels(calendarId?: string): FakeChannel[] {
        const t = this.now();
        return this.channels.filter((c) => !c.stopped && c.expiration > t && (calendarId === undefined || c.calendarId === this.calId(calendarId)));
    }

    channel(id: string): FakeChannel | undefined {
        return this.channels.find((c) => c.id === id);
    }

    /** The channel passes its expiration time without being renewed (Google then sends nothing more). */
    expireChannel(channelId: string): void {
        const c = this.channel(channelId);
        if (c) c.expiration = this.now() - 1;
    }

    /** Notifications queued since the last call, in the order Google would have sent them. */
    drainNotifications(): FakeNotification[] {
        const out = this.notifications;
        this.notifications = [];
        return out;
    }

    /** Headers of a notification for a channel (what Google sends: no body). `number` defaults to the next message number. */
    notificationHeaders(channelId: string, opts: { state?: "sync" | "exists" | "not_exists"; number?: number } = {}): Record<string, string> {
        const c = this.channel(channelId);
        if (!c) throw new Error(`unknown fake channel ${channelId}`);
        const state = opts.state ?? "exists";
        const number = opts.number ?? ++c.messages;
        if (opts.number === undefined) c.messages = Math.max(c.messages, number);
        return {
            "x-goog-channel-id": c.id,
            "x-goog-resource-id": c.resourceId,
            "x-goog-resource-state": state,
            "x-goog-message-number": String(number),
            "x-goog-channel-expiration": new Date(c.expiration).toUTCString(),
            "x-goog-resource-uri": `${BASE}/calendars/${encodeURIComponent(c.calendarId)}/events?alt=json`,
            ...(c.token ? { "x-goog-channel-token": c.token } : {}),
        };
    }

    private stamp(): string {
        this.lastStamp = Math.max(this.now(), this.lastStamp + 1);
        return new Date(this.lastStamp).toISOString();
    }

    /** Records that an event changed: new etag and `updated`, a version for incremental sync, and a push notification per live channel. */
    private touch(calendarId: string, ev: any): void {
        const cal = this.calId(calendarId);
        const v = (this.calVersion.get(cal) ?? 0) + 1;
        this.calVersion.set(cal, v);
        let m = this.evVersion.get(cal);
        if (!m) this.evVersion.set(cal, (m = new Map()));
        m.set(ev.id, v);
        ev.etag = `"${3000000000000000 + ++this.counter}"`;
        ev.updated = this.stamp();
        for (const c of this.liveChannels(cal)) {
            this.notifications.push({ channelId: c.id, headers: this.notificationHeaders(c.id, { state: "exists" }) });
        }
    }

    private locate(calendarParam: string, id: string): { cal: string; ev: any | undefined } {
        for (const [cal, bucket] of this.events) {
            if (cal === calendarParam || (calendarParam === "primary" && bucket.has(id))) {
                const ev = bucket.get(id);
                if (ev) return { cal, ev };
            }
        }
        return { cal: calendarParam, ev: undefined };
    }

    // ── fetch ──

    fetch = async (input: any, init: any = {}): Promise<Response> => {
        const url = new URL(typeof input === "string" ? input : input.url);
        const method = String(init.method ?? "GET").toUpperCase();
        const headers = new Headers(init.headers ?? {});
        const rawBody = typeof init.body === "string" ? init.body : null;
        let body: any = null;
        if (rawBody) {
            const type = headers.get("content-type") ?? "";
            body = type.includes("application/json") ? JSON.parse(rawBody) : Object.fromEntries(new URLSearchParams(rawBody));
        }
        const path = url.host === "www.googleapis.com" && url.pathname.startsWith("/calendar/v3") ? url.pathname.slice("/calendar/v3".length) : url.pathname;
        const req: FakeRequest = { method, host: url.host, path, query: Object.fromEntries(url.searchParams), body, authorization: headers.get("authorization") };
        this.requests.push(req);

        const rule = this.rules.find((r) => r.times > 0 && matches(r.match, req));
        if (rule) {
            rule.times--;
            if (rule.kind === "fail") {
                const status = rule.status ?? 500;
                const b = rule.errorBody ?? googleErrorBody(status, rule.reason ?? "backendError");
                return json(status, b, rule.headers);
            }
            await this.route(req); // the write is applied...
            throw new TypeError("fetch failed"); // ...but the client never hears about it
        }
        return this.route(req);
    };

    /** Replaces globalThis.fetch; returns a function that restores it. */
    install(): () => void {
        const original = globalThis.fetch;
        globalThis.fetch = this.fetch as any;
        return () => {
            globalThis.fetch = original;
        };
    }

    // ── routing ──

    private async route(req: FakeRequest): Promise<Response> {
        if (req.host === "oauth2.googleapis.com") {
            if (req.method === "POST" && req.path === "/token") return this.token(req);
            if (req.method === "POST" && req.path === "/revoke") return this.revoke(req);
            return json(404, { error: "not_found" });
        }
        if (req.host !== "www.googleapis.com") return json(404, googleErrorBody(404, "notFound"));
        const email = this.authorize(req);
        if (!email) return json(401, googleErrorBody(401, "authError", "Invalid Credentials"));
        const p = req.path;
        let m: RegExpMatchArray | null;
        if (req.method === "GET" && p === "/users/me/calendarList") return this.calendarList(req, email);
        if (req.method === "POST" && p === "/freeBusy") return this.freeBusy(req);
        if ((m = p.match(/^\/calendars\/([^/]+)\/events$/)) && req.method === "POST") return this.insert(req, decodeURIComponent(m[1]), email);
        if ((m = p.match(/^\/calendars\/([^/]+)\/events$/)) && req.method === "GET") return this.list(req, this.resolveCalendar(decodeURIComponent(m[1]), email), email);
        if ((m = p.match(/^\/calendars\/([^/]+)\/events\/watch$/)) && req.method === "POST") return this.watch(req, this.resolveCalendar(decodeURIComponent(m[1]), email), email);
        if (req.method === "POST" && p === "/channels/stop") return this.stopChannel(req);
        if ((m = p.match(/^\/calendars\/([^/]+)\/events\/([^/]+)$/))) {
            const cal = decodeURIComponent(m[1]);
            const id = decodeURIComponent(m[2]);
            if (req.method === "GET") return this.get(cal, id);
            if (req.method === "PATCH") return this.patch(req, cal, id);
            if (req.method === "DELETE") return this.remove(cal, id);
        }
        return json(404, googleErrorBody(404, "notFound", "Not Found"));
    }

    private authorize(req: FakeRequest): string | null {
        const token = req.authorization?.replace(/^Bearer\s+/i, "") ?? "";
        const t = this.accessTokens.get(token);
        if (!t || t.expiresAt <= this.now()) return null;
        return t.email;
    }

    /** "primary" in test helpers means the first account's primary calendar. */
    private calId(id: string): string {
        return id === "primary" ? [...this.accounts.keys()][0] ?? id : id;
    }

    private resolveCalendar(id: string, email?: string): string {
        if (id === "primary" && email) return email;
        return id;
    }

    private bucket(calendarId: string): Map<string, any> {
        let b = this.events.get(calendarId);
        if (!b) {
            b = new Map();
            this.events.set(calendarId, b);
        }
        return b;
    }

    // ── oauth ──

    private token(req: FakeRequest): Response {
        const b = req.body ?? {};
        if (b.client_id !== this.clientId || b.client_secret !== this.clientSecret) return json(401, { error: "invalid_client", error_description: "Unauthorized" });
        if (b.grant_type === "authorization_code") {
            const entry = this.codes.get(b.code);
            if (!entry) return json(400, { error: "invalid_grant", error_description: "Malformed auth code." });
            this.codes.delete(b.code); // single use
            if (entry.redirectUri && b.redirect_uri !== entry.redirectUri) return json(400, { error: "redirect_uri_mismatch", error_description: "Bad Request" });
            if (entry.challenge) {
                if (!b.code_verifier) return json(400, { error: "invalid_grant", error_description: "Missing code verifier." });
                const expected = createHash("sha256").update(b.code_verifier).digest("base64url");
                if (expected !== entry.challenge) return json(400, { error: "invalid_grant", error_description: "Invalid code verifier." });
            }
            const refresh = `1//0g${randomBytes(30).toString("base64url")}`;
            this.accounts.get(entry.email)!.refreshTokens.add(refresh);
            return json(200, { ...this.issueAccess(entry.email, entry.scopes), refresh_token: refresh });
        }
        if (b.grant_type === "refresh_token") {
            const acc = [...this.accounts.values()].find((a) => a.refreshTokens.has(b.refresh_token));
            if (!acc) return json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
            return json(200, this.issueAccess(acc.email, FAKE_SCOPES_A));
        }
        return json(400, { error: "unsupported_grant_type", error_description: "Invalid grant_type" });
    }

    private issueAccess(email: string, scopes: string[]) {
        const access = `ya29.fake-${++this.counter}-${randomBytes(12).toString("base64url")}`;
        this.accessTokens.set(access, { email, expiresAt: this.now() + this.accessTokenLifetimeSeconds * 1000 });
        return { access_token: access, expires_in: this.accessTokenLifetimeSeconds, scope: scopes.join(" "), token_type: "Bearer" };
    }

    private revoke(req: FakeRequest): Response {
        const token = req.body?.token;
        for (const acc of this.accounts.values()) {
            if (acc.refreshTokens.has(token)) {
                this.revokeGrant(acc.email);
                return json(200, {});
            }
        }
        const t = this.accessTokens.get(token);
        if (t) {
            this.revokeGrant(t.email);
            return json(200, {});
        }
        return json(400, { error: "invalid_token", error_description: "Token expired or revoked" });
    }

    // ── calendar ──

    private calendarList(req: FakeRequest, email: string): Response {
        const all = this.accounts.get(email)!.calendars;
        const size = this.calendarListPageSize > 0 ? this.calendarListPageSize : all.length || 1;
        const start = req.query.pageToken ? Number(req.query.pageToken) : 0;
        const page = all.slice(start, start + size);
        const next = start + size < all.length ? String(start + size) : undefined;
        return json(200, {
            kind: "calendar#calendarList",
            etag: `"${this.counter}"`,
            ...(next ? { nextPageToken: next } : {}),
            nextSyncToken: next ? undefined : "fake-sync-token",
            items: page.map((c) => ({
                kind: "calendar#calendarListEntry",
                etag: `"${randomUUID().slice(0, 8)}"`,
                id: c.id,
                summary: c.summary,
                timeZone: c.timeZone,
                accessRole: c.accessRole,
                selected: true,
                colorId: "14",
                backgroundColor: "#9fe1e7",
                foregroundColor: "#000000",
                defaultReminders: [],
                conferenceProperties: { allowedConferenceSolutionTypes: ["hangoutsMeet"] },
                ...(c.primary ? { primary: true } : {}),
            })),
        });
    }

    private freeBusy(req: FakeRequest): Response {
        const { timeMin, timeMax, items } = req.body ?? {};
        if (!timeMin || !timeMax || !Array.isArray(items)) return json(400, googleErrorBody(400, "required", "Missing time range"));
        const min = new Date(timeMin).getTime();
        const max = new Date(timeMax).getTime();
        const known = new Set([...this.accounts.values()].flatMap((a) => a.calendars.map((c) => c.id)));
        const calendars: Record<string, any> = {};
        items.forEach((it: { id: string }, i: number) => {
            if (i >= 50) {
                calendars[it.id] = { errors: [{ domain: "global", reason: "tooManyCalendarsRequested" }], busy: [] };
                return;
            }
            if (!known.has(it.id)) {
                calendars[it.id] = { errors: [{ domain: "global", reason: "notFound" }], busy: [] };
                return;
            }
            const busy: { start: string; end: string }[] = [...(this.manualBusy.get(it.id) ?? [])];
            for (const ev of this.eventsOf(it.id)) {
                if (ev.status === "cancelled" || ev.transparency === "transparent") continue;
                busy.push({ start: new Date(ev.start.dateTime).toISOString(), end: new Date(ev.end.dateTime).toISOString() });
            }
            calendars[it.id] = { busy: busy.filter((b) => new Date(b.end).getTime() > min && new Date(b.start).getTime() < max).sort((a, b) => a.start.localeCompare(b.start)) };
        });
        return json(200, { kind: "calendar#freeBusy", timeMin: new Date(min).toISOString(), timeMax: new Date(max).toISOString(), calendars });
    }

    // ── events.list, events.watch, channels.stop (stage K3) ──

    private canReadEvents(calendarId: string, email: string): "ok" | "missing" | "forbidden" {
        const cal = this.accounts.get(email)?.calendars.find((c) => c.id === calendarId);
        if (!cal) return "missing";
        if (this.restrictEventsToOwned && cal.accessRole !== "owner" && cal.accessRole !== "writer") return "forbidden";
        return "ok";
    }

    private list(req: FakeRequest, calendarId: string, email: string): Response {
        const access = this.canReadEvents(calendarId, email);
        if (access === "missing") return json(404, googleErrorBody(404, "notFound", "Not Found"));
        if (access === "forbidden") return json(403, googleErrorBody(403, "forbidden", "Forbidden"));
        const bucket = this.events.get(calendarId) ?? new Map<string, any>();
        const versions = this.evVersion.get(calendarId) ?? new Map<string, number>();
        const current = this.calVersion.get(calendarId) ?? 0;
        const q = req.query;

        let since: number | null = null;
        let snapshot = current;
        if (q.syncToken) {
            const m = /^sync-(\d+)-(\d+)$/.exec(q.syncToken);
            if (!m || Number(m[1]) !== this.syncEpoch || Number(m[2]) > current) return json(410, googleErrorBody(410, "fullSyncRequired", "Sync token is no longer valid, a full sync is required."));
            since = Number(m[2]);
        }
        let offset = 0;
        if (q.pageToken) {
            const m = /^page-(\d+)-(\d+)$/.exec(q.pageToken);
            if (!m) return json(400, googleErrorBody(400, "invalid", "Invalid page token"));
            offset = Number(m[1]);
            snapshot = Number(m[2]);
        }
        const showDeleted = q.showDeleted === "true";
        const min = q.timeMin ? Date.parse(q.timeMin) : null;
        const max = q.timeMax ? Date.parse(q.timeMax) : null;
        let all = [...bucket.values()].sort((a, b) => a.id.localeCompare(b.id));
        if (since !== null) all = all.filter((e) => (versions.get(e.id) ?? 0) > since!);
        else {
            all = all.filter((e) => showDeleted || e.status !== "cancelled");
            all = all.filter((e) => {
                if (min === null && max === null) return true;
                const s = Date.parse(e.start?.dateTime ?? `${e.start?.date}T00:00:00Z`);
                const en = Date.parse(e.end?.dateTime ?? `${e.end?.date}T00:00:00Z`);
                return (max === null || s < max) && (min === null || en > min);
            });
        }
        const size = this.eventsPageSize > 0 ? this.eventsPageSize : Math.min(Number(q.maxResults) || 250, 2500);
        const page = all.slice(offset, offset + size);
        const more = offset + size < all.length;
        const items = page.map((e) => this.shape(e, q.fields));
        return json(200, {
            kind: "calendar#events",
            etag: `"${current}"`,
            summary: calendarId,
            updated: new Date(this.now()).toISOString(),
            timeZone: this.accounts.get(email)?.calendars.find((c) => c.id === calendarId)?.timeZone ?? "UTC",
            accessRole: "owner",
            ...(more ? { nextPageToken: `page-${offset + size}-${snapshot}` } : { nextSyncToken: `sync-${this.syncEpoch}-${snapshot}` }),
            items,
        });
    }

    /** Applies `fields` (items(...) only) and the minimal tombstone form. */
    private shape(e: any, fields?: string): any {
        let out: any = e;
        if (e.status === "cancelled" && this.tombstoneMinimal) out = { kind: "calendar#event", etag: e.etag, id: e.id, status: "cancelled", updated: e.updated };
        const m = fields ? /items\((.*)\)/.exec(fields) : null;
        if (!m) return out;
        const wanted = new Set<string>();
        const nested = new Map<string, Set<string>>();
        let depth = 0, token = "", parent = "";
        const flush = () => { if (token) { if (parent) { (nested.get(parent) ?? nested.set(parent, new Set()).get(parent)!).add(token); } else wanted.add(token); } token = ""; };
        for (const ch of m[1]) {
            if (ch === "(") { parent = token; wanted.add(token); token = ""; depth++; }
            else if (ch === ")") { flush(); parent = ""; depth--; }
            else if (ch === ",") flush();
            else token += ch;
        }
        flush();
        const picked: any = {};
        for (const k of wanted) {
            if (out[k] === undefined) continue;
            const sub = nested.get(k);
            picked[k] = sub && Array.isArray(out[k]) ? out[k].map((x: any) => Object.fromEntries([...sub].filter((f) => x[f] !== undefined).map((f) => [f, x[f]]))) : out[k];
        }
        return picked;
    }

    private watch(req: FakeRequest, calendarId: string, email: string): Response {
        const access = this.canReadEvents(calendarId, email);
        if (access === "missing") return json(404, googleErrorBody(404, "notFound", "Not Found"));
        if (access === "forbidden") return json(403, googleErrorBody(403, "forbidden", "Forbidden"));
        const b = req.body ?? {};
        if (b.type !== "web_hook") return json(400, googleErrorBody(400, "invalid", "Invalid channel type"));
        if (typeof b.address !== "string" || !/^https:\/\//i.test(b.address)) return json(400, googleErrorBody(400, "invalid", "WebHook callback channel must be HTTPS."));
        if (typeof b.id !== "string" || b.id.length === 0 || b.id.length > 64) return json(400, googleErrorBody(400, "invalid", "Invalid channel id"));
        if (b.token !== undefined && String(b.token).length > 256) return json(400, googleErrorBody(400, "invalid", "Token too long"));
        if (this.channels.some((c) => c.id === b.id)) return json(400, googleErrorBody(400, "channelIdNotUnique", "Channel id not unique"));
        const ttl = Math.min(Number(b.params?.ttl) || 604800, this.watchTtlCapSeconds);
        const ch: FakeChannel = {
            id: b.id, resourceId: `rid-${++this.counter}-${randomBytes(6).toString("base64url")}`, calendarId, address: b.address,
            token: typeof b.token === "string" ? b.token : null, expiration: this.now() + ttl * 1000, stopped: false, messages: 0,
        };
        this.channels.push(ch);
        // Google sends a `sync` message right after creation (message number 1).
        ch.messages = 1;
        this.notifications.push({ channelId: ch.id, headers: this.notificationHeaders(ch.id, { state: "sync", number: 1 }) });
        return json(200, {
            kind: "api#channel", id: ch.id, resourceId: ch.resourceId,
            resourceUri: `${BASE}/calendars/${encodeURIComponent(calendarId)}/events?alt=json`,
            ...(ch.token ? { token: ch.token } : {}), expiration: String(ch.expiration),
        });
    }

    private stopChannel(req: FakeRequest): Response {
        const c = this.channels.find((x) => x.id === req.body?.id && x.resourceId === req.body?.resourceId);
        if (!c) return json(404, googleErrorBody(404, "notFound", "Channel not found"));
        c.stopped = true;
        return new Response(null, { status: 204 });
    }

    private resource(id: string, b: any, conf: { requestId: string; solutionKey: any } | null, calendarEmail = "host@example.com"): any {
        const n = ++this.counter;
        const ev: any = {
            kind: "calendar#event",
            etag: `"${3000000000000000 + n}"`,
            id,
            status: "confirmed",
            htmlLink: `https://www.google.com/calendar/event?eid=${Buffer.from(`${id} ${calendarEmail}`).toString("base64url")}`,
            created: new Date(this.now()).toISOString(),
            updated: new Date(this.now()).toISOString(),
            summary: b.summary,
            ...(b.description ? { description: b.description } : {}),
            ...(b.location ? { location: b.location } : {}),
            creator: { email: calendarEmail, self: true },
            organizer: { email: calendarEmail, self: true },
            start: b.start,
            end: b.end,
            iCalUID: `${id}@google.com`,
            sequence: 0,
            ...(b.attendees ? { attendees: b.attendees.map((a: any) => ({ email: a.email, responseStatus: "needsAction" })) } : {}),
            reminders: b.reminders ?? { useDefault: true },
            ...(b.guestsCanInviteOthers !== undefined ? { guestsCanInviteOthers: b.guestsCanInviteOthers } : {}),
            ...(b.guestsCanModify !== undefined ? { guestsCanModify: b.guestsCanModify } : {}),
            ...(b.transparency ? { transparency: b.transparency } : {}),
            eventType: "default",
        };
        if (conf) {
            ev.conferenceData = { createRequest: { requestId: conf.requestId, conferenceSolutionKey: conf.solutionKey, status: { statusCode: "pending" } } };
            if (this.meetPendingReads <= 0) this.completeMeet(ev);
            else this.pendingMeet.set(id, this.meetPendingReads);
        }
        return ev;
    }

    private completeMeet(ev: any): void {
        const code = `${randomBytes(2).toString("hex").slice(0, 3)}-${randomBytes(3).toString("hex").slice(0, 4)}-${randomBytes(2).toString("hex").slice(0, 3)}`;
        ev.hangoutLink = `https://meet.google.com/${code}`;
        ev.conferenceData = {
            createRequest: { requestId: ev.conferenceData.createRequest.requestId, conferenceSolutionKey: { type: "hangoutsMeet" }, status: { statusCode: "success" } },
            entryPoints: [{ entryPointType: "video", uri: ev.hangoutLink, label: `meet.google.com/${code}` }],
            conferenceSolution: { key: { type: "hangoutsMeet" }, name: "Google Meet", iconUri: "https://fonts.gstatic.com/s/i/productlogos/meet_2020q4/v6/web-512dp/logo_meet_2020q4_color_2x_web_512dp.png" },
            conferenceId: code,
        };
    }

    private insert(req: FakeRequest, calendarParam: string, email: string): Response {
        const cal = this.resolveCalendar(calendarParam, email);
        const b = req.body ?? {};
        if (!b.start || !b.end) return json(400, googleErrorBody(400, "required", "Missing end time."));
        const id: string = b.id ?? randomBytes(10).toString("hex");
        if (!EVENT_ID_RE.test(id)) return json(400, googleErrorBody(400, "invalid", "Invalid resource id value."));
        const bucket = this.bucket(cal);
        const existing = bucket.get(id);
        if (existing) {
            if (this.duplicateInsert === "return-existing") return json(200, existing);
            return json(409, googleErrorBody(409, "duplicate", "The requested identifier already exists."));
        }
        const wantsMeet = req.query.conferenceDataVersion === "1" && b.conferenceData?.createRequest;
        const ev = this.resource(id, b, wantsMeet ? { requestId: b.conferenceData.createRequest.requestId, solutionKey: b.conferenceData.createRequest.conferenceSolutionKey } : null, cal);
        bucket.set(id, ev);
        this.touch(cal, ev);
        return json(200, ev);
    }

    private get(calendarParam: string, id: string): Response {
        const ev = this.eventIn(calendarParam, id);
        if (!ev) return json(404, googleErrorBody(404, "notFound", "Not Found"));
        if (ev.status === "cancelled" && this.deletedGet === "gone") return json(410, googleErrorBody(410, "deleted", "Resource has been deleted"));
        const left = this.pendingMeet.get(id);
        if (left !== undefined) {
            if (left <= 1) {
                this.pendingMeet.delete(id);
                this.completeMeet(ev);
            } else this.pendingMeet.set(id, left - 1);
        }
        return json(200, ev);
    }

    private eventIn(calendarParam: string, id: string): any | undefined {
        for (const [cal, bucket] of this.events) {
            if (cal === calendarParam || (calendarParam === "primary" && bucket.has(id))) {
                const e = bucket.get(id);
                if (e) return e;
            }
        }
        return undefined;
    }

    private patch(req: FakeRequest, calendarParam: string, id: string): Response {
        const ev = this.eventIn(calendarParam, id);
        if (!ev) return json(404, googleErrorBody(404, "notFound", "Not Found"));
        if (ev.status === "cancelled") return json(410, googleErrorBody(410, "deleted", "Resource has been deleted"));
        const b = req.body ?? {};
        for (const k of ["summary", "description", "location", "start", "end"]) if (b[k] !== undefined) ev[k] = b[k];
        ev.sequence += 1;
        this.touch(this.locate(calendarParam, id).cal, ev);
        return json(200, ev);
    }

    private remove(calendarParam: string, id: string): Response {
        const ev = this.eventIn(calendarParam, id);
        if (!ev) return json(404, googleErrorBody(404, "notFound", "Not Found"));
        if (ev.status === "cancelled") return json(410, googleErrorBody(410, "deleted", "Resource has been deleted"));
        ev.status = "cancelled";
        this.touch(this.locate(calendarParam, id).cal, ev);
        return new Response(null, { status: 204 });
    }
}

function matches(m: string | ((r: FakeRequest) => boolean), r: FakeRequest): boolean {
    if (typeof m === "function") return m(r);
    const [method, ...rest] = m.split(" ");
    const pattern = rest.join(" ");
    if (method !== r.method && method !== "*") return false;
    const target = r.host === "oauth2.googleapis.com" ? `oauth2${r.path}` : r.path;
    return target === pattern || target.startsWith(pattern);
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=UTF-8", ...headers } });
}
