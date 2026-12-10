/**
 * Phase 9.6 — Cleanup stale articles from system_articles.
 *
 * Runs once a day at 3 AM UTC.
 * Deletes articles older than 72 hours that are NOT flagged as trending.
 * Cascade-deletes from article_sources via normalized URL.
 *
 * BullMQ job type: "cron:cleanup-system-articles"
 */
import { execute } from "@plutomis/db";
export const CRON_CLEANUP_SYSTEM_ARTICLES_JOB = "cron:cleanup-system-articles";
export async function cronCleanupSystemArticles(job, log) {
    log.info("[cron:cleanup-system-articles] starting");
    try {
        // Step 1: collect URLs of articles that will be deleted (for cascade cleanup)
        const staleArticles = await execute(`SELECT url FROM system_articles
       WHERE last_seen_at < NOW() - INTERVAL 72 HOUR
         AND is_trending = 0`, []);
        if (staleArticles.affectedRows === 0) {
            log.info({ deleted: 0 }, "[cron:cleanup-system-articles] no stale articles to delete");
            return;
        }
        // Step 2: delete from article_sources (cascade by URL)
        await execute(`DELETE FROM article_sources
       WHERE article_url IN (
         SELECT url FROM (
           SELECT url FROM system_articles
           WHERE last_seen_at < NOW() - INTERVAL 72 HOUR
             AND is_trending = 0
         ) AS to_delete
       )`, []);
        // Step 3: delete stale articles from system_articles
        const result = await execute(`DELETE FROM system_articles
       WHERE last_seen_at < NOW() - INTERVAL 72 HOUR
         AND is_trending = 0`, []);
        log.info({ deleted: result.affectedRows }, "[cron:cleanup-system-articles] cleanup complete");
    }
    catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.error({ err: msg }, "[cron:cleanup-system-articles] failed");
        throw err;
    }
}
