import { queryOne, execute } from "@plutomis/db";
const ML_TRACKER_INT_MAX = 2_147_483_647;
function toNonNegativeInt(value) {
    const n = Math.trunc(Number(value));
    if (!Number.isFinite(n) || n < 0)
        return 0;
    return Math.min(n, ML_TRACKER_INT_MAX);
}
export function coerceMlDailyQuota(raw) {
    return toNonNegativeInt(raw);
}
export function mlTrackerDayKey(d = new Date()) {
    return d.toISOString().split("T")[0];
}
export async function getMlTrackerForWorkspaceDay(_db, workspaceId, dateStr) {
    const row = await queryOne(`SELECT * FROM ml_processing_tracker WHERE workspace_id = ? AND date = ? LIMIT 1`, [workspaceId, new Date(dateStr)]);
    return row ?? null;
}
export async function upsertMlTrackerProcessed(_db, workspaceId, dateStr, delta, dailyQuotaRaw, existing) {
    const dailyQuota = coerceMlDailyQuota(dailyQuotaRaw);
    const leadsProcessed = toNonNegativeInt((existing?.leads_processed ?? 0) + delta);
    if (existing) {
        await execute(`UPDATE ml_processing_tracker SET leads_processed = ?, daily_quota = ?, updated_at = ? WHERE id = ?`, [leadsProcessed, dailyQuota, new Date(), existing.id]);
        return;
    }
    await execute(`INSERT INTO ml_processing_tracker (id, workspace_id, date, leads_processed, daily_quota) VALUES (?, ?, ?, ?, ?)`, [crypto.randomUUID(), workspaceId, new Date(dateStr), leadsProcessed, dailyQuota]);
}
export function parseMlQueueMaxPerRun() {
    const n = Number(process.env.ML_QUEUE_MAX_PER_RUN ?? 3);
    return Number.isFinite(n) && n > 0 ? Math.min(Math.trunc(n), 50) : 3;
}
export function parseMlQueueDelayMs() {
    const n = Number(process.env.ML_QUEUE_DELAY_MS ?? 0);
    return Number.isFinite(n) && n >= 0 ? n : 0;
}
export function parseMlBacklogCap() {
    const n = Number(process.env.CRON_ML_MAX_WAITING_BACKLOG ?? 10);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 10;
}
export function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
