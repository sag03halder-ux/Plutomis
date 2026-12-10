import { execute } from "@plutomis/db";
export const CRON_CLEANUP_TRENDS_JOB = "cron:cleanup-trends";
/**
 * Cleans up stale trend data:
 * 1. Marks topics past their expires_at as 'expired'
 * 2. Deletes post_generation_history older than 180 days
 */
export async function runCronCleanupTrendsJob(db, log) {
    log.info("[cron:cleanup-trends] starting");
    // 1. Expire stale topics
    const r1 = await execute(`UPDATE trending_topics
     SET status = 'expired'
     WHERE status = 'active'
       AND expires_at IS NOT NULL
       AND expires_at < NOW(3)`);
    // 2. Delete old history (GDPR + storage hygiene)
    const cutoff = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000);
    const r2 = await execute(`DELETE FROM post_generation_history WHERE created_at < ?`, [cutoff]);
    log.info({ expired_topics: r1.affectedRows, deleted_history: r2.affectedRows }, "[cron:cleanup-trends] done");
    return { expired_topics: r1.affectedRows, deleted_history: r2.affectedRows };
}
