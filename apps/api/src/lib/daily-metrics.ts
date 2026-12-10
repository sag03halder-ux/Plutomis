export function todayUtc() {
    return new Date().toISOString().split("T")[0];
}
import { execute } from "@plutomis/db";
import { LINKEDIN_WEEKLY_LIMIT_KEYS, effectiveDailyFromWeekly, resolveLimit } from "@plutomis/shared-constants";
/**
 * ATOMIC in-place increment of `daily_metrics[YYYY-MM-DD][metric]` on a single
 * row of `linkedin_accounts`. One UPDATE; MariaDB row-locks during the update,
 * so concurrent BullMQ writers serialize and every increment lands. The read,
 * parse, mutate, re-write pattern in `bumpDailyMetric()` is racy when called
 * from parallel workers — last writer wins, intermediate increments vanish,
 * and the limit-check at the cron/worker layer permanently sees `0`.
 *
 * Use this from any path that previously did the RMW cycle (view-profile,
 * send-connection-request, send-chat-message, send-inmail, endorse-skill,
 * feed-auto-account, withdraw-connection, increment-campaign-metric,
 * cron-initialize-leads).
 */
export async function incrementDailyMetricAtomic(accountId, metric, by = 1) {
    if (!accountId)
        throw new Error("incrementDailyMetricAtomic: accountId required");
    if (!metric || typeof metric !== "string")
        throw new Error("incrementDailyMetricAtomic: metric (string) required");
    const day = todayUtc();
    const path = `$."${day}"."${metric}"`;
    await execute(`UPDATE linkedin_accounts
            SET daily_metrics = JSON_SET(
                  IFNULL(NULLIF(daily_metrics, ''), '{}'),
                  ?,
                  COALESCE(
                    CAST(JSON_UNQUOTE(JSON_EXTRACT(daily_metrics, ?)) AS UNSIGNED),
                    0
                  ) + ?
                ),
                updated_at = NOW()
          WHERE id = ?`, [path, path, by, accountId]);
    return by;
}
/**
 * Coerce whatever mysql2 hands us for a JSON column into a plain object.
 * mysql2 returns JSON columns as raw strings by default — some callers parse
 * before invoking helpers, but several call sites (e.g. view-profile.service
 * and feed-auto-account.service) passed the raw string straight into
 * `bumpDailyMetric`. The old code's `typeof === "object"` check would fall
 * through to `{}` for a string, and the next write would silently wipe the
 * entire daily-metrics history. This helper normalizes both inputs.
 */
function coerceMetrics(dailyMetrics) {
    if (dailyMetrics === null || dailyMetrics === undefined)
        return {};
    if (typeof dailyMetrics === "string") {
        if (dailyMetrics.length === 0)
            return {};
        try {
            const parsed = JSON.parse(dailyMetrics);
            return parsed && typeof parsed === "object" && !Array.isArray(parsed)
                ? parsed
                : {};
        }
        catch {
            return {};
        }
    }
    if (typeof dailyMetrics === "object" && !Array.isArray(dailyMetrics)) {
        return { ...dailyMetrics };
    }
    return {};
}
export function getDailyMetric(dailyMetrics, metric) {
    const metrics = coerceMetrics(dailyMetrics);
    return metrics[todayUtc()]?.[metric] ?? 0;
}
export function bumpDailyMetric(dailyMetrics, metric, by = 1) {
    const metrics = coerceMetrics(dailyMetrics);
    const day = todayUtc();
    const today = { ...(metrics[day] || {}) };
    today[metric] = (today[metric] || 0) + by;
    metrics[day] = today;
    return metrics;
}
/** Which weekly column a channel's daily budget comes from. Profile views and lead initialization use "connection". */
export type DailyChannel = "connection" | "message" | "inmail";
const CHANNEL_COLUMN = {
    connection: "weekly_connection_limit",
    message: "weekly_message_limit",
    inmail: "weekly_inmail_limit",
} as const;
/**
 * The ONE place a per-day budget is computed from an account's weekly limit:
 * `daily = floor(weekly / 7)`, where weekly is the stored value read through the
 * registry (shared-constants limits.ts, 10 to 200).
 *
 * Reading never trusts the column. Rows can predate the range (the webhook created
 * accounts with 70 InMails, older rows hold 0 or thousands), so an unset value uses
 * the registry default (100 per week, 14 per day) and any other value is clamped into
 * the range and logged. A stored 0 is NOT "use the old fallback of 20 a day" and a
 * stored 1 to 6 does NOT silently become 0 a day: both clamp to the minimum of 10 a
 * week (1 a day). The weekly total is never read as a rolling 7-day sum; the daily
 * bound is the guard.
 *
 * Every caller (the crons and the send services) goes through here so they cannot
 * disagree. `log` is any object with `warn`; defaults to the console.
 */
export function effectiveDaily(account: any, channel: DailyChannel, log?: any) {
    const column = CHANNEL_COLUMN[channel];
    const stored = account?.[column];
    const { daily, weekly, adjusted } = effectiveDailyFromWeekly(LINKEDIN_WEEKLY_LIMIT_KEYS[column], stored);
    if (adjusted) {
        const msg = `[LIMITS] ${column}=${JSON.stringify(stored)} is outside the allowed range on account ${account?.id ?? "unknown"}; using ${weekly}/week (${daily}/day)`;
        if (typeof log?.warn === "function")
            log.warn({ account_id: account?.id, column, stored, weekly, daily }, msg);
        else
            console.warn(msg);
    }
    return daily;
}
/**
 * Per-setting Feed Automation limit (interactions per day), read through the registry: unset uses the
 * default of 10, an out-of-range stored value (an old row, a direct write) is clamped to 1 to 14 and logged.
 * Replaces `daily_interaction_limit || 10`, which turned a stored 0 into 10 and trusted any larger number.
 */
export function effectiveFeedDailyLimit(settings: any, log?: any) {
    const stored = settings?.daily_interaction_limit;
    const { value, adjusted } = resolveLimit("feed.daily_interaction_limit", stored);
    if (adjusted) {
        const msg = `[LIMITS] daily_interaction_limit=${JSON.stringify(stored)} is outside the allowed range on feed settings ${settings?.id ?? "unknown"}; using ${value}/day`;
        if (typeof log?.warn === "function")
            log.warn({ settings_id: settings?.id, stored, value }, msg);
        else
            console.warn(msg);
    }
    return value;
}
