import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: vi.fn(), execute: vi.fn(), getPool: vi.fn(() => ({})) }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({
    resolveUnipileAccountId: vi.fn(async () => ({ unipileAccountId: "uni-1" })),
}));
vi.mock("../lib/unipile.js", () => ({ getUnipileConfig: () => ({ apiKey: "k", apiUrl: "https://unipile.test" }) }));

import { searchSalesNavigatorProfiles } from "../services/search-sales-navigator-profiles.service.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const realFetch = globalThis.fetch;

describe("Sales Navigator search paging", () => {
    let fetchMock: any;
    beforeEach(() => {
        fetchMock = vi.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => ({ items: [{ id: "a" }], paging: { total_count: 1234 }, cursor: "NEXT-PAGE" }),
        }));
        globalThis.fetch = fetchMock;
    });
    afterEach(() => { globalThis.fetch = realFetch; });

    it("returns Unipile's continuation cursor so the UI can ask for more", async () => {
        const res: any = await searchSalesNavigatorProfiles({ account_id: "acc", searchParams: { keywords: "ceo" } }, log);
        expect(res.cursor).toBe("NEXT-PAGE");
        expect(fetchMock.mock.calls[0][0]).not.toContain("cursor=");
    });

    it("passes the cursor through to Unipile for the next page", async () => {
        await searchSalesNavigatorProfiles({ account_id: "acc", searchParams: { keywords: "ceo" }, cursor: "a b/c" }, log);
        expect(fetchMock.mock.calls[0][0]).toContain("cursor=a%20b%2Fc");
    });

    it("reports no cursor on the last page", async () => {
        fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ items: [], paging: {} }) });
        const res: any = await searchSalesNavigatorProfiles({ account_id: "acc", searchParams: { keywords: "ceo" } }, log);
        expect(res.cursor).toBeNull();
    });
});
