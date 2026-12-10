/**
 * How many days of per-day campaign analytics (campaign_metrics.daily_metrics) are kept. One small object
 * per day, so two years is ~100 KB per campaign. It was 90 in four separate places (the writer, the nightly
 * cleanup job, the cleanup worker and the rebuild script), which is why "All time" analytics only ever
 * covered the last 90 days. Keep them all on this constant.
 */
export const CAMPAIGN_METRICS_RETENTION_DAYS = 730;
/** YYYY-MM-DD (UTC) of the oldest day that is still kept. */
export function campaignMetricsCutoffDay(now = new Date()) {
    const d = new Date(now.getTime());
    d.setUTCDate(d.getUTCDate() - CAMPAIGN_METRICS_RETENTION_DAYS);
    return d.toISOString().split("T")[0];
}
