/**
 * Team memory (migration 59): small attributed notes the agent can read back.
 *
 * Scope decides WHOSE chats a memory is used in: 'workspace' = every member's, 'user' = only its owner's.
 * Visibility decides who SEES it in the Memory page: 'private' = its owner, 'team' = every member. A workspace
 * memory is always team-visible. Plain members may add workspace memories only when an owner or admin switched
 * that on (agent_memory_settings). Viewers cannot write. Secrets are refused on every write path.
 *
 * Retrieval is lexical plus recency (no vectors): token overlap with the title weighted above the body, a recency
 * decay, and pinned notes always included. The Bot's knowledge layer (services/bot/knowledge.service.ts) is a
 * different store and is never read here.
 *
 * Every query filters by workspace_id from the verified request. Foreign and missing ids answer the same 404.
 */
import { randomUUID } from "node:crypto";
import { query, queryOne, execute } from "@plutomis/db";
import { isEntityType } from "@plutomis/shared-constants";
import { assertEntitiesInWorkspace, EntityRefError } from "../../../lib/entity-resolvers.js";
import { findSecret } from "./secrets.js";

export const MEMORY_KINDS = ["fact", "preference", "playbook", "person_note"] as const;
export const MEMORY_SCOPES = ["workspace", "user"] as const;
export const MEMORY_SOURCES = ["agent", "user", "import"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

export const MEMORY_LIMITS = { titleMax: 120, bodyMax: 2000, workspaceActiveMax: 500, userActiveMax: 200, recallMax: 12, recallDefault: 6, listMax: 200 } as const;

export class MemoryError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = "MemoryError";
        this.status = status;
        this.code = code;
    }
}
const notFound = () => new MemoryError(404, "not_found", "Memory not found");
const forbidden = (m: string) => new MemoryError(403, "forbidden", m);
const bad = (m: string, code = "invalid_request") => new MemoryError(400, code, m);

export type MemCtx = { workspaceId: string; userId: string; role?: string | null; db?: { query: any; queryOne: any; execute: any } };
const dbOf = (c: MemCtx) => c.db ?? { query, queryOne, execute };
const isAdmin = (c: MemCtx) => c.role === "owner" || c.role === "admin";
const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

function requireWriter(c: MemCtx) {
    if (!c.role || c.role === "viewer") throw forbidden("Your role can read memories but not change them");
}

// ---------------------------------------------------------------------------------------------------- settings

export async function getSettings(c: MemCtx): Promise<{ members_can_add_shared: boolean }> {
    const row = await dbOf(c).queryOne(`SELECT members_can_add_shared FROM agent_memory_settings WHERE workspace_id = ? LIMIT 1`, [c.workspaceId]);
    return { members_can_add_shared: !!Number(row?.members_can_add_shared ?? 0) };
}

export async function setSettings(c: MemCtx, patch: { members_can_add_shared: boolean }) {
    if (!isAdmin(c)) throw forbidden("Only an owner or admin can change who may add team memories");
    await dbOf(c).execute(
        `INSERT INTO agent_memory_settings (workspace_id, members_can_add_shared, updated_by) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE members_can_add_shared = VALUES(members_can_add_shared), updated_by = VALUES(updated_by), updated_at = NOW(3)`,
        [c.workspaceId, patch.members_can_add_shared ? 1 : 0, c.userId],
    );
    return getSettings(c);
}

/** May this person write workspace-scope (shared) memories? */
export async function canAddShared(c: MemCtx): Promise<boolean> {
    if (!c.role || c.role === "viewer") return false;
    if (isAdmin(c)) return true;
    return (await getSettings(c)).members_can_add_shared;
}

// ---------------------------------------------------------------------------------------------------- shapes

export type MemoryRow = Record<string, any>;

export function shapeMemory(r: MemoryRow, c: MemCtx) {
    const mine = r.owner_user_id === c.userId;
    const editable = !!c.role && c.role !== "viewer" && (isAdmin(c) || r.created_by === c.userId || mine);
    const pinnable = !!c.role && c.role !== "viewer" && (r.scope === "workspace" ? isAdmin(c) : mine);
    return {
        id: r.id as string,
        scope: r.scope as MemoryScope,
        kind: r.kind as MemoryKind,
        title: r.title as string,
        body: r.body as string,
        source: r.source as string,
        visibility: r.visibility as "private" | "team",
        pinned: !!Number(r.pinned),
        entity: r.entity_type && r.entity_id ? { type: r.entity_type as string, id: r.entity_id as string } : null,
        owner_user_id: (r.owner_user_id ?? null) as string | null,
        created_by: r.created_by as string,
        created_at: iso(r.created_at) as string,
        updated_at: iso(r.updated_at) as string,
        last_used_at: iso(r.last_used_at),
        use_count: Number(r.use_count ?? 0),
        version: Number(r.version),
        archived: !!r.archived_at,
        archived_at: iso(r.archived_at),
        can_edit: editable,
        can_pin: pinnable,
    };
}
export type MemoryView = ReturnType<typeof shapeMemory>;

/** SQL fragment: rows the Memory page may show this person. Param: user id. */
const SEE_SQL = `(scope = 'workspace' OR owner_user_id = ? OR (scope = 'user' AND visibility = 'team'))`;
/** SQL fragment: rows the agent may use in this person's chats. Param: user id. */
const USE_SQL = `(scope = 'workspace' OR owner_user_id = ?)`;

async function loadVisible(c: MemCtx, id: string): Promise<MemoryRow> {
    if (typeof id !== "string" || !id || id.length > 64) throw notFound();
    const row = await dbOf(c).queryOne(`SELECT * FROM agent_memories WHERE id = ? AND workspace_id = ? AND ${SEE_SQL} LIMIT 1`, [id, c.workspaceId, c.userId]);
    if (!row) throw notFound();
    return row;
}

async function checkEntity(c: MemCtx, entity: { type: string; id: string } | null | undefined) {
    if (!entity) return null;
    if (!isEntityType(entity.type)) throw bad("That kind of record cannot be linked");
    try {
        await assertEntitiesInWorkspace(c.workspaceId, [{ type: entity.type, id: entity.id }]);
    } catch (err) {
        if (err instanceof EntityRefError) throw notFound(); // foreign, missing and unsupported look the same
        throw err;
    }
    return entity;
}

function cleanText(input: { title?: string; body?: string }, requireBoth: boolean) {
    const out: { title?: string; body?: string } = {};
    if (input.title !== undefined || requireBoth) {
        const title = String(input.title ?? "").replace(/\s+/g, " ").trim();
        if (!title || title.length > MEMORY_LIMITS.titleMax) throw bad(`The title must be 1 to ${MEMORY_LIMITS.titleMax} characters`);
        out.title = title;
    }
    if (input.body !== undefined || requireBoth) {
        const body = String(input.body ?? "").trim();
        if (!body || body.length > MEMORY_LIMITS.bodyMax) throw bad(`The note must be 1 to ${MEMORY_LIMITS.bodyMax} characters`);
        out.body = body;
    }
    const secret = findSecret(`${out.title ?? ""}\n${out.body ?? ""}`);
    if (secret) throw bad(`That looks like ${secret}. Memories are shared with teammates and read into the agent's prompts, so credentials and card numbers are never stored.`, "contains_secret");
    return out;
}

// ---------------------------------------------------------------------------------------------------- list

export type ListInput = { q?: string; kind?: string; scope?: string; include_archived?: boolean; pinned?: boolean; entity?: { type: string; id: string }; limit?: number; offset?: number };

export async function listMemories(c: MemCtx, input: ListInput = {}) {
    const where = ["workspace_id = ?", SEE_SQL];
    const params: (string | number)[] = [c.workspaceId, c.userId];
    if (!input.include_archived) where.push("archived_at IS NULL");
    if (input.kind) {
        if (!(MEMORY_KINDS as readonly string[]).includes(input.kind)) throw bad("Unknown kind");
        where.push("kind = ?");
        params.push(input.kind);
    }
    if (input.scope === "workspace") where.push("scope = 'workspace'");
    else if (input.scope === "user") where.push("scope = 'user' AND owner_user_id = ?"), params.push(c.userId);
    else if (input.scope === "team") where.push("(scope = 'workspace' OR visibility = 'team')");
    if (input.pinned) where.push("pinned = 1");
    if (input.entity) {
        where.push("entity_type = ? AND entity_id = ?");
        params.push(input.entity.type, input.entity.id);
    }
    const q = String(input.q ?? "").trim().slice(0, 100);
    if (q) {
        where.push("(title LIKE ? OR body LIKE ?)");
        params.push(`%${likeEscape(q)}%`, `%${likeEscape(q)}%`);
    }
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 100), 1), MEMORY_LIMITS.listMax);
    const offset = Math.max(0, Math.trunc(input.offset ?? 0));
    const rows = (await dbOf(c).query(`SELECT * FROM agent_memories WHERE ${where.join(" AND ")} ORDER BY pinned DESC, updated_at DESC, id LIMIT ${limit} OFFSET ${offset}`, params)) as MemoryRow[];
    const total = await dbOf(c).queryOne(`SELECT COUNT(*) AS n FROM agent_memories WHERE ${where.join(" AND ")}`, params);
    return { items: rows.map((r) => shapeMemory(r, c)), total: Number(total?.n ?? rows.length) };
}

export async function getMemory(c: MemCtx, id: string) {
    return shapeMemory(await loadVisible(c, id), c);
}

// ---------------------------------------------------------------------------------------------------- write

export type CreateInput = {
    scope: MemoryScope;
    kind?: MemoryKind;
    title: string;
    body: string;
    visibility?: "private" | "team";
    entity?: { type: string; id: string } | null;
    pinned?: boolean;
};

export async function createMemory(c: MemCtx, input: CreateInput, opts: { source?: "agent" | "user" | "import"; sourceRef?: string | null } = {}) {
    requireWriter(c);
    if (!(MEMORY_SCOPES as readonly string[]).includes(input.scope)) throw bad("Unknown scope");
    const kind = input.kind ?? "fact";
    if (!(MEMORY_KINDS as readonly string[]).includes(kind)) throw bad("Unknown kind");
    const text = cleanText(input, true) as { title: string; body: string };
    const entity = await checkEntity(c, input.entity);
    if (input.scope === "workspace" && !(await canAddShared(c))) throw forbidden("Only an owner or admin can add team memories in this workspace. Save it as a private memory instead.");
    const visibility = input.scope === "workspace" ? "team" : input.visibility === "team" ? "team" : "private";
    const owner = input.scope === "user" ? c.userId : null;
    const pinned = input.pinned && (input.scope === "workspace" ? isAdmin(c) : true) ? 1 : 0;

    const db = dbOf(c);
    const count = await db.queryOne(
        input.scope === "workspace"
            ? `SELECT COUNT(*) AS n FROM agent_memories WHERE workspace_id = ? AND scope = 'workspace' AND archived_at IS NULL`
            : `SELECT COUNT(*) AS n FROM agent_memories WHERE workspace_id = ? AND scope = 'user' AND owner_user_id = ? AND archived_at IS NULL`,
        input.scope === "workspace" ? [c.workspaceId] : [c.workspaceId, c.userId],
    );
    const cap = input.scope === "workspace" ? MEMORY_LIMITS.workspaceActiveMax : MEMORY_LIMITS.userActiveMax;
    if (Number(count?.n ?? 0) >= cap) throw new MemoryError(409, "limit_reached", `You have ${cap} memories here already. Archive some before adding more.`);
    const dup = await db.queryOne(
        input.scope === "user"
            ? `SELECT id FROM agent_memories WHERE workspace_id = ? AND scope = 'user' AND owner_user_id = ? AND archived_at IS NULL AND LOWER(body) = LOWER(?) LIMIT 1`
            : `SELECT id FROM agent_memories WHERE workspace_id = ? AND scope = 'workspace' AND archived_at IS NULL AND LOWER(body) = LOWER(?) LIMIT 1`,
        input.scope === "user" ? [c.workspaceId, c.userId, text.body] : [c.workspaceId, text.body],
    );
    if (dup) throw new MemoryError(409, "duplicate", "That memory is already saved");

    const id = randomUUID();
    await db.execute(
        `INSERT INTO agent_memories (id, workspace_id, scope, owner_user_id, kind, title, body, source, source_ref, entity_type, entity_id, visibility, pinned, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, c.workspaceId, input.scope, owner, kind, text.title, text.body, opts.source ?? "user", opts.sourceRef ?? null, entity?.type ?? null, entity?.id ?? null, visibility, pinned, c.userId, c.userId],
    );
    return getMemory(c, id);
}

export type UpdateInput = { title?: string; body?: string; kind?: MemoryKind; visibility?: "private" | "team"; entity?: { type: string; id: string } | null };

export async function updateMemory(c: MemCtx, id: string, patch: UpdateInput, version: number) {
    requireWriter(c);
    const row = await loadVisible(c, id);
    const view = shapeMemory(row, c);
    if (!view.can_edit) throw forbidden("You can edit memories you created or own, and owners and admins can edit team memories");
    if (Number(row.version) !== version) throw new MemoryError(409, "stale", "This memory changed since you opened it. Reload and try again.");
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    const text = cleanText({ title: patch.title, body: patch.body }, false);
    if (text.title !== undefined) sets.push("title = ?"), params.push(text.title);
    if (text.body !== undefined) sets.push("body = ?"), params.push(text.body);
    if (patch.kind !== undefined) {
        if (!(MEMORY_KINDS as readonly string[]).includes(patch.kind)) throw bad("Unknown kind");
        sets.push("kind = ?"), params.push(patch.kind);
    }
    if (patch.visibility !== undefined) {
        if (row.scope === "workspace" && patch.visibility !== "team") throw bad("A team memory is visible to the whole team");
        if (row.scope === "user" && row.owner_user_id !== c.userId) throw forbidden("Only the owner can change who sees a personal memory");
        sets.push("visibility = ?"), params.push(patch.visibility);
    }
    if (patch.entity !== undefined) {
        const entity = await checkEntity(c, patch.entity);
        sets.push("entity_type = ?", "entity_id = ?"), params.push(entity?.type ?? null, entity?.id ?? null);
    }
    if (sets.length === 0) return view;
    const res = await dbOf(c).execute(
        `UPDATE agent_memories SET ${sets.join(", ")}, updated_by = ?, updated_at = NOW(3), version = version + 1 WHERE id = ? AND workspace_id = ? AND version = ?`,
        [...params, c.userId, id, c.workspaceId, version],
    );
    if (!res.affectedRows) throw new MemoryError(409, "stale", "This memory changed since you opened it. Reload and try again.");
    return getMemory(c, id);
}

export async function archiveMemory(c: MemCtx, id: string, archived: boolean) {
    requireWriter(c);
    const row = await loadVisible(c, id);
    if (!shapeMemory(row, c).can_edit) throw forbidden("You can archive memories you created or own, and owners and admins can archive team memories");
    await dbOf(c).execute(
        archived
            ? `UPDATE agent_memories SET archived_at = NOW(3), archived_by = ?, pinned = 0, version = version + 1 WHERE id = ? AND workspace_id = ? AND archived_at IS NULL`
            : `UPDATE agent_memories SET archived_at = NULL, archived_by = NULL, version = version + 1 WHERE id = ? AND workspace_id = ? AND archived_at IS NOT NULL AND ? IS NOT NULL`,
        archived ? [c.userId, id, c.workspaceId] : [id, c.workspaceId, c.userId],
    );
    return getMemory(c, id);
}

export async function pinMemory(c: MemCtx, id: string, pinned: boolean) {
    requireWriter(c);
    const row = await loadVisible(c, id);
    if (!shapeMemory(row, c).can_pin) throw forbidden(row.scope === "workspace" ? "Only an owner or admin can pin team memories" : "Only the owner can pin a personal memory");
    if (row.archived_at) throw new MemoryError(409, "archived", "Restore this memory before pinning it");
    await dbOf(c).execute(`UPDATE agent_memories SET pinned = ?, version = version + 1 WHERE id = ? AND workspace_id = ?`, [pinned ? 1 : 0, id, c.workspaceId]);
    return getMemory(c, id);
}

// ---------------------------------------------------------------------------------------------------- recall

const STOP = new Set("a an and are as at be but by for from has have how i in is it its me my of on or our so that the their them then there they this to us was we what when where which who why will with you your do does did can could should would about into than".split(" "));

export function tokens(text: string): string[] {
    const out: string[] = [];
    for (const raw of String(text ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
        if (raw.length < 2 || STOP.has(raw)) continue;
        out.push(raw.length > 4 && raw.endsWith("s") ? raw.slice(0, -1) : raw);
    }
    return out;
}

/** Pure scoring, exported for tests. Higher is better; 0 means no lexical match. */
export function lexicalScore(queryTokens: string[], title: string, body: string): number {
    if (queryTokens.length === 0) return 0;
    const t = new Set(tokens(title));
    const b = new Set(tokens(body));
    let hit = 0;
    for (const q of new Set(queryTokens)) {
        if (t.has(q)) hit += 3;
        else if (b.has(q)) hit += 1;
    }
    return hit / (new Set(queryTokens).size * 3);
}

export function recencyScore(updatedAt: unknown, now: number): number {
    const t = new Date(updatedAt as any).getTime();
    if (!Number.isFinite(t)) return 0;
    const days = Math.max(0, (now - t) / 86_400_000);
    return Math.exp(-days / 90);
}

export type RecallInput = { query?: string; kind?: string; entity?: { type: string; id: string } | null; limit?: number };

export async function recallMemories(c: MemCtx, input: RecallInput = {}, now = Date.now()) {
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? MEMORY_LIMITS.recallDefault), 1), MEMORY_LIMITS.recallMax);
    const qTokens = tokens(input.query ?? "");
    const where = ["workspace_id = ?", USE_SQL, "archived_at IS NULL"];
    const params: (string | number)[] = [c.workspaceId, c.userId];
    if (input.kind) {
        if (!(MEMORY_KINDS as readonly string[]).includes(input.kind)) throw bad("Unknown kind");
        where.push("kind = ?");
        params.push(input.kind);
    }
    // narrow in SQL first: pinned notes, notes about the entity, notes sharing a word with the query, plus the newest few
    const narrow: string[] = ["pinned = 1"];
    if (input.entity) narrow.push("(entity_type = ? AND entity_id = ?)"), params.push(input.entity.type, input.entity.id);
    for (const t of [...new Set(qTokens)].slice(0, 8)) narrow.push("(title LIKE ? OR body LIKE ?)"), params.push(`%${likeEscape(t)}%`, `%${likeEscape(t)}%`);
    const rows = (await dbOf(c).query(
        `(SELECT * FROM agent_memories WHERE ${where.join(" AND ")} AND (${narrow.join(" OR ")}) ORDER BY updated_at DESC LIMIT 300)
         UNION
         (SELECT * FROM agent_memories WHERE workspace_id = ? AND ${USE_SQL} AND archived_at IS NULL ${input.kind ? "AND kind = ?" : ""} ORDER BY updated_at DESC LIMIT 5)`,
        [...params, c.workspaceId, c.userId, ...(input.kind ? [input.kind] : [])],
    )) as MemoryRow[];

    const scored = rows
        .map((r) => {
            const lex = lexicalScore(qTokens, r.title, r.body);
            const entityHit = input.entity && r.entity_type === input.entity.type && r.entity_id === input.entity.id ? 0.6 : 0;
            const pinned = Number(r.pinned) ? 0.5 : 0;
            const score = lex + entityHit + pinned + recencyScore(r.updated_at, now) * 0.25;
            const relevant = lex > 0 || entityHit > 0 || pinned > 0 || qTokens.length === 0;
            return { r, score, relevant };
        })
        .filter((x) => x.relevant)
        .sort((a, b) => b.score - a.score || String(a.r.id).localeCompare(String(b.r.id)))
        .slice(0, limit);

    if (scored.length) {
        const ids = scored.map((x) => x.r.id);
        await dbOf(c).execute(`UPDATE agent_memories SET last_used_at = NOW(3), use_count = use_count + 1 WHERE workspace_id = ? AND id IN (${ids.map(() => "?").join(",")})`, [c.workspaceId, ...ids]);
    }
    return scored.map((x) => shapeMemory(x.r, c));
}

// ---------------------------------------------------------------------------------------------------- export and erase

export type ExportMode = "mine" | "workspace" | "entity";

export async function exportMemories(c: MemCtx, mode: ExportMode, entity?: { type: string; id: string } | null) {
    let where: string;
    let params: (string | number)[];
    if (mode === "mine") {
        where = "workspace_id = ? AND (owner_user_id = ? OR created_by = ?)";
        params = [c.workspaceId, c.userId, c.userId];
    } else if (mode === "workspace") {
        if (!isAdmin(c)) throw forbidden("Only an owner or admin can export the workspace's memories");
        // personal memories marked private stay private: an admin export carries team-visible ones only
        where = "workspace_id = ? AND (scope = 'workspace' OR visibility = 'team')";
        params = [c.workspaceId];
    } else {
        if (!isAdmin(c)) throw forbidden("Only an owner or admin can export what is stored about a record");
        if (!entity) throw bad("Pick the record");
        where = "workspace_id = ? AND entity_type = ? AND entity_id = ?";
        params = [c.workspaceId, entity.type, entity.id];
    }
    const rows = (await dbOf(c).query(`SELECT * FROM agent_memories WHERE ${where} ORDER BY created_at, id LIMIT 5000`, params)) as MemoryRow[];
    return {
        exported_at: new Date().toISOString(),
        mode,
        count: rows.length,
        memories: rows.map((r) => ({
            id: r.id, scope: r.scope, kind: r.kind, title: r.title, body: r.body, source: r.source, visibility: r.visibility, pinned: !!Number(r.pinned),
            entity: r.entity_type ? { type: r.entity_type, id: r.entity_id } : null, created_by: r.created_by, created_at: iso(r.created_at), updated_at: iso(r.updated_at),
            archived_at: iso(r.archived_at),
        })),
    };
}

export type EraseInput = { mode: "mine" | "entity" | "workspace"; entity?: { type: string; id: string } | null; confirm?: string };
export const ERASE_PHRASE = "ERASE ALL MEMORIES";

/** Hard delete (not archive). Pending memory proposals that carry the same text are deleted with them. */
export async function eraseMemories(c: MemCtx, input: EraseInput) {
    const db = dbOf(c);
    let removed = 0;
    let proposals = 0;
    if (input.mode === "mine") {
        const del = await db.execute(`DELETE FROM agent_memories WHERE workspace_id = ? AND scope = 'user' AND owner_user_id = ?`, [c.workspaceId, c.userId]);
        removed = del.affectedRows ?? 0;
        // team memories this person wrote stay with the team but no longer name them
        await db.execute(`UPDATE agent_memories SET created_by = 'erased-user', updated_by = NULL WHERE workspace_id = ? AND created_by = ?`, [c.workspaceId, c.userId]);
        await db.execute(`UPDATE agent_memories SET updated_by = NULL WHERE workspace_id = ? AND updated_by = ?`, [c.workspaceId, c.userId]);
        const p = await db.execute(`DELETE FROM agent_actions WHERE workspace_id = ? AND user_id = ? AND kind = 'memory_proposal' AND status = 'pending'`, [c.workspaceId, c.userId]);
        proposals = p.affectedRows ?? 0;
    } else if (input.mode === "entity") {
        if (!isAdmin(c)) throw forbidden("Only an owner or admin can erase what is stored about a record");
        if (!input.entity || !isEntityType(input.entity.type)) throw bad("Pick the record");
        const del = await db.execute(`DELETE FROM agent_memories WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`, [c.workspaceId, input.entity.type, input.entity.id]);
        removed = del.affectedRows ?? 0;
        const p = await db.execute(`DELETE FROM agent_actions WHERE workspace_id = ? AND kind = 'memory_proposal' AND status = 'pending' AND args_json LIKE ?`, [c.workspaceId, `%${likeEscape(input.entity.id)}%`]);
        proposals = p.affectedRows ?? 0;
    } else {
        if (!isAdmin(c)) throw forbidden("Only an owner or admin can erase the workspace's memories");
        if (input.confirm !== ERASE_PHRASE) throw bad(`Type ${ERASE_PHRASE} to confirm`, "confirmation_required");
        const del = await db.execute(`DELETE FROM agent_memories WHERE workspace_id = ?`, [c.workspaceId]);
        removed = del.affectedRows ?? 0;
        const p = await db.execute(`DELETE FROM agent_actions WHERE workspace_id = ? AND kind = 'memory_proposal' AND status = 'pending'`, [c.workspaceId]);
        proposals = p.affectedRows ?? 0;
    }
    // a ledger row without content: who erased what scope, and how many rows went
    await db.execute(
        `INSERT INTO agent_actions (id, workspace_id, user_id, tool, kind, status, risk_tier, summary, destructive, entity_type, entity_id, result_json, decided_at)
         VALUES (?, ?, ?, 'memory_erase', 'memory_admin', 'done', 'T2', ?, 1, ?, ?, ?, NOW(3))`,
        [randomUUID(), c.workspaceId, c.userId, `Erased memories (${input.mode}): ${removed} removed`, input.entity?.type ?? null, input.entity?.id ?? null, JSON.stringify({ mode: input.mode, removed, proposals_removed: proposals })],
    );
    return { removed, proposals_removed: proposals };
}
