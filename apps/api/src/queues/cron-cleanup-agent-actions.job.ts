/**
 * Retention for agent_actions (migration 59), on the same window as the chats (AGENT_CHAT_RETENTION_DAYS, default 30).
 *
 * A request that was never answered (pending, declined, expired, failed) is deleted after the window: it only
 * exists to drive a card in a chat that is itself deleted by then. A finished action (done, undone) stays as the
 * audit trail of what the agent changed (summary, object link, who it acted for) but its stored request (args_json:
 * draft text, memory text) is cleared. agent_memories is NOT touched: memories persist until archived and erased on purpose.
 */
import { execute } from "@plutomis/db";
import { agentChatRetentionDays } from "./cron-cleanup-agent-chats.job.js";

export const CRON_CLEANUP_AGENT_ACTIONS_JOB = "cron:cleanup-agent-actions";

export async function runCronCleanupAgentActionsJob(_db: unknown, log: any, { now = new Date(), days = agentChatRetentionDays(), run = { execute } }: { now?: Date; days?: number; run?: { execute: (sql: string, params: any[]) => Promise<any> } } = {}) {
    const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const dropped = await run.execute(`DELETE FROM agent_actions WHERE created_at < ? AND status IN ('pending','declined','expired','failed') AND kind <> 'memory_admin'`, [cutoff]);
    const cleared = await run.execute(`UPDATE agent_actions SET args_json = NULL WHERE created_at < ? AND status IN ('done','undone') AND args_json IS NOT NULL`, [cutoff]);
    // Pluto plans (migration 69) follow the same window: a plan that was never run, or has finished, is kept only as long as the chats that showed it
    let plansDeleted = 0;
    try {
        const p = await run.execute(`DELETE FROM copilot_plans WHERE created_at < ? AND status IN ('draft','done','failed','cancelled')`, [cutoff]);
        plansDeleted = p.affectedRows ?? 0;
    } catch (err: any) {
        if (err?.code !== "ER_NO_SUCH_TABLE") throw err;
    }
    const result = { success: true, deleted: dropped.affectedRows ?? 0, cleared: cleared.affectedRows ?? 0, plans_deleted: plansDeleted, retention_days: days };
    log.info(result, "[CLEANUP_AGENT_ACTIONS] Completed (memories are kept)");
    return result;
}
