/**
 * Plutomis MCP OAuth follow-ups: the RFC 8707 `resource` (audience) checks in front of Better Auth, binding the audience to issued tokens
 * (fail soft before migration 203), and the per-IP rate limits for register and token. docs/mcp-oauth.md.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";

const mocks = vi.hoisted(() => ({ handler: vi.fn(), getSession: vi.fn(), queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("../auth/better-auth.js", () => ({ auth: { handler: mocks.handler, api: { getSession: mocks.getSession } } }));
vi.mock("better-auth/node", () => ({ fromNodeHeaders: (h: Record<string, string>) => new Headers(h as any) }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));

import {
    checkResources, isBoundResourceAllowed, mcpAllowedResources, mcpRateLimits, mcpResourceUrl, normalizeResource, parseTokenRequest,
} from "../auth/mcp-oauth.js";
import { resetResourceBindingState } from "../auth/mcp-resource-binding.js";
import { isMcpAllowedRequest, isMcpDeniedRequest } from "../auth/mcp-oauth.js";

const ENV_KEYS = ["BETTER_AUTH_URL", "APP_URL", "MCP_RESOURCE_URL", "MCP_RESOURCE_URLS", "MCP_RATE_REGISTER_PER_MINUTE", "MCP_RATE_REGISTER_PER_HOUR", "MCP_RATE_TOKEN_PER_MINUTE"] as const;
const saved: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) saved[k] = process.env[k];
const setEnv = (env: Partial<Record<(typeof ENV_KEYS)[number], string>>) => {
    for (const k of ENV_KEYS) delete process.env[k];
    process.env.BETTER_AUTH_URL = "https://api.plutomis.com";
    process.env.APP_URL = "https://app.plutomis.com";
    Object.assign(process.env, env);
};
afterAll(() => {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

describe("normalizeResource and the allow-list", () => {
    it("normalises case of scheme and host, default port and trailing slash; refuses fragments and non-URLs", () => {
        expect(normalizeResource("HTTPS://MCP.Plutomis.com:443/mcp/")).toBe("https://mcp.plutomis.com/mcp");
        expect(normalizeResource("https://mcp.plutomis.com/")).toBe("https://mcp.plutomis.com");
        expect(normalizeResource("https://mcp.plutomis.com/mcp#x")).toBeNull();
        expect(normalizeResource("mcp.plutomis.com")).toBeNull();
        expect(normalizeResource("ftp://mcp.plutomis.com")).toBeNull();
        expect(normalizeResource("https://user:pw@mcp.plutomis.com")).toBeNull();
        expect(normalizeResource(42)).toBeNull();
    });
    it("is not configured (null) when neither MCP_RESOURCE_URLS nor MCP_RESOURCE_URL is set, and then checks nothing but syntax", () => {
        expect(mcpAllowedResources({})).toBeNull();
        expect(checkResources(["https://anything.example"], {})).toEqual({ ok: true, resource: null });
        expect(checkResources(["not a url"], {}).ok).toBe(false);
        expect(isBoundResourceAllowed("https://anything.example", {})).toBe(true);
    });
    it("derives the list from MCP_RESOURCE_URL and accepts the /mcp form and the bare origin of it", () => {
        const allowed = mcpAllowedResources({ MCP_RESOURCE_URL: "https://mcp.plutomis.com/mcp" })!;
        expect([...allowed].sort()).toEqual(["https://mcp.plutomis.com", "https://mcp.plutomis.com/mcp"]);
        expect([...mcpAllowedResources({ MCP_RESOURCE_URL: "https://mcp.plutomis.com" })!].sort()).toEqual(["https://mcp.plutomis.com", "https://mcp.plutomis.com/mcp"]);
    });
    it("MCP_RESOURCE_URLS wins, takes a comma list, and a path other than /mcp is exact only", () => {
        const env = { MCP_RESOURCE_URL: "https://old.example/mcp", MCP_RESOURCE_URLS: "https://mcp.plutomis.com/mcp, https://other.example/server/mcp" };
        const allowed = mcpAllowedResources(env)!;
        expect(allowed.has("https://old.example/mcp")).toBe(false);
        expect(allowed.has("https://other.example/server/mcp")).toBe(true);
        expect(allowed.has("https://other.example")).toBe(false);
        expect(mcpResourceUrl(env)).toBe("https://old.example/mcp");
        expect(mcpResourceUrl({ MCP_RESOURCE_URLS: "https://mcp.plutomis.com/mcp/, https://b.example" })).toBe("https://mcp.plutomis.com/mcp");
    });
    it("checkResources: absent is accepted, an allowed value (any spelling) is bound normalised, anything else is refused", () => {
        const env = { MCP_RESOURCE_URL: "https://mcp.plutomis.com/mcp" };
        expect(checkResources([], env)).toEqual({ ok: true, resource: null });
        expect(checkResources(["https://MCP.plutomis.com/mcp/"], env)).toEqual({ ok: true, resource: "https://mcp.plutomis.com/mcp" });
        expect(checkResources(["https://mcp.plutomis.com"], env)).toEqual({ ok: true, resource: "https://mcp.plutomis.com" });
        expect(checkResources(["https://evil.example/mcp"], env).ok).toBe(false);
        expect(checkResources(["https://mcp.plutomis.com/mcp", "https://evil.example"], env).ok).toBe(false);
        expect(checkResources(["https://mcp.plutomis.com.evil.example/mcp"], env).ok).toBe(false);
        expect(checkResources(["https://mcp.plutomis.com/mcp?x=1"], env).ok).toBe(false);
        expect(checkResources(Array(6).fill("https://mcp.plutomis.com/mcp"), env).ok).toBe(false);
    });
    it("a stored binding is usable when empty or still allowed", () => {
        const env = { MCP_RESOURCE_URL: "https://mcp.plutomis.com/mcp" };
        expect(isBoundResourceAllowed(null, env)).toBe(true);
        expect(isBoundResourceAllowed("", env)).toBe(true);
        expect(isBoundResourceAllowed("https://mcp.plutomis.com/mcp", env)).toBe(true);
        expect(isBoundResourceAllowed("https://old.example/mcp", env)).toBe(false);
    });
    it("parseTokenRequest reads form and JSON bodies, repeated resource parameters included", () => {
        expect(parseTokenRequest("grant_type=refresh_token&refresh_token=r1&resource=https%3A%2F%2Fa.example&resource=https%3A%2F%2Fb.example"))
            .toEqual({ grantType: "refresh_token", refreshToken: "r1", resources: ["https://a.example", "https://b.example"] });
        expect(parseTokenRequest({ grant_type: "authorization_code", resource: "https://a.example" })).toEqual({ grantType: "authorization_code", refreshToken: null, resources: ["https://a.example"] });
        expect(parseTokenRequest({ resource: { evil: 1 } }).resources).toHaveLength(1);
        expect(checkResources(parseTokenRequest({ resource: { evil: 1 } }).resources, {}).ok).toBe(false);
        expect(parseTokenRequest(undefined)).toEqual({ grantType: "", refreshToken: null, resources: [] });
    });
    it("rate limit numbers come from the environment, with defaults", () => {
        expect(mcpRateLimits({})).toEqual({ registerPerMinute: 10, registerPerHour: 60, tokenPerMinute: 60 });
        expect(mcpRateLimits({ MCP_RATE_REGISTER_PER_MINUTE: "3", MCP_RATE_REGISTER_PER_HOUR: "x", MCP_RATE_TOKEN_PER_MINUTE: "0" })).toEqual({ registerPerMinute: 3, registerPerHour: 60, tokenPerMinute: 60 });
    });
    it("the connected-assistants routes are on no allow-list and are denied to tokens", () => {
        for (const [method, routeUrl] of [["GET", "/api/v1/me/connected-assistants"], ["POST", "/api/v1/me/connected-assistants/:clientId/revoke"], ["POST", "/api/v1/me/connected-assistants/revoke-all"]]) {
            expect(isMcpAllowedRequest({ method, routeUrl })).toBe(false);
            expect(isMcpDeniedRequest({ method, url: routeUrl.replace(":clientId", "c1"), routeUrl })).toBe(true);
        }
    });
});

async function buildApp(opts: { rateLimit?: boolean } = {}) {
    const app: any = Fastify();
    if (opts.rateLimit) await app.register(rateLimit, { global: true, max: 1000, timeWindow: 60_000 });
    app.decorate("authenticate", async () => {});
    app.decorate("posthog", { capture: vi.fn() });
    await app.register((await import("../routes/auth/index.js")).default);
    await app.ready();
    return app;
}
const lastRequest = (): Request => mocks.handler.mock.calls.at(-1)![0];
const FORM = { "content-type": "application/x-www-form-urlencoded" };
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    resetResourceBindingState();
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.handler.mockImplementation(async () => new Response(JSON.stringify({ access_token: "newAccessToken123", refresh_token: "newRefresh", token_type: "bearer" }), { status: 200, headers: { "content-type": "application/json" } }));
});

describe("authorize with a resource", () => {
    const authorize = (app: any, resource?: string, extra = "") =>
        app.inject({ method: "GET", url: `/api/auth/mcp/authorize?client_id=c1&redirect_uri=${encodeURIComponent(CALLBACK)}&state=s1&code_challenge=x${resource === undefined ? "" : `&resource=${encodeURIComponent(resource)}`}${extra}` });

    it("accepts the /mcp URL, the bare origin, other spellings of them, and no resource at all", async () => {
        setEnv({ MCP_RESOURCE_URL: "https://mcp.plutomis.com/mcp" });
        const app = await buildApp();
        for (const resource of [undefined, "https://mcp.plutomis.com/mcp", "https://mcp.plutomis.com/mcp/", "https://MCP.plutomis.com", "https://mcp.plutomis.com/"]) {
            mocks.handler.mockClear();
            const res = await authorize(app, resource);
            expect(res.statusCode, String(resource)).toBe(200);
            expect(mocks.handler).toHaveBeenCalledTimes(1);
        }
        await app.close();
    });
    it("refuses another resource as invalid_target, by redirect to a registered callback, keeping state", async () => {
        setEnv({ MCP_RESOURCE_URL: "https://mcp.plutomis.com/mcp" });
        mocks.queryOne.mockResolvedValue({ redirectUrls: CALLBACK });
        const app = await buildApp();
        const res = await authorize(app, "https://evil.example/mcp");
        expect(res.statusCode).toBe(302);
        const target = new URL(res.headers.location as string);
        expect(`${target.origin}${target.pathname}`).toBe(CALLBACK);
        expect(target.searchParams.get("error")).toBe("invalid_target");
        expect(target.searchParams.get("state")).toBe("s1");
        expect(mocks.handler).not.toHaveBeenCalled();
        await app.close();
    });
    it("never redirects to an unregistered callback or an unknown client: plain 400 invalid_target", async () => {
        setEnv({ MCP_RESOURCE_URL: "https://mcp.plutomis.com/mcp" });
        const app = await buildApp();
        mocks.queryOne.mockResolvedValue(null);
        let res = await authorize(app, "https://evil.example/mcp");
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe("invalid_target");
        mocks.queryOne.mockResolvedValue({ redirectUrls: "https://claude.ai/other" });
        res = await authorize(app, "https://evil.example/mcp");
        expect(res.statusCode).toBe(400);
        expect(res.headers.location).toBeUndefined();
        expect(mocks.handler).not.toHaveBeenCalled();
        await app.close();
    });
    it("checks nothing when no resource URL is configured", async () => {
        setEnv({});
        const app = await buildApp();
        expect((await authorize(app, "https://anything.example")).statusCode).toBe(200);
        await app.close();
    });
});

describe("token with a resource", () => {
    const token = (app: any, body: string | object, headers: Record<string, string> = FORM) =>
        app.inject({ method: "POST", url: "/api/auth/mcp/token", headers: typeof body === "string" ? headers : { "content-type": "application/json" }, payload: body as any });
    const CODE = "grant_type=authorization_code&code=abc&client_id=c1&code_verifier=v&redirect_uri=x";

    it("refuses a resource that is not allowed (form and JSON) with invalid_target and issues nothing", async () => {
        setEnv({ MCP_RESOURCE_URL: "https://mcp.plutomis.com/mcp" });
        const app = await buildApp();
        let res = await token(app, `${CODE}&resource=${encodeURIComponent("https://evil.example/mcp")}`);
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe("invalid_target");
        expect(res.headers["cache-control"]).toBe("no-store");
        res = await token(app, { grant_type: "authorization_code", code: "abc", resource: ["https://mcp.plutomis.com/mcp", "https://evil.example"] });
        expect(res.statusCode).toBe(400);
        expect(mocks.handler).not.toHaveBeenCalled();
        await app.close();
    });
    it("passes the body to Better Auth untouched and binds the normalised resource to the issued access token", async () => {
        setEnv({ MCP_RESOURCE_URL: "https://mcp.plutomis.com/mcp" });
        const app = await buildApp();
        const body = `${CODE}&resource=${encodeURIComponent("https://MCP.plutomis.com/mcp/")}`;
        const res = await token(app, body);
        expect(res.statusCode).toBe(200);
        expect(await lastRequest().text()).toBe(body);
        expect(mocks.execute).toHaveBeenCalledWith(expect.stringContaining("UPDATE oauthAccessToken SET resource = ? WHERE accessToken = ?"), ["https://mcp.plutomis.com/mcp", "newAccessToken123"]);
        await app.close();
    });
    it("accepts a token request without resource and binds nothing", async () => {
        setEnv({ MCP_RESOURCE_URL: "https://mcp.plutomis.com/mcp" });
        const app = await buildApp();
        expect((await token(app, CODE)).statusCode).toBe(200);
        expect(mocks.execute).not.toHaveBeenCalled();
        await app.close();
    });
    it("binds nothing when no resource URL is configured", async () => {
        setEnv({});
        const app = await buildApp();
        expect((await token(app, `${CODE}&resource=${encodeURIComponent("https://anything.example")}`)).statusCode).toBe(200);
        expect(mocks.execute).not.toHaveBeenCalled();
        await app.close();
    });
    it("a refresh without resource keeps the grant's audience; with a bound audience that is no longer allowed it is refused", async () => {
        setEnv({ MCP_RESOURCE_URL: "https://mcp.plutomis.com/mcp" });
        const app = await buildApp();
        mocks.query.mockResolvedValue([{ resource: "https://mcp.plutomis.com/mcp" }]);
        expect((await token(app, "grant_type=refresh_token&refresh_token=oldRefresh&client_id=c1")).statusCode).toBe(200);
        expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("WHERE refreshToken = ?"), ["oldRefresh"]);
        expect(mocks.execute).toHaveBeenCalledWith(expect.any(String), ["https://mcp.plutomis.com/mcp", "newAccessToken123"]);

        mocks.handler.mockClear();
        mocks.query.mockResolvedValue([{ resource: "https://old.example/mcp" }]);
        const res = await token(app, "grant_type=refresh_token&refresh_token=oldRefresh&client_id=c1");
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe("invalid_target");
        expect(mocks.handler).not.toHaveBeenCalled();
        await app.close();
    });
    it("fails soft before migration 203: the token is still issued, and the missing column is not retried on every request", async () => {
        setEnv({ MCP_RESOURCE_URL: "https://mcp.plutomis.com/mcp" });
        const app = await buildApp();
        mocks.execute.mockRejectedValue(Object.assign(new Error("Unknown column 'resource'"), { errno: 1054, code: "ER_BAD_FIELD_ERROR" }));
        mocks.query.mockRejectedValue(Object.assign(new Error("Unknown column 'resource'"), { errno: 1054, code: "ER_BAD_FIELD_ERROR" }));
        const body = `${CODE}&resource=${encodeURIComponent("https://mcp.plutomis.com/mcp")}`;
        let res = await token(app, body);
        expect(res.statusCode).toBe(200);
        expect(res.json().access_token).toBe("newAccessToken123");
        expect(mocks.execute).toHaveBeenCalledTimes(1);
        res = await token(app, body);
        expect(res.statusCode).toBe(200);
        expect(mocks.execute).toHaveBeenCalledTimes(1);
        const refresh = await token(app, "grant_type=refresh_token&refresh_token=r&client_id=c1");
        expect(refresh.statusCode).toBe(200);
        expect(mocks.query).not.toHaveBeenCalled();
        await app.close();
    });
});

describe("rate limits for register and token", () => {
    const ipA = "203.0.113.10";
    const ipB = "203.0.113.11";
    const reg = (app: any, remoteAddress = ipA) => app.inject({ method: "POST", url: "/api/auth/mcp/register", remoteAddress, payload: { client_name: "Claude", redirect_uris: [CALLBACK] } });
    const tok = (app: any, remoteAddress = ipA) => app.inject({ method: "POST", url: "/api/auth/mcp/token", remoteAddress, headers: FORM, payload: "grant_type=authorization_code&code=a&client_id=c1&redirect_uri=x&code_verifier=v" });

    it("register: per-minute limit per IP, 429 with Retry-After and the OAuth error shape; another IP is not affected", async () => {
        setEnv({ MCP_RATE_REGISTER_PER_MINUTE: "2", MCP_RATE_REGISTER_PER_HOUR: "100" });
        const app = await buildApp({ rateLimit: true });
        expect((await reg(app)).statusCode).toBe(200);
        expect((await reg(app)).statusCode).toBe(200);
        const limited = await reg(app);
        expect(limited.statusCode).toBe(429);
        expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
        expect(limited.json()).toMatchObject({ error: "temporarily_unavailable" });
        expect(typeof limited.json().error_description).toBe("string");
        expect(mocks.handler).toHaveBeenCalledTimes(2);
        expect((await reg(app, ipB)).statusCode).toBe(200);
        await app.close();
    });
    it("register: the hourly limit applies as well", async () => {
        setEnv({ MCP_RATE_REGISTER_PER_MINUTE: "50", MCP_RATE_REGISTER_PER_HOUR: "3" });
        const app = await buildApp({ rateLimit: true });
        for (let i = 0; i < 3; i++) expect((await reg(app)).statusCode).toBe(200);
        const limited = await reg(app);
        expect(limited.statusCode).toBe(429);
        expect(Number(limited.headers["retry-after"])).toBeGreaterThan(60);
        await app.close();
    });
    it("token: its own per-minute limit, with the OAuth error shape", async () => {
        setEnv({ MCP_RATE_TOKEN_PER_MINUTE: "2" });
        const app = await buildApp({ rateLimit: true });
        expect((await tok(app)).statusCode).toBe(200);
        expect((await tok(app)).statusCode).toBe(200);
        const limited = await tok(app);
        expect(limited.statusCode).toBe(429);
        expect(limited.headers["retry-after"]).toBeDefined();
        expect(limited.headers["cache-control"]).toBe("no-store");
        expect(limited.json().error).toBe("temporarily_unavailable");
        await app.close();
    });
    it("the counters do not mix with sign-in traffic, with each other, or with other endpoints", async () => {
        setEnv({ MCP_RATE_REGISTER_PER_MINUTE: "1", MCP_RATE_TOKEN_PER_MINUTE: "1" });
        const app = await buildApp({ rateLimit: true });
        for (let i = 0; i < 5; i++) {
            const res = await app.inject({ method: "POST", url: "/api/auth/sign-in/email", remoteAddress: ipA, payload: { email: "a@b.c", password: "pw" } });
            expect(res.statusCode).toBe(200);
        }
        expect((await reg(app)).statusCode).toBe(200);
        expect((await tok(app)).statusCode).toBe(200);
        expect((await reg(app)).statusCode).toBe(429);
        expect((await tok(app)).statusCode).toBe(429);
        expect((await app.inject({ method: "POST", url: "/api/auth/sign-in/email", remoteAddress: ipA, payload: { email: "a@b.c", password: "pw" } })).statusCode).toBe(200);
        await app.close();
    });
    it("a visitor behind Cloudflare is keyed by the visitor address (requestIp), not the proxy", async () => {
        setEnv({ MCP_RATE_REGISTER_PER_MINUTE: "1" });
        const app = await buildApp({ rateLimit: true });
        const viaProxy = (visitor: string) => app.inject({
            method: "POST", url: "/api/auth/mcp/register", remoteAddress: "10.0.0.5",
            headers: { "x-forwarded-for": "173.245.48.1", "cf-connecting-ip": visitor }, payload: { client_name: "C", redirect_uris: [CALLBACK] },
        });
        expect((await viaProxy("198.51.100.1")).statusCode).toBe(200);
        expect((await viaProxy("198.51.100.1")).statusCode).toBe(429);
        expect((await viaProxy("198.51.100.2")).statusCode).toBe(200);
        await app.close();
    });
    it("without the rate-limit plugin (unit tests) nothing is limited and nothing breaks", async () => {
        setEnv({ MCP_RATE_REGISTER_PER_MINUTE: "1" });
        const app = await buildApp();
        expect((await reg(app)).statusCode).toBe(200);
        expect((await reg(app)).statusCode).toBe(200);
        await app.close();
    });
});
