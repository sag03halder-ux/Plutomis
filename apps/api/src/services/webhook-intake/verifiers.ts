/**
 * Provider registry for inbound webhooks: how each provider proves a delivery is genuine.
 *
 * A provider definition has:
 *  - verify(): checks the signature over the RAW bytes with the endpoint's secret(s). Constant-time compares everywhere (safeEqual).
 *    Several secrets can be live at once (rotation): all are tried, none short-circuits on a mismatch.
 *  - handshake(): the GET some providers use to prove the callback URL is ours (Meta hub.challenge, X CRC). Null = no GET support.
 *  - dedupeSeed(): the bytes a retry of the same delivery reproduces exactly (default: the raw body). For a scheme with a signed
 *    timestamp the seed includes it, so a replay inside the tolerance window dedupes and a changed timestamp fails the MAC.
 *  - eventId(): the provider's own event id, ONLY from signed content (never from an unsigned header, a replay could change that).
 *
 * Provider schemes implemented from the providers' public documentation, without any call to them:
 *  - meta:    X-Hub-Signature-256 = "sha256=" + hex(HMAC-SHA256(app secret, raw body)); GET hub.mode=subscribe, hub.verify_token, hub.challenge.
 *  - x:       x-twitter-webhooks-signature = "sha256=" + base64(HMAC-SHA256(consumer secret, raw body)); GET crc_token ->
 *             {"response_token": "sha256=" + base64(HMAC-SHA256(consumer secret, crc_token))}.
 *  - generic: a shared-secret HMAC-SHA256 over "<timestamp>.<body>" with a replay window.
 *  - fake:    TEST ONLY, never registered by default (registerFakeProviderForTests refuses to run in production).
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type Headers = Record<string, string | string[] | undefined>;

export type VerifyMaterial = {
    /** current secret first, then any still-valid previous secret */
    secrets: string[];
    verifyToken: string | null;
    config: Record<string, unknown>;
};

export type VerifyInput = { rawBody: Buffer; headers: Headers; nowMs?: number };
export type VerifyResult = { ok: true } | { ok: false; reason: string };
export type HandshakeResult = { status: number; contentType: string; body: string };

export interface ProviderDef {
    /** registry key and URL segment, lowercase */
    name: string;
    /** other URL segments that mean the same provider */
    aliases?: string[];
    /** headers worth keeping in the audit copy (the signature and timestamp headers) */
    auditHeaders: (config: Record<string, unknown>) => string[];
    verify(material: VerifyMaterial, input: VerifyInput): VerifyResult;
    handshake?(material: VerifyMaterial, query: Record<string, unknown>): HandshakeResult | null;
    dedupeSeed?(material: VerifyMaterial, input: VerifyInput): Buffer;
    eventId?(parsedBody: unknown, config: Record<string, unknown>): string | null;
}

// ---------------------------------------------------------------------------------------------------------- primitives

// every comparison goes through a keyed digest of both sides: equal length for timingSafeEqual (which throws otherwise) and no length leak
const CMP_KEY = randomBytes(32);

/** Constant-time string/buffer equality. */
export function safeEqual(a: string | Buffer, b: string | Buffer): boolean {
    const da = createHmac("sha256", CMP_KEY).update(a).digest();
    const db = createHmac("sha256", CMP_KEY).update(b).digest();
    return timingSafeEqual(da, db);
}

export function hmacSha256(secret: string, data: Buffer | string): Buffer {
    return createHmac("sha256", secret).update(data).digest();
}

export function sha256Hex(data: Buffer | string): string {
    return createHash("sha256").update(data).digest("hex");
}

/** First value of a header, lowercase name. */
export function header(headers: Headers, name: string): string | null {
    const v = headers[name.toLowerCase()];
    const s = Array.isArray(v) ? v[0] : v;
    return typeof s === "string" && s.length > 0 && s.length <= 2048 ? s : null;
}

/** True when ANY secret matches; every secret and candidate is compared (no early exit). */
function anyMatch(secrets: string[], candidates: string[], expected: (secret: string) => string): boolean {
    let ok = false;
    for (const secret of secrets) {
        const want = expected(secret);
        for (const c of candidates) if (safeEqual(c, want)) ok = true;
    }
    return ok;
}

const FAIL = (reason: string): VerifyResult => ({ ok: false, reason });
const OK: VerifyResult = { ok: true };

// ------------------------------------------------------------------------------------------------------------------ meta

export const metaProvider: ProviderDef = {
    name: "meta",
    aliases: ["facebook", "instagram", "whatsapp", "messenger"],
    auditHeaders: () => ["x-hub-signature-256"],
    verify(m, { rawBody, headers }) {
        const sig = header(headers, "x-hub-signature-256");
        if (!sig) return FAIL("missing_signature");
        const hex = /^sha256=([0-9a-fA-F]{64})$/.exec(sig.trim());
        if (!hex) return FAIL("malformed_signature");
        if (m.secrets.length === 0) return FAIL("no_secret");
        return anyMatch(m.secrets, [hex[1]!.toLowerCase()], (s) => hmacSha256(s, rawBody).toString("hex")) ? OK : FAIL("bad_signature");
    },
    handshake(m, q) {
        const mode = q["hub.mode"];
        const token = q["hub.verify_token"];
        const challenge = q["hub.challenge"];
        const refuse: HandshakeResult = { status: 403, contentType: "text/plain", body: "forbidden" };
        if (mode !== "subscribe" || typeof token !== "string" || typeof challenge !== "string") return refuse;
        // the challenge is echoed back to the caller: only a plain token shape is ever reflected
        if (!/^[A-Za-z0-9_.~-]{1,200}$/.test(challenge)) return refuse;
        if (!m.verifyToken || !safeEqual(token, m.verifyToken)) return refuse;
        return { status: 200, contentType: "text/plain", body: challenge };
    },
};

// ---------------------------------------------------------------------------------------------------------------- x

/**
 * The CRC response is a signature of a string the CALLER chooses, in the same format as the POST signature. If crc_token could be any
 * string, GET ?crc_token=<a JSON body> would hand out a valid signature for that body and a POST of it would be accepted: a signing oracle.
 * So crc_token is held to the shape X really sends (a plain token), which can never be a JSON object, and POST bodies must be JSON objects.
 */
const CRC_TOKEN_RE = /^[A-Za-z0-9_-]{1,128}$/;

function isJsonLiteral(v: string): boolean {
    try {
        JSON.parse(v);
        return true;
    } catch {
        return false;
    }
}

export const xProvider: ProviderDef = {
    name: "x",
    aliases: ["twitter"],
    auditHeaders: () => ["x-twitter-webhooks-signature"],
    verify(m, { rawBody, headers }) {
        const sig = header(headers, "x-twitter-webhooks-signature");
        if (!sig) return FAIL("missing_signature");
        const b64 = /^sha256=([A-Za-z0-9+/]{43}=)$/.exec(sig.trim());
        if (!b64) return FAIL("malformed_signature");
        if (m.secrets.length === 0) return FAIL("no_secret");
        if (!anyMatch(m.secrets, [b64[1]!], (s) => hmacSha256(s, rawBody).toString("base64"))) return FAIL("bad_signature");
        // defence in depth against the oracle above: X delivers JSON objects only, a signed bare token or literal is not a delivery
        const text = rawBody.toString("utf8").trimStart();
        if (!text.startsWith("{")) return FAIL("not_a_json_object");
        return OK;
    },
    handshake(m, q) {
        const crc = q["crc_token"];
        const bad = { status: 400, contentType: "application/json", body: JSON.stringify({ error: "bad_request" }) };
        if (typeof crc !== "string" || !CRC_TOKEN_RE.test(crc) || isJsonLiteral(crc)) return bad;
        const secret = m.secrets[0];
        if (!secret) return { status: 403, contentType: "application/json", body: JSON.stringify({ error: "forbidden" }) };
        return { status: 200, contentType: "application/json", body: JSON.stringify({ response_token: `sha256=${hmacSha256(secret, crc).toString("base64")}` }) };
    },
};

// ----------------------------------------------------------------------------------------------------------- generic

const HEADER_NAME_RE = /^[a-z0-9-]{1,64}$/;

type GenericOpts = { signatureHeader: string; timestampHeader: string; encoding: "hex" | "base64"; toleranceSeconds: number };

export function genericOptions(config: Record<string, unknown>): GenericOpts {
    const pick = (v: unknown, def: string) => (typeof v === "string" && HEADER_NAME_RE.test(v.toLowerCase()) ? v.toLowerCase() : def);
    const tol = Number(config.tolerance_seconds);
    return {
        signatureHeader: pick(config.signature_header, "x-webhook-signature"),
        timestampHeader: pick(config.timestamp_header, "x-webhook-timestamp"),
        encoding: config.encoding === "base64" ? "base64" : "hex",
        toleranceSeconds: Number.isFinite(tol) && tol >= 1 ? Math.min(Math.trunc(tol), 86_400) : 300,
    };
}

/** Epoch seconds, or milliseconds (above 1e12), as a number of milliseconds. */
function timestampMs(raw: string): number | null {
    if (!/^\d{9,14}$/.test(raw.trim())) return null;
    const n = Number(raw);
    return n > 1e12 ? n : n * 1000;
}

function genericSigned(ts: string, body: Buffer): Buffer {
    return Buffer.concat([Buffer.from(`${ts.trim()}.`, "utf8"), body]);
}

export const genericProvider: ProviderDef = {
    name: "generic",
    auditHeaders: (c) => {
        const o = genericOptions(c);
        return [o.signatureHeader, o.timestampHeader];
    },
    verify(m, { rawBody, headers, nowMs }) {
        const o = genericOptions(m.config);
        const sig = header(headers, o.signatureHeader);
        const ts = header(headers, o.timestampHeader);
        if (!sig) return FAIL("missing_signature");
        if (!ts) return FAIL("missing_timestamp");
        const at = timestampMs(ts);
        if (at === null) return FAIL("malformed_timestamp");
        if (Math.abs((nowMs ?? Date.now()) - at) > o.toleranceSeconds * 1000) return FAIL("timestamp_outside_tolerance");
        if (m.secrets.length === 0) return FAIL("no_secret");
        // "sha256=<sig>", "v1=<sig>" or a bare signature; several candidates separated by space or comma (a sender rotating its secret)
        const candidates = sig.split(/[\s,]+/).filter(Boolean).slice(0, 4).map((c) => c.replace(/^(?:sha256|v1)=/i, ""));
        const signed = genericSigned(ts, rawBody);
        const norm = (s: string) => (o.encoding === "hex" ? s.toLowerCase() : s);
        return anyMatch(m.secrets, candidates.map(norm), (s) => hmacSha256(s, signed).toString(o.encoding)) ? OK : FAIL("bad_signature");
    },
    dedupeSeed(m, { rawBody, headers }) {
        const o = genericOptions(m.config);
        return genericSigned(header(headers, o.timestampHeader) ?? "", rawBody);
    },
    // opt-in: config.event_id_field names a top-level field of the SIGNED body that is unique per event. Not guessed: in many payloads `id` is
    // the object (an order, a contact), and treating it as the event id would drop every later event about the same object as a duplicate.
    eventId(body, config) {
        const field = typeof config.event_id_field === "string" && /^[A-Za-z0-9_]{1,40}$/.test(config.event_id_field) ? config.event_id_field : null;
        if (!field || !body || typeof body !== "object") return null;
        const id = (body as Record<string, unknown>)[field];
        return typeof id === "string" || typeof id === "number" ? String(id) : null;
    },
};

// ---------------------------------------------------------------------------------------------------------------- fake

export const fakeProvider: ProviderDef = {
    name: "fake",
    auditHeaders: () => ["x-fake-signature", "x-fake-event-id"],
    verify(m, { headers }) {
        const sig = header(headers, "x-fake-signature");
        if (!sig) return FAIL("missing_signature");
        return anyMatch(m.secrets, [sig], (s) => s) ? OK : FAIL("bad_signature");
    },
    handshake(m, q) {
        return q["challenge"] === "ping" && m.secrets.length > 0 ? { status: 200, contentType: "text/plain", body: "pong" } : null;
    },
};

// ------------------------------------------------------------------------------------------------------------ registry

const registry = new Map<string, ProviderDef>();
const PROVIDER_NAME_RE = /^[a-z0-9_-]{1,32}$/;

export function registerProvider(def: ProviderDef): void {
    for (const n of [def.name, ...(def.aliases ?? [])]) {
        if (!PROVIDER_NAME_RE.test(n)) throw new Error(`Invalid webhook provider name: ${n}`);
        registry.set(n, def);
    }
}

/** The provider for a URL segment (aliases included), or null. */
export function getProvider(name: string): ProviderDef | null {
    return PROVIDER_NAME_RE.test(name) ? registry.get(name) ?? null : null;
}

export function listProviders(): string[] {
    return [...new Set([...registry.values()].map((d) => d.name))];
}

/** The fake provider exists in tests only. */
export function registerFakeProviderForTests(): void {
    if (process.env.NODE_ENV === "production") throw new Error("The fake webhook provider is for tests only");
    registerProvider(fakeProvider);
}

export function unregisterProviderForTests(name: string): void {
    const def = registry.get(name);
    if (!def) return;
    for (const [k, v] of [...registry]) if (v === def) registry.delete(k);
}

registerProvider(metaProvider);
registerProvider(xProvider);
registerProvider(genericProvider);

/** Dedupe key of a verified delivery: the provider's signed event id when it has one, else a hash of the bytes a retry reproduces. */
export function dedupeKeyFor(def: ProviderDef, material: VerifyMaterial, input: VerifyInput): string {
    let parsed: unknown = null;
    if (def.eventId) {
        try {
            parsed = JSON.parse(input.rawBody.toString("utf8"));
        } catch {
            parsed = null;
        }
        const id = def.eventId(parsed, material.config);
        if (id && /^[\x21-\x7e]{1,150}$/.test(id)) return `id:${id}`;
    }
    return `h:${sha256Hex(def.dedupeSeed ? def.dedupeSeed(material, input) : input.rawBody)}`;
}
