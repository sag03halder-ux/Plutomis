/**
 * Leaf helpers that expire waiting drafts. Kept apart from drafts.service.ts so the queue service (stop handling, human takeover, kill
 * switches) can call them without importing the send path. Only `pending` drafts are touched: a draft already `sending` belongs to the person
 * who pressed the button, and the send path re-checks the gate itself.
 */
import { execute } from "@plutomis/db";

export const DRAFT_TTL_HOURS = 72;

export async function expirePendingDrafts(workspaceId: string, leadIds: string[], reason: string): Promise<number> {
    if (leadIds.length === 0) return 0;
    const res = await execute(
        `UPDATE bot_drafts SET status = 'expired', expire_reason = ?, updated_at = NOW(3)
          WHERE workspace_id = ? AND status = 'pending' AND lead_id IN (${leadIds.map(() => "?").join(",")})`,
        [reason.slice(0, 80), workspaceId, ...leadIds],
    );
    return res?.affectedRows ?? 0;
}

export async function expirePendingDraftsForScope(workspaceId: string, campaignId: string | null, reason: string): Promise<number> {
    const res = await execute(
        `UPDATE bot_drafts SET status = 'expired', expire_reason = ?, updated_at = NOW(3)
          WHERE workspace_id = ? AND status = 'pending' ${campaignId ? "AND campaign_id = ?" : ""}`,
        campaignId ? [reason.slice(0, 80), workspaceId, campaignId] : [reason.slice(0, 80), workspaceId],
    );
    return res?.affectedRows ?? 0;
}

/** The account kill switch: the waiting drafts that would go out through this LinkedIn account (linkedin_accounts.id). */
export async function expirePendingDraftsForAccount(workspaceId: string, accountRef: string, reason: string): Promise<number> {
    const res = await execute(
        `UPDATE bot_drafts SET status = 'expired', expire_reason = ?, updated_at = NOW(3) WHERE workspace_id = ? AND status = 'pending' AND account_ref = ?`,
        [reason.slice(0, 80), workspaceId, accountRef],
    );
    return res?.affectedRows ?? 0;
}

/**
 * Housekeeping for the cron: drafts nobody decided on for DRAFT_TTL_HOURS expire; a draft stuck in `sending` (the process died between the
 * claim and the answer from the provider) is closed as expired too, never retried, because the message may already be out.
 */
export async function expireStaleDrafts(): Promise<{ expired: number; interrupted: number }> {
    const old = await execute(
        `UPDATE bot_drafts SET status = 'expired', expire_reason = 'too_old', updated_at = NOW(3)
          WHERE status = 'pending' AND created_at < DATE_SUB(NOW(3), INTERVAL ${DRAFT_TTL_HOURS} HOUR)`,
    );
    const stuck = await execute(
        `UPDATE bot_drafts SET status = 'expired', expire_reason = 'send_interrupted', last_error = 'The send did not finish. Check the chat before sending again.', updated_at = NOW(3)
          WHERE status = 'sending' AND decided_at < DATE_SUB(NOW(3), INTERVAL 10 MINUTE)`,
    );
    return { expired: old?.affectedRows ?? 0, interrupted: stuck?.affectedRows ?? 0 };
}
