/** Settings > Account > Connected AI assistants: list and revoke (routes/connected-assistants). Cookie session only, only the caller's rows. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), auth: { current: { userId: "u1", email: "a@b.c" } as any }, impersonation: { current: null as any } }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute }));

let app: any;
const logs: any[] = [];
beforeAll(async () => {
    app = Fastify();
    app.decorate("authenticate", async (request: any) => { request.auth = mocks.auth.current; request.impersonation = mocks.impersonation.current; });
    app.addHook("onRequest", async (request: any) => { request.log = { info: (o: any, m: string) => logs.push({ o, m }), warn: () => {}, error: () => {} }; });
    await app.register((await import("../routes/connected-assistants/index.js")).default);
    await app.ready();
});
afterAll(async () => { await app?.close(); });
beforeEach(() => {
    Object.values(mocks).forEach((m) => typeof (m as any).mockReset === "function" && (m as any).mockReset());
    mocks.auth.current = { userId: "u1", email: "a@b.c" };
    mocks.impersonation.current = null;
    mocks.execute.mockResolvedValue({ affectedRows: 2 });
    logs.length = 0;
});

const future = new Date(Date.now() + 86_400_000);
const past = new Date(Date.now() - 86_400_000);

describe("GET /api/v1/me/connected-assistants", () => {
    it("lists one row per client with name, redirect host, scopes, first connected, last token and refresh state", async () => {
        mocks.query
            .mockResolvedValueOnce([
                { clientId: "c1", firstAt: new Date("2026-12-01T10:00:00Z"), lastAt: new Date("2026-12-04T10:00:00Z"), refreshUntil: future },
                { clientId: "c2", firstAt: new Date("2026-11-01T10:00:00Z"), lastAt: new Date("2026-11-02T10:00:00Z"), refreshUntil: past },
            ])
            .mockResolvedValueOnce([{ clientId: "c1", firstAt: new Date("2026-11-30T10:00:00Z"), lastAt: new Date("2026-12-01T10:00:00Z") }])
            .mockResolvedValueOnce([{ clientId: "c1", scopes: "openid email offline_access" }, { clientId: "c2", scopes: "openid" }, { clientId: "c1", scopes: "openid" }])
            .mockResolvedValueOnce([
                { clientId: "c1", name: "Claude", redirectUrls: "https://claude.ai/api/mcp/auth_callback", disabled: 0 },
                { clientId: "c2", name: "<b>Totally Claude</b>", redirectUrls: "https://evil.example/cb", disabled: 1 },
            ]);
        const res = await app.inject({ method: "GET", url: "/api/v1/me/connected-assistants" });
        expect(res.statusCode).toBe(200);
        expect(res.headers["cache-control"]).toBe("no-store");
        const data = res.json().data;
        expect(data).toHaveLength(2);
        expect(data[0]).toEqual({
            clientId: "c1", clientName: "Claude", redirectHost: "claude.ai", scopes: ["openid", "email", "offline_access"],
            firstConnectedAt: "2026-11-30T10:00:00.000Z", lastTokenIssuedAt: "2026-12-04T10:00:00.000Z", refreshTokenActive: true, clientDisabled: false,
        });
        // free text stays text (the UI renders it as plain text) and its real host is next to it
        expect(data[1]).toMatchObject({ clientName: "<b>Totally Claude</b>", redirectHost: "evil.example", refreshTokenActive: false, clientDisabled: true });
        // every query is for the caller only
        for (const call of mocks.query.mock.calls.slice(0, 3)) expect(call[1]).toEqual(["u1"]);
    });
    it("an empty list is an empty array and runs no client lookup", async () => {
        mocks.query.mockResolvedValue([]);
        const res = await app.inject({ method: "GET", url: "/api/v1/me/connected-assistants" });
        expect(res.json()).toEqual({ success: true, data: [] });
        expect(mocks.query).toHaveBeenCalledTimes(3);
    });
    it("is refused for an access token and for a view-as-user session", async () => {
        mocks.auth.current = { userId: "u1", source: "mcp" };
        expect((await app.inject({ method: "GET", url: "/api/v1/me/connected-assistants" })).statusCode).toBe(403);
        mocks.auth.current = { userId: "u1" };
        mocks.impersonation.current = { id: "imp1" };
        expect((await app.inject({ method: "GET", url: "/api/v1/me/connected-assistants" })).statusCode).toBe(403);
        expect(mocks.query).not.toHaveBeenCalled();
    });
});

describe("POST /api/v1/me/connected-assistants/:clientId/revoke", () => {
    const revoke = (clientId: string) => app.inject({ method: "POST", url: `/api/v1/me/connected-assistants/${clientId}/revoke`, payload: {} });
    it("deletes this user's tokens and consents for that client only, and logs it", async () => {
        mocks.queryOne.mockResolvedValue({ n: 3 });
        const res = await revoke("client-1");
        expect(res.statusCode).toBe(200);
        expect(res.json().data).toEqual({ clientId: "client-1", deletedTokens: 2, deletedConsents: 2 });
        expect(mocks.execute).toHaveBeenCalledWith("DELETE FROM oauthAccessToken WHERE userId = ? AND clientId = ?", ["u1", "client-1"]);
        expect(mocks.execute).toHaveBeenCalledWith("DELETE FROM oauthConsent WHERE userId = ? AND clientId = ?", ["u1", "client-1"]);
        expect(logs[0].o).toMatchObject({ event: "mcp_oauth.revoke", userId: "u1", clientId: "client-1" });
    });
    it("is 404 for a client the user never authorised (no rows), and deletes nothing; a repeat after revoking is the same 404", async () => {
        mocks.queryOne.mockResolvedValue({ n: 0 });
        expect((await revoke("client-9")).statusCode).toBe(404);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("rejects an odd client id with 404 before any query", async () => {
        expect((await revoke("a%20b")).statusCode).toBe(404);
        expect(mocks.queryOne).not.toHaveBeenCalled();
    });
    it("cannot be called by an access token (an assistant revoking itself or others)", async () => {
        mocks.auth.current = { userId: "u1", source: "mcp" };
        expect((await revoke("client-1")).statusCode).toBe(403);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});

describe("POST /api/v1/me/connected-assistants/revoke-all", () => {
    it("deletes every token and consent of the caller, always 200", async () => {
        const res = await app.inject({ method: "POST", url: "/api/v1/me/connected-assistants/revoke-all", payload: {} });
        expect(res.statusCode).toBe(200);
        expect(mocks.execute).toHaveBeenCalledWith("DELETE FROM oauthAccessToken WHERE userId = ?", ["u1"]);
        expect(mocks.execute).toHaveBeenCalledWith("DELETE FROM oauthConsent WHERE userId = ?", ["u1"]);
        expect(logs[0].o).toMatchObject({ event: "mcp_oauth.revoke_all", userId: "u1" });
        mocks.execute.mockResolvedValue({ affectedRows: 0 });
        expect((await app.inject({ method: "POST", url: "/api/v1/me/connected-assistants/revoke-all", payload: {} })).statusCode).toBe(200);
    });
    it("is refused for an access token", async () => {
        mocks.auth.current = { userId: "u1", source: "mcp" };
        expect((await app.inject({ method: "POST", url: "/api/v1/me/connected-assistants/revoke-all", payload: {} })).statusCode).toBe(403);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});
