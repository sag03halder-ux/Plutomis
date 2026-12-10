/**
 * The pre-send suppression gate used by services/send-email.service.ts (only when EMAIL_SUPPRESSION_ENFORCED is on).
 *
 * A suppressed address (on ANY of channel_suppressions, the bot's contact_suppressions or email_blacklist, see email-suppression-gate.service.ts) is not sent to. The step is NOT given back to the cron and the result is not a retryable code (the job retries only on
 * 429), so the step ends here for good instead of being offered again. It is marked three ways: the result says `skipped` with
 * `skip_reason: "suppressed"`, the mailbox gets an email_events row of its own type `skipped_suppressed` (so failure statistics are untouched; its
 * message_id is a deterministic key, one row per mailbox + lead + step + address however often the job is retried) whose metadata says why and which
 * list matched, and the lead (when there is one) gets a `suppressed` activity event (also idempotent).
 */
import { execute, queryOne } from "@plutomis/db";
import { randomUUID } from "node:crypto";
import { extractEmailAddress } from "../lib/email-compliance.js";
import { recordActivity } from "./activity.service.js";
import { findEmailSuppression } from "./email-suppression-gate.service.js";

/** email_events.event_type of a skipped send (a varchar column: it is not one of EMAIL_EVENT_TYPE, so the existing failure statistics ignore it). */
export const SKIPPED_SUPPRESSED_EVENT = "skipped_suppressed";

export type SuppressedSkip = { success: false; skipped: true; skip_reason: "suppressed"; suppression_reason: string; error: string; code: 403 };

export async function suppressedSendResult(
    account: { id: string; workspace_id: string },
    input: { to_address: string; lead_id?: string | null; campaign_id?: string | null; step_index?: number | null },
    log: any,
): Promise<SuppressedSkip | null> {
    const to = extractEmailAddress(input.to_address);
    if (!to) return null;
    const hit = await findEmailSuppression(account.workspace_id, to, { leadId: input.lead_id ?? null });
    if (!hit) return null;
    log?.warn?.({ email_account_id: account.id, lead_id: input.lead_id ?? null, reason: hit.reason }, "[SEND_EMAIL] Skipped: the address is suppressed, nothing sent");
    try {
        // its own event type, so failure statistics are not polluted, and one row per mailbox + lead + step + address however often the job is retried
        const key = `skip:${input.lead_id ?? "-"}:${input.step_index ?? "x"}:${to}`.slice(0, 255);
        const done = await queryOne(`SELECT id FROM email_events WHERE workspace_id = ? AND email_account_id = ? AND event_type = ? AND message_id = ? LIMIT 1`, [account.workspace_id, account.id, SKIPPED_SUPPRESSED_EVENT, key]);
        if (!done) {
            await execute(
                `INSERT INTO email_events (id, workspace_id, email_account_id, lead_id, message_id, event_type, timestamp, metadata) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [randomUUID(), account.workspace_id, account.id, input.lead_id ?? null, key, SKIPPED_SUPPRESSED_EVENT, new Date(), JSON.stringify({ skipped: "suppressed", source: hit.source, reason: hit.reason, step_index: input.step_index ?? null, campaign_id: input.campaign_id ?? null })],
            );
        }
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[SEND_EMAIL] could not mark the skipped step");
    }
    if (input.lead_id) {
        try {
            await recordActivity(null, {
                workspace_id: account.workspace_id, actor_type: "system", entity: { type: "lead", id: input.lead_id }, also: [{ type: "email_account", id: account.id }],
                action: "suppressed", payload: { channel: "email", reason: hit.reason, list: hit.source, skipped_send: true, step_index: input.step_index ?? null },
                source: "email_send_gate", source_ref: `${account.id}:${input.lead_id}:${input.step_index ?? "x"}:${to}`.slice(0, 191),
            }, log);
        } catch (err: any) {
            log?.warn?.({ err: err?.message }, "[SEND_EMAIL] suppressed event failed");
        }
    }
    return { success: false, skipped: true, skip_reason: "suppressed", suppression_reason: hit.reason, error: `Not sent: the address is on the suppression list (${hit.reason}).`, code: 403 };
}
