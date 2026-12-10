/**
 * Cloudflare's published edge ranges, and a membership test.
 *
 * Source: https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6, copied on 2026-11-12 (identical to the
 * snapshot in the shared Caddy's cf-trusted.caddy on this server on the same day). Cloudflare changes this list very rarely
 * and announces it in advance. If a range is ever missing, the effect is safe: a request that came through the new range is
 * not recognised as Cloudflare, so CF-Connecting-IP is ignored (the old behaviour) and nothing is trusted that should not be.
 *
 * What the list is used for (see getClientIp in ./geo.ts):
 *  - an address inside these ranges is a Cloudflare edge, never a visitor, so it must not be mapped to a country;
 *  - only a request whose last hop was a Cloudflare edge may carry a believable CF-Connecting-IP header.
 */
import { isIP } from "node:net";

export const CLOUDFLARE_IPV4_RANGES: readonly string[] = [
    "173.245.48.0/20",
    "103.21.244.0/22",
    "103.22.200.0/22",
    "103.31.4.0/22",
    "141.101.64.0/18",
    "108.162.192.0/18",
    "190.93.240.0/20",
    "188.114.96.0/20",
    "197.234.240.0/22",
    "198.41.128.0/17",
    "162.158.0.0/15",
    "104.16.0.0/13",
    "104.24.0.0/14",
    "172.64.0.0/13",
    "131.0.72.0/22",
];

export const CLOUDFLARE_IPV6_RANGES: readonly string[] = [
    "2400:cb00::/32",
    "2606:4700::/32",
    "2803:f800::/32",
    "2405:b500::/32",
    "2405:8100::/32",
    "2a06:98c0::/29",
    "2c0f:f248::/32",
];

/** "::ffff:1.2.3.4" becomes "1.2.3.4". */
function unmap(ip: string): string {
    return ip.toLowerCase().startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
}

function ipv4ToBigInt(ip: string): bigint {
    return ip.split(".").reduce((acc, part) => (acc << 8n) | BigInt(Number(part)), 0n);
}

/** Expands any valid IPv6 text form ("::", "a::b", embedded IPv4 tail) to its 128-bit value. */
function ipv6ToBigInt(ip: string): bigint {
    let text = ip.toLowerCase();
    const zone = text.indexOf("%");
    if (zone >= 0) text = text.slice(0, zone);
    // an embedded IPv4 tail ("::ffff:1.2.3.4") becomes two hex groups
    const lastColon = text.lastIndexOf(":");
    const tail = text.slice(lastColon + 1);
    if (tail.includes(".")) {
        const v4 = ipv4ToBigInt(tail);
        text = `${text.slice(0, lastColon + 1)}${((v4 >> 16n) & 0xffffn).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
    }
    const [head, rest] = text.split("::");
    const headGroups = head ? head.split(":") : [];
    const restGroups = rest !== undefined && rest !== "" ? rest.split(":") : [];
    const missing = 8 - headGroups.length - restGroups.length;
    const groups = text.includes("::") ? [...headGroups, ...Array(Math.max(missing, 0)).fill("0"), ...restGroups] : headGroups;
    return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g || "0", 16)), 0n);
}

type Range = { family: 4 | 6; base: bigint; bits: number };

/** Parses "a.b.c.d/n" or "x::/n". Throws on anything malformed, so a bad constant fails the unit test, not production. */
export function parseCidr(cidr: string): Range {
    const [addr, len] = cidr.split("/");
    const family = isIP(addr);
    const bits = Number(len);
    if (family === 0 || !Number.isInteger(bits) || bits < 0 || bits > (family === 4 ? 32 : 128)) {
        throw new Error(`Invalid CIDR: ${cidr}`);
    }
    return { family: family as 4 | 6, base: family === 4 ? ipv4ToBigInt(addr) : ipv6ToBigInt(addr), bits };
}

function inRange(family: 4 | 6, value: bigint, range: Range): boolean {
    if (range.family !== family) return false;
    const width = family === 4 ? 32 : 128;
    const shift = BigInt(width - range.bits);
    return value >> shift === range.base >> shift;
}

const RANGES: Range[] = [...CLOUDFLARE_IPV4_RANGES, ...CLOUDFLARE_IPV6_RANGES].map(parseCidr);

/** True when the address (IPv4, IPv6 or IPv4-mapped IPv6) belongs to a Cloudflare edge. Anything that is not an IP is false. */
export function isCloudflareIp(rawIp: unknown): boolean {
    if (typeof rawIp !== "string") return false;
    const ip = unmap(rawIp.trim());
    const family = isIP(ip);
    if (family === 0) return false;
    const value = family === 4 ? ipv4ToBigInt(ip) : ipv6ToBigInt(ip);
    return RANGES.some((range) => inRange(family as 4 | 6, value, range));
}
