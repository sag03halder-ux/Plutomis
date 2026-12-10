/**
 * The inbox lists chats with the internal linkedin_accounts.id, but Unipile only knows its own account id.
 * /chats/messages and /chats/message must translate (and still accept a Unipile id).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(),
    query: vi.fn(),
    execute: vi.fn(),
    unipileFetch: vi.fn(),
    sendLinkedInChatMessage: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({
    queryOne: mocks.queryOne,
    query: mocks.query,
    execute: mocks.execute,
    getPool: vi.fn(() => ({})),
}));
vi.mock("../lib/unipile.js", () => ({
    unipileFetch: mocks.unipileFetch,
    fetchLinkedInProfile: vi.fn(),
    sendLinkedInChatMessage: mocks.sendLinkedInChatMessage,
}));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: vi.fn(async () => true) }));

const INTERNAL_ID = "11111111-1111-4111-8111-111111111111";
const UNIPILE_ID = "unipile-abc123";

describe("chats routes: account id translation", () => {
    let app;

    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("db", {});
        app.decorate("authenticate", async (request: any) => { request.workspace = { id: "ws-1" }; });
        await app.register((await import("../routes/chats/index.js")).default);
        await app.ready();
    });
    afterAll(async () => {
        if (app) await app.close();
    });

    beforeEach(() => {
        for (const m of Object.values(mocks)) m.mockReset();
        mocks.queryOne.mockImplementation(async (sql, params) => {
            if (!sql.includes("FROM linkedin_accounts")) return null;
            // ownership lookup: either id, only inside the caller's workspace
            if (sql.includes("OR account_id = ?")) {
                return (params[0] === INTERNAL_ID || params[0] === UNIPILE_ID) && params[2] === "ws-1"
                    ? { id: INTERNAL_ID, account_id: UNIPILE_ID, status: "active", workspace_id: "ws-1" }
                    : null;
            }
            if (sql.includes("WHERE id = ?") && params[0] === INTERNAL_ID) return { id: INTERNAL_ID, account_id: UNIPILE_ID, status: "active" };
            if (sql.includes("WHERE account_id = ?") && params[0] === UNIPILE_ID) return { id: INTERNAL_ID, account_id: UNIPILE_ID, status: "active" };
            return null;
        });
        mocks.unipileFetch.mockResolvedValue({ items: [] });
        mocks.sendLinkedInChatMessage.mockResolvedValue({ ok: true, data: { id: "m1" } });
    });

    it("sends with the Unipile id when the inbox passes the internal id", async () => {
        const res = await app.inject({ method: "POST", url: "/api/v1/chats/message", payload: { chat_id: "c1", account_id: INTERNAL_ID, text: "hi" } });
        expect(res.statusCode).toBe(200);
        expect(mocks.sendLinkedInChatMessage).toHaveBeenCalledWith({ chat_id: "c1", account_id: UNIPILE_ID, text: "hi" });
    });

    it("loads messages with the Unipile id when given the internal id", async () => {
        await app.inject({ method: "POST", url: "/api/v1/chats/messages", payload: { chat_id: "c1", account_id: INTERNAL_ID } });
        const url = mocks.unipileFetch.mock.calls[0][0] as string;
        expect(url).toContain(`account_id=${UNIPILE_ID}`);
        expect(url).not.toContain(INTERNAL_ID);
    });

    it("still accepts a Unipile id, and answers 404 for an id that is not one of the workspace's accounts", async () => {
        await app.inject({ method: "POST", url: "/api/v1/chats/message", payload: { chat_id: "c1", account_id: UNIPILE_ID, text: "hi" } });
        expect(mocks.sendLinkedInChatMessage).toHaveBeenLastCalledWith({ chat_id: "c1", account_id: UNIPILE_ID, text: "hi" });
        mocks.sendLinkedInChatMessage.mockClear();
        const res = await app.inject({ method: "POST", url: "/api/v1/chats/message", payload: { chat_id: "c1", account_id: "mystery", text: "hi" } });
        expect(res.statusCode).toBe(404);
        expect(mocks.sendLinkedInChatMessage).not.toHaveBeenCalled();
    });

    describe("POST /api/v1/chats/inbox paging", () => {
        const call = (payload?: object) =>
            app.inject({ method: "POST", url: "/api/v1/chats/inbox", payload: payload ?? {}, headers: { "x-workspace-id": "ws-1" } });

        beforeEach(() => {
            mocks.queryOne.mockImplementation(async (sql: string) => (sql.includes("COUNT(*)") ? { n: 250 } : null));
            mocks.query.mockResolvedValue([]);
        });

        it("defaults to the first 100 and reports the real total (it used to stop at 100 silently)", async () => {
            const res = await call();
            expect(res.statusCode).toBe(200);
            expect(res.json().total_count).toBe(250);
            const sql = mocks.query.mock.calls[0][0] as string;
            expect(sql).toContain("LIMIT 100 OFFSET 0");
        });

        it("pages with limit/offset", async () => {
            await call({ limit: 100, offset: 200 });
            expect(mocks.query.mock.calls[0][0]).toContain("LIMIT 100 OFFSET 200");
        });

        it("rejects absurd page sizes and non-numeric offsets (they are interpolated into SQL)", async () => {
            const big = await call({ limit: 100000 });
            expect(big.statusCode).toBeGreaterThanOrEqual(400);
            const bad = await call({ offset: "1; DROP TABLE leads" });
            expect(bad.statusCode).toBeGreaterThanOrEqual(400);
        });
    });
});
