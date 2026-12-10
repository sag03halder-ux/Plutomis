/**
 * The scheduled side of the learning loop (cron:learning, hourly): a workspace that has a profile or an SOP and has not been scanned for 7 days gets one weekly
 * scan: collect signals, then (when something reached the minimum count and the Brain's daily model budget allows) one proposal run, and running experiments
 * are checked against their minimum sample. A few workspaces per sweep, so many workspaces spread out. A failure of one never stops the others.
 * Nothing here changes any document, setting, template or rule: it creates signals and proposals.
 */
import { execute, query } from "@plutomis/db";
import { getBrainLlm } from "../brain-check/sweep.js";
import { LEARNING_DEFAULTS } from "../../lib/learning.js";
import { missingTable } from "./common.js";
import { refreshRunning } from "./experiments.service.js";
import { generateProposals } from "./proposals.service.js";
import { scanSignals } from "./signals.service.js";

export const CRON_LEARNING_JOB = "cron:learning";
const SYSTEM = (workspaceId: string) => ({ workspaceId, userId: "system:learning", role: "member" });

export async function sweepLearning(log?: any): Promise<{ scanned: number; proposals: number }> {
    const done = { scanned: 0, proposals: 0 };
    try {
        const due = (await query(
            `SELECT w.workspace_id FROM (SELECT workspace_id FROM business_profiles UNION SELECT workspace_id FROM docs WHERE doc_role IS NOT NULL AND deleted_at IS NULL) w
               LEFT JOIN learning_settings s ON s.workspace_id = w.workspace_id
              WHERE COALESCE(s.weekly_enabled, 1) = 1 AND (s.last_weekly_at IS NULL OR s.last_weekly_at < (NOW(3) - INTERVAL ${LEARNING_DEFAULTS.weekly_days} DAY)) LIMIT 3`,
        )) as any[];
        for (const w of due) {
            const ws = String(w.workspace_id);
            // claim the week first: a crash or a failure waits for the next week instead of retrying every hour
            await execute(`INSERT INTO learning_settings (workspace_id, last_weekly_at) VALUES (?, NOW(3)) ON DUPLICATE KEY UPDATE last_weekly_at = NOW(3)`, [ws]);
            try {
                await scanSignals({ workspaceId: ws });
                done.scanned++;
                const out = await generateProposals(SYSTEM(ws), { llm: getBrainLlm() }, { source: "weekly" });
                done.proposals += out.created.length;
                await refreshRunning(ws);
            } catch (err: any) {
                log?.warn?.({ err: String(err?.message ?? err), workspace: ws }, "[LEARNING] weekly scan failed");
            }
        }
    } catch (err: any) {
        if (!missingTable(err) && err?.code !== "ER_NO_SUCH_TABLE") throw err;
    }
    return done;
}
