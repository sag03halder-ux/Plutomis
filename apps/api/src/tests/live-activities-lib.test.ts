/** The pure rules of Live Activities: limits, privacy, payloads for iOS and Android, stale and dismissal dates, quiet hours, the 4 KB cap. */
import { describe, expect, it } from "vitest";
import {
    APNS_MAX_BYTES, DEFAULT_LIVE_KINDS, applyQuietHours, buildApnsRequest, buildFcmMessage, campaignState, deepLinkUrl, initialsOf, isLiveActivitiesEnabled, localDayEndMs, meetingState,
    normalizeEvent, normalizeKinds, notesState, planState, sanitizeContentState, type LiveEvent,
} from "../lib/live-activities.js";

const NOW_MS = Date.parse("2026-11-02T10:00:00Z");
const NOW_S = Math.floor(NOW_MS / 1000);
// ContentState of GPLiveAttributes.swift (plutomis-app/modules/plutomis-live-activities/ios): the only keys a payload may carry
const SWIFT_KEYS = ["headline", "subtitle", "detail", "badge", "phase", "progress", "count", "total", "startsAt", "endsAt", "initials", "joinUrl"];

const ev = (over: Partial<LiveEvent> = {}): LiveEvent => ({
    userId: "u1", workspaceId: "ws-1", kind: "meeting", entityId: "b_4f2a", op: "update", title: "Priya Shah",
    state: meetingState({ phase: "live", startsAtMs: NOW_MS - 60_000, endsAtMs: NOW_MS + 1_740_000, name: "Priya Shah", company: "Acme", joinUrl: "https://meet.google.com/abc", nowMs: NOW_MS, recording: true }),
    at: NOW_MS, ...over,
});

describe("flags", () => {
    it("is on only when MOBILE_PUSH_ENABLED and LIVE_ACTIVITIES_ENABLED are both true", () => {
        expect(isLiveActivitiesEnabled({} as any)).toBe(false);
        expect(isLiveActivitiesEnabled({ MOBILE_PUSH_ENABLED: "true" } as any)).toBe(false);
        expect(isLiveActivitiesEnabled({ LIVE_ACTIVITIES_ENABLED: "true" } as any)).toBe(false);
        expect(isLiveActivitiesEnabled({ MOBILE_PUSH_ENABLED: "true", LIVE_ACTIVITIES_ENABLED: "true" } as any)).toBe(true);
    });
    it("campaign day is off by default, the other four kinds are on", () => {
        expect(DEFAULT_LIVE_KINDS).toEqual({ meeting: true, plan: true, triage: true, notes: true, campaign: false });
        expect(normalizeKinds('{"campaign":true,"plan":false,"x":true}')).toEqual({ meeting: true, plan: false, triage: true, notes: true, campaign: true });
        expect(normalizeKinds("not json")).toEqual(DEFAULT_LIVE_KINDS);
    });
});

describe("content state", () => {
    it("applies the limits: headline 40, subtitle 48, detail 90, badge 32", () => {
        const s = sanitizeContentState({ headline: "h".repeat(80), subtitle: "s".repeat(80), detail: "d".repeat(200), badge: "b".repeat(80), phase: "running" })!;
        expect([s.headline.length, s.subtitle!.length, s.detail!.length, s.badge!.length]).toEqual([40, 48, 90, 32]);
        expect(s.headline.endsWith("…")).toBe(true);
    });
    it("scrubs email addresses and phone or card like numbers, whatever a producer passed", () => {
        const s = sanitizeContentState({ headline: "Call mail a@b.co", phase: "live", detail: "Ring +1 (555) 010-0100 now", subtitle: "Acme 2 of 5" })!;
        expect(JSON.stringify(s)).not.toMatch(/@|555|0100/);
        expect(s.subtitle).toBe("Acme 2 of 5");
    });
    it("needs a headline and a known phase", () => {
        expect(sanitizeContentState({ phase: "running" })).toBeNull();
        expect(sanitizeContentState({ headline: "x", phase: "nope" })).toBeNull();
    });
    it("keeps only the first line of a text (a message can never ride in a detail)", () => {
        expect(sanitizeContentState({ headline: "Hi", phase: "ready", detail: "4 actions\nsecret@example.com +1 555 0100" })!.detail).toBe("4 actions");
    });
    it("only https join links, times as Unix seconds, progress between 0 and 1, counts as whole numbers", () => {
        const s = sanitizeContentState({ headline: "x", phase: "live", joinUrl: "http://evil.example/x", startsAt: NOW_MS, endsAt: NOW_S, progress: 4, count: 2.6, total: -3 })!;
        expect(s.joinUrl).toBeUndefined();
        expect(s.startsAt).toBe(NOW_S);
        expect(s.endsAt).toBe(NOW_S);
        expect(s.progress).toBe(1);
        expect([s.count, s.total]).toEqual([3, 0]);
        expect(sanitizeContentState({ headline: "x", phase: "live", joinUrl: "https://meet.google.com/a" })!.joinUrl).toBe("https://meet.google.com/a");
    });
    it("initials from a name", () => {
        expect(initialsOf("Priya Shah")).toBe("PS");
        expect(initialsOf("Cher")).toBe("C");
        expect(initialsOf("  ")).toBe("");
    });
    it("builders: the countdown, the plan, the notes, the campaign day (names and counts only)", () => {
        expect(meetingState({ phase: "upcoming", startsAtMs: NOW_MS + 12 * 60_000, endsAtMs: NOW_MS + 42 * 60_000, name: "Priya Shah", company: "Acme", nowMs: NOW_MS })).toMatchObject({ headline: "12 min", phase: "upcoming", initials: "PS", subtitle: "Acme", startsAt: NOW_S + 720 });
        expect(planState({ status: "running", done: 2, total: 5, stepTitle: "Draft the first message" })).toMatchObject({ headline: "Creating 3 of 5", phase: "running", progress: 0.4, count: 2, total: 5, detail: "Draft the first message" });
        expect(planState({ status: "done", done: 5, total: 5 })).toMatchObject({ phase: "done", progress: 1 });
        expect(planState({ status: "needs_you", done: 2, total: 5 })).toMatchObject({ phase: "needs_you", badge: "Needs you" });
        expect(notesState({ phase: "ready", actions: 4 })).toMatchObject({ headline: "Notes ready", count: 4, detail: "4 actions to approve" });
        expect(campaignState({ sent: 8, limit: 14, replies: 2, name: "Q4" })).toMatchObject({ headline: "Invites 8 of 14", detail: "Replies 2", phase: "active" });
    });
    it("the end of the working day is 18:00 in the person's zone", () => {
        expect(localDayEndMs(Date.parse("2026-11-02T10:00:00Z"), "UTC")).toBe(Date.parse("2026-11-02T18:00:00Z"));
        expect(localDayEndMs(Date.parse("2026-11-02T10:00:00Z"), "Asia/Kolkata")).toBe(Date.parse("2026-11-02T12:30:00Z"));
    });
});

describe("normalizeEvent", () => {
    it("rejects a missing user, an unknown kind or op, an unsafe id and a state without a headline", () => {
        expect(normalizeEvent({ ...ev(), userId: "" })).toBeNull();
        expect(normalizeEvent({ ...ev(), kind: "x" })).toBeNull();
        expect(normalizeEvent({ ...ev(), op: "poke" })).toBeNull();
        expect(normalizeEvent({ ...ev(), entityId: "a/b" })).toBeNull();
        expect(normalizeEvent({ ...ev(), state: { phase: "live" } })).toBeNull();
    });
    it("triage is always the entity 'session'", () => {
        expect(normalizeEvent({ ...ev(), kind: "triage", entityId: "whatever" })!.entityId).toBe("session");
    });
});

describe("APNs requests", () => {
    it("start (push to start): headers, topic, attributes, alert, stale and relevance", () => {
        const e = ev({ op: "start", state: meetingState({ phase: "upcoming", startsAtMs: NOW_MS + 12 * 60_000, endsAtMs: NOW_MS + 42 * 60_000, name: "Priya Shah", company: "Acme", nowMs: NOW_MS }), alert: { title: "Meeting in 15 minutes", body: "Priya Shah, Acme" } });
        const r = buildApnsRequest(e, { nowSec: NOW_S })!;
        expect(r.headers).toEqual({ "apns-push-type": "liveactivity", "apns-topic": "com.plutomis.app.push-type.liveactivity", "apns-priority": "10", "apns-expiration": String(NOW_S + 300) });
        expect(r.body.aps).toMatchObject({
            timestamp: NOW_S, event: "start", "attributes-type": "GPLiveAttributes",
            attributes: { kind: "meeting", entityId: "b_4f2a", title: "Priya Shah", deepLink: "plutomis://calendar/b_4f2a" },
            "stale-date": NOW_S + 42 * 60, "relevance-score": 80, alert: { title: "Meeting in 15 minutes", body: "Priya Shah, Acme", sound: "default" },
        });
    });
    it("update: no attributes, expiration 0, priority 10 only for a change the person waits for", () => {
        const live = buildApnsRequest(ev(), { nowSec: NOW_S })!;
        expect(live.headers["apns-expiration"]).toBe("0");
        expect(live.headers["apns-priority"]).toBe("10");
        expect(live.body.aps.event).toBe("update");
        expect(live.body.aps.attributes).toBeUndefined();
        expect(live.body.aps.alert).toBeUndefined();
        const tick = buildApnsRequest(ev({ state: planState({ status: "running", done: 1, total: 4 }), kind: "plan", entityId: "p_91" }), { nowSec: NOW_S })!;
        expect(tick.headers["apns-priority"]).toBe("5");
        expect(tick.body.aps["stale-date"]).toBe(NOW_S + 600);
    });
    it("end: dismissal-date by kind, no stale-date, the app's own bundle id topic", () => {
        const plan = buildApnsRequest(ev({ op: "end", kind: "plan", entityId: "p_91", state: planState({ status: "done", done: 5, total: 5 }) }), { nowSec: NOW_S, bundleId: "com.example.x" })!;
        expect(plan.headers["apns-topic"]).toBe("com.example.x.push-type.liveactivity");
        expect(plan.body.aps["dismissal-date"]).toBe(NOW_S + 600);
        expect(plan.body.aps["stale-date"]).toBeUndefined();
        const needs = buildApnsRequest(ev({ op: "end", kind: "plan", entityId: "p_91", state: planState({ status: "needs_you", done: 2, total: 5 }) }), { nowSec: NOW_S })!;
        expect(needs.body.aps["dismissal-date"]).toBe(NOW_S + 1800);
        expect(buildApnsRequest(ev({ op: "end" }), { nowSec: NOW_S })!.body.aps["dismissal-date"]).toBe(NOW_S + 60);
        expect(buildApnsRequest(ev({ op: "end", dismissImmediately: true }), { nowSec: NOW_S })!.body.aps["dismissal-date"]).toBe(NOW_S);
        const notes = buildApnsRequest(ev({ op: "end", kind: "notes", entityId: "n1", state: notesState({ phase: "ready", actions: 4 }) }), { nowSec: NOW_S })!;
        expect(notes.body.aps["dismissal-date"]).toBe(NOW_S + 3600);
    });
    it("one body per kind: every content-state key exists in the Swift ContentState, and the required ones are present", () => {
        const events: LiveEvent[] = [
            ev(),
            ev({ kind: "plan", entityId: "p_91", state: planState({ status: "running", done: 3, total: 5, stepTitle: "Review", company: "Acme" }) }),
            ev({ kind: "triage", entityId: "session", state: { headline: "7 replies left", phase: "active", count: 7, total: 12 } }),
            ev({ kind: "notes", entityId: "n1", state: notesState({ phase: "ready", actions: 4, name: "Priya Shah" }) }),
            ev({ kind: "campaign", entityId: "c1", state: campaignState({ sent: 8, limit: 14, replies: 2, name: "Q4", endsAtMs: NOW_MS + 8 * 3600_000 }) }),
        ];
        for (const e of events) {
            const body = buildApnsRequest(e, { nowSec: NOW_S })!.body;
            const keys = Object.keys(body.aps["content-state"]);
            expect(keys.every((k) => SWIFT_KEYS.includes(k)), JSON.stringify(keys)).toBe(true);
            expect(body.aps["content-state"].headline).toBeTruthy();
            expect(body.aps["content-state"].phase).toBeTruthy();
            for (const k of ["startsAt", "endsAt", "progress", "count", "total"]) if (k in body.aps["content-state"]) expect(typeof body.aps["content-state"][k]).toBe("number");
        }
        expect(deepLinkUrl("plan", "p_91")).toBe("plutomis://copilot?plan=p_91");
        expect(deepLinkUrl("triage", "session")).toBe("plutomis://inbox");
        expect(deepLinkUrl("notes", "n1")).toBe("plutomis://meeting-notes/n1");
        expect(deepLinkUrl("campaign", "c1")).toBe("plutomis://campaigns/c1");
    });
    it("the whole body stays under 4 KB: optional parts are dropped first, never the headline and phase", () => {
        const big = ev({ state: { headline: "In call", phase: "live", subtitle: "s".repeat(48), detail: "d".repeat(90), badge: "b".repeat(32), joinUrl: `https://meet.example.com/${"x".repeat(470)}` } });
        const r = buildApnsRequest(big, { nowSec: NOW_S })!;
        expect(Buffer.byteLength(JSON.stringify(r.body))).toBeLessThanOrEqual(APNS_MAX_BYTES);
        // a huge title (static attribute) that cannot fit even without optional state parts is refused, not truncated mid JSON
        const huge: LiveEvent = { ...ev({ op: "start" }), title: "t".repeat(5000) };
        expect(buildApnsRequest(huge, { nowSec: NOW_S })).toBeNull();
    });
});

describe("FCM message", () => {
    it("is a data only message with string values, state as JSON, end carries dismiss", () => {
        const m = buildFcmMessage("fcm-token", ev({ kind: "plan", entityId: "p_91", title: "Outreach for Acme", state: planState({ status: "running", done: 3, total: 5, stepTitle: "Review the sequence" }) })).message;
        expect(m.token).toBe("fcm-token");
        expect(m.android).toEqual({ priority: "HIGH", ttl: "300s" });
        expect((m as any).notification).toBeUndefined();
        expect(m.data).toMatchObject({ gp_live: "1", op: "update", kind: "plan", entity_id: "p_91", title: "Outreach for Acme", deep_link: "plutomis://copilot?plan=p_91" });
        expect(Object.values(m.data).every((v) => typeof v === "string")).toBe(true);
        expect(JSON.parse(m.data.state)).toMatchObject({ headline: "Creating 4 of 5", phase: "running", count: 3, total: 5 });
        expect(buildFcmMessage("t", ev({ op: "end" })).message.data.dismiss).toBe("60");
        expect(buildFcmMessage("t", ev({ op: "end", dismissImmediately: true })).message.data.dismiss).toBe("immediate");
    });
});

describe("quiet hours", () => {
    it("a start is dropped, an update loses its alert, an end is always sent (without a sound)", () => {
        const alert = { title: "a", body: "b" };
        expect(applyQuietHours(ev({ op: "start", alert }), true)).toBeNull();
        expect(applyQuietHours(ev({ op: "update", alert }), true)!.alert).toBeUndefined();
        const end = applyQuietHours(ev({ op: "end", alert }), true)!;
        expect(end.op).toBe("end");
        expect(end.alert).toBeUndefined();
        const open = ev({ op: "start", alert });
        expect(applyQuietHours(open, false)).toBe(open);
    });
});
