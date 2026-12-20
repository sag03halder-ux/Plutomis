/**
 * The SOP documents the Brain reads: docs that are live, shared with the workspace and not hidden from AI, and that either are tagged for Pluto
 * or carry one of the SOP roles. Text comes from the passage table (doc_knowledge_chunks) when it is current for the doc's version, otherwise it is cut
 * from the doc row on the spot (a transient load: nothing is held open, no live editing room is touched).
 */
import { query } from "@plutomis/db";
import { chunkMarkdown } from "../docs-brain/chunks.service.js";
import type { DocForFill } from "../../lib/profile-fill.js";
import { iso } from "./common.js";

export const SOP_ROLES = ["sop", "playbook", "policy", "pricing", "faq", "icp", "brand_voice"] as const;
const ROLE_ORDER: Record<string, number> = { sop: 0, icp: 1, pricing: 2, policy: 3, playbook: 4, faq: 5, brand_voice: 6 };
export const MAX_SOP_DOCS = 12;

export type SopDoc = DocForFill & { jobs: string[]; updated_at: string | null };

const marks = (n: number) => Array(n).fill("?").join(",");

export async function loadSopDocs(workspaceId: string, limit = MAX_SOP_DOCS, tagJobs: readonly string[] = ["copilot"]): Promise<SopDoc[]> {
    const rows = (await query(
        `SELECT d.id, d.title, d.version, d.doc_role, d.content_md, d.updated_at
           FROM docs d
          WHERE d.workspace_id = ? AND d.deleted_at IS NULL AND d.archived_at IS NULL AND d.visibility = 'workspace' AND d.agent_visible = 1
            AND (d.doc_role IN (${marks(SOP_ROLES.length)}) OR EXISTS (SELECT 1 FROM doc_ai_jobs j WHERE j.workspace_id = d.workspace_id AND j.doc_id = d.id AND j.job IN (${marks(tagJobs.length)})))
          ORDER BY d.updated_at DESC, d.id ASC LIMIT 60`,
        [workspaceId, ...SOP_ROLES, ...tagJobs],
    )) as any[];
    rows.sort((a, b) => (ROLE_ORDER[a.doc_role] ?? 9) - (ROLE_ORDER[b.doc_role] ?? 9));
    const docs = rows.slice(0, limit);
    if (docs.length === 0) return [];
    const ids = docs.map((d) => String(d.id));
    const cached = (await query(
        `SELECT doc_id, version, chunk_index, text FROM doc_knowledge_chunks WHERE workspace_id = ? AND doc_id IN (${marks(ids.length)}) ORDER BY doc_id, chunk_index`,
        [workspaceId, ...ids],
    )) as any[];
    const jobs = (await query(`SELECT doc_id, job FROM doc_ai_jobs WHERE workspace_id = ? AND doc_id IN (${marks(ids.length)})`, [workspaceId, ...ids])) as any[];
    const byDoc = new Map<string, any[]>();
    for (const c of cached) byDoc.set(String(c.doc_id), [...(byDoc.get(String(c.doc_id)) ?? []), c]);
    return docs.map((d, i): SopDoc => {
        const rowsOf = byDoc.get(String(d.id)) ?? [];
        const fresh = rowsOf.length > 0 && rowsOf.every((r) => Number(r.version) === Number(d.version));
        const chunks = fresh
            ? rowsOf.map((r) => ({ chunk_index: Number(r.chunk_index), text: String(r.text) }))
            : chunkMarkdown(String(d.content_md ?? "")).map((c) => ({ chunk_index: c.chunk_index, text: c.text }));
        return {
            label: `D${i + 1}`, doc_id: String(d.id), title: String(d.title || "Untitled"), version: Number(d.version), role: d.doc_role ?? null, chunks,
            jobs: jobs.filter((j) => String(j.doc_id) === String(d.id)).map((j) => String(j.job)), updated_at: iso(d.updated_at),
        };
    });
}

export const docMap = (docs: DocForFill[]) => new Map(docs.map((d) => [d.label.toUpperCase(), d] as const));
export const versionsOf = (docs: SopDoc[]) => docs.map((d) => ({ doc_id: d.doc_id, title: d.title, version: d.version, role: d.role }));

/** The doc versions that exist right now for the same docs, to tell whether an SOP changed since a proposal was made. */
export async function currentVersions(workspaceId: string, docIds: string[]): Promise<Map<string, number | null>> {
    const out = new Map<string, number | null>(docIds.map((id) => [id, null]));
    if (docIds.length === 0) return out;
    const rows = (await query(`SELECT id, version FROM docs WHERE workspace_id = ? AND deleted_at IS NULL AND id IN (${marks(docIds.length)})`, [workspaceId, ...docIds])) as any[];
    for (const r of rows) out.set(String(r.id), Number(r.version));
    return out;
}
