/**
 * Shared pieces of the booking services: errors, UTC database time, the transaction helper, token hashing and signing.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getPool } from "@plutomis/db";
import type { ActorType } from "@plutomis/shared-constants";
import type { Violation } from "../../lib/limits-zod.js";

export type BookingCtx = { workspaceId: string; userId: string; role: string; log?: any };

/** Who caused a write. An agent always acts on behalf of a user. */
export type BookingActor = { type: ActorType; id?: string | null; onBehalfOfUserId?: string | null };

export class BookingError extends Error {
    status: number;
    code: string;
    violations?: Violation[];
    extra?: Record<string, unknown>;
    constructor(status: number, code: string, message: string, extra: { violations?: Violation[]; data?: Record<string, unknown> } = {}) {
        super(message);
        this.name = "BookingError";
        this.status = status;
        this.code = code;
        this.violations = extra.violations;
        this.extra = extra.data;
    }
}

export const notFound = (what = "Resource") => new BookingError(404, "not_found", `${what} not found`);
export const invalid = (field: string, message: string) => new BookingError(400, "invalid_request", message, { violations: [{ field, message }] });
export const forbidden = (message: string) => new BookingError(403, "forbidden", message);

// ---------------------------------------------------------------------------------------------------------------------
// Database time. Bookings keep UTC in DATETIME(3). Parameters are written as UTC strings. The pool in packages/db sets
// timezone "Z", so the driver already returns a DATETIME as the exact UTC instant: read it with getTime(), never with the
// local getters, or the result moves by the Node process's UTC offset (an hour in Berlin, and both 02:30 of an autumn
// clock change collapse into one). Nothing here may depend on the time zone of the Node process.
// ---------------------------------------------------------------------------------------------------------------------

export function toDb(value: number | Date): string {
    const d = typeof value === "number" ? new Date(value) : value;
    return d.toISOString().replace("T", " ").replace("Z", "");
}

export function fromDb(value: unknown): number {
    if (value === null || value === undefined) return NaN;
    if (value instanceof Date) return value.getTime();
    const s = String(value);
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/.exec(s);
    if (!m) return Date.parse(s);
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Number((m[7] ?? "0").padEnd(3, "0")));
}

/** A DATE column as the calendar date it holds ("YYYY-MM-DD"). With the pool's timezone "Z" the driver returns UTC midnight. */
export function dateFromDb(value: unknown): string {
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return String(value).slice(0, 10);
}

export const isoOrNull = (value: unknown): string | null => {
    const ms = fromDb(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

// ---------------------------------------------------------------------------------------------------------------------
// Transactions. Everything inside uses the SAME connection: a query on the pool from inside the callback could wait for a
// connection that the waiting transactions hold, so never do that in `fn`.
// ---------------------------------------------------------------------------------------------------------------------

export type Tx = { query: (sql: string, params?: unknown[]) => Promise<any[]> };

export async function withTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const conn = await getPool().getConnection();
    try {
        await conn.beginTransaction();
        const tx: Tx = {
            query: async (sql, params = []) => {
                const [rows] = await conn.query(sql, params as any[]);
                return rows as any;
            },
        };
        const result = await fn(tx);
        await conn.commit();
        return result;
    } catch (err) {
        try {
            await conn.rollback();
        } catch {
            /* the original error matters more */
        }
        throw err;
    } finally {
        conn.release();
    }
}

export const isDuplicateKey = (err: any) => err?.code === "ER_DUP_ENTRY" || err?.errno === 1062;
export const isMissingTable = (err: any) => err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146;

// ---------------------------------------------------------------------------------------------------------------------
// Tokens. Unguessable values (booking links, hold tokens) are stored only as a SHA-256 hash and compared in constant time.
// Signed tokens (offered slots, ICS links) are HMAC-SHA256 over a JSON payload and carry their own expiry; the separator is `~`
// because a `.` in a URL path segment is not routed as a plain parameter value.
// ---------------------------------------------------------------------------------------------------------------------

export const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");

export function newToken(prefix: string): { token: string; hash: string } {
    const token = `${prefix}_${randomBytes(32).toString("base64url")}`;
    return { token, hash: sha256Hex(token) };
}

/** Constant-time equality of two hex digests of the same length; false (not an exception) on any other input. */
export function safeEqualHex(a: string, b: string): boolean {
    if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || a.length === 0 || a.length % 2 !== 0) return false;
    if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export function signingSecret(): string {
    const secret = process.env.BOOKING_TOKEN_SECRET || process.env.BETTER_AUTH_SECRET || process.env.JWT_SECRET || "";
    if (secret.length < 16) throw new BookingError(500, "signing_unavailable", "BOOKING_TOKEN_SECRET is not configured");
    return secret;
}

export type SignedPayload = { k: string; x: number; [key: string]: unknown };

export function signToken(payload: SignedPayload): string {
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const mac = createHmac("sha256", signingSecret()).update(`gp-booking-v1.${body}`).digest("base64url");
    return `${body}~${mac}`;
}

/** The payload when the signature is valid, the kind matches and it has not expired; otherwise null. */
export function verifyToken(token: unknown, kind: string, nowMs = Date.now()): SignedPayload | null {
    if (typeof token !== "string" || token.length > 2000) return null;
    const parts = token.split("~");
    if (parts.length !== 2) return null;
    const [body, mac] = parts;
    const expected = createHmac("sha256", signingSecret()).update(`gp-booking-v1.${body}`).digest();
    let given: Buffer;
    try {
        given = Buffer.from(mac, "base64url");
    } catch {
        return null;
    }
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
        const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SignedPayload;
        if (payload.k !== kind || typeof payload.x !== "number" || payload.x <= nowMs) return null;
        return payload;
    } catch {
        return null;
    }
}

/**
 * Compact signed token for a public URL path (Fastify limits a path parameter to 100 characters): `<booking id>~<expiry, base 36>~<mac>`.
 * The MAC covers workspace, booking and expiry, so the workspace need not travel in the URL; the verifier looks it up from the booking.
 */
export function icsMac(workspaceId: string, bookingId: string, expiresAtMs: number): string {
    return createHmac("sha256", signingSecret()).update(`gp-booking-v1.ics.${workspaceId}.${bookingId}.${expiresAtMs}`).digest().subarray(0, 16).toString("base64url");
}
export function signIcsToken(workspaceId: string, bookingId: string, expiresAtMs: number): string {
    return `${bookingId}~${Math.floor(expiresAtMs).toString(36)}~${icsMac(workspaceId, bookingId, Math.floor(expiresAtMs))}`;
}
/** Splits and checks shape and expiry only; the caller still has to check the MAC against the booking's workspace (icsMac). */
export function parseIcsToken(token: unknown, nowMs = Date.now()): { bookingId: string; expiresAtMs: number; mac: string } | null {
    if (typeof token !== "string" || token.length > 100) return null;
    const parts = token.split("~");
    if (parts.length !== 3 || !/^[0-9a-f-]{36}$/.test(parts[0]) || !/^[0-9a-z]{6,12}$/.test(parts[1]) || !/^[A-Za-z0-9_-]{22}$/.test(parts[2])) return null;
    const expiresAtMs = parseInt(parts[1], 36);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) return null;
    return { bookingId: parts[0], expiresAtMs, mac: parts[2] };
}

export const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Lowercased address, or null when it is not a plausible email (at most 320 characters, no spaces or line breaks). */
export function normalizeEmail(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const email = value.trim().toLowerCase();
    if (email.length === 0 || email.length > 320 || /[\s\r\n]/.test(email)) return null;
    return EMAIL_RE.test(email) ? email : null;
}

export const marks = (items: unknown[]) => items.map(() => "?").join(",");
export const ACTIVE_STATUSES = ["pending", "confirmed", "needs_attention"] as const;
export const ACTIVE_SQL = ACTIVE_STATUSES.map((s) => `'${s}'`).join(",");
