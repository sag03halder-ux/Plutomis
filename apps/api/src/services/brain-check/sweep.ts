/**
 * The scheduled side of the Brain Check (cron:brain-check, every 5 minutes):
 *   debounced   a workspace whose SOP or profile changed (dirty_at) and has been quiet for 10 minutes gets one check
 *   weekly      a workspace with a profile or an SOP that has not been checked for 7 days gets one (a few per sweep, so many workspaces spread out)
 * Both run the deterministic checks; the judged checks run only when the workspace switched model checks on and the daily budget allows. Failures of one
 * workspace never stop the others.
 */
import { execute, query } from "@plutomis/db";
import { brainLlm, type LlmFn } from "../bot/llm.js";
import { meteredLlm } from "../ai-credits/meter.js";
import { runBrainCheck } from "./run.service.js";
import { missingTable } from "./common.js";

let llmOverride: LlmFn | null = null;
/** Tests inject a fake model; production uses the Groq client of the bot. */
export const setBrainLlm = (fn: LlmFn | null) => { llmOverride = fn; };
export const getBrainLlm = (): LlmFn => llmOverride ?? brainLlm;

const SYSTEM = (workspaceId: string) => ({ workspaceId, userId: "system:brain", role: "member" });

export async function sweepBrainChecks(log?: any): Promise<{ debounced: number; weekly: number }> {
    const done = { debounced: 0, weekly: 0 };
    try {
        const dirty = (await query(`SELECT workspace_id, dirty_at FROM brain_check_settings WHERE dirty_at IS NOT NULL AND dirty_at < (NOW(3) - INTERVAL 10 MINUTE) ORDER BY dirty_at LIMIT 5`)) as any[];
        for (const d of dirty) {
            const claim: any = await execute(`UPDATE brain_check_settings SET dirty_at = NULL WHERE workspace_id = ? AND dirty_at = ?`, [d.workspace_id, d.dirty_at]);
            if (Number(claim?.affectedRows ?? 0) === 0) continue;
            try {
                await runBrainCheck(SYSTEM(String(d.workspace_id)), { llm: meteredLlm(getBrainLlm(), { workspaceId: String(d.workspace_id), action: "knowledge.brain_run", idempotencyKey: `brain-run:${d.workspace_id}:${new Date(d.dirty_at).toISOString()}` }, { log, background: true, feature: "The knowledge check" }) }, { trigger: "debounced" });
                done.debounced++;
            } catch (err: any) {
                log?.warn?.({ err: String(err?.message ?? err), workspace: d.workspace_id }, "[BRAIN] debounced check failed");
            }
        }
        const weekly = (await query(
            `SELECT w.workspace_id FROM (SELECT workspace_id FROM business_profiles UNION SELECT workspace_id FROM docs WHERE doc_role IS NOT NULL AND deleted_at IS NULL) w
               LEFT JOIN brain_check_settings s ON s.workspace_id = w.workspace_id
              WHERE COALESCE(s.weekly_enabled, 1) = 1 AND (s.last_weekly_at IS NULL OR s.last_weekly_at < (NOW(3) - INTERVAL 7 DAY)) LIMIT 3`,
        )) as any[];
        for (const w of weekly) {
            try {
                await runBrainCheck(SYSTEM(String(w.workspace_id)), { llm: meteredLlm(getBrainLlm(), { workspaceId: String(w.workspace_id), action: "knowledge.brain_run", idempotencyKey: `brain-run:${w.workspace_id}:weekly:${new Date().toISOString().slice(0, 10)}` }, { log, background: true, feature: "The weekly knowledge check" }) }, { trigger: "weekly" });
                done.weekly++;
            } catch (err: any) {
                // a run that is already going counts as done for this week's purposes only when it finishes; try again next sweep
                log?.warn?.({ err: String(err?.message ?? err), workspace: w.workspace_id }, "[BRAIN] weekly check failed");
            }
        }
    } catch (err: any) {
        if (!missingTable(err)) throw err;
    }
    return done;
}
