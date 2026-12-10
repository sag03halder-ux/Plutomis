/** The global rate limiter's key: IP, except per access token for calls from the MCP server's own address (MCP_SERVER_IPS). */
import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { globalRateLimitKey, mcpServerIps } from "../lib/rate-limit-key.js";

const TOKEN = "abcDEF1234567890tokenvalue";
const expectedKey = (t: string) => `mcp:${crypto.createHash("sha256").update(t).digest("hex").slice(0, 16)}`;
const req = (authorization?: string) => ({ headers: authorization === undefined ? {} : { authorization } });
const ipOf = (ip: string | null) => () => ip;
const env = { MCP_SERVER_IPS: "167.86.107.102, 172.18.0.1" };

describe("globalRateLimitKey", () => {
    it("listed IP with a bearer token: one bucket per token (sha256 prefix, 16 hex)", () => {
        const a = globalRateLimitKey(req(`Bearer ${TOKEN}`), env, ipOf("167.86.107.102"));
        expect(a).toBe(expectedKey(TOKEN));
        expect(a).toMatch(/^mcp:[0-9a-f]{16}$/);
        expect(a).not.toContain(TOKEN);
        expect(globalRateLimitKey(req(`bearer ${TOKEN}`), env, ipOf("172.18.0.1"))).toBe(expectedKey(TOKEN));
        expect(globalRateLimitKey(req("Bearer otherTokenValue12345"), env, ipOf("167.86.107.102"))).not.toBe(a);
    });
    it("listed IP without a bearer token: the IP key", () => {
        expect(globalRateLimitKey(req(), env, ipOf("167.86.107.102"))).toBe("167.86.107.102");
        expect(globalRateLimitKey(req("Basic abcdefghijkl"), env, ipOf("167.86.107.102"))).toBe("167.86.107.102");
    });
    it("unlisted IP with a bearer token: the IP key, so an outside caller cannot pick its bucket", () => {
        expect(globalRateLimitKey(req(`Bearer ${TOKEN}`), env, ipOf("203.0.113.9"))).toBe("203.0.113.9");
        expect(globalRateLimitKey(req("Bearer random-1"), env, ipOf("203.0.113.9"))).toBe("203.0.113.9");
    });
    it("malformed bearer from a listed IP: the IP key", () => {
        for (const header of ["Bearer", "Bearer short", "Bearer tok en123456789", `Bearer ${"a".repeat(600)}`, "Bearer abc$%^&*()defg", `Bearer ${TOKEN} extra`]) {
            expect(globalRateLimitKey(req(header), env, ipOf("167.86.107.102")), header).toBe("167.86.107.102");
        }
    });
    it("empty or missing list: the IP key (behaviour unchanged)", () => {
        expect(globalRateLimitKey(req(`Bearer ${TOKEN}`), {}, ipOf("167.86.107.102"))).toBe("167.86.107.102");
        expect(globalRateLimitKey(req(`Bearer ${TOKEN}`), { MCP_SERVER_IPS: " , " }, ipOf("167.86.107.102"))).toBe("167.86.107.102");
        expect(mcpServerIps({})).toEqual([]);
        expect(mcpServerIps(env)).toEqual(["167.86.107.102", "172.18.0.1"]);
    });
    it("an unknown caller IP is keyed 'unknown', never per token", () => {
        expect(globalRateLimitKey(req(`Bearer ${TOKEN}`), { MCP_SERVER_IPS: "unknown" }, ipOf(null))).toBe("unknown");
        expect(globalRateLimitKey(req(), env, ipOf(null))).toBe("unknown");
    });
});
