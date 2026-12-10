/**
 * Raise matches, the investor type filter (mocked database): the query is validated against the fund_type vocabulary (one value, a list, a repeated key),
 * the filter is applied in SQL next to the tier and stretch filters, the keyset cursor stays the same string whatever the filter is, and the totals and tier
 * counts are counted from the filtered rows. The real-database version is funding-raise-type-filter-realdb.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), status: { state: "ready", stage_pass_done: true, done: 9, total: 9, counts: { strong: 4, good: 3, stretch: 2 }, scored_for: "m1" } as any }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({}) }));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async (request: any) => { request.workspace = { id: "ws-1", role: "owner" }; } }));
vi.mock("../lib/tenant-references.js", () => ({ hideForeignReferencesOnRoutes: () => {}, findForeignReference: async () => null, mismatchedWorkspaceIds: () => [] }));
vi.mock("../services/funding-raise/profile.js", async (orig) => ({
    ...(await orig<any>()),
    loadProfile: async () => ({}), missingInputs: () => [], profileReady: () => true, matchProfileOf: () => ({}), loadBusiness: async () => ({ competitors: [] }),
}));
vi.mock("../services/funding-raise/scores.service.js", async (orig) => ({
    ...(await orig<any>()),
    currentScores: async () => ({ marker: { id: "m1", parts: "" }, status: mocks.status }),
}));

import fundingRaiseRoutes, { matchesQuery } from "../routes/funding-raise/index.js";
import { FUND_TYPES } from "../services/fundraising/funds.service.js";
import { listMatches, normalizeTypes } from "../services/funding-raise/matches.service.js";
import { encodeKeyCursor } from "../services/funding-raise/matching.js";

const B = "/api/v1/funding/raise";
async function app() {
    const fastify: any = Fastify();
    fastify.decorate("authenticate", async (request: any) => { request.auth = { userId: "u-1" }; });
    await fastify.register(fundingRaiseRoutes);
    return fastify;
}
const ctx = { workspaceId: "ws-1", userId: "u-1", role: "owner" };
const sk = (i: number) => `0080000${String(i).padStart(4, "0")}${"x".repeat(40)}`; // a real key is 7 digits and then 41 or more characters
const KEY = sk(7);
const CURSOR = encodeKeyCursor(KEY);

const OLD = { ...process.env };
beforeEach(() => {
    process.env.FUNDING_SUITE = "on";
    delete process.env.FUNDING_SUITE_WORKSPACES;
    mocks.execute.mockReset();
    mocks.queryOne.mockReset().mockResolvedValue(null);
    mocks.query.mockReset().mockResolvedValue([]);
    mocks.status = { state: "ready", stage_pass_done: true, done: 9, total: 9, counts: { strong: 4, good: 3, stretch: 2 }, scored_for: "m1" };
});
afterEach(() => { process.env = { ...OLD }; });

const sqls = () => mocks.query.mock.calls.map((c) => ({ sql: String(c[0]).replace(/\s+/g, " "), params: c[1] as any[] }));
const rowsQuery = () => sqls().find((q) => q.sql.includes("FROM raise_match_scores") && q.sql.includes("ORDER BY sort_key"))!;
const countQuery = () => sqls().find((q) => q.sql.includes("GROUP BY tier"));

describe("type in the query schema", () => {
    const ok = (q: object) => matchesQuery.safeParse(q);
    it("accepts one value, a comma list, a repeated key, and every value of the vocabulary", () => {
        expect(ok({ type: "vc" })).toMatchObject({ success: true, data: { type: ["vc"] } });
        expect(ok({ type: "angel_investor,vc" })).toMatchObject({ success: true, data: { type: ["vc", "angel_investor"] } }); // vocabulary order, stable
        expect(ok({ type: ["accelerator", "vc", "vc"] })).toMatchObject({ success: true, data: { type: ["vc", "accelerator"] } }); // no repeats
        for (const t of FUND_TYPES) expect(ok({ type: t }).success, t).toBe(true);
        expect(ok({ type: FUND_TYPES.join(",") }).success).toBe(true);
    });
    it("no type, or an empty one, is no filter", () => {
        expect(ok({})).toMatchObject({ success: true, data: {} });
        expect((ok({}) as any).data.type).toBeUndefined();
        expect((ok({ type: "" }) as any).data.type).toBeUndefined();
        expect((ok({ type: "  " }) as any).data.type).toBeUndefined();
    });
    it("refuses what is not in the fund_type vocabulary", () => {
        for (const t of ["unicorn", "VC", "vc,unicorn", "vc,,accelerator", ["vc", "nope"], "vc;drop", "1", "' OR 1=1 --"]) expect(ok({ type: t }).success, JSON.stringify(t)).toBe(false);
        expect(ok({ type: [] }).success).toBe(false);
        expect(ok({ type: { $ne: "vc" } }).success).toBe(false);
    });
    it("works together with tier, stretch, limit and cursor, and stays strict", () => {
        expect(ok({ type: "vc", tier: "strong", stretch: "1", limit: "50", cursor: CURSOR }).success).toBe(true);
        expect(ok({ type: "vc", other: "x" }).success).toBe(false);
    });
});

describe("GET /matches?type", () => {
    it("a bad type is a 400 with violations and nothing is queried", async () => {
        const f = await app();
        for (const q of ["type=unicorn", "type=vc,unicorn", "type=VC", "type=vc&type=nope"]) {
            const res = await f.inject({ method: "GET", url: `${B}/matches?${q}` });
            expect(res.statusCode, q).toBe(400);
            expect(res.json().success).toBe(false);
        }
        expect(mocks.query).not.toHaveBeenCalled();
    });
    it("one type, a comma list and a repeated key all reach the SQL as bound parameters", async () => {
        const f = await app();
        for (const [q, want] of [["type=angel_investor", ["angel_investor"]], ["type=accelerator,vc", ["vc", "accelerator"]], ["type=vc&type=accelerator", ["vc", "accelerator"]]] as const) {
            mocks.query.mockClear();
            const res = await f.inject({ method: "GET", url: `${B}/matches?${q}` });
            expect(res.statusCode, q).toBe(200);
            expect(rowsQuery().params.slice(2, 2 + want.length), q).toEqual(want);
            expect(rowsQuery().sql).not.toContain("angel_investor'"); // never spliced into the text
        }
    });
    it("a cursor made without a filter is still a position in the same order: accepted with a filter", async () => {
        const f = await app();
        const res = await f.inject({ method: "GET", url: `${B}/matches?type=vc&cursor=${CURSOR}` });
        expect(res.statusCode).toBe(200);
        expect(rowsQuery().params).toEqual(["ws-1", "m1", "vc", KEY]);
    });
    it("an invalid cursor is still a 400 under a filter, before any query", async () => {
        const f = await app();
        const res = await f.inject({ method: "GET", url: `${B}/matches?type=vc&cursor=zzz` });
        expect(res.statusCode).toBe(400);
        expect(mocks.query).not.toHaveBeenCalled();
    });
});

describe("listMatches with a type filter", () => {
    it("without a type: no subquery, no count query, the saved status counts (nothing changes)", async () => {
        const page = await listMatches(ctx, {});
        expect(rowsQuery().sql).not.toContain("vc_funds");
        expect(countQuery()).toBeUndefined();
        expect(page.counts).toEqual({ strong: 4, good: 3, stretch: 2 });
        expect(page.total).toBe(7);
    });
    it("adds the type to the WHERE next to shown, in the keyset order, keeping the index and the page size", async () => {
        await listMatches(ctx, { type: ["vc", "accelerator"], cursor: CURSOR });
        const q = rowsQuery();
        expect(q.sql).toContain("WHERE workspace_id = ? AND scored_for = ? AND shown = 1 AND fund_id IN (SELECT id FROM vc_funds WHERE fund_type IN (?,?)) AND sort_key > ? ORDER BY sort_key LIMIT 51");
        expect(q.sql).toContain("FORCE INDEX (rms_shown_idx)");
        expect(q.params).toEqual(["ws-1", "m1", "vc", "accelerator", KEY]);
    });
    it("with a tier and with stretch, the other filters and the right index are kept", async () => {
        await listMatches(ctx, { type: ["vc"], tier: "strong" });
        expect(rowsQuery().sql).toContain("tier = ? AND fund_id IN");
        expect(rowsQuery().sql).toContain("FORCE INDEX (rms_tier_idx)");
        expect(rowsQuery().params).toEqual(["ws-1", "m1", "strong", "vc"]);
        mocks.query.mockClear();
        await listMatches(ctx, { type: ["vc"], stretch: true });
        expect(rowsQuery().sql).not.toContain("shown = 1");
        expect(rowsQuery().sql).toContain("FORCE INDEX (rms_all_idx)");
    });
    it("clamps the page to 50 whatever the filter", async () => {
        await listMatches(ctx, { type: ["vc"], limit: 100 });
        expect(rowsQuery().sql).toContain("LIMIT 51");
    });
    it("counts and total follow the filter: counted from the filtered saved rows, by tier", async () => {
        mocks.query.mockImplementation(async (sql: string) => (String(sql).includes("GROUP BY tier") ? [{ tier: "strong", n: 1 }, { tier: "good", n: "2" }, { tier: "stretch", n: 5 }] : []));
        const def = await listMatches(ctx, { type: ["angel_investor"] });
        expect(def.counts).toEqual({ strong: 1, good: 2, stretch: 5 });
        expect(def.total).toBe(3);                                   // strong + good, the default view
        expect(countQuery()!.params).toEqual(["ws-1", "m1", "angel_investor"]);
        expect(countQuery()!.sql).toContain("fund_id IN (SELECT id FROM vc_funds WHERE fund_type IN (?))");
        expect((await listMatches(ctx, { type: ["angel_investor"], tier: "good" })).total).toBe(2);
        expect((await listMatches(ctx, { type: ["angel_investor"], tier: "stretch" })).total).toBe(5);
        expect((await listMatches(ctx, { type: ["angel_investor"], stretch: true })).total).toBe(8);
    });
    it("a type with no rows counts zero everywhere", async () => {
        const page = await listMatches(ctx, { type: ["government"] });
        expect(page).toMatchObject({ status: "ready", items: [], next_cursor: null, total: 0, counts: { strong: 0, good: 0, stretch: 0 } });
    });
    it("next_cursor is the same sort-key cursor with or without a filter (51 rows means a next page)", async () => {
        const rows = Array.from({ length: 51 }, (_, i) => ({ fund_id: `f${i}`, score: 80, tier: "strong", signals_used: "5 of 6", sort_key: sk(i), reasons_json: "[]", warnings_json: "[]", breakdown_json: "{}" }));
        mocks.query.mockImplementation(async (sql: string) => (String(sql).includes("ORDER BY sort_key") ? rows : []));
        const plain = await listMatches(ctx, {});
        const typed = await listMatches(ctx, { type: ["vc"] });
        expect(plain.next_cursor).toBe(encodeKeyCursor(sk(49)));  // the last of the 50 kept rows
        expect(typed.next_cursor).toBe(plain.next_cursor);
    });
    it("while the run is still scoring, the filter does not make an unfinished view look exact", async () => {
        mocks.status = { ...mocks.status, state: "scoring", stage_pass_done: true };
        expect((await listMatches(ctx, { type: ["vc"], stretch: true })).status).toBe("scoring");
        mocks.query.mockClear();
        expect((await listMatches(ctx, { type: ["vc"] })).status).toBe("ready");   // strong and good rows are all written
    });
    it("refuses a type outside the vocabulary when called directly", async () => {
        await expect(listMatches(ctx, { type: ["nope" as any] })).rejects.toMatchObject({ status: 400 });
        expect(normalizeTypes(undefined)).toBeNull();
        expect(normalizeTypes([])).toBeNull();
        expect(normalizeTypes(["accelerator", "vc", "vc"])).toEqual(["vc", "accelerator"]);
    });
});
