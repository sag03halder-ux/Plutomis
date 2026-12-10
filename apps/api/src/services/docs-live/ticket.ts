/**
 * Live docs: the short lived ticket that opens a WebSocket.
 *
 * A browser WebSocket cannot send the Authorization header, and the session cookie is third party for this app (login
 * already depends on that), so the page first asks `POST /api/v1/docs/:id/live-ticket` (normal authenticated, workspace
 * scoped request) and opens the socket with the ticket in the query string. A ticket is
 *
 *     base64url(JSON payload) "." base64url(HMAC-SHA256(key, payload))
 *
 * valid for 60 seconds and for ONE connection (its id is remembered until it expires). The payload names the user, workspace,
 * doc and session; the server still re-checks role, doc visibility and the session when the socket opens and every 15 seconds.
 * The key is derived from a server secret with a purpose label, so a ticket cannot be used as anything else.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type TicketPayload = { v: 1; uid: string; ws: string; doc: string; sid: string; exp: number; jti: string };

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function key(secret: string) {
    return createHmac("sha256", secret).update("plutomis:docs-live-ticket:v1").digest();
}

export function mintTicket(secret: string, p: { uid: string; ws: string; doc: string; sid: string }, ttlSeconds: number, nowMs = Date.now()): { ticket: string; expiresAt: number } {
    if (!secret) throw new Error("live ticket secret is not configured");
    const payload: TicketPayload = { v: 1, ...p, exp: nowMs + ttlSeconds * 1000, jti: randomBytes(16).toString("hex") };
    const body = b64(JSON.stringify(payload));
    const sig = b64(createHmac("sha256", key(secret)).update(body).digest());
    return { ticket: `${body}.${sig}`, expiresAt: payload.exp };
}

/** The payload, or null for anything wrong with the ticket (never says why). */
export function verifyTicket(secret: string, ticket: unknown, nowMs = Date.now()): TicketPayload | null {
    if (!secret || typeof ticket !== "string" || ticket.length > 2000) return null;
    const [body, sig, extra] = ticket.split(".");
    if (!body || !sig || extra !== undefined) return null;
    const expected = createHmac("sha256", key(secret)).update(body).digest();
    let given: Buffer;
    try {
        given = Buffer.from(sig, "base64url");
    } catch {
        return null;
    }
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
        const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
        if (!p || p.v !== 1 || typeof p.uid !== "string" || typeof p.ws !== "string" || typeof p.doc !== "string" || typeof p.sid !== "string" || typeof p.jti !== "string" || typeof p.exp !== "number") return null;
        if (p.exp < nowMs) return null;
        return p as TicketPayload;
    } catch {
        return null;
    }
}

/** Remembers used ticket ids until they would have expired anyway. Redis (SET NX) when given, else this process. */
export class TicketLedger {
    private seen = new Map<string, number>();
    constructor(private redis?: { set(...a: any[]): Promise<unknown> } | null) {}
    /** true the first time a ticket id is presented */
    async consume(jti: string, expMs: number, nowMs = Date.now()): Promise<boolean> {
        if (this.redis) {
            try {
                const ttl = Math.max(1, Math.ceil((expMs - nowMs) / 1000) + 5);
                return (await this.redis.set(`docs:live:ticket:${jti}`, "1", "EX", ttl, "NX")) === "OK";
            } catch {
                /* Redis unavailable: fall back to this process */
            }
        }
        for (const [k, exp] of this.seen) if (exp < nowMs) this.seen.delete(k);
        if (this.seen.has(jti)) return false;
        this.seen.set(jti, expMs + 5000);
        return true;
    }
}
