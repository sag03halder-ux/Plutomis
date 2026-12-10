/** Read side and small writes around runs: the history of a playbook, the overview numbers, and a person saying how a meeting went. */
import { query, queryOne } from "@plutomis/db";
import { TRIGGER_INFO, type Trigger } from "../../lib/playbooks.js";
import { PlaybookError, conflict, getSettings, iso, isAdmin, notFound, parseJson, requireApprover, visibleActionSql, type PbCtx } from "./common.js";
import { waitingCount } from "./actions.service.js";
import { processEvent } from "./engine.js";
import { enqueueEvent } from "./events.js";
import { emitMeetingResult, hasHeldVerdict } from "./sources.js";
import { loadPlaybookRow } from "./store.service.js";

export const RUN_REASONS: Record<string, string> = {
    cooldown: "It already ran for this record recently.", weekly_cap: "The weekly limit for this lead was reached.", daily_cap: "The daily limit of proposals was reached.", no_actions: "None of its steps could be made for this record.",
    kill_switch: "Playbooks were paused.", switched_off: "The rule or playbook was switched off before it ran.", conditions_changed: "The conditions no longer held when it was due.", out_of_scope: "The record left the playbook's scope.",
    already_rebooked: "The person had booked again, so the rebooking steps were skipped.", rule_gone: "The rule was removed.", record_gone: "The record was removed.",
};

export async function listRuns(ctx: PbCtx, playbookId: string, o: { limit?: number } = {}) {
    await loadPlaybookRow(ctx.workspaceId, playbookId);
    const limit = Math.min(Math.max(Math.trunc(o.limit ?? 30), 1), 100);
    const rows = (await query(
        `SELECT pr.*, r.title AS rule_title, l.name AS lead_name, pe.full_name AS person_name, d.title AS deal_title, b.attendee_name,
                (SELECT COUNT(*) FROM playbook_actions pa WHERE pa.workspace_id = pr.workspace_id AND pa.run_id = pr.id) AS action_count,
                (SELECT COUNT(*) FROM playbook_actions pa WHERE pa.workspace_id = pr.workspace_id AND pa.run_id = pr.id AND pa.status = 'executed') AS executed_count,
                (SELECT COUNT(*) FROM playbook_actions pa WHERE pa.workspace_id = pr.workspace_id AND pa.run_id = pr.id AND pa.status IN ('proposed','failed')) AS waiting_count
           FROM playbook_runs pr LEFT JOIN playbook_rules r ON r.workspace_id = pr.workspace_id AND r.id = pr.rule_id
           LEFT JOIN leads l ON l.workspace_id = pr.workspace_id AND l.id = pr.lead_id LEFT JOIN people pe ON pe.workspace_id = pr.workspace_id AND pe.id = pr.person_id
           LEFT JOIN deals d ON d.workspace_id = pr.workspace_id AND d.id = pr.deal_id LEFT JOIN bookings b ON b.workspace_id = pr.workspace_id AND b.id = pr.booking_id
          WHERE pr.workspace_id = ? AND pr.playbook_id = ? AND ${visibleActionSql(ctx, "pr")} ORDER BY pr.created_at DESC, pr.id LIMIT ${limit}`,
        [ctx.workspaceId, playbookId],
    )) as any[];
    return rows.map((r) => ({
        id: String(r.id), rule_id: String(r.rule_id), rule_title: r.rule_title ?? null, trigger: r.trigger_event as Trigger, trigger_label: TRIGGER_INFO[r.trigger_event as Trigger]?.label ?? r.trigger_event, status: r.status as string,
        reason: r.reason ?? null, reason_text: r.reason ? RUN_REASONS[r.reason] ?? String(r.reason).replace(/_/g, " ") : null, subject: r.lead_name ?? r.person_name ?? r.attendee_name ?? r.deal_title ?? null,
        event_at: iso(r.event_at), due_at: iso(r.due_at), created_at: iso(r.created_at), actions: Number(r.action_count), executed: Number(r.executed_count), waiting: Number(r.waiting_count),
        dropped: (parseJson<any>(r.detail_json, {}).dropped ?? []) as { kind: string; reason: string }[],
    }));
}

export async function overview(ctx: PbCtx) {
    const ws = ctx.workspaceId;
    const settings = await getSettings(ws);
    const waiting = await waitingCount(ctx);
    const today = Number(((await queryOne(`SELECT COUNT(*) AS n FROM playbook_actions WHERE workspace_id = ? AND created_at >= (UTC_TIMESTAMP(3) - INTERVAL 24 HOUR)`, [ws])) as any)?.n ?? 0);
    const on = Number(((await queryOne(`SELECT COUNT(*) AS n FROM playbooks WHERE workspace_id = ? AND status = 'on'`, [ws])) as any)?.n ?? 0);
    const total = Number(((await queryOne(`SELECT COUNT(*) AS n FROM playbooks WHERE workspace_id = ?`, [ws])) as any)?.n ?? 0);
    return { settings, waiting: waiting.n, oldest_waiting_at: waiting.oldest, proposals_last_24h: today, playbooks_on: on, playbooks_total: total, permissions: { role: ctx.role, can_edit: isAdmin(ctx), can_approve: ctx.role !== "viewer" } };
}

async function visibleBooking(ctx: PbCtx, bookingId: string) {
    const b = (await queryOne(`SELECT id, lead_id, person_id, outcome, status, starts_at, attendee_name FROM bookings WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, String(bookingId).slice(0, 64)])) as any;
    if (!b) throw notFound("Meeting");
    if (!isAdmin(ctx) && b.person_id && Number(((await queryOne(`SELECT hidden FROM people WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, b.person_id])) as any)?.hidden ?? 0) === 1) throw notFound("Meeting");
    return b;
}

/** A person says a held meeting went well or did not move forward, when the call notes cannot tell. One verdict per meeting. */
export async function markMeetingResult(ctx: PbCtx, bookingId: string, result: "went_well" | "not_now", deps: Parameters<typeof processEvent>[1] = {}) {
    requireApprover(ctx);
    const b = await visibleBooking(ctx, bookingId);
    if (b.outcome !== "held") throw new PlaybookError(409, "not_held", "Mark the meeting as held in Calendar first, then say how it went.");
    if (await hasHeldVerdict(ctx.workspaceId, String(b.id))) throw conflict("already_decided", "This meeting already has a result.");
    const event = await emitMeetingResult(ctx.workspaceId, { id: String(b.id), lead_id: b.lead_id ?? null, person_id: b.person_id ?? null }, result);
    if (await enqueueEvent(event)) return { queued: true, runs: [] as any[] };
    const done = await processEvent(event, deps);
    return { queued: false, runs: done.runs };
}

/** Held meetings of a lead (or person) that nobody has said anything about, shown as "How did it go?" while a rule would use the answer. */
export async function meetingPrompts(ctx: PbCtx, scope: { lead_id?: string; person_id?: string }) {
    const live = await queryOne(`SELECT r.id FROM playbook_rules r JOIN playbooks p ON p.workspace_id = r.workspace_id AND p.id = r.playbook_id WHERE r.workspace_id = ? AND r.trigger_event IN ('meeting_held_positive','meeting_held_negative') AND r.enabled = 1 AND r.review_state = 'accepted' AND r.autonomy <> 'off' AND p.status = 'on' LIMIT 1`, [ctx.workspaceId]);
    if (!live || (!scope.lead_id && !scope.person_id)) return [];
    const rows = (await query(`SELECT id, person_id, attendee_name, starts_at FROM bookings WHERE workspace_id = ? AND outcome = 'held' AND outcome_at >= (UTC_TIMESTAMP(3) - INTERVAL 14 DAY) AND (${scope.lead_id ? "lead_id = ?" : "1=0"}${scope.person_id ? " OR person_id = ?" : ""}) ORDER BY outcome_at DESC LIMIT 5`, [ctx.workspaceId, ...(scope.lead_id ? [scope.lead_id] : []), ...(scope.person_id ? [scope.person_id] : [])])) as any[];
    const out = [];
    for (const b of rows) {
        if (!isAdmin(ctx) && b.person_id && Number(((await queryOne(`SELECT hidden FROM people WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, b.person_id])) as any)?.hidden ?? 0) === 1) continue;
        if (await hasHeldVerdict(ctx.workspaceId, String(b.id))) continue;
        out.push({ booking_id: String(b.id), attendee_name: String(b.attendee_name), starts_at: iso(b.starts_at) });
    }
    return out;
}
