/**
 * A follow-up to a lead whose stored chat id is gone at Unipile ("chat not found", 404).
 *
 * A chat id belongs to the Unipile account it was made under. After an account was removed at Unipile and connected again (2026-11-12) every stored chat
 * id answered 404. The follow-up sender only recovered when the request THREW (and its "refresh" read /users/chats, which is not a chat list), so a 404
 * answer was returned as a plain failure: the most overdue lead failed on every tick and blocked the account's other leads.
 *
 * Real MariaDB (the lead rows and the claim are real SQL); Unipile's HTTP API is a stubbed fetch. Skipped unless CRM_TEST_DATABASE_URL points at a
 * throwaway MariaDB with the schema and migrations applied.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
vi.mock("../services/lib/unipile-account-resolver.js", () => ({ resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-new", row: { id: "x" } }) }));
vi.mock("../lib/cron-delay.js", () => ({ applyCronDelay: async () => undefined }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: vi.fn() }));

describe.skipIf(!URL_)("follow-up to a lead whose chat id is gone at Unipile", () => {
    let execute: any, queryOne: any, closePool: any, send: any;
    const realFetch = globalThis.fetch;
    const RUN = randomUUID().slice(0, 8);
    const WS = `deadchat-ws-${RUN}`;
    const PROFILE = `ACoDead${RUN}`;
    const OLD_CHAT = "chat-from-the-old-account";
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug() {} };
    let leadId: string;
    const calls: { method: string; url: string }[] = [];
    /** what the stubbed Unipile answers */
    let behaviour: { oldChat: number; pages: any[][]; createStatus: number; sendNewStatus: number; accountSources: string[] };

    const respond = (status: number, body: any) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), json: async () => body });

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.UNIPILE_API_KEY = "k";
        process.env.UNIPILE_API_URL = "http://unipile.test";
        ({ execute, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ sendFollowUpMessage: send } = (await import("../services/send-follow-up-message.service.js")) as any);
    }, 90_000);
    afterAll(async () => {
        globalThis.fetch = realFetch;
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS]);
        await closePool?.();
    });
    beforeEach(async () => {
        calls.length = 0;
        log.warn.mockClear();
        behaviour = { oldChat: 404, pages: [[]], createStatus: 201, sendNewStatus: 201, accountSources: ["OK"] };
        globalThis.fetch = vi.fn(async (url: any, init: any = {}) => {
            const u = String(url);
            const method = init.method || "GET";
            calls.push({ method, url: u });
            if (method === "POST" && u.includes(`/chats/${OLD_CHAT}/messages`)) return respond(behaviour.oldChat, { type: "errors/resource_not_found" });
            if (method === "GET" && u.includes("/api/v1/chats?")) {
                const cursor = new URL(u).searchParams.get("cursor");
                const page = cursor ? Number(cursor) : 0;
                return respond(200, { items: behaviour.pages[page] || [], cursor: page + 1 < behaviour.pages.length ? String(page + 1) : null });
            }
            if (method === "GET" && u.includes("/api/v1/accounts/uni-new")) return respond(200, { sources: behaviour.accountSources.map((status) => ({ status })) });
            if (method === "POST" && u.endsWith("/api/v1/chats")) {
                return behaviour.createStatus === 422 ? respond(422, { detail: "invalid_recipient" }) : respond(behaviour.createStatus, { chat_id: "chat-created-new", message_id: "m-new" });
            }
            if (method === "POST" && u.includes("/chats/chat-refreshed/messages")) return respond(behaviour.sendNewStatus, { id: "m-refreshed" });
            return respond(500, {});
        }) as any;
        leadId = randomUUID();
        await execute(
            `INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, first_name, status, process_step, chat_id, sent_follow_up_indexes, created_at, updated_at)
             VALUES (?, ?, 'deadchat-sheet', ?, 'Dead Chat', 'Dee', 'messaged', 'follow_up_message', ?, '[0]', NOW(3), NOW(3))`,
            [leadId, WS, PROFILE, OLD_CHAT],
        );
    });

    const run = () => send(null, { lead_id: leadId, account_id: "acc-x", message: "Hello again Dee", message_index: 1 }, log);
    const lead = () => queryOne(`SELECT chat_id, sent_follow_up_indexes AS s, status, process_step, error_message FROM leads WHERE id = ?`, [leadId]);
    const posted = () => calls.filter((c) => c.method === "POST").map((c) => c.url.replace("http://unipile.test", ""));
    const chat = (id: string, profile: string) => ({ id, attendee_provider_id: profile });

    it("404 on the stored chat: finds the lead's chat in the account's chat list, sends there and saves the new chat id", async () => {
        behaviour.pages = [[chat("chat-other", "someone-else"), chat("chat-refreshed", PROFILE)]];
        const out: any = await run();
        expect(out.success).toBe(true);
        expect(posted()).toEqual([`/api/v1/chats/${OLD_CHAT}/messages`, "/api/v1/chats/chat-refreshed/messages"]);
        expect(await lead()).toMatchObject({ chat_id: "chat-refreshed", status: "messaged", error_message: null });
        expect(JSON.parse((await lead()).s)).toEqual([0, 1]);
    });

    it("finds the chat on a later page of the list (the lead's conversation is not among the newest 100)", async () => {
        behaviour.pages = [[chat("c1", "a")], [chat("c2", "b")], [chat("chat-refreshed", PROFILE)]];
        const out: any = await run();
        expect(out.success).toBe(true);
        expect(calls.filter((c) => c.url.includes("/api/v1/chats?")).length).toBe(3);
        expect(await lead()).toMatchObject({ chat_id: "chat-refreshed" });
    });

    it("404 and no chat in the list: starts a new chat with the lead and saves its id", async () => {
        const out: any = await run();
        expect(out.success).toBe(true);
        expect(posted()).toEqual([`/api/v1/chats/${OLD_CHAT}/messages`, "/api/v1/chats"]);
        expect(await lead()).toMatchObject({ chat_id: "chat-created-new" });
        expect(JSON.parse((await lead()).s)).toEqual([0, 1]);
    });

    it("the refreshed chat id is refused too: falls through to a new chat", async () => {
        behaviour.pages = [[chat("chat-refreshed", PROFILE)]];
        behaviour.sendNewStatus = 404;
        const out: any = await run();
        expect(out.success).toBe(true);
        expect(posted()).toEqual([`/api/v1/chats/${OLD_CHAT}/messages`, "/api/v1/chats/chat-refreshed/messages", "/api/v1/chats"]);
        expect(await lead()).toMatchObject({ chat_id: "chat-created-new" });
    });

    it("recovery fails and LinkedIn refuses this person (422): the lead gets the error and its sequence stops", async () => {
        behaviour.createStatus = 422;
        const out: any = await run();
        expect(out).toMatchObject({ success: false, lead_marked_error: true });
        const row = await lead();
        expect(row).toMatchObject({ status: "failed", process_step: "failed" });
        expect(row.error_message).toMatch(/^Chat unavailable: LinkedIn does not accept messages to this person/);
        expect(JSON.parse(row.s)).toEqual([0]); // the claim was released: the step is not counted as sent
    });

    it("recovery fails with a 404 on the new chat while the account is healthy: the lead is marked", async () => {
        behaviour.createStatus = 404;
        const out: any = await run();
        expect(out).toMatchObject({ success: false, lead_marked_error: true });
        expect(await lead()).toMatchObject({ status: "failed", process_step: "failed" });
    });

    it("the same failure while Unipile reports the ACCOUNT unhealthy does not mark the lead (it would hit every lead)", async () => {
        behaviour.createStatus = 404;
        behaviour.accountSources = ["CREDENTIALS"];
        const out: any = await run();
        expect(out.success).toBe(false);
        expect(out.lead_marked_error).toBeUndefined();
        expect(await lead()).toMatchObject({ status: "messaged", process_step: "follow_up_message", error_message: null });
    });

    it("a rate limit (429) is not a dead chat: no refresh, no new chat, nothing marked, the status is logged", async () => {
        behaviour.oldChat = 429;
        const out: any = await run();
        expect(out.success).toBe(false);
        expect(posted()).toEqual([`/api/v1/chats/${OLD_CHAT}/messages`]);
        expect(calls.some((c) => c.url.includes("/api/v1/chats?"))).toBe(false);
        expect(await lead()).toMatchObject({ chat_id: OLD_CHAT, status: "messaged", error_message: null });
        expect(JSON.parse((await lead()).s)).toEqual([0]);
        expect(log.warn.mock.calls.some((c: any[]) => c[0]?.status === 429 && /refused the follow-up/.test(String(c[1])))).toBe(true);
    });

    it("a provider outage while starting the new chat (503) marks nothing", async () => {
        behaviour.createStatus = 503;
        const out: any = await run();
        expect(out.success).toBe(false);
        expect(await lead()).toMatchObject({ status: "messaged", error_message: null });
    });

    it("a chat that works is used as before (no refresh, no marking)", async () => {
        behaviour.oldChat = 201;
        const out: any = await run();
        expect(out.success).toBe(true);
        expect(posted()).toEqual([`/api/v1/chats/${OLD_CHAT}/messages`]);
        expect(await lead()).toMatchObject({ chat_id: OLD_CHAT, error_message: null });
    });

    it("a stale chat error note is cleared once a message goes out", async () => {
        await execute(`UPDATE leads SET error_message = 'Chat unavailable: old note' WHERE id = ?`, [leadId]);
        behaviour.oldChat = 201;
        await run();
        expect((await lead()).error_message).toBeNull();
    });
});
