import { execute, query } from "@plutomis/db";
import { runDailyLeadsForSheet, ICP_DAILY_SHEET_TYPE, parseRunStats } from "../services/daily-leads/daily-leads.service.js";
import { parseIcp } from "../lib/icp.js";

export const CRON_DAILY_LEADS_JOB = "cron:daily-leads";

/** Sheets per run: each run talks to LinkedIn, so it is kept small and the rest wait for the next hour. */
const MAX_SHEETS_PER_RUN = 2;
/** After a run that fell short, the sheet tries again after this long (it stopped at its own per-run limit) ... */
const RETRY_AFTER_MS = 15 * 60 * 1000;
/** ... or after this long when LinkedIn asked us to slow down or something failed. */
const SLOW_RETRY_AFTER_MS = 60 * 60 * 1000;
/** A sheet never runs more than this many times in a UTC day, whatever happens. */
const MAX_RUNS_PER_DAY = 12;

/**
 * Is this sheet due for a run now? A new UTC day: yes. The same day: only while it has fewer than its daily target of leads, with a pause after the
 * last run, and never once it has used its account's calls for the day, run out of everything to look at with the loosest filters, or run 12 times.
 */
export function isSheetDue(row: { icp_config?: unknown; icp_last_run_at?: unknown; icp_last_run_stats?: unknown }, now: Date = new Date()): boolean {
    const icp = parseIcp(row.icp_config);
    if (!icp) return false;
    if (!row.icp_last_run_at) return true;
    const last = new Date(row.icp_last_run_at as any);
    const day = now.toISOString().slice(0, 10);
    if (last.toISOString().slice(0, 10) !== day) return true;
    const stats = parseRunStats(row.icp_last_run_stats);
    if (!stats || stats.day !== day || typeof stats.day_added !== "number") return false; // an old-format or skipped run: tomorrow
    if (stats.day_added >= icp.daily_target || stats.exhausted === true || stats.stopped === "account_budget") return false;
    if (Number(stats.runs_today ?? 0) >= MAX_RUNS_PER_DAY) return false;
    const wait = stats.stopped === "rate_limited" || stats.stopped === "errors" ? SLOW_RETRY_AFTER_MS : RETRY_AFTER_MS;
    return now.getTime() - last.getTime() >= wait;
}

/** The daily leads feature is off until this is "true", so deploying the code changes nothing by itself. */
export const dailyLeadsEnabled = () => process.env.DAILY_LEADS_ENABLED === "true";

/**
 * Fills every daily leads sheet once per UTC day. Sheets that cannot run today (no valid ICP, no active LinkedIn account, earlier leads
 * still waiting for review) are marked as handled for the day so they do not hold up the sheets behind them.
 */
export async function runCronDailyLeadsJob(_db: unknown, log: any, options?: { dryRun?: boolean }) {
    const result = { enabled: dailyLeadsEnabled(), sheets: 0, added: 0, skipped: 0, statuses: [] as string[], dry_run: options?.dryRun ?? false };
    if (!result.enabled || result.dry_run) return { success: true, ...result };

    const candidates = (await query(
        `SELECT id, icp_config, icp_last_run_at, icp_last_run_stats FROM lead_sheets WHERE type = ? AND icp_config IS NOT NULL AND icp_config <> ''
         ORDER BY icp_last_run_at IS NULL DESC, icp_last_run_at ASC LIMIT 200`,
        [ICP_DAILY_SHEET_TYPE],
    )) as Array<{ id: string; icp_config: unknown; icp_last_run_at: unknown; icp_last_run_stats: unknown }>;
    const now = new Date();
    const due = (candidates ?? []).filter((c) => isSheetDue(c, now)).slice(0, MAX_SHEETS_PER_RUN);

    for (const row of due ?? []) {
        result.sheets++;
        try {
            const outcome = await runDailyLeadsForSheet(row.id, { respectBacklog: true, log });
            result.statuses.push(outcome.status);
            if (outcome.status === "ok") result.added += outcome.inserted ?? 0;
            else if (outcome.status !== "already_running" && outcome.status !== "target_met") {
                result.skipped++;
                // marked as handled for the day: no day_added, so the sheet is due again tomorrow
                await execute("UPDATE lead_sheets SET icp_last_run_at = ?, icp_last_run_stats = ? WHERE id = ?", [new Date(), JSON.stringify({ skipped: outcome.status, day: now.toISOString().slice(0, 10) }), row.id]);
            }
        } catch (err) {
            result.statuses.push("error");
            log?.error?.({ err: err instanceof Error ? err.message : String(err), sheet_id: row.id }, "[DAILY_LEADS] run failed");
        }
    }
    return { success: true, ...result };
}
