/**
 * "An SOP or the profile changed": marks the workspace so the sweeper (queues/cron-brain-check.job.ts) runs a check once things have been quiet for a
 * while (a debounced run). Standalone and cheap on purpose: it is called from the doc change path and the profile commit, and never throws.
 */
import { execute, queryOne } from "@plutomis/db";

const lastMark = new Map<string, number>();
const MIN_GAP_MS = 20_000;

export async function markBrainDirty(workspaceId: string, docId?: string): Promise<void> {
    if (!process.env.DATABASE_URL) return;
    try {
        const key = `${workspaceId}:${docId ?? "profile"}`;
        const now = Date.now();
        if (now - (lastMark.get(key) ?? 0) < MIN_GAP_MS) return;
        lastMark.set(key, now);
        if (lastMark.size > 2000) lastMark.clear();
        if (docId) {
            // only documents the Brain reads: with an SOP role, or tagged for Pluto
            const hit = await queryOne(
                `SELECT 1 AS x FROM docs d WHERE d.id = ? AND d.workspace_id = ? AND (d.doc_role IS NOT NULL OR EXISTS (SELECT 1 FROM doc_ai_jobs j WHERE j.workspace_id = d.workspace_id AND j.doc_id = d.id AND j.job = 'copilot')) LIMIT 1`,
                [docId, workspaceId],
            );
            if (!hit) return;
        }
        await execute(`INSERT INTO brain_check_settings (workspace_id, dirty_at) VALUES (?, NOW(3)) ON DUPLICATE KEY UPDATE dirty_at = NOW(3)`, [workspaceId]);
    } catch {
        // the migration may not be applied yet, or the database is busy: a missed mark only delays the next scheduled check
    }
}

/** Tests only: forget which marks were made recently. */
export const resetBrainDirtyThrottle = () => lastMark.clear();
