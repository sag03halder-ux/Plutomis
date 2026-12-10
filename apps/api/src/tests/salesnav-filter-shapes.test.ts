import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@plutomis/db", () => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn(), getPool: vi.fn(() => ({})) }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({
    resolveUnipileAccountId: vi.fn(async () => ({ unipileAccountId: "uni-1" })),
}));
vi.mock("../lib/unipile.js", () => ({ getUnipileConfig: () => ({ apiKey: "k", apiUrl: "https://unipile.test" }) }));
vi.mock("../services/lib/appwrite-sync.js", () => ({
    syncLeadSheetToAppwrite: vi.fn(), syncCampaignToAppwrite: vi.fn(), syncLeadsToAppwrite: vi.fn(),
}));

import { searchSalesNavigatorProfiles } from "../services/search-sales-navigator-profiles.service.js";
import { buildSalesNavigatorPayload } from "../services/auto-import-leads.service.js";
import {
    toNetworkDistance, toLanguageCodes, toPlainIdList, toCompanyType, unsupportedExcludes,
} from "../lib/salesnav-filters.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const realFetch = globalThis.fetch;

/** The search the app sends when a person ticks Language, Connection, Groups and Connections of (copied from production traffic). */
const APP_PARAMS = {
    keywords: "growth",
    company_headcount: ["51-200", "201-500"],
    company_type: ["Privately Held", "Nonprofit"],
    seniority: ["director", "vice_president"],
    profile_language: ["en", "de"],
    network_distance: ["2nd", "3rd"],
    groups: { include: ["12560377"], exclude: [] },
    connections_of: { include: ["ACoAAAIcXx4BaQ5v9oWGphzTNLuqsvjgBg9VVOA"], exclude: [] },
    company: { include: ["105501115"], exclude: [] },
    location: { include: [], exclude: [] },
    following_your_company: true,
    past_colleague: false,
};

describe("salesnav-filters helpers", () => {
    it("turns the degree checkboxes into the numbers Unipile accepts", () => {
        expect(toNetworkDistance(["1st", "2nd", "3rd"])).toEqual([1, 2, 3]);
        expect(toNetworkDistance(["2nd", "2nd", 2, "3rd+", "4th", "", null])).toEqual([2, 3]);
        expect(toNetworkDistance([])).toEqual([]);
        expect(toNetworkDistance(undefined)).toEqual([]);
    });
    it("keeps only two-letter language codes", () => {
        expect(toLanguageCodes(["en", "DE", "english", "e", "en"])).toEqual(["en", "de"]);
        expect(toLanguageCodes({ include: ["fr"] })).toEqual(["fr"]);
    });
    it("unwraps include objects and id objects into a plain id list", () => {
        expect(toPlainIdList({ include: ["1", { id: "2" }], exclude: [] })).toEqual(["1", "2"]);
        expect(toPlainIdList([{ id: "9" }, "9", { id: "undefined" }])).toEqual(["9"]);
        expect(toPlainIdList({ include: [], exclude: [] })).toEqual([]);
    });
    it("writes company types the way Unipile does", () => {
        expect(toCompanyType("Nonprofit")).toBe("non_profit");
        expect(toCompanyType("Privately Held")).toBe("privately_held");
        expect(toCompanyType("non_profit")).toBe("non_profit");
        expect(toCompanyType("Educational Institution")).toBe("educational_institution");
    });
    it("finds excludes on filters LinkedIn cannot exclude by", () => {
        expect(unsupportedExcludes({ groups: { include: [], exclude: ["1"] }, connections_of: { include: [], exclude: ["a"] } })).toEqual(["Groups", "Connections of"]);
        expect(unsupportedExcludes({ groups: { include: ["1"], exclude: [] }, company: { exclude: ["5"] } })).toEqual([]);
        expect(unsupportedExcludes(undefined)).toEqual([]);
    });
});

describe("Sales Navigator search sends the shapes Unipile expects", () => {
    let fetchMock: any;
    beforeEach(() => {
        fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ items: [], paging: { total_count: 0 } }) }));
        globalThis.fetch = fetchMock;
        log.warn.mockClear();
    });
    afterEach(() => { globalThis.fetch = realFetch; });
    const sent = () => JSON.parse(fetchMock.mock.calls[0][1].body);

    it("sends plain arrays for degree, language, groups and connections of", async () => {
        await searchSalesNavigatorProfiles({ account_id: "acc", searchParams: APP_PARAMS }, log);
        const body = sent();
        expect(body.network_distance).toEqual([2, 3]);
        expect(body.profile_language).toEqual(["en", "de"]);
        expect(body.groups).toEqual(["12560377"]);
        expect(body.connections_of).toEqual(["ACoAAAIcXx4BaQ5v9oWGphzTNLuqsvjgBg9VVOA"]);
    });

    it("keeps the include/exclude shape for the filters that have it, and drops empty ones", async () => {
        await searchSalesNavigatorProfiles({ account_id: "acc", searchParams: APP_PARAMS }, log);
        const body = sent();
        expect(body.company).toEqual({ include: ["105501115"] });
        expect(body.seniority).toEqual({ include: ["director", "vice_president"] });
        expect(body.location).toBeUndefined();
        expect(body.following_your_company).toBe(true);
        expect(body.past_colleague).toBeUndefined();
        expect(body.company_headcount).toEqual([{ min: 51, max: 200 }, { min: 201, max: 500 }]);
    });

    it("writes Nonprofit as non_profit", async () => {
        await searchSalesNavigatorProfiles({ account_id: "acc", searchParams: APP_PARAMS }, log);
        expect(sent().company_type).toEqual(["privately_held", "non_profit"]);
    });

    it("leaves degree, language, groups and connections of out when nothing is ticked", async () => {
        await searchSalesNavigatorProfiles({ account_id: "acc", searchParams: { keywords: "ceo", network_distance: [], profile_language: [], groups: { include: [], exclude: [] }, connections_of: { include: [], exclude: [] } } }, log);
        const body = sent();
        expect(body).toEqual({ api: "sales_navigator", category: "people", keywords: "ceo" });
    });

    it("refuses an exclude on groups without calling LinkedIn, and says why", async () => {
        const res: any = await searchSalesNavigatorProfiles({ account_id: "acc", searchParams: { groups: { include: [], exclude: ["12560377"] } } }, log);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(res.items).toEqual([]);
        expect(res.message).toContain("cannot exclude by Groups");
    });

    it("does not blame the subscription when LinkedIn rejects the filters", async () => {
        fetchMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({ detail: "One or more request parameters are invalid. Classic - People ... Sales Navigator - People" }) });
        const res: any = await searchSalesNavigatorProfiles({ account_id: "acc", searchParams: { keywords: "x" } }, log);
        expect(res.error).toBe("Invalid search parameters");
        expect(res.message).not.toMatch(/subscription|access/i);
        expect(log.warn).toHaveBeenCalled();
    });

    it("still reports a missing Sales Navigator subscription", async () => {
        fetchMock.mockResolvedValue({ ok: false, status: 403, json: async () => ({ type: "errors/feature_not_subscribed" }) });
        const res: any = await searchSalesNavigatorProfiles({ account_id: "acc", searchParams: { keywords: "x" } }, log);
        expect(res.needsUpgrade).toBe(true);
    });
});

describe("Auto Import builds the same shapes", () => {
    it("sends plain arrays and Unipile's own values", () => {
        const p: any = buildSalesNavigatorPayload(APP_PARAMS);
        expect(p.api).toBe("sales_navigator");
        expect(p.network_distance).toEqual([2, 3]);
        expect(p.profile_language).toEqual(["en", "de"]);
        expect(p.groups).toEqual(["12560377"]);
        expect(p.connections_of).toEqual(["ACoAAAIcXx4BaQ5v9oWGphzTNLuqsvjgBg9VVOA"]);
        expect(p.company_type).toEqual(["privately_held", "non_profit"]);
        expect(p.seniority).toEqual({ include: ["director", "vice_president"] });
    });
    it("falls back to all degrees when none is ticked", () => {
        expect((buildSalesNavigatorPayload({ keywords: "ceo" }) as any).network_distance).toEqual([1, 2, 3]);
        expect((buildSalesNavigatorPayload({ keywords: "ceo", network_distance: [] }) as any).network_distance).toEqual([1, 2, 3]);
    });
    it("refuses an exclude on connections of instead of ignoring it", () => {
        expect(() => buildSalesNavigatorPayload({ connections_of: { include: [], exclude: ["ACo1"] } })).toThrow(/cannot exclude by Connections of/);
    });
});
