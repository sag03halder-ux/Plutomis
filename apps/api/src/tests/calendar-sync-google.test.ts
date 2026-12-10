/**
 * Stage K3 against the fake Google, without a database: how Google's events become SyncedEvents (all-day, tombstones, busy or
 * free, privacy), events.watch and channels.stop through the provider, and events.list sync (full with pages, incremental, 410,
 * the narrow-scope refusal). The database side (mirror, bookings, channels table, webhook, crons) is calendar-sync-realdb.test.ts.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { FakeGoogle } from "./helpers/fake-google.js";
import { MemoryCalendarStore } from "./helpers/memory-calendar-store.js";
import { GoogleCalendarProvider } from "../services/calendar/providers/google.js";
import { mapSyncedEvent } from "../services/calendar/providers/google-watch.js";
import { exchangeAuthorizationCode, newPkcePair } from "../services/calendar/providers/google-oauth.js";
import { SCOPES_OPTION_A } from "../services/calendar/config.js";
import type { CalendarConfig } from "../services/calendar/config.js";
import { isSyncProvider, ProviderError } from "../services/calendar/provider.js";
import type { CalendarConnectionRef } from "../services/calendar/provider.js";
import { backoffSeconds, webhookAddress } from "../services/calendar/sync/config.js";

const WS = "ws-1";
const EMAIL = "host@example.com";
const HTTPS = "https://api.test/api/v1/webhooks/google-calendar";

async function harness() {
    const google = new FakeGoogle();
    google.addAccount(EMAIL, {
        calendars: [
            { id: EMAIL, summary: EMAIL, accessRole: "owner", timeZone: "Europe/Berlin", primary: true },
            { id: "team@example.com", summary: "Team", accessRole: "reader", timeZone: "Europe/Berlin" },
        ],
    });
    const clock = { t: Date.parse("2026-11-02T10:00:00Z") };
    google.now = () => clock.t;
    const store = new MemoryCalendarStore();
    store.now = () => clock.t;
    const cfg: CalendarConfig = { enabled: true, clientId: google.clientId, clientSecret: google.clientSecret, redirectUri: "https://api.test/api/v1/calendar/google/callback", scopes: SCOPES_OPTION_A, appUrl: "https://app.test", allowedReturnOrigins: ["https://app.test"] };
    const provider = new GoogleCalendarProvider({ store, fetchImpl: google.fetch as any, config: () => cfg, now: () => clock.t, random: () => 0, sleep: async (ms) => { clock.t += ms; }, bucket: { capacity: 1000, refillPerSec: 1000, maxWaitMs: 1000 } });
    const pkce = newPkcePair();
    const code = google.issueCode(EMAIL, { codeChallenge: pkce.challenge, redirectUri: cfg.redirectUri });
    const tokens = await exchangeAuthorizationCode(google.fetch as any, cfg, { code, codeVerifier: pkce.verifier });
    const rec = await store.upsertConnection({ workspaceId: WS, userId: "u1", provider: "google", accountEmail: EMAIL, scopes: tokens.scopes, refreshToken: tokens.refreshToken!, accessToken: tokens.accessToken, accessTokenExpiresAt: new Date(clock.t + 3_000_000) });
    const conn: CalendarConnectionRef = { id: rec.id, workspaceId: WS, userId: "u1", provider: "google", accountEmail: EMAIL };
    google.requests.length = 0;
    return { google, provider, conn, clock, store };
}

let h: Awaited<ReturnType<typeof harness>>;
beforeEach(async () => {
    h = await harness();
});

const T = (day: number, hour: number) => new Date(Date.UTC(2026, 10, day, hour)).toISOString();
const sync = (over: any = {}) => h.provider.syncEvents(h.conn, { calendarId: EMAIL, syncToken: null, calendarTimeZone: "Europe/Berlin", timeMin: T(1, 0), timeMax: T(30, 0), ...over });

describe("the provider supports sync", () => {
    it("is a CalendarSyncProvider", () => {
        expect(isSyncProvider(h.provider)).toBe(true);
    });
});

describe("mapSyncedEvent", () => {
    it("expands an all-day event in the calendar's own zone", () => {
        const e = mapSyncedEvent({ id: "a1b2c", status: "confirmed", start: { date: "2026-11-03" }, end: { date: "2026-11-04" } }, "Europe/Berlin", false)!;
        expect(e.allDay).toBe(true);
        expect(e.startsAt).toBe("2026-11-02T23:00:00.000Z"); // midnight CET
        expect(e.endsAt).toBe("2026-11-03T23:00:00.000Z");
        const ny = mapSyncedEvent({ id: "a1b2c", start: { date: "2026-11-03" }, end: { date: "2026-11-04" } }, "America/New_York", false)!;
        expect(ny.startsAt).toBe("2026-11-03T05:00:00.000Z"); // midnight EST after the clocks went back
    });

    it("falls back to UTC for an unknown zone and never throws on junk", () => {
        const e = mapSyncedEvent({ id: "zz9", start: { date: "2026-11-03" }, end: { date: "2026-11-04" } }, "Not/AZone", false)!;
        expect(e.startsAt).toBe("2026-11-03T00:00:00.000Z");
        expect(mapSyncedEvent({}, null, false)).toBeNull();
        expect(mapSyncedEvent({ id: "x1", start: "bogus", end: 5 }, null, false)).toMatchObject({ startsAt: null, endsAt: null });
    });

    it("keeps a cancelled tombstone without times", () => {
        const e = mapSyncedEvent({ id: "dead1", status: "cancelled", etag: '"9"', updated: "2026-11-02T10:00:00.000Z" }, null, false)!;
        expect(e).toMatchObject({ status: "cancelled", startsAt: null, endsAt: null, etag: '"9"', updatedAt: "2026-11-02T10:00:00.000Z" });
    });

    it("busy or free: transparent is free, out of office always blocks, working location and a declined event never do", () => {
        const base = { id: "e1", start: { dateTime: T(3, 9) }, end: { dateTime: T(3, 10) } };
        expect(mapSyncedEvent(base, null, false)!.transparency).toBe("busy");
        expect(mapSyncedEvent({ ...base, transparency: "transparent" }, null, false)!.transparency).toBe("free");
        expect(mapSyncedEvent({ ...base, eventType: "outOfOffice", transparency: "transparent" }, null, false)!.transparency).toBe("busy");
        expect(mapSyncedEvent({ ...base, eventType: "workingLocation" }, null, false)!.transparency).toBe("free");
        const declined = mapSyncedEvent({ ...base, attendees: [{ email: "Host@Example.com", self: true, responseStatus: "declined" }] }, null, false)!;
        expect(declined).toMatchObject({ transparency: "free", selfDeclined: true });
    });

    it("keeps the title only when asked, and lowercases attendee addresses", () => {
        const raw = { id: "e2", summary: "Board meeting", start: { dateTime: T(3, 9) }, end: { dateTime: T(3, 10) }, attendees: [{ email: "Anna@Example.COM", responseStatus: "accepted" }] };
        expect(mapSyncedEvent(raw, null, false)!.summary).toBeNull();
        expect(mapSyncedEvent(raw, null, true)!.summary).toBe("Board meeting");
        expect(mapSyncedEvent(raw, null, false)!.attendeeResponses).toEqual([{ email: "anna@example.com", status: "accepted" }]);
    });
});

describe("events.watch and channels.stop", () => {
    it("creates a channel with our id, a token, https and a ttl, and returns resource id and expiry", async () => {
        const info = await h.provider.watchEvents(h.conn, EMAIL, { channelId: "gp-chan-1", token: "tok-secret", address: HTTPS, ttlSeconds: 3600 });
        expect(info.channelId).toBe("gp-chan-1");
        expect(info.resourceId).toMatch(/^rid-/);
        expect(Date.parse(info.expiresAt)).toBe(h.clock.t + 3600_000);
        const call = h.google.requests.find((r) => r.path.endsWith("/events/watch"))!;
        expect(call.body).toMatchObject({ id: "gp-chan-1", type: "web_hook", address: HTTPS, token: "tok-secret", params: { ttl: "3600" } });
        expect(h.google.liveChannels()).toHaveLength(1);
    });

    it("answers a first `sync` notification and then one `exists` per change, headers only", async () => {
        await h.provider.watchEvents(h.conn, EMAIL, { channelId: "gp-chan-2", token: "t", address: HTTPS });
        const first = h.google.drainNotifications();
        expect(first).toHaveLength(1);
        expect(first[0].headers["x-goog-resource-state"]).toBe("sync");
        expect(first[0].headers["x-goog-message-number"]).toBe("1");
        h.google.seedEvent(EMAIL, { start: T(3, 9), end: T(3, 10) });
        h.google.seedEvent(EMAIL, { start: T(4, 9), end: T(4, 10) });
        const next = h.google.drainNotifications();
        expect(next.map((n) => n.headers["x-goog-message-number"])).toEqual(["2", "3"]);
        expect(next[0].headers["x-goog-channel-token"]).toBe("t");
    });

    it("refuses a non-https address before calling Google, and an over-long id or token", async () => {
        await expect(h.provider.watchEvents(h.conn, EMAIL, { channelId: "c1", token: "t", address: "http://api.test/hook" })).rejects.toMatchObject({ code: "invalid" });
        await expect(h.provider.watchEvents(h.conn, EMAIL, { channelId: "x".repeat(65), token: "t", address: HTTPS })).rejects.toMatchObject({ code: "invalid" });
        await expect(h.provider.watchEvents(h.conn, EMAIL, { channelId: "ok", token: "t".repeat(257), address: HTTPS })).rejects.toMatchObject({ code: "invalid" });
        expect(h.google.count((r) => r.path.endsWith("/events/watch"))).toBe(0);
    });

    it("a duplicate channel id is rejected by Google", async () => {
        await h.provider.watchEvents(h.conn, EMAIL, { channelId: "dup", token: "t", address: HTTPS });
        await expect(h.provider.watchEvents(h.conn, EMAIL, { channelId: "dup", token: "t", address: HTTPS })).rejects.toBeInstanceOf(ProviderError);
    });

    it("stops a channel; stopping one Google no longer knows is fine", async () => {
        const info = await h.provider.watchEvents(h.conn, EMAIL, { channelId: "gp-stop", token: "t", address: HTTPS });
        await h.provider.stopChannel(h.conn, { channelId: "gp-stop", resourceId: info.resourceId });
        expect(h.google.liveChannels()).toHaveLength(0);
        await h.provider.stopChannel(h.conn, { channelId: "gp-stop", resourceId: info.resourceId });
        await h.provider.stopChannel(h.conn, { channelId: "never-existed", resourceId: "rid-x" });
        h.google.seedEvent(EMAIL, { start: T(3, 9), end: T(3, 10) });
        expect(h.google.drainNotifications().filter((n) => n.headers["x-goog-resource-state"] === "exists")).toHaveLength(0);
    });

    it("an expired channel sends nothing", async () => {
        await h.provider.watchEvents(h.conn, EMAIL, { channelId: "gp-exp", token: "t", address: HTTPS });
        h.google.drainNotifications();
        h.google.expireChannel("gp-exp");
        h.google.seedEvent(EMAIL, { start: T(3, 9), end: T(3, 10) });
        expect(h.google.drainNotifications()).toHaveLength(0);
    });
});

describe("events.list sync", () => {
    it("a full sync reads every page with the same parameters and returns the token of the LAST page", async () => {
        h.google.eventsPageSize = 2;
        for (let i = 1; i <= 5; i++) h.google.seedEvent(EMAIL, { id: `ev${i}aa`, start: T(2 + i, 9), end: T(2 + i, 10) });
        const page = await sync();
        expect(page.gone).toBe(false);
        expect(page.events.map((e) => e.externalEventId).sort()).toEqual(["ev1aa", "ev2aa", "ev3aa", "ev4aa", "ev5aa"]);
        expect(page.nextSyncToken).toMatch(/^sync-/);
        const lists = h.google.requests.filter((r) => r.method === "GET" && r.path.endsWith("/events"));
        expect(lists).toHaveLength(3);
        const { pageToken: _a, ...p1 } = lists[0].query;
        for (const l of lists.slice(1)) {
            const { pageToken, ...rest } = l.query;
            expect(pageToken).toMatch(/^page-/);
            expect(rest).toEqual(p1);
        }
        expect(p1).toMatchObject({ singleEvents: "true", maxResults: "250" });
        expect(p1.syncToken).toBeUndefined();
        expect(p1.timeMin).toBe(T(1, 0));
    });

    it("never asks for titles unless the owner opted in, and asks for no descriptions, locations or links either way", async () => {
        h.google.seedEvent(EMAIL, { id: "priv1", summary: "Divorce lawyer", start: T(3, 9), end: T(3, 10) });
        const off = await sync();
        expect(off.events[0].summary).toBeNull();
        const fieldsOff = h.google.requests.find((r) => r.path.endsWith("/events") && r.method === "GET")!.query.fields;
        expect(fieldsOff).not.toMatch(/summary|description|location|htmlLink|conferenceData|creator|organizer/);
        h.google.requests.length = 0;
        const on = await sync({ includeTitles: true });
        expect(on.events[0].summary).toBe("Divorce lawyer");
        expect(h.google.requests.find((r) => r.path.endsWith("/events") && r.method === "GET")!.query.fields).toMatch(/summary/);
    });

    it("an incremental sync returns only what changed, including a deleted event as a minimal tombstone", async () => {
        const etag0 = h.google.seedEvent(EMAIL, { id: "keep1", start: T(3, 9), end: T(3, 10) }).etag;
        h.google.seedEvent(EMAIL, { id: "gone1", start: T(4, 9), end: T(4, 10) });
        const full = await sync();
        h.google.moveEvent(EMAIL, "keep1", { start: T(3, 11), end: T(3, 12) });
        h.google.deleteEvent(EMAIL, "gone1");
        const inc = await sync({ syncToken: full.nextSyncToken });
        expect(inc.gone).toBe(false);
        const byId = new Map(inc.events.map((e) => [e.externalEventId, e]));
        expect(byId.get("keep1")).toMatchObject({ status: "confirmed", startsAt: T(3, 11), endsAt: T(3, 12) });
        expect(byId.get("keep1")!.etag).not.toBe(etag0);
        expect(byId.get("gone1")).toMatchObject({ status: "cancelled", startsAt: null });
        // nothing changed since: an empty page and a fresh token
        const quiet = await sync({ syncToken: inc.nextSyncToken });
        expect(quiet.events).toEqual([]);
        expect(quiet.nextSyncToken).toBeTruthy();
        // an incremental request carries the token and no window
        const last = h.google.requests.filter((r) => r.path.endsWith("/events") && r.method === "GET").pop()!;
        expect(last.query.syncToken).toBe(inc.nextSyncToken);
        expect(last.query.timeMin).toBeUndefined();
        expect(last.query.timeMax).toBeUndefined();
    });

    it("a full sync leaves out events deleted before it", async () => {
        h.google.seedEvent(EMAIL, { id: "alive", start: T(3, 9), end: T(3, 10) });
        h.google.seedEvent(EMAIL, { id: "dead", start: T(4, 9), end: T(4, 10) });
        h.google.deleteEvent(EMAIL, "dead");
        expect((await sync()).events.map((e) => e.externalEventId)).toEqual(["alive"]);
    });

    it("410 Gone on an incremental sync is reported as gone, not thrown", async () => {
        const full = await sync();
        h.google.invalidateSyncTokens();
        const res = await sync({ syncToken: full.nextSyncToken });
        expect(res).toEqual({ events: [], nextSyncToken: null, gone: true });
        const again = await sync();
        expect(again.gone).toBe(false);
        expect(again.nextSyncToken).toBeTruthy();
    });

    it("the narrow events scope cannot read a calendar the user does not own: a 403 the caller can recognise", async () => {
        const err: any = await sync({ calendarId: "team@example.com" }).catch((e) => e);
        expect(err).toBeInstanceOf(ProviderError);
        expect(err.code).toBe("invalid");
        expect(err.status).toBe(403);
        await expect(h.provider.watchEvents(h.conn, "team@example.com", { channelId: "gp-team", token: "t", address: HTTPS })).rejects.toMatchObject({ code: "invalid", status: 403 });
    });

    it("a rate limit during a page is retried with backoff and the sync still completes", async () => {
        h.google.seedEvent(EMAIL, { start: T(3, 9), end: T(3, 10) });
        h.google.failNext((r) => r.method === "GET" && r.path.endsWith("/events"), { status: 429, reason: "rateLimitExceeded" }, 2);
        const page = await sync();
        expect(page.events).toHaveLength(1);
    });

    it("an expired access token mid-sync is refreshed and the call retried", async () => {
        h.google.seedEvent(EMAIL, { start: T(3, 9), end: T(3, 10) });
        await sync();
        h.google.expireAccessTokens();
        expect((await sync()).events).toHaveLength(1);
    });
});

describe("auth", () => {
    it("checkAuth refreshes the token; a revoked grant is auth_revoked and the connection is marked revoked", async () => {
        const before = h.google.count("POST oauth2/token");
        await h.provider.checkAuth(h.conn);
        expect(h.google.count("POST oauth2/token")).toBe(before + 1);
        h.google.revokeGrant(EMAIL);
        await expect(h.provider.checkAuth(h.conn)).rejects.toMatchObject({ code: "auth_revoked" });
        expect((await h.store.getConnection(WS, h.conn.id))?.status).toBe("revoked");
        await expect(sync()).rejects.toMatchObject({ code: "auth_revoked" });
    });

    it("auth_revoked in the middle of a multi-page sync surfaces as auth_revoked", async () => {
        h.google.eventsPageSize = 1;
        for (let i = 1; i <= 3; i++) h.google.seedEvent(EMAIL, { start: T(2 + i, 9), end: T(2 + i, 10) });
        let seen = 0;
        h.google.failNext((r) => { if (r.method === "GET" && r.path.endsWith("/events") && ++seen === 2) { h.google.revokeGrant(EMAIL); return true; } return false; }, { status: 401, reason: "authError" }, 3);
        await expect(sync()).rejects.toMatchObject({ code: "auth_revoked" });
    });
});

describe("config helpers", () => {
    it("backoff doubles from one minute to a thirty minute cap with bounded jitter", () => {
        expect([1, 2, 3, 4, 5, 6, 7, 20].map((n) => backoffSeconds(n, () => 0))).toEqual([60, 120, 240, 480, 960, 1800, 1800, 1800]);
        expect(backoffSeconds(1, () => 1)).toBe(72);
    });

    it("the webhook address must be https: explicit, or derived from the OAuth redirect URI", () => {
        const keep = { ...process.env };
        try {
            process.env.CALENDAR_WEBHOOK_URL = "https://hooks.example.com/g";
            expect(webhookAddress()).toBe("https://hooks.example.com/g");
            process.env.CALENDAR_WEBHOOK_URL = "http://hooks.example.com/g";
            expect(webhookAddress()).toBeNull();
            delete process.env.CALENDAR_WEBHOOK_URL;
            process.env.GOOGLE_OAUTH_REDIRECT_URI = "https://api.example.com/api/v1/calendar/google/callback";
            expect(webhookAddress()).toBe("https://api.example.com/api/v1/webhooks/google-calendar");
            process.env.GOOGLE_OAUTH_REDIRECT_URI = "http://localhost:4000/cb";
            expect(webhookAddress()).toBeNull();
        } finally {
            process.env = keep;
        }
    });
});
