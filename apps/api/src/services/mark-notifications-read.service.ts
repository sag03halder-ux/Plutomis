import { execute } from "@plutomis/db";
export async function markNotificationsRead(_db, input, log) {
    let updatedCount = 0;
    if (input.mark_all_read) {
        const result = await execute("UPDATE notifications SET `read` = ?, read_at = ? WHERE user_id = ?", [true, new Date(), input.user_id]);
        updatedCount = result.affectedRows ?? 0;
    }
    else if (input.notification_ids && input.notification_ids.length > 0) {
        const placeholders = input.notification_ids.map(() => "?").join(", ");
        const result = await execute(`UPDATE notifications SET \`read\` = ?, read_at = ? WHERE user_id = ? AND id IN (${placeholders})`, [true, new Date(), input.user_id, ...input.notification_ids]);
        updatedCount = result.affectedRows ?? 0;
    }
    log.info({ user_id: input.user_id, mark_all_read: input.mark_all_read, updated_count: updatedCount }, "Notifications marked as read");
    return { success: true, updated_count: updatedCount };
}
