import { COMMUNITY_LIMITS } from "../../lib/edition.js";
/**
 * The gate every AI reply passes, at claim time and again right before the send (cron, manual route and the closing line alike):
 * kill switches (workspace, campaign, account), campaign state (active or paused: campaignTakesReplies), lead state, suppression, human takeover, account state and working hours.
 *
 * A verdict is either `ok`, a permanent `skip` (the row is finished with that reason), or a `defer` (try again later: the row stays
 * pending; the 24 hour expiry ends rows that never become eligible).
 */
import { queryOne } from "@plutomis/db";
import { resolveLinkedInAccount } from "../../lib/linkedin-account-lifecycle.js";
import { isIgnoredLead } from "../../lib/lead-ignore.js";
import { isWithinWorkingHours } from "../../lib/working-hours.js";
import { getCampaignPause, getWorkspacePause } from "./bot-switches.service.js";
import { getConversationState } from "./conversation-state.service.js";
import { findActiveSuppression } from "./suppression.service.js";
import { getAccountSwitch } from "./autonomy/account-switches.service.js";
import { campaignBotRoute, campaignTakesReplies } from "./campaign-bot-route.js";

export type GateVerdict = { ok: true; account: any } | { ok: false; kind: "skip" | "defer"; reason: string };

export async function resolveWorkspaceAccount(workspaceId: string, accountId: string): Promise<any | null> {
    if (!accountId) return null;
    // the one resolver (our id, a current or earlier Unipile id); a removed account is never used to send
    const found = await resolveLinkedInAccount(workspaceId, accountId);
    return found && found.state !== "removed" ? found.row : null;
}

export async function evaluateBotGate(input: {
    workspaceId: string;
    lead: any;
    campaign: any;
    accountId: string;
    /** a person pressed the button: working hours and the "already answered" checks do not apply */
    manual?: boolean;
    /** the one-line stop reply: allowed although the lead is now ignored and suppressed */
    closingLine?: boolean;
}): Promise<GateVerdict> {
    const { workspaceId, lead, campaign } = input;
    const skip = (reason: string): GateVerdict => ({ ok: false, kind: "skip", reason });
    const defer = (reason: string): GateVerdict => ({ ok: false, kind: "defer", reason });

    if (!COMMUNITY_LIMITS.aiSdr) return skip("ai_sdr_not_included");
    if (lead.workspace_id !== workspaceId || campaign.workspace_id !== workspaceId) return skip("workspace_mismatch");
    if ((await getWorkspacePause(workspaceId)).paused) return skip("workspace_paused");
    if (Number(campaign.bot_paused ?? 0) || (await getCampaignPause(workspaceId, campaign.id))?.paused) return skip("campaign_paused");
    // the bot's mode is the switch (Off = nothing); the old campaign switch only keeps a legacy campaign on its legacy reply
    if ((await campaignBotRoute(workspaceId, campaign)) === "off") return skip("ai_disabled");
    if (!campaignTakesReplies(campaign)) return skip("campaign_not_active");
    if (!input.closingLine) {
        if (isIgnoredLead(lead)) return skip("lead_ignored");
        const sup = await findActiveSuppression(workspaceId, { providerId: lead.profile_id, leadIds: [lead.id] });
        if (sup) return skip("suppressed");
        const state = await getConversationState(workspaceId, lead.id);
        if (state?.frozen) return skip("human_active");
    }
    const account = await resolveWorkspaceAccount(workspaceId, input.accountId);
    if (!account) return skip("account_not_found");
    // the account kill switch (migration 171): the bot sends nothing through a paused account, at any level
    if ((await getAccountSwitch(workspaceId, account.id)).paused) return skip("account_paused");
    if (account.status !== "active") return defer("account_not_active");
    if (lead.assigned_account_id && lead.assigned_account_id !== account.id) return skip("lead_not_assigned_to_account");
    if (!input.manual && !isWithinWorkingHours(campaign)) return defer("outside_working_hours");
    return { ok: true, account };
}
