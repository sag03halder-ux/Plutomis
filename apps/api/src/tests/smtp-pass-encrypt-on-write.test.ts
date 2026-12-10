/**
 * SMTP_PASS_ENCRYPT_ON_WRITE: the writers of email_accounts.smtp_pass_encrypted (connect, settings update) store a ciphertext bound to
 * smtpPassContext(<account id>) when the flag is on and plaintext when it is off; the flag never lets an ephemeral key encrypt anything;
 * every reader decrypts mixed rows and fails loudly on a tampered or moved ciphertext. The real database is in
 * smtp-pass-encrypt-realdb.test.ts.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
    queryOne: vi.fn(),
    execute: vi.fn(),
    query: vi.fn(),
    transports: [] as any[],
    imapConfigs: [] as any[],
}));

vi.mock("@plutomis/db", () => ({ queryOne: h.queryOne, execute: h.execute, query: h.query, getPool: vi.fn(() => ({})) }));
vi.mock("nodemailer", () => ({
    default: {
        createTransport: (cfg: any) => {
            h.transports.push(cfg);
            return { verify: async () => true, sendMail: async () => ({ messageId: "m" }) };
        },
    },
}));
vi.mock("imap", () => ({
    default: class FakeImap {
        handlers: Record<string, (...a: any[]) => void> = {};
        constructor(cfg: any) {
            h.imapConfigs.push(cfg);
        }
        once(ev: string, cb: (...a: any[]) => void) {
            this.handlers[ev] = cb;
        }
        connect() {
            setTimeout(() => this.handlers.ready?.(), 0);
        }
        openBox(_n: string, _ro: boolean, cb: (e: Error) => void) {
            cb(new Error("stop here"));
        }
        search(_c: unknown, cb: (e: Error) => void) {
            cb(new Error("stop here"));
        }
        end() {}
    },
}));

import { SecretBoxError, decryptSecret, encryptSecret, isEncrypted, resetSecretBoxForTests, revealSecret, smtpPassContext } from "../lib/secret-box.js";
import { SMTP_PASS_COLUMN_MAX, SmtpPassSealError, sealSmtpPass, smtpPassEncryptOnWrite } from "../lib/smtp-pass-store.js";
import { connectSmtpAccount } from "../services/connect-smtp-account.service.js";
import { updateEmailAccountSettings } from "../services/update-email-account-settings.service.js";
import { buildTransporter, getAccountEmailExtras, saveToIMAPSentFolder } from "../services/send-email.service.js";
import { imapFetch } from "../services/inbox/email/providers/imap.js";
import { runCronCheckEmailRepliesJob } from "../queues/cron-check-email-replies.job.js";

const ENV = { ...process.env };
const KEY = randomBytes(32).toString("base64");
const PW = "Pa$$w0rd-of-the-mailbox";
const WS = "11111111-1111-4111-8111-111111111111";
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function realKeys() {
    process.env.APP_ENCRYPTION_KEYS = JSON.stringify({ k1: KEY });
    process.env.APP_ENCRYPTION_ACTIVE_KEY_ID = "k1";
    resetSecretBoxForTests();
}
const flag = (on: boolean) => {
    if (on) process.env.SMTP_PASS_ENCRYPT_ON_WRITE = "true";
    else delete process.env.SMTP_PASS_ENCRYPT_ON_WRITE;
};
const errCode = (fn: () => unknown) => {
    try {
        fn();
    } catch (e: any) {
        return e?.code ?? `other:${e?.message}`;
    }
    return "no error";
};

beforeEach(() => {
    delete process.env.APP_ENCRYPTION_KEYS;
    delete process.env.APP_ENCRYPTION_ACTIVE_KEY_ID;
    delete process.env.SMTP_PASS_ENCRYPT_ON_WRITE;
    resetSecretBoxForTests();
    h.queryOne.mockReset();
    h.execute.mockReset();
    h.query.mockReset();
    h.transports.length = 0;
    h.imapConfigs.length = 0;
    log.error.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
    process.env = { ...ENV };
    resetSecretBoxForTests();
    vi.restoreAllMocks();
});

describe("the flag", () => {
    it("is off unless the value is exactly true", () => {
        expect(smtpPassEncryptOnWrite()).toBe(false);
        for (const v of ["", "1", "TRUE", "yes", "false", "on"]) {
            process.env.SMTP_PASS_ENCRYPT_ON_WRITE = v;
            expect(smtpPassEncryptOnWrite()).toBe(false);
        }
        process.env.SMTP_PASS_ENCRYPT_ON_WRITE = "true";
        expect(smtpPassEncryptOnWrite()).toBe(true);
    });

    it("off: the password comes back untouched, with or without a key ring (today's behaviour)", () => {
        expect(sealSmtpPass("acc-1", PW)).toBe(PW);
        realKeys();
        expect(sealSmtpPass("acc-1", PW)).toBe(PW);
        expect(isEncrypted(sealSmtpPass("acc-1", PW))).toBe(false);
    });
});

describe("sealSmtpPass with the flag on", () => {
    beforeEach(() => {
        flag(true);
        realKeys();
    });

    it("returns a ciphertext with no plaintext in it, that the readers' context opens", () => {
        const stored = sealSmtpPass("acc-1", PW);
        expect(isEncrypted(stored)).toBe(true);
        expect(stored).not.toContain(PW);
        expect(stored.length).toBeLessThanOrEqual(SMTP_PASS_COLUMN_MAX);
        expect(revealSecret(stored, { context: smtpPassContext("acc-1") })).toBe(PW);
        expect(sealSmtpPass("acc-1", PW)).not.toBe(stored); // fresh data key and IV every time
    });

    it("a ciphertext moved to another account fails loudly (wrong context)", () => {
        const stored = sealSmtpPass("acc-1", PW);
        expect(errCode(() => revealSecret(stored, { context: smtpPassContext("acc-2") }))).toBe("tamper");
        expect(errCode(() => revealSecret(stored))).toBe("tamper");
    });

    it("a modified ciphertext fails loudly, wherever the bit is flipped", () => {
        const parts = sealSmtpPass("acc-1", PW).split(".");
        for (const i of [3, 4, 5, 6, 7, 8]) {
            const copy = [...parts];
            const raw = Buffer.from(copy[i], "base64url");
            raw[0] ^= 1;
            copy[i] = raw.toString("base64url");
            expect(errCode(() => revealSecret(copy.join("."), { context: smtpPassContext("acc-1") })), `part ${i}`).toBe("tamper");
        }
    });

    it("refuses an empty account id (it would bind the value to a context no reader uses)", () => {
        expect(errCode(() => sealSmtpPass("", PW, log))).toBe("encrypt_failed");
    });

    it("refuses a password whose ciphertext does not fit the VARCHAR(1000) column", () => {
        expect(() => sealSmtpPass("acc-1", "x".repeat(500))).not.toThrow();
        expect(errCode(() => sealSmtpPass("acc-1", "x".repeat(900), log))).toBe("too_long");
        expect(log.error).toHaveBeenCalled();
    });
});

describe("no ephemeral key, ever", () => {
    beforeEach(() => flag(true));

    for (const nodeEnv of ["production", "test", "development", undefined]) {
        it(`refuses with no key ring (NODE_ENV=${nodeEnv}), logs loudly, and nothing is encrypted`, () => {
            if (nodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = nodeEnv;
            resetSecretBoxForTests();
            let thrown: any;
            try {
                sealSmtpPass("acc-1", PW, log);
            } catch (e) {
                thrown = e;
            }
            expect(thrown).toBeInstanceOf(SmtpPassSealError);
            expect(thrown.code).toBe("encryption_unavailable");
            expect(thrown.message).not.toContain(PW);
            expect(log.error).toHaveBeenCalledTimes(1);
            expect(JSON.stringify(log.error.mock.calls)).not.toContain(PW);
            expect((console.error as any).mock.calls.length).toBeGreaterThan(0);
        });
    }

    it("never even starts the ephemeral key in non-production (the dev key would have been generated by encryptSecret)", () => {
        process.env.NODE_ENV = "test";
        resetSecretBoxForTests();
        expect(() => sealSmtpPass("acc-1", PW)).toThrow(SmtpPassSealError);
        expect((console.warn as any).mock.calls.length).toBe(0); // secret-box warns when it generates the ephemeral key
    });

    it("refuses an invalid key ring instead of falling back", () => {
        process.env.APP_ENCRYPTION_KEYS = "{not json";
        resetSecretBoxForTests();
        expect(errCode(() => sealSmtpPass("acc-1", PW, log))).toBe("encryption_unavailable");
        process.env.APP_ENCRYPTION_KEYS = JSON.stringify({ k1: "c2hvcnQ=" });
        resetSecretBoxForTests();
        expect(errCode(() => sealSmtpPass("acc-1", PW, log))).toBe("encryption_unavailable");
    });
});

describe("connectSmtpAccount (writer)", () => {
    const connectInput = { workspace_id: WS, user_id: "u1", email: "me@mail.example", smtp_host: "smtp.mail.example", smtp_user: "me", smtp_pass: PW };

    it("INSERT, flag off: the password is stored as typed (unchanged)", async () => {
        h.queryOne.mockResolvedValue(null);
        h.execute.mockResolvedValue({ insertId: 0 });
        const res: any = await connectSmtpAccount({}, connectInput, log);
        expect(res.success).toBe(true);
        const [sql, params] = h.execute.mock.calls[0];
        expect(sql).toContain("INSERT INTO email_accounts");
        expect(params[10]).toBe(PW);
    });

    it("INSERT, flag on: the stored value is a ciphertext bound to the id that is inserted", async () => {
        flag(true);
        realKeys();
        h.queryOne.mockResolvedValue(null);
        h.execute.mockResolvedValue({ insertId: 0 });
        const res: any = await connectSmtpAccount({}, connectInput, log);
        expect(res.success).toBe(true);
        const [sql, params] = h.execute.mock.calls[0];
        expect(sql).toContain("INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_encrypted,");
        const id = params[0];
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
        expect(isEncrypted(params[10])).toBe(true);
        expect(JSON.stringify(params)).not.toContain(PW);
        expect(decryptSecret(params[10], { context: smtpPassContext(id) })).toBe(PW);
        expect(errCode(() => decryptSecret(params[10], { context: smtpPassContext("another-id") }))).toBe("tamper");
    });

    it("UPDATE of an existing account, flag off then on", async () => {
        h.queryOne.mockResolvedValue({ id: "acc-existing", workspace_id: WS });
        h.execute.mockResolvedValue({ affectedRows: 1 });
        await connectSmtpAccount({}, connectInput, log);
        expect(h.execute.mock.calls[0][1][4]).toBe(PW);

        h.execute.mockClear();
        flag(true);
        realKeys();
        await connectSmtpAccount({}, connectInput, log);
        const [sql, params] = h.execute.mock.calls[0];
        expect(sql).toContain("UPDATE email_accounts SET");
        expect(params[4]).not.toBe(PW);
        expect(decryptSecret(params[4], { context: smtpPassContext("acc-existing") })).toBe(PW);
        expect(params[params.length - 1]).toBe("acc-existing");
    });

    it("flag on and no key: nothing is written, the caller gets a failure that names the cause", async () => {
        flag(true);
        for (const existing of [null, { id: "acc-existing", workspace_id: WS }]) {
            h.queryOne.mockResolvedValue(existing);
            h.execute.mockClear();
            const res: any = await connectSmtpAccount({}, connectInput, log);
            expect(res.success).toBe(false);
            expect(res.error).toContain("APP_ENCRYPTION_KEYS");
            expect(h.execute).not.toHaveBeenCalled();
            expect(JSON.stringify(res)).not.toContain(PW);
        }
    });
});

describe("updateEmailAccountSettings (writer)", () => {
    const ROW = { id: "acc-1", workspace_id: WS, warmup_enabled: 0, status: "active" };
    beforeEach(() => {
        h.queryOne.mockResolvedValue(ROW);
        h.execute.mockResolvedValue({ affectedRows: 1 });
    });

    it("flag off: the statement is exactly as before (it targets `smtp_pass`, a column email_accounts does not have)", async () => {
        await updateEmailAccountSettings({}, { id: "acc-1", workspace_id: WS, smtp_pass: PW }, log);
        const [sql, params] = h.execute.mock.calls[0];
        expect(sql).toContain("smtp_pass = ?");
        expect(sql).not.toContain("smtp_pass_encrypted");
        expect(params).toContain(PW);
    });

    it("flag on: the password goes to smtp_pass_encrypted, encrypted for this account", async () => {
        flag(true);
        realKeys();
        await updateEmailAccountSettings({}, { id: "acc-1", workspace_id: WS, smtp_pass: PW, daily_limit: 20 }, log);
        const [sql, params] = h.execute.mock.calls[0];
        expect(sql).toContain("smtp_pass_encrypted = ?");
        expect(sql).not.toMatch(/smtp_pass = \?/);
        expect(params).not.toContain(PW);
        const stored = params.find((p: unknown) => isEncrypted(p));
        expect(decryptSecret(stored, { context: smtpPassContext("acc-1") })).toBe(PW);
        // placeholders and values stay aligned: the encrypted value sits where its placeholder is
        const setPart = sql.split(" WHERE ")[0].replace("UPDATE email_accounts SET ", "").split(", ");
        expect(setPart[params.indexOf(stored)]).toBe("smtp_pass_encrypted = ?");
    });

    it("flag on and no key: refused, nothing written", async () => {
        flag(true);
        const res: any = await updateEmailAccountSettings({}, { id: "acc-1", workspace_id: WS, smtp_pass: PW }, log);
        expect(res.success).toBe(false);
        expect(h.execute).not.toHaveBeenCalled();
    });

    it("a change that carries no password does not need a key even with the flag on", async () => {
        flag(true);
        const res: any = await updateEmailAccountSettings({}, { id: "acc-1", workspace_id: WS, daily_limit: 20 }, log);
        expect(res.success).toBe(true);
        expect(h.execute).toHaveBeenCalledTimes(1);
    });
});

describe("readers keep working for mixed rows, and fail loudly on a bad row", () => {
    // The flag is off here on purpose: readers do not depend on it. Rows are built the way the writers build them.
    const rowWith = (id: string, value: string | null) => ({ id, workspace_id: WS, provider: "smtp", email_address: "me@mail.example", name: "Me", smtp_host: "smtp.mail.example", smtp_port: 587, smtp_user: "me", smtp_pass_encrypted: value, imap_host: "imap.mail.example", imap_port: 993, imap_secure: 1, status: "active" });
    const plainRow = () => rowWith("acc-plain", PW);
    const encRow = () => rowWith("acc-enc", encryptSecret(PW, { context: smtpPassContext("acc-enc") }));

    beforeEach(realKeys);

    it("send-email: getAccountEmailExtras and buildTransporter", () => {
        for (const row of [plainRow(), encRow()]) {
            expect(getAccountEmailExtras(row).smtpPass).toBe(PW);
            h.transports.length = 0;
            buildTransporter(row);
            expect(h.transports[0].auth.pass).toBe(PW);
        }
        expect(getAccountEmailExtras(rowWith("a", null)).smtpPass).toBe("");
    });

    it("send-email: a moved or modified ciphertext throws instead of sending with a wrong password", () => {
        const moved = { ...encRow(), id: "acc-other" };
        expect(() => getAccountEmailExtras(moved)).toThrow(SecretBoxError);
        const tampered = encRow();
        tampered.smtp_pass_encrypted = tampered.smtp_pass_encrypted!.slice(0, -2) + (tampered.smtp_pass_encrypted!.endsWith("AA") ? "BB" : "AA");
        expect(() => buildTransporter(tampered)).toThrow(SecretBoxError);
    });

    it("connect refresh: logs in with the decrypted password for both forms", async () => {
        for (const row of [plainRow(), encRow()]) {
            h.queryOne.mockResolvedValue(row);
            h.execute.mockResolvedValue({ affectedRows: 1 });
            h.transports.length = 0;
            h.imapConfigs.length = 0;
            const res: any = await connectSmtpAccount({}, { id: row.id, is_refresh: true, workspace_id: WS }, log);
            expect(res.success).toBe(true);
            expect(h.transports[0].auth.pass).toBe(PW);
            expect(h.imapConfigs[0].password).toBe(PW);
        }
    });

    it("connect refresh: a tampered row rejects, it does not mark the account or log in with garbage", async () => {
        h.queryOne.mockResolvedValue({ ...encRow(), id: "acc-moved" });
        await expect(connectSmtpAccount({}, { id: "acc-moved", is_refresh: true, workspace_id: WS }, log)).rejects.toThrow(SecretBoxError);
        expect(h.execute).not.toHaveBeenCalled();
        expect(h.transports.length).toBe(0);
    });

    it("send-email IMAP sent-copy (saveToIMAPSentFolder / buildImapConnection): decrypts both forms, throws for a moved ciphertext", async () => {
        const mail = { from: "me@mail.example", to: "you@mail.example", subject: "s", text: "t" };
        for (const row of [plainRow(), encRow()]) {
            h.imapConfigs.length = 0;
            await saveToIMAPSentFolder(row, mail).catch(() => {}); // the fake server stops at openBox; only the login config matters
            expect(h.imapConfigs[0].password).toBe(PW);
        }
        await expect(saveToIMAPSentFolder({ ...encRow(), id: "acc-moved" }, mail)).rejects.toThrow(SecretBoxError);
    });

    it("inbox IMAP provider (imapFetch): decrypts both forms, throws for a moved ciphertext", async () => {
        for (const row of [plainRow(), encRow()]) {
            h.imapConfigs.length = 0;
            await imapFetch(row, { since: new Date(), limit: 5 }).catch(() => {});
            expect(h.imapConfigs[0].password).toBe(PW);
        }
        await expect(imapFetch({ ...encRow(), id: "acc-moved" }, { since: new Date(), limit: 5 })).rejects.toThrow(SecretBoxError);
    });

    it("reply-check cron: decrypts both forms; a bad row is logged and counted, the other accounts still run", async () => {
        h.query.mockResolvedValue([plainRow(), encRow(), { ...encRow(), id: "acc-moved" }]);
        h.execute.mockResolvedValue({ affectedRows: 1 });
        const cronLog = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const res: any = await runCronCheckEmailRepliesJob({}, undefined, cronLog, { dryRun: true });
        expect(h.imapConfigs.map((c) => c.password)).toEqual([PW, PW]);
        expect(res.errors).toBeGreaterThanOrEqual(1);
        expect(cronLog.error).toHaveBeenCalled();
    });
});

describe("guard: no code path reads or writes the column outside the secret box", () => {
    const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");
    const files: string[] = [];
    (function walk(dir: string) {
        for (const name of readdirSync(dir)) {
            const full = join(dir, name);
            if (statSync(full).isDirectory()) {
                if (name !== "tests" && name !== "node_modules") walk(full);
            } else if (/\.(ts|mjs|js)$/.test(name)) files.push(full);
        }
    })(srcDir);

    it("every property read of smtp_pass_encrypted goes through revealSecret with smtpPassContext(<row>.id)", () => {
        const bad: string[] = [];
        let reads = 0;
        for (const f of files) {
            readFileSync(f, "utf8").split("\n").forEach((line, i) => {
                if (!/\.smtp_pass_encrypted\b/.test(line)) return;
                if (/^\s*(\/\/|\/\*|\*)/.test(line) || line.includes('"*.smtp_pass_encrypted"')) return; // comments, and the log redaction path list
                reads++;
                if (!/revealSecret\(\s*(\w+)\.smtp_pass_encrypted,\s*\{\s*context:\s*smtpPassContext\(\1\.id\)\s*\}\s*\)/.test(line)) bad.push(`${f}:${i + 1}`);
            });
        }
        expect(reads).toBeGreaterThanOrEqual(5);
        expect(bad).toEqual([]);
    });

    it("every file whose SQL writes smtp_pass_encrypted uses sealSmtpPass", () => {
        const writers = files.filter((f) => {
            const s = readFileSync(f, "utf8");
            // any SQL that inserts or assigns the column, or builds an UPDATE of email_accounts dynamically
            return /INSERT INTO email_accounts[^`"]*smtp_pass_encrypted|smtp_pass_encrypted\s*=\s*\?|UPDATE email_accounts SET \$\{/.test(s);
        });
        expect(writers.length).toBeGreaterThanOrEqual(2);
        for (const f of writers) expect(readFileSync(f, "utf8"), f).toContain("sealSmtpPass(");
    });
});
