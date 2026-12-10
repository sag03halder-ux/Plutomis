import { describe, expect, it } from "vitest";
import { suggestBroadening, type RunCounts } from "../lib/icp-suggestions.js";
import { icpInsights, type OutcomeRow } from "../lib/icp-insights.js";
import { parseIcp } from "../lib/icp.js";

const icp = (over: Record<string, unknown> = {}) => parseIcp({ job_keywords: ["head of sales"], ...over })!;
const run = (over: Partial<RunCounts> = {}): RunCounts => ({ added: 4, target: 14, job_pages: 3, jobs_seen: 30, jobs_stale: 0, companies_seen: 10, skipped_known: 0, skipped_headcount: 0, skipped_industry: 0, no_decision_maker: 0, stopped: "target", ...over });

describe("suggestBroadening", () => {
    it("says nothing when the target was met", () => {
        expect(suggestBroadening(run({ added: 14, skipped_headcount: 9 }), icp({ headcount_max: 50 }))).toEqual([]);
    });
    it("points at the size range when many companies fell outside it, in words that match the bounds", () => {
        expect(suggestBroadening(run({ skipped_headcount: 5 }), icp({ headcount_min: 10, headcount_max: 200 }))[0]).toMatch(/5 of 10 companies were outside 10 to 200 employees/);
        expect(suggestBroadening(run({ skipped_headcount: 5 }), icp({ headcount_min: 10 }))[0]).toMatch(/10 or more employees/);
        expect(suggestBroadening(run({ skipped_headcount: 5 }), icp({ headcount_max: 200 }))[0]).toMatch(/200 or fewer employees/);
        expect(suggestBroadening(run({ skipped_headcount: 5 }), icp())).toEqual([]);                  // no size limit, nothing to widen
        expect(suggestBroadening(run({ skipped_headcount: 2 }), icp({ headcount_max: 50 }))).toEqual([]); // under 30 percent
    });
    it("points at industries and titles, and ignores a handful of companies", () => {
        expect(suggestBroadening(run({ skipped_industry: 4 }), icp({ industries: ["software"] }))[0]).toMatch(/other industries/);
        expect(suggestBroadening(run({ skipped_industry: 4 }), icp())).toEqual([]);
        expect(suggestBroadening(run({ no_decision_maker: 4 }), icp())[0]).toMatch(/owner or executive title/);
        expect(suggestBroadening(run({ no_decision_maker: 4 }), icp({ decision_maker_titles: ["CTO"] }))[0]).toMatch(/Add more titles/);
        expect(suggestBroadening(run({ companies_seen: 2, skipped_headcount: 2 }), icp({ headcount_max: 5 }))).toEqual([]);
    });
    it("does not count companies it skipped for being already known", () => {
        const hints = suggestBroadening(run({ companies_seen: 10, skipped_known: 6, skipped_headcount: 2 }), icp({ headcount_max: 50 }));
        expect(hints[0]).toMatch(/2 of 4 companies/);
    });
    it("explains why a run stopped early, and when few jobs matched", () => {
        expect(suggestBroadening(run({ stopped: "rate_limited" }), icp())[0]).toMatch(/slow down/);
        expect(suggestBroadening(run({ stopped: "account_budget" }), icp())[0]).toMatch(/daily limit/);
        expect(suggestBroadening(run({ stopped: "errors" }), icp())[0]).toMatch(/errors/);
        expect(suggestBroadening(run({ stopped: "budget" }), icp())[0]).toMatch(/tomorrow/);
        expect(suggestBroadening(run({ stopped: "no_more_jobs" }), icp()).join(" ")).toMatch(/Add more job titles/);
        expect(suggestBroadening(run({ stopped: "no_more_jobs" }), icp({ job_keywords: ["a1", "b2", "c3", "d4", "e5"] })).join(" ")).not.toMatch(/Add more job titles/);
        expect(suggestBroadening(run({ jobs_seen: 30, jobs_stale: 20 }), icp()).join(" ")).toMatch(/20 of 30 jobs were older/);
    });
    it("gives at most four hints", () => {
        const hints = suggestBroadening(run({ stopped: "no_more_jobs", skipped_headcount: 4, skipped_industry: 4, no_decision_maker: 4, jobs_stale: 20 }), icp({ headcount_max: 50, industries: ["x1"] }));
        expect(hints.length).toBeLessThanOrEqual(4);
    });
});

const row = (headcount: number | null, industry: string | null, status: string): OutcomeRow => ({ company_headcount: headcount, company_industry: industry, status });
const many = (n: number, headcount: number | null, industry: string | null, accepted: number, sentOnly: number) => [
    ...Array.from({ length: accepted }, () => row(headcount, industry, "accepted")), ...Array.from({ length: sentOnly }, () => row(headcount, industry, "connection_sent")),
].slice(0, n);

describe("icpInsights", () => {
    it("stays quiet until enough leads were contacted", () => {
        const r = icpInsights(many(29, 30, "Software", 10, 19));
        expect(r).toMatchObject({ enough: false, contacted: 29, overall: null, insights: [] });
        expect(icpInsights([]).enough).toBe(false);
    });
    it("ignores leads that were never contacted", () => {
        const rows = [...many(30, 30, "Software", 10, 20), ...Array.from({ length: 50 }, () => row(30, "Software", "pending"))];
        expect(icpInsights(rows)).toMatchObject({ enough: true, contacted: 30, accepted: 10 });
    });
    it("names the sizes and industries that accepted clearly more or less often", () => {
        const rows = [
            ...many(20, 30, "Software Development", 12, 8),   // 60 percent
            ...many(20, 300, "Construction", 2, 18),          // 10 percent
            ...many(20, 70, "Marketing Services", 6, 14),     // 30 percent
        ];
        const r = icpInsights(rows);
        expect(r.enough).toBe(true);
        expect(r.overall).toBeCloseTo(20 / 60, 5);
        const verdicts = Object.fromEntries(r.insights.map((i) => [i.group, i.verdict]));
        expect(verdicts["25 to 49 employees"]).toBe("better");
        expect(verdicts["Software Development"]).toBe("better");
        expect(verdicts["250 or more employees"]).toBe("worse");
        expect(verdicts["Construction"]).toBe("worse");
        expect(verdicts["Marketing Services"]).toBeUndefined();        // close to the overall rate
        expect(r.insights[0].text).toMatch(/accepted, against 33% overall/);
    });
    it("does not speak about a group with too few contacted leads", () => {
        const rows = [...many(30, 30, "Software", 10, 20), ...many(7, 400, "Mining", 0, 7)];
        expect(icpInsights(rows).insights.some((i) => i.group === "Mining")).toBe(false);
    });
    it("copes with missing headcount and industry", () => {
        const r = icpInsights(many(40, null, null, 10, 30));
        expect(r).toMatchObject({ enough: true, insights: [] });
    });
});
