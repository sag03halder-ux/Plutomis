/**
 * The Google provider against the fake Google: token refresh (single flight, margin, invalid_grant, 401), backoff on 429
 * and 5xx, free/busy batching, event creation (Meet, one attendee, deterministic ids, idempotency both when Google answers
 * 409 and when a repeat simply succeeds, a lost response after success), update, cancel, get, error mapping, and that no
 * token ever reaches a log line.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { FakeGoogle } from "./helpers/fake-google.js";
import { MemoryCalendarStore } from "./helpers/memory-calendar-store.js";
import { GoogleCalendarProvider, TokenBucket, mapGoogleError, toGoogleEventId } from "../services/calendar/providers/google.js";
import { exchangeAuthorizationCode, newPkcePair } from "../services/calendar/providers/google-oauth.js";
import { SCOPES_OPTION_A } from "../services/calendar/config.js";
import type { CalendarConfig } from "../services/calendar/config.js";
import { ProviderError } from "../services/calendar/provider.js";
import type { CalendarConnectionRef, CreateEventInput } from "../services/calendar/provider.js";

const WS = "ws-1";
const EMAIL = "host@example.com";

interface Harness {
    google: FakeGoogle;
    store: MemoryCalendarStore;
    provider: GoogleCalendarProvider;
    conn: CalendarConnectionRef;
    sleeps: number[];
    logs: any[];
    clock: { t: number };
    tokenRequests: () => number;
}

async function harness(opts: { bucket?: { capacity: number; refillPerSec: number; maxWaitMs: number } } = {}): Promise<Harness> {
    const google = new FakeGoogle();
    google.addAccount(EMAIL);
    const clock = { t: Date.parse("2026-11-02T10:00:00Z") };
    google.now = () => clock.t;
    const store = new MemoryCalendarStore();
    store.now = () => clock.t;
    const sleeps: number[] = [];
    const logs: any[] = [];
    const cfg: CalendarConfig = {
        enabled: true, clientId: google.clientId, clientSecret: google.clientSecret, redirectUri: "https://api.test/api/v1/calendar/google/callback",
        scopes: SCOPES_OPTION_A, appUrl: "https://app.test", allowedReturnOrigins: ["https://app.test"],
    };
    const provider = new GoogleCalendarProvider({
        store, fetchImpl: google.fetch as any, config: () => cfg, now: () => clock.t, random: () => 0, bucket: opts.bucket ?? { capacity: 1000, refillPerSec: 1000, maxWaitMs: 1000 },
        sleep: async (ms) => { sleeps.push(ms); clock.t += ms; },
        log: { warn: (o, m) => logs.push({ o, m }), info: (o, m) => logs.push({ o, m }) },
    });
    // connect the way the callback does: code exchange with PKCE, then store the tokens
    const pkce = newPkcePair();
    const code = google.issueCode(EMAIL, { codeChallenge: pkce.challenge, redirectUri: cfg.redirectUri });
    const tokens = await exchangeAuthorizationCode(google.fetch as any, cfg, { code, codeVerifier: pkce.verifier });
    const rec = await store.upsertConnection({
        workspaceId: WS, userId: "u1", provider: "google", accountEmail: EMAIL, scopes: tokens.scopes,
        refreshToken: tokens.refreshToken!, accessToken: tokens.accessToken, accessTokenExpiresAt: new Date(clock.t + tokens.expiresInSeconds * 1000),
    });
    await store.replaceCalendars(WS, rec.id, [{ id: EMAIL, summary: EMAIL, primary: true, timeZone: "Europe/Berlin", accessRole: "owner" }]);
    google.requests.length = 0;
    return {
        google, store, provider, sleeps, logs, clock,
        conn: { id: rec.id, workspaceId: WS, userId: "u1", provider: "google", accountEmail: EMAIL },
        tokenRequests: () => google.count("POST oauth2/token"),
    };
}

const eventInput = (over: Partial<CreateEventInput> = {}): CreateEventInput => ({
    calendarId: "primary", eventId: randomUUID().replace(/-/g, ""), summary: "Intro call", startsAt: "2026-11-03T14:00:00.000Z", endsAt: "2026-11-03T14:30:00.000Z",
    timeZone: "Europe/Berlin", attendeeEmail: null, addMeet: true, sendUpdates: "none", requestId: randomUUID(), ...over,
});

const expireCachedToken = (h: Harness) => h.store.saveAccessToken(WS, h.conn.id, { accessToken: [...h.google.liveAccessTokens()].pop()!, expiresAt: new Date(h.clock.t - 1000) });
const codeOf = async (p: Promise<unknown>) => { try { await p; return "no error"; } catch (e: any) { return e instanceof ProviderError ? e.code : `other:${e?.message}`; } };

describe("event ids", () => {
    it("keeps a UUID without dashes, lowercases hex, and hashes anything outside base32hex", () => {
        const uuid = "3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b";
        expect(toGoogleEventId(uuid)).toBe("3f2b8c1e9a4d4e6f8b7a1c2d3e4f5a6b");
        expect(toGoogleEventId("ABCDEF12345")).toBe("abcdef12345");
        const hashed = toGoogleEventId("booking_w!z");
        expect(hashed).toMatch(/^[0-9a-v]{5,1024}$/);
        expect(toGoogleEventId("booking_w!z")).toBe(hashed);
        expect(toGoogleEventId("ab")).toMatch(/^[0-9a-v]{52}$/); // too short
    });
});

describe("token refresh", () => {
    let h: Harness;
    beforeEach(async () => { h = await harness(); });

    it("uses the cached access token without calling Google's token endpoint", async () => {
        await h.provider.listCalendars(h.conn);
        await h.provider.listCalendars(h.conn);
        expect(h.tokenRequests()).toBe(0);
    });

    it("refreshes 60 seconds before the token expires, not later", async () => {
        const cur = [...h.google.liveAccessTokens()].pop()!;
        await h.store.saveAccessToken(WS, h.conn.id, { accessToken: cur, expiresAt: new Date(h.clock.t + 90_000) });
        await h.provider.listCalendars(h.conn);
        expect(h.tokenRequests()).toBe(0);
        h.clock.t += 40_000; // 50 seconds left: inside the margin
        await h.provider.listCalendars(h.conn);
        expect(h.tokenRequests()).toBe(1);
    });

    it("single flight: 20 parallel calls with an expired token cause exactly one refresh", async () => {
        await expireCachedToken(h);
        const results = await Promise.all(Array.from({ length: 20 }, () => h.provider.listCalendars(h.conn)));
        expect(results.every((r) => r.length === 1)).toBe(true);
        expect(h.tokenRequests()).toBe(1);
        // and a second wave right after reuses the new token
        await Promise.all(Array.from({ length: 20 }, () => h.provider.freeBusy(h.conn, { calendarIds: [EMAIL], timeMin: "2026-11-03T00:00:00Z", timeMax: "2026-11-04T00:00:00Z" })));
        expect(h.tokenRequests()).toBe(1);
    });

    it("single flight also holds when callers arrive while the refresh is in flight", async () => {
        await expireCachedToken(h);
        const first = h.provider.listCalendars(h.conn);
        const rest = Array.from({ length: 5 }, () => h.provider.listCalendars(h.conn));
        await Promise.all([first, ...rest]);
        expect(h.tokenRequests()).toBe(1);
    });

    it("a 401 on an API call refreshes once and retries", async () => {
        h.google.expireAccessTokens(); // Google dropped the token although our cache still believes in it
        const cals = await h.provider.listCalendars(h.conn);
        expect(cals[0].id).toBe(EMAIL);
        expect(h.tokenRequests()).toBe(1);
        expect(h.google.count("GET /users/me/calendarList")).toBe(2);
    });

    it("invalid_grant marks the connection revoked, wipes its tokens, raises auth_revoked and stops calling Google", async () => {
        h.google.revokeGrant(EMAIL);
        await expireCachedToken(h);
        expect(await codeOf(h.provider.listCalendars(h.conn))).toBe("auth_revoked");
        const row = h.store.rows.get(h.conn.id)!;
        expect(row.status).toBe("revoked");
        expect(row.lastError).toBe("auth_revoked");
        expect(row.refreshToken).toBeNull();
        expect(row.accessToken).toBeNull();
        const before = h.google.requests.length;
        expect(await codeOf(h.provider.freeBusy(h.conn, { calendarIds: [EMAIL], timeMin: "2026-11-03T00:00:00Z", timeMax: "2026-11-04T00:00:00Z" }))).toBe("auth_revoked");
        expect(h.google.requests.length).toBe(before);
    });

    it("invalid_grant is not retried and is not reported as transient", async () => {
        h.google.revokeGrant(EMAIL);
        await expireCachedToken(h);
        try { await h.provider.listCalendars(h.conn); } catch (e: any) { expect(e.retryable).toBe(false); }
        expect(h.tokenRequests()).toBe(1);
        expect(h.sleeps).toEqual([]);
    });

    it("a 5xx from the token endpoint is retried with backoff and does not revoke", async () => {
        await expireCachedToken(h);
        h.google.failNext("POST oauth2/token", { status: 503, body: { error: "temporarily_unavailable" } }, 2);
        await h.provider.listCalendars(h.conn);
        expect(h.tokenRequests()).toBe(3);
        expect(h.sleeps.length).toBe(2);
        expect(h.store.rows.get(h.conn.id)!.status).toBe("active");
    });

    it("a bad client id or secret is an invalid error and marks the connection as errored, not revoked", async () => {
        await expireCachedToken(h);
        h.google.clientSecret = "rotated-away";
        expect(await codeOf(h.provider.listCalendars(h.conn))).toBe("invalid");
        expect(h.store.rows.get(h.conn.id)!.status).toBe("error");
    });

    it("a connection that is not active fails with auth_revoked before any request", async () => {
        await h.store.markRevoked(WS, h.conn.id, "user_disconnect");
        expect(await codeOf(h.provider.listCalendars(h.conn))).toBe("auth_revoked");
        expect(h.google.requests.length).toBe(0);
    });

    it("does not resolve another workspace's connection", async () => {
        expect(await codeOf(h.provider.listCalendars({ ...h.conn, workspaceId: "ws-other" }))).toBe("auth_revoked");
        expect(h.google.requests.length).toBe(0);
    });
});

describe("retries, backoff and the token bucket", () => {
    let h: Harness;
    beforeEach(async () => { h = await harness(); });

    it("retries 429 with exponential backoff and honours Retry-After", async () => {
        h.google.failNext("POST /freeBusy", { status: 429, reason: "rateLimitExceeded", headers: { "retry-after": "3" } }, 2);
        const busy = await h.provider.freeBusy(h.conn, { calendarIds: [EMAIL], timeMin: "2026-11-03T00:00:00Z", timeMax: "2026-11-04T00:00:00Z" });
        expect(busy[EMAIL]).toEqual([]);
        expect(h.google.count("POST /freeBusy")).toBe(3);
        expect(h.sleeps).toEqual([3000, 3000]);
    });

    it("backs off exponentially without Retry-After and gives up with a retryable rate_limited after 4 retries", async () => {
        h.google.failNext("POST /freeBusy", { status: 429, reason: "rateLimitExceeded" }, 10);
        let err: any;
        try { await h.provider.freeBusy(h.conn, { calendarIds: [EMAIL], timeMin: "2026-11-03T00:00:00Z", timeMax: "2026-11-04T00:00:00Z" }); } catch (e) { err = e; }
        expect(err).toBeInstanceOf(ProviderError);
        expect(err.code).toBe("rate_limited");
        expect(err.retryable).toBe(true);
        expect(h.google.count("POST /freeBusy")).toBe(5);
        expect(h.sleeps).toEqual([500, 1000, 2000, 4000]);
    });

    it("retries a 403 rate-limit reason but not a permission 403", async () => {
        h.google.failNext("POST /freeBusy", { status: 403, reason: "userRateLimitExceeded" }, 1);
        await h.provider.freeBusy(h.conn, { calendarIds: [EMAIL], timeMin: "2026-11-03T00:00:00Z", timeMax: "2026-11-04T00:00:00Z" });
        expect(h.google.count("POST /freeBusy")).toBe(2);
        h.google.failNext("POST /freeBusy", { status: 403, reason: "insufficientPermissions" }, 5);
        let err: any;
        try { await h.provider.freeBusy(h.conn, { calendarIds: [EMAIL], timeMin: "2026-11-03T00:00:00Z", timeMax: "2026-11-04T00:00:00Z" }); } catch (e) { err = e; }
        expect(err.code).toBe("invalid");
        expect(err.retryable).toBe(false);
        expect(h.google.count("POST /freeBusy")).toBe(3);
    });

    it("retries 5xx and network errors, then reports transient", async () => {
        h.google.failNext("GET /users/me/calendarList", { status: 503, reason: "backendError" }, 1);
        h.google.loseResponse("GET /users/me/calendarList", 1);
        expect((await h.provider.listCalendars(h.conn)).length).toBe(1);
        h.google.failNext("GET /users/me/calendarList", { status: 500 }, 99);
        let err: any;
        try { await h.provider.listCalendars(h.conn); } catch (e) { err = e; }
        expect(err.code).toBe("transient");
        expect(err.retryable).toBe(true);
    });

    it("never retries 400, 404 or 409", async () => {
        for (const [status, code] of [[400, "invalid"], [404, "not_found"], [409, "conflict"]] as const) {
            h.google.clearRules();
            h.google.failNext("GET /users/me/calendarList", { status, reason: "x" }, 5);
            const before = h.google.count("GET /users/me/calendarList");
            expect(await codeOf(h.provider.listCalendars(h.conn))).toBe(code);
            expect(h.google.count("GET /users/me/calendarList") - before).toBe(1);
        }
    });

    it("maps statuses to provider error codes without echoing Google's message", () => {
        expect(mapGoogleError(401, "authError", "x").code).toBe("auth_revoked");
        expect(mapGoogleError(404, "notFound", "x").code).toBe("not_found");
        expect(mapGoogleError(410, "deleted", "x").code).toBe("not_found");
        expect(mapGoogleError(412, "conditionNotMet", "x").code).toBe("conflict");
        expect(mapGoogleError(503, "", "x").code).toBe("transient");
        expect(mapGoogleError(418, "", "x").code).toBe("invalid");
        expect(mapGoogleError(404, "notFound", "events.get").message).toBe("Google Calendar events.get failed (404 notFound)");
    });

    it("the per-connection bucket delays bursts and refuses waits beyond its limit", async () => {
        const hb = await harness({ bucket: { capacity: 2, refillPerSec: 1, maxWaitMs: 1500 } });
        await hb.provider.listCalendars(hb.conn);
        await hb.provider.listCalendars(hb.conn);
        expect(hb.sleeps).toEqual([]);
        await hb.provider.listCalendars(hb.conn); // third call must wait for one token
        expect(hb.sleeps.length).toBe(1);
        expect(hb.sleeps[0]).toBeGreaterThan(0);
        // buckets are per connection: a different connection is not slowed down
        const other = { ...hb.conn, id: "other-connection" };
        expect(await codeOf(hb.provider.listCalendars(other))).toBe("auth_revoked"); // no tokens, but it got past the bucket
    });

    it("TokenBucket throws rate_limited when the needed wait exceeds maxWaitMs", async () => {
        let t = 0;
        const b = new TokenBucket({ capacity: 1, refillPerSec: 0.1, maxWaitMs: 2000 }, () => t, async (ms) => { t += ms; });
        await b.take();
        expect(await codeOf(b.take())).toBe("rate_limited");
    });
});

describe("listCalendars and freeBusy", () => {
    let h: Harness;
    beforeEach(async () => { h = await harness(); });

    it("lists every page and maps the fields", async () => {
        const acc = h.google.accounts.get(EMAIL)!;
        acc.calendars.push({ id: "team@group.calendar.google.com", summary: "Team", accessRole: "reader", timeZone: "UTC" }, { id: "fb@example.com", summary: "FB", accessRole: "freeBusyReader", timeZone: "UTC" });
        h.google.calendarListPageSize = 1;
        const cals = await h.provider.listCalendars(h.conn);
        expect(cals.map((c) => c.id)).toEqual([EMAIL, "team@group.calendar.google.com", "fb@example.com"]);
        expect(cals[0]).toEqual({ id: EMAIL, summary: EMAIL, primary: true, timeZone: "Europe/Berlin", accessRole: "owner" });
        expect(cals[1].primary).toBe(false);
        expect(h.google.count("GET /users/me/calendarList")).toBe(3);
    });

    it("returns busy intervals in UTC and ignores transparent and cancelled events", async () => {
        h.google.seedEvent(EMAIL, { start: "2026-11-03T09:00:00+01:00", end: "2026-11-03T10:00:00+01:00" });
        h.google.seedEvent(EMAIL, { start: "2026-11-03T12:00:00Z", end: "2026-11-03T13:00:00Z", transparency: "transparent" });
        h.google.addBusy(EMAIL, "2026-11-03T15:00:00Z", "2026-11-03T15:30:00Z");
        const busy = await h.provider.freeBusy(h.conn, { calendarIds: [EMAIL], timeMin: "2026-11-03T00:00:00Z", timeMax: "2026-11-04T00:00:00Z" });
        expect(busy[EMAIL]).toEqual([
            { start: "2026-11-03T08:00:00.000Z", end: "2026-11-03T09:00:00.000Z" },
            { start: "2026-11-03T15:00:00.000Z", end: "2026-11-03T15:30:00.000Z" },
        ]);
        const sent = h.google.requests.find((r) => r.path === "/freeBusy")!.body;
        expect(sent.timeZone).toBe("UTC");
    });

    it("batches calendars 50 per request", async () => {
        const acc = h.google.accounts.get(EMAIL)!;
        const ids = Array.from({ length: 120 }, (_, i) => `c${i}@example.com`);
        for (const id of ids) acc.calendars.push({ id, summary: id, accessRole: "reader", timeZone: "UTC" });
        const busy = await h.provider.freeBusy(h.conn, { calendarIds: ids, timeMin: "2026-11-03T00:00:00Z", timeMax: "2026-11-04T00:00:00Z" });
        expect(Object.keys(busy).length).toBe(120);
        expect(h.google.requests.filter((r) => r.path === "/freeBusy").map((r) => r.body.items.length)).toEqual([50, 50, 20]);
    });

    it("a calendar that errors never reads as free: the whole query fails", async () => {
        expect(await codeOf(h.provider.freeBusy(h.conn, { calendarIds: [EMAIL, "ghost@example.com"], timeMin: "2026-11-03T00:00:00Z", timeMax: "2026-11-04T00:00:00Z" }))).toBe("not_found");
    });
});

describe("events", () => {
    let h: Harness;
    beforeEach(async () => { h = await harness(); });

    it("creates an event with Meet, one attendee, no forwarding, and waits for the join link", async () => {
        const input = eventInput({ attendeeEmail: "lead@example.com", sendUpdates: "all", description: "Booked by Plutomis", location: null });
        const ev = await h.provider.createEvent(h.conn, input);
        expect(ev.meetUrl).toMatch(/^https:\/\/meet\.google\.com\//);
        expect(ev.status).toBe("confirmed");
        expect(ev.externalEventId).toBe(input.eventId);
        expect(ev.attendeeEmails).toEqual(["lead@example.com"]);
        expect(ev.startsAt).toBe("2026-11-03T14:00:00.000Z");
        expect(ev.htmlLink).toMatch(/^https:\/\/www\.google\.com\/calendar\/event/);
        const insert = h.google.requests.find((r) => r.method === "POST" && r.path === "/calendars/primary/events")!;
        expect(insert.query).toEqual({ conferenceDataVersion: "1", sendUpdates: "all" });
        expect(insert.body.id).toBe(input.eventId);
        expect(insert.body.attendees).toEqual([{ email: "lead@example.com" }]);
        expect(insert.body.conferenceData.createRequest).toEqual({ requestId: input.requestId, conferenceSolutionKey: { type: "hangoutsMeet" } });
        expect(insert.body.reminders).toEqual({ useDefault: true });
        expect(insert.body.guestsCanInviteOthers).toBe(false);
        expect(insert.body.guestsCanModify).toBe(false);
        expect(insert.body.start).toEqual({ dateTime: "2026-11-03T14:00:00.000Z", timeZone: "Europe/Berlin" });
        expect(h.sleeps.length).toBeGreaterThan(0); // polled for the pending conference
    });

    it("without an attendee it sends no attendees and sendUpdates none, and without Meet no conference request", async () => {
        const ev = await h.provider.createEvent(h.conn, eventInput({ addMeet: false, sendUpdates: "all" }));
        expect(ev.meetUrl).toBeNull();
        const insert = h.google.requests.find((r) => r.path === "/calendars/primary/events")!;
        expect(insert.body.attendees).toBeUndefined();
        expect(insert.body.conferenceData).toBeUndefined();
        expect(insert.query).toEqual({ sendUpdates: "none" });
    });

    it("returns meetUrl null when the conference is still pending after the polls, without failing the booking", async () => {
        h.google.meetPendingReads = 99;
        const ev = await h.provider.createEvent(h.conn, eventInput());
        expect(ev.meetUrl).toBeNull();
        expect(ev.status).toBe("confirmed");
    });

    it("normalises an id that Google would reject", async () => {
        const ev = await h.provider.createEvent(h.conn, eventInput({ eventId: "booking-with-w-and-z" }));
        expect(ev.externalEventId).toMatch(/^[0-9a-v]{52}$/);
        expect(ev.externalEventId).toBe(toGoogleEventId("booking-with-w-and-z"));
        expect((await h.provider.getEvent(h.conn, "primary", "booking-with-w-and-z"))?.externalEventId).toBe(ev.externalEventId);
    });

    for (const mode of ["409", "return-existing"] as const) {
        it(`is idempotent on the event id when Google answers a duplicate insert with ${mode === "409" ? "a 409" : "success"}`, async () => {
            h.google.duplicateInsert = mode;
            const input = eventInput();
            const first = await h.provider.createEvent(h.conn, input);
            const second = await h.provider.createEvent(h.conn, input);
            expect(second.externalEventId).toBe(first.externalEventId);
            expect(second.htmlLink).toBe(first.htmlLink);
            expect(second.meetUrl).toBe(first.meetUrl);
            expect(h.google.eventsOf("primary").length).toBe(1);
            if (mode === "409") expect(h.google.count("GET /calendars/primary/events/")).toBeGreaterThan(0); // resolved with a get
        });
    }

    it("a response lost after the event was created does not create a second event", async () => {
        h.google.loseResponse("POST /calendars/primary/events", 1);
        const input = eventInput({ attendeeEmail: "lead@example.com", sendUpdates: "all" });
        const ev = await h.provider.createEvent(h.conn, input);
        expect(ev.externalEventId).toBe(input.eventId);
        expect(h.google.eventsOf("primary").length).toBe(1);
        expect(h.google.count((r) => r.method === "POST" && r.path === "/calendars/primary/events")).toBe(2);
    });

    it("a duplicate id whose event was cancelled is a conflict, never a silent success", async () => {
        const input = eventInput();
        await h.provider.createEvent(h.conn, input);
        await h.provider.cancelEvent(h.conn, "primary", input.eventId, { sendUpdates: "none" });
        expect(await codeOf(h.provider.createEvent(h.conn, input))).toBe("conflict");
        h.google.deletedGet = "gone";
        expect(await codeOf(h.provider.createEvent(h.conn, input))).toBe("conflict");
    });

    it("updates summary and times and sends sendUpdates", async () => {
        const input = eventInput({ addMeet: false });
        await h.provider.createEvent(h.conn, input);
        const ev = await h.provider.updateEvent(h.conn, "primary", input.eventId, { summary: "Moved", startsAt: "2026-11-04T09:00:00Z", endsAt: "2026-11-04T09:30:00Z", timeZone: "Europe/Berlin", sendUpdates: "all" });
        expect(ev.startsAt).toBe("2026-11-04T09:00:00.000Z");
        const patch = h.google.requests.find((r) => r.method === "PATCH")!;
        expect(patch.query.sendUpdates).toBe("all");
        expect(patch.body).toEqual({ summary: "Moved", start: { dateTime: "2026-11-04T09:00:00.000Z", timeZone: "Europe/Berlin" }, end: { dateTime: "2026-11-04T09:30:00.000Z", timeZone: "Europe/Berlin" } });
        expect(await codeOf(h.provider.updateEvent(h.conn, "primary", "00000000000000000000000000000000", { summary: "x" }))).toBe("not_found");
    });

    it("cancels with events.delete, is idempotent, and the event shows as cancelled or gone afterwards", async () => {
        const input = eventInput({ addMeet: false, attendeeEmail: "lead@example.com", sendUpdates: "all" });
        await h.provider.createEvent(h.conn, input);
        await h.provider.cancelEvent(h.conn, "primary", input.eventId, { sendUpdates: "all" });
        const del = h.google.requests.find((r) => r.method === "DELETE")!;
        expect(del.query.sendUpdates).toBe("all");
        await h.provider.cancelEvent(h.conn, "primary", input.eventId, { sendUpdates: "all" }); // 410: already gone, still fine
        await h.provider.cancelEvent(h.conn, "primary", "ffffffffffffffffffff", { sendUpdates: "none" }); // 404: never existed, still fine
        expect((await h.provider.getEvent(h.conn, "primary", input.eventId))?.status).toBe("cancelled");
        h.google.deletedGet = "gone";
        expect(await h.provider.getEvent(h.conn, "primary", input.eventId)).toBeNull();
    });

    it("getEvent returns null for an unknown event", async () => {
        expect(await h.provider.getEvent(h.conn, "primary", "ffffffffffffffffffff")).toBeNull();
    });
});

describe("secrets never reach logs or error messages", () => {
    it("logs and errors contain no token, code, bearer header or event text across success and failure paths", async () => {
        const h = await harness();
        const refresh = h.google.refreshTokenOf(EMAIL)!;
        h.google.failNext("POST /freeBusy", { status: 429, reason: "rateLimitExceeded" }, 1);
        h.google.failNext("POST /calendars/primary/events", { status: 500 }, 1);
        const messages: string[] = [];
        await h.provider.freeBusy(h.conn, { calendarIds: [EMAIL], timeMin: "2026-11-03T00:00:00Z", timeMax: "2026-11-04T00:00:00Z" });
        await h.provider.createEvent(h.conn, eventInput({ summary: "Secret deal with Acme", description: "confidential notes", attendeeEmail: "lead@example.com", sendUpdates: "all" }));
        h.google.failNext("GET /users/me/calendarList", { status: 403, reason: "forbidden", body: { error: { code: 403, message: "Secret deal with Acme", errors: [{ reason: "forbidden" }] } } }, 1);
        try { await h.provider.listCalendars(h.conn); } catch (e: any) { messages.push(e.message); }
        h.google.revokeGrant(EMAIL);
        await expireCachedToken(h);
        try { await h.provider.listCalendars(h.conn); } catch (e: any) { messages.push(e.message); }
        const dump = JSON.stringify([h.logs, messages]);
        expect(h.logs.length).toBeGreaterThan(0);
        expect(dump).not.toContain("ya29");
        expect(dump).not.toContain(refresh);
        expect(dump).not.toMatch(/Bearer/i);
        expect(dump).not.toContain("Secret deal");
        expect(dump).not.toContain("confidential notes");
        expect(dump).not.toContain("lead@example.com");
        expect(dump).not.toContain(h.google.clientSecret);
    });
});
