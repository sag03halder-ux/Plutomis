import Imap from "imap";
import { revealSecret, smtpPassContext } from "../lib/secret-box.js";
import { SmtpPassSealError, sealSmtpPass } from "../lib/smtp-pass-store.js";
import { randomUUID } from "node:crypto";
import { execute, queryOne } from "@plutomis/db";
import nodemailer from "nodemailer";
function smtpSettingsFromAccount(account) {
    const settings = account.settings_json ? JSON.parse(account.settings_json) : {};
    return {
        fromName: typeof settings.fromName === "string" ? settings.fromName : undefined,
        fromEmail: typeof settings.fromEmail === "string" ? settings.fromEmail : account.email_address,
        smtpPass: revealSecret(account.smtp_pass_encrypted, { context: smtpPassContext(account.id) }) || "",
    };
}
// Derive common IMAP defaults from email domain (v1 parity: auto-populate for Gmail/Outlook/legacy domains)
function deriveImapDefaults(email) {
    if (!email)
        return null;
    const at = email.lastIndexOf("@");
    if (at === -1)
        return null;
    const domain = email.slice(at + 1).toLowerCase();
    if (domain === "gmail.com" || domain === "googlemail.com") {
        return { imapHost: "imap.gmail.com", imapPort: 993, imapSecure: true };
    }
    if (domain === "outlook.com" || domain === "hotmail.com" || domain === "live.com" || domain === "msn.com") {
        return { imapHost: "outlook.office365.com", imapPort: 993, imapSecure: true };
    }
    if (domain === "yahoo.com" || domain === "ymail.com" || domain === "rocketmail.com") {
        return { imapHost: "imap.mail.yahoo.com", imapPort: 993, imapSecure: true };
    }
    return null;
}
async function testSmtpConnection(settings) {
    try {
        const transporter = nodemailer.createTransport({
            host: settings.host,
            port: settings.port,
            secure: settings.secure,
            auth: { user: settings.user, pass: settings.pass },
        });
        await transporter.verify();
        return { success: true, connected: true };
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { success: true, connected: false, error: msg };
    }
}
async function testImapConnection(settings: { host: string; port: number; secure: boolean; user: string; password: string }): Promise<{ skipped: boolean; connected?: boolean; error?: string }> {
    if (!settings.host || !settings.port || !settings.user || !settings.password) {
        return { skipped: true };
    }
    return new Promise((resolve) => {
        try {
            const imap = new Imap({
                user: settings.user,
                password: settings.password,
                host: settings.host,
                port: settings.port,
                tls: settings.secure ?? true,
                tlsOptions: { rejectUnauthorized: false },
                connTimeout: 15000,
            });
            const done = (result: { skipped: boolean; connected?: boolean; error?: string }) => {
                try {
                    imap.end();
                }
                catch {
                    /* ignore */
                }
                resolve(result);
            };
            imap.once("ready", () => done({ skipped: false, connected: true }));
            imap.once("error", (err) => done({ skipped: false, connected: false, error: err instanceof Error ? err.message : String(err) }));
            imap.connect();
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            resolve({ skipped: false, connected: false, error: msg });
        }
    });
}
function resolveImap(input) {
    // Priority: explicit input → derive from email domain → null
    if (input.imap_host || input.imap_port) {
        return {
            imapHost: input.imap_host || null,
            imapPort: input.imap_port || 993,
            imapSecure: input.imap_secure ?? true,
        };
    }
    const derived = deriveImapDefaults(input.email);
    if (derived) {
        return derived;
    }
    return { imapHost: null, imapPort: null, imapSecure: null };
}
export async function connectSmtpAccount(_db, input, log) {
    if (input.is_refresh && input.id) {
        // Only an account of the caller's workspace, and never without one: the check used to be skipped when no workspace was given,
        // and a refresh logs in with the stored password at whatever host the row names.
        if (!input.workspace_id) {
            return { success: false, error: "Email account not found" };
        }
        const existing = await queryOne("SELECT * FROM email_accounts WHERE id = ? AND workspace_id = ? LIMIT 1", [input.id, input.workspace_id]);
        if (!existing || existing.workspace_id !== input.workspace_id) {
            return { success: false, error: "Email account not found" };
        }
        const extras = smtpSettingsFromAccount(existing);
        const smtpTest = await testSmtpConnection({
            host: existing.smtp_host || "",
            port: existing.smtp_port || 587,
            secure: existing.smtp_secure || false,
            user: existing.smtp_user || "",
            pass: extras.smtpPass,
        });
        let imapTest: { skipped: boolean; connected?: boolean; error?: string } = { skipped: true };
        if (existing.imap_host && existing.imap_port) {
            imapTest = await testImapConnection({
                host: existing.imap_host,
                port: existing.imap_port,
                secure: existing.imap_secure ?? true,
                user: existing.smtp_user || "",
                password: extras.smtpPass,
            });
        }
        const imapOk = imapTest.skipped || imapTest.connected;
        // Re-verifying must not switch a paused mailbox back on.
        const verifiedStatus = existing.status === "paused" ? "paused" : "active";
        await execute("UPDATE email_accounts SET status = ?, last_sync_at = ?, updated_at = ? WHERE id = ?", [
            smtpTest.connected && imapOk ? verifiedStatus : "error",
            new Date(),
            new Date(),
            input.id,
        ]);
        log.info({ id: input.id, smtp: smtpTest.connected, imap: imapTest }, "Email account refreshed");
        return {
            success: true,
            id: input.id,
            connected: smtpTest.connected,
            imap_connected: imapTest.connected ?? null,
            imap_skipped: imapTest.skipped ?? false,
            error: smtpTest.connected && !imapOk ? imapTest.error : smtpTest.error,
        };
    }
    if (!input.email || !input.smtp_host || !input.smtp_user || !input.smtp_pass || !input.workspace_id) {
        return { success: false, error: "Missing required fields" };
    }
    const smtpTest = await testSmtpConnection({
        host: input.smtp_host,
        port: input.smtp_port || 587,
        secure: input.smtp_secure || false,
        user: input.smtp_user,
        pass: input.smtp_pass,
    });
    const imapResolved = resolveImap(input);
    let imapTest: { skipped: boolean; connected?: boolean; error?: string } = { skipped: true };
    if (imapResolved.imapHost && imapResolved.imapPort) {
        imapTest = await testImapConnection({
            host: imapResolved.imapHost,
            port: imapResolved.imapPort,
            secure: imapResolved.imapSecure ?? true,
            user: input.smtp_user,
            password: input.smtp_pass,
        });
    }
    const imapOk = imapTest.skipped || imapTest.connected;
    // The same address in ANOTHER workspace is a different account: matching on the address alone used to overwrite that workspace's
    // SMTP/IMAP settings and password.
    const existing = await queryOne("SELECT * FROM email_accounts WHERE email_address = ? AND workspace_id = ? LIMIT 1", [input.email, input.workspace_id]);
    const settingsJson = {
        fromName: input.from_name,
        fromEmail: input.from_email || input.email,
    };
    if (existing) {
        // SMTP_PASS_ENCRYPT_ON_WRITE (default off: stores the password as typed). On: the envelope bound to this account's id, or a refusal.
        let storedPass: string;
        try {
            storedPass = sealSmtpPass(existing.id, input.smtp_pass, log);
        }
        catch (err) {
            if (err instanceof SmtpPassSealError) {
                return { success: false, connected: false, error: err.message, id: existing.id };
            }
            throw err;
        }
        await execute(`UPDATE email_accounts SET smtp_host = ?, smtp_port = ?, smtp_secure = ?, smtp_user = ?, smtp_pass_encrypted = ?, imap_host = ?, imap_port = ?, imap_secure = ?, settings_json = ?, status = ?, last_sync_at = ?, updated_at = ? WHERE id = ?`, [
            input.smtp_host,
            input.smtp_port || 587,
            input.smtp_secure || false,
            input.smtp_user,
            storedPass,
            imapResolved.imapHost,
            imapResolved.imapPort,
            imapResolved.imapSecure,
            JSON.stringify(settingsJson),
            smtpTest.connected && imapOk ? "active" : "error",
            new Date(),
            new Date(),
            existing.id,
        ]);
        log.info({ id: existing.id, email: input.email, smtp: smtpTest.connected, imap: imapTest }, "Email account updated");
        if (!smtpTest.connected) {
            return {
                success: false,
                connected: false,
                error: smtpTest.error || "SMTP connection failed. Check host, port, user, password, and that your firewall allows outbound SMTP.",
                id: existing.id,
            };
        }
        return {
            success: true,
            id: existing.id,
            imap_connected: imapTest.connected ?? null,
            imap_skipped: imapTest.skipped ?? false,
            imap_error: imapTest.skipped ? null : imapTest.error,
        };
    }
    // Short-circuit before writing to the DB — saves an error row, and saves the user from seeing "id missing" errors when SMTP/IMAP creds are bad
    if (!smtpTest.connected || !imapOk) {
        log.warn({ email: input.email, smtp: smtpTest, imap: imapTest }, "Email account credentials failed pre-DB — not inserting");
        return {
            success: false,
            connected: false,
            error: smtpTest.error
                || imapTest.error
                || "SMTP/IMAP connection failed. Check host, port, user, password, and that your firewall allows outbound.",
        };
    }
    // Warmup — start with timestamp now if user opted in (matches v1 toggle-on behavior in updateEmailAccountSettings)
    const warmupEnabled = Boolean(input.warmup_enabled);
    const warmupStartedAt = warmupEnabled ? new Date() : null;
    const warmupStatus = warmupEnabled ? "in_progress" : "not_started";

    // The id is generated here, before the INSERT, because the encrypted password is bound to it (smtpPassContext(id)).
    const newAccountId = randomUUID();
    let newStoredPass: string;
    try {
        newStoredPass = sealSmtpPass(newAccountId, input.smtp_pass, log);
    }
    catch (err) {
        if (err instanceof SmtpPassSealError) {
            return { success: false, connected: false, error: err.message };
        }
        throw err;
    }

    const insertResult = await execute(`INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_encrypted, imap_host, imap_port, imap_secure, settings_json, status, daily_limit, warmup_enabled, warmup_status, warmup_started_at, sent_today, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        newAccountId,
        input.workspace_id,
        input.user_id || input.workspace_id,
        input.from_name || input.email,
        "smtp",
        input.email,
        input.smtp_host,
        input.smtp_port || 587,
        input.smtp_secure || false,
        input.smtp_user,
        newStoredPass,
        imapResolved.imapHost,
        imapResolved.imapPort,
        imapResolved.imapSecure,
        JSON.stringify(settingsJson),
        "active",
        50,
        warmupEnabled,
        warmupStatus,
        warmupStartedAt,
        0, // sent_today — v1 parity
        new Date(),
        new Date(),
    ]);
    log.info({ id: insertResult.insertId, email: input.email, smtp: smtpTest.connected, imap: imapTest }, "Email account created");
    return {
        success: true,
        id: String(insertResult.insertId),
        imap_connected: imapTest.connected ?? null,
        imap_skipped: imapTest.skipped ?? false,
        imap_error: imapTest.skipped ? null : imapTest.error,
    };
}
