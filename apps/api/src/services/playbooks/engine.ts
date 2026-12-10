/**
 * The matcher and the runner. One trigger instance (a PlaybookEvent) is turned into runs, one per rule that matches, and a run into proposals:
 *
 *   gates     the kill switch, the playbook is on, the rule is accepted and enabled, the scope and the conditions hold
 *   dedupe    the run's fingerprint (rule + entity + trigger instance) is unique: the same event delivered ten times gives one run; a crashed attempt is resumed
 *   limits    a cooldown per rule and entity, a weekly cap per lead, a daily cap of proposals per workspace, a quiet window and a delay (a delayed run waits
 *             as "scheduled" and is released by the sweeper, which checks the gates again)
 *   result    proposals (playbook_actions). A rule set to "act with undo" runs its INTERNAL steps by itself; everything else waits for a person.
 *
 * Nothing here sends a message, books, starts or stops a campaign or touches a limit. Runs inside a queue job with retries; every step is idempotent.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import type { LlmFn } from "../bot/llm.js";
import { compileConditions, endOfQuietWindow, evaluateConditions, inQuietWindow, runFingerprint, TRIGGER_INFO, type Autonomy, type Conditions, type RuleAction, type Trigger } from "../../lib/playbooks.js";
import { createMeter } from "../brain-check/settings.service.js";
import { dbTime, getSettings, iso, ms, parseJson, type PbCtx } from "./common.js";
import { loadEventContext, loadFacts, type EventContext } from "./context.js";
import type { PlaybookEvent } from "./events.js";
import { materializeRule, type RuleLike, type VoiceDeps } from "./materialize.js";
import { notifyOwner, refreshRunStatus, runAutomatic } from "./actions.service.js";
import type { RuleSource } from "./store.service.js";

export type EngineDeps = { llm?: LlmFn | null; now?: () => number; log?: any };
export type RunOutcome = { rule_id: string; run_id: string | null; status: string; reason?: string; actions: number; auto_executed: number };
export type ProcessResult = { matched: number; runs: RunOutcome[]; skipped?: "kill_switch" | "no_rules" };

type RuleRow = {
    id: string; playbook_id: string; title: string; trigger_event: Trigger; conditions_json: string | null; actions_json: string; autonomy: Autonomy; cooldown_hours: number; max_per_lead_per_week: number; delay_minutes: number;
    source_json: string | null; pb_owner: string; scope_type: "workspace" | "segment" | "campaign"; scope_id: string | null; pb_name: string; pb_status: string; enabled: number; review_state: string;
};

const RULE_SELECT = `r.*, p.created_by AS pb_owner, p.scope_type, p.scope_id, p.name AS pb_name, p.status AS pb_status`;
const RULE_FROM = `FROM playbook_rules r JOIN playbooks p ON p.workspace_id = r.workspace_id AND p.id = r.playbook_id`;
const LIVE = `r.enabled = 1 AND r.review_state = 'accepted' AND r.autonomy <> 'off' AND p.status = 'on'`;
const PROPOSAL_TTL_MS = 14 * 86_400_000;

export async function rulesFor(ws: string, trigger: Trigger): Promise<RuleRow[]> {
    return (await query(`SELECT ${RULE_SELECT} ${RULE_FROM} WHERE r.workspace_id = ? AND r.trigger_event = ? AND ${LIVE} ORDER BY p.created_at, r.position, r.id`, [ws, trigger])) as RuleRow[];
}

const ruleLike = (r: RuleRow): RuleLike => ({ id: String(r.id), title: String(r.title), autonomy: r.autonomy, actions: parseJson<RuleAction[]>(r.actions_json, []), source: parseJson<RuleSource | null>(r.source_json, null) });
const conditionsOf = (r: RuleRow): Conditions => {
    const c = compileConditions(parseJson(r.conditions_json, {}));
    return c.ok ? c.conditions : {};
};

/** Does the event fall inside the playbook's scope (the whole workspace, one segment, or one campaign)? */
async function inScope(ws: string, r: RuleRow, ec: EventContext, now: number): Promise<boolean> {
    if (r.scope_type === "workspace") return true;
    if (r.scope_type === "campaign") return !!r.scope_id && (ec.lead?.campaign_id ?? ec.event.campaignId) === r.scope_id;
    const f = await loadFacts(ws, ec, { segment_ids: r.scope_id ? [r.scope_id] : undefined }, now);
    return !!r.scope_id && f.segmentId === r.scope_id;
}

const countRuns = async (sql: string, params: unknown[]) => Number(((await queryOne(sql, params as any)) as any)?.n ?? 0);

async function skipRun(ws: string, runId: string, reason: string, detail?: Record<string, unknown>) {
    await execute(`UPDATE playbook_runs SET status = 'skipped', reason = ?, detail_json = COALESCE(?, detail_json) WHERE workspace_id = ? AND id = ?`, [reason, detail ? JSON.stringify(detail) : null, ws, runId]);
}

/** Cooldown, weekly cap and daily cap. Returns the reason to hold the run back, or null. Counts only OTHER runs that were not skipped. */
async function holdReason(ws: string, r: RuleRow, run: { id: string; created_at: unknown }, ids: { lead_id: string | null; entity_id: string }, settings: { daily_cap: number }, now: number): Promise<string | null> {
    const live = `status IN ('scheduled','active','done')`;
    if (Number(r.cooldown_hours) > 0) {
        const since = dbTime(now - Number(r.cooldown_hours) * 3_600_000);
        const n = await countRuns(`SELECT COUNT(*) AS n FROM playbook_runs WHERE workspace_id = ? AND rule_id = ? AND entity_id = ? AND id <> ? AND ${live} AND created_at >= ? AND (created_at < ? OR (created_at = ? AND id < ?))`, [ws, r.id, ids.entity_id, run.id, since, run.created_at, run.created_at, run.id]);
        if (n > 0) return "cooldown";
    }
    const week = dbTime(now - 7 * 86_400_000);
    const perLead = ids.lead_id
        ? await countRuns(`SELECT COUNT(*) AS n FROM playbook_runs WHERE workspace_id = ? AND rule_id = ? AND lead_id = ? AND id <> ? AND ${live} AND created_at >= ?`, [ws, r.id, ids.lead_id, run.id, week])
        : await countRuns(`SELECT COUNT(*) AS n FROM playbook_runs WHERE workspace_id = ? AND rule_id = ? AND entity_id = ? AND id <> ? AND ${live} AND created_at >= ?`, [ws, r.id, ids.entity_id, run.id, week]);
    if (perLead >= Number(r.max_per_lead_per_week)) return "weekly_cap";
    const today = await countRuns(`SELECT COUNT(*) AS n FROM playbook_actions WHERE workspace_id = ? AND created_at >= ?`, [ws, dbTime(now - 86_400_000)]);
    if (today >= settings.daily_cap) return "daily_cap";
    return null;
}

const entityKey = (e: PlaybookEvent) => e.entityId;

/** Matches one event against every live rule of the workspace. Safe to call again with the same event. */
export async function processEvent(event: PlaybookEvent, deps: EngineDeps = {}): Promise<ProcessResult> {
    const ws = event.workspaceId;
    const now = (deps.now ?? Date.now)();
    const settings = await getSettings(ws);
    if (settings.kill_switch) return { matched: 0, runs: [], skipped: "kill_switch" };
    const rules = await rulesFor(ws, event.trigger);
    if (rules.length === 0) return { matched: 0, runs: [], skipped: "no_rules" };
    const ec = await loadEventContext(ws, event, rules[0]!.pb_owner);
    if (!ec) return { matched: 0, runs: [] };
    const out: RunOutcome[] = [];
    for (const r of rules) {
        // a reminder rule is due only in the window before the meeting starts; the scanner offers the event again until then
        if (event.trigger === "meeting_reminder_due") {
            const start = event.facts?.startsAt;
            if (!start || now >= start || now < start - Number(r.delay_minutes) * 60_000) continue;
        }
        if (!(await inScope(ws, r, ec, now))) continue;
        const cond = conditionsOf(r);
        const facts = await loadFacts(ws, ec, cond, now);
        if (!evaluateConditions(cond, facts).ok) continue;
        out.push(await startRun(ws, r, ec, settings, now, deps));
    }
    return { matched: out.length, runs: out };
}

async function startRun(ws: string, r: RuleRow, ec: EventContext, settings: Awaited<ReturnType<typeof getSettings>>, now: number, deps: EngineDeps): Promise<RunOutcome> {
    const e = ec.event;
    const fingerprint = runFingerprint(r.id, entityKey(e), e.trigger, e.ref);
    const runId = randomUUID();
    const ins: any = await execute(
        `INSERT IGNORE INTO playbook_runs (id, workspace_id, playbook_id, rule_id, trigger_event, trigger_ref, entity_type, entity_id, lead_id, person_id, deal_id, booking_id, status, detail_json, fingerprint, event_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
        [runId, ws, r.playbook_id, r.id, e.trigger, e.ref.slice(0, 191), e.entityType, entityKey(e).slice(0, 64), ec.ids.lead_id, ec.ids.person_id, ec.ids.deal_id, ec.ids.booking_id, JSON.stringify({ event: e }), fingerprint, dbTime(e.occurredAt)],
    );
    let id: string = runId;
    if ((ins.affectedRows ?? 0) === 0) {
        // the same trigger instance again: a finished or running run is left alone; one that crashed before it finished (still pending after two minutes) is resumed
        const prev = (await queryOne(`SELECT id, status, created_at, updated_at FROM playbook_runs WHERE workspace_id = ? AND fingerprint = ?`, [ws, fingerprint])) as any;
        if (!prev) return { rule_id: r.id, run_id: null, status: "duplicate", actions: 0, auto_executed: 0 };
        if (prev.status !== "pending" || now - ms(prev.updated_at) < 120_000) return { rule_id: r.id, run_id: String(prev.id), status: "duplicate", actions: 0, auto_executed: 0 };
        id = String(prev.id);
    }
    const run = (await queryOne(`SELECT id, created_at FROM playbook_runs WHERE workspace_id = ? AND id = ?`, [ws, id])) as any;
    const entity_id = entityKey(e).slice(0, 64);
    const reason = await holdReason(ws, r, run, { lead_id: ec.ids.lead_id, entity_id }, settings, now);
    if (reason) {
        await skipRun(ws, id, reason);
        return { rule_id: r.id, run_id: id, status: "skipped", reason, actions: 0, auto_executed: 0 };
    }
    // delay and quiet window: a run that is not due yet waits as "scheduled"
    let due = e.trigger === "meeting_reminder_due" ? now : e.occurredAt + Number(r.delay_minutes) * 60_000;
    const quiet = { start: settings.quiet_start, end: settings.quiet_end, tz: settings.timezone };
    if (inQuietWindow(Math.max(due, now), quiet)) due = endOfQuietWindow(Math.max(due, now), quiet);
    if (due > now) {
        await execute(`UPDATE playbook_runs SET status = 'scheduled', due_at = ? WHERE workspace_id = ? AND id = ?`, [dbTime(due), ws, id]);
        return { rule_id: r.id, run_id: id, status: "scheduled", actions: 0, auto_executed: 0 };
    }
    return activateRun(ws, id, r, ec, now, deps);
}

/** Makes the proposals of a run that is due. Idempotent: the actions are unique per run and position. */
async function activateRun(ws: string, runId: string, r: RuleRow, ec: EventContext, now: number, deps: EngineDeps): Promise<RunOutcome> {
    const settings = await getSettings(ws);
    // the cap is checked again with the number of proposals about to be added
    const rule = ruleLike(r);
    let voice: VoiceDeps = null;
    if (deps.llm && rule.actions.some((a) => a.kind === "followup_message_draft" && a.style === "voice")) {
        voice = { llm: deps.llm, meter: await createMeter(ws, 4).catch(() => null as any), userId: ec.ownerUserId };
        if (!voice.meter) voice = null;
    }
    const m = await materializeRule(rule, ec, { now, voice });
    if (m.actions.length === 0) {
        await skipRun(ws, runId, "no_actions", { dropped: m.dropped });
        return { rule_id: r.id, run_id: runId, status: "skipped", reason: "no_actions", actions: 0, auto_executed: 0 };
    }
    const today = await countRuns(`SELECT COUNT(*) AS n FROM playbook_actions WHERE workspace_id = ? AND created_at >= ? AND run_id <> ?`, [ws, dbTime(now - 86_400_000), runId]);
    if (today + m.actions.length > settings.daily_cap) {
        await skipRun(ws, runId, "daily_cap", { dropped: m.dropped });
        return { rule_id: r.id, run_id: runId, status: "skipped", reason: "daily_cap", actions: 0, auto_executed: 0 };
    }
    const e = ec.event;
    const evidence = JSON.stringify({ trigger: e.trigger, trigger_label: TRIGGER_INFO[e.trigger].label, rule_title: r.title, playbook_name: r.pb_name, event_at: iso(new Date(e.occurredAt)), source: ruleLike(r).source, verdict_by: e.facts?.verdictBy ?? null });
    const ids: string[] = [];
    for (const a of m.actions) {
        const id = randomUUID();
        const res: any = await execute(
            `INSERT IGNORE INTO playbook_actions (id, workspace_id, run_id, playbook_id, rule_id, position, kind, status, autonomy, title, payload_json, evidence_json, flags_json, lead_id, person_id, deal_id, booking_id, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, ws, runId, r.playbook_id, r.id, a.position, a.kind, a.autonomy, a.title.slice(0, 255), JSON.stringify(a.payload), evidence, a.flags.length ? JSON.stringify(a.flags) : null, ec.ids.lead_id, ec.ids.person_id, ec.ids.deal_id, ec.ids.booking_id, dbTime(now + PROPOSAL_TTL_MS)],
        );
        if ((res.affectedRows ?? 0) === 1) ids.push(id);
    }
    await execute(`UPDATE playbook_runs SET status = 'active', due_at = NULL, detail_json = ? WHERE workspace_id = ? AND id = ? AND status IN ('pending','scheduled')`, [JSON.stringify({ event: e, dropped: m.dropped }), ws, runId]);
    await execute(`UPDATE playbooks SET last_triggered_at = NOW(3) WHERE workspace_id = ? AND id = ?`, [ws, r.playbook_id]);
    let auto = 0;
    for (const a of m.actions) {
        if (a.autonomy !== "act_with_undo") continue;
        const row = (await queryOne(`SELECT id FROM playbook_actions WHERE workspace_id = ? AND run_id = ? AND position = ?`, [ws, runId, a.position])) as any;
        if (row && (await runAutomatic(ws, String(row.id), ec.ownerUserId, deps.log, now)) === "executed") auto++;
    }
    await refreshRunStatus(ws, runId);
    const waiting = Number(((await queryOne(`SELECT COUNT(*) AS n FROM playbook_actions WHERE workspace_id = ? AND run_id = ? AND status IN ('proposed','failed')`, [ws, runId])) as any)?.n ?? 0);
    if (ids.length > 0 && waiting > 0) await notifyOwner(ws, ec.ownerUserId, waiting, r.title, `${r.pb_name}: ${ec.vars.full_name || TRIGGER_INFO[e.trigger].label}`);
    return { rule_id: r.id, run_id: runId, status: "active", actions: m.actions.length, auto_executed: auto };
}

/** A scheduled run that is due: the gates are checked again (still on, still matches, not already rebooked), then it makes its proposals. */
export async function releaseRun(ws: string, runId: string, deps: EngineDeps = {}): Promise<RunOutcome | null> {
    const now = (deps.now ?? Date.now)();
    const run = (await queryOne(`SELECT * FROM playbook_runs WHERE workspace_id = ? AND id = ? AND status = 'scheduled' AND due_at <= ?`, [ws, runId, dbTime(now)])) as any;
    if (!run) return null;
    const claim: any = await execute(`UPDATE playbook_runs SET status = 'pending' WHERE workspace_id = ? AND id = ? AND status = 'scheduled'`, [ws, runId]);
    if ((claim.affectedRows ?? 0) !== 1) return null;
    const event = parseJson<{ event?: PlaybookEvent }>(run.detail_json, {}).event;
    const r = (await queryOne(`SELECT ${RULE_SELECT} ${RULE_FROM} WHERE r.workspace_id = ? AND r.id = ?`, [ws, run.rule_id])) as RuleRow | null;
    const settings = await getSettings(ws);
    const skip = async (reason: string) => {
        await skipRun(ws, runId, reason);
        return { rule_id: String(run.rule_id), run_id: runId, status: "skipped", reason, actions: 0, auto_executed: 0 } as RunOutcome;
    };
    if (!event || !r) return skip("rule_gone");
    if (settings.kill_switch) return skip("kill_switch");
    if (!(r.enabled && r.review_state === "accepted" && r.autonomy !== "off" && r.pb_status === "on")) return skip("switched_off");
    const ec = await loadEventContext(ws, event, r.pb_owner);
    if (!ec) return skip("record_gone");
    if (!(await inScope(ws, r, ec, now))) return skip("out_of_scope");
    const cond = conditionsOf(r);
    if (!evaluateConditions(cond, await loadFacts(ws, ec, cond, now)).ok) return skip("conditions_changed");
    if (event.trigger === "meeting_no_show" && ec.ids.person_id) {
        const again = await queryOne(`SELECT id FROM bookings WHERE workspace_id = ? AND person_id = ? AND status = 'confirmed' AND starts_at > UTC_TIMESTAMP(3) LIMIT 1`, [ws, ec.ids.person_id]);
        if (again) return skip("already_rebooked");
    }
    return activateRun(ws, runId, r, ec, now, deps);
}

/** The sweeper: scheduled runs that are due (a few at a time, oldest first). */
export async function dueRunIds(limit = 50, now = Date.now()): Promise<{ workspace_id: string; id: string }[]> {
    return (await query(`SELECT workspace_id, id FROM playbook_runs WHERE status = 'scheduled' AND due_at <= ? ORDER BY due_at LIMIT ${Math.min(limit, 200)}`, [dbTime(now)])) as any[];
}
/** Runs that crashed half way: still pending a few minutes after they were made. They are picked up again by the next delivery of their event or released here. */
export async function stuckPendingRuns(limit = 20, now = Date.now()): Promise<{ workspace_id: string; id: string; event: PlaybookEvent | null }[]> {
    const rows = (await query(`SELECT workspace_id, id, detail_json FROM playbook_runs WHERE status = 'pending' AND updated_at < ? ORDER BY updated_at LIMIT ${Math.min(limit, 100)}`, [dbTime(now - 5 * 60_000)])) as any[];
    return rows.map((r) => ({ workspace_id: String(r.workspace_id), id: String(r.id), event: parseJson<{ event?: PlaybookEvent }>(r.detail_json, {}).event ?? null }));
}

export type { PbCtx };
