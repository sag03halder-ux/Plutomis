import { execute } from "@plutomis/db";
export const CRON_CLEANUP_GENERATED_POSTS_JOB = "cron:cleanup-generated-posts";
/**
 * Removes old finalized generated_posts:
 * - 'rejected' rows older than 90 days
 * - 'published' rows older than 90 days
 * Keeps 'draft' / 'review' / 'scheduled' indefinitely.
 */
export async function runCronCleanupGeneratedPostsJob(db, log) {
    log.info("[cron:cleanup-generated-posts] starting");
    const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const r = await execute(`DELETE FROM generated_posts
     WHERE status IN ('rejected', 'published')
       AND updated_at < ?`, [cutoff]);
    log.info({ deleted: r.affectedRows }, "[cron:cleanup-generated-posts] done");
    return { deleted: r.affectedRows };
}
