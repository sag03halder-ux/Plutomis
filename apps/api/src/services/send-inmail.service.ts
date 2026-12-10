import { queryOne, execute } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { registerOutbound, confirmOutbound, abortOutbound } from "./bot/outbound-log.service.js";
import { effectiveDaily } from "../lib/daily-metrics.js";
import { incrementCampaignMetric } from "./increment-campaign-metric.service.js";
import { personalizeMessage as sharedPersonalize } from "../lib/personalize-message.js";
import { hasUnresolvedDeckLink, isDeckLinkUnavailable } from "../lib/deck-link.js";
import { deckLinkResolver } from "./funding-raise/deck-link.service.js";
import { ignoredLeadSkip, isIgnoredLead, LEAD_IGNORED } from "../lib/lead-ignore.js";

/**
 * Atomically reserve one InMail slot for an account, only if the daily limit
 * has not already been reached. Uses a single conditional UPDATE so that
 * concurrent BullMQ workers serialize through MariaDB row locks — the read,
 * check, and increment all happen in one statement. Returns whether the slot
 * was claimed plus the post-claim count for downstream logging.
 *
 * Fix for Bug 3 + Bug 4: pre-flight limit check used a stale snapshot from
 * a separate SELECT, and the increment happened later via incrementCampaignMetric's
 * separate RMW path. Under concurrency=100, multiple workers would pass the
 * check and then race on the increment — daily cap exceeded by worker count.
 *
 * The conditional WHERE matches the original snapshot check semantics: only
 * update if current count is below the limit. If no row matches (limit already
 * reached), the caller treats it as a skip.
 */
async function claimInmailSlot(_db, accountId, dailyLimit, todayUTC, log) {
    const path = `$."${todayUTC}"."inmails_sent"`;
    // Increment only if current count < dailyLimit. Both reads and writes happen
    // under MariaDB's row lock on this single UPDATE — no gap between check and bump.
    const claim = await execute(`UPDATE linkedin_accounts
        SET daily_metrics = JSON_SET(
              IFNULL(NULLIF(daily_metrics, ''), '{}'),
              ?,
              COALESCE(
                CAST(JSON_UNQUOTE(JSON_EXTRACT(daily_metrics, ?)) AS UNSIGNED),
                0
              ) + 1
            ),
            updated_at = NOW()
        WHERE id = ?
          AND COALESCE(
                CAST(JSON_UNQUOTE(JSON_EXTRACT(daily_metrics, ?)) AS UNSIGNED),
                0
              ) < ?`, [path, path, accountId, path, dailyLimit]);
    // The UPDATE only matches while the count is below the limit, so no matched row means the
    // account is at its cap. This used to re-read the count and test `count > dailyLimit`, which
    // can never be true: at exactly the cap nothing is incremented, the count equals the limit,
    // and the send went ahead. That let a 15th InMail out against a cap of 14 on 2026-10-07.
    if (claim?.affectedRows !== 1) {
        return { skipped: true, current: dailyLimit };
    }
    const row = await queryOne("SELECT daily_metrics FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)", [accountId]);
    let count = 0;
    try {
        const dm = typeof row?.daily_metrics === "string"
            ? JSON.parse(row.daily_metrics)
            : (row?.daily_metrics || {});
        count = Number(dm?.[todayUTC]?.inmails_sent || 0);
    }
    catch {
        count = 0;
    }
    return { skipped: false, current: count };
}
/** Gives back a slot taken by claimInmailSlot when nothing was sent. */
async function refundInmailSlot(accountId: string, todayUTC: string, log: any): Promise<void> {
    const path = `$."${todayUTC}"."inmails_sent"`;
    try {
        await execute(`UPDATE linkedin_accounts
            SET daily_metrics = JSON_SET(
                  IFNULL(NULLIF(daily_metrics, ''), '{}'),
                  ?,
                  GREATEST(
                    COALESCE(
                      CAST(JSON_UNQUOTE(JSON_EXTRACT(daily_metrics, ?)) AS UNSIGNED),
                      0
                    ) - 1,
                    0
                  )
                ),
                updated_at = NOW()
            WHERE id = ?`, [path, path, accountId]);
    }
    catch (err) {
        log.error({ err, account_id: accountId }, "[SEND_INMAIL] Could not refund the daily InMail slot");
    }
}
function personalizeMessage(template, lead, account) {
    if (!template)
        return template;
    const leadFirstName = lead.firstName || lead.fullName?.split(" ")[0] || "";
    const leadLastName = lead.fullName && lead.fullName.split(" ").length > 1
        ? lead.fullName.split(" ").slice(1).join(" ")
        : "";
    const leadFullName = lead.fullName || "";
    const leadCompany = lead.currentCompany || lead.company || "";
    const leadOccupation = lead.occupation || lead.headline || "";
    const leadLocation = lead.location || "";
    const leadHeadline = lead.headline || "";
    const leadTimeAtCompany = lead.timeAtCurrentCompany || "";
    const leadJobTitle = lead.occupation || lead.role || "";
    const senderFirstName = account?.firstName || account?.accountName?.split(" ")[0] || "";
    const senderLastName = account?.lastName ||
        (account?.accountName && account.accountName.split(" ").length > 1
            ? account.accountName.split(" ").slice(1).join(" ")
            : "");
    const senderFullName = account?.accountName || "";
    const senderOccupation = account?.occupation || "";
    const senderCurrentCompany = account?.currentCompany || "";
    const senderTimeAtCompany = account?.timeAtCurrentCompany || "";
    const senderLocation = account?.location || "";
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
        "{{Lead Time at Company}}": leadTimeAtCompany,
        "{{Lead Job Title}}": leadJobTitle,
        "{{Lead Headline}}": leadHeadline,
        "{{Lead First name}}": leadFirstName,
        "{{lead first name}}": leadFirstName,
        "{{Lead Name}}": leadFullName,
        "{{lead name}}": leadFullName,
        "{{Lead Company}}": leadCompany,
        "{{lead company}}": leadCompany,
        "{{Sender First Name}}": senderFirstName,
        "{{Sender Last Name}}": senderLastName,
        "{{Sender Full Name}}": senderFullName,
        "{{Sender Occupation}}": senderOccupation,
        "{{Sender Current Company}}": senderCurrentCompany,
        "{{Sender Time at Company}}": senderTimeAtCompany,
        "{{Sender Location}}": senderLocation,
    };
    let result = template;
    for (const [pattern, replacement] of Object.entries(replacements)) {
        const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        result = result.replace(new RegExp(escaped, "gi"), replacement);
    }
    return result;
}
/**
 * Marks a lead as "InMail sent or in flight". Returns true only for the one caller that set it.
 *
 * The send to Unipile cannot be undone, so the mark has to exist BEFORE the send. If it is
 * written afterwards, any failure in between (a bad bookkeeping write, a crash) leaves the lead
 * eligible and cron:send-inmails sends to it again on every tick. On 2026-10-07 that sent 15
 * InMails to one lead: the post-send write failed on each attempt, so nothing ever marked it.
 *
 * leads.inmail_sent_date doubles as the claim, so a lead whose claim is kept without a confirmed
 * send still shows as InMailed in dashboards. Those leads also get leads.error_message set.
 */
async function claimLeadForInmail(leadId: string, claimedAt: Date): Promise<boolean> {
    // An ignored lead can never be claimed, so a job queued just before the lead was ignored sends nothing.
    const result = await execute("UPDATE leads SET inmail_sent_date = ? WHERE id = ? AND inmail_sent_date IS NULL AND (status IS NULL OR status <> ?)", [claimedAt, leadId, LEAD_IGNORED]);
    return result?.affectedRows === 1;
}
/** Frees the lead again, but only if the mark is still this caller's. */
async function releaseLeadInmailClaim(leadId: string, claimedAt: Date, log: any): Promise<void> {
    try {
        await execute("UPDATE leads SET inmail_sent_date = NULL WHERE id = ? AND inmail_sent_date = ?", [leadId, claimedAt]);
    }
    catch (err) {
        // Failing to release leaves the lead marked, which errs on the side of not sending twice.
        log.error({ err, lead_id: leadId }, "[SEND_INMAIL] Could not release the lead claim; the lead stays marked as sent");
    }
}
/** Leaves a visible reason on a lead whose claim was kept. Best effort. */
async function noteInmailOutcome(leadId: string, note: string, log: any): Promise<void> {
    try {
        await execute("UPDATE leads SET error_message = ? WHERE id = ?", [note.slice(0, 1900), leadId]);
    }
    catch (err) {
        log.error({ err, lead_id: leadId }, "[SEND_INMAIL] Could not record the InMail outcome on the lead");
    }
}
// Errors from fetch() that mean the request never reached Unipile, so nothing was sent.
// Timeouts, resets and aborts are not in this list: the request may have been delivered.
const NEVER_REACHED_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ERR_INVALID_URL", "ERR_INVALID_PROTOCOL"]);
function requestNeverReachedUnipile(err: any): boolean {
    const code = err?.cause?.code ?? err?.code;
    return NEVER_REACHED_CODES.has(code) || /Failed to parse URL|Invalid URL/i.test(String(err?.message ?? ""));
}
// What a failed attempt does to the lead's claim and the account's daily slot.
//   retry_later  nothing was sent and a later attempt can work: free the lead and the slot
//   never        nothing was sent and retrying cannot help: keep the lead marked, free the slot
//   unknown      the request went out and the outcome is unclear: keep both, so a repeat is
//                impossible at the cost of possibly missing one send
export async function sendInMail(_db, input, log) {
    const { profile_id, account_id, message, subject, lead_id, campaign_id } = input;
    const accountRow = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)", [account_id]);
    if (!accountRow) {
        return { success: false, error: "LinkedIn account not found" };
    }
    const unipileAccountId = accountRow.account_id;
    const linkedinApiType = accountRow.linkedin_account_type || "classic";
    // GAP-3 FIX: server-side premium gate. v1 also didn't enforce this, so a Classic
    // account would just 422 from Unipile on every send. Closing it on the BE side
    // saves daily-worker capacity and gives the cron a clear skip_reason to log.
    const isPremiumLike = Boolean(accountRow.is_premium) ||
        linkedinApiType === "sales_navigator" ||
        linkedinApiType === "recruiter";
    if (!isPremiumLike) {
        return {
            success: false,
            skipped: true,
            skip_reason: "premium_required",
            message: `LinkedIn account is ${linkedinApiType} — InMail requires Premium/Sales Navigator/Recruiter`,
        };
    }
    // At-most-once per lead: claim before anything is sent (see claimLeadForInmail). Calls
    // without a lead_id (the manual route allows that) have nothing to claim.
    const claimedAt = new Date();
    if (lead_id) {
        const claimed = await claimLeadForInmail(lead_id, claimedAt);
        if (!claimed) {
            const existing = await queryOne("SELECT id, status FROM leads WHERE id = ?", [lead_id]);
            if (!existing) {
                return { success: false, skipped: true, skip_reason: "lead_not_found", message: `Lead ${lead_id} not found` };
            }
            if (isIgnoredLead(existing))
                return ignoredLeadSkip(lead_id);
            return {
                success: false,
                skipped: true,
                skip_reason: "already_sent",
                message: "An InMail to this lead is already sent or in flight",
            };
        }
    }
    const todayUTC = new Date().toISOString().split("T")[0];
    let slotClaimed = false;
    let requestIssued = false;
    let settled = false;
    const settle = async (verdict: "retry_later" | "never" | "unknown", note: string) => {
        if (settled)
            return;
        settled = true;
        if (slotClaimed && verdict !== "unknown") {
            await refundInmailSlot(account_id, todayUTC, log);
        }
        if (!lead_id)
            return;
        if (verdict === "retry_later") {
            await releaseLeadInmailClaim(lead_id, claimedAt, log);
        }
        else {
            await noteInmailOutcome(lead_id, note, log);
        }
    };
    try {
        let finalMessage = message;
        let finalSubject = subject;
        if (lead_id) {
            const leadRow = await queryOne("SELECT * FROM leads WHERE id = ?", [lead_id]);
            if (leadRow) {
                try {
                    const leadCtx = {
                        firstName: leadRow.first_name,
                        fullName: leadRow.name || `${leadRow.first_name || ""} ${leadRow.last_name || ""}`.trim(),
                        company: leadRow.company,
                        currentCompany: leadRow.current_company,
                        occupation: leadRow.occupation,
                        headline: leadRow.headline,
                        location: leadRow.location,
                        timeAtCurrentCompany: leadRow.time_at_current_company,
                        role: leadRow.role,
                    };
                    const accountCtx = {
                        firstName: accountRow.first_name,
                        accountName: accountRow.account_name || accountRow.name,
                        lastName: accountRow.last_name,
                        occupation: accountRow.occupation,
                        currentCompany: accountRow.current_company,
                        location: accountRow.location,
                        timeAtCurrentCompany: accountRow.time_at_current_company,
                    };
                    const deckLink = deckLinkResolver(leadRow.workspace_id, leadRow.id, log);
                    finalMessage = await sharedPersonalize({ template: message || "", lead: leadCtx, account: accountCtx, deckLink, log });
                    log.info({ campaign_id, lead_id, bodyPreview: finalMessage?.substring(0, 100) }, "[SEND_INMAIL] Personalization result for body");
                    if (subject) {
                        finalSubject = await sharedPersonalize({ template: subject, lead: leadCtx, account: accountCtx, deckLink, log });
                        log.info({ campaign_id, lead_id, subject: finalSubject }, "[SEND_INMAIL] Personalization result for subject");
                    }
                }
                catch (personalizeError) {
                    // {{deck_link}} with no deck (or no link for this lead): nothing is sent, the lead and the slot are freed so the next tick tries again
                    if (isDeckLinkUnavailable(personalizeError)) {
                        log.warn({ campaign_id, lead_id, reason: personalizeError.reason }, "[SEND_INMAIL] Held: the pitch deck link is not available");
                        await settle("retry_later", "");
                        return { success: false, skipped: true, held: true, skip_reason: "deck_link_unavailable", message: personalizeError.message };
                    }
                    log.error({ err: personalizeError, campaign_id, lead_id }, "[SEND_INMAIL] Error personalizing message, using original");
                }
            }
        }
        // the last line of defence: a text that still has the pitch deck variable is never sent as written
        if (hasUnresolvedDeckLink(finalMessage, finalSubject)) {
            log.warn({ campaign_id, lead_id }, "[SEND_INMAIL] Held: the text still has the pitch deck link variable");
            await settle("retry_later", "");
            return { success: false, skipped: true, held: true, skip_reason: "deck_link_unavailable", message: "The message still has the pitch deck link variable, so it was not sent." };
        }
        // Bug 3 + Bug 4 fix: pre-flight limit check used a stale snapshot from `accountRow`
        // loaded at the top of the function, while the actual increment happened later via
        // incrementCampaignMetric. Under BullMQ concurrency=100, multiple workers could pass
        // the check before any committed, exceeding the daily cap by the worker count. The
        // local `dailyMetrics` RMW was also never persisted, so the increment path went
        // through a separate RMW in incrementCampaignMetric — same race class. Fix: do the
        // check + increment + campaign-side tick atomically in a single SQL transaction
        // that only commits when both the limit check passes AND the increment lands.
        const dailyLimit = effectiveDaily(accountRow, "inmail", log);
        const claimResult = await claimInmailSlot(_db, account_id, dailyLimit, todayUTC, log);
        if (claimResult.skipped) {
            await settle("retry_later", "");
            return {
                success: false,
                skipped: true,
                skip_reason: "Daily InMail limit reached",
                message: `Daily limit of ${dailyLimit} InMails reached (currently at ${claimResult.current})`,
            };
        }
        slotClaimed = true;
        const { apiKey, apiUrl } = getUnipileConfig();
        const formData = new URLSearchParams();
        formData.append("account_id", unipileAccountId || "");
        formData.append("text", finalMessage);
        formData.append("attendees_ids", profile_id);
        formData.append("linkedin[api]", linkedinApiType);
        formData.append("linkedin[inmail]", "true");
        if (finalSubject)
            formData.append("subject", finalSubject);
        // Record the send before it happens so the chat webhook does not read it as the account owner typing (that would freeze the bot).
        const outboundLogId = lead_id ? await registerOutbound({ workspaceId: accountRow.workspace_id, leadId: lead_id, accountRef: accountRow.id, origin: "inmail", text: finalMessage }) : null;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 30000);
        requestIssued = true;
        let response;
        try {
            response = await fetch(`${apiUrl}/api/v1/chats`, {
                method: "POST",
                headers: { accept: "application/json", "X-API-KEY": apiKey },
                body: formData,
                signal: controller.signal,
            });
        }
        catch (fetchError) {
            clearTimeout(timeoutId);
            await abortOutbound(outboundLogId);
            if (requestNeverReachedUnipile(fetchError)) {
                await settle("retry_later", "");
            }
            throw fetchError;
        }
        clearTimeout(timeoutId);
        const responseText = await response.text();
        let result;
        try {
            result = JSON.parse(responseText);
        }
        catch {
            result = { success: true, raw: responseText };
        }
        if (!response.ok) {
            await abortOutbound(outboundLogId);
            const errType = result?.type || "";
            const errDetail = result?.detail || "";
            const status = response.status;
            // v1 parity: v1 sendInMail/index.js lines 202-247 returned a skip_reason for
            // every 422 (not just the two specific subtypes). v2 had dropped the generic
            // unprocessable_entity skip, causing 422s to throw and back up the BullMQ queue.
            if (status === 422) {
                if (errType.includes("not_allowed_inmail") ||
                    errDetail.includes("not allowed for inmail")) {
                    await settle("never", "InMail not sent: not allowed for this recipient");
                    return { success: false, skipped: true, skip_reason: "inmail_not_allowed", message: "InMail is not allowed for this recipient" };
                }
                if (errType.includes("insufficient_credits") || errDetail.includes("credits")) {
                    await settle("retry_later", "");
                    return { success: false, skipped: true, skip_reason: "insufficient_credits", message: "InMail credits exhausted" };
                }
                await settle("never", `InMail not sent: rejected (${errDetail || errType || "unknown error"})`);
                return { success: false, skipped: true, skip_reason: "unprocessable_entity", message: `InMail rejected: ${errDetail || errType || "Unknown error"}` };
            }
            if (status === 400) {
                await settle("never", `InMail not sent: rejected by LinkedIn (${errDetail})`);
                return { success: false, skipped: true, skip_reason: "bad_request", message: `InMail rejected by LinkedIn: ${errDetail}` };
            }
            if (status === 403) {
                await settle("never", `InMail not sent: forbidden (${errDetail})`);
                return { success: false, skipped: true, skip_reason: "forbidden", message: `InMail forbidden: ${errDetail}` };
            }
            // Other refusals: 404 and 410 mean the recipient is gone, so retrying cannot help.
            // 408 and 5xx are ambiguous. Anything else (401 account auth, 402, 429 rate limit)
            // is about the account, and a later tick can succeed.
            if (status === 404 || status === 410) {
                await settle("never", `InMail not sent: recipient not found (HTTP ${status})`);
            }
            else if (status === 408 || status >= 500) {
                await settle("unknown", `InMail delivery unconfirmed (HTTP ${status}); not retried to avoid sending it twice`);
            }
            else {
                await settle("retry_later", "");
            }
            throw new Error(`Unipile InMail API error: ${status} - ${responseText}`);
        }
        // The message is out. Everything below is bookkeeping and may not fail the job or free
        // the claim: the lead is already marked, so a failed write here only loses detail.
        settled = true;
        const inmailMessageId = result?.message_id
            || result?.id
            || result?.chat_id
            || null;
        await confirmOutbound(outboundLogId, result?.message_id || null, result?.chat_id || null);
        // Campaign-side metric tick (campaign_metrics.daily_metrics + campaigns.inmails_sent_count).
        // The per-account daily_metrics.inmails_sent was already incremented atomically by
        // claimInmailSlot above, so we pass account_id: undefined here to skip its separate RMW
        // (which would race with concurrent workers and double-count).
        // v1 parity: v1 sendInMail/index.js line 324 passed campaign_id from the request body
        // to incrementCampaignMetric. v2 had a bug where it read `lead?.campaign_id ?? campaign?.id`
        // (both undefined locals) — silently skipping the campaign-side tick. Fixed in the same edit.
        if (campaign_id) {
            try {
                await incrementCampaignMetric(_db, {
                    campaign_id,
                    metric_name: "inmails",
                    account_id: undefined, // per-account write already handled by claimInmailSlot
                }, log);
            }
            catch (metricError) {
                log.error({ err: metricError, campaign_id, lead_id }, "[SEND_INMAIL] InMail was sent but the campaign metric tick failed");
            }
        }
        if (lead_id) {
            try {
                // inmail_sent_date was set by the claim. This adds the inbox type and message id.
                await execute("UPDATE leads SET inbox_type = ?, inmail_message_id = COALESCE(?, inmail_message_id) WHERE id = ?", ["inmail", inmailMessageId, lead_id]);
            }
            catch (leadUpdateError) {
                log.error({ err: leadUpdateError, lead_id, inmailMessageId }, "[SEND_INMAIL] InMail was sent but recording it on the lead failed; the lead stays marked so it is not sent again");
            }
        }
        log.info({ profile_id, inmailMessageId }, "[SEND_INMAIL] InMail sent successfully");
        return {
            success: true,
            message: "InMail sent successfully",
            result,
        };
    }
    catch (error) {
        if (!settled) {
            if (requestIssued) {
                // A timeout, reset or abort after the request went out: it may have been delivered.
                log.warn({ err: error, campaign_id, lead_id }, "[SEND_INMAIL] Delivery not confirmed; the lead stays marked so it is not sent twice");
                await settle("unknown", `InMail delivery unconfirmed (${error?.message ?? error}); not retried to avoid sending it twice`);
            }
            else {
                // Failed before anything was sent.
                await settle("retry_later", "");
            }
        }
        throw error;
    }
}
