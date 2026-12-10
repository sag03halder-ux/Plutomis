/**
 * retrieveKnowledge with a mocked database and mocked Cloudflare (fetch returns the real Workers AI and Vectorize v2
 * response shapes): the workspace filter and the campaign's document ids are in the request, the fallback keeps only
 * proven vectors, legacy vectors are dropped, text comes from the database, `unknown` is set under the threshold,
 * internal text is never quotable, lead attachments are excluded in SQL. Real-database runs: bot-realdb.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), loadEffective: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: vi.fn() }));
vi.mock("../services/bot/config.service.js", () => ({ loadEffective: mocks.loadEffective }));

const WS = "ws-A";
const embedding = new Array(384).fill(0.01);
const calls: { url: string; body: any }[] = [];
let vectorHandler: (body: any) => any[] | Response = () => [];

const source = (source_type: string, source_id: string, classification = "shareable") => ({ source_type, source_id, classification, classified: true, origin: "workspace" });
function effective(sources: any[], pricing = "handoff", mode = "inherit") {
    mocks.loadEffective.mockResolvedValue({ sources, fields: { knowledge_mode: { value: mode }, pricing_policy: { value: pricing } } });
}
let tables: Record<string, any[]> = {};
beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    vectorHandler = () => [];
    tables = {};
    process.env.CF_VECTORIZE_INDEX_NAME = "idx";
    process.env.CF_ACCOUNT_ID = "acct";
    process.env.CF_API_TOKEN = "tok";
    mocks.query.mockImplementation(async (sql: string, params: any[]) => {
        calls.push({ url: "sql", body: { sql, params } });
        if (sql.includes("FROM storage_objects")) return (tables.storage ?? []).filter((r) => r.workspace_id === params[0] && params.includes(r.file_id)).map((r) => ({ file_id: r.file_id }));
        if (sql.includes("FROM sop_chunks")) return (tables.sop ?? []).filter((r) => r.workspace_id === params[0]);
        if (sql.includes("FROM docs")) return (tables.docs ?? []).filter((r) => r.workspace_id === params[0]);
        if (sql.includes("FROM file_chunks")) return (tables.files ?? []).filter((r) => r.workspace_id === params[0]);
        if (sql.includes("FROM bot_knowledge_items")) return (tables.items ?? []).filter((r) => r.workspace_id === params[0]);
        return [];
    });
    vi.stubGlobal("fetch", vi.fn(async (url: any, init: any) => {
        const body = init?.body ? JSON.parse(init.body) : null;
        calls.push({ url: String(url), body });
        if (String(url).includes("/ai/run/")) return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: { shape: [1, 384], data: [embedding] } }));
        const out = vectorHandler(body);
        if (out instanceof Response) return out;
        return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: { count: out.length, matches: out } }));
    }));
});
afterEach(() => vi.unstubAllGlobals());

const { retrieveKnowledge, lexicalScore, queryTerms, splitMarkdownSections, checkVectorizeMetadataIndexes } = await import("../services/bot/retrieval.service.js");
const ask = (q: string, extra: any = {}) => retrieveKnowledge({ workspaceId: WS, campaignId: "camp-1", query: q, ...extra });
const vectorQueries = () => calls.filter((c) => c.url.endsWith("/query")).map((c) => c.body);
const sopRow = (doc: string, idx: number, text: string, ws = WS) => ({ workspace_id: ws, document_id: doc, chunk_index: idx, text, document_name: `${doc} name` });
const match = (doc: string, idx: number, score: number, ws: string | null = WS) => ({ id: `${doc}_${idx}`, score, metadata: { ...(ws ? { workspaceId: ws } : {}), document_id: doc, chunk_index: idx, text: "TRUNCATED" } });

describe("SOP documents over Cloudflare", () => {
    beforeEach(() => {
        effective([source("sop_document", "sop-a"), source("sop_document", "sop-b")]);
        tables.storage = [{ workspace_id: WS, file_id: "sop-a" }, { workspace_id: WS, file_id: "sop-b" }];
        tables.sop = [sopRow("sop-a", 0, "Onboarding takes two weeks."), sopRow("sop-b", 3, "Enterprise gets a success manager.")];
    });

    it("sends the workspace filter and the selected document ids, and returns the database text", async () => {
        vectorHandler = () => [match("sop-a", 0, 0.8)];
        const res = await ask("How long does onboarding take?");
        const q = vectorQueries()[0];
        expect(q.filter.workspaceId).toEqual({ $eq: WS });
        expect(q.filter.document_id).toEqual({ $in: ["sop-a", "sop-b"] });
        expect(res.chunks).toHaveLength(1);
        expect(res.chunks[0]).toMatchObject({ source_type: "sop_document", source_id: "sop-a", text: "Onboarding takes two weeks.", score: 0.8, classification: "shareable", quotable: true });
        expect(JSON.stringify(res)).not.toContain("TRUNCATED");
        expect(res.unknown).toBe(false);
        // the chunk text was read with the workspace
        const textQuery = calls.find((c) => c.body?.sql?.includes("FROM sop_chunks"))!;
        expect(textQuery.body.params[0]).toBe(WS);
    });

    it("a campaign's document set narrows the filter", async () => {
        effective([source("sop_document", "sop-b")], "handoff", "replace");
        vectorHandler = () => [match("sop-b", 3, 0.9)];
        await ask("Do enterprise customers get a manager?");
        expect(vectorQueries()[0].filter.document_id).toEqual({ $in: ["sop-b"] });
    });

    it("documents that are no longer this workspace's are not queried", async () => {
        tables.storage = [{ workspace_id: "other", file_id: "sop-a" }, { workspace_id: WS, file_id: "sop-b" }];
        vectorHandler = () => [];
        await ask("How long does onboarding take?");
        expect(vectorQueries()[0].filter.document_id).toEqual({ $in: ["sop-b"] });
    });

    it("fallback only for vectors proven to belong to the caller; legacy vectors without a workspace tag are dropped", async () => {
        vectorHandler = (body) => (body.filter ? [] : [match("sop-a", 0, 0.7, null), match("sop-a", 0, 0.99, "ws-B"), match("sop-x", 0, 0.99), match("sop-b", 3, 0.75)]);
        const res = await ask("Does enterprise get a success manager?");
        expect(vectorQueries()).toHaveLength(2);
        expect(vectorQueries()[1].filter).toBeUndefined(); // the over-fetch
        expect(vectorQueries()[1].topK).toBe(50);
        expect(res.chunks.map((c) => `${c.source_id}#${c.ref}`)).toEqual(["sop-b#3"]);
        expect(res.warnings).toContain("legacy_vectors_dropped");
    });

    it("a failed filtered query skips SOP and never queries globally", async () => {
        vectorHandler = (body) => (body.filter ? new Response("boom", { status: 500 }) : [match("sop-a", 0, 0.9)]);
        const res = await ask("How long does onboarding take?");
        expect(vectorQueries()).toHaveLength(1);
        expect(res.chunks).toEqual([]);
        expect(res.unknown).toBe(true);
        expect(res.warnings).toContain("vector_query_failed");
    });

    it("drops vectors below the threshold, foreign vectors in a filtered answer, and chunks with no database row", async () => {
        vectorHandler = () => [match("sop-a", 0, 0.4), match("sop-a", 9, 0.9), match("sop-a", 0, 0.9, "ws-B")];
        const res = await ask("How long does onboarding take?");
        expect(res.chunks).toEqual([]);
        expect(res.unknown).toBe(true);
        expect(res.warnings).toContain("vector_filter_not_applied");
    });

    it("tells the caller when Cloudflare is not configured and still answers from the database", async () => {
        delete process.env.CF_API_TOKEN;
        effective([source("sop_document", "sop-a"), source("faq", "i1")]);
        tables.items = [{ id: "i1", workspace_id: WS, kind: "faq", title: "How long does onboarding take?", body: "Two weeks.", amount_text: null, quote_allowed: 0 }];
        const res = await ask("How long does onboarding take?");
        expect(res.warnings).toContain("cloudflare_not_configured");
        expect(res.chunks[0].source_type).toBe("faq");
    });
});

describe("database sources", () => {
    it("items: classes, the unknown flag, internal never quotable, pricing amounts only when allowed", async () => {
        effective([source("faq", "f1"), source("objection", "o1", "internal"), source("pricing_item", "p1")], "handoff");
        tables.items = [
            { id: "f1", workspace_id: WS, kind: "faq", title: "Do you integrate with HubSpot?", body: "Yes, through our native HubSpot integration.", amount_text: null, quote_allowed: 0 },
            { id: "o1", workspace_id: WS, kind: "objection", title: "Your price is too high", body: "Never discount, ask about budget.", amount_text: null, quote_allowed: 0 },
            { id: "p1", workspace_id: WS, kind: "pricing_item", title: "Pro plan", body: "Ten seats included.", amount_text: "USD 99", quote_allowed: 1 },
        ];
        const faq = await ask("Do you integrate with HubSpot?");
        expect(faq.chunks[0]).toMatchObject({ source_type: "faq", quotable: true });
        const obj = await ask("Your price is too high");
        expect(obj.chunks[0]).toMatchObject({ source_type: "objection", classification: "internal", quotable: false });
        const price = await ask("What does the Pro plan include with ten seats?");
        expect(price.chunks[0].text).not.toContain("USD 99"); // policy is handoff
        effective([source("pricing_item", "p1")], "quote_allowed");
        expect((await ask("What does the Pro plan include with ten seats?")).chunks[0].text).toContain("USD 99");
        const nothing = await ask("Do you sponsor football clubs?");
        expect(nothing).toMatchObject({ chunks: [], unknown: true });
    });

    it("an unclassified source (internal by default) is returned but never quotable", async () => {
        effective([source("faq", "f1", "internal")]);
        tables.items = [{ id: "f1", workspace_id: WS, kind: "faq", title: "Refund window", body: "Thirty days.", amount_text: null, quote_allowed: 0 }];
        const res = await ask("What is the refund window?");
        expect(res.chunks[0]).toMatchObject({ classification: "internal", quotable: false });
    });

    it("docs are split by heading and scored; files exclude lead attachments in SQL", async () => {
        effective([source("doc", "d1"), source("file", "fl1")]);
        tables.docs = [{ workspace_id: WS, id: "d1", title: "How we sell", content_md: "# How we sell\n\n## Refund policy\n\nRefunds within 30 days.\n\n## Security\n\nSOC 2 compliant." }];
        tables.files = [{ workspace_id: WS, file_id: "fl1", chunk_index: 2, text: "Acme reduced hiring time by forty percent.", name: "Case study.pdf" }];
        const refund = await ask("What is the refund policy?");
        expect(refund.chunks[0]).toMatchObject({ source_type: "doc", source_id: "d1" });
        expect(refund.chunks[0].title).toBe("How we sell > How we sell > Refund policy");
        const file = await ask("Did Acme reduce hiring time?");
        expect(file.chunks[0]).toMatchObject({ source_type: "file", source_id: "fl1", ref: "2" });
        const fileSql = calls.find((c) => c.body?.sql?.includes("FROM file_chunks"))!.body;
        expect(fileSql.sql).toContain("f.lead_id IS NULL");
        expect(fileSql.sql).toContain("f.source IN (?,?)");
        expect(fileSql.params).toEqual([WS, "upload", "agent", "fl1"]);
        const docSql = calls.find((c) => c.body?.sql?.includes("FROM docs"))!.body;
        expect(docSql.sql).toContain("visibility = 'workspace'");
        expect(docSql.sql).toContain("agent_visible = 1");
        expect(docSql.params[0]).toBe(WS);
    });

    it("no sources, an empty query or only stop words is unknown without any call to Cloudflare", async () => {
        effective([]);
        expect(await ask("refund policy")).toMatchObject({ unknown: true, warnings: ["no_knowledge_sources"] });
        effective([source("sop_document", "sop-a")]);
        expect((await ask("the and of")).unknown).toBe(true);
        expect(calls.filter((c) => c.url !== "sql")).toHaveLength(0);
    });

    it("topK caps the result and the tenant is always the first SQL parameter", async () => {
        effective([source("faq", "a"), source("faq", "b"), source("faq", "c")]);
        tables.items = ["a", "b", "c"].map((id) => ({ id, workspace_id: WS, kind: "faq", title: `Refund question ${id}`, body: "Refund within thirty days.", amount_text: null, quote_allowed: 0 }));
        const res = await ask("refund question", { topK: 2 });
        expect(res.chunks).toHaveLength(2);
        for (const c of calls.filter((x) => x.url === "sql")) expect(c.body.params[0]).toBe(WS);
    });
});

describe("pure helpers", () => {
    it("scores coverage of the query terms, with extra weight on the title", () => {
        const terms = queryTerms("What is your refund policy?");
        expect(terms).toEqual(["refund", "policy"]);
        expect(lexicalScore(terms, "Refund policy", "Refunds within 30 days")).toBeGreaterThan(0.9);
        expect(lexicalScore(terms, "Security", "SOC 2")).toBe(0);
        expect(lexicalScore([], "a", "b")).toBe(0);
    });
    it("splits markdown by heading path and long sections by paragraph", () => {
        const s = splitMarkdownSections("# A\n\nintro\n\n## B\n\nbody b\n\n### C\n\nbody c");
        expect(s.map((x) => x.path)).toEqual(["A", "A > B", "A > B > C"]);
        const long = splitMarkdownSections(`# Big\n\n${"word ".repeat(600)}`, 500);
        expect(long.length).toBeGreaterThan(3);
        expect(long.every((x) => x.text.length <= 500)).toBe(true);
    });
});

describe("checkVectorizeMetadataIndexes", () => {
    it("reports not configured without calling anything", async () => {
        delete process.env.CF_API_TOKEN;
        const f = vi.fn();
        expect(await checkVectorizeMetadataIndexes(f as any)).toMatchObject({ configured: false, ok: false });
        expect(f).not.toHaveBeenCalled();
    });
    it("lists the indexes with a GET and probes with a query; nothing else is called", async () => {
        const f = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/list") ? { success: true, result: { metadataIndexes: [{ propertyName: "workspaceId", indexType: "string" }] } } : { success: true, result: { count: 0, matches: [] } })));
        const check = await checkVectorizeMetadataIndexes(f as any);
        expect(f.mock.calls.map((c: any) => [c[1].method, String(c[0]).split("/indexes/idx")[1]])).toEqual([["GET", "/metadata_index/list"], ["POST", "/query"]]);
        expect(check.missing_required).toEqual(["document_id"]);
        expect(check.ok).toBe(false);
        expect(check.probe).toEqual({ accepted: true, matches: 0, filter_applied: true });
    });
});
