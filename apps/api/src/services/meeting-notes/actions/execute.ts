/**
 * What happens when a person approves, edits, skips or undoes a proposed action. Nothing runs without that decision (except creating tasks when the
 * workspace switched them to automatic), and everything that runs goes through the services the app already uses, as the person who approved, so
 * their role and the services' own rules apply:
 *
 *   task              the tasks service (agent tool create_task)
 *   followup_message  a DRAFT: an inbox email draft (gate for do-not-contact checked, never queued) or a Bot review queue draft (kind followup)
 *   quotation         a Doc from the workspace "Quote template" (or the built-in starter), attached to the deal or person; prices only from quotable items
 *   next_meeting      the booking core (source meeting_notes, confirmed email required, slot must still be offered) or a one-use booking link
 *   crm_update        the CRM services (note, stage, field, deal)
 *   sop_update        a Docs suggestion: the document is not edited until someone accepts it
 *   knowledge_item    a bot knowledge item that is created switched off, for review
 *   memory            a team memory
 *
 * The decision is claimed with one conditional UPDATE (proposed or failed to approved), so two approvals of the same action run it once.
 * A refusal (a 4xx of a service, a missing confirmed email) puts the action back and tells the person why; an unexpected error marks it failed.
 */
import { z } from "zod";
import { execute, query, queryOne } from "@plutomis/db";
import { isInternalKind, ACTION_KINDS, type ActionKind } from "../../../lib/meeting-note-actions.js";
import { loadMeetingType } from "../../booking/meeting-types.service.js";
import type { SuiteCtx } from "../../agent/suite/kit.js";
import { getWorkspaceRole } from "../../../lib/workspace-role.js";
import { MeetingNotesError, conflict, forbidden, invalid, notFound } from "../errors.js";
import { loadVisible } from "../notes.service.js";
import type { Ctx } from "../devices.service.js";
import { loadActionContext, type ActionContext } from "./context.js";
import { amountFlag, previewSlots, type Flag } from "./materialize.js";
import { ACTION_FROM, ACTION_SELECT, shapeAction, type ActionView } from "./view.js";
import { EXECUTORS, MEETING_NOTES_ORIGIN, asRefusal, refuse, timeline, DAY, type ExecEnv } from "./executors.js";

// ---------------------------------------------------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------------------------------------------------

const text = (max: number, min = 1) => z.string().trim().min(min).max(max);
const EDITS: Record<ActionKind, z.ZodTypeAny> = {
    task: z.object({ title: text(200), description: text(600).nullable(), due_at: z.string().max(40).nullable(), priority: z.number().int().min(0).max(4).nullable() }).partial().strict(),
    followup_message: z.object({ subject: text(150), body: text(2500) }).partial().strict(),
    quotation: z.object({ scope_note: text(600).nullable(), item_ids: z.array(z.string().max(64)).max(10) }).partial().strict(),
    next_meeting: z.object({ mode: z.enum(["book", "link"]), slot_starts_at: z.string().max(40) }).partial().strict(),
    crm_update: z.object({ note: text(1000), field_value: text(200), stage_id: z.string().max(64), expected_close: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), title: text(120) }).partial().strict(),
    sop_update: z.object({ doc_id: z.string().max(64), proposed_markdown: text(3000) }).partial().strict(),
    knowledge_item: z.object({ title: text(300), body: text(1500), item_kind: z.enum(["objection", "faq"]) }).partial().strict(),
    memory: z.object({ title: text(120), body: text(500), scope: z.enum(["user", "workspace"]) }).partial().strict(),
};

export function applyEdits(kind: ActionKind, payload: Record<string, any>, raw: unknown, c: ActionContext, now: number): { payload: Record<string, any>; changed: boolean } {
    if (raw === undefined || raw === null || (typeof raw === "object" && Object.keys(raw as object).length === 0)) return { payload, changed: false };
    const parsed = EDITS[kind].safeParse(raw);
    if (!parsed.success) throw invalid("edits", parsed.error.issues.slice(0, 2).map((i) => `${i.path.join(".") || "edits"}: ${i.message}`).join("; "));
    const e = parsed.data as Record<string, any>;
    const p = { ...payload };
    switch (kind) {
        case "task":
            for (const k of ["title", "description", "priority"] as const) if (k in e) p[k] = e[k];
            if ("due_at" in e) {
                if (e.due_at !== null && !Number.isFinite(Date.parse(e.due_at))) throw invalid("due_at", "due_at must be a date");
                p.due_at = e.due_at === null ? null : new Date(Date.parse(e.due_at)).toISOString();
            }
            break;
        case "followup_message":
            if ("subject" in e) p.subject = e.subject;
            if ("body" in e) p.body = e.body;
            break;
        case "quotation":
            if ("scope_note" in e) p.scope_note = e.scope_note;
            if ("item_ids" in e) {
                const keep = new Set<string>(e.item_ids);
                p.items = (payload.items as any[]).filter((i) => keep.has(i.id));
            }
            break;
        case "next_meeting":
            if ("mode" in e) p.chosen_mode = e.mode;
            if ("slot_starts_at" in e) p.chosen_slot = e.slot_starts_at;
            break;
        case "crm_update":
            if (payload.op === "note" && "note" in e) p.note = e.note;
            if (payload.op === "field" && "field_value" in e) p.value = payload.data_type === "number" ? Number(String(e.field_value).replace(/[, ]/g, "")) : e.field_value;
            if (payload.op === "stage" && "stage_id" in e) {
                const st = c.openStages.find((s) => s.id === e.stage_id);
                if (!st) throw invalid("stage_id", "That is not an open stage of this deal's pipeline");
                p.stage_id = st.id;
                p.stage_name = st.name;
            }
            if (payload.op === "expected_close" && "expected_close" in e) {
                if (Date.parse(`${e.expected_close}T00:00:00Z`) <= now) throw invalid("expected_close", "The expected close must be in the future");
                p.expected_close = e.expected_close;
            }
            if (payload.op === "create_deal" && "title" in e) p.title = e.title;
            if (p.op === "field" && p.data_type === "number" && !Number.isFinite(p.value)) throw invalid("field_value", "That is not a number");
            break;
        case "sop_update":
            if ("proposed_markdown" in e) p.proposed_markdown = e.proposed_markdown;
            if ("doc_id" in e) {
                p.doc_id = e.doc_id;
                p.doc_title = (payload.candidates as any[] | undefined)?.find((d) => d.id === e.doc_id)?.title ?? null;
            }
            break;
        case "knowledge_item":
            for (const k of ["title", "body", "item_kind"] as const) if (k in e) p[k] = e[k];
            break;
        case "memory":
            for (const k of ["title", "body", "scope"] as const) if (k in e) p[k] = e[k];
            break;
    }
    return { payload: p, changed: true };
}

/** Recompute what depends on the text after an edit: a changed message is checked for amounts again, a chosen document clears its flag. */
export function refreshFlags(kind: ActionKind, p: Record<string, any>, flags: Flag[], c: ActionContext, evidence: number[], changed: boolean): Flag[] {
    let out = flags.filter((f) => !(f.code === "choose_doc" && p.doc_id));
    if (changed && (kind === "followup_message" || kind === "sop_update" || kind === "knowledge_item" || kind === "quotation")) {
        out = out.filter((f) => f.code !== "unverified_amounts" || kind === "quotation");
        const t = kind === "followup_message" ? String(p.body ?? "") : kind === "sop_update" ? String(p.proposed_markdown ?? "") : kind === "quotation" ? "" : `${p.title}\n${p.body}`;
        if (kind !== "quotation") {
            const f = amountFlag(t, c, evidence);
            if (f) out.push(f);
        }
    }
    return out;
}


// ---------------------------------------------------------------------------------------------------------------------
// Approve, skip, undo
// ---------------------------------------------------------------------------------------------------------------------

const canAct = (ctx: Ctx) => {
    if (ctx.role === "viewer") throw forbidden("Viewers cannot approve actions");
};

async function loadRow(workspaceId: string, noteId: string, id: string) {
    if (typeof id !== "string" || !id || id.length > 64) throw notFound("Action");
    const row = await queryOne<any>(`SELECT ${ACTION_SELECT} ${ACTION_FROM} WHERE na.workspace_id = ? AND na.note_id = ? AND na.id = ?`, [workspaceId, noteId, id]);
    if (!row) throw notFound("Action");
    return row;
}

const view = async (workspaceId: string, noteId: string, id: string): Promise<ActionView> => shapeAction(await loadRow(workspaceId, noteId, id));

export type ApproveInput = { edits?: unknown; confirm_flags?: boolean };
export type ApproveOptions = { auto?: boolean; now?: number };

export async function approveAction(ctx: Ctx, noteId: string, actionId: string, input: ApproveInput = {}, opts: ApproveOptions = {}): Promise<ActionView & { already_done?: boolean }> {
    canAct(ctx);
    await loadVisible(ctx, noteId);
    const now = opts.now ?? Date.now();
    const row = await loadRow(ctx.workspaceId, noteId, actionId);
    if (row.status === "executed") return { ...shapeAction(row), already_done: true };
    if (row.status === "skipped") throw conflict("skipped", "This action was skipped. Generate the next actions again to get it back.");
    if (row.status === "approved") throw conflict("in_progress", "This action is already being handled.");
    const kind = row.kind as ActionKind;
    if (!ACTION_KINDS.includes(kind)) throw notFound("Action");
    const c = await loadActionContext(ctx.workspaceId, noteId);
    if (!c) throw notFound("Meeting note");
    if (c.settings[kind] === "off" && !opts.auto) throw conflict("kind_off", "This kind of action is switched off in Settings.");

    let payload: Record<string, any>;
    let flags: Flag[];
    let evidence: number[];
    try {
        payload = JSON.parse(row.payload_json);
        flags = row.flags_json ? JSON.parse(row.flags_json) : [];
        evidence = (row.evidence_json ? JSON.parse(row.evidence_json) : []).map((e: any) => Number(e.ms));
    } catch {
        throw conflict("corrupt", "This action cannot be read. Generate the next actions again.");
    }
    const edited = applyEdits(kind, payload, input.edits, c, now);
    payload = edited.payload;
    flags = refreshFlags(kind, payload, flags, c, evidence, edited.changed);
    const open = flags.filter((f) => f.severity === "check");
    if (open.length > 0 && !input.confirm_flags && !opts.auto) throw new MeetingNotesError(409, "flags_unconfirmed", "Check the highlighted items first, then confirm.", { data: { flags: open } });
    if (open.length > 0 && opts.auto) throw conflict("flags_unconfirmed", "This action needs a person to check it.");

    // the one claim: two approvals of the same action cannot both pass this
    const previous = row.status as "proposed" | "failed";
    const claim = await execute(
        `UPDATE meeting_note_actions SET status = 'approved', decided_by = ?, decided_at = NOW(3) WHERE workspace_id = ? AND note_id = ? AND id = ? AND status IN ('proposed','failed')`,
        [opts.auto ? "auto" : ctx.userId, ctx.workspaceId, noteId, actionId],
    );
    if ((claim.affectedRows ?? 0) !== 1) {
        const now2 = await loadRow(ctx.workspaceId, noteId, actionId);
        if (now2.status === "executed") return { ...shapeAction(now2), already_done: true };
        throw conflict("in_progress", "This action is already being handled.");
    }

    const sctx: SuiteCtx = { workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, log: ctx.log };
    const env: ExecEnv = { ctx, sctx, c, kind, origin: MEETING_NOTES_ORIGIN(noteId), payload, actionId, now };
    try {
        const done = await EXECUTORS[kind](env);
        const stored = done.result ? { ...payload, result: done.result } : payload;
        await execute(
            `UPDATE meeting_note_actions SET status = 'executed', payload_json = ?, flags_json = ?, edited = ?, executed_at = NOW(3), executed_ref_type = ?, executed_ref_id = ?, ledger_action_id = ?, error = NULL
              WHERE workspace_id = ? AND id = ? AND status = 'approved'`,
            [JSON.stringify(stored), flags.length ? JSON.stringify(flags) : null, edited.changed || Number(row.edited) === 1 ? 1 : 0, done.ref?.type ?? null, done.ref?.id ?? null, done.ledgerId, ctx.workspaceId, actionId],
        );
        await timeline(env, String(row.title), done.summary, done.ledgerId);
        return shapeAction(await loadRow(ctx.workspaceId, noteId, actionId));
    } catch (err: any) {
        const refusal = asRefusal(err);
        if (refusal) {
            await execute(`UPDATE meeting_note_actions SET status = ?, error = NULL WHERE workspace_id = ? AND id = ? AND status = 'approved'`, [previous, ctx.workspaceId, actionId]);
            throw refusal;
        }
        ctx.log?.error?.({ err: err?.message, kind }, "[meeting-notes] an approved action failed");
        await execute(`UPDATE meeting_note_actions SET status = 'failed', error = ? WHERE workspace_id = ? AND id = ? AND status = 'approved'`, ["It failed unexpectedly. Try again in a moment.", ctx.workspaceId, actionId]);
        throw new MeetingNotesError(503, "action_failed", "It failed unexpectedly. Nothing was lost; you can try again.");
    }
}

export async function skipAction(ctx: Ctx, noteId: string, actionId: string): Promise<ActionView> {
    canAct(ctx);
    await loadVisible(ctx, noteId);
    const row = await loadRow(ctx.workspaceId, noteId, actionId);
    const res = await execute(
        `UPDATE meeting_note_actions SET status = 'skipped', decided_by = ?, decided_at = NOW(3), error = NULL WHERE workspace_id = ? AND note_id = ? AND id = ? AND status IN ('proposed','failed')`,
        [ctx.userId, ctx.workspaceId, noteId, actionId],
    );
    if ((res.affectedRows ?? 0) !== 1) {
        if (row.status === "skipped") return shapeAction(row);
        throw conflict("not_pending", `This action was already ${row.status === "approved" ? "being handled" : row.status}.`);
    }
    return view(ctx.workspaceId, noteId, actionId);
}

/** "Approve all internal actions": only tasks, CRM notes and memories, and only those with nothing to check. Messages, quotes, bookings and documents are never in it. */
export async function approveInternal(ctx: Ctx, noteId: string) {
    canAct(ctx);
    await loadVisible(ctx, noteId);
    const rows = await query<any>(`SELECT id, kind, payload_json, flags_json FROM meeting_note_actions WHERE workspace_id = ? AND note_id = ? AND status = 'proposed' ORDER BY created_at, id`, [ctx.workspaceId, noteId]);
    const eligible = rows.filter((r) => {
        let payload: any = null;
        let flags: Flag[] = [];
        try {
            payload = JSON.parse(r.payload_json);
            flags = r.flags_json ? JSON.parse(r.flags_json) : [];
        } catch {
            return false;
        }
        return isInternalKind(r.kind, payload) && !flags.some((f) => f.severity === "check");
    });
    const executed: string[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const r of eligible) {
        try {
            await approveAction(ctx, noteId, r.id);
            executed.push(r.id);
        } catch (err: any) {
            failed.push({ id: r.id, error: String(err?.message ?? "failed").slice(0, 200) });
        }
    }
    return { executed, failed, skipped_not_internal: rows.length - eligible.length };
}

/** Creating tasks by themselves, only when the workspace switched tasks to automatic. They run as the person who recorded the call, and only if that person may create tasks. */
export async function runAutomaticTasks(workspaceId: string, noteId: string, userId: string, log?: any) {
    const role = await getWorkspaceRole(null, workspaceId, userId);
    const out = { executed: 0, failed: 0 };
    if (!role || role === "viewer") return out;
    const rows = await query<any>(`SELECT id FROM meeting_note_actions WHERE workspace_id = ? AND note_id = ? AND status = 'proposed' AND kind = 'task' ORDER BY created_at, id`, [workspaceId, noteId]);
    for (const r of rows) {
        try {
            await approveAction({ workspaceId, userId, role, log }, noteId, r.id, {}, { auto: true });
            out.executed++;
        } catch {
            out.failed++;
        }
    }
    return out;
}

/** Undo through the same ledger the Agent uses: the executed action's card has the undo plan. Only the person who approved it can undo. */
export async function undoNoteAction(ctx: Ctx, noteId: string, actionId: string): Promise<ActionView> {
    canAct(ctx);
    await loadVisible(ctx, noteId);
    const row = await loadRow(ctx.workspaceId, noteId, actionId);
    if (row.status !== "executed" || !row.ledger_action_id) throw conflict("not_undoable", "There is nothing to undo here.");
    const { undoAction, ActionError } = await import("../../agent/suite/pipeline.js");
    try {
        await undoAction({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, log: ctx.log }, row.ledger_action_id);
    } catch (err: any) {
        if (err instanceof ActionError) throw new MeetingNotesError(err.status, err.code, err.message);
        throw err;
    }
    return view(ctx.workspaceId, noteId, actionId);
}

/** New offered times for a next-meeting card (times can be taken while the proposal waits). Reads the host's availability; changes only this proposal. */
export async function refreshSlots(ctx: Ctx, noteId: string, actionId: string, now = Date.now()): Promise<ActionView> {
    canAct(ctx);
    await loadVisible(ctx, noteId);
    const row = await loadRow(ctx.workspaceId, noteId, actionId);
    if (row.kind !== "next_meeting" || row.status !== "proposed") throw conflict("not_pending", "Times can only be refreshed on a waiting next-meeting card.");
    const c = await loadActionContext(ctx.workspaceId, noteId);
    if (!c?.booking) throw conflict("booking_missing", "The booking of this note is gone.");
    const payload = JSON.parse(row.payload_json);
    let mt;
    try {
        mt = await loadMeetingType(ctx.workspaceId, payload.meeting_type_id);
    } catch {
        throw conflict("meeting_type_gone", "That meeting type no longer exists.");
    }
    const slots = await previewSlots(c, mt, { from: now, to: now + 14 * DAY, now, constraint: null });
    payload.slots = slots;
    payload.chosen_slot = undefined;
    await execute(`UPDATE meeting_note_actions SET payload_json = ? WHERE workspace_id = ? AND id = ? AND status = 'proposed'`, [JSON.stringify(payload), ctx.workspaceId, actionId]);
    return view(ctx.workspaceId, noteId, actionId);
}
