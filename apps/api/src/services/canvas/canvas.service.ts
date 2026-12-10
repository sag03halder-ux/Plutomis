/**
 * Canvas boards (migration 41): create, read, save, rename, duplicate, archive, delete.
 *
 * Rules this file keeps:
 *  - every statement filters by the workspace of the verified request; a canvas id that is missing, deleted, in another
 *    workspace or private to someone else is the same CanvasError("not_found", 404);
 *  - a save quotes the board `version` it was made from. The first statement of the save claims version -> version + 1
 *    in a transaction, so two overlapping saves cannot both win: the loser gets 409 "stale" and reloads. A drag of many
 *    nodes is ONE request;
 *  - a record node stores only (record_type, record_id); its label, status and link are looked up on read
 *    (lib/canvas-cards.ts), so a client can never put its own label on a card;
 *  - links from the board to records (record nodes and `[Label](gp:type/id)` in note text) go through
 *    replaceMentions, so the record's backlinks show the canvas; user mentions go through notify (never the actor).
 */
import { randomUUID } from "node:crypto";
import { execute, getPool, query } from "@plutomis/db";
import { parseRefs, type EntityType } from "@plutomis/shared-constants";
import "../../lib/canvas-entities.js";
import { assertEntitiesInWorkspace, EntityRefError, hasEntityResolver, type EntityRef } from "../../lib/entity-resolvers.js";
import { hasCanvasCardResolver, resolveCards, type RecordRef } from "../../lib/canvas-cards.js";
import { CANVAS_LIMITS, type NodeKind } from "../../lib/canvas-schema.js";
import { replaceMentions } from "../entity-links.service.js";
import { recordActivity } from "../activity.service.js";
import { notify } from "../notify.service.js";

export class CanvasError extends Error {
    code: string;
    status: number;
    extra: Record<string, unknown>;
    constructor(code: string, message: string, status = 400, extra: Record<string, unknown> = {}) {
        super(message);
        this.name = "CanvasError";
        this.code = code;
        this.status = status;
        this.extra = extra;
    }
}

export type CanvasCtx = {
    workspaceId: string;
    userId: string;
    role?: string | null;
    log?: { warn?: (...a: any[]) => void; error?: (...a: any[]) => void } | null;
};

type Tx = { query: (sql: string, params?: any[]) => Promise<any[]>; execute: (sql: string, params?: any[]) => Promise<any> };

const notFound = () => new CanvasError("not_found", "Canvas not found", 404);
const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);
const marks = (ids: unknown[]) => ids.map(() => "?").join(",");
const parseJson = (v: unknown) => {
    if (!v) return null;
    if (typeof v === "object") return v;
    try {
        return JSON.parse(String(v));
    } catch {
        return null;
    }
};

export const canEdit = (role?: string | null) => role !== "viewer";
const isAdmin = (role?: string | null) => role === "owner" || role === "admin";

/** Runs fn on one connection inside a transaction. */
export async function inTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const conn = await getPool().getConnection();
    try {
        await conn.beginTransaction();
        const tx: Tx = {
            query: async (sql, params) => (await conn.query(sql, params))[0] as any[],
            execute: async (sql, params) => (await conn.execute(sql, params))[0],
        };
        const result = await fn(tx);
        await conn.commit();
        return result;
    } catch (err) {
        try {
            await conn.rollback();
        } catch {
            /* connection already gone */
        }
        throw err;
    } finally {
        conn.release();
    }
}

function requireEdit(ctx: CanvasCtx) {
    if (!canEdit(ctx.role)) throw new CanvasError("forbidden", "Viewers cannot change a canvas", 403);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export type CanvasRow = {
    id: string;
    workspace_id: string;
    title: string;
    description: string | null;
    created_by: string;
    visibility: "workspace" | "private";
    version: number;
    archived_at: unknown;
    created_at: unknown;
    updated_at: unknown;
};

/** The board if the viewer may open it, else null. Private boards open only for their creator. */
export async function findCanvas(ctx: CanvasCtx, canvasId: string, q: Tx["query"] = query as any): Promise<CanvasRow | null> {
    if (!canvasId || canvasId.length > 64) return null;
    const rows = await q(
        `SELECT id, workspace_id, title, description, created_by, visibility, version, archived_at, created_at, updated_at
       FROM canvases WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL AND (visibility = 'workspace' OR created_by = ?) LIMIT 1`,
        [canvasId, ctx.workspaceId, ctx.userId],
    );
    return (rows[0] as CanvasRow) ?? null;
}

async function mustFind(ctx: CanvasCtx, canvasId: string) {
    const canvas = await findCanvas(ctx, canvasId);
    if (!canvas) throw notFound();
    return canvas;
}

export const formatCanvas = (c: CanvasRow) => ({
    id: c.id,
    title: c.title,
    description: c.description ?? null,
    created_by: c.created_by,
    visibility: c.visibility,
    version: Number(c.version),
    archived_at: iso(c.archived_at),
    created_at: iso(c.created_at),
    updated_at: iso(c.updated_at),
});

export const formatNode = (r: any) => ({
    id: r.id,
    kind: r.kind as NodeKind,
    x: Number(r.x),
    y: Number(r.y),
    width: Number(r.width),
    height: Number(r.height),
    z: Number(r.z),
    parent_id: r.parent_id ?? null,
    style: parseJson(r.style_json) as Record<string, unknown> | null,
    text_md: r.text_md ?? null,
    record_type: r.record_type ?? null,
    record_id: r.record_id ?? null,
});

export const formatEdge = (r: any) => ({
    id: r.id,
    source_node: r.source_node,
    target_node: r.target_node,
    source_handle: r.source_handle ?? null,
    target_handle: r.target_handle ?? null,
    label: r.label ?? null,
    style: parseJson(r.style_json) as Record<string, unknown> | null,
});

/** Records a board points at: its record nodes plus the supported `gp:` references inside note text. */
export function refsOfNodes(nodes: { kind: string; text_md?: string | null; record_type?: string | null; record_id?: string | null }[]): RecordRef[] {
    const seen = new Map<string, RecordRef>();
    for (const n of nodes) {
        if (n.kind === "record" && n.record_type && n.record_id) seen.set(`${n.record_type}/${n.record_id}`, { type: n.record_type, id: n.record_id });
        else if (n.text_md) {
            for (const ref of parseRefs(n.text_md)) {
                if (!hasEntityResolver(ref.type as EntityType)) continue;
                seen.set(`${ref.type}/${ref.id}`, { type: ref.type, id: ref.id });
            }
        }
    }
    return [...seen.values()];
}

const nodeColumns = `id, kind, x, y, width, height, z, parent_id, style_json, text_md, record_type, record_id`;

export async function listCanvases(ctx: CanvasCtx, opts: { archived?: boolean; limit?: number } = {}) {
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 200);
    const rows = (await query(
        `SELECT c.id, c.workspace_id, c.title, c.description, c.created_by, c.visibility, c.version, c.archived_at, c.created_at, c.updated_at,
            (SELECT COUNT(*) FROM canvas_nodes n WHERE n.canvas_id = c.id AND n.workspace_id = c.workspace_id) AS node_count,
            (SELECT COUNT(*) FROM canvas_nodes n WHERE n.canvas_id = c.id AND n.workspace_id = c.workspace_id AND n.kind = 'record') AS record_count
       FROM canvases c
      WHERE c.workspace_id = ? AND c.deleted_at IS NULL AND (c.visibility = 'workspace' OR c.created_by = ?)
        AND c.archived_at IS ${opts.archived ? "NOT NULL" : "NULL"}
      ORDER BY c.updated_at DESC, c.id LIMIT ?`,
        [ctx.workspaceId, ctx.userId, limit],
    )) as any[];
    const previews = new Map<string, any[]>();
    if (rows.length > 0) {
        const shapes = (await query(
            `SELECT canvas_id, kind, x, y, width, height, style_json, parent_id FROM (
           SELECT canvas_id, kind, x, y, width, height, style_json, parent_id,
                  ROW_NUMBER() OVER (PARTITION BY canvas_id ORDER BY z, id) AS rn
             FROM canvas_nodes WHERE workspace_id = ? AND canvas_id IN (${marks(rows)}) AND parent_id IS NULL
         ) t WHERE rn <= 40`,
            [ctx.workspaceId, ...rows.map((r) => r.id)],
        )) as any[];
        for (const s of shapes) {
            if (!previews.has(s.canvas_id)) previews.set(s.canvas_id, []);
            previews.get(s.canvas_id)!.push({ kind: s.kind, x: Number(s.x), y: Number(s.y), width: Number(s.width), height: Number(s.height), color: (parseJson(s.style_json) as any)?.color ?? null });
        }
    }
    return rows.map((r) => ({ ...formatCanvas(r), node_count: Number(r.node_count), record_count: Number(r.record_count), preview: previews.get(r.id) ?? [] }));
}

export async function createCanvas(ctx: CanvasCtx, input: { title: string; description?: string | null; visibility: "workspace" | "private" }) {
    requireEdit(ctx);
    const id = randomUUID();
    await execute(
        `INSERT INTO canvases (id, workspace_id, title, description, created_by, visibility) VALUES (?, ?, ?, ?, ?, ?)`,
        [id, ctx.workspaceId, input.title, input.description ?? null, ctx.userId, input.visibility],
    );
    await safeActivity(ctx, { entity: { type: "canvas", id }, action: "created", payload: { title: input.title }, source_ref: `created:${id}` });
    return formatCanvas((await mustFind(ctx, id))!);
}

export async function getCanvas(ctx: CanvasCtx, canvasId: string) {
    const canvas = await mustFind(ctx, canvasId);
    const nodeRows = (await query(`SELECT ${nodeColumns} FROM canvas_nodes WHERE canvas_id = ? AND workspace_id = ? ORDER BY z, id`, [canvas.id, ctx.workspaceId])) as any[];
    const edgeRows = (await query(
        `SELECT id, source_node, target_node, source_handle, target_handle, label, style_json FROM canvas_edges WHERE canvas_id = ? AND workspace_id = ? ORDER BY id`,
        [canvas.id, ctx.workspaceId],
    )) as any[];
    const nodes = nodeRows.map(formatNode);
    const cards = await resolveCards(ctx, refsOfNodes(nodes), ctx.log ?? undefined);
    const proposals = await pendingProposals(ctx, canvas);
    return { canvas: formatCanvas(canvas), nodes, edges: edgeRows.map(formatEdge), cards, proposals };
}

async function pendingProposals(ctx: CanvasCtx, canvas: CanvasRow) {
    const rows = (await query(
        `SELECT id, base_version, operations_json, reason, created_at FROM canvas_proposals
       WHERE workspace_id = ? AND canvas_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 20`,
        [ctx.workspaceId, canvas.id],
    )) as any[];
    return rows.map((r) => ({
        id: r.id,
        base_version: Number(r.base_version),
        stale: Number(r.base_version) !== Number(canvas.version),
        operations: (parseJson(r.operations_json) as unknown[]) ?? [],
        reason: r.reason ?? null,
        created_at: iso(r.created_at),
    }));
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

export type NodeInput = {
    id: string;
    kind: NodeKind;
    x: number;
    y: number;
    width: number;
    height: number;
    z: number;
    parent_id?: string | null;
    style?: Record<string, unknown> | null;
    text_md?: string | null;
    record_type?: string | null;
    record_id?: string | null;
};
export type EdgeInput = {
    id: string;
    source_node: string;
    target_node: string;
    source_handle?: string | null;
    target_handle?: string | null;
    label?: string | null;
    style?: Record<string, unknown> | null;
};
export type SaveInput = {
    base_version: number;
    nodes: { upsert: NodeInput[]; delete: string[] };
    edges: { upsert: EdgeInput[]; delete: string[] };
};

/** Refs that must exist in the workspace before anything is written. Foreign and missing look the same (404). */
async function verifyRefs(ctx: CanvasCtx, nodes: NodeInput[]) {
    const wanted: EntityRef[] = [];
    for (const n of nodes) {
        if (n.kind === "record") {
            if (!hasCanvasCardResolver(n.record_type!)) throw new CanvasError("unsupported_record", `A ${n.record_type} cannot be placed on a canvas`, 400);
            wanted.push({ type: n.record_type as EntityType, id: n.record_id! });
        }
    }
    for (const ref of refsOfNodes(nodes.filter((n) => n.kind !== "record"))) wanted.push({ type: ref.type as EntityType, id: ref.id });
    if (wanted.length === 0) return;
    try {
        await assertEntitiesInWorkspace(ctx.workspaceId, wanted);
    } catch (err) {
        if (err instanceof EntityRefError) {
            if (err.code === "foreign_entity") throw new CanvasError("not_found", "A record on this canvas was not found", 404);
            throw new CanvasError(err.code === "unsupported_entity_type" ? "unsupported_record" : "invalid_request", err.message, 400);
        }
        throw err;
    }
}

export async function saveCanvasBatch(ctx: CanvasCtx, canvasId: string, input: SaveInput, opts: { agent?: { proposalId: string } } = {}) {
    requireEdit(ctx);
    const canvas = await mustFind(ctx, canvasId);
    if (canvas.archived_at) throw new CanvasError("archived", "This canvas is archived. Restore it to edit.", 409);
    if (Number(canvas.version) !== input.base_version) {
        throw new CanvasError("stale", "This canvas changed since you opened it", 409, { current_version: Number(canvas.version) });
    }
    await verifyRefs(ctx, input.nodes.upsert);

    const nodeDeletes = [...new Set(input.nodes.delete)];
    const edgeDeletes = [...new Set(input.edges.delete)];
    const newVersion = await inTransaction(async (tx) => {
        // The claim: only the save that quotes the current version moves it forward.
        const claim = await tx.execute(
            `UPDATE canvases SET version = version + 1, updated_at = NOW(3)
          WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND version = ?`,
            [canvas.id, ctx.workspaceId, input.base_version],
        );
        if ((claim as any).affectedRows !== 1) {
            const cur = (await tx.query(`SELECT version FROM canvases WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL LIMIT 1`, [canvas.id, ctx.workspaceId]))[0];
            if (!cur) throw notFound();
            throw new CanvasError("stale", "This canvas changed since you opened it", 409, { current_version: Number(cur.version) });
        }

        const existingNodes = (await tx.query(`SELECT id, kind FROM canvas_nodes WHERE canvas_id = ? AND workspace_id = ?`, [canvas.id, ctx.workspaceId])) as { id: string; kind: string }[];
        const existingEdges = (await tx.query(`SELECT id FROM canvas_edges WHERE canvas_id = ? AND workspace_id = ?`, [canvas.id, ctx.workspaceId])) as { id: string }[];
        const kinds = new Map(existingNodes.map((n) => [n.id, n.kind]));
        for (const id of nodeDeletes) kinds.delete(id);
        for (const n of input.nodes.upsert) kinds.set(n.id, n.kind);
        if (kinds.size > CANVAS_LIMITS.maxNodes) throw new CanvasError("limit", `A canvas holds at most ${CANVAS_LIMITS.maxNodes} items`, 400);
        for (const n of input.nodes.upsert) {
            if (n.parent_id && kinds.get(n.parent_id) !== "frame") throw new CanvasError("invalid_request", `Node ${n.id}: its parent must be a frame on this canvas`, 400);
        }
        const edgeIds = new Set(existingEdges.map((e) => e.id));
        for (const id of edgeDeletes) edgeIds.delete(id);
        for (const e of input.edges.upsert) {
            if (!kinds.has(e.source_node) || !kinds.has(e.target_node)) throw new CanvasError("invalid_request", `Connector ${e.id}: both ends must be nodes on this canvas`, 400);
            edgeIds.add(e.id);
        }
        if (edgeIds.size > CANVAS_LIMITS.maxEdges) throw new CanvasError("limit", `A canvas holds at most ${CANVAS_LIMITS.maxEdges} connectors`, 400);

        if (nodeDeletes.length > 0) {
            // Children of a deleted frame stay where they are on the board: make their position absolute, then free them.
            await tx.execute(
                `UPDATE canvas_nodes c JOIN canvas_nodes p ON p.canvas_id = c.canvas_id AND p.id = c.parent_id
              SET c.x = c.x + p.x, c.y = c.y + p.y, c.parent_id = NULL
            WHERE c.canvas_id = ? AND c.workspace_id = ? AND c.parent_id IN (${marks(nodeDeletes)})`,
                [canvas.id, ctx.workspaceId, ...nodeDeletes],
            );
            await tx.execute(
                `DELETE FROM canvas_edges WHERE canvas_id = ? AND workspace_id = ? AND (source_node IN (${marks(nodeDeletes)}) OR target_node IN (${marks(nodeDeletes)}))`,
                [canvas.id, ctx.workspaceId, ...nodeDeletes, ...nodeDeletes],
            );
            await tx.execute(`DELETE FROM canvas_nodes WHERE canvas_id = ? AND workspace_id = ? AND id IN (${marks(nodeDeletes)})`, [canvas.id, ctx.workspaceId, ...nodeDeletes]);
        }
        if (edgeDeletes.length > 0) {
            await tx.execute(`DELETE FROM canvas_edges WHERE canvas_id = ? AND workspace_id = ? AND id IN (${marks(edgeDeletes)})`, [canvas.id, ctx.workspaceId, ...edgeDeletes]);
        }
        if (input.nodes.upsert.length > 0) {
            const params: any[] = [];
            for (const n of input.nodes.upsert) {
                params.push(
                    n.id, canvas.id, ctx.workspaceId, n.kind, n.x, n.y, n.width, n.height, n.z, n.parent_id ?? null,
                    n.style && Object.keys(n.style).length > 0 ? JSON.stringify(n.style) : null,
                    n.kind === "record" ? null : n.text_md ?? null,
                    n.kind === "record" ? n.record_type! : null,
                    n.kind === "record" ? n.record_id! : null,
                );
            }
            await tx.query(
                `INSERT INTO canvas_nodes (id, canvas_id, workspace_id, kind, x, y, width, height, z, parent_id, style_json, text_md, record_type, record_id)
           VALUES ${input.nodes.upsert.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",")}
           ON DUPLICATE KEY UPDATE kind = VALUES(kind), x = VALUES(x), y = VALUES(y), width = VALUES(width), height = VALUES(height), z = VALUES(z),
             parent_id = VALUES(parent_id), style_json = VALUES(style_json), text_md = VALUES(text_md),
             record_type = VALUES(record_type), record_id = VALUES(record_id), updated_at = NOW(3)`,
                params,
            );
        }
        if (input.edges.upsert.length > 0) {
            const params: any[] = [];
            for (const e of input.edges.upsert) {
                params.push(e.id, canvas.id, ctx.workspaceId, e.source_node, e.target_node, e.source_handle ?? null, e.target_handle ?? null, e.label ?? null,
                    e.style && Object.keys(e.style).length > 0 ? JSON.stringify(e.style) : null);
            }
            await tx.query(
                `INSERT INTO canvas_edges (id, canvas_id, workspace_id, source_node, target_node, source_handle, target_handle, label, style_json)
           VALUES ${input.edges.upsert.map(() => "(?,?,?,?,?,?,?,?,?)").join(",")}
           ON DUPLICATE KEY UPDATE source_node = VALUES(source_node), target_node = VALUES(target_node), source_handle = VALUES(source_handle),
             target_handle = VALUES(target_handle), label = VALUES(label), style_json = VALUES(style_json), updated_at = NOW(3)`,
                params,
            );
        }
        // A node whose kind changed away from "frame" must not keep children.
        const orphaned = await tx.query(
            `SELECT c.id FROM canvas_nodes c JOIN canvas_nodes p ON p.canvas_id = c.canvas_id AND p.id = c.parent_id
          WHERE c.canvas_id = ? AND c.workspace_id = ? AND p.kind <> 'frame' LIMIT 1`,
            [canvas.id, ctx.workspaceId],
        );
        if (orphaned.length > 0) throw new CanvasError("invalid_request", "A frame that still holds items cannot be turned into another kind of item", 400);
        return input.base_version + 1;
    });

    if (input.nodes.upsert.length + nodeDeletes.length > 0) await syncCanvasMentions(ctx, canvas, { notifyNewUsers: true });
    const addedRecords = input.nodes.upsert.filter((n) => n.kind === "record").map((n) => ({ type: n.record_type as EntityType, id: n.record_id! }));
    await recordSaveActivity(ctx, canvas.id, input, addedRecords, opts.agent);

    const cards = await resolveCards(ctx, refsOfNodes(input.nodes.upsert), ctx.log ?? undefined);
    return { version: newVersion, saved_at: new Date().toISOString(), cards };
}

async function recordSaveActivity(ctx: CanvasCtx, canvasId: string, input: SaveInput, records: EntityRef[], agent?: { proposalId: string }) {
    if (agent) {
        await safeActivity(ctx, {
            entity: { type: "canvas", id: canvasId },
            also: records.slice(0, 20),
            action: "agent_applied",
            payload: { proposal_id: agent.proposalId, nodes: input.nodes.upsert.length, connectors: input.edges.upsert.length },
            source_ref: `applied:${agent.proposalId}`,
        });
        return;
    }
    // One "updated" event per person per ten minutes, so autosave does not flood the timeline.
    const bucket = Math.floor(Date.now() / 600_000);
    await safeActivity(ctx, {
        entity: { type: "canvas", id: canvasId },
        also: records.slice(0, 20),
        action: "updated",
        payload: { nodes_saved: input.nodes.upsert.length, nodes_removed: input.nodes.delete.length, connectors_saved: input.edges.upsert.length },
        source_ref: `save:${canvasId}:${ctx.userId}:${bucket}`,
    });
}

async function safeActivity(
    ctx: CanvasCtx,
    e: { entity: EntityRef; also?: EntityRef[]; action: string; payload?: Record<string, unknown>; source_ref: string; actor?: "user" | "agent" },
) {
    try {
        await recordActivity(null, {
            workspace_id: ctx.workspaceId,
            actor_type: e.actor ?? "user",
            actor_id: e.actor === "agent" ? "canvas-agent" : ctx.userId,
            on_behalf_of_user_id: e.actor === "agent" ? ctx.userId : null,
            entity: e.entity,
            also: e.also,
            action: e.action,
            payload: e.payload ?? null,
            source: "canvas_service",
            source_ref: e.source_ref,
        });
    } catch (err) {
        ctx.log?.warn?.({ err: String(err) }, "[canvas] activity not recorded");
    }
}
export { safeActivity as recordCanvasActivity };

/**
 * Makes the board's mention links equal to what it points at now. A record that vanished since it was placed is
 * skipped (its card shows "Unavailable") instead of failing the whole sync.
 */
export async function syncCanvasMentions(ctx: CanvasCtx, canvas: Pick<CanvasRow, "id" | "title">, opts: { notifyNewUsers?: boolean } = {}) {
    try {
        const rows = (await query(`SELECT kind, text_md, record_type, record_id FROM canvas_nodes WHERE canvas_id = ? AND workspace_id = ?`, [canvas.id, ctx.workspaceId])) as any[];
        let refs: EntityRef[] = refsOfNodes(rows).map((r) => ({ type: r.type as EntityType, id: r.id }));
        const before = opts.notifyNewUsers
            ? ((await query(`SELECT to_id FROM entity_links WHERE workspace_id = ? AND from_type = 'canvas' AND from_id = ? AND kind = 'mention' AND to_type = 'user'`, [ctx.workspaceId, canvas.id])) as { to_id: string }[]).map((r) => r.to_id)
            : [];
        const from: EntityRef = { type: "canvas", id: canvas.id };
        const actor = { type: "user" as const, id: ctx.userId };
        try {
            await replaceMentions(null, { workspace_id: ctx.workspaceId, from, refs, actor });
        } catch (err) {
            if (!(err instanceof EntityRefError)) throw err;
            const ok: EntityRef[] = [];
            for (const ref of refs) {
                try {
                    await assertEntitiesInWorkspace(ctx.workspaceId, [ref]);
                    ok.push(ref);
                } catch {
                    /* gone: leave it out */
                }
            }
            refs = ok;
            await replaceMentions(null, { workspace_id: ctx.workspaceId, from, refs, actor });
        }
        if (opts.notifyNewUsers) {
            const known = new Set(before);
            const fresh = refs.filter((r) => r.type === "user" && r.id !== ctx.userId && !known.has(r.id)).slice(0, 20);
            for (const ref of fresh) {
                await notify(null, {
                    workspace_id: ctx.workspaceId,
                    user_id: ref.id,
                    type: "mention",
                    title: "You were mentioned on a canvas",
                    body: canvas.title,
                    entity_type: "canvas",
                    entity_id: canvas.id,
                    action_url: `/canvas/${canvas.id}`,
                }, ctx.log ?? undefined);
            }
        }
    } catch (err) {
        ctx.log?.warn?.({ err: String(err), canvas: canvas.id }, "[canvas] could not sync links");
    }
}

// ---------------------------------------------------------------------------
// Rename, duplicate, archive, delete
// ---------------------------------------------------------------------------

function requireManage(ctx: CanvasCtx, canvas: CanvasRow) {
    requireEdit(ctx);
    if (canvas.created_by !== ctx.userId && !isAdmin(ctx.role)) throw new CanvasError("forbidden", "Only the person who made this canvas, or a workspace admin, can do that", 403);
}

export async function updateCanvas(ctx: CanvasCtx, canvasId: string, patch: { title?: string; description?: string | null; visibility?: "workspace" | "private" }) {
    const canvas = await mustFind(ctx, canvasId);
    requireEdit(ctx);
    if (patch.visibility !== undefined && patch.visibility !== canvas.visibility) requireManage(ctx, canvas);
    const sets: string[] = [];
    const params: any[] = [];
    if (patch.title !== undefined) { sets.push("title = ?"); params.push(patch.title); }
    if (patch.description !== undefined) { sets.push("description = ?"); params.push(patch.description); }
    if (patch.visibility !== undefined) { sets.push("visibility = ?"); params.push(patch.visibility); }
    await execute(`UPDATE canvases SET ${sets.join(", ")}, updated_at = NOW(3) WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, [...params, canvas.id, ctx.workspaceId]);
    await safeActivity(ctx, { entity: { type: "canvas", id: canvas.id }, action: "updated", payload: { fields: Object.keys(patch) }, source_ref: `edit:${canvas.id}:${randomUUID()}` });
    return formatCanvas((await mustFind(ctx, canvasId))!);
}

export async function duplicateCanvas(ctx: CanvasCtx, canvasId: string) {
    requireEdit(ctx);
    const source = await mustFind(ctx, canvasId);
    const id = randomUUID();
    const title = `Copy of ${source.title}`.slice(0, CANVAS_LIMITS.maxTitleChars);
    await inTransaction(async (tx) => {
        await tx.execute(
            `INSERT INTO canvases (id, workspace_id, title, description, created_by, visibility) VALUES (?, ?, ?, ?, ?, ?)`,
            [id, ctx.workspaceId, title, source.description, ctx.userId, source.visibility],
        );
        await tx.execute(
            `INSERT INTO canvas_nodes (id, canvas_id, workspace_id, kind, x, y, width, height, z, parent_id, style_json, text_md, record_type, record_id)
         SELECT id, ?, workspace_id, kind, x, y, width, height, z, parent_id, style_json, text_md, record_type, record_id
           FROM canvas_nodes WHERE canvas_id = ? AND workspace_id = ?`,
            [id, source.id, ctx.workspaceId],
        );
        await tx.execute(
            `INSERT INTO canvas_edges (id, canvas_id, workspace_id, source_node, target_node, source_handle, target_handle, label, style_json)
         SELECT id, ?, workspace_id, source_node, target_node, source_handle, target_handle, label, style_json
           FROM canvas_edges WHERE canvas_id = ? AND workspace_id = ?`,
            [id, source.id, ctx.workspaceId],
        );
    });
    await syncCanvasMentions(ctx, { id, title });
    await safeActivity(ctx, { entity: { type: "canvas", id }, action: "created", payload: { title, duplicated_from: source.id }, source_ref: `created:${id}` });
    return formatCanvas((await mustFind(ctx, id))!);
}

export async function setCanvasArchived(ctx: CanvasCtx, canvasId: string, archived: boolean) {
    const canvas = await mustFind(ctx, canvasId);
    requireManage(ctx, canvas);
    await execute(`UPDATE canvases SET archived_at = ${archived ? "NOW(3)" : "NULL"} WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, [canvas.id, ctx.workspaceId]);
    await safeActivity(ctx, { entity: { type: "canvas", id: canvas.id }, action: "updated", payload: { archived }, source_ref: `archive:${canvas.id}:${randomUUID()}` });
    return formatCanvas((await mustFind(ctx, canvasId))!);
}

export async function deleteCanvas(ctx: CanvasCtx, canvasId: string) {
    const canvas = await mustFind(ctx, canvasId);
    requireManage(ctx, canvas);
    // Links first: once the board is deleted the entity resolver no longer knows it. Backlinks on records disappear with it.
    try {
        await replaceMentions(null, { workspace_id: ctx.workspaceId, from: { type: "canvas", id: canvas.id }, refs: [], actor: { type: "user", id: ctx.userId } });
    } catch (err) {
        ctx.log?.warn?.({ err: String(err) }, "[canvas] could not clear links on delete");
    }
    await execute(`UPDATE canvases SET deleted_at = NOW(3) WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, [canvas.id, ctx.workspaceId]);
    await execute(
        `UPDATE canvas_proposals SET status = 'rejected', resolved_by = ?, resolved_at = NOW(3) WHERE workspace_id = ? AND canvas_id = ? AND status = 'pending'`,
        [ctx.userId, ctx.workspaceId, canvas.id],
    );
    return { deleted: true };
}

