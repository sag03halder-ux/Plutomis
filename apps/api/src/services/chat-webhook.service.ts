/**
 * Unipile chat webhook (`message_received`, `message_read`). Phase B0 of the AI sales bot hardened it:
 *  - the lead is found by workspace and account scope (the account that received the message decides the workspace), never by
 *    `profile_id` alone; several candidate leads are ordered deterministically and the lead of the receiving account wins;
 *  - one delivery per provider message id (redeliveries do nothing twice);
 *  - the stop / abuse / complaint detector runs for EVERY inbound message, even when the campaign has AI replies off;
 *  - a reply on a campaign that is not active is recorded (status, counters, `first_response_date`) but never triggers the bot;
 *  - the account owner's own messages are recorded: automation is told apart from a person through outbound_message_log, and a person
 *    freezes the bot for that chat for 7 days;
 *  - the AI reply is queued once per provider message (UNIQUE key), scheduled with a delay, and only when nothing forbids it;
 *  - the "first reply after a connection acceptance" is no longer skipped (the trigger reads the status AFTER the update).
 */
import { execute, query, queryOne } from "@plutomis/db";
import { LEAD_STATUS, PROCESS_STEP } from "@plutomis/shared-constants";
import { incrementCampaignMetric } from "./increment-campaign-metric.service.js";
import { isIgnoredLead } from "../lib/lead-ignore.js";
import { detectStopIntent, isSuppressingClass } from "../lib/stop-detector.js";
import { recordActivity } from "./activity.service.js";
import { applyContactStop } from "./bot/stop-handling.service.js";
import { cancelPendingForLeads, enqueueInbound } from "./bot/bot-queue.service.js";
import { recordInboxPreview } from "./inbox/inbox-preview.service.js";
import { freezeForHuman, getConversationState } from "./bot/conversation-state.service.js";
import { isPlatformMessage } from "./bot/outbound-log.service.js";
import { getCampaignPause, getWorkspacePause } from "./bot/bot-switches.service.js";
import { findActiveSuppression } from "./bot/suppression.service.js";
import { expirePendingDrafts } from "./bot/draft-expiry.js";
import { createHandoff } from "./bot/handoffs.service.js";
import { applyStateEventSafe, touchInbound } from "./bot/state-machine.service.js";
import { campaignBotRoute, campaignHasOwnBotRow, campaignTakesReplies } from "./bot/campaign-bot-route.js";
import { campaignRunsAutopilot } from "./bot/autonomy/effective-autonomy.js";
import { pushLeadReply } from "./push/push.service.js";

/**
 * Parse flow settings from campaign — supports both node-based and legacy formats.
 * Ported from v1 _shared/flowExecution.js parseFlowSettings()
 */
function parseFlowSettings(flowSettingsJson: any) {
    if (!flowSettingsJson) {
        return { format: "empty", data: null };
    }
    try {
        const parsed = typeof flowSettingsJson === "string" ? JSON.parse(flowSettingsJson) : flowSettingsJson;
        if (parsed && typeof parsed === "object" && "nodes" in parsed && "edges" in parsed) {
            return { format: "node-based", data: parsed };
        }
        if (Array.isArray(parsed)) {
            return { format: "linear", data: parsed };
        }
        return { format: "unknown", data: parsed };
    } catch {
        return { format: "error", data: null };
    }
}

function messageText(payload: any): string {
    if (typeof payload?.message === "string") return payload.message;
    return String(payload?.message?.text || payload?.message?.content || payload?.text || "");
}

/**
 * The leads a message may belong to, in the account's workspace, best candidate first:
 * the lead whose chat it is, then the lead assigned to the receiving account, then a lead in an active campaign, then the most recently
 * touched, then by id so the order never flips between runs.
 */
export async function findCandidateLeads(workspaceId: string, accountRowId: string, who: { profileIds: string[]; chatId?: string | null }): Promise<any[]> {
    const profileIds = [...new Set(who.profileIds.filter(Boolean))];
    if (profileIds.length === 0 && !who.chatId) return [];
    const clauses: string[] = [];
    const params: any[] = [workspaceId];
    if (profileIds.length > 0) {
        clauses.push(`l.profile_id IN (${profileIds.map(() => "?").join(",")})`);
        params.push(...profileIds);
    }
    if (who.chatId) {
        clauses.push(`l.chat_id = ?`);
        params.push(who.chatId);
    }
    const rows = (await query(
        `SELECT l.*, c.status AS _campaign_status FROM leads l LEFT JOIN campaigns c ON c.id = l.campaign_id AND c.workspace_id = l.workspace_id
       WHERE l.workspace_id = ? AND (${clauses.join(" OR ")})
       ORDER BY (l.chat_id IS NOT NULL AND l.chat_id = ?) DESC,
                (l.assigned_account_id = ?) DESC,
                (c.status = 'active') DESC,
                COALESCE(l.updated_at, l.created_at) DESC, l.id ASC
       LIMIT 20`,
        [...params, who.chatId ?? "", accountRowId],
    )) as any[];
    return rows;
}

async function resolveReceivingAccount(payload: any): Promise<any | null> {
    const ref = payload?.account_id;
    if (!ref) return null;
    return (await queryOne(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (account_id = ? OR id = ?) LIMIT 1`, [String(ref), String(ref)])) as any;
}

/** One handling per provider message. Returns false for a redelivery. */
async function claimDelivery(workspaceId: string, messageId: string | undefined, direction: "in" | "out", leadId: string | null): Promise<boolean> {
    if (!messageId) return true;
    const res = await execute(`INSERT IGNORE INTO chat_webhook_events (workspace_id, message_id, direction, lead_id) VALUES (?, ?, ?, ?)`, [workspaceId, String(messageId), direction, leadId]);
    return (res?.affectedRows ?? 0) > 0;
}
async function unclaimDelivery(workspaceId: string, messageId: string | undefined, direction: "in" | "out") {
    if (!messageId) return;
    try {
        await execute(`DELETE FROM chat_webhook_events WHERE workspace_id = ? AND message_id = ? AND direction = ?`, [workspaceId, String(messageId), direction]);
    } catch {
        /* best effort */
    }
}

export async function handleChatWebhook(_db: any, payload: any, log: any) {
    const profileId = payload.sender?.attendee_provider_id;

    // ── message_read: increment open_count on the lead ────────────────────────
    if (payload.event === "message_read") {
        if (!profileId) return { message: "No sender profile" };
        const account = await resolveReceivingAccount(payload);
        if (!account?.workspace_id) return { message: "Unknown account" };
        const [lead] = await findCandidateLeads(account.workspace_id, account.id, { profileIds: [profileId], chatId: payload.chat_id });
        if (lead) {
            const newOpen = Math.min(Number(lead.open_count ?? 0) + 1, 15);
            await execute("UPDATE leads SET open_count = ?, last_engagement_at = ?, updated_at = ? WHERE id = ? AND workspace_id = ?", [newOpen, new Date(), new Date(), lead.id, lead.workspace_id]);
            log.info({ leadId: lead.id, openCount: newOpen }, "message_read recorded");
        }
        return { message: "Message read recorded" };
    }

    // ── Only process message_received events ──────────────────────────────────
    if (payload.event !== "message_received") {
        return { message: "Event ignored" };
    }
    if (!profileId) {
        return { message: "No sender profile" };
    }

    const account = await resolveReceivingAccount(payload);
    if (!account?.workspace_id) {
        log.warn({ accountId: payload.account_id }, "Chat webhook for an unknown account, nothing written");
        return { message: "Unknown account" };
    }
    const workspaceId: string = account.workspace_id;
    const messageId: string | undefined = payload.message_id ? String(payload.message_id) : undefined;

    const isOurMessage = payload.account_info?.user_id && payload.account_info.user_id === profileId;
    if (isOurMessage) return handleOwnMessage(payload, account, workspaceId, messageId, log);

    const candidates = await findCandidateLeads(workspaceId, account.id, { profileIds: [profileId], chatId: payload.chat_id });
    if (candidates.length === 0) {
        log.info({ profileId, workspaceId }, "No lead found for incoming chat");
        return { message: "No lead found" };
    }
    const lead = candidates[0];

    if (!(await claimDelivery(workspaceId, messageId, "in", lead.id))) {
        log.info({ messageId }, "Duplicate chat webhook delivery ignored");
        return { message: "Duplicate delivery ignored" };
    }
    try {
        return await handleInbound(_db, payload, account, workspaceId, candidates, lead, messageId, log);
    } catch (err) {
        await unclaimDelivery(workspaceId, messageId, "in"); // a retry of the same delivery may run again
        throw err;
    }
}

async function handleOwnMessage(payload: any, account: any, workspaceId: string, messageId: string | undefined, log: any) {
    const others = (Array.isArray(payload.attendees) ? payload.attendees : []).map((a: any) => a?.attendee_provider_id).filter((id: any) => id && id !== payload.account_info?.user_id);
    const candidates = await findCandidateLeads(workspaceId, account.id, { profileIds: others, chatId: payload.chat_id });
    if (candidates.length === 0) return { message: "Own message ignored" };
    if (!(await claimDelivery(workspaceId, messageId, "out", candidates[0].id))) return { message: "Duplicate delivery ignored" };
    try {
        const ours = await isPlatformMessage({ workspaceId, providerMessageId: messageId, leadIds: candidates.map((l: any) => l.id), text: messageText(payload) });
        if (ours) return { message: "Own message (automation) ignored" };
        await recordInboxPreview({ workspaceId, chatId: payload.chat_id || candidates[0].chat_id, leadId: candidates[0].id, text: messageText(payload) || "Sent an attachment", from: "us", at: payload.timestamp, messageId, log });
        // the account owner wrote in this chat: the bot stays out for 7 days and anything it had queued is dropped
        const ids = candidates.map((l: any) => l.id);
        for (const id of ids) await freezeForHuman(workspaceId, id, payload.chat_id ?? null);
        const cancelled = await cancelPendingForLeads(workspaceId, ids, "a person replied in the chat");
        try {
            await recordActivity(null, {
                workspace_id: workspaceId, actor_type: "system", entity: { type: "lead", id: candidates[0].id }, action: "linkedin_message_sent",
                payload: { by: "account_owner", bot_frozen_days: 7, cancelled_replies: cancelled },
                source: "unipile_webhook", source_ref: `own:${messageId ?? `${candidates[0].id}:${Date.now()}`}`,
            }, log);
        } catch (err: any) {
            log.warn({ err: err?.message }, "[CHAT_WEBHOOK] activity event for the takeover failed");
        }
        log.info({ leadId: candidates[0].id }, "Human message in chat: bot frozen");
        return { message: "Human message recorded, bot frozen" };
    } catch (err) {
        await unclaimDelivery(workspaceId, messageId, "out");
        throw err;
    }
}

async function handleInbound(_db: any, payload: any, account: any, workspaceId: string, candidates: any[], lead: any, messageId: string | undefined, log: any) {
    const text = messageText(payload);
    // the unified inbox shows this as the chat's last message (best effort, never blocks the webhook)
    await recordInboxPreview({ workspaceId, chatId: payload.chat_id || lead.chat_id, leadId: lead.id, text: text.trim() ? text : "Sent an attachment", from: "them", at: payload.timestamp, messageId, log });
    const detection = detectStopIntent(text);
    const wasIgnored = isIgnoredLead(lead);
    const campaign = lead.campaign_id
        ? ((await queryOne("SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [lead.campaign_id, workspaceId])) as any)
        : null;

    // ── record the reply on the lead (also for a campaign that is not active, and before the stop is applied so the funnel sees it) ──
    let statusAfter: string = lead.status;
    if (!wasIgnored) {
        statusAfter = await applyReplyTransition(_db, lead, campaign, payload, log);
    }

    // ── stop / abuse / complaint: permanent, whatever the campaign settings ──
    if (isSuppressingClass(detection.class)) {
        const outcome = await applyContactStop({
            workspaceId, providerId: payload.sender?.attendee_provider_id ?? lead.profile_id, leads: candidates, primaryLead: lead,
            detection, messageId, chatId: payload.chat_id || lead.chat_id, accountId: account.id, log,
        });
        log.info({ leadId: lead.id, class: detection.class, rule: detection.rule_id, ...outcome }, "Stop handling applied");
        return { message: "Stop request handled", ...outcome };
    }
    if (wasIgnored) {
        log.info({ leadId: lead.id }, "Lead is ignored, message_received skipped");
        return { message: "Lead is ignored" };
    }
    if (detection.class === "decline") {
        await cancelPendingForLeads(workspaceId, candidates.map((l: any) => l.id), "the lead declined");
        // Autopilot (B4) closes a "not interested" with one polite line: the turn runs (and closes the conversation) instead of the silent decline.
        // Only while Autopilot really runs for the campaign, so with BOT_AUTOPILOT off this branch never changes anything.
        if (campaign && campaignTakesReplies(campaign) && text.trim() && (await campaignBotRoute(workspaceId, campaign, log)) === "bot" && (await campaignRunsAutopilot(workspaceId, campaign.id)) && (await botMayQueue(workspaceId, campaign, lead))) {
            await touchInbound({ workspaceId, leadId: lead.id, campaignId: campaign.id, chatId: payload.chat_id || lead.chat_id || null });
            await enqueueInbound({
                workspaceId, leadId: lead.id, campaignId: campaign.id, chatId: payload.chat_id || lead.chat_id || "",
                accountId: account.id, message: text, messageId: messageId ?? null,
                senderName: payload.sender?.attendee_name || lead.name || "", senderFirstName: String(payload.sender?.attendee_name || lead.name || "").split(" ")[0] || "",
                senderOccupation: payload.sender?.attendee_specifics?.occupation || "", senderProfileUrl: payload.sender?.attendee_profile_url || "",
                senderProviderId: payload.sender?.attendee_provider_id || "", timestamp: payload.timestamp,
            });
            return { message: "Decline recorded, Autopilot may send one closing line" };
        }
        if (campaign && ((await campaignHasOwnBotRow(workspaceId, campaign.id)) || (await campaignBotRoute(workspaceId, campaign, log)) === "bot")) {
            await applyStateEventSafe({ workspaceId, leadId: lead.id, campaignId: campaign.id, chatId: payload.chat_id || lead.chat_id || null, event: "lead_declines", reason: "declined", actor: { type: "system" } }, log);
        }
        return { message: "Decline recorded, bot stays silent" };
    }

    // mobile push: a live reply goes to the person who owns the campaign (or the connected account); enqueues only, never waits
    pushLeadReply({ workspaceId, userId: campaign?.user_id ?? account.user_id, leadId: lead.id, leadName: lead.name, text }, log);

    // ── AI reply: only for an active or paused campaign (a pause stops outreach, not replies) whose bot is on, and only when nothing forbids it ──
    if (!campaign || !campaignTakesReplies(campaign)) {
        log.info({ leadId: lead.id, campaignId: lead.campaign_id }, "Reply recorded; campaign is not active, no AI reply");
        return { message: "Reply recorded, campaign not active" };
    }
    const shouldTriggerAI = ["replied", "accepted", "completed", "messaged", "viewing_profile", "initialized", "pending"].includes(statusAfter);
    if (shouldTriggerAI && text.trim()) {
        // the bot's mode is the switch (Off = nothing); a legacy campaign keeps its legacy reply (campaign-bot-route.ts)
        const route = await campaignBotRoute(workspaceId, campaign, log);
        if (route === "legacy") await hasLegacyAiNode(campaign, log); // only logs a deprecated node-based setup
        if (route !== "off" && (await botMayQueue(workspaceId, campaign, lead))) {
            try {
                // a newer message makes every waiting draft for this lead stale: the new turn writes a fresh one
                await expirePendingDrafts(workspaceId, candidates.map((l: any) => l.id), "superseded");
                // campaigns that run the new bot keep a state row; the legacy reply keeps its lead-level counter and gets none
                if (route === "bot") await touchInbound({ workspaceId, leadId: lead.id, campaignId: campaign.id, chatId: payload.chat_id || lead.chat_id || null });
                const queued = await enqueueInbound({
                    workspaceId, leadId: lead.id, campaignId: campaign.id, chatId: payload.chat_id || lead.chat_id || "",
                    accountId: account.id, message: text, messageId: messageId ?? null,
                    senderName: payload.sender?.attendee_name || lead.name || "", senderFirstName: String(payload.sender?.attendee_name || lead.name || "").split(" ")[0] || "",
                    senderOccupation: payload.sender?.attendee_specifics?.occupation || "", senderProfileUrl: payload.sender?.attendee_profile_url || "",
                    senderProviderId: payload.sender?.attendee_provider_id || "", timestamp: payload.timestamp,
                });
                log.info({ leadId: lead.id, pendingId: queued.id, duplicate: queued.duplicate }, queued.duplicate ? "AI reply already queued for this message" : "Queued AI reply");
            } catch (e: any) {
                log.error({ err: e, leadId: lead.id }, "Failed to queue AI reply");
            }
        }
    }
    // a voice note, image or file with no text: the bot does not read those, a person looks (only for campaigns that run the new bot)
    if (!text.trim() && Array.isArray(payload.attachments) && payload.attachments.length > 0) {
        if ((await campaignBotRoute(workspaceId, campaign, log)) === "bot" && (await botMayQueue(workspaceId, campaign, lead))) {
            await createHandoff({
                workspaceId, leadId: lead.id, campaignId: campaign.id, reason: "media_attachment", priority: "normal", notifyUserId: campaign.user_id, log,
                summary: `${lead.name || "The lead"} sent a voice note, image or file with no text. The bot does not read those.`,
            });
        }
    }
    return { message: "Chat webhook processed successfully" };
}

async function hasLegacyAiNode(campaign: any, log: any): Promise<boolean> {
    const flowFormat: any = parseFlowSettings(campaign.flow_settings);
    if (flowFormat.format !== "node-based") return false;
    const aiNode = flowFormat.data.nodes?.find((n: any) => n.type === "ai_conversation" && n.data?.enabled !== false);
    if (aiNode) log.warn({ campaignId: campaign.id }, "Using deprecated node-based AI conversation config — migrate to enable_ai_conversation");
    return !!aiNode;
}

/** Nothing queued for a paused workspace or campaign, a suppressed person, or a chat a person has taken over. */
async function botMayQueue(workspaceId: string, campaign: any, lead: any): Promise<boolean> {
    if ((await getWorkspacePause(workspaceId)).paused) return false;
    if (Number(campaign.bot_paused ?? 0) || (await getCampaignPause(workspaceId, campaign.id))?.paused) return false;
    if (await findActiveSuppression(workspaceId, { providerId: lead.profile_id, leadIds: [lead.id] })) return false;
    const state = await getConversationState(workspaceId, lead.id);
    return !state?.frozen;
}

/**
 * The lead status state machine, keyed on the status BEFORE this message. Returns the status AFTER it, which is what decides whether the
 * AI is triggered (the old code read the stale status, so the first reply after a connection acceptance never reached the bot).
 * `first_response_date` is written once and never overwritten; `response_date` stays the last reply.
 */
async function applyReplyTransition(_db: any, lead: any, campaign: any, payload: any, log: any): Promise<string> {
    const now = new Date();
    const currentReplyCount = Number(lead.reply_count ?? 0);
    const metric = async (name: string) => {
        if (!campaign) return;
        try {
            await incrementCampaignMetric(_db, { campaign_id: campaign.id, metric_name: name, increment_by: 1 });
        } catch (e) {
            log.error({ err: e, leadId: lead.id }, `Failed to increment ${name} metric`);
        }
    };
    let statusAfter: string = lead.status;

    // 1. Connection acceptance (connection_sent + note → accepted)
    // V1 parity (v1/newRelationWebhook + v1/acceptInvitation): whenever we flip status to 'accepted', we also set connection_status='connected',
    // accepted_date, and process_step='follow_up_message' in the SAME UPDATE, or cron-view-connected-profiles never sees the lead.
    if (lead.status === LEAD_STATUS.CONNECTION_SENT && lead.has_connection_note) {
        await execute(
            `UPDATE leads SET status = ?, accepted_date = ?, response_date = ?, connection_status = ?, process_step = ?, chat_id = ?, updated_at = ? WHERE id = ?`,
            [LEAD_STATUS.ACCEPTED, now, now, "connected", PROCESS_STEP.FOLLOW_UP_MESSAGE, payload.chat_id || lead.chat_id || "", now, lead.id],
        );
        statusAfter = LEAD_STATUS.ACCEPTED;
        log.info({ leadId: lead.id }, "Connection accepted (with note) from chat webhook");
        await metric("accepted");
    }
    // 2. Reply from already-accepted lead (with existing chat_id)
    else if (lead.status === LEAD_STATUS.ACCEPTED && lead.chat_id) {
        await execute(`UPDATE leads SET status = ?, response_date = ?, reply_count = ?, last_engagement_at = ?, updated_at = ? WHERE id = ?`, [LEAD_STATUS.REPLIED, now, currentReplyCount + 1, now, now, lead.id]);
        statusAfter = LEAD_STATUS.REPLIED;
        log.info({ leadId: lead.id, replyCount: currentReplyCount + 1 }, "Reply from accepted lead");
        await metric("replies");
    }
    // 3. Accepted lead without chat_id (first message after acceptance)
    else if (!lead.chat_id && lead.status === LEAD_STATUS.ACCEPTED) {
        await execute(`UPDATE leads SET status = ?, chat_id = ?, response_date = ?, reply_count = ?, last_engagement_at = ?, updated_at = ? WHERE id = ?`, [LEAD_STATUS.REPLIED, payload.chat_id || "", now, currentReplyCount + 1, now, now, lead.id]);
        statusAfter = LEAD_STATUS.REPLIED;
        log.info({ leadId: lead.id, replyCount: currentReplyCount + 1 }, "Accepted lead without chat_id → replied");
        await metric("replies");
    }
    // 4. Reply from completed or already-replied lead
    else if (lead.status === "completed" || lead.status === LEAD_STATUS.REPLIED) {
        if (lead.status === "completed") {
            await execute(`UPDATE leads SET status = ?, response_date = ?, chat_id = ?, updated_at = ? WHERE id = ?`, [LEAD_STATUS.REPLIED, now, payload.chat_id || lead.chat_id || "", now, lead.id]);
            statusAfter = LEAD_STATUS.REPLIED;
            log.info({ leadId: lead.id }, "Completed lead replied → status restored to replied");
            await metric("replies"); // only on completed → replied, not on every message
        } else {
            await execute(`UPDATE leads SET response_date = ?, chat_id = ?, last_engagement_at = ?, updated_at = ? WHERE id = ?`, [now, payload.chat_id || lead.chat_id || "", now, now, lead.id]);
            log.info({ leadId: lead.id }, "Already-replied lead: updated engagement timestamp");
        }
    }
    // 5. Inbound message from lead in early pipeline (messaged us before we connected)
    else if (lead.status === "viewing_profile" || lead.status === "initialized" || lead.status === "pending") {
        await execute(`UPDATE leads SET status = ?, chat_id = ?, response_date = ?, reply_count = ?, last_engagement_at = ?, updated_at = ? WHERE id = ?`, [LEAD_STATUS.REPLIED, payload.chat_id || "", now, currentReplyCount + 1, now, now, lead.id]);
        statusAfter = LEAD_STATUS.REPLIED;
        log.info({ leadId: lead.id, fromStatus: lead.status, replyCount: currentReplyCount + 1 }, "Early-stage lead messaged first → marked replied");
        await metric("replies");
    }
    // 6. Reply from messaged lead (we sent first, they replied)
    else if (lead.status === LEAD_STATUS.MESSAGED) {
        await execute(`UPDATE leads SET status = ?, response_date = ?, chat_id = ?, reply_count = ?, last_engagement_at = ?, updated_at = ? WHERE id = ?`, [LEAD_STATUS.REPLIED, now, payload.chat_id || lead.chat_id || "", currentReplyCount + 1, now, now, lead.id]);
        statusAfter = LEAD_STATUS.REPLIED;
        log.info({ leadId: lead.id, replyCount: currentReplyCount + 1 }, "Reply from messaged lead");
        await metric("replies");
    }
    // 7. Unhandled status
    else {
        log.info({ leadId: lead.id, status: lead.status, chatId: lead.chat_id }, "Unhandled chat webhook scenario");
    }

    // first_response_date: the first inbound message ever, written once and never overwritten
    await execute(`UPDATE leads SET first_response_date = ? WHERE id = ? AND first_response_date IS NULL`, [now, lead.id]);
    return statusAfter;
}
