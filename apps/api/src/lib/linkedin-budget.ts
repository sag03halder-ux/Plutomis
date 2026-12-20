/**
 * The ONE daily budget a LinkedIn account has for engagement comments, shared by every feed automation row of the account
 * (linkedin_accounts.daily_metrics[day].feed_comments, counted against the account's own comment cap, commentCapOf).
 *
 * The old pattern was read the counters, comment, then add one afterwards: two feed runs of one account that read the same
 * numbers both went through and the account ended over its budget. Now a unit is RESERVED first by one conditional UPDATE
 * (feed_comments < cap), so 25 parallel callers can never pass the cap together, and given back (release) when the comment was
 * definitely not posted. Reserve, commit (the UPDATE is its own statement), call the provider, settle (release on a refusal). No transaction or lock is
 * open while a provider is called.
 */
import { execute } from "@plutomis/db";

/**
 * Comments a day per LinkedIn account, feed comments together (around 14 a day). Its OWN cap, not the weekly message limit: that limit is
 * shared with messages and divided by 7, so a busy messaging day (or a low weekly limit) held the comments below 14. Configurable per account
 * (linkedin_accounts.daily_comment_limit), never above COMMENT_CAP_MAX.
 */
export const COMMENT_CAP_DEFAULT = 14;
export const COMMENT_CAP_MAX = 25;
export function commentCapOf(account: any): number {
    const n = Math.trunc(Number(account?.daily_comment_limit));
    return Number.isFinite(n) && n >= 1 ? Math.min(n, COMMENT_CAP_MAX) : COMMENT_CAP_DEFAULT;
}
/** what is left of today's comments for the account */
export const commentsLeftToday = (account: any): number => Math.max(0, commentCapOf(account) - getDailyMetric(account?.daily_metrics, "feed_comments"));
import { getDailyMetric, todayUtc } from "./daily-metrics.js";

// the path is inlined as a SQL literal: it is built here from todayUtc() (digits and dashes) and a fixed metric name, never from input
const num = (path: string) => `COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(daily_metrics, '${path}')) AS UNSIGNED), 0)`;

async function ensureDayBucket(accountId: string, day: string): Promise<void> {
    const dayPath = `$."${day}"`;
    await execute(
        `UPDATE linkedin_accounts
            SET daily_metrics = JSON_SET(
                  CASE WHEN daily_metrics IS NOT NULL AND daily_metrics <> '' AND JSON_VALID(daily_metrics) AND JSON_TYPE(daily_metrics) = 'OBJECT'
                       THEN daily_metrics ELSE '{}' END, ?, JSON_OBJECT())
          WHERE id = ?
            AND (daily_metrics IS NULL OR daily_metrics = '' OR daily_metrics = '[]'
                 OR (JSON_VALID(daily_metrics) AND JSON_TYPE(daily_metrics) = 'OBJECT' AND JSON_EXTRACT(daily_metrics, ?) IS NULL))`,
        [dayPath, accountId, dayPath],
    );
}

/** True when one unit of the account's shared daily budget was taken; false when the account is at its cap (nothing changed). */
export async function reserveEngagementSlot(accountId: string, cap: number): Promise<boolean> {
    if (!accountId) return false;
    const day = todayUtc();
    await ensureDayBucket(accountId, day);
    const fc = `$."${day}"."feed_comments"`;
    const sql = `UPDATE linkedin_accounts
        SET daily_metrics = JSON_SET(IFNULL(NULLIF(daily_metrics, ''), '{}'), ?, ${num(fc)} + 1), updated_at = NOW()
        WHERE id = ? AND ${num(fc)} < ?`;
    const res: any = await execute(sql, [fc, accountId, Math.max(0, Math.floor(cap))]);
    return Number(res?.affectedRows ?? 0) === 1;
}

/** Gives a reserved unit back (the comment was not posted). Never goes below zero. */
export async function releaseEngagementSlot(accountId: string): Promise<void> {
    if (!accountId) return;
    const day = todayUtc();
    const fc = `$."${day}"."feed_comments"`;
    await execute(
        `UPDATE linkedin_accounts SET daily_metrics = JSON_SET(IFNULL(NULLIF(daily_metrics, ''), '{}'), ?, GREATEST(${num(fc)} - 1, 0)), updated_at = NOW() WHERE id = ?`,
        [fc, accountId],
    ).catch(() => undefined);
}
