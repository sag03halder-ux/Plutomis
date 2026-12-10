/**
 * What approving a scheduling draft does on the server (stage B3/K6). A person approves a message; the action behind it (book, move or cancel
 * a meeting) is carried out by the server from the stored payload, never from anything the model or the lead typed:
 *
 *   book        createBooking through the booking core, source `bot`, idempotency key from lead and turn (a retried approval books once)
 *   reschedule  rescheduleBooking on the lead's own booking
 *   cancel      cancelBooking on the lead's own booking
 *
 * It runs BEFORE the message is sent, so the lead is never told about a meeting that does not exist. If the slot was taken between the offer
 * and the approval, nothing is sent: the draft expires and a fresh draft with new times is queued (`conflict`). If the send then fails, the
 * draft goes back to pending and the next approval finds the booking already there (idempotent).
 *
 * The invite rule is enforced here once more, in depth: a booking with an invite needs the CONFIRMED address in the stored state.
 */
import { execute } from "@plutomis/db";
import { effectiveValues } from "../../../lib/bot-config.js";
import type { SchedState } from "../../../lib/bot-scheduling.js";
import { recordActivity } from "../../activity.service.js";
import { loadEffective } from "../config.service.js";
import { createHandoff } from "../handoffs.service.js";
import { applyStateEventSafe } from "../state-machine.service.js";
import { insertDraft, notifyDraftWaiting, type DraftKind } from "../drafts.service.js";
import { loadLivePort } from "./port.service.js";
import { loadSchedulingState, patchSchedulingState } from "./state.service.js";
import { bookingKey, bookSlot, cancelOwnBooking, rescheduleSlot, SchedulingToolError } from "./tools.js";
import { runSchedulingTurn } from "./turn.js";
import type { SchedulingDraftPayload, ToolCallLog } from "./types.js";

export const isNonReplyKind = (kind: DraftKind | string | null | undefined) => kind === "reminder" || kind === "rebook" || kind === "followup";

export type ExecuteResult =
    | { outcome: "ok"; afterSend: () => Promise<void>; toolCalls: ToolCallLog[] }
    | { outcome: "conflict"; newDraftId: string | null }
    | { outcome: "blocked"; code: string; message: string };

/** Marks the claimed draft as expired because its slot was taken. */
export async function expireAfterConflict(workspaceId: string, draftId: string): Promise<void> {
    await execute(`UPDATE bot_drafts SET status = 'expired', expire_reason = 'slot_taken', updated_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'sending'`, [workspaceId, draftId]);
}

/** The state changes that belong to "the message went out": the ask, the confirm question, the offer. */
export async function applySchedulingMilestones(workspaceId: string, leadId: string, payload: Pick<SchedulingDraftPayload, "on_send">): Promise<void> {
    if (!payload.on_send || Object.keys(payload.on_send).length === 0) return;
    await patchSchedulingState(workspaceId, leadId, null, payload.on_send);
}

async function log(workspaceId: string, row: any, calls: ToolCallLog[]) {
    if (calls.length === 0 || !row.turn_id) return;
    await execute(`UPDATE bot_turns SET tools_json = ? WHERE workspace_id = ? AND id = ? AND tools_json IS NULL`, [JSON.stringify(calls), workspaceId, row.turn_id]).catch(() => undefined);
}

export async function executeSchedulingAction(a: {
    workspaceId: string; userId: string; row: any; payload: SchedulingDraftPayload; lead: any; campaign: any; chatId: string; log?: any;
}): Promise<ExecuteResult> {
    const { workspaceId, row, payload, lead } = a;
    const state = await loadSchedulingState(workspaceId, row.lead_id);
    const turnKey = row.turn_id ?? row.id;
    const record = async (action: string, refId: string, extra: Record<string, unknown> = {}) => {
        try {
            await recordActivity(null, {
                workspace_id: workspaceId, actor_type: "user", actor_id: a.userId, entity: { type: "lead", id: row.lead_id }, action: "updated",
                payload: { change: `bot_scheduling_${action}`, draft_id: row.id, ...extra }, source: "bot_scheduling", source_ref: `${row.id}:${action}:${refId}`.slice(0, 191),
            });
        } catch {
            /* the booking and the draft carry their own audit trail */
        }
    };

    if (payload.action === "cancel") {
        const bookingId = payload.booking_id ?? state.booking_id;
        if (!bookingId) return { outcome: "blocked", code: "booking_not_found", message: "There is no meeting to cancel." };
        try {
            const res = await cancelOwnBooking({ workspaceId, leadId: row.lead_id, bookingId });
            await log(workspaceId, row, [res.log]);
            return {
                outcome: "ok", toolCalls: [res.log],
                afterSend: async () => {
                    await patchSchedulingState(workspaceId, row.lead_id, row.campaign_id, { phase: "none", booking_id: null, chosen: null, offered: [], offered_shown: false, intent: "book" });
                    await record("cancel", bookingId);
                },
            };
        } catch (err) {
            if (err instanceof SchedulingToolError) return { outcome: "blocked", code: err.code, message: err.code === "booking_not_found" ? "That meeting no longer belongs to this lead." : err.message };
            throw err;
        }
    }

    // book or reschedule
    const slot = payload.chosen;
    if (!slot) return { outcome: "blocked", code: "no_slot", message: "This draft has no chosen time." };
    if (payload.invite && !state.email) {
        return { outcome: "blocked", code: "email_not_confirmed", message: "The lead has not confirmed an email address yet, so no invite can be sent." };
    }
    if (payload.invite && payload.email.address && state.email !== payload.email.address) {
        return { outcome: "blocked", code: "email_changed", message: "The confirmed address changed since this draft was written. Reject it and let the bot draft again." };
    }
    const meetingTypeId = payload.meeting_type_id ?? state.meeting_type_id;
    if (!meetingTypeId) return { outcome: "blocked", code: "no_meeting_type", message: "No meeting type is set for this draft." };

    try {
        if (payload.action === "reschedule") {
            const bookingId = payload.booking_id ?? state.booking_id;
            if (!bookingId) return { outcome: "blocked", code: "booking_not_found", message: "There is no meeting to move." };
            const res = await rescheduleSlot({ workspaceId, leadId: row.lead_id, bookingId, slot });
            await log(workspaceId, row, [res.log]);
            return {
                outcome: "ok", toolCalls: [res.log],
                afterSend: async () => {
                    await patchSchedulingState(workspaceId, row.lead_id, row.campaign_id, { phase: "booked", booking_id: res.booking.id, chosen: slot, intent: "book", offered_shown: false });
                    await applyStateEventSafe({ workspaceId, leadId: row.lead_id, campaignId: row.campaign_id, event: "booking_confirmed", reason: "rescheduled", actor: { type: "user", id: a.userId } });
                    await record("reschedule", res.booking.id, { starts_at: res.booking.starts_at });
                },
            };
        }
        const res = await bookSlot({
            workspaceId, leadId: row.lead_id, personId: lead?.person_id ?? null, meetingTypeId, slot, attendeeName: lead?.name || [lead?.first_name, lead?.last_name].filter(Boolean).join(" ") || "Guest",
            confirmedEmail: payload.invite ? state.email : null, allowWithoutEmail: !payload.invite, timezone: payload.timezone, key: bookingKey(workspaceId, row.lead_id, turnKey),
        });
        await log(workspaceId, row, [res.log]);
        return {
            outcome: "ok", toolCalls: [res.log],
            afterSend: async () => {
                await patchSchedulingState(workspaceId, row.lead_id, row.campaign_id, { phase: "booked", booking_id: res.booking.id, chosen: slot, meeting_type_id: meetingTypeId, intent: "book", offered_shown: false });
                await applyStateEventSafe({ workspaceId, leadId: row.lead_id, campaignId: row.campaign_id, event: "booking_confirmed", reason: "bot_booking", actor: { type: "user", id: a.userId } });
                await record("book", res.booking.id, { starts_at: res.booking.starts_at, invite: payload.invite });
            },
        };
    } catch (err) {
        if (err instanceof SchedulingToolError && err.code === "slot_taken") {
            const newDraftId = await reofferAfterConflict(a, state).catch((e: any) => {
                a.log?.warn?.({ err: e?.message }, "[BOT_SCHEDULING] could not queue fresh times after a conflict");
                return null;
            });
            return { outcome: "conflict", newDraftId };
        }
        if (err instanceof SchedulingToolError) return { outcome: "blocked", code: err.code, message: err.code === "email_not_confirmed" ? "The lead has not confirmed an email address yet, so nothing was booked." : `The booking could not be completed (${err.message}).` };
        throw err;
    }
}

/** The slot was taken between the offer and the approval: queue a fresh draft with new times (or hand off when there are none). */
async function reofferAfterConflict(a: { workspaceId: string; row: any; payload: SchedulingDraftPayload; lead: any; campaign: any; chatId: string; log?: any }, state: SchedState): Promise<string | null> {
    const { workspaceId, row, payload } = a;
    const loaded = await loadEffective(workspaceId, a.campaign.id, "published");
    const values = effectiveValues(loaded.fields);
    const port = await loadLivePort({ workspaceId, lead: { id: row.lead_id, location: a.lead?.location ?? null }, values });
    const taken = payload.chosen?.starts_at ? [payload.chosen.starts_at] : [];
    const result = await runSchedulingTurn({
        port: { ...port, state: { ...port.state, ...state } }, text: "", now: Date.now(), language: payload.language, meetingIntent: true,
        forced: { variant: "taken", constraint: state.constraint, excludeStarts: [...taken, ...state.offered.map((s) => s.starts_at)], intent: payload.action === "reschedule" ? "reschedule" : "book" },
        audit: { bannedTopics: values.banned_topics, disclosure: null, requireDisclosure: false, leadTexts: [], leadUsedEmoji: true },
    });
    if (result.kind !== "draft" || !result.outcome.payload) {
        await createHandoff({ workspaceId, leadId: row.lead_id, campaignId: row.campaign_id, turnId: row.turn_id, reason: "scheduling_no_slots", summary: "The chosen time was taken and no other open time was found.", notifyUserId: a.campaign.user_id, log: a.log });
        return null;
    }
    const d = result.draft;
    const inserted = await insertDraft({
        workspaceId, leadId: row.lead_id, campaignId: row.campaign_id, turnId: row.turn_id, chatId: a.chatId, accountRef: row.account_ref, intent: "meeting", draftText: d.text, rawText: d.raw,
        disclosureAdded: false, clean: d.audit.clean, context: [], sources: [], audit: d.audit, auditContext: d.auditContext, triggerMessageId: null,
        configVersion: loaded.campaign?.published_version ?? null, configHash: row.config_hash ?? null, kind: "scheduling", scheduling: result.outcome.payload,
    });
    await patchSchedulingState(workspaceId, row.lead_id, row.campaign_id, result.outcome.facts);
    await notifyDraftWaiting({ workspaceId, leadId: row.lead_id, leadName: a.lead?.name ?? null, draftId: inserted.id, campaignUserId: a.campaign.user_id, log: a.log });
    return inserted.id;
}
