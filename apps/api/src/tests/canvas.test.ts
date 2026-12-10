/**
 * Canvas: batch save validation and stale handling, record cards come from the server (never client labels),
 * foreign ids answer 404, and agent proposals never change a board until a person accepts them.
 * The database is faked; the real SQL is exercised against MariaDB in the PR's verification run.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

type Sql = { sql: string; params: any[] };
const h = vi.hoisted(() => ({
    log: [] as { sql: string; params: any[]; tx: boolean }[],
    handler: (_sql: string, _params: any[]): any => [],
}));

vi.mock("@plutomis/db", () => {
    const run = (tx: boolean) => async (sql: string, params: any[] = []) => {
        const s = sql.replace(/\s+/g, " ").trim();
        h.log.push({ sql: s, params, tx });
        return h.handler(s, params);
    };
    const conn = {
        beginTransaction: async () => { h.log.push({ sql: "BEGIN", params: [], tx: true }); },
        commit: async () => { h.log.push({ sql: "COMMIT", params: [], tx: true }); },
        rollback: async () => { h.log.push({ sql: "ROLLBACK", params: [], tx: true }); },
        release: () => {},
        query: async (sql: string, p: any[]) => [await run(true)(sql, p)],
        execute: async (sql: string, p: any[]) => [await run(true)(sql, p)],
    };
    return {
        query: run(false),
        queryOne: async (sql: string, p: any[]) => ((await run(false)(sql, p)) as any[])[0] ?? null,
        execute: run(false),
        getPool: () => ({ getConnection: async () => conn }),
    };
});
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (req: any) => { req.workspace = { id: "ws-1", role: req.headers["x-role"] ?? "member" }; },
}));
vi.mock("../services/entity-links.service.js", () => ({ replaceMentions: vi.fn(async () => ({ added: 0, removed: 0, total: 0 })) }));
vi.mock("../services/activity.service.js", () => ({ recordActivity: vi.fn(async () => ({ id: "a", created: true })) }));
vi.mock("../services/notify.service.js", () => ({ notify: vi.fn(async () => ({ success: true })) }));

import { CANVAS_LIMITS, NODE_INPUT, PROPOSAL_OPS, SAVE_BODY } from "../lib/canvas-schema.js";
import { operationsToBatch, createCanvasProposal, acceptCanvasProposal } from "../services/canvas/canvas-proposals.service.js";
import { executeTool, TOOL_DEFS } from "../services/agent/tools.js";

const CANVAS = { id: "c1", workspace_id: "ws-1", title: "Plan", description: null, created_by: "u1", visibility: "workspace", version: 3, archived_at: null, created_at: new Date(), updated_at: new Date() };
const note = (id: string, over: any = {}) => ({ id, kind: "note", x: 1, y: 2, width: 200, height: 120, z: 1, ...over });
const writes = () => h.log.filter((l) => /^(INSERT|UPDATE|DELETE)/.test(l.sql));

/** A fake database that knows one canvas and a few records. */
function world(opts: { canvas?: any | null; campaigns?: string[]; nodes?: any[]; claim?: number } = {}) {
    const canvas = opts.canvas === undefined ? CANVAS : opts.canvas;
    h.handler = (sql: string, params: any[]) => {
        if (/^SELECT id, workspace_id, title, .* FROM canvases WHERE id = \? AND workspace_id/.test(sql)) return canvas && params[0] === canvas.id && params[1] === canvas.workspace_id ? [canvas] : [];
        if (/^UPDATE canvases SET version = version \+ 1/.test(sql)) return { affectedRows: opts.claim ?? 1 };
        if (/^SELECT version FROM canvases/.test(sql)) return canvas ? [{ version: canvas.version + 1 }] : [];
        if (/^SELECT id FROM campaigns WHERE workspace_id/.test(sql)) {
            const ids = params.slice(1) as string[];
            return (opts.campaigns ?? []).filter((c) => ids.includes(c)).map((id) => ({ id }));
        }
        if (/FROM campaigns WHERE workspace_id/.test(sql)) return (opts.campaigns ?? []).filter((c) => params.slice(1).includes(c)).map((id) => ({ id, name: "Real campaign name", status: "active", total_leads: 4, sent_count: 2, accepted_count: 1, replies_received_count: 0 }));
        if (/^SELECT id, kind FROM canvas_nodes/.test(sql)) return (opts.nodes ?? []).map((n) => ({ id: n.id, kind: n.kind }));
        if (/FROM canvas_nodes/.test(sql) && /^SELECT/.test(sql)) return opts.nodes ?? [];
        if (/^SELECT c\.id FROM canvas_nodes c JOIN/.test(sql)) return [];
        if (/^SELECT id FROM canvas_edges/.test(sql)) return [];
        if (/FROM canvas_edges/.test(sql) && /^SELECT/.test(sql)) return [];
        if (/FROM canvas_proposals/.test(sql) && /COUNT/.test(sql)) return [{ c: 0 }];
        if (/^SELECT/.test(sql)) return [];
        return { affectedRows: 1 };
    };
}

let app: any;
beforeAll(async () => {
    app = Fastify();
    app.decorateRequest("auth", null);
    app.decorate("authenticate", async (request: any) => { request.auth = { userId: "u1" }; });
    await app.register((await import("../routes/canvases/index.js")).default);
    await app.ready();
});
afterAll(async () => { if (app) await app.close(); });
beforeEach(() => { h.log.length = 0; world(); });

const save = (payload: any, headers: any = {}) => app.inject({ method: "POST", url: "/api/v1/canvases/c1/save", payload, headers: { "x-workspace-id": "ws-1", ...headers } });
const body = (over: any = {}) => ({ base_version: 3, nodes: { upsert: [note("n1")], delete: [] }, edges: { upsert: [], delete: [] }, ...over });

describe("save body validation", () => {
    it("accepts a normal batch and fills defaults", () => {
        const r = SAVE_BODY.safeParse({ base_version: 1, nodes: { upsert: [{ id: "a", kind: "note", x: 0, y: 0 }] } });
        expect(r.success).toBe(true);
        expect((r as any).data.nodes.upsert[0]).toMatchObject({ width: 200, height: 120, z: 0 });
    });
    const bad: [string, any][] = [
        ["unknown node field (a client label)", note("a", { label: "Hi" })],
        ["NaN coordinate", note("a", { x: NaN })],
        ["huge coordinate", note("a", { x: CANVAS_LIMITS.coordinate + 1 })],
        ["zero width", note("a", { width: 0 })],
        ["bad id characters", note("a b")],
        ["record node without a record", note("a", { kind: "record" })],
        ["record node with text", note("a", { kind: "record", record_type: "campaign", record_id: "x", text_md: "client label" })],
        ["note that points at a record", note("a", { record_type: "campaign", record_id: "x" })],
        ["frame inside a frame", note("a", { kind: "frame", parent_id: "p" })],
        ["own parent", note("a", { parent_id: "a" })],
        ["css color", note("a", { style: { color: "red; background:url(x)" } })],
        ["unknown shape", note("a", { style: { shape: "star" } })],
        ["javascript url", note("a", { kind: "image_url_placeholder", style: { url: "javascript:alert(1)" } })],
        ["text too long", note("a", { text_md: "x".repeat(CANVAS_LIMITS.maxTextChars + 1) })],
    ];
    it.each(bad)("rejects %s", (_name, node) => {
        expect(NODE_INPUT.safeParse(node).success).toBe(false);
    });
    it("rejects duplicate ids, saved-and-deleted nodes, self connectors and a missing version", () => {
        expect(SAVE_BODY.safeParse(body({ nodes: { upsert: [note("a"), note("a")], delete: [] } })).success).toBe(false);
        expect(SAVE_BODY.safeParse(body({ nodes: { upsert: [note("a")], delete: ["a"] } })).success).toBe(false);
        expect(SAVE_BODY.safeParse(body({ edges: { upsert: [{ id: "e", source_node: "a", target_node: "a" }], delete: [] } })).success).toBe(false);
        expect(SAVE_BODY.safeParse({ nodes: { upsert: [] } }).success).toBe(false);
        expect(SAVE_BODY.safeParse(body({ base_version: 0 })).success).toBe(false);
    });
    it("caps one save at the batch limit", () => {
        const many = Array.from({ length: CANVAS_LIMITS.maxOpsPerSave + 1 }, (_, i) => note("n" + i));
        expect(SAVE_BODY.safeParse(body({ nodes: { upsert: many, delete: [] } })).success).toBe(false);
    });
});

describe("POST /api/v1/canvases/:id/save", () => {
    it("answers 400 with violations for an invalid batch and writes nothing", async () => {
        const res = await save(body({ nodes: { upsert: [note("n1", { x: "far" })], delete: [] } }));
        expect(res.statusCode).toBe(400);
        expect(res.json().violations[0].field).toContain("nodes.upsert.0.x");
        expect(writes()).toHaveLength(0);
    });

    it("saves 30 moved nodes in ONE request: one claim and one multi-row insert", async () => {
        const moved = Array.from({ length: 30 }, (_, i) => note("m" + i, { x: i }));
        const res = await save(body({ nodes: { upsert: moved, delete: [] } }));
        expect(res.statusCode).toBe(200);
        expect(res.json().version).toBe(4);
        const inserts = h.log.filter((l) => l.sql.startsWith("INSERT INTO canvas_nodes"));
        expect(inserts).toHaveLength(1);
        expect(inserts[0].sql.match(/\(\?,\?,\?,\?,\?,\?,\?,\?,\?,\?,\?,\?,\?,\?\)/g)).toHaveLength(30);
        expect(h.log.filter((l) => l.sql.startsWith("UPDATE canvases SET version = version + 1"))).toHaveLength(1);
        expect(h.log.map((l) => l.sql)).toContain("COMMIT");
    });

    it("every node row is written with the workspace and canvas of the request, never the client's", async () => {
        await save(body());
        const ins = h.log.find((l) => l.sql.startsWith("INSERT INTO canvas_nodes"))!;
        expect(ins.params.slice(0, 3)).toEqual(["n1", "c1", "ws-1"]);
    });

    it("409 stale when the quoted version is old, with the current version, and writes nothing", async () => {
        const res = await save(body({ base_version: 2 }));
        expect(res.statusCode).toBe(409);
        expect(res.json().error.code).toBe("stale");
        expect(res.json().current_version).toBe(3);
        expect(writes()).toHaveLength(0);
    });

    it("409 stale when a concurrent save wins the claim, and rolls back", async () => {
        world({ claim: 0 });
        const res = await save(body());
        expect(res.statusCode).toBe(409);
        expect(res.json().error.code).toBe("stale");
        expect(res.json().current_version).toBe(4);
        expect(h.log.map((l) => l.sql)).toContain("ROLLBACK");
        expect(h.log.some((l) => l.sql.startsWith("INSERT INTO canvas_nodes"))).toBe(false);
    });

    it("rejects a connector to a node that is not on the board, and a parent that is not a frame", async () => {
        let res = await save(body({ nodes: { upsert: [], delete: [] }, edges: { upsert: [{ id: "e1", source_node: "a", target_node: "b" }], delete: [] } }));
        expect(res.statusCode).toBe(400);
        expect(h.log).toContainEqual(expect.objectContaining({ sql: "ROLLBACK" }));
        h.log.length = 0;
        res = await save(body({ nodes: { upsert: [note("a"), note("b", { parent_id: "a" })], delete: [] } }));
        expect(res.statusCode).toBe(400);
    });

    it("viewers cannot save", async () => {
        const res = await save(body(), { "x-role": "viewer" });
        expect(res.statusCode).toBe(403);
        expect(writes()).toHaveLength(0);
    });

    it("an archived canvas cannot be edited", async () => {
        world({ canvas: { ...CANVAS, archived_at: new Date() } });
        expect((await save(body())).statusCode).toBe(409);
    });
});

describe("foreign and missing ids answer the same 404", () => {
    it("get, save and delete of a canvas that is not in the workspace", async () => {
        world({ canvas: null });
        for (const [method, url] of [["GET", "/api/v1/canvases/other"], ["POST", "/api/v1/canvases/other/save"], ["DELETE", "/api/v1/canvases/other"], ["POST", "/api/v1/canvases/other/duplicate"]] as const) {
            const res = await app.inject({ method, url, payload: method === "POST" ? (url.endsWith("save") ? body() : {}) : undefined, headers: { "x-workspace-id": "ws-1" } });
            expect(res.statusCode, `${method} ${url}`).toBe(404);
            expect(res.json().error.code).toBe("not_found");
        }
        expect(writes()).toHaveLength(0);
    });

    it("a private canvas of someone else looks missing: the lookup carries the viewer's id", async () => {
        await app.inject({ method: "GET", url: "/api/v1/canvases/c1", headers: { "x-workspace-id": "ws-1" } });
        const look = h.log.find((l) => /FROM canvases WHERE id = \? AND workspace_id/.test(l.sql))!;
        expect(look.sql).toContain("visibility = 'workspace' OR created_by = ?");
        expect(look.params).toEqual(["c1", "ws-1", "u1"]);
    });

    it("a record node pointing at another workspace's campaign is a 404 and nothing is written", async () => {
        world({ campaigns: ["mine"] });
        const res = await save(body({ nodes: { upsert: [note("r1", { kind: "record", record_type: "campaign", record_id: "theirs" })], delete: [] } }));
        expect(res.statusCode).toBe(404);
        expect(res.json().error.code).toBe("not_found");
        expect(writes()).toHaveLength(0);
        expect(h.log.some((l) => l.sql === "BEGIN")).toBe(false);
    });

    it("a gp: reference in note text is checked the same way", async () => {
        world({ campaigns: ["mine"] });
        const res = await save(body({ nodes: { upsert: [note("n1", { text_md: "see [x](gp:campaign/theirs)" })], delete: [] } }));
        expect(res.statusCode).toBe(404);
        expect(writes()).toHaveLength(0);
    });

    it("a record type that has no card cannot be placed", async () => {
        const res = await save(body({ nodes: { upsert: [note("r1", { kind: "record", record_type: "user", record_id: "u2" })], delete: [] } }));
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe("unsupported_record");
    });
});

describe("record cards are resolved on the server", () => {
    it("shows the record's own label and status, never text the client stored or sent", async () => {
        world({
            campaigns: ["camp1"],
            nodes: [{ id: "r1", kind: "record", x: 0, y: 0, width: 260, height: 96, z: 1, parent_id: null, style_json: null, text_md: "CLIENT LABEL", record_type: "campaign", record_id: "camp1" }],
        });
        const res = await app.inject({ method: "GET", url: "/api/v1/canvases/c1", headers: { "x-workspace-id": "ws-1" } });
        expect(res.statusCode).toBe(200);
        const card = res.json().cards["campaign/camp1"];
        expect(card).toMatchObject({ available: true, label: "Real campaign name", status: "active", status_tone: "green", href: "/campaigndetails?id=camp1" });
        expect(JSON.stringify(res.json().cards)).not.toContain("CLIENT LABEL");
    });

    it("a record that is gone is Unavailable, with no link and no summary", async () => {
        world({
            campaigns: [],
            nodes: [{ id: "r1", kind: "record", x: 0, y: 0, width: 260, height: 96, z: 1, parent_id: null, style_json: null, text_md: null, record_type: "campaign", record_id: "deleted" }],
        });
        const card = (await app.inject({ method: "GET", url: "/api/v1/canvases/c1", headers: { "x-workspace-id": "ws-1" } })).json().cards["campaign/deleted"];
        expect(card).toMatchObject({ available: false, label: "Unavailable", status: null, summary: null, href: null });
    });

    it("a label or text sent with a record node is refused, not stored", async () => {
        world({ campaigns: ["camp1"] });
        for (const extra of [{ label: "Fake" }, { text_md: "Fake" }]) {
            const res = await save(body({ nodes: { upsert: [note("r1", { kind: "record", record_type: "campaign", record_id: "camp1", ...extra })], delete: [] } }));
            expect(res.statusCode).toBe(400);
        }
        expect(writes()).toHaveLength(0);
    });

    it("the record node row stores only its type and id", async () => {
        world({ campaigns: ["camp1"] });
        const res = await save(body({ nodes: { upsert: [note("r1", { kind: "record", record_type: "campaign", record_id: "camp1" })], delete: [] } }));
        expect(res.statusCode).toBe(200);
        const ins = h.log.find((l) => l.sql.startsWith("INSERT INTO canvas_nodes"))!;
        expect(ins.params.slice(10, 14)).toEqual([null, null, "campaign", "camp1"]); // style, text, record_type, record_id
        expect(res.json().cards["campaign/camp1"].label).toBe("Real campaign name");
    });
});

describe("agent proposals never change a board until accepted", () => {
    const ctx: any = { workspaceId: "ws-1", userId: "u1", role: "member" };
    const ops = [
        { op: "add_node", temp_id: "t1", kind: "note", x: 0, y: 0, text_md: "Idea" },
        { op: "add_node", temp_id: "t2", kind: "record", x: 300, y: 0, record_type: "campaign", record_id: "camp1" },
        { op: "connect", source: "t1", target: "t2" },
    ];

    it("storing a proposal writes only to canvas_proposals", async () => {
        world({ campaigns: ["camp1"], nodes: [{ id: "n1", kind: "note" }] });
        const out = await createCanvasProposal(ctx, "c1", { operations: ops, base_version: 3 });
        expect(out.operations).toBe(3);
        const w = writes();
        expect(w.every((l) => l.sql.startsWith("INSERT INTO canvas_proposals"))).toBe(true);
        expect(h.log.some((l) => /canvas_nodes|canvas_edges|UPDATE canvases/.test(l.sql) && /^(INSERT|UPDATE|DELETE)/.test(l.sql))).toBe(false);
        expect(h.log.some((l) => l.sql === "BEGIN")).toBe(false);
    });

    it("the propose_canvas_changes tool says NOT applied and has no UI that implies it", async () => {
        world({ campaigns: ["camp1"], nodes: [] });
        const out: any = await executeTool("propose_canvas_changes", { canvas_id: "c1", base_version: 3, operations: ops }, { db: {}, workspaceId: "ws-1", userId: "u1", log: {} });
        expect(out.result.ok).toBe(true);
        expect(out.result.status).toBe("pending_user_approval");
        expect(out.result.note).toContain("NOT applied");
        expect(out.ui).toBeNull();
        expect(writes().every((l) => l.sql.startsWith("INSERT INTO canvas_proposals"))).toBe(true);
    });

    it("the tool list has a read tool and a propose tool, and no tool that edits a canvas directly", () => {
        const names = (TOOL_DEFS as any[]).map((t) => t.function.name);
        expect(names).toEqual(expect.arrayContaining(["list_canvases", "read_canvas", "propose_canvas_changes"]));
        expect(names.filter((n) => /canvas/.test(n))).toEqual(["list_canvases", "read_canvas", "propose_canvas_changes"]);
    });

    it("refuses a proposal with a foreign record, a missing node, a stale version or more than 50 operations", async () => {
        world({ campaigns: ["camp1"], nodes: [{ id: "n1", kind: "note" }] });
        await expect(createCanvasProposal(ctx, "c1", { operations: [{ op: "add_node", temp_id: "t", kind: "record", x: 0, y: 0, record_type: "campaign", record_id: "theirs" }] })).rejects.toMatchObject({ status: 404 });
        await expect(createCanvasProposal(ctx, "c1", { operations: [{ op: "move_node", node_id: "ghost", x: 0, y: 0 }] })).rejects.toMatchObject({ status: 400 });
        await expect(createCanvasProposal(ctx, "c1", { base_version: 1, operations: [{ op: "move_node", node_id: "n1", x: 0, y: 0 }] })).rejects.toMatchObject({ status: 409, code: "stale" });
        const many = Array.from({ length: 51 }, () => ({ op: "move_node", node_id: "n1", x: 0, y: 0 }));
        expect(PROPOSAL_OPS.safeParse(many).success).toBe(false);
        await expect(createCanvasProposal(ctx, "c1", { operations: many })).rejects.toMatchObject({ status: 400 });
        expect(writes()).toHaveLength(0);
    });

    it("a proposal for a canvas outside the workspace is a 404", async () => {
        world({ canvas: null });
        await expect(createCanvasProposal(ctx, "c1", { operations: ops })).rejects.toMatchObject({ status: 404 });
    });

    it("accepting after the board changed marks it stale and applies nothing", async () => {
        world({ canvas: { ...CANVAS, version: 5 }, nodes: [] });
        const base = h.handler;
        h.handler = (sql, p) => {
            if (/^SELECT \* FROM canvas_proposals/.test(sql)) return [{ id: "p1", canvas_id: "c1", status: "pending", base_version: 3, operations_json: JSON.stringify(ops) }];
            return base(sql, p);
        };
        await expect(acceptCanvasProposal(ctx, "c1", "p1")).rejects.toMatchObject({ status: 409, code: "stale" });
        expect(h.log.some((l) => /canvas_nodes|canvas_edges|UPDATE canvases/.test(l.sql) && /^(INSERT|UPDATE|DELETE)/.test(l.sql))).toBe(false);
        expect(h.log.some((l) => /status = \?/.test(l.sql) && l.params[0] === "stale")).toBe(true);
    });

    it("accepting applies through the normal save, quoting the version the agent read", async () => {
        world({ campaigns: ["camp1"], nodes: [] });
        const base = h.handler;
        h.handler = (sql, p) => {
            if (/^SELECT \* FROM canvas_proposals/.test(sql)) return [{ id: "p1", canvas_id: "c1", status: "pending", base_version: 3, operations_json: JSON.stringify(ops) }];
            return base(sql, p);
        };
        const out = await acceptCanvasProposal(ctx, "c1", "p1");
        expect(out).toMatchObject({ status: "accepted", version: 4 });
        const claim = h.log.find((l) => l.sql.startsWith("UPDATE canvases SET version = version + 1"))!;
        expect(claim.params).toEqual(["c1", "ws-1", 3]);
        expect(h.log.filter((l) => l.sql.startsWith("INSERT INTO canvas_nodes"))).toHaveLength(1);
        expect(h.log.filter((l) => l.sql.startsWith("INSERT INTO canvas_edges"))).toHaveLength(1);
    });

    it("a viewer cannot accept or reject", async () => {
        await expect(acceptCanvasProposal({ ...ctx, role: "viewer" }, "c1", "p1")).rejects.toMatchObject({ status: 403 });
    });

    it("operationsToBatch maps temp ids to new ids and keeps frame-relative moves", () => {
        let i = 0;
        const out = operationsToBatch(
            ops as any,
            [{ id: "f", kind: "frame", x: 100, y: 100, width: 400, height: 300, z: 1 }, { id: "k", kind: "note", x: 10, y: 10, width: 200, height: 120, z: 2, parent_id: "f" }] as any,
            2,
            () => "id" + ++i,
        );
        expect(out.nodes.map((n) => n.id)).toEqual(["id1", "id2"]);
        expect(out.edges[0]).toMatchObject({ source_node: "id1", target_node: "id2" });
        const moved = operationsToBatch([{ op: "move_node", node_id: "k", x: 150, y: 160 }] as any, [{ id: "f", kind: "frame", x: 100, y: 100, width: 1, height: 1, z: 1 }, { id: "k", kind: "note", x: 0, y: 0, width: 1, height: 1, z: 2, parent_id: "f" }] as any, 2);
        expect(moved.nodes[0]).toMatchObject({ x: 50, y: 60 });
    });
});
