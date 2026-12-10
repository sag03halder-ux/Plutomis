/**
 * /api/v1/funding/raise (mocked database): the flag (off is a 404 as if the routes did not exist; status is never gated), the envelope, validation answers
 * 400 with violations before any write, a viewer cannot write, a target that is not in the workspace is the shared 404, no profile gives empty matches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({}) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: "ws-1", role: request.headers["x-test-role"] ?? "owner" };
    },
}));
vi.mock("../lib/tenant-references.js", () => ({ hideForeignReferencesOnRoutes: () => {}, findForeignReference: async () => null, mismatchedWorkspaceIds: () => [] }));

import fundingRaiseRoutes from "../routes/funding-raise/index.js";

const B = "/api/v1/funding/raise";
async function app() {
    const fastify: any = Fastify();
    fastify.decorate("authenticate", async (request: any) => {
        request.auth = { userId: "u-1" };
    });
    await fastify.register(fundingRaiseRoutes);
    return fastify;
}

const OLD = { ...process.env };
beforeEach(() => {
    process.env.FUNDING_SUITE = "on";
    delete process.env.FUNDING_SUITE_WORKSPACES;
    mocks.execute.mockReset();
    mocks.queryOne.mockReset().mockResolvedValue(null);
    mocks.query.mockReset().mockResolvedValue([]);
});
afterEach(() => {
    process.env = { ...OLD };
});

describe("flag", () => {
    it("off: every route is a 404 not_found and nothing is queried; status answers enabled false", async () => {
        delete process.env.FUNDING_SUITE;
        const f = await app();
        for (const [method, url] of [["GET", "/profile"], ["PUT", "/profile"], ["GET", "/matches"], ["POST", "/targets"], ["GET", "/targets"], ["PATCH", "/targets/x"], ["DELETE", "/targets/x"], ["GET", "/funnel-cuts"], ["GET", "/board"], ["GET", "/summary"]] as const) {
            const res = await f.inject({ method, url: `${B}${url}`, payload: method === "GET" || method === "DELETE" ? undefined : {} });
            expect(res.statusCode, `${method} ${url}`).toBe(404);
            expect(res.json()).toEqual({ success: false, error: { code: "not_found", message: "Not found" } });
        }
        expect(mocks.query).not.toHaveBeenCalled();
        expect(mocks.queryOne).not.toHaveBeenCalled();
        expect(mocks.execute).not.toHaveBeenCalled();
        const status = await f.inject({ method: "GET", url: `${B}/status` });
        expect(status.json()).toEqual({ success: true, data: { enabled: false } });
    });
    it("on for listed workspaces only", async () => {
        delete process.env.FUNDING_SUITE;
        process.env.FUNDING_SUITE_WORKSPACES = "ws-9, ws-1";
        const f = await app();
        expect((await f.inject({ method: "GET", url: `${B}/status` })).json().data.enabled).toBe(true);
        expect((await f.inject({ method: "GET", url: `${B}/profile` })).statusCode).toBe(200);
        process.env.FUNDING_SUITE_WORKSPACES = "ws-9";
        expect((await f.inject({ method: "GET", url: `${B}/profile` })).statusCode).toBe(404);
    });
});

describe("profile", () => {
    it("GET answers the default profile, the empty business prefill and what is missing", async () => {
        const f = await app();
        const res = await f.inject({ method: "GET", url: `${B}/profile` });
        expect(res.statusCode).toBe(200);
        const d = res.json().data;
        expect(res.json().success).toBe(true);
        expect(d.profile).toMatchObject({ saved: false, status: "planning", sectors: [], revision: 0, round_stage: null, geography: { company_country: null, operate_in: [], open_to: [] } });
        expect(d.business).toEqual({ what_we_do: null, offer: null, proof_points: [], competitors: [] });
        expect(d.missing).toEqual(["round_name", "sectors", "target_usd", "geography"]);
    });
    it("PUT rejects bad bodies with 400 and violations before any write", async () => {
        const f = await app();
        for (const body of [{ bogus: 1 }, { status: "open" }, { sectors: ["x"] }, { deck_url: "http://x.example" }, { target_usd: "lots" }]) {
            const res = await f.inject({ method: "PUT", url: `${B}/profile`, payload: body });
            expect(res.statusCode, JSON.stringify(body)).toBe(400);
            expect(res.json().success).toBe(false);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("PUT merges: only the sent keys change, the workspace comes from the request", async () => {
        mocks.queryOne.mockResolvedValue({ workspace_id: "ws-1", round_name: "Seed", target_usd: 1_000_000, sectors: "fintech", status: "planning", revision: 2 });
        const f = await app();
        const res = await f.inject({ method: "PUT", url: `${B}/profile`, payload: { status: "live", workspace_id: "ws-evil" } });
        expect(res.statusCode).toBe(400); // workspace_id is not a profile key
        const ok = await f.inject({ method: "PUT", url: `${B}/profile`, payload: { status: "live" } });
        expect(ok.statusCode).toBe(200);
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(String(sql)).toContain("INSERT INTO raise_profiles");
        expect(params[0]).toBe("ws-1");
        expect(params[1]).toBe("Seed"); // kept
        expect(params[2]).toBe(1_000_000); // kept
        expect(params[5]).toBe("fintech"); // kept
        expect(params[14]).toBe("live"); // changed
    });
    it("a viewer can read but not write", async () => {
        const f = await app();
        expect((await f.inject({ method: "GET", url: `${B}/profile`, headers: { "x-test-role": "viewer" } })).statusCode).toBe(200);
        const res = await f.inject({ method: "PUT", url: `${B}/profile`, headers: { "x-test-role": "viewer" }, payload: { status: "live" } });
        expect(res.statusCode).toBe(403);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});

describe("matches", () => {
    it("validates the query", async () => {
        const f = await app();
        for (const q of ["tier=best", "limit=0", "limit=1001", "bogus=1", "stretch=maybe"]) expect((await f.inject({ method: "GET", url: `${B}/matches?${q}` })).statusCode, q).toBe(400);
    });
    it("a workspace with no profile gets no items and the list of what to fill in", async () => {
        const f = await app();
        const res = await f.inject({ method: "GET", url: `${B}/matches?stretch=1` });
        expect(res.json()).toEqual({ success: true, data: { status: "ready", progress: { done: 0, total: 0 }, items: [], next_cursor: null, total: 0, counts: { strong: 0, good: 0, stretch: 0 }, missing: ["round_name", "sectors", "target_usd", "geography"] } });
    });
    it("a bad cursor is a 400", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => (String(sql).includes("raise_profiles") ? { round_name: "Seed", sectors: "fintech", status: "planning" } : null));
        const f = await app();
        const res = await f.inject({ method: "GET", url: `${B}/matches?cursor=zzz` });
        expect(res.statusCode).toBe(400);
    });
});

describe("targets", () => {
    it("validates bodies: strict, ids, stages, reasons, at least one field", async () => {
        const f = await app();
        for (const [method, url, body] of [
            ["POST", "/targets", {}], ["POST", "/targets", { fund_id: "f", source: "list" }], ["POST", "/targets", { fund_id: "f", x: 1 }],
            ["PATCH", "/targets/t1", {}], ["PATCH", "/targets/t1", { stage: "won" }], ["PATCH", "/targets/t1", { pass_reason: "rude" }], ["PATCH", "/targets/t1", { warm_intro_asked: "yes" }], ["PATCH", "/targets/t1", { notes: "x".repeat(2001) }],
        ] as const) {
            expect((await f.inject({ method, url: `${B}${url}`, payload: body })).statusCode, `${method} ${url} ${JSON.stringify(body)}`).toBe(400);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
        expect((await f.inject({ method: "GET", url: `${B}/targets?stage=won` })).statusCode).toBe(400);
    });
    it("a target that is not in this workspace is the shared 404 (patch, undo, delete)", async () => {
        const f = await app();
        for (const [method, url, body] of [["PATCH", "/targets/other", { notes: "x" }], ["POST", "/targets/other/undo-stage", {}], ["DELETE", "/targets/other", undefined]] as const) {
            const res = await f.inject({ method, url: `${B}${url}`, payload: body });
            expect(res.statusCode, `${method} ${url}`).toBe(404);
            expect(res.json()).toEqual({ success: false, error: { code: "not_found", message: "Target not found" } });
        }
        const sql = String(mocks.queryOne.mock.calls[0][0]);
        expect(sql).toContain("workspace_id = ?");
        expect(mocks.queryOne.mock.calls[0][1]).toEqual(["other", "ws-1"]);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("adding an unknown fund is a 404; a viewer cannot add, patch or delete", async () => {
        const f = await app();
        expect((await f.inject({ method: "POST", url: `${B}/targets`, payload: { fund_id: "nope" } })).statusCode).toBe(404);
        const h = { "x-test-role": "viewer" };
        expect((await f.inject({ method: "POST", url: `${B}/targets`, headers: h, payload: { fund_id: "nope" } })).statusCode).toBe(403);
        expect((await f.inject({ method: "PATCH", url: `${B}/targets/t`, headers: h, payload: { notes: "x" } })).statusCode).toBe(403);
        expect((await f.inject({ method: "DELETE", url: `${B}/targets/t`, headers: h })).statusCode).toBe(403);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("lists nothing for a new workspace, and the funnel cuts are empty", async () => {
        const f = await app();
        expect((await f.inject({ method: "GET", url: `${B}/targets` })).json()).toEqual({ success: true, data: { items: [], next_cursor: null, total: 0 } });
        const cuts = (await f.inject({ method: "GET", url: `${B}/funnel-cuts` })).json().data;
        expect(cuts).toMatchObject({ total: 0, by_tier: [], by_fund_type: [], by_approach: [], by_pass_reason: [] });
        expect(cuts.by_stage).toHaveLength(7);
    });
});

describe("matches cursor schema", () => {
    it("accepts a real keyset cursor of the longest sort key (about 170 characters), rejects an absurd one", async () => {
        const { matchesQuery } = await import("../routes/funding-raise/index.js");
        const { encodeKeyCursor } = await import("../services/funding-raise/matching.js");
        const key = "0099999" + "x".repeat(113);                       // 120 characters, the column width
        const cursor = encodeKeyCursor(key);
        expect(cursor.length).toBeGreaterThan(100);                    // the old cap of 100 refused it, so page 2 of a long-named fund never loaded
        expect(matchesQuery.safeParse({ limit: 50, cursor }).success).toBe(true);
        expect(matchesQuery.safeParse({ limit: 50, cursor: "a".repeat(401) }).success).toBe(false);
    });
});

describe("board and summary (one request each)", () => {
    it("GET /board answers every stage in order, each with items, a total and a cursor, from ONE read of the targets", async () => {
        const f = await app();
        const res = await f.inject({ method: "GET", url: `${B}/board` });
        expect(res.statusCode).toBe(200);
        const data = res.json().data;
        expect(data.total).toBe(0);
        expect(data.columns.map((c: any) => c.stage)).toEqual(["added", "contacted", "replied", "intro_call", "partner_meeting", "term_sheet", "passed"]);
        for (const c of data.columns) expect(c).toEqual({ stage: c.stage, items: [], total: 0, next_cursor: null });
        // one read of the targets of the workspace (the per-column pages used to read them once per stage)
        const reads = mocks.query.mock.calls.filter((c) => String(c[0]).includes("FROM fundraising_targets"));
        expect(reads).toHaveLength(1);
        expect(reads[0][1][0]).toBe("ws-1");
    });
    it("GET /board validates its query: a big limit is clamped, an unknown key is a 400", async () => {
        const f = await app();
        expect((await f.inject({ method: "GET", url: `${B}/board?limit=500` })).statusCode).toBe(200);
        const bad = await f.inject({ method: "GET", url: `${B}/board?stage=added` });
        expect(bad.statusCode).toBe(400);
        expect(bad.json().error.code).toBeDefined();
        expect((await f.inject({ method: "GET", url: `${B}/board?limit=0` })).statusCode).toBe(400);
    });
    it("GET /summary answers the profile, the cuts, the deck, the match state and the templates flag of an empty workspace", async () => {
        const f = await app();
        const res = await f.inject({ method: "GET", url: `${B}/summary` });
        expect(res.statusCode).toBe(200);
        const d = res.json().data;
        expect(Object.keys(d).sort()).toEqual(["cuts", "deck", "matches", "profile", "templates_added"]);
        expect(d.profile.profile.saved).toBe(false);
        expect(d.profile.missing).toEqual(["round_name", "sectors", "target_usd", "geography"]);
        expect(d.cuts.total).toBe(0);
        expect(d.deck.deck).toBeNull();
        expect(d.deck.links).toEqual([]);
        expect(d.deck.limits.kinds).toEqual(["pdf", "pptx"]);
        expect(d.matches).toEqual({ state: "needs_profile", counts: null, progress: { done: 0, total: 0 } });
        expect(d.templates_added).toBe(false);
        // read only: an empty workspace starts nothing and writes nothing
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("GET /summary: the investor messages count only when all five are in the library", async () => {
        const f = await app();
        mocks.query.mockImplementation(async (sql: string) => (String(sql).includes("FROM message_templates") ? [{ n: "investor: connection note" }] : []));
        expect((await f.inject({ method: "GET", url: `${B}/summary` })).json().data.templates_added).toBe(false);
        const all = ["Investor: connection note", "Investor: first message after connecting", "Investor: follow-up after no reply", "Investor: email introduction", "Investor: after the call, thank you and next step"];
        mocks.query.mockImplementation(async (sql: string, params: any[]) => {
            if (!String(sql).includes("FROM message_templates")) return [];
            expect(params[0]).toBe("ws-1"); // the workspace of the request, never another
            return all.map((n) => ({ n: n.toLowerCase() }));
        });
        expect((await f.inject({ method: "GET", url: `${B}/summary` })).json().data.templates_added).toBe(true);
    });
});
