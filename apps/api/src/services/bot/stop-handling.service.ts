/**
 * What happens when the stop detector fires on an inbound message (runs for every inbound message, AI reply on or off):
 *  1. contact_suppressions rows (provider id and each lead id of the person), permanent;
 *  2. every lead of that person in the workspace becomes `ignored` (remembering the previous status so a person can undo it);
 *  3. pending AI replies for those leads are cancelled (the sequence follow-ups already stop at `ignored`: send-follow-up refuses it);
 *  4. the owners are notified; an activity event is written on each lead;
 *  5. the bot may queue ONE fixed polite line, only when the person asked to stop (never for abuse), the campaign has AI replies on and
 *     is not paused, and BOT_STOP_CLOSING_LINE is not "off".
 * Idempotent: a repeated message does not notify twice or queue a second line.
 */
import { execute, queryOne } from "@plutomis/db";
import { LEAD_IGNORED } from "../../lib/lead-ignore.js";
import { consentLedgerMirrorEnabled } from "../../lib/email-compliance.js";
import { suppressionReasonFor, type StopDetection } from "../../lib/stop-detector.js";
import { recordActivity } from "../activity.service.js";
import { closingLineEnabled, STOP_CLOSING_LINES } from "./bot-constants.js";
import { cancelPendingForLeads, enqueueInbound } from "./bot-queue.service.js";
import { notifyOwners } from "./bot-notify.js";
import { getCampaignPause, getWorkspacePause } from "./bot-switches.service.js";
import { suppressContact } from "./suppression.service.js";
import { applyStateEventSafe } from "./state-machine.service.js";
import { campaignBotRoute, campaignTakesReplies } from "./campaign-bot-route.js";

export type StopLead = { id: string; name?: string | null; campaign_id?: string | null; status?: string | null; chat_id?: string | null };

export type StopOutcome = {
    suppressed: boolean;
    newly_suppressed: boolean;
    leads_ignored: number;
    cancelled_replies: number;
    closing_line_queued: boolean;
    notified: number;
};

export async function applyContactStop(input: {
    workspaceId: string;
    providerId: string | null;
    leads: StopLead[];
    primaryLead: StopLead;
    detection: StopDetection;
    messageId?: string | null;
    chatId?: string | null;
    accountId?: string | null;
    log?: any;
}): Promise<StopOutcome> {
    const { workspaceId, detection } = input;
    const cls = detection.class;
    if (cls !== "stop" && cls !== "abuse" && cls !== "complaint") throw new Error("applyContactStop needs a stop, abuse or complaint detection");
    const leadIds = input.leads.map((l) => l.id);
    if (!leadIds.includes(input.primaryLead.id)) leadIds.push(input.primaryLead.id);

    const sup = await suppressContact({
        workspaceId, providerId: input.providerId, leadIds, reason: suppressionReasonFor(cls),
        language: detection.language, ruleId: detection.rule_id, sourceMessageId: input.messageId ?? null,
    });
    const newly = sup.created + sup.reactivated > 0;
    const ignored = await execute(
        `UPDATE leads SET ignored_previous_status = status, ignored_previous_step = process_step,
         status = '${LEAD_IGNORED}', process_step = '${LEAD_IGNORED}', updated_at = NOW(3)
       WHERE workspace_id = ? AND (status IS NULL OR status <> '${LEAD_IGNORED}') AND id IN (${leadIds.map(() => "?").join(",")})`,
        [workspaceId, ...leadIds],
    );
    const cancelled = await cancelPendingForLeads(workspaceId, leadIds, `contact suppressed (${suppressionReasonFor(cls)})`, ["closing_line"]);

    for (const id of leadIds) {
        await applyStateEventSafe({ workspaceId, leadId: id, event: "stop_request", reason: suppressionReasonFor(cls), actor: { type: "system" }, campaignId: input.primaryLead.campaign_id ?? null }, input.log);
        try {
            await recordActivity(null, {
                workspace_id: workspaceId, actor_type: "system", entity: { type: "lead", id }, action: "suppressed",
                payload: { reason: suppressionReasonFor(cls), language: detection.language, rule: detection.rule_id },
                source: "bot_stop", source_ref: `${id}:${input.messageId || "no-message"}`,
            }, input.log);
        } catch (err: any) {
            input.log?.warn?.({ err: err?.message, leadId: id }, "[BOT_STOP] activity event failed");
        }
    }

    let notified = 0;
    if (newly) {
        const campaignRow = input.primaryLead.campaign_id
            ? ((await queryOne(`SELECT user_id FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [input.primaryLead.campaign_id, workspaceId])) as { user_id: string | null } | null)
            : null;
        const label = cls === "stop" ? "asked us to stop" : cls === "abuse" ? "sent an abusive message" : "complained about being contacted";
        notified = await notifyOwners(workspaceId, {
            type: "system_alert",
            title: `${input.primaryLead.name || "A lead"} ${label}`,
            body: "They will not be contacted again by any campaign or by the AI reply. Open the lead to review the conversation.",
            entityType: "lead", entityId: input.primaryLead.id, actionUrl: `/leads`,
            alsoUserIds: [campaignRow?.user_id],
        }, input.log);
    }

    let closingQueued = false;
    if (newly && detection.asked_to_stop && cls !== "abuse" && closingLineEnabled() && input.primaryLead.campaign_id && input.chatId && input.accountId) {
        closingQueued = await queueClosingLine({
            workspaceId, lead: input.primaryLead, chatId: input.chatId, accountId: input.accountId,
            language: detection.language ?? "en", sourceMessageId: input.messageId ?? null,
        });
    }
    // consent ledger mirror (EMAIL_CONSENT_LEDGER, default off): the same stop becomes a withdrawn ledger row + email suppression; runs last, after the ignore, the cancellations, the notification and the closing line, so it can never delay a stop; never fails it
    if (consentLedgerMirrorEnabled()) {
        await import("../consent-mirror.service.js")
            .then((m) => m.mirrorStopToLedger({ workspaceId, leadIds, reason: suppressionReasonFor(cls), messageId: input.messageId ?? null, ruleId: detection.rule_id, language: detection.language, log: input.log }))
            .catch((err) => input.log?.warn?.({ err: String(err?.message ?? err) }, "consent ledger mirror failed"));
    }
    return { suppressed: true, newly_suppressed: newly, leads_ignored: ignored?.affectedRows ?? 0, cancelled_replies: cancelled, closing_line_queued: closingQueued, notified };
}

async function queueClosingLine(a: { workspaceId: string; lead: StopLead; chatId: string; accountId: string; language: string; sourceMessageId: string | null }): Promise<boolean> {
    const campaign = (await queryOne(`SELECT id, status, enable_ai_conversation, bot_paused FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [a.lead.campaign_id!, a.workspaceId])) as any;
    if (!campaign || !campaignTakesReplies(campaign) || Number(campaign.bot_paused)) return false;
    // no closing line from a campaign whose bot is Off (the mode is the switch: campaign-bot-route.ts)
    if ((await campaignBotRoute(a.workspaceId, campaign)) === "off") return false;
    if ((await getWorkspacePause(a.workspaceId)).paused || (await getCampaignPause(a.workspaceId, campaign.id))?.paused) return false;
    const prior = await queryOne(`SELECT id FROM pending_ai_replies WHERE workspace_id = ? AND lead_id = ? AND kind = 'closing_line' LIMIT 1`, [a.workspaceId, a.lead.id]);
    if (prior) return false;
    const text = STOP_CLOSING_LINES[a.language as keyof typeof STOP_CLOSING_LINES] ?? STOP_CLOSING_LINES.en;
    const res = await enqueueInbound({
        workspaceId: a.workspaceId, leadId: a.lead.id, campaignId: campaign.id, chatId: a.chatId, accountId: a.accountId, message: "",
        messageId: `closing:${a.sourceMessageId || a.lead.id}`, kind: "closing_line", fixedText: text,
    });
    return !res.duplicate;
}
