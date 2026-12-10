/**
 * The cohort trend: for each day, week (Monday start) or month bucket in the viewer's time zone, the leads whose anchor date
 * falls in the bucket and how far they got. A bucket is a cohort, so a young bucket is still maturing (marked).
 *
 * Bucket boundaries come from period.ts (local midnights converted to UTC in Node, so daylight saving time and half hour zones
 * are right). One query assigns every lead of the period to its bucket with MariaDB's INTERVAL(), which binary searches the
 * sorted boundary list given as bound parameters, then counts each stage per bucket with the same flag columns as the funnel.
 */
import { query } from "@plutomis/db";
import { FROM, buildScope } from "../crm/outreach.service.js";
import type { CrmContext } from "../crm/common.js";
import { badRequest } from "../crm/common.js";
import { localDate, shiftDate, bucketBounds, type Bucket } from "./period.js";
import { makeRate, type Rate } from "./rates.js";
import { materialized, slimAggregates, stepRate } from "./stage-counts.js";
import { allStageKeys, anchorSql, flagColumnsSql, type Ext, type FunnelAnchor } from "./stages.js";

export const MATURING_DAYS = 14;
const n = (v: unknown) => Number(v) || 0;

export type TrendPoint = {
    label: string;
    start_utc: string;
    end_utc: string;
    days: number;
    /** The bucket is cut by the edge of the period (a short first or last week or month). */
    partial: boolean;
    /** Younger than the maturing window: its later steps are still happening. */
    maturing: boolean;
    leads: number;
    stages: Record<string, { reached: number; step: Rate | null }>;
};
export type Trend = { bucket: Bucket; tz: string; from: string; to: string; anchor: string; points: TrendPoint[] };

/** The period a trend covers when the request has none: 30 days, 12 weeks or 12 months ending today in `tz`. */
export function defaultTrendPeriod(bucket: Bucket, tz: string, now = new Date()): { from: string; to: string } {
    const to = localDate(now, tz);
    if (bucket === "day") return { from: shiftDate(to, -29), to };
    if (bucket === "week") return { from: shiftDate(to, -83), to };
    const [y, m] = to.split("-").map(Number) as [number, number];
    const total = y * 12 + (m - 1) - 11;
    return { from: `${String(Math.floor(total / 12)).padStart(4, "0")}-${String((total % 12) + 1).padStart(2, "0")}-01`, to };
}

export async function runTrend(
    ctx: CrmContext,
    base: { campaign_id?: string; lead_sheet_ids?: string[] },
    opts: { bucket: Bucket; from: string; to: string; tz: string; anchor: FunnelAnchor },
    ext: Ext,
    now = new Date(),
): Promise<Trend> {
    const buckets = bucketBounds(opts.from, opts.to, opts.tz, opts.bucket);
    if (buckets.length === 0) throw badRequest("The trend period is empty");
    const scope = await buildScope(ctx, { ...base, funnel: { anchor: opts.anchor, from: opts.from, to: opts.to, tz: opts.tz } }, false);
    const where = scope.where.join(" AND ");
    const keys = allStageKeys(ext);
    const anchor = anchorSql(opts.anchor);
    const aggregates = keys.flatMap((k, i) => slimAggregates(k, i, ext));
    // INTERVAL(x, b1, b2, ...) is the number of boundaries <= x: bucket j (0 based) is b = j + 1. TO_SECONDS keeps the comparison
    // on the stored wall clock (the same convention as every other Date parameter), whatever the time zone of the server
    const rows = (await query(
        materialized(`SELECT t.b, ${aggregates.join(", ")} FROM (
            SELECT INTERVAL(TO_SECONDS(${anchor}), ${buckets.map(() => "TO_SECONDS(?)").join(",")}) AS b, ${flagColumnsSql("l", "all", ext)}
              ${FROM} WHERE ${where}) t GROUP BY t.b`),
        [...buckets.map((b) => b.start), ...scope.params],
    )) as any[];
    const byBucket = new Map(rows.map((r) => [n(r.b), r]));
    const maturingFrom = now.getTime() - MATURING_DAYS * 86_400_000;
    const points = buckets.map((b, j): TrendPoint => {
        const row = byBucket.get(j + 1) ?? {};
        return {
            label: b.label,
            start_utc: b.start.toISOString(),
            end_utc: b.end.toISOString(),
            days: b.days,
            partial: b.partial,
            maturing: b.end.getTime() > maturingFrom,
            leads: n((row as any).r0),
            stages: Object.fromEntries(
                keys.map((k, i) => [k, { reached: n((row as any)[`r${i}`]), step: i === 0 ? null : stepRate(row as any, i, keys) ?? makeRate(0, 0) }]),
            ),
        };
    });
    return { bucket: opts.bucket, tz: opts.tz, from: opts.from, to: opts.to, anchor: opts.anchor, points };
}
