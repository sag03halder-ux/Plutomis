import { queryOne } from "@plutomis/db";
async function sendPushToUser(_db, userId, title, body, data, log) {
    const prefsResult = await queryOne("SELECT fcm_token, apns_token, push_enabled FROM user_notification_prefs WHERE user_id = ? LIMIT 1", [userId]);
    if (!prefsResult) {
        log.info({ userId }, "[SEND_PUSH] No notification prefs found for user");
        return { user_id: userId, success: false, error: "No notification prefs found" };
    }
    const prefs = prefsResult;
    if (!prefs.push_enabled) {
        log.info({ userId }, "[SEND_PUSH] Push disabled for user");
        return { user_id: userId, success: false, error: "Push disabled" };
    }
    const token = prefs.fcm_token || prefs.apns_token;
    if (!token) {
        log.info({ userId }, "[SEND_PUSH] No push token for user");
        return { user_id: userId, success: false, error: "No push token" };
    }
    log.info({ userId }, "[SEND_PUSH] Push notification skipped - node-appwrite v11 has no Messaging module");
    return { user_id: userId, success: false, error: "Push not available" };
}
async function sendPushToTopic(topic, title, body, data, log) {
    log.info({ topic }, "[SEND_PUSH] Push to topic skipped - node-appwrite v11 has no Messaging module");
    return {
        topic,
        success: false,
        error: "Push not available",
    };
}
export async function sendPushNotification(_db, input, log) {
    const { user_id, title, body, data = {}, topic, target_users } = input;
    if (!title || !body) {
        return {
            success: false,
            results: [{ success: false, error: "Missing required fields: title, body" }],
        };
    }
    if (!user_id && !topic && (!target_users || target_users.length === 0)) {
        return {
            success: false,
            results: [{ success: false, error: "Must provide user_id, topic, or target_users" }],
        };
    }
    const results = [];
    if (target_users && Array.isArray(target_users) && target_users.length > 0) {
        for (const uid of target_users) {
            const result = await sendPushToUser(_db, uid, title, body, data, log);
            results.push(result);
        }
    }
    else if (user_id) {
        const result = await sendPushToUser(_db, user_id, title, body, data, log);
        results.push(result);
    }
    if (topic) {
        const result = await sendPushToTopic(topic, title, body, data, log);
        results.push(result);
    }
    return {
        success: true,
        results,
    };
}
