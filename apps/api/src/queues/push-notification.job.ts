import { sendPushNotification } from "../services/send-push-notification.service.js";
export const PUSH_NOTIFICATION_JOB = "push:notification";
export const PUSH_NOTIFICATION_ACTION = "action:send-push";
export async function runPushNotificationJob(db, job, log) {
    const data = job.data;
    const retryCount = data.retry_count ?? 0;
    log.info({ jobId: job.id, attempt: job.attemptsMade + 1, user_id: data.user_id, topic: data.topic }, "[PUSH_NOTIFICATION_JOB] Processing push notification job");
    try {
        const result = await sendPushNotification(db, {
            user_id: data.user_id,
            title: data.title,
            body: data.body,
            data: data.data,
            topic: data.topic,
            target_users: data.target_users,
        }, log);
        if (result.success && result.results.length > 0) {
            const firstResult = result.results[0];
            if (firstResult.success) {
                log.info({ message_id: firstResult.message_id }, "[PUSH_NOTIFICATION_JOB] Push notification sent successfully");
                return { success: true, message_id: firstResult.message_id };
            }
            const failedResult = result.results.find((r) => !r.success);
            log.warn({ error: failedResult?.error }, "[PUSH_NOTIFICATION_JOB] Push notification failed");
            if (retryCount < 3) {
                const delay = Math.pow(2, retryCount) * 60000;
                log.info({ retryCount: retryCount + 1, delayMs: delay }, "[PUSH_NOTIFICATION_JOB] Will retry after delay");
                throw new Error(`Push failed: ${failedResult?.error}`);
            }
            return { success: false, error: failedResult?.error };
        }
        log.warn({ result }, "[PUSH_NOTIFICATION_JOB] Unexpected result structure");
        return { success: false, error: "Unexpected result structure" };
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.error({ error: message, attempt: job.attemptsMade + 1 }, "[PUSH_NOTIFICATION_JOB] Job failed");
        if (job.attemptsMade + 1 >= (job.opts?.attempts ?? 3)) {
            log.error({ jobId: job.id }, "[PUSH_NOTIFICATION_JOB] Max attempts reached, giving up");
            return { success: false, error: message };
        }
        throw err;
    }
}
export async function enqueuePushNotification(pushNotificationQueue, data, log) {
    const jobId = `push-notif-${data.user_id || data.topic || Date.now()}-${Date.now()}`;
    await pushNotificationQueue.add(PUSH_NOTIFICATION_ACTION, data, {
        jobId,
        removeOnComplete: true,
        removeOnFail: 100,
    });
    log.info({ jobId, user_id: data.user_id, topic: data.topic }, "[PUSH_NOTIFICATION_JOB] Enqueued push notification job");
    return jobId;
}
export async function processPushNotificationQueue(db, pushNotificationQueue, log) {
    const waiting = await pushNotificationQueue.getWaitingCount();
    const active = await pushNotificationQueue.getActiveCount();
    log.info({ waiting, active }, "[PUSH_NOTIFICATION_QUEUE] Checking queue status");
    if (waiting === 0 && active === 0) {
        return { processed: 0, failed: 0 };
    }
    const completed = await pushNotificationQueue.getCompletedCount();
    const failed = await pushNotificationQueue.getFailedCount();
    log.info({ completed, failed, waiting, active }, "[PUSH_NOTIFICATION_QUEUE] Queue metrics");
    return { processed: completed, failed };
}
