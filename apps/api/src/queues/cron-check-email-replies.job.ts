import Imap from "imap";
import { revealSecret, smtpPassContext } from "../lib/secret-box.js";
import { simpleParser } from "mailparser";
import { query, queryOne, execute } from "@plutomis/db";
import { EMAIL_ACCOUNT_STATUS, EMAIL_SEQUENCE_STATUS, EMAIL_EVENT_TYPE, } from "@plutomis/shared-constants";
import { ingestEmail } from "../services/inbox/email/ingest.service.js";
import { normalizeParsedMail } from "../services/inbox/email/providers/imap.js";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
export const CRON_CHECK_EMAIL_REPLIES_JOB = "cron:check-email-replies";
export async function runCronCheckEmailRepliesJob(db, actionQueue, log, options) {
    log?.info("Running cron:check-email-replies");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_CHECK_EMAIL_REPLIES] DRY RUN MODE - no changes will be made");
    }
    if (actionQueue) {
        const waiting = await getQueueWaitingCount(actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_EMAIL_REPLIES_MAX_WAITING_BACKLOG", 5);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:check-email-replies — automation backlog at cap");
            return { success: true, skipped_backlog: true, checked: 0, dry_run: dryRun };
        }
    }
    const activeAccounts = await query(`SELECT * FROM email_accounts WHERE status = ?`, [EMAIL_ACCOUNT_STATUS.ACTIVE]);
    log?.info({ count: activeAccounts.length }, "[CRON_CHECK_EMAIL_REPLIES] Found active email accounts");
    const results = {
        checked: 0,
        accounts_processed: 0,
        replies_found: 0,
        errors: 0,
        details: [],
        dry_run: dryRun,
    };
    for (const account of activeAccounts) {
        try {
            if (!account.imap_host) {
                log?.warn({ account_id: account.id }, "[CRON_CHECK_EMAIL_REPLIES] No IMAP settings available, skipping");
                continue;
            }
            const accountResult = await checkAccountReplies(db, account, log, dryRun, options);
            if (accountResult.replies_found > 0) {
                results.replies_found += accountResult.replies_found;
                results.accounts_processed++;
            }
            if (accountResult.error) {
                results.errors++;
                log?.error({ account_id: account.id, error: accountResult.error }, "[CRON_CHECK_EMAIL_REPLIES] Account error");
            }
            results.details.push({
                account_id: account.id,
                email: account.email_address,
                replies_found: accountResult.replies_found,
                error: accountResult.error || null,
            });
            results.checked++;
        }
        catch (error) {
            const err = error;
            log?.error({ account_id: account.id, error: err.message }, "[CRON_CHECK_EMAIL_REPLIES] Failed to process account");
            results.errors++;
        }
    }
    log?.info(results, "cron:check-email-replies completed");
    return { success: true, ...results };
}
async function checkAccountReplies(db, account, log, dryRun, options) {
    const result = { replies_found: 0, error: null };
    const imapConfig = getImapConfig(account);
    if (!imapConfig) {
        result.error = "No IMAP settings available";
        return result;
    }
    log?.info({ email: account.email_address }, "[CHECK_REPLIES] Checking replies");
    const lastSync = account.last_sync_at
        ? new Date(account.last_sync_at)
        : new Date(Date.now() - 24 * 60 * 60 * 1000);
    const imap = new Imap(imapConfig);
    return new Promise((resolve) => {
        imap.once("ready", async () => {
            try {
                imap.openBox("INBOX", true, async (err, box) => {
                    if (err) {
                        log?.error({ err }, "[CHECK_REPLIES] Error opening inbox");
                        result.error = err.message;
                        imap.end();
                        resolve(result);
                        return;
                    }
                    const sinceDate = lastSync.toISOString().split("T")[0];
                    log?.info({ sinceDate }, "[CHECK_REPLIES] Searching since");
                    try {
                        const messages = await searchEmails(imap, sinceDate, log);
                        log?.info({ count: messages.length }, "[CHECK_REPLIES] Found messages");
                        for (const msgUid of messages) {
                            try {
                                const reply = await processEmail(db, account, msgUid, imap, log, dryRun, options);
                                if (reply) {
                                    result.replies_found++;
                                }
                            }
                            catch (processError) {
                                const err = processError;
                                log?.error({ err, msgUid }, "[CHECK_REPLIES] Error processing email");
                            }
                        }
                    }
                    catch (searchError) {
                        const err = searchError;
                        log?.error({ err }, "[CHECK_REPLIES] Search error");
                        result.error = err.message;
                    }
                    if (!dryRun) {
                        await execute(`UPDATE email_accounts SET last_sync_at = ? WHERE id = ?`, [new Date(), account.id]);
                    }
                    imap.end();
                    resolve(result);
                });
            }
            catch (error) {
                const err = error;
                log?.error({ err }, "[CHECK_REPLIES] IMAP error");
                result.error = err.message;
                imap.end();
                resolve(result);
            }
        });
        imap.once("error", (err) => {
            log?.error({ err }, "[CHECK_REPLIES] IMAP connection error");
            result.error = err.message;
            resolve(result);
        });
        imap.connect();
    });
}
function getImapConfig(account) {
    if (!account.imap_host)
        return null;
    return {
        user: account.smtp_user || "",
        password: revealSecret(account.smtp_pass_encrypted, { context: smtpPassContext(account.id) }) || "",
        host: account.imap_host,
        port: account.imap_port || 993,
        tls: account.imap_secure ?? true,
        tlsOptions: { rejectUnauthorized: false },
    };
}
function searchEmails(imap, sinceDate, log) {
    return new Promise((resolve, reject) => {
        const searchCriteria = ["ALL", ["SINCE", sinceDate]];
        imap.search(searchCriteria, (err, results) => {
            if (err) {
                log?.error({ err }, "[CHECK_REPLIES] IMAP search failed");
                reject(err);
                return;
            }
            resolve(results || []);
        });
    });
}
async function processEmail(db, account, msgUid, imap, log, dryRun, options) {
    const email = await fetchEmail(imap, msgUid, log);
    if (!email || !email.messageId) {
        return null;
    }
    // Every message read here goes to the unified inbox store (idempotent on the Message-ID), whether or not it matches a sequence below.
    if (!dryRun && email.parsed) {
        try {
            await ingestEmail(account, normalizeParsedMail(email.parsed, "inbox"), { r2: options?.r2, log });
        }
        catch (ingestError) {
            log?.warn({ err: ingestError?.message, messageId: email.messageId }, "[CHECK_REPLIES] Inbox ingest failed");
        }
    }
    const existingReplies = await query(`SELECT id FROM email_replies WHERE message_id = ? LIMIT 1`, [email.messageId]);
    if (existingReplies.length > 0) {
        log?.info({ messageId: email.messageId }, "[CHECK_REPLIES] Email already processed");
        return null;
    }
    let enrollment = null;
    if (email.inReplyTo || email.references) {
        const threadId = email.inReplyTo || email.references?.split(" ")[0];
        if (threadId) {
            const enrollments = await query(`SELECT * FROM email_sequence_enrollments WHERE email_account_id = ? AND (thread_id = ? OR thread_id LIKE ?) LIMIT 1`, [account.id, threadId, `%${threadId}%`]);
            if (enrollments.length > 0) {
                enrollment = enrollments[0];
            }
        }
    }
    if (!enrollment && email.to) {
        const toAddress = typeof email.to === "string" ? email.to : email.to?.text || email.to?.address;
        if (toAddress) {
            const enrollments = await query(`SELECT * FROM email_sequence_enrollments WHERE email_account_id = ? AND email_address = ? AND status = ? LIMIT 1`, [account.id, toAddress, EMAIL_SEQUENCE_STATUS.SENT]);
            if (enrollments.length > 0) {
                enrollment = enrollments[0];
            }
        }
    }
    if (!enrollment) {
        log?.info({ messageId: email.messageId }, "[CHECK_REPLIES] No enrollment found for email");
        return null;
    }
    const replyId = crypto.randomUUID();
    const snippet = email.text?.substring(0, 500) || email.subject || "";
    const fromAddr = typeof email.from === "string" ? email.from : email.from?.text || email.from?.address;
    const toAddr = typeof email.to === "string" ? email.to : email.to?.text || email.to?.address;
    if (!dryRun) {
        await execute(`INSERT INTO email_replies (id, lead_id, workspace_id, email_account_id, enrollment_id, thread_id, message_id, from_address, to_address, subject, snippet, body_text, body_html, is_read, is_processed, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            replyId, enrollment.lead_id, account.workspace_id, account.id, enrollment.id,
            enrollment.thread_id || null, email.messageId, fromAddr || "", toAddr || "",
            email.subject || "", snippet, email.text || "", email.html || "",
            0, 0, email.date || new Date(),
        ]);
        await execute(`UPDATE email_sequence_enrollments SET status = ?, replied_at = ? WHERE id = ?`, [EMAIL_SEQUENCE_STATUS.REPLIED, email.date || new Date(), enrollment.id]);
        const eventId = crypto.randomUUID();
        await execute(`INSERT INTO email_events (id, workspace_id, email_account_id, lead_id, enrollment_id, message_id, event_type, timestamp, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            eventId, account.workspace_id, account.id, enrollment.lead_id, enrollment.id,
            email.messageId, EMAIL_EVENT_TYPE.REPLIED, email.date || new Date(),
            JSON.stringify({ from_address: email.from }),
        ]);
        const lead = await queryOne(`SELECT * FROM leads WHERE id = ? LIMIT 1`, [enrollment.lead_id]);
        if (lead) {
            const currentReplyCount = typeof lead.email_reply_count === "number" ? lead.email_reply_count : 0;
            await execute(`UPDATE leads SET last_email_at = ?, email_reply_count = ?, inbox_type = ?, updated_at = ? WHERE id = ?`, [email.date || new Date(), currentReplyCount + 1, "email", new Date(), lead.id]);
        }
        if (enrollment.campaign_id) {
            const campaign = await queryOne(`SELECT email_replies_count FROM campaigns WHERE id = ? LIMIT 1`, [enrollment.campaign_id]);
            if (campaign) {
                await db.execute(`UPDATE campaigns SET email_replies_count = ? WHERE id = ?`, [(campaign.email_replies_count || 0) + 1, enrollment.campaign_id]);
            }
        }
        log?.info({ replyId, enrollmentId: enrollment.id }, "[CHECK_REPLIES] Created reply record");
    }
    return { replyId, enrollmentId: enrollment.id };
}
function fetchEmail(imap, uid, log) {
    return new Promise((resolve, reject) => {
        const fetch = imap.fetch(uid, {
            bodies: "",
            struct: true,
        });
        let emailData = null;
        fetch.on("message", (msg) => {
            msg.on("body", (stream) => {
                let buffer = "";
                stream.on("data", (chunk) => {
                    buffer += chunk.toString("utf8");
                });
                stream.on("end", async () => {
                    try {
                        const parsed = await simpleParser(buffer);
                        emailData = {
                            messageId: parsed.messageId || "",
                            inReplyTo: Array.isArray(parsed.inReplyTo) ? parsed.inReplyTo[0] : parsed.inReplyTo,
                            references: Array.isArray(parsed.references) ? parsed.references[0] : parsed.references,
                            from: parsed.from?.[0]?.text || parsed.from?.[0]?.address,
                            to: parsed.to?.[0]?.text || parsed.to?.[0]?.address,
                            subject: parsed.subject ?? undefined,
                            text: parsed.text,
                            html: parsed.html,
                            date: parsed.date,
                            parsed,
                        };
                        resolve(emailData);
                    }
                    catch (parseError) {
                        log?.error({ parseError }, "[CHECK_REPLIES] Failed to parse email");
                        reject(parseError);
                    }
                });
            });
            msg.once("error", (err) => {
                log?.error({ err }, "[CHECK_REPLIES] Message fetch error");
                reject(err);
            });
        });
        fetch.once("error", (err) => {
            log?.error({ err }, "[CHECK_REPLIES] Fetch error");
            reject(err);
        });
    });
}
