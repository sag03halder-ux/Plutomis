/**
 * The API sits behind Cloudflare and then a shared Caddy that replaces X-Forwarded-For with the Cloudflare edge address.
 * These tests pin how the real visitor address is recovered (CF-Connecting-IP, believed only when the last hop is a
 * Cloudflare edge), that a Cloudflare edge is never turned into a country, and that rate-limit keys follow the visitor.
 * Only documentation ranges and the Cloudflare edge addresses seen in logs are used.
 */
import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import {
    CLOUDFLARE_IPV4_RANGES,
    CLOUDFLARE_IPV6_RANGES,
    isCloudflareIp,
    parseCidr,
} from "../lib/cloudflare-ips.js";
import {
    countryNameFromCode,
    getClientIp,
    lookupCountryCode,
    requestIp,
    setTrustedClientIpHeader,
    TRUSTED_CLIENT_IP_HEADER,
} from "../lib/geo.js";

const CF_EDGE_A = "162.158.22.223"; // seen in Caddy's log
const CF_EDGE_B = "172.68.234.80";
const CF_EDGE_C = "172.70.108.97";
const CF_EDGE_V6 = "2606:4700:4700::1111";
const INDIA_IP = "49.36.0.1"; // maps to India in geoip-country
const INDIA_IPV6 = "2405:201::1";
const US_IP = "8.8.8.8";
const PROXY = "172.18.0.1"; // the docker gateway Caddy arrives from

const req = (peer: string, headers: Record<string, string> = {}) => ({
    raw: { socket: { remoteAddress: peer } },
    ip: peer,
    headers,
});

describe("cloudflare-ips", () => {
    it("parses every published range", () => {
        expect(CLOUDFLARE_IPV4_RANGES.length).toBeGreaterThanOrEqual(15);
        expect(CLOUDFLARE_IPV6_RANGES.length).toBeGreaterThanOrEqual(7);
        for (const cidr of [...CLOUDFLARE_IPV4_RANGES, ...CLOUDFLARE_IPV6_RANGES]) expect(() => parseCidr(cidr)).not.toThrow();
    });
    it("rejects malformed ranges", () => {
        expect(() => parseCidr("1.2.3.4/33")).toThrow();
        expect(() => parseCidr("nonsense/8")).toThrow();
        expect(() => parseCidr("1.2.3.4")).toThrow();
    });
    it.each([CF_EDGE_A, CF_EDGE_B, CF_EDGE_C, CF_EDGE_V6, `::ffff:${CF_EDGE_A}`, "2a06:98c0:3fff::1", "104.16.0.1", "104.27.255.255"])(
        "%s is a Cloudflare address",
        (ip) => expect(isCloudflareIp(ip)).toBe(true),
    );
    it.each([INDIA_IP, INDIA_IPV6, US_IP, "104.28.0.1", "162.160.0.1", "172.63.255.255", "2606:4701::1", "10.0.0.1", "garbage", "", null, undefined, 5])(
        "%s is not a Cloudflare address",
        (ip) => expect(isCloudflareIp(ip as any)).toBe(false),
    );
});

describe("getClientIp behind Cloudflare", () => {
    it("peer private, last hop is a Cloudflare edge: uses CF-Connecting-IP (IPv4)", () => {
        expect(getClientIp(req(PROXY, { "x-forwarded-for": CF_EDGE_A, "cf-connecting-ip": INDIA_IP }))).toBe(INDIA_IP);
    });
    it("uses CF-Connecting-IP for an IPv6 visitor", () => {
        expect(getClientIp(req(PROXY, { "x-forwarded-for": CF_EDGE_B, "cf-connecting-ip": INDIA_IPV6 }))).toBe(INDIA_IPV6);
    });
    it("works with an IPv6 Cloudflare edge and with our own extra proxy hops", () => {
        expect(getClientIp(req(PROXY, { "x-forwarded-for": `${CF_EDGE_V6}, 172.18.0.5`, "cf-connecting-ip": INDIA_IP }))).toBe(INDIA_IP);
    });
    it("unmaps an IPv4-mapped IPv6 CF-Connecting-IP", () => {
        expect(getClientIp(req(PROXY, { "x-forwarded-for": CF_EDGE_C, "cf-connecting-ip": `::ffff:${INDIA_IP}` }))).toBe(INDIA_IP);
    });
    it("also holds when Caddy keeps the visitor's own X-Forwarded-For entries to the left", () => {
        expect(getClientIp(req(PROXY, { "x-forwarded-for": `${US_IP}, ${CF_EDGE_A}`, "cf-connecting-ip": INDIA_IP }))).toBe(INDIA_IP);
    });

    it("ignores a forged CF-Connecting-IP when the last hop is not a Cloudflare address", () => {
        expect(getClientIp(req(PROXY, { "x-forwarded-for": US_IP, "cf-connecting-ip": INDIA_IP }))).toBe(US_IP);
    });
    it("ignores a forged CF-Connecting-IP that sits in a Cloudflare-looking X-Forwarded-For entry to the left of a real one", () => {
        expect(getClientIp(req(PROXY, { "x-forwarded-for": `${CF_EDGE_A}, ${US_IP}`, "cf-connecting-ip": INDIA_IP }))).toBe(US_IP);
    });
    it("ignores CF-Connecting-IP from a direct public peer that is not Cloudflare", () => {
        expect(getClientIp(req(US_IP, { "cf-connecting-ip": INDIA_IP, "x-forwarded-for": INDIA_IP }))).toBe(US_IP);
    });
    it("ignores CF-Connecting-IP when the peer is private and no public address was forwarded", () => {
        expect(getClientIp(req("127.0.0.1", { "cf-connecting-ip": INDIA_IP }))).toBeNull();
    });

    it("answers null (never the edge address) when CF-Connecting-IP is missing", () => {
        expect(getClientIp(req(PROXY, { "x-forwarded-for": CF_EDGE_A }))).toBeNull();
    });
    it.each(["not-an-ip", "", `${INDIA_IP}, ${US_IP}`, "10.0.0.5", CF_EDGE_B, "49.36.0.1:443"])(
        "answers null for an unusable CF-Connecting-IP (%j)",
        (value) => expect(getClientIp(req(PROXY, { "x-forwarded-for": CF_EDGE_A, "cf-connecting-ip": value }))).toBeNull(),
    );
    it("answers null when CF-Connecting-IP is sent twice", () => {
        const r = req(PROXY, { "x-forwarded-for": CF_EDGE_A });
        (r.headers as any)["cf-connecting-ip"] = [INDIA_IP, US_IP];
        expect(getClientIp(r)).toBeNull();
    });

    it("a direct public peer is the client itself (headers ignored)", () => {
        expect(getClientIp(req(US_IP, { "x-forwarded-for": INDIA_IP }))).toBe(US_IP);
        expect(getClientIp(req(INDIA_IPV6))).toBe(INDIA_IPV6);
    });
    it("a Cloudflare edge reaching the API directly may carry CF-Connecting-IP; without it the answer is null", () => {
        expect(getClientIp(req(CF_EDGE_A, { "cf-connecting-ip": INDIA_IP }))).toBe(INDIA_IP);
        expect(getClientIp(req(CF_EDGE_A))).toBeNull();
    });
    it("no peer at all, or no header at all: null", () => {
        expect(getClientIp({ headers: {} })).toBeNull();
        expect(getClientIp(req(PROXY))).toBeNull();
    });
    it("keeps the pre-Cloudflare behaviour for plain proxy chains", () => {
        expect(getClientIp(req(PROXY, { "x-forwarded-for": `${INDIA_IP}, 172.18.0.5` }))).toBe(INDIA_IP);
        expect(getClientIp(req("127.0.0.1", { "x-forwarded-for": `${INDIA_IP}, ${US_IP}` }))).toBe(US_IP);
    });
});

describe("country from the corrected address", () => {
    it("an Indian address maps to India (IPv4 and IPv6)", () => {
        expect(countryNameFromCode(lookupCountryCode(INDIA_IP)!)).toBe("India");
        expect(countryNameFromCode(lookupCountryCode(INDIA_IPV6)!)).toBe("India");
    });
    it("a Cloudflare edge address maps to no country", () => {
        for (const ip of [CF_EDGE_A, CF_EDGE_B, CF_EDGE_C, CF_EDGE_V6]) expect(lookupCountryCode(ip)).toBeNull();
    });
});

describe("requestIp and the Better Auth header", () => {
    it("requestIp prefers the visitor, falls back to the socket address", () => {
        expect(requestIp(req(PROXY, { "x-forwarded-for": CF_EDGE_A, "cf-connecting-ip": INDIA_IP }))).toBe(INDIA_IP);
        expect(requestIp(req(PROXY))).toBe(PROXY);
    });
    it("setTrustedClientIpHeader overwrites whatever the caller sent and only sets a known address", () => {
        const forged = new Headers({ [TRUSTED_CLIENT_IP_HEADER]: US_IP });
        setTrustedClientIpHeader(forged, req(PROXY, { "x-forwarded-for": CF_EDGE_A, "cf-connecting-ip": INDIA_IP }));
        expect(forged.get(TRUSTED_CLIENT_IP_HEADER)).toBe(INDIA_IP);
        const unknown = new Headers({ [TRUSTED_CLIENT_IP_HEADER]: US_IP });
        setTrustedClientIpHeader(unknown, req(PROXY, { "x-forwarded-for": CF_EDGE_A }));
        expect(unknown.has(TRUSTED_CLIENT_IP_HEADER)).toBe(false);
    });
});

describe("rate-limit key", () => {
    it("two visitors behind the same Cloudflare edge get separate counters; one visitor is limited", async () => {
        const app = Fastify();
        await app.register(rateLimit, { global: true, max: 2, timeWindow: 60_000, keyGenerator: (r: any) => requestIp(r) ?? "unknown" });
        app.get("/x", async () => ({ ok: true }));
        await app.ready();
        const hit = (visitor: string) =>
            app.inject({ method: "GET", url: "/x", remoteAddress: PROXY, headers: { "x-forwarded-for": CF_EDGE_A, "cf-connecting-ip": visitor } });
        expect((await hit(INDIA_IP)).statusCode).toBe(200);
        expect((await hit(INDIA_IP)).statusCode).toBe(200);
        expect((await hit(INDIA_IP)).statusCode).toBe(429);
        expect((await hit(US_IP)).statusCode).toBe(200); // same edge, other visitor: own counter
        await app.close();
    });
});
