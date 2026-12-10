/**
 * "AI use" of a doc (migration 66): its role, the AI jobs that may read it, audience tags and knowledge visibility.
 *
 * Rules kept here:
 *  - nothing is read by an AI job unless the doc is tagged with that job (a new doc has no jobs);
 *  - ids are looked up inside the workspace; a foreign, missing or private-of-someone-else doc is the same 404;
 *  - viewers read, members edit, and exactly like the workspace bot, anything that can reach a lead (a lead-facing job, or
 *    'shareable') needs an admin or owner;
 *  - every change is one activity event on the doc and refreshes the chunk snapshot.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { recordActivity } from "../activity.service.js";
import { DocsError } from "../docs.service.js";
import {
    AI_JOBS, LEAD_FACING_JOBS, JOB_INFO, MAX_AUDIENCE_TAGS, isAiJob, normalizeJobs, quotableToLeads,
    type AiJob, type AiUseInput, type AudienceScope, type DocRole, type KnowledgeVisibility,
} from "../../lib/doc-ai.js";
import { passagesForJob, scheduleChunkRefresh, refreshDocChunks } from "./chunks.service.js";

type Actor = { userId: string; role: string | null | undefined };
type Log = { warn?: (...a: any[]) => void } | undefined;
const iso = (d: any) => (d ? new Date(d).toISOString() : null);
const notFound = () => new DocsError(404, "not_found", "Doc not found");
const isAdmin = (a: Actor) => a.role === "owner" || a.role === "admin";

type Row = { id: string; title: string; version: number; visibility: string; agent_visible: number; archived_at: any; doc_role: DocRole | null; knowledge_visibility: KnowledgeVisibility; created_by: string };

async function loadRow(workspaceId: string, userId: string, id: string): Promise<Row> {
    if (!id || typeof id !== "string" || id.length > 64) throw notFound();
    const row = (await queryOne(
        `SELECT id, title, version, visibility, agent_visible, archived_at, doc_role, knowledge_visibility, created_by FROM docs
          WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL AND (visibility = 'workspace' OR created_by = ?) LIMIT 1`,
        [id, workspaceId, userId],
    )) as Row | null;
    if (!row) throw notFound();
    return row;
}

export async function listDocJobs(workspaceId: string, docId: string): Promise<AiJob[]> {
    const rows = (await query(`SELECT job FROM doc_ai_jobs WHERE workspace_id = ? AND doc_id = ? ORDER BY job`, [workspaceId, docId])) as { job: string }[];
    return normalizeJobs(rows.map((r) => r.job));
}

async function listTags(workspaceId: string, docId: string) {
    const rows = (await query(
        `SELECT scope, tag_text, entity_id FROM doc_audience_tags WHERE workspace_id = ? AND doc_id = ? ORDER BY scope, tag_text LIMIT ${MAX_AUDIENCE_TAGS + 5}`,
        [workspaceId, docId],
    )) as any[];
    return rows.map((r) => ({ scope: r.scope as AudienceScope, tag_text: String(r.tag_text), entity_id: r.entity_id ?? null }));
}

/** Why a doc cannot be read by any AI job right now (shown in the panel). */
export function blockedReasons(row: { visibility: string; agent_visible: number | boolean; archived_at: any }): string[] {
    const out: string[] = [];
    if (row.visibility !== "workspace") out.push("This doc is private, so AI jobs cannot read it. Make it visible to the workspace first.");
    if (!row.agent_visible) out.push("This doc is hidden from AI in its settings.");
    if (row.archived_at) out.push("This doc is archived.");
    return out;
}

export async function getAiUse(workspaceId: string, actor: Actor, docId: string) {
    const row = await loadRow(workspaceId, actor.userId, docId);
    const [jobs, tags, usage, imports] = await Promise.all([
        listDocJobs(workspaceId, docId),
        listTags(workspaceId, docId),
        query(`SELECT job, last_used_at, last_version, use_count FROM doc_job_usage WHERE workspace_id = ? AND doc_id = ?`, [workspaceId, docId]) as Promise<any[]>,
        query(`SELECT id, source_type, file_name, source_url, size_bytes, file_id, warnings_json, created_at FROM doc_imports WHERE workspace_id = ? AND doc_id = ? ORDER BY created_at DESC LIMIT 3`, [workspaceId, docId]) as Promise<any[]>,
    ]);
    const usedBy = new Map(usage.map((u) => [String(u.job), u]));
    const blocked = blockedReasons(row);
    return {
        doc_id: row.id,
        doc_role: row.doc_role ?? null,
        ai_jobs: jobs,
        knowledge_visibility: row.knowledge_visibility,
        audience_tags: tags,
        can_edit: actor.role !== "viewer",
        can_set_lead_facing: isAdmin(actor),
        blocked,
        quotable_to_leads: blocked.length === 0 && quotableToLeads(row.knowledge_visibility, jobs),
        version: row.version,
        // "Where this is used": one row per tagged job, with when it last read this doc (null: not yet)
        used_by: jobs.map((job) => {
            const u = usedBy.get(job);
            return { job, label: JOB_INFO[job].label, last_used_at: iso(u?.last_used_at), last_version: u?.last_version ?? null, use_count: u ? Number(u.use_count) : 0 };
        }),
        imports: imports.map((i) => ({ id: i.id, source_type: i.source_type, file_name: i.file_name, source_url: i.source_url, size_bytes: Number(i.size_bytes), file_id: i.file_id, warnings: safeArr(i.warnings_json), created_at: iso(i.created_at) })),
    };
}

const safeArr = (s: any): string[] => {
    try { const v = JSON.parse(String(s ?? "[]")); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
};

/** Campaign and lead sheet ids a tag points at must belong to the workspace (same 404 as everywhere else). */
async function assertTagEntities(workspaceId: string, tags: NonNullable<AiUseInput["audience_tags"]>) {
    for (const t of tags) {
        if (!t.entity_id) continue;
        if (t.scope === "segment") throw new DocsError(400, "invalid_request", "A segment tag has no record to point at");
        const table = t.scope === "campaign" ? "campaigns" : "lead_sheets";
        const hit = await queryOne(`SELECT id FROM ${table} WHERE id = ? AND workspace_id = ? LIMIT 1`, [t.entity_id, workspaceId]);
        if (!hit) throw new DocsError(404, "not_found", t.scope === "campaign" ? "Campaign not found" : "Lead sheet not found");
    }
}

export type SetAiUseResult = Awaited<ReturnType<typeof getAiUse>> & { changed: boolean };

export async function setAiUse(workspaceId: string, actor: Actor, docId: string, input: AiUseInput, log?: Log): Promise<SetAiUseResult> {
    if (actor.role === "viewer") throw new DocsError(403, "forbidden", "You can only view docs");
    const row = await loadRow(workspaceId, actor.userId, docId);
    const beforeJobs = await listDocJobs(workspaceId, docId);
    const nextJobs = input.ai_jobs !== undefined ? normalizeJobs(input.ai_jobs) : beforeJobs;
    const addedJobs = nextJobs.filter((j) => !beforeJobs.includes(j));
    const removedJobs = beforeJobs.filter((j) => !nextJobs.includes(j));
    const nextVisibility = input.knowledge_visibility ?? row.knowledge_visibility;
    const leadFacingAdded = addedJobs.some((j) => LEAD_FACING_JOBS.includes(j));
    const goesShareable = nextVisibility === "shareable" && row.knowledge_visibility !== "shareable";
    if ((leadFacingAdded || goesShareable) && !isAdmin(actor)) {
        throw new DocsError(403, "forbidden", "Only workspace admins and owners can let a doc reach leads (reply or booking jobs, or shareable text)");
    }
    if (input.audience_tags) await assertTagEntities(workspaceId, input.audience_tags);

    const sets: string[] = [];
    const params: any[] = [];
    let changed = false;
    if (input.doc_role !== undefined && (input.doc_role ?? null) !== (row.doc_role ?? null)) { sets.push("doc_role = ?"); params.push(input.doc_role ?? null); changed = true; }
    if (nextVisibility !== row.knowledge_visibility) { sets.push("knowledge_visibility = ?"); params.push(nextVisibility); changed = true; }
    if (sets.length) await execute(`UPDATE docs SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, [...params, docId, workspaceId]);

    if (removedJobs.length) {
        await execute(`DELETE FROM doc_ai_jobs WHERE workspace_id = ? AND doc_id = ? AND job IN (${removedJobs.map(() => "?").join(",")})`, [workspaceId, docId, ...removedJobs]);
        changed = true;
    }
    for (const job of addedJobs) {
        await execute(`INSERT IGNORE INTO doc_ai_jobs (workspace_id, doc_id, job, set_by) VALUES (?, ?, ?, ?)`, [workspaceId, docId, job, actor.userId]);
        changed = true;
    }
    if (input.audience_tags) {
        const keep = new Map(input.audience_tags.map((t) => [`${t.scope}\u0000${t.tag_text.trim()}`, t]));
        await execute(`DELETE FROM doc_audience_tags WHERE workspace_id = ? AND doc_id = ?`, [workspaceId, docId]);
        for (const t of keep.values()) {
            await execute(
                `INSERT INTO doc_audience_tags (id, workspace_id, doc_id, scope, tag_text, entity_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [randomUUID(), workspaceId, docId, t.scope, t.tag_text.trim(), t.entity_id ?? null, actor.userId],
            );
        }
        changed = true;
    }
    if (changed) {
        await recordActivity(null, {
            workspace_id: workspaceId, actor_type: "user", actor_id: actor.userId, entity: { type: "doc", id: docId }, action: "updated",
            payload: { via: "ai_use", title: row.title, role: input.doc_role ?? row.doc_role ?? null, added_jobs: addedJobs, removed_jobs: removedJobs, knowledge_visibility: nextVisibility },
            source: "docs", source_ref: `doc:${docId}:ai_use:${randomUUID().slice(0, 8)}`,
        }, log as any).catch((err: any) => log?.warn?.({ err: err?.message }, "[DOCS] ai use activity failed"));
        // the jobs snapshot on the chunks follows the tags; an untagged doc has no chunks to refresh until it is tagged
        scheduleChunkRefresh(workspaceId, docId, log);
    }
    return { ...(await getAiUse(workspaceId, actor, docId)), changed };
}

// ---------------------------------------------------------------------------
// What the AI sees
// ---------------------------------------------------------------------------

export const PREVIEW_MAX_CHARS = 6000;

export async function previewForJob(workspaceId: string, actor: Actor, docId: string, job: string) {
    if (!isAiJob(job)) throw new DocsError(400, "invalid_request", "Unknown AI job");
    const row = await loadRow(workspaceId, actor.userId, docId);
    const jobs = await listDocJobs(workspaceId, docId);
    const reasons: string[] = [];
    if (!jobs.includes(job)) reasons.push(`This doc is not tagged for ${JOB_INFO[job].label}, so that job does not read it.`);
    reasons.push(...blockedReasons(row));
    const found = reasons.length === 0 ? (await passagesForJob(workspaceId, job, [docId], 1))[0] : undefined;
    let used = 0;
    let truncated = false;
    const chunks: { index: number; heading_path: string; text: string }[] = [];
    for (const c of found?.chunks ?? []) {
        if (used + c.text.length > PREVIEW_MAX_CHARS && chunks.length > 0) { truncated = true; break; }
        chunks.push({ index: c.chunk_index, heading_path: c.heading_path, text: c.text });
        used += c.text.length;
    }
    return {
        job, label: JOB_INFO[job].label, readable: reasons.length === 0, reasons,
        version: row.version,
        quotable_to_leads: reasons.length === 0 && quotableToLeads(row.knowledge_visibility, jobs) && (LEAD_FACING_JOBS as readonly string[]).includes(job),
        from_cache: found?.from_cache ?? false,
        chunk_count: found?.chunks.length ?? 0,
        truncated,
        chunks,
    };
}

// ---------------------------------------------------------------------------
// Used by reads
// ---------------------------------------------------------------------------

/** Notes that a job read a doc. Best effort and never in the way of the AI turn. */
export async function recordDocUsage(workspaceId: string, uses: { doc_id: string; job: AiJob; version: number }[], log?: Log): Promise<void> {
    const seen = new Set<string>();
    for (const u of uses) {
        const k = `${u.doc_id}:${u.job}`;
        if (seen.has(k)) continue;
        seen.add(k);
        try {
            await execute(
                `INSERT INTO doc_job_usage (workspace_id, doc_id, job, last_used_at, last_version, use_count) VALUES (?, ?, ?, NOW(3), ?, 1)
                 ON DUPLICATE KEY UPDATE last_used_at = NOW(3), last_version = VALUES(last_version), use_count = use_count + 1`,
                [workspaceId, u.doc_id, u.job, u.version],
            );
        } catch (err: any) {
            log?.warn?.({ err: err?.message }, "[DOCS] usage not recorded");
        }
    }
}

/** Role and jobs for many docs at once (the docs list and the agent). */
export async function aiUseSummaries(workspaceId: string, docIds: string[]): Promise<Map<string, { doc_role: DocRole | null; ai_jobs: AiJob[] }>> {
    const out = new Map<string, { doc_role: DocRole | null; ai_jobs: AiJob[] }>();
    if (docIds.length === 0) return out;
    const marks = docIds.map(() => "?").join(",");
    const roles = (await query(`SELECT id, doc_role FROM docs WHERE workspace_id = ? AND id IN (${marks})`, [workspaceId, ...docIds])) as any[];
    const jobs = (await query(`SELECT doc_id, job FROM doc_ai_jobs WHERE workspace_id = ? AND doc_id IN (${marks}) ORDER BY job`, [workspaceId, ...docIds])) as any[];
    for (const r of roles) out.set(String(r.id), { doc_role: r.doc_role ?? null, ai_jobs: [] });
    for (const j of jobs) if (isAiJob(j.job)) out.get(String(j.doc_id))?.ai_jobs.push(j.job);
    return out;
}

export { AI_JOBS, refreshDocChunks };
