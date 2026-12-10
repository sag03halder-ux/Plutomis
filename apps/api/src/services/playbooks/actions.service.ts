/**
 * What happens to a proposed playbook action: read it, approve it (optionally edited), skip it, undo it. Nothing runs without a person (except an internal
 * step, a task or a CRM note or field, of a rule set to "act with undo", which runs as the playbook with an undo plan) and everything that runs goes
 * through the shared executors (services/meeting-notes/actions/executors.ts), as the person who approved: their role and the services' own rules apply.
 *
 * The decision is claimed with one conditional UPDATE (proposed or failed to approved), so two approvals of the same action run it once. A refusal (a 4xx of
 * a service, a missing confirmed email, a slot that is gone) puts the action back and says why; an unexpected error marks it failed. A member never sees,
 * approves or undoes an action about a hidden person: it is the same 404 as a missing one.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { ACTION_LABELS, EXECUTOR_KIND, TRIGGER_INFO, canActAlone, type PlaybookActionKind, type Trigger } from "../../lib/playbooks.js";
import { notify } from "../notify.service.js";
import { getWorkspaceRole } from "../../lib/workspace-role.js";
import type { SuiteCtx } from "../agent/suite/kit.js";
import { buildActionContext, type ActionContext } from "../meeting-notes/actions/context.js";
import { EXECUTORS, asRefusal, timeline, type ExecEnv, type ExecOrigin } from "../meeting-notes/actions/executors.js";
import { applyEdits, refreshFlags } from "../meeting-notes/actions/execute.js";
import { previewSlots } from "../meeting-notes/actions/materialize.js";
import { loadMeetingType } from "../booking/meeting-types.service.js";
import { MeetingNotesError } from "../meeting-notes/errors.js";
import { PlaybookError, canApprove, conflict, iso, isAdmin, notFound, parseJson, requireApprover, visibleActionSql, type PbCtx } from "./common.js";
import type { PbFlag } from "./materialize.js";

const playbookOrigin = (playbookId: string, runId: string): ExecOrigin => ({
    tool: "playbook", openUrl: "/settings?tab=playbooks&view=inbox", ref: { playbook_id: playbookId, run_id: runId }, idem: "pb", bookingSource: "playbook", activitySource: "playbook_action", actor: "Playbook",
});

export type PlaybookActionView = ReturnType<typeof shapeAction>;

const SELECT = `pa.*, pb.name AS playbook_name, pr.title AS rule_title, pr.trigger_event, la.status AS ledger_status, (la.undo_json IS NOT NULL) AS ledger_undoable, la.user_id AS ledger_user_id,
  l.name AS lead_name, pe.full_name AS person_name, d.title AS deal_title`;
const FROM = `FROM playbook_actions pa
  JOIN playbooks pb ON pb.workspace_id = pa.workspace_id AND pb.id = pa.playbook_id
  LEFT JOIN playbook_rules pr ON pr.workspace_id = pa.workspace_id AND pr.id = pa.rule_id
  LEFT JOIN playbook_runs prun ON prun.workspace_id = pa.workspace_id AND prun.id = pa.run_id
  LEFT JOIN agent_actions la ON la.id = pa.ledger_action_id AND la.workspace_id = pa.workspace_id
  LEFT JOIN leads l ON l.workspace_id = pa.workspace_id AND l.id = pa.lead_id
  LEFT JOIN people pe ON pe.workspace_id = pa.workspace_id AND pe.id = pa.person_id
  LEFT JOIN deals d ON d.workspace_id = pa.workspace_id AND d.id = pa.deal_id`;

export function shapeAction(r: any) {
    const trigger = r.trigger_event as Trigger | null;
    return {
        id: String(r.id), run_id: String(r.run_id), playbook_id: String(r.playbook_id), playbook_name: String(r.playbook_name ?? ""), rule_id: String(r.rule_id), rule_title: r.rule_title ?? null,
        trigger: trigger, trigger_label: trigger ? TRIGGER_INFO[trigger]?.label ?? trigger : null,
        kind: r.kind as PlaybookActionKind, label: ACTION_LABELS[r.kind as PlaybookActionKind] ?? r.kind, status: r.status as "proposed" | "approved" | "executed" | "skipped" | "failed" | "expired",
        autonomy: r.autonomy as "suggest" | "act_with_undo", title: String(r.title), payload: parseJson<Record<string, any>>(r.payload_json, {}), evidence: parseJson<Record<string, any>>(r.evidence_json, {}),
        flags: parseJson<PbFlag[]>(r.flags_json, []), lead_id: r.lead_id ?? null, person_id: r.person_id ?? null, deal_id: r.deal_id ?? null, booking_id: r.booking_id ?? null,
        subject: { lead_name: r.lead_name ?? null, person_name: r.person_name ?? null, deal_title: r.deal_title ?? null },
        edited: Number(r.edited) === 1, decided_by: r.decided_by ?? null, decided_at: iso(r.decided_at), executed_at: iso(r.executed_at),
        executed_ref: r.executed_ref_type ? { type: r.executed_ref_type as string, id: r.executed_ref_id as string } : null, ledger_action_id: r.ledger_action_id ?? null,
        undoable: r.status === "executed" && r.ledger_status === "done" && Number(r.ledger_undoable) === 1, undone: r.ledger_status === "undone", error: r.error ?? null,
        expires_at: iso(r.expires_at), created_at: iso(r.created_at),
    };
}

async function loadRow(ctx: PbCtx, id: string) {
    if (typeof id !== "string" || !id || id.length > 64) throw notFound("Action");
    const row = (await queryOne(`SELECT ${SELECT} ${FROM} WHERE pa.workspace_id = ? AND pa.id = ? AND ${visibleActionSql(ctx, "pa")}`, [ctx.workspaceId, id])) as any;
    if (!row) throw notFound("Action");
    return row;
}
export const getAction = async (ctx: PbCtx, id: string) => shapeAction(await loadRow(ctx, id));

export type ListFilter = { status?: "waiting" | "done" | "all"; lead_id?: string; person_id?: string; deal_id?: string; playbook_id?: string; run_id?: string; limit?: number };

export async function expireOld(workspaceId: string, now = Date.now()): Promise<number> {
    const r: any = await execute(`UPDATE playbook_actions SET status = 'expired' WHERE workspace_id = ? AND status IN ('proposed','failed') AND expires_at IS NOT NULL AND expires_at < ?`, [workspaceId, new Date(now).toISOString().replace("T", " ").replace("Z", "")]);
    return Number(r?.affectedRows ?? 0);
}

export async function listActions(ctx: PbCtx, f: ListFilter = {}) {
    await expireOld(ctx.workspaceId);
    const where = [`pa.workspace_id = ?`, visibleActionSql(ctx, "pa")];
    const params: unknown[] = [ctx.workspaceId];
    const status = f.status ?? "waiting";
    if (status === "waiting") where.push(`pa.status IN ('proposed','failed')`);
    else if (status === "done") where.push(`pa.status IN ('executed','skipped','expired','approved')`);
    for (const [k, col] of [["lead_id", "pa.lead_id"], ["person_id", "pa.person_id"], ["deal_id", "pa.deal_id"], ["playbook_id", "pa.playbook_id"], ["run_id", "pa.run_id"]] as const) {
        if (f[k]) { where.push(`${col} = ?`); params.push(f[k]); }
    }
    const limit = Math.min(Math.max(Math.trunc(f.limit ?? 50), 1), 100);
    const rows = (await query(`SELECT ${SELECT} ${FROM} WHERE ${where.join(" AND ")} ORDER BY FIELD(pa.status, 'proposed','failed','approved','executed','skipped','expired'), prun.created_at DESC, pa.run_id, pa.position LIMIT ${limit}`, params as any)) as any[];
    const total = Number(((await queryOne(`SELECT COUNT(*) AS n FROM playbook_actions pa WHERE ${where.join(" AND ")}`, params as any)) as any)?.n ?? 0);
    return { total, actions: rows.map(shapeAction) };
}

/** The number of proposals waiting for this person (the Today "Needs you" count). Hidden people are left out for a member. */
export async function waitingCount(ctx: PbCtx): Promise<{ n: number; oldest: string | null }> {
    const r = (await queryOne(`SELECT COUNT(*) AS n, MIN(pa.created_at) AS oldest FROM playbook_actions pa WHERE pa.workspace_id = ? AND pa.status IN ('proposed','failed') AND (pa.expires_at IS NULL OR pa.expires_at >= UTC_TIMESTAMP(3)) AND ${visibleActionSql(ctx, "pa")}`, [ctx.workspaceId])) as any;
    return { n: Number(r?.n ?? 0), oldest: iso(r?.oldest) };
}

/**
 * The aggregator for the approvals inbox: playbook proposals as plain items a combined inbox can list next to the other sources. Registered by the inbox
 * (GET /api/v1/approvals) as the source "playbook" when that exists; usable on its own meanwhile.
 */
export async function listPlaybookApprovals(ctx: PbCtx, o: { limit?: number } = {}) {
    const { actions, total } = await listActions(ctx, { status: "waiting", limit: o.limit ?? 50 });
    return {
        source: "playbook" as const, total,
        items: actions.map((a) => ({
            source: "playbook" as const, id: a.id, kind: a.kind, label: a.label, title: a.title, summary: `${a.playbook_name}: ${a.rule_title ?? a.trigger_label ?? ""}`.trim(), created_at: a.created_at, expires_at: a.expires_at,
            entity: a.lead_id ? { type: "lead", id: a.lead_id } : a.deal_id ? { type: "deal", id: a.deal_id } : a.person_id ? { type: "person", id: a.person_id } : null, subject: a.subject,
            needs_check: a.flags.some((f) => f.severity === "check"), safe_to_bulk_approve: canActAlone(a.kind, (a.payload as any).op) && !a.flags.some((f) => f.severity === "check"),
            open_url: "/settings?tab=playbooks&view=inbox", approve_url: `/api/v1/playbooks/actions/${a.id}/approve`, skip_url: `/api/v1/playbooks/actions/${a.id}/skip`,
        })),
    };
}

// ---------------------------------------------------------------------------------------------------------------------
// Approve, skip, undo
// ---------------------------------------------------------------------------------------------------------------------

const refusal = (err: any): PlaybookError | null => {
    const r = asRefusal(err);
    if (!r) return null;
    return new PlaybookError(r.status, r.code, r.message, { violations: r.violations, data: (r as MeetingNotesError).extra as any });
};

async function actionContext(workspaceId: string, row: any, userId: string): Promise<ActionContext> {
    return buildActionContext(workspaceId, { id: String(row.run_id), deal_id: row.deal_id ?? null, title: null, created_by: userId, lead_id: row.lead_id ?? null, person_id: row.person_id ?? null, booking_id: row.booking_id ?? null, started_at: new Date(), duration_ms: 0 });
}

export type ApproveInput = { edits?: unknown; confirm_flags?: boolean };

/** Runs one claimed action and records the outcome. `by` is 'playbook' for an internal step a rule runs with undo. */
async function runClaimed(ctx: PbCtx, row: any, c: ActionContext, payload: Record<string, any>, flags: PbFlag[], edited: boolean, by: string, previous: "proposed" | "failed", now: number) {
    const kind = EXECUTOR_KIND[row.kind as PlaybookActionKind];
    const sctx: SuiteCtx = { workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, log: ctx.log };
    const env: ExecEnv = { ctx, sctx, c, kind, origin: playbookOrigin(String(row.playbook_id), String(row.run_id)), payload, actionId: String(row.id), now };
    try {
        const done = await EXECUTORS[kind](env);
        const stored = done.result ? { ...payload, result: done.result } : payload;
        await execute(
            `UPDATE playbook_actions SET status = 'executed', payload_json = ?, flags_json = ?, edited = ?, executed_at = NOW(3), executed_ref_type = ?, executed_ref_id = ?, ledger_action_id = ?, error = NULL
              WHERE workspace_id = ? AND id = ? AND status = 'approved'`,
            [JSON.stringify(stored), flags.length ? JSON.stringify(flags) : null, edited ? 1 : 0, done.ref?.type ?? null, done.ref?.id ?? null, done.ledgerId, ctx.workspaceId, row.id],
        );
        await timeline(env, String(row.title), done.summary, done.ledgerId, `pb:${row.id}`);
        void by;
        return { ok: true as const };
    } catch (err: any) {
        const r = refusal(err);
        if (r) {
            await execute(`UPDATE playbook_actions SET status = ?, error = ? WHERE workspace_id = ? AND id = ? AND status = 'approved'`, [previous, by === "playbook" ? r.message.slice(0, 480) : null, ctx.workspaceId, row.id]);
            throw r;
        }
        ctx.log?.error?.({ err: err?.message, kind: row.kind }, "[playbooks] an approved action failed");
        await execute(`UPDATE playbook_actions SET status = 'failed', error = ? WHERE workspace_id = ? AND id = ? AND status = 'approved'`, ["It failed unexpectedly. Try again in a moment.", ctx.workspaceId, row.id]);
        throw new PlaybookError(503, "action_failed", "It failed unexpectedly. Nothing was lost; you can try again.");
    } finally {
        await refreshRunStatus(ctx.workspaceId, String(row.run_id));
    }
}

export async function approveAction(ctx: PbCtx, id: string, input: ApproveInput = {}, now = Date.now()) {
    requireApprover(ctx);
    let row = await loadRow(ctx, id);
    if (row.status === "executed") return { ...shapeAction(row), already_done: true };
    if (row.status === "skipped") throw conflict("skipped", "This action was skipped.");
    if (row.status === "expired" || (row.expires_at && new Date(String(row.expires_at).includes("T") ? row.expires_at : `${String(row.expires_at).replace(" ", "T")}Z`).getTime() < now)) {
        await execute(`UPDATE playbook_actions SET status = 'expired' WHERE workspace_id = ? AND id = ? AND status IN ('proposed','failed')`, [ctx.workspaceId, id]);
        throw conflict("expired", "This suggestion expired. The playbook will propose it again when the next event comes.");
    }
    if (row.status === "approved") throw conflict("in_progress", "This action is already being handled.");
    const kind = EXECUTOR_KIND[row.kind as PlaybookActionKind];
    if (!kind) throw notFound("Action");
    const c = await actionContext(ctx.workspaceId, row, ctx.userId);
    let payload = parseJson<Record<string, any>>(row.payload_json, {});
    let flags = parseJson<PbFlag[]>(row.flags_json, []);
    let edited;
    try {
        edited = applyEdits(kind, payload, input.edits, c, now);
    } catch (err: any) {
        if (err instanceof MeetingNotesError) throw new PlaybookError(err.status, err.code, err.message, { violations: err.violations });
        throw err;
    }
    payload = edited.payload;
    flags = refreshFlags(kind, payload, flags as any, c, [], edited.changed) as PbFlag[];
    const open = flags.filter((f) => f.severity === "check");
    if (open.length > 0 && !input.confirm_flags) throw new PlaybookError(409, "flags_unconfirmed", "Check the highlighted items first, then confirm.", { data: { flags: open } });

    const previous = row.status as "proposed" | "failed";
    const claim: any = await execute(`UPDATE playbook_actions SET status = 'approved', decided_by = ?, decided_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status IN ('proposed','failed')`, [ctx.userId, ctx.workspaceId, id]);
    if ((claim.affectedRows ?? 0) !== 1) {
        const again = await loadRow(ctx, id);
        if (again.status === "executed") return { ...shapeAction(again), already_done: true };
        throw conflict("in_progress", "This action is already being handled.");
    }
    await runClaimed(ctx, row, c, payload, flags, edited.changed || Number(row.edited) === 1, ctx.userId, previous, now);
    row = await loadRow(ctx, id);
    return shapeAction(row);
}

export async function skipAction(ctx: PbCtx, id: string) {
    requireApprover(ctx);
    const row = await loadRow(ctx, id);
    const res: any = await execute(`UPDATE playbook_actions SET status = 'skipped', decided_by = ?, decided_at = NOW(3), error = NULL WHERE workspace_id = ? AND id = ? AND status IN ('proposed','failed')`, [ctx.userId, ctx.workspaceId, id]);
    if ((res.affectedRows ?? 0) !== 1) {
        if (row.status === "skipped") return shapeAction(row);
        throw conflict("not_pending", `This action was already ${row.status === "approved" ? "being handled" : row.status}.`);
    }
    await refreshRunStatus(ctx.workspaceId, String(row.run_id));
    return getAction(ctx, id);
}

/** "Approve all safe ones": only tasks, CRM notes and fields with nothing to check. Messages, quotes, meetings, stage moves and SOP changes are never in it. */
export async function approveInternal(ctx: PbCtx, filter: { lead_id?: string; deal_id?: string; person_id?: string } = {}) {
    requireApprover(ctx);
    const { actions } = await listActions(ctx, { status: "waiting", limit: 100, ...filter });
    const eligible = actions.filter((a) => a.status === "proposed" && canActAlone(a.kind, (a.payload as any).op) && !a.flags.some((f) => f.severity === "check"));
    const executed: string[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const a of eligible) {
        try {
            await approveAction(ctx, a.id);
            executed.push(a.id);
        } catch (err: any) {
            failed.push({ id: a.id, error: String(err?.message ?? "failed").slice(0, 200) });
        }
    }
    return { executed, failed, skipped_not_internal: actions.length - eligible.length };
}

export async function undoAction(ctx: PbCtx, id: string) {
    requireApprover(ctx);
    const row = await loadRow(ctx, id);
    if (row.status !== "executed" || !row.ledger_action_id) throw conflict("not_undoable", "There is nothing to undo here.");
    // the ledger row belongs to the person who ran it (the approver, or the playbook's owner for a step it ran itself); an admin may undo either
    const ledgerUser = String(row.ledger_user_id ?? "");
    if (ledgerUser !== ctx.userId && !isAdmin(ctx)) throw notFound("Action");
    const { undoAction: undo, ActionError } = await import("../agent/suite/pipeline.js");
    try {
        await undo({ workspaceId: ctx.workspaceId, userId: ledgerUser || ctx.userId, role: ledgerUser === ctx.userId || !ledgerUser ? ctx.role : undefined, log: ctx.log }, row.ledger_action_id);
    } catch (err: any) {
        if (err instanceof ActionError) throw new PlaybookError(err.status, err.code, err.message);
        throw err;
    }
    return getAction(ctx, id);
}

/** An internal step a rule set to "act with undo" runs by itself, as the playbook's owner (who must still be able to work in the workspace). */
export async function runAutomatic(workspaceId: string, actionId: string, ownerUserId: string, log?: any, now = Date.now()): Promise<"executed" | "left_for_person" | "failed"> {
    const role = await getWorkspaceRole(null, workspaceId, ownerUserId);
    if (!role || role === "viewer") return "left_for_person";
    const ctx: PbCtx = { workspaceId, userId: ownerUserId, role, log };
    const row = (await queryOne(`SELECT ${SELECT} ${FROM} WHERE pa.workspace_id = ? AND pa.id = ?`, [workspaceId, actionId])) as any;
    if (!row || row.status !== "proposed" || row.autonomy !== "act_with_undo") return "left_for_person";
    const payload = parseJson<Record<string, any>>(row.payload_json, {});
    // the hard rule, checked again at the moment of running: only an internal step may run by itself
    if (!canActAlone(row.kind as PlaybookActionKind, payload.op)) return "left_for_person";
    const flags = parseJson<PbFlag[]>(row.flags_json, []);
    if (flags.some((f) => f.severity === "check")) return "left_for_person";
    const claim: any = await execute(`UPDATE playbook_actions SET status = 'approved', decided_by = 'playbook', decided_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'proposed'`, [workspaceId, actionId]);
    if ((claim.affectedRows ?? 0) !== 1) return "left_for_person";
    const c = await actionContext(workspaceId, row, ownerUserId);
    try {
        await runClaimed(ctx, row, c, payload, flags, false, "playbook", "proposed", now);
        return "executed";
    } catch (err: any) {
        return err instanceof PlaybookError && err.status < 500 ? "left_for_person" : "failed";
    }
}

/** New offered times for a next-meeting card (times can be taken while the proposal waits). Reads the host's availability; changes only this proposal. */
export async function refreshSlots(ctx: PbCtx, id: string, now = Date.now()) {
    requireApprover(ctx);
    const row = await loadRow(ctx, id);
    if (row.kind !== "next_meeting_proposal" || row.status !== "proposed") throw conflict("not_pending", "Times can only be refreshed on a waiting next-meeting card.");
    const c = await actionContext(ctx.workspaceId, row, ctx.userId);
    if (!c.booking) throw conflict("booking_missing", "The meeting this was made for is gone.");
    const payload = parseJson<Record<string, any>>(row.payload_json, {});
    let mt;
    try {
        mt = await loadMeetingType(ctx.workspaceId, payload.meeting_type_id);
    } catch {
        throw conflict("meeting_type_gone", "That meeting type no longer exists.");
    }
    payload.slots = await previewSlots(c, mt as any, { from: now, to: now + 14 * 86_400_000, now, constraint: null });
    payload.chosen_slot = undefined;
    await execute(`UPDATE playbook_actions SET payload_json = ? WHERE workspace_id = ? AND id = ? AND status = 'proposed'`, [JSON.stringify(payload), ctx.workspaceId, id]);
    return getAction(ctx, id);
}

/** A run is done when none of its actions waits any more. */
export async function refreshRunStatus(workspaceId: string, runId: string) {
    const r = (await queryOne(`SELECT SUM(status IN ('proposed','failed','approved')) AS open_n, COUNT(*) AS n FROM playbook_actions WHERE workspace_id = ? AND run_id = ?`, [workspaceId, runId])) as any;
    if (!r || Number(r.n) === 0) return;
    await execute(`UPDATE playbook_runs SET status = ? WHERE workspace_id = ? AND id = ? AND status IN ('active','done')`, [Number(r.open_n) > 0 ? "active" : "done", workspaceId, runId]);
}

export async function notifyOwner(ws: string, userId: string, n: number, title: string, body: string) {
    if (n <= 0) return;
    await notify(null, { workspace_id: ws, user_id: userId, type: "playbook_proposals", title: n === 1 ? `A suggested next step: ${title}` : `${n} suggested next steps: ${title}`, body, action_url: "/settings?tab=playbooks&view=inbox" }).catch(() => undefined);
}

export { canApprove };
