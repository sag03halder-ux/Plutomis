import { execute, queryOne } from "@plutomis/db";
import { sendEmail } from "../services/send-email.service.js";
import { isIgnoredLead } from "../lib/lead-ignore.js";
export const EMAIL_SEND_JOB = "email:send";
export const EMAIL_SEND_ACTION = "action:send-email";
/**
 * A queued email is a plan the cron made a moment (or, in a backlog, a long while) ago. Right before the SMTP send the worker looks
 * again: the lead must still be due for follow-ups (not replied, ignored or moved on), the campaign must still be active (not paused or
 * deleted since) and the sending account must still be active. Returns why the job is stale, or null when it may go.
 */
export async function staleEmailJobReason(data: any): Promise<string | null> {
    if (data.lead_id) {
        const lead: any = await queryOne("SELECT id, status FROM leads WHERE id = ? LIMIT 1", [data.lead_id]);
        if (!lead)
            return "lead_not_found";
        if (isIgnoredLead(lead))
            return "lead_ignored";
        if (!["accepted", "messaged"].includes(String(lead.status)))
            return "lead_no_longer_due";
    }
    if (data.campaign_id) {
        const campaign: any = await queryOne("SELECT id, status FROM campaigns WHERE id = ? LIMIT 1", [data.campaign_id]);
        if (!campaign)
            return "campaign_not_found";
        if (campaign.status !== "active")
            return "campaign_not_active";
    }
    if (data.email_account_id) {
        const account: any = await queryOne("SELECT id, status FROM email_accounts WHERE id = ? LIMIT 1", [data.email_account_id]);
        if (!account)
            return "account_not_found";
        if (account.status !== "active")
            return "account_not_active";
    }
    return null;
}
/** The cron marks the step as sent when it queues the email; a dropped job gives it back so the step is offered again later. */
async function giveStepBack(leadId: string, stepIndex: number, rollback?: any) {
    try {
        const lead: any = await queryOne("SELECT email_follow_up_indexes FROM leads WHERE id = ? LIMIT 1", [leadId]);
        const raw = lead?.email_follow_up_indexes;
        const parsed = typeof raw === "string" ? JSON.parse(raw || "[]") : raw;
        const list = Array.isArray(parsed) ? parsed.filter((n) => n !== stepIndex) : [];
        // the next follow-up is due relative to last_follow_up_date, which the claim moved to "now": put it back too, or the step would wait its delay again
        if (rollback && typeof rollback === "object" && "last_follow_up_date" in rollback) {
            await execute("UPDATE leads SET email_follow_up_indexes = ?, last_follow_up_date = ?, first_message_date = ? WHERE id = ?", [JSON.stringify(list), rollback.last_follow_up_date ?? null, rollback.first_message_date ?? null, leadId]);
        }
        else {
            await execute("UPDATE leads SET email_follow_up_indexes = ? WHERE id = ?", [JSON.stringify(list), leadId]);
        }
    }
    catch { /* best effort */ }
}
export async function runEmailSendJob(db, job, log, deps = {}) {
    const data = job.data;
    const retryCount = data.retry_count ?? 0;
    log.info({ jobId: job.id, attempt: job.attemptsMade + 1, email_account_id: data.email_account_id, lead_id: data.lead_id }, "[EMAIL_SEND_JOB] Processing email send job");
    const stale = await staleEmailJobReason(data);
    if (stale) {
        log.info({ jobId: job.id, lead_id: data.lead_id, campaign_id: data.campaign_id, reason: stale }, "[EMAIL_SEND_JOB] Stale queued job dropped, nothing sent");
        if (data.lead_id && typeof data.step_index === "number" && stale !== "lead_not_found")
            await giveStepBack(data.lead_id, data.step_index, data.rollback);
        return { success: false, skipped: true, skip_reason: "stale_job", stale_reason: stale };
    }
    try {
        const result = await sendEmail(db, {
            email_account_id: data.email_account_id,
            to_address: data.to_address,
            subject: data.subject,
            body: data.body,
            lead_id: data.lead_id,
            enrollment_id: data.enrollment_id,
            campaign_id: data.campaign_id,
            reply_to_thread: data.reply_to_thread,
            references: data.references,
            in_reply_to: data.in_reply_to,
            file_attachments: data.file_attachments,
            step_index: data.step_index,
        }, log, deps);
        if (result.success) {
            log.info({ message_id: result.message_id }, "[EMAIL_SEND_JOB] Email sent successfully");
            return { success: true, message_id: result.message_id };
        }
        log.warn({ error: result.error, code: result.code }, "[EMAIL_SEND_JOB] Email send failed");
        if (result.code === 429 && retryCount < 3) {
            const delay = Math.pow(2, retryCount) * 60000;
            log.info({ retryCount: retryCount + 1, delayMs: delay }, "[EMAIL_SEND_JOB] Will retry after delay");
            throw new Error(`Rate limited: ${result.error}`);
        }
        return { success: false, error: result.error, code: result.code };
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.error({ error: message, attempt: job.attemptsMade + 1 }, "[EMAIL_SEND_JOB] Job failed");
        if (job.attemptsMade + 1 >= (job.opts?.attempts ?? 3)) {
            log.error({ jobId: job.id }, "[EMAIL_SEND_JOB] Max attempts reached, giving up");
            return { success: false, error: message };
        }
        throw err;
    }
}
export async function enqueueEmailSend(emailSendQueue, data, log) {
    // One job per lead and follow-up step: the same step can never be queued twice (BullMQ keeps the first job with an id). It used to be
    // `<account>-<Date.now()>`, unique every time, so nothing stopped a repeat. Without a lead and step (no such caller today) the old form stays.
    const jobId = data.lead_id && typeof data.step_index === "number"
        ? `email-send-${data.lead_id}-${data.step_index}`
        : `email-send-${data.email_account_id}-${Date.now()}`;
    // a failed job is kept for debugging and would block the same id: clear it so a deliberate re-send of the step can queue
    const previous = await emailSendQueue.getJob?.(jobId);
    if (previous && (await previous.isFailed?.()))
        await previous.remove();
    await emailSendQueue.add(EMAIL_SEND_ACTION, data, {
        jobId,
        removeOnComplete: true,
        removeOnFail: 100,
    });
    log.info({ jobId, lead_id: data.lead_id }, "[EMAIL_SEND_JOB] Enqueued email send job");
    return jobId;
}
export async function processEmailSendQueue(db, emailSendQueue, log) {
    const waiting = await emailSendQueue.getWaitingCount();
    const active = await emailSendQueue.getActiveCount();
    log.info({ waiting, active }, "[EMAIL_SEND_QUEUE] Checking queue status");
    if (waiting === 0 && active === 0) {
        return { processed: 0, failed: 0 };
    }
    const completed = await emailSendQueue.getCompletedCount();
    const failed = await emailSendQueue.getFailedCount();
    log.info({ completed, failed, waiting, active }, "[EMAIL_SEND_QUEUE] Queue metrics");
    return { processed: completed, failed };
}
