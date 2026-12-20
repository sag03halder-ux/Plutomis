/**
 * Outbound webhooks: the pure parts. Signing, retry schedule, event names, subscription matching, URL checks and the JSON a receiver gets.
 *
 * Signature (documented in v2/docs/public-api-webhooks.md): HMAC-SHA256, hex, over `<timestamp>.<raw body>` with the endpoint secret, sent as
 *     X-Webhook-Signature: t=<unix seconds>,v1=<hex>
 * The same timestamp is also in X-Webhook-Timestamp. A receiver recomputes the HMAC over the exact bytes it received and rejects a timestamp that is more than a few
 * minutes old (replay protection). Header names are generic on purpose: no brand name appears on the wire.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { isPublicAddress } from "./public-fetch.js";

export const SIGNATURE_HEADER = "x-webhook-signature";
export const TIMESTAMP_HEADER = "x-webhook-timestamp";
export const EVENT_ID_HEADER = "x-webhook-event-id";
export const EVENT_TYPE_HEADER = "x-webhook-event-type";
export const ATTEMPT_HEADER = "x-webhook-attempt";

export const TEST_EVENT_TYPE = "webhook.test";

export function newSigningSecret(): string {
    return `whsec_${randomBytes(32).toString("base64url")}`;
}

export function signBody(secret: string, timestamp: number, body: string): string {
    return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function signatureHeaderValue(secret: string, timestamp: number, body: string): string {
    return `t=${timestamp},v1=${signBody(secret, timestamp, body)}`;
}

/**
 * The ONE parser of a signature header, used by the check and by the replay ledger (so they cannot disagree about what `t` is). Strict: `t` is plain
 * digits (no sign, no decimal point, no exponent), `v1` is 64 lowercase hex, and neither may appear twice (a second `t` or `v1` is how a captured
 * request is re-labelled to look new). Other keys are ignored. Null when the header is not acceptable.
 */
export function parseSignatureHeader(header: string | undefined): { t: number; v1: string } | null {
    if (!header || header.length > 400) return null;
    let t: string | undefined;
    let v1: string | undefined;
    for (const part of header.split(",")) {
        const i = part.indexOf("=");
        if (i < 0) return null;
        const key = part.slice(0, i).trim();
        const value = part.slice(i + 1).trim();
        if (key === "t") { if (t !== undefined) return null; t = value; }
        else if (key === "v1") { if (v1 !== undefined) return null; v1 = value; }
    }
    if (t === undefined || v1 === undefined || !/^\d{1,12}$/.test(t) || !/^[0-9a-f]{64}$/.test(v1)) return null;
    return { t: Number(t), v1 };
}

/** The verified timestamp of a signature header, or null when it is malformed, stale or wrong. */
export function verifiedSignatureTime(secret: string, header: string | undefined, body: string, opts: { toleranceSeconds?: number; nowSeconds?: number } = {}): number | null {
    const parsed = parseSignatureHeader(header);
    if (!parsed) return null;
    const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (Math.abs(now - parsed.t) > (opts.toleranceSeconds ?? 300)) return null;
    const expected = Buffer.from(signBody(secret, parsed.t, body), "hex");
    const given = Buffer.from(parsed.v1, "hex");
    return expected.length === given.length && timingSafeEqual(expected, given) ? parsed.t : null;
}

/** What a receiver does. Exposed here so the docs example and the tests use the same code. */
export function verifySignature(secret: string, header: string | undefined, body: string, opts: { toleranceSeconds?: number; nowSeconds?: number } = {}): boolean {
    return verifiedSignatureTime(secret, header, body, opts) !== null;
}

// ---------------------------------------------------------------------------------------------------- retries

export const DEFAULT_MAX_ATTEMPTS = 8;
export const DEFAULT_DISABLE_AFTER = 15;
const BACKOFF_BASE_SECONDS = 30;
const BACKOFF_CAP_SECONDS = 24 * 3600;

const intEnv = (name: string, fallback: number, min: number, max: number, env: NodeJS.ProcessEnv): number => {
    const n = Number(env[name]);
    return Number.isFinite(n) && n >= min ? Math.min(Math.trunc(n), max) : fallback;
};
export const maxAttempts = (env: NodeJS.ProcessEnv = process.env) => intEnv("WEBHOOK_MAX_ATTEMPTS", DEFAULT_MAX_ATTEMPTS, 1, 20, env);
export const disableAfterFailures = (env: NodeJS.ProcessEnv = process.env) => intEnv("WEBHOOK_DISABLE_AFTER_FAILURES", DEFAULT_DISABLE_AFTER, 1, 1000, env);

/** Seconds to wait after the `attempt`-th failed try (1-based): 30s, 2m, 8m, 32m, ~2h, ~8.5h, then 24h. Exponential with factor 4, capped. */
export function retryDelaySeconds(attempt: number): number {
    const a = Math.max(1, Math.trunc(attempt));
    return Math.min(BACKOFF_BASE_SECONDS * 4 ** (a - 1), BACKOFF_CAP_SECONDS);
}

// ---------------------------------------------------------------------------------------------------- events

/**
 * The name a subscriber sees for an activity event. An action that already has a dot (`form.submitted`, `contact.created`) is the name. Older
 * undotted actions get their entity type in front (`deal.created`, `lead.lead_replied`), so `created` is not ambiguous.
 */
export function webhookEventName(action: string, entityType: string): string {
    return action.includes(".") ? action : `${entityType}.${action}`;
}

const EVENT_PATTERN = /^(\*|[a-z][a-z0-9_]{0,40}(\.[a-z][a-z0-9_]{0,40}){0,3}(\.\*)?)$/;
export const MAX_EVENT_TYPES = 50;

/** Exact names, `prefix.*` (everything under a prefix) or `*`. Checked by shape, not against a list, because other modules add event names. */
export function normaliseEventTypes(input: unknown): string[] | null {
    if (!Array.isArray(input) || input.length === 0 || input.length > MAX_EVENT_TYPES) return null;
    const out = new Set<string>();
    for (const t of input) {
        if (typeof t !== "string" || !EVENT_PATTERN.test(t) || t === TEST_EVENT_TYPE) return null;
        out.add(t);
    }
    return [...out];
}

export function matchesSubscription(eventName: string, patterns: readonly string[]): boolean {
    for (const p of patterns) {
        if (p === "*" || p === eventName) return true;
        if (p.endsWith(".*") && eventName.startsWith(p.slice(0, -1))) return true;
    }
    return false;
}

export interface EventForDelivery {
    id: string;
    workspace_id: string;
    actor_type: string;
    actor_id: string | null;
    entity_type: string;
    entity_id: string;
    action: string;
    payload_json: string | null;
    occurred_at: Date | string;
    created_at: Date | string;
    source: string;
}

const isoOf = (v: Date | string): string => (v instanceof Date ? v : new Date(v)).toISOString();

/** The JSON body a receiver gets. `id` is the activity event id: the same on every retry, so a receiver can de-duplicate on it. */
export function buildEventBody(event: EventForDelivery, entities: { type: string; id: string }[]): string {
    let payload: unknown = null;
    if (event.payload_json) {
        try { payload = JSON.parse(event.payload_json); } catch { payload = null; }
    }
    return JSON.stringify({
        id: event.id,
        type: webhookEventName(event.action, event.entity_type),
        workspace_id: event.workspace_id,
        occurred_at: isoOf(event.occurred_at),
        created_at: isoOf(event.created_at),
        data: {
            action: event.action,
            entity: { type: event.entity_type, id: event.entity_id },
            entities,
            actor: { type: event.actor_type, id: event.actor_id ?? null },
            source: event.source,
            payload,
        },
    });
}

export function buildTestBody(workspaceId: string, eventId: string, now: Date = new Date()): string {
    return JSON.stringify({
        id: eventId,
        type: TEST_EVENT_TYPE,
        workspace_id: workspaceId,
        occurred_at: now.toISOString(),
        created_at: now.toISOString(),
        data: { message: "This is a test event sent because you asked for one." },
    });
}

// ---------------------------------------------------------------------------------------------------- urls

export type UrlCheck = { ok: true; url: string } | { ok: false; reason: string };

const PRIVATE_NAME = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp)$/i;

/**
 * First line of the SSRF defence, at save time: https only, no credentials, no literal private address in any spelling, no obviously internal
 * name. The real defence is at send time (postPublicJson checks every address a name resolves to when the socket connects), so a name that
 * changes its answer later is still refused.
 */
export function checkWebhookUrl(raw: unknown): UrlCheck {
    if (typeof raw !== "string") return { ok: false, reason: "url is required" };
    const text = raw.trim();
    if (!text || text.length > 2048) return { ok: false, reason: "url must be at most 2048 characters" };
    let u: URL;
    try { u = new URL(text); } catch { return { ok: false, reason: "url is not a valid address" }; }
    if (u.protocol !== "https:") return { ok: false, reason: "url must start with https://" };
    if (u.username || u.password) return { ok: false, reason: "url must not contain a username or password" };
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (!host) return { ok: false, reason: "url has no host" };
    if (isIP(host) && !isPublicAddress(host)) return { ok: false, reason: "url points at a private or reserved address" };
    // "localhost." and "x.local." are the same names with the root dot: strip it before the name test
    const bare = host.replace(/\.+$/, "");
    if (!isIP(host) && (!bare || PRIVATE_NAME.test(bare) || !bare.includes("."))) return { ok: false, reason: "url must be a public host name" };
    u.hash = "";
    return { ok: true, url: u.toString() };
}
