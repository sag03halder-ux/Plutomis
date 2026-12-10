/**
 * The conversation state of a lead, stored on bot_conversation_state (the B0 row, extended by migration 49) and logged in
 * bot_conversation_events. The pure transition table lives in lib/bot-states.ts; this file applies an event to the stored row.
 *
 * The write is a compare-and-set on the stored state (null safe), retried a few times, so two events arriving together (a human message and
 * a stop request, say) both land in a legal order and each leaves an event row. An event with no transition from the current state changes
 * nothing and is not logged.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { isBotState, nextState, priorFor, type BotState, type BotStateEvent } from "../../lib/bot-states.js";

export type Actor = { type: "system" | "bot" | "user"; id?: string | null };

export type StateRow = {
    state: BotState | null;
    prior_state: BotState | null;
    substate: string | null;
    language: string | null;
    turn_count: number;
    last_inbound_at: Date | string | null;
    closed_reason: string | null;
    config_hash: string | null;
    campaign_id: string | null;
};

export async function readStateRow(workspaceId: string, leadId: string): Promise<StateRow> {
    const row = (await queryOne(
        `SELECT state, prior_state, substate, language, turn_count, last_inbound_at, closed_reason, config_hash, campaign_id
           FROM bot_conversation_state WHERE workspace_id = ? AND lead_id = ? LIMIT 1`,
        [workspaceId, leadId],
    )) as any;
    return {
        state: isBotState(row?.state) ? row.state : null,
        prior_state: isBotState(row?.prior_state) ? row.prior_state : null,
        substate: row?.substate ?? null,
        language: row?.language ?? null,
        turn_count: Number(row?.turn_count ?? 0),
        last_inbound_at: row?.last_inbound_at ?? null,
        closed_reason: row?.closed_reason ?? null,
        config_hash: row?.config_hash ?? null,
        campaign_id: row?.campaign_id ?? null,
    };
}

export type StateChange = { from: BotState | null; to: BotState | null; changed: boolean };

export async function applyStateEvent(input: {
    workspaceId: string;
    leadId: string;
    event: BotStateEvent;
    campaignId?: string | null;
    chatId?: string | null;
    reason?: string | null;
    actor?: Actor;
    turnId?: string | null;
}): Promise<StateChange> {
    const { workspaceId, leadId } = input;
    await execute(`INSERT IGNORE INTO bot_conversation_state (workspace_id, lead_id, chat_id, campaign_id) VALUES (?, ?, ?, ?)`, [workspaceId, leadId, input.chatId ?? null, input.campaignId ?? null]);
    for (let attempt = 0; attempt < 4; attempt++) {
        const row = await readStateRow(workspaceId, leadId);
        const to = nextState(row.state, input.event, row.prior_state);
        if (!to) return { from: row.state, to: row.state, changed: false };
        const prior = priorFor(row.state, to, row.prior_state);
        const closed = to === "closed_lost" || to === "do_not_contact" ? input.reason ?? input.event : null;
        const res = await execute(
            `UPDATE bot_conversation_state
                SET state = ?, prior_state = ?, state_changed_at = NOW(3), closed_reason = ?, substate = NULL, campaign_id = COALESCE(?, campaign_id)
              WHERE workspace_id = ? AND lead_id = ? AND state <=> ?`,
            [to, prior, closed, input.campaignId ?? null, workspaceId, leadId, row.state],
        );
        if ((res?.affectedRows ?? 0) !== 1) continue; // someone else moved the state: read again
        await execute(
            `INSERT INTO bot_conversation_events (id, workspace_id, lead_id, campaign_id, from_state, to_state, event, reason, actor_type, actor_id, turn_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [randomUUID(), workspaceId, leadId, input.campaignId ?? row.campaign_id ?? null, row.state, to, input.event, input.reason?.slice(0, 64) ?? null, input.actor?.type ?? "system", input.actor?.id ?? null, input.turnId ?? null],
        );
        return { from: row.state, to, changed: true };
    }
    const row = await readStateRow(workspaceId, leadId);
    return { from: row.state, to: row.state, changed: false };
}

/** Same as applyStateEvent but never throws: the B0 safety paths (freeze, stop) must not fail because the state log did. */
export async function applyStateEventSafe(input: Parameters<typeof applyStateEvent>[0], log?: any): Promise<StateChange | null> {
    try {
        return await applyStateEvent(input);
    } catch (err: any) {
        log?.warn?.({ err: err?.message, event: input.event }, "[BOT] state event not recorded");
        return null;
    }
}

/**
 * An admin lifted the suppression: the conversation starts over from `answering` and the event is logged. Only the suppression service calls
 * this; the `release` event cannot leave do_not_contact, so "release to bot" (any member) can never undo a stop request.
 */
export async function clearDoNotContact(workspaceId: string, leadId: string, userId: string): Promise<boolean> {
    const res = await execute(
        `UPDATE bot_conversation_state SET state = 'answering', prior_state = NULL, closed_reason = NULL, state_changed_at = NOW(3), substate = NULL
          WHERE workspace_id = ? AND lead_id = ? AND state = 'do_not_contact'`,
        [workspaceId, leadId],
    );
    if ((res?.affectedRows ?? 0) !== 1) return false;
    await execute(
        `INSERT INTO bot_conversation_events (id, workspace_id, lead_id, from_state, to_state, event, reason, actor_type, actor_id) VALUES (?, ?, ?, 'do_not_contact', 'answering', 'release', 'suppression_lifted', 'user', ?)`,
        [randomUUID(), workspaceId, leadId, userId],
    );
    return true;
}

export async function setSubstate(workspaceId: string, leadId: string, substate: "awaiting_lead" | "awaiting_approval" | null): Promise<void> {
    await execute(`UPDATE bot_conversation_state SET substate = ? WHERE workspace_id = ? AND lead_id = ?`, [substate, workspaceId, leadId]);
}

/** Notes the inbound: time, language and (for a first reply) the conversation row. Counts one turn of the conversation. */
export async function touchInbound(input: { workspaceId: string; leadId: string; campaignId?: string | null; chatId?: string | null; language?: string | null; configHash?: string | null; countTurn?: boolean }): Promise<void> {
    await execute(
        `INSERT INTO bot_conversation_state (workspace_id, lead_id, chat_id, campaign_id, last_inbound_at, language, config_hash, turn_count)
         VALUES (?, ?, ?, ?, NOW(3), ?, ?, ?)
         ON DUPLICATE KEY UPDATE last_inbound_at = NOW(3), language = COALESCE(VALUES(language), language), campaign_id = COALESCE(VALUES(campaign_id), campaign_id),
           config_hash = COALESCE(VALUES(config_hash), config_hash), chat_id = COALESCE(VALUES(chat_id), chat_id), turn_count = turn_count + ${input.countTurn ? 1 : 0}`,
        [input.workspaceId, input.leadId, input.chatId ?? null, input.campaignId ?? null, input.language ?? null, input.configHash ?? null, input.countTurn ? 1 : 0],
    );
}

export type EventView = { id: string; from_state: BotState | null; to_state: BotState; event: string; reason: string | null; actor_type: string; actor_id: string | null; created_at: string };

export async function listStateEvents(workspaceId: string, leadId: string, limit = 50): Promise<EventView[]> {
    const rows = (await query(
        `SELECT id, from_state, to_state, event, reason, actor_type, actor_id, created_at FROM bot_conversation_events
          WHERE workspace_id = ? AND lead_id = ? ORDER BY created_at DESC, id DESC LIMIT ${Math.min(Math.max(Math.trunc(limit), 1), 200)}`,
        [workspaceId, leadId],
    )) as any[];
    return rows.map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() }));
}

/** How many objections the lead raised since the conversation last left the objection state (for the two round rule). */
export async function countObjectionRounds(workspaceId: string, leadId: string): Promise<number> {
    const rows = (await query(
        `SELECT event FROM bot_conversation_events WHERE workspace_id = ? AND lead_id = ? AND created_at > DATE_SUB(NOW(3), INTERVAL 14 DAY) ORDER BY created_at DESC, id DESC LIMIT 20`,
        [workspaceId, leadId],
    )) as any[];
    let n = 0;
    for (const r of rows) {
        if (r.event === "lead_objection") n++;
        else if (["lead_question", "lead_interest", "lead_wants_meeting", "release"].includes(r.event)) break;
    }
    return n;
}
