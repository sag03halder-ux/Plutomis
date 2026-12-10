/**
 * The manage token: what a visitor keeps after booking so they can move or cancel the meeting without an account.
 *
 * It is opaque on purpose (the public API never exposes internal ids): AES-256-GCM over the booking id (16 raw bytes) and the
 * expiry (6 bytes, ms since epoch), with a random IV, so it can be neither read nor forged without the server secret. The workspace
 * is looked up from the booking row, as for ICS links. 67 characters of base64url, short enough for a URL path segment.
 * Every way a token can be bad (wrong length, tampered, expired, unknown booking) gives `null`; callers answer all of them
 * with the same 404.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { signingSecret } from "./common.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const key = () => createHash("sha256").update(`gp-booking-manage-v1.${signingSecret()}`).digest();

export function signManageToken(bookingId: string, expiresAtMs: number): string {
    if (!UUID_RE.test(bookingId)) throw new Error("manage token needs a booking uuid");
    const exp = Buffer.alloc(6);
    exp.writeUIntBE(Math.floor(expiresAtMs), 0, 6);
    const plain = Buffer.concat([Buffer.from(bookingId.replace(/-/g, ""), "hex"), exp]);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key(), iv);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64url");
}

export function parseManageToken(token: unknown, nowMs = Date.now()): { bookingId: string; expiresAtMs: number } | null {
    if (typeof token !== "string" || token.length !== 67 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
    try {
        const raw = Buffer.from(token, "base64url");
        if (raw.length !== 50) return null;
        const decipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
        decipher.setAuthTag(raw.subarray(34));
        const plain = Buffer.concat([decipher.update(raw.subarray(12, 34)), decipher.final()]);
        const hex = plain.subarray(0, 16).toString("hex");
        const expiresAtMs = plain.readUIntBE(16, 6);
        if (expiresAtMs <= nowMs) return null;
        return { bookingId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`, expiresAtMs };
    } catch {
        return null;
    }
}
