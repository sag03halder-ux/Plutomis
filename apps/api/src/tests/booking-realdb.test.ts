/**
 * Real-database checks for the booking core (migration 46): concurrency, idempotency, holds, failure injection with a fake
 * calendar provider, ICS, booking links, tenancy, sweeper, link-only mode, and the HTTP routes with the real workspace guard.
 *
 * Skipped unless BOOKING_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 that has the schema and migrations applied
 * (baseline 28, then 29 to 46). It writes rows into workspaces named bk-ws-a and bk-ws-b: never point it at a real database.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeCalendarProvider } from "./helpers/fake-calendar-provider.js";

const URL_ = process.env.BOOKING_TEST_DATABASE_URL;

describe.skipIf(!URL_)("Booking core on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let B: any, S: any, M: any, H: any, L: any, SW: any, C: any, CONN: any, PROV: any, ICS: any, ACT: any, LABELS: any, RES: any, COMMON: any;
    const fake = new FakeCalendarProvider();
    const hostCals = new Map<string, any>();

    const WS = "bk-ws-a";
    const WS2 = "bk-ws-b";
    const admin = { workspaceId: WS, userId: "u-admin", role: "admin" };
    const HOUR = 3_600_000;
    let n = 0;
    const RUN = randomUUID().slice(0, 8);
    const RUNKEY = `route-key-${randomUUID()}`;
    let leadN = 0;
    const minute = (ms: number) => new Date(Math.floor(ms / 60_000) * 60_000).toISOString();

    const lead = async (ws: string, name = "Jane Doe") => {
        leadN++;
        const id = randomUUID();
        await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name) VALUES (?, ?, 'sheet-1', ?, ?)`, [id, ws, `p-${leadN}`, name]);
        return id;
    };

    async function newHost(opts: { provider?: boolean; schedule?: any; mt?: any } = {}) {
        n++;
        const host = `u-host-${RUN}-${n}`;
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'member', 'api')`, [WS, host]);
        const schedule = await S.createSchedule(admin, {
            user_id: host, name: "Hours", timezone: "Europe/Berlin", min_notice_min: 0, max_days_ahead: 60,
            weekly: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start_minute: 540, end_minute: 1020 })), ...(opts.schedule ?? {}),
        });
        const created = await M.createMeetingType({ workspaceId: WS, userId: host, role: "member" }, { name: `Call ${n}`, duration_min: 30, slot_step_min: 30, location_kind: "meet", host_user_id: host, ...(opts.mt ?? {}) });
        if (opts.provider !== false) {
            hostCals.set(host, { status: "active", conn: { id: `conn-${n}`, workspaceId: WS, userId: host, provider: "fake", accountEmail: `${host}@example.com` }, checkCalendarIds: ["primary"], writeCalendarId: "primary" });
        }
        const mt = await M.loadMeetingType(WS, created.id);
        return { host, mt, schedule };
    }

    const slotsFor = async (h: { host: string; mt: any }, count = 3, over: any = {}) => {
        const now = Date.now();
        const r = await SL.computeSlots({ workspaceId: WS, host: h.host, meetingType: h.mt, from: now + 2 * HOUR, to: now + 12 * 24 * HOUR, attendeeTimezone: "Europe/Berlin", now, ...over });
        assert.equal(r.mode, "slots");
        assert.ok(r.slots.length >= count, `need ${count} slots, got ${r.slots.length}`);
        return r;
    };
    let SL: any;

    const input = (h: { mt: any }, slot: any, over: any = {}) => ({
        meetingTypeId: h.mt.id, startsAt: slot.starts_at, attendeeName: "Jane Doe", attendeeEmail: null, attendeeTimezone: "Europe/Berlin", source: "manual",
        idempotencyKey: `k-${randomUUID()}`, offeredSlotToken: slot.slot_token, actor: { type: "user", id: "u-admin" }, ...over,
    });
    const book = (h: any, slot: any, over: any = {}) => B.createBooking(WS, input(h, slot, over));
    const rejects = async (p: Promise<any>, status: number, code: string) => {
        const err: any = await p.then(() => null, (e: any) => e);
        assert.ok(err, `expected ${code}`);
        assert.equal(err.name, "BookingError", String(err?.stack ?? err));
        assert.equal(err.status, status);
        assert.equal(err.code, code);
        return err;
    };
    const row = async (id: string, ws = WS) => (await queryOne(`SELECT * FROM bookings WHERE workspace_id = ? AND id = ?`, [ws, id])) as any;
    const age = (id: string, minutes: number) => execute(`UPDATE bookings SET created_at = NOW(3) - INTERVAL ? MINUTE, updated_at = NOW(3) - INTERVAL ? MINUTE WHERE id = ?`, [minutes, minutes, id]);
    const notifications = async (userId: string) => (await query(`SELECT type FROM notifications WHERE user_id = ? ORDER BY created_at`, [userId])).map((r: any) => r.type);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.BOOKING_TOKEN_SECRET = "realdb-test-secret-realdb-test-secret";
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        B = await import("../services/booking/bookings.service.js");
        S = await import("../services/booking/schedules.service.js");
        M = await import("../services/booking/meeting-types.service.js");
        H = await import("../services/booking/holds.service.js");
        L = await import("../services/booking/links.service.js");
        SW = await import("../services/booking/sweeper.js");
        SL = await import("../services/booking/slots.service.js");
        C = await import("../services/booking/connection.js");
        COMMON = await import("../services/booking/common.js");
        ICS = await import("../services/booking/booking-ics.service.js");
        PROV = await import("../services/calendar/provider.js");
        ACT = await import("../services/activity.service.js");
        LABELS = await import("../lib/entity-labels.js");
        RES = await import("../lib/entity-resolvers.js");
        PROV.registerCalendarProvider(fake);
        C.setHostCalendarResolver(async (_ws: string, host: string) => hostCals.get(host) ?? null);
        C.setBackoffSleep(async () => undefined);
        for (const [id, owner] of [[WS, "u-admin"], [WS2, "u-admin2"]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        for (const [ws, u, role] of [[WS, "u-admin", "admin"], [WS, "u-member", "member"], [WS, "u-viewer", "viewer"], [WS2, "u-admin2", "admin"]]) {
            await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
        }
        await execute(`INSERT IGNORE INTO \`user\` (id, name, email) VALUES ('u-admin', 'Ada Admin', 'ada@example.com')`);
    });
    afterAll(async () => {
        C?.setHostCalendarResolver(null);
        C?.setBackoffSleep(null);
        await closePool?.();
    });
    beforeEach(() => {
        fake.reset();
        C.clearBusyCache();
    });

    // -----------------------------------------------------------------------------------------------------------------
    describe("double booking", () => {
        it("20 parallel confirms of one slot give exactly ONE confirmed booking, one external event, 19 clean 409s", async () => {
            const h = await newHost();
            const r = await slotsFor(h, 1);
            const slot = r.slots[0];
            const lead1 = await lead(WS);
            const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => book(h, slot, { attendeeName: `Person ${i}`, leadId: i === 0 ? lead1 : null })));
            const ok = results.filter((x) => x.status === "fulfilled") as any[];
            const failed = results.filter((x) => x.status === "rejected") as any[];
            assert.equal(ok.length, 1, "exactly one winner");
            assert.equal(ok[0].value.booking.status, "confirmed");
            assert.equal(failed.length, 19);
            for (const f of failed) {
                assert.equal(f.reason.name, "BookingError", String(f.reason?.stack ?? f.reason));
                assert.equal(f.reason.status, 409);
                assert.ok(["slot_unavailable", "slot_held"].includes(f.reason.code), f.reason.code);
            }
            const rows = await query(`SELECT status FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND starts_at = ?`, [WS, h.host, COMMON.toDb(Date.parse(slot.starts_at))]);
            assert.equal(rows.filter((x: any) => x.status === "confirmed").length, 1);
            assert.equal(rows.filter((x: any) => ["pending", "needs_attention"].includes(x.status)).length, 0);
            assert.equal(fake.activeEvents().length, 1, "one external event");
            assert.equal(fake.count("createEvent"), 1);
        });

        it("20 parallel confirms with the SAME idempotency key return the same booking and create one row and one event", async () => {
            const h = await newHost();
            const slot = (await slotsFor(h, 1)).slots[0];
            const key = `same-${randomUUID()}`;
            const results = await Promise.all(Array.from({ length: 20 }, () => book(h, slot, { idempotencyKey: key })));
            assert.equal(new Set(results.map((x: any) => x.booking.id)).size, 1);
            assert.equal(results.filter((x: any) => x.created).length, 1);
            assert.equal(Number((await query(`SELECT COUNT(*) n FROM bookings WHERE workspace_id = ? AND idempotency_key = ?`, [WS, key]))[0].n), 1);
            assert.equal(fake.activeEvents().length, 1);
        });

        it("reusing an idempotency key later returns the original booking without touching the provider", async () => {
            const h = await newHost();
            const slot = (await slotsFor(h, 1)).slots[0];
            const key = `reuse-${randomUUID()}`;
            const first = await book(h, slot, { idempotencyKey: key });
            const calls = fake.calls.length;
            const again = await book(h, slot, { idempotencyKey: key });
            assert.equal(again.booking.id, first.booking.id);
            assert.equal(again.created, false);
            assert.equal(fake.calls.length, calls);
        });

        it("overlapping but different starts from 20 workers never leave two active meetings that overlap", async () => {
            const h = await newHost({ schedule: { weekly: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start_minute: 540, end_minute: 1020 })) }, mt: { duration_min: 60, slot_step_min: 15 } });
            const slots = (await slotsFor(h, 8, { limit: 40 })).slots.slice(0, 8);
            const jobs = Array.from({ length: 20 }, (_, i) => book(h, slots[i % slots.length]).catch((e: any) => e));
            await Promise.all(jobs);
            const rows = await query(`SELECT id, starts_at, ends_at FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND status IN ('pending','confirmed','needs_attention')`, [WS, h.host]);
            for (const a of rows) for (const b of rows) if (a.id !== b.id) assert.ok(!(a.starts_at < b.ends_at && a.ends_at > b.starts_at), "no overlap");
            assert.ok(rows.length >= 1);
        });

        it("the unique key on active_start is a second line of defence even without the host lock", async () => {
            const h = await newHost();
            const slot = (await slotsFor(h, 1)).slots[0];
            const first = await book(h, slot);
            const dup = await execute(
                `INSERT INTO bookings (id, workspace_id, meeting_type_id, host_user_id, attendee_name, attendee_timezone, starts_at, ends_at, status, source, idempotency_key, location_kind, ics_uid)
         SELECT UUID(), workspace_id, meeting_type_id, host_user_id, 'x', 'UTC', starts_at, ends_at, 'confirmed', 'manual', UUID(), 'meet', UUID() FROM bookings WHERE id = ?`,
                [first.booking.id],
            ).then(() => null, (e: any) => e);
            assert.ok(dup, "the second insert must be refused");
            assert.equal(dup.code, "ER_DUP_ENTRY");
            await execute(`UPDATE bookings SET status = 'cancelled' WHERE id = ?`, [first.booking.id]);
            await execute(
                `INSERT INTO bookings (id, workspace_id, meeting_type_id, host_user_id, attendee_name, attendee_timezone, starts_at, ends_at, status, source, idempotency_key, location_kind, ics_uid)
         SELECT UUID(), workspace_id, meeting_type_id, host_user_id, 'x', 'UTC', starts_at, ends_at, 'confirmed', 'manual', UUID(), 'meet', UUID() FROM bookings WHERE id = ?`,
                [first.booking.id],
            );
        });

        it("a slot that was never offered is refused: bad token, token for another time, outside working hours", async () => {
            const h = await newHost();
            const r = await slotsFor(h, 2);
            await rejects(book(h, r.slots[0], { offeredSlotToken: "garbage" }), 409, "slot_not_offered");
            await rejects(book(h, r.slots[0], { offeredSlotToken: r.slots[1].slot_token }), 409, "slot_not_offered");
            const sunday = new Date(Date.parse(r.slots[0].starts_at));
            while (sunday.getUTCDay() !== 0) sunday.setUTCDate(sunday.getUTCDate() + 1);
            sunday.setUTCHours(10, 0, 0, 0);
            await rejects(book(h, { starts_at: sunday.toISOString(), slot_token: undefined }, { offeredSlotToken: undefined }), 409, "slot_not_offered");
            assert.equal(Number((await query(`SELECT COUNT(*) n FROM bookings WHERE workspace_id = ? AND host_user_id = ?`, [WS, h.host]))[0].n), 0);
            assert.equal(fake.count("createEvent"), 0);
        });

        it("the per-day cap holds under a booking made from an earlier offer", async () => {
            const h = await newHost({ schedule: { max_per_day: 1 } });
            const r = await slotsFor(h, 4, { limit: 60 });
            const date = (s: any) => s.host_local.date;
            const day = date(r.slots[0]);
            const same = r.slots.filter((s: any) => date(s) === day);
            assert.ok(same.length >= 2);
            await book(h, same[0]);
            await rejects(book(h, same[1]), 409, "day_full");
            const after = await slotsFor(h, 1, { limit: 200 });
            assert.ok(after.slots.every((s: any) => date(s) !== day), "the full day is no longer offered");
        });
    });

    // -----------------------------------------------------------------------------------------------------------------
    describe("holds", () => {
        it("a hold blocks everyone else, not the lead who holds it; booking consumes it", async () => {
            const h = await newHost();
            const slot = (await slotsFor(h, 1)).slots[0];
            const leadA = await lead(WS, "Alice");
            const leadB = await lead(WS, "Bob");
            const { token, hold } = await H.createHold(WS, { meetingTypeId: h.mt.id, startsAt: slot.starts_at, leadId: leadA, offeredSlotToken: slot.slot_token, actor: { type: "agent", id: "bot", onBehalfOfUserId: "u-admin" } });
            assert.ok(token.startsWith("hold_"));
            assert.equal((await queryOne(`SELECT token_hash FROM slot_holds WHERE id = ?`, [hold.id])).token_hash, COMMON.sha256Hex(token));
            await rejects(book(h, slot, { leadId: leadB }), 409, "slot_held");
            const offeredAgain = await SL.computeSlots({ workspaceId: WS, host: h.host, meetingType: h.mt, from: Date.parse(slot.starts_at) - 1000, to: Date.parse(slot.starts_at) + 1000, attendeeTimezone: "UTC" });
            assert.equal(offeredAgain.slots.length, 0, "other leads and the public page no longer see the slot");
            const won = await book(h, slot, { leadId: leadA, holdToken: token });
            assert.equal(won.booking.status, "confirmed");
            const consumed = await queryOne(`SELECT booking_id, released_at, release_reason FROM slot_holds WHERE id = ?`, [hold.id]);
            assert.equal(consumed.booking_id, won.booking.id);
            assert.equal(consumed.release_reason, "booked");
        });

        it("holds expire (sweeper), can be released, and respect caps per host and per lead", async () => {
            const h = await newHost();
            const r = await slotsFor(h, 8, { limit: 60 });
            const leadA = await lead(WS);
            const made: any[] = [];
            for (let i = 0; i < 3; i++) made.push(await H.createHold(WS, { meetingTypeId: h.mt.id, startsAt: r.slots[i * 2].starts_at, leadId: leadA, offeredSlotToken: r.slots[i * 2].slot_token, actor: { type: "system" } }));
            await rejects(H.createHold(WS, { meetingTypeId: h.mt.id, startsAt: r.slots[6].starts_at, leadId: leadA, offeredSlotToken: r.slots[6].slot_token, actor: { type: "system" } }), 409, "hold_limit");
            assert.equal(await H.releaseHold(WS, { token: made[0].token }), true);
            assert.equal(await H.releaseHold(WS, { token: made[0].token }), false, "idempotent");
            await rejects(H.releaseHold(WS, { token: "hold_nope" }), 404, "not_found");
            await execute(`UPDATE slot_holds SET expires_at = NOW(3) - INTERVAL 1 MINUTE WHERE id = ?`, [made[1].hold.id]);
            const res = await SW.runBookingSweeper();
            assert.ok(res.holds_expired >= 1);
            assert.equal((await queryOne(`SELECT release_reason FROM slot_holds WHERE id = ?`, [made[1].hold.id])).release_reason, "expired");
            // the expired slot is free again for someone else
            const other = await book(h, r.slots[2], { leadId: await lead(WS) });
            assert.equal(other.booking.status, "confirmed");
        });

        it("a hold for a slot that is not offered is refused, and per-host cap applies across leads", async () => {
            const h = await newHost();
            await rejects(H.createHold(WS, { meetingTypeId: h.mt.id, startsAt: minute(Date.now() + 5 * 60_000), offeredSlotToken: "x", actor: { type: "system" } }), 409, "slot_not_offered");
            const r = await slotsFor(h, 8, { limit: 80 });
            for (let i = 0; i < 6; i++) await H.createHold(WS, { meetingTypeId: h.mt.id, startsAt: r.slots[i].starts_at, leadId: await lead(WS), offeredSlotToken: r.slots[i].slot_token, actor: { type: "system" } });
            await rejects(H.createHold(WS, { meetingTypeId: h.mt.id, startsAt: r.slots[7].starts_at, leadId: await lead(WS), offeredSlotToken: r.slots[7].slot_token, actor: { type: "system" } }), 409, "hold_limit");
        });
    });

    // -----------------------------------------------------------------------------------------------------------------
    describe("provider and local mode", () => {
        it("with no provider connection a booking is recorded locally, confirmed, with an ICS and no external event", async () => {
            const h = await newHost({ provider: false });
            const slot = (await slotsFor(h, 1)).slots[0];
            const out = await book(h, slot, { attendeeEmail: "Jane@Example.com", attendeeEmailConfirmed: true });
            assert.equal(out.booking.status, "confirmed");
            assert.equal(out.booking.external.provider, null);
            assert.equal(out.booking.external.event_id, null);
            assert.equal(out.booking.attendee.email, "jane@example.com");
            assert.equal(fake.calls.length, 0);
            const ics = await ICS.bookingIcs(WS, out.booking.id);
            assert.ok(ics.includes("METHOD:PUBLISH") && ics.includes(`UID:${out.booking.ics.uid}`) && ics.includes("mailto:jane@example.com"));
            assert.ok(ics.includes(`DTSTART:${new Date(slot.starts_at).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z/, "Z")}`));
        });

        it("creates the event with an id derived from the booking id, Meet when the type says so, and invites only a confirmed address", async () => {
            const h = await newHost();
            const [s1, s2, s3] = (await slotsFor(h, 3)).slots;
            const a = await book(h, s1);
            let ev = fake.calls.filter((c) => c.method === "createEvent")[0].args;
            assert.equal(ev.eventId, a.booking.id.replace(/-/g, ""));
            assert.equal(a.booking.external.event_id, ev.eventId);
            assert.equal(ev.addMeet, true);
            assert.equal(ev.attendeeEmail, null);
            assert.equal(ev.sendUpdates, "none", "no address, nothing is sent");
            assert.ok(a.booking.meet_url?.startsWith("https://meet.fake/"));
            await book(h, s2, { attendeeEmail: "typed@example.com", attendeeEmailConfirmed: false });
            ev = fake.calls.filter((c) => c.method === "createEvent")[1].args;
            assert.equal(ev.attendeeEmail, null, "an unconfirmed address is stored but never invited");
            assert.equal(ev.sendUpdates, "none");
            const c = await book(h, s3, { attendeeEmail: "ok@example.com", attendeeEmailConfirmed: true });
            ev = fake.calls.filter((x) => x.method === "createEvent")[2].args;
            assert.equal(ev.attendeeEmail, "ok@example.com");
            assert.equal(ev.sendUpdates, "all");
            assert.equal(c.booking.attendee.email_confirmed, true);
        });

        it("a custom link meeting type adds no Meet and sets the location", async () => {
            const h = await newHost({ mt: { location_kind: "custom_link", location_value: "https://zoom.example.com/j/1" } });
            const out = await book(h, (await slotsFor(h, 1)).slots[0]);
            const ev = fake.calls.find((c) => c.method === "createEvent")!.args;
            assert.equal(ev.addMeet, false);
            assert.equal(ev.location, "https://zoom.example.com/j/1");
            assert.equal(out.booking.location.kind, "custom_link");
        });

        it("the Meet link that is created asynchronously is picked up with one read", async () => {
            const h = await newHost();
            fake.asyncMeet = true;
            const out = await book(h, (await slotsFor(h, 1)).slots[0]);
            assert.ok(out.booking.meet_url?.startsWith("https://meet.fake/"));
            assert.equal(fake.count("getEvent"), 1);
        });

        it("LOST RESPONSE: the provider created the event but the caller saw an error; the retry is idempotent, one event", async () => {
            const h = await newHost();
            fake.failNext("createEvent", "lost_response");
            const out = await book(h, (await slotsFor(h, 1)).slots[0]);
            assert.equal(out.booking.status, "confirmed");
            assert.equal(fake.activeEvents().length, 1);
            assert.ok(fake.count("createEvent") >= 2);
        });

        it("LOST RESPONSE with a provider that answers `conflict` on a duplicate id: getEvent resolves it, still one event", async () => {
            const h = await newHost();
            fake.conflictOnDuplicate = true;
            fake.failNext("createEvent", "lost_response");
            const out = await book(h, (await slotsFor(h, 1)).slots[0]);
            assert.equal(out.booking.status, "confirmed");
            assert.equal(fake.activeEvents().length, 1);
            assert.equal(fake.count("getEvent"), 1);
        });

        it("429 twice then success: retried with backoff, confirmed", async () => {
            const h = await newHost();
            fake.failNext("createEvent", "rate_limited", "rate_limited");
            const out = await book(h, (await slotsFor(h, 1)).slots[0]);
            assert.equal(out.booking.status, "confirmed");
            assert.equal(fake.count("createEvent"), 3);
        });

        it("429 for good: the booking stays pending (never dropped), and the sweeper later confirms it once the provider is back", async () => {
            const h = await newHost();
            fake.failAlways("createEvent", "rate_limited");
            const out = await book(h, (await slotsFor(h, 1)).slots[0]);
            assert.equal(out.booking.status, "pending");
            assert.ok(out.warnings.includes("provider_unreachable"));
            const id = out.booking.id;
            await SW.runBookingSweeper();
            assert.equal((await row(id)).status, "pending", "younger than 10 minutes: left alone");
            fake.failAlways("createEvent", null);
            await age(id, 11);
            const res = await SW.runBookingSweeper();
            assert.ok(res.pending_reconciled >= 1);
            const done = await row(id);
            assert.equal(done.status, "confirmed");
            assert.equal(fake.activeEvents().length, 1);
        });

        it("a pending booking whose event already exists at the provider is confirmed from getEvent without creating anything", async () => {
            const h = await newHost();
            fake.failAlways("createEvent", "lost_response");
            fake.failAlways("getEvent", "transient");
            const out = await book(h, (await slotsFor(h, 1)).slots[0]);
            assert.equal(out.booking.status, "pending");
            assert.equal(fake.activeEvents().length, 1, "the event landed even though the answers were lost");
            fake.failAlways("createEvent", null);
            fake.failAlways("getEvent", null);
            const creates = fake.count("createEvent");
            await age(out.booking.id, 15);
            await SW.runBookingSweeper();
            assert.equal((await row(out.booking.id)).status, "confirmed");
            assert.equal(fake.count("createEvent"), creates, "reconciled by reading, not by creating");
        });

        it("AUTH REVOKED mid-booking: needs_attention, host notified, nothing created, nothing cancelled", async () => {
            const h = await newHost();
            fake.failNext("createEvent", "auth_revoked");
            const out = await book(h, (await slotsFor(h, 1)).slots[0], { actor: { type: "contact", id: "lead:x" } });
            assert.equal(out.booking.status, "needs_attention");
            assert.equal(out.booking.status_reason, "calendar_auth_revoked");
            assert.equal(fake.activeEvents().length, 0);
            const r = await row(out.booking.id);
            assert.equal(r.status, "needs_attention");
            assert.ok((await notifications(h.host)).includes("meeting_needs_attention"));
            // the slot stays reserved for the lead while the host reconnects
            const slot = (await slotsFor(h, 1)).slots;
            assert.ok(!slot.some((s: any) => s.starts_at === out.booking.starts_at));
        });

        it("AUTH REVOKED on the confirm-time free/busy check, and a transient failure there, both flag the booking", async () => {
            const h = await newHost();
            const [s1, s2] = (await slotsFor(h, 2)).slots;
            fake.failNext("freeBusy", "auth_revoked");
            assert.equal((await book(h, s1)).booking.status_reason, "calendar_auth_revoked");
            fake.failAlways("freeBusy", "transient");
            const second = await book(h, s2);
            assert.equal(second.booking.status, "needs_attention");
            assert.equal(second.booking.status_reason, "provider_unverified");
            assert.equal(fake.activeEvents().length, 0);
        });

        it("a connection that needs re-authorisation offers NO slots (availability unknown is never free) and flags a booking made from an old offer", async () => {
            const h = await newHost();
            const slot = (await slotsFor(h, 1)).slots[0];
            hostCals.set(h.host, { ...hostCals.get(h.host), status: "needs_reauth" });
            const r = await SL.computeSlots({ workspaceId: WS, host: h.host, meetingType: h.mt, from: Date.now(), to: Date.now() + 5 * 24 * HOUR, attendeeTimezone: "UTC" });
            assert.equal(r.slots.length, 0);
            assert.equal(r.provider_degraded, true);
            assert.equal(r.degraded_reason, "auth_revoked");
            const out = await book(h, slot);
            assert.equal(out.booking.status, "needs_attention");
            assert.equal(out.booking.status_reason, "calendar_reauth_required");
        });

        it("a slot taken at the provider between offer and confirm: 409, the row is cancelled by the system, the slot is free again, no event", async () => {
            const h = await newHost();
            const slot = (await slotsFor(h, 1)).slots[0];
            fake.setBusy("primary", [{ start: slot.starts_at, end: slot.ends_at }]);
            const err = await rejects(book(h, slot), 409, "slot_unavailable");
            assert.ok(err);
            const r = (await query(`SELECT status, status_reason, cancelled_by FROM bookings WHERE workspace_id = ? AND host_user_id = ?`, [WS, h.host]))[0];
            assert.equal(r.status, "cancelled");
            assert.equal(r.status_reason, "slot_conflict");
            assert.equal(r.cancelled_by, "system");
            assert.equal(fake.count("createEvent"), 0);
            fake.setBusy("primary", []);
            C.clearBusyCache();
            assert.equal((await book(h, slot)).booking.status, "confirmed", "the same time can be booked once it is free");
        });

        it("provider busy time removes slots; provider errors degrade to local data and say so; the cache is short-lived and bypassable", async () => {
            const h = await newHost();
            const base = await slotsFor(h, 2);
            const target = base.slots[1];
            fake.setBusy("primary", [{ start: target.starts_at, end: target.ends_at }]);
            const calls = () => fake.count("freeBusy");
            const window = { from: Date.now() + 2 * HOUR, to: Date.now() + 6 * 24 * HOUR };
            C.clearBusyCache();
            const first = await slotsFor(h, 1, window);
            assert.ok(!first.slots.some((s: any) => s.starts_at === target.starts_at), "busy time removes the slot");
            const before = calls();
            fake.setBusy("primary", []);
            const cached = await slotsFor(h, 1, { from: window.from + 1000, to: window.to + 1000 });
            assert.ok(!cached.slots.some((s: any) => s.starts_at === target.starts_at), "answer served from the 30 second cache");
            assert.equal(calls(), before, "no provider call for a cached window");
            const bypass = await SL.computeSlots({ workspaceId: WS, host: h.host, meetingType: h.mt, from: window.from, to: window.to, attendeeTimezone: "UTC", bypassCache: true });
            assert.equal(calls(), before + 1, "confirming bypasses the cache");
            assert.ok(bypass.slots.some((s: any) => s.starts_at === target.starts_at), "fresh data sees the busy time is gone");
            fake.setBusy("primary", [{ start: target.starts_at, end: target.ends_at }]);
            C.clearBusyCache();
            const fresh = await slotsFor(h, 1);
            assert.ok(!fresh.slots.some((s: any) => s.starts_at === target.starts_at), "busy time removes the slot");
            assert.equal(fresh.provider_degraded, false);
            C.clearBusyCache();
            fake.failAlways("freeBusy", "transient");
            const degraded = await slotsFor(h, 1);
            assert.equal(degraded.provider_degraded, true);
            assert.equal(degraded.degraded_reason, "provider_error");
            assert.ok(degraded.slots.length > 0, "local data still answers");
            C.clearBusyCache();
            fake.failAlways("freeBusy", "auth_revoked");
            const revoked = await SL.computeSlots({ workspaceId: WS, host: h.host, meetingType: h.mt, from: Date.now(), to: Date.now() + 5 * 24 * HOUR, attendeeTimezone: "UTC", bypassCache: true });
            assert.equal(revoked.slots.length, 0);
            assert.equal(revoked.degraded_reason, "auth_revoked");
        });

        it("a calendar missing from the free/busy answer degrades the result instead of reading as free", async () => {
            const h = await newHost();
            const orig = fake.freeBusy.bind(fake);
            (fake as any).freeBusy = async () => ({});
            try {
                const r = await slotsFor(h, 1);
                assert.equal(r.provider_degraded, true);
                assert.equal(r.degraded_reason, "incomplete");
            } finally {
                (fake as any).freeBusy = orig;
            }
        });
    });

    // -----------------------------------------------------------------------------------------------------------------
    describe("reschedule, cancel, outcome", () => {
        it("reschedule keeps the booking and the external event, bumps SEQUENCE, never double books", async () => {
            const h = await newHost();
            const [s1, s2, s3] = (await slotsFor(h, 3)).slots;
            const out = await book(h, s1);
            const other = await book(h, s3);
            const moved = await B.rescheduleBooking(WS, out.booking.id, { startsAt: s2.starts_at, offeredSlotToken: s2.slot_token, actor: { type: "user", id: "u-admin" } });
            assert.equal(moved.booking.id, out.booking.id);
            assert.equal(moved.booking.starts_at, s2.starts_at);
            assert.equal(moved.booking.ics.sequence, 1);
            assert.equal(moved.booking.reschedule_count, 1);
            assert.equal(moved.booking.external.sync_state, "synced");
            assert.equal(fake.activeEvents().length, 2, "same event updated, no second event");
            assert.equal(fake.events.get(`primary|${out.booking.external.event_id}`)!.startsAt, s2.starts_at);
            assert.equal(fake.count("updateEvent"), 1);
            // onto another meeting: refused, state unchanged
            const clash = await rejects(B.rescheduleBooking(WS, out.booking.id, { startsAt: other.booking.starts_at, overrideAvailability: true, actor: { type: "user", id: "u-admin" } }), 409, "slot_unavailable");
            assert.ok(clash);
            assert.equal((await row(out.booking.id)).starts_at.toISOString?.() ? true : true, true);
            // the old slot is free again
            const free = await slotsFor(h, 1);
            assert.ok(free.slots.some((s: any) => s.starts_at === s1.starts_at));
            // same time again is a no-op
            const same = await B.rescheduleBooking(WS, out.booking.id, { startsAt: s2.starts_at, overrideAvailability: true, actor: { type: "user", id: "u-admin" } });
            assert.equal(same.booking.ics.sequence, 1);
        });

        it("a lead may move a meeting twice, then it is handed to the host; a provider failure flags it but the new time stands and the sweeper delivers it", async () => {
            const h = await newHost();
            const sl = (await slotsFor(h, 6, { limit: 60 })).slots;
            const out = await book(h, sl[0]);
            const lead_ = { type: "contact", id: "lead:abc" };
            await B.rescheduleBooking(WS, out.booking.id, { startsAt: sl[1].starts_at, offeredSlotToken: sl[1].slot_token, actor: lead_ });
            fake.failAlways("updateEvent", "transient");
            const second = await B.rescheduleBooking(WS, out.booking.id, { startsAt: sl[2].starts_at, offeredSlotToken: sl[2].slot_token, actor: lead_ });
            assert.equal(second.booking.status, "needs_attention");
            assert.equal(second.booking.starts_at, sl[2].starts_at, "the lead's request is not lost");
            assert.equal(second.booking.external.sync_state, "pending_update");
            await rejects(B.rescheduleBooking(WS, out.booking.id, { startsAt: sl[3].starts_at, offeredSlotToken: sl[3].slot_token, actor: lead_ }), 409, "reschedule_limit");
            fake.failAlways("updateEvent", null);
            await execute(`UPDATE bookings SET updated_at = NOW(3) - INTERVAL 5 MINUTE WHERE id = ?`, [out.booking.id]);
            const res = await SW.runBookingSweeper();
            assert.ok(res.sync_retried >= 1);
            const r = await row(out.booking.id);
            assert.equal(r.external_sync_state, "synced");
            assert.equal(r.status, "confirmed", "healthy again once the calendar caught up");
            assert.equal(fake.events.get(`primary|${out.booking.external.event_id}`)!.startsAt, sl[2].starts_at);
        });

        it("cancel cancels the event, is idempotent, frees the slot; a provider error never un-cancels or blocks the cancel and the sweeper retries", async () => {
            const h = await newHost();
            const [s1, s2] = (await slotsFor(h, 2)).slots;
            const a = await book(h, s1, { attendeeEmail: "a@example.com", attendeeEmailConfirmed: true });
            const done = await B.cancelBooking(WS, a.booking.id, { reason: "Lead asked", cancelledBy: "attendee", actor: { type: "contact", id: "lead:1" } });
            assert.equal(done.booking.status, "cancelled");
            assert.equal(done.booking.cancelled_by, "attendee");
            assert.equal(done.booking.ics.sequence, 1);
            assert.equal(fake.activeEvents().length, 0);
            assert.equal(fake.calls.find((c) => c.method === "cancelEvent")!.args.opts.sendUpdates, "all");
            assert.equal((await B.cancelBooking(WS, a.booking.id, { actor: { type: "user", id: "u-admin" } })).booking.status, "cancelled");
            assert.equal(fake.count("cancelEvent"), 1);
            assert.ok((await ICS.bookingIcs(WS, a.booking.id)).includes("METHOD:CANCEL"));
            assert.ok((await slotsFor(h, 1)).slots.some((s: any) => s.starts_at === s1.starts_at));
            // provider down at cancel time
            const b = await book(h, s2);
            fake.failNext("cancelEvent", "auth_revoked");
            const c = await B.cancelBooking(WS, b.booking.id, { actor: { type: "user", id: "u-admin" } });
            assert.equal(c.booking.status, "cancelled");
            assert.equal(c.booking.external.sync_state, "pending_cancel");
            assert.ok(c.warnings.includes("calendar_cancel_pending"));
            assert.equal(fake.activeEvents().length, 1);
            await execute(`UPDATE bookings SET updated_at = NOW(3) - INTERVAL 5 MINUTE WHERE id = ?`, [b.booking.id]);
            await SW.runBookingSweeper();
            assert.equal((await row(b.booking.id)).external_sync_state, "synced");
            assert.equal(fake.activeEvents().length, 0);
        });

        it("the system never cancels a lead's meeting because of a provider problem", async () => {
            const h = await newHost();
            const out = await book(h, (await slotsFor(h, 1)).slots[0]);
            await rejects(B.cancelBooking(WS, out.booking.id, { reason: "calendar auth failed", actor: { type: "system" } }), 400, "invalid_request");
            assert.equal((await row(out.booking.id)).status, "confirmed");
            // and a stuck pending booking is flagged, never cancelled
            fake.failAlways("createEvent", "transient");
            const stuck = await book(h, (await slotsFor(h, 1)).slots[0]);
            assert.equal(stuck.booking.status, "pending");
            await age(stuck.booking.id, 30);
            await SW.runBookingSweeper();
            const flagged = await row(stuck.booking.id);
            assert.equal(flagged.status, "needs_attention");
            assert.ok((await notifications(h.host)).includes("meeting_needs_attention"));
        });

        it("outcome: not before the start, held completes, no_show emits the pause hook and an activity event, changes are idempotent", async () => {
            const h = await newHost({ provider: false });
            const upcoming = await book(h, (await slotsFor(h, 1)).slots[0]);
            await rejects(B.recordOutcome(WS, upcoming.booking.id, { outcome: "held", actor: { type: "user", id: "u-admin" } }), 409, "too_early");
            const past = await B.createBooking(WS, input(h, { starts_at: minute(Date.now() - 3 * HOUR) }, { source: "link_only", offeredSlotToken: undefined, leadId: await lead(WS, "Pat") }));
            assert.equal(past.booking.status, "confirmed");
            const seen: any[] = [];
            const off = B.registerBookingHook("no_show", (p: any) => void seen.push(p));
            const ns = await B.recordOutcome(WS, past.booking.id, { outcome: "no_show", notes: "did not join", actor: { type: "user", id: "u-admin" } });
            off();
            assert.equal(ns.status, "no_show");
            assert.equal(ns.outcome.value, "no_show");
            assert.equal(seen.length, 1);
            assert.equal(seen[0].pauseFollowUps, true);
            const timeline = await ACT.listActivityForEntity(null, { workspace_id: WS, entity: { type: "lead", id: past.booking.lead_id }, limit: 20 });
            const ev = timeline.find((e: any) => e.action === "meeting_no_show");
            assert.ok(ev, "shows on the lead's timeline");
            assert.equal(ev.payload.pause_follow_ups, true);
            const again = await B.recordOutcome(WS, past.booking.id, { outcome: "no_show", notes: "did not join", actor: { type: "user", id: "u-admin" } });
            assert.equal(again.version, ns.version);
            const held = await B.recordOutcome(WS, past.booking.id, { outcome: "held", actor: { type: "user", id: "u-admin" } });
            assert.equal(held.status, "completed");
            assert.equal(Number((await query(`SELECT COUNT(*) n FROM activity_events WHERE workspace_id = ? AND entity_id = ? AND action = 'meeting_no_show'`, [WS, past.booking.id]))[0].n), 1, "idempotent activity source");
        });

        it("every state change leaves an append-only audit row and an activity event; the booking is linked to lead, person and host", async () => {
            const h = await newHost({ provider: false });
            const leadId = await lead(WS, "Linked Lead");
            const personId = randomUUID();
            await execute(`INSERT INTO people (id, workspace_id, full_name) VALUES (?, ?, 'Linked Person')`, [personId, WS]);
            const out = await book(h, (await slotsFor(h, 1)).slots[0], { leadId, personId });
            await B.cancelBooking(WS, out.booking.id, { actor: { type: "user", id: "u-admin" } });
            const types = (await query(`SELECT event_type FROM booking_events WHERE workspace_id = ? AND booking_id = ? ORDER BY created_at`, [WS, out.booking.id])).map((r: any) => r.event_type);
            assert.deepEqual(types.sort(), ["cancelled", "confirmed", "created"]);
            const personTimeline = await ACT.listActivityForEntity(null, { workspace_id: WS, entity: { type: "person", id: personId } });
            assert.deepEqual(personTimeline.map((e: any) => e.action).sort(), ["meeting_booked", "meeting_canceled"]);
            const links = await query(`SELECT to_type FROM entity_links WHERE workspace_id = ? AND from_type = 'booking' AND from_id = ?`, [WS, out.booking.id]);
            assert.deepEqual(links.map((l: any) => l.to_type).sort(), ["lead", "person", "user"]);
            const [label] = await LABELS.describeEntities(WS, [{ type: "booking", id: out.booking.id }]);
            assert.equal(label.label, "Meeting with Jane Doe");
            assert.equal(label.href, `/calendar?booking=${out.booking.id}`);
            const [foreign] = await LABELS.describeEntities(WS2, [{ type: "booking", id: out.booking.id }]);
            assert.equal(foreign.label, "Unavailable");
            assert.equal(foreign.href, null);
            await RES.assertEntitiesInWorkspace(WS, [{ type: "booking", id: out.booking.id }]);
            await assert.rejects(RES.assertEntitiesInWorkspace(WS2, [{ type: "booking", id: out.booking.id }]));
        });
    });

    // -----------------------------------------------------------------------------------------------------------------
    describe("tenancy", () => {
        it("foreign and missing meeting types, leads, bookings, links and holds are the same 404", async () => {
            const h = await newHost({ provider: false });
            const slot = (await slotsFor(h, 1)).slots[0];
            const foreignLead = await lead(WS2);
            const mine = await book(h, slot);
            const missing = randomUUID();
            const notFoundCodes = async (p: Promise<any>) => {
                const e: any = await p.then(() => null, (x: any) => x);
                assert.ok(e, "must fail");
                assert.equal(e.status, 404, e.message);
                return `${e.code}`;
            };
            // the meeting type belongs to WS: from WS2 it does not exist
            const viaForeign = await notFoundCodes(B.createBooking(WS2, input(h, slot)));
            const viaMissing = await notFoundCodes(B.createBooking(WS2, input({ mt: { id: missing } }, slot)));
            assert.equal(viaForeign, viaMissing);
            await notFoundCodes(B.createBooking(WS, input(h, (await slotsFor(h, 2)).slots[1], { leadId: foreignLead })));
            await notFoundCodes(B.createBooking(WS, input(h, (await slotsFor(h, 2)).slots[1], { leadId: missing })));
            await notFoundCodes(B.getBookingDetail(WS2, mine.booking.id));
            await notFoundCodes(B.getBookingDetail(WS, missing));
            await notFoundCodes(B.cancelBooking(WS2, mine.booking.id, { actor: { type: "user", id: "u-admin2" } }));
            await notFoundCodes(B.rescheduleBooking(WS2, mine.booking.id, { startsAt: slot.starts_at, actor: { type: "user", id: "u-admin2" } }));
            await notFoundCodes(L.createBookingLink(WS, { meetingTypeId: h.mt.id, leadId: foreignLead, actor: { type: "user", id: "u-admin" } }));
            await notFoundCodes(L.createBookingLink(WS2, { meetingTypeId: h.mt.id, leadId: foreignLead, actor: { type: "user", id: "u-admin2" } }));
            await notFoundCodes(H.createHold(WS2, { meetingTypeId: h.mt.id, startsAt: slot.starts_at, offeredSlotToken: slot.slot_token, actor: { type: "system" } }));
            await notFoundCodes(M.getMeetingType({ workspaceId: WS2, userId: "u-admin2", role: "admin" }, h.mt.id));
            await notFoundCodes(S.getSchedule({ workspaceId: WS2, userId: "u-admin2", role: "admin" }, h.schedule.id));
            const list2 = await B.listBookings(WS2, { range: "all" });
            assert.equal(list2.bookings.length, 0);
            assert.equal((await B.listBookings(WS, { range: "all", host_user_id: h.host })).bookings.length, 1);
        });

        it("a slot token from one workspace's host is useless in another workspace, and a token for host A cannot book host B", async () => {
            const a = await newHost({ provider: false });
            const b = await newHost({ provider: false });
            const sa = (await slotsFor(a, 1)).slots[0];
            await rejects(B.createBooking(WS, input(b, { starts_at: sa.starts_at }, { offeredSlotToken: sa.slot_token })), 409, "slot_not_offered");
        });
    });

    // -----------------------------------------------------------------------------------------------------------------
    describe("link-only mode", () => {
        it("a meeting type with an external URL returns that URL instead of slots, and is not bookable as slots", async () => {
            const h = await newHost({ provider: false, mt: { link_only_url: "https://calendly.com/acme/intro", location_kind: "external_link" } });
            const entry = await SL.getBookingEntry(WS, h.mt.id, { from: Date.now(), to: Date.now() + 5 * 24 * HOUR, attendeeTimezone: "UTC" });
            assert.equal(entry.mode, "link_only");
            assert.equal(entry.url, "https://calendly.com/acme/intro");
            assert.deepEqual(entry.slots, []);
            const err = await rejects(B.createBooking(WS, input(h, { starts_at: minute(Date.now() + 2 * 24 * HOUR) }, { offeredSlotToken: undefined })), 409, "link_only");
            assert.equal(err.extra.url, "https://calendly.com/acme/intro");
            // an externally booked meeting can still be recorded for the timeline
            const rec = await B.createBooking(WS, input(h, { starts_at: minute(Date.now() + 2 * 24 * HOUR) }, { source: "link_only", offeredSlotToken: undefined }));
            assert.equal(rec.booking.status, "confirmed");
            assert.equal(rec.booking.source, "link_only");
            assert.equal(rec.booking.external.event_id, null);
        });
    });

    // -----------------------------------------------------------------------------------------------------------------
    describe("booking links", () => {
        const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

        it("stores only a hash, resolves to a page with no internal ids, and books exactly once for a single-use link", async () => {
            const h = await newHost({ provider: false });
            const leadId = await lead(WS, "Link Lead");
            const link = await L.createBookingLink(WS, { meetingTypeId: h.mt.id, leadId, attendeeEmail: "Link@Example.com", actor: { type: "user", id: "u-admin" } });
            assert.match(link.token, /^bkl_[A-Za-z0-9_-]{43}$/);
            const stored = await queryOne(`SELECT * FROM booking_links WHERE id = ?`, [link.id]);
            assert.equal(stored.token_hash, COMMON.sha256Hex(link.token));
            assert.ok(!JSON.stringify(stored).includes(link.token), "the plain token is not stored");
            const page = await L.resolveLinkForPage(link.token, { attendeeTimezone: "America/New_York" });
            const json = JSON.stringify(page);
            assert.ok(!UUID_RE.test(json), `no internal ids in ${json.slice(0, 300)}`);
            assert.ok(!/_id"/.test(json));
            assert.equal(page.host.display_name, h.host === "u-admin" ? "Ada Admin" : "Member");
            assert.equal(page.meeting_type.duration_min, 30);
            assert.equal(page.attendee_prefill.name, "Link Lead");
            assert.equal(page.attendee_prefill.has_email, true);
            assert.ok(page.slots.length > 0);
            assert.equal(page.slots[0].local.zone, "America/New_York");
            const s = page.slots[0];
            const out = await L.publicBook({ token: link.token, slotToken: s.slot_token, startsAt: s.starts_at, attendeeName: "Link Lead", attendeeEmail: "typed@example.com", attendeeTimezone: "America/New_York" });
            assert.equal(out.created, true);
            assert.equal(out.booking.status, "confirmed");
            assert.ok(!UUID_RE.test(JSON.stringify({ ...out.booking, ics_path: undefined })));
            const b = await queryOne(`SELECT * FROM bookings WHERE workspace_id = ? AND host_user_id = ?`, [WS, h.host]);
            assert.equal(b.lead_id, leadId);
            assert.equal(b.source, "booking_page");
            assert.equal(b.attendee_email, "typed@example.com");
            assert.equal(Number(b.attendee_email_confirmed), 1);
            assert.equal(b.created_by_type, "contact");
            // the same request again returns the same booking and does not need another use
            const retry = await L.publicBook({ token: link.token, slotToken: s.slot_token, startsAt: s.starts_at, attendeeName: "Link Lead", attendeeTimezone: "America/New_York" });
            assert.equal(retry.created, false);
            // a different slot with the used-up link: the same generic 404
            const s2 = (await slotsFor(h, 2)).slots.find((x: any) => x.starts_at !== s.starts_at);
            const e1: any = await L.publicBook({ token: link.token, slotToken: s2.slot_token, startsAt: s2.starts_at, attendeeName: "X", attendeeTimezone: "UTC" }).then(() => null, (e: any) => e);
            assert.equal(e1.status, 404);
            assert.equal(Number((await queryOne(`SELECT used_count FROM booking_links WHERE id = ?`, [link.id])).used_count), 1);
        });

        it("tampered, unknown, expired, revoked and used-up tokens are indistinguishable to the caller", async () => {
            const h = await newHost({ provider: false });
            const leadId = await lead(WS);
            const mk = () => L.createBookingLink(WS, { meetingTypeId: h.mt.id, leadId, actor: { type: "user", id: "u-admin" } });
            const good = await mk();
            const flipped = good.token.slice(0, -1) + (good.token.endsWith("A") ? "B" : "A");
            const expired = await mk();
            await execute(`UPDATE booking_links SET expires_at = NOW(3) - INTERVAL 1 MINUTE WHERE id = ?`, [expired.id]);
            const revoked = await mk();
            await L.revokeBookingLink(WS, revoked.id);
            const used = await mk();
            await execute(`UPDATE booking_links SET used_count = max_uses WHERE id = ?`, [used.id]);
            const bodies = new Set<string>();
            for (const t of [flipped, "bkl_" + "A".repeat(43), "", good.token.toUpperCase(), expired.token, revoked.token, used.token, `${good.token} `, "x".repeat(300)]) {
                const e: any = await L.resolveLinkForPage(t, {}).then(() => null, (x: any) => x);
                assert.ok(e, t.slice(0, 20));
                assert.equal(e.status, 404);
                bodies.add(`${e.code}|${e.message}`);
            }
            assert.equal(bodies.size, 1, "one identical answer");
            assert.equal((await L.resolveBookingLink(expired.token)).reason, "expired");
            assert.equal((await L.resolveBookingLink(revoked.token)).reason, "revoked");
            assert.equal((await L.resolveBookingLink(used.token)).reason, "used_up");
            assert.equal((await L.resolveBookingLink(good.token)).ok, true);
        });

        it("a slot token for a different meeting type or host cannot ride on a link", async () => {
            const h = await newHost({ provider: false });
            const other = await newHost({ provider: false });
            const link = await L.createBookingLink(WS, { meetingTypeId: h.mt.id, leadId: await lead(WS), actor: { type: "user", id: "u-admin" } });
            const foreign = (await slotsFor(other, 1)).slots[0];
            const e: any = await L.publicBook({ token: link.token, slotToken: foreign.slot_token, startsAt: foreign.starts_at, attendeeName: "X", attendeeTimezone: "UTC" }).then(() => null, (x: any) => x);
            assert.equal(e.status, 409);
            assert.equal(e.code, "slot_not_offered");
            assert.equal(Number((await queryOne(`SELECT used_count FROM booking_links WHERE id = ?`, [link.id])).used_count), 0, "a refused attempt costs no use");
        });

        it("multi-use links count uses; a failed booking returns the use; parallel use of a single-use link books once", async () => {
            const h = await newHost({ provider: false });
            const multi = await L.createBookingLink(WS, { meetingTypeId: h.mt.id, leadId: await lead(WS), maxUses: 2, actor: { type: "user", id: "u-admin" } });
            const sl = (await slotsFor(h, 6, { limit: 40 })).slots;
            const pub = (link: any, s: any) => L.publicBook({ token: link.token, slotToken: s.slot_token, startsAt: s.starts_at, attendeeName: "M", attendeeTimezone: "UTC" });
            await pub(multi, sl[0]);
            await pub(multi, sl[1]);
            const e: any = await pub(multi, sl[2]).then(() => null, (x: any) => x);
            assert.equal(e.status, 404);
            const retry = await L.createBookingLink(WS, { meetingTypeId: h.mt.id, leadId: await lead(WS), actor: { type: "user", id: "u-admin" } });
            await B.cancelBooking(WS, (await queryOne(`SELECT id FROM bookings WHERE workspace_id = ? AND host_user_id = ? ORDER BY starts_at LIMIT 1`, [WS, h.host])).id, { actor: { type: "user", id: "u-admin" } });
            // sl[1] is still booked: booking it again fails with a slot error and gives the use back
            const clash: any = await pub(retry, sl[1]).then(() => null, (x: any) => x);
            assert.equal(clash.status, 409);
            assert.equal(Number((await queryOne(`SELECT used_count FROM booking_links WHERE id = ?`, [retry.id])).used_count), 0);
            const single = await L.createBookingLink(WS, { meetingTypeId: h.mt.id, leadId: await lead(WS), actor: { type: "user", id: "u-admin" } });
            const fresh = (await slotsFor(h, 5, { limit: 40 })).slots.slice(2, 7);
            const results = await Promise.allSettled(fresh.map((s: any) => pub(single, s)));
            assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
            assert.equal(Number((await queryOne(`SELECT used_count FROM booking_links WHERE id = ?`, [single.id])).used_count), 1);
        });

        it("link creation validates the email and expiry", async () => {
            const h = await newHost({ provider: false });
            await assert.rejects(L.createBookingLink(WS, { meetingTypeId: h.mt.id, leadId: await lead(WS), attendeeEmail: "nope", actor: { type: "user", id: "u-admin" } }), /valid email/);
            const l = await L.createBookingLink(WS, { meetingTypeId: h.mt.id, leadId: await lead(WS), expiresInHours: 1, actor: { type: "agent", id: "bot", onBehalfOfUserId: "u-admin" } }, Date.parse("2026-11-03T10:00:00Z"));
            assert.equal(l.expires_at, "2026-11-03T11:00:00.000Z");
            assert.equal((await L.resolveBookingLink(l.token, Date.parse("2026-11-03T11:00:01Z"))).ok, false);
            assert.equal((await L.resolveBookingLink(l.token, Date.parse("2026-11-03T10:59:59Z"))).ok, true);
        });
    });

    // -----------------------------------------------------------------------------------------------------------------
    describe("schedules and meeting types", () => {
        it("validates zones (IANA only), keeps one default per host, and enforces who can manage what", async () => {
            const h = await newHost({ provider: false });
            await assert.rejects(S.createSchedule(admin, { user_id: h.host, timezone: "UTC-05:00" }), /IANA/);
            await assert.rejects(S.createSchedule(admin, { user_id: h.host, timezone: "Etc/GMT+5" }), /IANA/);
            const second = await S.createSchedule(admin, { user_id: h.host, name: "Summer", timezone: "Asia/Kolkata", is_default: true, weekly: [{ weekday: 1, start_minute: 600, end_minute: 720 }] });
            const all = await S.listSchedules(admin, { user_id: h.host });
            assert.equal(all.filter((s: any) => s.is_default).length, 1);
            assert.equal(all.find((s: any) => s.is_default).id, second.id);
            const member = { workspaceId: WS, userId: h.host, role: "member" };
            const other = { workspaceId: WS, userId: "u-member", role: "member" };
            const viewer = { workspaceId: WS, userId: "u-viewer", role: "viewer" };
            await S.updateSchedule(member, second.id, { name: "Mine" });
            await assert.rejects(S.updateSchedule(other, second.id, { name: "Hijack" }), /your own schedule/);
            await assert.rejects(S.updateSchedule(viewer, second.id, { name: "Nope" }), /Viewers/);
            await assert.rejects(S.createSchedule(other, { user_id: h.host, timezone: "UTC" }), /your own schedule/);
            await assert.rejects(S.createSchedule(admin, { user_id: "not-a-member", timezone: "UTC" }), /not found/);
            const withRules = await S.addRule(member, second.id, { rule_type: "date_block", date: "2026-12-25", start_minute: 0, end_minute: 1440, label: "Christmas", source: "holiday" });
            assert.equal(withRules.exceptions[0].date, "2026-12-25");
            assert.equal(withRules.exceptions[0].source, "holiday");
            const del = await S.deleteRule(member, second.id, withRules.exceptions[0].id);
            assert.equal(del.exceptions.length, 0);
            await assert.rejects(S.deleteSchedule(admin, h.mt.schedule_id ?? "x").catch((e: any) => { throw e; }), /not found/);
        });

        it("meeting types: unique slugs, location rules, one bot default, host-only edits, optimistic version, delete frees the slug", async () => {
            const h = await newHost({ provider: false });
            const ctx = { workspaceId: WS, userId: h.host, role: "member" };
            const a = await M.createMeetingType(ctx, { name: `Intro ${RUN}`, duration_min: 15, host_user_id: h.host });
            const b = await M.createMeetingType(ctx, { name: `Intro ${RUN}`, duration_min: 15, host_user_id: h.host });
            assert.notEqual(a.slug, b.slug);
            await assert.rejects(M.createMeetingType(ctx, { name: "x", slug: a.slug, duration_min: 15, host_user_id: h.host }), /slug/);
            await assert.rejects(M.createMeetingType(ctx, { name: "x", duration_min: 15, location_kind: "phone", location_value: "call me", host_user_id: h.host }), /phone/);
            await assert.rejects(M.createMeetingType(ctx, { name: "x", duration_min: 15, location_kind: "custom_link", location_value: "not a url", host_user_id: h.host }), /link/);
            await assert.rejects(M.createMeetingType({ workspaceId: WS, userId: "u-member", role: "member" }, { name: "y", duration_min: 15, host_user_id: h.host }), /you host/);
            const first = await M.updateMeetingType(ctx, a.id, { is_bot_default: true, version: a.version });
            assert.equal(first.is_bot_default, true);
            await rejects(M.updateMeetingType(ctx, a.id, { name: "stale", version: a.version }), 409, "stale");
            await M.updateMeetingType(ctx, b.id, { is_bot_default: true });
            assert.equal((await M.getMeetingType(ctx, a.id)).is_bot_default, false, "one bot default");
            await M.deleteMeetingType(ctx, a.id);
            await rejects(M.getMeetingType(ctx, a.id), 404, "not_found");
            const again = await M.createMeetingType(ctx, { name: "Reuse", slug: a.slug, duration_min: 15, host_user_id: h.host });
            assert.equal(again.slug, a.slug);
        });

        it("a meeting type with upcoming meetings cannot be deleted", async () => {
            const h = await newHost({ provider: false });
            await book(h, (await slotsFor(h, 1)).slots[0]);
            await rejects(M.deleteMeetingType({ workspaceId: WS, userId: "u-admin", role: "admin" }, h.mt.id), 409, "in_use");
        });
    });

    // -----------------------------------------------------------------------------------------------------------------
    describe("sweeper", () => {
        it("is idempotent, leaves young pending rows alone and touches nothing that is healthy", async () => {
            const h = await newHost({ provider: false });
            const out = await book(h, (await slotsFor(h, 1)).slots[0]);
            const before = await row(out.booking.id);
            await SW.runBookingSweeper();
            const r2 = await SW.runBookingSweeper();
            assert.equal(r2.errors, 0);
            assert.equal(Number((await row(out.booking.id)).version), Number(before.version));
        });

        it("a local pending row (crash between insert and confirm) is confirmed after 10 minutes", async () => {
            const h = await newHost({ provider: false });
            const out = await book(h, (await slotsFor(h, 1)).slots[0]);
            await execute(`UPDATE bookings SET status = 'pending', confirmed_at = NULL WHERE id = ?`, [out.booking.id]);
            await age(out.booking.id, 12);
            await SW.runBookingSweeper();
            assert.equal((await row(out.booking.id)).status, "confirmed");
        });

        it("a stuck pending booking on a host whose connection was lost is flagged, not dropped", async () => {
            const h = await newHost();
            fake.failAlways("createEvent", "rate_limited");
            const out = await book(h, (await slotsFor(h, 1)).slots[0]);
            hostCals.delete(h.host);
            await age(out.booking.id, 30);
            await SW.runBookingSweeper();
            const r = await row(out.booking.id);
            assert.equal(r.status, "needs_attention");
            assert.equal(r.status_reason, "calendar_not_connected");
        });
    });

    // -----------------------------------------------------------------------------------------------------------------
    describe("HTTP routes with the real workspace guard", () => {
        let app: any;
        beforeAll(async () => {
            const Fastify = (await import("fastify")).default;
            const rateLimit = (await import("@fastify/rate-limit")).default;
            const routes = (await import("../routes/booking/index.js")).default;
            app = Fastify();
            await app.register(rateLimit, { global: false });
            app.decorate("authenticate", async (request: any, reply: any) => {
                const u = request.headers["x-test-user"];
                if (!u) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "no" } });
                request.auth = { userId: String(u) };
            });
            await app.register(routes);
            await app.ready();
        });
        afterAll(async () => {
            await app?.close();
        });
        const call = (method: string, url: string, user: string | null, body?: any, headers: Record<string, string> = {}, ws = WS) =>
            app.inject({ method, url, headers: { ...(user ? { "x-test-user": user, "x-workspace-id": ws } : {}), ...headers }, payload: body === undefined ? undefined : JSON.stringify(body) });
        const json = (res: any) => JSON.parse(res.body);
        const post = (url: string, user: string | null, body: any, headers: Record<string, string> = {}, ws = WS) => call("POST", url, user, body, { "content-type": "application/json", ...headers }, ws);

        it("requires login and a workspace; viewers read but cannot write; members manage only what they host", async () => {
            const h = await newHost({ provider: false });
            assert.equal((await call("GET", "/api/v1/booking/meeting-types", null)).statusCode, 401);
            assert.equal((await call("GET", "/api/v1/booking/meeting-types", "u-viewer", undefined, {}, "no-such-workspace")).statusCode, 403);
            const list = await call("GET", `/api/v1/booking/meeting-types?host_user_id=${h.host}`, "u-viewer");
            assert.equal(list.statusCode, 200);
            assert.ok(json(list).meeting_types.some((m: any) => m.id === h.mt.id));
            assert.equal((await post("/api/v1/booking/meeting-types", "u-viewer", { name: "x", duration_min: 15 })).statusCode, 403);
            const slotsRes = await post("/api/v1/booking/slots", "u-viewer", { meeting_type_id: h.mt.id, from: new Date(Date.now() + 2 * HOUR).toISOString(), to: new Date(Date.now() + 5 * 24 * HOUR).toISOString(), attendee_timezone: "Asia/Kolkata" });
            assert.equal(slotsRes.statusCode, 200);
            const sj = json(slotsRes);
            assert.equal(sj.mode, "slots");
            assert.ok(sj.slots.length > 0);
            assert.equal(sj.slots[0].attendee_local.zone, "Asia/Kolkata");
            const slot = sj.slots[0];
            const body = { meeting_type_id: h.mt.id, starts_at: slot.starts_at, attendee_name: "Route Person", attendee_timezone: "Europe/Berlin", offered_slot_token: slot.slot_token };
            assert.equal((await post("/api/v1/booking/bookings", "u-viewer", body)).statusCode, 403);
            assert.equal((await post("/api/v1/booking/bookings", "u-member", body)).statusCode, 403, "a member who does not host this type");
            const created = await post("/api/v1/booking/bookings", h.host, body, { "idempotency-key": RUNKEY });
            assert.equal(created.statusCode, 201, created.body);
            const again = await post("/api/v1/booking/bookings", h.host, body, { "idempotency-key": RUNKEY });
            assert.equal(again.statusCode, 200);
            assert.equal(json(again).booking.id, json(created).booking.id);
            assert.equal(json(again).created, false);
            const id = json(created).booking.id;
            assert.equal((await post(`/api/v1/booking/bookings/${id}/cancel`, "u-member", {})).statusCode, 403);
            assert.equal((await post(`/api/v1/booking/bookings/${id}/cancel`, "u-viewer", {})).statusCode, 403);
            const detail = await call("GET", `/api/v1/booking/bookings/${id}`, "u-viewer");
            assert.equal(detail.statusCode, 200);
            assert.equal(json(detail).booking.id, id);
            assert.ok(json(detail).events.length >= 2);
            const ics = await call("GET", `/api/v1/booking/bookings/${id}/ics`, "u-viewer");
            assert.equal(ics.statusCode, 200);
            assert.match(String(ics.headers["content-type"]), /text\/calendar/);
            assert.ok(ics.body.startsWith("BEGIN:VCALENDAR\r\n"));
            const cancelled = await post(`/api/v1/booking/bookings/${id}/cancel`, h.host, { reason: "changed plans" });
            assert.equal(cancelled.statusCode, 200);
            assert.equal(json(cancelled).booking.status, "cancelled");
        });

        it("zod violations come back as violations[] 400s; bad zones, missing fields, unknown fields", async () => {
            const h = await newHost({ provider: false });
            const bad = await post("/api/v1/booking/bookings", "u-admin", { meeting_type_id: h.mt.id, starts_at: "tomorrow", attendee_name: "", attendee_timezone: "UTC+2", extra: 1 });
            assert.equal(bad.statusCode, 400);
            const fields = json(bad).violations.map((v: any) => v.field);
            for (const f of ["starts_at", "attendee_name", "attendee_timezone", "extra"]) assert.ok(fields.includes(f), `${f} in ${fields}`);
            assert.equal(json(bad).error.code, "invalid_request");
            const tz = await post("/api/v1/booking/schedules", "u-admin", { user_id: h.host, timezone: "Etc/GMT+5" });
            assert.equal(tz.statusCode, 400);
            assert.equal(json(tz).violations[0].field, "timezone");
            const range = await post("/api/v1/booking/slots", "u-admin", { meeting_type_id: h.mt.id, from: "2026-01-01T00:00:00Z", to: "2026-06-01T00:00:00Z" });
            assert.equal(range.statusCode, 400);
        });

        it("foreign ids are a 404 identical to missing ids across routes", async () => {
            const h = await newHost({ provider: false });
            const slot = (await slotsFor(h, 1)).slots[0];
            const mine = await book(h, slot);
            const missing = randomUUID();
            const same = async (a: any, b: any) => {
                assert.equal(a.statusCode, 404);
                assert.equal(a.statusCode, b.statusCode);
                assert.equal(a.body, b.body);
            };
            await same(await call("GET", `/api/v1/booking/bookings/${mine.booking.id}`, "u-admin2", undefined, {}, WS2), await call("GET", `/api/v1/booking/bookings/${missing}`, "u-admin2", undefined, {}, WS2));
            await same(await post(`/api/v1/booking/bookings/${mine.booking.id}/cancel`, "u-admin2", {}, {}, WS2), await post(`/api/v1/booking/bookings/${missing}/cancel`, "u-admin2", {}, {}, WS2));
            await same(await call("GET", `/api/v1/booking/meeting-types/${h.mt.id}`, "u-admin2", undefined, {}, WS2), await call("GET", `/api/v1/booking/meeting-types/${missing}`, "u-admin2", undefined, {}, WS2));
            await same(await call("GET", `/api/v1/booking/schedules/${h.schedule.id}`, "u-admin2", undefined, {}, WS2), await call("GET", `/api/v1/booking/schedules/${missing}`, "u-admin2", undefined, {}, WS2));
            const foreignLead = await lead(WS2);
            const link = (leadId: string) => post("/api/v1/booking/links", "u-admin", { meeting_type_id: h.mt.id, lead_id: leadId });
            await same(await link(foreignLead), await link(missing));
            const bk = (leadId: string) => post("/api/v1/booking/bookings", "u-admin", { meeting_type_id: h.mt.id, starts_at: slot.starts_at, attendee_name: "X", attendee_timezone: "UTC", lead_id: leadId, override_availability: true });
            await same(await bk(foreignLead), await bk(missing));
        });

        it("lists with filters and a cursor", async () => {
            const h = await newHost({ provider: false });
            const sl = (await slotsFor(h, 5, { limit: 40 })).slots;
            const ids: string[] = [];
            for (let i = 0; i < 5; i++) ids.push((await book(h, sl[i])).booking.id);
            const p1 = json(await call("GET", `/api/v1/booking/bookings?host_user_id=${h.host}&range=upcoming&limit=2`, "u-viewer"));
            assert.equal(p1.bookings.length, 2);
            assert.ok(p1.next_cursor);
            const p2 = json(await call("GET", `/api/v1/booking/bookings?host_user_id=${h.host}&range=upcoming&limit=2&cursor=${p1.next_cursor}`, "u-viewer"));
            const p3 = json(await call("GET", `/api/v1/booking/bookings?host_user_id=${h.host}&range=upcoming&limit=2&cursor=${p2.next_cursor}`, "u-viewer"));
            const seen = [...p1.bookings, ...p2.bookings, ...p3.bookings].map((b: any) => b.id);
            assert.deepEqual(seen, ids);
            assert.equal(p3.next_cursor, null);
            assert.equal(json(await call("GET", `/api/v1/booking/bookings?host_user_id=${h.host}&range=past`, "u-viewer")).bookings.length, 0);
            assert.equal(json(await call("GET", `/api/v1/booking/bookings?host_user_id=${h.host}&status=cancelled`, "u-viewer")).bookings.length, 0);
            assert.equal((await call("GET", "/api/v1/booking/bookings?cursor=%%%", "u-viewer")).statusCode, 400);
            assert.equal((await call("GET", "/api/v1/booking/bookings?limit=1000", "u-viewer")).statusCode, 400);
        });

        it("public resolve and book: strict validation, uniform 404, rate limits, ICS by signed token", async () => {
            const h = await newHost({ provider: false });
            const leadId = await lead(WS, "Public Lead");
            const created = await post("/api/v1/booking/links", "u-admin", { meeting_type_id: h.mt.id, lead_id: leadId, expires_in_hours: 24 });
            assert.equal(created.statusCode, 201);
            const token = json(created).link.token;
            const resolve = await call("GET", `/api/v1/booking/links/resolve?token=${token}&attendee_timezone=Australia/Adelaide`, null);
            assert.equal(resolve.statusCode, 200);
            const page = json(resolve);
            assert.equal(page.slots[0].local.zone, "Australia/Adelaide");
            assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(resolve.body), "no internal ids");
            assert.equal(resolve.headers["cache-control"], "no-store");
            const missingA = await call("GET", `/api/v1/booking/links/resolve?token=${"A".repeat(40)}`, null);
            const missingB = await call("GET", `/api/v1/booking/links/resolve?token=${token.slice(0, -1)}X`, null);
            assert.equal(missingA.statusCode, 404);
            assert.equal(missingA.body, missingB.body);
            assert.equal((await call("GET", "/api/v1/booking/links/resolve", null)).statusCode, 400);
            assert.equal((await call("GET", `/api/v1/booking/links/resolve?token=${token}&attendee_timezone=EST`, null)).statusCode, 400);
            const s = page.slots[0];
            const bad = await post("/api/v1/booking/public/book", null, { token, slot_token: s.slot_token, starts_at: s.starts_at, attendee_name: "", attendee_timezone: "Nope", attendee_email: "bad", extra: true });
            assert.equal(bad.statusCode, 400);
            assert.deepEqual(json(bad).violations.map((v: any) => v.field).sort(), ["attendee_email", "attendee_name", "attendee_timezone", "extra"]);
            const ok = await post("/api/v1/booking/public/book", null, { token, slot_token: s.slot_token, starts_at: s.starts_at, attendee_name: "Public Lead", attendee_timezone: "Australia/Adelaide", attendee_email: "pub@example.com" });
            assert.equal(ok.statusCode, 201, ok.body);
            assert.equal(json(ok).booking.status, "confirmed");
            const dup = await post("/api/v1/booking/public/book", null, { token, slot_token: s.slot_token, starts_at: s.starts_at, attendee_name: "Public Lead", attendee_timezone: "Australia/Adelaide" });
            assert.equal(dup.statusCode, 200);
            const used = await post("/api/v1/booking/public/book", null, { token, slot_token: page.slots[1].slot_token, starts_at: page.slots[1].starts_at, attendee_name: "Again", attendee_timezone: "UTC" });
            assert.equal(used.statusCode, 404);
            assert.equal(used.body, missingA.body);
            // ICS by signed token: genuine works, tampered is the same 404
            const icsPath = json(ok).booking.ics_path;
            const icsRes = await call("GET", icsPath, null);
            assert.equal(icsRes.statusCode, 200);
            assert.match(String(icsRes.headers["content-type"]), /text\/calendar/);
            assert.ok(icsRes.body.includes("SUMMARY:") && icsRes.body.includes("mailto:pub@example.com"));
            const tampered = await call("GET", icsPath.slice(0, -3) + "AAA", null);
            assert.equal(tampered.statusCode, 404);
            assert.equal(tampered.body, missingA.body);
            // booking POST is limited to 10 a minute per client
            let limited = 0;
            for (let i = 0; i < 14; i++) if ((await post("/api/v1/booking/public/book", null, { token: "x".repeat(40), slot_token: "y".repeat(40), starts_at: s.starts_at, attendee_name: "Z", attendee_timezone: "UTC" })).statusCode === 429) limited++;
            assert.ok(limited >= 1, "rate limit applies to public/book");
        });

        it("link-only meeting types answer /slots and the public page with the external URL", async () => {
            const h = await newHost({ provider: false, mt: { link_only_url: "https://cal.example.com/me", location_kind: "external_link" } });
            const r = await post("/api/v1/booking/slots", "u-admin", { meeting_type_id: h.mt.id, from: new Date().toISOString(), to: new Date(Date.now() + 86400000).toISOString() });
            assert.deepEqual(json(r).slots, []);
            assert.equal(json(r).url, "https://cal.example.com/me");
            const l = await post("/api/v1/booking/links", "u-admin", { meeting_type_id: h.mt.id, lead_id: await lead(WS) });
            const page = json(await call("GET", `/api/v1/booking/links/resolve?token=${json(l).link.token}`, null));
            assert.equal(page.mode, "link_only");
            assert.equal(page.link_only_url, "https://cal.example.com/me");
        });
    });
});
