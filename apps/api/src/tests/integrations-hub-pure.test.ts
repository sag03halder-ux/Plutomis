/**
 * Integrations hub, parts that need neither a database nor Redis: adapter registry, the generic OAuth2 adapter (against a fake HTTP
 * function and against a local server), the guarded HTTP helper, Retry-After parsing, encryption contexts, config bounds, and the
 * rate limiter's fail-closed behaviour when Redis is down or hangs.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_WINDOW_LIMIT, getAdapter, registerAdapter, resetAdaptersForTests, validateWindows } from "../services/integrations/adapter.js";
import { createOAuth2Adapter, envName } from "../services/integrations/oauth2-adapter.js";
import { buildSweepBranches, mergeCandidates } from "../services/integrations/health-sweep.js";
import { AdapterConfigError, GrantRevokedError, TransientProviderError } from "../services/integrations/errors.js";
import { assertAllowedUrl, createHttp, HttpRefusedError, parseRetryAfterMs, STRICT_POLICY, type HttpFn } from "../services/integrations/http.js";
import { tokenContext, type ConnectionRecord } from "../services/integrations/connections.service.js";
import { ERROR_AFTER_FAILURES, backoffMs, hubEnabled, sweepEnabled, sweepIntervalMs } from "../services/integrations/config.js";
import { RateLimiter, RateLimitedError } from "../services/integrations/rate-limiter.js";
import { createFakeAdapter } from "../services/integrations/fake-adapter.js";

const CONN = { id: "c1", accessTokenExpiresAt: new Date(Date.now() + 3600_000) } as unknown as ConnectionRecord;
const cfg = { tokenUrl: "https://auth.example.test/token", clientId: "cid", clientSecret: "csecret" };

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => async () => ({ status, headers, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("adapter registry", () => {
    afterEach(() => resetAdaptersForTests());
    it("registers, looks up and rejects bad names", () => {
        const a = createFakeAdapter("fake");
        registerAdapter(a);
        expect(getAdapter("fake")).toBe(a);
        expect(getAdapter("nope")).toBeNull();
        expect(() => registerAdapter(createFakeAdapter("Bad Name"))).toThrow();
    });
    it("refuses rate limits whose window would hold an unreasonable number of Redis members", () => {
        const tooBig = { provider: [], account: [{ name: "1d", windowMs: 86_400_000, limit: MAX_WINDOW_LIMIT + 1 }] };
        expect(() => registerAdapter(createFakeAdapter("big", tooBig))).toThrow(/Invalid rate limits/);
        expect(validateWindows([{ name: "1d", windowMs: 86_400_000, limit: MAX_WINDOW_LIMIT }])).toHaveLength(1);
        expect(validateWindows([{ name: "1d", windowMs: 86_400_000, limit: MAX_WINDOW_LIMIT + 1 }])).toBeNull();
        expect(() => registerAdapter(createFakeAdapter("bad2", { provider: [{ name: "x y", windowMs: 1000, limit: 1 }], account: [] }))).toThrow();
        expect(() => registerAdapter(createFakeAdapter("ok", { provider: [], account: [{ name: "1d", windowMs: 86_400_000, limit: 5000 }] }))).not.toThrow();
    });
});

describe("sweep candidate query", () => {
    const now = new Date("2031-03-10T12:00:00Z");
    it("is a set of per-status, per-provider branches, each with its own LIMIT, covering only registered providers", () => {
        const branches = buildSweepBranches([{ provider: "a" }, { provider: "b" }, { provider: "c", refreshLeadSeconds: 3600 }], now, 7);
        // 2 statuses x 3 providers x (refresh + health)
        expect(branches).toHaveLength(12);
        expect(branches.filter((b) => b.kind === "refresh")).toHaveLength(6);
        for (const b of branches) {
            expect(b.select).toMatch(/ORDER BY .* LIMIT \?$/);
            expect(b.params[b.params.length - 1]).toBe(7);
            // no branch mixes the two due conditions (an OR across them is what defeated both indexes)
            expect(b.kind === "refresh" ? b.select.includes("last_health_check_at") : b.select.includes("access_token_expires_at")).toBe(false);
        }
        for (const b of branches) {
            // an equality on provider (never IN): that is what lets the (status, provider, x) index deliver the ORDER BY without a filesort
            expect(b.select).toMatch(/provider = \?/);
            expect(b.select).not.toMatch(/ IN \(/);
            expect(b.params.filter((p) => p === "a" || p === "b" || p === "c")).toHaveLength(1);
        }
        for (const p of ["a", "b", "c"]) expect(branches.filter((b) => b.params.includes(p)).map((b) => b.kind).sort()).toEqual(["health", "health", "refresh", "refresh"]);
        const lead = (p: string, at: Date) => (branches.find((b) => b.kind === "refresh" && b.params.includes(p))!.params.find((x) => x instanceof Date) as Date).getTime() - at.getTime();
        expect(lead("c", now)).toBe(3600_000); // an adapter's own refresh lead is honoured per provider
        expect(buildSweepBranches([], now, 7)).toEqual([]);
    });
    it("merges refresh-due rows first (oldest expiry), then health-due rows (never checked first), once each, at most the batch", () => {
        const d = (m: number) => new Date(now.getTime() + m * 60_000);
        const rows = [
            { id: "h1", workspace_id: "w", kind: "health", sort_at: d(-5) },
            { id: "h2", workspace_id: "w", kind: "health", sort_at: null },
            { id: "r2", workspace_id: "w", kind: "refresh", sort_at: d(9) },
            { id: "r1", workspace_id: "w", kind: "refresh", sort_at: d(2) },
            { id: "r1", workspace_id: "w", kind: "health", sort_at: d(-9) }, // the same row in both branches
        ];
        expect(mergeCandidates(rows, 10).map((r) => r.id)).toEqual(["r1", "r2", "h2", "h1"]);
        expect(mergeCandidates(rows, 3).map((r) => r.id)).toEqual(["r1", "r2", "h2"]);
        expect(mergeCandidates([], 3)).toEqual([]);
    });
    it("among rows that tie on the key an active row goes before an error row, so known-bad rows rotate behind healthy ones", () => {
        const rows = [
            { id: "a-bad-1", workspace_id: "w", kind: "health", sort_at: null, status: "error" },
            { id: "a-bad-2", workspace_id: "w", kind: "health", sort_at: null, status: "error" },
            { id: "z-good", workspace_id: "w", kind: "health", sort_at: null, status: "active" },
            { id: "old-bad", workspace_id: "w", kind: "health", sort_at: new Date(now.getTime() - 60_000), status: "error" },
        ];
        // the key still comes first: never-checked rows before checked ones; only the tie is broken by status
        expect(mergeCandidates(rows, 10).map((r) => r.id)).toEqual(["z-good", "a-bad-1", "a-bad-2", "old-bad"]);
        expect(mergeCandidates(rows, 1).map((r) => r.id)).toEqual(["z-good"]);
    });
});

describe("generic OAuth2 adapter", () => {
    it("posts a refresh_token grant with client credentials in the body and returns a rotated token", async () => {
        let seen: any;
        const fn: HttpFn = async (input) => { seen = input; return { status: 200, headers: {}, body: JSON.stringify({ access_token: "A2", expires_in: 1800, refresh_token: "R2", scope: "a b" }) }; };
        const a = createOAuth2Adapter({ provider: "p1", config: () => cfg, http: fn });
        const r = await a.refresh({ connection: CONN, refreshToken: "R1" });
        expect(r).toMatchObject({ accessToken: "A2", expiresInSeconds: 1800, refreshToken: "R2", scopes: ["a", "b"] });
        const form = new URLSearchParams(seen.body);
        expect(form.get("grant_type")).toBe("refresh_token");
        expect(form.get("refresh_token")).toBe("R1");
        expect(form.get("client_id")).toBe("cid");
        expect(form.get("client_secret")).toBe("csecret");
        expect(seen.method).toBe("POST");
    });
    it("basic style sends the credentials in the header, not the form", async () => {
        let seen: any;
        const fn: HttpFn = async (input) => { seen = input; return { status: 200, headers: {}, body: JSON.stringify({ access_token: "A" }) }; };
        const a = createOAuth2Adapter({ provider: "p1", config: () => ({ ...cfg, authStyle: "basic" }), http: fn });
        const r = await a.refresh({ connection: CONN, refreshToken: "R1" });
        expect(r.refreshToken).toBeUndefined();
        expect(r.expiresInSeconds).toBe(3600);
        expect(seen.headers.authorization).toMatch(/^Basic /);
        expect(new URLSearchParams(seen.body).get("client_secret")).toBeNull();
    });
    it("maps invalid_grant (also inside a 200) to GrantRevokedError", async () => {
        for (const res of [reply(400, { error: "invalid_grant" }), reply(200, { error: "invalid_grant" })]) {
            const a = createOAuth2Adapter({ provider: "p1", config: () => cfg, http: res });
            await expect(a.refresh({ connection: CONN, refreshToken: "R" })).rejects.toBeInstanceOf(GrantRevokedError);
        }
    });
    it("maps 429 and 5xx to transient errors carrying Retry-After", async () => {
        const a = createOAuth2Adapter({ provider: "p1", config: () => cfg, http: reply(429, {}, { "retry-after": "17" }) });
        const err: any = await a.refresh({ connection: CONN, refreshToken: "R" }).catch((e) => e);
        expect(err).toBeInstanceOf(TransientProviderError);
        expect(err.retryAfterMs).toBe(17_000);
        const b = createOAuth2Adapter({ provider: "p1", config: () => cfg, http: reply(503, "oops") });
        await expect(b.refresh({ connection: CONN, refreshToken: "R" })).rejects.toBeInstanceOf(TransientProviderError);
    });
    it("treats a network failure as transient and bad client credentials as our configuration", async () => {
        const down = createOAuth2Adapter({ provider: "p1", config: () => cfg, http: async () => { throw Object.assign(new Error("boom"), { code: "ECONNRESET" }); } });
        await expect(down.refresh({ connection: CONN, refreshToken: "R" })).rejects.toBeInstanceOf(TransientProviderError);
        const badClient = createOAuth2Adapter({ provider: "p1", config: () => cfg, http: reply(401, { error: "invalid_client" }) });
        await expect(badClient.refresh({ connection: CONN, refreshToken: "R" })).rejects.toBeInstanceOf(AdapterConfigError);
        const none = createOAuth2Adapter({ provider: "p1", config: () => null, http: reply(200, {}) });
        await expect(none.refresh({ connection: CONN, refreshToken: "R" })).rejects.toBeInstanceOf(AdapterConfigError);
        const refused = createOAuth2Adapter({ provider: "p1", config: () => cfg, http: async () => { throw new HttpRefusedError("address not allowed"); } });
        await expect(refused.refresh({ connection: CONN, refreshToken: "R" })).rejects.toBeInstanceOf(AdapterConfigError);
    });
    it("never puts the token, secret or body in an error message", async () => {
        const a = createOAuth2Adapter({ provider: "p1", config: () => cfg, http: reply(400, { error: "weird", error_description: "REFRESH-SECRET-XYZ" }) });
        const err: any = await a.refresh({ connection: CONN, refreshToken: "REFRESH-SECRET-XYZ" }).catch((e) => e);
        expect(String(err.message)).not.toContain("REFRESH-SECRET-XYZ");
        expect(String(err.message)).not.toContain("csecret");
    });
    it("health check classifies the provider's answer", async () => {
        const mk = (status: number) => createOAuth2Adapter({ provider: "p1", config: () => ({ ...cfg, healthUrl: "https://api.example.test/me" }), http: reply(status, {}) });
        expect((await mk(200).healthCheck({ connection: CONN, accessToken: "T" })).status).toBe("healthy");
        const unauth = await mk(401).healthCheck({ connection: CONN, accessToken: "T" });
        expect(unauth).toMatchObject({ status: "unhealthy", authFailed: true });
        expect((await mk(503).healthCheck({ connection: CONN, accessToken: "T" })).status).toBe("degraded");
        expect((await mk(200).healthCheck({ connection: CONN, accessToken: null })).authFailed).toBe(true);
    });
    it("revoke is best effort and needs a configured endpoint", async () => {
        const none = createOAuth2Adapter({ provider: "p1", config: () => cfg, http: reply(200, {}) });
        expect(await none.revoke!({ connection: CONN, refreshToken: "R", accessToken: "A" })).toBe(false);
        const yes = createOAuth2Adapter({ provider: "p1", config: () => ({ ...cfg, revokeUrl: "https://auth.example.test/revoke" }), http: reply(200, {}) });
        expect(await yes.revoke!({ connection: CONN, refreshToken: "R", accessToken: "A" })).toBe(true);
        const boom = createOAuth2Adapter({ provider: "p1", config: () => ({ ...cfg, revokeUrl: "https://auth.example.test/revoke" }), http: async () => { throw new Error("x"); } });
        expect(await boom.revoke!({ connection: CONN, refreshToken: "R", accessToken: "A" })).toBe(false);
    });
    it("reads its client from INTEGRATION_<NAME>_* and validates rate limit JSON", () => {
        expect(envName("my-prov")).toBe("MY_PROV");
        expect(validateWindows([{ name: "1s", windowMs: 1000, limit: 5 }])).toHaveLength(1);
        expect(validateWindows([{ name: "1s", windowMs: 5, limit: 5 }])).toBeNull();
        expect(validateWindows([{ name: "x y", windowMs: 1000, limit: 5 }])).toBeNull();
        expect(validateWindows("nope")).toBeNull();
    });
});

describe("rate limits from the environment", () => {
    const VAR = "INTEGRATION_RLWARN_PROV_RATE_LIMITS";
    afterEach(() => { delete process.env[VAR]; });
    const warns = () => { const calls: any[][] = []; return { calls, log: { warn: (...a: any[]) => { calls.push(a); } } }; };

    it("a limit above the cap falls back to the defaults and says so, naming the provider and the variable but not the value", () => {
        process.env[VAR] = JSON.stringify({ provider: [{ name: "1s", windowMs: 1000, limit: MAX_WINDOW_LIMIT + 1 }], account: [] });
        const w = warns();
        const a = createOAuth2Adapter({ provider: "rlwarn-prov", log: w.log });
        expect(a.rateLimits.provider.every((x) => x.limit <= MAX_WINDOW_LIMIT)).toBe(true);
        expect(w.calls).toHaveLength(1);
        const [fields, message] = w.calls[0];
        expect(fields).toMatchObject({ provider: "rlwarn-prov", env: VAR });
        expect(JSON.stringify(w.calls[0])).not.toContain(String(MAX_WINDOW_LIMIT + 1));
        expect(String(message)).toMatch(/default/);
    });

    it("malformed JSON warns too, valid limits and an unset variable stay quiet, and a missing logger is fine", () => {
        const w = warns();
        process.env[VAR] = "{not json";
        createOAuth2Adapter({ provider: "rlwarn-prov", log: w.log });
        expect(w.calls).toHaveLength(1);
        process.env[VAR] = JSON.stringify({ provider: [{ name: "1s", windowMs: 1000, limit: 7 }], account: [] });
        const ok = createOAuth2Adapter({ provider: "rlwarn-prov", log: w.log });
        expect(ok.rateLimits.provider[0].limit).toBe(7);
        delete process.env[VAR];
        createOAuth2Adapter({ provider: "rlwarn-prov", log: w.log });
        expect(w.calls).toHaveLength(1);
        process.env[VAR] = "{not json";
        expect(() => createOAuth2Adapter({ provider: "rlwarn-prov" })).not.toThrow();
    });
});

describe("guarded HTTP", () => {
    it("refuses plain http, ports, credentials and private or loopback literals", () => {
        for (const u of ["http://example.com/t", "https://example.com:8443/t", "https://user:pw@example.com/t", "https://127.0.0.1/t", "https://10.0.0.5/t", "https://169.254.169.254/latest", "https://[::1]/t", "ftp://x/y", "not a url"]) {
            expect(() => assertAllowedUrl(u, STRICT_POLICY), u).toThrow(HttpRefusedError);
        }
        expect(() => assertAllowedUrl("https://example.com/token", STRICT_POLICY)).not.toThrow();
    });
    it("refuses a hostname that resolves to loopback (checked at connect time)", async () => {
        await expect(createHttp(STRICT_POLICY)({ url: "https://localhost/token", timeoutMs: 3000 })).rejects.toThrow();
    });
    it("POSTs a form, never follows redirects and cuts oversized bodies", async () => {
        const seen: any[] = [];
        const server = http.createServer((req, res) => {
            let body = "";
            req.on("data", (c) => (body += c));
            req.on("end", () => {
                seen.push({ method: req.method, ct: req.headers["content-type"], body });
                if (req.url === "/redirect") { res.writeHead(302, { location: "http://127.0.0.1:1/evil" }); return res.end(); }
                if (req.url === "/big") return res.end("x".repeat(5000));
                res.writeHead(200, { "content-type": "application/json", "retry-after": "3" });
                res.end('{"ok":true}');
            });
        });
        await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
        const port = (server.address() as AddressInfo).port;
        const loose = createHttp({ guard: () => true, httpsOnly: false, defaultPortOnly: false });
        try {
            const ok = await loose({ url: `http://127.0.0.1:${port}/t`, method: "POST", body: "a=1&b=2", headers: { "content-type": "application/x-www-form-urlencoded" } });
            expect(ok.status).toBe(200);
            expect(JSON.parse(ok.body)).toEqual({ ok: true });
            expect(seen[0]).toMatchObject({ method: "POST", body: "a=1&b=2", ct: "application/x-www-form-urlencoded" });
            const redirect = await loose({ url: `http://127.0.0.1:${port}/redirect`, method: "POST", body: "secret=1" });
            expect(redirect.status).toBe(302);
            expect(seen.filter((s) => s.body === "secret=1")).toHaveLength(1); // the redirect target was never contacted
            await expect(loose({ url: `http://127.0.0.1:${port}/big`, maxBytes: 100 })).rejects.toThrow();
        } finally { server.close(); }
    });
    it("parses Retry-After in seconds and as an HTTP date, capped at 24 hours", () => {
        expect(parseRetryAfterMs("120")).toBe(120_000);
        expect(parseRetryAfterMs("1.5")).toBe(1500);
        const now = Date.parse("2030-01-01T00:00:00Z");
        expect(parseRetryAfterMs("Tue, 01 Jan 2030 00:01:00 GMT", now)).toBe(60_000);
        expect(parseRetryAfterMs("Mon, 01 Jan 2029 00:00:00 GMT", now)).toBe(0);
        expect(parseRetryAfterMs("999999999")).toBe(86_400_000);
        expect(parseRetryAfterMs("soon")).toBeNull();
        expect(parseRetryAfterMs(undefined)).toBeNull();
    });
});

describe("importing the hub changes nothing", () => {
    it("registers no entity resolver until the first event", async () => {
        const { hasEntityResolver } = await import("../lib/entity-resolvers.js");
        await import("../services/integrations/activity.js");
        await import("../plugins/integrations-hub.js");
        expect(hasEntityResolver("integration_connection")).toBe(false);
    });
});

describe("contexts and config", () => {
    it("binds each column to the row's natural key and escapes separators", () => {
        const k = { workspaceId: "w1", provider: "p", externalAccountId: "acct/1" };
        expect(tokenContext(k, "access")).not.toBe(tokenContext(k, "refresh"));
        expect(tokenContext(k, "access")).not.toBe(tokenContext({ ...k, workspaceId: "w2" }, "access"));
        // "a/b" + "c" and "a" + "b/c" must not collide
        expect(tokenContext({ workspaceId: "a/b", provider: "c", externalAccountId: "d" }, "access")).not.toBe(tokenContext({ workspaceId: "a", provider: "b/c", externalAccountId: "d" }, "access"));
    });
    it("flags default off and back-off is bounded", () => {
        delete process.env.INTEGRATIONS_HUB_ENABLED;
        delete process.env.INTEGRATIONS_HEALTH_SWEEP;
        expect(hubEnabled()).toBe(false);
        expect(sweepEnabled()).toBe(false);
        process.env.INTEGRATIONS_HEALTH_SWEEP = "true"; // the sweep flag alone does nothing
        expect(sweepEnabled()).toBe(false);
        delete process.env.INTEGRATIONS_HEALTH_SWEEP;
        process.env.INTEGRATIONS_SWEEP_INTERVAL_MS = "5";
        expect(sweepIntervalMs()).toBe(30_000);
        delete process.env.INTEGRATIONS_SWEEP_INTERVAL_MS;
        expect(backoffMs(1)).toBe(30_000);
        expect(backoffMs(50)).toBe(6 * 3600_000);
        expect(ERROR_AFTER_FAILURES).toBeGreaterThan(1);
    });
});

describe("rate limiter fails closed without Redis", () => {
    const limits = { provider: [{ name: "1s", windowMs: 1000, limit: 5 }], account: [{ name: "1s", windowMs: 1000, limit: 2 }] };
    const mk = (redis: any, extra: any = {}) => new RateLimiter({ redis, getLimits: (p) => (p === "prov" ? limits : null), timeoutMs: 100, unavailableRetryMs: 4321, prefix: "t", ...extra });
    it("denies with a retry hint when Redis errors", async () => {
        const l = mk({ evalsha: async () => { throw new Error("ECONNREFUSED"); }, eval: async () => { throw new Error("ECONNREFUSED"); } });
        expect(await l.tryAcquire("prov", "c1")).toEqual({ allowed: false, retryAfterMs: 4321, reason: "unavailable", degraded: true });
    });
    it("denies when Redis never answers (the app client queues commands forever)", async () => {
        const never = () => new Promise(() => undefined);
        const l = mk({ evalsha: never, eval: never });
        const t0 = Date.now();
        const r = await l.tryAcquire("prov", "c1");
        expect(r.degraded).toBe(true);
        expect(r.allowed).toBe(false);
        expect(Date.now() - t0).toBeLessThan(1500);
        await expect(l.acquire("prov", "c1", { maxWaitMs: 10_000 })).rejects.toBeInstanceOf(RateLimitedError);
    });
    it("denies an unknown provider and a bad key, never allows by default", async () => {
        const l = mk({ evalsha: async () => [1, 0, ""], eval: async () => [1, 0, ""] });
        expect((await l.tryAcquire("unknown", "c1")).allowed).toBe(false);
        expect((await l.tryAcquire("Bad Name", "c1")).allowed).toBe(false);
        expect((await l.tryAcquire("prov", "")).allowed).toBe(false);
        await expect(l.tryAcquire("prov", "c1", 3)).rejects.toBeInstanceOf(RangeError); // more than the account window could ever grant
    });
    it("falls back to EVAL on NOSCRIPT and penalize never throws", async () => {
        let evals = 0;
        const l = mk({ evalsha: async () => { throw new Error("NOSCRIPT No matching script"); }, eval: async () => { evals += 1; return [1, 0, ""]; } });
        expect((await l.tryAcquire("prov", "c1")).allowed).toBe(true);
        expect(evals).toBe(1);
        const down = mk({ evalsha: async () => { throw new Error("down"); }, eval: async () => { throw new Error("down"); } });
        expect(await down.penalize("prov", "c1", { retryAfterMs: 1000 })).toMatchObject({ degraded: true });
    });
});
