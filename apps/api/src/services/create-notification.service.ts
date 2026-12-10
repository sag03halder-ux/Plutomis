import { execute, query } from "@plutomis/db";
async function sendFcmPush(_db, userId, title, body, data, log) {
    const prefsResult = await query("SELECT fcm_token, apns_token, push_enabled FROM user_notification_prefs WHERE user_id = ? LIMIT 1", [userId]);
    if (!prefsResult || prefsResult.length === 0) {
        log.info({ userId }, "[CREATE_NOTIFICATION] No notification prefs found");
        return false;
    }
    const prefs = prefsResult[0];
    if (!prefs.push_enabled) {
        log.info({ userId }, "[CREATE_NOTIFICATION] Push disabled for user");
        return false;
    }
    const token = prefs.fcm_token || prefs.apns_token;
    if (!token) {
        log.info({ userId }, "[CREATE_NOTIFICATION] No push token for user");
        return false;
    }
    log.info({ userId }, "[CREATE_NOTIFICATION] Push notification skipped - node-appwrite v11 has no Messaging module");
    return false;
}
export async function createNotification(_db, input, log) {
    const { user_id, workspace_id, type, title, body, data, channel = "in_app", priority = "normal", image_url, action_url, action_label, expires_at, } = input;
    if (!user_id || !type || !title || !body) {
        return { success: false, push_delivered: false, error: "Missing required fields: user_id, type, title, body" };
    }
    // Date objects, not ISO strings: MariaDB rejects "2026-10-31T12:00:00.000Z" for DATETIME columns.
    const now = new Date();
    const notificationId = crypto.randomUUID();
    try {
        await execute(`INSERT INTO notifications (id, user_id, workspace_id, type, title, body, data, channel, priority, image_url, action_url, action_label, \`read\`, delivered, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, false, false, ?, ?, ?)`, [
            notificationId,
            user_id,
            workspace_id || null,
            type,
            title,
            body,
            data ? JSON.stringify(data) : null,
            channel,
            priority,
            image_url || null,
            action_url || null,
            action_label || null,
            expires_at ? new Date(expires_at) : null,
            now,
            now,
        ]);
        log.info({ notificationId, user_id, channel }, "[CREATE_NOTIFICATION] Notification created");
    }
    catch (err) {
        log.error({ error: err.message }, "[CREATE_NOTIFICATION] Failed to insert notification");
        return { success: false, push_delivered: false, error: err.message };
    }
    let pushDelivered = false;
    if (channel === "push" || channel === "all") {
        pushDelivered = await sendFcmPush(_db, user_id, title, body, data || {}, log);
        if (pushDelivered) {
            try {
                await execute("UPDATE notifications SET delivered = true, delivered_at = ?, updated_at = ? WHERE id = ?", [now, now, notificationId]);
                log.info({ notificationId }, "[CREATE_NOTIFICATION] Marked notification as delivered");
            }
            catch (updateErr) {
                log.error({ error: updateErr.message }, "[CREATE_NOTIFICATION] Failed to update delivered status");
            }
        }
    }
    return {
        success: true,
        notification_id: notificationId,
        push_delivered: pushDelivered,
    };
}
