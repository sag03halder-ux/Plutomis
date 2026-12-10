import { queryOne } from "@plutomis/db";
export async function getNotificationPrefs(_db, input, log) {
    const prefs = await queryOne(`SELECT * FROM user_notification_prefs WHERE user_id = ? LIMIT 1`, [input.user_id]);
    log.info({ user_id: input.user_id, found: !!prefs }, "Notification prefs retrieved");
    return { success: true, prefs: prefs ?? null };
}
