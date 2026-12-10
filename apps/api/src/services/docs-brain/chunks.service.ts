/**
 * doc_knowledge_chunks (migration 66): a doc cut into passages for lexical retrieval by AI job.
 *
 * The table is a cache of docs.content_md at one version. It is refreshed after a content change (debounced, so a burst of
 * autosaves or live edits cuts it once) and always from the doc ROW, never from a live room: the live docs server derives
 * content_json/content_md through the normal write path (services/docs.service.ts afterContentChange), and that is the
 * moment this runs. Loading a Y.Doc for this would hold a room in memory, so nothing here does.
 *
 * A reader never trusts the cache blindly: chunks of another version than docs.version are ignored and the passages are cut
 * from content_md on the spot (and a refresh is scheduled), so a stale cache can only cost time, never return old text.
 */
import { getPool, query, queryOne } from "@plutomis/db";
import { refsAsText } from "../../lib/doc-markdown.js";
import { splitMarkdownSections } from "../../lib/markdown-sections.js";
import { normalizeJobs } from "../../lib/doc-ai.js";
import { markBrainDirty } from "../brain-check/dirty.js";

export const MAX_CHUNKS_PER_DOC = 400;
export const MAX_CHUNK_CHARS = 1200;
const debounceMs = () => {
    const n = Number(process.env.DOC_CHUNK_DEBOUNCE_MS);
    return Number.isFinite(n) && n >= 0 ? n : 2500;
};

type Log = { warn?: (...a: any[]) => void } | undefined;

export type DocChunk = { chunk_index: number; heading_path: string; text: string };

/** Pure: the passages of a doc's markdown. Mentions become plain names (a lead is never shown a gp: id). */
export function chunkMarkdown(contentMd: string): DocChunk[] {
    const plain = refsAsText(String(contentMd ?? ""), false);
    return splitMarkdownSections(plain, MAX_CHUNK_CHARS)
        .slice(0, MAX_CHUNKS_PER_DOC)
        .map((s, i) => ({ chunk_index: i, heading_path: s.path.slice(0, 500), text: s.text }));
}

const placeholders = (n: number) => Array(n).fill("?").join(",");

export async function loadDocJobs(workspaceId: string, docIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (docIds.length === 0) return out;
    const rows = (await query(
        `SELECT doc_id, job FROM doc_ai_jobs WHERE workspace_id = ? AND doc_id IN (${placeholders(docIds.length)}) ORDER BY job`,
        [workspaceId, ...docIds],
    )) as { doc_id: string; job: string }[];
    for (const r of rows) out.set(r.doc_id, [...(out.get(r.doc_id) ?? []), r.job]);
    return out;
}

/** Cuts the doc's current content into doc_knowledge_chunks. Returns the number of chunks, or null when the doc is gone. */
export async function refreshDocChunks(workspaceId: string, docId: string, log?: Log): Promise<number | null> {
    const row = (await queryOne(
        `SELECT id, version, content_md FROM docs WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL LIMIT 1`,
        [docId, workspaceId],
    )) as { id: string; version: number; content_md: string } | null;
    if (!row) return null;
    const jobs = normalizeJobs((await loadDocJobs(workspaceId, [docId])).get(docId) ?? []);
    const chunks = chunkMarkdown(row.content_md);
    const conn = await getPool().getConnection();
    try {
        await conn.beginTransaction();
        await conn.query(`DELETE FROM doc_knowledge_chunks WHERE workspace_id = ? AND doc_id = ?`, [workspaceId, docId]);
        const jobsJson = JSON.stringify(jobs).slice(0, 500);
        for (let i = 0; i < chunks.length; i += 100) {
            const part = chunks.slice(i, i + 100);
            await conn.query(
                `INSERT INTO doc_knowledge_chunks (workspace_id, doc_id, chunk_index, version, heading_path, text, jobs_json) VALUES ${part.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(",")}`,
                part.flatMap((c) => [workspaceId, docId, c.chunk_index, row.version, c.heading_path, c.text, jobsJson]),
            );
        }
        await conn.commit();
    } catch (err: any) {
        await conn.rollback().catch(() => undefined);
        log?.warn?.({ err: err?.message }, "[DOCS] chunk refresh failed");
        return null;
    } finally {
        conn.release();
    }
    return chunks.length;
}

// ---------------------------------------------------------------------------
// Debounce
// ---------------------------------------------------------------------------

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Refresh soon: a burst of changes to the same doc results in one refresh after the quiet period. */
export function scheduleChunkRefresh(workspaceId: string, docId: string, log?: Log): void {
    // an SOP changed: the Brain Check runs a debounced check once things are quiet
    void markBrainDirty(workspaceId, docId);
    const key = `${workspaceId}:${docId}`;
    const prev = timers.get(key);
    if (prev) clearTimeout(prev);
    const ms = debounceMs();
    if (ms === 0) {
        timers.delete(key);
        void refreshDocChunks(workspaceId, docId, log).catch(() => undefined);
        return;
    }
    const t = setTimeout(() => {
        timers.delete(key);
        void refreshDocChunks(workspaceId, docId, log).catch(() => undefined);
    }, ms);
    t.unref?.();
    timers.set(key, t);
}

/** For tests and shutdown. */
export function pendingChunkRefreshes(): number {
    return timers.size;
}
export function cancelChunkRefreshes(): void {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
}

// ---------------------------------------------------------------------------
// Reading for retrieval
// ---------------------------------------------------------------------------

export type DocPassages = { doc_id: string; title: string; version: number; knowledge_visibility: "internal" | "shareable"; chunks: DocChunk[]; from_cache: boolean };

/**
 * The passages of the given docs, ONLY for docs that are live, visible to the workspace, not hidden from AI and tagged with
 * `job` (the job filter is applied here, in SQL, from doc_ai_jobs, so removing a tag takes effect on the very next read).
 * `docIds` null means "every doc tagged for the job"; a list narrows to those ids (explicitly attached sources).
 */
export async function passagesForJob(workspaceId: string, job: string | null, docIds: string[] | null, limit = 100): Promise<DocPassages[]> {
    if (docIds && docIds.length === 0) return [];
    const params: any[] = [workspaceId];
    let join = "";
    let where = `d.workspace_id = ? AND d.deleted_at IS NULL AND d.archived_at IS NULL AND d.visibility = 'workspace' AND d.agent_visible = 1`;
    if (job) {
        join = `JOIN doc_ai_jobs j ON j.workspace_id = d.workspace_id AND j.doc_id = d.id AND j.job = ?`;
        params.unshift(job);
    }
    if (docIds) {
        where += ` AND d.id IN (${placeholders(docIds.length)})`;
        params.push(...docIds);
    }
    params.push(limit);
    const docs = (await query(
        `SELECT d.id, d.title, d.version, d.knowledge_visibility, d.content_md FROM docs d ${join} WHERE ${where} ORDER BY d.updated_at DESC LIMIT ?`,
        params,
    )) as any[];
    if (docs.length === 0) return [];
    const ids = docs.map((d) => String(d.id));
    const cached = (await query(
        `SELECT doc_id, version, chunk_index, heading_path, text FROM doc_knowledge_chunks WHERE workspace_id = ? AND doc_id IN (${placeholders(ids.length)}) ORDER BY doc_id, chunk_index`,
        [workspaceId, ...ids],
    )) as any[];
    const byDoc = new Map<string, any[]>();
    for (const c of cached) byDoc.set(String(c.doc_id), [...(byDoc.get(String(c.doc_id)) ?? []), c]);
    const out: DocPassages[] = [];
    for (const d of docs) {
        const id = String(d.id);
        const rows = byDoc.get(id) ?? [];
        const fresh = rows.length > 0 && rows.every((r) => Number(r.version) === Number(d.version));
        const chunks: DocChunk[] = fresh
            ? rows.map((r) => ({ chunk_index: Number(r.chunk_index), heading_path: String(r.heading_path ?? ""), text: String(r.text) }))
            : chunkMarkdown(String(d.content_md ?? ""));
        if (!fresh) scheduleChunkRefresh(workspaceId, id);
        out.push({ doc_id: id, title: String(d.title || "Untitled"), version: Number(d.version), knowledge_visibility: d.knowledge_visibility === "shareable" ? "shareable" : "internal", chunks, from_cache: fresh });
    }
    return out;
}
