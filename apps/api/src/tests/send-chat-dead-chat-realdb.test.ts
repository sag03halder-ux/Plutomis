/**
 * A manual send (Inbox) and a bot reply to a lead whose stored chat id is gone at Unipile.
 *
 * The sender's "refresh" read /api/v1/users/chats, which is not a chat list (it returns the account owner's profile), so it never found the lead's chat and
 * every recovery ended in a brand-new chat. It now reads the real chat list (/api/v1/chats, matched on attendee_provider_id) and only then starts a new chat.
 * When recovery fails too and the failure is the lead's own, the lead gets an error note (and its follow-up sequence stops if it was still in it).
 *
 * Real MariaDB; Unipile's HTTP API is a stubbed fetch. Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB with the schema and migrations.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
const ACC = randomUUID();
vi.mock("../services/lib/unipile-account-resolver.js", () => ({ resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-manual", row: { id: ACC } }) }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: vi.fn() }));
vi.mock("../services/bot/outbound-log.service.js", () => ({ registerOutbound: async () => null, confirmOutbound: async () => undefined, abortOutbound: async () => undefined }));

describe.skipIf(!URL_)("manual send to a lead whose chat id is gone at Unipile", () => {
    let execute: any, queryOne: any, closePool: any, sendChat: any;
    const realFetch = globalThis.fetch;
    const RUN = randomUUID().slice(0, 8);
    const WS = `manualchat-ws-${RUN}`;
    const PROFILE = `ACoManual${RUN}`;
    const OLD_CHAT = "manual-old-chat";
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug() {} };
    let leadId: string;
    const calls: { method: string; url: string }[] = [];
    let behaviour: { oldChat: number; pages: any[][]; createStatus: number; accountSources: string[] };
    const respond = (status: number, body: any) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), json: async () => body });

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.UNIPILE_API_KEY = "k";
        process.env.UNIPILE_API_URL = "http://unipile.test";
        ({ execute, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ sendChatMessage: sendChat } = (await import("../services/send-chat-message.service.js")) as any);
        await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [WS, WS, `u-${RUN}`]);
        await execute(
            `INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, first_name, last_name, status) VALUES (?, ?, ?, ?, ?, 'Manual Sender', 'Manual', 'Sender', 'active')`,
            [ACC, WS, `uni-${RUN}`, `prov-${RUN}`, `u-${RUN}`],
        );
    }, 90_000);
    afterAll(async () => {
        globalThis.fetch = realFetch;
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS]);
        await execute(`DELETE FROM linkedin_accounts WHERE id = ?`, [ACC]);
        await execute(`DELETE FROM workspaces WHERE id = ?`, [WS]);
        await closePool?.();
    });
    beforeEach(async () => {
        calls.length = 0;
        log.warn.mockClear();
        await execute(`UPDATE linkedin_accounts SET daily_metrics = NULL WHERE id = ?`, [ACC]);
        behaviour = { oldChat: 404, pages: [[]], createStatus: 201, accountSources: ["OK"] };
        globalThis.fetch = vi.fn(async (url: any, init: any = {}) => {
            const u = String(url);
            const method = init.method || "GET";
            calls.push({ method, url: u });
            if (method === "POST" && u.includes(`/chats/${OLD_CHAT}/messages`)) return respond(behaviour.oldChat, { type: "errors/resource_not_found" });
            if (method === "GET" && u.includes("/api/v1/chats?")) return respond(200, { items: behaviour.pages[0] || [], cursor: null });
            if (method === "GET" && u.includes("/api/v1/accounts/uni-manual")) return respond(200, { sources: behaviour.accountSources.map((status) => ({ status })) });
            if (method === "POST" && u.endsWith("/api/v1/chats")) return behaviour.createStatus === 422 ? respond(422, { detail: "invalid_recipient" }) : respond(behaviour.createStatus, { chat_id: "manual-created", id: "m-created" });
            if (method === "POST" && u.includes("/chats/manual-refreshed/messages")) return respond(201, { id: "m-refreshed" });
            if (method === "POST" && u.includes("/chats/manual-created/messages")) return respond(201, { id: "m-created-2" });
            return respond(500, {});
        }) as any;
        leadId = randomUUID();
        await execute(
            `INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, first_name, status, process_step, chat_id, assigned_account_id, sent_follow_up_indexes, created_at, updated_at)
             VALUES (?, ?, 'manual-sheet', ?, 'Manual Lead', 'Mia', 'messaged', 'follow_up_message', ?, ?, '[0]', NOW(3), NOW(3))`,
            [leadId, WS, PROFILE, OLD_CHAT, ACC],
        );
    });

    const run = (extra: Record<string, any> = {}) => sendChat(null, { account_id: ACC, lead_id: leadId, text: "Hi Mia, quick note", ...extra }, log);
    const lead = () => queryOne(`SELECT chat_id, status, process_step, error_message FROM leads WHERE id = ?`, [leadId]);
    const posted = () => calls.filter((c) => c.method === "POST").map((c) => c.url.replace("http://unipile.test", ""));
    const chat = (id: string, profile: string) => ({ id, attendee_provider_id: profile });

    it("404 on the stored chat: finds the lead's chat in the account's chat list, sends there and saves it (no new chat is started)", async () => {
        behaviour.pages = [[chat("manual-other", "someone-else"), chat("manual-refreshed", PROFILE)]];
        const out: any = await run();
        expect(out.success).toBe(true);
        expect(posted()).toEqual([`/api/v1/chats/${OLD_CHAT}/messages`, "/api/v1/chats/manual-refreshed/messages"]);
        expect(await lead()).toMatchObject({ chat_id: "manual-refreshed", status: "messaged", error_message: null });
    });

    it("404 and no chat in the list: starts a new chat and saves its id", async () => {
        const out: any = await run();
        expect(out.success).toBe(true);
        expect(posted()[0]).toBe(`/api/v1/chats/${OLD_CHAT}/messages`);
        expect(posted()).toContain("/api/v1/chats");
        expect((await lead()).chat_id).toBe("manual-created");
    });

    it("recovery fails and LinkedIn refuses this person (422): the lead gets the error note and, still in the sequence, is stopped", async () => {
        behaviour.createStatus = 422;
        const out: any = await run();
        expect(out).toMatchObject({ success: false, lead_marked_error: true });
        const row = await lead();
        expect(row).toMatchObject({ status: "failed", process_step: "failed", chat_id: OLD_CHAT });
        expect(row.error_message).toMatch(/^Chat unavailable: LinkedIn does not accept messages to this person/);
    });

    it("the same failure on a lead that already replied only gets the note: its place in the funnel is not rewritten", async () => {
        await execute(`UPDATE leads SET status = 'replied' WHERE id = ?`, [leadId]);
        behaviour.createStatus = 422;
        const out: any = await run();
        expect(out).toMatchObject({ success: false, lead_marked_error: true });
        const row = await lead();
        expect(row).toMatchObject({ status: "replied", process_step: "follow_up_message" });
        expect(row.error_message).toMatch(/^Chat unavailable/);
    });

    it("the same failure while Unipile reports the account unhealthy marks nothing", async () => {
        behaviour.createStatus = 422;
        behaviour.accountSources = ["CREDENTIALS"];
        const out: any = await run();
        expect(out.success).toBe(false);
        expect(out.lead_marked_error).toBeUndefined();
        expect(await lead()).toMatchObject({ status: "messaged", error_message: null });
    });

    it("a provider outage while starting the new chat (503) is not read as a dead chat: nothing is marked", async () => {
        behaviour.createStatus = 503;
        const out: any = await run();
        expect(out.success).toBe(false);
        expect(out.lead_marked_error).toBeUndefined();
        expect(out.error).toMatch(/503/);
        expect(await lead()).toMatchObject({ status: "messaged", process_step: "follow_up_message", error_message: null });
    });

    it("a bot reply (reply_only) refreshes the chat id but never starts a new chat; a lead whose chat cannot be found is marked", async () => {
        const out: any = await run({ reply_only: true });
        expect(out).toMatchObject({ success: false, lead_marked_error: true });
        expect(posted()).toEqual([`/api/v1/chats/${OLD_CHAT}/messages`]);
        expect((await lead()).error_message).toMatch(/^Chat unavailable/);
    });

    it("a bot reply finds the lead's chat in the list and answers there", async () => {
        behaviour.pages = [[chat("manual-refreshed", PROFILE)]];
        const out: any = await run({ reply_only: true });
        expect(out.success).toBe(true);
        expect(posted()).toEqual([`/api/v1/chats/${OLD_CHAT}/messages`, "/api/v1/chats/manual-refreshed/messages"]);
        expect((await lead()).chat_id).toBe("manual-refreshed");
    });

    it("a stale chat error note is cleared once a message goes out", async () => {
        await execute(`UPDATE leads SET error_message = 'Chat unavailable: old note', status = 'replied' WHERE id = ?`, [leadId]);
        behaviour.oldChat = 201;
        await run();
        expect((await lead()).error_message).toBeNull();
    });
});
