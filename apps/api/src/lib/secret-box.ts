/**
 * Envelope encryption for secrets stored in the database (OAuth tokens, later SMTP passwords).
 *
 * How it works. Every call to `encryptSecret` makes a fresh random 256-bit data key (DEK) and encrypts the plaintext
 * with it (AES-256-GCM, random 96-bit IV). The DEK itself is then encrypted ("wrapped") with the key-encryption key
 * (KEK) that lives outside the database, in the environment. The stored value carries the key id of the KEK, the
 * wrapped DEK and the data ciphertext, so a KEK can be rotated without touching the plaintext and a leaked database
 * dump alone reveals nothing.
 *
 *   gpsb.v1.<kid>.<wrapIv>.<wrappedDek>.<wrapTag>.<iv>.<ciphertext>.<tag>      (every part base64url, no padding)
 *
 * Both GCM operations authenticate `gpsb|v1|<kid>|<context>` as additional data. `context` is supplied by the caller
 * and names the record the secret belongs to (for example `calendar_connections/<id>/refresh`): a ciphertext copied
 * onto another row, or into another column, no longer decrypts. Any flipped bit anywhere fails with `tamper`.
 *
 * Configuration (environment):
 *   APP_ENCRYPTION_KEYS           JSON object { "<key id>": "<base64 of 32 random bytes>", ... }  (all keys that may still be
 *                                 needed to read old rows)
 *   APP_ENCRYPTION_ACTIVE_KEY_ID  the key id used for new encryptions (must exist in APP_ENCRYPTION_KEYS)
 * Generate a key: `openssl rand -base64 32`. Rotation: add the new key to the map, switch the active id, run the
 * re-encrypt helper (`reencryptSecret`) over the stored rows, then remove the old key.
 *
 * Without keys: in development and test an EPHEMERAL key is generated per process and a loud warning is logged (values
 * stored in one run cannot be read after a restart, which is the point: nobody ships on it). In production there is
 * no fallback: `encryptSecret` throws `no_key`, so no token is ever stored without a key.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const SECRET_BOX_PREFIX = "gpsb.v1.";

export type SecretBoxErrorCode = "no_key" | "bad_config" | "malformed" | "unknown_key" | "tamper";

export class SecretBoxError extends Error {
    code: SecretBoxErrorCode;
    constructor(code: SecretBoxErrorCode, message: string) {
        super(message);
        this.name = "SecretBoxError";
        this.code = code;
    }
}

interface KeyRing {
    keys: Map<string, Buffer>;
    activeId: string;
    ephemeral: boolean;
}

const KEY_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
let ring: KeyRing | null = null;
let warnedEphemeral = false;

function isProduction(): boolean {
    return process.env.NODE_ENV === "production";
}

function parseKeyRing(): KeyRing | null {
    const raw = process.env.APP_ENCRYPTION_KEYS;
    if (!raw || raw.trim() === "") return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new SecretBoxError("bad_config", "APP_ENCRYPTION_KEYS is not valid JSON");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new SecretBoxError("bad_config", "APP_ENCRYPTION_KEYS must be a JSON object of key id to base64 key");
    const keys = new Map<string, Buffer>();
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (!KEY_ID_RE.test(id)) throw new SecretBoxError("bad_config", `Encryption key id "${id}" must be 1 to 32 characters of letters, digits, _ or -`);
        const buf = typeof value === "string" ? Buffer.from(value, "base64") : Buffer.alloc(0);
        if (buf.length !== 32) throw new SecretBoxError("bad_config", `Encryption key "${id}" must be 32 bytes, base64 encoded`);
        keys.set(id, buf);
    }
    if (keys.size === 0) throw new SecretBoxError("bad_config", "APP_ENCRYPTION_KEYS holds no keys");
    const activeId = process.env.APP_ENCRYPTION_ACTIVE_KEY_ID || (keys.size === 1 ? [...keys.keys()][0] : "");
    if (!activeId) throw new SecretBoxError("bad_config", "APP_ENCRYPTION_ACTIVE_KEY_ID is required when several keys are configured");
    if (!keys.has(activeId)) throw new SecretBoxError("bad_config", `APP_ENCRYPTION_ACTIVE_KEY_ID "${activeId}" is not in APP_ENCRYPTION_KEYS`);
    return { keys, activeId, ephemeral: false };
}

function getRing(): KeyRing {
    if (ring) return ring;
    const configured = parseKeyRing();
    if (configured) {
        ring = configured;
        return ring;
    }
    if (isProduction()) {
        throw new SecretBoxError("no_key", "APP_ENCRYPTION_KEYS is not set: refusing to store or read encrypted secrets in production without a key");
    }
    if (!warnedEphemeral) {
        warnedEphemeral = true;
        // eslint-disable-next-line no-console
        console.warn("\n!!! [SECRET_BOX] No APP_ENCRYPTION_KEYS set: using an EPHEMERAL in-memory key. Secrets encrypted now CANNOT be read after a restart. Never run production like this. !!!\n");
    }
    ring = { keys: new Map([["ephemeral", randomBytes(32)]]), activeId: "ephemeral", ephemeral: true };
    return ring;
}

/** True when a real key ring is configured (an ephemeral dev key does not count). Never throws. */
export function isSecretBoxConfigured(): boolean {
    try {
        return parseKeyRing() !== null;
    } catch {
        return false;
    }
}

/** Whether `encryptSecret` can work in this process: a configured key, or a dev/test ephemeral key. Never throws. */
export function canEncryptSecrets(): boolean {
    try {
        getRing();
        return true;
    } catch {
        return false;
    }
}

/** Tests only: forget the cached key ring so the environment is read again. */
export function resetSecretBoxForTests(): void {
    ring = null;
    warnedEphemeral = false;
}

const b64u = (b: Buffer) => b.toString("base64url");
const unb64u = (s: string) => Buffer.from(s, "base64url");

function aad(kid: string, context: string): Buffer {
    return Buffer.from(`gpsb|v1|${kid}|${context}`, "utf8");
}

function gcmEncrypt(key: Buffer, plaintext: Buffer, ad: Buffer) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(ad);
    const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { iv, ct, tag: cipher.getAuthTag() };
}

function gcmDecrypt(key: Buffer, iv: Buffer, ct: Buffer, tag: Buffer, ad: Buffer): Buffer {
    if (iv.length !== 12 || tag.length !== 16) throw new SecretBoxError("malformed", "Encrypted value has the wrong shape");
    try {
        const decipher = createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAAD(ad);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ct), decipher.final()]);
    } catch {
        throw new SecretBoxError("tamper", "Encrypted value failed authentication (wrong key, wrong record, or modified data)");
    }
}

export interface SecretBoxOptions {
    /** Names the record and column the secret belongs to; it must be the same on decrypt. */
    context?: string;
}

/** Encrypts `plaintext` under the active key. Throws `no_key` in production without a key. */
export function encryptSecret(plaintext: string, opts: SecretBoxOptions = {}): string {
    if (typeof plaintext !== "string") throw new SecretBoxError("malformed", "Only strings can be encrypted");
    const { keys, activeId } = getRing();
    const kek = keys.get(activeId)!;
    const ad = aad(activeId, opts.context ?? "");
    const dek = randomBytes(32);
    const data = gcmEncrypt(dek, Buffer.from(plaintext, "utf8"), ad);
    const wrapped = gcmEncrypt(kek, dek, ad);
    dek.fill(0);
    return [SECRET_BOX_PREFIX.slice(0, -1), activeId, b64u(wrapped.iv), b64u(wrapped.ct), b64u(wrapped.tag), b64u(data.iv), b64u(data.ct), b64u(data.tag)].join(".");
}

/** True when `value` has the ciphertext format. A plain value never does (the prefix is not something people type). */
export function isEncrypted(value: unknown): value is string {
    return typeof value === "string" && value.startsWith(SECRET_BOX_PREFIX) && value.split(".").length === 9;
}

interface Parsed {
    kid: string;
    wrapIv: Buffer;
    wrapped: Buffer;
    wrapTag: Buffer;
    iv: Buffer;
    ct: Buffer;
    tag: Buffer;
}

function parse(blob: string): Parsed {
    if (!isEncrypted(blob)) throw new SecretBoxError("malformed", "Not an encrypted value");
    const [, , kid, wrapIv, wrapped, wrapTag, iv, ct, tag] = blob.split(".");
    if (!KEY_ID_RE.test(kid)) throw new SecretBoxError("malformed", "Encrypted value has a bad key id");
    return { kid, wrapIv: unb64u(wrapIv), wrapped: unb64u(wrapped), wrapTag: unb64u(wrapTag), iv: unb64u(iv), ct: unb64u(ct), tag: unb64u(tag) };
}

/** The key id an encrypted value was written with, or null when it is not an encrypted value. */
export function keyIdOf(blob: unknown): string | null {
    if (!isEncrypted(blob)) return null;
    return blob.split(".")[2] || null;
}

/** Decrypts a value written by `encryptSecret`. Throws `malformed`, `unknown_key`, `tamper` or `no_key`. */
export function decryptSecret(blob: string, opts: SecretBoxOptions = {}): string {
    const p = parse(blob);
    const { keys } = getRing();
    const kek = keys.get(p.kid);
    if (!kek) throw new SecretBoxError("unknown_key", `No key "${p.kid}" is configured: it may have been removed before the rows were re-encrypted`);
    const ad = aad(p.kid, opts.context ?? "");
    const dek = gcmDecrypt(kek, p.wrapIv, p.wrapped, p.wrapTag, ad);
    try {
        if (dek.length !== 32) throw new SecretBoxError("malformed", "Encrypted value has a bad data key");
        return gcmDecrypt(dek, p.iv, p.ct, p.tag, ad).toString("utf8");
    } finally {
        dek.fill(0);
    }
}

/**
 * Decrypt-if-encrypted, pass-through-if-plain. Lets code read a column that holds a mix of old plaintext rows and
 * encrypted rows, so the data migration can be run later without a coordinated deploy. null and "" pass through.
 */
export function revealSecret<T extends string | null | undefined>(value: T, opts: SecretBoxOptions = {}): T | string {
    if (!isEncrypted(value)) return value;
    return decryptSecret(value, opts);
}

/**
 * Re-encrypts an encrypted value under the active key. Returns `{ value, changed: false }` when it already uses the
 * active key (nothing to do), so a rotation job can skip rows and be re-run safely. Plain values are encrypted too
 * (`changed: true`), which is how the SMTP password script uses it.
 */
export function reencryptSecret(blob: string, opts: SecretBoxOptions = {}): { value: string; changed: boolean } {
    const { activeId } = getRing();
    if (isEncrypted(blob) && keyIdOf(blob) === activeId) {
        // verify it still decrypts, so a corrupt row is reported instead of silently skipped
        decryptSecret(blob, opts);
        return { value: blob, changed: false };
    }
    const plain = isEncrypted(blob) ? decryptSecret(blob, opts) : blob;
    return { value: encryptSecret(plain, opts), changed: true };
}

// ── redaction for logs ───────────────────────────────────────────────────────────────────────────────────────────

const SENSITIVE_KEY = /(token|secret|password|passwd|pass$|authorization|cookie|verifier|code_challenge|client_secret|api[-_]?key|credential|^code$|^state$)/i;
const SECRET_PATTERNS: RegExp[] = [
    /gpsb\.v1\.[A-Za-z0-9_.-]+/g, // our own ciphertext
    /\bya29\.[A-Za-z0-9_\-.]+/g, // Google access token
    /\b1\/\/[A-Za-z0-9_\-.]{20,}/g, // Google refresh token
    /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
    /\bGOCSPX-[A-Za-z0-9_-]+/g, // Google client secret
    /([?&](?:code|state|access_token|refresh_token|client_secret|code_verifier)=)[^&\s"']+/gi,
];

export const REDACTED = "[redacted]";

/** Masks token-shaped substrings in a string. */
export function redactString(input: string): string {
    let out = input;
    for (const re of SECRET_PATTERNS) out = out.replace(re, (m, g1) => (typeof g1 === "string" && m.startsWith(g1) ? `${g1}${REDACTED}` : REDACTED));
    return out;
}

/**
 * Deep copy of `value` that is safe to log: values under keys that look secret are replaced, strings are scrubbed
 * for token shapes, Errors keep name and (scrubbed) message but not their cause chain or response bodies.
 */
export function redactSecrets(value: unknown, depth = 0): unknown {
    if (value == null) return value;
    if (typeof value === "string") return redactString(value);
    if (typeof value !== "object") return value;
    if (depth > 6) return "[truncated]";
    if (value instanceof Error) return { name: value.name, message: redactString(value.message), ...(typeof (value as any).code === "string" ? { code: (value as any).code } : {}) };
    if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactSecrets(v, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = SENSITIVE_KEY.test(k) && v != null && typeof v !== "boolean" ? REDACTED : redactSecrets(v, depth + 1);
    }
    return out;
}

/** The context an `email_accounts.smtp_pass_encrypted` value is bound to (used by the readers and by scripts/encrypt-smtp-passwords.mjs). */
export function smtpPassContext(accountId: string): string {
    return `email_accounts/${accountId}/smtp_pass`;
}
