/** Token primitives: signed slot tokens, hashed link tokens, constant-time compare, email and time helpers. No database. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fromDb, icsMac, newToken, parseIcsToken, signIcsToken, normalizeEmail, safeEqualHex, sha256Hex, signToken, toDb, verifyToken } from "../services/booking/common.js";
import { signSlot, slotTokenMatches } from "../services/booking/slots.service.js";

const old = process.env.BOOKING_TOKEN_SECRET;
beforeAll(() => {
    process.env.BOOKING_TOKEN_SECRET = "test-secret-test-secret-test-secret";
});
afterAll(() => {
    if (old === undefined) delete process.env.BOOKING_TOKEN_SECRET;
    else process.env.BOOKING_TOKEN_SECRET = old;
});

describe("signed tokens", () => {
    const now = 1_800_000_000_000;
    it("round trip, kind check and expiry", () => {
        const t = signToken({ k: "slot", x: now + 1000, a: 1 });
        expect(verifyToken(t, "slot", now)?.a).toBe(1);
        expect(verifyToken(t, "ics", now)).toBeNull();
        expect(verifyToken(t, "slot", now + 1000)).toBeNull();
        expect(verifyToken(t, "slot", now + 5000)).toBeNull();
    });
    it("a tampered payload, a swapped signature and junk are all rejected", () => {
        const t = signToken({ k: "slot", x: now + 1000, h: "host-a" });
        const [body, mac] = t.split("~");
        const forged = Buffer.from(JSON.stringify({ k: "slot", x: now + 99999999, h: "host-b" })).toString("base64url");
        expect(verifyToken(`${forged}~${mac}`, "slot", now)).toBeNull();
        expect(verifyToken(`${body}~${mac.slice(0, -2)}AA`, "slot", now)).toBeNull();
        expect(verifyToken(`${body}~`, "slot", now)).toBeNull();
        for (const junk of ["", "a~b~c", "~~~~", "x".repeat(5000), 12, null, undefined]) expect(verifyToken(junk as any, "slot", now)).toBeNull();
    });
    it("a token signed with another secret does not verify", () => {
        const t = signToken({ k: "slot", x: Date.now() + 100000 });
        process.env.BOOKING_TOKEN_SECRET = "a-completely-different-secret-value";
        expect(verifyToken(t, "slot")).toBeNull();
        process.env.BOOKING_TOKEN_SECRET = "test-secret-test-secret-test-secret";
        expect(verifyToken(t, "slot")).not.toBeNull();
    });
    it("fails closed without a secret", () => {
        const keep = process.env.BOOKING_TOKEN_SECRET;
        delete process.env.BOOKING_TOKEN_SECRET;
        const others = [process.env.BETTER_AUTH_SECRET, process.env.JWT_SECRET];
        delete process.env.BETTER_AUTH_SECRET;
        delete process.env.JWT_SECRET;
        expect(() => signToken({ k: "slot", x: 1 })).toThrow(/not configured/);
        process.env.BOOKING_TOKEN_SECRET = keep;
        if (others[0] !== undefined) process.env.BETTER_AUTH_SECRET = others[0];
        if (others[1] !== undefined) process.env.JWT_SECRET = others[1];
    });
});

describe("offered slot tokens", () => {
    const s = Date.UTC(2026, 10, 3, 14);
    const e = s + 30 * 60_000;
    let token = "";
    beforeAll(() => {
        token = signSlot("ws-1", "host-1", "mt-1", s, e, Date.now() + 60_000);
    });
    it("match only the exact workspace, host, meeting type and interval", () => {
        expect(slotTokenMatches(token, "ws-1", "host-1", "mt-1", s, e)).toBe(true);
        expect(slotTokenMatches(token, "ws-2", "host-1", "mt-1", s, e)).toBe(false);
        expect(slotTokenMatches(token, "ws-1", "host-2", "mt-1", s, e)).toBe(false);
        expect(slotTokenMatches(token, "ws-1", "host-1", "mt-2", s, e)).toBe(false);
        expect(slotTokenMatches(token, "ws-1", "host-1", "mt-1", s + 60_000, e + 60_000)).toBe(false);
        expect(slotTokenMatches(token, "ws-1", "host-1", "mt-1", s, e + 60_000)).toBe(false);
        expect(slotTokenMatches(undefined, "ws-1", "host-1", "mt-1", s, e)).toBe(false);
    });
    it("expire", () => {
        expect(slotTokenMatches(token, "ws-1", "host-1", "mt-1", s, e, Date.now() + 120_000)).toBe(false);
    });
});

describe("ICS path tokens", () => {
    const booking = "6f1c2a4e-8b7d-4f3a-9c21-0d5e7a9b1c3f";
    it("fit in a URL path parameter (under 100 characters) and carry a 128-bit MAC bound to workspace, booking and expiry", () => {
        const exp = Date.now() + 86_400_000;
        const t = signIcsToken("ws-1", booking, exp);
        expect(t.length).toBeLessThan(100);
        const p = parseIcsToken(t)!;
        expect(p.bookingId).toBe(booking);
        expect(p.expiresAtMs).toBe(Math.floor(exp));
        expect(p.mac).toBe(icsMac("ws-1", booking, Math.floor(exp)));
        expect(icsMac("ws-2", booking, Math.floor(exp))).not.toBe(p.mac);
        expect(icsMac("ws-1", booking, Math.floor(exp) + 1)).not.toBe(p.mac);
    });
    it("expired and malformed tokens do not parse", () => {
        expect(parseIcsToken(signIcsToken("ws-1", booking, Date.now() - 1))).toBeNull();
        for (const bad of ["", "a~b~c", `${booking}~zz~short`, `${booking}~${(Date.now() + 1e6).toString(36)}~${"A".repeat(21)}`, "x".repeat(200), null, 5]) expect(parseIcsToken(bad as any)).toBeNull();
    });
});

describe("link tokens and hashes", () => {
    it("tokens are 256 bits of randomness, unique, and only the SHA-256 is kept", () => {
        const a = newToken("bkl");
        const b = newToken("bkl");
        expect(a.token).toMatch(/^bkl_[A-Za-z0-9_-]{43}$/);
        expect(a.token).not.toBe(b.token);
        expect(a.hash).toBe(sha256Hex(a.token));
        expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    });
    it("safeEqualHex is true only for equal digests and never throws on bad input", () => {
        const h = sha256Hex("x");
        expect(safeEqualHex(h, h)).toBe(true);
        expect(safeEqualHex(h, sha256Hex("y"))).toBe(false);
        for (const bad of ["", "zz", "abc", h.slice(0, -2), h + "00", "g".repeat(64)]) expect(safeEqualHex(h, bad)).toBe(false);
        expect(safeEqualHex(5 as any, h)).toBe(false);
    });
});

describe("attendee email", () => {
    it("lowercases and validates", () => {
        expect(normalizeEmail("  Jane.Doe+Sales@Example.COM ")).toBe("jane.doe+sales@example.com");
        for (const bad of ["", "jane", "jane@", "@example.com", "jane@example", "jane doe@example.com", "jane@exa mple.com", "jane@example.com\r\nBcc: x@y.z", "a@b..com", `${"a".repeat(310)}@example.com`, 5, null]) {
            expect(normalizeEmail(bad as any), String(bad)).toBeNull();
        }
    });
});

describe("database time", () => {
    it("writes UTC strings and reads Date and string values back to the same instant", () => {
        const ms = Date.UTC(2026, 2, 8, 7, 0, 0, 123);
        expect(toDb(ms)).toBe("2026-03-08 07:00:00.123");
        expect(fromDb("2026-03-08 07:00:00.123")).toBe(ms);
        const asDriverDate = new Date("2026-03-08T07:00:00.123Z"); // what the driver builds from the same wall string with the pool's timezone "Z"
        expect(fromDb(asDriverDate)).toBe(ms);
        expect(Number.isNaN(fromDb(null))).toBe(true);
    });
});
