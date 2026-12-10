import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, execute: mocks.execute }));

import { evidenceEnabled, getCompanyEvidence } from "../services/daily-leads/company-evidence.service.js";

const company = { company_id: "c1", name: "Core America", website: null, domain: "coreamerica.com", employee_count: 38, headcount_growth_12m: null, founded_year: null, industry: null };
const DAY = 86_400_000;
const sleep = vi.fn(async () => undefined);
const results = (rows: Array<{ url: string; content: string }>) => ({ ok: true, status: 200, json: async () => ({ results: rows }) });

beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    sleep.mockClear();
    mocks.queryOne.mockResolvedValue(null);
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    process.env.SEARXNG_URL = "http://search.test:8080/";
});
afterEach(() => { delete process.env.SEARXNG_URL; vi.unstubAllGlobals(); });

describe("getCompanyEvidence", () => {
    it("is off and makes no call unless SEARXNG_URL is set", async () => {
        delete process.env.SEARXNG_URL;
        const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
        expect(evidenceEnabled()).toBe(false);
        expect(await getCompanyEvidence(company, sleep)).toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(mocks.queryOne).not.toHaveBeenCalled();
    });
    it("needs a company name", async () => {
        const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
        expect(await getCompanyEvidence({ ...company, name: null }, sleep)).toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();
    });
    it("searches twice with plain queries, pauses between them, and caches what it found", async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(results([{ url: "https://prospeo.io/c/core-america", content: "Core America has revenue of $22,000,000." }]))
            .mockResolvedValueOnce(results([{ url: "https://tracxn.com/d/core-america", content: "Core America raised $5M in funding." }]));
        vi.stubGlobal("fetch", fetchMock);
        const e = await getCompanyEvidence(company, sleep);
        expect(e.map((x) => `${x.kind}:${x.source}`)).toEqual(["revenue:Prospeo", "funding:Tracxn"]);
        const urls = fetchMock.mock.calls.map(([u]) => decodeURIComponent(String(u).replace(/\+/g, " ")));
        expect(urls[0]).toContain('http://search.test:8080/search?q="Core America" annual revenue&format=json');
        expect(urls[1]).toContain('q="Core America" funding raised investors');
        for (const u of urls) { expect(u).not.toMatch(/site:|\bOR\b|after:/); }   // operators returned nothing useful on any engine tried
        expect(sleep).toHaveBeenCalledTimes(1);
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toMatch(/INSERT INTO company_evidence/);
        expect(JSON.parse(params[1])).toHaveLength(2);
        expect(params[2]).toBeInstanceOf(Date);
    });
    it("answers from the cache inside 30 days without searching", async () => {
        const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
        const cached = [{ kind: "revenue", text: "Reported $4M revenue (Growjo)", source: "Growjo", url: null }];
        mocks.queryOne.mockResolvedValue({ evidence: JSON.stringify(cached), fetched_at: new Date(Date.now() - 10 * DAY) });
        expect(await getCompanyEvidence(company, sleep)).toEqual(cached);
        expect(fetchMock).not.toHaveBeenCalled();
        mocks.queryOne.mockResolvedValue({ evidence: "not json", fetched_at: new Date() });
        expect(await getCompanyEvidence(company, sleep)).toEqual([]);
    });
    it("searches again when the cache is older than 30 days", async () => {
        const fetchMock = vi.fn().mockResolvedValue(results([])); vi.stubGlobal("fetch", fetchMock);
        mocks.queryOne.mockResolvedValue({ evidence: "[]", fetched_at: new Date(Date.now() - 31 * DAY) });
        await getCompanyEvidence(company, sleep);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    it("returns nothing and caches nothing when the search fails, and never throws", async () => {
        vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("connection refused")));
        expect(await getCompanyEvidence(company, sleep)).toEqual([]);
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 429, json: async () => ({}) }));
        expect(await getCompanyEvidence(company, sleep)).toEqual([]);
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => { throw new Error("bad json"); } }));
        expect(await getCompanyEvidence(company, sleep)).toEqual([]);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});
