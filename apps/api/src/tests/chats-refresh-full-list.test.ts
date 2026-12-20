/**
 * /chats/messages (its 404 fallback) and /chats/refresh-ids read the account's WHOLE chat list (paged), not only the newest 50:
 * after a reconnect a lead whose conversation is older than the newest 50 chats could never be found again.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { LinkedInServiceError } from "../lib/provider-errors.js";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn(), unipileFetch: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));
vi.mock("../lib/unipile.js", () => ({
    unipileFetch: mocks.unipileFetch,
    getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }),
    fetchLinkedInProfile: vi.fn(),
    sendLinkedInChatMessage: vi.fn(),
}));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: vi.fn(async () => true) }));

const ACC = "11111111-1111-4111-8111-111111111111";
const UNI = "uni-new";
const LEAD = "22222222-2222-4222-8222-222222222222";
const realFetch = globalThis.fetch;
const respond = (status: number, body: any) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

describe("chat refresh reads the whole chat list", () => {
    let app: any;
    let listUrls: string[];
    let listStatus: number;
    // 120 chats of other people (newest), then the lead's conversation on the third page of 50 -> beyond limit=50
    const pages = () => [
        Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, attendee_provider_id: `other-${i}`, type: 0 })),
        Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, attendee_provider_id: `other-b-${i}`, type: 0 })),
        [{ id: "chat-new", attendee_provider_id: "ACoLead", type: 0 }],
    ];

    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("db", {});
        app.decorate("authenticate", async (request: any) => { request.workspace = { id: "ws-1" }; });
        await app.register((await import("../routes/chats/index.js")).default);
        await app.ready();
    }, 90_000);
    afterAll(async () => { if (app) await app.close(); });
    afterEach(() => { globalThis.fetch = realFetch; });
    beforeEach(() => {
        for (const m of Object.values(mocks)) m.mockReset();
        listUrls = [];
        listStatus = 200;
        const acc = { id: ACC, account_id: UNI, status: "active", workspace_id: "ws-1" };
        mocks.queryOne.mockImplementation(async (sql: string, params: any[]) => {
            if (sql.includes("FROM leads WHERE id = ?")) return { id: LEAD, workspace_id: "ws-1", profile_id: "ACoLead", chat_id: "chat-dead", assigned_account_id: ACC };
            if (sql.includes("FROM linkedin_accounts")) return (params.includes(ACC) || params.includes(UNI)) ? acc : null;
            return null;
        });
        mocks.query.mockImplementation(async (sql: string) => (sql.includes("FROM leads WHERE workspace_id") ? [{ id: LEAD, profile_id: "ACoLead", chat_id: "chat-dead" }, { id: "lead-2", profile_id: "ACoNobody", chat_id: "keep-me" }] : []));
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
        mocks.unipileFetch.mockImplementation(async (path: string) => {
            if (/\/chats\/chat-dead\/messages/.test(path)) throw new LinkedInServiceError(404, "Chat not found");
            if (/\/chats\/chat-new\/messages/.test(path)) return { items: [{ id: "msg1" }, { id: "msg2" }], cursor: null };
            throw new Error(`unexpected ${path}`);
        });
        globalThis.fetch = vi.fn(async (url: any) => {
            listUrls.push(String(url));
            if (listStatus !== 200) return respond(listStatus, {});
            const cursor = new URL(String(url)).searchParams.get("cursor");
            const i = cursor ? Number(cursor) : 0;
            const p = pages();
            return respond(200, { items: p[i] ?? [], cursor: i + 1 < p.length ? String(i + 1) : null });
        }) as any;
    });

    it("/chats/messages: a dead chat id of a lead whose conversation is not among the newest 50 is fixed, and the messages load", async () => {
        const res = await app.inject({ method: "POST", url: "/api/v1/chats/messages", payload: { chat_id: "chat-dead", account_id: ACC, lead_id: LEAD } });
        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body).toMatchObject({ success: true, chat_id_refreshed: true, new_chat_id: "chat-new" });
        expect(body.messages).toHaveLength(2);
        expect(listUrls.length).toBe(3); // all pages
        expect(listUrls.every((u) => !u.includes("limit=50&") && !u.endsWith("limit=50"))).toBe(true);
        const upd = mocks.execute.mock.calls.find((c) => /UPDATE leads SET chat_id = \? WHERE id = \? AND workspace_id = \?/.test(c[0]));
        expect(upd![1]).toEqual(["chat-new", LEAD, "ws-1"]);
    });

    it("/chats/messages: when the person truly has no chat the answer is still the 404 'could not be found', nothing written", async () => {
        globalThis.fetch = vi.fn(async () => respond(200, { items: [{ id: "x", attendee_provider_id: "someone", type: 0 }], cursor: null })) as any;
        const res = await app.inject({ method: "POST", url: "/api/v1/chats/messages", payload: { chat_id: "chat-dead", account_id: ACC, lead_id: LEAD } });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toMatchObject({ error: "This conversation could not be found.", chat_id_refreshed: false });
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("/chats/refresh-ids: matches against the whole list and leaves leads without a chat in it alone", async () => {
        const res = await app.inject({ method: "POST", url: "/api/v1/chats/refresh-ids", payload: { account_id: ACC } });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ success: true, refreshed: 1, total_leads_checked: 2, chats_found: 121 });
        const writes = mocks.execute.mock.calls.filter((c) => /UPDATE leads SET chat_id/.test(c[0]));
        expect(writes).toHaveLength(1);
        expect(writes[0][1]).toEqual(["chat-new", LEAD, "ws-1"]);
    });

    it("/chats/refresh-ids: an unreadable chat list is a 503 and writes nothing", async () => {
        listStatus = 503;
        const res = await app.inject({ method: "POST", url: "/api/v1/chats/refresh-ids", payload: { account_id: ACC } });
        expect(res.statusCode).toBe(503);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});
