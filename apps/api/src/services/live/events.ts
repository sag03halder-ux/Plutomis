/**
 * Where each live event comes from in the existing backend (spec: docs/LIVE_ACTIVITIES.md section 5). Every function here
 *   - returns at once when the live sender is switched off (BEFORE touching the database), so production behaves exactly as before the flags are on,
 *   - never throws and never blocks the caller (callers use `void`),
 *   - carries names and counts only: a person's or plan's name, a company, step titles, counts, times, a join link. Never message text or a transcript.
 */
import { query, queryOne } from "@plutomis/db";
import { campaignState, isLiveActivitiesEnabled, localDayEndMs, meetingState, notesState, planState, type LiveKind } from "../../lib/live-activities.js";
import { enqueueLiveJob, LIVE_CAMPAIGN_JOB, LIVE_MEETING_JOB, liveEvent } from "./live.service.js";

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void; error?: (...a: any[]) => void };
const dbMs = (v: unknown): number => (v instanceof Date ? v.getTime() : Date.parse(`${String(v).replace(" ", "T")}${String(v).includes("Z") ? "" : "Z"}`));
const swallow = (log: Log | undefined) => (err: any) => log?.warn?.({ err: err?.message }, "[LIVE] event source failed");

// ---- meetings ------------------------------------------------------------------------------------------------------------------------

export type MeetingRow = { id: string; workspace_id: string; host_user_id: string; attendee_name?: string | null; starts_at: unknown; ends_at?: unknown; meet_url?: string | null; lead_id?: string | null };

async function companyOf(workspaceId: string, leadId: string | null | undefined): Promise<string | null> {
    if (!leadId) return null;
    const r = (await queryOne(`SELECT current_company FROM leads WHERE workspace_id = ? AND id = ? LIMIT 1`, [workspaceId, leadId])) as any;
    return r?.current_company ? String(r.current_company) : null;
}

/** The 15 minute reminder claim won: start the countdown now, and schedule the two phase changes (each re-reads the booking, so a move or cancel makes them no-ops). */
export async function liveMeetingStarting(row: MeetingRow, log?: Log, now = Date.now(), env: NodeJS.ProcessEnv = process.env): Promise<void> {
    if (!isLiveActivitiesEnabled(env)) return;
    try {
        const full = (await queryOne(`SELECT ends_at, meet_url, lead_id FROM bookings WHERE workspace_id = ? AND id = ? LIMIT 1`, [row.workspace_id, row.id])) as any;
        const startsAtMs = dbMs(row.starts_at);
        const endsAtMs = full?.ends_at ? dbMs(full.ends_at) : startsAtMs + 30 * 60_000;
        const company = await companyOf(row.workspace_id, full?.lead_id ?? row.lead_id).catch(() => null);
        const state = meetingState({ phase: "upcoming", startsAtMs, endsAtMs, name: row.attendee_name, company, joinUrl: full?.meet_url ?? row.meet_url, nowMs: now });
        liveEvent({ userId: row.host_user_id, workspaceId: row.workspace_id, kind: "meeting", entityId: row.id, op: "start", title: row.attendee_name || "Meeting", state, alert: { title: "Meeting in 15 minutes", body: [row.attendee_name, company].filter(Boolean).join(", ") || "Your meeting is about to start" }, at: now }, log, { env, jobId: `live-meeting-${row.id}-${startsAtMs}-start` });
        const id = (phase: string) => `live-meeting-${row.id}-${startsAtMs}-${phase}`;
        enqueueLiveJob(LIVE_MEETING_JOB, { workspace_id: row.workspace_id, booking_id: row.id, phase: "live", starts_at_ms: startsAtMs }, { delayMs: Math.max(0, startsAtMs - now), jobId: id("live") }, log, env);
        enqueueLiveJob(LIVE_MEETING_JOB, { workspace_id: row.workspace_id, booking_id: row.id, phase: "end", starts_at_ms: startsAtMs }, { delayMs: Math.max(0, endsAtMs - now), jobId: id("end") }, log, env);
    } catch (err) {
        swallow(log)(err);
    }
}

/** The delayed job at the start or end time: acts only when the booking is still confirmed at that start time. */
export async function runMeetingPhase(data: { workspace_id: string; booking_id: string; phase: "live" | "end"; starts_at_ms: number }, log?: Log, now = Date.now(), env: NodeJS.ProcessEnv = process.env) {
    if (!isLiveActivitiesEnabled(env)) return { skipped: "disabled" as const };
    try {
        const b = (await queryOne(`SELECT id, workspace_id, host_user_id, attendee_name, starts_at, ends_at, meet_url, lead_id, status FROM bookings WHERE workspace_id = ? AND id = ? LIMIT 1`, [data.workspace_id, data.booking_id])) as any;
        if (!b || b.status !== "confirmed" || dbMs(b.starts_at) !== data.starts_at_ms) return { skipped: "changed" as const };
        const startsAtMs = dbMs(b.starts_at);
        const endsAtMs = dbMs(b.ends_at);
        const recording = data.phase === "live" ? !!(await queryOne(`SELECT id FROM meeting_recordings WHERE workspace_id = ? AND booking_id = ? AND state = 'recording' LIMIT 1`, [b.workspace_id, b.id]).catch(() => null)) : false;
        const state = meetingState({ phase: data.phase === "live" ? "live" : "ended", startsAtMs, endsAtMs, name: b.attendee_name, joinUrl: b.meet_url, recording, nowMs: now });
        const ok = liveEvent({ userId: b.host_user_id, workspaceId: b.workspace_id, kind: "meeting", entityId: b.id, op: data.phase === "live" ? "update" : "end", title: b.attendee_name || "Meeting", state, at: data.phase === "live" ? startsAtMs : endsAtMs }, log, { env });
        return { queued: ok };
    } catch (err) {
        swallow(log)(err);
        return { skipped: "error" as const };
    }
}

/** A booking moved or was cancelled (tellHost). A move updates the countdown to the new time; a cancel ends the activity at once. */
export function liveMeetingChanged(row: MeetingRow, type: string, log?: Log, now = Date.now(), env: NodeJS.ProcessEnv = process.env): void {
    if (!isLiveActivitiesEnabled(env)) return;
    try {
        if (type !== "meeting_rescheduled" && type !== "meeting_canceled") return;
        const startsAtMs = dbMs(row.starts_at);
        const endsAtMs = row.ends_at ? dbMs(row.ends_at) : startsAtMs + 30 * 60_000;
        if (type === "meeting_canceled") {
            liveEvent({ userId: row.host_user_id, workspaceId: row.workspace_id, kind: "meeting", entityId: row.id, op: "end", title: row.attendee_name || "Meeting", state: { headline: "Meeting cancelled", phase: "ended" }, dismissImmediately: true, at: now }, log, { env });
        } else if (startsAtMs > now) {
            liveEvent({ userId: row.host_user_id, workspaceId: row.workspace_id, kind: "meeting", entityId: row.id, op: "update", title: row.attendee_name || "Meeting", state: meetingState({ phase: "upcoming", startsAtMs, endsAtMs, name: row.attendee_name, joinUrl: row.meet_url, nowMs: now }), at: now }, log, { env });
        }
    } catch (err) {
        swallow(log)(err);
    }
}

// ---- Pluto plans -------------------------------------------------------------------------------------------------------------------

type PlanDb = { queryOne: (sql: string, p?: any[]) => Promise<any>; query?: (sql: string, p?: any[]) => Promise<any> };

/** Reads the plan and its step counts and sends the matching state. `phase` is what the caller knows: running, done, needs_you, or cancelled (ends the activity). */
export async function livePlan(db: PlanDb, ctx: { workspaceId: string; log?: Log }, planId: string, phase: "start" | "running" | "done" | "needs_you" | "cancelled", env: NodeJS.ProcessEnv = process.env): Promise<void> {
    if (!isLiveActivitiesEnabled(env)) return;
    try {
        const plan = await db.queryOne(`SELECT user_id, title FROM copilot_plans WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, planId]);
        if (!plan?.user_id) return;
        const counts = await db.queryOne(
            `SELECT COUNT(*) AS total, SUM(status = 'done') AS done FROM copilot_plan_steps WHERE workspace_id = ? AND plan_id = ? AND status <> 'skipped'`,
            [ctx.workspaceId, planId],
        );
        const running = phase === "running" || phase === "start" ? await db.queryOne(`SELECT title FROM copilot_plan_steps WHERE workspace_id = ? AND plan_id = ? AND status = 'running' ORDER BY position LIMIT 1`, [ctx.workspaceId, planId]) : null;
        const total = Number(counts?.total ?? 0);
        const done = Number(counts?.done ?? 0);
        const base = { userId: String(plan.user_id), workspaceId: ctx.workspaceId, kind: "plan" as LiveKind, entityId: planId, title: String(plan.title || "Plan") };
        if (phase === "cancelled") {
            liveEvent({ ...base, op: "end", state: { headline: "Plan cancelled", phase: "ended" }, dismissImmediately: true }, ctx.log, { env });
        } else if (phase === "done") {
            liveEvent({ ...base, op: "end", state: planState({ status: "done", done, total }), alert: { title: "Plan done", body: `${base.title}` }, at: Date.now() }, ctx.log, { env });
        } else if (phase === "needs_you") {
            liveEvent({ ...base, op: "end", state: planState({ status: "needs_you", done, total }), alert: { title: "A plan needs you", body: `${base.title}` }, at: Date.now() }, ctx.log, { env });
        } else {
            liveEvent({ ...base, op: phase === "start" ? "start" : "update", state: planState({ status: "running", done, total, stepTitle: running?.title ?? null }), ...(phase === "start" ? { alert: { title: "Creating", body: base.title } } : {}) }, ctx.log, { env });
        }
    } catch (err) {
        swallow(ctx.log)(err);
    }
}

// ---- meeting notes ---------------------------------------------------------------------------------------------------------------------

/** Notes pipeline: transcribing, ready (with the count of proposed actions), or failed. */
export async function liveNotes(workspaceId: string, noteId: string, phase: "transcribing" | "ready" | "needs_you", log?: Log, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    if (!isLiveActivitiesEnabled(env)) return;
    try {
        const rec = (await queryOne(`SELECT r.created_by, b.attendee_name FROM meeting_recordings r LEFT JOIN bookings b ON b.workspace_id = r.workspace_id AND b.id = r.booking_id WHERE r.workspace_id = ? AND r.id = ? LIMIT 1`, [workspaceId, noteId])) as any;
        if (!rec?.created_by) return;
        const name = rec.attendee_name ? String(rec.attendee_name) : null;
        const base = { userId: String(rec.created_by), workspaceId, kind: "notes" as LiveKind, entityId: noteId, title: name || "Meeting notes" };
        if (phase === "transcribing") {
            liveEvent({ ...base, op: "start", state: notesState({ phase, name }), alert: { title: "Writing your notes", body: name || "Meeting notes" } }, log, { env });
            return;
        }
        let actions = 0;
        if (phase === "ready") actions = Number(((await queryOne(`SELECT COUNT(*) AS n FROM meeting_note_actions WHERE workspace_id = ? AND note_id = ? AND status = 'proposed'`, [workspaceId, noteId])) as any)?.n ?? 0);
        liveEvent({ ...base, op: "end", state: notesState({ phase, name, actions }), alert: { title: phase === "ready" ? "Notes ready" : "Notes need you", body: name || "Meeting notes" } }, log, { env });
    } catch (err) {
        swallow(log)(err);
    }
}

// ---- campaign day (opt in) -----------------------------------------------------------------------------------------------------------------

/** After a sent invite or a reply is counted: one delayed job per campaign (the jobId makes it one per minute), which reads today's counters when it runs. */
export function liveCampaignTouched(campaignId: string | undefined, metric: string, log?: Log, env: NodeJS.ProcessEnv = process.env): void {
    if (!campaignId || (metric !== "invites_sent" && metric !== "replies")) return;
    enqueueLiveJob(LIVE_CAMPAIGN_JOB, { campaign_id: campaignId }, { delayMs: 60_000, jobId: `live-campaign-${campaignId}` }, log, env);
}

export async function runCampaignTick(data: { campaign_id: string }, log?: Log, now = Date.now(), env: NodeJS.ProcessEnv = process.env) {
    if (!isLiveActivitiesEnabled(env)) return { skipped: "disabled" as const };
    try {
        const c = (await queryOne(`SELECT id, workspace_id, name, daily_limit, COALESCE(created_by, user_id) AS owner FROM campaigns WHERE id = ? LIMIT 1`, [data.campaign_id])) as any;
        if (!c?.owner) return { skipped: "no_owner" as const };
        const m = (await queryOne(`SELECT daily_metrics FROM campaign_metrics WHERE campaign_id = ? LIMIT 1`, [c.id])) as any;
        let days: any[] = [];
        try {
            days = JSON.parse(String(m?.daily_metrics || "[]"));
        } catch {
            days = [];
        }
        const today = new Date(now).toISOString().slice(0, 10);
        const day = Array.isArray(days) ? days.find((d) => d?.date === today) : null;
        const prefs = (await queryOne(`SELECT timezone FROM push_preferences WHERE user_id = ? LIMIT 1`, [String(c.owner)])) as any;
        const state = campaignState({ sent: Number(day?.invites_sent ?? 0), limit: Number(c.daily_limit ?? 0) || null, replies: Number(day?.replies ?? 0), name: c.name, endsAtMs: localDayEndMs(now, prefs?.timezone) });
        const ok = liveEvent({ userId: String(c.owner), workspaceId: String(c.workspace_id), kind: "campaign", entityId: String(c.id), op: "update", startIfMissing: true, title: String(c.name || "Campaign"), state, alert: { title: String(c.name || "Campaign"), body: "Today's sends are under way" }, at: now }, log, { env });
        return { queued: ok };
    } catch (err) {
        swallow(log)(err);
        return { skipped: "error" as const };
    }
}

/** The minute sweep: purge old tokens and end campaign activities once the person's working day (18:00 local) is over. */
export async function runLiveSweep(log?: Log, now = Date.now(), env: NodeJS.ProcessEnv = process.env) {
    if (!isLiveActivitiesEnabled(env)) return { disabled: true as const };
    const out = { purged: 0, ended: 0 };
    try {
        const { purgeLiveTokens } = await import("./tokens.service.js");
        const { localMinutes } = await import("../../lib/mobile-push.js");
        out.purged = await purgeLiveTokens();
        const rows = (await query(
            `SELECT t.user_id, t.entity_id, p.timezone FROM live_activity_tokens t LEFT JOIN push_preferences p ON p.user_id = t.user_id WHERE t.type = 'update' AND t.kind = 'campaign' AND t.revoked_at IS NULL LIMIT 500`,
        )) as any[];
        for (const r of rows) {
            if (!r.entity_id || localMinutes(new Date(now), r.timezone || "UTC") < 18 * 60) continue;
            if (liveEvent({ userId: String(r.user_id), kind: "campaign", entityId: String(r.entity_id), op: "end", title: "Campaign", state: { headline: "Day finished", phase: "ended" }, at: now }, log, { env })) out.ended++;
        }
    } catch (err) {
        swallow(log)(err);
    }
    return out;
}
