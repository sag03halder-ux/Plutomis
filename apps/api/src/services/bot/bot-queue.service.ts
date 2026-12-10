/**
 * The AI reply queue (pending_ai_replies, hardened by migration 44).
 *
 * One row per inbound provider message (UNIQUE on workspace and message id), scheduled with `run_after`, claimed with a lease:
 *   pending --claim--> processing (lease_owner, lease_until) --> sent | skipped | failed | cancelled | expired
 *                          \--lease runs out--> pending again (attempts counted) or failed after MAX_ATTEMPTS
 * An inbound message never resets a row that is `processing` (a new message is a new row), the lock per lead is a UNIQUE row, and
 * `cancelPendingForLeads` is what stop handling, human takeover and the kill switches call. All times use the database clock.
 */
import { randomUUID } from "node:crypto";
import { execute, query } from "@plutomis/db";
import { expirePendingDrafts, expirePendingDraftsForScope } from "./draft-expiry.js";
import { LEASE_SECONDS, LOCK_SECONDS, MAX_ATTEMPTS, QUEUE_ROW_MAX_AGE_HOURS, randomReplyDelayMs } from "./bot-constants.js";

export type QueueRow = {
    id: string;
    workspace_id: string | null;
    lead_id: string;
    campaign_id: string;
    chat_id: string;
    account_id: string;
    message: string;
    message_id: string | null;
    sender_name: string | null;
    sender_first_name: string | null;
    sender_occupation: string | null;
    kind: string;
    fixed_text: string | null;
    attempts: number;
    status: string;
    lease_owner: string | null;
};

export type EnqueueInput = {
    workspaceId: string;
    leadId: string;
    campaignId: string;
    chatId: string;
    accountId: string;
    message: string;
    messageId?: string | null;
    senderName?: string | null;
    senderFirstName?: string | null;
    senderOccupation?: string | null;
    senderProfileUrl?: string | null;
    senderProviderId?: string | null;
    timestamp?: string | null;
    kind?: "reply" | "closing_line";
    fixedText?: string | null;
    /** milliseconds until the row is due; default is the random 2 to 10 minute delay */
    delayMs?: number;
};

/**
 * Inserts one row for the provider message. A second delivery of the same message id inserts nothing and returns `duplicate: true`
 * (the unique key decides, so two parallel webhooks cannot both insert). Never touches an existing row.
 */
export async function enqueueInbound(input: EnqueueInput): Promise<{ id: string | null; duplicate: boolean }> {
    const id = randomUUID();
    const delaySeconds = Math.max(0, Math.round((input.delayMs ?? randomReplyDelayMs()) / 1000));
    const now = new Date();
    const res = await execute(
        `INSERT IGNORE INTO pending_ai_replies
       (id, workspace_id, lead_id, campaign_id, chat_id, account_id, message, message_id, sender_name, sender_first_name, sender_occupation,
        sender_profile_url, sender_provider_id, timestamp, status, kind, fixed_text, run_after, created_at, created_at_datetime, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, DATE_ADD(NOW(3), INTERVAL ? SECOND), ?, NOW(3), NOW(3))`,
        [
            id, input.workspaceId, input.leadId, input.campaignId, input.chatId || "", input.accountId || "", input.message ?? "",
            input.messageId || null, input.senderName ?? null, input.senderFirstName ?? null, input.senderOccupation ?? null,
            input.senderProfileUrl ?? null, input.senderProviderId ?? null, input.timestamp ?? now.toISOString(),
            input.kind ?? "reply", input.fixedText ?? null, delaySeconds, now.toISOString(),
        ],
    );
    return (res?.affectedRows ?? 0) > 0 ? { id, duplicate: false } : { id: null, duplicate: true };
}

/** Due rows, oldest first. Rows from before migration 44 have no run_after and are due at once. */
export async function selectDueRows(limit = 100): Promise<QueueRow[]> {
    return (await query(
        `SELECT * FROM pending_ai_replies
       WHERE status = 'pending' AND (run_after IS NULL OR run_after <= NOW(3))
       ORDER BY COALESCE(run_after, created_at_datetime) ASC, created_at ASC LIMIT ${Math.min(Math.max(Math.trunc(limit), 1), 500)}`,
    )) as QueueRow[];
}

/** Atomic claim: exactly one caller gets `true` for a pending row. */
export async function claimRow(rowId: string, owner: string): Promise<boolean> {
    const res = await execute(
        `UPDATE pending_ai_replies SET status = 'processing', lease_owner = ?, lease_until = DATE_ADD(NOW(3), INTERVAL ${LEASE_SECONDS} SECOND),
       attempts = attempts + 1, updated_at = NOW(3)
     WHERE id = ? AND status = 'pending'`,
        [owner, rowId],
    );
    return (res?.affectedRows ?? 0) === 1;
}

async function finish(rowId: string, owner: string, status: string, error: string | null): Promise<boolean> {
    const res = await execute(
        `UPDATE pending_ai_replies SET status = ?, error = ?, processed_at = ?, lease_owner = NULL, lease_until = NULL, updated_at = NOW(3)
     WHERE id = ? AND status = 'processing' AND lease_owner = ?`,
        [status, error ? error.slice(0, 1000) : null, new Date().toISOString(), rowId, owner],
    );
    return (res?.affectedRows ?? 0) === 1;
}
export const markSent = (id: string, owner: string) => finish(id, owner, "sent", null);
export const markSkipped = (id: string, owner: string, reason: string) => finish(id, owner, "skipped", reason);
/** Suggest mode: the reply became a draft in the review queue (or a handoff), nothing was sent. */
export const markDrafted = (id: string, owner: string, note: string) => finish(id, owner, "drafted", note);
export const markFailed = (id: string, owner: string, error: string) => finish(id, owner, "failed", error);

/** Transient failure: back to pending after a backoff, or failed once the attempts are used up. */
export async function retryOrFail(rowId: string, owner: string, error: string, attempts: number): Promise<"retry" | "failed"> {
    if (attempts >= MAX_ATTEMPTS) {
        await finish(rowId, owner, "failed", error);
        return "failed";
    }
    const backoff = 60 * Math.pow(2, Math.max(0, attempts - 1));
    await execute(
        `UPDATE pending_ai_replies SET status = 'pending', error = ?, lease_owner = NULL, lease_until = NULL,
       run_after = DATE_ADD(NOW(3), INTERVAL ? SECOND), updated_at = NOW(3)
     WHERE id = ? AND status = 'processing' AND lease_owner = ?`,
        [error.slice(0, 1000), backoff, rowId, owner],
    );
    return "retry";
}

/**
 * Recovery, called at the start of every cron run: rows whose lease ran out go back to pending (their attempt was already counted),
 * or fail after MAX_ATTEMPTS; old pending rows expire; expired bot locks are cleared.
 */
export async function reapStuck(): Promise<{ requeued: number; failed: number; expired: number; locks: number }> {
    const failed = await execute(
        `UPDATE pending_ai_replies SET status = 'failed', error = 'lease expired too many times', lease_owner = NULL, lease_until = NULL, updated_at = NOW(3)
     WHERE status = 'processing' AND lease_until < NOW(3) AND attempts >= ${MAX_ATTEMPTS}`,
    );
    const requeued = await execute(
        `UPDATE pending_ai_replies SET status = 'pending', error = 'lease expired, requeued', lease_owner = NULL, lease_until = NULL,
       run_after = DATE_ADD(NOW(3), INTERVAL 30 SECOND), updated_at = NOW(3)
     WHERE status = 'processing' AND lease_until < NOW(3) AND attempts < ${MAX_ATTEMPTS}`,
    );
    // rows written before migration 44 are 'processing' with no lease at all: give them one lease period and then recover
    await execute(
        `UPDATE pending_ai_replies SET lease_until = DATE_ADD(NOW(3), INTERVAL ${LEASE_SECONDS} SECOND), lease_owner = 'legacy'
     WHERE status = 'processing' AND lease_until IS NULL`,
    );
    const expired = await execute(
        `UPDATE pending_ai_replies SET status = 'expired', error = 'too old to send', updated_at = NOW(3)
     WHERE status = 'pending' AND created_at_datetime IS NOT NULL AND created_at_datetime < DATE_SUB(NOW(3), INTERVAL ${QUEUE_ROW_MAX_AGE_HOURS} HOUR)`,
    );
    const locks = await execute(`DELETE FROM bot_lead_locks WHERE locked_until < NOW(3)`);
    return { requeued: requeued?.affectedRows ?? 0, failed: failed?.affectedRows ?? 0, expired: expired?.affectedRows ?? 0, locks: locks?.affectedRows ?? 0 };
}

/** Cancels everything not yet sent for these leads (stop request, human takeover). `keepKinds` spares the closing line being queued. */
export async function cancelPendingForLeads(workspaceId: string, leadIds: string[], reason: string, keepKinds: string[] = []): Promise<number> {
    if (leadIds.length === 0) return 0;
    const keep = keepKinds.length > 0 ? ` AND kind NOT IN (${keepKinds.map(() => "?").join(",")})` : "";
    const res = await execute(
        `UPDATE pending_ai_replies SET status = 'cancelled', error = ?, updated_at = NOW(3)
     WHERE workspace_id = ? AND status IN ('pending') AND lead_id IN (${leadIds.map(() => "?").join(",")})${keep}`,
        [reason.slice(0, 500), workspaceId, ...leadIds, ...keepKinds],
    );
    // waiting drafts for these leads are dead too: nobody may approve a reply to a person who said stop or whose chat a human took over
    await expirePendingDrafts(workspaceId, leadIds, reason);
    return res?.affectedRows ?? 0;
}

/** Kill switch: cancels the pending rows of a workspace or of one campaign. */
export async function cancelPendingForScope(workspaceId: string, campaignId: string | null, reason: string): Promise<number> {
    const res = await execute(
        `UPDATE pending_ai_replies SET status = 'cancelled', error = ?, updated_at = NOW(3)
     WHERE workspace_id = ? AND status = 'pending' ${campaignId ? "AND campaign_id = ?" : ""}`,
        campaignId ? [reason, workspaceId, campaignId] : [reason, workspaceId],
    );
    await expirePendingDraftsForScope(workspaceId, campaignId, reason);
    return res?.affectedRows ?? 0;
}

/** A newer inbound row exists for the lead: the one being processed is stale. */
export async function hasNewerRow(leadId: string, rowId: string): Promise<boolean> {
    const rows = (await query(
        `SELECT n.id FROM pending_ai_replies n JOIN pending_ai_replies me ON me.id = ?
       WHERE n.lead_id = ? AND n.id <> me.id AND n.kind = 'reply' AND n.status IN ('pending','processing') AND n.created_at_datetime > me.created_at_datetime LIMIT 1`,
        [rowId, leadId],
    )) as { id: string }[];
    return rows.length > 0;
}

/** After a reply went out, older pending rows of the lead are answered by it. */
export async function coalesceOlderRows(leadId: string, rowId: string): Promise<number> {
    const res = await execute(
        `UPDATE pending_ai_replies o JOIN pending_ai_replies me ON me.id = ?
       SET o.status = 'skipped', o.error = 'answered by a later reply', o.updated_at = NOW(3)
     WHERE o.lead_id = ? AND o.id <> me.id AND o.kind = 'reply' AND o.status = 'pending' AND o.created_at_datetime <= me.created_at_datetime`,
        [rowId, leadId],
    );
    return res?.affectedRows ?? 0;
}

// ------------------------------------------------------------------------------------------ per-lead lock

/** One lock per lead with a UNIQUE key: the insert wins or an expired row is taken over in one UPDATE. Never blocks, never throws. */
export async function acquireLeadLock(workspaceId: string, leadId: string, owner: string): Promise<boolean> {
    try {
        const ins = await execute(
            `INSERT IGNORE INTO bot_lead_locks (lead_id, workspace_id, owner, locked_until) VALUES (?, ?, ?, DATE_ADD(NOW(3), INTERVAL ${LOCK_SECONDS} SECOND))`,
            [leadId, workspaceId, owner],
        );
        if ((ins?.affectedRows ?? 0) === 1) return true;
        const take = await execute(
            `UPDATE bot_lead_locks SET owner = ?, workspace_id = ?, locked_until = DATE_ADD(NOW(3), INTERVAL ${LOCK_SECONDS} SECOND)
         WHERE lead_id = ? AND locked_until < NOW(3)`,
            [owner, workspaceId, leadId],
        );
        return (take?.affectedRows ?? 0) === 1;
    } catch {
        return false;
    }
}

export async function releaseLeadLock(leadId: string, owner: string): Promise<void> {
    try {
        await execute(`DELETE FROM bot_lead_locks WHERE lead_id = ? AND owner = ?`, [leadId, owner]);
    } catch {
        /* the lock expires on its own */
    }
}

/** Not eligible right now (hours, caps, account not active): back to pending after `seconds`, without using up an attempt. */
export async function deferRow(rowId: string, owner: string, reason: string, seconds: number): Promise<void> {
    await execute(
        `UPDATE pending_ai_replies SET status = 'pending', error = ?, lease_owner = NULL, lease_until = NULL, attempts = GREATEST(attempts, 1) - 1,
       run_after = DATE_ADD(NOW(3), INTERVAL ? SECOND), updated_at = NOW(3)
     WHERE id = ? AND status = 'processing' AND lease_owner = ?`,
        [reason.slice(0, 1000), Math.max(30, Math.round(seconds)), rowId, owner],
    );
}
