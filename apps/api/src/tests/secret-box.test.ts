/** Envelope encryption: round trip, record binding, tamper detection, rotation, production refusal, redaction. */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    SecretBoxError, canEncryptSecrets, decryptSecret, encryptSecret, isEncrypted, isSecretBoxConfigured, keyIdOf, redactSecrets, redactString,
    resetSecretBoxForTests, reencryptSecret, revealSecret,
} from "../lib/secret-box.js";

const key = () => randomBytes(32).toString("base64");
const ENV = { ...process.env };

function useKeys(map: Record<string, string>, active?: string) {
    process.env.APP_ENCRYPTION_KEYS = JSON.stringify(map);
    if (active) process.env.APP_ENCRYPTION_ACTIVE_KEY_ID = active;
    else delete process.env.APP_ENCRYPTION_ACTIVE_KEY_ID;
    resetSecretBoxForTests();
}

beforeEach(() => {
    delete process.env.APP_ENCRYPTION_KEYS;
    delete process.env.APP_ENCRYPTION_ACTIVE_KEY_ID;
    resetSecretBoxForTests();
});
afterEach(() => {
    process.env = { ...ENV };
    resetSecretBoxForTests();
    vi.restoreAllMocks();
});

const codeOf = (fn: () => unknown) => {
    try { fn(); } catch (e: any) { return e instanceof SecretBoxError ? e.code : `other:${e?.message}`; }
    return "no error";
};

describe("secret-box", () => {
    it("round trips, with a different ciphertext every time, and never contains the plaintext", () => {
        useKeys({ k1: key() });
        const a = encryptSecret("1//refresh-token-value");
        const b = encryptSecret("1//refresh-token-value");
        expect(a).not.toBe(b);
        expect(a).not.toContain("refresh-token-value");
        expect(a.startsWith("gpsb.v1.k1.")).toBe(true);
        expect(decryptSecret(a)).toBe("1//refresh-token-value");
        expect(decryptSecret(encryptSecret("héllo ✓ ünïcode"))).toBe("héllo ✓ ünïcode");
        expect(decryptSecret(encryptSecret(""))).toBe("");
        expect(keyIdOf(a)).toBe("k1");
    });

    it("binds a ciphertext to its context: another row or column cannot decrypt it", () => {
        useKeys({ k1: key() });
        const blob = encryptSecret("tok", { context: "calendar_connections/c1/refresh" });
        expect(decryptSecret(blob, { context: "calendar_connections/c1/refresh" })).toBe("tok");
        expect(codeOf(() => decryptSecret(blob, { context: "calendar_connections/c2/refresh" }))).toBe("tamper");
        expect(codeOf(() => decryptSecret(blob, { context: "calendar_connections/c1/access" }))).toBe("tamper");
        expect(codeOf(() => decryptSecret(blob))).toBe("tamper");
    });

    it("detects a change to any part of the stored value", () => {
        useKeys({ k1: key() });
        const blob = encryptSecret("super-secret");
        const parts = blob.split(".");
        // parts: gpsb v1 kid wrapIv wrapped wrapTag iv ct tag
        for (let i = 3; i < parts.length; i++) {
            const buf = Buffer.from(parts[i], "base64url");
            buf[0] ^= 1;
            const mutated = [...parts];
            mutated[i] = buf.toString("base64url");
            expect(codeOf(() => decryptSecret(mutated.join(".")))).toBe("tamper");
        }
        // truncation of a part (wrong IV or tag length) is "malformed"
        const short = [...parts];
        short[6] = short[6].slice(0, 4);
        expect(codeOf(() => decryptSecret(short.join(".")))).toBe("malformed");
        expect(codeOf(() => decryptSecret("not encrypted"))).toBe("malformed");
        expect(codeOf(() => decryptSecret(`${blob}.extra`))).toBe("malformed");
    });

    it("rejects a value written under a key that is not configured, and a different key with the same id", () => {
        useKeys({ k1: key() });
        const blob = encryptSecret("x");
        useKeys({ k2: key() });
        expect(codeOf(() => decryptSecret(blob))).toBe("unknown_key");
        useKeys({ k1: key() });
        expect(codeOf(() => decryptSecret(blob))).toBe("tamper");
    });

    it("rotates: old rows stay readable, new rows use the active key, reencrypt moves them and is a no-op afterwards", () => {
        const k1 = key();
        const k2 = key();
        useKeys({ k1 });
        const old = encryptSecret("v", { context: "ctx" });
        useKeys({ k1, k2 }, "k2");
        expect(decryptSecret(old, { context: "ctx" })).toBe("v");
        expect(keyIdOf(encryptSecret("n"))).toBe("k2");
        const moved = reencryptSecret(old, { context: "ctx" });
        expect(moved.changed).toBe(true);
        expect(keyIdOf(moved.value)).toBe("k2");
        expect(reencryptSecret(moved.value, { context: "ctx" })).toEqual({ value: moved.value, changed: false });
        // the old key can now be removed
        useKeys({ k2 });
        expect(decryptSecret(moved.value, { context: "ctx" })).toBe("v");
        expect(codeOf(() => decryptSecret(old, { context: "ctx" }))).toBe("unknown_key");
        // a plain value is encrypted by reencrypt
        const fromPlain = reencryptSecret("plain-pw", { context: "ctx" });
        expect(fromPlain.changed).toBe(true);
        expect(decryptSecret(fromPlain.value, { context: "ctx" })).toBe("plain-pw");
    });

    it("reencrypt reports a corrupt row on the active key instead of skipping it", () => {
        useKeys({ k1: key() });
        const parts = encryptSecret("v").split(".");
        parts[7] = Buffer.from("garbage-garbage").toString("base64url");
        expect(codeOf(() => reencryptSecret(parts.join(".")))).toBe("tamper");
    });

    it("revealSecret passes plain values through and decrypts encrypted ones", () => {
        useKeys({ k1: key() });
        expect(revealSecret("plain-password")).toBe("plain-password");
        expect(revealSecret(null)).toBeNull();
        expect(revealSecret("")).toBe("");
        expect(revealSecret(encryptSecret("hidden"))).toBe("hidden");
        expect(isEncrypted("gpsb.v1.k1.a.b.c")).toBe(false);
        expect(isEncrypted("hunter2")).toBe(false);
    });

    it("validates the configuration", () => {
        process.env.APP_ENCRYPTION_KEYS = "{not json";
        resetSecretBoxForTests();
        expect(codeOf(() => encryptSecret("x"))).toBe("bad_config");
        expect(isSecretBoxConfigured()).toBe(false);
        process.env.APP_ENCRYPTION_KEYS = JSON.stringify({ k1: Buffer.from("short").toString("base64") });
        resetSecretBoxForTests();
        expect(codeOf(() => encryptSecret("x"))).toBe("bad_config");
        useKeys({ a: key(), b: key() });
        expect(codeOf(() => encryptSecret("x"))).toBe("bad_config"); // two keys, no active id
        useKeys({ a: key(), b: key() }, "zzz");
        expect(codeOf(() => encryptSecret("x"))).toBe("bad_config");
        useKeys({ "bad id!": key() });
        expect(codeOf(() => encryptSecret("x"))).toBe("bad_config");
        useKeys({ only: key() }); // a single key needs no active id
        expect(isSecretBoxConfigured()).toBe(true);
        expect(keyIdOf(encryptSecret("x"))).toBe("only");
    });

    it("uses a loud ephemeral key in development and test", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        expect(isSecretBoxConfigured()).toBe(false);
        expect(canEncryptSecrets()).toBe(true);
        const blob = encryptSecret("dev-token");
        expect(decryptSecret(blob)).toBe("dev-token");
        encryptSecret("again");
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toMatch(/EPHEMERAL/);
    });

    it("refuses to encrypt or decrypt in production without a key", () => {
        process.env.NODE_ENV = "production";
        resetSecretBoxForTests();
        expect(canEncryptSecrets()).toBe(false);
        expect(codeOf(() => encryptSecret("tok"))).toBe("no_key");
        expect(codeOf(() => decryptSecret("gpsb.v1.k1.a.b.c.d.e.f"))).toBe("no_key");
        // plain pass-through still works (SMTP passwords stay readable before the migration)
        expect(revealSecret("plain")).toBe("plain");
    });
});

describe("redaction", () => {
    it("masks token shapes in strings", () => {
        const s = redactString("failed with Bearer ya29.a0AbCdEf-ghi and 1//0gAbCdEfGhIjKlMnOpQrStUv then ?code=4/0Abc&state=xyz&x=1 and gpsb.v1.k1.a.b.c.d.e.f GOCSPX-abc_DEF");
        expect(s).not.toMatch(/ya29|0gAbCd|4\/0Abc|state=xyz|gpsb\.v1|GOCSPX/);
        expect(s).toContain("x=1");
    });

    it("masks values under sensitive keys, deeply, and does not mutate the input", () => {
        const input = {
            id: "c1",
            refresh_token: "1//abc",
            nested: { access_token: "ya29.zzz", Authorization: "Bearer q", ok: "fine", list: [{ client_secret: "s" }] },
            code_verifier: "v",
            hasToken: true,
        };
        const out: any = redactSecrets(input);
        expect(out.id).toBe("c1");
        expect(out.refresh_token).toBe("[redacted]");
        expect(out.nested.access_token).toBe("[redacted]");
        expect(out.nested.Authorization).toBe("[redacted]");
        expect(out.nested.ok).toBe("fine");
        expect(out.nested.list[0].client_secret).toBe("[redacted]");
        expect(out.code_verifier).toBe("[redacted]");
        expect(out.hasToken).toBe(true);
        expect(input.refresh_token).toBe("1//abc");
    });

    it("keeps an Error's name and scrubbed message only", () => {
        const err: any = new Error("boom Bearer ya29.secretsecret");
        err.cause = { token: "x" };
        err.response = { body: "event text" };
        const out: any = redactSecrets(err);
        expect(out).toEqual({ name: "Error", message: "boom Bearer [redacted]" });
    });
});
