import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, execute: mocks.execute }));

import { bracketSearchBody, bucketsAround, pickBracket } from "../lib/revenue-bracket.js";
import { getRevenueBracket } from "../services/daily-leads/company-revenue.service.js";

const company = { company_id: "37821872", name: "Mobilo", website: null, domain: null, employee_count: 48, headcount_growth_12m: null, founded_year: null, industry: null };
const DAY = 86_400_000;

describe("revenue bracket helpers", () => {
    it("asks for the headcount bucket of the company and its neighbours", () => {
        expect(bucketsAround(48)).toEqual([{ min: 1, max: 10 }, { min: 11, max: 50 }, { min: 51, max: 200 }]);
        expect(bucketsAround(1)).toEqual([{ min: 1, max: 10 }, { min: 11, max: 50 }]);
        expect(bucketsAround(10000)).toEqual([{ min: 1001, max: 5000 }, { min: 5001, max: 10000 }]);
    });
    it("makes no search for a company without a name or with a headcount we cannot place", () => {
        expect(bucketsAround(null)).toEqual([]);
        expect(bucketsAround(0)).toEqual([]);
        expect(bucketsAround(10001)).toEqual([]);
        expect(bracketSearchBody("", 48)).toBeNull();
        expect(bracketSearchBody("Mobilo", null)).toBeNull();
        expect(bracketSearchBody("Mobilo", 48)).toMatchObject({ api: "sales_navigator", category: "companies", keywords: "Mobilo", annual_revenue: { min: 0, max: 1000, currency: "USD" } });
    });
    it("takes the revenue range of the result with the same company id, never a look-alike name", () => {
        const items = [
            { id: "1", name: "Mobilo", revenue_range: { min: 20, max: 50 } },
            { id: "37821872", name: "Mobilo", revenue_range: { min: 2.5, max: 5, currency: "USD" } },
        ];
        expect(pickBracket(items, "37821872")).toEqual({ min: 2.5, max: 5 });
        expect(pickBracket(items, "999")).toBeNull();
        expect(pickBracket([{ id: "5" }], "5")).toBeNull();
        expect(pickBracket([{ id: "5", revenue_range: { min: 5, max: 5 } }], "5")).toBeNull();
        expect(pickBracket(null, "5")).toBeNull();
    });
});

describe("getRevenueBracket", () => {
    beforeEach(() => { Object.values(mocks).forEach((m) => m.mockReset()); mocks.queryOne.mockResolvedValue(null); mocks.execute.mockResolvedValue({}); });

    it("searches once, takes the matching company's bracket and caches it", async () => {
        const search = vi.fn(async () => ({ items: [{ id: "37821872", revenue_range: { min: 2.5, max: 5 } }] }));
        expect(await getRevenueBracket(company, search)).toEqual({ bracket: { min: 2.5, max: 5 }, fetched: true });
        expect(search).toHaveBeenCalledTimes(1);
        expect(mocks.execute.mock.calls[0][1].slice(0, 2)).toEqual([2.5, 5]);
    });
    it("caches 'LinkedIn has none' too, so a company with no range is not asked again every day", async () => {
        const search = vi.fn(async () => ({ items: [] }));
        expect(await getRevenueBracket(company, search)).toEqual({ bracket: null, fetched: true });
        expect(mocks.execute.mock.calls[0][1].slice(0, 2)).toEqual([null, null]);
    });
    it("uses a fresh cached answer without a call, and asks again when it is stale", async () => {
        const search = vi.fn(async () => ({ items: [{ id: "37821872", revenue_range: { min: 5, max: 10 } }] }));
        mocks.queryOne.mockResolvedValueOnce({ revenue_min_m: "2.50", revenue_max_m: "5.00", revenue_checked_at: new Date(Date.now() - 10 * DAY) });
        expect(await getRevenueBracket(company, search)).toEqual({ bracket: { min: 2.5, max: 5 }, fetched: false });
        expect(search).not.toHaveBeenCalled();
        mocks.queryOne.mockResolvedValueOnce({ revenue_min_m: "2.50", revenue_max_m: "5.00", revenue_checked_at: new Date(Date.now() - 120 * DAY) });
        expect((await getRevenueBracket(company, search)).bracket).toEqual({ min: 5, max: 10 });
        // a miss is asked again after a month, a hit only after three
        mocks.queryOne.mockResolvedValueOnce({ revenue_min_m: null, revenue_max_m: null, revenue_checked_at: new Date(Date.now() - 40 * DAY) });
        expect((await getRevenueBracket(company, search)).fetched).toBe(true);
    });
    it("makes no call without a name or headcount, and does not cache a failed call", async () => {
        const search = vi.fn(async () => { throw new Error("403"); });
        expect(await getRevenueBracket({ ...company, name: null }, search)).toEqual({ bracket: null, fetched: false });
        expect(search).not.toHaveBeenCalled();
        await expect(getRevenueBracket(company, search)).rejects.toThrow("403");
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});
