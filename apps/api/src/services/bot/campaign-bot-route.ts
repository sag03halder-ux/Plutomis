import { COMMUNITY_LIMITS } from "../../lib/edition.js";
/**
 * Who answers a campaign's replies: the bot, the legacy AI reply, or nobody. The one place that decides it.
 *
 * The bot has four modes (Off, Suggest, Assist, Autopilot) and the mode IS the switch: Off means the bot does nothing, any other mode means it
 * runs. The old "Enable AI Conversation" switch (campaigns.enable_ai_conversation) no longer turns the bot on or off. 2026-11-18: a campaign set
 * to Autopilot with every check passed answered nothing because that hidden switch was off; owner's decision: "why do we need the button if
 * there are 4 modes".
 *
 * The switch still matters for ONE case only, so nothing changes for it: a campaign with the switch on and no bot setup of its own (no
 * bot_configs row) keeps the legacy AI reply it always had. Turning that switch off, or saving a bot setting for the campaign, moves it to
 * the bot.
 *
 *   legacy  no bot row for the campaign and the old switch on: the legacy AI reply (handle-ai-conversation.service.ts), unchanged
 *   bot     every other campaign whose effective (live) mode is not Off: the bot, at its mode (Suggest drafts, Assist and Autopilot may send
 *           by themselves only while their own gates pass: autonomy/effective-autonomy.ts)
 *   off     the effective mode is Off, or it cannot be read (fails closed)
 */
import { queryOne } from "@plutomis/db";
import { effectiveValues } from "../../lib/bot-config.js";
import { loadEffective } from "./config.service.js";

export type CampaignBotRoute = "bot" | "legacy" | "off";

/**
 * Whether the bot may answer replies in a campaign with this status. Pausing a campaign stops its outreach (no new invitations or messages); it
 * does not leave the people who already replied unanswered. 2026-12-09 (owner): 37 replies in a paused campaign waited with nobody answering. The
 * bot's own pause (campaign, workspace or account switch) and the mode Off still stop the bot in a paused campaign. Draft and finished campaigns
 * never get replies from the bot.
 */
export const campaignTakesReplies = (campaign: any): boolean => campaign?.status === "active" || campaign?.status === "paused";

/** The old campaign switch, however the driver returns it. */
export const legacySwitchOn = (campaign: any): boolean =>
    campaign?.enable_ai_conversation === true || campaign?.enable_ai_conversation === "1" || Number(campaign?.enable_ai_conversation) === 1;

/** The campaign has a bot setup of its own (a bot_configs row, published or not). */
export async function campaignHasOwnBotRow(workspaceId: string, campaignId: string): Promise<boolean> {
    return !!(await queryOne(`SELECT id FROM bot_configs WHERE workspace_id = ? AND scope_key = ? LIMIT 1`, [workspaceId, campaignId]));
}

/** @param campaign a campaigns row (id and enable_ai_conversation are read). Never throws. */
export async function campaignBotRoute(workspaceId: string, campaign: any, log?: any): Promise<CampaignBotRoute> {
    // Plutomis Community: the AI SDR (reply bot, Assist and Autopilot) is not included, so no campaign ever routes to it.
    if (!COMMUNITY_LIMITS.aiSdr) return "off";
    if (!campaign?.id) return "off";
    try {
        if (legacySwitchOn(campaign) && !(await campaignHasOwnBotRow(workspaceId, String(campaign.id)))) return "legacy";
        const loaded = await loadEffective(workspaceId, String(campaign.id), "published");
        return effectiveValues(loaded.fields).autonomy_level === "off" ? "off" : "bot";
    } catch (err: any) {
        log?.warn?.({ err: String(err?.message ?? err), campaignId: campaign.id }, "[BOT] could not read the campaign's bot mode, the bot stays off");
        return "off";
    }
}
