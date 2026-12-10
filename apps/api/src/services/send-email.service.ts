import nodemailer from "nodemailer";
import { revealSecret, smtpPassContext } from "../lib/secret-box.js";
import Imap from "imap";
import { queryOne, execute } from "@plutomis/db";
import { EMAIL_WARMUP_SCHEDULE } from "@plutomis/shared-constants";
import { personalizeMessage as sharedPersonalize } from "../lib/personalize-message.js";
import { leadContext } from "../lib/sender-context.js";
import { hasUnresolvedDeckLink, isDeckLinkUnavailable } from "../lib/deck-link.js";
import { deckLinkResolver } from "./funding-raise/deck-link.service.js";
import { complianceForSend, extractEmailAddress, suppressionEnforced } from "../lib/email-compliance.js";
import { suppressedSendResult } from "./email-send-compliance.service.js";
import { recordSendRejection } from "./email-bounce.service.js";
import { clearHold, holdStep, loadAttachmentsForSend, tellHoldSummary, HOLD_HOURS_CHECK } from "./message-attachments.service.js";
function personalizeMessage(template, lead, account) {
    const leadFirstName = lead.firstName || lead.fullName?.split(" ")[0] || "";
    const leadLastName = lead.fullName && lead.fullName.split(" ").length > 1
        ? lead.fullName.split(" ").slice(1).join(" ")
        : "";
    const leadFullName = lead.fullName || "";
    const leadCompany = lead.currentCompany || lead.company || "";
    const leadOccupation = lead.occupation || lead.headline || "";
    const leadLocation = lead.location || "";
    const leadHeadline = lead.headline || "";
    const senderFirstName = account?.name?.split(" ")[0] || "";
    const senderLastName = account?.name && account.name.split(" ").length > 1
        ? account.name.split(" ").slice(1).join(" ")
        : "";
    const senderFullName = account?.name || "";
    const senderOccupation = account?.occupation || "";
    const senderCurrentCompany = account?.currentCompany || "";
    const replacements = {
        "{first_name}": leadFirstName,
        "{last_name}": leadLastName,
        "{full_name}": leadFullName,
        "{name}": leadFullName,
        "{company}": leadCompany,
        "{occupation}": leadOccupation,
        "{location}": leadLocation,
        "{headline}": leadHeadline,
        "{{first_name}}": leadFirstName,
        "{{last_name}}": leadLastName,
        "{{full_name}}": leadFullName,
        "{{name}}": leadFullName,
        "{{company}}": leadCompany,
        "{{occupation}}": leadOccupation,
        "{{location}}": leadLocation,
        "{{headline}}": leadHeadline,
        "{{Lead First Name}}": leadFirstName,
        "{{Lead Last Name}}": leadLastName,
        "{{Lead Full Name}}": leadFullName,
        "{{Lead Company Name}}": leadCompany,
        "{{Lead Current Company Name}}": leadCompany,
        "{{Lead Headline}}": leadHeadline,
        "{{Lead Name}}": leadFullName,
        "{{Lead Company}}": leadCompany,
        "{{Sender First Name}}": senderFirstName,
        "{{Sender Last Name}}": senderLastName,
        "{{Sender Full Name}}": senderFullName,
        "{{Sender Occupation}}": senderOccupation,
        "{{Sender Current Company}}": senderCurrentCompany,
    };
    let result = template;
    for (const [pattern, replacement] of Object.entries(replacements)) {
        const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        result = result.replace(new RegExp(escaped, "gi"), replacement);
    }
    return result;
}
export function getAccountEmailExtras(account) {
    let settings = {};
    try {
        if (typeof account.settings_json === "string") {
            settings = JSON.parse(account.settings_json);
        }
        else if (account.settings_json && typeof account.settings_json === "object") {
            settings = account.settings_json;
        }
    }
    catch { /* use empty */ }
    return {
        fromName: typeof settings.fromName === "string" ? settings.fromName : account.name,
        fromEmail: typeof settings.fromEmail === "string" ? settings.fromEmail : account.email_address,
        email: account.email_address,
        smtpPass: revealSecret(account.smtp_pass_encrypted, { context: smtpPassContext(account.id) }) || "",
    };
}
export function buildTransporter(account) {
    if (account.provider === "smtp" || account.smtp_host) {
        const extras = getAccountEmailExtras(account);
        return nodemailer.createTransport({
            host: account.smtp_host || "",
            port: account.smtp_port || 587,
            secure: account.smtp_secure ?? false,
            auth: {
                user: account.smtp_user || "",
                pass: extras.smtpPass,
            },
            connectionTimeout: 30000,
        });
    }
    throw new Error(`Unsupported email provider`);
}
async function sendEmailViaTransporter(transporter, options) {
    const info = await transporter.sendMail({
        from: options.from,
        to: options.to,
        subject: options.subject,
        html: options.html,
        // the plain text too: a mail with only an HTML part looks like a bulk mail to spam filters, and some readers show only text
        ...(options.text ? { text: options.text } : {}),
        headers: options.headers,
        ...(options.attachments?.length ? { attachments: options.attachments.map((a: any) => ({ filename: a.filename, contentType: a.contentType, content: a.content })) } : {}),
    });
    return { messageId: info.messageId };
}
function buildImapConnection(account) {
    return new Promise((resolve, reject) => {
        const imap = new Imap({
            user: account.smtp_user,
            password: revealSecret(account.smtp_pass_encrypted, { context: smtpPassContext(account.id) }) || "",
            host: account.imap_host,
            port: account.imap_port || 993,
            tls: account.imap_secure ?? true,
            tlsOptions: { rejectUnauthorized: false },
            connectionTimeout: 30000,
        });
        imap.once("ready", () => resolve(imap));
        imap.once("error", (err) => reject(err));
        imap.connect();
    });
}
/**
 * The copy for the Sent folder, as a complete MIME message (nodemailer's MailComposer: MIME-Version, an HTML part and a plain-text part, an encoded
 * subject). It used to be written by hand with no Content-Type, so mail apps showed the HTML of every campaign email as text ("<p>Thanks for ...</p>").
 */
export async function buildSentCopy(emailData: { from: string; to: string; subject: string; html?: string; text?: string; body?: string; messageId?: string; headers?: Record<string, string> }): Promise<Buffer> {
    const { default: MailComposer } = (await import("nodemailer/lib/mail-composer/index.js")) as any;
    const extra: Record<string, string> = {};
    if (emailData.headers?.["References"]) extra["References"] = emailData.headers["References"];
    if (emailData.headers?.["In-Reply-To"]) extra["In-Reply-To"] = emailData.headers["In-Reply-To"];
    const mail = new MailComposer({
        from: emailData.from, to: emailData.to, subject: emailData.subject, date: new Date(),
        ...(emailData.messageId ? { messageId: emailData.messageId } : {}),
        html: emailData.html || undefined, text: emailData.text || (emailData.html ? undefined : emailData.body || ""),
        headers: extra,
    });
    return await mail.compile().build();
}
export async function saveToIMAPSentFolder(account, emailData) {
    const rawEmail = await buildSentCopy(emailData);
    const imap: any = await buildImapConnection(account);
    return new Promise((resolve, reject) => {
        imap.openBox("INBOX.Sent", true, (err, _box) => {
            if (err) {
                imap.end();
                reject(err);
                return;
            }
            imap.append(rawEmail, { mailbox: "INBOX.Sent", flags: "\\Seen" }, (appendErr) => {
                imap.end();
                if (appendErr) {
                    reject(appendErr);
                }
                else {
                    resolve(true);
                }
            });
        });
    });
}
export function computeDailyLimit(account) {
    const effectiveDailyLimit = account.daily_limit || 50;
    if (!account.warmup_enabled) {
        return effectiveDailyLimit;
    }
    let warmupDay = 1;
    if (account.warmup_started_at) {
        const started = new Date(account.warmup_started_at);
        const now = new Date();
        const daysPassed = Math.floor((now.getTime() - started.getTime()) / (1000 * 60 * 60 * 24));
        warmupDay = Math.min(daysPassed + 1, 14);
    }
    const scheduleEntry = EMAIL_WARMUP_SCHEDULE[Math.max(0, Math.min(warmupDay - 1, 13))];
    return scheduleEntry ? scheduleEntry.limit : effectiveDailyLimit;
}
export function isSameDay(date1, date2) {
    return (date1.getFullYear() === date2.getFullYear() &&
        date1.getMonth() === date2.getMonth() &&
        date1.getDate() === date2.getDate());
}
/**
 * A campaign email step puts its attachment references in the job (`file_attachments`, with the `step_index`); they are read from the Files store HERE, at send
 * time, against the account's own workspace. When they cannot be used the email is not sent (never without its files, never with a broken one): the step is
 * held for a cool-off, the lead's step is given back so the cron offers it again later, and the campaign owner is told once.
 */
async function releaseEmailStep(leadId: string, stepIndex: number) {
    try {
        const lead = await queryOne("SELECT email_follow_up_indexes FROM leads WHERE id = ? LIMIT 1", [leadId]);
        const raw = lead?.email_follow_up_indexes;
        const parsed = typeof raw === "string" ? JSON.parse(raw || "[]") : raw;
        const list = Array.isArray(parsed) ? parsed.filter((n) => n !== stepIndex) : [];
        await execute("UPDATE leads SET email_follow_up_indexes = ? WHERE id = ?", [JSON.stringify(list), leadId]);
    }
    catch { /* best effort: the hold and the notice are what the person sees */ }
}
export async function sendEmail(_db, input, log, deps: { r2?: any } = {}) {
    const { email_account_id, to_address, subject, body, lead_id, enrollment_id, campaign_id, reply_to_thread, references, in_reply_to, file_attachments, step_index, } = input;
    log.info({ email_account_id, lead_id }, "[SEND_EMAIL] Starting email send");
    const account = await queryOne("SELECT * FROM email_accounts WHERE id = ? LIMIT 1", [email_account_id]);
    if (!account) {
        return { success: false, error: "Email account not found", code: 404 };
    }
    if (account.status !== "active") {
        return { success: false, error: `Email account is ${account.status}`, code: 400 };
    }
    // [consent-ledger hook 1/4] EMAIL_SUPPRESSION_ENFORCED (default off): a suppressed address is skipped, not failed. Flag off = no query, no change.
    if (suppressionEnforced()) {
        const skipped = await suppressedSendResult(account as unknown as { id: string; workspace_id: string }, { to_address, lead_id, campaign_id, step_index }, log);
        if (skipped)
            return skipped;
    }
    const now = new Date();
    let sentToday = account.sent_today || 0;
    if (account.last_sent_at && !isSameDay(new Date(account.last_sent_at), now)) {
        sentToday = 0;
    }
    const effectiveDailyLimit = computeDailyLimit(account);
    if (sentToday >= effectiveDailyLimit) {
        return { success: false, error: "Daily email limit reached", code: 429 };
    }
    log.info({ sentToday, effectiveDailyLimit, warmupEnabled: account.warmup_enabled }, "[SEND_EMAIL] Daily limit check passed");
    const transporter = buildTransporter(account);
    let finalSubject = subject;
    let finalBody = body;
    if (lead_id) {
        const lead = await queryOne("SELECT * FROM leads WHERE id = ? LIMIT 1", [lead_id]);
        if (lead) {
            try {
                // the same lead context as every other path (it also fills {{Lead Time at Company}} and {{Lead Job Title}}, which were empty here)
                const leadCtx = leadContext(lead);
                const accountCtx = {
                    name: getAccountEmailExtras(account).fromName || getAccountEmailExtras(account).email || undefined,
                };
                const deckLink = deckLinkResolver(lead.workspace_id, lead.id, log);
                finalSubject = await sharedPersonalize({ template: subject, lead: leadCtx, account: accountCtx, deckLink, log });
                finalBody = await sharedPersonalize({ template: body, lead: leadCtx, account: accountCtx, deckLink, log });
                log.info({ lead_id }, "[SEND_EMAIL] Personalization applied");
            }
            catch (personalizeError) {
                // {{deck_link}} with no deck (or no link for this lead): nothing is sent, and the raw variable is never the fallback
                if (isDeckLinkUnavailable(personalizeError)) {
                    log.warn({ lead_id, reason: personalizeError.reason }, "[SEND_EMAIL] Held: the pitch deck link is not available");
                    return { success: false, held: true, error: personalizeError.message, code: 409 };
                }
                log.warn({ err: personalizeError }, "[SEND_EMAIL] Personalization failed, using original");
            }
        }
    }
    // the last line of defence: whatever happened above, a text that still has the pitch deck variable is never sent
    if (hasUnresolvedDeckLink(finalSubject, finalBody)) {
        log.warn({ lead_id }, "[SEND_EMAIL] Held: the text still has the pitch deck link variable");
        return { success: false, held: true, error: "The message still has the pitch deck link variable, so it was not sent.", code: 409 };
    }
    // Attachments: read now, from the account's own workspace. All or nothing.
    let attachmentFiles: { filename: string; contentType: string; content: Buffer }[] = [];
    if (file_attachments && Array.isArray(file_attachments) && file_attachments.length > 0) {
        const loaded = await loadAttachmentsForSend(deps.r2, account.workspace_id, file_attachments, "email");
        if (!loaded.ok) {
            log.warn({ email_account_id, code: loaded.code }, "[SEND_EMAIL] Attachments unusable, email not sent");
            if (lead_id && typeof step_index === "number") {
                await releaseEmailStep(lead_id, step_index);
                await holdStep({ workspaceId: account.workspace_id, channel: "email", campaignId: campaign_id ?? null, leadId: lead_id, stepIndex: step_index, code: loaded.code, detail: loaded.detail ?? null, hours: HOLD_HOURS_CHECK });
                // one summary notice per campaign and reason per 24 hours (it counts the leads held now), not one per lead
                const camp = campaign_id ? await queryOne("SELECT user_id FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [campaign_id, account.workspace_id]) : null;
                await tellHoldSummary({ workspaceId: account.workspace_id, campaignId: campaign_id ?? null, userId: camp?.user_id ?? null, channel: "email", code: loaded.code, log });
            }
            return { success: false, error: loaded.message, code: 422, attachment_held: true, reason: loaded.code };
        }
        attachmentFiles = loaded.files.map((f) => ({ filename: f.name, contentType: f.mime, content: f.bytes }));
    }
    const headers = {};
    if (reply_to_thread) {
        headers["References"] = references || reply_to_thread;
        headers["In-Reply-To"] = in_reply_to || reply_to_thread;
    }
    // [consent-ledger hook 2/4] EMAIL_UNSUBSCRIBE_ENABLED / EMAIL_UNSUBSCRIBE_FOOTER (both default off): List-Unsubscribe headers and an optional footer link.
    const unsubscribeAddress = extractEmailAddress(to_address); // "Name <a@b.c>" is signed as a@b.c; no usable address = no link
    const compliance = unsubscribeAddress ? complianceForSend({ w: account.workspace_id, e: unsubscribeAddress, a: email_account_id, ...(lead_id ? { l: lead_id } : {}), ...(campaign_id ? { c: campaign_id } : {}) }, process.env, log) : null;
    if (compliance)
        Object.assign(headers, compliance.headers);
    const fromAddress = getAccountEmailExtras(account).fromEmail || getAccountEmailExtras(account).email;
    let messageId;
    // Convert plain text body to HTML so paragraph breaks (\n\n) render as separate <p> blocks.
    // Also convert single newlines (\n) to <br/>. Escape any HTML to prevent XSS.
    const escapeHtml = (s) =>
        String(s)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    const htmlBody = escapeHtml(finalBody)
        .split(/\n\s*\n/)
        .map((p) => `<p>${p.replace(/\n/g, "<br/>")}</p>`)
        .join("");
    // what is sent carries the footer link when it is on; what is stored below (and in the thread) stays the message as written
    const sendHtml = compliance ? htmlBody + compliance.footerHtml : htmlBody;
    const sendText = compliance ? finalBody + compliance.footerText : finalBody;
    try {
        const result = await sendEmailViaTransporter(transporter, {
            from: fromAddress,
            to: to_address,
            subject: finalSubject,
            html: sendHtml,
            text: sendText,
            headers,
            attachments: attachmentFiles,
        });
        messageId = result.messageId;
        log.info({ messageId }, "[SEND_EMAIL] Email sent successfully");
    }
    catch (sendError) {
        const err = sendError instanceof Error ? sendError.message : String(sendError);
        log.error({ error: err }, "[SEND_EMAIL] Send failed");
        // [consent-ledger hook 3/4] EMAIL_BOUNCE_TRACKING (default off): an SMTP recipient rejection is recorded as a bounce. Flag off = returns null at once.
        const bounce = await recordSendRejection({ account, to: to_address, error: sendError, leadId: lead_id, stepIndex: step_index, log });
        return bounce ? { success: false, error: err, bounce_type: bounce.type } : { success: false, error: err };
    }
    // Save to IMAP Sent folder if account has IMAP configured (v1 parity)
    if (account.imap_host && account.imap_port) {
        try {
            await saveToIMAPSentFolder(account, {
                from: fromAddress,
                to: to_address,
                subject: finalSubject,
                html: sendHtml,
                text: sendText,
                messageId,
                headers,
            });
            log.info({ email_account_id, messageId }, "[SEND_EMAIL] Saved to IMAP Sent folder");
        }
        catch (imapError) {
            const err = imapError instanceof Error ? imapError.message : String(imapError);
            log.warn({ error: err }, "[SEND_EMAIL] Warning: Failed to save to IMAP Sent folder");
        }
    }
    await execute("UPDATE email_accounts SET sent_today = ?, last_sent_at = ?, updated_at = ? WHERE id = ?", [sentToday + 1, now, now, email_account_id]);
    const snippet = finalBody.length > 200 ? finalBody.substring(0, 200) + "..." : finalBody;
    await execute(`INSERT INTO email_replies (id, lead_id, workspace_id, email_account_id, thread_id, message_id,
     from_address, to_address, subject, snippet, body_text, body_html, is_outgoing, is_read,
     is_processed, enrollment_id, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        crypto.randomUUID(),
        lead_id || "00000000-0000-0000-0000-000000000000",
        account.workspace_id || "",
        email_account_id,
        messageId,
        messageId,
        fromAddress,
        to_address,
        finalSubject,
        snippet,
        finalBody,
        htmlBody,
        1,
        1,
        0,
        enrollment_id || null,
        now,
    ]);
    log.info("[SEND_EMAIL] Stored outgoing email in conversation history");
    if (lead_id && typeof step_index === "number" && attachmentFiles.length > 0)
        await clearHold(lead_id, "email", step_index);
    if (lead_id) {
        const lead = await queryOne("SELECT * FROM leads WHERE id = ? LIMIT 1", [lead_id]);
        if (lead) {
            let sentIndexes = [];
            if (lead.sent_follow_up_indexes) {
                try {
                    const raw = lead.sent_follow_up_indexes;
                    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
                    sentIndexes = Array.isArray(parsed) ? parsed.filter((n) => typeof n === "number") : [];
                }
                catch {
                    sentIndexes = [];
                }
            }
            await execute("UPDATE leads SET last_email_at = ?, email_thread_id = ?, email_account_id = ?, inbox_type = ?, updated_at = ? WHERE id = ?", [now, messageId, email_account_id, "email", now, lead_id]);
            log.info({ lead_id }, "[SEND_EMAIL] Updated lead email tracking");
        }
    }
    if (campaign_id) {
        const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ? LIMIT 1", [campaign_id]);
        if (campaign) {
            await execute("UPDATE campaigns SET emails_sent_count = ?, updated_at = ? WHERE id = ?", [(campaign.emails_sent_count || 0) + 1, now, campaign_id]);
            log.info({ campaign_id }, "[SEND_EMAIL] Updated campaign email metrics");
        }
    }
    return { success: true, message_id: messageId };
}
