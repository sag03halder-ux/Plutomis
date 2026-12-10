/** Provider signature schemes, dedupe keys, audit headers, back-off and flags of the webhook intake (pure, no database). */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
    dedupeKeyFor, genericProvider, getProvider, listProviders, metaProvider, registerFakeProviderForTests, safeEqual, xProvider, fakeProvider,
    type VerifyMaterial,
} from "../services/webhook-intake/verifiers.js";
import { auditHeaders, backoffSeconds } from "../services/webhook-intake/inbox.service.js";
import { drainBatch, drainEnabled, drainIntervalMs, intakeEnabled, leaseSeconds, maxAttempts, maxBodyBytes, retentionDays } from "../services/webhook-intake/config.js";

const mat = (over: Partial<VerifyMaterial> = {}): VerifyMaterial => ({ secrets: ["app-secret-1"], verifyToken: "verify-me", config: {}, ...over });
const hmac = (secret: string, data: string | Buffer) => createHmac("sha256", secret).update(data);
const body = Buffer.from(JSON.stringify({ object: "page", entry: [{ id: "1", time: 1 }], text: "caf\u00e9 \u2603" }));

describe("safeEqual", () => {
    it("is equality for strings and buffers of any length, never throws", () => {
        expect(safeEqual("abc", "abc")).toBe(true);
        expect(safeEqual("abc", "abd")).toBe(false);
        expect(safeEqual("abc", "abcd")).toBe(false);
        expect(safeEqual("", "")).toBe(true);
        expect(safeEqual(Buffer.from("a"), "a")).toBe(true);
    });
});

describe("meta", () => {
    const sig = (secret: string, b: Buffer) => `sha256=${hmac(secret, b).digest("hex")}`;
    it("accepts the documented X-Hub-Signature-256 over the raw bytes", () => {
        expect(metaProvider.verify(mat(), { rawBody: body, headers: { "x-hub-signature-256": sig("app-secret-1", body) } })).toEqual({ ok: true });
    });
    it("rejects a wrong secret, a changed body, a missing, malformed or sha1 header", () => {
        const good = sig("app-secret-1", body);
        const v = (headers: any, rawBody = body) => metaProvider.verify(mat(), { rawBody, headers });
        expect(v({ "x-hub-signature-256": sig("other", body) })).toEqual({ ok: false, reason: "bad_signature" });
        expect(v({ "x-hub-signature-256": good }, Buffer.from(body.toString() + " "))).toEqual({ ok: false, reason: "bad_signature" });
        expect(v({})).toEqual({ ok: false, reason: "missing_signature" });
        expect(v({ "x-hub-signature-256": "sha1=" + "a".repeat(40) })).toEqual({ ok: false, reason: "malformed_signature" });
        expect(v({ "x-hub-signature-256": good.slice(0, -2) })).toEqual({ ok: false, reason: "malformed_signature" });
    });
    it("accepts the previous secret during rotation and refuses an endpoint with no secret", () => {
        const m = mat({ secrets: ["new-secret-1", "app-secret-1"] });
        expect(metaProvider.verify(m, { rawBody: body, headers: { "x-hub-signature-256": sig("app-secret-1", body) } }).ok).toBe(true);
        expect(metaProvider.verify(mat({ secrets: [] }), { rawBody: body, headers: { "x-hub-signature-256": sig("x", body) } })).toEqual({ ok: false, reason: "no_secret" });
    });
    it("hub.challenge handshake: echoes only for subscribe + the right token + a plain challenge", () => {
        const hs = (q: any, m = mat()) => metaProvider.handshake!(m, q)!;
        expect(hs({ "hub.mode": "subscribe", "hub.verify_token": "verify-me", "hub.challenge": "1158201444" })).toEqual({ status: 200, contentType: "text/plain", body: "1158201444" });
        expect(hs({ "hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "1" }).status).toBe(403);
        expect(hs({ "hub.mode": "unsubscribe", "hub.verify_token": "verify-me", "hub.challenge": "1" }).status).toBe(403);
        expect(hs({ "hub.mode": "subscribe", "hub.verify_token": "verify-me", "hub.challenge": "<script>alert(1)</script>" }).status).toBe(403);
        expect(hs({ "hub.mode": "subscribe", "hub.verify_token": "verify-me" }).status).toBe(403);
        expect(hs({ "hub.mode": "subscribe", "hub.verify_token": "", "hub.challenge": "1" }, mat({ verifyToken: null })).status).toBe(403);
        expect(hs({ "hub.mode": "subscribe", "hub.verify_token": ["verify-me"], "hub.challenge": "1" }).status).toBe(403);
    });
    it("is the provider for the Meta product names too", () => {
        for (const n of ["meta", "facebook", "instagram", "whatsapp", "messenger"]) expect(getProvider(n)).toBe(metaProvider);
    });
});

describe("x", () => {
    const sig = (secret: string, b: Buffer) => `sha256=${hmac(secret, b).digest("base64")}`;
    it("verifies x-twitter-webhooks-signature (base64 HMAC-SHA256 of the raw body)", () => {
        expect(xProvider.verify(mat(), { rawBody: body, headers: { "x-twitter-webhooks-signature": sig("app-secret-1", body) } })).toEqual({ ok: true });
        expect(xProvider.verify(mat(), { rawBody: body, headers: { "x-twitter-webhooks-signature": sig("bad-secret-1", body) } }).ok).toBe(false);
        expect(xProvider.verify(mat(), { rawBody: body, headers: {} })).toEqual({ ok: false, reason: "missing_signature" });
        expect(xProvider.verify(mat(), { rawBody: body, headers: { "x-twitter-webhooks-signature": "sha256=" + hmac("app-secret-1", body).digest("hex") } }).ok).toBe(false);
    });
    it("answers the CRC check with sha256=base64(HMAC(consumer secret, crc_token))", () => {
        const res = xProvider.handshake!(mat(), { crc_token: "token-from-x" })!;
        expect(res.status).toBe(200);
        expect(JSON.parse(res.body)).toEqual({ response_token: `sha256=${hmac("app-secret-1", "token-from-x").digest("base64")}` });
        expect(xProvider.handshake!(mat(), {})!.status).toBe(400);
        expect(xProvider.handshake!(mat(), { crc_token: "x".repeat(600) })!.status).toBe(400);
        expect(xProvider.handshake!(mat(), { crc_token: "x".repeat(128) })!.status).toBe(200);
        expect(xProvider.handshake!(mat(), { crc_token: "x".repeat(129) })!.status).toBe(400);
        expect(xProvider.handshake!(mat({ secrets: [] }), { crc_token: "t" })!.status).toBe(403);
    });
    it("crc_token is not a signing oracle: nothing that could be a delivery body, or any odd shape, is signed", () => {
        for (const evil of ['{"for_user_id":"1"}', '{"a":1}', "[1]", "123", "null", "true", "a b", "a.b", "a=b", "tok\n", "", "x+y/z=", "caf\u00e9", ["a"]]) {
            const res = xProvider.handshake!(mat(), { crc_token: evil })!;
            expect([evil, res.status]).toEqual([evil, 400]);
            expect(res.body).not.toContain("response_token");
        }
    });
    it("a signature over a bare token (all the CRC can ever sign) is not a delivery", () => {
        const token = "abc123";
        const response = JSON.parse(xProvider.handshake!(mat(), { crc_token: token })!.body).response_token;
        expect(xProvider.verify(mat(), { rawBody: Buffer.from(token), headers: { "x-twitter-webhooks-signature": response } })).toEqual({ ok: false, reason: "not_a_json_object" });
        // a real delivery, an object, still verifies
        const obj = Buffer.from('{"for_user_id":"1"}');
        expect(xProvider.verify(mat(), { rawBody: obj, headers: { "x-twitter-webhooks-signature": sig("app-secret-1", obj) } })).toEqual({ ok: true });
    });
    it("twitter is an alias", () => expect(getProvider("twitter")).toBe(xProvider));
});

describe("generic hmac with a replay window", () => {
    const NOW = 1_800_000_000_000;
    const sign = (ts: string, b: Buffer, secret = "app-secret-1", enc: "hex" | "base64" = "hex") => hmac(secret, Buffer.concat([Buffer.from(`${ts}.`), b])).digest(enc);
    const ts = String(NOW / 1000);
    const v = (headers: any, m = mat(), rawBody = body) => genericProvider.verify(m, { rawBody, headers, nowMs: NOW });
    it("accepts a fresh timestamp signed together with the body", () => {
        expect(v({ "x-webhook-timestamp": ts, "x-webhook-signature": sign(ts, body) }).ok).toBe(true);
        expect(v({ "x-webhook-timestamp": ts, "x-webhook-signature": `sha256=${sign(ts, body)}` }).ok).toBe(true);
        expect(v({ "x-webhook-timestamp": ts, "x-webhook-signature": `v1=${sign(ts, body, "old-secret-1")} v1=${sign(ts, body)}` }).ok).toBe(true);
    });
    it("the timestamp is part of the MAC: changing it fails, so a replay cannot be re-dated", () => {
        const sig = sign(ts, body);
        const newer = String(NOW / 1000 + 5);
        expect(v({ "x-webhook-timestamp": newer, "x-webhook-signature": sig })).toEqual({ ok: false, reason: "bad_signature" });
    });
    it("rejects a stale or future timestamp (both sides of the window), a bad one, a missing one", () => {
        const old = String(NOW / 1000 - 301);
        const future = String(NOW / 1000 + 301);
        expect(v({ "x-webhook-timestamp": old, "x-webhook-signature": sign(old, body) })).toEqual({ ok: false, reason: "timestamp_outside_tolerance" });
        expect(v({ "x-webhook-timestamp": future, "x-webhook-signature": sign(future, body) })).toEqual({ ok: false, reason: "timestamp_outside_tolerance" });
        expect(v({ "x-webhook-timestamp": "abc", "x-webhook-signature": "aa" })).toEqual({ ok: false, reason: "malformed_timestamp" });
        expect(v({ "x-webhook-signature": "aa" })).toEqual({ ok: false, reason: "missing_timestamp" });
        expect(v({ "x-webhook-timestamp": ts })).toEqual({ ok: false, reason: "missing_signature" });
        const edge = String(NOW / 1000 - 300);
        expect(v({ "x-webhook-timestamp": edge, "x-webhook-signature": sign(edge, body) }).ok).toBe(true);
    });
    it("honours configured header names, base64, millisecond timestamps and tolerance", () => {
        const m = mat({ config: { signature_header: "X-Sig", timestamp_header: "X-Ts", encoding: "base64", tolerance_seconds: 10 } });
        const ms = String(NOW - 5000);
        expect(v({ "x-ts": ms, "x-sig": sign(ms, body, "app-secret-1", "base64") }, m).ok).toBe(true);
        const late = String(NOW - 11_000);
        expect(v({ "x-ts": late, "x-sig": sign(late, body, "app-secret-1", "base64") }, m).ok).toBe(false);
        // a hostile header name in config falls back to the default instead of being used
        expect(v({ "x-webhook-timestamp": ts, "x-webhook-signature": sign(ts, body) }, mat({ config: { signature_header: "a b;c" } })).ok).toBe(true);
    });
    it("dedupe seed covers timestamp + body; event id comes from the signed body only", () => {
        const input = { rawBody: Buffer.from('{"id":"obj_1","event_id":"evt_1"}'), headers: { "x-webhook-timestamp": ts, "x-webhook-id": "evil" }, nowMs: NOW };
        // no guessing: `id` is often the object, so without config the key is the hash of timestamp + body
        expect(dedupeKeyFor(genericProvider, mat(), input)).toMatch(/^h:/);
        expect(dedupeKeyFor(genericProvider, mat({ config: { event_id_field: "event_id" } }), input)).toBe("id:evt_1");
        expect(dedupeKeyFor(genericProvider, mat({ config: { event_id_field: "missing" } }), input)).toMatch(/^h:/);
        expect(dedupeKeyFor(genericProvider, mat({ config: { event_id_field: "a b" } }), input)).toMatch(/^h:/);
        const noId = { rawBody: Buffer.from('{"a":1}'), headers: { "x-webhook-timestamp": ts } };
        const k1 = dedupeKeyFor(genericProvider, mat(), noId);
        expect(k1).toMatch(/^h:[0-9a-f]{64}$/);
        expect(dedupeKeyFor(genericProvider, mat(), { ...noId, headers: { "x-webhook-timestamp": String(NOW / 1000 + 1) } })).not.toBe(k1);
        expect(dedupeKeyFor(genericProvider, mat(), { rawBody: Buffer.from("not json"), headers: { "x-webhook-timestamp": ts } })).toMatch(/^h:/);
        expect(dedupeKeyFor(genericProvider, mat({ config: { event_id_field: "id" } }), { rawBody: Buffer.from('{"id":"has space"}'), headers: { "x-webhook-timestamp": ts } })).toMatch(/^h:/);
    });
});

describe("dedupe keys of Meta and X are a hash of the raw body", () => {
    it("same bytes, same key; one byte more, a different one", () => {
        const a = dedupeKeyFor(metaProvider, mat(), { rawBody: body, headers: {} });
        expect(a).toBe(dedupeKeyFor(metaProvider, mat(), { rawBody: Buffer.from(body), headers: {} }));
        expect(a).not.toBe(dedupeKeyFor(xProvider, mat(), { rawBody: Buffer.concat([body, Buffer.from(" ")]), headers: {} }));
    });
});

describe("registry", () => {
    it("lists the real providers and keeps the fake out unless a test registers it", () => {
        expect(listProviders()).toEqual(expect.arrayContaining(["meta", "x", "generic"]));
        expect(getProvider("fake")).toBeNull();
        registerFakeProviderForTests();
        expect(getProvider("fake")).toBe(fakeProvider);
    });
    it("refuses odd names", () => {
        expect(getProvider("../etc")).toBeNull();
        expect(getProvider("META")).toBeNull();
    });
    it("the fake provider cannot be registered in production", () => {
        const prev = process.env.NODE_ENV;
        process.env.NODE_ENV = "production";
        try {
            expect(() => registerFakeProviderForTests()).toThrow(/tests only/);
        } finally {
            process.env.NODE_ENV = prev;
        }
    });
});

describe("audit headers, back-off, flags", () => {
    it("keeps a fixed list plus the signature headers and never credentials", () => {
        const out = auditHeaders({ authorization: "Bearer s", cookie: "a=b", "user-agent": "facebookexternalua", "x-hub-signature-256": "sha256=aa", "x-other": "1" }, ["X-Hub-Signature-256"]);
        expect(out).toEqual({ "user-agent": "facebookexternalua", "x-hub-signature-256": "sha256=aa" });
        expect(auditHeaders({ "user-agent": "u".repeat(2000) }, [])["user-agent"]).toHaveLength(512);
    });
    it("back-off doubles from 30 s, caps at an hour, jitters within 20%", () => {
        const mid = () => 0.5;
        expect([1, 2, 3, 4].map((n) => backoffSeconds(n, mid))).toEqual([30, 60, 120, 240]);
        expect(backoffSeconds(20, mid)).toBe(3600);
        expect(backoffSeconds(1, () => 0)).toBe(24);
        expect(backoffSeconds(1, () => 0.999999)).toBe(36);
    });
    it("every flag is off by default and limits are clamped", () => {
        expect(intakeEnabled({})).toBe(false);
        expect(drainEnabled({})).toBe(false);
        expect(intakeEnabled({ WEBHOOK_INTAKE_ENABLED: "true" })).toBe(true);
        expect(drainEnabled({ WEBHOOK_INTAKE_DRAIN: "false" })).toBe(false);
        expect(maxBodyBytes({})).toBe(1024 * 1024);
        expect(maxBodyBytes({ WEBHOOK_INTAKE_MAX_BODY_BYTES: "5" })).toBe(1024);
        expect(maxBodyBytes({ WEBHOOK_INTAKE_MAX_BODY_BYTES: "99999999999" })).toBe(8 * 1024 * 1024);
        expect(maxAttempts({ WEBHOOK_INTAKE_MAX_ATTEMPTS: "junk" })).toBe(8);
        // intake settings carry the WEBHOOK_INTAKE_ prefix: the outbound webhooks (lib/webhook-signing.ts) read WEBHOOK_MAX_ATTEMPTS, and the two must not share it
        expect(maxAttempts({ WEBHOOK_MAX_ATTEMPTS: "3" })).toBe(8);
        expect(maxAttempts({ WEBHOOK_INTAKE_MAX_ATTEMPTS: "3" })).toBe(3);
        expect(maxAttempts({ WEBHOOK_INTAKE_MAX_ATTEMPTS: "999" })).toBe(50);
        expect(retentionDays({ WEBHOOK_RETENTION_DAYS: "3" })).toBe(14);
        expect(retentionDays({ WEBHOOK_INTAKE_RETENTION_DAYS: "3" })).toBe(3);
        expect(leaseSeconds({ WEBHOOK_PROCESSING_LEASE_SECONDS: "60" })).toBe(300);
        expect(leaseSeconds({ WEBHOOK_INTAKE_LEASE_SECONDS: "60" })).toBe(60);
        expect(drainIntervalMs({ WEBHOOK_DRAIN_INTERVAL_MS: "1000" })).toBe(5000);
        expect(drainIntervalMs({ WEBHOOK_INTAKE_DRAIN_INTERVAL_MS: "1000" })).toBe(1000);
        expect(drainBatch({ WEBHOOK_DRAIN_BATCH: "5" })).toBe(25);
        expect(drainBatch({ WEBHOOK_INTAKE_DRAIN_BATCH: "5" })).toBe(5);
    });
});
