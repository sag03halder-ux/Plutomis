/**
 * Chat-id repair after a reconnect (lib/linkedin-chat-repair.ts), the parts that need no database: which leads are looked at (the account's row, the
 * person's removed rows and earlier Unipile ids, inside the workspace), the background run after a connect (never throws, one retry), the whole-list
 * match used by /chats/messages and /chats/refresh-ids, and the alias bump of a revived row. SQL is answered by a small stub; Unipile is a stubbed fetch.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    rows: {} as Record<string, any[]>,
    calls: [] as { sql: string; params: any[] }[],
    leads: [] as any[],
}));
vi.mock("@plutomis/db", () => ({
    query: vi.fn(async (sql: string, params: any[] = []) => {
        db.calls.push({ sql, params });
        if (/FROM linkedin_accounts WHERE id = \?/.test(sql)) return db.rows.own ?? [];
        if (/FROM linkedin_accounts WHERE workspace_id = \? AND provider_id = \?/.test(sql)) return db.rows.person ?? [];
        if (/FROM linkedin_account_aliases/.test(sql)) return db.rows.aliases ?? [];
        if (/FROM leads/.test(sql)) return db.leads;
        if (/COUNT\(\*\)/.test(sql)) return [{ n: 0 }];
        return [];
    }),
    queryOne: vi.fn(async (sql: string, params: any[] = []) => {
        db.calls.push({ sql, params });
        return /FROM linkedin_account_aliases WHERE account_row_id = \? ORDER BY replaced_at DESC LIMIT 1/.test(sql) ? (db.rows.newestAlias?.[0] ?? null) : null;
    }),
    execute: vi.fn(async (sql: string, params: any[] = []) => {
        db.calls.push({ sql, params });
        return { affectedRows: 1 };
    }),
}));

import { fetchAllChats, newestChatByPerson, personAccountRefs, repairChatIdsAfterReconnect, repairChatIdsForAccount } from "../lib/linkedin-chat-repair.js";
import { markAliasesReplacedNow as markAliasesReplacedNowForTest } from "../lib/linkedin-account-lifecycle.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const realFetch = globalThis.fetch;
const respond = (status: number, body: any) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const chat = (id: string, person: string, type: number | undefined = 0) => ({ id, attendee_provider_id: person, ...(type === undefined ? {} : { type }) });
const stubList = (pages: any[][], status = 200) => {
    const urls: string[] = [];
    globalThis.fetch = vi.fn(async (url: any) => {
        urls.push(String(url));
        if (status !== 200) return respond(status, {});
        const cursor = new URL(String(url)).searchParams.get("cursor");
        const i = cursor ? Number(cursor) : 0;
        return respond(200, { items: pages[i] ?? [], cursor: i + 1 < pages.length ? String(i + 1) : null });
    }) as any;
    return urls;
};
const leadsSelect = () => db.calls.find((c) => /FROM leads/.test(c.sql));
const updates = () => db.calls.filter((c) => /^\s*UPDATE leads SET chat_id/.test(c.sql));

beforeAll(() => {
    process.env.UNIPILE_API_KEY = "k";
    process.env.UNIPILE_API_URL = "http://unipile.test";
});
beforeEach(() => {
    db.calls = [];
    db.rows = {};
    db.leads = [];
    log.warn.mockClear();
});
afterEach(() => {
    globalThis.fetch = realFetch;
});

const ROW = { id: "row-new", account_id: "uni-new", workspace_id: "ws-1", provider_id: "ACoPerson" };

describe("which leads the repair looks at", () => {
    it("takes the leads of the workspace assigned to the account's row, the person's REMOVED rows, and their Unipile ids and aliases", async () => {
        db.rows.person = [
            { id: "row-new", account_id: "uni-new", removed_at: null },
            { id: "row-old", account_id: "", removed_at: new Date() },
            { id: "row-other-live", account_id: "uni-other", removed_at: null },
        ];
        db.rows.aliases = [{ unipile_account_id: "uni-alias-1" }, { unipile_account_id: "uni-alias-2" }];
        stubList([[chat("c-new", "ACoLead")]]);
        await repairChatIdsForAccount(ROW, log, { apply: false });
        const sel = leadsSelect()!;
        expect(sel.sql).toMatch(/WHERE workspace_id = \? AND assigned_account_id IN \(/);
        expect(sel.params[0]).toBe("ws-1");
        expect(sel.params.slice(1).sort()).toEqual(["row-new", "row-old", "uni-alias-1", "uni-alias-2", "uni-new"].sort());
        // another LIVE row of the person has its own Unipile account and chat list: its leads are not judged against this one
        expect(sel.params).not.toContain("row-other-live");
        expect(sel.params).not.toContain("uni-other");
    });

    it("reads the workspace and provider id from the row when the caller gives only id and Unipile id", async () => {
        db.rows.own = [{ workspace_id: "ws-1", provider_id: "ACoPerson" }];
        db.rows.person = [{ id: "row-new", account_id: "uni-new", removed_at: null }];
        stubList([[chat("c-new", "ACoLead")]]);
        const r = await repairChatIdsForAccount({ id: "row-new", account_id: "uni-new" }, log, { apply: false });
        expect(r.personRows).toBe(1);
        expect(leadsSelect()!.params[0]).toBe("ws-1");
    });

    it("never leaves the workspace: a row without a workspace or a usable provider id is just itself", async () => {
        const scope = await personAccountRefs({ id: "x1", workspace_id: "pending-workspace", provider_id: "pending-provider" });
        expect(scope).toMatchObject({ workspaceId: null, providerId: null, rowIds: ["x1"], refs: ["x1"] });
        expect(db.calls.some((c) => /FROM linkedin_accounts WHERE workspace_id/.test(c.sql))).toBe(false);
        stubList([[chat("c", "p")]]);
        await repairChatIdsForAccount({ id: "x1", account_id: "uni-x", workspace_id: "pending-workspace", provider_id: "pending-provider" }, log, { apply: false });
        expect(leadsSelect()!.sql).toMatch(/WHERE assigned_account_id = \?/);
        expect(leadsSelect()!.params).toEqual(["x1"]);
    });

    it("only leads that HAVE a stored chat are selected (a lead with none never gets one)", async () => {
        stubList([[chat("c", "p")]]);
        await repairChatIdsForAccount(ROW, log, { apply: false });
        expect(leadsSelect()!.sql).toMatch(/chat_id IS NOT NULL AND chat_id <> ''/);
    });

    it("repairs a lead of the old row: stale stored chat, matched by person in the new account's list", async () => {
        db.rows.person = [{ id: "row-new", account_id: "uni-new", removed_at: null }, { id: "row-old", account_id: "", removed_at: new Date() }];
        db.leads = [
            { id: "lead-1", workspace_id: "ws-1", profile_id: "ACoA", chat_id: "dead-1" },
            { id: "lead-2", workspace_id: "ws-1", profile_id: "ACoB", chat_id: "still-valid" },
            { id: "lead-3", workspace_id: "ws-1", profile_id: "ACoC", chat_id: "dead-3" },
        ];
        stubList([[chat("new-a", "ACoA"), chat("still-valid", "ACoB"), chat("group", "ACoC", 1)]]);
        const r = await repairChatIdsForAccount(ROW, log, { apply: true });
        expect(r).toMatchObject({ withChatId: 3, stale: 2, fixed: 1, unmatched: 1 });
        const u = updates();
        expect(u).toHaveLength(1);
        expect(u[0].params[0]).toBe("new-a");
        expect(u[0].params[2]).toBe("lead-1");
        expect(u[0].params[3]).toBe("dead-1"); // only if it still holds the stale id
    });

    it("writes nothing in a dry run, and nothing from a partial list", async () => {
        db.leads = [{ id: "lead-1", workspace_id: "ws-1", profile_id: "ACoA", chat_id: "dead-1" }];
        stubList([[chat("new-a", "ACoA")]]);
        expect(await repairChatIdsForAccount(ROW, log, { apply: false })).toMatchObject({ stale: 1, fixed: 1 });
        expect(updates()).toHaveLength(0);
        // 40 pages never end: the list is partial, so a stored id missing from it proves nothing
        globalThis.fetch = vi.fn(async () => respond(200, { items: [chat("x", "someone")], cursor: "more" })) as any;
        const r = await repairChatIdsForAccount(ROW, log, { apply: true });
        expect(r).toMatchObject({ complete: false, stale: 0, fixed: 0 });
        expect(updates()).toHaveLength(0);
    });
});

describe("whole-list match (routes /chats/messages and /chats/refresh-ids)", () => {
    it("fetchAllChats follows the cursor past 50 chats, 250 per page", async () => {
        const page1 = Array.from({ length: 250 }, (_, i) => chat(`a${i}`, `p${i}`));
        const page2 = [chat("far-away", "ACoOld")];
        const urls = stubList([page1, page2]);
        const list = await fetchAllChats("uni-new", log);
        expect(list).toMatchObject({ ok: true, complete: true });
        expect(list.chats).toHaveLength(251);
        expect(urls).toHaveLength(2);
        expect(urls[0]).toContain("limit=250");
        expect(newestChatByPerson(list.chats).get("ACoOld")).toBe("far-away");
    });
    it("newestChatByPerson: newest one-to-one chat of a person, group chats and chats without id ignored", () => {
        const m = newestChatByPerson([{ attendee_provider_id: "p0" }, chat("g", "p", 1), chat("newest", "p"), chat("older", "p"), chat("typeless", "q", undefined)]);
        expect(m.get("p")).toBe("newest");
        expect(m.get("q")).toBe("typeless");
        expect(m.has("p0")).toBe(false);
    });
    it("a list that cannot be read is reported, never thrown", async () => {
        stubList([], 503);
        expect(await fetchAllChats("uni-new", log)).toMatchObject({ ok: false, chats: [], complete: false });
        globalThis.fetch = vi.fn(async () => { throw new Error("down"); }) as any;
        expect(await fetchAllChats("uni-new", log)).toMatchObject({ ok: false });
    });
});

describe("repairChatIdsAfterReconnect (background, after the connect)", () => {
    it("repairs once when the chats are there", async () => {
        db.leads = [{ id: "lead-1", workspace_id: "ws-1", profile_id: "ACoA", chat_id: "dead-1" }];
        const urls = stubList([[chat("new-a", "ACoA")]]);
        const r = await repairChatIdsAfterReconnect(ROW, log, { retryAfterMs: 5 });
        expect(r).toMatchObject({ fixed: 1 });
        expect(urls).toHaveLength(1);
    });
    it("tries once more when Unipile has not synced the chats yet", async () => {
        let call = 0;
        globalThis.fetch = vi.fn(async () => respond(200, { items: ++call === 1 ? [] : [chat("new-a", "ACoA")], cursor: null })) as any;
        db.leads = [{ id: "lead-1", workspace_id: "ws-1", profile_id: "ACoA", chat_id: "dead-1" }];
        const r = await repairChatIdsAfterReconnect(ROW, log, { retryAfterMs: 5 });
        expect(call).toBe(2);
        expect(r).toMatchObject({ fixed: 1 });
    });
    it("never throws or rejects, whatever fails", async () => {
        globalThis.fetch = vi.fn(async () => { throw new Error("network down"); }) as any;
        await expect(repairChatIdsAfterReconnect(ROW, log, { retryAfterMs: 5 })).resolves.toBeDefined();
        await expect(repairChatIdsAfterReconnect({ id: "", account_id: "" }, log, { retryAfterMs: 5 })).resolves.toBeDefined();
    });
});

describe("a revived row: the id it replaces counts as replaced now", () => {
    it("moves replaced_at of the row's NEWEST alias only (older ones keep their dates), so the hourly repair picks the account up; never throws", async () => {
        db.rows.newestAlias = [{ unipile_account_id: "uni-removed-with" }];
        await markAliasesReplacedNowForTest("row-old", log);
        const c = db.calls.find((x) => /UPDATE linkedin_account_aliases SET replaced_at = NOW\(3\) WHERE account_row_id = \? AND unipile_account_id = \?/.test(x.sql));
        expect(c?.params).toEqual(["row-old", "uni-removed-with"]);
        const { execute } = (await import("@plutomis/db")) as any;
        execute.mockRejectedValueOnce(new Error("db down"));
        await expect(markAliasesReplacedNowForTest("row-old", log)).resolves.toBeUndefined();
    });
    it("does nothing when the row has no alias", async () => {
        db.rows.newestAlias = [];
        await markAliasesReplacedNowForTest("row-old", log);
        expect(db.calls.some((x) => /UPDATE linkedin_account_aliases/.test(x.sql))).toBe(false);
    });
});
