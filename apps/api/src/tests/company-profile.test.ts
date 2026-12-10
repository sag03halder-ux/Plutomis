import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), execute: vi.fn(), unipileFetch: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, execute: mocks.execute }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: mocks.unipileFetch }));

import { getCompanyProfile, parseCompanyRecord } from "../services/daily-leads/company-profile.service.js";
import { LinkedInRateLimited } from "../lib/linkedin-limits.js";

const DAY = 86_400_000;
beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
});

const record = {
    name: "Acme", website: "https://www.acme.com/", employee_count: 65, industry: ["Software Development"], foundation_date: "01/01/1973",
    insights: { employeesCount: { growthGraph: [{ monthRange: 6, growthPercentage: 0 }, { monthRange: 12, growthPercentage: 8 }, { monthRange: 24, growthPercentage: 10 }] } },
};

describe("parseCompanyRecord", () => {
    it("reads headcount, 12-month growth, founded year, industry and site", () => {
        expect(parseCompanyRecord(record)).toEqual({ name: "Acme", website: "https://www.acme.com/", domain: "acme.com", employee_count: 65, headcount_growth_12m: 8, founded_year: 1973, industry: "Software Development" });
    });
    it("gives null for what is missing or wrong, never a made-up value", () => {
        const r = parseCompanyRecord({ name: "X", employee_count: 0, industry: [], foundation_date: "unknown", website: "https://linkedin.com/company/x" });
        expect(r).toMatchObject({ employee_count: null, headcount_growth_12m: null, founded_year: null, industry: null, domain: null, website: null });
        expect(parseCompanyRecord(null)).toMatchObject({ name: null, employee_count: null });
        expect(parseCompanyRecord({ employee_count: "65" }).employee_count).toBeNull();
        expect(parseCompanyRecord({ insights: { employeesCount: { growthGraph: [{ monthRange: 12, growthPercentage: "x" }] } } }).headcount_growth_12m).toBeNull();
    });
    it("takes a plain-string industry and a bare year", () => {
        expect(parseCompanyRecord({ industry: "Retail", foundation_date: "2018" })).toMatchObject({ industry: "Retail", founded_year: 2018 });
    });
});

describe("getCompanyProfile", () => {
    it("answers from the cache inside 30 days without asking LinkedIn", async () => {
        mocks.queryOne.mockResolvedValue({ profile_fetched_at: new Date(Date.now() - 5 * DAY), name: "Acme", employee_count: 65, headcount_growth_12m: 8, founded_year: 1973, industry: "Software", website: null, domain: null });
        const r = await getCompanyProfile("1", "uni");
        expect(r.fetched).toBe(false);
        expect(r.profile).toMatchObject({ company_id: "1", employee_count: 65, headcount_growth_12m: 8 });
        expect(mocks.unipileFetch).not.toHaveBeenCalled();
    });
    it("asks LinkedIn once when the cache is old or empty, and stores the answer with a Date", async () => {
        for (const cached of [null, { profile_fetched_at: new Date(Date.now() - 31 * DAY) }, { profile_fetched_at: null, website: "x" }]) {
            mocks.unipileFetch.mockReset(); mocks.execute.mockClear();
            mocks.queryOne.mockResolvedValue(cached);
            mocks.unipileFetch.mockResolvedValue(record);
            const r = await getCompanyProfile("2", "uni");
            expect(r.fetched).toBe(true);
            expect(mocks.unipileFetch.mock.calls[0][0]).toBe("/api/v1/linkedin/company/2?account_id=uni");
            const [sql, params] = mocks.execute.mock.calls[0];
            expect(sql).toMatch(/INSERT INTO linkedin_companies/);
            expect(params.filter((p: unknown) => p instanceof Date)).toHaveLength(2);
        }
    });
    it("turns a 429 into LinkedInRateLimited and caches nothing", async () => {
        mocks.queryOne.mockResolvedValue(null);
        mocks.unipileFetch.mockRejectedValue(new Error('Unipile 429: {"type":"errors/too_many_requests"}'));
        await expect(getCompanyProfile("3", "uni")).rejects.toBeInstanceOf(LinkedInRateLimited);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("rethrows other failures as they are and caches nothing", async () => {
        mocks.queryOne.mockResolvedValue(null);
        mocks.unipileFetch.mockRejectedValue(new Error("Unipile 500: boom"));
        await expect(getCompanyProfile("4", "uni")).rejects.toThrow(/500/);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});
