import { runCronAggregation } from "../services/trends/aggregation.service.js";
export const CRON_TREND_AGGREGATION_JOB = "cron:trend-aggregation";
export const ACTION_TREND_MONITOR_RUN = "action:trend-monitor-run";
/**
 * Cron entry point — runs every 12 hours, walks all enabled trend_monitors
 * whose interval has elapsed, and runs the full aggregation pipeline
 * (fetch → filter → extract → AI analyze → persist).
 */
export async function runCronTrendAggregationJob(db, log) {
    return runCronAggregation(db, log);
}
/**
 * Action job — runs the aggregation pipeline for a single monitor immediately.
 * Triggered by the "Run now" button in the UI.
 */
export async function runActionTrendMonitorRun(db, log, data) {
    const [rows] = await db.query(`SELECT * FROM trend_monitors WHERE id = ? LIMIT 1`, [data.monitor_id]);
    const monitor = rows[0];
    if (!monitor) {
        return { fetched: 0, matched: 0, persisted: 0, error: "monitor_not_found" };
    }
    // Dynamic import to avoid circular dep
    const { runAggregationForMonitor } = await import("../services/trends/aggregation.service.js");
    const result = await runAggregationForMonitor(db, log, monitor);
    return {
        fetched: result.fetched,
        matched: result.matched,
        persisted: result.persisted,
        error: result.error,
    };
}
