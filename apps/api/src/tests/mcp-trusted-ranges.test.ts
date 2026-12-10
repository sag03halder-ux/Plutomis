/** Claude's egress range (MCP_TRUSTED_CLIENT_CIDRS): the CIDR matcher, and that register/token limits for it are separate, higher buckets. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ handler: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("../auth/better-auth.js", () => ({ auth: { handler: mocks.handler, api: { getSession: vi.fn() } } }));
vi.mock("better-auth/node", () => ({ fromNodeHeaders: (h: Record<string, string>) => new Headers(h as any) }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: vi.fn(), execute: mocks.execute, getPool: vi.fn(() => ({})) }));

import { isTrustedClientIp, mcpTrustedMultiplier, mcpTrustedRanges, parseCidr, parseIpv4 } from "../auth/mcp-oauth.js";
import { retireRotatedRefreshToken } from "../auth/mcp-refresh-rotation.js";

describe("IPv4 and CIDR parsing", () => {
    it("parses dotted quads and IPv4-mapped IPv6, and rejects everything else", () => {
        expect(parseIpv4("160.79.104.0")).toBe(((160 * 256 + 79) * 256 + 104) * 256);
        expect(parseIpv4("::ffff:160.79.104.1")).toBe(parseIpv4("160.79.104.1"));
        expect(parseIpv4("::FFFF:1.2.3.4")).toBe(parseIpv4("1.2.3.4"));
        for (const bad of ["", null, undefined, "1.2.3", "1.2.3.4.5", "256.1.1.1", "1.2.3.x", "2001:db8::1", "1.2.3.-4", " "]) expect(parseIpv4(bad as any), String(bad)).toBeNull();
    });
    it("parses CIDRs, treats a bare address as /32, and refuses malformed or too-wide ones", () => {
        expect(parseCidr("160.79.104.0/21")).not.toBeNull();
        expect(parseCidr("203.0.113.7")).toEqual({ base: parseIpv4("203.0.113.7"), mask: 0xffffffff });
        for (const bad of ["160.79.104.0/33", "160.79.104.0/x", "160.79.104.0/", "1.2.3.4/8/8", "nonsense", "0.0.0.0/0", "10.0.0.0/7", "2001:db8::/32"]) expect(parseCidr(bad), bad).toBeNull();
        expect(parseCidr("10.0.0.0/8")).not.toBeNull();
    });
});

describe("the trusted ranges", () => {
    const def = mcpTrustedRanges({} as any);
    it("default to Anthropic's /21: its first and last address are in, the neighbours are out", () => {
        for (const ip of ["160.79.104.0", "160.79.104.5", "160.79.107.255", "160.79.111.255", "::ffff:160.79.108.9"]) expect(isTrustedClientIp(ip, def), ip).toBe(true);
        for (const ip of ["160.79.103.255", "160.79.112.0", "160.79.0.1", "8.8.8.8", "2001:db8::1", "unknown", "", null]) expect(isTrustedClientIp(ip as any, def), String(ip)).toBe(false);
    });
    it("come from MCP_TRUSTED_CLIENT_CIDRS when set, ignoring malformed entries", () => {
        const ranges = mcpTrustedRanges({ MCP_TRUSTED_CLIENT_CIDRS: "203.0.113.0/24, garbage, 0.0.0.0/0" } as any);
        expect(ranges).toHaveLength(1);
        expect(isTrustedClientIp("203.0.113.200", ranges)).toBe(true);
        expect(isTrustedClientIp("160.79.104.5", ranges)).toBe(false);
    });
    it("can be turned off with none/off, and an empty variable means the default", () => {
        expect(mcpTrustedRanges({ MCP_TRUSTED_CLIENT_CIDRS: "none" } as any)).toEqual([]);
        expect(mcpTrustedRanges({ MCP_TRUSTED_CLIENT_CIDRS: " OFF " } as any)).toEqual([]);
        expect(mcpTrustedRanges({ MCP_TRUSTED_CLIENT_CIDRS: "" } as any)).toEqual(def);
    });
    it("multiply the ceilings by MCP_RATE_TRUSTED_MULTIPLIER (default 50, bad values fall back)", () => {
        expect(mcpTrustedMultiplier({} as any)).toBe(50);
        expect(mcpTrustedMultiplier({ MCP_RATE_TRUSTED_MULTIPLIER: "5" } as any)).toBe(5);
        for (const bad of ["0", "-1", "x", ""]) expect(mcpTrustedMultiplier({ MCP_RATE_TRUSTED_MULTIPLIER: bad } as any)).toBe(50);
    });
});

describe("rate limits at the register and token endpoints", () => {
    const GOOD_REG = { client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] };
    const counters = new Map<string, number>();
    let app: any;
    beforeAll(async () => {
        process.env.BETTER_AUTH_URL = "https://api.plutomis.com";
        app = Fastify();
        // an in-memory stand-in for @fastify/rate-limit: one counter per key, 429 above `max`
        app.decorate("rateLimit", (opts: any) => async (req: any) => {
            const key = opts.keyGenerator(req);
            const n = (counters.get(key) ?? 0) + 1;
            counters.set(key, n);
            if (n > opts.max) throw Object.assign(new Error("rate limited"), { statusCode: 429 });
        });
        app.decorate("authenticate", async () => undefined);
        app.decorate("posthog", { capture: vi.fn() });
        await app.register((await import("../routes/auth/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { delete process.env.BETTER_AUTH_URL; await app?.close(); });
    beforeEach(() => {
        counters.clear();
        mocks.handler.mockReset();
        mocks.handler.mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
    });
    const register = (remoteAddress: string) => app.inject({ method: "POST", url: "/api/auth/mcp/register", remoteAddress, payload: GOOD_REG });

    it("keeps the per-IP ceiling (10 registrations a minute) for an address outside the trusted range", async () => {
        const codes: number[] = [];
        for (let i = 0; i < 12; i++) codes.push((await register("203.0.113.9")).statusCode);
        expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
        expect(codes.slice(10)).toEqual([429, 429]);
        expect([...counters.keys()].every((k) => k.startsWith("mcp-register-") && k.endsWith(":203.0.113.9"))).toBe(true);
    });
    it("gives Anthropic's range 50 times the ceiling, in counters of its own", async () => {
        for (let i = 0; i < 60; i++) expect((await register("160.79.104.5")).statusCode, `request ${i}`).toBe(200);
        expect([...counters.keys()].sort()).toEqual(["mcp-trusted-register-hour:160.79.104.5", "mcp-trusted-register-min:160.79.104.5"]);
        // and the stricter buckets of an outside address were never touched
        expect((await register("203.0.113.9")).statusCode).toBe(200);
        expect(counters.get("mcp-register-min:203.0.113.9")).toBe(1);
    });
    it("still limits a trusted address once it passes its own, higher ceiling", async () => {
        counters.set("mcp-trusted-register-min:160.79.104.5", 500);
        expect((await register("160.79.104.5")).statusCode).toBe(429);
    });
    it("uses the trusted token ceiling (60 x 50 a minute) for the token endpoint too", async () => {
        for (let i = 0; i < 70; i++) {
            const res = await app.inject({ method: "POST", url: "/api/auth/mcp/token", remoteAddress: "160.79.105.1", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "grant_type=authorization_code&code=abc&client_id=c1" });
            expect(res.statusCode, `request ${i}`).toBe(200);
        }
        expect([...counters.keys()]).toEqual(["mcp-trusted-token-min:160.79.105.1"]);
    });
});

describe("retireRotatedRefreshToken", () => {
    const log = { error: vi.fn() };
    beforeEach(() => { mocks.execute.mockReset(); log.error.mockReset(); });
    it("expires the old refresh token and reports whether a live one was retired", async () => {
        mocks.execute.mockResolvedValueOnce({ affectedRows: 1 }).mockResolvedValueOnce({ affectedRows: 0 });
        expect(await retireRotatedRefreshToken("old", "new", log)).toBe(true);
        expect(await retireRotatedRefreshToken("old", "new", log)).toBe(false);
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toMatch(/UPDATE oauthAccessToken SET refreshTokenExpiresAt = \?, updatedAt = \? WHERE refreshToken = \? AND refreshTokenExpiresAt > \?/);
        expect(params[2]).toBe("old");
    });
    it("never touches the database for an empty token or when the plugin handed back the same one", async () => {
        expect(await retireRotatedRefreshToken("", "new", log)).toBe(false);
        expect(await retireRotatedRefreshToken("same", "same", log)).toBe(false);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("swallows and logs a database error", async () => {
        mocks.execute.mockRejectedValueOnce(new Error("boom"));
        expect(await retireRotatedRefreshToken("old", "new", log)).toBe(false);
        expect(log.error).toHaveBeenCalledOnce();
    });
});
