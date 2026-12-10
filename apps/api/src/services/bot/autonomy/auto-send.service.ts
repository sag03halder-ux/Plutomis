/**
 * Assist's one way to send a message by itself (phase B2). The draft is already stored (pending, with its risk assessment); this function only
 * decides whether the CAPS allow it to go out and then hands it to the same function a person's click uses (`deliverDraft`, in auto mode):
 * claim, whole gate including working hours, live thread check, clean audit, then the capped safe send path of B0 (hourly slot, outbound ledger,
 * daily message cap). So every protection of a person's approval applies, and the Assist caps come on top:
 *
 *   auto-sends per workspace per day       bot.auto_sends_per_workspace_per_day (limits registry)
 *   auto-sends per campaign per day        the campaign's effective `max_messages_per_day`
 *   new conversations per day              workspace: bot.new_conversations_per_day; campaign: effective `max_new_conversations_per_day`
 *
 * The caps are claimed atomically BEFORE the send (all or nothing) and given back when nothing went out. A draft that is not sent stays a pending
 * draft in the review queue with a one sentence note saying why. Nothing here ever throws into the pipeline.
 */
import { execute } from "@plutomis/db";
import { resolveLimit } from "@plutomis/shared-constants";
import { BotError } from "../errors.js";
import { AUTO_ACTOR, deliverDraft } from "../drafts.service.js";
import { claimAll, releaseAll, scopeCampaign, scopeWorkspace, type CounterClaim } from "./counters.service.js";
import { getActiveAssistPause } from "./assist-pause.service.js";
import { recordAutonomyEvent } from "./events.service.js";
import { sampleAutoSent } from "./sampling.service.js";
import { checkCampaignAnomalies } from "./anomaly.service.js";

export type AutoSendInput = {
    workspaceId: string;
    campaignId: string;
    leadId: string;
    draftId: string;
    turnId: string | null;
    /** the first bot message of this conversation (counts as a new conversation) */
    firstBotMessage: boolean;
    caps: { max_messages_per_day: number; max_new_conversations_per_day: number };
    softFlags: string[];
    log?: any;
    /** tests: a fixed draw for the sampling */
    rand?: () => number;
};

export type AutoSendResult = { sent: true } | { sent: false; reason: string; note: string };

const NOTES: Record<string, string> = {
    cap_workspace_day: "Not sent by itself: the workspace reached its daily limit of automatic replies.",
    cap_campaign_day: "Not sent by itself: this campaign reached its daily limit of automatic replies.",
    cap_new_conversation_workspace: "Not sent by itself: the workspace reached its daily limit of new bot conversations.",
    cap_new_conversation_campaign: "Not sent by itself: this campaign reached its daily limit of new bot conversations.",
    assist_paused: "Not sent by itself: Assist is paused for this campaign.",
    cap_reached: "Not sent by itself: the LinkedIn account reached its hourly or daily message limit.",
    not_sendable_now: "Not sent by itself: it cannot go out right now (outside working hours or the account is not ready).",
    audit_warnings: "Not sent by itself: the final safety check had a warning.",
    audit_failed: "Not sent by itself: the final safety check failed.",
    send_failed: "Not sent by itself: LinkedIn did not accept the message.",
};

async function leaveNote(workspaceId: string, draftId: string, note: string): Promise<void> {
    await execute(`UPDATE bot_drafts SET auto_note = ? WHERE workspace_id = ? AND id = ? AND status = 'pending'`, [note.slice(0, 200), workspaceId, draftId]).catch(() => undefined);
}

export function claimsFor(a: Pick<AutoSendInput, "campaignId" | "leadId" | "firstBotMessage" | "caps">): CounterClaim[] {
    const wsDay = resolveLimit("bot.auto_sends_per_workspace_per_day", null).value;
    const wsNew = resolveLimit("bot.new_conversations_per_day", null).value;
    const claims: CounterClaim[] = [
        { kind: "auto_send", scopeKey: scopeWorkspace, cap: wsDay, label: "cap_workspace_day" },
        { kind: "auto_send", scopeKey: scopeCampaign(a.campaignId), cap: a.caps.max_messages_per_day, label: "cap_campaign_day" },
    ];
    if (a.firstBotMessage) {
        claims.push(
            { kind: "new_conversation", scopeKey: scopeWorkspace, cap: wsNew, label: "cap_new_conversation_workspace" },
            { kind: "new_conversation", scopeKey: scopeCampaign(a.campaignId), cap: a.caps.max_new_conversations_per_day, label: "cap_new_conversation_campaign" },
        );
    }
    return claims;
}

export async function tryAutoSend(a: AutoSendInput): Promise<AutoSendResult> {
    const refuse = async (reason: string, note?: string): Promise<AutoSendResult> => {
        const text = note ?? NOTES[reason] ?? "Not sent by itself: a person should approve it.";
        await leaveNote(a.workspaceId, a.draftId, text);
        return { sent: false, reason, note: text };
    };
    try {
        // a bad-marks pause that landed after the turn started
        if (await getActiveAssistPause(a.workspaceId, a.campaignId)) return await refuse("assist_paused");

        const claims = claimsFor(a);
        const got = await claimAll(a.workspaceId, claims);
        if (!got.ok) return await refuse(got.failed.label);

        let delivered = false;
        try {
            await deliverDraft({ workspaceId: a.workspaceId, userId: AUTO_ACTOR, role: "system", log: a.log, auto: true }, a.draftId);
            delivered = true;
        } catch (err) {
            // nothing went out: the caps are given back and the draft stays (or was expired by the gate)
            await releaseAll(a.workspaceId, got.claimed);
            if (err instanceof BotError) {
                const code = err.code === "cap_reached" || err.code === "audit_warnings" || err.code === "audit_failed" || err.code === "not_sendable_now" || err.code === "send_failed" ? err.code : "not_sent";
                return await refuse(code, NOTES[code] ?? `Not sent by itself: ${err.message}`.slice(0, 200));
            }
            a.log?.warn?.({ err: (err as any)?.message, draftId: a.draftId }, "[BOT_ASSIST] auto-send failed");
            return await refuse("send_failed");
        }

        if (delivered) {
            await execute(`UPDATE bot_turns SET decision = 'auto_sent' WHERE workspace_id = ? AND id = ?`, [a.workspaceId, a.turnId]).catch(() => undefined);
            await recordAutonomyEvent({ workspaceId: a.workspaceId, campaignId: a.campaignId, leadId: a.leadId, draftId: a.draftId, kind: "auto_sent", detail: { soft_flags: a.softFlags } });
            await sampleAutoSent({ workspaceId: a.workspaceId, campaignId: a.campaignId, leadId: a.leadId, draftId: a.draftId, turnId: a.turnId, softFlags: a.softFlags, rand: a.rand });
            await checkCampaignAnomalies(a.workspaceId, a.campaignId, a.log);
        }
        return { sent: true };
    } catch (err: any) {
        a.log?.warn?.({ err: err?.message, draftId: a.draftId }, "[BOT_ASSIST] auto-send error");
        return { sent: false, reason: "error", note: "Not sent by itself: something went wrong. A person can approve it." };
    }
}
