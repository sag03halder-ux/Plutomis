import { query, execute } from "@plutomis/db";
import { getQueueWaitingCount, parseMaxWaitingBacklog, } from "../lib/queue-dispatch.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { enqueueEmailSend } from "./email-send.job.js";
import { EMAIL_WARMUP_SCHEDULE } from "@plutomis/shared-constants";
import { recordLeadStage } from "../services/funnel/stage-events.js";
import { isSopStep } from "../lib/sop-follow-up.js";
import { expireStaleReviews, leadsWaitingForRetry, NOT_HELD_SQL } from "../services/follow-ups/review.service.js";
import { claimEmailHandover, markFollowUpSent, releaseEmailClaim, resolveFollowUpText } from "../services/follow-ups/sop-follow-up.service.js";
import { queryOne } from "@plutomis/db";
import { personalizeMessage } from "../lib/personalize-message.js";
import { leadContext, senderContext } from "../lib/sender-context.js";
import { hasUnresolvedDeckLink, isDeckLinkUnavailable } from "../lib/deck-link.js";
import { deckLinkResolver } from "../services/funding-raise/deck-link.service.js";
import { hasAttachments } from "../lib/message-attachments.js";
import { activeHolds, holdStep, HoldSummaries, precheckAttachments } from "../services/message-attachments.service.js";
export const CRON_HANDLE_EMAIL_LEADS_JOB = "cron:handle-email-leads";
export async function runCronHandleEmailLeadsJob(db, _actionQueue, log, emailSendQueue, options) {
    log?.info("Running cron:handle-email-leads");
    const dryRun = options?.dryRun ?? false;
    if (dryRun) {
        log?.info("[CRON_HANDLE_EMAIL_LEADS] DRY RUN MODE - no changes will be made");
    }
    if (_actionQueue) {
        const waiting = await getQueueWaitingCount(_actionQueue);
        const maxBacklog = parseMaxWaitingBacklog("CRON_EMAIL_LEADS_MAX_WAITING_BACKLOG", 5);
        if (waiting >= maxBacklog) {
            log?.warn({ waiting, maxBacklog }, "Skipping cron:handle-email-leads — automation backlog at cap");
            return { success: true, skipped_backlog: true, total_emails_sent: 0, dry_run: dryRun };
        }
    }
    // AI follow-ups nobody reviewed within 3 days are skipped and marked (never sent)
    if (!dryRun)
        await expireStaleReviews();
    // v1 pattern: get active email accounts first, then process per-account
    const allAccounts = await query(`SELECT * FROM email_accounts WHERE status = ?`, ["active"]);
    if (allAccounts.length === 0) {
        return { success: true, message: "No active email accounts", processed: 0, dry_run: dryRun };
    }
    const results = {
        total_emails_sent: 0,
        total_skipped: 0,
        accounts_processed: 0,
        errors: 0,
        details: [],
        dry_run: dryRun,
    };
    // steps held for their attachments in this pass: one summary notice per campaign and reason, sent at the end when the count is complete
    const heldSummaries = new HoldSummaries();
    for (const account of allAccounts) {
        log?.info({ email_account_id: account.id }, "[CRON_EMAIL] Processing email account");
        // v1 warmup daily limit logic (lines 145-173 in v1)
        let effectiveDailyLimit = account.daily_limit || 50;
        if (account.warmup_enabled) {
            let warmupDay = 1;
            if (account.warmup_started_at) {
                const started = new Date(account.warmup_started_at);
                const now = new Date();
                const daysPassed = Math.floor((now.getTime() - started.getTime()) / (1000 * 60 * 60 * 24));
                warmupDay = Math.min(daysPassed + 1, 14);
            }
            const scheduleEntry = EMAIL_WARMUP_SCHEDULE[Math.max(0, Math.min(warmupDay - 1, 13))];
            effectiveDailyLimit = scheduleEntry ? scheduleEntry.limit : 50;
            log?.info({ email_account_id: account.id, warmupDay, limit: effectiveDailyLimit }, "[CRON_EMAIL] Warmup enabled");
        }
        const today = new Date().toISOString().split("T")[0];
        let sentToday = account.sent_today || 0;
        const lastSentDate = account.last_sent_at
            ? new Date(account.last_sent_at).toISOString().split("T")[0]
            : null;
        if (lastSentDate !== today) {
            sentToday = 0;
        }
        if (sentToday >= effectiveDailyLimit) {
            log?.info({ email_account_id: account.id, sentToday, limit: effectiveDailyLimit }, "[CRON_EMAIL] Skipping account: daily limit reached");
            results.total_skipped++;
            continue;
        }
        // Get campaigns for this email account (v1 line 176-185)
        const campaigns = await query(`SELECT * FROM campaigns WHERE status = ? AND enable_email = ? AND email_account_id = ?`, ["active", true, account.id]);
        if (campaigns.length === 0) {
            log?.info({ email_account_id: account.id }, "[CRON_EMAIL] No active email campaigns for account");
            continue;
        }
        // Find most overdue lead across all campaigns for this account (v1 lines 198-217)
        let bestLead = null;
        for (const campaign of campaigns) {
            if (!isWithinWorkingHours(campaign)) {
                continue;
            }
            // Only the campaign's EMAIL steps are ever emailed. When a campaign has email switched on but no email steps, nothing is sent: the LinkedIn
            // follow-ups used to be emailed instead (v1 parity), with a made-up subject and LinkedIn wording, to people who never asked for an email
            // (2026-11-16, 18 emails from one campaign). The owner's rule: email follow-ups are their own sequence or none.
            let followUpMessages = [];
            let fromEmailList = false;
            if (campaign.email_follow_up_messages) {
                try {
                    const parsed = JSON.parse(campaign.email_follow_up_messages);
                    if (Array.isArray(parsed)) {
                        followUpMessages = parsed;
                        fromEmailList = parsed.length > 0;
                    }
                }
                catch { }
            }
            if (followUpMessages.length === 0) {
                log?.info({ campaign_id: campaign.id }, "[CRON_EMAIL] Email is on but the campaign has no email steps: nothing to send");
            }
            if (followUpMessages.length === 0)
                continue;
            // v1 parity: match leads by campaign_id OR lead_sheet_id
            const leadSheetId = campaign.lead_sheet_id;
            const candidateSql = (held) => leadSheetId
                ? `SELECT * FROM leads WHERE (campaign_id = ? OR lead_sheet_id = ?) AND status IN (?, ?) AND process_step = ? ${held ? NOT_HELD_SQL("leads") : ""} LIMIT 50`
                : `SELECT * FROM leads WHERE campaign_id = ? AND status IN (?, ?) AND process_step = ? ${held ? NOT_HELD_SQL("leads") : ""} LIMIT 50`;
            const candidateParams = leadSheetId ? [campaign.id, leadSheetId, "accepted", "messaged", "follow_up_message"] : [campaign.id, "accepted", "messaged", "follow_up_message"];
            let candidates;
            try {
                // a lead whose AI email waits for review (or was skipped) is not a candidate: it would starve the others
                candidates = await query(candidateSql(true), [...candidateParams, "email"]);
            }
            catch (err) {
                if (err?.code !== "ER_NO_SUCH_TABLE")
                    throw err;
                candidates = await query(candidateSql(false), candidateParams);
            }
            const waitingForRetry = await leadsWaitingForRetry(campaign.id, "email", candidates.map((l) => l.id));
            // steps held for their attachments (a file deleted, too large ...) are left alone for the cool-off so they do not starve the other leads
            const attachmentHolds = await activeHolds("email", candidates.map((l: any) => l.id));
            for (const lead of candidates) {
                if (waitingForRetry.has(lead.id))
                    continue;
                if (!lead.email || lead.email.trim() === "")
                    continue;
                if (lead.status === "replied")
                    continue;
                let sentIndexes = [];
                if (lead.email_follow_up_indexes) {
                    try {
                        // email_follow_up_indexes is stored as a JSON string in MySQL TEXT
                        const raw = lead.email_follow_up_indexes;
                        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
                        sentIndexes = Array.isArray(parsed) ? parsed : [];
                    }
                    catch {
                        sentIndexes = [];
                    }
                }
                let nextIndex = -1;
                let nextFollowUp = null;
                for (let i = 0; i < followUpMessages.length; i++) {
                    if (!sentIndexes.includes(i) && followUpMessages[i]?.enabled !== false && followUpMessages[i]?.isActive !== false) {
                        nextIndex = i;
                        nextFollowUp = followUpMessages[i];
                        break;
                    }
                }
                if (nextIndex === -1 || !nextFollowUp)
                    continue;
                const days = nextFollowUp.delay !== undefined ? Number(nextFollowUp.delay) : 0;
                const hours = nextFollowUp.delay_hours !== undefined ? Number(nextFollowUp.delay_hours) : 0;
                const delayMs = (days * 24 * 60 * 60 * 1000) + (hours * 60 * 60 * 1000);
                const baseDateStr = lead.last_follow_up_date || lead.accepted_date || lead.response_date;
                if (!baseDateStr)
                    continue;
                const baseTime = new Date(baseDateStr).getTime();
                const nowTime = new Date().getTime();
                if (nowTime - baseTime < delayMs)
                    continue;
                // A step with attachments is only offered when its files can be used NOW (rows and limits, no bytes read here; the sender reads and checks
                // the bytes again). Otherwise the step stays due, is held for a cool-off, and the campaign owner is told once.
                if (hasAttachments(nextFollowUp.file_attachments)) {
                    if (attachmentHolds.has(`${(lead as any).id}:${nextIndex}`))
                        continue;
                    const pre = await precheckAttachments((campaign as any).workspace_id, nextFollowUp.file_attachments, "email");
                    if (!pre.ok) {
                        if (!dryRun) {
                            await holdStep({ workspaceId: (campaign as any).workspace_id, channel: "email", campaignId: (campaign as any).id, leadId: (lead as any).id, stepIndex: nextIndex, code: pre.code, detail: pre.detail ?? null });
                            heldSummaries.add({ workspaceId: (campaign as any).workspace_id, campaignId: (campaign as any).id, userId: (campaign as any).user_id ?? null, channel: "email", code: pre.code });
                        }
                        continue;
                    }
                }
                const overdueMs = nowTime - (baseTime + delayMs);
                if (!bestLead || overdueMs > bestLead.overdueMs) {
                    bestLead = { lead, campaign, nextFollowUp, nextIndex, baseTime, overdueMs, ai: fromEmailList && isSopStep(nextFollowUp), stepTotal: followUpMessages.length };
                }
            }
        }
        if (!bestLead) {
            log?.info({ email_account_id: account.id }, "[CRON_EMAIL] No ready leads for account");
            continue;
        }
        results.accounts_processed++;
        const { lead, campaign, nextFollowUp, nextIndex } = bestLead;
        let subject = String(nextFollowUp.subject || nextFollowUp.title || "Following up");
        let body = String(nextFollowUp.message || nextFollowUp.body || "");
        if (dryRun) {
            log?.info({ lead_id: lead.id, followup_index: nextIndex + 1 }, "[CRON_EMAIL] Would send email");
            results.details.push({
                lead_id: lead.id,
                email: lead.email,
                action: "would_send_email",
                followup_index: nextIndex + 1,
            });
            results.total_emails_sent++;
            continue;
        }
        if (!emailSendQueue) {
            log?.error("[CRON_EMAIL] emailSendQueue not available — cannot enqueue email send");
            results.errors++;
            continue;
        }
        // The same personaliser the LinkedIn follow-ups use: every variable the editor offers ({{first_name}}, {{last_name}}, {{headline}}, {{Sender First Name}}, ...) and the {{AI:...}}
        // tags. This used to replace only {{first_name}}, {{name}} and {{company}}, so any other variable or an AI tag went out to the lead as literal braces.
        const senderRow = await emailSenderRow(account, lead, campaign);
        // {{deck_link}}: a step that uses it for a workspace with no deck (or when the lead's link cannot be made) is HELD. Nothing is handed to the email
        // queue, the step stays due and the next tick tries again (the same as an AI step that is waiting). It is never sent with the raw variable in it.
        const deckLead: any = lead, deckCampaign: any = campaign;
        const deckLink = deckLinkResolver(deckCampaign.workspace_id, deckLead.id, log);
        const personalise = async (template: string) => {
            try {
                return await personalizeMessage({ template, lead: leadContext(lead), account: senderContext(senderRow), deckLink, log });
            }
            catch (err: any) {
                if (isDeckLinkUnavailable(err))
                    throw err;
                return template;
            }
        };
        try {
            subject = await personalise(subject);
            body = await personalise(body);
        }
        catch (err: any) {
            log?.warn({ lead_id: deckLead.id, campaign_id: deckCampaign.id, reason: err.reason }, "[CRON_EMAIL] Email held: the pitch deck link is not available");
            (results.details as any[]).push({ lead_id: deckLead.id, email: deckLead.email, action: "held_deck_link", reason: err.reason });
            continue;
        }
        // the workspace is at its active link cap: this email carries the one shared workspace link (info logged by the resolver)
        if (deckLink.shared)
            (results.details as any[]).push({ lead_id: deckLead.id, email: deckLead.email, action: "deck_link_shared" });
        // the personaliser failed for another reason and the template came back as written: still never send the raw variable
        if (hasUnresolvedDeckLink(subject, body)) {
            log?.warn({ lead_id: deckLead.id, campaign_id: deckCampaign.id }, "[CRON_EMAIL] Email held: the text still has the pitch deck link variable");
            (results.details as any[]).push({ lead_id: deckLead.id, email: deckLead.email, action: "held_deck_link", reason: "link_failed" });
            continue;
        }
        // "Xupy follow-ups": the text is written for this lead now (the gates, the review setting, the retries and the claim row are in
        // the service). Anything but a final text means this lead waits and the cycle moves on. The step's own subject and body are the fallback.
        let sopRowId = null;
        let alreadyHandedOver = false;
        if (bestLead.ai) {
            try {
                const resolved = await resolveFollowUpText({
                    workspaceId: campaign.workspace_id, campaignId: campaign.id, lead, account: senderRow, stepIndex: nextIndex, stepTotal: bestLead.stepTotal, stepRaw: nextFollowUp,
                    channel: "email", templateText: body, templateSubject: subject, log,
                });
                if (resolved.kind === "wait") {
                    log?.info({ lead_id: lead.id, step: nextIndex, waiting: resolved.why }, "[CRON_EMAIL] AI email is not ready to send");
                    continue;
                }
                body = resolved.text;
                subject = resolved.subject || subject;
                sopRowId = resolved.rowId;
                // claim the hand-over to the email queue before enqueueing: two ticks cannot both enqueue the same AI email
                if (sopRowId) {
                    const claim = await claimEmailHandover(sopRowId);
                    if (claim === "busy") {
                        log?.info({ lead_id: lead.id, step: nextIndex }, "[CRON_EMAIL] AI email is being handed over by another tick");
                        continue;
                    }
                    // handed over earlier but the lead was not marked (the update failed): only the bookkeeping below is left to do, never a second email
                    alreadyHandedOver = claim === "handed_over";
                }
            }
            catch (err) {
                // never send a half-decided AI email: leave the step due
                log?.warn({ lead_id: lead.id, err: err?.message }, "[CRON_EMAIL] AI email failed, the step stays due");
                continue;
            }
        }
        // Enqueue email-send job (v1 calls sendEmail Appwrite function — lines 420-436)
        const emailJobData = {
            email_account_id: account.id,
            to_address: lead.email,
            subject,
            body,
            lead_id: lead.id,
            campaign_id: campaign.id,
            step_index: nextIndex,
            // what the claim below overwrites, so a worker that drops the job (campaign paused, ...) can give the step back with its timing
            rollback: { last_follow_up_date: (lead as any).last_follow_up_date ?? null, first_message_date: (lead as any).first_message_date ?? null },
            // references only; the sender reads the files at send time against the account's workspace
            ...(hasAttachments((nextFollowUp as any).file_attachments) ? { file_attachments: (nextFollowUp as any).file_attachments } : {}),
        };
        // Email follow-ups are tracked in email_follow_up_indexes (separate from LinkedIn sent_follow_up_indexes)
        let sentIndexes = [];
        if (lead.email_follow_up_indexes) {
            try {
                // The column comes back as a JSON string: testing Array.isArray on the raw value was always false, so the
                // stored list was replaced with just [nextIndex] and follow-up 0 was re-sent after follow-up 1, forever.
                const raw = lead.email_follow_up_indexes;
                const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
                sentIndexes = Array.isArray(parsed) ? parsed : [];
            }
            catch {
                sentIndexes = [];
            }
        }
        const leadRow: any = lead;
        const previousIndexes = leadRow.email_follow_up_indexes ?? null;
        if (!sentIndexes.includes(nextIndex)) {
            sentIndexes.push(nextIndex);
        }
        // CLAIM THE STEP FIRST, then enqueue. The lead used to be updated after the email was queued, so a tick that overlapped this one
        // (or one that ran after a crash between the two writes) still saw the step as due and queued a second email. The update only
        // applies if the list is still what this tick read, so exactly one tick wins the step; the loser queues nothing.
        const nowClaim = new Date();
        const claimed = await execute(`UPDATE leads SET email_follow_up_indexes = ?, first_message_date = COALESCE(first_message_date, ?), last_follow_up_date = ?, process_step = ?, updated_at = ? WHERE id = ? AND email_follow_up_indexes <=> ?`, [JSON.stringify(sentIndexes), nowClaim, nowClaim, "follow_up_message", nowClaim, leadRow.id, previousIndexes]);
        if (!claimed || claimed.affectedRows === 0) {
            log?.info({ lead_id: lead.id, step: nextIndex }, "[CRON_EMAIL] Step already claimed by another tick, nothing queued");
            if (sopRowId)
                await releaseEmailClaim(sopRowId);
            continue;
        }
        try {
            if (!alreadyHandedOver) {
                await enqueueEmailSend(emailSendQueue, emailJobData, log);
                log?.info({ lead_id: lead.id, campaign_id: campaign.id, step: nextIndex }, "[CRON_EMAIL] Enqueued email send");
                await markFollowUpSent(sopRowId);
            }
        }
        catch (error) {
            const err = error;
            log?.error({ lead_id: lead.id, error: err.message }, "[CRON_EMAIL] Failed to enqueue email send");
            if (sopRowId)
                await releaseEmailClaim(sopRowId);
            // give the step back (only if nobody changed the list since): it stays due for the next tick
            // (the timing columns go back too: the next follow-up is due relative to last_follow_up_date)
            await execute(`UPDATE leads SET email_follow_up_indexes = ?, first_message_date = ?, last_follow_up_date = ?, process_step = ?, updated_at = ? WHERE id = ? AND email_follow_up_indexes <=> ?`, [previousIndexes, leadRow.first_message_date ?? null, leadRow.last_follow_up_date ?? null, leadRow.process_step ?? "follow_up_message", leadRow.updated_at ?? nowClaim, leadRow.id, JSON.stringify(sentIndexes)]).catch(() => { });
            results.errors++;
            continue;
        }
        try {
            if (!lead.first_message_date) await recordLeadStage({ leadId: lead.id, stage: "first_message", stepRef: "email" }, log);
            results.total_emails_sent++;
            results.details.push({
                lead_id: lead.id,
                email: lead.email,
                action: "email_enqueued",
                followup_index: nextIndex + 1,
            });
        }
        catch (error) {
            const err = error;
            log?.error({ lead_id: lead.id, error: err.message }, "[CRON_HANDLE_EMAIL_LEADS] Failed to record the first message stage");
            log?.error(err.stack);
            results.errors++;
        }
    }
    if (!dryRun)
        await heldSummaries.flush(log);
    // the returned details name the lead's email (the admin job result); the LOG gets the counts and lead ids only
    log?.info({ ...results, details: (results.details as any[]).map(({ email: _email, ...rest }) => rest) }, "cron:handle-email-leads completed");
    return { success: true, ...results };
}

/**
 * The sender an AI email is written as: the LinkedIn account assigned to the lead or set on the campaign (its profile is the sender's profile), else
 * the email account itself (its from-name). The LinkedIn account also gives the AI's lead About/posts read its Unipile account.
 */
async function emailSenderRow(emailAccount, lead, campaign) {
    const ref = lead.assigned_account_id || campaign.linkedin_account_id;
    if (ref) {
        const li = await queryOne(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? AND workspace_id = ?) LIMIT 1`, [ref, campaign.workspace_id]);
        if (li)
            return li;
    }
    let settings = {};
    try {
        settings = typeof emailAccount.settings_json === "string" ? JSON.parse(emailAccount.settings_json) : emailAccount.settings_json || {};
    }
    catch { }
    return { account_name: settings.fromName || emailAccount.name || emailAccount.email_address || "", user_id: emailAccount.user_id ?? null };
}
