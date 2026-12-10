/**
 * Nightly: bring the search index and the Files service in step with their tables.
 *
 *   1. reconcileSearchIndex  upserts leads, campaigns and lead sheets, prunes index rows whose object is gone, and gives
 *                            every live file an index row
 *   2. files stuck in 'pending' (the queue was down, or the job was lost) or 'processing' (the worker died) are queued again
 *   3. files soft-deleted more than 30 days ago are purged from storage and the table
 *
 * Every step is independent: one failing does not stop the others.
 */
import { execute, query } from "@plutomis/db";
import { enqueueExtract, purgeDeletedFiles } from "../services/files.service.js";
import { reconcileSearchIndex } from "../services/search-index.service.js";

export const CRON_SEARCH_RECONCILE_JOB = "cron:search-reconcile";
const STUCK_BATCH = 200;

export async function runCronSearchReconcileJob(fastify: any, log: any = fastify?.log) {
    const out: Record<string, unknown> = {};
    try {
        out.search = await reconcileSearchIndex(log);
    } catch (err: any) {
        log?.error?.({ err: String(err?.message ?? err) }, "[SEARCH] reconcile failed");
        out.search_error = String(err?.message ?? err);
    }
    try {
        // 'processing' for 30 minutes means the worker died; 'pending' for 10 minutes means the job never ran
        await execute("UPDATE files SET extracted_text_status = 'pending' WHERE deleted_at IS NULL AND extracted_text_status = 'processing' AND updated_at < (NOW(3) - INTERVAL 30 MINUTE)");
        const stuck = (await query(
            `SELECT id, workspace_id FROM files WHERE deleted_at IS NULL AND extracted_text_status = 'pending' AND updated_at < (NOW(3) - INTERVAL 10 MINUTE) LIMIT ${STUCK_BATCH}`,
        )) as { id: string; workspace_id: string }[];
        let queued = 0;
        for (const f of stuck) if (await enqueueExtract({ r2: fastify?.r2, queues: fastify?.queues, log }, f.workspace_id, f.id)) queued++;
        out.extract_requeued = queued;
    } catch (err: any) {
        log?.error?.({ err: String(err?.message ?? err) }, "[FILES] requeue failed");
        out.requeue_error = String(err?.message ?? err);
    }
    try {
        out.purged = await purgeDeletedFiles({ r2: fastify?.r2, log });
    } catch (err: any) {
        log?.error?.({ err: String(err?.message ?? err) }, "[FILES] purge failed");
        out.purge_error = String(err?.message ?? err);
    }
    return out;
}
