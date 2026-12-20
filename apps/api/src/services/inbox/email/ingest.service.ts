/**
 * Idempotent ingest of one email into the thread store.
 *
 *  - The dedupe key is msg_key (normalised Message-ID, else the provider id): the same message arriving twice, from the poller and from
 *    Unipile, from the Sent folder after our own send, or twice from one source, is stored once (INSERT IGNORE on the unique key).
 *  - Threads are found by the provider thread id, by In-Reply-To / References, and by messages that reference this one (a reply that
 *    arrives before its parent). After the insert the lookup runs again, so two messages ingested at the same moment still end up in one
 *    thread (the later check sees the other's row) and threads that turn out to be one are merged into the oldest.
 *  - Thread aggregates are recomputed from the messages, so arrival order never matters.
 *  - HTML is sanitised before it is stored (lib/email-sanitize.ts). Attachments are listed; bytes go to the Files store when it is
 *    configured and the file passes its allow-list and size cap, otherwise they stay at the provider or are marked blocked.
 *  - Side effects (search entry, lead activity, bell notification, human takeover) never fail the ingest.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { randomUUID } from "node:crypto";
import {
    FRESH_MESSAGE_MS,
    cleanSubject,
    messageKey,
    normalizeAddress,
    normalizeMessageId,
    referenceKeys,
    snippetOf,
    type Address,
} from "../../../lib/email-inbox.js";
import { htmlToPlainText, sanitizeEmailHtml } from "../../../lib/email-sanitize.js";
import { recordActivity } from "../../activity.service.js";
import { bounceTrackingEnabled } from "../../../lib/email-compliance.js";
import { handleInboundMail } from "../../email-bounce.service.js";
import { importAttachment } from "../../files.service.js";
import { notify } from "../../notify.service.js";
import { cancelPendingForLeads } from "../../bot/bot-queue.service.js";
import { freezeForHuman } from "../../bot/conversation-state.service.js";
import { ensureInboxAccount, memberCanSeeAccount } from "./access.js";
import { autoLinkThread, leadsForEmails, matchByEmails } from "./linking.js";
import { indexEmailThread, removeEmailThreadIndex } from "./search.js";
import type { NormalizedEmail } from "./types.js";
import { publish } from "../../realtime.service.js";

export type IngestOptions = { r2?: any; log?: any; queues?: any };
export type IngestResult =
    | { inserted: true; messageId: string; threadId: string }
    | { inserted: false; reason: "duplicate" | "disabled" | "out_of_scope" | "invalid"; messageId?: string; threadId?: string };

const json = (v: unknown) => JSON.stringify(v);
const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");
const BODY_TEXT_MAX = 200_000;

/** The mailbox's own addresses: the account address, the configured from address and the login. */
export function ownAddresses(account: any): Set<string> {
    const out = new Set<string>();
    const add = (v: unknown) => {
        const a = normalizeAddress(v);
        if (a) out.add(a);
    };
    add(account.email_address);
    add(account.smtp_user);
    try {
        const s = typeof account.settings_json === "string" ? JSON.parse(account.settings_json) : account.settings_json ?? {};
        add(s?.fromEmail);
    } catch {
        /* no settings */
    }
    return out;
}

/** Threads that this message belongs to by any evidence: provider thread id, ancestors it cites, messages that cite it. Oldest first. */
async function relatedThreadIds(ws: string, accountId: string, input: { threadKey: string | null; key: string; refs: string[] }): Promise<string[]> {
    const ids = new Set<string>();
    if (input.threadKey) {
        const rows = (await query(`SELECT id FROM email_threads WHERE workspace_id = ? AND email_account_id = ? AND thread_key = ?`, [ws, accountId, input.threadKey])) as { id: string }[];
        rows.forEach((r) => ids.add(r.id));
    }
    if (input.refs.length > 0) {
        const rows = (await query(
            `SELECT DISTINCT thread_id FROM email_messages WHERE workspace_id = ? AND email_account_id = ? AND msg_key IN (${marks(input.refs.length)})`,
            [ws, accountId, ...input.refs],
        )) as { thread_id: string }[];
        rows.forEach((r) => ids.add(r.thread_id));
    }
    const kids = (await query(
        `SELECT DISTINCT m.thread_id FROM email_message_refs r JOIN email_messages m ON m.id = r.message_id
          WHERE r.workspace_id = ? AND r.email_account_id = ? AND r.ref_key = ?`,
        [ws, accountId, input.key],
    )) as { thread_id: string }[];
    kids.forEach((r) => ids.add(r.thread_id));
    if (ids.size === 0) return [];
    const list = [...ids];
    const ordered = (await query(`SELECT id FROM email_threads WHERE workspace_id = ? AND id IN (${marks(list.length)}) ORDER BY created_at, id`, [ws, ...list])) as { id: string }[];
    return ordered.map((r) => r.id);
}

/** Moves everything of the victim threads into the survivor and removes them. Idempotent. */
export async function mergeThreads(ws: string, survivorId: string, victimIds: string[]): Promise<void> {
    for (const v of victimIds.filter((x) => x !== survivorId)) {
        await execute(`UPDATE email_messages SET thread_id = ? WHERE workspace_id = ? AND thread_id = ?`, [survivorId, ws, v]);
        await execute(`UPDATE email_attachments SET thread_id = ? WHERE workspace_id = ? AND thread_id = ?`, [survivorId, ws, v]);
        await execute(
            `INSERT IGNORE INTO email_participants (thread_id, workspace_id, address, name, is_self, last_role)
             SELECT ?, workspace_id, address, name, is_self, last_role FROM email_participants WHERE thread_id = ? AND workspace_id = ?`,
            [survivorId, v, ws],
        );
        await execute(`DELETE FROM email_participants WHERE thread_id = ? AND workspace_id = ?`, [v, ws]);
        await execute(
            `INSERT IGNORE INTO email_thread_user_state (workspace_id, user_id, thread_id, read_at, force_unread, starred, archived_at, snoozed_until)
             SELECT workspace_id, user_id, ?, read_at, force_unread, starred, archived_at, snoozed_until FROM email_thread_user_state WHERE thread_id = ? AND workspace_id = ?`,
            [survivorId, v, ws],
        );
        await execute(`DELETE FROM email_thread_user_state WHERE thread_id = ? AND workspace_id = ?`, [v, ws]);
        await execute(`UPDATE IGNORE email_drafts SET thread_id = ? WHERE workspace_id = ? AND thread_id = ?`, [survivorId, ws, v]);
        await execute(`DELETE FROM email_drafts WHERE workspace_id = ? AND thread_id = ?`, [ws, v]);
        await execute(`UPDATE email_outbox SET thread_id = ? WHERE workspace_id = ? AND thread_id = ?`, [survivorId, ws, v]);
        await execute(
            `UPDATE email_threads t JOIN email_threads o ON o.id = ? AND o.workspace_id = t.workspace_id
                SET t.assignee_user_id = COALESCE(t.assignee_user_id, o.assignee_user_id), t.assigned_at = COALESCE(t.assigned_at, o.assigned_at),
                    t.person_id = COALESCE(t.person_id, o.person_id), t.lead_id = COALESCE(t.lead_id, o.lead_id),
                    t.link_source = IF(t.link_source IS NULL AND (o.person_id IS NOT NULL OR o.lead_id IS NOT NULL), o.link_source, t.link_source)
              WHERE t.id = ? AND t.workspace_id = ?`,
            [v, survivorId, ws],
        );
        await execute(`DELETE FROM email_threads WHERE id = ? AND workspace_id = ?`, [v, ws]);
        await removeEmailThreadIndex(ws, v).catch(() => undefined);
    }
}

/** Recomputes a thread's aggregates from its messages. Deletes a thread that has none left. */
export async function recomputeThread(ws: string, threadId: string): Promise<void> {
    const agg = (await queryOne(
        `SELECT COUNT(*) AS n, MIN(sent_at) AS first_at, MAX(sent_at) AS last_at,
            MAX(CASE WHEN direction = 'in' THEN sent_at END) AS last_in, MAX(CASE WHEN direction = 'out' THEN sent_at END) AS last_out
           FROM email_messages WHERE workspace_id = ? AND thread_id = ?`,
        [ws, threadId],
    )) as any;
    if (!agg || Number(agg.n) === 0) {
        await execute(`DELETE FROM email_threads WHERE id = ? AND workspace_id = ?`, [threadId, ws]);
        await removeEmailThreadIndex(ws, threadId).catch(() => undefined);
        return;
    }
    const [first, last, att, parts] = (await Promise.all([
        queryOne(`SELECT subject FROM email_messages WHERE workspace_id = ? AND thread_id = ? ORDER BY sent_at ASC, created_at ASC LIMIT 1`, [ws, threadId]),
        queryOne(`SELECT snippet FROM email_messages WHERE workspace_id = ? AND thread_id = ? ORDER BY sent_at DESC, created_at DESC LIMIT 1`, [ws, threadId]),
        queryOne(`SELECT 1 AS x FROM email_attachments WHERE workspace_id = ? AND thread_id = ? AND is_inline = 0 LIMIT 1`, [ws, threadId]),
        query(`SELECT address, name FROM email_participants WHERE workspace_id = ? AND thread_id = ? ORDER BY is_self ASC, address ASC LIMIT 8`, [ws, threadId]),
    ])) as any[];
    await execute(
        `UPDATE email_threads SET message_count = ?, first_message_at = ?, last_message_at = ?, last_inbound_at = ?, last_outbound_at = ?,
            subject = ?, snippet = ?, has_attachments = ?, participants_json = ? WHERE id = ? AND workspace_id = ?`,
        [Number(agg.n), agg.first_at, agg.last_at, agg.last_in ?? null, agg.last_out ?? null, first?.subject ?? null, last?.snippet ?? null, att ? 1 : 0, json((parts ?? []).map((p: any) => ({ address: p.address, name: p.name }))), threadId, ws],
    );
}

async function upsertParticipants(ws: string, threadId: string, own: Set<string>, email: NormalizedEmail): Promise<void> {
    const rows: { a: Address; role: string }[] = [];
    if (email.from) rows.push({ a: email.from, role: "from" });
    for (const a of email.to) rows.push({ a, role: "to" });
    for (const a of email.cc) rows.push({ a, role: "cc" });
    for (const a of email.bcc) rows.push({ a, role: "bcc" });
    for (const { a, role } of rows) {
        const address = normalizeAddress(a.address);
        if (!address) continue;
        await execute(
            `INSERT INTO email_participants (thread_id, workspace_id, address, name, is_self, last_role) VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE name = COALESCE(VALUES(name), name), last_role = VALUES(last_role)`,
            [threadId, ws, address, a.name ? String(a.name).slice(0, 255) : null, own.has(address) ? 1 : 0, role],
        );
    }
}

async function storeAttachments(ws: string, messageRowId: string, threadId: string, email: NormalizedEmail, opts: IngestOptions): Promise<void> {
    for (const a of email.attachments.slice(0, 50)) {
        const id = randomUUID();
        let status: "stored" | "provider" | "blocked" = a.providerRef ? "provider" : "blocked";
        let reason: string | null = a.providerRef ? null : "storage_unavailable";
        let fileId: string | null = null;
        if (a.content && a.content.length > 0 && opts.r2) {
            try {
                const res = await importAttachment({ r2: opts.r2, queues: opts.queues, log: opts.log }, { workspace_id: ws, source: "email", source_ref: `email:${messageRowId}`, name: a.name, mime: a.mime ?? undefined, bytes: a.content });
                if (res.imported) {
                    status = "stored";
                    fileId = res.file.id;
                    reason = null;
                } else {
                    status = "blocked";
                    reason = res.reason.slice(0, 32);
                }
            } catch (err: any) {
                opts.log?.warn?.({ err: String(err?.message ?? err) }, "[email-inbox] attachment import failed");
                status = a.providerRef ? "provider" : "blocked";
                reason = a.providerRef ? null : "import_failed";
            }
        }
        await execute(
            `INSERT INTO email_attachments (id, workspace_id, message_id, thread_id, name, mime, size_bytes, content_id, is_inline, provider_ref, file_id, status, blocked_reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, ws, messageRowId, threadId, a.name.slice(0, 255), a.mime ? a.mime.slice(0, 127) : null, Math.max(0, Math.trunc(a.size || a.content?.length || 0)), a.contentId?.slice(0, 255) ?? null, a.inline ? 1 : 0, a.providerRef?.slice(0, 255) ?? null, fileId, status, reason],
        );
    }
}

/** Was this outbound message sent by the platform (campaign sequence, bot or inbox send)? Then it is not a person typing in a mail client. */
async function sentByPlatform(ws: string, headerRaw: string | null | undefined, key: string): Promise<boolean> {
    const variants = [...new Set([headerRaw ?? "", key, `<${key}>`].filter(Boolean))];
    const ledger = await queryOne(`SELECT id FROM outbound_message_log WHERE workspace_id = ? AND provider_message_id IN (${marks(variants.length)}) LIMIT 1`, [ws, ...variants]);
    if (ledger) return true;
    const legacy = await queryOne(`SELECT id FROM email_replies WHERE workspace_id = ? AND message_id IN (${marks(variants.length)}) LIMIT 1`, [ws, ...variants]).catch(() => null);
    return !!legacy;
}

export async function ingestEmail(account: any, email: NormalizedEmail, opts: IngestOptions = {}): Promise<IngestResult> {
    const ws: string = account.workspace_id;
    const accountId: string = account.id;
    if (!ws || !accountId) return { inserted: false, reason: "invalid" };
    await ensureInboxAccount(account);
    const settings = (await queryOne(`SELECT enabled, scope FROM email_inbox_accounts WHERE workspace_id = ? AND email_account_id = ?`, [ws, accountId])) as { enabled: number; scope: string } | null;
    if (settings && Number(settings.enabled) === 0) return { inserted: false, reason: "disabled" };

    const own = ownAddresses(account);
    const fromAddr = normalizeAddress(email.from?.address);
    const subject = cleanSubject(email.subject);
    const key = messageKey({ messageId: email.messageId, providerId: email.providerId, fallback: `${fromAddr}|${email.date?.toISOString?.()}|${subject}` });
    const direction: "in" | "out" = email.folder === "sent" || email.source === "send" || (fromAddr !== null && own.has(fromAddr)) ? "out" : "in";

    // duplicate: the same Message-ID, or the same provider id (our own send comes back from the provider under another Message-ID)
    const dup = (await queryOne(`SELECT id, thread_id FROM email_messages WHERE workspace_id = ? AND email_account_id = ? AND msg_key = ? LIMIT 1`, [ws, accountId, key])) as any;
    if (dup) return { inserted: false, reason: "duplicate", messageId: dup.id, threadId: dup.thread_id };
    if (email.providerId) {
        const byProvider = (await queryOne(`SELECT id, thread_id FROM email_messages WHERE workspace_id = ? AND email_account_id = ? AND provider_id = ? LIMIT 1`, [ws, accountId, email.providerId])) as any;
        if (byProvider) return { inserted: false, reason: "duplicate", messageId: byProvider.id, threadId: byProvider.thread_id };
    }

    // [consent-ledger hook 4/4] EMAIL_BOUNCE_TRACKING (default off): an inbound DSN or abuse report is recorded as a bounce / complaint. Runs once per message
    // (after the duplicate checks, so a re-sync does not redo it) and only for inbound mail: our own sent copy can quote a bounce but is never one.
    // Flag off = returns 0 at once; never throws.
    if (bounceTrackingEnabled() && direction === "in") await handleInboundMail(account, { from: email.from, subject: email.subject, text: email.text, attachments: email.attachments, messageId: email.messageId, date: email.date }, opts.log);

    const refs = referenceKeys(email.inReplyTo, email.references);
    const providerThreadKey = email.threadId ? `t:${email.threadId}`.slice(0, 250) : null;
    const related = await relatedThreadIds(ws, accountId, { threadKey: providerThreadKey, key, refs });

    if (settings?.scope === "leads_only" && related.length === 0) {
        const externals = [email.from, ...email.to, ...email.cc].map((a) => normalizeAddress(a?.address)).filter((a): a is string => !!a && !own.has(a));
        const m = await matchByEmails(ws, externals);
        if (!m.personId && !m.leadId) return { inserted: false, reason: "out_of_scope" };
    }

    // sanitise before anything is stored
    const sanitized = email.html ? sanitizeEmailHtml(email.html) : null;
    const bodyText = (email.text && email.text.trim() ? email.text : sanitized ? htmlToPlainText(sanitized.html) : "").slice(0, BODY_TEXT_MAX);
    const sentAt = email.date instanceof Date && !Number.isNaN(email.date.getTime()) ? email.date : new Date();

    let threadId = related[0];
    if (!threadId) {
        threadId = randomUUID();
        const threadKey = providerThreadKey ?? key;
        await execute(
            `INSERT IGNORE INTO email_threads (id, workspace_id, email_account_id, thread_key, subject, last_message_at) VALUES (?, ?, ?, ?, ?, ?)`,
            [threadId, ws, accountId, threadKey, subject || null, sentAt],
        );
        const row = (await queryOne(`SELECT id FROM email_threads WHERE workspace_id = ? AND email_account_id = ? AND thread_key = ?`, [ws, accountId, threadKey])) as { id: string };
        threadId = row.id;
    }

    const messageRowId = randomUUID();
    const headerRaw = email.messageId ? String(email.messageId).trim().slice(0, 998) : null;
    const res = await execute(
        `INSERT IGNORE INTO email_messages
           (id, workspace_id, email_account_id, thread_id, msg_key, message_header, provider_id, direction, from_address, from_name, to_json, cc_json, bcc_json, subject, snippet,
            body_text, body_html, remote_images, trackers_removed, in_reply_to_key, sent_at, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            messageRowId, ws, accountId, threadId, key, headerRaw, email.providerId ?? null, direction, fromAddr ?? "", email.from?.name ? String(email.from.name).slice(0, 255) : null,
            json(email.to), json(email.cc), json(email.bcc), subject || null, snippetOf(bodyText), bodyText || null, sanitized?.html ?? null,
            sanitized?.remoteImages ?? 0, sanitized?.trackersRemoved ?? 0, normalizeMessageId(email.inReplyTo), sentAt, email.source,
        ],
    );
    if ((res?.affectedRows ?? 0) === 0) {
        // lost a race with the same message: the winner's row is the message
        const winner = (await queryOne(`SELECT id, thread_id FROM email_messages WHERE workspace_id = ? AND email_account_id = ? AND msg_key = ?`, [ws, accountId, key])) as any;
        return { inserted: false, reason: "duplicate", messageId: winner?.id, threadId: winner?.thread_id };
    }
    for (const r of refs) await execute(`INSERT IGNORE INTO email_message_refs (message_id, workspace_id, email_account_id, ref_key) VALUES (?, ?, ?, ?)`, [messageRowId, ws, accountId, r]);
    await upsertParticipants(ws, threadId, own, email);
    await storeAttachments(ws, messageRowId, threadId, email, opts);

    // second look: messages ingested at the same moment, or a parent that arrived first, may make several threads one
    const after = await relatedThreadIds(ws, accountId, { threadKey: providerThreadKey, key, refs });
    const own_ = (await queryOne(`SELECT thread_id FROM email_messages WHERE id = ?`, [messageRowId])) as { thread_id: string };
    const all = [...new Set([...after, own_.thread_id])];
    if (all.length > 1) {
        const ordered = (await query(`SELECT id FROM email_threads WHERE workspace_id = ? AND id IN (${marks(all.length)}) ORDER BY created_at, id`, [ws, ...all])) as { id: string }[];
        const survivor = ordered[0]!.id;
        await mergeThreads(ws, survivor, ordered.slice(1).map((o) => o.id));
        threadId = survivor;
    } else threadId = own_.thread_id;

    await recomputeThread(ws, threadId);
    const relinked = await autoLinkThread(ws, threadId).catch(() => false);
    void relinked;
    await indexEmailThread(ws, threadId).catch((err) => opts.log?.warn?.({ err: String(err) }, "[email-inbox] search index"));
    await afterInsert(account, { ws, threadId, messageRowId, key, headerRaw, direction, email, subject, bodyText, sentAt, fromAddr, own }, opts).catch((err) => opts.log?.warn?.({ err: String(err?.message ?? err) }, "[email-inbox] side effects failed"));
    // a signal only: the unified inbox refetches its list (never throws)
    void publish(ws, { type: "inbox.changed", conversation_key: `em:${threadId}` });
    return { inserted: true, messageId: messageRowId, threadId };
}

async function afterInsert(account: any, m: { ws: string; threadId: string; messageRowId: string; key: string; headerRaw: string | null; direction: "in" | "out"; email: NormalizedEmail; subject: string; bodyText: string; sentAt: Date; fromAddr: string | null; own: Set<string> }, opts: IngestOptions) {
    const fresh = Date.now() - m.sentAt.getTime() < FRESH_MESSAGE_MS;
    const thread = (await queryOne(`SELECT id, lead_id, person_id, assignee_user_id, subject FROM email_threads WHERE id = ? AND workspace_id = ?`, [m.threadId, m.ws])) as any;
    if (!thread?.lead_id) return;
    const lead = (await queryOne(`SELECT id, name FROM leads WHERE id = ? AND workspace_id = ?`, [thread.lead_id, m.ws])) as any;
    if (!lead) return;
    const who = m.email.from?.name || m.fromAddr || "A contact";

    if (m.direction === "in") {
        await recordActivity(null, {
            workspace_id: m.ws, actor_type: "contact", actor_id: m.fromAddr ?? "", entity: { type: "lead", id: lead.id }, action: "email_received",
            payload: { thread_id: m.threadId, subject: m.subject.slice(0, 200), ...(m.email.autoReply ? { auto_reply: true } : {}) }, occurred_at: m.sentAt, source: "email_inbox", source_ref: `in:${m.key}`.slice(0, 191),
        }).catch(() => undefined);
        // an automatic answer (out of office) is stored but does not notify anyone: it is not a message a person wrote
        if (fresh && !m.email.autoReply) {
            const recipient = thread.assignee_user_id || account.user_id;
            if (recipient && (await memberCanSeeAccount(m.ws, recipient, account.id))) {
                await notify(null, {
                    workspace_id: m.ws, user_id: recipient, type: "lead_replied", title: `Email reply from ${lead.name || who}`.slice(0, 255),
                    body: snippetOf(m.bodyText || m.subject, 300) || m.subject || "New email", entity_type: "email_thread", entity_id: m.threadId,
                    action_url: `/inbox?channel=email&thread=${m.threadId}`,
                }, opts.log);
            }
        }
        return;
    }
    // outbound: not sent through this inbox (that path records its own activity and takeover)
    if (m.email.source === "send") return;
    await recordActivity(null, {
        workspace_id: m.ws, actor_type: "system", entity: { type: "lead", id: lead.id }, action: "email_sent",
        payload: { thread_id: m.threadId, subject: m.subject.slice(0, 200), via: "mailbox" }, occurred_at: m.sentAt, source: "email_inbox", source_ref: `out:${m.key}`.slice(0, 191),
    }).catch(() => undefined);
    if (fresh && !(await sentByPlatform(m.ws, m.headerRaw, m.key))) {
        // a person wrote from their own mail client: the bot stays out, like for a LinkedIn message typed by the account owner
        const externals = [...m.email.to, ...m.email.cc].map((a) => normalizeAddress(a.address)).filter((a): a is string => !!a && !m.own.has(a));
        const leads = await leadsForEmails(m.ws, externals);
        const ids = [...new Set([lead.id, ...leads.map((l) => l.id)])];
        for (const id of ids) await freezeForHuman(m.ws, id, null);
        await cancelPendingForLeads(m.ws, ids, "a person replied by email");
    }
}
