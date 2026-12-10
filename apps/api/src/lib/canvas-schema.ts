/**
 * Validation for Canvas requests (migration 41). One place for the limits, the node and edge shapes, and the
 * agent's operation list, so the save endpoint, the proposal tool and the tests all agree.
 *
 * Nothing here trusts the client for display: a record node carries only (record_type, record_id); a card's label,
 * status and link are looked up on read (lib/canvas-cards.ts).
 */
import { z } from "zod";

export const CANVAS_LIMITS = {
    maxNodes: 500,
    maxEdges: 1000,
    /** nodes + edges + deletions in one save request */
    maxOpsPerSave: 1000,
    maxProposalOps: 50,
    maxTextChars: 5000,
    maxTitleChars: 200,
    coordinate: 1_000_000,
    maxSize: 20_000,
    /** read_canvas returns at most this many nodes to the model */
    agentOverview: 300,
} as const;

export const NODE_KINDS = ["note", "text", "shape", "frame", "record", "image_url_placeholder"] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

/** Palette names only, never CSS: the browser maps them to the app's design tokens. */
export const NOTE_COLORS = ["yellow", "blue", "green", "pink", "purple", "orange", "gray"] as const;
export const SHAPES = ["rectangle", "ellipse", "diamond"] as const;

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "must be 1 to 64 letters, digits, - or _");
const finite = (limit: number) => z.number().finite().min(-limit).max(limit);

export const NODE_STYLE = z
    .object({
        color: z.enum(NOTE_COLORS).optional(),
        shape: z.enum(SHAPES).optional(),
        fontSize: z.number().int().min(10).max(64).optional(),
        url: z.string().max(2048).regex(/^https?:\/\//i, "must be an http or https address").optional(),
    })
    .strict();

export const EDGE_STYLE = z
    .object({
        color: z.enum(NOTE_COLORS).optional(),
        dashed: z.boolean().optional(),
        arrow: z.boolean().optional(),
    })
    .strict();

export const NODE_INPUT = z
    .object({
        id,
        kind: z.enum(NODE_KINDS),
        x: finite(CANVAS_LIMITS.coordinate),
        y: finite(CANVAS_LIMITS.coordinate),
        width: z.number().finite().min(1).max(CANVAS_LIMITS.maxSize).default(200),
        height: z.number().finite().min(1).max(CANVAS_LIMITS.maxSize).default(120),
        z: z.number().int().min(-1_000_000).max(1_000_000).default(0),
        parent_id: id.nullable().optional(),
        style: NODE_STYLE.nullable().optional(),
        text_md: z.string().max(CANVAS_LIMITS.maxTextChars).nullable().optional(),
        record_type: z.string().min(1).max(32).nullable().optional(),
        record_id: z.string().min(1).max(128).nullable().optional(),
    })
    .strict()
    .superRefine((node, ctx) => {
        if (node.kind === "record") {
            if (!node.record_type || !node.record_id) ctx.addIssue({ code: "custom", path: ["record_id"], message: "a record node needs record_type and record_id" });
            if (node.text_md) ctx.addIssue({ code: "custom", path: ["text_md"], message: "a record node shows the record's own label, so it has no text" });
        } else if (node.record_type || node.record_id) {
            ctx.addIssue({ code: "custom", path: ["record_type"], message: "only a record node points at a record" });
        }
        if (node.kind === "frame" && node.parent_id) ctx.addIssue({ code: "custom", path: ["parent_id"], message: "a frame cannot sit inside another frame" });
        if (node.parent_id && node.parent_id === node.id) ctx.addIssue({ code: "custom", path: ["parent_id"], message: "a node cannot be its own parent" });
    });

export const EDGE_INPUT = z
    .object({
        id,
        source_node: id,
        target_node: id,
        source_handle: z.string().max(16).nullable().optional(),
        target_handle: z.string().max(16).nullable().optional(),
        label: z.string().max(200).nullable().optional(),
        style: EDGE_STYLE.nullable().optional(),
    })
    .strict()
    .refine((e) => e.source_node !== e.target_node, { path: ["target_node"], message: "a connector needs two different nodes" });

export const SAVE_BODY = z
    .object({
        workspace_id: z.string().min(1).max(255).optional(),
        base_version: z.number().int().min(1),
        nodes: z.object({ upsert: z.array(NODE_INPUT).max(CANVAS_LIMITS.maxOpsPerSave).default([]), delete: z.array(id).max(CANVAS_LIMITS.maxOpsPerSave).default([]) }).default({ upsert: [], delete: [] }),
        edges: z.object({ upsert: z.array(EDGE_INPUT).max(CANVAS_LIMITS.maxOpsPerSave).default([]), delete: z.array(id).max(CANVAS_LIMITS.maxOpsPerSave).default([]) }).default({ upsert: [], delete: [] }),
    })
    .strict()
    .superRefine((b, ctx) => {
        const total = b.nodes.upsert.length + b.nodes.delete.length + b.edges.upsert.length + b.edges.delete.length;
        if (total > CANVAS_LIMITS.maxOpsPerSave) ctx.addIssue({ code: "custom", path: ["nodes"], message: `at most ${CANVAS_LIMITS.maxOpsPerSave} changes in one save` });
        const dup = (ids: string[]) => new Set(ids).size !== ids.length;
        if (dup(b.nodes.upsert.map((n) => n.id))) ctx.addIssue({ code: "custom", path: ["nodes", "upsert"], message: "a node id appears twice" });
        if (dup(b.edges.upsert.map((e) => e.id))) ctx.addIssue({ code: "custom", path: ["edges", "upsert"], message: "an edge id appears twice" });
        const deleted = new Set(b.nodes.delete);
        if (b.nodes.upsert.some((n) => deleted.has(n.id))) ctx.addIssue({ code: "custom", path: ["nodes"], message: "a node is both saved and deleted" });
    });

export const CREATE_BODY = z
    .object({
        workspace_id: z.string().min(1).max(255).optional(),
        title: z.string().trim().min(1).max(CANVAS_LIMITS.maxTitleChars).default("Untitled canvas"),
        description: z.string().trim().max(1000).nullable().optional(),
        visibility: z.enum(["workspace", "private"]).default("workspace"),
    })
    .strict();

export const RENAME_BODY = z
    .object({
        workspace_id: z.string().min(1).max(255).optional(),
        title: z.string().trim().min(1).max(CANVAS_LIMITS.maxTitleChars).optional(),
        description: z.string().trim().max(1000).nullable().optional(),
        visibility: z.enum(["workspace", "private"]).optional(),
    })
    .strict()
    .refine((b) => b.title !== undefined || b.description !== undefined || b.visibility !== undefined, { message: "nothing to change" });

// ---------------------------------------------------------------------------
// Agent proposals: a short list of operations. Ids named here are looked up in the board; `temp_id` names a node
// the same list adds, so a connector can point at it.
// ---------------------------------------------------------------------------

const ref = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const PROPOSAL_OP = z.discriminatedUnion("op", [
    z.object({
        op: z.literal("add_node"),
        temp_id: ref,
        kind: z.enum(["note", "text", "shape", "frame", "record"]),
        x: finite(CANVAS_LIMITS.coordinate),
        y: finite(CANVAS_LIMITS.coordinate),
        width: z.number().min(1).max(CANVAS_LIMITS.maxSize).optional(),
        height: z.number().min(1).max(CANVAS_LIMITS.maxSize).optional(),
        text_md: z.string().max(CANVAS_LIMITS.maxTextChars).optional(),
        style: NODE_STYLE.optional(),
        record_type: z.string().min(1).max(32).optional(),
        record_id: z.string().min(1).max(128).optional(),
    }).strict(),
    z.object({ op: z.literal("move_node"), node_id: ref, x: finite(CANVAS_LIMITS.coordinate), y: finite(CANVAS_LIMITS.coordinate) }).strict(),
    z.object({ op: z.literal("update_node"), node_id: ref, text_md: z.string().max(CANVAS_LIMITS.maxTextChars).optional(), style: NODE_STYLE.optional() }).strict(),
    z.object({ op: z.literal("connect"), source: ref, target: ref, label: z.string().max(200).optional() }).strict(),
]);
export type ProposalOp = z.infer<typeof PROPOSAL_OP>;

export const PROPOSAL_OPS = z
    .array(PROPOSAL_OP)
    .min(1)
    .max(CANVAS_LIMITS.maxProposalOps)
    .superRefine((ops, ctx) => {
        ops.forEach((o, i) => {
            if (o.op === "update_node" && o.text_md === undefined && o.style === undefined) ctx.addIssue({ code: "custom", path: [i], message: "update_node needs text_md or style" });
            if (o.op === "add_node" && o.kind === "record" && (!o.record_type || !o.record_id)) ctx.addIssue({ code: "custom", path: [i], message: "a record node needs record_type and record_id" });
            if (o.op === "add_node" && o.kind !== "record" && (o.record_type || o.record_id)) ctx.addIssue({ code: "custom", path: [i], message: "only a record node points at a record" });
        });
        const temps = ops.filter((o) => o.op === "add_node").map((o: any) => o.temp_id);
        if (new Set(temps).size !== temps.length) ctx.addIssue({ code: "custom", message: "temp_id values must be unique" });
    });
