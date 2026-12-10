import { execute, query } from "@plutomis/db";
import { campaignMetricsCutoffDay } from "../lib/metrics-retention.js";
/**
 * V2 cleanup-metrics worker handler — trims old daily_metrics entries from
 * v1-style campaign_metrics JSON arrays in-place (not DELETE — keeps the row).
 */
export async function runCleanupMetricsBatchAction(db, data, log) {
    if (!Array.isArray(data.metric_ids) || data.metric_ids.length === 0) {
        return { trimmed: 0, failed: 0 };
    }
    const cutoffStr = campaignMetricsCutoffDay();

    let trimmed = 0;
    let failed = 0;
    const placeholders = data.metric_ids.map(() => "?").join(", ");
    const rows = await query(
        `SELECT id, daily_metrics FROM campaign_metrics WHERE id IN (${placeholders})`,
        data.metric_ids,
    );
    for (const row of rows) {
        try {
            const raw = String(row.daily_metrics || "").trim() || "[]";
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr)) continue;
            const filtered = arr.filter((e) => e?.date && e.date >= cutoffStr);
            if (filtered.length !== arr.length) {
                await execute(
                    "UPDATE campaign_metrics SET daily_metrics = ?, last_updated = ? WHERE id = ?",
                    [JSON.stringify(filtered), new Date(), row.id],
                );
                trimmed += arr.length - filtered.length;
            }
        } catch (e) {
            log?.error({ id: row.id, error: (e as any)?.message }, "[ACTION_CLEANUP_METRICS] Failed to trim metric row");
            failed++;
        }
    }
    return { trimmed, failed };
}
