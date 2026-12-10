/**
 * The Funding suite's speed changes (mocked database): what is read, how often, and that the answers stay the same.
 *   - fund search: the count of a search is kept for a minute (per filter set, never across filters), the count and the page are read at the same time,
 *     a failed count is not kept, an import clears the cache;
 *   - facets: kept for five minutes, read once for many callers, a failure is not kept;
 *   - the competitor check of one target reads only that fund's portfolio rows;
 *   - a stage-filtered target list reads the people saved from funds ONCE per request (it used to read them for every batch of rows).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({}) }));

import { clearFundCaches, facets, searchFunds, COUNT_TTL_MS, FACETS_TTL_MS } from "../services/fundraising/funds.service.js";
import { competitorHitsFor } from "../services/funding-raise/match-data.js";

const counts = () => mocks.queryOne.mock.calls.filter((c) => String(c[0]).startsWith("SELECT COUNT(*) AS n FROM vc_funds f"));

beforeEach(() => {
    clearFundCaches();
    mocks.query.mockReset().mockResolvedValue([]);
    mocks.queryOne.mockReset().mockResolvedValue({ n: 120 });
    mocks.execute.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("fund search counts", () => {
    it("counts a search once and reuses it for the next pages of the same search", async () => {
        const a = await searchFunds({ stage: "seed", limit: 50, offset: 0 });
        const b = await searchFunds({ stage: "seed", limit: 50, offset: 50 });
        expect(a.total).toBe(120);
        expect(b.total).toBe(120);
        expect(counts()).toHaveLength(1);
        // the page itself is read every time
        expect(mocks.query.mock.calls.filter((c) => String(c[0]).includes("FROM vc_funds f"))).toHaveLength(2);
    });
    it("never shares a count between different filters or search words", async () => {
        await searchFunds({ q: "alpha" });
        await searchFunds({ q: "beta" });
        await searchFunds({ q: "alpha", stage: "seed" });
        await searchFunds({});
        expect(counts()).toHaveLength(4);
        expect(counts().map((c) => c[1])).toEqual([expect.arrayContaining(["%alpha%"]), expect.arrayContaining(["%beta%"]), expect.arrayContaining(["%alpha%", "seed"]), []]);
    });
    it("counts again after a minute, and after the cache is cleared (an import)", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-11-07T10:00:00Z"));
        await searchFunds({ sector: "ai" });
        vi.setSystemTime(new Date(Date.parse("2026-11-07T10:00:00Z") + COUNT_TTL_MS - 1000));
        await searchFunds({ sector: "ai" });
        expect(counts()).toHaveLength(1);
        vi.setSystemTime(new Date(Date.parse("2026-11-07T10:00:00Z") + COUNT_TTL_MS + 1000));
        await searchFunds({ sector: "ai" });
        expect(counts()).toHaveLength(2);
        clearFundCaches();
        await searchFunds({ sector: "ai" });
        expect(counts()).toHaveLength(3);
    });
    it("does not keep a failed count", async () => {
        mocks.queryOne.mockRejectedValueOnce(new Error("db down"));
        await expect(searchFunds({ city: "Pune" })).rejects.toThrow("db down");
        mocks.queryOne.mockResolvedValue({ n: 7 });
        expect((await searchFunds({ city: "Pune" })).total).toBe(7);
    });
    it("reads the count and the page at the same time (neither waits for the other)", async () => {
        let release: () => void = () => undefined;
        mocks.queryOne.mockImplementation(() => new Promise((r) => { release = () => r({ n: 3 }); }));
        const p = searchFunds({ active: true });
        await Promise.resolve();
        await Promise.resolve();
        // the page query was sent while the count is still pending
        expect(mocks.query.mock.calls.some((c) => String(c[0]).includes("ORDER BY f.name ASC"))).toBe(true);
        release();
        expect((await p).total).toBe(3);
    });
});

describe("facets", () => {
    it("are read once for many callers and kept for five minutes", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-11-07T10:00:00Z"));
        mocks.query.mockImplementation(async (sql: string) => (String(sql).includes("GROUP BY hq_city") ? [{ city: "Pune", n: 4 }] : [{ fund_type: "vc", n: 9 }]));
        const [a, b] = await Promise.all([facets(), facets()]);
        expect(a).toBe(b);
        expect(a.cities).toEqual([{ city: "Pune", funds: 4 }]);
        expect(a.types.find((t) => t.key === "vc")!.funds).toBe(9);
        expect(mocks.query).toHaveBeenCalledTimes(2);
        vi.setSystemTime(new Date(Date.parse("2026-11-07T10:00:00Z") + FACETS_TTL_MS - 1));
        await facets();
        expect(mocks.query).toHaveBeenCalledTimes(2);
        vi.setSystemTime(new Date(Date.parse("2026-11-07T10:00:00Z") + FACETS_TTL_MS + 1));
        await facets();
        expect(mocks.query).toHaveBeenCalledTimes(4);
    });
    it("a failed read is not kept", async () => {
        mocks.query.mockRejectedValueOnce(new Error("down"));
        await expect(facets()).rejects.toThrow("down");
        mocks.query.mockResolvedValue([]);
        await expect(facets()).resolves.toMatchObject({ total: 120 });
    });
});

describe("competitor check", () => {
    it("for a few funds, reads only their portfolio rows", async () => {
        await competitorHitsFor(["Rivalco"], new Set(["f-1"]));
        const [sql, params] = mocks.query.mock.calls[0];
        expect(String(sql)).toContain("AND fund_id IN (?)");
        expect(params).toEqual(["Rivalco%", "f-1"]);
    });
    it("for the whole directory (a scoring run), reads every matching row as before", async () => {
        await competitorHitsFor(["Rivalco"]);
        const [sql, params] = mocks.query.mock.calls[0];
        expect(String(sql)).not.toContain("fund_id IN");
        expect(params).toEqual(["Rivalco%"]);
    });
    it("still drops rows of other funds when they come back", async () => {
        mocks.query.mockResolvedValue([{ fund_id: "f-2", company: "Rivalco", company_url: null, year: 2025 }]);
        expect((await competitorHitsFor(["Rivalco"], new Set(["f-1"]))).size).toBe(0);
    });
});

describe("targets: the people saved from funds are read once per request", () => {
    it("a stage-filtered list reads them once (it used to read them again for the total)", async () => {
        const targets = await import("../services/funding-raise/targets.service.js");
        const ws = { workspaceId: "ws-1", userId: "u-1", role: "member" } as const;
        // 230 fund-level targets (three batches of 100 for the page, one of 500 for the total), all at "added"
        const rows = Array.from({ length: 230 }, (_, i) => ({ id: `t-${i}`, fund_id: `f-${i}`, workspace_id: "ws-1", source: "match", created_at: new Date(Date.UTC(2026, 10, 1) - i * 1000), ck: `2026-10-31 23:${String(59 - Math.floor(i / 60)).padStart(2, "0")}:${String(59 - (i % 60)).padStart(2, "0")}.000000` }));
        let personRowsAsked = 0;
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (String(sql).includes("source IS NULL LIMIT 1")) { personRowsAsked++; return { x: 1 }; } // the workspace has people saved from funds
            return null;
        });
        mocks.query.mockImplementation(async (sql: string, params: any[]) => {
            const s = String(sql);
            if (s.includes("FROM fundraising_targets WHERE workspace_id = ? AND source IS NOT NULL")) {
                const after = s.includes("created_at < ?") ? rows.findIndex((r) => r.id === params[3]) + 1 : 0;
                const m = /LIMIT (\d+)/.exec(s);
                const limit = m ? Number(m[1]) : Number(params[params.length - 1]); // the board reads them all with LIMIT ?
                return rows.slice(after, after + limit);
            }
            if (s.includes("FROM vc_funds WHERE id IN")) return params.map((id: string) => ({ id, slug: id, name: id, fund_type: "vc", country: "India", stages: "", sectors: "" }));
            if (s.includes("SELECT lead_id, fund_id, stage FROM fundraising_targets")) return [];
            return [];
        });
        const page = await targets.listTargets(ws, { stage: "added", limit: 50 });
        expect(page.items).toHaveLength(50);
        expect(page.total).toBe(230);
        // before: once per batch of rows (here 3 for the page and 1 for the total); now once for the whole request
        expect(personRowsAsked).toBe(1);
        const board = await targets.boardTargets(ws);
        expect(board.columns.find((c: any) => c.stage === "added")!.total).toBe(230);
        expect(personRowsAsked).toBe(2);
    });
});
