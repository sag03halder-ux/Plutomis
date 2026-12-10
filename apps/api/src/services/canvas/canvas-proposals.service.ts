/**
 * What the agent may do to a canvas: read it (T0), and PROPOSE changes (T2). A proposal is stored in
 * canvas_proposals and changes nothing. A person accepts it from the canvas; accepting applies it through the same
 * save path as a manual edit, quoting the board version the agent read. If the board changed since, the proposal is
 * marked stale and nothing is applied.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import type { EntityType } from "@plutomis/shared-constants";
import { assertEntitiesInWorkspace, EntityRefError } from "../../lib/entity-resolvers.js";
import { hasCanvasCardResolver, resolveCards } from "../../lib/canvas-cards.js";
import { CANVAS_LIMITS, NODE_INPUT, PROPOSAL_OPS, type ProposalOp } from "../../lib/canvas-schema.js";
import { CanvasError, canEdit, findCanvas, formatEdge, formatNode, recordCanvasActivity, refsOfNodes, saveCanvasBatch, type CanvasCtx, type EdgeInput, type NodeInput } from "./canvas.service.js";

const MAX_PENDING = 20;
const clip = (s: unknown, n: number) => {
    const t = String(s ?? "").replace(/\s+/g, " ").trim();
    return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t;
};
const parseJson = (v: unknown) => {
    try {
        return typeof v === "string" ? JSON.parse(v) : v;
    } catch {
        return null;
    }
};

async function mustFind(ctx: CanvasCtx, canvasId: string) {
    const canvas = await findCanvas(ctx, canvasId);
    if (!canvas) throw new CanvasError("not_found", "Canvas not found", 404);
    return canvas;
}

// ---------------------------------------------------------------------------
// Read (T0)
// ---------------------------------------------------------------------------

/** A structured summary for the model: absolute positions, text, resolved record cards. At most 300 nodes. */
export async function readCanvasSummary(ctx: CanvasCtx, canvasId: string) {
    const canvas = await mustFind(ctx, canvasId);
    const nodeRows = (await query(
        `SELECT id, kind, x, y, width, height, z, parent_id, style_json, text_md, record_type, record_id FROM canvas_nodes WHERE canvas_id = ? AND workspace_id = ? ORDER BY z, id`,
        [canvas.id, ctx.workspaceId],
    )) as any[];
    const edgeRows = (await query(`SELECT id, source_node, target_node, source_handle, target_handle, label, style_json FROM canvas_edges WHERE canvas_id = ? AND workspace_id = ? ORDER BY id`, [canvas.id, ctx.workspaceId])) as any[];
    const nodes = nodeRows.map(formatNode);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const shown = nodes.slice(0, CANVAS_LIMITS.agentOverview);
    const shownIds = new Set(shown.map((n) => n.id));
    const cards = await resolveCards(ctx, refsOfNodes(shown), ctx.log ?? undefined);
    const pending = (await queryOne(`SELECT COUNT(*) AS c FROM canvas_proposals WHERE workspace_id = ? AND canvas_id = ? AND status = 'pending'`, [ctx.workspaceId, canvas.id])) as any;
    return {
        id: canvas.id,
        title: canvas.title,
        description: canvas.description ?? null,
        version: Number(canvas.version),
        archived: !!canvas.archived_at,
        node_count: nodes.length,
        truncated: nodes.length > shown.length,
        pending_proposals: Number(pending?.c ?? 0),
        nodes: shown.map((n) => {
            const parent = n.parent_id ? byId.get(n.parent_id) : null;
            const card = n.kind === "record" ? cards[`${n.record_type}/${n.record_id}`] : null;
            return {
                id: n.id,
                kind: n.kind,
                x: Math.round(n.x + (parent?.x ?? 0)),
                y: Math.round(n.y + (parent?.y ?? 0)),
                width: Math.round(n.width),
                height: Math.round(n.height),
                frame: n.parent_id,
                text: n.text_md ? clip(n.text_md, 300) : undefined,
                color: (n.style as any)?.color,
                shape: (n.style as any)?.shape,
                record: card ? { type: card.type, id: card.id, label: card.label, status: card.status, summary: card.summary, available: card.available } : undefined,
            };
        }),
        edges: edgeRows.map(formatEdge).filter((e) => shownIds.has(e.source_node) && shownIds.has(e.target_node)).map((e) => ({ id: e.id, from: e.source_node, to: e.target_node, label: e.label ?? undefined })),
    };
}

// ---------------------------------------------------------------------------
// Propose (T2): stored, never applied
// ---------------------------------------------------------------------------

export async function createCanvasProposal(ctx: CanvasCtx, canvasId: string, input: { operations: unknown; reason?: string | null; base_version?: number | null }) {
    const canvas = await mustFind(ctx, canvasId);
    if (canvas.archived_at) throw new CanvasError("archived", "This canvas is archived", 409);
    if (input.base_version != null && Number(input.base_version) !== Number(canvas.version)) {
        throw new CanvasError("stale", `The canvas is now at version ${canvas.version}. Read it again before proposing.`, 409, { current_version: Number(canvas.version) });
    }
    const parsed = PROPOSAL_OPS.safeParse(input.operations);
    if (!parsed.success) {
        const i = parsed.error.issues[0];
        throw new CanvasError("invalid_request", `operations${i.path.length ? "." + i.path.join(".") : ""}: ${i.message}`, 400);
    }
    const ops = parsed.data;

    const nodeRows = (await query(`SELECT id, kind FROM canvas_nodes WHERE canvas_id = ? AND workspace_id = ?`, [canvas.id, ctx.workspaceId])) as { id: string; kind: string }[];
    const existing = new Set(nodeRows.map((n) => n.id));
    const temps = new Set(ops.filter((o) => o.op === "add_node").map((o: any) => o.temp_id));
    for (const t of temps) if (existing.has(t as string)) throw new CanvasError("invalid_request", `temp_id ${t} is already a node id`, 400);
    if (existing.size + temps.size > CANVAS_LIMITS.maxNodes) throw new CanvasError("limit", `A canvas holds at most ${CANVAS_LIMITS.maxNodes} items`, 400);
    const known = (id: string, allowTemp: boolean) => existing.has(id) || (allowTemp && temps.has(id));
    for (const o of ops) {
        if ((o.op === "move_node" || o.op === "update_node") && !existing.has(o.node_id)) throw new CanvasError("invalid_request", `Node ${o.node_id} is not on this canvas`, 400);
        if (o.op === "connect") {
            if (!known(o.source, true) || !known(o.target, true)) throw new CanvasError("invalid_request", `connect: ${o.source} and ${o.target} must be nodes on this canvas or added by this proposal`, 400);
            if (o.source === o.target) throw new CanvasError("invalid_request", "connect: a connector needs two different nodes", 400);
        }
    }
    // Records the proposal would place must exist here, exactly as for a manual save.
    const records = ops.filter((o): o is Extract<ProposalOp, { op: "add_node" }> => o.op === "add_node" && o.kind === "record");
    for (const r of records) if (!hasCanvasCardResolver(r.record_type!)) throw new CanvasError("unsupported_record", `A ${r.record_type} cannot be placed on a canvas`, 400);
    if (records.length > 0) {
        try {
            await assertEntitiesInWorkspace(ctx.workspaceId, records.map((r) => ({ type: r.record_type as EntityType, id: r.record_id! })));
        } catch (err) {
            if (err instanceof EntityRefError) {
                if (err.code === "foreign_entity") throw new CanvasError("not_found", "A record in this proposal was not found", 404);
                throw new CanvasError("invalid_request", err.message, 400);
            }
            throw err;
        }
    }
    const pending = (await queryOne(`SELECT COUNT(*) AS c FROM canvas_proposals WHERE workspace_id = ? AND canvas_id = ? AND status = 'pending'`, [ctx.workspaceId, canvas.id])) as any;
    if (Number(pending?.c ?? 0) >= MAX_PENDING) throw new CanvasError("limit", "There are already many proposals waiting on this canvas. Review them first.", 409);

    const id = randomUUID();
    await execute(
        `INSERT INTO canvas_proposals (id, workspace_id, canvas_id, user_id, base_version, operations_json, reason, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [id, ctx.workspaceId, canvas.id, ctx.userId, canvas.version, JSON.stringify(ops), input.reason ? clip(input.reason, 500) : null],
    );
    await recordCanvasActivity(ctx, { entity: { type: "canvas", id: canvas.id }, action: "agent_proposed", payload: { proposal_id: id, operations: ops.length }, source_ref: `proposed:${id}`, actor: "agent" });
    return { id, base_version: Number(canvas.version), operations: ops.length };
}

export async function listCanvasProposals(ctx: CanvasCtx, canvasId: string, status = "pending") {
    const canvas = await mustFind(ctx, canvasId);
    const rows = (await query(
        `SELECT id, base_version, operations_json, reason, status, created_at, resolved_at FROM canvas_proposals
       WHERE workspace_id = ? AND canvas_id = ? AND status = ? ORDER BY created_at DESC LIMIT 50`,
        [ctx.workspaceId, canvas.id, status],
    )) as any[];
    return rows.map((r) => ({
        id: r.id,
        base_version: Number(r.base_version),
        stale: Number(r.base_version) !== Number(canvas.version),
        operations: parseJson(r.operations_json) ?? [],
        reason: r.reason ?? null,
        status: r.status,
        created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
    }));
}

// ---------------------------------------------------------------------------
// Accept and reject
// ---------------------------------------------------------------------------

async function loadProposal(ctx: CanvasCtx, canvasId: string, proposalId: string) {
    const row = (await queryOne(`SELECT * FROM canvas_proposals WHERE id = ? AND canvas_id = ? AND workspace_id = ? LIMIT 1`, [proposalId, canvasId, ctx.workspaceId])) as any;
    if (!row) throw new CanvasError("not_found", "Proposal not found", 404);
    return row;
}

export async function rejectCanvasProposal(ctx: CanvasCtx, canvasId: string, proposalId: string) {
    if (!canEdit(ctx.role)) throw new CanvasError("forbidden", "Viewers cannot change a canvas", 403);
    const canvas = await mustFind(ctx, canvasId);
    const row = await loadProposal(ctx, canvas.id, proposalId);
    const res = await execute(
        `UPDATE canvas_proposals SET status = 'rejected', resolved_by = ?, resolved_at = NOW(3) WHERE id = ? AND workspace_id = ? AND status = 'pending'`,
        [ctx.userId, row.id, ctx.workspaceId],
    );
    if ((res as any).affectedRows !== 1) throw new CanvasError("not_pending", `This proposal was already ${row.status}.`, 409);
    return { status: "rejected" };
}

/** Turns stored operations into one save batch against the board as it is now. Exported for tests. */
export function operationsToBatch(ops: ProposalOp[], nodes: NodeInput[], maxZ: number, newId: () => string = () => "n" + randomUUID().replace(/-/g, "").slice(0, 12)) {
    const byId = new Map(nodes.map((n) => [n.id, { ...n }]));
    const temp = new Map<string, string>();
    const touched = new Set<string>();
    const edges: EdgeInput[] = [];
    let z = maxZ;
    for (const o of ops) {
        if (o.op === "add_node") {
            const id = newId();
            temp.set(o.temp_id, id);
            const size = o.kind === "frame" ? [480, 320] : o.kind === "record" ? [260, 96] : o.kind === "text" ? [240, 40] : [200, 120];
            byId.set(id, {
                id,
                kind: o.kind,
                x: o.x,
                y: o.y,
                width: o.width ?? size[0],
                height: o.height ?? size[1],
                z: ++z,
                parent_id: null,
                style: o.style ?? null,
                text_md: o.kind === "record" ? null : o.text_md ?? null,
                record_type: o.kind === "record" ? o.record_type! : null,
                record_id: o.kind === "record" ? o.record_id! : null,
            });
            touched.add(id);
        } else if (o.op === "move_node") {
            const n = byId.get(o.node_id)!;
            // The agent reads absolute positions; a framed node stores its position relative to the frame.
            const parent = n.parent_id ? byId.get(n.parent_id) : null;
            n.x = o.x - (parent?.x ?? 0);
            n.y = o.y - (parent?.y ?? 0);
            touched.add(n.id);
        } else if (o.op === "update_node") {
            const n = byId.get(o.node_id)!;
            if (o.text_md !== undefined && n.kind !== "record") n.text_md = o.text_md;
            if (o.style !== undefined) n.style = { ...(n.style ?? {}), ...o.style };
            touched.add(n.id);
        } else if (o.op === "connect") {
            edges.push({ id: "e" + newId(), source_node: temp.get(o.source) ?? o.source, target_node: temp.get(o.target) ?? o.target, label: o.label ?? null });
        }
    }
    return { nodes: [...touched].map((id) => byId.get(id)!), edges };
}

export async function acceptCanvasProposal(ctx: CanvasCtx, canvasId: string, proposalId: string) {
    if (!canEdit(ctx.role)) throw new CanvasError("forbidden", "Viewers cannot change a canvas", 403);
    const canvas = await mustFind(ctx, canvasId);
    const row = await loadProposal(ctx, canvas.id, proposalId);
    if (row.status !== "pending") throw new CanvasError("not_pending", `This proposal was already ${row.status}.`, 409);
    // Atomic claim: only one caller can move pending -> accepting.
    const claim = await execute(`UPDATE canvas_proposals SET status = 'accepting' WHERE id = ? AND workspace_id = ? AND status = 'pending'`, [row.id, ctx.workspaceId]);
    if ((claim as any).affectedRows !== 1) throw new CanvasError("not_pending", "This proposal is already being applied.", 409);
    const release = (status: string) => execute(`UPDATE canvas_proposals SET status = ?, resolved_by = ?, resolved_at = ${status === "pending" ? "NULL" : "NOW(3)"} WHERE id = ?`, [status, status === "pending" ? null : ctx.userId, row.id]);
    try {
        if (Number(canvas.version) !== Number(row.base_version)) {
            await release("stale");
            throw new CanvasError("stale", "The canvas changed after this was proposed, so nothing was applied. Ask the agent again.", 409, { current_version: Number(canvas.version) });
        }
        const ops = PROPOSAL_OPS.parse(parseJson(row.operations_json));
        const nodeRows = (await query(
            `SELECT id, kind, x, y, width, height, z, parent_id, style_json, text_md, record_type, record_id FROM canvas_nodes WHERE canvas_id = ? AND workspace_id = ?`,
            [canvas.id, ctx.workspaceId],
        )) as any[];
        const current = nodeRows.map(formatNode) as NodeInput[];
        const maxZ = current.reduce((m, n) => Math.max(m, n.z), 0);
        const batch = operationsToBatch(ops, current, maxZ);
        // Same validation as a manual save, so a stored proposal can never write something a person could not.
        const checked = batch.nodes.map((n) => NODE_INPUT.parse(n)) as NodeInput[];
        const result = await saveCanvasBatch(ctx, canvas.id, { base_version: Number(row.base_version), nodes: { upsert: checked, delete: [] }, edges: { upsert: batch.edges, delete: [] } }, { agent: { proposalId: row.id } });
        await release("accepted");
        return { status: "accepted", version: result.version };
    } catch (err) {
        if (!(err instanceof CanvasError && err.code === "stale")) {
            const stillClaimed = (await queryOne(`SELECT status FROM canvas_proposals WHERE id = ? LIMIT 1`, [row.id])) as any;
            if (stillClaimed?.status === "accepting") await release("pending"); // a failure must not burn the proposal
        } else {
            const cur = (await queryOne(`SELECT status FROM canvas_proposals WHERE id = ? LIMIT 1`, [row.id])) as any;
            if (cur?.status === "accepting") await release("stale");
        }
        throw err;
    }
}
