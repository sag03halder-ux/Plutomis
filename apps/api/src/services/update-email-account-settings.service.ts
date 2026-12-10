import { queryOne, execute } from "@plutomis/db";
import { SmtpPassSealError, sealSmtpPass, smtpPassEncryptOnWrite } from "../lib/smtp-pass-store.js";
import { formatEmailAccountForLegacy } from "./list-email-accounts.service.js";
export async function updateEmailAccountSettings(_db, input, log) {
    // Only an account of the caller's workspace, and never without one: the check used to be skipped when no workspace was given.
    if (!input.workspace_id) {
        return { success: false, error: "Email account not found" };
    }
    const existing = await queryOne("SELECT * FROM email_accounts WHERE id = ? AND workspace_id = ?", [input.id, input.workspace_id]);
    if (!existing || existing.workspace_id !== input.workspace_id) {
        return { success: false, error: "Email account not found" };
    }
    const sets = ["updated_at = ?"];
    const vals = [new Date()];
    // The route validates this as `email`; the column is email_address.
    const newEmail = input.email_address ?? input.email;
    if (newEmail !== undefined) {
        sets.push("email_address = ?");
        vals.push(newEmail);
    }
    if (input.smtp_host !== undefined) {
        sets.push("smtp_host = ?");
        vals.push(input.smtp_host);
    }
    if (input.smtp_port !== undefined) {
        sets.push("smtp_port = ?");
        vals.push(input.smtp_port);
    }
    if (input.smtp_secure !== undefined) {
        sets.push("smtp_secure = ?");
        vals.push(input.smtp_secure);
    }
    if (input.smtp_user !== undefined) {
        sets.push("smtp_user = ?");
        vals.push(input.smtp_user);
    }
    if (input.smtp_pass !== undefined) {
        if (smtpPassEncryptOnWrite()) {
            // email_accounts has no `smtp_pass` column (only smtp_pass_encrypted), so the statement below fails whenever a password is sent. With
            // SMTP_PASS_ENCRYPT_ON_WRITE on, the password goes to the real column, encrypted for this account. Off: unchanged.
            try {
                vals.push(sealSmtpPass(existing.id, input.smtp_pass, log) as any); // `vals` is typed from its first element (a Date); the other pushes are untyped input
            }
            catch (err) {
                if (err instanceof SmtpPassSealError) {
                    return { success: false, error: err.message };
                }
                throw err;
            }
            sets.push("smtp_pass_encrypted = ?");
        }
        else {
            sets.push("smtp_pass = ?");
            vals.push(input.smtp_pass);
        }
    }
    if (input.from_name !== undefined) {
        sets.push("from_name = ?");
        vals.push(input.from_name);
        // The list shows `name`, which "Display name" in the settings dialog is meant to change.
        if (input.from_name.trim()) {
            sets.push("name = ?");
            vals.push(input.from_name.trim());
        }
    }
    if (input.from_email !== undefined) {
        sets.push("from_email = ?");
        vals.push(input.from_email);
    }
    if (input.daily_limit !== undefined) {
        sets.push("daily_limit = ?");
        vals.push(input.daily_limit);
    }
    if (input.status !== undefined) {
        sets.push("status = ?");
        vals.push(input.status);
    }
    if (input.imap_host !== undefined) {
        sets.push("imap_host = ?");
        vals.push(input.imap_host);
    }
    if (input.imap_port !== undefined) {
        sets.push("imap_port = ?");
        vals.push(input.imap_port);
    }
    if (input.imap_secure !== undefined) {
        sets.push("imap_secure = ?");
        vals.push(input.imap_secure);
    }
    // The flag itself was never written, only the timestamps below, so the toggle reverted on reload.
    if (input.warmup_enabled !== undefined) {
        sets.push("warmup_enabled = ?");
        vals.push(input.warmup_enabled ? 1 : 0);
    }
    // v1 parity: auto-set warmup timestamps when warmup is enabled/disabled
    if (input.warmup_enabled === true && !existing.warmup_started_at) {
        sets.push("warmup_started_at = ?");
        vals.push(new Date());
        sets.push("warmup_status = ?");
        vals.push("in_progress");
    }
    if (input.warmup_enabled === false && existing.warmup_status === "in_progress") {
        sets.push("warmup_completed_at = ?");
        vals.push(new Date());
        sets.push("warmup_status = ?");
        vals.push("completed");
    }
    vals.push(input.id);
    vals.push(input.workspace_id);
    await execute(`UPDATE email_accounts SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, vals);
    const updated = await queryOne("SELECT * FROM email_accounts WHERE id = ? AND workspace_id = ?", [input.id, input.workspace_id]);
    log.info({ id: input.id }, "Email account settings updated");
    // Never hand the raw row back: it carries the SMTP password.
    return { success: true, data: formatEmailAccountForLegacy(updated) };
}
