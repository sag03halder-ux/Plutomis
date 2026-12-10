/**
 * Autopilot's one way to send a message by itself (phase B4). The draft is already stored and the decision step (lib/bot-autopilot.ts) said "send";
 * this file runs, in this order, right before EVERY automatic send:
 *
 *   1 recheck   the engine switch still names the workspace (global kill switch), the campaign's published config is still Autopilot and still the
 *               config the draft was written under, the full safety test still passes on it, no pause, budget left, the account is not paused
 *               or downgraded, the conversation is under its turn cap. A recheck that fails leaves the draft for a person (the campaign behaves
 *               as the lower level) or, for the turn cap, hands the conversation to a person.
 *   2 caps      claimed atomically, all or nothing: the Assist caps (auto-sends per workspace, campaign and lead per day, new conversations per
 *               workspace and campaign per day), bot messages per LinkedIn account per day, and for a booking or a move the bookings per day of the
 *               workspace and of the campaign (Autopilot only). A cap that is full HANDS THE CONVERSATION TO A PERSON: Autopilot never leaves a
 *               silent draft behind.
 *   3 send      deliverDraft in auto mode, the same function a person's click uses: claim, whole gate (kill switches of the workspace, campaign and
 *               account, campaign active, suppression, takeover freeze, working hours), conversation state, newer inbound in the queue, the live
 *               thread (a human message freezes the bot for 7 days, a newer lead message supersedes), the audit again on the exact text (clean
 *               only), the scheduling action (book, move, cancel) before the message, then the capped safe send path (hourly slot under the
 *               bot's own hourly cap, outbound ledger, daily message cap of the account).
 *   4 record    the turn becomes auto_sent, an `autopilot_sent` event with the matrix row and the soft flags, the sampled review list, the anomaly
 *               rules (v1 and v2). Every refusal is an `autopilot_held` event with the reason.
 *
 * Nothing here ever throws into the pipeline. Caps that were claimed for a send that did not happen are given back.
 */
import { execute, queryOne } from "@plutomis/db";
import { effectiveHash, effectiveValues } from "../../../lib/bot-config.js";
import type { AutopilotDecision } from "../../../lib/bot-autopilot.js";
import { BotError } from "../errors.js";
import { AUTO_ACTOR, deliverDraft } from "../drafts.service.js";
import { createHandoff, reasonLabel } from "../handoffs.service.js";
import { loadEffective } from "../config.service.js";
import { getConversationState, turnsInWindow } from "../conversation-state.service.js";
import { claimAll, releaseAll, type CounterClaim } from "./counters.service.js";
import { claimsFor } from "./auto-send.service.js";
import { recordAutonomyEvent } from "./events.service.js";
import { sampleAutoSent } from "./sampling.service.js";
import { checkCampaignAnomalies, recordAnomalySignal } from "./anomaly.service.js";
import { resolveEffectiveAutonomy } from "./effective-autonomy.js";
import { autopilotEngineOn } from "./autopilot-flag.js";
import { downgradeAccount, getAccountSwitch, isRestrictionSignal } from "./account-switches.service.js";

export const scopeAccount = (accountRef: string) => `a:${accountRef}`;

export type AutopilotCaps = {
    max_messages_per_day: number;
    max_new_conversations_per_day: number;
    /** the stricter of the workspace and the campaign */
    max_bookings_per_day: number;
    /** the workspace's own value (the workspace-wide counter) */
    workspace_max_bookings_per_day: number;
    max_messages_per_hour: number;
};

export type AutopilotSendInput = {
    workspaceId: string;
    campaignId: string;
    campaignUserId?: string | null;
    leadId: string;
    draftId: string;
    turnId: string | null;
    accountRef: string;
    /** the first bot message of this conversation (counts as a new conversation) */
    firstBotMessage: boolean;
    decision: AutopilotDecision;
    caps: AutopilotCaps;
    /** the effective config hash the draft was written under: a different published config since means no automatic send */
    configHash: string | null;
    /** turn: a reply to the lead; nudge: the one nudge after silence; close: the not interested closing line */
    kind: "turn" | "nudge" | "close";
    /** the text a person gets as the suggested reply when the conversation is handed over */
    suggestedReply?: string | null;
    log?: any;
    rand?: () => number;
};

export type AutopilotSendResult =
    | { sent: true }
    | { sent: false; reason: string; note: string; outcome: "pending" | "expired" | "handed_off"; handoffId?: string | null };

/** Autopilot claims, on top of the Assist claims: messages per account per day and, for a booking or a move, the bookings of the day. */
export function autopilotClaims(a: Pick<AutopilotSendInput, "campaignId" | "leadId" | "firstBotMessage" | "caps" | "accountRef" | "decision">): CounterClaim[] {
    const claims = claimsFor({ campaignId: a.campaignId, leadId: a.leadId, firstBotMessage: a.firstBotMessage, caps: a.caps });
    claims.push({ kind: "auto_send", scopeKey: scopeAccount(a.accountRef), cap: a.caps.max_messages_per_day, label: "cap_account_day" });
    if (a.decision.needsBookingCap) {
        claims.push(
            { kind: "booking", scopeKey: "workspace", cap: a.caps.workspace_max_bookings_per_day, label: "cap_bookings_workspace" },
            { kind: "booking", scopeKey: `c:${a.campaignId}`, cap: a.caps.max_bookings_per_day, label: "cap_bookings_campaign" },
        );
    }
    return claims;
}

const NOTES: Record<string, string> = {
    engine_off: "Not sent by itself: Autopilot is switched off for this workspace.",
    not_autopilot: "Not sent by itself: the campaign is no longer on Autopilot.",
    config_changed: "Not sent by itself: the bot settings were changed after this reply was written.",
    autopilot_gate: "Not sent by itself: we are finishing our own checks on your bot, so it waits for you.",
    gate: "Not sent by itself: we are finishing our own checks on your bot, so it waits for you.",
    assist_paused: "Not sent by itself: automatic sending is paused for this campaign after replies were marked bad.",
    budget: "Not sent by itself: the daily model budget is used up.",
    account_restricted: "Not sent by itself: LinkedIn showed a restriction signal for this account.",
    account_paused: "Not sent: the bot is paused on this LinkedIn account.",
    turn_cap: "Not sent by itself: the conversation reached its limit of bot replies.",
    cap_workspace_day: "Not sent by itself: the workspace reached its daily limit of automatic replies.",
    cap_campaign_day: "Not sent by itself: this campaign reached its daily limit of automatic replies.",
    cap_account_day: "Not sent by itself: this LinkedIn account reached its daily limit of bot messages.",
    cap_new_conversation_workspace: "Not sent by itself: the workspace reached its daily limit of new bot conversations.",
    cap_new_conversation_campaign: "Not sent by itself: this campaign reached its daily limit of new bot conversations.",
    cap_bookings_workspace: "Not booked by itself: the workspace reached its daily limit of meetings the bot may book.",
    cap_bookings_campaign: "Not booked by itself: this campaign reached its daily limit of meetings the bot may book.",
    cap_reached: "Not sent by itself: the LinkedIn account reached its hourly or daily message limit.",
    not_sendable_now: "Not sent by itself: it cannot go out right now (outside working hours or the account is not ready).",
    audit_warnings: "Not sent by itself: the final safety check had a warning.",
    audit_failed: "Not sent by itself: the final safety check failed.",
    send_failed: "Not sent by itself: LinkedIn did not accept the message.",
    booking_failed: "Not sent by itself: the booking could not be completed.",
    slot_taken: "Not sent: that time was just taken. Fresh times are waiting in the queue.",
};

/** Which refusal hands the conversation to a person (a turn only: a nudge or a closing line that cannot go out is simply dropped). */
const HANDOFF_ON: Record<string, string> = {
    turn_cap: "max_turns",
    cap_workspace_day: "cap_reached", cap_campaign_day: "cap_reached", cap_account_day: "cap_reached",
    cap_new_conversation_workspace: "cap_reached", cap_new_conversation_campaign: "cap_reached", cap_reached: "cap_reached",
    cap_bookings_workspace: "cap_bookings", cap_bookings_campaign: "cap_bookings",
    audit_failed: "audit_failed", audit_warnings: "audit_failed",
    booking_failed: "booking_failed",
};

async function setNote(workspaceId: string, draftId: string, note: string): Promise<void> {
    await execute(`UPDATE bot_drafts SET auto_note = ? WHERE workspace_id = ? AND id = ? AND status = 'pending'`, [note.slice(0, 200), workspaceId, draftId]).catch(() => undefined);
}
async function expireDraft(workspaceId: string, draftId: string, reason: string): Promise<void> {
    await execute(`UPDATE bot_drafts SET status = 'expired', expire_reason = ?, updated_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'pending'`, [reason.slice(0, 80), workspaceId, draftId]).catch(() => undefined);
}

/**
 * Step 1: may Autopilot still send this draft by itself? Returns null when it may, else the reason code. Reads only.
 */
export async function autopilotRecheck(a: Pick<AutopilotSendInput, "workspaceId" | "campaignId" | "leadId" | "accountRef" | "configHash" | "kind">): Promise<string | null> {
    if (!autopilotEngineOn(a.workspaceId)) return "engine_off";
    const loaded = await loadEffective(a.workspaceId, a.campaignId, "published");
    const values = effectiveValues(loaded.fields);
    if (values.autonomy_level !== "autopilot") return "not_autopilot";
    if (a.configHash && effectiveHash(loaded.fields) !== a.configHash) return "config_changed";
    const eff = await resolveEffectiveAutonomy(a.workspaceId, a.campaignId, values.autonomy_level, { accountRef: a.accountRef });
    if (eff.running !== "autopilot") return eff.hold_reasons[0]?.code ?? "not_autopilot";
    if ((await getAccountSwitch(a.workspaceId, a.accountRef)).paused) return "account_paused";
    if (a.kind === "turn") {
        const lead = (await queryOne(`SELECT conversation_state FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1`, [a.leadId, a.workspaceId])) as any;
        const state = await getConversationState(a.workspaceId, a.leadId);
        if (turnsInWindow(state, lead?.conversation_state) >= values.max_turns) return "turn_cap";
    }
    return null;
}

export async function tryAutopilotSend(a: AutopilotSendInput): Promise<AutopilotSendResult> {
    const held = async (reason: string, extra: Record<string, unknown> = {}) =>
        recordAutonomyEvent({ workspaceId: a.workspaceId, campaignId: a.campaignId, leadId: a.leadId, draftId: a.draftId, kind: "autopilot_held", detail: { reason, row: a.decision.row, kind: a.kind, ...extra } });

    /** A refusal: a person gets the conversation (turns, for the reasons in HANDOFF_ON), or the draft waits for a person, or it is dropped. */
    const refuse = async (reason: string, mode: "pending" | "handoff_or_drop" | "gone", note?: string): Promise<AutopilotSendResult> => {
        const text = note ?? NOTES[reason] ?? "Not sent by itself: a person should look at it.";
        await held(reason);
        const handoffReason = HANDOFF_ON[reason];
        if (mode === "gone") return { sent: false, reason, note: text, outcome: "expired" };
        // a nudge or a closing line that cannot go out by itself is dropped: neither is worth a person's approval queue
        if (a.kind !== "turn") {
            await expireDraft(a.workspaceId, a.draftId, `autopilot_${reason}`);
            return { sent: false, reason, note: text, outcome: "expired" };
        }
        if (handoffReason && mode === "handoff_or_drop") {
            await expireDraft(a.workspaceId, a.draftId, `autopilot_${reason}`);
            const h = await createHandoff({
                workspaceId: a.workspaceId, leadId: a.leadId, campaignId: a.campaignId, turnId: a.turnId, reason: handoffReason, priority: "normal",
                summary: `${reasonLabel(handoffReason)}. ${text}`, suggestedReply: a.suggestedReply ?? null, notifyUserId: a.campaignUserId ?? null, log: a.log,
            });
            if (a.turnId) await execute(`UPDATE bot_turns SET decision = 'handoff', skip_reason = ?, handoff_id = ? WHERE workspace_id = ? AND id = ?`, [`autopilot_${reason}`.slice(0, 64), h.id, a.workspaceId, a.turnId]).catch(() => undefined);
            return { sent: false, reason, note: text, outcome: "handed_off", handoffId: h.id };
        }
        await setNote(a.workspaceId, a.draftId, text);
        return { sent: false, reason, note: text, outcome: "pending" };
    };

    try {
        // ---- 1 recheck
        const blocked = await autopilotRecheck(a);
        if (blocked) return await refuse(blocked, blocked === "turn_cap" ? "handoff_or_drop" : "pending");

        // ---- 2 caps
        const got = await claimAll(a.workspaceId, autopilotClaims(a));
        if (!got.ok) return await refuse(got.failed.label, "handoff_or_drop");

        // ---- 3 send
        try {
            await deliverDraft({ workspaceId: a.workspaceId, userId: AUTO_ACTOR, role: "system", log: a.log, auto: true, autopilot: { hourCap: a.caps.max_messages_per_hour } }, a.draftId);
        } catch (err) {
            await releaseAll(a.workspaceId, got.claimed);
            if (!(err instanceof BotError)) {
                a.log?.warn?.({ err: (err as any)?.message, draftId: a.draftId }, "[BOT_AUTOPILOT] send failed");
                return await refuse("send_failed", "pending");
            }
            const providerError = String((err.extra as any)?.provider_error ?? "");
            switch (err.code) {
                case "cap_reached":
                    return await refuse("cap_reached", "handoff_or_drop");
                case "audit_failed":
                    await recordAnomalySignal(a.workspaceId, a.campaignId, "audit_failed_at_send", { draft_id: a.draftId });
                    return await refuse("audit_failed", "handoff_or_drop");
                case "audit_warnings":
                    return await refuse("audit_warnings", "handoff_or_drop");
                case "send_failed": {
                    await recordAutonomyEvent({ workspaceId: a.workspaceId, campaignId: a.campaignId, leadId: a.leadId, draftId: a.draftId, kind: "send_failed", detail: { error: providerError.slice(0, 200) } });
                    await recordAnomalySignal(a.workspaceId, a.campaignId, "send_refused", { draft_id: a.draftId });
                    if (isRestrictionSignal(providerError)) await downgradeAccount(a.workspaceId, a.accountRef, `LinkedIn refused a message: ${providerError.slice(0, 80)}`, a.log);
                    await checkCampaignAnomalies(a.workspaceId, a.campaignId, a.log, { v2: true });
                    return await refuse("send_failed", "pending");
                }
                case "not_sendable_now": {
                    // an account that is not active with a restriction-like status is a LinkedIn restriction signal: the account drops to Suggest
                    const acc = (await queryOne(`SELECT status FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? AND workspace_id = ?) LIMIT 1`, [a.accountRef, a.workspaceId])) as any;
                    if (acc && acc.status !== "active" && isRestrictionSignal(acc.status)) await downgradeAccount(a.workspaceId, a.accountRef, `LinkedIn account status ${String(acc.status).slice(0, 40)}`, a.log);
                    return await refuse("not_sendable_now", "pending");
                }
                case "slot_taken":
                    await recordAnomalySignal(a.workspaceId, a.campaignId, "booking_failed", { draft_id: a.draftId, code: "slot_taken" });
                    return await refuse("slot_taken", "gone");
                case "booking_not_found": case "email_not_confirmed": case "email_changed": case "no_meeting_type": case "no_slot":
                    await recordAnomalySignal(a.workspaceId, a.campaignId, "booking_failed", { draft_id: a.draftId, code: err.code });
                    await checkCampaignAnomalies(a.workspaceId, a.campaignId, a.log, { v2: true });
                    return await refuse("booking_failed", "handoff_or_drop");
                case "not_sendable": case "draft_not_pending":
                    // the gate or the live thread said no (stop, takeover, a newer message, a kill switch): the draft is gone for that reason
                    return await refuse(String((err.extra as any)?.reason ?? err.code), "gone", err.message);
                default:
                    return await refuse(err.code, "pending", `Not sent by itself: ${err.message}`.slice(0, 200));
            }
        }

        // ---- 4 record
        if (a.turnId) await execute(`UPDATE bot_turns SET decision = 'auto_sent' WHERE workspace_id = ? AND id = ?`, [a.workspaceId, a.turnId]).catch(() => undefined);
        await recordAutonomyEvent({ workspaceId: a.workspaceId, campaignId: a.campaignId, leadId: a.leadId, draftId: a.draftId, kind: "auto_sent", detail: { level: "autopilot", row: a.decision.row, soft_flags: a.decision.softFlags } });
        await recordAutonomyEvent({ workspaceId: a.workspaceId, campaignId: a.campaignId, leadId: a.leadId, draftId: a.draftId, kind: "autopilot_sent", detail: { row: a.decision.row, kind: a.kind, soft_flags: a.decision.softFlags, message: a.decision.message } });
        await sampleAutoSent({ workspaceId: a.workspaceId, campaignId: a.campaignId, leadId: a.leadId, draftId: a.draftId, turnId: a.turnId, softFlags: a.decision.softFlags, rand: a.rand, level: "autopilot" });
        await checkCampaignAnomalies(a.workspaceId, a.campaignId, a.log, { v2: true });
        return { sent: true };
    } catch (err: any) {
        a.log?.warn?.({ err: err?.message, draftId: a.draftId }, "[BOT_AUTOPILOT] auto-send error");
        return { sent: false, reason: "error", note: "Not sent by itself: something went wrong. A person can approve it.", outcome: "pending" };
    }
}
