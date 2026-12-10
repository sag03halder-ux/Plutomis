/**
 * SOP RAG tenancy: the workspace filter travels inside the Vectorize query; the in-memory fallback only keeps vectors
 * that are provably the caller's. And the indexer now writes sop_chunks (it never passed the db argument before).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.CF_ACCOUNT_ID = "acct";
process.env.CF_API_TOKEN = "tok";
process.env.CF_VECTORIZE_INDEX_NAME = "idx";

const db = vi.hoisted(() => ({ execute: vi.fn(), queryOne: vi.fn(), query: vi.fn() }));
vi.mock("@plutomis/db", () => ({ execute: db.execute, queryOne: db.queryOne, query: db.query, getPool: vi.fn(() => ({})) }));

import { getSOPContext, buildAndStoreSOPVectors } from "../services/sop/rag.js";

const WS = "ws-a";
const DOC = "doc-1";
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const match = (meta: Record<string, unknown>) => ({ id: `${meta.document_id}_0`, metadata: { document_name: "SOP", text: `chunk of ${meta.document_id} ${meta.workspaceId ?? "legacy"}`, ...meta } });

let queries: any[];
let script: (body: any) => Response | Promise<Response>;
const realFetch = globalThis.fetch;

beforeEach(() => {
    queries = [];
    db.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
    db.queryOne.mockReset().mockResolvedValue(null);
    globalThis.fetch = vi.fn(async (url: any, init: any) => {
        const u = String(url);
        if (u.includes("/ai/run/")) return Response.json({ success: true, result: { data: [Array(384).fill(0.1)] } });
        if (u.includes("/query")) {
            const body = JSON.parse(init.body);
            queries.push(body);
            return script(body);
        }
        if (u.includes("/insert")) return Response.json({});
        return realFetch(url, init);
    }) as any;
});

const ask = () => getSOPContext([], "what is the refund policy here", [DOC], log, null, "camp-1", WS);
const reply = (matches: any[]) => Response.json({ result: { matches } });

describe("getSOPContext", () => {
    it("filters by workspace and document inside the query, and asks for the real top K, not a global top 50", async () => {
        script = () => reply([match({ document_id: DOC, workspaceId: WS })]);
        const out = await ask();
        expect(queries).toHaveLength(1);
        expect(queries[0].filter).toEqual({ document_id: { $in: [DOC] }, workspaceId: { $eq: WS } });
        expect(queries[0].topK).toBe(5);
        expect(out).toContain("chunk of doc-1 ws-a");
    });

    it("falls back to an over-fetch when the filtered query finds nothing, and never uses another tenant's vector", async () => {
        script = (body) =>
            body.filter
                ? reply([])
                : reply([
                      match({ document_id: DOC, workspaceId: "ws-other" }), // same document id, other tenant
                      match({ document_id: DOC, workspaceId: WS }),
                      match({ document_id: "unrelated", workspaceId: WS }),
                  ]);
        const out = await ask();
        expect(queries).toHaveLength(2);
        expect(queries[1].filter).toBeUndefined();
        expect(queries[1].topK).toBe(50);
        expect(out).toContain("ws-a");
        expect(out).not.toContain("ws-other");
        expect(out).not.toContain("unrelated");
    });

    it("a legacy vector with no workspace in its metadata is used only if the ownership record says the workspace owns it", async () => {
        script = (body) => (body.filter ? reply([]) : reply([match({ document_id: DOC })]));
        db.queryOne.mockResolvedValue(null);
        expect(await ask()).toBeNull();
        db.queryOne.mockResolvedValue({ workspace_id: WS });
        expect(await ask()).toContain("chunk of doc-1 legacy");
        db.queryOne.mockResolvedValue({ workspace_id: "ws-other" });
        expect(await ask()).toBeNull();
    });

    it("a filtered query that errors (no metadata index yet) uses the same safe fallback", async () => {
        script = (body) => (body.filter ? new Response("bad filter", { status: 400 }) : reply([match({ document_id: DOC, workspaceId: WS })]));
        expect(await ask()).toContain("ws-a");
        expect(log.warn).toHaveBeenCalled();
    });

    it("returns null when nothing matches anywhere", async () => {
        script = () => reply([]);
        expect(await ask()).toBeNull();
    });
});

describe("buildAndStoreSOPVectors writes sop_chunks", () => {
    const input = { fileId: DOC, fileName: "SOP.pdf", plainText: "Refunds are issued within 14 days. ".repeat(60), workspaceId: WS };
    it("inserts one row per chunk with the workspace, without needing a db argument", async () => {
        script = () => reply([]);
        const out = await buildAndStoreSOPVectors(input, log);
        const inserts = db.execute.mock.calls.filter((c) => String(c[0]).includes("INSERT INTO sop_chunks"));
        expect(inserts).toHaveLength(out.chunks);
        expect(String(inserts[0]![0])).toContain("workspace_id");
        expect(inserts[0]![1]).toContain(WS);
        expect(inserts[0]![1][0]).toBe(DOC);
    });
    it("stores the workspace in the vector metadata so the query filter can see it", async () => {
        script = () => reply([]);
        await buildAndStoreSOPVectors(input, log);
        const insertCall = (globalThis.fetch as any).mock.calls.find((c: any[]) => String(c[0]).includes("/insert"));
        const first = JSON.parse(String(insertCall[1].body).split("\n")[0]);
        expect(first.metadata.workspaceId).toBe(WS);
    });
    it("a failing sop_chunks insert (migration 37 not applied yet) does not fail the indexing", async () => {
        script = () => reply([]);
        db.execute.mockRejectedValue(new Error("Unknown column 'workspace_id'"));
        await expect(buildAndStoreSOPVectors(input, log)).resolves.toMatchObject({ document_id: DOC });
    });
});
