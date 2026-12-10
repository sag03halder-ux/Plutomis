/**
 * Handoffs (migration 49, bot_handoffs): "a person must act on this conversation". Created by the pipeline whenever a locked handoff trigger,
 * a missing source, a failed audit or an injection attempt means the bot must not answer. The bot goes silent on the thread (state
 * handed_off) until a person resolves the handoff, and only a person can release it back to the bot.
 *
 * Every query carries the workspace id; a foreign or missing id is the same 404.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { recordActivity } from "../activity.service.js";
import { BotError, notFound } from "./errors.js";
import { applyStateEventSafe } from "./state-machine.service.js";
import { notifyOwners } from "./bot-notify.js";

/** reason code -> how the queue words it */
export const HANDOFF_REASONS: Record<string, string> = {
    no_source: "The bot found nothing in your knowledge to answer this",
    pricing: "Asked about price, which this bot hands to a person",
    pricing_exception: "Asked about a discount, custom quote or payment terms",
    contract_legal: "Raised a contract, legal, security or compliance topic",
    talk_to_person: "Asked to talk to a person",
    vip: "Is an existing customer or a contact marked for personal handling",
    angry_or_complaint: "Sounded angry or complained",
    injection: "The message tried to give the bot instructions",
    media_attachment: "Sent a voice note, image or file the bot does not read",
    banned_topic: "Brought up a topic the bot may not discuss",
    language_unsupported: "Wrote in a language this bot is not set up for",
    low_confidence: "The bot was not sure what the lead meant",
    audit_failed: "The drafted reply failed the safety checks",
    draft_failed: "The bot could not write a reply",
    objection_unresolved: "Still has an objection after two answers",
    max_turns: "The bot reached its limit of replies in this conversation",
    wrote_after_close: "Wrote again after the bot closed the conversation as not interested",
    scheduling_no_link: "Wants to meet and no booking link or calendar is set up",
    scheduling_email_declined: "Does not want to share an email address for the invite",
    scheduling_email_unclear: "The bot could not get a clear email address for the invite",
    scheduling_other_recipients: "Asked to add other people or gave several addresses for the invite",
    scheduling_slots_exhausted: "None of the offered times worked after several rounds",
    scheduling_no_slots: "Wants to meet and no open time was found",
    scheduling_calendar_unavailable: "Wants to meet and the calendar could not be read",
    calendar_degraded: "Wants to meet and the calendar is not available right now",
    booking_failed: "The booking could not be completed",
    poor_fit: "Wants to meet but does not match the audience segments in your business profile",
    asked_if_ai: "Asked if they are talking to an AI or a real person",
    stop_request_unconfirmed: "May have asked to stop",
    turn_budget: "The reply needed more model work than one turn may use",
    budget_exhausted: "Today's model budget for bot replies is used up",
    // Autopilot (B4): it never sends below the threshold and never leaves a silent draft, it hands the conversation to a person
    autopilot_not_low_risk: "Autopilot would not send this reply by itself",
    autopilot_low_confidence: "Autopilot was not confident enough to send this reply by itself",
    objection_round_limit: "Raised an objection again after the bot answered one round",
    objection_not_auto: "Raised an objection Autopilot does not answer by itself",
    not_in_matrix: "Sent a message Autopilot does not answer by itself",
    cap_reached: "A daily or hourly limit of the bot was reached",
    cap_bookings: "The bot reached its limit of meetings it may book today",
};

export function reasonLabel(reason: string): string {
    return HANDOFF_REASONS[reason] ?? "A person needs to look at this conversation";
}

export type HandoffInput = {
    workspaceId: string;
    leadId: string;
    campaignId: string | null;
    turnId?: string | null;
    draftId?: string | null;
    reason: string;
    priority?: "normal" | "high";
    summary: string;
    suggestedReply?: string | null;
    notifyUserId?: string | null;
    log?: any;
};

/**
 * Opens a handoff and moves the conversation to handed_off. Idempotent per lead and reason while one is open (a retry of the same turn does
 * not open a second). Returns the id and whether it was newly created. Notifies the owners once, on creation.
 */
export async function createHandoff(input: HandoffInput): Promise<{ id: string; created: boolean }> {
    const existing = (await queryOne(`SELECT id FROM bot_handoffs WHERE workspace_id = ? AND lead_id = ? AND reason = ? AND status = 'open' LIMIT 1`, [input.workspaceId, input.leadId, input.reason])) as any;
    if (existing) return { id: existing.id, created: false };
    const id = randomUUID();
    await execute(
        `INSERT INTO bot_handoffs (id, workspace_id, lead_id, campaign_id, turn_id, draft_id, reason, priority, summary, suggested_reply)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, input.workspaceId, input.leadId, input.campaignId, input.turnId ?? null, input.draftId ?? null, input.reason.slice(0, 48), input.priority ?? "normal", input.summary.slice(0, 4000), input.suggestedReply?.slice(0, 4000) ?? null],
    );
    await applyStateEventSafe({ workspaceId: input.workspaceId, leadId: input.leadId, campaignId: input.campaignId, event: "handoff", reason: input.reason, actor: { type: "bot" }, turnId: input.turnId }, input.log);
    await execute(
        `UPDATE bot_conversation_state SET needs_attention_at = NOW(3), attention_reason = ? WHERE workspace_id = ? AND lead_id = ?`,
        [input.reason.slice(0, 64), input.workspaceId, input.leadId],
    );
    const lead = (await queryOne(`SELECT name FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1`, [input.leadId, input.workspaceId])) as any;
    await notifyOwners(
        input.workspaceId,
        {
            type: "bot_handoff",
            title: `${lead?.name || "A lead"} needs a person`,
            body: `${reasonLabel(input.reason)}. Open the review queue to take it from here.`,
            entityType: "lead", entityId: input.leadId, actionUrl: "/bot/review?tab=handoffs", alsoUserIds: [input.notifyUserId],
        },
        input.log,
    );
    return { id, created: true };
}

export type HandoffView = {
    id: string;
    lead: { id: string; name: string | null; headline: string | null; company: string | null; profile_url: string | null };
    campaign: { id: string; name: string } | null;
    reason: string;
    reason_label: string;
    priority: "normal" | "high";
    summary: string;
    suggested_reply: string | null;
    status: "open" | "resolved";
    resolved_by: string | null;
    resolved_at: string | null;
    resolution: string | null;
    released_to_bot: boolean;
    created_at: string;
};

const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);

const SELECT = `SELECT h.*, l.name AS lead_name, l.headline AS lead_headline, l.current_company AS lead_company, l.profile_url AS lead_profile_url, c.name AS campaign_name
  FROM bot_handoffs h
  LEFT JOIN leads l ON l.id = h.lead_id AND l.workspace_id = h.workspace_id
  LEFT JOIN campaigns c ON c.id = h.campaign_id AND c.workspace_id = h.workspace_id`;

function toView(r: any): HandoffView {
    return {
        id: r.id,
        lead: { id: r.lead_id, name: r.lead_name ?? null, headline: r.lead_headline ?? null, company: r.lead_company ?? null, profile_url: r.lead_profile_url ?? null },
        campaign: r.campaign_id ? { id: r.campaign_id, name: r.campaign_name ?? "Campaign" } : null,
        reason: r.reason,
        reason_label: reasonLabel(r.reason),
        priority: r.priority,
        summary: r.summary,
        suggested_reply: r.suggested_reply ?? null,
        status: r.status,
        resolved_by: r.resolved_by ?? null,
        resolved_at: iso(r.resolved_at),
        resolution: r.resolution ?? null,
        released_to_bot: !!Number(r.released_to_bot ?? 0),
        created_at: iso(r.created_at)!,
    };
}

export async function listHandoffs(workspaceId: string, opts: { status?: "open" | "resolved"; campaignId?: string | null; limit?: number } = {}): Promise<{ items: HandoffView[]; open_count: number }> {
    const where = ["h.workspace_id = ?"];
    const params: any[] = [workspaceId];
    if (opts.status) {
        where.push("h.status = ?");
        params.push(opts.status);
    }
    if (opts.campaignId) {
        where.push("h.campaign_id = ?");
        params.push(opts.campaignId);
    }
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200);
    const rows = (await query(`${SELECT} WHERE ${where.join(" AND ")} ORDER BY h.priority = 'high' DESC, h.created_at DESC LIMIT ${limit}`, params)) as any[];
    const open = (await queryOne(`SELECT COUNT(*) AS n FROM bot_handoffs WHERE workspace_id = ? AND status = 'open'${opts.campaignId ? " AND campaign_id = ?" : ""}`, opts.campaignId ? [workspaceId, opts.campaignId] : [workspaceId])) as any;
    return { items: rows.map(toView), open_count: Number(open?.n ?? 0) };
}

export async function getHandoff(workspaceId: string, id: string): Promise<HandoffView> {
    const row = (await queryOne(`${SELECT} WHERE h.workspace_id = ? AND h.id = ? LIMIT 1`, [workspaceId, id])) as any;
    if (!row) throw notFound("Handoff");
    return toView(row);
}

/** A person dealt with it. `releaseToBot` hands the conversation back (state back to where it was); otherwise the bot stays silent on the thread. */
export async function resolveHandoff(ctx: { workspaceId: string; userId: string; log?: any }, id: string, input: { note?: string | null; releaseToBot?: boolean }): Promise<HandoffView> {
    const row = (await queryOne(`SELECT id, lead_id, campaign_id, status FROM bot_handoffs WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, id])) as any;
    if (!row) throw notFound("Handoff");
    const res = await execute(
        `UPDATE bot_handoffs SET status = 'resolved', resolved_by = ?, resolved_at = NOW(3), resolution = ?, released_to_bot = ?
          WHERE workspace_id = ? AND id = ? AND status = 'open'`,
        [ctx.userId, input.note?.trim().slice(0, 500) || null, input.releaseToBot ? 1 : 0, ctx.workspaceId, id],
    );
    if ((res?.affectedRows ?? 0) !== 1) throw new BotError(409, "already_resolved", "This handoff is already resolved");
    const open = (await queryOne(`SELECT COUNT(*) AS n FROM bot_handoffs WHERE workspace_id = ? AND lead_id = ? AND status = 'open'`, [ctx.workspaceId, row.lead_id])) as any;
    if (Number(open?.n ?? 0) === 0) {
        await execute(`UPDATE bot_conversation_state SET needs_attention_at = NULL, attention_reason = NULL WHERE workspace_id = ? AND lead_id = ?`, [ctx.workspaceId, row.lead_id]);
    }
    if (input.releaseToBot) {
        await applyStateEventSafe({ workspaceId: ctx.workspaceId, leadId: row.lead_id, campaignId: row.campaign_id, event: "release", reason: "handoff_resolved", actor: { type: "user", id: ctx.userId } }, ctx.log);
    }
    try {
        await recordActivity(null, {
            workspace_id: ctx.workspaceId, actor_type: "user", actor_id: ctx.userId, entity: { type: "lead", id: row.lead_id }, action: "updated",
            payload: { change: "bot_handoff_resolved", released_to_bot: !!input.releaseToBot }, source: "bot_handoff", source_ref: `${id}:resolved`,
        });
    } catch {
        /* the resolution itself is stored with who and when */
    }
    return getHandoff(ctx.workspaceId, id);
}
