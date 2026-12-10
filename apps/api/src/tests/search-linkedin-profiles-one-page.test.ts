/** Manual LinkedIn search: exactly ONE Unipile request and ONE page, even when Unipile offers a next cursor. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/unipile.js", () => ({ getUnipileConfig: () => ({ apiKey: "k", apiUrl: "https://unipile.test" }) }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({ resolveUnipileAccountId: async () => ({ unipileAccountId: "acc-1" }) }));
import { searchLinkedInProfiles } from "../services/search-linkedin-profiles.service.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const page = (ids: string[], cursor: string | null) => ({ ok: true, status: 200, json: async () => ({ items: ids.map((id) => ({ id, name: `P ${id}` })), cursor }), text: async () => "" });

describe("manual search is one request, one page", () => {
    let fetchMock: any;
    beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
    afterEach(() => vi.unstubAllGlobals());

    it("makes a single Unipile call even when a next cursor is returned, and passes the cursor back", async () => {
        fetchMock.mockResolvedValue(page(["a", "b", "c"], "next-1"));
        const r = await searchLinkedInProfiles({ account_id: "x", keywords: ["ceo"] }, log);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(r.items.map((i: any) => i.id)).toEqual(["a", "b", "c"]);
        expect(r.paging).toEqual({ next_cursor: "next-1", has_more: true });
    });

    it("no cursor from Unipile means no more pages, still one call", async () => {
        fetchMock.mockResolvedValue(page(["a"], null));
        const r = await searchLinkedInProfiles({ account_id: "x", keywords: "ceo" }, log);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(r.paging).toEqual({ next_cursor: null, has_more: false });
    });

    it("a load-more press sends the cursor in that one request", async () => {
        fetchMock.mockResolvedValue(page(["d"], null));
        await searchLinkedInProfiles({ account_id: "x", keywords: ["ceo"], cursor_id: "next-1" }, log);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).cursor_id).toBe("next-1");
    });

    it("drops duplicate ids inside the page and surfaces an Unipile error", async () => {
        fetchMock.mockResolvedValueOnce(page(["a", "a", "b"], null));
        const r = await searchLinkedInProfiles({ account_id: "x", keywords: ["ceo"] }, log);
        expect(r.items).toHaveLength(2);
        fetchMock.mockResolvedValueOnce({ ok: false, status: 429, text: async () => "slow down" });
        await expect(searchLinkedInProfiles({ account_id: "x", keywords: ["ceo"] }, log)).rejects.toThrow(/429/);
    });
});
