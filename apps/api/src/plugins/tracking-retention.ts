/**
 * Daily retention of raw tracking hits (migration 222): deletes tracking_hits older than TRACKING_HIT_RETENTION_DAYS, in batches
 * (pruneTrackingHits). Cron job files are not used: this plugin owns its timer, which
 *   - is only started when TRACKING_INGEST_ENABLED=true (and checked again each time it fires),
 *   - runs at most once a day per process, first a few minutes after start, and once a day across instances when Redis is available (a NX lock),
 *   - never keeps the process alive (unref) and is cleared when the server closes.
 */
import fp from "fastify-plugin";
import { trackingIngestEnabled, trackingLimits } from "../lib/tracking.js";
import { pruneTrackingHits } from "../services/tracking/sites.service.js";

export const RETENTION_FIRST_RUN_MS = 60_000;
export const RETENTION_INTERVAL_MS = 24 * 60 * 60_000;

export default fp(async (fastify: any) => {
    if (!trackingIngestEnabled()) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;

    const run = async () => {
        if (running || !trackingIngestEnabled()) return;
        running = true;
        try {
            const redis = (fastify as any).redis;
            if (redis?.set) {
                // one instance a day: the others find the lock taken
                const got = await redis.set("trk:retention:lock", "1", "EX", 23 * 60 * 60, "NX").catch(() => "OK");
                if (got !== "OK") return;
            }
            const deleted = await pruneTrackingHits(trackingLimits().hitRetentionDays);
            fastify.log.info({ deleted }, "[tracking] pruned old page hits");
        } catch (err: any) {
            fastify.log.warn({ err: err?.message }, "[tracking] retention run failed");
        } finally {
            running = false;
        }
    };

    const schedule = (delay: number) => {
        timer = setTimeout(() => {
            void run().finally(() => schedule(RETENTION_INTERVAL_MS));
        }, delay);
        timer.unref?.();
    };
    schedule(RETENTION_FIRST_RUN_MS);
    fastify.addHook("onClose", async () => {
        if (timer) clearTimeout(timer);
        timer = null;
    });
});
