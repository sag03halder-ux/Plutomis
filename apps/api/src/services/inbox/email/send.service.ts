/**
 * Compose, reply and forward from the inbox, through the same safety rails as the bot's sends (B0):
 *
 *   queue    validates the request, runs the checks once (fast feedback) and writes an email_outbox row that waits UNDO_WINDOW_MS.
 *   undo     cancels the row while it is still `queued` (one conditional UPDATE; the worker's claim is the other side of the same race).
 *   dispatch a worker claims the row atomically (queued -> sending) once `send_after` has passed and then, authoritatively:
 *              1. account must be active; recipients must not be suppressed (contact_suppressions, for every lead that has the address or
 *                 belongs to the same person) nor on the workspace's email blacklist; a person can never override a suppression here;
 *              2. one slot of the account's daily cap (and warm-up schedule) is claimed with a single conditional UPDATE, so parallel
 *                 sends can never exceed it; the slot is given back when the send fails;
 *              3. the send is written to outbound_message_log BEFORE the provider call (like every automated send);
 *              4. the provider sends (SMTP or Unipile);
 *              5. the message is stored in the thread store, the lead is touched, activity is recorded and the bot is frozen for the lead
 *                 (a person answered; existing behaviour for LinkedIn chat) and its queued replies are cancelled.
 *            Nothing after step 4 can fail the send or make it repeat: the row is `sent` once the provider accepted it.
 *   sweep    every minute: dispatch rows that are due (the delayed queue job is the fast path), and mark rows stuck in `sending` as failed
 *            with reason unknown_outcome (never retried automatically: the provider may have sent it).
 */
import { execute, query, queryOne } from "@plutomis/db";
import { randomUUID } from "node:crypto";
import { suppressionEnforced } from "../../../lib/email-compliance.js";
import { blockedByChannelSuppressions } from "../../email-suppression-gate.service.js";
import {
    MAX_RECIPIENTS,
    UNDO_WINDOW_MS,
    cleanSubject,
    forwardSubject,
    forwardedBlock,
    newHeaderId,
    normalizeAddress,
    normalizeMessageId,
    parseAddressList,
    replySubject,
    sqlNow,
    textToHtml,
    type Address,
} from "../../../lib/email-inbox.js";
import { recordActivity } from "../../activity.service.js";
import { notify } from "../../notify.service.js";
import { cancelPendingForLeads } from "../../bot/bot-queue.service.js";
import { freezeForHuman } from "../../bot/conversation-state.service.js";
import { registerOutbound } from "../../bot/outbound-log.service.js";
import { findActiveSuppression } from "../../bot/suppression.service.js";
import { computeDailyLimit } from "../../send-email.service.js";
import { AttachmentError, parseStored } from "../../../lib/message-attachments.js";
import { loadAttachmentsForSend, validateAttachmentsForSave } from "../../message-attachments.service.js";
import { EmailInboxError, forbidden, invalid, notFound, requireWrite, visibleAccount, visibleThread, type EmailCtx } from "./access.js";
import { ingestEmail, ownAddresses } from "./ingest.service.js";
import { leadsForEmails } from "./linking.js";
import { emailProviders } from "./providers/index.js";

type Scheduler = (data: { outbox_id: string }, o: { jobId: string; delayMs: number }) => Promise<unknown> | unknown;
let scheduler: Scheduler | null = null;
/** Installed by the server: puts a delayed job on the cron queue so a send goes out right after its undo window. */
export function installEmailSendScheduler(fn: Scheduler | null) {
    scheduler = fn;
}
async function schedule(id: string, delayMs: number) {
    try {
        await scheduler?.({ outbox_id: id }, { jobId: `email-out-${id}-${Date.now()}`, delayMs: Math.max(0, delayMs) });
    } catch {
        /* the minute sweeper picks the row up */
    }
}

const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");
const iso = (d: any) => (d ? new Date(d).toISOString() : null);
const MAX_ATTEMPTS = 3;
const STUCK_MINUTES = 10;

// ---------------------------------------------------------------------------------------------------------------------
// Gate: suppression, blacklist, daily cap
// ---------------------------------------------------------------------------------------------------------------------

export type Gate = { ok: true; leads: { id: string; profile_id: string | null; person_id: string | null }[] } | { ok: false; reason: "suppressed" | "blacklisted"; recipients: string[]; leads: any[] };

/** Is any recipient suppressed or blacklisted? A suppressed person is matched by any lead that has the address or shares its person. */
export async function recipientGate(ws: string, recipients: string[]): Promise<Gate> {
    const emails = [...new Set(recipients.map((r) => r.toLowerCase()))];
    const leads = await leadsForEmails(ws, emails);
    const blocked = new Set<string>();
    for (const l of leads) {
        const sup = await findActiveSuppression(ws, { providerId: l.profile_id, leadIds: [l.id] });
        if (sup) {
            const row = (await queryOne(`SELECT email FROM leads WHERE id = ? AND workspace_id = ?`, [l.id, ws])) as { email: string | null } | null;
            const e = normalizeAddress(row?.email);
            blocked.add(e && emails.includes(e) ? e : emails[0]!);
        }
    }
    if (blocked.size > 0) return { ok: false, reason: "suppressed", recipients: [...blocked], leads };
    const bl = (await query(`SELECT email_address FROM email_blacklist WHERE workspace_id = ? AND email_address IN (${marks(emails.length)})`, [ws, ...emails]).catch(() => [])) as { email_address: string }[];
    if (bl.length > 0) return { ok: false, reason: "blacklisted", recipients: bl.map((b) => b.email_address.toLowerCase()), leads };
    // the consent ledger's own list (unsubscribes, hard bounces, complaints, mirrored stops); off unless EMAIL_SUPPRESSION_ENFORCED is on
    if (suppressionEnforced()) {
        const hit = await blockedByChannelSuppressions(ws, emails);
        if (hit.length > 0) return { ok: false, reason: "suppressed", recipients: hit, leads };
    }
    return { ok: true, leads };
}

const startOfToday = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
};

/** One slot of the account's daily cap, claimed by a single conditional UPDATE (same clock rule as sendEmail: the server's calendar day). */
export async function claimEmailSlot(account: any): Promise<{ claimed: boolean; limit: number }> {
    const limit = computeDailyLimit(account);
    const now = new Date();
    const start = startOfToday();
    // sent_today is assigned before last_sent_at: MariaDB evaluates the SET list left to right
    const res = await execute(
        `UPDATE email_accounts SET sent_today = IF(last_sent_at IS NULL OR last_sent_at < ?, 1, COALESCE(sent_today, 0) + 1), last_sent_at = ?, updated_at = ?
          WHERE id = ? AND workspace_id = ? AND (last_sent_at IS NULL OR last_sent_at < ? OR COALESCE(sent_today, 0) < ?)`,
        [start, now, now, account.id, account.workspace_id, start, limit],
    );
    return { claimed: (res?.affectedRows ?? 0) === 1, limit };
}
export async function releaseEmailSlot(account: any): Promise<void> {
    await execute(`UPDATE email_accounts SET sent_today = GREATEST(COALESCE(sent_today, 0) - 1, 0) WHERE id = ? AND workspace_id = ? AND last_sent_at >= ?`, [account.id, account.workspace_id, startOfToday()]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------------------------------------------------

export type SendInput = {
    kind: "compose" | "reply" | "forward";
    email_account_id?: string;
    thread_id?: string;
    message_id?: string;
    to?: unknown;
    cc?: unknown;
    bcc?: unknown;
    subject?: string;
    body: string;
    reply_all?: boolean;
    draft_id?: string;
    /** references to Files-service files ({ kind: "file", file_id } or { kind: "pitch_deck" }); validated here, read from R2 at dispatch */
    attachments?: unknown;
};

const fromAddressOf = (account: any): { address: string; name: string | null } => {
    let s: any = {};
    try {
        s = typeof account.settings_json === "string" ? JSON.parse(account.settings_json) : account.settings_json ?? {};
    } catch {
        s = {};
    }
    return { address: normalizeAddress(s?.fromEmail) ?? normalizeAddress(account.email_address) ?? String(account.email_address), name: typeof s?.fromName === "string" && s.fromName ? s.fromName : account.name ?? null };
};

function toSql(list: Address[]) {
    return JSON.stringify(list);
}

/** Validates and queues. Returns the outbox row shape; the message goes out after the undo window. */
export async function queueSend(ctx: EmailCtx, input: SendInput) {
    requireWrite(ctx);
    let account: any;
    let thread: any = null;
    let target: any = null;
    if (input.kind === "compose") {
        account = await visibleAccount(ctx, input.email_account_id ?? "");
        if (!account) throw notFound("Email account");
    } else {
        thread = await visibleThread(ctx, input.thread_id ?? "");
        if (!thread) throw notFound();
        const accountId = input.kind === "forward" && input.email_account_id ? input.email_account_id : thread.email_account_id;
        account = await visibleAccount(ctx, accountId);
        if (!account) throw notFound("Email account");
        target = input.message_id
            ? await queryOne(`SELECT * FROM email_messages WHERE id = ? AND workspace_id = ? AND thread_id = ?`, [input.message_id, ctx.workspaceId, thread.id])
            : await queryOne(`SELECT * FROM email_messages WHERE workspace_id = ? AND thread_id = ? ORDER BY (direction = 'in') DESC, sent_at DESC LIMIT 1`, [ctx.workspaceId, thread.id]);
        if (!target) throw notFound("Message");
    }
    if (account.status !== "active") throw new EmailInboxError(409, "account_not_active", `This email account is ${account.status}. Reconnect or resume it in Accounts first.`);

    const own = ownAddresses(account);
    const from = fromAddressOf(account);
    let to = parseAddressList(input.to);
    let cc = parseAddressList(input.cc);
    const bcc = parseAddressList(input.bcc);
    let subject = cleanSubject(input.subject);
    let body = String(input.body ?? "");

    if (input.kind === "reply") {
        if (to.length === 0) {
            const toList = target.direction === "in" ? [{ address: target.from_address, name: target.from_name }] : JSON.parse(target.to_json || "[]");
            to = parseAddressList(toList);
            if (input.reply_all) {
                cc = parseAddressList([...JSON.parse(target.to_json || "[]"), ...JSON.parse(target.cc_json || "[]"), ...cc]).filter((a) => !own.has(a.address) && !to.some((t) => t.address === a.address));
            }
        }
        to = to.filter((a) => !own.has(a.address) || to.length === 1);
        subject = subject || replySubject(thread.subject ?? "");
    } else if (input.kind === "forward") {
        subject = subject || forwardSubject(thread.subject ?? "");
        const origText = String(target.body_text ?? "");
        body = [body.trim(), forwardedBlock({ from: target.from_name ? `${target.from_name} <${target.from_address}>` : target.from_address, date: target.sent_at, subject: target.subject, to: parseAddressList(JSON.parse(target.to_json || "[]")).map((a) => a.address).join(", "), text: origText })].filter(Boolean).join("\n\n");
    }
    if (to.length === 0) throw invalid("to", "Add at least one recipient");
    if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) throw invalid("to", `At most ${MAX_RECIPIENTS} recipients per message`);
    if (!body.trim()) throw invalid("body", "The message is empty");
    if (body.length > 200_000) throw invalid("body", "The message is too long");

    const all = [...to, ...cc, ...bcc].map((a) => a.address);
    const gate = await recipientGate(ctx.workspaceId, all);
    if (!gate.ok) {
        throw new EmailInboxError(409, gate.reason === "suppressed" ? "recipient_suppressed" : "recipient_blacklisted", gate.reason === "suppressed" ? "This person asked not to be contacted. The message was not queued." : "This address is on the workspace's email blacklist. The message was not queued.", { recipients: gate.recipients });
    }
    // fast feedback only: the authoritative claim happens at dispatch
    const sentToday = Number(account.sent_today ?? 0);
    const lastSent = account.last_sent_at ? new Date(account.last_sent_at) : null;
    if (lastSent && lastSent >= startOfToday() && sentToday >= computeDailyLimit(account)) throw new EmailInboxError(429, "daily_limit", "This account reached its daily sending limit. Try again tomorrow or use another account.", { limit: computeDailyLimit(account) });

    // attachments: the files must be live files of THIS workspace, of an allowed type, within the count and the email size limit (checked again at dispatch)
    let attachments: unknown[] = [];
    try {
        attachments = await validateAttachmentsForSave(ctx.workspaceId, input.attachments, "email");
    } catch (err) {
        if (err instanceof AttachmentError) throw invalid("attachments", err.message);
        throw err;
    }

    let inReplyTo: string | null = null;
    let references: string[] = [];
    if (input.kind === "reply" && target) {
        inReplyTo = target.message_header ?? (/^[^:]+@[^:]+$/.test(target.msg_key) ? `<${target.msg_key}>` : null);
        const prior = (await query(`SELECT ref_key FROM email_message_refs WHERE message_id = ?`, [target.id])) as { ref_key: string }[];
        references = [...prior.map((p) => `<${p.ref_key}>`), ...(inReplyTo ? [inReplyTo] : [])].slice(-20);
    }

    const id = randomUUID();
    const headerId = newHeaderId(from.address, randomUUID());
    await execute(
        `INSERT INTO email_outbox (id, workspace_id, user_id, email_account_id, thread_id, draft_id, kind, to_json, cc_json, bcc_json, subject, body_text, in_reply_to_key, references_json, header_id, attachments_json, status, send_after)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)`,
        [id, ctx.workspaceId, ctx.userId, account.id, thread?.id ?? null, input.draft_id ?? null, input.kind, toSql(to), toSql(cc), toSql(bcc), subject, body, normalizeMessageId(inReplyTo), JSON.stringify({ references, in_reply_to: inReplyTo, reply_to_provider_id: target?.provider_id ?? null }), headerId, attachments.length ? JSON.stringify(attachments) : null, new Date(Date.now() + UNDO_WINDOW_MS)],
    );
    await schedule(id, UNDO_WINDOW_MS + 250);
    return getOutbox(ctx, id);
}

const shapeOutbox = (r: any) => ({
    id: r.id as string,
    status: r.status as "queued" | "sending" | "sent" | "canceled" | "failed" | "blocked",
    reason: (r.reason ?? null) as string | null,
    error: (r.error ?? null) as string | null,
    kind: r.kind as string,
    thread_id: (r.thread_id ?? null) as string | null,
    email_account_id: r.email_account_id as string,
    to: JSON.parse(r.to_json || "[]") as Address[],
    cc: JSON.parse(r.cc_json || "[]") as Address[],
    bcc: JSON.parse(r.bcc_json || "[]") as Address[],
    subject: (r.subject ?? "") as string,
    body: (r.body_text ?? "") as string,
    draft_id: (r.draft_id ?? null) as string | null,
    attachments: (Array.isArray(parseStored(r.attachments_json)) ? parseStored(r.attachments_json) : []) as unknown[],
    send_at: iso(r.send_after) as string,
    sent_at: iso(r.sent_at),
    sent_message_id: (r.sent_message_id ?? null) as string | null,
    can_undo: r.status === "queued",
    undo_ms: UNDO_WINDOW_MS,
});

export async function getOutbox(ctx: EmailCtx, id: string) {
    const r = (await queryOne(`SELECT * FROM email_outbox WHERE id = ? AND workspace_id = ? AND user_id = ?`, [id, ctx.workspaceId, ctx.userId])) as any;
    if (!r) throw notFound("Queued message");
    return shapeOutbox(r);
}

/** Cancels a queued message. 409 too_late once a worker has claimed it. */
export async function undoSend(ctx: EmailCtx, id: string) {
    requireWrite(ctx);
    const res = await execute(`UPDATE email_outbox SET status = 'canceled', reason = 'undone' WHERE id = ? AND workspace_id = ? AND user_id = ? AND status = 'queued'`, [id, ctx.workspaceId, ctx.userId]);
    const r = await getOutbox(ctx, id); // 404 for someone else's row
    if ((res?.affectedRows ?? 0) === 0 && r.status !== "canceled") throw new EmailInboxError(409, "too_late", "The message is already on its way and cannot be undone.", { status: r.status });
    return r;
}

// ---------------------------------------------------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------------------------------------------------

async function finish(id: string, status: "blocked" | "failed", reason: string, error?: string | null) {
    await execute(`UPDATE email_outbox SET status = ?, reason = ?, error = ? WHERE id = ?`, [status, reason, error ? String(error).slice(0, 500) : null, id]);
}

async function tellSender(row: any, title: string, body: string, log?: any) {
    await notify(null, {
        workspace_id: row.workspace_id, user_id: row.user_id, type: "email_send_failed", title, body: body.slice(0, 500),
        ...(row.thread_id ? { entity_type: "email_thread" as const, entity_id: row.thread_id, action_url: `/inbox?channel=email&thread=${row.thread_id}` } : { action_url: "/inbox?channel=email" }),
    }, log);
}

export type DispatchResult = { status: "sent" | "blocked" | "failed" | "requeued" | "skipped"; reason?: string };

export async function dispatchOutbox(id: string, deps: { log?: any; r2?: any } = {}): Promise<DispatchResult> {
    const claim = await execute(`UPDATE email_outbox SET status = 'sending', claimed_at = ?, attempts = attempts + 1 WHERE id = ? AND status = 'queued' AND send_after <= ?`, [new Date(), id, new Date()]);
    if ((claim?.affectedRows ?? 0) === 0) return { status: "skipped" };
    const row = (await queryOne(`SELECT * FROM email_outbox WHERE id = ?`, [id])) as any;
    const ws: string = row.workspace_id;
    const log = deps.log;

    const account = (await queryOne(
        `SELECT ea.*, eia.kind AS inbox_kind, eia.external_account_id AS external_account_id FROM email_accounts ea
           LEFT JOIN email_inbox_accounts eia ON eia.workspace_id = ea.workspace_id AND eia.email_account_id = ea.id WHERE ea.id = ? AND ea.workspace_id = ?`,
        [row.email_account_id, ws],
    )) as any;
    if (!account || account.status !== "active") {
        await finish(id, "blocked", "account_not_active", "The email account is not active");
        await tellSender(row, "Email not sent", "The email account is not active. Open Accounts to resume it.", log);
        return { status: "blocked", reason: "account_not_active" };
    }

    const to: Address[] = JSON.parse(row.to_json || "[]");
    const cc: Address[] = JSON.parse(row.cc_json || "[]");
    const bcc: Address[] = JSON.parse(row.bcc_json || "[]");
    const recipients = [...to, ...cc, ...bcc].map((a) => a.address);

    const gate = await recipientGate(ws, recipients);
    if (!gate.ok) {
        await finish(id, "blocked", gate.reason, `Not sent: ${gate.reason}`);
        await tellSender(row, "Email not sent", gate.reason === "suppressed" ? "A recipient asked not to be contacted, so the message was not sent." : "A recipient is on the email blacklist, so the message was not sent.", log);
        return { status: "blocked", reason: gate.reason };
    }

    // Attachments are read now, before a slot of the daily cap is claimed and before anything is sent. A file that was deleted, is too large, is of a
    // refused type, or cannot be read blocks the message like a suppressed recipient does (status blocked, the sender is told). Never sent without it.
    const loaded = await loadAttachmentsForSend(deps.r2, ws, row.attachments_json, "email");
    if (!loaded.ok) {
        await finish(id, "blocked", loaded.code, loaded.message);
        await tellSender(row, "Email not sent", loaded.message, log);
        return { status: "blocked", reason: loaded.code };
    }

    const slot = await claimEmailSlot(account);
    if (!slot.claimed) {
        await finish(id, "blocked", "daily_limit", `Daily limit of ${slot.limit} reached`);
        await tellSender(row, "Email not sent", `The account reached its daily limit of ${slot.limit} emails. Send it again tomorrow or from another account.`, log);
        return { status: "blocked", reason: "daily_limit" };
    }

    const from = fromAddressOf(account);
    const refs = JSON.parse(row.references_json || "{}") as { references?: string[]; in_reply_to?: string | null; reply_to_provider_id?: string | null };
    const leadIds = [...new Set([...gate.leads.map((l) => l.id), ...(row.thread_id ? [((await queryOne(`SELECT lead_id FROM email_threads WHERE id = ? AND workspace_id = ?`, [row.thread_id, ws])) as any)?.lead_id] : []).filter(Boolean)])] as string[];
    const primaryLead = leadIds[0] ?? null;

    // the ledger entry exists before the provider is called, with the Message-ID we chose
    const ledgerId = await registerOutbound({ workspaceId: ws, leadId: primaryLead, accountRef: account.id, chatId: null, origin: "email", text: `${row.subject}\n${row.body_text}` });
    if (ledgerId) await execute(`UPDATE outbound_message_log SET provider_message_id = ? WHERE id = ?`, [row.header_id, ledgerId]).catch(() => undefined);
    const undoLedger = () => (ledgerId ? execute(`DELETE FROM outbound_message_log WHERE id = ?`, [ledgerId]).catch(() => undefined) : Promise.resolve());

    const out = {
        from: from.address, fromName: from.name, to, cc, bcc, subject: row.subject, text: row.body_text, html: textToHtml(row.body_text), messageId: row.header_id,
        inReplyTo: refs.in_reply_to ?? null, references: refs.references ?? [], replyToProviderId: refs.reply_to_provider_id ?? null,
        attachments: loaded.files.map((f) => ({ filename: f.name, contentType: f.mime, content: f.bytes })),
    };
    let providerMessageId = row.header_id as string;
    let providerId: string | null = null;
    try {
        const providers = emailProviders();
        if (account.inbox_kind === "unipile" || account.provider === "unipile") {
            if (!account.external_account_id) throw new Error("This email account is not fully connected. Reconnect it and try again.");
            const r = await providers.unipile.send(account.external_account_id, out);
            providerId = r.providerId;
            providerMessageId = r.messageId ?? providerMessageId;
        } else if (account.smtp_host) {
            const r = await providers.smtpSend(account, out);
            providerMessageId = r.messageId || providerMessageId;
        } else throw new Error("This account has no SMTP settings");
    } catch (err: any) {
        const message = String(err?.message ?? err);
        await releaseEmailSlot(account);
        await undoLedger();
        log?.warn?.({ err: message, outbox: id }, "[email-inbox] provider send failed");
        if (row.attempts < MAX_ATTEMPTS) {
            const delaySec = 60 * row.attempts;
            await execute(`UPDATE email_outbox SET status = 'queued', reason = 'retrying', error = ?, send_after = ? WHERE id = ?`, [message.slice(0, 500), new Date(Date.now() + delaySec * 1000), id]);
            await schedule(id, delaySec * 1000 + 250);
            return { status: "requeued", reason: "send_failed" };
        }
        await finish(id, "failed", "send_failed", message);
        await tellSender(row, "Email not sent", `The mail server refused the message: ${message}`.slice(0, 400), log);
        return { status: "failed", reason: "send_failed" };
    }

    // --- sent: from here nothing may fail the send or repeat it ---
    let messageRowId: string | null = null;
    let threadId: string | null = row.thread_id ?? null;
    try {
        const res = await ingestEmail(account, {
            source: "send", providerId, messageId: row.header_id, inReplyTo: refs.in_reply_to ?? null, references: refs.references ?? [], from: { address: from.address, name: from.name }, to, cc, bcc,
            subject: row.subject, text: row.body_text, html: out.html, date: new Date(), folder: "sent", attachments: [],
        }, { r2: deps.r2, log });
        messageRowId = (res as any).messageId ?? null;
        threadId = (res as any).threadId ?? threadId;
        if (messageRowId) await execute(`UPDATE email_messages SET sent_by_user_id = ? WHERE id = ?`, [row.user_id, messageRowId]);
        // the sent copy lists what was attached; the rows point at the Files-service files (no second copy of the bytes)
        if (messageRowId && threadId && loaded.files.length > 0) {
            for (const f of loaded.files) {
                await execute(
                    `INSERT INTO email_attachments (id, workspace_id, message_id, thread_id, name, mime, size_bytes, content_id, is_inline, provider_ref, file_id, status, blocked_reason)
                     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, ?, 'stored', NULL)`,
                    [randomUUID(), ws, messageRowId, threadId, f.name.slice(0, 255), f.mime, f.bytes.length, f.file_id],
                ).catch(() => undefined);
            }
            await execute(`UPDATE email_threads SET has_attachments = 1 WHERE id = ? AND workspace_id = ?`, [threadId, ws]).catch(() => undefined);
        }
        if (providerMessageId !== row.header_id) log?.info?.({ outbox: id }, "[email-inbox] provider assigned its own Message-ID");
        if (threadId) {
            await execute(`INSERT INTO email_thread_user_state (workspace_id, user_id, thread_id, read_at) VALUES (?, ?, ?, ${sqlNow()}) ON DUPLICATE KEY UPDATE read_at = ${sqlNow()}, force_unread = 0`, [ws, row.user_id, threadId]);
        }
    } catch (err: any) {
        log?.error?.({ err: String(err?.message ?? err), outbox: id }, "[email-inbox] sent, but storing the message failed");
    }
    await execute(`UPDATE email_outbox SET status = 'sent', reason = NULL, error = NULL, sent_at = ?, sent_message_id = ?, thread_id = COALESCE(?, thread_id) WHERE id = ?`, [new Date(), messageRowId, threadId, id]);
    if (row.draft_id) await execute(`DELETE FROM email_drafts WHERE id = ? AND workspace_id = ? AND user_id = ?`, [row.draft_id, ws, row.user_id]).catch(() => undefined);

    try {
        if (leadIds.length > 0) {
            const now = new Date();
            await execute(`UPDATE leads SET last_email_at = ?, email_thread_id = ?, email_account_id = ?, inbox_type = 'email', updated_at = ? WHERE id = ? AND workspace_id = ?`, [now, row.header_id, account.id, now, primaryLead, ws]);
            await recordActivity(null, {
                workspace_id: ws, actor_type: "user", actor_id: row.user_id, entity: { type: "lead", id: primaryLead! }, action: "email_sent",
                payload: { thread_id: threadId, subject: String(row.subject).slice(0, 200), via: "inbox" }, source: "email_inbox", source_ref: `send:${id}`,
            });
            // a person answered: the bot stays out for this person (7 days, like a human message in a LinkedIn chat) and drops what it had queued
            for (const lid of leadIds) await freezeForHuman(ws, lid, null);
            await cancelPendingForLeads(ws, leadIds, "a person replied by email");
        }
    } catch (err: any) {
        log?.warn?.({ err: String(err?.message ?? err), outbox: id }, "[email-inbox] sent, but lead bookkeeping failed");
    }
    return { status: "sent" };
}

// ---------------------------------------------------------------------------------------------------------------------
// Sweeper
// ---------------------------------------------------------------------------------------------------------------------

export async function sweepOutbox(deps: { log?: any; r2?: any } = {}) {
    const due = (await query(`SELECT id FROM email_outbox WHERE status = 'queued' AND send_after <= ? ORDER BY send_after LIMIT 50`, [new Date()])) as { id: string }[];
    let sent = 0;
    for (const d of due) {
        try {
            const r = await dispatchOutbox(d.id, deps);
            if (r.status === "sent") sent++;
        } catch (err: any) {
            deps.log?.error?.({ err: String(err?.message ?? err), outbox: d.id }, "[email-inbox] dispatch crashed");
        }
    }
    const stuck = (await query(`SELECT * FROM email_outbox WHERE status = 'sending' AND claimed_at < ? LIMIT 50`, [new Date(Date.now() - STUCK_MINUTES * 60_000)])) as any[];
    for (const r of stuck) {
        const res = await execute(`UPDATE email_outbox SET status = 'failed', reason = 'unknown_outcome', error = 'The send did not finish. It may or may not have gone out: check the Sent folder before sending again.' WHERE id = ? AND status = 'sending'`, [r.id]);
        if ((res?.affectedRows ?? 0) > 0) await tellSender(r, "Email may not have been sent", "The send did not finish. Check the Sent folder before sending it again.", deps.log);
    }
    await execute(`DELETE FROM email_outbox WHERE status IN ('sent', 'canceled') AND updated_at < ?`, [new Date(Date.now() - 30 * 86400_000)]).catch(() => undefined);
    return { dispatched: due.length, sent, stuck: stuck.length };
}

export { forbidden };
