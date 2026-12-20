import { queryOne, execute } from "@plutomis/db";
import { sendLinkedInChatMessage, createLinkedInChat } from "../lib/unipile.js";
import { effectiveDaily } from "../lib/daily-metrics.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { incrementCampaignMetric } from "./increment-campaign-metric.service.js";
import { resolveCampaignIdForLead } from "../lib/lead-campaign.js";
import { registerOutbound, confirmOutbound, abortOutbound } from "./bot/outbound-log.service.js";
import { recordLeadStage } from "./funnel/stage-events.js";
import { clearLeadChatError, findChatIdForProfile, isLeadSpecificSendFailure, markLeadChatError, unipileAccountHealthy } from "../lib/linkedin-chat-recovery.js";

/**
 * Atomically reserve one chat-message slot for an account, only if the daily
 * limit has not been reached. Same pattern as claimInmailSlot in
 * send-inmail.service.ts — single conditional UPDATE so the read, check, and
 * increment happen under one MariaDB row lock. Fixes Bug 8 race: the old
 * code did a stale-snapshot check via JSON.parse on accountRow.daily_metrics,
 * then incrementCampaignMetric did a separate RMW — concurrent workers would
 * race past the check.
 */
/**
 * JSON_SET never creates the intermediate "day" object: on an account whose daily_metrics is NULL, '', '[]' or has no entry for today, the claim
 * below matched a row, "incremented" nothing, and so the daily cap never counted (found by the 50-parallel-replies test on a fresh account).
 * One idempotent UPDATE makes sure today's object exists first; a second caller's UPDATE matches no row.
 */
async function ensureDayBucket(accountId, todayUTC) {
    const dayPath = `$."${todayUTC}"`;
    await execute(`UPDATE linkedin_accounts
        SET daily_metrics = JSON_SET(
              CASE WHEN daily_metrics IS NOT NULL AND daily_metrics <> '' AND JSON_VALID(daily_metrics) AND JSON_TYPE(daily_metrics) = 'OBJECT'
                   THEN daily_metrics ELSE '{}' END,
              ?, JSON_OBJECT())
        WHERE id = ?
          AND (daily_metrics IS NULL OR daily_metrics = '' OR daily_metrics = '[]'
               OR (JSON_VALID(daily_metrics) AND JSON_TYPE(daily_metrics) = 'OBJECT' AND JSON_EXTRACT(daily_metrics, ?) IS NULL))`, [dayPath, accountId, dayPath]);
}
async function claimChatSlot(_db, accountId, dailyLimit, todayUTC) {
    await ensureDayBucket(accountId, todayUTC);
    const path = `$."${todayUTC}"."messages_sent"`;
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
    // The UPDATE only matches while the count is below the limit, so no matched row means the account is at
    // its cap. This used to re-read the count and test `count > dailyLimit`, which can never be true: at exactly
    // the cap nothing is incremented, the count equals the limit, and the message went out anyway (the same bug
    // claimInmailSlot had).
    if (claim?.affectedRows !== 1) {
        return { skipped: true, current: dailyLimit };
    }
    return { skipped: false, current: dailyLimit };
}
/** Give the slot back when the message was not actually sent: failed sends used to burn the day's quota. */
async function releaseChatSlot(accountId, todayUTC) {
    const path = `$."${todayUTC}"."messages_sent"`;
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
async function appendAttachments(log, attachments, storage) {
    const form = new FormData();
    if (!attachments || !Array.isArray(attachments) || attachments.length === 0) {
        return { form, storageAvailable: false };
    }
    for (const att of attachments) {
        if (!att.bucketId || !att.fileId) {
            log.warn("[SEND_CHAT] Skipping attachment — missing bucketId or fileId");
            continue;
        }
        if (!storage) {
            log.warn("[SEND_CHAT] Storage not available, skipping attachment download");
            continue;
        }
        try {
            const buf = await storage.getFileDownload(att.bucketId, att.fileId);
            const forcedMimeType = att.mimeType || "application/octet-stream";
            const forcedName = att.name || "attachment";
            const blob = new Blob([buf], { type: forcedMimeType });
            let fieldName = "attachments";
            if (att.isVoice)
                fieldName = "voice_message";
            else if (att.isVideo)
                fieldName = "video_message";
            form.append(fieldName, blob, forcedName);
            log.info(`[SEND_CHAT] Appended attachment '${fieldName}': ${forcedName} (${buf.byteLength} bytes)`);
        }
        catch (e) {
            log.error(`[SEND_CHAT] Error processing attachment ${att.fileId}: ${e}`);
        }
    }
    return { form, storageAvailable: true };
}
export async function sendChatMessage(_db, input, log, storage) {
    const { chat_id, account_id, text, lead_id, attachments } = input;
    // reply_only (the AI bot): answer in the existing chat only. Never open a new chat as a recovery step, a bot must not start conversations.
    // outbound_logged: the caller already recorded this send in outbound_message_log (the bot does), so it is not recorded twice.
    const replyOnly = input.reply_only === true;
    // Resolve caller's account_id (DB UUID or Unipile ID) to the Unipile-hosted account id.
    const { unipileAccountId, row: resolvedRow } = await resolveUnipileAccountId(account_id);
    // The resolver selects only id, account_id and status, so the account's own weekly message limit and its workspace were never read here
    // (every account got the default daily cap). Read the full row once.
    const accountRow = (resolvedRow ? await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)", [resolvedRow.id]) : null) ?? resolvedRow;
    let lead = null;
    if (lead_id) {
        // campaign_id / lead_sheet_id are needed to count the message against the right campaign.
        const rows = await queryOne("SELECT id, profile_id, chat_id, campaign_id, lead_sheet_id FROM leads WHERE id = ?", [lead_id]);
        lead = rows || null;
        if (!lead) {
            return { success: false, error: "Lead not found", lead_id };
        }
    }
    // Bug 8 fix: replaced stale-snapshot limit check + NPE-prone `accountRow.daily_metrics`
    // access with an atomic claim via claimChatSlot. The claim increments only if the
    // current count is below the daily limit — concurrent BullMQ workers serialize through
    // the MariaDB row lock, so the daily cap is never exceeded by the worker count.
    const todayUTC = new Date().toISOString().split("T")[0];
    let slotClaimed = false;
    if (accountRow) {
        const dailyLimit = effectiveDaily(accountRow, "message", log);
        const claim = await claimChatSlot(_db, accountRow.id, dailyLimit, todayUTC);
        if (claim.skipped) {
            log.info({ account_id, daily_limit: dailyLimit, current: claim.current }, "[SEND_CHAT] Daily message limit reached, skipping");
            return { success: false, error: "Daily message limit reached", lead_id, skipped: true };
        }
        slotClaimed = true;
    }
    let outboundId = null;
    // Every failure after the claim goes through here so the slot is returned.
    const fail = async (result) => {
        await abortOutbound(outboundId);
        if (slotClaimed) {
            try {
                await releaseChatSlot(accountRow.id, todayUTC);
            }
            catch (err) {
                log.warn({ err }, "[SEND_CHAT] Could not release the message slot");
            }
        }
        return result;
    };
    // Record the send before the provider call so the chat webhook can tell this message from the account owner typing.
    if (!input.outbound_logged && text && lead_id) {
        outboundId = await registerOutbound({ workspaceId: accountRow?.workspace_id, leadId: lead_id, accountRef: accountRow?.id, chatId: chat_id, origin: "chat", text });
    }
    let currentChatId = chat_id;
    let newChatIdUsed = undefined;
    // If no chat_id but we have a lead, try to get it from the lead or create new chat
    if (!currentChatId && lead) {
        if (replyOnly && !lead.chat_id) {
            return await fail({ success: false, error: "No chat to reply in", lead_id });
        }
        if (lead.chat_id) {
            currentChatId = lead.chat_id;
            log.info(`[SEND_CHAT] Using chat_id from lead: ${currentChatId}`);
        }
        else if (lead.profile_id) {
            // Create new chat from lead's profile_id
            log.info(`[SEND_CHAT] No chat_id found, creating new chat for lead ${lead_id}`);
            const createResult = await createLinkedInChat({
                attendee_id: lead.profile_id,
                account_id: unipileAccountId,
                text,
            });
            if (!createResult.ok) {
                if ("skipped" in createResult && createResult.skipped) {
                    return await fail({ success: false, error: createResult.error, lead_id, skipped: true });
                }
                const errStatus = "status" in createResult ? createResult.status : "unknown";
                return await fail({ success: false, error: `Failed to create chat: ${errStatus}`, lead_id });
            }
            const createdId = createResult.data.chat_id || createResult.data.id;
            if (!createdId) {
                return await fail({ success: false, error: "Chat creation returned no ID", lead_id });
            }
            const chatIdToSave = String(createdId);
            currentChatId = chatIdToSave;
            newChatIdUsed = chatIdToSave;
            // Update lead with new chat_id
            await execute("UPDATE leads SET chat_id = ?, updated_at = ? WHERE id = ?", [chatIdToSave, new Date(), lead_id ?? null]);
            log.info(`[SEND_CHAT] Created and saved new chat_id: ${chatIdToSave}`);
        }
    }
    if (!currentChatId) {
        return await fail({
            success: false,
            error: "chat_id is required or lead_id with profile_id must be provided",
            lead_id,
        });
    }
    // Send message to existing chat
    let result: any = await sendLinkedInChatMessage({ chat_id: currentChatId, account_id: unipileAccountId, text });
    // On failure, try to refresh chat_id from lead and retry
    if (!result.ok && lead_id && lead?.profile_id) {
        log.warn(`[SEND_CHAT] Failed to send to chat ${currentChatId}: ${result.ok}, retrying...`);
        const refreshedId = await findChatIdForProfile(unipileAccountId, lead.profile_id, log);
        if (refreshedId && refreshedId !== currentChatId) {
            log.info(`[SEND_CHAT] Got refreshed chat_id: ${refreshedId}, retrying`);
            result = await sendLinkedInChatMessage({ chat_id: refreshedId, account_id: unipileAccountId, text });
            currentChatId = refreshedId;
            newChatIdUsed = refreshedId;
            if (result.ok) {
                await execute("UPDATE leads SET chat_id = ?, updated_at = ? WHERE id = ?", [refreshedId, new Date(), lead_id]);
            }
        }
        // Last resort: create a new chat (never for a bot reply)
        if (!result.ok && lead?.profile_id && !replyOnly) {
            log.info("[SEND_CHAT] Refreshed chat_id also failed, creating new chat");
            const createResult = await createLinkedInChat({
                attendee_id: lead.profile_id,
                account_id: unipileAccountId,
                text,
            });
            if (createResult.ok) {
                const createdId2 = createResult.data.chat_id || createResult.data.id;
                if (createdId2) {
                    const chatIdToSave2 = String(createdId2);
                    result = await sendLinkedInChatMessage({ chat_id: chatIdToSave2, account_id: unipileAccountId, text });
                    currentChatId = chatIdToSave2;
                    newChatIdUsed = chatIdToSave2;
                    if (result.ok) {
                        await execute("UPDATE leads SET chat_id = ?, updated_at = ? WHERE id = ?", [chatIdToSave2, new Date(), lead_id ?? null]);
                    }
                }
            }
            else {
                // the LAST attempt decides how the failure is read (it used to stay the first 404, so a provider outage while starting the new chat looked like a dead chat)
                result = createResult;
            }
        }
    }
    if (!result.ok) {
        // The chat id was refreshed and a new chat tried (or could not be, for a bot reply) and LinkedIn still refuses THIS person: write the error on the
        // lead (and stop its follow-up sequence if it is still in it), so the next campaign tick does not hit the same wall. Only when the failure is the
        // lead's own and Unipile reports the account healthy: a rate limit, an outage or an account problem must not mark any lead.
        if (lead_id && isLeadSpecificSendFailure(result) && (await unipileAccountHealthy(unipileAccountId, log))) {
            const why = "skipped" in result && result.skipped ? `LinkedIn does not accept messages to this person (${result.error})` : `the conversation could not be found or started (LinkedIn answered ${"status" in result ? result.status : "unknown"})`;
            await markLeadChatError(lead_id, why, log);
            return await fail({ success: false, error: why, lead_id, skipped: "skipped" in result && result.skipped ? true : undefined, lead_marked_error: true });
        }
        if ("skipped" in result && result.skipped) {
            return await fail({ success: false, error: result.error, lead_id, skipped: true });
        }
        const errStatus = "status" in result ? result.status : "unknown";
        return await fail({ success: false, error: `Failed to send: ${errStatus}`, lead_id });
    }
    const messageId = result.data?.id || result.data?.message_id || null;
    await confirmOutbound(outboundId, messageId, currentChatId);
    if (lead_id)
        await clearLeadChatError(lead_id);
    // Touch the lead. leads has no last_action_at column, so updated_at carries it.
    if (lead_id) {
        await execute("UPDATE leads SET updated_at = ? WHERE id = ?", [new Date(), lead_id]);
        // The funnel's "first message" date: set once, by whoever sends first (Inbox or bot). Best effort: a message that is
        // already sent must never fail because of a date.
        try {
            await execute("UPDATE leads SET first_message_date = COALESCE(first_message_date, ?) WHERE id = ?", [new Date(), lead_id]);
            await recordLeadStage({ leadId: lead_id, stage: "first_message", stepRef: "chat" }, log);
        }
        catch (err) {
            log.warn({ err, lead_id }, "[SEND_CHAT] Message sent but first_message_date could not be set");
        }
    }
    // Campaign-side metric tick (campaign_metrics.daily_metrics + campaigns.messages_sent_count).
    // Per-account daily_metrics.messages_sent was already incremented atomically by
    // claimChatSlot above, so we pass account_id: undefined here to skip its separate RMW
    // (which would race with concurrent workers and double-count).
    // The lead was loaded without campaign_id before, so this was always called with no campaign and
    // no message was ever counted on a campaign. Resolve it (lead sheet fallback), and never let a
    // metrics problem fail a message that is already sent (the job would retry and send it twice).
    try {
        const campaignId = await resolveCampaignIdForLead(lead);
        if (campaignId) {
            await incrementCampaignMetric(_db, {
                campaign_id: campaignId,
                metric_name: "messages_sent",
                account_id: undefined, // per-account write already handled by claimChatSlot
            }, log);
        }
    }
    catch (err) {
        log.warn({ err, lead_id }, "[SEND_CHAT] Message sent but the campaign metric could not be updated");
    }
    log.info({ chat_id: currentChatId, account_id: unipileAccountId, lead_id, message_id: messageId }, "Chat message sent");
    return {
        success: true,
        chat_id: currentChatId,
        account_id: unipileAccountId,
        lead_id,
        message_id: messageId,
        ...(newChatIdUsed ? { new_chat_id: newChatIdUsed } : {}),
    };
}
