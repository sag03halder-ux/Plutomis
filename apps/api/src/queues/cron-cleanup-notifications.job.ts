import { query, execute } from "@plutomis/db";
export const CRON_CLEANUP_NOTIFICATIONS_JOB = "cron:cleanup-notifications";
export async function runCronCleanupNotificationsJob(db, log) {
    log.info("Running cron:cleanup-notifications");
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    log.info({ now: now.toISOString(), thirty_days_ago: thirtyDaysAgo.toISOString() }, "[CLEANUP_NOTIFICATIONS] Starting cleanup");
    const BATCH_SIZE = 100;
    let deletedReadOld = 0;
    while (true) {
        const rows = await query(`SELECT id FROM notifications WHERE \`read\` = 1 AND created_at < ? ORDER BY id LIMIT ?`, [thirtyDaysAgo, BATCH_SIZE]);
        if (rows.length === 0) {
            break;
        }
        for (const row of rows) {
            try {
                await execute(`DELETE FROM notifications WHERE id = ?`, [row.id]);
                deletedReadOld++;
            }
            catch (e) {
                const err = e;
                log.error({ notification_id: row.id, error: err.message }, "[CLEANUP_NOTIFICATIONS] Failed to delete");
            }
        }
        if (rows.length < BATCH_SIZE) {
            break;
        }
    }
    let deletedExpired = 0;
    while (true) {
        const rows = await query(`SELECT id FROM notifications WHERE expires_at IS NOT NULL AND expires_at < ? ORDER BY id LIMIT ?`, [now, BATCH_SIZE]);
        if (rows.length === 0) {
            break;
        }
        for (const row of rows) {
            try {
                await execute(`DELETE FROM notifications WHERE id = ?`, [row.id]);
                deletedExpired++;
            }
            catch (e) {
                const err = e;
                log.error({ notification_id: row.id, error: err.message }, "[CLEANUP_NOTIFICATIONS] Failed to delete expired");
            }
        }
        if (rows.length < BATCH_SIZE) {
            break;
        }
    }
    const totalDeleted = deletedReadOld + deletedExpired;
    log.info({ deleted_read_old: deletedReadOld, deleted_expired: deletedExpired, total: totalDeleted }, "[CLEANUP_NOTIFICATIONS] Completed");
    return { success: true, deleted: totalDeleted, deleted_read_old: deletedReadOld, deleted_expired: deletedExpired };
}
