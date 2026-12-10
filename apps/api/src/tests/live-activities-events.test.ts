/** Where live events come from: meeting reminders, moves and cancels, plans, notes, the campaign day and the sweep. Database scripted by SQL; the queue captured. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rows: [] as { match: string; rows: any[] }[], sql: [] as string[] }));
vi.mock("@plutomis/db", () => {
    const run = async (sql: string) => {
        const s = sql.replace(/\s+/g, " ");
        db.sql.push(s);
        const hit = db.rows.find((r) => s.includes(r.match));
        return hit ? hit.rows : [];
    };
    return { query: run, queryOne: async (sql: string) => (await run(sql))[0] ?? null, execute: async () => ({ affectedRows: 0 }), getPool: () => ({}) };
});

import { installLiveQueue, LIVE_CAMPAIGN_JOB, LIVE_MEETING_JOB, LIVE_SEND_JOB } from "../services/live/live.service.js";
import { liveCampaignTouched, liveMeetingChanged, liveMeetingStarting, liveNotes, livePlan, runCampaignTick, runLiveSweep, runMeetingPhase } from "../services/live/events.js";

const ON = { MOBILE_PUSH_ENABLED: "true", LIVE_ACTIVITIES_ENABLED: "true" } as any;
const OFF = { MOBILE_PUSH_ENABLED: "true" } as any;
const NOW = Date.parse("2026-11-02T10:00:00Z");
let queued: { name: string; data: any; o?: any }[] = [];
const script = (match: string, rows: any[]) => db.rows.push({ match, rows });
const sends = () => queued.filter((q) => q.name === LIVE_SEND_JOB).map((q) => q.data.event);

beforeEach(() => {
    db.rows = [];
    db.sql = [];
    queued = [];
    installLiveQueue((name, data, o) => void queued.push({ name, data, o }));
});

const booking = { id: "b1", workspace_id: "ws-1", host_user_id: "u1", attendee_name: "Priya Shah", starts_at: new Date(NOW + 12 * 60_000) };

describe("meeting", () => {
    it("the reminder claim starts the countdown and schedules the live and end phases with stable job ids", async () => {
        script("SELECT ends_at, meet_url, lead_id FROM bookings", [{ ends_at: new Date(NOW + 42 * 60_000), meet_url: "https://meet.google.com/abc", lead_id: "l1" }]);
        script("SELECT current_company FROM leads", [{ current_company: "Acme" }]);
        await liveMeetingStarting(booking, undefined, NOW, ON);
        const start = queued[0]!;
        expect(start.name).toBe(LIVE_SEND_JOB);
        expect(start.data.event).toMatchObject({ userId: "u1", kind: "meeting", entityId: "b1", op: "start", title: "Priya Shah", alert: { title: "Meeting in 15 minutes" } });
        expect(start.data.event.state).toMatchObject({ headline: "12 min", phase: "upcoming", subtitle: "Acme", initials: "PS", joinUrl: "https://meet.google.com/abc" });
        const phases = queued.filter((q) => q.name === LIVE_MEETING_JOB);
        expect(phases.map((p) => [p.data.phase, p.o.delayMs])).toEqual([["live", 12 * 60_000], ["end", 42 * 60_000]]);
        expect(phases[0]!.o.jobId).toBe(`live-meeting-b1-${NOW + 12 * 60_000}-live`);
    });
    it("with the flag off nothing is read and nothing is queued", async () => {
        await liveMeetingStarting(booking, undefined, NOW, OFF);
        liveMeetingChanged(booking as any, "meeting_canceled", undefined, NOW, OFF);
        await livePlan({ queryOne: async () => { throw new Error("must not be called"); } }, { workspaceId: "ws-1" }, "p1", "done", OFF);
        await liveNotes("ws-1", "n1", "ready", undefined, OFF);
        expect(queued).toHaveLength(0);
        expect(db.sql).toHaveLength(0);
    });
    it("a phase job acts only when the booking is still confirmed at that start time (a move or cancel makes it a no-op)", async () => {
        const row = { ...booking, ends_at: new Date(NOW + 42 * 60_000), meet_url: null, status: "confirmed" };
        script("FROM bookings WHERE workspace_id = ? AND id = ?", [row]);
        const startsAtMs = NOW + 12 * 60_000;
        expect(await runMeetingPhase({ workspace_id: "ws-1", booking_id: "b1", phase: "live", starts_at_ms: startsAtMs }, undefined, NOW, ON)).toEqual({ queued: true });
        expect(sends()[0]).toMatchObject({ op: "update", state: { headline: "In call", phase: "live" }, at: startsAtMs });
        expect(await runMeetingPhase({ workspace_id: "ws-1", booking_id: "b1", phase: "end", starts_at_ms: startsAtMs }, undefined, NOW, ON)).toEqual({ queued: true });
        expect(sends()[1]).toMatchObject({ op: "end", state: { phase: "ended" } });
        queued = [];
        expect(await runMeetingPhase({ workspace_id: "ws-1", booking_id: "b1", phase: "live", starts_at_ms: startsAtMs - 60_000 }, undefined, NOW, ON)).toEqual({ skipped: "changed" });
        db.rows = [];
        script("FROM bookings WHERE workspace_id = ? AND id = ?", [{ ...row, status: "cancelled" }]);
        expect(await runMeetingPhase({ workspace_id: "ws-1", booking_id: "b1", phase: "live", starts_at_ms: startsAtMs }, undefined, NOW, ON)).toEqual({ skipped: "changed" });
        expect(queued).toHaveLength(0);
    });
    it("a move updates the countdown to the new time; a cancel ends the activity at once; other types are ignored", () => {
        liveMeetingChanged({ ...booking, starts_at: new Date(NOW + 20 * 60_000), ends_at: new Date(NOW + 50 * 60_000) } as any, "meeting_rescheduled", undefined, NOW, ON);
        expect(sends()[0]).toMatchObject({ op: "update", state: { headline: "20 min", phase: "upcoming", startsAt: Math.floor((NOW + 20 * 60_000) / 1000) } });
        liveMeetingChanged(booking as any, "meeting_canceled", undefined, NOW, ON);
        expect(sends()[1]).toMatchObject({ op: "end", dismissImmediately: true });
        liveMeetingChanged(booking as any, "meeting_booked", undefined, NOW, ON);
        expect(sends()).toHaveLength(2);
    });
});

describe("plan", () => {
    const planDb = (status = "running") => ({
        queryOne: async (sql: string) => {
            if (sql.includes("FROM copilot_plans")) return { user_id: "u1", title: "Outreach for Acme" };
            if (sql.includes("COUNT(*)")) return { total: 5, done: 2 };
            if (sql.includes("status = 'running'")) return { title: "Draft the first message" };
            return null;
        },
    });
    it("start and each step: counts and the running step's title, never its arguments", async () => {
        await livePlan(planDb(), { workspaceId: "ws-1" }, "p_91", "start", ON);
        await livePlan(planDb(), { workspaceId: "ws-1" }, "p_91", "running", ON);
        expect(sends().map((e) => e.op)).toEqual(["start", "update"]);
        expect(sends()[1]).toMatchObject({ userId: "u1", kind: "plan", entityId: "p_91", title: "Outreach for Acme", state: { headline: "Creating 3 of 5", phase: "running", count: 2, total: 5, detail: "Draft the first message" } });
        expect(sends()[0].alert).toBeTruthy();
    });
    it("done and needs you end the activity with an alert; cancelled ends it at once", async () => {
        await livePlan(planDb(), { workspaceId: "ws-1" }, "p_91", "done", ON);
        await livePlan(planDb(), { workspaceId: "ws-1" }, "p_91", "needs_you", ON);
        await livePlan(planDb(), { workspaceId: "ws-1" }, "p_91", "cancelled", ON);
        const [done, needs, cancelled] = sends();
        expect(done).toMatchObject({ op: "end", state: { phase: "done" }, alert: { title: "Plan done" } });
        expect(needs).toMatchObject({ op: "end", state: { phase: "needs_you", badge: "Needs you" } });
        expect(cancelled).toMatchObject({ op: "end", dismissImmediately: true });
    });
    it("a failing database never throws into the plan runner", async () => {
        await expect(livePlan({ queryOne: async () => { throw new Error("db down"); } }, { workspaceId: "ws-1" }, "p", "running", ON)).resolves.toBeUndefined();
        expect(queued).toHaveLength(0);
    });
});

describe("notes", () => {
    it("transcribing starts, ready ends with the count of proposed actions (a number, never their text), failure needs you", async () => {
        script("FROM meeting_recordings r LEFT JOIN bookings", [{ created_by: "u1", attendee_name: "Priya Shah" }]);
        script("FROM meeting_note_actions", [{ n: 4 }]);
        await liveNotes("ws-1", "n1", "transcribing", undefined, ON);
        await liveNotes("ws-1", "n1", "ready", undefined, ON);
        await liveNotes("ws-1", "n1", "needs_you", undefined, ON);
        const [a, b, c] = sends();
        expect(a).toMatchObject({ op: "start", kind: "notes", entityId: "n1", state: { headline: "Transcribing", phase: "transcribing" } });
        expect(b).toMatchObject({ op: "end", state: { headline: "Notes ready", count: 4, detail: "4 actions to approve" } });
        expect(c.state.phase).toBe("needs_you");
        // the queries never select a transcript or a summary
        expect(db.sql.join(" ")).not.toMatch(/meeting_transcripts|summary/);
    });
});

describe("campaign day", () => {
    it("a counted invite or reply schedules ONE delayed tick per campaign (job id), other metrics do not", () => {
        liveCampaignTouched("c1", "invites_sent", undefined, ON);
        liveCampaignTouched("c1", "replies", undefined, ON);
        liveCampaignTouched("c1", "profile_views", undefined, ON);
        liveCampaignTouched(undefined, "replies", undefined, ON);
        expect(queued.map((q) => [q.name, q.o.jobId, q.o.delayMs])).toEqual([[LIVE_CAMPAIGN_JOB, "live-campaign-c1", 60_000], [LIVE_CAMPAIGN_JOB, "live-campaign-c1", 60_000]]);
        liveCampaignTouched("c1", "replies", undefined, OFF);
        expect(queued).toHaveLength(2);
    });
    it("the tick reads today's counters and sends an update that starts the activity where none runs", async () => {
        script("FROM campaigns WHERE id = ?", [{ id: "c1", workspace_id: "ws-1", name: "Q4 outreach", daily_limit: 14, owner: "u1" }]);
        script("FROM campaign_metrics", [{ daily_metrics: JSON.stringify([{ date: "2026-11-02", invites_sent: 8, replies: 2 }, { date: "2026-11-01", invites_sent: 14, replies: 5 }]) }]);
        script("FROM push_preferences", [{ timezone: "Asia/Kolkata" }]);
        expect(await runCampaignTick({ campaign_id: "c1" }, undefined, NOW, ON)).toEqual({ queued: true });
        expect(sends()[0]).toMatchObject({ userId: "u1", kind: "campaign", entityId: "c1", op: "update", startIfMissing: true, state: { headline: "Invites 8 of 14", detail: "Replies 2", phase: "active", count: 8, total: 14 } });
        expect(sends()[0].state.endsAt).toBe(Math.floor(Date.parse("2026-11-02T12:30:00Z") / 1000));
    });
});

describe("sweep", () => {
    it("purges old tokens and ends campaign activities after 18:00 in the person's zone, not before", async () => {
        script("DELETE", []);
        script("FROM live_activity_tokens t LEFT JOIN push_preferences", [
            { user_id: "u1", entity_id: "c1", timezone: "Asia/Kolkata" }, // 15:30 IST: still working
            { user_id: "u2", entity_id: "c2", timezone: "America/New_York" }, // 05:00 EST
            { user_id: "u3", entity_id: "c3", timezone: "Pacific/Auckland" }, // 23:00 NZDT: day is over
        ]);
        const r = (await runLiveSweep(undefined, NOW, ON)) as any;
        expect(r.ended).toBe(1);
        expect(sends()).toHaveLength(1);
        expect(sends()[0]).toMatchObject({ userId: "u3", kind: "campaign", entityId: "c3", op: "end" });
        expect(await runLiveSweep(undefined, NOW, OFF)).toEqual({ disabled: true });
    });
});
