/**
 * Repairing the stored chat ids of an account whose Unipile id changed (lib/linkedin-chat-repair.ts, cron:repair-chat-ids).
 *
 * After an account is removed at Unipile and connected again, every leads.chat_id of the account answers 404. The repair reads the account's chat list once
 * and points every lead whose stored chat is gone at the account's chat with the same person (matched on attendee_provider_id = leads.profile_id), moving
 * the inbox flags (keyed `li:<chat id>`) with it. It never gives a chat to a lead without one, never touches a live chat id, is idempotent, and does
 * nothing from a failed, empty or partial list.
 *
 * Real MariaDB; Unipile's chat list is a stubbed fetch. Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB with the schema and migrations.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

describe.skipIf(!URL_)("chat id repair after a reconnect (real database)", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let repair: any, recent: any, job: any;
    const realFetch = globalThis.fetch;
    const RUN = randomUUID().slice(0, 8);
    const WS = `repair-ws-${RUN}`;
    const ACC = randomUUID();
    const UNI = `uni-new-${RUN}`;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const respond = (status: number, body: any) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
    let pages: any[][] = [];
    let listStatus = 200;
    let listCalls = 0;
    const L: Record<string, string> = {};

    const chat = (id: string, person: string, type: number | undefined = 0) => ({ id, attendee_provider_id: person, ...(type === undefined ? {} : { type }) });
    const addLead = async (key: string, over: Record<string, any> = {}) => {
        const id = randomUUID();
        L[key] = id;
        const row = { id, workspace_id: WS, lead_sheet_id: "repair-sheet", profile_id: `ACo-${key}-${RUN}`, name: `Lead ${key}`, status: "messaged", process_step: "follow_up_message", assigned_account_id: ACC, chat_id: `old-${key}`, created_at: new Date(), updated_at: new Date(), ...over };
        await execute(`INSERT INTO leads (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, Object.values(row));
        return id;
    };
    const chatOf = async (key: string) => (await queryOne(`SELECT chat_id FROM leads WHERE id = ?`, [L[key]])).chat_id;
    const account = () => ({ id: ACC, account_id: UNI });
    const person = (key: string) => `ACo-${key}-${RUN}`;

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.UNIPILE_API_KEY = "k";
        process.env.UNIPILE_API_URL = "http://unipile.test";
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        const m: any = await import("../lib/linkedin-chat-repair.js");
        repair = m.repairChatIdsForAccount;
        recent = m.accountsReconnectedRecently;
        ({ runCronRepairChatIdsJob: job } = (await import("../queues/cron-repair-chat-ids.job.js")) as any);
        await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [WS, WS, `u-${RUN}`]);
        await execute(
            `INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, first_name, last_name, status) VALUES (?, ?, ?, ?, ?, 'Repair Account', 'R', 'A', 'active')`,
            [ACC, WS, UNI, `prov-${RUN}`, `u-${RUN}`],
        );
    }, 90_000);
    afterAll(async () => {
        globalThis.fetch = realFetch;
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS]);
        await execute(`DELETE FROM inbox_conversation_state WHERE workspace_id = ?`, [WS]);
        await execute(`DELETE FROM linkedin_account_aliases WHERE account_row_id = ?`, [ACC]);
        await execute(`DELETE FROM linkedin_accounts WHERE id = ?`, [ACC]);
        await execute(`DELETE FROM workspaces WHERE id = ?`, [WS]);
        await closePool?.();
    });
    beforeEach(async () => {
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS]);
        await execute(`DELETE FROM inbox_conversation_state WHERE workspace_id = ?`, [WS]);
        await execute(`DELETE FROM linkedin_account_aliases WHERE account_row_id = ?`, [ACC]);
        log.warn.mockClear();
        pages = [];
        listStatus = 200;
        listCalls = 0;
        globalThis.fetch = vi.fn(async (url: any) => {
            const u = String(url);
            if (!u.includes("/api/v1/chats?")) return respond(500, {});
            listCalls++;
            if (listStatus !== 200) return respond(listStatus, {});
            const cursor = new URL(u).searchParams.get("cursor");
            const i = cursor ? Number(cursor) : 0;
            return respond(200, { items: pages[i] ?? [], cursor: i + 1 < pages.length ? String(i + 1) : null });
        }) as any;
    });

    it("points every lead whose stored chat is gone at the account's chat with that person", async () => {
        await addLead("a");
        await addLead("b");
        pages = [[chat("new-a", person("a")), chat("new-b", person("b")), chat("new-other", "someone-else")]];
        const r = await repair(account(), log);
        expect(r).toMatchObject({ listed: 3, complete: true, withChatId: 2, stale: 2, fixed: 2, unmatched: 0 });
        expect(await chatOf("a")).toBe("new-a");
        expect(await chatOf("b")).toBe("new-b");
    });

    it("reads a long list in pages (the person's chat is on a later page)", async () => {
        await addLead("late");
        pages = [[chat("x1", "n1")], [chat("x2", "n2")], [chat("new-late", person("late"))]];
        await repair(account(), log);
        expect(listCalls).toBe(3);
        expect(await chatOf("late")).toBe("new-late");
    });

    it("never touches a chat id that is still a live chat of the account", async () => {
        await addLead("live", { chat_id: "already-valid" });
        pages = [[chat("already-valid", person("live")), chat("another-thread", person("live"))]];
        const r = await repair(account(), log);
        expect(r).toMatchObject({ stale: 0, fixed: 0 });
        expect(await chatOf("live")).toBe("already-valid");
    });

    it("takes the person's newest one-to-one chat when they have several, and ignores group chats", async () => {
        await addLead("multi");
        pages = [[chat("group-chat", person("multi"), 1), chat("newest", person("multi")), chat("older", person("multi"))]];
        await repair(account(), log);
        expect(await chatOf("multi")).toBe("newest");
    });

    it("never gives a chat to a lead that has none (old conversations are not the campaign's to answer)", async () => {
        const noChat = await addLead("none", { chat_id: null });
        const emptyChat = await addLead("empty", { chat_id: "" });
        pages = [[chat("c-none", person("none")), chat("c-empty", person("empty"))]];
        const r = await repair(account(), log);
        expect(r.withChatId).toBe(0);
        expect((await queryOne(`SELECT chat_id FROM leads WHERE id = ?`, [noChat])).chat_id).toBeNull();
        expect((await queryOne(`SELECT chat_id FROM leads WHERE id = ?`, [emptyChat])).chat_id).toBe("");
    });

    it("leaves a lead with no chat in the list as it is and counts it (a later run tries again)", async () => {
        await addLead("missing");
        pages = [[chat("c1", "someone-else")]];
        const r = await repair(account(), log);
        expect(r).toMatchObject({ stale: 1, fixed: 0, unmatched: 1 });
        expect(await chatOf("missing")).toBe("old-missing");
        pages = [[chat("c1", "someone-else"), chat("now-synced", person("missing"))]];
        const again = await repair(account(), log);
        expect(again.fixed).toBe(1);
        expect(await chatOf("missing")).toBe("now-synced");
    });

    it("only the account's own leads: a lead of another account or none keeps its chat id", async () => {
        await addLead("other", { assigned_account_id: randomUUID() });
        await addLead("unassigned", { assigned_account_id: null });
        pages = [[chat("n1", person("other")), chat("n2", person("unassigned"))]];
        const r = await repair(account(), log);
        expect(r.withChatId).toBe(0);
        expect(await chatOf("other")).toBe("old-other");
        expect(await chatOf("unassigned")).toBe("old-unassigned");
    });

    it("moves the inbox flags (read, archived, assigned) of the old conversation to the new one, keeping a row the new key already has", async () => {
        await addLead("flags");
        await addLead("both");
        const ins = (key: string, user: string, archived: boolean) =>
            execute(`INSERT INTO inbox_conversation_state (workspace_id, user_id, conversation_key, archived_at, force_unread) VALUES (?, ?, ?, ${archived ? "NOW(3)" : "NULL"}, 0)`, [WS, user, key]);
        await ins("li:old-flags", "u1", true);
        await ins("li:old-flags", "*", false);
        await ins("li:old-both", "u1", true);
        await ins("li:new-both", "u1", false); // the new conversation already has its own state
        pages = [[chat("new-flags", person("flags")), chat("new-both", person("both"))]];
        const r = await repair(account(), log);
        expect(r.inboxStateMoved).toBe(2);
        const keys = (await query(`SELECT conversation_key k, user_id u, archived_at IS NOT NULL a FROM inbox_conversation_state WHERE workspace_id = ? ORDER BY k, u`, [WS])).map((x: any) => `${x.k}|${x.u}|${Number(x.a)}`);
        expect(keys).toContain("li:new-flags|u1|1");
        expect(keys).toContain("li:new-flags|*|0");
        expect(keys).not.toContain("li:old-flags|u1|1");
        // the row the new key already had is kept, the old one stays where it was (nothing is deleted)
        expect(keys).toContain("li:new-both|u1|0");
        expect(keys).toContain("li:old-both|u1|1");
    });

    it("is idempotent: a second run finds nothing stale", async () => {
        await addLead("a");
        pages = [[chat("new-a", person("a"))]];
        expect((await repair(account(), log)).fixed).toBe(1);
        const second = await repair(account(), log);
        expect(second).toMatchObject({ stale: 0, fixed: 0 });
        expect(await chatOf("a")).toBe("new-a");
    });

    it("dry run writes nothing but reports what it would fix", async () => {
        await addLead("a");
        pages = [[chat("new-a", person("a"))]];
        const r = await repair(account(), log, { apply: false });
        expect(r).toMatchObject({ stale: 1, fixed: 1 });
        expect(await chatOf("a")).toBe("old-a");
    });

    it("does nothing from a failed or an empty list", async () => {
        await addLead("a");
        listStatus = 503;
        expect(await repair(account(), log)).toMatchObject({ skipped: "list_failed", fixed: 0 });
        listStatus = 200;
        pages = [[]];
        expect(await repair(account(), log)).toMatchObject({ skipped: "no_chats_yet", fixed: 0 });
        expect(await chatOf("a")).toBe("old-a");
    });

    it("accountsReconnectedRecently returns only live, active accounts whose Unipile id changed in the window", async () => {
        expect((await recent(7)).some((a: any) => a.id === ACC)).toBe(false);
        await execute(`INSERT INTO linkedin_account_aliases (unipile_account_id, account_row_id, workspace_id, replaced_at) VALUES (?, ?, ?, DATE_SUB(NOW(3), INTERVAL 2 DAY))`, [`old-${RUN}`, ACC, WS]);
        expect((await recent(7)).some((a: any) => a.id === ACC)).toBe(true);
        expect((await recent(1)).some((a: any) => a.id === ACC)).toBe(false);
        await execute(`UPDATE linkedin_accounts SET removed_at = NOW(3) WHERE id = ?`, [ACC]);
        expect((await recent(7)).some((a: any) => a.id === ACC)).toBe(false);
        await execute(`UPDATE linkedin_accounts SET removed_at = NULL WHERE id = ?`, [ACC]);
    });

    it("the hourly job repairs the recently reconnected account and reports how many it fixed", async () => {
        await execute(`INSERT INTO linkedin_account_aliases (unipile_account_id, account_row_id, workspace_id, replaced_at) VALUES (?, ?, ?, DATE_SUB(NOW(3), INTERVAL 1 DAY))`, [`old2-${RUN}`, ACC, WS]);
        await addLead("job");
        pages = [[chat("new-job", person("job"))]];
        const out: any = await job(log);
        expect(out.success).toBe(true);
        expect(out.results.find((x: any) => x.account_id === ACC)).toMatchObject({ fixed: 1 });
        expect(await chatOf("job")).toBe("new-job");
    });
});
