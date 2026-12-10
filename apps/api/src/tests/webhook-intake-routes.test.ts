/** The public intake route over HTTP (Fastify inject), data layer mocked: flag, 404s, raw body, signature before storage, caps, handshakes, dedupe. */
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ find: vi.fn(), store: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("../services/webhook-intake/endpoints.service.js", async (orig) => ({ ...(await orig<any>()), findEndpointByRouteKey: mocks.find }));
vi.mock("../services/webhook-intake/inbox.service.js", async (orig) => ({ ...(await orig<any>()), storeVerifiedDelivery: mocks.store }));

import { encryptSecret } from "../lib/secret-box.js";
import { resetLocalRateLimitsForTests } from "../services/webhook-intake/rate-limit.js";
import { registerFakeProviderForTests } from "../services/webhook-intake/verifiers.js";

const KEY = "k".repeat(32);
const SECRET = "meta-app-secret";
const row = (over: any = {}) => {
    const id = over.id ?? "00000000-0000-4000-8000-000000000001";
    return {
        id, workspace_id: "ws-A", provider: "meta", route_key: KEY, label: "", enabled: 1, prev_secret_enc: null, prev_secret_until: null, config_json: null,
        secret_enc: encryptSecret(SECRET, { context: `webhook_intake_endpoints/${id}/secret` }),
        verify_token_enc: encryptSecret("the-verify-token", { context: `webhook_intake_endpoints/${id}/verify_token` }),
        ...over,
    };
};
const sig = (b: string | Buffer, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(b).digest("hex")}`;
const url = (provider = "meta", key = KEY) => `/api/v1/hooks/${provider}/${key}`;

let app: any;
const redis = { eval: vi.fn() };
const counters = new Map<string, number>();

beforeAll(async () => {
    registerFakeProviderForTests();
    app = Fastify();
    app.decorate("redis", redis);
    await app.register((await import("../routes/webhook-intake/index.js")).default);
    // a route outside the plugin keeps the normal JSON parser
    app.post("/other", async (req: any) => ({ got: req.body }));
    await app.ready();
});
afterAll(async () => { await app?.close(); });
beforeEach(() => {
    process.env.WEBHOOK_INTAKE_ENABLED = "true";
    delete process.env.WEBHOOK_INTAKE_IP_LIMIT;
    delete process.env.WEBHOOK_INTAKE_ENDPOINT_LIMIT;
    mocks.find.mockReset().mockResolvedValue(row());
    mocks.store.mockReset().mockResolvedValue({ id: "inbox-1", duplicate: false });
    counters.clear();
    redis.eval.mockReset().mockImplementation(async (_script: string, _n: number, key: string) => { counters.set(key, (counters.get(key) ?? 0) + 1); return counters.get(key)!; });
    resetLocalRateLimitsForTests();
});

const post = (body: string | Buffer, headers: Record<string, string> = {}, u = url()) =>
    app.inject({ method: "POST", url: u, payload: body, headers: { "content-type": "application/json", ...headers } });

describe("404s are identical", () => {
    it("flag off, unknown provider, malformed key, unknown endpoint, disabled endpoint, other provider's endpoint, GET-less provider", async () => {
        const body = '{"a":1}';
        const good = { "x-hub-signature-256": sig(body) };
        process.env.WEBHOOK_INTAKE_ENABLED = "false";
        const off = await post(body, good);
        process.env.WEBHOOK_INTAKE_ENABLED = "true";
        const unknownProvider = await post(body, good, url("nope"));
        const badKey = await post(body, good, url("meta", "short"));
        mocks.find.mockResolvedValueOnce(null);
        const unknownEp = await post(body, good);
        mocks.find.mockResolvedValueOnce(row({ enabled: 0 }));
        const disabled = await post(body, good);
        mocks.find.mockResolvedValueOnce(row({ provider: "x" }));
        const otherProvider = await post(body, good);
        for (const r of [off, unknownProvider, badKey, unknownEp, disabled, otherProvider]) expect(r.statusCode).toBe(404);
        // for the same URL the answer is byte-identical whatever the reason (the 404 body echoes the URL, as every 404 of the API does)
        expect(new Set([off, unknownEp, disabled, otherProvider].map((r) => r.body)).size).toBe(1);
        expect(unknownProvider.json()).toMatchObject({ error: "Not Found", statusCode: 404 });
        expect(mocks.store).not.toHaveBeenCalled();
        // the flag and format checks happen before any lookup
        expect(mocks.find).toHaveBeenCalledTimes(3);
    });
    it("GET with the flag off is a 404 too, and never reaches the lookup", async () => {
        process.env.WEBHOOK_INTAKE_ENABLED = "false";
        const r = await app.inject({ method: "GET", url: url() + "?hub.mode=subscribe&hub.verify_token=the-verify-token&hub.challenge=1" });
        expect(r.statusCode).toBe(404);
        expect(mocks.find).not.toHaveBeenCalled();
    });
});

describe("POST: verify, then store, then 200", () => {
    it("stores a correctly signed delivery with the exact raw bytes and answers 200", async () => {
        const body = '{"object":"page","text":"caf\\u00e9"}';
        const r = await post(body, { "x-hub-signature-256": sig(body), authorization: "Bearer leak", "user-agent": "meta-ua" });
        expect(r.statusCode).toBe(200);
        expect(r.json()).toEqual({ ok: true });
        expect(mocks.store).toHaveBeenCalledTimes(1);
        const arg = mocks.store.mock.calls[0]![0];
        expect(Buffer.compare(arg.rawBody, Buffer.from(body))).toBe(0);
        expect(arg.dedupeKey).toMatch(/^h:[0-9a-f]{64}$/);
        expect(arg.endpoint.workspace_id).toBe("ws-A");
        expect(arg.headers).toEqual({ "content-type": "application/json", "user-agent": "meta-ua", "x-hub-signature-256": sig(body), "content-length": String(body.length) });
        expect(JSON.stringify(arg.headers)).not.toContain("leak");
    });
    it("rejects a bad or missing signature with 401 and stores nothing", async () => {
        const body = '{"a":1}';
        expect((await post(body, { "x-hub-signature-256": sig(body, "wrong-secret") })).statusCode).toBe(401);
        expect((await post(body)).statusCode).toBe(401);
        expect(mocks.store).not.toHaveBeenCalled();
    });
    it("a body that is not JSON gets 401 (not 400) when unsigned: nothing is parsed before the signature", async () => {
        const r = await post("{not json", {});
        expect(r.statusCode).toBe(401);
    });
    it("accepts a signed non-JSON body and other content types", async () => {
        const body = "a=1&b=2";
        const r = await app.inject({ method: "POST", url: url(), payload: body, headers: { "content-type": "application/x-www-form-urlencoded", "x-hub-signature-256": sig(body) } });
        expect(r.statusCode).toBe(200);
        const r2 = await app.inject({ method: "POST", url: url(), payload: Buffer.from([1, 2, 3, 255]), headers: { "content-type": "application/octet-stream", "x-hub-signature-256": sig(Buffer.from([1, 2, 3, 255])) } });
        expect(r2.statusCode).toBe(200);
    });
    it("a duplicate answers 200 exactly like a first delivery", async () => {
        const body = '{"a":1}';
        const first = await post(body, { "x-hub-signature-256": sig(body) });
        mocks.store.mockResolvedValueOnce({ id: "x", duplicate: true });
        const again = await post(body, { "x-hub-signature-256": sig(body) });
        expect(again.statusCode).toBe(200);
        expect(again.body).toBe(first.body);
    });
    it("answers 500 (so the provider retries) when the durable insert fails, and never 200", async () => {
        mocks.store.mockRejectedValueOnce(new Error("db down"));
        const body = '{"a":1}';
        const r = await post(body, { "x-hub-signature-256": sig(body) });
        expect(r.statusCode).toBe(500);
    });
    it("answers 500 when the secret cannot be decrypted", async () => {
        mocks.find.mockResolvedValueOnce(row({ secret_enc: "gpsb.v1.garbage" }));
        const body = '{"a":1}';
        expect((await post(body, { "x-hub-signature-256": sig(body) })).statusCode).toBe(500);
    });
    it("a secret copied from another endpoint does not decrypt here (context binding)", async () => {
        const other = row({ id: "00000000-0000-4000-8000-000000000002" });
        mocks.find.mockResolvedValueOnce(row({ secret_enc: other.secret_enc }));
        const body = '{"a":1}';
        expect((await post(body, { "x-hub-signature-256": sig(body) })).statusCode).toBe(500);
    });
    it("the fake provider works in tests", async () => {
        mocks.find.mockResolvedValueOnce(row({ provider: "fake", secret_enc: encryptSecret("fake-secret", { context: "webhook_intake_endpoints/00000000-0000-4000-8000-000000000001/secret" }) }));
        expect((await post("{}", { "x-fake-signature": "fake-secret" }, url("fake"))).statusCode).toBe(200);
        mocks.find.mockResolvedValueOnce(row({ provider: "fake", secret_enc: encryptSecret("fake-secret", { context: "webhook_intake_endpoints/00000000-0000-4000-8000-000000000001/secret" }) }));
        expect((await post("{}", { "x-fake-signature": "nope" }, url("fake"))).statusCode).toBe(401);
    });
});

describe("caps", () => {
    it("413 over the body cap, nothing stored", async () => {
        const big = "x".repeat(1024 * 1024 + 10);
        const r = await post(big, { "x-hub-signature-256": sig(big) });
        expect(r.statusCode).toBe(413);
        expect(mocks.store).not.toHaveBeenCalled();
    });
    it("per-IP cap answers 429 before the endpoint lookup", async () => {
        process.env.WEBHOOK_INTAKE_IP_LIMIT = "2";
        const body = '{"a":1}';
        const h = { "x-hub-signature-256": sig(body) };
        expect((await post(body, h)).statusCode).toBe(200);
        expect((await post(body, h)).statusCode).toBe(200);
        mocks.find.mockClear();
        const r = await post(body, h);
        expect(r.statusCode).toBe(429);
        expect(r.headers["retry-after"]).toBe("60");
        expect(mocks.find).not.toHaveBeenCalled();
    });
    it("per-endpoint cap counts verified deliveries only: unsigned noise cannot use it up", async () => {
        process.env.WEBHOOK_INTAKE_ENDPOINT_LIMIT = "1";
        const body = '{"a":1}';
        for (let i = 0; i < 5; i++) expect((await post(body, {})).statusCode).toBe(401);
        expect((await post(body, { "x-hub-signature-256": sig(body) })).statusCode).toBe(200);
        expect((await post(body, { "x-hub-signature-256": sig(body) })).statusCode).toBe(429);
    });
    it("a Redis that never answers does not hang the request: it falls back to the in-process counter", async () => {
        process.env.WEBHOOK_INTAKE_IP_LIMIT = "1";
        redis.eval.mockImplementation(() => new Promise(() => undefined));
        const body = '{"a":1}';
        const h = { "x-hub-signature-256": sig(body) };
        expect((await post(body, h)).statusCode).toBe(200);
        expect((await post(body, h)).statusCode).toBe(429);
    }, 10_000);
    it("falls back to an in-process counter when Redis errors (still capped)", async () => {
        process.env.WEBHOOK_INTAKE_IP_LIMIT = "1";
        redis.eval.mockRejectedValue(new Error("redis down"));
        const body = '{"a":1}';
        const h = { "x-hub-signature-256": sig(body) };
        expect((await post(body, h)).statusCode).toBe(200);
        expect((await post(body, h)).statusCode).toBe(429);
    });
});

describe("GET handshakes", () => {
    const get = (q: string, u = url()) => app.inject({ method: "GET", url: `${u}?${q}` });
    it("Meta hub.challenge: echoes the challenge as text/plain for the right token", async () => {
        const r = await get("hub.mode=subscribe&hub.verify_token=the-verify-token&hub.challenge=1158201444");
        expect(r.statusCode).toBe(200);
        expect(r.body).toBe("1158201444");
        expect(r.headers["content-type"]).toContain("text/plain");
        expect(r.headers["x-content-type-options"]).toBe("nosniff");
    });
    it("Meta: wrong token is 403", async () => {
        expect((await get("hub.mode=subscribe&hub.verify_token=bad&hub.challenge=1")).statusCode).toBe(403);
    });
    it("X CRC: returns the sha256= base64 HMAC of crc_token", async () => {
        mocks.find.mockResolvedValueOnce(row({ provider: "x" }));
        const r = await get("crc_token=abc123", url("x"));
        expect(r.statusCode).toBe(200);
        expect(r.json()).toEqual({ response_token: `sha256=${createHmac("sha256", SECRET).update("abc123").digest("base64")}` });
    });
    it("X CRC is not a signing oracle: a JSON body cannot be signed through it, and a forged POST gets 401 and stores nothing", async () => {
        const forged = '{"for_user_id":"1","tweet_create_events":[{"id":"9"}]}';
        for (const crc of [forged, "123", "null", "a b"]) {
            mocks.find.mockResolvedValueOnce(row({ provider: "x" }));
            const r = await get(`crc_token=${encodeURIComponent(crc)}`, url("x"));
            expect(r.statusCode).toBe(400);
            expect(r.body).not.toContain("response_token");
        }
        // the best an attacker can still get is a signature over a plain token; used as a POST body it is refused
        mocks.find.mockResolvedValueOnce(row({ provider: "x" }));
        const tok = (await get("crc_token=forged-token", url("x"))).json().response_token;
        mocks.find.mockResolvedValueOnce(row({ provider: "x" }));
        const r = await app.inject({ method: "POST", url: url("x"), payload: "forged-token", headers: { "content-type": "text/plain", "x-twitter-webhooks-signature": tok } });
        expect(r.statusCode).toBe(401);
        mocks.find.mockResolvedValueOnce(row({ provider: "x" }));
        const r2 = await app.inject({ method: "POST", url: url("x"), payload: forged, headers: { "content-type": "application/json", "x-twitter-webhooks-signature": tok } });
        expect(r2.statusCode).toBe(401);
        expect(mocks.store).not.toHaveBeenCalled();
    });
    it("unknown endpoint or a provider without a handshake is 404", async () => {
        mocks.find.mockResolvedValueOnce(null);
        expect((await get("hub.mode=subscribe&hub.verify_token=x&hub.challenge=1")).statusCode).toBe(404);
        mocks.find.mockResolvedValueOnce(row({ provider: "generic" }));
        expect((await get("x=1", url("generic"))).statusCode).toBe(404);
    });
});

describe("other routes are untouched", () => {
  it("the plugin's raw parser does not leak to routes outside it", async () => {
        const r = await app.inject({ method: "POST", url: "/other", payload: { a: 1 } });
        expect(r.json()).toEqual({ got: { a: 1 } });
    });
});
