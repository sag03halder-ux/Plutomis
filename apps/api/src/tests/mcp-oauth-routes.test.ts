/**
 * Plutomis MCP OAuth in front of Better Auth (routes/auth/index.ts), the discovery documents and consent details (routes/mcp-oauth/index.ts),
 * and the cross-origin rules (plugins/cors.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ handler: vi.fn(), getSession: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), authUser: { current: { userId: "u1", email: "a@b.c" } as any } }));
vi.mock("../auth/better-auth.js", () => ({ auth: { handler: mocks.handler, api: { getSession: mocks.getSession } } }));
vi.mock("better-auth/node", () => ({ fromNodeHeaders: (h: Record<string, string>) => new Headers(h as any) }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: vi.fn(), execute: mocks.execute, getPool: vi.fn(() => ({})) }));

const GOOD_REG = { client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] };
const ENV_KEYS = ["BETTER_AUTH_URL", "APP_URL"] as const;
const saved: Record<string, string | undefined> = {};

let app: any;
beforeAll(async () => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    process.env.BETTER_AUTH_URL = "https://api.plutomis.com";
    process.env.APP_URL = "https://app.plutomis.com";
    app = Fastify();
    app.decorate("authenticate", async (request: any) => { request.auth = mocks.authUser.current; });
    app.decorate("posthog", { capture: vi.fn() });
    await app.register((await import("../plugins/cors.js")).default);
    await app.register((await import("../routes/auth/index.js")).default);
    await app.register((await import("../routes/mcp-oauth/index.js")).default);
    await app.ready();
});
afterAll(async () => {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    await app?.close();
});
beforeEach(() => {
    mocks.handler.mockReset();
    mocks.getSession.mockReset();
    mocks.queryOne.mockReset();
    mocks.execute.mockReset();
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.authUser.current = { userId: "u1", email: "a@b.c" };
    mocks.handler.mockImplementation(async (req: Request) => new Response(JSON.stringify({ ok: true, url: req.url }), {
        status: 200,
        headers: { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS" },
    }));
});
const lastRequest = (): Request => mocks.handler.mock.calls.at(-1)![0];

describe("dynamic client registration", () => {
    it("passes an allowed registration to Better Auth, cleaned", async () => {
        const res = await app.inject({ method: "POST", url: "/api/auth/mcp/register", payload: { ...GOOD_REG, client_name: "  Claude\n " } });
        expect(res.statusCode).toBe(200);
        expect(await lastRequest().json()).toMatchObject({ client_name: "Claude", redirect_uris: GOOD_REG.redirect_uris });
    });
    it("refuses a redirect URI outside the allow-list with an RFC 7591 error, in any spelling of the path", async () => {
        for (const url of ["/api/auth/mcp/register", "/api/auth/MCP/register", "/api/auth/mcp/register/"]) {
            const res = await app.inject({ method: "POST", url, payload: { ...GOOD_REG, redirect_uris: ["https://evil.example/cb"] } });
            expect(res.statusCode, url).toBe(400);
            expect(res.json().error).toBe("invalid_redirect_uri");
        }
        expect(mocks.handler).not.toHaveBeenCalled();
    });
    it("accepts a Claude Code loopback callback and a ChatGPT connector callback", async () => {
        for (const uri of ["http://localhost:51234/callback", "https://chatgpt.com/connector/oauth/abc"]) {
            const res = await app.inject({ method: "POST", url: "/api/auth/mcp/register", payload: { ...GOOD_REG, redirect_uris: [uri] } });
            expect(res.statusCode, uri).toBe(200);
        }
    });
});

describe("authorize", () => {
    it("always asks for consent, whatever the client sent, and keeps the rest of the query", async () => {
        await app.inject({ method: "GET", url: "/api/auth/mcp/authorize?client_id=c1&state=s1&prompt=none&code_challenge=x" });
        const url = new URL(lastRequest().url);
        expect(url.searchParams.get("prompt")).toBe("consent");
        expect(url.searchParams.get("state")).toBe("s1");
        expect(url.searchParams.get("client_id")).toBe("c1");
    });
    it("passes the Better Auth redirect through and drops the plugin's Access-Control headers", async () => {
        mocks.handler.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://app.plutomis.com/oauth/consent?consent_code=abc", "access-control-allow-origin": "*" } }));
        const res = await app.inject({ method: "GET", url: "/api/auth/mcp/authorize?client_id=c1" });
        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe("https://app.plutomis.com/oauth/consent?consent_code=abc");
        expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    });
    it("does not rewrite other requests", async () => {
        await app.inject({ method: "GET", url: "/api/auth/get-session?prompt=none" });
        expect(new URL(lastRequest().url).searchParams.get("prompt")).toBe("none");
    });
});

describe("login prompt cookie and get-session", () => {
    it("the plugin's login-prompt cookie is removed from sign-in requests, other cookies stay", async () => {
        await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: { cookie: "better-auth.session=1; oidc_login_prompt=zzz" }, payload: { email: "a@b.c", password: "pw" } });
        expect(lastRequest().headers.get("cookie")).toBe("better-auth.session=1");
    });
    it("/mcp/get-session (which returns the refresh token) is not reachable over HTTP", async () => {
        for (const url of ["/api/auth/mcp/get-session", "/api/auth/MCP/get-session"]) {
            const res = await app.inject({ method: "GET", url, headers: { authorization: "Bearer abcdefghijkl" } });
            expect(res.statusCode, url).toBe(404);
        }
        expect(mocks.handler).not.toHaveBeenCalled();
    });
});

describe("token endpoint", () => {
    it("takes the form-encoded body OAuth clients send, untouched", async () => {
        const body = "grant_type=authorization_code&code=abc&client_id=c1&code_verifier=v&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback";
        const res = await app.inject({ method: "POST", url: "/api/auth/mcp/token", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: body });
        expect(res.statusCode).toBe(200);
        expect(await lastRequest().text()).toBe(body);
        expect(lastRequest().headers.get("content-type")).toContain("application/x-www-form-urlencoded");
    });
});

describe("token endpoint status codes and caching (RFC 6749 section 5)", () => {
    const form = { "content-type": "application/x-www-form-urlencoded" };
    const asPlugin = (status: number, body: unknown, headers: Record<string, string> = {}) =>
        mocks.handler.mockResolvedValueOnce(new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } }));
    const token = (headers: Record<string, string> = form) => app.inject({ method: "POST", url: "/api/auth/mcp/token", headers, payload: "grant_type=authorization_code&code=abc&client_id=c1" });

    it.each(["invalid_request", "invalid_grant", "unauthorized_client", "unsupported_grant_type", "invalid_scope", "invalid_target"])("answers %s with 400 whatever status the plugin used, body untouched", async (error) => {
        for (const pluginStatus of [400, 401]) {
            const body = { error, error_description: "x" };
            asPlugin(pluginStatus, body);
            const res = await token();
            expect(res.statusCode, `${error} from ${pluginStatus}`).toBe(400);
            expect(res.json()).toEqual(body);
            expect(res.headers["cache-control"]).toBe("no-store");
            expect(res.headers.pragma).toBe("no-cache");
        }
    });
    it("keeps invalid_client at 401, and adds WWW-Authenticate only when the client used HTTP Basic", async () => {
        asPlugin(401, { error: "invalid_client", error_description: "invalid client_id" });
        const plain = await token();
        expect(plain.statusCode).toBe(401);
        expect(plain.json().error).toBe("invalid_client");
        expect(plain.headers["www-authenticate"]).toBeUndefined();
        expect(plain.headers["cache-control"]).toBe("no-store");
        asPlugin(401, { error: "invalid_client" });
        const basic = await token({ ...form, authorization: `Basic ${Buffer.from("c1:s").toString("base64")}` });
        expect(basic.statusCode).toBe(401);
        expect(basic.headers["www-authenticate"]).toMatch(/^Basic /);
    });
    it("leaves a success untouched (status and body) and marks it no-store", async () => {
        const body = { access_token: "a", token_type: "Bearer", expires_in: 3600, refresh_token: "r", scope: "plutomis:read" };
        asPlugin(200, body);
        const res = await token();
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual(body);
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(res.headers.pragma).toBe("no-cache");
    });
    it("never turns a 5xx, an unknown error code or an unknown body shape into something else", async () => {
        for (const [status, body] of [[500, { error: "invalid_grant" }], [503, { error: "invalid_request" }], [401, { error: "something_new" }], [401, { message: "nope" }], [401, "not json"], [401, ["invalid_grant"]], [403, { error: 5 }]] as const) {
            asPlugin(status, body as any);
            const res = await token();
            expect(res.statusCode, JSON.stringify(body)).toBe(status);
            expect(res.headers["cache-control"]).toBe("no-store");
        }
    });
    it("does not touch the status of other auth endpoints", async () => {
        mocks.handler.mockResolvedValueOnce(new Response(JSON.stringify({ error: "invalid_grant" }), { status: 401, headers: { "content-type": "application/json" } }));
        const res = await app.inject({ method: "POST", url: "/api/auth/oauth2/token", headers: form, payload: "x=1" });
        expect(res.statusCode).toBe(401);
        expect(res.headers["cache-control"]).toBeUndefined();
    });
});

describe("refresh-token rotation", () => {
    const form = { "content-type": "application/x-www-form-urlencoded" };
    const asPlugin = (status: number, body: unknown) =>
        mocks.handler.mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
    const refresh = (rt = "old-refresh-token") => app.inject({ method: "POST", url: "/api/auth/mcp/token", headers: form, payload: `grant_type=refresh_token&refresh_token=${rt}&client_id=c1` });
    const fresh = { access_token: "new-access", token_type: "bearer", expires_in: 3600, refresh_token: "new-refresh-token", scope: "plutomis:read offline_access" };
    const updates = () => mocks.execute.mock.calls.filter(([sql]) => String(sql).includes("UPDATE oauthAccessToken"));

    it("retires the presented refresh token once the new pair has been issued, and returns the plugin's answer untouched", async () => {
        asPlugin(200, fresh);
        const res = await refresh();
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual(fresh);
        expect(updates()).toHaveLength(1);
        const [sql, params] = updates()[0];
        expect(sql).toContain("SET refreshTokenExpiresAt = ?");
        expect(sql).toContain("WHERE refreshToken = ?");
        expect(params[2]).toBe("old-refresh-token");
        expect(params[0]).toBeInstanceOf(Date);
    });
    it("does nothing for an authorization_code grant, a failed refresh, or an answer without a new refresh token", async () => {
        asPlugin(200, fresh);
        await app.inject({ method: "POST", url: "/api/auth/mcp/token", headers: form, payload: "grant_type=authorization_code&code=abc&client_id=c1" });
        asPlugin(401, { error: "invalid_grant", error_description: "invalid refresh token" });
        const failed = await refresh("bad");
        expect(failed.statusCode).toBe(400);
        asPlugin(200, { access_token: "a", token_type: "bearer", expires_in: 3600 });
        await refresh("no-offline");
        expect(updates()).toHaveLength(0);
    });
    it("still answers 200 with the new tokens when the database cannot retire the old one", async () => {
        asPlugin(200, fresh);
        mocks.execute.mockRejectedValueOnce(new Error("db down"));
        const res = await refresh();
        expect(res.statusCode).toBe(200);
        expect(res.json().refresh_token).toBe("new-refresh-token");
    });
});

describe("scope handling at authorize", () => {
    const authorize = async (query: string) => {
        await app.inject({ method: "GET", url: `/api/auth/mcp/authorize?client_id=c1${query}` });
        return new URL(lastRequest().url).searchParams;
    };
    it("leaves a request with no scope alone (the plugin then uses the default: everything)", async () => {
        expect((await authorize("")).has("scope")).toBe(false);
    });
    it("adds offline_access when only Plutomis scopes are asked, so the connection gets a refresh token", async () => {
        expect((await authorize("&scope=plutomis%3Aread")).get("scope")).toBe("plutomis:read offline_access");
        expect((await authorize("&scope=plutomis%3Aread+plutomis%3Awrite")).get("scope")).toBe("plutomis:read plutomis:write offline_access");
    });
    it("keeps exactly what was asked otherwise (no widening, no write added to a read request)", async () => {
        expect((await authorize("&scope=plutomis%3Aread+offline_access")).get("scope")).toBe("plutomis:read offline_access");
        expect((await authorize("&scope=openid+profile")).get("scope")).toBe("openid profile");
        expect((await authorize("&scope=plutomis%3Aread+bogus")).get("scope")).toBe("plutomis:read bogus offline_access");
    });
    it("drops a blank scope so the default applies", async () => {
        expect((await authorize("&scope=")).has("scope")).toBe(false);
        expect((await authorize("&scope=%20%20")).has("scope")).toBe(false);
    });
});

describe("consent approval", () => {
    const post = (payload: any) => app.inject({ method: "POST", url: "/api/auth/oauth2/consent", payload });
    it("needs the consent code in the body", async () => {
        expect((await post({ accept: true })).statusCode).toBe(400);
        expect(mocks.handler).not.toHaveBeenCalled();
    });
    it("is refused when the code was issued to another user", async () => {
        mocks.getSession.mockResolvedValue({ user: { id: "u1" } });
        mocks.queryOne.mockResolvedValue({ value: JSON.stringify({ userId: "someone-else", requireConsent: true }) });
        const res = await post({ accept: true, consent_code: "code123" });
        expect(res.statusCode).toBe(403);
        expect(mocks.handler).not.toHaveBeenCalled();
    });
    it("goes through for the user it was issued to, and for an unknown code or no session (Better Auth answers those)", async () => {
        mocks.getSession.mockResolvedValue({ user: { id: "u1" } });
        mocks.queryOne.mockResolvedValue({ value: JSON.stringify({ userId: "u1", requireConsent: true }) });
        expect((await post({ accept: true, consent_code: "code123" })).statusCode).toBe(200);
        mocks.queryOne.mockResolvedValue(null);
        expect((await post({ accept: false, consent_code: "nope" })).statusCode).toBe(200);
        mocks.getSession.mockResolvedValue(null);
        expect((await post({ accept: true, consent_code: "code123" })).statusCode).toBe(200);
    });
});

describe("discovery documents", () => {
    const paths = [
        "/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/api/auth", "/.well-known/openid-configuration",
        "/api/auth/.well-known/oauth-authorization-server", "/api/auth/.well-known/openid-configuration",
    ];
    it("serve the authorization server document at every probed URL, without calling Better Auth", async () => {
        for (const url of paths) {
            const res = await app.inject({ method: "GET", url });
            expect(res.statusCode, url).toBe(200);
            expect(res.headers["content-type"]).toContain("application/json");
            expect(res.json()).toMatchObject({
                issuer: "https://api.plutomis.com",
                registration_endpoint: "https://api.plutomis.com/api/auth/mcp/register",
                code_challenge_methods_supported: ["S256"],
            });
            expect(res.json().token_endpoint_auth_methods_supported).toContain("none");
        }
        expect(mocks.handler).not.toHaveBeenCalled();
    });
    it("serve the protected resource document at both URLs", async () => {
        for (const url of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/api/auth/.well-known/oauth-protected-resource"]) {
            const res = await app.inject({ method: "GET", url });
            expect(res.statusCode, url).toBe(200);
            expect(res.json().authorization_servers).toEqual(["https://api.plutomis.com"]);
            expect(res.json().scopes_supported).toEqual(expect.arrayContaining(["plutomis:read", "plutomis:write"]));
        }
    });
    it("list both Plutomis scopes in the authorization server document", async () => {
        for (const url of paths) {
            expect((await app.inject({ method: "GET", url })).json().scopes_supported, url).toEqual(expect.arrayContaining(["plutomis:read", "plutomis:write"]));
        }
    });
});

describe("consent details for the page", () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    const code = "AbCdEf0123456789AbCdEf";
    const get = (c = code) => app.inject({ method: "GET", url: `/api/mcp-oauth/consent-info?consent_code=${c}` });
    it("shows the client name, where the code goes and the scopes, to the user it was issued to", async () => {
        mocks.queryOne
            .mockResolvedValueOnce({ value: JSON.stringify({ userId: "u1", requireConsent: true, clientId: "c1", redirectURI: "https://claude.ai/api/mcp/auth_callback", scope: ["openid", "email"] }), expiresAt: future })
            .mockResolvedValueOnce({ name: "Claude", redirectUrls: "https://claude.ai/api/mcp/auth_callback" });
        const res = await get();
        expect(res.statusCode).toBe(200);
        expect(res.json().data).toEqual({ clientName: "Claude", redirectHost: "claude.ai", scopes: ["openid", "email"], access: "none", canChange: false, permissions: ["Your name and email"] });
    });
    it("describes the requested scopes in plain language, and says whether changes are possible", async () => {
        const ask = async (scope: string[]) => {
            mocks.queryOne
                .mockResolvedValueOnce({ value: JSON.stringify({ userId: "u1", requireConsent: true, clientId: "c1", redirectURI: "https://claude.ai/api/mcp/auth_callback", scope }), expiresAt: future })
                .mockResolvedValueOnce({ name: "Claude", redirectUrls: "https://claude.ai/api/mcp/auth_callback" });
            return (await get()).json().data;
        };
        const full = await ask(["openid", "profile", "email", "offline_access", "plutomis:read", "plutomis:write"]);
        expect(full).toMatchObject({ access: "write", canChange: true });
        expect(full.permissions).toEqual([
            "See your campaigns, leads, inbox, analytics, docs, meeting notes and CRM",
            "Act for you when you confirm in the chat: reply to messages and emails, publish posts, edit docs, update campaigns, tasks and the CRM",
            "Your name and email",
            "Stay connected until you disconnect it",
        ]);
        const readOnly = await ask(["openid", "plutomis:read", "offline_access"]);
        expect(readOnly).toMatchObject({ access: "read", canChange: false });
        expect(readOnly.permissions).toEqual(["See your campaigns, leads, inbox, analytics, docs, meeting notes and CRM", "Stay connected until you disconnect it"]);
        const writeOnly = await ask(["plutomis:write"]);
        expect(writeOnly).toMatchObject({ access: "write", canChange: true });
        expect(writeOnly.permissions).toHaveLength(2);
        for (const text of [...full.permissions, ...readOnly.permissions]) expect(text).not.toMatch(/[\u2013\u2014]/);
    });
    it("is 404 for another user's code, an expired or malformed code, and an already used one", async () => {
        mocks.queryOne.mockResolvedValueOnce({ value: JSON.stringify({ userId: "other", requireConsent: true, clientId: "c1" }), expiresAt: future });
        expect((await get()).statusCode).toBe(404);
        mocks.queryOne.mockResolvedValueOnce({ value: JSON.stringify({ userId: "u1", requireConsent: true, clientId: "c1" }), expiresAt: new Date(Date.now() - 1000).toISOString() });
        expect((await get()).statusCode).toBe(404);
        expect((await get("x%20y")).statusCode).toBe(404);
        mocks.queryOne.mockResolvedValueOnce({ value: JSON.stringify({ userId: "u1", requireConsent: false, clientId: "c1" }), expiresAt: future });
        expect((await get()).statusCode).toBe(404);
    });
    it("is not available to an access token", async () => {
        mocks.authUser.current = { userId: "u1", email: "a@b.c", source: "mcp" };
        expect((await get()).statusCode).toBe(403);
        expect(mocks.queryOne).not.toHaveBeenCalled();
    });
});

describe("cors", () => {
    it("discovery documents allow GET from any origin, without credentials", async () => {
        const res = await app.inject({ method: "GET", url: "/.well-known/oauth-authorization-server", headers: { origin: "https://some.example" } });
        expect(res.headers["access-control-allow-origin"]).toBe("*");
        expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
    });
    it("register and token answer the assistants' origins only, without credentials", async () => {
        for (const origin of ["https://chatgpt.com", "https://chat.openai.com", "https://claude.ai", "https://claude.com"]) {
            const pre = await app.inject({ method: "OPTIONS", url: "/api/auth/mcp/token", headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
            expect(pre.headers["access-control-allow-origin"], origin).toBe(origin);
            expect(pre.headers["access-control-allow-credentials"]).toBeUndefined();
        }
        const evil = await app.inject({ method: "POST", url: "/api/auth/mcp/register", headers: { origin: "https://evil.example" }, payload: GOOD_REG });
        expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
    });
    it("the plugin's own Access-Control-Allow-Origin: * on register is not passed on", async () => {
        const res = await app.inject({ method: "POST", url: "/api/auth/mcp/register", headers: { origin: "https://claude.ai" }, payload: GOOD_REG });
        expect(res.headers["access-control-allow-origin"]).toBe("https://claude.ai");
    });
});
