/**
 * The push service: the hooks only enqueue (and only when MOBILE_PUSH_ENABLED=true), the worker applies switches and quiet hours, the payload is the
 * first line only, the meeting reminder cron sends once per booking and start time, and the cron is registered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@plutomis/db", async () => {
    const h = await import("./mobile-push-fakedb.js");
    // notify() also reads workspace_members and user_notification_prefs and writes notifications: answer those on top of the push tables
    const base = h.dbModule;
    const wrap = (fn: any, empty: any) => async (sql: string, params?: any[]) => {
        if (sql.includes("FROM workspace_members")) return empty === null ? { role: "member", source: "table" } : [{ role: "member", source: "table" }];
        if (sql.includes("user_notification_prefs")) return empty;
        if (sql.includes("INSERT INTO notifications")) return { affectedRows: 1 };
        return fn(sql, params);
    };
    return { ...base, query: wrap(base.query, []), queryOne: wrap(base.queryOne, null), execute: wrap(base.execute, null) };
});
const access = vi.hoisted(() => ({ resolveWorkspaceAccess: vi.fn(async (u: string, ws: string) => (ws === "ws-left" ? null : { role: "member", source: "table" })) }));
vi.mock("../lib/workspace-role.js", () => access);
vi.mock("../services/realtime.service.js", () => ({ publish: vi.fn() }));

import { fake } from "./mobile-push-fakedb.js";
import { notify } from "../services/notify.service.js";
import {
    MOBILE_PUSH_RECEIPTS_JOB, MOBILE_PUSH_SEND_JOB, installMobilePushQueue, processPushEvent, pushEvent, pushForNotification, pushLeadReply, runMobilePushJob,
} from "../services/push/push.service.js";
import { runMeetingStartingReminders } from "../services/push/reminders.service.js";
import { savePreferences } from "../services/push/preferences.service.js";
import { CRON_JOB_DEFINITIONS, getCronDefinition } from "../queues/cron-definitions.js";

const ON = { MOBILE_PUSH_ENABLED: "true" } as any;
const OFF = { MOBILE_PUSH_ENABLED: "false" } as any;
const TOKEN = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]";
const FULL_BODY = "Sounds good, Tuesday works for me.\nBelow is the rest of my private message with numbers 4111 1111 1111 1111.";
let queued: { name: string; data: any; o?: any }[] = [];

function addDevice(user = "u1", token = TOKEN) {
    fake.tokens.push({ id: `id-${token}`, user_id: user, workspace_id: "ws-1", platform: "ios", token, app_version: null, device_name: null, revoked_at: null, last_seen_at: new Date() });
}
const okFetch = () => vi.fn(async (_u: string, init: any) => ({ ok: true, status: 200, json: async () => ({ data: JSON.parse(init.body).map((_: any, i: number) => ({ status: "ok", id: `r${i}` })) }) }));

beforeEach(() => {
    fake.reset();
    queued = [];
    installMobilePushQueue((name, data, o) => void queued.push({ name, data, o }));
    delete process.env.MOBILE_PUSH_ENABLED;
});
afterEach(() => {
    installMobilePushQueue(null);
    delete process.env.MOBILE_PUSH_ENABLED;
});

describe("hooks enqueue only when MOBILE_PUSH_ENABLED is true", () => {
    const n = { workspace_id: "ws-1", user_id: "u1", type: "lead_replied", title: "Email reply from Priya", body: FULL_BODY, entity_type: "email_thread", entity_id: "t1" };

    it("off by default: nothing is enqueued", () => {
        expect(pushForNotification(n, undefined, {} as any)).toBe(false);
        expect(pushForNotification(n, undefined, OFF)).toBe(false);
        expect(pushLeadReply({ workspaceId: "ws-1", userId: "u1", leadId: "L1", leadName: "Priya", text: "hi" }, undefined, OFF)).toBe(false);
        expect(queued).toHaveLength(0);
    });

    it("on: a notification of a mapped type becomes one job with the first line and a deep link, never the full body", () => {
        expect(pushForNotification(n, undefined, ON)).toBe(true);
        expect(queued).toHaveLength(1);
        expect(queued[0].name).toBe(MOBILE_PUSH_SEND_JOB);
        expect(queued[0].data.event).toEqual({
            userId: "u1", workspaceId: "ws-1", category: "reply_received", title: "Email reply from Priya", body: "Sounds good, Tuesday works for me.", path: "/inbox/t1", groupKey: "conv:t1",
        });
        expect(JSON.stringify(queued)).not.toContain("4111");
        expect(JSON.stringify(queued)).not.toContain("private message");
    });

    it("a type without a category (mention, task) never pushes", () => {
        expect(pushForNotification({ ...n, type: "mention" }, undefined, ON)).toBe(false);
        expect(queued).toHaveLength(0);
    });

    it("the bookings, drafts and needs you hooks map to their category and path", () => {
        pushForNotification({ ...n, type: "meeting_rescheduled", entity_type: "booking", entity_id: "b1", title: "A meeting was moved", body: "Meeting moved with Priya, Tue 10:00" }, undefined, ON);
        pushForNotification({ ...n, type: "bot_draft_waiting", entity_type: "lead", entity_id: "L7", title: "Draft reply waiting for Priya", body: "The bot wrote a reply." }, undefined, ON);
        pushForNotification({ ...n, type: "calendar_needs_reauth", entity_type: null, entity_id: null, title: "Reconnect your Google Calendar", body: "Lost access" }, undefined, ON);
        expect(queued.map((q) => [q.data.event.category, q.data.event.path])).toEqual([["meeting_booked", "/calendar/b1"], ["draft_waiting", "/inbox/L7"], ["needs_you", "/"]]);
    });

    it("a LinkedIn reply goes to the conversation of the lead", () => {
        expect(pushLeadReply({ workspaceId: "ws-1", userId: "u1", leadId: "L1", leadName: "Priya", text: FULL_BODY }, undefined, ON)).toBe(true);
        expect(queued[0].data.event).toMatchObject({ category: "reply_received", title: "Priya replied", body: "Sounds good, Tuesday works for me.", path: "/inbox/L1", groupKey: "conv:L1" });
        expect(pushLeadReply({ workspaceId: "ws-1", userId: null, leadId: "L1", text: "x" }, undefined, ON)).toBe(false);
    });

    it("never throws into the caller when the queue is missing or broken", () => {
        installMobilePushQueue(null);
        expect(() => pushForNotification(n, undefined, ON)).not.toThrow();
        expect(pushForNotification(n, undefined, ON)).toBe(false);
        installMobilePushQueue(() => { throw new Error("redis down"); });
        const warn = vi.fn();
        expect(pushForNotification(n, { warn }, ON)).toBe(false);
        expect(warn).toHaveBeenCalled();
        installMobilePushQueue(() => Promise.reject(new Error("redis down")));
        expect(() => pushForNotification(n, { warn }, ON)).not.toThrow();
    });
});

describe("notify() is the hook for everything the app already notifies", () => {
    const input = { workspace_id: "ws-1", user_id: "u1", type: "lead_replied", title: "Email reply from Priya", body: FULL_BODY, entity_type: "email_thread" as const, entity_id: "t1", action_url: "/inbox?channel=email&thread=t1" };

    it("with the switch on, notify enqueues a push as well as the bell row", async () => {
        process.env.MOBILE_PUSH_ENABLED = "true";
        const res = await notify(null, input);
        expect(res.success).toBe(true);
        expect(queued).toHaveLength(1);
        expect(queued[0].data.event).toMatchObject({ category: "reply_received", path: "/inbox/t1", body: "Sounds good, Tuesday works for me." });
    });

    it("with the switch off, notify behaves exactly as before and enqueues nothing", async () => {
        const res = await notify(null, input);
        expect(res.success).toBe(true);
        expect(queued).toHaveLength(0);
    });

    it("a push is not enqueued for a person who cannot open the workspace", async () => {
        process.env.MOBILE_PUSH_ENABLED = "true";
        const { notify: n2 } = await import("../services/notify.service.js");
        access.resolveWorkspaceAccess.mockResolvedValueOnce(null);
        const res = await n2(null, input);
        expect(res.skipped).toBe("not_a_member");
        expect(queued).toHaveLength(0);
    });
});

describe("processPushEvent (the queue worker)", () => {
    const ev = { userId: "u1", workspaceId: "ws-1", category: "reply_received" as const, title: "Priya replied", body: FULL_BODY, path: "/inbox/L1", groupKey: "conv:L1" };

    it("does nothing when the switch is off, even for a queued job", async () => {
        addDevice();
        const fetchFn = okFetch();
        expect(await processPushEvent(ev, { fetchFn, env: OFF })).toEqual({ skipped: "disabled" });
        expect(fetchFn).not.toHaveBeenCalled();
    });

    it("sends to every active device with the title, the first line and the path, and never the rest of the message", async () => {
        addDevice("u1", TOKEN);
        addDevice("u1", "ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]");
        addDevice("u2", "ExponentPushToken[cccccccccccccccccccccc]"); // another person
        const fetchFn = okFetch();
        const enqueueReceipts = vi.fn();
        const r = await processPushEvent(ev, { fetchFn, env: ON, enqueueReceipts });
        expect(r).toMatchObject({ sent: 2, failed: 0 });
        expect(fetchFn).toHaveBeenCalledTimes(1);
        const body = JSON.parse(fetchFn.mock.calls[0][1].body);
        expect(body.map((m: any) => m.to).sort()).toEqual([TOKEN, "ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]"]);
        expect(body[0]).toMatchObject({ title: "Priya replied", body: "Sounds good, Tuesday works for me.", data: { path: "/inbox/L1", groupKey: "conv:L1" } });
        expect(fetchFn.mock.calls[0][1].body).not.toContain("4111");
        expect(enqueueReceipts).toHaveBeenCalledTimes(1);
    });

    it("skips a category the person turned off, and sends the ones that are on by default", async () => {
        addDevice();
        await savePreferences("u1", { categories: { reply_received: false } });
        const fetchFn = okFetch();
        expect(await processPushEvent(ev, { fetchFn, env: ON })).toEqual({ skipped: "category_off" });
        expect(await processPushEvent({ ...ev, category: "draft_waiting" }, { fetchFn, env: ON })).toMatchObject({ sent: 1 });
        // needs_you and the daily briefing are off until switched on
        expect(await processPushEvent({ ...ev, category: "needs_you" }, { fetchFn, env: ON })).toEqual({ skipped: "category_off" });
        await savePreferences("u1", { categories: { needs_you: true } });
        expect(await processPushEvent({ ...ev, category: "needs_you" }, { fetchFn, env: ON })).toMatchObject({ sent: 1 });
    });

    it("drops the push during quiet hours in the person's time zone (22:00 to 07:00 in Kolkata) and sends outside", async () => {
        addDevice();
        await savePreferences("u1", { quiet_hours_start: "22:00", quiet_hours_end: "07:00", timezone: "Asia/Kolkata" });
        const fetchFn = okFetch();
        // 18:00 UTC = 23:30 in Kolkata: quiet
        expect(await processPushEvent(ev, { fetchFn, env: ON, now: new Date("2026-11-02T18:00:00Z") })).toEqual({ skipped: "quiet_hours" });
        // 00:30 UTC = 06:00 in Kolkata, still quiet (crossed midnight)
        expect(await processPushEvent(ev, { fetchFn, env: ON, now: new Date("2026-11-03T00:30:00Z") })).toEqual({ skipped: "quiet_hours" });
        expect(fetchFn).not.toHaveBeenCalled();
        // 05:00 UTC = 10:30 in Kolkata
        expect(await processPushEvent(ev, { fetchFn, env: ON, now: new Date("2026-11-03T05:00:00Z") })).toMatchObject({ sent: 1 });
    });

    it("no devices, a revoked device, or a non Expo token: nothing is sent", async () => {
        const fetchFn = okFetch();
        expect(await processPushEvent(ev, { fetchFn, env: ON })).toEqual({ skipped: "no_devices" });
        addDevice();
        fake.tokens[0].revoked_at = new Date();
        addDevice("u1", "web-push-endpoint-1234567890");
        expect(await processPushEvent(ev, { fetchFn, env: ON })).toEqual({ skipped: "no_devices" });
        expect(fetchFn).not.toHaveBeenCalled();
    });

    it("a push about a workspace the person left is not sent", async () => {
        addDevice();
        const fetchFn = okFetch();
        expect(await processPushEvent({ ...ev, workspaceId: "ws-left" }, { fetchFn, env: ON })).toEqual({ skipped: "not_a_member" });
        expect(fetchFn).not.toHaveBeenCalled();
    });

    it("DeviceNotRegistered revokes that device in the database", async () => {
        addDevice("u1", TOKEN);
        addDevice("u1", "ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]");
        const fetchFn = vi.fn(async (_u: string, init: any) => ({
            ok: true, status: 200,
            json: async () => ({ data: JSON.parse(init.body).map((m: any) => (m.to === TOKEN ? { status: "error", details: { error: "DeviceNotRegistered" } } : { status: "ok", id: "x" })) }),
        }));
        const r = await processPushEvent(ev, { fetchFn: fetchFn as any, env: ON });
        expect(r).toMatchObject({ sent: 1, failed: 1, revoked: 1 });
        expect(fake.tokens.find((t) => t.token === TOKEN)!.revoked_at).toBeInstanceOf(Date);
        expect(fake.tokens.find((t) => t.token !== TOKEN)!.revoked_at).toBeNull();
    });

    it("runMobilePushJob never throws: a failure inside only logs", async () => {
        const error = vi.fn();
        expect(await runMobilePushJob({ name: MOBILE_PUSH_SEND_JOB, data: { event: null } }, { error })).toEqual({ skipped: "unknown_job" });
        access.resolveWorkspaceAccess.mockRejectedValueOnce(new Error("db down"));
        const res = await runMobilePushJob({ name: MOBILE_PUSH_SEND_JOB, data: { event: ev } }, { error }, { env: ON, fetchFn: okFetch() });
        expect(res).toEqual({ skipped: "error" });
        expect(error).toHaveBeenCalled();
    });

    it("the receipts job is a no-op while the switch is off", async () => {
        const fetchFn = okFetch();
        expect(await runMobilePushJob({ name: MOBILE_PUSH_RECEIPTS_JOB, data: { entries: [{ id: "a", token: TOKEN }] } }, undefined, { fetchFn, env: OFF })).toEqual({ skipped: "disabled" });
        expect(fetchFn).not.toHaveBeenCalled();
    });
});

describe("cron:mobile-push-reminders (meeting starts in 15 minutes)", () => {
    const now = Date.parse("2026-11-02T10:00:00Z");
    const booking = (id: string, minutesAhead: number, extra: any = {}) => ({ id, workspace_id: "ws-1", host_user_id: "u1", attendee_name: "Priya Shah", status: "confirmed", starts_at_ms: now + minutesAhead * 60_000, ...extra });

    it("is registered every minute, next to the other crons", () => {
        const def = getCronDefinition("cron:mobile-push-reminders");
        expect(def).toMatchObject({ pattern: "* * * * *", portStatus: "done" });
        expect(CRON_JOB_DEFINITIONS.filter((d) => d.jobName === "cron:mobile-push-reminders")).toHaveLength(1);
    });

    it("does nothing at all while the switch is off", async () => {
        addDevice();
        fake.bookings.push(booking("b1", 10));
        const r: any = await runMeetingStartingReminders(undefined, now, OFF);
        expect(r.disabled).toBe(true);
        expect(fake.sql.some((s) => s.includes("FROM bookings"))).toBe(false);
        expect(queued).toHaveLength(0);
    });

    it("pushes once for a meeting starting within 15 minutes, and not again on the next run", async () => {
        addDevice();
        fake.bookings.push(booking("b1", 12), booking("b2", 40), booking("b3", 5, { status: "cancelled" }));
        const first = await runMeetingStartingReminders(undefined, now, ON);
        expect(first).toMatchObject({ due: 1, enqueued: 1 });
        expect(queued).toHaveLength(1);
        expect(queued[0].data.event).toMatchObject({ userId: "u1", category: "meeting_starting", title: "Starting in 12 min", body: "Call with Priya Shah", path: "/calendar/b1", groupKey: "meeting:b1" });
        const second = await runMeetingStartingReminders(undefined, now + 60_000, ON);
        expect(second).toMatchObject({ enqueued: 0, skipped: 1 });
        expect(queued).toHaveLength(1);
    });

    it("a booking that was moved is reminded again for its new time", async () => {
        addDevice();
        fake.bookings.push(booking("b1", 10));
        await runMeetingStartingReminders(undefined, now, ON);
        fake.bookings[0].starts_at_ms = now + 14 * 60_000;
        const r = await runMeetingStartingReminders(undefined, now + 30_000, ON);
        expect(r.enqueued).toBe(1);
        expect(fake.reminders).toHaveLength(2);
    });

    it("hosts without a registered device are left alone (no reminder row either)", async () => {
        fake.bookings.push(booking("b1", 10, { host_user_id: "nobody" }));
        const r = await runMeetingStartingReminders(undefined, now, ON);
        expect(r).toMatchObject({ due: 1, enqueued: 0, skipped: 1 });
        expect(fake.reminders).toHaveLength(0);
    });
});

describe("pushEvent guards", () => {
    it("drops an event with neither a title nor a body, or without a user", () => {
        expect(pushEvent({ userId: "u1", category: "reply_received", title: "", body: "", path: "/inbox" }, undefined, ON)).toBe(false);
        expect(pushEvent({ userId: "", category: "reply_received", title: "t", body: "b", path: "/inbox" }, undefined, ON)).toBe(false);
        expect(queued).toHaveLength(0);
    });
});
