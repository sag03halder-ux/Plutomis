/**
 * Delete agent chats after 30 days.
 *
 * A chat is deleted when its last message is older than the retention window
 * (a chat still in use is never cut off mid-conversation). Its messages go with
 * it. `agent_proposals` is NOT touched: those rows are the audit trail of every
 * setup change the agent proposed and the user applied or dismissed, and they
 * hold the settings delta and before/after, not the chat text.
 *
 * AGENT_CHAT_RETENTION_DAYS changes the window (default 30).
 */
import { query, execute } from "@plutomis/db";

export const CRON_CLEANUP_AGENT_CHATS_JOB = "cron:cleanup-agent-chats";
const BATCH = 200;
const MAX_BATCHES = 500;

export function agentChatRetentionDays(env = process.env) {
    const n = Number(env.AGENT_CHAT_RETENTION_DAYS);
    return Number.isInteger(n) && n >= 1 ? n : 30;
}

export async function runCronCleanupAgentChatsJob(_db, log, { now = new Date(), days = agentChatRetentionDays(), run = { query, execute } } = {}) {
    const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    let conversations = 0;
    let messages = 0;
    for (let i = 0; i < MAX_BATCHES; i++) {
        const rows = await run.query(`SELECT id FROM agent_conversations WHERE updated_at < ? ORDER BY updated_at LIMIT ${BATCH}`, [cutoff]);
        if (rows.length === 0)
            break;
        const ids = rows.map((r) => r.id);
        const marks = ids.map(() => "?").join(",");
        // Messages first, so a failure between the two statements leaves a chat with fewer messages, never messages with no chat.
        const m = await run.execute(`DELETE FROM agent_messages WHERE conversation_id IN (${marks})`, ids);
        const c = await run.execute(`DELETE FROM agent_conversations WHERE id IN (${marks})`, ids);
        messages += m.affectedRows ?? 0;
        conversations += c.affectedRows ?? 0;
        if (rows.length < BATCH)
            break;
    }
    // Messages whose chat no longer exists and which are past the window (a delete that died half way).
    let orphans = 0;
    const o = await run.execute(`DELETE FROM agent_messages WHERE created_at < ? AND conversation_id NOT IN (SELECT id FROM agent_conversations)`, [cutoff]);
    orphans = o.affectedRows ?? 0;
    log.info({ conversations, messages, orphans, retention_days: days }, "[CLEANUP_AGENT_CHATS] Completed (proposal logs are kept)");
    return { success: true, conversations, messages, orphans, retention_days: days };
}
