/**
 * Encrypt-on-write for `email_accounts.smtp_pass_encrypted` (the mailbox password people type in the connect dialog).
 *
 * Behind the flag `SMTP_PASS_ENCRYPT_ON_WRITE` (default OFF). Off, `sealSmtpPass` returns the password untouched, which is what
 * the writers always did. On, it returns a `gpsb.v1.` envelope bound to `smtpPassContext(accountId)`, the exact context every
 * reader passes to `revealSecret`, so a stored value is decryptable by the readers and by nothing else (not another row).
 *
 * Refusals (the caller must not write anything): with the flag on and no REAL key ring (`APP_ENCRYPTION_KEYS`), `sealSmtpPass`
 * throws `SmtpPassSealError("encryption_unavailable")` and logs loudly. It does not use `canEncryptSecrets()`: that is true
 * for the per-process ephemeral dev key, and a mailbox password encrypted with a key that disappears on restart is lost for
 * good. The rule here is stricter than the calendar store (which relies on NODE_ENV=production to refuse): a real key is
 * required whatever NODE_ENV says, so a staging box that forgot NODE_ENV cannot lose passwords either.
 *
 * Readers need no flag: `revealSecret` decrypts a `gpsb.v1.` value and passes a plain one through, so plain and encrypted rows
 * can be mixed, and turning the flag off again is safe.
 */
import { decryptSecret, encryptSecret, isSecretBoxConfigured, smtpPassContext } from "./secret-box.js";

/** The width of `email_accounts.smtp_pass_encrypted` (VARCHAR(1000)); the envelope is about 150 characters plus 4/3 of the password. */
export const SMTP_PASS_COLUMN_MAX = 1000;

export type SmtpPassSealErrorCode = "encryption_unavailable" | "too_long" | "encrypt_failed";

export class SmtpPassSealError extends Error {
    code: SmtpPassSealErrorCode;
    constructor(code: SmtpPassSealErrorCode, message: string) {
        super(message);
        this.name = "SmtpPassSealError";
        this.code = code;
    }
}

export interface SealLogger {
    error?: (obj: unknown, msg?: string) => void;
}

/** True only for the literal string "true", like the other default-off flags of this server. Read on every call. */
export function smtpPassEncryptOnWrite(): boolean {
    return process.env.SMTP_PASS_ENCRYPT_ON_WRITE === "true";
}

function shout(log: SealLogger | undefined, code: SmtpPassSealErrorCode, message: string) {
    const text = `[SMTP_PASS_ENCRYPT] ${message} (code=${code})`;
    // Never include the password, the account id or any value: the code and the message only.
    if (typeof log?.error === "function") log.error({ code }, text);
    // eslint-disable-next-line no-console
    console.error(`\n!!! ${text} !!!\n`);
}

/**
 * The value to store in `smtp_pass_encrypted` for account `accountId`.
 * Flag off: `plaintext` unchanged. Flag on: the envelope, or a thrown `SmtpPassSealError` (nothing must be written then).
 */
export function sealSmtpPass(accountId: string, plaintext: string, log?: SealLogger): string {
    if (!smtpPassEncryptOnWrite()) return plaintext;
    if (typeof accountId !== "string" || accountId === "") {
        // an empty id would bind the ciphertext to a context no reader uses
        shout(log, "encrypt_failed", "Refusing to encrypt a mailbox password without an account id");
        throw new SmtpPassSealError("encrypt_failed", "Could not store the password securely.");
    }
    if (!isSecretBoxConfigured()) {
        shout(
            log,
            "encryption_unavailable",
            "SMTP_PASS_ENCRYPT_ON_WRITE is on but no valid APP_ENCRYPTION_KEYS key ring is configured: refusing to store the mailbox password (an ephemeral key would make it unreadable after a restart)",
        );
        throw new SmtpPassSealError("encryption_unavailable", "Password encryption is not configured on this server, so the mailbox cannot be saved. Ask the administrator to set APP_ENCRYPTION_KEYS.");
    }
    const opts = { context: smtpPassContext(accountId) };
    let blob: string;
    try {
        blob = encryptSecret(plaintext, opts);
        // Read it back before it is stored: a value that does not round trip must never reach the database.
        if (decryptSecret(blob, opts) !== plaintext) throw new Error("round trip mismatch");
    } catch (err) {
        shout(log, "encrypt_failed", `Encrypting a mailbox password failed (${err instanceof Error ? err.name : "error"})`);
        throw new SmtpPassSealError("encrypt_failed", "Could not store the password securely.");
    }
    if (blob.length > SMTP_PASS_COLUMN_MAX) {
        shout(log, "too_long", "The encrypted mailbox password does not fit the smtp_pass_encrypted column");
        throw new SmtpPassSealError("too_long", "That password is too long to store. Use a shorter one.");
    }
    return blob;
}
