/**
 * The live sender: the hook only enqueues (and only with both flags on), the worker applies membership, the kind's switch, quiet hours, coalescing and age, and
 * sends one request per device token. APNs and FCM are mocked at the transport.
 */
import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@plutomis/db", async () => (await import("./live-activities-fakedb.js")).dbModule);
const access = vi.hoisted(() => ({ resolveWorkspaceAccess: vi.fn(async (_u: string, ws: string) => (ws === "ws-left" ? null : { role: "member", source: "table" })) }));
vi.mock("../lib/workspace-role.js", () => access);

import { fake } from "./live-activities-fakedb.js";
import { meetingState, notesState, planState } from "../lib/live-activities.js";
import { resetApnsTokenCache } from "../services/live/apns.service.js";
import { resetFcmTokenCache } from "../services/live/fcm.service.js";
import { installLiveQueue, liveEvent, planDeliveries, processLiveEvent, resetLiveCoalescing, LIVE_SEND_JOB } from "../services/live/live.service.js";
import { runLiveActivityJob } from "../services/live/jobs.js";

const NOW = Date.parse("2026-11-02T10:00:00Z");
const EC = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const RSA = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const ON = {
    MOBILE_PUSH_ENABLED: "true", LIVE_ACTIVITIES_ENABLED: "true", APNS_KEY_ID: "K", APNS_TEAM_ID: "T", APNS_PRIVATE_KEY: EC,
    FCM_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: "p", client_email: "e@p.iam", private_key: RSA }),
} as any;
const FLAG_ONLY_PUSH = { ...ON, LIVE_ACTIVITIES_ENABLED: "false" };

let apns: { token: string; headers: any; body: any }[] = [];
let fcm: { token: string; data: any }[] = [];
let apnsStatus = 200;
const deps = () => ({
    env: ON, now: NOW,
    transport: async (r: any) => {
        apns.push({ token: r.path.split("/").pop(), headers: r.headers, body: JSON.parse(r.body) });
        return { status: apnsStatus, body: apnsStatus === 410 ? '{"reason":"Unregistered"}' : "" };
    },
    fetchFn: (async (url: string, init: any) => {
        if (url.includes("oauth2")) return { ok: true, status: 200, json: async () => ({ access_token: "tok", expires_in: 3600 }) };
        const m = JSON.parse(init.body).message;
        fcm.push({ token: m.token, data: m.data });
        return { ok: true, status: 200, json: async () => ({}) };
    }) as any,
});

const meeting = (op: "start" | "update" | "end", over: any = {}) => ({
    userId: "u1", workspaceId: "ws-1", kind: "meeting", entityId: "b1", op, title: "Priya Shah",
    state: meetingState({ phase: op === "start" ? "upcoming" : "live", startsAtMs: NOW + 12 * 60_000, endsAtMs: NOW + 42 * 60_000, name: "Priya Shah", company: "Acme", nowMs: NOW }),
    ...(op === "start" ? { alert: { title: "Meeting in 15 minutes", body: "Priya Shah, Acme" } } : {}), at: NOW, ...over,
});
const addIphone = () => {
    fake.add({ user_id: "u1", token: "p2s-token", platform: "ios", type: "push_to_start" });
    fake.add({ user_id: "u1", token: "upd-b1", platform: "ios", type: "update", kind: "meeting", entity_id: "b1" });
    fake.add({ user_id: "u1", token: "upd-other", platform: "ios", type: "update", kind: "meeting", entity_id: "b2" });
};

beforeEach(() => {
    fake.reset();
    resetLiveCoalescing();
    resetApnsTokenCache();
    resetFcmTokenCache();
    apns = [];
    fcm = [];
    apnsStatus = 200;
    access.resolveWorkspaceAccess.mockClear();
    installLiveQueue(null);
});

describe("liveEvent hook", () => {
    it("enqueues one job with a cleaned state when both flags are on, and does nothing otherwise", () => {
        const queued: any[] = [];
        installLiveQueue((name, data, o) => void queued.push({ name, data, o }));
        expect(liveEvent(meeting("start"), undefined, { env: {} as any })).toBe(false);
        expect(liveEvent(meeting("start"), undefined, { env: FLAG_ONLY_PUSH })).toBe(false);
        expect(liveEvent(meeting("start"), undefined, { env: { LIVE_ACTIVITIES_ENABLED: "true" } as any })).toBe(false);
        expect(queued).toHaveLength(0);
        expect(liveEvent({ ...meeting("update"), state: { ...meeting("update").state, detail: "Hi there\nsecret line" } }, undefined, { env: ON, delayMs: 5000, jobId: "j1" })).toBe(true);
        expect(queued[0]).toMatchObject({ name: LIVE_SEND_JOB, o: { delayMs: 5000, jobId: "j1" } });
        expect(queued[0].data.event.state.detail).toBe("Hi there");
    });
    it("never throws: a queue that throws or rejects, an invalid event, no queue installed", async () => {
        installLiveQueue(() => { throw new Error("redis down"); });
        expect(() => liveEvent(meeting("start"), undefined, { env: ON })).not.toThrow();
        installLiveQueue(() => Promise.reject(new Error("redis down")));
        expect(liveEvent(meeting("start"), { warn: vi.fn() }, { env: ON })).toBe(true);
        await new Promise((r) => setImmediate(r));
        installLiveQueue(() => undefined);
        expect(liveEvent({ ...meeting("start"), kind: "nope" } as any, undefined, { env: ON })).toBe(false);
        installLiveQueue(null);
        expect(liveEvent(meeting("start"), undefined, { env: ON })).toBe(false);
    });
});

describe("planDeliveries", () => {
    const toks = () => [
        { token: "p2s", platform: "ios" as const, type: "push_to_start" as const, kind: null, entityId: null },
        { token: "u-b1", platform: "ios" as const, type: "update" as const, kind: "meeting", entityId: "b1" },
        { token: "u-b2", platform: "ios" as const, type: "update" as const, kind: "meeting", entityId: "b2" },
        { token: "f", platform: "android" as const, type: "fcm" as const, kind: null, entityId: null },
    ];
    const ev = (op: any, over: any = {}) => ({ ...meeting(op), ...over });
    it("a start goes to the push to start token and Android; an update or end only to THAT activity's token and Android", () => {
        expect(planDeliveries(ev("start"), toks(), false).map((d) => d.token)).toEqual(["p2s", "f"]);
        expect(planDeliveries(ev("update"), toks(), false).map((d) => d.token)).toEqual(["u-b1", "f"]);
        expect(planDeliveries(ev("end"), toks(), false).map((d) => [d.token, d.endsActivity])).toEqual([["u-b1", true], ["f", false]]);
    });
    it("iPhone needs an alert to start: without one there is only Android", () => {
        expect(planDeliveries(ev("start", { alert: undefined }), toks(), false).map((d) => d.token)).toEqual(["f"]);
    });
    it("startIfMissing turns an update into a start only where no activity of that kind runs", () => {
        const e = ev("update", { startIfMissing: true, alert: { title: "Q4", body: "Today's sends are under way" } });
        // with every token present a campaign activity already runs on the iPhone (update token) but the same entity must match: u-b1 is a meeting token, so for a campaign none matches
        const camp = { ...e, kind: "campaign", entityId: "c1" };
        expect(planDeliveries(camp, toks(), false).map((d) => [d.token, d.event.op])).toEqual([["p2s", "start"], ["f", "start"]]);
        const none = toks().filter((t) => t.type !== "update");
        expect(planDeliveries(e, none, false).map((d) => [d.token, d.event.op])).toEqual([["p2s", "start"], ["f", "start"]]);
        // the device that runs the activity just gets the update
        expect(planDeliveries(e, toks().filter((t) => t.platform === "ios"), false).map((d) => [d.token, d.event.op])).toEqual([["u-b1", "update"]]);
    });
    it("quiet hours drop a start, strip an update's alert, keep an end", () => {
        expect(planDeliveries(ev("start"), toks(), true)).toEqual([]);
        expect(planDeliveries(ev("update", { alert: { title: "a", body: "b" } }), toks(), true).every((d) => !d.event.alert)).toBe(true);
        expect(planDeliveries(ev("end"), toks(), true).length).toBe(2);
    });
    it("triage matches any update token of the kind (there is one session)", () => {
        const e = { ...ev("update"), kind: "triage", entityId: "session" };
        const t = [{ token: "t1", platform: "ios" as const, type: "update" as const, kind: "triage", entityId: "session" }];
        expect(planDeliveries(e as any, t, false).map((d) => d.token)).toEqual(["t1"]);
    });
});

describe("processLiveEvent", () => {
    it("does nothing with a flag off", async () => {
        addIphone();
        expect(await processLiveEvent(meeting("update"), { ...deps(), env: FLAG_ONLY_PUSH })).toEqual({ skipped: "disabled" });
        expect(apns).toHaveLength(0);
    });
    it("start: push to start token, topic, alert, attributes (one request, the other tokens untouched)", async () => {
        addIphone();
        const r = await processLiveEvent(meeting("start"), deps());
        expect(r).toMatchObject({ sent: 1, failed: 0 });
        expect(apns).toHaveLength(1);
        expect(apns[0]!.token).toBe("p2s-token");
        expect(apns[0]!.headers["apns-topic"]).toBe("com.plutomis.app.push-type.liveactivity");
        expect(apns[0]!.body.aps).toMatchObject({ event: "start", "attributes-type": "GPLiveAttributes", alert: { title: "Meeting in 15 minutes" } });
    });
    it("update: only the update token of that booking, no alert", async () => {
        addIphone();
        await processLiveEvent(meeting("update"), deps());
        expect(apns.map((a) => a.token)).toEqual(["upd-b1"]);
        expect(apns[0]!.body.aps.event).toBe("update");
    });
    it("end sends, then revokes the update token (its activity is over)", async () => {
        addIphone();
        const r = await processLiveEvent(meeting("end", { state: { headline: "Meeting over", phase: "ended" } }), deps());
        expect(r).toMatchObject({ sent: 1, revoked: 1 });
        expect(fake.tokens.find((t) => t.token === "upd-b1")!.revoked_at).not.toBeNull();
        expect(fake.tokens.find((t) => t.token === "upd-other")!.revoked_at).toBeNull();
    });
    it("APNs 410 revokes the token; a later event no longer goes there", async () => {
        addIphone();
        apnsStatus = 410;
        expect(await processLiveEvent(meeting("update"), deps())).toMatchObject({ sent: 0, revoked: 1 });
        expect(fake.tokens.find((t) => t.token === "upd-b1")!.revoked_at).not.toBeNull();
        apns = [];
        expect(await processLiveEvent(meeting("update", { at: NOW + 1 }), deps())).toEqual({ skipped: "no_devices" });
    });
    it("Android gets the FCM data message with the state as JSON", async () => {
        fake.add({ user_id: "u1", token: "fcm-1", platform: "android", type: "fcm" });
        await processLiveEvent({ userId: "u1", workspaceId: "ws-1", kind: "plan", entityId: "p_91", op: "update", title: "Outreach for Acme", state: planState({ status: "running", done: 3, total: 5, stepTitle: "Review" }), at: NOW }, deps());
        expect(fcm).toHaveLength(1);
        expect(fcm[0]!.data).toMatchObject({ gp_live: "1", op: "update", kind: "plan", entity_id: "p_91", deep_link: "plutomis://copilot?plan=p_91" });
        expect(JSON.parse(fcm[0]!.data.state)).toMatchObject({ headline: "Creating 4 of 5", count: 3 });
    });
    it("a person with two phones gets one activity per phone", async () => {
        addIphone();
        fake.add({ user_id: "u1", token: "p2s-2", platform: "ios", type: "push_to_start" });
        fake.add({ user_id: "u1", token: "fcm-1", platform: "android", type: "fcm" });
        await processLiveEvent(meeting("start"), deps());
        expect(apns.map((a) => a.token).sort()).toEqual(["p2s-2", "p2s-token"]);
        expect(fcm).toHaveLength(1);
    });
    it("a kind that is switched off is skipped (campaign is off by default), except an end", async () => {
        fake.add({ user_id: "u1", token: "upd-c1", platform: "ios", type: "update", kind: "campaign", entity_id: "c1" });
        const campaign = (op: any) => ({ userId: "u1", workspaceId: "ws-1", kind: "campaign", entityId: "c1", op, title: "Q4", state: { headline: "Invites 8 of 14", phase: "active" }, at: NOW });
        expect(await processLiveEvent(campaign("update"), deps())).toEqual({ skipped: "kind_off" });
        expect(await processLiveEvent(campaign("end"), deps())).toMatchObject({ sent: 1 });
        fake.kinds.set("u1", JSON.stringify({ campaign: true }));
        fake.add({ user_id: "u1", token: "upd-c2", platform: "ios", type: "update", kind: "campaign", entity_id: "c1" });
        expect(await processLiveEvent({ ...campaign("update"), at: NOW + 5 }, deps())).toMatchObject({ sent: 1 });
    });
    it("a person who left the workspace gets nothing", async () => {
        addIphone();
        expect(await processLiveEvent(meeting("update", { workspaceId: "ws-left" }), deps())).toEqual({ skipped: "not_a_member" });
    });
    it("quiet hours (their time zone): a start is dropped, an update goes without an alert, an end goes", async () => {
        addIphone();
        fake.prefs.set("u1", { categories: "{}", quiet_hours_start: "22:00", quiet_hours_end: "07:00", timezone: "Asia/Kolkata", updated_at: null }); // 10:00 UTC = 15:30 IST: not quiet
        await processLiveEvent(meeting("start"), deps());
        expect(apns).toHaveLength(1);
        apns = [];
        fake.prefs.set("u1", { categories: "{}", quiet_hours_start: "15:00", quiet_hours_end: "16:00", timezone: "Asia/Kolkata", updated_at: null }); // 15:30 IST: quiet
        expect(await processLiveEvent(meeting("start", { at: NOW + 1 }), deps())).toEqual({ skipped: "quiet_hours" });
        await processLiveEvent(meeting("update", { at: NOW + 2, alert: { title: "x", body: "y" } }), deps());
        expect(apns[0]!.body.aps.alert).toBeUndefined();
        await processLiveEvent(meeting("end", { at: NOW + 3, state: { headline: "Meeting over", phase: "ended" } }), deps());
        expect(apns[1]!.body.aps.event).toBe("end");
    });
    it("coalescing: an older update is dropped once a newer one for the same person, kind and entity was applied", async () => {
        addIphone();
        expect(await processLiveEvent(meeting("update", { at: NOW }), deps())).toMatchObject({ sent: 1 });
        expect(await processLiveEvent(meeting("update", { at: NOW - 5000 }), deps())).toEqual({ skipped: "superseded" });
        expect(apns).toHaveLength(1);
        // a different entity is its own key
        fake.add({ user_id: "u1", token: "upd-b2x", platform: "ios", type: "update", kind: "meeting", entity_id: "b2x" });
        expect(await processLiveEvent(meeting("update", { entityId: "b2x", at: NOW - 5000 }), deps())).toMatchObject({ sent: 1 });
    });
    it("an event older than 2 minutes is dropped, but an end never is", async () => {
        addIphone();
        expect(await processLiveEvent(meeting("update", { at: NOW - 3 * 60_000 }), deps())).toEqual({ skipped: "stale" });
        expect(await processLiveEvent(meeting("end", { at: NOW - 30 * 60_000, state: { headline: "Meeting over", phase: "ended" } }), deps())).toMatchObject({ sent: 1 });
    });
    it("PRIVACY: nothing but the content state, the title and counts leaves the process: no message text, no email address", async () => {
        addIphone();
        fake.add({ user_id: "u1", token: "fcm-1", platform: "android", type: "fcm" });
        const secret = "My card is 4111 1111 1111 1111, mail me at lead@example.com";
        await processLiveEvent(meeting("update", { state: { headline: "In call", phase: "live", detail: `${secret}\nsecond line`, subtitle: "Acme" } }), deps());
        const wire = JSON.stringify([apns, fcm]);
        expect(wire).not.toContain("second line");
        expect(wire).not.toContain("4111");
        expect(wire).not.toContain("example.com");
        // the detail is cut to its first line and 90 characters: it is a name or a count line by contract, and the producers never pass message text
        expect(JSON.parse(fcm[0]!.data.state).detail.length).toBeLessThanOrEqual(90);
    });
});

describe("jobs", () => {
    it("runLiveActivityJob dispatches a send job, and answers unknown jobs without throwing", async () => {
        addIphone();
        expect(await runLiveActivityJob({ name: LIVE_SEND_JOB, data: { event: meeting("update") } }, undefined, deps())).toMatchObject({ sent: 1 });
        expect(await runLiveActivityJob({ name: "nope", data: {} })).toEqual({ skipped: "unknown_job" });
        expect(await runLiveActivityJob({ name: LIVE_SEND_JOB, data: { event: { broken: true } } }, undefined, deps())).toEqual({ skipped: "invalid" });
    });
});
