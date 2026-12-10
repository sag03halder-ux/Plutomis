import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn(), recordSightings: vi.fn(), promote: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, execute: mocks.execute, queryOne: vi.fn() }));
vi.mock("../services/job-title-sightings.service.js", () => ({ recordSightings: mocks.recordSightings, promoteSightings: mocks.promote, autoApproveMinCompanies: () => 5 }));
vi.mock("../data/job-board-slugs.js", () => ({ KNOWN_BOARDS: [{ board: "greenhouse", slug: "stripe" }, { board: "lever", slug: "leverdemo" }] }));

import { BOARDS, boardUrl, parseBoardTitles, slugCandidates } from "../lib/job-boards.js";
import { BoardRateLimited, fetchBoard, harvestTargets, runJobTitleHarvest } from "../services/job-board-harvest.service.js";

const res = (status: number, body: unknown = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => body }) as any;

describe("job board helpers", () => {
    it("builds each board's URL with the slug encoded", () => {
        expect(boardUrl.greenhouse("stripe")).toBe("https://boards-api.greenhouse.io/v1/boards/stripe/jobs");
        expect(boardUrl.lever("a b")).toBe("https://api.lever.co/v0/postings/a%20b?mode=json");
        expect(boardUrl.ashby("ashby")).toContain("posting-api/job-board/ashby");
        expect(BOARDS).toEqual(["greenhouse", "lever", "ashby"]);
    });
    it("reads titles from each board's shape and returns null for any other shape", () => {
        expect(parseBoardTitles("greenhouse", { jobs: [{ title: "Account Executive" }, { title: "" }, {}] })).toEqual(["Account Executive"]);
        expect(parseBoardTitles("lever", [{ text: "Customer Success Manager" }])).toEqual(["Customer Success Manager"]);
        expect(parseBoardTitles("ashby", { jobs: [{ title: "SDR" }] })).toEqual(["SDR"]);
        expect(parseBoardTitles("greenhouse", [])).toBeNull();
        expect(parseBoardTitles("lever", { jobs: [] })).toBeNull();
        expect(parseBoardTitles("ashby", null)).toBeNull();
    });
    it("guesses board names from a company name and website, without legal words", () => {
        expect(slugCandidates("Safe-Strap Company, LLC", "safestrap.com")).toEqual(["safestrap", "safe-strap"]);
        expect(slugCandidates("Tri State Commercial® Realty LLC", null)).toEqual(["tristatecommercialrealty", "tri-state-commercial-realty"]);
        expect(slugCandidates("Acme", "https://www.acme-labs.io/about")).toEqual(["acme", "acme-labs"]);
        expect(slugCandidates("Inc", null)).toEqual([]);
        expect(slugCandidates("A B C D E F", null)).toEqual([]);
        expect(slugCandidates(null, null)).toEqual([]);
    });
});

describe("fetchBoard", () => {
    it("maps 200 to found, 404 to missing, other errors to error, and 429 to a thrown rate limit", async () => {
        expect(await fetchBoard("greenhouse", "x", vi.fn(async () => res(200, { jobs: [{ title: "SDR" }] })) as any)).toEqual({ status: "found", titles: ["SDR"] });
        expect(await fetchBoard("greenhouse", "x", vi.fn(async () => res(404)) as any)).toEqual({ status: "missing", titles: [] });
        expect(await fetchBoard("greenhouse", "x", vi.fn(async () => res(500)) as any)).toEqual({ status: "error", titles: [] });
        expect(await fetchBoard("greenhouse", "x", vi.fn(async () => res(200, { nope: 1 })) as any)).toEqual({ status: "error", titles: [] });
        expect(await fetchBoard("greenhouse", "x", vi.fn(async () => { throw new Error("network"); }) as any)).toEqual({ status: "error", titles: [] });
        await expect(fetchBoard("lever", "x", vi.fn(async () => res(429)) as any)).rejects.toBeInstanceOf(BoardRateLimited);
    });
    it("says who is asking, and asks for JSON", async () => {
        const f = vi.fn(async () => res(200, { jobs: [] }));
        await fetchBoard("ashby", "x", f as any);
        expect((f.mock.calls[0] as any)[1].headers["user-agent"]).toContain("plutomis-job-titles");
    });
});

describe("harvestTargets", () => {
    const targets = [{ board: "greenhouse", slug: "a" }, { board: "lever", slug: "b" }, { board: "ashby", slug: "c" }, { board: "greenhouse", slug: "d" }] as any[];
    it("pauses between requests, counts what came back, and records each result", async () => {
        const sleep = vi.fn(async () => undefined), record = vi.fn(async () => undefined);
        const fetcher = vi.fn()
            .mockResolvedValueOnce({ status: "found", titles: ["a", "b"] }).mockResolvedValueOnce({ status: "missing", titles: [] })
            .mockResolvedValueOnce({ status: "error", titles: [] }).mockResolvedValueOnce({ status: "found", titles: ["c"] });
        const stats = await harvestTargets(targets, { maxRequests: 10, delayMs: 1200 }, { fetchBoard: fetcher, sleep, record });
        expect(stats).toEqual({ requests: 4, boards_found: 2, missing: 1, errors: 1, titles_seen: 3, stopped: "done" });
        expect(sleep).toHaveBeenCalledTimes(3);
        expect(sleep).toHaveBeenCalledWith(1200);
        expect(record).toHaveBeenCalledTimes(4);
    });
    it("stops at the request limit and at the first rate limit, and never throws for a failed fetch", async () => {
        const deps = (fetcher: any) => ({ fetchBoard: fetcher, sleep: async () => undefined, record: vi.fn(async () => undefined) });
        const ok = vi.fn(async () => ({ status: "found" as const, titles: [] }));
        expect((await harvestTargets(targets, { maxRequests: 2, delayMs: 0 }, deps(ok))).stopped).toBe("limit");
        expect(ok).toHaveBeenCalledTimes(2);
        const limited = vi.fn().mockResolvedValueOnce({ status: "found", titles: [] }).mockRejectedValueOnce(new BoardRateLimited());
        const d = deps(limited);
        const out = await harvestTargets(targets, { maxRequests: 10, delayMs: 0 }, d);
        expect(out).toMatchObject({ stopped: "rate_limited", requests: 2, boards_found: 1 });
        expect(d.record).toHaveBeenCalledTimes(1);
        const broken = vi.fn(async () => { throw new Error("boom"); });
        expect(await harvestTargets(targets.slice(0, 1), { maxRequests: 5, delayMs: 0 }, deps(broken))).toMatchObject({ errors: 1, stopped: "done" });
    });
});

describe("runJobTitleHarvest", () => {
    it("reads the known boards first, then guesses from our companies, skips boards checked recently, records sightings, and promotes", async () => {
        mocks.query.mockReset(); mocks.execute.mockReset(); mocks.recordSightings.mockReset(); mocks.promote.mockReset();
        mocks.execute.mockResolvedValue({ affectedRows: 1 }); mocks.promote.mockResolvedValue(3);
        const recent = new Date(Date.now() - 24 * 60 * 60 * 1000);
        mocks.query
            .mockResolvedValueOnce([{ company_key: "stripe", board: "greenhouse", status: "found", checked_at: recent }, { company_key: "mobilo", board: "lever", status: "missing", checked_at: recent }])
            .mockResolvedValueOnce([{ name: "Mobilo", domain: "mobilo.com" }]);
        const calls: string[] = [];
        vi.stubGlobal("fetch", vi.fn(async (url: string) => { calls.push(url); return res(url.includes("leverdemo") ? 200 : 404, url.includes("leverdemo") ? [{ text: "Customer Success Manager" }] : {}); }));
        const stats = await runJobTitleHarvest({ maxRequests: 50, delayMs: 0, sleep: async () => undefined });
        vi.unstubAllGlobals();
        expect(calls[0]).toContain("leverdemo");                                   // stripe on greenhouse was checked a day ago: skipped
        expect(calls.some((u) => u.includes("greenhouse") && u.includes("stripe"))).toBe(false);
        expect(calls.some((u) => u.includes("lever.co") && u.includes("mobilo"))).toBe(false);   // missing a day ago: skipped
        expect(calls.some((u) => u.includes("greenhouse") && u.includes("mobilo"))).toBe(true);  // never tried: guessed from our companies
        expect(mocks.recordSightings).toHaveBeenCalledWith([{ title: "Customer Success Manager", companyRef: "lever:leverdemo" }], "lever");
        expect(stats).toMatchObject({ boards_found: 1, promoted: 3, stopped: "done" });
    });
});
