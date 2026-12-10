/** The APNs and FCM senders with a mocked HTTP/2 transport, session and fetch: JWT shape, exact headers, status handling, revoke rules. */
import { generateKeyPairSync, createVerify, verify as cryptoVerify } from "node:crypto";
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { meetingState, planState, type LiveEvent } from "../lib/live-activities.js";
import { createHttp2Transport, createProviderToken, readApnsConfig, resetApnsTokenCache, sendApnsLiveActivity, APNS_HOST } from "../services/live/apns.service.js";
import { createServiceAccountAssertion, readFcmConfig, resetFcmTokenCache, sendFcmLiveUpdate } from "../services/live/fcm.service.js";

const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const EC_PEM = ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const RSA_PEM = rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const NOW = Date.parse("2026-11-02T10:00:00Z");
const env = (extra: Record<string, string> = {}) => ({ APNS_KEY_ID: "KEY123", APNS_TEAM_ID: "TEAM456", APNS_PRIVATE_KEY: EC_PEM.replace(/\n/g, "\\n"), ...extra }) as any;
const dec = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString());

const event = (over: Partial<LiveEvent> = {}): LiveEvent => ({
    userId: "u1", kind: "meeting", entityId: "b1", op: "update", title: "Priya Shah",
    state: meetingState({ phase: "live", startsAtMs: NOW - 1000, endsAtMs: NOW + 1_800_000, name: "Priya Shah", nowMs: NOW }), at: NOW, ...over,
});

beforeEach(() => {
    resetApnsTokenCache();
    resetFcmTokenCache();
});

describe("APNs config and JWT", () => {
    it("reads the .p8 with literal \\n, defaults the bundle id and picks the host by APNS_ENV", () => {
        const c = readApnsConfig(env())!;
        expect(c.privateKey).toContain("\n");
        expect(c.bundleId).toBe("com.plutomis.app");
        expect(c.host).toBe(APNS_HOST.production);
        expect(readApnsConfig(env({ APNS_ENV: "sandbox", APNS_BUNDLE_ID: "x.y" }))).toMatchObject({ host: APNS_HOST.sandbox, bundleId: "x.y" });
        expect(readApnsConfig({} as any)).toBeNull();
    });
    it("signs ES256 with header { alg, kid } and claims { iss, iat }; the signature is the raw 64 byte r||s form and verifies", () => {
        const jwt = createProviderToken(readApnsConfig(env())!, Math.floor(NOW / 1000));
        const [h, c, sig] = jwt.split(".");
        expect(dec(h!)).toEqual({ alg: "ES256", kid: "KEY123" });
        expect(dec(c!)).toEqual({ iss: "TEAM456", iat: Math.floor(NOW / 1000) });
        const raw = Buffer.from(sig!, "base64url");
        expect(raw.length).toBe(64);
        expect(cryptoVerify("sha256", Buffer.from(`${h}.${c}`), { key: ec.publicKey, dsaEncoding: "ieee-p1363" }, raw)).toBe(true);
    });
});

describe("sendApnsLiveActivity", () => {
    it("sends the exact request: host, path, headers, JSON body, bearer token cached between sends", async () => {
        const transport = vi.fn(async () => ({ status: 200, body: "" }));
        const e = event();
        expect(await sendApnsLiveActivity("abcd1234", e, { transport, env: env(), now: NOW })).toEqual({ status: "sent", httpStatus: 200 });
        await sendApnsLiveActivity("abcd1234", e, { transport, env: env(), now: NOW + 10 * 60_000 });
        const [first, second] = transport.mock.calls.map((c: any) => c[0]);
        expect(first.host).toBe("https://api.push.apple.com");
        expect(first.path).toBe("/3/device/abcd1234");
        expect(first.headers).toMatchObject({ "apns-push-type": "liveactivity", "apns-topic": "com.plutomis.app.push-type.liveactivity", "apns-priority": "10", "apns-expiration": "0", "content-type": "application/json" });
        expect(first.headers.authorization).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
        expect(JSON.parse(first.body).aps).toMatchObject({ event: "update", timestamp: Math.floor(NOW / 1000) });
        expect(second.headers.authorization).toBe(first.headers.authorization); // cached
        await sendApnsLiveActivity("abcd1234", e, { transport, env: env(), now: NOW + 41 * 60_000 });
        expect((transport.mock.calls[2] as any)[0].headers.authorization).not.toBe(first.headers.authorization); // refreshed after 40 minutes
    });
    it("sandbox goes to the sandbox host", async () => {
        const transport = vi.fn(async () => ({ status: 200, body: "" }));
        await sendApnsLiveActivity("t", event(), { transport, env: env({ APNS_ENV: "sandbox" }), now: NOW });
        expect((transport.mock.calls[0] as any)[0].host).toBe("https://api.sandbox.push.apple.com");
    });
    it("410 and 400 BadDeviceToken mean revoke; 429 drops the tick; 403 is logged and does not revoke; others are errors", async () => {
        const answer = (status: number, reason = "") => sendApnsLiveActivity("t", event(), { transport: async () => ({ status, body: reason ? JSON.stringify({ reason }) : "" }), env: env(), now: NOW, log: { error: vi.fn(), warn: vi.fn() } });
        expect((await answer(410, "Unregistered")).status).toBe("revoke");
        expect((await answer(400, "BadDeviceToken")).status).toBe("revoke");
        expect((await answer(400, "BadPayload")).status).toBe("error");
        expect((await answer(429, "TooManyRequests")).status).toBe("dropped");
        const log = { error: vi.fn(), warn: vi.fn() };
        const r = await sendApnsLiveActivity("t", event(), { transport: async () => ({ status: 403, body: JSON.stringify({ reason: "InvalidProviderToken" }) }), env: env(), now: NOW, log });
        expect(r).toMatchObject({ status: "error", httpStatus: 403 });
        expect(log.error).toHaveBeenCalled();
        // the logs carry codes only: no content state, no title
        expect(JSON.stringify(log.error.mock.calls)).not.toContain("Priya");
    });
    it("does nothing without credentials, and reports a payload that cannot fit", async () => {
        const transport = vi.fn();
        expect((await sendApnsLiveActivity("t", event(), { transport, env: {} as any })).status).toBe("unconfigured");
        expect((await sendApnsLiveActivity("t", { ...event({ op: "start" }), title: "t".repeat(6000) }, { transport, env: env() })).status).toBe("too_large");
        expect(transport).not.toHaveBeenCalled();
    });
    it("a network error is an error result, never a throw", async () => {
        const r = await sendApnsLiveActivity("t", event(), { transport: async () => { throw new Error("socket hang up"); }, env: env(), now: NOW });
        expect(r).toEqual({ status: "error", reason: "network" });
    });
});

describe("the HTTP/2 transport", () => {
    function fakeConnect() {
        const sessions: any[] = [];
        const connect = vi.fn((host: string) => {
            const s: any = new EventEmitter();
            s.host = host;
            s.closed = false;
            s.requests = [] as any[];
            s.request = (headers: any) => {
                const req: any = new EventEmitter();
                req.setEncoding = () => {};
                req.end = (body: string) => {
                    s.requests.push({ headers, body });
                    setImmediate(() => {
                        req.emit("response", { ":status": 200 });
                        req.emit("data", '{"ok":1}');
                        req.emit("end");
                    });
                };
                return req;
            };
            sessions.push(s);
            return s;
        });
        return { connect: connect as any, sessions };
    }
    it("sends POST with the :path, headers and body on one session per host, reused for the next push", async () => {
        const { connect, sessions } = fakeConnect();
        const t = createHttp2Transport(connect);
        const r = await t({ host: "https://api.push.apple.com", path: "/3/device/x", headers: { "apns-push-type": "liveactivity" }, body: '{"aps":{}}' });
        await t({ host: "https://api.push.apple.com", path: "/3/device/y", headers: {}, body: "{}" });
        expect(r).toEqual({ status: 200, body: '{"ok":1}' });
        expect(connect).toHaveBeenCalledTimes(1);
        expect(sessions[0].requests[0]).toEqual({ headers: { ":method": "POST", ":path": "/3/device/x", "apns-push-type": "liveactivity" }, body: '{"aps":{}}' });
        sessions[0].emit("close");
        await t({ host: "https://api.push.apple.com", path: "/3/device/z", headers: {}, body: "{}" });
        expect(connect).toHaveBeenCalledTimes(2); // a closed session is replaced
    });
});

describe("FCM", () => {
    const sa = (extra: Record<string, string> = {}) => ({ FCM_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: "gp-proj", client_email: "sender@gp-proj.iam.gserviceaccount.com", private_key: RSA_PEM, token_uri: "https://oauth2.googleapis.com/token" }), ...extra }) as any;
    const ok = (json: any) => ({ ok: true, status: 200, json: async () => json });
    const plan = () => event({ kind: "plan", entityId: "p_91", title: "Outreach for Acme", state: planState({ status: "running", done: 3, total: 5, stepTitle: "Review the sequence" }) });

    it("config: project id from the key unless FCM_PROJECT_ID is set; missing or broken JSON is unconfigured", () => {
        expect(readFcmConfig(sa())!.projectId).toBe("gp-proj");
        expect(readFcmConfig(sa({ FCM_PROJECT_ID: "other" }))!.projectId).toBe("other");
        expect(readFcmConfig({ FCM_SERVICE_ACCOUNT_JSON: "{nope" } as any)).toBeNull();
        expect(readFcmConfig({} as any)).toBeNull();
    });
    it("the OAuth assertion is RS256 with iss, scope, aud, iat, exp", () => {
        const jwt = createServiceAccountAssertion(readFcmConfig(sa())!, 1000);
        const [h, c, sig] = jwt.split(".");
        expect(dec(h!)).toEqual({ alg: "RS256", typ: "JWT" });
        expect(dec(c!)).toEqual({ iss: "sender@gp-proj.iam.gserviceaccount.com", scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: 1000, exp: 4600 });
        const v = createVerify("RSA-SHA256");
        v.update(`${h}.${c}`);
        expect(v.verify(rsa.publicKey, Buffer.from(sig!, "base64url"))).toBe(true);
    });
    it("gets an access token once (cached), then posts the data message to the v1 endpoint with the bearer token", async () => {
        const fetchFn = vi.fn(async (url: string) => (url.includes("oauth2") ? ok({ access_token: "ya29.tok", expires_in: 3600 }) : ok({ name: "projects/gp-proj/messages/1" })));
        expect(await sendFcmLiveUpdate("fcm-token", plan(), { fetchFn: fetchFn as any, env: sa(), now: NOW })).toMatchObject({ status: "sent" });
        await sendFcmLiveUpdate("fcm-token", plan(), { fetchFn: fetchFn as any, env: sa(), now: NOW + 1000 });
        const calls = fetchFn.mock.calls as any[];
        expect(calls.filter((c) => c[0].includes("oauth2"))).toHaveLength(1);
        const send = calls.find((c) => c[0].includes("fcm.googleapis.com"))!;
        expect(send[0]).toBe("https://fcm.googleapis.com/v1/projects/gp-proj/messages:send");
        expect(send[1].headers.Authorization).toBe("Bearer ya29.tok");
        const body = JSON.parse(send[1].body);
        expect(body.message).toMatchObject({ token: "fcm-token", android: { priority: "HIGH", ttl: "300s" }, data: { gp_live: "1", op: "update", kind: "plan", entity_id: "p_91" } });
        expect(body.message.notification).toBeUndefined();
        const tokenCall = calls.find((c) => c[0].includes("oauth2"))!;
        expect(tokenCall[1].body).toContain("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer");
    });
    it("UNREGISTERED and INVALID_ARGUMENT revoke; other failures are errors; no key is unconfigured", async () => {
        const reply = (status: number, error: any) => async (url: string) => (url.includes("oauth2") ? ok({ access_token: "t", expires_in: 3600 }) : { ok: false, status, json: async () => ({ error }) });
        const run = (status: number, error: any) => sendFcmLiveUpdate("t", plan(), { fetchFn: reply(status, error) as any, env: sa(), now: NOW, log: { warn: vi.fn() } });
        expect((await run(404, { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] })).status).toBe("revoke");
        expect((await run(400, { status: "INVALID_ARGUMENT" })).status).toBe("revoke");
        expect((await run(503, { status: "UNAVAILABLE" })).status).toBe("error");
        expect((await sendFcmLiveUpdate("t", plan(), { env: {} as any })).status).toBe("unconfigured");
    });
    it("a failed OAuth exchange is an error and nothing is sent", async () => {
        const fetchFn = vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: "invalid_grant" }) }));
        expect((await sendFcmLiveUpdate("t", plan(), { fetchFn: fetchFn as any, env: sa(), now: NOW, log: { error: vi.fn() } })).status).toBe("error");
        expect(fetchFn).toHaveBeenCalledTimes(1);
    });
});
