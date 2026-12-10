/** Reading the next actions of a note (or of a lead, person or deal) and asking for them to be (re)generated. Nothing here changes a record other than the proposal rows. */
import { execute, query, queryOne } from "@plutomis/db";
import { fromDb } from "../../booking/common.js";
import { ACTION_LABELS, type ActionKind } from "../../../lib/meeting-note-actions.js";
import { forbidden, notFound, conflict, tooMany } from "../errors.js";
import { loadVisible } from "../notes.service.js";
import { visibleSql } from "../access.js";
import { MEETING_NOTES_ACTIONS_JOB, enqueueMeetingNotes } from "../queue.js";
import type { Ctx } from "../devices.service.js";
import type { Flag } from "./materialize.js";
import { loadActionSettings } from "./context.js";

export const ACTIONS_LIMITS = { maxGenerationsPerNote: 8, cooldownMs: 30_000 };

export type ActionView = {
    id: string;
    note_id: string;
    kind: ActionKind;
    label: string;
    status: "proposed" | "approved" | "executed" | "skipped" | "failed";
    title: string;
    payload: Record<string, any>;
    evidence: { ms: number }[];
    flags: Flag[];
    confidence: number | null;
    edited: boolean;
    lead_id: string | null;
    person_id: string | null;
    deal_id: string | null;
    decided_by: string | null;
    decided_at: string | null;
    executed_at: string | null;
    executed_ref: { type: string; id: string } | null;
    ledger_action_id: string | null;
    undoable: boolean;
    undone: boolean;
    error: string | null;
    created_at: string | null;
};

const parse = <T>(s: unknown, fallback: T): T => {
    try {
        return s ? (JSON.parse(String(s)) as T) : fallback;
    } catch {
        return fallback;
    }
};
const iso = (d: unknown) => (d ? new Date(fromDb(d as any)).toISOString() : null);

export const ACTION_SELECT = `na.*, la.status AS ledger_status, (la.undo_json IS NOT NULL) AS ledger_undoable`;
export const ACTION_FROM = `FROM meeting_note_actions na LEFT JOIN agent_actions la ON la.id = na.ledger_action_id AND la.workspace_id = na.workspace_id`;

export function shapeAction(r: any): ActionView {
    return {
        id: r.id, note_id: r.note_id, kind: r.kind, label: ACTION_LABELS[r.kind as ActionKind] ?? r.kind, status: r.status, title: r.title, payload: parse(r.payload_json, {}),
        evidence: parse<{ ms: number }[]>(r.evidence_json, []), flags: parse<Flag[]>(r.flags_json, []), confidence: r.confidence === null || r.confidence === undefined ? null : Number(r.confidence),
        edited: Number(r.edited) === 1, lead_id: r.lead_id ?? null, person_id: r.person_id ?? null, deal_id: r.deal_id ?? null, decided_by: r.decided_by ?? null, decided_at: iso(r.decided_at),
        executed_at: iso(r.executed_at), executed_ref: r.executed_ref_type ? { type: r.executed_ref_type, id: r.executed_ref_id } : null, ledger_action_id: r.ledger_action_id ?? null,
        undoable: r.status === "executed" && r.ledger_status === "done" && Number(r.ledger_undoable) === 1, undone: r.ledger_status === "undone", error: r.error ?? null, created_at: iso(r.created_at),
    };
}

export async function listNoteActions(ctx: Ctx, noteId: string) {
    const note = await loadVisible(ctx, noteId);
    const [rows, summary, settings] = await Promise.all([
        query<any>(`SELECT ${ACTION_SELECT} ${ACTION_FROM} WHERE na.workspace_id = ? AND na.note_id = ? ORDER BY FIELD(na.status, 'proposed','failed','approved','executed','skipped'), FIELD(na.kind, 'task','followup_message','quotation','next_meeting','crm_update','sop_update','knowledge_item','memory'), na.created_at LIMIT 100`, [ctx.workspaceId, noteId]),
        queryOne<any>(`SELECT actions_state, actions_generated_at, actions_gen_count FROM meeting_summaries WHERE workspace_id = ? AND recording_id = ?`, [ctx.workspaceId, noteId]),
        loadActionSettings(ctx.workspaceId),
    ]);
    void note;
    return {
        state: (summary?.actions_state ?? "none") as "none" | "pending" | "ready" | "failed",
        generated_at: iso(summary?.actions_generated_at),
        can_regenerate: ctx.role !== "viewer" && !!summary && Number(summary.actions_gen_count ?? 0) < ACTIONS_LIMITS.maxGenerationsPerNote,
        settings,
        actions: rows.map(shapeAction),
    };
}

/** Pending (and failed) actions of a lead, person or deal across the notes the caller may see, newest first: the compact list in the lead modal and the deal drawer. */
export async function actionsForRecord(ctx: Ctx, scope: { lead_id?: string; person_id?: string; deal_id?: string }, limit = 20) {
    const vis = visibleSql(ctx, "r");
    const col = scope.deal_id ? "na.deal_id" : scope.person_id ? "na.person_id" : "na.lead_id";
    const id = scope.deal_id ?? scope.person_id ?? scope.lead_id;
    if (!id) return { pending: 0, actions: [] as (ActionView & { note_title: string | null })[] };
    const rows = await query<any>(
        `SELECT ${ACTION_SELECT}, r.title AS note_title ${ACTION_FROM} JOIN meeting_recordings r ON r.workspace_id = na.workspace_id AND r.id = na.note_id
          WHERE na.workspace_id = ? AND ${col} = ? AND na.status IN ('proposed','failed') AND ${vis.sql} ORDER BY r.started_at DESC, FIELD(na.kind, 'task','followup_message','quotation','next_meeting','crm_update','sop_update','knowledge_item','memory'), na.created_at LIMIT ${Math.min(Math.max(limit, 1), 50)}`,
        [ctx.workspaceId, id, ...vis.params],
    );
    return { pending: rows.length, actions: rows.map((r) => ({ ...shapeAction(r), note_title: r.note_title ?? null })) };
}

/** Marks the proposals as being (re)generated and hands the job to the queue. A person asked for it, so it is rate limited per note. */
export async function requestGeneration(ctx: Ctx, noteId: string, now = Date.now()) {
    const row = await loadVisible(ctx, noteId);
    if (ctx.role === "viewer") throw forbidden("Viewers cannot generate next actions");
    if (row.state !== "ready" || row.summary_state !== "ready") throw conflict("not_ready", "The summary is not ready yet");
    const s = await queryOne<any>(`SELECT actions_state, actions_generated_at, actions_gen_count FROM meeting_summaries WHERE workspace_id = ? AND recording_id = ?`, [ctx.workspaceId, noteId]);
    if (!s) throw notFound("Summary");
    if (Number(s.actions_gen_count ?? 0) >= ACTIONS_LIMITS.maxGenerationsPerNote) throw tooMany("generation_limit", "The next actions of this note were generated as often as allowed. Edit or skip the ones you have.");
    if (s.actions_state === "pending" && s.actions_generated_at && now - fromDb(s.actions_generated_at) < ACTIONS_LIMITS.cooldownMs) throw tooMany("too_soon", "The next actions are being generated. Give it a moment.");
    if (s.actions_generated_at && now - fromDb(s.actions_generated_at) < ACTIONS_LIMITS.cooldownMs) throw tooMany("too_soon", "The next actions were just generated. Give it a moment.");
    await execute(`UPDATE meeting_summaries SET actions_state = 'pending' WHERE workspace_id = ? AND recording_id = ?`, [ctx.workspaceId, noteId]);
    await enqueueMeetingNotes(MEETING_NOTES_ACTIONS_JOB, { recording_id: noteId, workspace_id: ctx.workspaceId });
    return listNoteActions(ctx, noteId);
}
