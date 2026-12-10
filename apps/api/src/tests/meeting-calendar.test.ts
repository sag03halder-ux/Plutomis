/**
 * Automatic recording of calendar meetings, the pure parts: which events of a Google events.list answer qualify (invited, own, declined, solo,
 * all-day, no Meet link, a booking's link, cancelled, focus time), the recording window (2 minutes before to 15 minutes after), the status of a
 * failed Google call (403 is "no_event_access", a revoked grant is "needs_reconnect"), and the Google provider's events.list call against the fake Google.
 */
import { describe, expect, it } from "vitest";
import { AUTO_WINDOW, eventMeetKey, eventRef, filterCalendarEvents, mergeStatuses, recordingWindow, scopesAllowEvents, statusForProviderFailure, type RawCalendarEvent } from "../lib/meeting-calendar.js";
import { FakeGoogle } from "./helpers/fake-google.js";
import { MemoryCalendarStore } from "./helpers/memory-calendar-store.js";
import { GoogleCalendarProvider, UPCOMING_EVENT_FIELDS } from "../services/calendar/providers/google.js";
import { exchangeAuthorizationCode, newPkcePair } from "../services/calendar/providers/google-oauth.js";
import { SCOPES_OPTION_A } from "../services/calendar/config.js";
import { ProviderError, isMeetingsProvider } from "../services/calendar/provider.js";
import type { CalendarConfig } from "../services/calendar/config.js";

const NOW = Date.parse("2026-11-04T10:00:00Z");
const min = (n: number) => new Date(NOW + n * 60_000).toISOString();
const ME = "me@example.com";
const ev = (over: Partial<RawCalendarEvent> = {}): RawCalendarEvent => ({
    id: "evt1", summary: "Pricing call", status: "confirmed", start: { dateTime: min(5) }, end: { dateTime: min(35) }, hangoutLink: "https://meet.google.com/abc-defg-hij",
    attendees: [{ email: ME, self: true, responseStatus: "accepted" }, { email: "priya@acme.com", responseStatus: "accepted" }], ...over,
});
const run = (events: RawCalendarEvent[], over: any = {}) => filterCalendarEvents(events, { nowMs: NOW, selfEmail: ME, ...over });

describe("the recording window", () => {
    it("opens 2 minutes before the start and closes 15 minutes after the end", () => {
        expect(AUTO_WINDOW).toEqual({ beforeMin: 2, afterMin: 15 });
        const w = recordingWindow(NOW, NOW + 30 * 60_000);
        expect(w.opens_ms).toBe(NOW - 2 * 60_000);
        expect(w.closes_ms).toBe(NOW + 45 * 60_000);
    });
    it("can_record_now is true only inside it (edges included)", () => {
        const at = (offsetMin: number) => run([ev({ start: { dateTime: min(offsetMin) }, end: { dateTime: min(offsetMin + 30) } })], { includeOutOfWindow: true }).meetings[0]?.can_record_now;
        expect(at(3)).toBe(false); // starts in 3 minutes: not yet
        expect(at(2)).toBe(true);
        expect(at(0)).toBe(true);
        expect(at(-30)).toBe(true); // ends right now
        expect(at(-45)).toBe(true); // ended 15 minutes ago
        expect(at(-46)).toBe(false);
    });
});

describe("which calendar events qualify", () => {
    it("an invitation the person accepted qualifies, with the fields the extension needs", () => {
        const { meetings } = run([ev()]);
        expect(meetings).toEqual([{ kind: "calendar", event_ref: "evt1", title: "Pricing call", starts_at: min(5), ends_at: min(35), meeting_key: "meet:abc-defg-hij", can_record_now: false, opens_at: min(3), closes_at: min(50) }]);
    });
    it("an event the person owns with a guest qualifies, and so does an invitation not yet answered", () => {
        expect(run([ev({ attendees: [{ email: ME, self: true, responseStatus: "accepted" }, { email: "x@y.com" }], organizer: { self: true } })]).meetings).toHaveLength(1);
        expect(run([ev({ attendees: [{ email: ME, self: true, responseStatus: "needsAction" }, { email: "x@y.com" }] })]).meetings).toHaveLength(1);
    });
    it("recognises the person by the account email when Google did not flag self", () => {
        expect(run([ev({ attendees: [{ email: "ME@example.com", responseStatus: "declined" }, { email: "x@y.com" }] })]).skipped.declined).toBe(1);
    });
    it("skips an event the person declined", () => {
        const r = run([ev({ attendees: [{ email: ME, self: true, responseStatus: "declined" }, { email: "x@y.com" }] })]);
        expect(r.meetings).toEqual([]);
        expect(r.skipped).toEqual({ declined: 1 });
    });
    it("skips a solo event (only the person, or the person and a room)", () => {
        expect(run([ev({ attendees: [{ email: ME, self: true }] })]).skipped.solo).toBe(1);
        expect(run([ev({ attendees: undefined })]).skipped.solo).toBe(1);
        expect(run([ev({ attendees: [{ email: ME, self: true }, { email: "room@resource.calendar.google.com", resource: true }] })]).skipped.solo).toBe(1);
    });
    it("an event whose attendee list Google left out is not solo", () => {
        expect(run([ev({ attendees: [{ email: ME, self: true }], attendeesOmitted: true })]).meetings).toHaveLength(1);
    });
    it("skips all-day, cancelled, focus-time and broken-time events", () => {
        const r = run([
            ev({ id: "a", start: { date: "2026-11-04" }, end: { date: "2026-11-05" } }),
            ev({ id: "b", status: "cancelled" }),
            ev({ id: "c", eventType: "focusTime" }),
            ev({ id: "d", end: { dateTime: min(5) } }),
            ev({ id: "e", start: { dateTime: "garbage" } }),
            { ...ev(), id: undefined },
        ]);
        expect(r.meetings).toEqual([]);
        expect(r.skipped).toEqual({ all_day: 1, cancelled: 1, not_a_meeting: 1, bad_time: 2, no_id: 1 });
    });
    it("skips an event without a Google Meet link (a Zoom link, a phone call, a room)", () => {
        const r = run([ev({ id: "a", hangoutLink: undefined }), ev({ id: "b", hangoutLink: undefined, location: "https://acme.zoom.us/j/123456789" }), ev({ id: "c", hangoutLink: "https://acme.zoom.us/j/123456789" })]);
        expect(r.meetings).toEqual([]);
        expect(r.skipped.no_meet_link).toBe(3);
    });
    it("finds the Meet link in conferenceData or in the location", () => {
        expect(eventMeetKey(ev({ hangoutLink: undefined, conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:+1" }, { entryPointType: "video", uri: "https://meet.google.com/xyz-wxyz-xyz" }] } }))).toBe("meet:xyz-wxyz-xyz");
        expect(eventMeetKey(ev({ hangoutLink: undefined, location: "Join: https://meet.google.com/qqq-rrrr-sss?authuser=1 or call" }))).toBe("meet:qqq-rrrr-sss");
        expect(eventMeetKey(ev({ hangoutLink: "https://meet.google.com/landing" }))).toBeNull();
    });
    it("leaves a meeting whose Meet link belongs to a Plutomis booking to the booking", () => {
        const r = run([ev()], { bookedKeys: ["meet:abc-defg-hij"] });
        expect(r.meetings).toEqual([]);
        expect(r.skipped).toEqual({ booked: 1 });
    });
    it("drops events whose window is over and events further away than four hours, unless asked to keep them", () => {
        const events = [ev({ id: "old", start: { dateTime: min(-90) }, end: { dateTime: min(-60) }, hangoutLink: "https://meet.google.com/aaa-bbbb-ccc" }), ev({ id: "far", start: { dateTime: min(400) }, end: { dateTime: min(430) }, hangoutLink: "https://meet.google.com/ddd-eeee-fff" })];
        expect(run(events).skipped).toEqual({ already_over: 1, too_far: 1 });
        expect(run(events, { includeOutOfWindow: true }).meetings.map((m) => m.event_ref)).toEqual(["old", "far"]);
    });
    it("lists the same call once, soonest first", () => {
        const r = run([ev({ id: "later", start: { dateTime: min(60) }, end: { dateTime: min(90) }, hangoutLink: "https://meet.google.com/zzz-yyyy-xxx" }), ev({ id: "soon" }), ev({ id: "dup" })]);
        expect(r.meetings.map((m) => m.event_ref)).toEqual(["soon", "later"]);
        expect(r.skipped.duplicate).toBe(1);
    });
    it("never returns attendee addresses and cuts a long title", () => {
        const r = run([ev({ summary: "x".repeat(500) })]);
        expect(JSON.stringify(r)).not.toMatch(/priya@acme|me@example/);
        expect(r.meetings[0].title).toHaveLength(200);
        expect(run([ev({ summary: "  " })]).meetings[0].title).toBe("Untitled meeting");
    });
    it("keeps a very long event id usable as a reference (hashed, 128 characters at most)", () => {
        expect(eventRef("a".repeat(128))).toBe("a".repeat(128));
        const long = eventRef("b".repeat(300));
        expect(long.length).toBeLessThanOrEqual(128);
        expect(long).toBe(eventRef("b".repeat(300)));
    });
});

describe("calendar status", () => {
    it("maps Google failures", () => {
        expect(statusForProviderFailure({ code: "invalid", status: 403 })).toBe("no_event_access");
        expect(statusForProviderFailure({ code: "rate_limited", status: 403 })).toBe("unavailable");
        expect(statusForProviderFailure({ code: "auth_revoked" })).toBe("needs_reconnect");
        expect(statusForProviderFailure({ code: "transient", status: 503 })).toBe("unavailable");
    });
    it("merges connections: one that works wins, otherwise the most actionable failure", () => {
        expect(mergeStatuses([])).toBe("not_connected");
        expect(mergeStatuses(["needs_reconnect", "ok"])).toBe("ok");
        expect(mergeStatuses(["unavailable", "no_event_access"])).toBe("no_event_access");
        expect(mergeStatuses(["no_event_access", "needs_reconnect"])).toBe("needs_reconnect");
    });
    it("the granted scopes decide whether events can be read at all", () => {
        expect(scopesAllowEvents(SCOPES_OPTION_A.join(" "))).toBe(true);
        expect(scopesAllowEvents("https://www.googleapis.com/auth/calendar.events.freebusy https://www.googleapis.com/auth/calendar.calendarlist.readonly")).toBe(false);
        expect(scopesAllowEvents(null)).toBe(false);
    });
});

describe("the Google provider's events.list for meetings (against the fake Google)", () => {
    async function setup(restrict = true) {
        const google = new FakeGoogle();
        google.addAccount(ME);
        google.restrictEventsToOwned = restrict;
        const clock = { t: NOW };
        google.now = () => clock.t;
        const store = new MemoryCalendarStore();
        store.now = () => clock.t;
        const cfg: CalendarConfig = { enabled: true, clientId: google.clientId, clientSecret: google.clientSecret, redirectUri: "https://api.test/cb", scopes: SCOPES_OPTION_A, appUrl: "https://app.test", allowedReturnOrigins: ["https://app.test"] };
        const provider = new GoogleCalendarProvider({ store, fetchImpl: google.fetch as any, config: () => cfg, now: () => clock.t, random: () => 0, sleep: async () => {}, bucket: { capacity: 1000, refillPerSec: 1000, maxWaitMs: 1000 } });
        const pkce = newPkcePair();
        const tokens = await exchangeAuthorizationCode(google.fetch as any, cfg, { code: google.issueCode(ME, { codeChallenge: pkce.challenge, redirectUri: cfg.redirectUri }), codeVerifier: pkce.verifier });
        const rec = await store.upsertConnection({ workspaceId: "ws", userId: "u1", provider: "google", accountEmail: ME, scopes: tokens.scopes, refreshToken: tokens.refreshToken!, accessToken: tokens.accessToken, accessTokenExpiresAt: new Date(clock.t + 3_000_000) });
        google.requests.length = 0;
        return { google, provider, store, rec, conn: { id: rec.id, workspaceId: "ws", userId: "u1", provider: "google" as const, accountEmail: ME } };
    }
    const seedMeet = (google: FakeGoogle, id: string, over: any = {}, link = "https://meet.google.com/abc-defg-hij") => {
        const e = google.seedEvent(ME, { id, start: min(5), end: min(35), summary: "Pricing call", attendees: [{ email: ME, self: true, responseStatus: "accepted" }, { email: "priya@acme.com", responseStatus: "accepted" }], ...over });
        e.hangoutLink = link;
        return e;
    };

    it("is a meetings provider and asks Google only for the fields it needs, on the primary calendar, recurring events expanded", async () => {
        const { google, provider, conn } = await setup();
        expect(isMeetingsProvider(provider)).toBe(true);
        seedMeet(google, "evtaaaaaa");
        const events = await provider.listUpcomingEvents(conn, { timeMin: min(-15), timeMax: min(240) });
        expect(events.map((e) => e.id)).toEqual(["evtaaaaaa"]);
        const req = google.requests.find((r) => /\/calendars\/primary\/events$/.test(r.path))!;
        expect(req.query.singleEvents).toBe("true");
        expect(req.query.fields).toBe(UPCOMING_EVENT_FIELDS);
        expect(UPCOMING_EVENT_FIELDS).not.toMatch(/description|creator|displayName/);
        expect(JSON.stringify(events)).not.toMatch(/description|creator/);
    });

    it("end to end with the filter: invited, own, declined, solo, all-day, no Meet link, booked", async () => {
        const { google, provider, conn } = await setup();
        seedMeet(google, "invited1");
        seedMeet(google, "own0001", { start: min(40), end: min(70) }, "https://meet.google.com/own-aaaa-bbb");
        seedMeet(google, "declined1", { attendees: [{ email: ME, self: true, responseStatus: "declined" }, { email: "a@b.com" }] }, "https://meet.google.com/dec-aaaa-bbb");
        seedMeet(google, "solo0001", { attendees: [{ email: ME, self: true }] }, "https://meet.google.com/sol-aaaa-bbb");
        google.seedEvent(ME, { id: "allday01", start: "2026-11-04", end: "2026-11-05", allDay: true, attendees: [{ email: ME, self: true }, { email: "a@b.com" }] });
        const nolink = seedMeet(google, "nolink01", {}, "x");
        delete nolink.hangoutLink;
        seedMeet(google, "booked01", {}, "https://meet.google.com/boo-kedd-bkd");
        const events = await provider.listUpcomingEvents(conn, { timeMin: min(-15), timeMax: min(240) });
        const r = filterCalendarEvents(events, { nowMs: NOW, selfEmail: ME, bookedKeys: ["meet:boo-kedd-bkd"] });
        expect(r.meetings.map((m) => m.event_ref).sort()).toEqual(["invited1", "own0001"]);
        expect(r.skipped).toMatchObject({ declined: 1, solo: 1, all_day: 1, no_meet_link: 1, booked: 1 });
    });

    it("a 403 from Google (the grant does not allow reading events) is a ProviderError that maps to no_event_access", async () => {
        const { google, provider, conn } = await setup();
        google.failNext("GET /calendars/primary/events", { status: 403, reason: "forbidden" });
        const err: any = await provider.listUpcomingEvents(conn, { timeMin: min(-15), timeMax: min(240) }).then(() => null, (e) => e);
        expect(err).toBeInstanceOf(ProviderError);
        expect(err.status).toBe(403);
        expect(statusForProviderFailure(err)).toBe("no_event_access");
    });

    it("a revoked grant maps to needs_reconnect", async () => {
        const { google, provider, conn } = await setup();
        google.revokeGrant(ME);
        google.expireAccessTokens();
        await provider.checkAuth(conn).catch(() => undefined);
        const err: any = await provider.listUpcomingEvents(conn, { timeMin: min(-15), timeMax: min(240) }).then(() => null, (e) => e);
        expect(err).toBeInstanceOf(ProviderError);
        expect(statusForProviderFailure(err)).toBe("needs_reconnect");
    });
});
