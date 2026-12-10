/**
 * One pass of the drain: claim a batch of verified deliveries, hand each to its provider's processor, and record the outcome
 * (done / back to pending with back-off / dead after max attempts / skipped). The timing, the Redis lock and the retention schedule live
 * in plugins/webhook-drain.ts; this function is what tests call directly.
 */
import { drainBatch, leaseSeconds, maxAttempts } from "./config.js";
import { getEndpoint } from "./endpoints.service.js";
import { claimBatch, markDone, markFailed, markSkipped, startAttempt, type InboxRow } from "./inbox.service.js";
import { getProcessor, parseBody, type ProcessorContext } from "./processors.js";
import { withTimeout } from "./timeout.js";

export type DrainStats = { claimed: number; done: number; retried: number; dead: number; skipped: number; lost: number };

export async function drainOnce(opts: { log?: ProcessorContext["log"]; now?: Date; batch?: number; maxAttempts?: number; leaseSeconds?: number; processorTimeoutMs?: number } = {}): Promise<DrainStats> {
    const now = opts.now ?? new Date();
    const rows = await claimBatch(opts.batch ?? drainBatch(), opts.leaseSeconds ?? leaseSeconds(), now);
    const stats: DrainStats = { claimed: rows.length, done: 0, retried: 0, dead: 0, skipped: 0, lost: 0 };
    const max = opts.maxAttempts ?? maxAttempts();
    // a processor that outlives its lease would be taken over by the next drain while still running: give up on it before that
    const timeoutMs = opts.processorTimeoutMs ?? Math.floor((opts.leaseSeconds ?? leaseSeconds()) * 800);
    for (const row of rows) {
        try {
            // already tried the maximum number of times and never finished (every earlier worker died or hung on it): never handed to a processor again
            if (row.attempts >= max) throw new Error(`abandoned: tried ${row.attempts} times without finishing (a stalled or crashing processor)`);
            // the attempt starts here, and the claim must still be ours (a batch that outlived the lease lost its later rows to another drain)
            if (!(await startAttempt(row, new Date()))) {
                stats.lost++;
                opts.log?.warn({ inbox_id: row.id }, "[webhook-intake] claim lost before processing, skipped");
                continue;
            }
            await withTimeout(processOne(row, opts.log, now, stats), timeoutMs, "processor");
        } catch (err) {
            const status = await markFailed(row, err, max, now);
            if (status === "dead") stats.dead++;
            else stats.retried++;
            opts.log?.warn({ inbox_id: row.id, provider: row.provider, attempts: row.attempts, status, err: String((err as Error)?.message ?? err) }, "[webhook-intake] processing failed");
        }
    }
    return stats;
}

async function processOne(row: InboxRow, log: ProcessorContext["log"], now: Date, stats: DrainStats): Promise<void> {
    const endpoint = await getEndpoint(row.workspace_id, row.endpoint_id);
    // an endpoint switched off or deleted after receipt: nothing to attribute the delivery to
    if (!endpoint || !endpoint.enabled) {
        await markSkipped(row, endpoint ? "endpoint_disabled" : "endpoint_missing", now);
        stats.skipped++;
        return;
    }
    const rawBody = row.body ?? Buffer.alloc(0);
    const result = await getProcessor(row.provider)({ event: row, endpoint, body: parseBody(rawBody), rawBody, log });
    if (result && typeof result === "object" && "skipped" in result) {
        await markSkipped(row, result.skipped, now);
        stats.skipped++;
        return;
    }
    await markDone(row, now);
    stats.done++;
}
