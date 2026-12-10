import { isIP } from "node:net";
import { timingSafeEqual } from "node:crypto";

/**
 * Is this request from inside our own docker network (Prometheus, Caddy's tls.ask) and NOT a public request relayed by a proxy?
 *
 * The source address alone cannot tell: in production the public reverse proxy reaches the API through the docker gateway
 * (a private address), so a request from the internet arrives from a private IP as well. What separates the two is that
 * every proxy hop adds forwarding headers (reverse_proxy always sets X-Forwarded-For), and a direct in-network caller sends
 * none. So a request is internal only when BOTH hold: the socket's peer is a loopback/private address, and no forwarding
 * header is present. A public caller cannot remove the headers the proxy adds, and adding them herself only makes the
 * request look more public.
 */
const PROXY_HEADERS = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "forwarded", "via", "cf-connecting-ip", "cf-ray", "true-client-ip"];

export function isPrivateAddress(address: string | undefined | null): boolean {
    if (!address) return false;
    let a = address.trim().toLowerCase();
    if (a.startsWith("::ffff:")) a = a.slice(7);
    const zone = a.indexOf("%");
    if (zone >= 0) a = a.slice(0, zone);
    const kind = isIP(a);
    if (kind === 4) {
        const [p, q] = a.split(".").map(Number);
        return p === 127 || p === 10 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 169 && q === 254);
    }
    if (kind === 6) return a === "::1" || a.startsWith("fc") || a.startsWith("fd") || /^fe[89ab]/.test(a);
    return false;
}

export function isInternalRequest(request: { raw?: { socket?: { remoteAddress?: string } }; headers: Record<string, unknown> }): boolean {
    if (!isPrivateAddress(request.raw?.socket?.remoteAddress)) return false;
    return !PROXY_HEADERS.some((h) => request.headers[h] !== undefined);
}

/** Constant-time check of `Authorization: Bearer <expected>`. An empty expected token never matches. */
export function hasBearerToken(request: { headers: Record<string, unknown> }, expected: string | undefined): boolean {
    if (!expected) return false;
    const header = request.headers.authorization;
    if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
    const given = Buffer.from(header.slice(7));
    const want = Buffer.from(expected);
    return given.length === want.length && timingSafeEqual(given, want);
}
