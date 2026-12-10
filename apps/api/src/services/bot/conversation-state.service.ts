/**
 * bot_conversation_state (migration 44): per lead, the human-takeover freeze, the conversation window and the "needs a human" mark.
 * All times are written with the database clock (NOW(3)) so freezes and windows never depend on the app server's timezone.
 */
import { execute, queryOne } from "@plutomis/db";
import { resolveLimit } from "@plutomis/shared-constants";
import { CONVERSATION_WINDOW_DAYS, HUMAN_FREEZE_DAYS } from "./bot-constants.js";
import { applyStateEventSafe } from "./state-machine.service.js";

export type ConversationState = {
    workspace_id: string;
    lead_id: string;
    chat_id: string | null;
    frozen: boolean;
    bot_frozen_until: Date | string | null;
    freeze_reason: string | null;
    last_human_message_at: Date | string | null;
    window_turns: number;
    window_expired: boolean;
    last_bot_message_at: Date | string | null;
    needs_attention_at: Date | string | null;
    attention_reason: string | null;
};

const SELECT = `SELECT s.*, (s.bot_frozen_until IS NOT NULL AND s.bot_frozen_until > NOW(3)) AS frozen,
    (s.window_started_at IS NULL OR s.last_bot_message_at IS NULL OR s.last_bot_message_at < DATE_SUB(NOW(3), INTERVAL ${CONVERSATION_WINDOW_DAYS} DAY)) AS window_expired
  FROM bot_conversation_state s WHERE s.workspace_id = ? AND s.lead_id = ? LIMIT 1`;

export async function getConversationState(workspaceId: string, leadId: string): Promise<ConversationState | null> {
    const row = (await queryOne(SELECT, [workspaceId, leadId])) as any;
    if (!row) return null;
    return { ...row, frozen: !!Number(row.frozen), window_expired: !!Number(row.window_expired), window_turns: Number(row.window_turns ?? 0) };
}

async function ensureRow(workspaceId: string, leadId: string, chatId?: string | null) {
    await execute(`INSERT IGNORE INTO bot_conversation_state (workspace_id, lead_id, chat_id) VALUES (?, ?, ?)`, [workspaceId, leadId, chatId ?? null]);
}

/** The account owner wrote in the chat (and it was not automation): freeze the bot for 7 days from now. Never shortens a longer freeze. */
export async function freezeForHuman(workspaceId: string, leadId: string, chatId?: string | null): Promise<void> {
    await ensureRow(workspaceId, leadId, chatId);
    await execute(
        `UPDATE bot_conversation_state SET
       bot_frozen_until = GREATEST(COALESCE(bot_frozen_until, NOW(3)), DATE_ADD(NOW(3), INTERVAL ${HUMAN_FREEZE_DAYS} DAY)),
       freeze_reason = 'human_reply', frozen_by_user_id = NULL, last_human_message_at = NOW(3), chat_id = COALESCE(?, chat_id)
     WHERE workspace_id = ? AND lead_id = ?`,
        [chatId ?? null, workspaceId, leadId],
    );
    await applyStateEventSafe({ workspaceId, leadId, event: "human_message", reason: "human_reply", actor: { type: "system" }, chatId });
}

/** A person pressed "take over": freeze with no end date worth reaching (7 days, renewable) and remember who. */
export async function freezeManually(workspaceId: string, leadId: string, userId: string, days: number = HUMAN_FREEZE_DAYS): Promise<void> {
    await ensureRow(workspaceId, leadId);
    const d = Math.min(Math.max(Math.trunc(days), 1), 90);
    await execute(
        `UPDATE bot_conversation_state SET bot_frozen_until = DATE_ADD(NOW(3), INTERVAL ${d} DAY), freeze_reason = 'manual', frozen_by_user_id = ?
     WHERE workspace_id = ? AND lead_id = ?`,
        [userId, workspaceId, leadId],
    );
    await applyStateEventSafe({ workspaceId, leadId, event: "human_message", reason: "manual_takeover", actor: { type: "user", id: userId } });
}

/** "Release to bot": the freeze ends now and the attention mark is cleared. Returns false when there was nothing to release. */
export async function releaseFreeze(workspaceId: string, leadId: string): Promise<boolean> {
    const res = await execute(
        `UPDATE bot_conversation_state SET bot_frozen_until = NULL, freeze_reason = NULL, frozen_by_user_id = NULL, needs_attention_at = NULL, attention_reason = NULL
     WHERE workspace_id = ? AND lead_id = ? AND (bot_frozen_until IS NOT NULL OR needs_attention_at IS NOT NULL)`,
        [workspaceId, leadId],
    );
    const released = (res?.affectedRows ?? 0) > 0;
    if (released) await applyStateEventSafe({ workspaceId, leadId, event: "release", reason: "release_to_bot", actor: { type: "user" } });
    return released;
}

/**
 * Marks the lead for a human. Returns true only the first time within a window of attention (so the owner is notified once, not on every
 * retry): the mark is only set when it is empty or carries a different reason.
 */
export async function markNeedsAttention(workspaceId: string, leadId: string, reason: string): Promise<boolean> {
    await ensureRow(workspaceId, leadId);
    const res = await execute(
        `UPDATE bot_conversation_state SET needs_attention_at = NOW(3), attention_reason = ?
     WHERE workspace_id = ? AND lead_id = ? AND (needs_attention_at IS NULL OR attention_reason <> ?)`,
        [reason, workspaceId, leadId, reason],
    );
    return (res?.affectedRows ?? 0) > 0;
}

/** Turn count of the current window. A window older than N days of bot silence counts as 0. A legacy lead-level counter seeds a new row. */
export function turnsInWindow(state: ConversationState | null, legacyConversationState?: string | null): number {
    if (state) return state.window_expired ? 0 : state.window_turns;
    if (!legacyConversationState) return 0;
    try {
        const parsed = JSON.parse(legacyConversationState);
        const at = Date.parse(parsed?.last_ai_response_at ?? "");
        const fresh = Number.isFinite(at) && Date.now() - at < CONVERSATION_WINDOW_DAYS * 86_400_000;
        return fresh ? Number(parsed?.ai_exchange_count ?? 0) || 0 : 0;
    } catch {
        return 0;
    }
}

/**
 * Counts one bot reply in the window. An expired window restarts at 1. `seedFromLegacy` carries the old lifetime counter into a lead's
 * first state row. The atomic UPDATE keeps parallel replies from losing a count.
 */
export async function recordBotTurn(workspaceId: string, leadId: string, chatId?: string | null, seedTurns = 0): Promise<void> {
    await execute(
        `INSERT INTO bot_conversation_state (workspace_id, lead_id, chat_id, window_started_at, window_turns, last_bot_message_at)
     VALUES (?, ?, ?, NOW(3), ?, NOW(3))
     ON DUPLICATE KEY UPDATE
       window_turns = IF(window_started_at IS NULL OR last_bot_message_at IS NULL OR last_bot_message_at < DATE_SUB(NOW(3), INTERVAL ${CONVERSATION_WINDOW_DAYS} DAY), VALUES(window_turns), window_turns + 1),
       window_started_at = IF(window_started_at IS NULL OR last_bot_message_at IS NULL OR last_bot_message_at < DATE_SUB(NOW(3), INTERVAL ${CONVERSATION_WINDOW_DAYS} DAY), NOW(3), window_started_at),
       last_bot_message_at = NOW(3), chat_id = COALESCE(VALUES(chat_id), chat_id)`,
        [workspaceId, leadId, chatId ?? null, seedTurns + 1],
    );
}

/** Turn cap of a campaign inside the registry range: the campaign's "Maximum Exchanges", or the registry default when unset. */
export function maxTurnsFor(campaign: { ai_conversation_max_exchanges?: unknown } | null | undefined, override?: unknown): number {
    const stored = override ?? campaign?.ai_conversation_max_exchanges;
    const n = Number(stored);
    return resolveLimit("bot.turns_per_conversation", Number.isFinite(n) && n > 0 ? n : null).value;
}
