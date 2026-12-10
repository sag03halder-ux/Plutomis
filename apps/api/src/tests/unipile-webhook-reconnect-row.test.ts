/**
 * createLinkedInAccountFromUnipile (create_from_callback): which row a reconnect updates, that the replaced Unipile id is always recorded and only the
 * allowed earlier accounts are deleted, and that the chat-id repair starts afterwards without ever failing the connect.
 * Stubbed SQL (a scripted candidate list) and a stubbed Unipile; the real service, lifecycle and cleanup code run.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
    candidates: [] as any[],
    aliases: [] as string[],
    liveHolders: {} as Record<string, boolean>,
    calls: [] as { kind: string; sql: string; params: any[] }[],
    repair: vi.fn(),
    otherLive: [] as any[],
}));
vi.mock("@plutomis/db", () => ({
    query: vi.fn(async (sql: string, params: any[] = []) => {
        h.calls.push({ kind: "query", sql, params });
        if (/SELECT \* FROM linkedin_accounts WHERE account_id = \? OR provider_id = \?/.test(sql)) return h.candidates;
        if (/FROM linkedin_account_aliases WHERE account_row_id/.test(sql)) return h.aliases.map((unipile_account_id) => ({ unipile_account_id }));
        if (/removed_at IS NULL AND id <> \?/.test(sql)) return h.otherLive;
        return [];
    }),
    queryOne: vi.fn(async (sql: string, params: any[] = []) => {
        h.calls.push({ kind: "queryOne", sql, params });
        if (/SELECT account_id FROM linkedin_accounts WHERE id = \? AND removed_at IS NULL/.test(sql)) return { account_id: NEW_ID };
        if (/FROM linkedin_account_aliases WHERE account_row_id = \? ORDER BY replaced_at DESC LIMIT 1/.test(sql)) return h.aliases[0] ? { unipile_account_id: h.aliases[0] } : null;
        if (/SELECT id FROM linkedin_accounts WHERE removed_at IS NULL AND account_id = \?/.test(sql)) return h.liveHolders[params[0]] ? { id: "holder" } : null;
        return null;
    }),
    execute: vi.fn(async (sql: string, params: any[] = []) => {
        h.calls.push({ kind: "execute", sql, params });
        return { affectedRows: 1 };
    }),
}));
vi.mock("../middleware/workspace-guard.js", () => ({ userCanAccessWorkspace: vi.fn(async () => true) }));
vi.mock("../lib/unipile.js", () => ({
    getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }),
    unipileFetch: vi.fn(async (path: string) => {
        if (path.startsWith("/api/v1/accounts/")) return { name: "Person", connection_params: { im: { id: PROVIDER, username: "person", publicIdentifier: "person" } } };
        return { first_name: "P", last_name: "Q", work_experience: [] };
    }),
}));
vi.mock("../lib/linkedin-account-type.js", () => ({ classifyLinkedInAccount: () => ({ accountType: "classic", isPremium: false }) }));
vi.mock("../services/linkedin-connect-invites.service.js", () => ({ markInviteConnected: vi.fn(), markInviteRefused: vi.fn() }));
vi.mock("../lib/linkedin-chat-repair.js", () => ({ repairChatIdsAfterReconnect: h.repair }));
vi.mock("../lib/linkedin-identity-claims.js", async (orig) => {
    const real: any = await orig();
    return { ...real, gateLinkedInConnect: vi.fn(async () => ({ outcome: "same_user", claimId: "c" })) };
});

const NEW_ID = "uni-new-8Ejm";
const PROVIDER = "ACoAAPersonXyz";
const WS = "ws-1";
const USER = "user-1";

import { handleUnipileWebhook } from "../services/unipile-webhook.service.js";

const log: any = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const realFetch = globalThis.fetch;
let deletedAtUnipile: string[] = [];

const row = (over: Record<string, any>) => ({ workspace_id: WS, provider_id: PROVIDER, account_id: "", user_id: USER, status: "active", removed_at: null, removed_reason: null, ...over });
const connect = () => handleUnipileWebhook(null, { action: "create_from_callback", account_id: NEW_ID, user_id: USER, workspace_id: WS }, log);
const execs = () => h.calls.filter((c) => c.kind === "execute");
const rowUpdate = () => execs().find((c) => /^\s*UPDATE linkedin_accounts SET\s+removed_at = NULL/.test(c.sql));
const aliasWrites = () => execs().filter((c) => /INSERT INTO linkedin_account_aliases/.test(c.sql)).map((c) => c.params[0]);
const placeholderDeletes = () => execs().filter((c) => /DELETE FROM linkedin_accounts WHERE id = \? AND workspace_id/.test(c.sql)).map((c) => c.params[0]);

beforeAll(() => {
    process.env.UNIPILE_WEBHOOK_LOG_FILE = "/tmp/claude-0/s/132519986730/scratchpad/unipile-webhook-test.log";
});
beforeEach(() => {
    h.candidates = [];
    h.aliases = [];
    h.liveHolders = {};
    h.calls = [];
    h.otherLive = [];
    h.repair.mockReset();
    h.repair.mockResolvedValue(null);
    deletedAtUnipile = [];
    globalThis.fetch = vi.fn(async (url: any, init: any) => {
        if (init?.method === "DELETE") deletedAtUnipile.push(decodeURIComponent(String(url).split("/").pop()!));
        return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
    }) as any;
});
afterEach(() => {
    globalThis.fetch = realFetch;
});

describe("which row a reconnect updates", () => {
    it("a LIVE row of the person here is updated, never a removed row of the same person", async () => {
        h.candidates = [
            row({ id: "removed-row", account_id: "", removed_at: new Date(), removed_reason: "user_remove" }),
            row({ id: "live-row", account_id: "uni-old" }),
        ];
        await connect();
        expect(rowUpdate()!.params.at(-1)).toBe("live-row");
        expect(execs().filter((c) => /^\s*UPDATE linkedin_accounts SET/.test(c.sql)).every((c) => c.params.at(-1) !== "removed-row")).toBe(true);
        expect(aliasWrites()).toContain("uni-old");
        expect(deletedAtUnipile).toEqual(["uni-old"]);
        expect(execs().some((c) => /INSERT INTO linkedin_accounts/.test(c.sql))).toBe(false);
    });

    it("a removed row is revived only when there is no live row of the person here", async () => {
        h.candidates = [row({ id: "removed-row", account_id: "", removed_at: new Date(), removed_reason: "user_remove" })];
        await connect();
        expect(rowUpdate()!.params.at(-1)).toBe("removed-row");
        expect(rowUpdate()!.sql).toMatch(/removed_at = NULL, removed_reason = NULL/);
    });

    it("a merged duplicate is never revived: a new row is made instead", async () => {
        h.candidates = [row({ id: "merged-row", removed_at: new Date(), removed_reason: "merged" })];
        await connect();
        expect(rowUpdate()).toBeUndefined();
        expect(execs().some((c) => /INSERT INTO linkedin_accounts/.test(c.sql))).toBe(true);
    });

});

describe("a revived row (what the production incident was)", () => {
    const revive = () => {
        // removal emptied account_id after recording it as an alias (retireLinkedInAccounts)
        h.candidates = [row({ id: "0dd1526e", account_id: "", removed_at: new Date(), removed_reason: "user_remove" })];
        h.aliases = ["uni-removed-with"];
    };

    it("the same row comes back; there is no old id on the row to record, so the id it was removed with is marked replaced now", async () => {
        revive();
        await connect();
        expect(rowUpdate()!.params.at(-1)).toBe("0dd1526e");
        expect(aliasWrites()).toEqual([]); // nothing to record: the row's account_id was empty
        expect(execs().some((c) => /UPDATE linkedin_account_aliases SET replaced_at = NOW\(3\) WHERE account_row_id = \? AND unipile_account_id = \?/.test(c.sql) && c.params[0] === "0dd1526e" && c.params[1] === "uni-removed-with")).toBe(true);
    });

    it("deletion is exactly what it was: the row's own aliases, nothing else (a placeholder of another Unipile id is left alone)", async () => {
        revive();
        h.candidates.push({ id: "ph-other", workspace_id: "pending-workspace", provider_id: PROVIDER, account_id: "uni-someone", user_id: "pending-user", status: "active", removed_at: null });
        await connect();
        expect(deletedAtUnipile).toEqual(["uni-removed-with"]);
        expect(placeholderDeletes()).toEqual([]);
    });

    it("a placeholder of the new Unipile id is removed and that id is never deleted", async () => {
        revive();
        h.candidates.push({ id: "ph-new", workspace_id: "pending-workspace", provider_id: "pending-provider", account_id: NEW_ID, user_id: "pending-user", status: "connecting", removed_at: null });
        await connect();
        expect(placeholderDeletes()).toEqual(["ph-new"]);
        expect(deletedAtUnipile).not.toContain(NEW_ID);
    });

    it("never revives across workspaces: a LIVE row of the person in another workspace refuses the connect", async () => {
        h.candidates = [row({ id: "live-elsewhere", workspace_id: "ws-other", account_id: "uni-x" })];
        await expect(connect()).rejects.toMatchObject({ code: "linkedin_in_other_workspace" });
        expect(rowUpdate()).toBeUndefined();
        expect(h.repair).not.toHaveBeenCalled();
    });
});

describe("the live reconnect records the alias of the replaced Unipile id", () => {
    it("alias of the old id, deleted at Unipile only as the existing cleanup allows (the row's own old ids)", async () => {
        h.candidates = [row({ id: "live-row", account_id: "uni-old" })];
        h.aliases = ["uni-older"];
        await connect();
        expect(aliasWrites()).toEqual(["uni-old"]);
        expect(deletedAtUnipile.sort()).toEqual(["uni-old", "uni-older"]);
        expect(execs().some((c) => /UPDATE linkedin_account_aliases SET replaced_at/.test(c.sql))).toBe(false); // only a revive moves an old alias
    });
});

describe("the chat-id repair after a reconnect", () => {
    it("starts for the updated row with its new Unipile id, in the background", async () => {
        h.candidates = [row({ id: "live-row", account_id: "uni-old" })];
        await connect();
        expect(h.repair).toHaveBeenCalledTimes(1);
        expect(h.repair.mock.calls[0][0]).toMatchObject({ id: "live-row", account_id: NEW_ID, workspace_id: WS, provider_id: PROVIDER });
    });
    it("starts after a revive too", async () => {
        h.candidates = [row({ id: "removed-row", account_id: "", removed_at: new Date(), removed_reason: "user_remove" })];
        await connect();
        expect(h.repair).toHaveBeenCalledTimes(1);
        expect(h.repair.mock.calls[0][0]).toMatchObject({ id: "removed-row", account_id: NEW_ID });
    });
    it("does not wait for it: a repair that never finishes does not hold the connect", async () => {
        h.repair.mockReturnValue(new Promise(() => undefined));
        h.candidates = [row({ id: "live-row", account_id: "uni-old" })];
        await expect(connect()).resolves.toMatchObject({ message: expect.stringContaining("created") });
    });
    it("a repair that throws or rejects never fails the connect", async () => {
        h.candidates = [row({ id: "live-row", account_id: "uni-old" })];
        h.repair.mockImplementation(() => { throw new Error("boom"); });
        await expect(connect()).resolves.toBeDefined();
        h.repair.mockImplementation(() => Promise.reject(new Error("boom")));
        await expect(connect()).resolves.toBeDefined();
    });
    it("is not started for a brand new account, nor for a second delivery of the same connect", async () => {
        await connect();
        expect(h.repair).not.toHaveBeenCalled();
        h.candidates = [row({ id: "live-row", account_id: NEW_ID })];
        await connect();
        expect(h.repair).not.toHaveBeenCalled();
    });
});
