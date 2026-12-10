import { describe, expect, it } from "vitest";
import { estimateRevenue, formatRevenueRange, parseHeadcount, resolveRevenue, revenueLabel, REVENUE_BRACKETS_M } from "../lib/revenue-estimate.js";

const NOW = new Date("2026-11-01T00:00:00Z");

describe("parseHeadcount", () => {
    it("reads numbers and the text shapes LinkedIn returns", () => {
        expect(parseHeadcount(40)).toBe(40);
        expect(parseHeadcount("191")).toBe(191);
        expect(parseHeadcount("1,200")).toBe(1200);
        expect(parseHeadcount("3.5K+")).toBe(3500);
        expect(parseHeadcount(" 10K ")).toBe(10000);
    });
    it("gives null for anything that is not a usable headcount", () => {
        for (const v of [undefined, null, "", "n/a", "abc", 0, -5, NaN, Infinity, {}, [], "12-50"]) expect(parseHeadcount(v)).toBeNull();
    });
});

describe("estimateRevenue", () => {
    it("returns nothing when there is no headcount, never a made-up number", () => {
        expect(estimateRevenue({ headcount: undefined })).toBeNull();
        expect(estimateRevenue({ headcount: "unknown" })).toBeNull();
        expect(estimateRevenue({ headcount: 0 })).toBeNull();
    });

    it("has no estimate for companies too small to say anything about (under 5 employees)", () => {
        for (const h of [1, 2, 3, 4]) expect(estimateRevenue({ headcount: h, now: NOW })).toBeNull();
        expect(estimateRevenue({ headcount: 5, now: NOW })).not.toBeNull();
    });

    it("puts headcounts in the right band at the edges", () => {
        const basis = (h: number | string) => estimateRevenue({ headcount: h, now: NOW })!.basis;
        expect(basis(5)).toMatch(/5 to 9 employees/);
        expect(basis(9)).toMatch(/5 to 9 employees/);
        expect(basis(10)).toMatch(/10 to 24 employees/);
        expect(basis(99)).toMatch(/50 to 99 employees/);
        expect(basis(100)).toMatch(/100 to 249 employees/);
        expect(basis(999)).toMatch(/250 to 999 employees/);
        expect(basis(1000)).toMatch(/1000\+ employees/);
        expect(basis("3.5K+")).toMatch(/1000\+ employees/);
        expect(basis(250000)).toMatch(/1000\+ employees/);
    });

    it("never says less for a bigger company (the range and the likely bracket only go up with headcount)", () => {
        let prev = { min: -1, max: -1, likelyMin: -1 };
        for (const h of [7, 15, 30, 70, 150, 500, 2000]) {
            const e = estimateRevenue({ headcount: h, now: NOW })!;
            expect(e.min_usd_m).toBeGreaterThanOrEqual(prev.min);
            expect(e.max_usd_m).toBeGreaterThanOrEqual(prev.max);
            expect(e.likely_min_usd_m).toBeGreaterThanOrEqual(prev.likelyMin);
            prev = { min: e.min_usd_m, max: e.max_usd_m, likelyMin: e.likely_min_usd_m };
        }
    });

    it("keeps the likely bracket inside the range, and both on LinkedIn's bracket edges", () => {
        const edges = new Set(REVENUE_BRACKETS_M.flat());
        for (const h of [7, 15, 30, 70, 150, 500, 2000]) {
            const e = estimateRevenue({ headcount: h, now: NOW })!;
            expect(e.likely_min_usd_m).toBeGreaterThanOrEqual(e.min_usd_m);
            expect(e.likely_max_usd_m).toBeLessThanOrEqual(e.max_usd_m);
            for (const v of [e.min_usd_m, e.max_usd_m, e.likely_min_usd_m, e.likely_max_usd_m]) expect(edges.has(v)).toBe(true);
        }
    });

    it("says what the numbers are in the label, always as an estimate", () => {
        expect(estimateRevenue({ headcount: 60, now: NOW })!.label).toBe("Est. $2.5M to $20M");
        expect(estimateRevenue({ headcount: 60, now: NOW })!.likely_label).toBe("Est. $2.5M to $5M");
        expect(estimateRevenue({ headcount: 20, now: NOW })!.label).toBe("Est. $500K to $20M");
        expect(estimateRevenue({ headcount: 5000, now: NOW })!.label).toBe("Est. $10M or more");
        for (const h of [30, 700, 9000]) expect(estimateRevenue({ headcount: h, now: NOW })!.label.startsWith("Est. ")).toBe(true);
    });

    it("is medium confidence only where many companies were compared, and never high", () => {
        expect(estimateRevenue({ headcount: 150, now: NOW })!.confidence).toBe("medium");   // 103 companies
        expect(estimateRevenue({ headcount: 7, now: NOW })!.confidence).toBe("low");        // 40 companies
        for (const h of [7, 15, 30, 70, 150, 500, 2000]) expect(["low", "medium"]).toContain(estimateRevenue({ headcount: h, now: NOW })!.confidence);
    });

    it("does not move the estimate for growth or age, only flags it as less reliable", () => {
        const plain = estimateRevenue({ headcount: 150, now: NOW })!;
        const fast = estimateRevenue({ headcount: 150, growth12m: 185, now: NOW })!;
        const young = estimateRevenue({ headcount: 150, foundedYear: 2026, now: NOW })!;
        for (const e of [fast, young]) {
            expect([e.min_usd_m, e.max_usd_m, e.likely_min_usd_m]).toEqual([plain.min_usd_m, plain.max_usd_m, plain.likely_min_usd_m]);
            expect(e.confidence).toBe("low");
        }
        expect(fast.flags).toEqual(["fast_growth"]);
        expect(young.flags).toEqual(["young_company"]);
        const calm = estimateRevenue({ headcount: 150, growth12m: 8, foundedYear: 1990, now: NOW })!;
        expect(calm.flags).toEqual([]);
        expect(calm.confidence).toBe("medium");
        expect(estimateRevenue({ headcount: 150, growth12m: 50, now: NOW })!.flags).toEqual([]); // exactly 50 is not "above"
    });

    it("ignores nonsense growth and founded values instead of breaking", () => {
        const e = estimateRevenue({ headcount: 150, growth12m: NaN, foundedYear: 0, now: NOW })!;
        expect(e.flags).toEqual([]);
        expect(estimateRevenue({ headcount: 150, growth12m: null, foundedYear: null, now: NOW })!.flags).toEqual([]);
    });
});

describe("formatRevenueRange", () => {
    it("writes small amounts in thousands and the open-ended top bracket as 'or more'", () => {
        expect(formatRevenueRange(0.5, 1)).toBe("$500K to $1M");
        expect(formatRevenueRange(0, 0.5)).toBe("under $500K");
        expect(formatRevenueRange(1, 2.5)).toBe("$1M to $2.5M");
        expect(formatRevenueRange(100, 500)).toBe("$100M to $500M");
        expect(formatRevenueRange(500, 1000)).toBe("$500M or more");
    });
    it("uses no dashes, which the product copy avoids", () => {
        for (const [a, b] of REVENUE_BRACKETS_M) expect(formatRevenueRange(a, b)).not.toMatch(/[–—-]/);
    });
});

describe("resolveRevenue", () => {
    it("prefers LinkedIn's own bracket when there is one", () => {
        const r = resolveRevenue({ headcount: 60, linkedinBracket: { min: 10, max: 20 } })!;
        expect(r).toMatchObject({ source: "linkedin", min_usd_m: 10, max_usd_m: 20, label: "$10M to $20M" });
    });
    it("shows N/A when there is nothing to show, never a guess", () => {
        expect(revenueLabel(null)).toBe("N/A");
        expect(revenueLabel(undefined)).toBe("N/A");
        expect(revenueLabel(resolveRevenue({ headcount: undefined }))).toBe("N/A");
        expect(revenueLabel(resolveRevenue({ headcount: 2 }))).toBe("N/A");
        expect(revenueLabel(resolveRevenue({ headcount: 60, now: NOW }))).toBe("Est. $2.5M to $20M");
        expect(revenueLabel(resolveRevenue({ headcount: 2, linkedinBracket: { min: 1, max: 2.5 } }))).toBe("$1M to $2.5M");
    });
    it("falls back to the estimate, and to nothing when there is no headcount either", () => {
        expect(resolveRevenue({ headcount: 60, linkedinBracket: null, now: NOW })!.source).toBe("estimate");
        expect(resolveRevenue({ headcount: 60, linkedinBracket: { min: 5, max: 5 }, now: NOW })!.source).toBe("estimate");
        expect(resolveRevenue({ headcount: 60, linkedinBracket: { min: NaN, max: 5 }, now: NOW })!.source).toBe("estimate");
        expect(resolveRevenue({ headcount: undefined, linkedinBracket: null })).toBeNull();
    });
});
