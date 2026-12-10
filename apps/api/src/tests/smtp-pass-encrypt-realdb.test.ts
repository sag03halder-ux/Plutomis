/**
 * SMTP_PASS_ENCRYPT_ON_WRITE against a real MariaDB: what the writers (connect, settings update) leave in
 * email_accounts.smtp_pass_encrypted, what the readers make of it, and the one-off script over a mix of both.
 *
 * Skipped unless SMTP_PASS_TEST_DATABASE_URL points at a throwaway MariaDB that has the schema applied (see
 * docs/smtp-password-encryption.md). It writes rows into workspace ws-smtp-pass and runs scripts/encrypt-smtp-passwords.mjs with
 * --apply on that database: never point it at a real one. SMTP and IMAP are faked, nothing leaves the process.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const URL_ = process.env.SMTP_PASS_TEST_DATABASE_URL;

const seen = vi.hoisted(() => ({ pass: [] as string[] }));
vi.mock("nodemailer", () => ({
    default: {
        createTransport: (cfg: any) => {
            seen.pass.push(cfg.auth?.pass);
            return { verify: async () => true };
        },
    },
}));
vi.mock("imap", () => ({
    default: class FakeImap {
        h: Record<string, () => void> = {};
        once(ev: string, cb: () => void) {
            this.h[ev] = cb;
        }
        connect() {
            setTimeout(() => this.h.ready?.(), 0);
        }
        end() {}
    },
}));

describe.skipIf(!URL_)("smtp password encryption on a real database", () => {
    const WS = "ws-smtp-pass";
    const KEY = randomBytes(32).toString("base64");
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    let execute: any, query: any, closePool: any, box: any, connectSmtpAccount: any, updateEmailAccountSettings: any, getAccountEmailExtras: any;

    const useKey = () => {
        process.env.APP_ENCRYPTION_KEYS = JSON.stringify({ k1: KEY });
        process.env.APP_ENCRYPTION_ACTIVE_KEY_ID = "k1";
        box.resetSecretBoxForTests();
    };
    const noKey = () => {
        delete process.env.APP_ENCRYPTION_KEYS;
        delete process.env.APP_ENCRYPTION_ACTIVE_KEY_ID;
        box.resetSecretBoxForTests();
    };
    const flag = (on: boolean) => {
        if (on) process.env.SMTP_PASS_ENCRYPT_ON_WRITE = "true";
        else delete process.env.SMTP_PASS_ENCRYPT_ON_WRITE;
    };
    const row = async (email: string) => (await query(`SELECT * FROM email_accounts WHERE workspace_id = ? AND email_address = ?`, [WS, email]))[0];
    const input = (email: string, pw: string) => ({ workspace_id: WS, user_id: "u1", email, smtp_host: "smtp.mail.example", smtp_user: "me", smtp_pass: pw });

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        box = await import("../lib/secret-box.js");
        ({ connectSmtpAccount } = await import("../services/connect-smtp-account.service.js"));
        ({ updateEmailAccountSettings } = await import("../services/update-email-account-settings.service.js"));
        ({ getAccountEmailExtras } = await import("../services/send-email.service.js"));
        await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [WS, WS, "u-owner"]);
 }, 60_000);
    beforeEach(async () => {
        await execute(`DELETE FROM email_accounts WHERE workspace_id = ?`, [WS]);
        flag(false);
        useKey();
    });
    afterAll(async () => {
        await execute(`DELETE FROM email_accounts WHERE workspace_id = ?`, [WS]);
        await closePool?.();
    });

    it("flag off: connect stores the password as typed; flag on: a ciphertext bound to the row id with no plaintext in it", async () => {
        const plain = "plain-Pa$$-1";
        const secret = "secret-Pa$$-2";
        expect((await connectSmtpAccount({}, input("off@mail.example", plain), log)).success).toBe(true);
        flag(true);
        expect((await connectSmtpAccount({}, input("on@mail.example", secret), log)).success).toBe(true);

        const off = await row("off@mail.example");
        const on = await row("on@mail.example");
        expect(off.smtp_pass_encrypted).toBe(plain);
        expect(on.smtp_pass_encrypted).toMatch(/^gpsb\.v1\.k1\./);
        expect(on.smtp_pass_encrypted).not.toContain(secret);
        expect(box.revealSecret(on.smtp_pass_encrypted, { context: box.smtpPassContext(on.id) })).toBe(secret);
        expect(() => box.revealSecret(on.smtp_pass_encrypted, { context: box.smtpPassContext(off.id) })).toThrow();
        // a mixed table reads correctly through the send path
        expect(getAccountEmailExtras(off).smtpPass).toBe(plain);
        expect(getAccountEmailExtras(on).smtpPass).toBe(secret);
    });

    it("re-connecting an existing address rewrites the password in the current mode; refresh logs in with either form", async () => {
        await connectSmtpAccount({}, input("re@mail.example", "first-pw"), log);
        const id = (await row("re@mail.example")).id;
        flag(true);
        await connectSmtpAccount({}, input("re@mail.example", "second-pw"), log);
        let r = await row("re@mail.example");
        expect(r.id).toBe(id);
        expect(box.isEncrypted(r.smtp_pass_encrypted)).toBe(true);
        seen.pass.length = 0;
        expect((await connectSmtpAccount({}, { id, is_refresh: true, workspace_id: WS }, log)).success).toBe(true);
        expect(seen.pass).toEqual(["second-pw"]);
        flag(false);
        await connectSmtpAccount({}, input("re@mail.example", "third-pw"), log);
        r = await row("re@mail.example");
        expect(r.smtp_pass_encrypted).toBe("third-pw");
        seen.pass.length = 0;
        await connectSmtpAccount({}, { id, is_refresh: true, workspace_id: WS }, log);
        expect(seen.pass).toEqual(["third-pw"]);
    });

    it("flag on and no key: nothing is written (no row, and an existing password is not replaced)", async () => {
        flag(true);
        noKey();
        const res = await connectSmtpAccount({}, input("nokey@mail.example", "pw-no-key"), log);
        expect(res.success).toBe(false);
        expect(await row("nokey@mail.example")).toBeUndefined();
        flag(false);
        await connectSmtpAccount({}, input("keep@mail.example", "old-pw"), log);
        flag(true);
        const res2 = await connectSmtpAccount({}, input("keep@mail.example", "new-pw"), log);
        expect(res2.success).toBe(false);
        expect((await row("keep@mail.example")).smtp_pass_encrypted).toBe("old-pw");
    });

    it("a long password: 500 characters are stored encrypted, 900 are refused and nothing is written", async () => {
        flag(true);
        expect((await connectSmtpAccount({}, input("long@mail.example", "x".repeat(500)), log)).success).toBe(true);
        expect((await row("long@mail.example")).smtp_pass_encrypted.length).toBeLessThanOrEqual(1000);
        const res = await connectSmtpAccount({}, input("toolong@mail.example", "x".repeat(900)), log);
        expect(res.success).toBe(false);
        expect(await row("toolong@mail.example")).toBeUndefined();
    });

    it("settings update: flag on saves an encrypted password; flag off targets a column the table does not have (existing behaviour)", async () => {
        await connectSmtpAccount({}, input("set@mail.example", "orig-pw"), log);
        const id = (await row("set@mail.example")).id;
        flag(true);
        const ok = await updateEmailAccountSettings({}, { id, workspace_id: WS, smtp_pass: "changed-pw" }, log);
        expect(ok.success).toBe(true);
        const r = await row("set@mail.example");
        expect(box.revealSecret(r.smtp_pass_encrypted, { context: box.smtpPassContext(id) })).toBe("changed-pw");
        expect(JSON.stringify(ok)).not.toContain("changed-pw");
        flag(false);
        await expect(updateEmailAccountSettings({}, { id, workspace_id: WS, smtp_pass: "x" }, log)).rejects.toThrow(/smtp_pass/);
    });

    it("scripts/encrypt-smtp-passwords.mjs over rows the writers left: encrypts the plaintext ones, leaves the encrypted ones byte for byte, re-run is a no-op", async () => {
        await connectSmtpAccount({}, input("s1@mail.example", "script-pw-1"), log);
        flag(true);
        await connectSmtpAccount({}, input("s2@mail.example", "script-pw-2"), log);
        const before = await row("s2@mail.example");
        const script = fileURLToPath(new URL("../../scripts/encrypt-smtp-passwords.mjs", import.meta.url));
        const run = (args: string[]) =>
            JSON.parse(
                execFileSync(process.execPath, ["--import", "tsx", script, ...args], {
                    env: { ...process.env, DATABASE_URL: URL_ },
                    cwd: fileURLToPath(new URL("../..", import.meta.url)),
                })
                    .toString()
                    .split("\n")
                    .filter((l) => !l.startsWith("Dry run"))
                    .join("\n"),
            );
        const dry = run([]);
        expect(dry).toMatchObject({ mode: "dry-run", plaintext: 1, already_encrypted: 1, encrypted_now: 0 });
        expect((await row("s1@mail.example")).smtp_pass_encrypted).toBe("script-pw-1");
        const applied = run(["--apply"]);
        expect(applied).toMatchObject({ plaintext: 1, encrypted_now: 1, failed: 0 });
        const s1 = await row("s1@mail.example");
        // the script and the writers use one context: the reader opens what the script wrote
        expect(box.revealSecret(s1.smtp_pass_encrypted, { context: box.smtpPassContext(s1.id) })).toBe("script-pw-1");
        expect(getAccountEmailExtras(s1).smtpPass).toBe("script-pw-1");
        expect((await row("s2@mail.example")).smtp_pass_encrypted).toBe(before.smtp_pass_encrypted);
        expect(run(["--apply"])).toMatchObject({ plaintext: 0, encrypted_now: 0, already_encrypted: 2 });
    });
    it("the script's compare-and-set is byte exact: a case-only or trailing-space variant of the value it read is not overwritten", async () => {
        // The statement is taken from the script itself. utf8mb4_unicode_ci treats 'Abc' = 'abc' and 'abc' = 'abc ' as equal, so a plain `=`
        // would overwrite a password the user changed meanwhile to such a variant.
        const src = readFileSync(fileURLToPath(new URL("../../scripts/encrypt-smtp-passwords.mjs", import.meta.url)), "utf8");
        const sql = src.match(/pool\.execute\("(UPDATE email_accounts SET smtp_pass_encrypted = \? WHERE [^"]+)"/)?.[1];
        expect(sql).toContain("BINARY smtp_pass_encrypted = BINARY ?");
        const id = randomUUID();
        await execute(`INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, smtp_pass_encrypted) VALUES (?, ?, 'u1', 'n', 'smtp', ?, ?)`, [id, WS, `${id}@mail.example`, "Abc"]);
        const stored = async () => (await query(`SELECT smtp_pass_encrypted AS v FROM email_accounts WHERE id = ?`, [id]))[0].v;
        // the premise: under the column collation the variants really are equal
        const [eq] = await query(`SELECT COUNT(*) AS n FROM email_accounts WHERE id = ? AND smtp_pass_encrypted = ? AND smtp_pass_encrypted = ?`, [id, "abc", "Abc "]);
        expect(Number(eq.n)).toBe(1);
        // the script read "abc" or "Abc " but the row now holds "Abc": it must not match
        for (const readValue of ["abc", "ABC", "Abc ", "abc "]) {
            const res = await execute(sql, ["gpsb.v1.should-not-be-written", id, readValue]);
            expect(res.affectedRows, readValue).toBe(0);
            expect(await stored()).toBe("Abc");
        }
        // the exact value matches
        expect((await execute(sql, ["gpsb.v1.written", id, "Abc"])).affectedRows).toBe(1);
        expect(await stored()).toBe("gpsb.v1.written");
    });
});
