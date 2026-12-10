/**
 * Location helpers for user_profiles.country.
 *
 * The country is resolved SERVER-SIDE from the caller's IP (offline MaxMind
 * GeoLite2 data via geoip-country) and stored by POST /api/v1/me/location.
 * Whatever country the browser claims is ignored (it is trivially spoofable),
 * unless GEO_ALLOW_CLIENT_COUNTRY_FALLBACK=true (local dev, where the IP is
 * private and can't be resolved).
 *
 * The country is stored as the display name v1 used ("India"), but older rows
 * may hold the ISO code ("IN"), so every comparison goes through
 * isIndiaCountry().
 *
 * user_profiles.country decides the payment provider: India → Razorpay,
 * everything else (including NULL / unverified) → Stripe.
 */
import { isIP } from "node:net";
import geoip from "geoip-country";
import { isCloudflareIp } from "./cloudflare-ips.js";
const MAX_FIELD_LEN = 100;
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
function clean(value) {
    if (typeof value !== "string")
        return null;
    const trimmed = value.trim().slice(0, MAX_FIELD_LEN);
    return trimmed.length > 0 ? trimmed : null;
}
/** True when a stored country value means India. */
export function isIndiaCountry(country) {
    if (typeof country !== "string")
        return false;
    const c = country.trim().toLowerCase();
    return c === "india" || c === "in" || c === "ind" || c === "republic of india";
}
/**
 * Validate and trim the client-supplied location body (region, city, timezone,
 * language: analytics only). The client's country is returned separately as
 * `clientCountry` and is only used for the dev fallback.
 */
export function normalizeLocationInput(body) {
    return {
        clientCountry: clean(body?.country),
        region: clean(body?.region),
        city: clean(body?.city),
        timezone: clean(body?.timezone),
        language: clean(body?.language),
    };
}
/** Strip the IPv4-mapped IPv6 prefix ("::ffff:1.2.3.4" → "1.2.3.4"). */
function unmap(ip) {
    return ip.toLowerCase().startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
}
/** True for loopback / private / link-local / CGNAT addresses (our own network). */
export function isPrivateIp(rawIp) {
    const ip = unmap(rawIp);
    const kind = isIP(ip);
    if (kind === 4) {
        const [a, b] = ip.split(".").map(Number);
        return (a === 0 ||
            a === 10 ||
            a === 127 ||
            (a === 100 && b >= 64 && b <= 127) ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168));
    }
    if (kind === 6) {
        const l = ip.toLowerCase();
        return l === "::1" || l === "::" || /^f[cd]/.test(l) || /^fe[89ab]/.test(l);
    }
    return true; // not an IP at all: never treat as public
}
/** Header Cloudflare sets to the visitor's address. Cloudflare overwrites whatever the visitor sent. */
const CF_CONNECTING_IP = "cf-connecting-ip";

/** The rightmost public address of X-Forwarded-For: the address our first proxy (Caddy) saw as its caller. */
function lastPublicHop(request) {
    const header = request.headers?.["x-forwarded-for"];
    const chain = String(Array.isArray(header) ? header.join(",") : header ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => isIP(s) !== 0);
    for (let i = chain.length - 1; i >= 0; i--) {
        if (!isPrivateIp(chain[i]))
            return unmap(chain[i]);
    }
    return null;
}

/**
 * The real client IP, or null when it can't be determined.
 *
 * Production path: browser → Cloudflare → Caddy → api-server. Each hop appends to X-Forwarded-For (Caddy replaces any
 * value it was sent, because it does not trust Cloudflare for our hosts), so the rightmost public entry is the address
 * Caddy's caller had. We only honour forwarding headers when the TCP peer is on a private network (one of our proxies);
 * a peer with a public address is the client itself and anything it put in a header is ignored. Walking the chain from
 * the right and taking the first public address skips our own proxy hops.
 *
 * When that address is a Cloudflare edge, the request really came through Cloudflare, so CF-Connecting-IP (which
 * Cloudflare always overwrites with the visitor's address) is believable and is used. If it is missing or invalid, the
 * answer is null: a Cloudflare edge address is never the visitor, and must not be mapped to a country. A CF-Connecting-IP
 * header on a request whose last hop is NOT a Cloudflare address is ignored (anyone can send that header).
 */
export function getClientIp(request) {
    const peer = request.raw?.socket?.remoteAddress ?? request.ip ?? null;
    if (!peer)
        return null;
    const peerIsPrivate = isPrivateIp(peer);
    if (!peerIsPrivate && !isCloudflareIp(peer))
        return unmap(peer);
    const lastHop = peerIsPrivate ? lastPublicHop(request) : unmap(peer);
    if (!lastHop)
        return null;
    if (!isCloudflareIp(lastHop))
        return lastHop;
    const raw = request.headers?.[CF_CONNECTING_IP];
    if (typeof raw !== "string")
        return null; // missing, or sent more than once: not believable
    const visitor = raw.trim();
    if (isIP(visitor) === 0)
        return null;
    const ip = unmap(visitor);
    return isPrivateIp(ip) || isCloudflareIp(ip) ? null : ip;
}

/**
 * getClientIp, falling back to the socket address when the real one is unknown. For rate-limit keys, throttles and audit
 * rows, where "some stable address" is better than none. Never use it to decide a country: use getClientIp.
 */
export function requestIp(request) {
    return getClientIp(request) ?? request.ip ?? null;
}

/** Header the API sets for Better Auth (see auth/better-auth.ts: advanced.ipAddress.ipAddressHeaders). */
export const TRUSTED_CLIENT_IP_HEADER = "x-gp-client-ip";

/**
 * Hands Better Auth the corrected client address for its session ip and its own rate limit. Whatever a caller sent under
 * this name is removed first, so only this function can set it.
 */
export function setTrustedClientIpHeader(headers, request) {
    headers.delete(TRUSTED_CLIENT_IP_HEADER);
    const ip = getClientIp(request);
    if (ip)
        headers.set(TRUSTED_CLIENT_IP_HEADER, ip);
    return headers;
}

/** ISO-3166 alpha-2 code for an IP, or null (private, unknown or unparseable). */
export function lookupCountryCode(ip) {
    if (!ip || isPrivateIp(ip) || isCloudflareIp(ip))
        return null; // a Cloudflare edge is not the visitor: its registered country says nothing about them
    try {
        return geoip.lookup(unmap(ip))?.country ?? null;
    }
    catch {
        return null;
    }
}
/** "IN" → "India" (the format v1 stored). Falls back to the code. */
export function countryNameFromCode(code) {
    try {
        return regionNames.of(code.toUpperCase()) ?? code;
    }
    catch {
        return code;
    }
}
