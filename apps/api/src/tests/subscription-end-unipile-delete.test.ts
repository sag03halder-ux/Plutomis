import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
  A subscription that really ended: every live LinkedIn account of the user is marked removed in our database FIRST and then deleted at
  Unipile. A Unipile failure never blocks or undoes the removal, and the billing paths use this one function (never the bare removal).
*/

const h = vi.hoisted(() => ({
    order: [] as string[],
    liveRows: [] as any[],
    configured: true,
}));

vi.mock("@plutomis/db", () => ({
    query: vi.fn(async (sql: string) => {
        if (/FROM linkedin_accounts WHERE removed_at IS NULL/.test(sql)) return h.liveRows;
        return [];
    }),
    queryOne: vi.fn(async () => null),
    execute: vi.fn(async (sql: string) => {
        if (/UPDATE linkedin_accounts SET status = 'removed'/.test(sql)) {
            h.order.push("mark_removed");
            return { affectedRows: h.liveRows.length };
        }
        return { affectedRows: 0 };
    }),
}));
vi.mock("../lib/unipile.js", () => ({
    getUnipileConfig: () => {
        if (!h.configured) throw new Error("UNIPILE_API_KEY and UNIPILE_API_URL are required");
        return { apiKey: "test-key", apiUrl: "https://unipile.test" };
    },
}));

const { deleteAccountsAtUnipile, endAccountsForEndedSubscription } = await import("../lib/linkedin-account-lifecycle.js");

const rows = (...ids: string[]) => ids.map((u, i) => ({ id: `row-${i}`, workspace_id: "ws-1", account_id: u }));
let fetchMock: ReturnType<typeof vi.fn>;
const respond = (status: number) => ({ ok: status >= 200 && status < 300, status, text: async () => "" });

beforeEach(() => {
    h.order = [];
    h.liveRows = [];
    h.configured = true;
    fetchMock = vi.fn(async () => respond(200));
    vi.stubGlobal("fetch", fetchMock);
});

describe("a subscription that ended deletes the LinkedIn accounts at Unipile too", () => {
    it("marks the rows removed first, then deletes each Unipile account with the API key", async () => {
        h.liveRows = rows("uni-1", "uni-2");
        fetchMock.mockImplementation(async () => { h.order.push("unipile_delete"); return respond(200); });
        const res = await endAccountsForEndedSubscription("user-1");
        expect(res.removed).toBe(2);
        expect(res.unipile).toEqual({ deleted: 2, already_gone: 0, failed: 0 });
        expect(h.order).toEqual(["mark_removed", "unipile_delete", "unipile_delete"]);
        expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["https://unipile.test/api/v1/accounts/uni-1", "https://unipile.test/api/v1/accounts/uni-2"]);
        for (const c of fetchMock.mock.calls) {
            expect(c[1].method).toBe("DELETE");
            expect(c[1].headers["X-API-KEY"]).toBe("test-key");
        }
    });

    it("counts a 404 as already gone and a server error as failed, without stopping or undoing the removal", async () => {
        h.liveRows = rows("uni-1", "uni-2", "uni-3");
        fetchMock.mockResolvedValueOnce(respond(404)).mockResolvedValueOnce(respond(500)).mockResolvedValueOnce(respond(200));
        const warn = vi.fn();
        const res = await endAccountsForEndedSubscription("user-1", { warn });
        expect(res.removed).toBe(3);
        expect(res.unipile).toEqual({ deleted: 1, already_gone: 1, failed: 1 });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(warn.mock.calls)).not.toContain("test-key");
    });

    it("does not throw when the network fails, and the rows are still marked removed", async () => {
        h.liveRows = rows("uni-1");
        fetchMock.mockRejectedValue(new Error("socket hang up"));
        const res = await endAccountsForEndedSubscription("user-1");
        expect(res.removed).toBe(1);
        expect(res.unipile.failed).toBe(1);
        expect(h.order).toEqual(["mark_removed"]);
    });

    it("calls nothing at Unipile when the user has no live account", async () => {
        h.liveRows = [];
        const res = await endAccountsForEndedSubscription("user-1");
        expect(res).toEqual({ removed: 0, unipile: { deleted: 0, already_gone: 0, failed: 0 } });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("reports failures (and calls nothing) when Unipile is not configured", async () => {
        h.configured = false;
        const warn = vi.fn();
        const res = await deleteAccountsAtUnipile(["uni-1", "uni-2"], { warn });
        expect(res).toEqual({ deleted: 0, already_gone: 0, failed: 2 });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("skips empty and repeated ids and encodes the id in the address", async () => {
        const res = await deleteAccountsAtUnipile(["", "a/b", "a/b"]);
        expect(res.deleted).toBe(1);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe("https://unipile.test/api/v1/accounts/a%2Fb");
    });
});

describe("every removal after a subscription ended goes through endAccountsForEndedSubscription", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const file of ["razorpay-billing.service.ts", "stripe-seat-state.service.ts"]) {
        it(`${file} ends accounts through endAccountsAfterSubscriptionEnd and never calls the bare removal`, () => {
            const src = readFileSync(join(here, "..", "services", file), "utf8");
            expect(src).toContain("endAccountsAfterSubscriptionEnd(user.auth_user_id, log)");
            expect(src).not.toMatch(/retireLinkedInAccounts\(/);
        });
    }
    it("the grace period service removes through endAccountsForEndedSubscription and never the bare removal", () => {
        const src = readFileSync(join(here, "..", "services", "linkedin-removal-grace.service.ts"), "utf8");
        expect(src).toContain("endAccountsForEndedSubscription(userId, log)");
        expect(src).not.toMatch(/retireLinkedInAccounts\(/);
    });
});
