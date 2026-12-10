/**
 * Stage K3 on a real database (migration 50) against the fake Google, end to end through the REAL booking core and the REAL
 * Google provider (only Google's HTTP is faked): channel lifecycle and renewal, the webhook (forgery, replay, out-of-order,
 * rate limit), incremental sync with 410, the mirror and its privacy rules, bookings that follow changes made in Google
 * (moved, deleted, declined, a new overlapping event), idempotence under duplicate and out-of-order delivery, lost
 * notifications recovered by the poll, auth_revoked in the middle of a sync, the daily token health check, tenancy, and the
 * slot engine's fallback to the mirror.
 *
 * Skipped unless CALENDAR_SYNC_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 that has the schema and migrations
 * applied (baseline 28, then 29 to 50). It writes rows into workspaces k3-ws-a and k3-ws-b: never point it at a real database.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeGoogle } from "./helpers/fake-google.js";

const URL_ = process.env.CALENDAR_SYNC_TEST_DATABASE_URL;

describe.skipIf(!URL_)("Google two-way sync on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let B: any, S: any, M: any, SL: any, COMMON: any, BC: any, PROV: any, GOOGLE: any, TS: any, CONN: any, SYNC: any, CH: any, STATE: any, MIRROR: any, LINK: any, HEALTH: any, HOOKS: any, REQ: any, CFG: any;
    const google = new FakeGoogle();
    google.meetPendingReads = 0;
    let beforeFetch: ((url: string) => Promise<void>) | null = null;
    const jobs: { data: any; opts: any }[] = [];

    const WS = "k3-ws-a";
    const WS2 = "k3-ws-b";
    const ENV = { ...process.env };
    const RUN = randomUUID().slice(0, 8);
    const HOUR = 3_600_000;
    const DAY = 24 * HOUR;
    const admin = { workspaceId: WS, userId: "u-k3-admin", role: "admin" };
    let n = 0;
    let app: any;

    const sha = (v: string) => createHash("sha256").update(v).digest("hex");
    const iso = (v: unknown) => COMMON.isoOrNull(v);
    const at = (ms: number) => new Date(ms).toISOString();

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.APP_ENCRYPTION_KEYS = JSON.stringify({ k1: randomBytes(32).toString("base64") });
        process.env.APP_ENCRYPTION_ACTIVE_KEY_ID = "k1";
        process.env.BOOKING_TOKEN_SECRET = "k3-test-secret-k3-test-secret";
        process.env.CALENDAR_GOOGLE_ENABLED = "true";
        process.env.GOOGLE_OAUTH_CLIENT_ID = google.clientId;
        process.env.GOOGLE_OAUTH_CLIENT_SECRET = google.clientSecret;
        process.env.GOOGLE_OAUTH_REDIRECT_URI = "https://api.test/api/v1/calendar/google/callback";
        process.env.APP_URL = "https://app.test";
        delete process.env.CALENDAR_WEBHOOK_URL;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        (await import("../lib/secret-box.js")).resetSecretBoxForTests();
        B = await import("../services/booking/bookings.service.js");
        S = await import("../services/booking/schedules.service.js");
        M = await import("../services/booking/meeting-types.service.js");
        SL = await import("../services/booking/slots.service.js");
        COMMON = await import("../services/booking/common.js");
        BC = await import("../services/booking/connection.js");
        PROV = await import("../services/calendar/provider.js");
        GOOGLE = await import("../services/calendar/providers/google.js");
        TS = await import("../services/calendar/token-store.js");
        CONN = await import("../services/calendar/connections.service.js");
        CFG = await import("../services/calendar/config.js");
        SYNC = await import("../services/calendar/sync/sync.service.js");
        CH = await import("../services/calendar/sync/channels.js");
        STATE = await import("../services/calendar/sync/state.js");
        MIRROR = await import("../services/calendar/sync/mirror.js");
        LINK = await import("../services/calendar/sync/booking-link.js");
        HEALTH = await import("../services/calendar/sync/health.js");
        HOOKS = await import("../services/calendar/sync/hooks.js");
        REQ = await import("../services/calendar/sync/request.js");
        const { exchangeAuthorizationCode, newPkcePair } = await import("../services/calendar/providers/google-oauth.js");
        (globalThis as any).__k3 = { exchangeAuthorizationCode, newPkcePair };

        const provider = new GOOGLE.GoogleCalendarProvider({
            fetchImpl: async (input: any, init: any) => {
                if (beforeFetch) await beforeFetch(typeof input === "string" ? input : input.url);
                return google.fetch(input, init);
            },
            sleep: async () => undefined,
            random: () => 0,
        });
        PROV.registerCalendarProvider(provider);
        BC.setBackoffSleep(async () => undefined);
        HOOKS.installCalendarSync(async (data: any, opts: any) => { jobs.push({ data, opts }); });

        for (const [id, owner] of [[WS, "u-k3-admin"], [WS2, "u-k3-admin2"]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        for (const [ws, u, role] of [[WS, "u-k3-admin", "admin"], [WS2, "u-k3-admin2", "admin"]]) await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);

        const Fastify = (await import("fastify")).default;
        const cookie = (await import("@fastify/cookie")).default;
        const routes = (await import("../routes/calendar/index.js")).default;
        app = Fastify({ logger: false });
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "no" } });
            request.auth = { userId: String(u) };
        });
        await app.register(cookie);
        await app.register(routes);
        await app.ready();
    });
    afterAll(async () => {
        await app?.close();
        HOOKS?.setSyncHooksForTests(null);
        REQ?.setCalendarSyncEnqueuer(null);
        BC?.setBackoffSleep(null);
        PROV?.clearCalendarProviders();
        process.env = { ...ENV };
        await closePool?.();
    });
    beforeEach(() => {
        google.clearRules();
        google.requests.length = 0;
        google.eventsPageSize = 0;
        google.restrictEventsToOwned = true;
        google.tombstoneMinimal = true;
        beforeFetch = null;
        jobs.length = 0;
        BC.clearBusyCache();
        CH.resetChannelLimiter();
        process.env.GOOGLE_OAUTH_REDIRECT_URI = "https://api.test/api/v1/calendar/google/callback";
        delete process.env.CALENDAR_WEBHOOK_URL;
    });
    afterEach(async () => {
        for (const t of ["calendar_sync_state", "calendar_watch_channels", "calendar_external_events", "calendars", "calendar_connections"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        }
    });

    // ── helpers ──────────────────────────────────────────────────────────────────────────────────────────────────

    type Host = { host: string; email: string; connId: string; calId: string; mt: any; ws: string };

    async function connect(ws: string, user: string, email: string): Promise<{ connId: string; calId: string }> {
        google.addAccount(email, { calendars: [{ id: email, summary: email, accessRole: "owner", timeZone: "Europe/Berlin", primary: true }] });
        const { exchangeAuthorizationCode, newPkcePair } = (globalThis as any).__k3;
        const cfg = CFG.getCalendarConfig();
        const pkce = newPkcePair();
        const code = google.issueCode(email, { codeChallenge: pkce.challenge, redirectUri: cfg.redirectUri });
        const tokens = await exchangeAuthorizationCode(google.fetch, cfg, { code, codeVerifier: pkce.verifier });
        const store = TS.getCalendarStore();
        const rec = await store.upsertConnection({ workspaceId: ws, userId: user, provider: "google", accountEmail: email, scopes: tokens.scopes, refreshToken: tokens.refreshToken, accessToken: tokens.accessToken, accessTokenExpiresAt: new Date(Date.now() + 3_000_000) });
        const cals = await store.replaceCalendars(ws, rec.id, [{ id: email, summary: email, primary: true, timeZone: "Europe/Berlin", accessRole: "owner" }]);
        await HOOKS.getSyncHooks().onConnected({ workspaceId: ws, connectionId: rec.id });
        return { connId: rec.id, calId: cals[0].id };
    }

    async function newHost(opts: { sync?: boolean; ws?: string } = {}): Promise<Host> {
        n++;
        const ws = opts.ws ?? WS;
        const host = `u-k3-${RUN}-${n}`;
        const email = `${host}@example.com`;
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'member', 'api')`, [ws, host]);
        const { connId, calId } = await connect(ws, host, email);
        await S.createSchedule({ ...admin, workspaceId: ws }, { user_id: host, name: "Hours", timezone: "Europe/Berlin", min_notice_min: 0, max_days_ahead: 60, weekly: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start_minute: 540, end_minute: 1020 })) });
        const created = await M.createMeetingType({ workspaceId: ws, userId: host, role: "member" }, { name: `Call ${n}`, duration_min: 30, slot_step_min: 30, location_kind: "meet", host_user_id: host });
        const mt = await M.loadMeetingType(ws, created.id);
        const h = { host, email, connId, calId, mt, ws };
        if (opts.sync !== false) await sync(h);
        return h;
    }

    const sync = (h: Host, deps: any = {}) => SYNC.runCalendarSync(h.ws, h.calId, deps);
    const state = async (h: Host) => (await queryOne(`SELECT * FROM calendar_sync_state WHERE workspace_id = ? AND calendar_id = ?`, [h.ws, h.calId])) as any;
    const mirrorRows = async (h: Host) => (await query(`SELECT * FROM calendar_external_events WHERE workspace_id = ? AND calendar_id = ? ORDER BY starts_at, external_event_id`, [h.ws, h.calId])) as any[];
    const channels = async (h: Host, statuses = ["pending", "active", "stopping"]) => (await query(`SELECT * FROM calendar_watch_channels WHERE workspace_id = ? AND calendar_id = ? AND status IN (${statuses.map(() => "?").join(",")}) ORDER BY created_at`, [h.ws, h.calId, ...statuses])) as any[];
    const bookingRow = async (id: string, ws = WS) => (await queryOne(`SELECT * FROM bookings WHERE workspace_id = ? AND id = ?`, [ws, id])) as any;
    const auditTypes = async (id: string) => (await query(`SELECT event_type FROM booking_events WHERE booking_id = ? ORDER BY created_at, id`, [id])).map((r: any) => r.event_type);
    const actions = async (id: string) => (await query(`SELECT action FROM activity_events WHERE entity_type = 'booking' AND entity_id = ? ORDER BY occurred_at, id`, [id])).map((r: any) => r.action);
    const reauthNotes = async (userId: string) => (await notes(userId)).filter((t: string) => t === "calendar_needs_reauth").length;
    const notes = async (userId: string) => (await query(`SELECT type FROM notifications WHERE user_id = ? ORDER BY created_at, id`, [userId])).map((r: any) => r.type);
    const listCalls = (opts: { withToken?: boolean } = {}) => google.requests.filter((r) => r.method === "GET" && /\/events$/.test(r.path) && (opts.withToken === undefined || !!r.query.syncToken === opts.withToken));
    const ageSync = (h: Host, minutes: number) => execute(`UPDATE calendar_sync_state SET last_synced_at = NOW(3) - INTERVAL ? MINUTE WHERE workspace_id = ? AND calendar_id = ?`, [minutes, h.ws, h.calId]);

    async function book(h: Host, slotIndex = 0, over: any = {}) {
        const now = Date.now();
        const r = await SL.computeSlots({ workspaceId: h.ws, host: h.host, meetingType: h.mt, from: now + 2 * HOUR, to: now + 12 * DAY, attendeeTimezone: "Europe/Berlin", now });
        const slot = r.slots[slotIndex];
        const res = await B.createBooking(h.ws, {
            meetingTypeId: h.mt.id, startsAt: slot.starts_at, attendeeName: "Jane Doe", attendeeEmail: "jane@example.com", attendeeEmailConfirmed: true, attendeeTimezone: "Europe/Berlin",
            source: "manual", idempotencyKey: `k-${randomUUID()}`, offeredSlotToken: slot.slot_token, actor: { type: "user", id: "u-k3-admin" }, ...over,
        });
        expect(res.booking.status).toBe("confirmed");
        const row = await bookingRow(res.booking.id, h.ws);
        // an old booking: settled, not in the middle of its own create
        await execute(`UPDATE bookings SET created_at = NOW(3) - INTERVAL 10 MINUTE WHERE id = ?`, [row.id]);
        return { id: row.id as string, eventId: row.external_event_id as string, start: Date.parse(slot.starts_at), end: Date.parse(slot.ends_at) };
    }

    // ── migration ────────────────────────────────────────────────────────────────────────────────────────────────

    describe("migration 50", () => {
        it("creates the tables with workspace_id leading every key except the two lookups that arrive without a workspace", async () => {
            const keys = await query(`SELECT table_name AS t, index_name AS i, column_name AS c FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name IN ('calendar_sync_state','calendar_watch_channels','calendar_external_events') AND seq_in_index = 1 AND index_name <> 'PRIMARY'`);
            const odd = keys.filter((k: any) => k.c !== "workspace_id").map((k: any) => `${k.t}.${k.i}`).sort();
            expect(odd).toEqual(["calendar_sync_state.calendar_sync_state_due_idx", "calendar_watch_channels.calendar_watch_channels_channel_uq", "calendar_watch_channels.calendar_watch_channels_expiry_idx"]);
            expect(keys.length).toBeGreaterThanOrEqual(9);
        });

        it("the mirror table has no column that could hold an attendee address, a description, a location or a link", async () => {
            const cols = (await query(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'calendar_external_events'`)).map((r: any) => r.c);
            expect(cols.filter((c: string) => /attend|email|descr|locat|link|url|creator|organi/i.test(c))).toEqual([]);
            expect(cols).toContain("summary");
        });

        it("bookings gained the etag columns and cancelled_by accepts 'external'", async () => {
            const cols = (await query(`SELECT column_name AS c, column_type AS t FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'bookings' AND column_name IN ('external_etag','external_updated_at','cancelled_by')`)) as any[];
            expect(cols.map((c) => c.c).sort()).toEqual(["cancelled_by", "external_etag", "external_updated_at"]);
            expect(cols.find((c) => c.c === "cancelled_by").t).toContain("'external'");
        });
    });

    // ── channels ─────────────────────────────────────────────────────────────────────────────────────────────────

    describe("channel lifecycle", () => {
        it("connecting asks for a sync (one debounced job per calendar); the sync creates a channel whose token is stored only as a hash", async () => {
            const h = await newHost({ sync: false });
            const st = await state(h);
            expect(st.status).toBe("pending");
            expect(st.sync_requested_at).not.toBeNull();
            expect(jobs.length).toBeGreaterThanOrEqual(1);
            expect(jobs[0].opts).toEqual({ jobId: `calendar-sync-${h.calId}`, delayMs: 5000 });
            expect(jobs[0].data).toEqual({ workspaceId: h.ws, calendarId: h.calId });

            const out = await sync(h);
            expect(out).toMatchObject({ status: "ok", full: true });
            const after = await state(h);
            expect(after).toMatchObject({ status: "ok", consecutive_failures: 0, sync_requested_at: null, locked_until: null });
            expect(after.sync_token).toMatch(/^sync-/);
            expect(after.last_synced_at).not.toBeNull();

            const [row] = await channels(h);
            expect(row.status).toBe("active");
            const live = google.liveChannels(h.email);
            expect(live).toHaveLength(1);
            expect(live[0].address).toBe("https://api.test/api/v1/webhooks/google-calendar");
            expect(row.channel_id).toBe(live[0].id);
            expect(row.token_hash).toBe(sha(live[0].token as string));
            expect(row.resource_id_hash).toBe(sha(live[0].resourceId));
            expect(row.resource_id_enc).toMatch(/^gpsb\.v1\./);
            const raw = JSON.stringify(row);
            expect(raw).not.toContain(live[0].token as string);
            expect(raw).not.toContain(live[0].resourceId);
            expect(Math.abs(Date.parse(iso(row.expires_at)!) - (Date.now() + 7 * DAY))).toBeLessThan(10_000);
        });

        it("a second sync neither creates nor renews a healthy channel", async () => {
            const h = await newHost();
            await sync(h);
            expect(google.count((r) => r.path.endsWith("/events/watch"))).toBe(1);
            expect(await channels(h)).toHaveLength(1);
        });

        it("renews before expiry: a NEW channel first (both live for a moment), then the old one is stopped", async () => {
            const h = await newHost();
            const [old] = await channels(h);
            await execute(`UPDATE calendar_watch_channels SET expires_at = NOW(3) + INTERVAL 20 HOUR WHERE id = ?`, [old.id]);
            google.requests.length = 0;
            const res = await HEALTH.runWatchRenewal({});
            expect(res.renewed).toBe(1);
            const watchAt = google.requests.findIndex((r) => r.path.endsWith("/events/watch"));
            const stopAt = google.requests.findIndex((r) => r.path === "/channels/stop");
            expect(watchAt).toBeGreaterThanOrEqual(0);
            expect(stopAt).toBeGreaterThan(watchAt);
            const rows = await channels(h, ["active", "stopped"]);
            expect(rows.map((r) => r.status).sort()).toEqual(["active", "stopped"]);
            expect(rows.find((r) => r.status === "active").channel_id).not.toBe(old.channel_id);
            expect(google.channel(old.channel_id)!.stopped).toBe(true);
            expect(google.liveChannels(h.email)).toHaveLength(1);
            // nothing left to do
            google.requests.length = 0;
            expect(await HEALTH.runWatchRenewal({})).toMatchObject({ renewed: 0, created: 0 });
            expect(google.requests).toHaveLength(0);
        });

        it("an expired channel is recorded, its calendar is synced (notifications may have been missed) and a new channel is created", async () => {
            const h = await newHost();
            const [old] = await channels(h);
            google.expireChannel(old.channel_id);
            await execute(`UPDATE calendar_watch_channels SET expires_at = NOW(3) - INTERVAL 1 HOUR WHERE id = ?`, [old.id]);
            await execute(`UPDATE calendar_sync_state SET sync_requested_at = NULL WHERE calendar_id = ?`, [h.calId]);
            const res = await HEALTH.runWatchRenewal({});
            expect(res.expired).toBe(1);
            expect((await channels(h, ["expired"])).length).toBe(1);
            const live = await channels(h, ["active"]);
            expect(live).toHaveLength(1);
            expect(live[0].channel_id).not.toBe(old.channel_id);
            expect((await state(h)).sync_requested_at).not.toBeNull();
        });

        it("a failed watch call leaves the sync working and the calendar without a channel; the renewal cron creates one later", async () => {
            google.failNext((r: any) => r.path.endsWith("/events/watch"), { status: 500, reason: "backendError" }, 10);
            const h = await newHost();
            expect(await channels(h)).toHaveLength(0);
            expect((await channels(h, ["failed"])).length).toBeGreaterThanOrEqual(1);
            expect((await state(h)).status).toBe("ok");
            google.clearRules();
            expect((await HEALTH.runWatchRenewal({})).created).toBe(1);
            expect(await channels(h)).toHaveLength(1);
        });

        it("without an https address no channel is created and the calendar is kept fresh by polling", async () => {
            process.env.GOOGLE_OAUTH_REDIRECT_URI = "http://localhost:4000/api/v1/calendar/google/callback";
            const h = await newHost();
            expect(google.count((r) => r.path.endsWith("/events/watch"))).toBe(0);
            expect(await channels(h)).toHaveLength(0);
            const res = await app.inject({ method: "GET", url: "/api/v1/calendar/connections", headers: { "x-test-user": h.host, "x-workspace-id": h.ws } });
            expect(res.statusCode).toBe(200);
            const conn = JSON.parse(res.body).data.connections[0];
            expect(conn.sync_status).toBe("polling");
            expect(conn.last_synced_at).not.toBeNull();
        });

        it("unselecting a calendar stops its channel at Google and removes its mirror and state; selecting it again starts over", async () => {
            const h = await newHost();
            google.seedEvent(h.email, { start: at(Date.now() + 3 * DAY), end: at(Date.now() + 3 * DAY + HOUR) });
            await sync(h);
            expect((await mirrorRows(h)).length).toBe(1);
            const [ch] = await channels(h);
            const ctx = { workspaceId: h.ws, userId: h.host, role: "member" };
            const off = await CONN.updateCalendar(ctx, h.calId, { selected_for_availability: false });
            expect(off.calendar.sync_status).toBe("off");
            expect(google.channel(ch.channel_id)!.stopped).toBe(true);
            expect(await channels(h)).toHaveLength(0);
            expect(await mirrorRows(h)).toHaveLength(0);
            expect(await state(h)).toBeNull();
            const on = await CONN.updateCalendar(ctx, h.calId, { selected_for_availability: true });
            expect(on.calendar.sync_status).toBe("pending");
            expect((await state(h)).sync_requested_at).not.toBeNull();
            await sync(h);
            expect((await mirrorRows(h)).length).toBe(1);
        });

        it("disconnecting stops the channels BEFORE the token is revoked and leaves nothing of the connection behind, and touches nobody else", async () => {
            const h = await newHost();
            const other = await newHost();
            google.seedEvent(h.email, { start: at(Date.now() + 3 * DAY), end: at(Date.now() + 3 * DAY + HOUR) });
            await sync(h);
            google.requests.length = 0;
            const out = await CONN.disconnectConnection({ workspaceId: h.ws, userId: h.host, role: "member" }, h.connId, { fetchImpl: google.fetch });
            expect(out.status).toBe("revoked");
            const stopAt = google.requests.findIndex((r) => r.path === "/channels/stop");
            const revokeAt = google.requests.findIndex((r) => r.host === "oauth2.googleapis.com" && r.path === "/revoke");
            expect(stopAt).toBeGreaterThanOrEqual(0);
            expect(revokeAt).toBeGreaterThan(stopAt);
            for (const t of ["calendar_sync_state", "calendar_watch_channels", "calendar_external_events"]) {
                expect((await query(`SELECT 1 FROM ${t} WHERE workspace_id = ? AND connection_id = ?`, [h.ws, h.connId])).length).toBe(0);
            }
            expect((await channels(other)).length).toBe(1);
            expect((await state(other)).status).toBe("ok");
        });
    });

    // ── mirror ───────────────────────────────────────────────────────────────────────────────────────────────────

    describe("sync and mirror", () => {
        it("a full sync mirrors times in UTC with busy or free, all-day expansion, declined events as free, and stores nothing private", async () => {
            const h = await newHost({ sync: false });
            const base = Date.now() + 3 * DAY;
            google.seedEvent(h.email, { id: "busy1aa", summary: "Therapy", start: at(base), end: at(base + HOUR), attendees: [{ email: "someone@else.com" }] });
            google.seedEvent(h.email, { id: "free1aa", start: at(base + 2 * HOUR), end: at(base + 3 * HOUR), transparency: "transparent" });
            google.seedEvent(h.email, { id: "allday1", start: "2026-12-01", end: "2026-12-02", allDay: true });
            google.seedEvent(h.email, { id: "decl1aa", start: at(base + 4 * HOUR), end: at(base + 5 * HOUR), attendees: [{ email: h.email, self: true, responseStatus: "declined" }] });
            google.seedEvent(h.email, { id: "ooo1aaa", start: at(base + 6 * HOUR), end: at(base + 7 * HOUR), eventType: "outOfOffice", transparency: "transparent" });
            const out = await sync(h);
            expect(out).toMatchObject({ status: "ok", full: true, events: 5 });
            const rows = new Map((await mirrorRows(h)).map((r) => [r.external_event_id, r]));
            expect(iso(rows.get("busy1aa").starts_at)).toBe(at(base));
            expect(rows.get("busy1aa")).toMatchObject({ transparency: "busy", is_all_day: 0, status: "confirmed", summary: null, booking_id: null });
            expect(rows.get("free1aa").transparency).toBe("free");
            expect(rows.get("allday1")).toMatchObject({ is_all_day: 1, transparency: "busy" });
            expect(iso(rows.get("allday1").starts_at)).toBe("2026-11-30T23:00:00.000Z");
            expect(rows.get("decl1aa").transparency).toBe("free");
            expect(rows.get("ooo1aaa").transparency).toBe("busy");
            // not a single stored value mentions the title or the attendee
            const dump = JSON.stringify([...rows.values()]);
            expect(dump).not.toContain("Therapy");
            expect(dump).not.toContain("someone@else.com");
        });

        it("reads many pages and keeps only the window: 30 days back to 120 days ahead", async () => {
            google.eventsPageSize = 2;
            const h = await newHost({ sync: false });
            for (let i = 1; i <= 5; i++) google.seedEvent(h.email, { id: `pg${i}aaa`, start: at(Date.now() + (i + 1) * DAY), end: at(Date.now() + (i + 1) * DAY + HOUR) });
            google.seedEvent(h.email, { id: "far1aaa", start: at(Date.now() + 200 * DAY), end: at(Date.now() + 200 * DAY + HOUR) });
            google.seedEvent(h.email, { id: "old1aaa", start: at(Date.now() - 60 * DAY), end: at(Date.now() - 60 * DAY + HOUR) });
            await sync(h);
            expect((await mirrorRows(h)).map((r) => r.external_event_id).sort()).toEqual(["pg1aaa", "pg2aaa", "pg3aaa", "pg4aaa", "pg5aaa"]);
            expect(listCalls().length).toBeGreaterThanOrEqual(3);
        });

        it("later syncs are incremental: a move updates the row, a delete leaves a tombstone, and no full list is read again", async () => {
            const h = await newHost();
            const base = Date.now() + 3 * DAY;
            google.seedEvent(h.email, { id: "mv1aaaa", start: at(base), end: at(base + HOUR) });
            google.seedEvent(h.email, { id: "rm1aaaa", start: at(base + 2 * HOUR), end: at(base + 3 * HOUR) });
            await sync(h);
            google.requests.length = 0;
            google.moveEvent(h.email, "mv1aaaa", { start: at(base + 5 * HOUR), end: at(base + 6 * HOUR) });
            google.deleteEvent(h.email, "rm1aaaa");
            const out = await sync(h);
            expect(out).toMatchObject({ status: "ok", full: false, events: 2 });
            expect(listCalls({ withToken: false })).toHaveLength(0);
            const rows = new Map((await mirrorRows(h)).map((r) => [r.external_event_id, r]));
            expect(iso(rows.get("mv1aaaa").starts_at)).toBe(at(base + 5 * HOUR));
            expect(rows.get("rm1aaaa").status).toBe("cancelled");
            // a quiet sync changes nothing
            const quiet = await sync(h);
            expect(quiet).toMatchObject({ status: "ok", events: 0 });
        });

        it("410 Gone wipes the mirror and runs a full sync: stale rows disappear, current ones return", async () => {
            const h = await newHost();
            const base = Date.now() + 3 * DAY;
            google.seedEvent(h.email, { id: "stay1aa", start: at(base), end: at(base + HOUR) });
            google.seedEvent(h.email, { id: "lost1aa", start: at(base + 2 * HOUR), end: at(base + 3 * HOUR) });
            await sync(h);
            const tokenBefore = (await state(h)).sync_token;
            google.deleteEvent(h.email, "lost1aa");
            google.invalidateSyncTokens();
            google.requests.length = 0;
            const out = await sync(h);
            expect(out).toMatchObject({ status: "ok", full: true });
            expect(listCalls({ withToken: true })).toHaveLength(1); // the refused token, once
            expect(listCalls({ withToken: false }).length).toBeGreaterThanOrEqual(1);
            expect((await mirrorRows(h)).map((r) => r.external_event_id)).toEqual(["stay1aa"]);
            expect((await state(h)).sync_token).not.toBe(tokenBefore);
            expect((await state(h)).status).toBe("ok");
        });

        it("a 403 on events (a calendar the narrow scope cannot read) marks the calendar no_access and keeps the connection healthy", async () => {
            const h = await newHost({ sync: false });
            google.restrictEventsToOwned = true;
            google.accounts.get(h.email)!.calendars[0].accessRole = "reader";
            const out = await sync(h);
            expect(out).toMatchObject({ status: "no_access", error: "no_event_access" });
            expect((await state(h)).status).toBe("no_access");
            expect((await TS.getCalendarStore().getConnection(h.ws, h.connId)).status).toBe("active");
            expect((await state(h)).next_attempt_at).not.toBeNull();
            expect(await notes(h.host)).not.toContain("calendar_needs_reauth");
        });

        it("titles are off by default; the owner opts in, a full resync fetches them, only the owner sees them, and turning off forgets them", async () => {
            const h = await newHost();
            const base = Date.now() + 3 * DAY;
            google.seedEvent(h.email, { id: "title1a", summary: "Dentist", start: at(base), end: at(base + HOUR) });
            await sync(h);
            expect((await mirrorRows(h))[0].summary).toBeNull();
            expect(google.requests.every((r) => !(r.query.fields ?? "").includes("summary"))).toBe(true);

            const ctx = { workspaceId: h.ws, userId: h.host, role: "member" };
            const res = await CONN.updateCalendar(ctx, h.calId, { show_titles: true });
            expect(res.calendar.show_titles).toBe(true);
            await sync(h);
            expect((await mirrorRows(h))[0].summary).toBe("Dentist");
            const range = { from: at(Date.now()), to: at(Date.now() + 10 * DAY) };
            const mine = await MIRROR.listMirrorBlocks(h.ws, { from: Date.parse(range.from), to: Date.parse(range.to), userId: h.host, role: "member" });
            expect(mine.map((b: any) => b.title)).toEqual(["Dentist"]);
            const adminView = await MIRROR.listMirrorBlocks(h.ws, { from: Date.parse(range.from), to: Date.parse(range.to), userId: "u-k3-admin", role: "admin" });
            expect(adminView.filter((b: any) => b.owner_user_id === h.host).map((b: any) => b.title)).toEqual([null]);

            await CONN.updateCalendar(ctx, h.calId, { show_titles: false });
            expect((await mirrorRows(h))[0].summary).toBeNull();
        });

        it("only the calendar's owner can switch titles on, and not for a calendar they cannot edit", async () => {
            const h = await newHost();
            const stranger = { workspaceId: h.ws, userId: "u-someone-else", role: "member" };
            await expect(CONN.updateCalendar(stranger, h.calId, { show_titles: true })).rejects.toMatchObject({ status: 404 });
            await execute(`UPDATE calendars SET access_role = 'reader' WHERE id = ?`, [h.calId]);
            await expect(CONN.updateCalendar({ workspaceId: h.ws, userId: h.host, role: "member" }, h.calId, { show_titles: true })).rejects.toMatchObject({ status: 400 });
        });

        it("an older version never overwrites a newer one, and the same version again changes nothing", async () => {
            const h = await newHost();
            const base = Date.now() + 3 * DAY;
            google.seedEvent(h.email, { id: "ord1aaa", start: at(base), end: at(base + HOUR) });
            await sync(h);
            google.moveEvent(h.email, "ord1aaa", { start: at(base + 4 * HOUR), end: at(base + 5 * HOUR) });
            await sync(h);
            const row = (await mirrorRows(h))[0];
            const target = await STATE.loadTarget(h.ws, h.calId);
            const mk = (over: any) => ({ externalEventId: "ord1aaa", status: "confirmed", startsAt: at(base), endsAt: at(base + HOUR), allDay: false, transparency: "busy", eventType: "default", etag: '"old"', updatedAt: at(Date.now() - 3600_000), summary: null, attendeeResponses: [], selfDeclined: false, ...over });
            const stale = await MIRROR.applyToMirror(target, [mk({})], { full: false });
            expect(stale).toMatchObject({ skippedStale: 1, inserted: 0, updated: 0 });
            const same = await MIRROR.applyToMirror(target, [mk({ etag: row.etag, updatedAt: iso(row.updated_remote_at), startsAt: iso(row.starts_at), endsAt: iso(row.ends_at) })], { full: false });
            expect(same).toMatchObject({ inserted: 0, updated: 0 });
            const after = (await mirrorRows(h))[0];
            expect(iso(after.starts_at)).toBe(at(base + 4 * HOUR));
            // a stale "confirmed" cannot resurrect a deleted event
            google.deleteEvent(h.email, "ord1aaa");
            await sync(h);
            expect((await mirrorRows(h))[0].status).toBe("cancelled");
            const res = await MIRROR.applyToMirror(target, [mk({ updatedAt: at(Date.now() - 5000) })], { full: false });
            expect(res.skippedStale).toBe(1);
            expect((await mirrorRows(h))[0].status).toBe("cancelled");
        });

        it("the purge removes old tombstones and events outside the window but never a booking's own event", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            const target = await STATE.loadTarget(h.ws, h.calId);
            google.seedEvent(h.email, { id: "tomb1aa", start: at(Date.now() + 5 * DAY), end: at(Date.now() + 5 * DAY + HOUR) });
            await sync(h);
            google.deleteEvent(h.email, "tomb1aa");
            await sync(h);
            await execute(`UPDATE calendar_external_events SET updated_at = NOW(3) - INTERVAL 8 DAY WHERE external_event_id = 'tomb1aa'`);
            await execute(`INSERT INTO calendar_external_events (id, workspace_id, connection_id, calendar_id, external_event_id, status, starts_at, ends_at) VALUES (UUID(), ?, ?, ?, 'oldwin1', 'confirmed', NOW(3) - INTERVAL 90 DAY, NOW(3) - INTERVAL 90 DAY + INTERVAL 1 HOUR)`, [h.ws, h.connId, h.calId]);
            const removed = await MIRROR.purgeMirror();
            expect(removed).toBeGreaterThanOrEqual(2);
            const ids = (await mirrorRows(h)).map((r) => r.external_event_id);
            expect(ids).toContain(b.eventId);
            expect(ids).not.toContain("tomb1aa");
            expect(ids).not.toContain("oldwin1");
            void target;
        });

        it("the mirror marks a booking's own event with the booking id (and stores no title for it)", async () => {
            const h = await newHost();
            const ctx = { workspaceId: h.ws, userId: h.host, role: "member" };
            await CONN.updateCalendar(ctx, h.calId, { show_titles: true });
            const b = await book(h);
            await sync(h, { forceFull: true });
            const row = (await mirrorRows(h)).find((r) => r.external_event_id === b.eventId);
            expect(row.booking_id).toBe(b.id);
            expect(row.summary).toBeNull();
        });
    });

    // ── webhook ──────────────────────────────────────────────────────────────────────────────────────────────────

    describe("the public webhook", () => {
        const post = (headers: Record<string, string>) => app.inject({ method: "POST", url: "/api/v1/webhooks/google-calendar", headers });
        const requested = async (h: Host) => (await state(h)).sync_requested_at !== null;
        const clearRequest = (h: Host) => execute(`UPDATE calendar_sync_state SET sync_requested_at = NULL WHERE calendar_id = ?`, [h.calId]);

        async function withChannel() {
            const h = await newHost();
            await clearRequest(h);
            jobs.length = 0;
            const [row] = await channels(h);
            return { h, id: row.channel_id as string, headers: (over: any = {}) => ({ ...google.notificationHeaders(row.channel_id, over) }) };
        }

        it("a genuine notification answers 200 without calling Google, marks the calendar and enqueues one debounced job", async () => {
            const { h, headers } = await withChannel();
            google.requests.length = 0;
            const res = await post(headers());
            expect(res.statusCode).toBe(200);
            expect(res.body).toBe("");
            expect(await requested(h)).toBe(true);
            expect(jobs).toHaveLength(1);
            expect(jobs[0].opts).toEqual({ jobId: `calendar-sync-${h.calId}`, delayMs: 5000 });
            expect(google.requests).toHaveLength(0);
        });

        it("the first `sync` message verifies the channel but starts no sync", async () => {
            const { h, headers } = await withChannel();
            const res = await post(headers({ state: "sync", number: 1 }));
            expect(res.statusCode).toBe(200);
            expect(await requested(h)).toBe(false);
            expect(jobs).toHaveLength(0);
        });

        it("forgery attempts all get 200 and change nothing: wrong token, no token, someone else's token, wrong resource id, unknown channel, junk", async () => {
            const { h, id, headers } = await withChannel();
            const other = await newHost();
            const [otherCh] = await channels(other);
            await clearRequest(other);
            jobs.length = 0;
            const attempts: Record<string, string>[] = [
                { ...headers(), "x-goog-channel-token": "not-the-token" },
                (() => { const x: any = headers(); delete x["x-goog-channel-token"]; return x; })(),
                { ...headers(), "x-goog-channel-token": google.channel(otherCh.channel_id)!.token as string },
                { ...headers(), "x-goog-resource-id": google.channel(otherCh.channel_id)!.resourceId },
                (() => { const x: any = headers(); delete x["x-goog-resource-id"]; return x; })(),
                { ...headers(), "x-goog-channel-id": "gp-does-not-exist" },
                { ...headers(), "x-goog-channel-id": "x".repeat(200) },
                { ...headers(), "x-goog-channel-id": "gp-' OR 1=1 --" },
                { ...headers(), "x-goog-message-number": "abc" },
                { ...headers(), "x-goog-message-number": "-5" },
                {},
            ];
            for (const a of attempts) expect((await post(a)).statusCode).toBe(200);
            expect(await requested(h)).toBe(false);
            expect(await requested(other)).toBe(false);
            expect(jobs).toHaveLength(0);
            const [row] = await channels(h);
            expect(row.last_message_number).toBe(0); // no forged message was counted
            expect(row.channel_id).toBe(id);
            expect(row.notification_count).toBe(0);
        });

        it("direct handler outcomes name the reason", async () => {
            const { headers } = await withChannel();
            const bad = await CH.handleNotification({ ...headers(), "x-goog-channel-token": "nope" });
            expect(bad).toEqual({ accepted: false, reason: "bad_token" });
            expect(await CH.handleNotification({ ...headers(), "x-goog-channel-id": "gp-none" })).toEqual({ accepted: false, reason: "unknown_channel" });
            expect(await CH.handleNotification({ ...headers(), "x-goog-resource-id": "other" })).toEqual({ accepted: false, reason: "bad_resource" });
            expect(await CH.handleNotification({})).toEqual({ accepted: false, reason: "bad_headers" });
        });

        it("a replayed message and an older one are dropped; a newer one is accepted", async () => {
            const { h, headers } = await withChannel();
            const h5 = headers({ number: 5 });
            expect((await post(h5)).statusCode).toBe(200);
            expect(jobs).toHaveLength(1);
            await clearRequest(h);
            jobs.length = 0;
            expect(await CH.handleNotification(h5)).toEqual({ accepted: false, reason: "replay" });
            expect(await CH.handleNotification(headers({ number: 3 }))).toEqual({ accepted: false, reason: "replay" });
            expect((await post(h5)).statusCode).toBe(200);
            expect((await post(headers({ number: 4 }))).statusCode).toBe(200);
            expect(await requested(h)).toBe(false);
            expect(jobs).toHaveLength(0);
            expect(await CH.handleNotification(headers({ number: 6 }))).toMatchObject({ accepted: true, sync: "requested" });
            expect(await requested(h)).toBe(true);
        });

        it("concurrent duplicates of one message count once", async () => {
            const { h, headers } = await withChannel();
            const dup = headers({ number: 9 });
            const outcomes = await Promise.all(Array.from({ length: 8 }, () => CH.handleNotification(dup)));
            expect(outcomes.filter((o: any) => o.accepted).length).toBe(1);
            expect(outcomes.filter((o: any) => !o.accepted && o.reason === "replay").length).toBe(7);
            expect((await channels(h))[0].notification_count).toBe(1);
        });

        it("stopped, expired and failed channels are ignored", async () => {
            const { h, headers } = await withChannel();
            await execute(`UPDATE calendar_watch_channels SET status = 'stopped' WHERE calendar_id = ?`, [h.calId]);
            expect(await CH.handleNotification(headers({ number: 50 }))).toEqual({ accepted: false, reason: "inactive" });
            await execute(`UPDATE calendar_watch_channels SET status = 'active', expires_at = NOW(3) - INTERVAL 1 MINUTE WHERE calendar_id = ?`, [h.calId]);
            expect(await CH.handleNotification(headers({ number: 51 }))).toEqual({ accepted: false, reason: "expired" });
            await execute(`UPDATE calendar_watch_channels SET status = 'failed' WHERE calendar_id = ?`, [h.calId]);
            expect(await CH.handleNotification(headers({ number: 52 }))).toEqual({ accepted: false, reason: "inactive" });
            expect(await requested(h)).toBe(false);
        });

        it("a verified channel is limited to 30 notifications a minute; the rest are dropped quietly", async () => {
            const { h, headers } = await withChannel();
            let requestedCount = 0;
            for (let i = 0; i < 40; i++) {
                const out: any = await CH.handleNotification(headers({ number: 100 + i }));
                if (out.accepted && out.sync === "requested") requestedCount++;
            }
            expect(requestedCount).toBe(CH.CHANNEL_LIMIT_PER_MINUTE);
            expect(await requested(h)).toBe(true);
        });

        it("a notification can only ask for a sync of ITS OWN calendar", async () => {
            const a = await withChannel();
            const b = await newHost({ ws: WS2 });
            await clearRequest(b);
            await post(a.headers({ number: 7 }));
            expect(await requested(a.h)).toBe(true);
            expect(await requested(b)).toBe(false);
        });

        it("notification, debounce and sync: ten notifications make one job id, and one sync catches everything", async () => {
            const { h, headers } = await withChannel();
            const base = Date.now() + 3 * DAY;
            for (let i = 0; i < 10; i++) google.seedEvent(h.email, { start: at(base + i * HOUR), end: at(base + i * HOUR + 1800_000) });
            for (let i = 0; i < 10; i++) await post(headers({ number: 20 + i }));
            expect(new Set(jobs.map((j) => j.opts.jobId)).size).toBe(1);
            const out = await sync(h);
            expect(out).toMatchObject({ status: "ok", events: 10 });
            expect(await requested(h)).toBe(false);
            expect((await mirrorRows(h)).length).toBe(10);
        });

        it("a notification that arrives while a sync runs makes it go round once more", async () => {
            const { h } = await withChannel();
            const base = Date.now() + 3 * DAY;
            google.seedEvent(h.email, { id: "first1a", start: at(base), end: at(base + HOUR) });
            let fired = false;
            beforeFetch = async (url) => {
                if (!fired && /\/events\?/.test(url)) {
                    fired = true;
                    google.seedEvent(h.email, { id: "later1a", start: at(base + 2 * HOUR), end: at(base + 3 * HOUR) });
                    await REQ.requestCalendarSync(h.ws, h.calId);
                }
            };
            const out = await sync(h);
            expect(out.status).toBe("ok");
            expect(out.rounds).toBe(2);
            expect((await mirrorRows(h)).map((r) => r.external_event_id).sort()).toEqual(["first1a", "later1a"]);
            expect(await requested(h)).toBe(false);
        });

        it("two syncs of one calendar at once: one runs, the other is skipped", async () => {
            const h = await newHost();
            google.seedEvent(h.email, { start: at(Date.now() + 3 * DAY), end: at(Date.now() + 3 * DAY + HOUR) });
            const results = await Promise.all([sync(h), sync(h), sync(h)]);
            expect(results.filter((r: any) => r.status === "ok").length).toBe(1);
            expect(results.filter((r: any) => r.status === "skipped" && r.reason === "locked").length).toBe(2);
        });
    });

    // ── crons ────────────────────────────────────────────────────────────────────────────────────────────────────

    describe("health crons", () => {
        it("a lost notification is recovered by the 15 minute poll", async () => {
            const h = await newHost();
            google.seedEvent(h.email, { id: "lost1aa", start: at(Date.now() + 3 * DAY), end: at(Date.now() + 3 * DAY + HOUR) });
            google.drainNotifications(); // Google's push never reached us
            expect((await mirrorRows(h)).length).toBe(0);
            // freshly synced: the cron leaves it alone
            const quiet = await HEALTH.runCalendarSyncCron({});
            expect((await mirrorRows(h)).length).toBe(0);
            expect(quiet.due).toBe(0);
            await ageSync(h, 20);
            const res = await HEALTH.runCalendarSyncCron({});
            expect(res.ok).toBeGreaterThanOrEqual(1);
            expect((await mirrorRows(h)).map((r) => r.external_event_id)).toEqual(["lost1aa"]);
        });

        it("a requested sync the queue never ran is picked up once the debounce grace has passed", async () => {
            const h = await newHost();
            google.seedEvent(h.email, { id: "req1aaa", start: at(Date.now() + 3 * DAY), end: at(Date.now() + 3 * DAY + HOUR) });
            await REQ.requestCalendarSync(h.ws, h.calId);
            expect((await HEALTH.runCalendarSyncCron({})).due).toBe(0); // inside the 30 second grace
            await execute(`UPDATE calendar_sync_state SET sync_requested_at = NOW(3) - INTERVAL 2 MINUTE WHERE calendar_id = ?`, [h.calId]);
            await HEALTH.runCalendarSyncCron({});
            expect((await mirrorRows(h)).length).toBe(1);
        });

        it("failures back off exponentially, the cron waits for the backoff and then recovers", async () => {
            const h = await newHost();
            google.failNext((r: any) => r.method === "GET" && /\/events$/.test(r.path), { status: 503, reason: "backendError" }, 100);
            google.seedEvent(h.email, { id: "after1a", start: at(Date.now() + 3 * DAY), end: at(Date.now() + 3 * DAY + HOUR) });
            const first = await sync(h);
            expect(first).toMatchObject({ status: "error", error: "provider_unavailable" });
            let st = await state(h);
            expect(st).toMatchObject({ status: "error", consecutive_failures: 1, last_error: "provider_unavailable", locked_until: null });
            const wait1 = Date.parse(iso(st.next_attempt_at)!) - Date.now();
            expect(wait1).toBeGreaterThan(40_000);
            expect(wait1).toBeLessThan(80_000);
            const second = await SYNC.runCalendarSync(h.ws, h.calId, { random: () => 0 });
            expect(second.status).toBe("error");
            st = await state(h);
            expect(st.consecutive_failures).toBe(2);
            expect(Date.parse(iso(st.next_attempt_at)!) - Date.now()).toBeGreaterThan(100_000);
            // inside the backoff the cron does not touch it
            const calls = google.count((r) => /\/events$/.test(r.path));
            await HEALTH.runCalendarSyncCron({});
            expect(google.count((r) => /\/events$/.test(r.path))).toBe(calls);
            // backoff over, Google healthy again
            google.clearRules();
            await execute(`UPDATE calendar_sync_state SET next_attempt_at = NOW(3) - INTERVAL 1 SECOND WHERE calendar_id = ?`, [h.calId]);
            await HEALTH.runCalendarSyncCron({});
            st = await state(h);
            expect(st).toMatchObject({ status: "ok", consecutive_failures: 0, last_error: null, next_attempt_at: null });
            expect((await mirrorRows(h)).map((r) => r.external_event_id)).toEqual(["after1a"]);
        });

        it("a failed sync never advances the token: a failure after the mirror was written is retried with the same changes", async () => {
            const h = await newHost();
            const tokenBefore = (await state(h)).sync_token;
            google.seedEvent(h.email, { id: "retry1a", start: at(Date.now() + 3 * DAY), end: at(Date.now() + 3 * DAY + HOUR) });
            const b = await book(h);
            await sync(h);
            // the booking step fails (Google refuses the event read it needs after a move)
            google.moveEvent(h.email, b.eventId, { start: at(b.start + 3 * HOUR), end: at(b.end + 3 * HOUR) });
            google.failNext((r: any) => r.method === "GET" && r.path.endsWith(`/events/${b.eventId}`), { status: 503, reason: "backendError" }, 100);
            const tok = (await state(h)).sync_token;
            const out = await sync(h);
            expect(out.status).toBe("error");
            expect((await state(h)).sync_token).toBe(tok);
            expect(iso((await bookingRow(b.id)).starts_at)).toBe(at(b.start)); // not applied yet
            google.clearRules();
            await execute(`UPDATE calendar_sync_state SET next_attempt_at = NULL WHERE calendar_id = ?`, [h.calId]);
            expect((await sync(h)).status).toBe("ok");
            expect(iso((await bookingRow(b.id)).starts_at)).toBe(at(b.start + 3 * HOUR));
            void tokenBefore;
        });

        it("the token health check refreshes each connection once a day, spread by connection id", async () => {
            const h = await newHost();
            const [{ hour }] = await query(`SELECT MOD(CRC32(id), 24) AS hour FROM calendar_connections WHERE id = ?`, [h.connId]);
            const other = (Number(hour) + 1) % 24;
            const before = google.count("POST oauth2/token");
            const miss = await HEALTH.runTokenHealth({ now: Date.UTC(2026, 10, 2, other, 5) });
            expect(google.count("POST oauth2/token")).toBe(before + (miss.checked));
            const refreshesMiss = google.count("POST oauth2/token");
            const hit = await HEALTH.runTokenHealth({ now: Date.UTC(2026, 10, 2, Number(hour), 5) });
            expect(hit.ok).toBeGreaterThanOrEqual(1);
            expect(google.count("POST oauth2/token")).toBe(refreshesMiss + hit.checked);
            expect(await query(`SELECT 1 FROM calendar_connections WHERE id = ? AND status = 'active'`, [h.connId])).toHaveLength(1);
        });

        it("a revoked grant found by the daily check breaks the connection, tells the owner once and changes no booking", async () => {
            const h = await newHost();
            const b = await book(h);
            google.revokeGrant(h.email);
            const res = await HEALTH.runTokenHealth({ all: true });
            expect(res.broken).toBeGreaterThanOrEqual(1);
            expect((await TS.getCalendarStore().getConnection(h.ws, h.connId)).status).toBe("revoked");
            expect((await state(h)).status).toBe("needs_reconnect");
            expect(await channels(h)).toHaveLength(0);
            expect(await reauthNotes(h.host)).toBe(1);
            expect((await bookingRow(b.id)).status).toBe("confirmed");
            expect(await actions(b.id)).toContain("meeting_needs_attention");
            await HEALTH.runTokenHealth({ all: true });
            expect(await reauthNotes(h.host)).toBe(1); // one notice a day
        });
    });

    // ── bookings follow Google ───────────────────────────────────────────────────────────────────────────────────

    describe("bookings follow changes made in Google", () => {
        it("our own booking and reschedule change nothing when they come back through the sync (no loop, no false alarm)", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            await sync(h, { forceFull: true });
            let row = await bookingRow(b.id);
            expect(row.status).toBe("confirmed");
            expect(row.external_etag).toBeTruthy();
            const types = await auditTypes(b.id);
            expect(types).not.toContain("moved_externally");
            // our own reschedule patches Google; the sync sees the same time
            const later = b.start + 3 * DAY;
            const slots = await SL.computeSlots({ workspaceId: h.ws, host: h.host, meetingType: h.mt, from: Date.now() + 2 * HOUR, to: Date.now() + 12 * DAY, attendeeTimezone: "Europe/Berlin" });
            const target = slots.slots.find((s: any) => Date.parse(s.starts_at) > later)!;
            await B.rescheduleBooking(h.ws, b.id, { startsAt: target.starts_at, offeredSlotToken: target.slot_token, actor: { type: "user", id: "u-k3-admin" } });
            await sync(h);
            row = await bookingRow(b.id);
            expect(iso(row.starts_at)).toBe(target.starts_at);
            expect(row.status).toBe("confirmed");
            expect(await auditTypes(b.id)).not.toContain("moved_externally");
            expect(await notes(h.host)).not.toContain("meeting_needs_attention");
        });

        it("moved in Google: the booking takes the new time with an audit event, an activity event and a notification; a duplicate notification changes nothing", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            const v0 = (await bookingRow(b.id)).version;
            const to = b.start + 3 * DAY + 2 * HOUR;
            google.moveEvent(h.email, b.eventId, { start: at(to), end: at(to + 30 * 60_000) });
            const out = await sync(h);
            expect(out.bookings).toMatchObject({ moved: 1 });
            const row = await bookingRow(b.id);
            expect(iso(row.starts_at)).toBe(at(to));
            expect(iso(row.ends_at)).toBe(at(to + 30 * 60_000));
            expect(row.status).toBe("confirmed"); // the attendee has a confirmed address: Google carries the change to their calendar
            expect(Number(row.version)).toBeGreaterThan(Number(v0));
            expect(Number(row.ics_sequence)).toBe(1);
            expect(row.external_sync_state).toBe("synced");
            expect(await auditTypes(b.id)).toContain("moved_externally");
            expect(await actions(b.id)).toContain("meeting_rescheduled");
            expect(await notes(h.host)).toContain("meeting_rescheduled");
            const [audit] = await query(`SELECT payload_json FROM booking_events WHERE booking_id = ? AND event_type = 'moved_externally'`, [b.id]);
            expect(JSON.parse(audit.payload_json)).toMatchObject({ from: at(b.start), to: at(to), conflict: false });
            // the same notification again, and a forced full read of the same state
            const snapshot = { audit: (await auditTypes(b.id)).length, notes: (await notes(h.host)).length, version: (await bookingRow(b.id)).version };
            await sync(h);
            await sync(h, { forceFull: true });
            expect((await auditTypes(b.id)).length).toBe(snapshot.audit);
            expect((await notes(h.host)).length).toBe(snapshot.notes);
            expect((await bookingRow(b.id)).version).toBe(snapshot.version);
        });

        it("moved in Google for an attendee Google cannot tell (no confirmed address): needs_attention", async () => {
            const h = await newHost();
            const b = await book(h, 0, { attendeeEmail: null, attendeeEmailConfirmed: false });
            await sync(h);
            const to = b.start + 3 * DAY;
            google.moveEvent(h.email, b.eventId, { start: at(to), end: at(to + 30 * 60_000) });
            await sync(h);
            const row = await bookingRow(b.id);
            expect(iso(row.starts_at)).toBe(at(to));
            expect(row).toMatchObject({ status: "needs_attention", status_reason: "external_moved_notify_attendee" });
            expect(await notes(h.host)).toEqual(expect.arrayContaining(["meeting_rescheduled", "meeting_needs_attention"]));
            expect(await actions(b.id)).toEqual(expect.arrayContaining(["meeting_rescheduled", "meeting_needs_attention"]));
        });

        it("moved onto another meeting of the host: the booking follows Google and is flagged (and an exact same start keeps our time but is flagged too)", async () => {
            const h = await newHost();
            const a = await book(h, 0);
            const c = await book(h, 3);
            await sync(h);
            // overlap, different start
            google.moveEvent(h.email, a.eventId, { start: at(c.start + 15 * 60_000), end: at(c.start + 45 * 60_000) });
            await sync(h);
            let row = await bookingRow(a.id);
            expect(iso(row.starts_at)).toBe(at(c.start + 15 * 60_000));
            expect(row).toMatchObject({ status: "needs_attention", status_reason: "external_moved_conflict" });
            // exact same start as c: the unique key on active_start forbids it, so the time stays and the flag says why
            google.moveEvent(h.email, a.eventId, { start: at(c.start), end: at(c.end) });
            await sync(h);
            row = await bookingRow(a.id);
            expect(row).toMatchObject({ status: "needs_attention", status_reason: "external_moved_conflict" });
            expect(iso(row.starts_at)).toBe(at(c.start + 15 * 60_000));
            expect((await bookingRow(c.id)).status).toBe("confirmed");
        });

        it("deleted in Google: the booking is cancelled by `external`, its holds are released, and a duplicate or late notification does nothing more", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            google.deleteEvent(h.email, b.eventId);
            const out = await sync(h);
            expect(out.bookings).toMatchObject({ cancelled: 1 });
            const row = await bookingRow(b.id);
            expect(row).toMatchObject({ status: "cancelled", cancelled_by: "external", status_reason: "cancelled_in_google", external_sync_state: "synced" });
            expect(row.cancelled_at).not.toBeNull();
            expect(await auditTypes(b.id)).toContain("cancelled");
            const [audit] = await query(`SELECT payload_json FROM booking_events WHERE booking_id = ? AND event_type = 'cancelled'`, [b.id]);
            expect(JSON.parse(audit.payload_json)).toMatchObject({ by: "external" });
            expect(await actions(b.id)).toContain("meeting_canceled");
            expect(await notes(h.host)).toContain("meeting_canceled");
            const count = (await notes(h.host)).length;
            await sync(h, { forceFull: true });
            await sync(h);
            expect((await notes(h.host)).length).toBe(count);
            expect((await auditTypes(b.id)).filter((t: string) => t === "cancelled")).toHaveLength(1);
            // the slot is free again
            const slots = await SL.computeSlots({ workspaceId: h.ws, host: h.host, meetingType: h.mt, from: Date.now() + 2 * HOUR, to: Date.now() + 12 * DAY, attendeeTimezone: "Europe/Berlin" });
            expect(slots.slots.some((s: any) => Date.parse(s.starts_at) === b.start)).toBe(true);
        });

        it("a deletion that happened while the sync token was lost is found by the full sync", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            google.deleteEvent(h.email, b.eventId);
            google.invalidateSyncTokens();
            const out = await sync(h);
            expect(out).toMatchObject({ status: "ok", full: true });
            expect((await bookingRow(b.id)).status).toBe("cancelled");
            expect((await bookingRow(b.id)).cancelled_by).toBe("external");
        });

        it("a meeting that is already over is not cancelled when its event is deleted", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            await execute(`UPDATE bookings SET starts_at = NOW(3) - INTERVAL 3 HOUR, ends_at = NOW(3) - INTERVAL 150 MINUTE, active_start = active_start WHERE id = ?`, [b.id]).catch(async () => {
                await execute(`UPDATE bookings SET starts_at = NOW(3) - INTERVAL 3 HOUR, ends_at = NOW(3) - INTERVAL 150 MINUTE WHERE id = ?`, [b.id]);
            });
            google.deleteEvent(h.email, b.eventId);
            await sync(h);
            expect((await bookingRow(b.id)).status).toBe("confirmed");
            expect(await auditTypes(b.id)).toContain("external_deleted");
        });

        it("the attendee declines: flagged and the host told; an answer from anyone else is ignored; accepting again clears it", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            google.seedEvent(h.email, { id: "other1a", start: at(b.start + 6 * HOUR), end: at(b.start + 7 * HOUR), attendees: [{ email: "x@y.com" }] });
            google.respond(h.email, "other1a", "x@y.com", "declined");
            await sync(h);
            expect((await bookingRow(b.id)).status).toBe("confirmed");
            google.respond(h.email, b.eventId, "jane@example.com", "declined");
            const out = await sync(h);
            expect(out.bookings).toMatchObject({ declined: 1 });
            expect(await bookingRow(b.id)).toMatchObject({ status: "needs_attention", status_reason: "external_attendee_declined" });
            expect(await notes(h.host)).toContain("meeting_needs_attention");
            expect(await auditTypes(b.id)).toContain("attendee_declined");
            const count = (await notes(h.host)).length;
            await sync(h);
            await sync(h, { forceFull: true });
            expect((await notes(h.host)).length).toBe(count);
            google.respond(h.email, b.eventId, "jane@example.com", "accepted");
            await sync(h);
            expect(await bookingRow(b.id)).toMatchObject({ status: "confirmed", status_reason: null });
            expect(await auditTypes(b.id)).toContain("attendee_response_changed");
        });

        it("keeps the attendee's answer on the booking: no answer, maybe, accepted, declined; another event's answer is ignored", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            expect((await bookingRow(b.id)).attendee_response).toBe("needs_action");
            google.seedEvent(h.email, { id: "other2a", start: at(b.start + 6 * HOUR), end: at(b.start + 7 * HOUR), attendees: [{ email: "x@y.com" }] });
            google.respond(h.email, "other2a", "x@y.com", "accepted");
            await sync(h);
            expect((await bookingRow(b.id)).attendee_response).toBe("needs_action");
            google.respond(h.email, b.eventId, "jane@example.com", "tentative");
            await sync(h);
            expect((await bookingRow(b.id)).attendee_response).toBe("tentative");
            google.respond(h.email, b.eventId, "jane@example.com", "accepted");
            await sync(h);
            const accepted = await bookingRow(b.id);
            expect(accepted.attendee_response).toBe("accepted");
            expect(accepted.status).toBe("confirmed");
            expect(iso(accepted.attendee_response_at)).toBeTruthy();
            expect(B.shapeBooking(accepted).attendee).toMatchObject({ response: "accepted" });
            google.respond(h.email, b.eventId, "jane@example.com", "declined");
            await sync(h);
            expect((await bookingRow(b.id)).attendee_response).toBe("declined");
        });

        it("a new busy event that overlaps a confirmed meeting flags it; touching, free, declined-by-host events do not; deleting it clears the flag", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            google.seedEvent(h.email, { id: "touch1a", start: at(b.end), end: at(b.end + HOUR) }); // starts exactly when the meeting ends
            google.seedEvent(h.email, { id: "free1aa", start: at(b.start), end: at(b.end), transparency: "transparent" });
            google.seedEvent(h.email, { id: "decl1aa", start: at(b.start), end: at(b.end), attendees: [{ email: h.email, self: true, responseStatus: "declined" }] });
            await sync(h);
            expect((await bookingRow(b.id)).status).toBe("confirmed");
            google.seedEvent(h.email, { id: "clash1a", summary: "Secret", start: at(b.start + 10 * 60_000), end: at(b.end + 10 * 60_000) });
            const out = await sync(h);
            expect(out.bookings).toMatchObject({ conflicts: 1 });
            expect(await bookingRow(b.id)).toMatchObject({ status: "needs_attention", status_reason: "external_conflict" });
            expect(await notes(h.host)).toContain("meeting_needs_attention");
            const [audit] = await query(`SELECT payload_json FROM booking_events WHERE booking_id = ? AND event_type = 'conflict_detected' OR (booking_id = ? AND event_type = 'needs_attention')`, [b.id, b.id]);
            expect(audit.payload_json).toContain("clash1a");
            expect(audit.payload_json).not.toContain("Secret");
            const count = (await notes(h.host)).length;
            await sync(h, { forceFull: true });
            expect((await notes(h.host)).length).toBe(count);
            google.deleteEvent(h.email, "clash1a");
            await sync(h);
            expect(await bookingRow(b.id)).toMatchObject({ status: "confirmed", status_reason: null });
            expect(await auditTypes(b.id)).toContain("conflict_cleared");
        });

        it("an all-day busy event over a meeting is a conflict; an all-day free one is not", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            const day = new Date(b.start).toISOString().slice(0, 10);
            const next = new Date(b.start + DAY).toISOString().slice(0, 10);
            google.seedEvent(h.email, { id: "adfree1", start: day, end: next, allDay: true, transparency: "transparent" });
            await sync(h);
            expect((await bookingRow(b.id)).status).toBe("confirmed");
            google.seedEvent(h.email, { id: "adbusy1", start: day, end: next, allDay: true });
            await sync(h);
            expect((await bookingRow(b.id)).status_reason).toBe("external_conflict");
        });

        it("out of order and duplicated deliveries are harmless: an older version of the event is ignored, the same etag again is ignored", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            const to = b.start + 3 * DAY;
            google.moveEvent(h.email, b.eventId, { start: at(to), end: at(to + 30 * 60_000) });
            await sync(h);
            const row = await bookingRow(b.id);
            const target = await STATE.loadTarget(h.ws, h.calId);
            const provider = PROV.getCalendarProvider("google");
            const mk = (over: any) => ({ externalEventId: b.eventId, status: "confirmed", startsAt: at(b.start), endsAt: at(b.end), allDay: false, transparency: "busy", eventType: "default", etag: '"older"', updatedAt: at(Date.now() - 3600_000), summary: null, attendeeResponses: [], selfDeclined: false, ...over });
            const stale = await LINK.applyEventsToBookings(target, provider, [mk({})], { full: false });
            expect(stale).toMatchObject({ stale: 1, moved: 0 });
            const dup = await LINK.applyEventsToBookings(target, provider, [mk({ etag: row.external_etag, updatedAt: iso(row.external_updated_at) })], { full: false });
            expect(dup).toMatchObject({ duplicates: 1, moved: 0 });
            expect(iso((await bookingRow(b.id)).starts_at)).toBe(at(to));
            // a late "deleted" from before the move would also be ignored
            const lateDelete = await LINK.applyEventsToBookings(target, provider, [mk({ status: "cancelled", startsAt: null, endsAt: null })], { full: false });
            expect(lateDelete).toMatchObject({ stale: 1, cancelled: 0 });
            expect((await bookingRow(b.id)).status).toBe("confirmed");
        });

        it("a suspected move is checked against Google's current state, so a batch that raced with another move cannot apply an outdated time", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            const second = b.start + 4 * DAY;
            google.moveEvent(h.email, b.eventId, { start: at(second), end: at(second + 30 * 60_000) });
            const target = await STATE.loadTarget(h.ws, h.calId);
            const firstSeen = { externalEventId: b.eventId, status: "confirmed", startsAt: at(b.start + 2 * DAY), endsAt: at(b.start + 2 * DAY + 30 * 60_000), allDay: false, transparency: "busy", eventType: "default", etag: '"first-move"', updatedAt: at(Date.now() + 1000), summary: null, attendeeResponses: [], selfDeclined: false };
            await LINK.applyEventsToBookings(target, PROV.getCalendarProvider("google"), [firstSeen], { full: false });
            expect(iso((await bookingRow(b.id)).starts_at)).toBe(at(second));
        });

        it("a booking whose own write to Google is still pending is never judged by the sync", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            const to = b.start + 3 * DAY;
            await execute(`UPDATE bookings SET external_sync_state = 'pending_update' WHERE id = ?`, [b.id]);
            google.moveEvent(h.email, b.eventId, { start: at(to), end: at(to + 30 * 60_000) });
            await sync(h);
            expect(iso((await bookingRow(b.id)).starts_at)).toBe(at(b.start));
            expect(await auditTypes(b.id)).not.toContain("moved_externally");
        });

        it("a meeting cancelled from Plutomis stays cancelled by the host when the sync sees the deleted event", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            await B.cancelBooking(h.ws, b.id, { reason: "lead asked", actor: { type: "user", id: "u-k3-admin" } });
            await sync(h);
            const row = await bookingRow(b.id);
            expect(row).toMatchObject({ status: "cancelled", cancelled_by: "host" });
            expect((await auditTypes(b.id)).filter((t: string) => t === "cancelled")).toHaveLength(1);
        });

        it("the sync never cancels or changes a meeting because Google or the connection failed", async () => {
            const h = await newHost();
            const b = await book(h);
            await sync(h);
            google.failNext((r: any) => /\/events$/.test(r.path), { status: 500, reason: "backendError" }, 100);
            expect((await sync(h)).status).toBe("error");
            expect((await bookingRow(b.id)).status).toBe("confirmed");
            google.clearRules();
            await execute(`UPDATE calendar_sync_state SET next_attempt_at = NULL WHERE calendar_id = ?`, [h.calId]);
            google.revokeGrant(h.email);
            expect((await sync(h)).status).toBe("needs_reconnect");
            expect((await bookingRow(b.id)).status).toBe("confirmed");
        });
    });

    // ── auth revoked ─────────────────────────────────────────────────────────────────────────────────────────────

    describe("auth_revoked in the middle of a sync", () => {
        it("pauses the connection, forgets the channels, tells the owner once, writes nothing half-way, and a reconnect resumes with a full sync", async () => {
            const h = await newHost();
            const b = await book(h);
            google.eventsPageSize = 1;
            for (let i = 1; i <= 3; i++) google.seedEvent(h.email, { id: `rv${i}aaaa`, start: at(Date.now() + (i + 3) * DAY), end: at(Date.now() + (i + 3) * DAY + HOUR) });
            const tokenBefore = (await state(h)).sync_token;
            let lists = 0;
            beforeFetch = async (url) => {
                if (/\/events\?/.test(url) && ++lists === 2) google.revokeGrant(h.email);
            };
            const out = await sync(h);
            expect(out).toMatchObject({ status: "needs_reconnect", error: "auth_revoked" });
            beforeFetch = null;
            const st = await state(h);
            expect(st).toMatchObject({ status: "needs_reconnect", last_error: "auth_revoked", locked_until: null });
            expect(st.sync_token).toBe(tokenBefore);
            expect((await mirrorRows(h)).filter((r) => r.external_event_id.startsWith("rv")).length).toBe(0);
            const conn = await TS.getCalendarStore().getConnection(h.ws, h.connId);
            expect(conn.status).toBe("revoked");
            expect(conn.lastError).toBe("auth_revoked");
            const row = await queryOne(`SELECT refresh_token_enc, access_token_enc FROM calendar_connections WHERE id = ?`, [h.connId]);
            expect(row.refresh_token_enc).toBeNull();
            expect(row.access_token_enc).toBeNull();
            expect(await channels(h)).toHaveLength(0);
            expect(await reauthNotes(h.host)).toBe(1);
            expect((await bookingRow(b.id)).status).toBe("confirmed");
            // the connection list says so, and the cron leaves the calendar alone
            const list = await app.inject({ method: "GET", url: "/api/v1/calendar/connections", headers: { "x-test-user": h.host, "x-workspace-id": h.ws } });
            const body = JSON.parse(list.body).data.connections.find((c: any) => c.id === h.connId);
            expect(body).toMatchObject({ status: "revoked", needs_reconnect: true, sync_status: "needs_reconnect" });
            expect(body).not.toHaveProperty("access_token");
            const before = google.requests.length;
            await HEALTH.runCalendarSyncCron({});
            expect(google.requests.length).toBe(before);
            // a second failure the same day sends no second notice
            await sync(h);
            expect(await reauthNotes(h.host)).toBe(1);

            // reconnect: new grant, hooks restart the sync from scratch
            const again = await connect(h.ws, h.host, h.email);
            expect(again.connId).toBe(h.connId);
            const afterReconnect = await state(h);
            expect(afterReconnect).toMatchObject({ status: "pending", sync_token: null, reauth_notified_at: null });
            const ok = await sync(h);
            expect(ok).toMatchObject({ status: "ok", full: true });
            expect((await mirrorRows(h)).filter((r) => r.external_event_id.startsWith("rv")).length).toBe(3);
        });
    });

    // ── tenancy ──────────────────────────────────────────────────────────────────────────────────────────────────

    describe("tenancy", () => {
        it("every row is workspace scoped: the same Google event id in two workspaces never mixes, and a sync touches only its own", async () => {
            const a = await newHost();
            const b = await newHost({ ws: WS2 });
            const when = Date.now() + 3 * DAY;
            google.seedEvent(a.email, { id: "same1aa", start: at(when), end: at(when + HOUR) });
            google.seedEvent(b.email, { id: "same1aa", start: at(when + 5 * HOUR), end: at(when + 6 * HOUR) });
            await sync(a);
            expect((await mirrorRows(a)).length).toBe(1);
            expect((await mirrorRows(b)).length).toBe(0);
            await sync(b);
            expect(iso((await mirrorRows(a))[0].starts_at)).toBe(at(when));
            expect(iso((await mirrorRows(b))[0].starts_at)).toBe(at(when + 5 * HOUR));
            expect(await STATE.loadTarget(WS2, a.calId)).toBeNull();
            expect(await STATE.getState(WS2, a.calId)).toBeNull();
            expect(await sync({ ...a, ws: WS2 })).toEqual({ status: "skipped", reason: "no_calendar" });
        });

        it("the external-events route: members see their own calendars with titles only when opted in, admins see others as busy blocks, foreign hosts and workspaces see nothing", async () => {
            const a = await newHost();
            const other = await newHost();
            const foreign = await newHost({ ws: WS2 });
            const when = Date.now() + 3 * DAY;
            await CONN.updateCalendar({ workspaceId: a.ws, userId: a.host, role: "member" }, a.calId, { show_titles: true });
            google.seedEvent(a.email, { start: at(when), end: at(when + HOUR), summary: "Mine" });
            google.seedEvent(other.email, { start: at(when + 2 * HOUR), end: at(when + 3 * HOUR), summary: "Theirs" });
            google.seedEvent(foreign.email, { start: at(when + 4 * HOUR), end: at(when + 5 * HOUR), summary: "Elsewhere" });
            await sync(a);
            await sync(other);
            await sync(foreign);
            const q = `from=${encodeURIComponent(at(when - DAY))}&to=${encodeURIComponent(at(when + 2 * DAY))}`;
            const get = async (user: string, ws: string, extra = "") => {
                const r = await app.inject({ method: "GET", url: `/api/v1/calendar/external-events?${q}${extra}`, headers: { "x-test-user": user, "x-workspace-id": ws } });
                return { code: r.statusCode, body: JSON.parse(r.body) };
            };
            await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'member', 'api')`, [WS, a.host]);
            const mine = await get(a.host, WS);
            expect(mine.code).toBe(200);
            expect(mine.body.data.events.map((e: any) => e.title)).toEqual(["Mine"]);
            expect(mine.body.data.events.every((e: any) => e.is_mine)).toBe(true);
            const peek = await get(a.host, WS, `&host_user_id=${other.host}`);
            expect(peek.body.data.events).toEqual([]);
            const admins = await get("u-k3-admin", WS);
            expect(admins.body.data.events).toHaveLength(2);
            expect(admins.body.data.events.map((e: any) => e.title)).toEqual([null, null]);
            const onlyOther = await get("u-k3-admin", WS, `&host_user_id=${other.host}`);
            expect(onlyOther.body.data.events).toHaveLength(1);
            expect(JSON.stringify(admins.body)).not.toContain("Theirs");
            expect(JSON.stringify(admins.body)).not.toContain("Elsewhere");
            expect((await get("u-k3-admin", WS2)).code).toBe(403); // not a member of the other workspace
            const crossWs = await get("u-k3-admin2", WS2);
            expect(crossWs.code).toBe(200);
            expect(crossWs.body.data.events.map((e: any) => e.owner_user_id)).toEqual([foreign.host]);
            expect(JSON.stringify(crossWs.body)).not.toContain(a.host);
            expect((await app.inject({ method: "GET", url: `/api/v1/calendar/external-events?${q}`, headers: {} })).statusCode).toBe(401);
            expect((await get("u-k3-admin", WS, "&bogus=1")).code).toBe(400);
            const wide = await app.inject({ method: "GET", url: `/api/v1/calendar/external-events?from=${encodeURIComponent(at(when))}&to=${encodeURIComponent(at(when + 90 * DAY))}`, headers: { "x-test-user": "u-k3-admin", "x-workspace-id": WS } });
            expect(wide.statusCode).toBe(400);
        });

        it("a channel row names its own workspace: a notification for it can never be used against another workspace's calendar", async () => {
            const a = await newHost();
            const b = await newHost({ ws: WS2 });
            const [chA] = await channels(a);
            expect(chA.workspace_id).toBe(a.ws);
            expect(chA.calendar_id).toBe(a.calId);
            const [chB] = await channels(b);
            expect(chB.channel_id).not.toBe(chA.channel_id);
        });
    });

    // ── connection routes ────────────────────────────────────────────────────────────────────────────────────────

    describe("connection routes (additive sync fields)", () => {
        const call = (method: string, url: string, user: string, ws: string, body?: any) =>
            app.inject({ method, url, headers: { "x-test-user": user, "x-workspace-id": ws, ...(body ? { "content-type": "application/json" } : {}) }, payload: body ? JSON.stringify(body) : undefined });

        it("lists sync_status and last_synced_at on connections and calendars through the whole life of a sync", async () => {
            const h = await newHost({ sync: false });
            let res = await call("GET", "/api/v1/calendar/connections", h.host, h.ws);
            expect(res.statusCode).toBe(200);
            let conn = JSON.parse(res.body).data.connections[0];
            expect(conn).toMatchObject({ sync_status: "pending", last_synced_at: null, sync_error: null });
            await sync(h);
            res = await call("GET", "/api/v1/calendar/connections", h.host, h.ws);
            conn = JSON.parse(res.body).data.connections[0];
            expect(conn.sync_status).toBe("ok");
            expect(Math.abs(Date.parse(conn.last_synced_at) - Date.now())).toBeLessThan(60_000);
            const cals = JSON.parse((await call("GET", `/api/v1/calendar/connections/${h.connId}/calendars`, h.host, h.ws)).body).data.calendars;
            expect(cals[0]).toMatchObject({ sync_status: "ok", watching: true, show_titles: false, selected_for_availability: true });
            // every field of the earlier contract is still there
            expect(Object.keys(conn)).toEqual(expect.arrayContaining(["id", "provider", "account_email", "status", "needs_reconnect", "scopes", "last_error", "connected_at", "user_id", "is_mine", "calendar_count"]));
            // a failing sync shows its error code, never Google's text
            google.failNext((r: any) => /\/events$/.test(r.path), { status: 500, reason: "backendError", body: { error: { code: 500, message: "SECRET EVENT TEXT" } } }, 100);
            await sync(h);
            res = await call("GET", "/api/v1/calendar/connections", h.host, h.ws);
            conn = JSON.parse(res.body).data.connections[0];
            expect(conn).toMatchObject({ sync_status: "error", sync_error: "provider_unavailable" });
            expect(res.body).not.toContain("SECRET EVENT TEXT");
        });

        it("'sync now' asks for a sync, overrides a backoff, belongs to the owner only, and a revoked connection says reconnect", async () => {
            const h = await newHost();
            await execute(`UPDATE calendar_sync_state SET status = 'error', next_attempt_at = NOW(3) + INTERVAL 20 MINUTE, sync_requested_at = NULL WHERE calendar_id = ?`, [h.calId]);
            const res = await call("POST", `/api/v1/calendar/connections/${h.connId}/sync`, h.host, h.ws);
            expect(res.statusCode).toBe(200);
            expect(JSON.parse(res.body).data).toEqual({ requested: 1, needs_reconnect: false });
            const st = await state(h);
            expect(st.next_attempt_at).toBeNull();
            expect(st.sync_requested_at).not.toBeNull();
            expect((await call("POST", `/api/v1/calendar/connections/${h.connId}/sync`, "u-k3-admin", h.ws)).statusCode).toBe(404);
            expect((await call("POST", `/api/v1/calendar/connections/${h.connId}/sync`, h.host, WS2)).statusCode).toBe(403);
            expect((await call("POST", `/api/v1/calendar/connections/${h.connId}/sync`, "u-k3-admin2", WS2)).statusCode).toBe(404);
            await execute(`UPDATE calendar_connections SET status = 'revoked' WHERE id = ?`, [h.connId]);
            expect(JSON.parse((await call("POST", `/api/v1/calendar/connections/${h.connId}/sync`, h.host, h.ws)).body).data).toEqual({ requested: 0, needs_reconnect: true });
        });

        it("PATCH accepts show_titles alone and still refuses unknown fields", async () => {
            const h = await newHost();
            const ok = await call("PATCH", `/api/v1/calendar/calendars/${h.calId}`, h.host, h.ws, { show_titles: true });
            expect(ok.statusCode).toBe(200);
            expect(JSON.parse(ok.body).data.calendar.show_titles).toBe(true);
            expect((await call("PATCH", `/api/v1/calendar/calendars/${h.calId}`, h.host, h.ws, { show_titles: true, extra: 1 })).statusCode).toBe(400);
            expect((await call("PATCH", `/api/v1/calendar/calendars/${h.calId}`, h.host, h.ws, {})).statusCode).toBe(400);
            expect((await call("PATCH", `/api/v1/calendar/calendars/${h.calId}`, "u-k3-admin", h.ws, { show_titles: true })).statusCode).toBe(404);
        });
    });

    // ── the slot engine and the mirror ───────────────────────────────────────────────────────────────────────────

    describe("slot engine fallback to the mirror", () => {
        const week = (now: number) => ({ from: now + 2 * HOUR, to: now + 12 * DAY });

        it("when free/busy is unreachable, a fresh mirror still blocks the time; slots are marked degraded and say where they came from", async () => {
            const h = await newHost();
            const now = Date.now();
            const first = (await SL.computeSlots({ workspaceId: h.ws, host: h.host, meetingType: h.mt, ...week(now), attendeeTimezone: "Europe/Berlin", now })).slots[0];
            const s = Date.parse(first.starts_at);
            google.seedEvent(h.email, { start: at(s), end: at(s + HOUR) });
            await sync(h);
            BC.clearBusyCache();
            google.failNext((r: any) => r.path === "/freeBusy", { status: 500, reason: "backendError" }, 100);
            const res = await SL.computeSlots({ workspaceId: h.ws, host: h.host, meetingType: h.mt, ...week(now), attendeeTimezone: "Europe/Berlin", now, bypassCache: true });
            expect(res).toMatchObject({ mode: "slots", provider_degraded: true, degraded_reason: "provider_error", degraded_source: "mirror" });
            expect(res.slots.some((x: any) => Date.parse(x.starts_at) >= s && Date.parse(x.starts_at) < s + HOUR)).toBe(false);
            expect(res.slots.length).toBeGreaterThan(0);
        });

        it("a stale or missing mirror is not used: the answer is degraded without a source, as before", async () => {
            const h = await newHost();
            const now = Date.now();
            const first = (await SL.computeSlots({ workspaceId: h.ws, host: h.host, meetingType: h.mt, ...week(now), attendeeTimezone: "Europe/Berlin", now })).slots[0];
            const s = Date.parse(first.starts_at);
            google.seedEvent(h.email, { start: at(s), end: at(s + HOUR) });
            await sync(h);
            await ageSync(h, 45);
            BC.clearBusyCache();
            google.failNext((r: any) => r.path === "/freeBusy", { status: 500, reason: "backendError" }, 100);
            const res = await SL.computeSlots({ workspaceId: h.ws, host: h.host, meetingType: h.mt, ...week(now), attendeeTimezone: "Europe/Berlin", now, bypassCache: true });
            expect(res).toMatchObject({ provider_degraded: true, degraded_reason: "provider_error" });
            expect(res.degraded_source).toBeUndefined();
            expect(res.slots.some((x: any) => Date.parse(x.starts_at) === s)).toBe(true);
            // not ok at all: no mirror either
            await ageSync(h, 1);
            await execute(`UPDATE calendar_sync_state SET status = 'error' WHERE calendar_id = ?`, [h.calId]);
            BC.clearBusyCache();
            google.failNext((r: any) => r.path === "/freeBusy", { status: 500, reason: "backendError" }, 100);
            const none = await SL.computeSlots({ workspaceId: h.ws, host: h.host, meetingType: h.mt, ...week(now), attendeeTimezone: "Europe/Berlin", now, bypassCache: true });
            expect(none.degraded_source).toBeUndefined();
        });

        it("when free/busy works the mirror is not consulted, and a booking is still confirmed only against fresh free/busy", async () => {
            const h = await newHost();
            const now = Date.now();
            const slots = (await SL.computeSlots({ workspaceId: h.ws, host: h.host, meetingType: h.mt, ...week(now), attendeeTimezone: "Europe/Berlin", now })).slots;
            const slot = slots[0];
            const s = Date.parse(slot.starts_at);
            await sync(h); // the mirror knows nothing about the next event
            google.seedEvent(h.email, { start: at(s), end: at(s + HOUR) }); // appears in Google after the last sync
            BC.clearBusyCache();
            const fresh = await SL.computeSlots({ workspaceId: h.ws, host: h.host, meetingType: h.mt, ...week(now), attendeeTimezone: "Europe/Berlin", now, bypassCache: true });
            expect(fresh.provider_degraded).toBe(false);
            expect(fresh.slots.some((x: any) => Date.parse(x.starts_at) === s)).toBe(false); // free/busy is the truth
            // confirm with free/busy down: the slot token was signed earlier, the mirror says free, but the booking must not be confirmed on cached data
            google.failNext((r: any) => r.path === "/freeBusy", { status: 500, reason: "backendError" }, 100);
            const res = await B.createBooking(h.ws, {
                meetingTypeId: h.mt.id, startsAt: slot.starts_at, attendeeName: "Jane", attendeeEmail: null, attendeeTimezone: "Europe/Berlin", source: "manual",
                idempotencyKey: `k-${randomUUID()}`, offeredSlotToken: slot.slot_token, actor: { type: "user", id: "u-k3-admin" },
            });
            expect(res.booking.status).toBe("needs_attention");
            expect(res.booking.status_reason).toBe("provider_unverified");
        });
    });
});
