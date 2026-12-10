/** Public API v1 and the key/webhook management routes over HTTP (Fastify inject), with the data layer mocked: auth, scopes, flags, rate limit, workspace binding. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { MCP_SCOPE_READ, MCP_SCOPE_WRITE } from "../auth/mcp-oauth.js";
import { clearCreatorCache } from "../routes/public-api/public-auth.js";

const mocks = vi.hoisted(() => ({
    findUsableKey: vi.fn(), touchApiKey: vi.fn(), resolveAccess: vi.fn(), listPeople: vi.fn(), getPerson: vi.fn(), listCompanies: vi.fn(), getCompany: vi.fn(),
    listDealsPage: vi.fn(), createDeal: vi.fn(), upsert: vi.fn(), queryOne: vi.fn(), createApiKey: vi.fn(), listApiKeys: vi.fn(), revokeApiKey: vi.fn(), sendTestPing: vi.fn(),
}));
vi.mock("@plutomis/db", () => ({ query: vi.fn(), queryOne: mocks.queryOne, execute: vi.fn() }));
vi.mock("../services/public-api/keys.service.js", async (orig) => ({
    ...(await orig<any>()), findUsableKey: mocks.findUsableKey, touchApiKey: mocks.touchApiKey, createApiKey: mocks.createApiKey, listApiKeys: mocks.listApiKeys, revokeApiKey: mocks.revokeApiKey,
}));
vi.mock("../lib/workspace-role.js", () => ({ resolveWorkspaceAccess: mocks.resolveAccess }));
vi.mock("../services/crm/people.service.js", () => ({ listPeople: mocks.listPeople, getPerson: mocks.getPerson, listCompanies: mocks.listCompanies, getCompany: mocks.getCompany }));
vi.mock("../services/crm/deals.service.js", () => ({ listDealsPage: mocks.listDealsPage, createDeal: mocks.createDeal }));
vi.mock("../services/webhooks/dispatcher.service.js", async (orig) => ({ ...(await orig<any>()), sendTestPing: mocks.sendTestPing }));
vi.mock("../services/public-api/people-upsert.js", async (orig) => ({ ...(await orig<any>()), upsertPublicPerson: mocks.upsert, findPersonIdByEmail: vi.fn() }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => { request.workspace = { id: String(request.headers["x-workspace-id"]), role: String(request.headers["x-test-role"] ?? "member") }; },
}));

const KEY = "wsk_" + "A".repeat(43);
const keyRow = (over: any = {}) => ({ id: "key-1", workspaceId: "ws-A", name: "Zap", prefix: "wsk_AAAAAA", scopes: [MCP_SCOPE_READ], createdBy: "user-1", createdAt: null, lastUsedAt: null, expiresAt: null, revokedAt: null, ...over });
const bearer = { authorization: `Bearer ${KEY}` };
const WRITE_SCOPES = [MCP_SCOPE_READ, MCP_SCOPE_WRITE];

let app: any;
let counter = 0;
const redis = { incr: vi.fn(async () => ++counter), expire: vi.fn(async () => 1) };

beforeAll(async () => {
    app = Fastify();
    app.decorate("redis", redis);
    app.decorate("authenticate", async (request: any, reply: any) => {
        if (request.headers["x-test-anon"]) return reply.code(401).send({ success: false });
        request.auth = { userId: "user-1", source: request.headers["x-test-source"] };
        if (request.headers["x-test-impersonation"]) request.impersonation = { id: "imp" };
    });
    await app.register((await import("../routes/public-api/index.js")).default);
    await app.ready();
});
afterAll(async () => { await app?.close(); });
beforeEach(() => {
    process.env.PUBLIC_API_ENABLED = "true";
    process.env.OUTBOUND_WEBHOOKS_ENABLED = "false";
    process.env.PUBLIC_API_CREATOR_CACHE_SECONDS = "0";
    clearCreatorCache();
    delete process.env.PUBLIC_API_RATE_LIMIT_PER_MINUTE;
    Object.values(mocks).forEach((m) => m.mockReset());
    redis.incr.mockClear();
    counter = 0;
    mocks.findUsableKey.mockResolvedValue(keyRow());
    mocks.resolveAccess.mockResolvedValue({ role: "admin", source: "table" });
    mocks.touchApiKey.mockResolvedValue(undefined);
    mocks.queryOne.mockImplementation(async (sql: string) => {
        if (/FROM user/.test(sql)) return { banned: 0 };
        if (/FROM webhook_endpoints/.test(sql)) return { id: "ep-1", workspace_id: "ws-A", url: "https://hooks.example.com/x", secret_enc: "x", event_types: "[]", active: 1, consecutive_failures: 0 };
        return { id: "ws-A", name: "Acme workspace" };
    });
    mocks.listPeople.mockResolvedValue({ items: [{ id: "p1", full_name: "Ann", tags: [{ id: "t", name: "vip", color: null }], owner_user_id: "internal-user" }], next_cursor: "CUR", total: 1 });
});
const call = (method: string, url: string, headers: any = bearer, payload?: any) => app.inject({ method, url, headers, payload });

describe("flags: everything is off until PUBLIC_API_ENABLED=true", () => {
    it("answers 404 not_enabled on the public API (known and unknown paths) and on the key routes", async () => {
        process.env.PUBLIC_API_ENABLED = "false";
        for (const url of ["/api/public/v1/people", "/api/public/v1/nope"]) {
            const res = await call("GET", url);
            expect(res.statusCode).toBe(404);
            expect(res.json().error.code).toBe("not_enabled");
        }
        expect((await call("GET", "/api/v1/api-keys", { "x-workspace-id": "ws-A", "x-test-role": "owner" })).statusCode).toBe(404);
        expect(mocks.findUsableKey).not.toHaveBeenCalled();
    });
    it("the webhook routes stay 404 until OUTBOUND_WEBHOOKS_ENABLED=true", async () => {
        const res = await call("GET", "/api/v1/outbound-webhooks", { "x-workspace-id": "ws-A", "x-test-role": "owner" });
        expect(res.statusCode).toBe(404);
        expect(res.json().error.code).toBe("not_enabled");
    });
});

describe("authentication", () => {
    it("401 without a key, with a malformed one, and with an unknown, revoked or expired one", async () => {
        let res = await call("GET", "/api/public/v1/people", {});
        expect(res.statusCode).toBe(401);
        expect(res.json()).toMatchObject({ success: false, error: { code: "missing_api_key" } });
        expect(res.headers["www-authenticate"]).toContain("Bearer");
        res = await call("GET", "/api/public/v1/people", { authorization: "Bearer not-a-key-at-all-123" });
        expect(res.json().error.code).toBe("invalid_api_key");
        expect(mocks.findUsableKey).not.toHaveBeenCalled(); // malformed never reaches the database
        mocks.findUsableKey.mockResolvedValue(null);
        res = await call("GET", "/api/public/v1/people");
        expect(res.statusCode).toBe(401);
        expect(res.json().error.code).toBe("invalid_api_key");
        expect(res.json().request_id).toBeTruthy();
    });
    it("does not accept an MCP access token or a cookie as a key", async () => {
        const res = await call("GET", "/api/public/v1/people", { authorization: "Bearer mcp_token_abcdefghijklmnop" });
        expect(res.statusCode).toBe(401);
        expect(mocks.findUsableKey).not.toHaveBeenCalled();
    });
    it("401 when the person who made the key no longer has access to the workspace", async () => {
        mocks.resolveAccess.mockResolvedValue(null);
        const res = await call("GET", "/api/public/v1/people");
        expect(res.statusCode).toBe(401);
        expect(mocks.resolveAccess).toHaveBeenCalledWith("user-1", "ws-A", expect.anything());
        expect(mocks.listPeople).not.toHaveBeenCalled();
    });
});

describe("workspace binding (tenant isolation at the route)", () => {
    it("uses only the key's workspace: x-workspace-id and a body/query workspace are never honoured", async () => {
        const res = await call("GET", "/api/public/v1/people", { ...bearer, "x-workspace-id": "ws-B" });
        expect(res.statusCode).toBe(200);
        expect(mocks.listPeople.mock.calls[0][0]).toMatchObject({ workspaceId: "ws-A", userId: "user-1", role: "viewer" });
        // a workspace_id in the query is an unknown field: refused, not followed
        const q = await call("GET", "/api/public/v1/people?workspace_id=ws-B");
        expect(q.statusCode).toBe(400);
        const b = await call("POST", "/api/public/v1/people", bearer, { email: "a@b.co", workspace_id: "ws-B" });
        expect(b.statusCode).toBe(403); // read key
        mocks.findUsableKey.mockResolvedValue(keyRow({ scopes: WRITE_SCOPES }));
        const b2 = await call("POST", "/api/public/v1/people", bearer, { email: "a@b.co", workspace_id: "ws-B" });
        expect(b2.statusCode).toBe(400);
        expect(mocks.upsert).not.toHaveBeenCalled();
    });
    it("GET /workspace reads the key's workspace", async () => {
        const res = await call("GET", "/api/public/v1/workspace", { ...bearer, "x-workspace-id": "ws-B" });
        expect(res.json().data).toEqual({ workspace: { id: "ws-A", name: "Acme workspace" }, api_key: { id: "key-1", name: "Zap", prefix: "wsk_AAAAAA", scopes: ["read"], expires_at: null } });
        const wsCall = mocks.queryOne.mock.calls.find((c: any[]) => /FROM workspaces/.test(c[0]));
        expect(wsCall![1]).toEqual(["ws-A"]);
    });
});

describe("scopes", () => {
    it("a read key cannot write; a write key can and acts as a member; a viewer's write key stays a viewer", async () => {
        expect((await call("POST", "/api/public/v1/deals", bearer, { title: "T" })).statusCode).toBe(403);
        mocks.findUsableKey.mockResolvedValue(keyRow({ scopes: WRITE_SCOPES }));
        mocks.createDeal.mockResolvedValue({ id: "d1", title: "T", pipeline_id: "p", stage_id: "s", status: "open", currency: "USD", owner_user_id: "internal" });
        const ok = await call("POST", "/api/public/v1/deals", bearer, { title: "T" });
        expect(ok.statusCode).toBe(201);
        expect(ok.json().data).not.toHaveProperty("owner_user_id");
        expect(mocks.createDeal.mock.calls[0][0]).toMatchObject({ workspaceId: "ws-A", role: "member" });
        mocks.resolveAccess.mockResolvedValue({ role: "viewer", source: "table" });
        await call("POST", "/api/public/v1/deals", bearer, { title: "T2" });
        expect(mocks.createDeal.mock.calls[1][0]).toMatchObject({ role: "viewer" });
    });
    it("the 403 explains itself and names the scope", async () => {
        const res = await call("POST", "/api/public/v1/people", bearer, { email: "a@b.co" });
        expect(res.json().error.code).toBe("insufficient_scope");
        expect(res.headers["www-authenticate"]).toContain("insufficient_scope");
    });
});

describe("rate limit per key", () => {
    it("counts per key in Redis, sets headers, and answers 429 with Retry-After beyond the limit", async () => {
        process.env.PUBLIC_API_RATE_LIMIT_PER_MINUTE = "2";
        const a = await call("GET", "/api/public/v1/people");
        expect(a.headers["x-ratelimit-limit"]).toBe("2");
        expect(a.headers["x-ratelimit-remaining"]).toBe("1");
        await call("GET", "/api/public/v1/people");
        const c = await call("GET", "/api/public/v1/people");
        expect(c.statusCode).toBe(429);
        expect(c.json().error.code).toBe("rate_limited");
        expect(Number(c.headers["retry-after"])).toBeGreaterThanOrEqual(1);
        expect(redis.incr.mock.calls[0][0]).toMatch(/^public-api:rl:key-1:\d+$/);
        expect(mocks.listPeople).toHaveBeenCalledTimes(2);
    });
    it("fails open when Redis is down", async () => {
        redis.incr.mockRejectedValueOnce(new Error("ECONNREFUSED"));
        expect((await call("GET", "/api/public/v1/people")).statusCode).toBe(200);
    });
});

describe("responses", () => {
    it("lists with cursor and no internal user ids, and maps service errors to the JSON envelope", async () => {
        const res = await call("GET", "/api/public/v1/people?limit=5&cursor=abc");
        expect(res.json()).toMatchObject({ success: true, next_cursor: "CUR", has_more: true });
        expect(res.json().data[0]).not.toHaveProperty("owner_user_id");
        expect(res.json().data[0].tags).toEqual([{ id: "t", name: "vip" }]);
        expect(mocks.listPeople.mock.calls[0][1]).toMatchObject({ limit: 5, cursor: "abc" });
        const { CrmError } = await import("../services/crm/common.js");
        mocks.getPerson.mockRejectedValue(new CrmError(404, "not_found", "Person not found"));
        const nf = await call("GET", "/api/public/v1/people/other-workspace-id");
        expect(nf.statusCode).toBe(404);
        expect(nf.json()).toMatchObject({ success: false, error: { code: "not_found", message: "Person not found" } });
        expect((await call("GET", "/api/public/v1/people?limit=1000")).statusCode).toBe(400);
        const unknown = await call("GET", "/api/public/v1/whatever");
        expect(unknown.statusCode).toBe(404);
        expect(unknown.json().error.code).toBe("not_found");
        mocks.listDealsPage.mockRejectedValue(new Error("boom: secret sql"));
        const boom = await call("GET", "/api/public/v1/deals");
        expect(boom.statusCode).toBe(500);
        expect(JSON.stringify(boom.json())).not.toContain("secret sql");
    });
    it("passes the cursor and limit to the keyset deals page and returns its next cursor", async () => {
        const row = (id: string) => ({ id, title: id, pipeline_id: "p", stage_id: "s", status: "open", currency: "USD", created_at: "2026-01-01T00:00:00.000Z" });
        mocks.listDealsPage.mockResolvedValueOnce({ items: [row("d1"), row("d2")], next_cursor: "NEXT" });
        const first = (await call("GET", "/api/public/v1/deals?limit=2&status=open")).json();
        expect(first).toMatchObject({ next_cursor: "NEXT", has_more: true });
        expect(mocks.listDealsPage.mock.calls[0][0]).toMatchObject({ workspaceId: "ws-A" });
        expect(mocks.listDealsPage.mock.calls[0][1]).toEqual({ status: "open" });
        expect(mocks.listDealsPage.mock.calls[0][2]).toEqual({ limit: 2, cursor: null });
        mocks.listDealsPage.mockResolvedValueOnce({ items: [row("d3")], next_cursor: null });
        const second = (await call("GET", "/api/public/v1/deals?limit=2&cursor=NEXT")).json();
        expect(second).toMatchObject({ next_cursor: null, has_more: false });
        expect(mocks.listDealsPage.mock.calls[1][2]).toEqual({ limit: 2, cursor: "NEXT" });
    });
    it("validation errors carry the same envelope as every other error, request_id included", async () => {
        const res = await call("GET", "/api/public/v1/people?limit=1000");
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ success: false, error: { code: "invalid_request" }, request_id: expect.any(String) });
        expect(res.json().violations.length).toBeGreaterThan(0);
    });
});

describe("the key's creator is checked on every call", () => {
    const user = (row: any) => mocks.queryOne.mockImplementation(async (sql: string) => (/FROM user/.test(sql) ? row : { id: "ws-A", name: "Acme workspace" }));
    it("a banned creator kills the key; so does a deleted one", async () => {
        user({ banned: 1 });
        const banned = await call("GET", "/api/public/v1/people");
        expect(banned.statusCode).toBe(401);
        expect(banned.json().error.code).toBe("invalid_api_key");
        user(null);
        expect((await call("GET", "/api/public/v1/people")).statusCode).toBe(401);
        expect(mocks.listPeople).not.toHaveBeenCalled();
        expect(mocks.resolveAccess).not.toHaveBeenCalled(); // a banned or deleted user never reaches the workspace check
        user({ banned: 0 });
        expect((await call("GET", "/api/public/v1/people")).statusCode).toBe(200);
    });
    it("follows a demotion: an admin who becomes a member is a member, a viewer is read-only", async () => {
        mocks.findUsableKey.mockResolvedValue(keyRow({ scopes: WRITE_SCOPES }));
        mocks.createDeal.mockResolvedValue({ id: "d1", title: "T", pipeline_id: "p", stage_id: "s", status: "open", currency: "USD" });
        mocks.resolveAccess.mockResolvedValue({ role: "admin", source: "table" });
        await call("POST", "/api/public/v1/deals", bearer, { title: "as admin" });
        mocks.resolveAccess.mockResolvedValue({ role: "member", source: "table" });
        await call("POST", "/api/public/v1/deals", bearer, { title: "as member" });
        mocks.resolveAccess.mockResolvedValue({ role: "viewer", source: "table" });
        await call("POST", "/api/public/v1/deals", bearer, { title: "as viewer" });
        expect(mocks.createDeal.mock.calls.map((c: any[]) => c[0].role)).toEqual(["member", "member", "viewer"]);
    });
    it("remembers the answer for the cache time, then looks again", async () => {
        process.env.PUBLIC_API_CREATOR_CACHE_SECONDS = "60";
        clearCreatorCache();
        await call("GET", "/api/public/v1/people");
        await call("GET", "/api/public/v1/people");
        expect(mocks.resolveAccess).toHaveBeenCalledTimes(1);
        const userLookups = () => mocks.queryOne.mock.calls.filter((c: any[]) => /FROM user/.test(c[0])).length;
        expect(userLookups()).toBe(1);
        clearCreatorCache();
        await call("GET", "/api/public/v1/people");
        expect(mocks.resolveAccess).toHaveBeenCalledTimes(2);
    });
});

describe("key management routes", () => {
    const admin = { "x-workspace-id": "ws-A", "x-test-role": "owner" };
    it("owner/admin creates a key, which is shown once; a list never carries it", async () => {
        mocks.createApiKey.mockResolvedValue({ key: keyRow({ scopes: WRITE_SCOPES }), secret: KEY });
        const res = await call("POST", "/api/v1/api-keys", admin, { name: "Zap", scopes: ["write"] });
        expect(res.statusCode).toBe(201);
        expect(res.json().data).toMatchObject({ key: KEY, scopes: ["read", "write"], status: "active" });
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(mocks.createApiKey.mock.calls[0][0]).toEqual({ workspaceId: "ws-A", userId: "user-1" });
        mocks.listApiKeys.mockResolvedValue([keyRow()]);
        const list = await call("GET", "/api/v1/api-keys", admin);
        expect(JSON.stringify(list.json())).not.toContain(KEY);
        expect(list.json().data[0]).not.toHaveProperty("key_hash");
    });
    it("refuses members and viewers, AI assistants (mcp) and view-as-user sessions", async () => {
        for (const headers of [{ "x-workspace-id": "ws-A", "x-test-role": "member" }, { "x-workspace-id": "ws-A", "x-test-role": "viewer" }, { ...admin, "x-test-source": "mcp" }, { ...admin, "x-test-impersonation": "1" }]) {
            const res = await call("POST", "/api/v1/api-keys", headers, { name: "x" });
            expect(res.statusCode, JSON.stringify(headers)).toBe(403);
        }
        expect(mocks.createApiKey).not.toHaveBeenCalled();
    });
    it("revokes within the caller's workspace", async () => {
        mocks.revokeApiKey.mockResolvedValue(keyRow({ revokedAt: "2026-01-01T00:00:00.000Z" }));
        const res = await call("DELETE", "/api/v1/api-keys/key-1", admin);
        expect(res.json().data.status).toBe("revoked");
        expect(mocks.revokeApiKey).toHaveBeenCalledWith("ws-A", "key-1", "user-1");
    });
    it("throttles the test ping to 10 a minute per workspace", async () => {
        process.env.OUTBOUND_WEBHOOKS_ENABLED = "true";
        mocks.sendTestPing.mockResolvedValue({ ok: true, status: 200, error: null, durationMs: 5, eventId: "e" });
        counter = 0;
        for (let i = 0; i < 10; i++) expect((await call("POST", "/api/v1/outbound-webhooks/ep-1/test", admin)).statusCode).toBe(200);
        const over = await call("POST", "/api/v1/outbound-webhooks/ep-1/test", admin);
        expect(over.statusCode).toBe(429);
        expect(over.json().error.code).toBe("rate_limited");
        expect(Number(over.headers["retry-after"])).toBeGreaterThanOrEqual(1);
        expect(mocks.sendTestPing).toHaveBeenCalledTimes(10);
        expect(redis.incr.mock.calls[0][0]).toMatch(/^public-api:rl:webhook-test:ws-A:\d+$/);
    });
});
