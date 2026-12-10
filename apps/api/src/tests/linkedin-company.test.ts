import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), execute: vi.fn(), unipileFetch: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, execute: mocks.execute }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: mocks.unipileFetch }));

import { getCompanyWebsite } from "../services/linkedin-company.service.js";

const log = { warn: vi.fn() };
const DAY = 86_400_000;

beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    log.warn.mockReset();
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
});

describe("getCompanyWebsite", () => {
    it("asks Unipile once, keeps the answer, and returns the site and its domain", async () => {
        mocks.queryOne.mockResolvedValue(null);
        mocks.unipileFetch.mockResolvedValue({ name: "Fox", website: "https://www.fox.agency/" });
        const r = await getCompanyWebsite("123", "uni-1", log);
        expect(r).toEqual({ website: "https://www.fox.agency/", domain: "fox.agency" });
        expect(mocks.unipileFetch.mock.calls[0][0]).toBe("/api/v1/linkedin/company/123?account_id=uni-1");
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toMatch(/INSERT INTO linkedin_companies/);
        expect(params[0]).toBe("123");
        expect(params[4]).toBeInstanceOf(Date); // a Date, never an ISO string, for a datetime column
    });

    it("a fresh cached company costs no Unipile call", async () => {
        mocks.queryOne.mockResolvedValue({ website: "https://fox.agency", domain: "fox.agency", fetched_at: new Date(Date.now() - 10 * DAY) });
        expect(await getCompanyWebsite("123", "uni-1", log)).toEqual({ website: "https://fox.agency", domain: "fox.agency" });
        expect(mocks.unipileFetch).not.toHaveBeenCalled();
    });

    it("'no website' is cached for a shorter time than a found one", async () => {
        mocks.queryOne.mockResolvedValue({ website: null, domain: null, fetched_at: new Date(Date.now() - 40 * DAY) });
        mocks.unipileFetch.mockResolvedValue({ name: "X" });
        await getCompanyWebsite("9", "uni-1", log);
        expect(mocks.unipileFetch).toHaveBeenCalledTimes(1); // 40 days old and empty: look again
        mocks.unipileFetch.mockClear();
        mocks.queryOne.mockResolvedValue({ website: "https://a.io", domain: "a.io", fetched_at: new Date(Date.now() - 40 * DAY) });
        await getCompanyWebsite("9", "uni-1", log);
        expect(mocks.unipileFetch).not.toHaveBeenCalled(); // 40 days old with a site: still fine
    });

    it("a LinkedIn page or link hub listed as the website is not a company site", async () => {
        mocks.queryOne.mockResolvedValue(null);
        mocks.unipileFetch.mockResolvedValue({ website: "https://linktr.ee/acme" });
        expect(await getCompanyWebsite("5", "uni-1", log)).toEqual({ website: null, domain: null });
    });

    it("never throws and never caches a failure", async () => {
        mocks.queryOne.mockResolvedValue(null);
        mocks.unipileFetch.mockRejectedValue(new Error("Unipile 429: slow down"));
        expect(await getCompanyWebsite("7", "uni-1", log)).toBeNull();
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(log.warn).toHaveBeenCalled();
    });
});
