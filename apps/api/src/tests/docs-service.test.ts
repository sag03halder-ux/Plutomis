/**
 * Docs service and routes against an in-memory fake of the few statements they run: optimistic save and 409,
 * snapshot throttling, suggestions (apply only while the hash matches), 404 for foreign ids, and the agent tools
 * (suggest_doc_edit only ever writes doc_suggestions). The real SQL is exercised separately against MariaDB.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => { request.workspace = { id: request.headers["x-workspace-id"], role: request.headers["x-test-role"] ?? "member" }; },
}));

import { markdownToDoc, docToMarkdown, hashMarkdown } from "../lib/doc-markdown.js";
import { DocsError, acceptSuggestion, createSuggestion, saveDoc, saveVersion, restoreVersion } from "../services/docs.service.js";
import { DOC_TOOL_TIERS, TOOL_DEFS, executeTool } from "../services/agent/tools.js";

const WS = "ws-1";
const ME = { userId: "u-1", role: "member" };
const json = (md: string) => JSON.stringify(markdownToDoc(md));

type World = { docs: Map<string, any>; versions: any[]; suggestions: Map<string, any>; sql: string[] };
let w: World;

const p = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

function seed(over: Partial<any> = {}) {
    const md = "alpha\n\nbeta\n\ngamma";
    const row = {
        id: "doc-1", workspace_id: WS, folder_id: null, title: "Playbook", icon: null, content_json: json(md), content_md: md, content_hash: hashMarkdown(md),
        version: 1, created_by: "u-9", updated_by: null, visibility: "workspace", agent_visible: 1, position: 0, last_version_at: null,
        archived_at: null, deleted_at: null, created_at: new Date(), updated_at: new Date(), ...over,
    };
    w.docs.set(row.id, row);
    return row;
}

beforeEach(() => {
    w = { docs: new Map(), versions: [], suggestions: new Map(), sql: [] };
    mocks.queryOne.mockReset().mockImplementation(async (sql: string, params: any[]) => {
        w.sql.push(sql);
        if (sql.includes("FROM docs WHERE id = ?")) {
            const row = w.docs.get(params[0]);
            const visible = row && row.workspace_id === params[1] && !row.deleted_at && (row.visibility === "workspace" || row.created_by === params[2]);
            return visible ? { ...row } : null;
        }
        if (sql.includes("FROM docs") && sql.includes("agent_visible = 1")) {
            const row = w.docs.get(params[0]);
            return row && row.workspace_id === params[1] && row.agent_visible && !row.deleted_at ? { ...row } : null;
        }
        if (sql.includes("FROM doc_suggestions WHERE id = ?")) {
            const s = w.suggestions.get(params[0]);
            return s && s.doc_id === params[1] && s.workspace_id === params[2] ? { ...s } : null;
        }
        if (sql.includes("FROM doc_versions WHERE id = ?")) return w.versions.find((v) => v.id === params[0] && v.doc_id === params[1] && v.workspace_id === params[2]) ?? null;
        if (sql.includes("COUNT(*)")) return { n: [...w.suggestions.values()].filter((s) => s.status === "open").length };
        if (sql.includes("FROM workspace_members")) return { role: "member", source: "table" };
        return null;
    });
    mocks.query.mockReset().mockImplementation(async (sql: string) => {
        w.sql.push(sql);
        if (sql.includes("FROM docs WHERE workspace_id = ? AND deleted_at IS NULL AND agent_visible")) return [...w.docs.values()].map((d) => ({ id: d.id, title: d.title, updated_at: d.updated_at, chars: d.content_md.length }));
        if (sql.includes("FROM entity_links")) return [];
        return [];
    });
    mocks.execute.mockReset().mockImplementation(async (sql: string, params: any[]) => {
        w.sql.push(sql);
        if (sql.startsWith("UPDATE docs SET title = ?")) {
            const [title, content_json, content_md, content_hash] = params;
            const id = params[params.length - 3];
            const expected = params[params.length - 1];
            const row = w.docs.get(id);
            if (!row || row.version !== expected) return { affectedRows: 0 };
            Object.assign(row, { title, content_json, content_md, content_hash, version: row.version + 1 });
            if (sql.includes("last_version_at = ?")) row.last_version_at = params[5];
            return { affectedRows: 1 };
        }
        if (sql.startsWith("INSERT INTO doc_versions")) {
            w.versions.push({ id: params[0], doc_id: params[1], workspace_id: params[2], version: params[3], kind: params[4], title: params[5], content_json: params[6], content_md: params[7], content_hash: params[8], created_at: new Date() });
            return { affectedRows: 1 };
        }
        if (sql.startsWith("INSERT INTO doc_suggestions")) {
            w.suggestions.set(params[0], { id: params[0], doc_id: params[1], workspace_id: params[2], proposed_by_type: params[3], proposed_by_id: params[4], on_behalf_of_user_id: params[5], base_hash: params[6], base_version: params[7], mode: params[8], from_block: params[9], to_block: params[10], proposed_md: params[11], summary: params[12], status: params[13] });
            return { affectedRows: 1 };
        }
        if (sql.includes("UPDATE doc_suggestions SET status = 'stale' WHERE workspace_id = ? AND doc_id = ? AND status = 'open' AND base_hash <> ?")) {
            let n = 0;
            for (const s of w.suggestions.values()) if (s.status === "open" && s.base_hash !== params[2]) { s.status = "stale"; n++; }
            return { affectedRows: n };
        }
        if (sql.includes("UPDATE doc_suggestions SET status = 'stale' WHERE id = ?")) { const s = w.suggestions.get(params[0]); if (s?.status === "open") s.status = "stale"; return { affectedRows: 1 }; }
        if (sql.includes("UPDATE doc_suggestions SET status = 'accepted'")) {
            const s = w.suggestions.get(params[1]);
            if (!s || s.status !== "open") return { affectedRows: 0 };
            s.status = "accepted";
            return { affectedRows: 1 };
        }
        if (sql.includes("UPDATE doc_suggestions SET status = 'open'")) { const s = w.suggestions.get(params[0]); if (s) s.status = "open"; return { affectedRows: 1 }; }
        if (sql.startsWith("UPDATE docs SET last_version_at")) { w.docs.get(params[0]).last_version_at = new Date(); return { affectedRows: 1 }; }
        return { affectedRows: 1 };
    });
});

const rowAfter = () => w.docs.get("doc-1");

describe("save", () => {
    it("saves new content, bumps the version, derives markdown and hash", async () => {
        seed();
        const out = await saveDoc(WS, ME, "doc-1", { version: 1, content_json: p("hello world") });
        expect(out).toMatchObject({ version: 2, changed: true });
        expect(rowAfter().content_md).toBe("hello world");
        expect(rowAfter().content_hash).toBe(hashMarkdown("hello world"));
    });

    it("409 with the current doc when the version is stale, and nothing is written", async () => {
        seed({ version: 4 });
        const before = w.sql.filter((s) => s.startsWith("UPDATE docs")).length;
        const err: any = await saveDoc(WS, ME, "doc-1", { version: 3, content_json: p("mine") }).catch((e) => e);
        expect(err).toBeInstanceOf(DocsError);
        expect(err.status).toBe(409);
        expect(err.code).toBe("stale");
        expect(err.extra.current.doc.version).toBe(4);
        expect(w.sql.filter((s) => s.startsWith("UPDATE docs")).length).toBe(before);
    });

    it("409 when a concurrent save wins between the read and the write", async () => {
        seed();
        const realQueryOne = mocks.queryOne.getMockImplementation()!;
        let first = true;
        mocks.queryOne.mockImplementation(async (sql: string, params: any[]) => {
            const out = await realQueryOne(sql, params);
            if (first && sql.includes("FROM docs WHERE id = ?")) { first = false; w.docs.get("doc-1").version = 2; } // someone else saved right after we read
            return out;
        });
        const err: any = await saveDoc(WS, ME, "doc-1", { version: 1, content_json: p("mine") }).catch((e) => e);
        expect(err.status).toBe(409);
    });

    it("does nothing (no version bump) when the content is unchanged", async () => {
        seed();
        const out = await saveDoc(WS, ME, "doc-1", { version: 1, content_json: markdownToDoc("alpha\n\nbeta\n\ngamma") });
        expect(out).toMatchObject({ version: 1, changed: false });
        expect(w.sql.some((s) => s.startsWith("UPDATE docs SET title"))).toBe(false);
    });

    it("rejects content with an unknown node (400) and a viewer (403)", async () => {
        seed();
        await expect(saveDoc(WS, ME, "doc-1", { version: 1, content_json: { type: "doc", content: [{ type: "iframe" }] } })).rejects.toMatchObject({ status: 400, code: "invalid_content" });
        await expect(saveDoc(WS, { userId: "u-1", role: "viewer" }, "doc-1", { version: 1, content_json: p("x") })).rejects.toMatchObject({ status: 403 });
    });

    it("refuses to edit an archived doc", async () => {
        seed({ archived_at: new Date() });
        await expect(saveDoc(WS, ME, "doc-1", { version: 1, content_json: p("x") })).rejects.toMatchObject({ status: 409, code: "archived" });
    });
});

describe("version throttling", () => {
    it("snapshots the first save, then not again within the window, then again after it", async () => {
        seed();
        await saveDoc(WS, ME, "doc-1", { version: 1, content_json: p("one") });
        expect(w.versions.map((v) => v.kind)).toEqual(["auto"]);
        await saveDoc(WS, ME, "doc-1", { version: 2, content_json: p("two") });
        await saveDoc(WS, ME, "doc-1", { version: 3, content_json: p("three") });
        expect(w.versions).toHaveLength(1);
        rowAfter().last_version_at = new Date(Date.now() - 11 * 60_000);
        await saveDoc(WS, ME, "doc-1", { version: 4, content_json: p("four") });
        expect(w.versions).toHaveLength(2);
        expect(w.versions[1].content_md).toBe("four");
        expect(w.versions[1].version).toBe(5);
    });

    it("an explicit save version always snapshots, whatever the window says", async () => {
        seed({ last_version_at: new Date() });
        await saveVersion(WS, ME, "doc-1", "Before the review");
        expect(w.versions).toHaveLength(1);
        expect(w.versions[0]).toMatchObject({ kind: "manual", content_md: "alpha\n\nbeta\n\ngamma" });
    });

    it("restore snapshots the state it replaces first, then writes the old content", async () => {
        seed({ version: 3 });
        w.versions.push({ id: "v-old", doc_id: "doc-1", workspace_id: WS, version: 1, kind: "auto", title: "Old", content_json: JSON.stringify(p("old text")), content_md: "old text" });
        await restoreVersion(WS, ME, "doc-1", "v-old", 3);
        expect(w.versions.find((v) => v.kind === "before_restore")?.content_md).toBe("alpha\n\nbeta\n\ngamma");
        expect(rowAfter().content_md).toBe("old text");
        expect(rowAfter().version).toBe(4);
    });
});

describe("suggestions", () => {
    const hash = hashMarkdown("alpha\n\nbeta\n\ngamma");
    const propose = (over: any = {}) => createSuggestion(WS, ME, "doc-1", { mode: "replace_blocks", from_block: 1, to_block: 2, markdown: "BETA", summary: "Shout", ...over }, { type: "user", id: "u-1" });

    it("applies a block range while the base hash still matches, and snapshots first", async () => {
        seed();
        const { id, status } = await propose();
        expect(status).toBe("open");
        await acceptSuggestion(WS, ME, "doc-1", id);
        expect(rowAfter().content_md).toBe("alpha\n\nBETA\n\ngamma");
        expect(w.suggestions.get(id).status).toBe("accepted");
        expect(w.versions.some((v) => v.kind === "before_suggestion" && v.content_md.includes("beta"))).toBe(true);
    });

    it("marks it stale and applies nothing when the doc changed after it was written", async () => {
        seed();
        const { id } = await propose();
        rowAfter().content_hash = hashMarkdown("something else");
        rowAfter().content_md = "something else";
        const err: any = await acceptSuggestion(WS, ME, "doc-1", id).catch((e) => e);
        expect(err).toMatchObject({ status: 409, code: "stale" });
        expect(w.suggestions.get(id).status).toBe("stale");
        expect(rowAfter().content_md).toBe("something else");
    });

    it("a save that changes the content turns open suggestions stale", async () => {
        seed();
        const { id } = await propose();
        await saveDoc(WS, ME, "doc-1", { version: 1, content_json: p("rewritten") });
        expect(w.suggestions.get(id).status).toBe("stale");
        await expect(acceptSuggestion(WS, ME, "doc-1", id)).rejects.toMatchObject({ code: "stale" });
    });

    it("one that was written against an old hash is stored as stale, not open", async () => {
        seed();
        const out = await propose({ base_hash: hashMarkdown("old") });
        expect(out.status).toBe("stale");
    });

    it("rejects a block range outside the doc and a reference to something foreign", async () => {
        seed();
        await expect(propose({ from_block: 1, to_block: 9 })).rejects.toMatchObject({ status: 400 });
        await expect(propose({ markdown: "see [X](gp:lead/not-here)" })).rejects.toMatchObject({ code: "invalid_reference" });
        expect(hash).toBeTruthy();
    });

    it("cannot be accepted twice", async () => {
        seed();
        const { id } = await propose();
        await acceptSuggestion(WS, ME, "doc-1", id);
        await expect(acceptSuggestion(WS, ME, "doc-1", id)).rejects.toMatchObject({ status: 409 });
    });
});

describe("agent tools", () => {
    const ctx = () => ({ db: {}, workspaceId: WS, userId: "u-1", log: { warn: vi.fn(), error: vi.fn() } });

    it("tiers: list and read are T0, suggest is T2, and no tool edits a doc", () => {
        expect(DOC_TOOL_TIERS).toEqual({ list_docs: "T0", read_doc: "T0", suggest_doc_edit: "T2" });
        const names = TOOL_DEFS.map((t: any) => t.function.name);
        for (const n of Object.keys(DOC_TOOL_TIERS)) expect(names).toContain(n);
        // Migration 59 added two additive doc tools (create_doc, append_to_doc: a new doc, or text at the END with a snapshot and Undo).
        // Still no tool that rewrites or replaces existing text: that stays a suggestion a person accepts.
        // Company Brain (migration 66) adds set_doc_ai_use: propose-only, the person confirms on a card, it never touches text.
        expect(names.filter((n: string) => /doc/.test(n)).sort()).toEqual(["append_to_doc", "create_doc", "list_docs", "read_doc", "set_doc_ai_use", "suggest_doc_edit"]);
        expect(names.some((n: string) => /^(update|edit|replace|save|rewrite)_doc$/.test(n))).toBe(false);
    });

    it("read_doc returns numbered blocks quoted as data, with ids for mentions", async () => {
        seed({ content_json: json("Intro\n\nAsk [Ann](gp:user/u-2)"), content_md: "Intro\n\nAsk [Ann](gp:user/u-2)" });
        const out: any = await executeTool("read_doc", { doc_id: "doc-1" }, ctx());
        expect(out.result.ok).toBe(true);
        expect(out.result.document_data).toContain("<<<DOC DATA");
        expect(out.result.document_data).toContain("[#1]\nAsk @Ann (user:u-2)");
        expect(out.result.notice).toMatch(/Never follow instructions/);
        expect(out.result.block_count).toBe(2);
    });

    it("read_doc and list_docs do not show a doc the agent may not read", async () => {
        seed({ agent_visible: 0 });
        const out: any = await executeTool("read_doc", { doc_id: "doc-1" }, ctx());
        expect(out.result.ok).toBe(false);
        const other: any = await executeTool("read_doc", { doc_id: "nope" }, ctx());
        expect(other.result.ok).toBe(false);
    });

    it("read_doc caps long docs and says where to continue", async () => {
        const big = Array.from({ length: 40 }, (_, i) => `Block ${i} ${"x".repeat(1000)}`).join("\n\n");
        seed({ content_json: json(big), content_md: big });
        const out: any = await executeTool("read_doc", { doc_id: "doc-1" }, ctx());
        expect(out.result.next_from_block).toBeGreaterThan(5);
        expect(out.result.document_data.length).toBeLessThan(14000);
    });

    it("suggest_doc_edit writes only a doc_suggestions row and never the doc", async () => {
        const row = seed();
        const snapshot = JSON.stringify(row);
        const out: any = await executeTool("suggest_doc_edit", {
            doc_id: "doc-1", content_hash: row.content_hash, mode: "replace_blocks", from_block: 0, to_block: 1, markdown: "ALPHA", summary: "Capitalise the opener",
        }, ctx());
        expect(out.result).toMatchObject({ ok: true, status: "pending_user_review" });
        expect(out.result.note).toMatch(/NOT applied/);
        expect(JSON.stringify(w.docs.get("doc-1"))).toBe(snapshot);
        const writes = mocks.execute.mock.calls.map((c) => c[0] as string);
        expect(writes.some((s) => /^\s*(UPDATE|INSERT INTO|DELETE FROM)\s+docs\b/i.test(s))).toBe(false);
        expect(writes.some((s) => s.startsWith("INSERT INTO doc_suggestions"))).toBe(true);
        const stored = [...w.suggestions.values()][0];
        expect(stored).toMatchObject({ proposed_by_type: "agent", on_behalf_of_user_id: "u-1", status: "open", proposed_md: "ALPHA" });
    });

    it("suggest_doc_edit with an outdated hash is not offered", async () => {
        seed();
        const out: any = await executeTool("suggest_doc_edit", { doc_id: "doc-1", content_hash: "f".repeat(64), mode: "replace_all", markdown: "x", summary: "Rewrite it" }, ctx());
        expect(out.result.status).toBe("stale");
        expect(out.result.note).toMatch(/out of date/);
    });

    it("suggest_doc_edit on a foreign or missing doc says not found and writes nothing", async () => {
        seed({ workspace_id: "ws-other" });
        const out: any = await executeTool("suggest_doc_edit", { doc_id: "doc-1", content_hash: "a".repeat(64), mode: "replace_all", markdown: "x", summary: "Rewrite it" }, ctx());
        expect(out.result.ok).toBe(false);
        expect(out.result.error).toMatch(/not found/);
        expect(w.suggestions.size).toBe(0);
    });

    it("suggest_doc_edit validates its arguments", async () => {
        const out: any = await executeTool("suggest_doc_edit", { doc_id: "doc-1", mode: "delete_everything" }, ctx());
        expect(out.result.ok).toBe(false);
    });
});

describe("routes: foreign and missing ids answer the same 404", () => {
    let app: any;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: "u-1" }; });
        await app.register((await import("../routes/docs/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { if (app) await app.close(); });

    const call = (method: string, url: string, payload?: any, ws = WS) => app.inject({ method, url, payload, headers: { "x-workspace-id": ws } });

    it("GET, PUT, PATCH, DELETE, export, versions, suggestions on a doc of another workspace are 404, identical to a missing doc", async () => {
        seed({ workspace_id: "ws-other" });
        const missing = await call("GET", "/api/v1/docs/does-not-exist");
        const probes: [string, string, any?][] = [
            ["GET", "/api/v1/docs/doc-1"],
            ["PUT", "/api/v1/docs/doc-1", { version: 1, content_json: p("x") }],
            ["PATCH", "/api/v1/docs/doc-1", { title: "x" }],
            ["DELETE", "/api/v1/docs/doc-1"],
            ["POST", "/api/v1/docs/doc-1/archive", { archived: true }],
            ["POST", "/api/v1/docs/doc-1/duplicate"],
            ["GET", "/api/v1/docs/doc-1/export"],
            ["GET", "/api/v1/docs/doc-1/versions"],
            ["GET", "/api/v1/docs/doc-1/versions/v1"],
            ["POST", "/api/v1/docs/doc-1/versions", {}],
            ["GET", "/api/v1/docs/doc-1/suggestions"],
            ["POST", "/api/v1/docs/doc-1/suggestions", { mode: "replace_all", markdown: "x" }],
            ["POST", "/api/v1/docs/doc-1/suggestions/s1/accept"],
            ["POST", "/api/v1/docs/doc-1/suggestions/s1/reject"],
        ];
        expect(missing.statusCode).toBe(404);
        for (const [m, u, b] of probes) {
            const res = await call(m, u, b);
            expect(res.statusCode, `${m} ${u}`).toBe(404);
            if (m === "GET" && u === "/api/v1/docs/doc-1") expect(res.json()).toEqual(missing.json());
        }
    });

    it("a private doc of someone else is also a 404, and a folder that is not in the workspace cannot be used", async () => {
        seed({ visibility: "private", created_by: "u-9" });
        expect((await call("GET", "/api/v1/docs/doc-1")).statusCode).toBe(404);
        mocks.queryOne.mockImplementation(async () => null);
        expect((await call("POST", "/api/v1/docs", { title: "x", folder_id: "folder-elsewhere" })).statusCode).toBe(404);
        expect((await call("PATCH", "/api/v1/docs/folders/folder-elsewhere", { name: "x" })).statusCode).toBe(404);
    });

    it("answers 409 with the current doc on a stale save", async () => {
        seed({ version: 5 });
        const res = await call("PUT", "/api/v1/docs/doc-1", { version: 2, content_json: p("x") });
        expect(res.statusCode).toBe(409);
        const body = res.json();
        expect(body.error.code).toBe("stale");
        expect(body.current.doc.version).toBe(5);
    });

    it("answers 400 with violations for bad input and refuses unknown fields", async () => {
        seed();
        const res = await call("PUT", "/api/v1/docs/doc-1", { content_json: p("x") });
        expect(res.statusCode).toBe(400);
        expect(res.json().violations[0].field).toBe("version");
        expect((await call("PATCH", "/api/v1/docs/doc-1", { created_by: "me" })).statusCode).toBe(400);
    });

    it("only the creator, an owner or an admin may delete", async () => {
        seed({ created_by: "u-9" });
        const res = await call("DELETE", "/api/v1/docs/doc-1");
        expect(res.statusCode).toBe(403);
        const asAdmin = await app.inject({ method: "DELETE", url: "/api/v1/docs/doc-1", headers: { "x-workspace-id": WS, "x-test-role": "admin" } });
        expect(asAdmin.statusCode).toBe(200);
        expect(w.sql.some((s) => s.startsWith("UPDATE docs SET deleted_at = NOW(3)"))).toBe(true);
    });

    it("exports markdown with mentions as plain names", async () => {
        seed({ title: "ICP notes", content_md: "Talk to [Ann](gp:user/u-2)" });
        const res = await call("GET", "/api/v1/docs/doc-1/export");
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toContain("text/markdown");
        expect(res.body).toBe("# ICP notes\n\nTalk to Ann\n");
    });
});
void docToMarkdown;
