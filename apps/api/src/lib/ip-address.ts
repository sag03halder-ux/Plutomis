/**
 * Is this IP address a normal public unicast address? The one check every server-side fetch of an outside address uses
 * (lib/public-fetch.ts, the Company Brain import by link). It works on the numbers, not on the text, so every spelling of an
 * address gets the same answer: "::ffff:127.0.0.1", "::ffff:7f00:1" (what the URL parser turns "[::ffff:127.0.0.1]" into) and
 * "0:0:0:0:0:ffff:7f00:1" are all 127.0.0.1.
 */
import net from "node:net";

function ipv4ToInt(ip: string): number {
    return ip.split(".").reduce((n, p) => n * 256 + Number(p), 0);
}
const inV4 = (n: number, base: string, bits: number) => {
    const b = ipv4ToInt(base);
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((n & mask) >>> 0) === ((b & mask) >>> 0);
};
const BLOCKED_V4: [string, number][] = [
    ["0.0.0.0", 8],        // "this network"
    ["10.0.0.0", 8],       // private
    ["100.64.0.0", 10],    // carrier-grade NAT
    ["127.0.0.0", 8],      // loopback
    ["169.254.0.0", 16],   // link-local, cloud metadata
    ["172.16.0.0", 12],    // private (docker networks live here)
    ["192.0.0.0", 24],     // protocol assignments
    ["192.0.2.0", 24],     // documentation
    ["192.88.99.0", 24],   // old 6to4 relay
    ["192.168.0.0", 16],   // private
    ["198.18.0.0", 15],    // benchmarking
    ["198.51.100.0", 24],  // documentation
    ["203.0.113.0", 24],   // documentation
    ["224.0.0.0", 4],      // multicast
    ["240.0.0.0", 4],      // reserved, broadcast
];

/** Expands an IPv6 text address into 8 groups of 16 bits, or null when it is not valid. A zone ("%eth0") is dropped. */
export function expandV6(ip: string): number[] | null {
    let s = ip.toLowerCase().split("%")[0]!;
    const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (v4 && net.isIPv4(v4[1]!)) {
        const n = ipv4ToInt(v4[1]!);
        s = s.slice(0, s.length - v4[1]!.length) + ((n >>> 16) & 0xffff).toString(16) + ":" + (n & 0xffff).toString(16);
    }
    const halves = s.split("::");
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(":") : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
    const missing = 8 - head.length - tail.length;
    if (halves.length === 1 ? head.length !== 8 : missing < 0) return null;
    const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
    return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/** True for any address that is not a normal public unicast address. Anything that is not an IP at all counts as blocked. */
export function isBlockedIp(raw: string): boolean {
    const ip = String(raw ?? "").trim().replace(/^\[|\]$/g, "");
    if (net.isIPv4(ip)) {
        const n = ipv4ToInt(ip);
        return BLOCKED_V4.some(([b, bits]) => inV4(n, b, bits));
    }
    if (!net.isIPv6(ip)) return true;
    const g = expandV6(ip);
    if (!g) return true;
    const embedV4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isBlockedIp(embedV4(g[6]!, g[7]!)); // ::ffff:0:0/96, IPv4 mapped
    if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return true;              // ::ffff:0:0:0/96, IPv4 translated
    if (g.slice(0, 6).every((x) => x === 0)) return true;                                                  // ::, ::1 and ::/96 IPv4 compatible
    if (g[0] === 0x64 && g[1] === 0xff9b) return true;                                                     // NAT64 (64:ff9b::/96 and 64:ff9b:1::/48)
    if (g[0] === 0x2002) return true;                                                                      // 6to4 (embeds any IPv4)
    if (g[0] === 0x2001 && g[1]! < 0x200) return true;                                                     // 2001::/23 protocol assignments, Teredo included
    if (g[0] === 0x2001 && g[1] === 0xdb8) return true;                                                    // documentation
    if (g[0] === 0x3fff && g[1]! < 0x1000) return true;                                                    // 3fff::/20 documentation
    if ((g[0]! & 0xfe00) === 0xfc00) return true;                                                          // fc00::/7 unique local (includes AWS fd00:ec2::254)
    if ((g[0]! & 0xffc0) === 0xfe80) return true;                                                          // fe80::/10 link-local
    if ((g[0]! & 0xffc0) === 0xfec0) return true;                                                          // fec0::/10 site-local
    if ((g[0]! & 0xff00) === 0xff00) return true;                                                          // multicast
    if ((g[0]! & 0xe000) !== 0x2000) return true;                                                          // only 2000::/3 is global unicast
    return false;
}

/** The opposite of isBlockedIp: true only for a public unicast address. */
export const isPublicIp = (raw: string): boolean => !isBlockedIp(raw);
