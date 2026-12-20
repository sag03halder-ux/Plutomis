/**
 * Which SOP documents the "Pluto follow-ups" follow-ups can read: the docs marked for the follow-ups job (the same list the campaign editor
 * shows). Used by the Pluto follow-up tools to say plainly when there is no SOP yet, and to check that a chosen document really is one.
 */
import { listSopDocs } from "../../follow-ups/sop-follow-up.service.js";
import { dbOf, type SuiteCtx } from "./kit.js";

export const NO_SOP_MESSAGE =
    "There is no SOP document marked for the follow-ups job yet, so the AI would have nothing to follow and every lead would get the fallback text. Tell the person this plainly. Offer to save their SOP (import_sop_from_text with the text they give you, then set_doc_ai_use to add the follow_ups job), or to keep this step as a fixed text. Do not call this tool again until a document exists.";

export type SopDocRef = { id: string; title: string };

export async function followUpSopDocs(ctx: SuiteCtx): Promise<SopDocRef[]> {
    const docs = await listSopDocs(ctx.workspaceId);
    return docs.map((d) => ({ id: d.id, title: d.title }));
}

/** The documents a step would read: the chosen ones (each must be marked for follow-ups), or every marked document. */
export async function checkSopSelection(ctx: SuiteCtx, ids?: string[]): Promise<{ all: SopDocRef[]; selected: SopDocRef[]; unknown: string[] }> {
    const all = await followUpSopDocs(ctx);
    if (!ids || ids.length === 0) return { all, selected: all, unknown: [] };
    const byId = new Map(all.map((d) => [d.id, d] as const));
    return { all, selected: ids.map((i) => byId.get(i)).filter((d): d is SopDocRef => !!d), unknown: ids.filter((i) => !byId.has(i)) };
}

/** SOP-role documents that are NOT yet marked for the follow-ups job (so Pluto can offer to mark one), with the jobs each one already has. */
export async function unmarkedSopDocs(ctx: SuiteCtx, limit = 10): Promise<{ id: string; title: string; ai_jobs: string[] }[]> {
    const d = dbOf(ctx);
    const rows = (await d.query(
        `SELECT id, title FROM docs WHERE workspace_id = ? AND doc_role = 'sop' AND deleted_at IS NULL AND archived_at IS NULL AND visibility = 'workspace' AND agent_visible = 1
         AND id NOT IN (SELECT doc_id FROM doc_ai_jobs WHERE workspace_id = ? AND job = 'follow_ups') ORDER BY updated_at DESC LIMIT ${Math.max(1, Math.min(20, limit))}`,
        [ctx.workspaceId, ctx.workspaceId],
    )) as any[];
    if (!rows.length) return [];
    const ids = rows.map((r) => String(r.id));
    const jobs = (await d.query(`SELECT doc_id, job FROM doc_ai_jobs WHERE workspace_id = ? AND doc_id IN (${ids.map(() => "?").join(",")}) ORDER BY job`, [ctx.workspaceId, ...ids])) as any[];
    return rows.map((r) => ({ id: String(r.id), title: String(r.title || "Untitled"), ai_jobs: jobs.filter((j) => j.doc_id === r.id).map((j) => String(j.job)) }));
}
