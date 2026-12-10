/**
 * Bounce handling for the mailboxes users connect over SMTP / IMAP (migration 221).
 *
 * Two ways a bounce is seen:
 *   (a) the SMTP server refuses the recipient while we send: classifySmtpSendError() reads the nodemailer error (5xx = hard only when it is
 *       a recipient / address rejection; auth failures, relay limits and policy blocks are never a "bad address");
 *   (b) a DSN ("Mail Delivery Subsystem", Postfix, Exchange, Gmail ...) arrives in the IMAP inbox: parseDsn() reads it, and
 *       handleInboundMail() (called from services/inbox/email/ingest.service.ts, which every inbound message passes) records it.
 *
 * A hard bounce suppresses the address on the email channel and emits email.bounced; a soft bounce or a policy block is recorded and emitted
 * but does not suppress. A DSN is only believed for an address this mailbox really sent to (a forged DSN cannot suppress an arbitrary address).
 * email_bounces is unique per source + source_ref, so an inbox that is read again every cron run never counts a bounce twice.
 *
 * Everything that changes behaviour sits behind env flags (lib/email-compliance.ts): EMAIL_BOUNCE_TRACKING for recording,
 * EMAIL_BOUNCE_AUTOPAUSE for pausing a mailbox whose recent hard-bounce rate is over EMAIL_BOUNCE_PAUSE_RATE.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { randomUUID, createHash } from "node:crypto";
import { autopauseSettings, bounceAutopauseEnabled, bounceTrackingEnabled, extractEmailAddress } from "../lib/email-compliance.js";
import { emitComplianceEvent, normaliseIdentifier, suppress } from "./consent.service.js";

export type BounceType = "hard" | "soft" | "blocked" | "complaint";
export type Classified = { type: BounceType; smtpCode: string | null; enhancedCode: string | null; diagnostic: string | null };

const clip = (s: unknown, n: number) => (typeof s === "string" && s.trim() ? s.replace(/\s+/g, " ").trim().slice(0, n) : null);
const ENHANCED = /\b([245])\.(\d{1,3})\.(\d{1,3})\b/;
const SMTP_CODE = /\b([245]\d\d)\b/;

const UNKNOWN_USER = /(user unknown|unknown user|no such user|no such (mailbox|recipient|address)|does(n'?t| not) exist|invalid (recipient|address|mailbox)|recipient (not found|rejected|address rejected)|address (rejected|not found|couldn'?t be found|does not exist)|mailbox (unavailable|not found|does not exist|disabled)|account (is )?(disabled|does not exist|not found)|not a valid (recipient|mailbox)|unrouteable address|domain (not found|does not exist)|no mail ?box here|user not found)/i;
const MAILBOX_FULL = /(mailbox (is )?full|over ?quota|quota exceeded|insufficient (system )?storage)/i;
const POLICY = /(spam|blocked|blacklist|block ?list|denied|policy|reputation|relay|not permitted|rejected due to|dmarc|spf|dkim|authenticat|listed|rate limit|too many)/i;

/** Hard / soft / blocked from an SMTP reply or DSN status. `atRcpt` is true when the refusal came at the RCPT TO step (or in a DSN for that recipient). */
export function classifyStatus(input: { smtpCode?: string | number | null; enhanced?: string | null; text?: string | null; atRcpt?: boolean }): Classified {
    const text = input.text ?? "";
    const enhanced = input.enhanced ?? ENHANCED.exec(text)?.[0] ?? null;
    const codeStr = input.smtpCode != null ? String(input.smtpCode) : SMTP_CODE.exec(text)?.[1] ?? null;
    const base = { smtpCode: codeStr, enhancedCode: enhanced, diagnostic: clip(text, 500) };
    const cls = enhanced ? enhanced[0] : codeStr ? codeStr[0] : null;
    if (cls === "4") return { type: "soft", ...base };
    if (cls !== "5") return { type: "soft", ...base };
    // permanent from here on
    if (MAILBOX_FULL.test(text) || /^5\.2\.[234]$/.test(enhanced ?? "") || codeStr === "552") return { type: "soft", ...base };
    if (/^5\.7\./.test(enhanced ?? "") || /^5\.1\.8$/.test(enhanced ?? "")) return { type: "blocked", ...base };
    // 5.1.x = bad address (5.1.8 is a bad SENDER, above); 5.2.1 = mailbox disabled. 5.4.x is a routing answer (Exchange uses 5.4.1 for "no such recipient" but others for "host did not answer"), so only its text can make it hard.
    if (/^5\.(1\.\d+|2\.1)$/.test(enhanced ?? "")) return { type: "hard", ...base };
    if (UNKNOWN_USER.test(text) && !/relay/i.test(text)) return { type: "hard", ...base };
    if (POLICY.test(text)) return { type: "blocked", ...base };
    if (input.atRcpt && (codeStr === "550" || codeStr === "551" || codeStr === "553")) return { type: "hard", ...base };
    return { type: "blocked", ...base };
}

/**
 * The bounce a nodemailer send error stands for, or null when it says nothing about the recipient (connection, TLS, auth, timeouts, a failure
 * that is not an SMTP reply). Never call this with the mailbox's own login errors: EAUTH and AUTH commands return null.
 */
export function classifySmtpSendError(err: any): Classified | null {
    if (!err) return null;
    const code = String(err.code ?? "");
    const command = String(err.command ?? "").toUpperCase();
    if (["EAUTH", "ECONNECTION", "ECONNREFUSED", "ETIMEDOUT", "ESOCKET", "EDNS", "ETLS", "ECONNRESET", "EPROXY"].includes(code)) return null;
    if (command.startsWith("AUTH") || command === "CONN" || command === "EHLO" || command === "HELO" || command === "STARTTLS") return null;
    const rejected = Array.isArray(err.rejectedErrors) && err.rejectedErrors.length > 0 ? err.rejectedErrors[0] : null;
    const source = rejected ?? err;
    const responseCode = Number(source.responseCode ?? err.responseCode);
    const response = String(source.response ?? err.response ?? source.message ?? err.message ?? "");
    if (!Number.isFinite(responseCode) || responseCode < 400 || responseCode > 599) {
        return code === "EENVELOPE" ? classifyStatus({ text: response, atRcpt: true }) : null;
    }
    const cmd = String(source.command ?? command).toUpperCase();
    const atRcpt = cmd.startsWith("RCPT") || code === "EENVELOPE";
    if (cmd.startsWith("MAIL") && responseCode >= 500) return { type: "blocked", smtpCode: String(responseCode), enhancedCode: ENHANCED.exec(response)?.[0] ?? null, diagnostic: clip(response, 500) };
    return classifyStatus({ smtpCode: responseCode, text: response, atRcpt });
}

// ---------------------------------------------------------------------------------------------------------------- DSN parsing

export type DsnRecipient = { address: string; action: string | null; type: BounceType; smtpCode: string | null; enhancedCode: string | null; diagnostic: string | null };
export type ParsedDsn = { kind: "bounce" | "complaint"; recipients: DsnRecipient[]; originalMessageId: string | null };

type MailLike = {
    from?: { address?: string | null; name?: string | null } | null;
    subject?: string | null;
    text?: string | null;
    attachments?: { name?: string; mime?: string | null; content?: Buffer | null }[];
};

const DAEMON_FROM = /^(mailer-daemon|postmaster|mail delivery (sub)?system|mailerdaemon|bounce[s]?[+-_.\w]*|no-?reply-?bounce)/i;
const BOUNCE_SUBJECT = /(undeliver|delivery (status notification|failure|has failed|incomplete)|failure notice|returned mail|mail delivery failed|could not be delivered|wasn'?t delivered|not delivered|delivery problem|message not delivered|nicht zustellbar|zustellung fehlgeschlagen|non remis|e-?mail non distribu)/i;

function headerBlocks(text: string): Record<string, string>[] {
    return text.split(/\r?\n\s*\r?\n/).map((block) => {
        const h: Record<string, string> = {};
        let last = "";
        for (const line of block.split(/\r?\n/)) {
            const cont = /^[ \t]+(.*)$/.exec(line);
            if (cont && last) {
                h[last] += " " + cont[1]!.trim();
                continue;
            }
            const m = /^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/.exec(line);
            if (m) {
                last = m[1]!.toLowerCase();
                h[last] = (h[last] ? h[last] + " " : "") + m[2]!.trim();
            }
        }
        return h;
    });
}

const afterType = (v: string | undefined) => (v ?? "").replace(/^[a-z0-9-]+;\s*/i, "").trim();

/** Reads a DSN or an abuse (ARF) report. Returns null for anything that does not look like one. */
export function parseDsn(mail: MailLike): ParsedDsn | null {
    const fromAddr = String(mail.from?.address ?? "");
    const local = fromAddr.split("@")[0] ?? "";
    const fromName = String(mail.from?.name ?? "");
    const atts = mail.attachments ?? [];
    const att = (re: RegExp) => atts.find((a) => re.test(String(a.mime ?? "")) && a.content && a.content.length > 0);
    const statusAtt = att(/delivery-status/i);
    const feedbackAtt = att(/feedback-report/i);
    // mailparser does NOT hand message/delivery-status (or, for some reports, message/feedback-report) over as an attachment: it folds the part into
    // `text`. So the machine-readable fields are read from the attachment when there is one, else from the text.
    const bodyText = String(mail.text ?? "");
    const hasStatusFields = /^Final-Recipient:/im.test(bodyText) && /^Action:/im.test(bodyText);
    const hasFeedbackFields = /^Feedback-Type:/im.test(bodyText) && /^(Original-Rcpt-To|Removal-Recipient):/im.test(bodyText);
    const looksLikeBounce = !!statusAtt || hasStatusFields || DAEMON_FROM.test(local) || DAEMON_FROM.test(fromName) || BOUNCE_SUBJECT.test(String(mail.subject ?? ""));
    if (!feedbackAtt && !hasFeedbackFields && !looksLikeBounce) return null;

    const rfc822 = att(/(message\/rfc822|text\/rfc822-headers)/i);
    let originalMessageId: string | null = null;
    if (rfc822) {
        const h = headerBlocks(rfc822.content!.toString("utf8", 0, 20000))[0] ?? {};
        originalMessageId = clip(h["message-id"], 255);
    }
    if (!originalMessageId) {
        const m = /^Message-ID:\s*(<[^>\s]+>)/im.exec(String(mail.text ?? ""));
        originalMessageId = m ? m[1]! : null;
    }

    if (feedbackAtt || hasFeedbackFields) {
        const h = headerBlocks(feedbackAtt ? feedbackAtt.content!.toString("utf8", 0, 20000) : bodyText.slice(0, 20000)).find((b) => b["feedback-type"]) ?? {};
        const addr = extractEmailAddress(afterType(h["original-rcpt-to"]) || afterType(h["removal-recipient"]) || "");
        if (!addr) return null;
        return { kind: "complaint", originalMessageId, recipients: [{ address: addr, action: "complaint", type: "complaint", smtpCode: null, enhancedCode: null, diagnostic: clip(`feedback report: ${h["feedback-type"] ?? "abuse"}`, 500) }] };
    }

    const out: DsnRecipient[] = [];
    if (statusAtt || hasStatusFields) {
        for (const h of headerBlocks(statusAtt ? statusAtt.content!.toString("utf8", 0, 40000) : bodyText.slice(0, 40000))) {
            const rcpt = extractEmailAddress(afterType(h["final-recipient"]) || afterType(h["original-recipient"]) || "");
            if (!rcpt) continue;
            const action = (h["action"] ?? "").toLowerCase() || null;
            if (action && action !== "failed") continue; // delayed / delivered / relayed / expanded are not bounces
            const diag = afterType(h["diagnostic-code"]);
            const c = classifyStatus({ enhanced: ENHANCED.exec(h["status"] ?? "")?.[0] ?? null, text: diag || h["status"] || "", smtpCode: SMTP_CODE.exec(diag)?.[1] ?? null, atRcpt: false });
            out.push({ address: rcpt, action, type: c.type, smtpCode: c.smtpCode, enhancedCode: c.enhancedCode, diagnostic: c.diagnostic });
        }
    }
    if (out.length === 0) {
        // no machine-readable part (some Exchange and older relays): the human text names the address and the code. Only a mail that comes from a
        // mail system (mailer-daemon, postmaster ...) counts: a person whose reply says "not delivered" is not a bounce.
        if (!DAEMON_FROM.test(local) && !DAEMON_FROM.test(fromName)) return null;
        const text = String(mail.text ?? "").slice(0, 20000);
        if (!ENHANCED.test(text) && !SMTP_CODE.test(text)) return null;
        if (/delayed|will keep trying|still trying/i.test(text) && !/permanent|failed|not delivered|couldn'?t be found/i.test(text)) return null;
        const ownDaemon = new Set([fromAddr.toLowerCase()]);
        const found = [...text.matchAll(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map((m) => m[0]!.toLowerCase()).find((a) => !ownDaemon.has(a) && !DAEMON_FROM.test(a.split("@")[0]!));
        const addr = found ? extractEmailAddress(found) : null;
        if (!addr) return null;
        const c = classifyStatus({ text, atRcpt: false });
        out.push({ address: addr, action: "failed", type: c.type, smtpCode: c.smtpCode, enhancedCode: c.enhancedCode, diagnostic: c.diagnostic });
    }
    return out.length > 0 ? { kind: "bounce", recipients: out, originalMessageId } : null;
}

// ------------------------------------------------------------------------------------------------------------------ recording

export type RecordBounceInput = {
    workspaceId: string;
    emailAccountId: string;
    recipient: string;
    type: BounceType;
    source: "smtp_send" | "dsn" | "provider";
    sourceRef: string;
    smtpCode?: string | null;
    enhancedCode?: string | null;
    diagnostic?: string | null;
    leadId?: string | null;
    messageId?: string | null;
    occurredAt?: Date;
    log?: any;
};
export type RecordBounceResult = { created: boolean; suppressed: boolean; recipient: string; autopaused: boolean };

/** Writes one bounce (idempotent). Hard bounces and complaints suppress the address; every new bounce emits its event. */
export async function recordBounce(input: RecordBounceInput): Promise<RecordBounceResult | null> {
    const recipient = normaliseIdentifier("email", input.recipient);
    if (!recipient || !input.workspaceId || !input.emailAccountId) return null;
    const ins = await execute(
        `INSERT IGNORE INTO email_bounces (id, workspace_id, email_account_id, recipient_norm, bounce_type, source, source_ref, smtp_code, enhanced_code, diagnostic, lead_id, message_id, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [randomUUID(), input.workspaceId, input.emailAccountId, recipient, input.type, input.source, input.sourceRef.slice(0, 191), input.smtpCode ?? null, input.enhancedCode ?? null, clip(input.diagnostic, 500), input.leadId ?? null, clip(input.messageId, 255), input.occurredAt ?? new Date()],
    );
    const created = (ins?.affectedRows ?? 0) > 0;
    if (!created) return { created: false, suppressed: false, recipient, autopaused: false };

    let suppressed = false;
    if (input.type === "hard" || input.type === "complaint") {
        await suppress({
            workspaceId: input.workspaceId, channel: "email", identifier: recipient, leadId: input.leadId,
            reason: input.type === "hard" ? "hard_bounce" : "complaint", source: `email_${input.source}`.slice(0, 48), sourceRef: input.sourceRef.slice(0, 191),
            evidence: { smtp_code: input.smtpCode ?? null, enhanced_code: input.enhancedCode ?? null, diagnostic: clip(input.diagnostic, 300), email_account_id: input.emailAccountId },
        });
        suppressed = true;
    }
    await emitComplianceEvent({
        workspaceId: input.workspaceId, action: input.type === "complaint" ? "email.complained" : "email.bounced", actor: { type: "system" },
        leadId: input.leadId, emailAccountId: input.emailAccountId, emailAddress: recipient,
        payload: { recipient, bounce_type: input.type, source: input.source, smtp_code: input.smtpCode ?? null, enhanced_code: input.enhancedCode ?? null, suppressed },
        source: `email_${input.source}`.slice(0, 48), sourceRef: input.sourceRef, log: input.log,
    });

    let autopaused = false;
    if (input.type === "hard" && bounceAutopauseEnabled()) {
        try {
            autopaused = (await evaluateAutopause(input.workspaceId, input.emailAccountId, input.log)).paused;
        } catch (err: any) {
            input.log?.warn?.({ err: err?.message }, "[BOUNCE] auto-pause check failed");
        }
    }
    return { created: true, suppressed, recipient, autopaused };
}

/** Send-time hook: a nodemailer error becomes a bounce when it is one. Never throws. Off unless EMAIL_BOUNCE_TRACKING is on. */
export async function recordSendRejection(input: { account: any; to: string; error: any; leadId?: string | null; stepIndex?: number | null; log?: any }): Promise<Classified | null> {
    if (!bounceTrackingEnabled()) return null;
    try {
        const c = classifySmtpSendError(input.error);
        const to = extractEmailAddress(input.to);
        if (!c || !to) return null;
        const key = input.leadId && typeof input.stepIndex === "number" ? `${input.leadId}:${input.stepIndex}:${to}` : `${to}:${Date.now()}`;
        await recordBounce({
            workspaceId: input.account.workspace_id, emailAccountId: input.account.id, recipient: to, type: c.type, source: "smtp_send",
            sourceRef: key, smtpCode: c.smtpCode, enhancedCode: c.enhancedCode, diagnostic: c.diagnostic, leadId: input.leadId ?? null, log: input.log,
        });
        return c;
    } catch (err: any) {
        input.log?.warn?.({ err: err?.message }, "[BOUNCE] could not record a send rejection");
        return null;
    }
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);
const addressesOf = (raw: string | null): string[] => String(raw ?? "").toLowerCase().match(/[^\s<>,;"']+@[^\s<>,;"']+/g) ?? [];

/**
 * The outgoing mail this mailbox sent to exactly `recipient`; null when there is none.
 *   with the Message-ID the DSN names: only the mail with that very id, and only when its stored to_address holds the recipient as one of its
 *   addresses. No fallback by address: a DSN that names an id this mailbox never used is not about this mailbox's mail.
 *   without an id: the newest mail to that exact address (LIKE only narrows the rows, "bob@x.com" is inside "jimbob@x.com"; the address is then
 *   compared whole).
 */
async function findSentMail(account: any, recipient: string, messageId: string | null): Promise<{ lead_id: string | null; message_id: string | null; matchedBy: "message_id" | "recipient" } | null> {
    const bare = (messageId ?? "").replace(/^<|>$/g, "");
    if (bare) {
        const rows = (await query(
            `SELECT lead_id, message_id, to_address FROM email_replies WHERE workspace_id = ? AND email_account_id = ? AND is_outgoing = 1 AND message_id IN (?, ?) ORDER BY received_at DESC LIMIT 5`,
            [account.workspace_id, account.id, bare, `<${bare}>`],
        )) as { lead_id: string | null; message_id: string | null; to_address: string | null }[];
        const row = rows.find((r) => addressesOf(r.to_address).includes(recipient));
        return row ? { lead_id: row.lead_id, message_id: row.message_id, matchedBy: "message_id" } : null;
    }
    const rows = (await query(
        `SELECT lead_id, message_id, to_address FROM email_replies WHERE workspace_id = ? AND email_account_id = ? AND is_outgoing = 1 AND to_address LIKE ? ORDER BY received_at DESC LIMIT 25`,
        [account.workspace_id, account.id, `%${likeEscape(recipient)}%`],
    )) as { lead_id: string | null; message_id: string | null; to_address: string | null }[];
    const row = rows.find((r) => addressesOf(r.to_address).includes(recipient));
    return row ? { lead_id: row.lead_id, message_id: row.message_id, matchedBy: "recipient" } : null;
}

/** A sender that is a mail system (mailer-daemon, postmaster): the only kind whose bounce we believe without a Message-ID to check it against. */
const MAIL_SYSTEM_SENDER = /^(mailer-daemon|mailerdaemon|postmaster)$/i;

const NO_LEAD = "00000000-0000-0000-0000-000000000000";

/**
 * Inbound hook (services/inbox/email/ingest.service.ts): when the message is a DSN or an abuse report, record each failed recipient this mailbox
 * really sent to. Returns the number of bounces newly recorded. Off unless EMAIL_BOUNCE_TRACKING is on; never throws.
 */
export async function handleInboundMail(account: any, mail: MailLike & { messageId?: string | null; date?: Date }, log?: any): Promise<number> {
    if (!bounceTrackingEnabled()) return 0;
    try {
        if (!account?.workspace_id || !account?.id) return 0;
        const dsn = parseDsn(mail);
        if (!dsn) return 0;
        const fromLocal = String(mail.from?.address ?? "").split("@")[0] ?? "";
        // no original Message-ID: nothing ties this report to a mail we sent, so a person's mail cannot count; only a mail system's can, and only as
        // a soft bounce (counted, never suppressing). An abuse report without an id is ignored.
        if (!dsn.originalMessageId && (dsn.kind === "complaint" || !MAIL_SYSTEM_SENDER.test(fromLocal))) {
            log?.info?.({ kind: dsn.kind }, "[BOUNCE] report without an original Message-ID from a non mail-system sender, ignored");
            return 0;
        }
        const dsnId = clip(mail.messageId, 150) ?? createHash("sha1").update(`${mail.subject ?? ""}|${mail.date?.toISOString?.() ?? ""}`).digest("hex");
        let recorded = 0;
        for (const r of dsn.recipients) {
            const sent = await findSentMail(account, r.address, dsn.originalMessageId);
            if (!sent) {
                log?.info?.({ recipient: r.address }, "[BOUNCE] DSN for an address this mailbox never sent to, ignored");
                continue;
            }
            const leadId = sent.lead_id && sent.lead_id !== NO_LEAD ? sent.lead_id : null;
            const res = await recordBounce({
                workspaceId: account.workspace_id, emailAccountId: account.id, recipient: r.address, type: sent.matchedBy === "recipient" && r.type === "hard" ? "soft" : r.type, source: "dsn",
                sourceRef: `${dsnId}|${r.address}`, smtpCode: r.smtpCode, enhancedCode: r.enhancedCode, diagnostic: r.diagnostic,
                leadId, messageId: dsn.originalMessageId ?? sent.message_id, occurredAt: mail.date, log,
            });
            if (res?.created) recorded++;
        }
        return recorded;
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[BOUNCE] DSN handling failed");
        return 0;
    }
}

// ----------------------------------------------------------------------------------------------------------- rate and auto-pause

export type BounceRate = { sent: number; /** sent plus the sends the SMTP server refused (those never reach email_replies): the denominator of the rate */ attempts: number; hard: number; soft: number; blocked: number; complaints: number; hard_rate: number; window_days: number; since: string };

/** Sends and bounces of one mailbox in the last `windowDays` (or since `notBefore`, whichever is later). Sends are the outgoing rows in email_replies. */
export async function mailboxBounceRate(workspaceId: string, emailAccountId: string, windowDays: number, notBefore?: Date | null): Promise<BounceRate> {
    let since = new Date(Date.now() - windowDays * 86_400_000);
    if (notBefore && notBefore > since) since = notBefore;
    const sent = (await queryOne(`SELECT COUNT(*) AS n FROM email_replies WHERE workspace_id = ? AND email_account_id = ? AND is_outgoing = 1 AND received_at >= ?`, [workspaceId, emailAccountId, since])) as { n: number | string } | null;
    const rows = (await query(`SELECT bounce_type, COUNT(*) AS n FROM email_bounces WHERE workspace_id = ? AND email_account_id = ? AND occurred_at >= ? GROUP BY bounce_type`, [workspaceId, emailAccountId, since])) as { bounce_type: string; n: number | string }[];
    const by = (t: string) => Number(rows.find((r) => r.bounce_type === t)?.n ?? 0);
    // a send the SMTP server refuses at the door leaves a smtp_send bounce and no outgoing row: it is an attempt that failed, so it counts in the denominator
    const refused = (await queryOne(`SELECT COUNT(*) AS n FROM email_bounces WHERE workspace_id = ? AND email_account_id = ? AND source = 'smtp_send' AND occurred_at >= ?`, [workspaceId, emailAccountId, since])) as { n: number | string } | null;
    const n = Number(sent?.n ?? 0);
    const attempts = n + Number(refused?.n ?? 0);
    const hard = by("hard");
    return { sent: n, attempts, hard, soft: by("soft"), blocked: by("blocked"), complaints: by("complaint"), hard_rate: attempts > 0 ? Number((hard / attempts).toFixed(4)) : 0, window_days: windowDays, since: since.toISOString() };
}

/**
 * Pauses the mailbox (status = 'paused', the same state the user can set) when the hard-bounce rate since the last automatic pause is over the
 * threshold and enough mail was sent for the rate to mean something. Only an active mailbox is paused; resuming is the user's call, and the
 * bounces before the pause no longer count after it.
 */
export async function evaluateAutopause(workspaceId: string, emailAccountId: string, log?: any): Promise<{ paused: boolean; rate: BounceRate | null }> {
    const cfg = autopauseSettings();
    const account = (await queryOne(`SELECT id, status FROM email_accounts WHERE id = ? AND workspace_id = ? LIMIT 1`, [emailAccountId, workspaceId])) as { id: string; status: string } | null;
    if (!account || account.status !== "active") return { paused: false, rate: null };
    const health = (await queryOne(`SELECT autopaused_at FROM email_account_deliverability WHERE email_account_id = ? LIMIT 1`, [emailAccountId])) as { autopaused_at: Date | null } | null;
    const rate = await mailboxBounceRate(workspaceId, emailAccountId, cfg.windowDays, health?.autopaused_at ? new Date(health.autopaused_at) : null);
    if (rate.attempts < cfg.minSent || rate.hard_rate <= cfg.rate) return { paused: false, rate };
    const reason = `Paused automatically: ${rate.hard} of ${rate.attempts} emails in the last ${rate.window_days} days hard-bounced (${(rate.hard_rate * 100).toFixed(1)}%, limit ${(cfg.rate * 100).toFixed(1)}%). Check your list, then resume.`;
    const res = await execute(`UPDATE email_accounts SET status = 'paused', error_message = ?, updated_at = NOW(3) WHERE id = ? AND workspace_id = ? AND status = 'active'`, [reason.slice(0, 1000), emailAccountId, workspaceId]);
    if ((res?.affectedRows ?? 0) === 0) return { paused: false, rate };
    await execute(
        `INSERT INTO email_account_deliverability (email_account_id, workspace_id, autopaused_at, autopause_reason, autopause_rate) VALUES (?, ?, NOW(3), ?, ?)
       ON DUPLICATE KEY UPDATE autopaused_at = NOW(3), autopause_reason = VALUES(autopause_reason), autopause_rate = VALUES(autopause_rate)`,
        [emailAccountId, workspaceId, reason.slice(0, 500), rate.hard_rate],
    );
    log?.warn?.({ emailAccountId, rate }, "[BOUNCE] mailbox paused automatically");
    return { paused: true, rate };
}

/** Deliverability summary of one mailbox for the dashboard: rate, paused state and why. */
export async function mailboxDeliverability(workspaceId: string, emailAccountId: string) {
    const cfg = autopauseSettings();
    const account = (await queryOne(`SELECT id, email_address, status, error_message FROM email_accounts WHERE id = ? AND workspace_id = ? LIMIT 1`, [emailAccountId, workspaceId])) as any;
    if (!account) return null;
    const health = (await queryOne(`SELECT autopaused_at, autopause_reason, autopause_rate FROM email_account_deliverability WHERE email_account_id = ? AND workspace_id = ? LIMIT 1`, [emailAccountId, workspaceId])) as any;
    const rate = await mailboxBounceRate(workspaceId, emailAccountId, cfg.windowDays);
    return {
        email_account_id: account.id, email_address: account.email_address, status: account.status,
        paused_automatically: account.status === "paused" && !!health?.autopaused_at, autopaused_at: health?.autopaused_at ?? null, autopause_reason: health?.autopause_reason ?? null,
        rate, thresholds: { hard_bounce_rate: cfg.rate, min_sent: cfg.minSent, window_days: cfg.windowDays }, autopause_enabled: bounceAutopauseEnabled(), tracking_enabled: bounceTrackingEnabled(),
    };
}
