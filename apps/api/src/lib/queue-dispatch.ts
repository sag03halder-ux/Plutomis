/**
 * Enqueue with optional delay — replaces Appwrite createExecutionAsync fan-out.
 */
export async function enqueueJob(queue, jobName, payload, options) {
    return queue.add(jobName, payload, {
        jobId: options?.jobId,
        delay: options?.delayMs,
        removeOnComplete: true,
    });
}
export async function getQueueWaitingCount(queue) {
    try {
        const counts = await queue.getJobCounts("waiting");
        return counts.waiting ?? 0;
    }
    catch (err) {
        // Fallback: use Redis SCARD on the wait key directly
        const { default: Redis } = await import("ioredis");
        const queueName = queue.name;
        const redis = queue.connection || queue._connection;
        if (redis && typeof redis.scard === "function") {
            return await redis.scard(`bull:${queueName}:wait`);
        }
        return 0;
    }
}
export function parseMaxWaitingBacklog(envKey, defaultCap) {
    const n = Number(process.env[envKey] ?? defaultCap);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : defaultCap;
}
