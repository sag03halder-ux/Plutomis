/**
 * Tests for server-side location capture (user_profiles.country):
 *   - lib/geo.ts: isIndiaCountry, isPrivateIp, getClientIp, lookupCountryCode
 *   - POST /api/v1/me/location: country comes from the request IP, never from
 *     the client; write-once; unverifiable IPs store nothing
 */
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import {
    countryNameFromCode,
    getClientIp,
    isIndiaCountry,
    isPrivateIp,
    lookupCountryCode,
    normalizeLocationInput,
} from "../lib/geo.js";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(),
    query: vi.fn(),
    execute: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({
    queryOne: mocks.queryOne,
    query: mocks.query,
    execute: mocks.execute,
    getPool: vi.fn(() => ({})),
}));

vi.mock("../lib/tenant-context.js", () => ({
    TenantContext: { resolve: vi.fn(async () => ({ orgId: null, orgRole: null })) },
}));

const USER_ID = "user-1";
const PROFILE = { id: "profile-1", auth_user_id: USER_ID, email: "a@b.co", full_name: "A B", country: null };

// Stable public addresses (MaxMind GeoLite2 country data)
const INDIA_IP = "49.36.0.1";
const US_IP = "8.8.8.8";

describe("isIndiaCountry", () => {
    it.each(["India", "india", " IN ", "in", "IND", "Republic of India"])("accepts %j", (v) => {
        expect(isIndiaCountry(v)).toBe(true);
    });
    it.each(["United States", "Indonesia", "UK", "", null, undefined, 91])("rejects %j", (v) => {
        expect(isIndiaCountry(v)).toBe(false);
    });
});

describe("normalizeLocationInput", () => {
    it("keeps the client country separate and trims fields", () => {
        const out = normalizeLocationInput({ country: " India ", region: 5, city: "x".repeat(300) });
        expect(out.clientCountry).toBe("India");
        expect(out.region).toBeNull();
        expect(out.city).toHaveLength(100);
    });
    it("tolerates an empty body", () => {
        expect(normalizeLocationInput(undefined).clientCountry).toBeNull();
    });
});

describe("isPrivateIp", () => {
    it.each(["127.0.0.1", "10.1.2.3", "172.18.0.1", "192.168.1.5", "100.64.0.1", "169.254.1.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "garbage"])(
        "%s is private",
        (ip) => expect(isPrivateIp(ip)).toBe(true),
    );
    it.each([INDIA_IP, US_IP, "172.32.0.1", "2405:201::1", "::ffff:8.8.8.8"])("%s is public", (ip) =>
        expect(isPrivateIp(ip)).toBe(false),
    );
});

describe("getClientIp", () => {
    const req = (peer, xff) => ({ raw: { socket: { remoteAddress: peer } }, ip: peer, headers: xff ? { "x-forwarded-for": xff } : {} });

    it("uses X-Forwarded-For when the peer is one of our proxies", () => {
        expect(getClientIp(req("172.18.0.2", INDIA_IP))).toBe(INDIA_IP);
    });
    it("skips our own proxy hops walking from the right", () => {
        expect(getClientIp(req("172.18.0.2", `${INDIA_IP}, 172.18.0.5`))).toBe(INDIA_IP);
    });
    it("ignores a spoofed left-most entry (takes the right-most public one)", () => {
        expect(getClientIp(req("127.0.0.1", `${INDIA_IP}, ${US_IP}`))).toBe(US_IP);
    });
    it("ignores X-Forwarded-For from a public peer (direct hit on the port)", () => {
        expect(getClientIp(req(US_IP, INDIA_IP))).toBe(US_IP);
    });
    it("returns null with a private peer and no public forwarded address (local dev)", () => {
        expect(getClientIp(req("127.0.0.1"))).toBeNull();
    });
});

describe("lookupCountryCode", () => {
    it("resolves public IPv4 and IPv6", () => {
        expect(lookupCountryCode(INDIA_IP)).toBe("IN");
        expect(lookupCountryCode("2405:201::1")).toBe("IN");
        expect(lookupCountryCode(US_IP)).toBe("US");
    });
    it("returns null for private / missing input", () => {
        expect(lookupCountryCode("10.0.0.1")).toBeNull();
        expect(lookupCountryCode(null)).toBeNull();
    });
    it("maps a code to the v1 display name", () => {
        expect(countryNameFromCode("IN")).toBe("India");
        expect(isIndiaCountry(countryNameFromCode("IN"))).toBe(true);
    });
});

describe("POST /api/v1/me/location", () => {
    let app;

    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (request) => {
            request.auth = { userId: USER_ID };
        });
        await app.register((await import("../routes/me/index.js")).default);
        await app.ready();
    });

    afterAll(async () => {
        if (app) await app.close();
    });

    beforeEach(() => {
        mocks.queryOne.mockReset();
        mocks.execute.mockReset();
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
        // ensureUserRows: users row, then user_profiles row
        mocks.queryOne.mockImplementation(async (sql) =>
            sql.includes("FROM users") ? { id: USER_ID, email: "a@b.co" } : PROFILE,
        );
        mocks.query.mockResolvedValue([]);
    });

    afterEach(() => {
        delete process.env.GEO_ALLOW_CLIENT_COUNTRY_FALLBACK;
    });

    const post = (payload, { peer = "172.18.0.2", xff, headers = {} }: { peer?: string; xff?: string; headers?: Record<string, string> } = {}) =>
        app.inject({
            method: "POST",
            url: "/api/v1/me/location",
            payload,
            remoteAddress: peer,
            headers: { ...(xff ? { "x-forwarded-for": xff } : {}), ...headers },
        });
    // ensureUserRows may also run its own workspace INSERT; find our UPDATE.
    const locationUpdate = () => mocks.execute.mock.calls.find(([q]) => q.includes("UPDATE user_profiles"));

    it("stores the server-resolved country and IP", async () => {
        const res = await post({ region: "Maharashtra", city: "Pune", timezone: "Asia/Kolkata" }, { xff: INDIA_IP });
        expect(res.json()).toMatchObject({ success: true, stored: true, verified: true, country: "India" });
        const [sql, params] = locationUpdate();
        expect(sql).toContain("signup_location_detected_at IS NULL");
        expect(params[0]).toBe("India");
        expect(params[5]).toBe(INDIA_IP);
        expect(params[6]).toBe(PROFILE.id);
    });

    it("replies with the server's country and provider hint under `data` (what the browser helper unwraps)", async () => {
        const india = (await post({}, { xff: INDIA_IP })).json();
        expect(india.data).toMatchObject({ stored: true, verified: true, country: "India", payment_provider_hint: "razorpay" });
        const us = (await post({}, { xff: US_IP })).json();
        expect(us.data).toMatchObject({ country: "United States", payment_provider_hint: "stripe" });
        expect(us.payment_provider_hint).toBe("stripe"); // flat fields stay for existing callers
    });

    it("ignores a country the client claims when the IP says otherwise", async () => {
        const res = await post({ country: "India" }, { xff: US_IP });
        expect(res.json()).toMatchObject({ stored: true, country: "United States" });
        expect(locationUpdate()[1][0]).toBe("United States");
    });

    it("stores nothing when the IP can't be resolved, even if the client claims India", async () => {
        const res = await post({ country: "India" }); // private peer, no X-Forwarded-For
        expect(res.json()).toMatchObject({ success: true, stored: false, verified: false, country: null });
        expect(locationUpdate()).toBeUndefined();
    });

    it("lets the client country through only with the dev fallback flag", async () => {
        process.env.GEO_ALLOW_CLIENT_COUNTRY_FALLBACK = "true";
        const res = await post({ country: "India" });
        expect(res.json()).toMatchObject({ stored: true, verified: false, country: "India" });
    });

    it("does not overwrite an existing location", async () => {
        mocks.execute.mockResolvedValue({ affectedRows: 0 });
        mocks.queryOne.mockImplementation(async (sql) =>
            sql.includes("FROM users") ? { id: USER_ID } : { ...PROFILE, country: "United Kingdom" },
        );
        const res = await post({}, { xff: INDIA_IP });
        expect(res.json()).toMatchObject({ stored: false, country: "United Kingdom" });
    });

    // Behind Cloudflare and the shared Caddy the forwarded address is a Cloudflare edge; the visitor is in CF-Connecting-IP.
    const CF_EDGE = "162.158.22.223";

    it("behind Cloudflare: stores India for an Indian visitor and their address, not the edge", async () => {
        const res = await post({}, { xff: CF_EDGE, headers: { "cf-connecting-ip": INDIA_IP } });
        expect(res.json()).toMatchObject({ success: true, stored: true, verified: true, country: "India", payment_provider_hint: "razorpay" });
        const [, params] = locationUpdate();
        expect(params[0]).toBe("India");
        expect(params[5]).toBe(INDIA_IP);
    });

    it("behind Cloudflare with an IPv6 Indian visitor: India", async () => {
        const res = await post({}, { xff: CF_EDGE, headers: { "cf-connecting-ip": "2405:201::1" } });
        expect(res.json()).toMatchObject({ stored: true, country: "India" });
    });

    it("behind Cloudflare without CF-Connecting-IP: stores nothing (never the edge's country), retries next login", async () => {
        const res = await post({ country: "India" }, { xff: CF_EDGE });
        expect(res.json()).toMatchObject({ success: true, stored: false, verified: false, country: null });
        expect(locationUpdate()).toBeUndefined();
    });

    it("a forged CF-Connecting-IP on a request that did not come through Cloudflare is ignored", async () => {
        const res = await post({}, { xff: US_IP, headers: { "cf-connecting-ip": INDIA_IP } });
        expect(res.json()).toMatchObject({ stored: true, country: "United States", payment_provider_hint: "stripe" });
        expect(locationUpdate()[1][5]).toBe(US_IP);
    });
});
