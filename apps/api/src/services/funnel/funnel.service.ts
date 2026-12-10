/**
 * The outreach funnel. POST /api/v1/funnel.
 *
 * REACH (how far leads got) is read from the lead rows and, for the bot and booking stages, from lead_stage_events. One
 * query per request reads the leads of the selection once and counts every stage with conditional sums. The stage conditions
 * come from stages.ts (the same text the Outreach drill-down uses) and the selection (workspace, campaign or lead sheet,
 * hidden people, cohort period) from buildScope of the Outreach service, so the funnel, the Outreach counters and the
 * drill-down list agree:
 *   - "Lead imported" equals the Outreach counters' totals.leads for the same selection and cohort.
 *   - A stage's `reached` equals the lead total of the drill-down for stage + state "reached" (and `people` equals the
 *     Outreach list total), `moved_on + waiting + ended` equals `reached` (moved_on is null when no later stage is tracked).
 * TIME (median and 75th percentile between stages, tracking-since dates) reads exact events only (times.service.ts); a TREND
 * of cohort buckets (trend.service.ts) and a COMPARISON with the previous period of the same length are optional.
 *
 * Stages with no source in the workspace are listed as not tracked (availability.ts), never as zero.
 * Workspace: every statement is scoped by the workspace of the verified request; a campaign or lead sheet id that is not in
 * it answers the shared 404.
 */
import { query } from "@plutomis/db";
import { badRequest, type CrmContext } from "../crm/common.js";
import { FROM, GROUP_KEY, buildScope } from "../crm/outreach.service.js";
import { loadCampaigns, campaignFor } from "../crm/outreach-summary.js";
import { getAvailability } from "./availability.js";
import { bestGroup, biggestLeak, slowestStep, type BestGroup, type BiggestLeak, type SlowestStep } from "./insights.js";
import { BUCKETS, isValidTimeZone, localDate, periodBounds, previousPeriod, type Bucket } from "./period.js";
import { DIRECTIONAL_BELOW, makeRate, type Rate } from "./rates.js";
import { buildStages, materialized, slimAggregates, stageAggregates, stepRate, type TrackedStage } from "./stage-counts.js";
import { loadDetails, loadDurations, timeBlocks, trackingSince, type TimeBlock } from "./times.service.js";
import { defaultTrendPeriod, runTrend, type Trend } from "./trend.service.js";
import {
    EXT_STAGES, FUNNEL_ANCHORS, allStageKeys, anchorSql, botBookedSql, flagColumnsSql, reachedFlag,
    type Ext, type FunnelAnchor,
} from "./stages.js";

export type { TrackedStage } from "./stage-counts.js";
export { buildStages } from "./stage-counts.js";

export const BREAKDOWNS = ["campaign", "lead_sheet", "account", "actor", "none"] as const;
export type Breakdown = (typeof BREAKDOWNS)[number];
export const COMPARES = ["none", "previous_period"] as const;
export const MAX_BREAKDOWN_ROWS = 50;

export type FunnelInput = {
    scope?: { campaign_id?: string; lead_sheet_id?: string };
    anchor?: string;
    from?: string;
    to?: string;
    tz?: string;
    breakdown?: string;
    /** Add a cohort trend with day, week or month buckets. */
    trend?: string;
    /** previous_period: the same number of local days right before `from`. Needs a period. */
    compare?: string;
    /** false skips the time between stages (the dashboard widget does not need it). Default true. */
    times?: boolean;
};

export type StageComparison = {
    reached: number;
    step: Rate | null;
    overall: Rate | null;
    /** Percentage points between this period's step conversion and the previous one. Null unless both samples are 20 or more. */
    delta_points: number | null;
    comparable: boolean;
};
export type FunnelStage = TrackedStage & { time_from_parent?: TimeBlock; previous?: StageComparison };
export type UntrackedStage = { key: string; label: string; tracked: false; reason: string };

export type BreakdownRow = {
    id: string | null;
    label: string;
    leads: number;
    stages: Record<string, { reached: number; step: Rate | null }>;
};
export type Insight = BiggestLeak | SlowestStep | BestGroup;

export type FunnelResult = {
    meta: {
        unit: "lead";
        tz: string;
        anchor: string;
        from: string | null;
        to: string | null;
        bounds_utc: { from: string; to: string } | null;
        generated_at: string;
        scope: { campaign_id: string | null; lead_sheet_id: string | null };
        excluded: { ignored: number; undated: number };
        total_leads: number;
        /** The period compared against, with its lead total. */
        previous: { from: string; to: string; total_leads: number } | null;
        /** When each stage's exact events start in this workspace (ISO), for the stages that have any. */
        tracking_since: Record<string, string>;
        /** The time figures were cut because the selection is very large. */
        times_truncated: boolean;
    };
    stages: Array<FunnelStage | UntrackedStage>;
    breakdown: { dimension: Exclude<Breakdown, "none">; rows: BreakdownRow[]; truncated: boolean } | null;
    trend: Trend | null;
    insights: Insight[];
};

const n = (v: unknown) => Number(v) || 0;

/** The key columns a breakdown groups by (fixed text). `actor`: bot-assisted means the bot sent a message or booked a meeting. */
export const BREAKDOWN_COLUMNS: Record<Exclude<Breakdown, "none">, string> = {
    campaign: "l.campaign_id AS k1, l.lead_sheet_id AS k2",
    lead_sheet: "l.lead_sheet_id AS k1, NULL AS k2",
    account: "l.assigned_account_id AS k1, NULL AS k2",
    actor: `CASE WHEN EXISTS (SELECT 1 FROM outbound_message_log o WHERE o.workspace_id = l.workspace_id AND o.lead_id = l.id AND o.origin IN ('bot', 'closing')) OR ${botBookedSql("l")} THEN 'bot' ELSE 'human' END AS k1, NULL AS k2`,
};
const ACTOR_LABELS: Record<string, string> = { bot: "Bot-assisted", human: "Human only" };

async function breakdownRows(ctx: CrmContext, dimension: Exclude<Breakdown, "none">, where: string, params: any[], ext: Ext): Promise<{ rows: BreakdownRow[]; truncated: boolean }> {
    const keys = allStageKeys(ext);
    const aggs = keys.flatMap((k, i) => slimAggregates(k, i, ext));
    const raw = (await query(
        materialized(`SELECT t.k1, t.k2, ${aggs.join(", ")} FROM (SELECT ${BREAKDOWN_COLUMNS[dimension]}, ${flagColumnsSql("l", "all", ext)} ${FROM} WHERE ${where}) t GROUP BY t.k1, t.k2`),
        params,
    )) as any[];
    return foldBreakdown(ctx, dimension, raw, (id, label, row) => ({
        id,
        label,
        leads: row.r0 ?? 0,
        stages: Object.fromEntries(keys.map((k, i) => [k, { reached: row[`r${i}`] ?? 0, step: stepRate(row, i, keys) }])),
    }));
}

/**
 * Folds the raw groups of a breakdown query (key columns k1 and k2, numeric aggregate columns named r<N>, ig<N>, s<N>, igs<N> or
 * `leads`) into the rows people recognise (a campaign is a campaign_id or the campaign of the sheet), sorted by size, the first
 * MAX_BREAKDOWN_ROWS rows and the rest folded into "Other". Shared by the built-in funnel and the saved funnels.
 */
export async function foldBreakdown(
    ctx: CrmContext,
    dimension: Exclude<Breakdown, "none">,
    raw: any[],
    toRow: (id: string | null, label: string, row: Record<string, number>) => BreakdownRow,
): Promise<{ rows: BreakdownRow[]; truncated: boolean }> {
    let labelOf: (k1: any, k2: any) => { id: string | null; label: string };
    if (dimension === "campaign") {
        const campaigns = await loadCampaigns(ctx.workspaceId);
        labelOf = (k1, k2) => {
            const c = campaignFor({ campaign_id: k1, lead_sheet_id: k2 }, campaigns);
            return c ? { id: c.id, label: c.name } : { id: null, label: "No campaign" };
        };
    } else if (dimension === "lead_sheet") {
        const sheets = (await query(`SELECT id, name FROM lead_sheets WHERE workspace_id = ?`, [ctx.workspaceId])) as any[];
        const names = new Map(sheets.map((s) => [s.id, s.name as string]));
        labelOf = (k1) => (k1 ? { id: k1, label: names.get(k1) ?? "Lead sheet" } : { id: null, label: "No lead sheet" });
    } else if (dimension === "actor") {
        labelOf = (k1) => ({ id: String(k1), label: ACTOR_LABELS[String(k1)] ?? String(k1) });
    } else {
        const accounts = (await query(`SELECT id, account_name FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ?)`, [ctx.workspaceId])) as any[];
        const names = new Map(accounts.map((a) => [a.id, (a.account_name as string) || "LinkedIn account"]));
        labelOf = (k1) => (k1 ? { id: k1, label: names.get(k1) ?? "Another account" } : { id: null, label: "Not assigned yet" });
    }
    const merged = new Map<string, { id: string | null; label: string; row: Record<string, number> }>();
    for (const r of raw) {
        const { id, label } = labelOf(r.k1, r.k2);
        const key = id ?? `none:${label}`;
        const cur = merged.get(key) ?? { id, label, row: {} };
        for (const k of Object.keys(r)) if (/^(r|ig|s|igs)\d+$/.test(k) || k === "leads") cur.row[k] = (cur.row[k] ?? 0) + n(r[k]);
        merged.set(key, cur);
    }
    const size = (row: Record<string, number>) => row.leads ?? row.r0 ?? 0;
    const all = [...merged.values()].sort((a, b) => size(b.row) - size(a.row) || a.label.localeCompare(b.label));
    const top = all.slice(0, MAX_BREAKDOWN_ROWS).map((m) => toRow(m.id, m.label, m.row));
    const rest = all.slice(MAX_BREAKDOWN_ROWS);
    if (rest.length > 0) {
        const sum: Record<string, number> = {};
        for (const m of rest) for (const [k, v] of Object.entries(m.row)) sum[k] = (sum[k] ?? 0) + v;
        top.push(toRow(null, "Other", sum));
    }
    return { rows: top, truncated: rest.length > 0 };
}

type Cohort = { where: string; params: any[]; stages: TrackedStage[]; ignored: number };

/** Counts every tracked stage for one cohort (scope plus an optional period). */
async function cohortStages(ctx: CrmContext, base: Record<string, unknown>, period: { from: string; to: string; tz: string; anchor: string } | null, ext: Ext): Promise<Cohort> {
    const scope = await buildScope(ctx, { ...base, ...(period ? { funnel: period } : {}) }, false);
    const where = scope.where.join(" AND ");
    const keys = allStageKeys(ext);
    const aggregates = [...keys.flatMap((k, i) => stageAggregates(k, i, ext)), `SUM(t.ign) AS ignored_total`];
    const [rows, people] = await Promise.all([
        query(materialized(`SELECT ${aggregates.join(", ")} FROM (SELECT ${GROUP_KEY} AS gk, ${flagColumnsSql("l", "all", ext)} ${FROM} WHERE ${where}) t`), scope.params) as Promise<any[]>,
        // People: a person reached a stage when ANY of their leads did, so each person's flags are OR-ed (MAX) first and then summed.
        query(
            materialized(`SELECT ${keys.map((_, i) => `SUM(g.p${i}) AS p${i}`).join(", ")} FROM (
                SELECT ${keys.map((k, i) => `MAX(${reachedFlag(k, "t", ext)}) AS p${i}`).join(", ")}
                  FROM (SELECT ${GROUP_KEY} AS gk, ${flagColumnsSql("l", "direct", ext)} ${FROM} WHERE ${where}) t GROUP BY t.gk) g`),
            scope.params,
        ) as Promise<any[]>,
    ]);
    const row: Record<string, unknown> = { ...(rows[0] ?? {}), ...(people[0] ?? {}) };
    return { where, params: scope.params, stages: buildStages(row, ext), ignored: n(row.ignored_total) };
}

export function compareStage(cur: TrackedStage, prev: TrackedStage): StageComparison {
    const comparable = !!(cur.step && prev.step && cur.step.rate !== null && prev.step.rate !== null && cur.step.denominator >= DIRECTIONAL_BELOW && prev.step.denominator >= DIRECTIONAL_BELOW);
    return {
        reached: prev.reached,
        step: prev.step,
        overall: prev.overall,
        comparable,
        delta_points: comparable ? Math.round((cur.step!.rate! - prev.step!.rate!) * 1000) / 10 : null,
    };
}

export async function runFunnel(ctx: CrmContext, input: FunnelInput, now = new Date()): Promise<FunnelResult> {
    const tz = input.tz || "UTC";
    if (!isValidTimeZone(tz)) throw badRequest("tz must be an IANA time zone such as Europe/Berlin");
    const anchor = input.anchor ?? "contacted_in_period";
    if (!(FUNNEL_ANCHORS as readonly string[]).includes(anchor)) throw badRequest("anchor must be contacted_in_period or added_in_period");
    const breakdown = input.breakdown ?? "none";
    if (!(BREAKDOWNS as readonly string[]).includes(breakdown)) throw badRequest("breakdown must be campaign, lead_sheet, account, actor or none");
    const trend = input.trend ?? "none";
    if (trend !== "none" && !(BUCKETS as readonly string[]).includes(trend)) throw badRequest("trend must be day, week, month or none");
    const compare = input.compare ?? "none";
    if (!(COMPARES as readonly string[]).includes(compare)) throw badRequest("compare must be none or previous_period");
    if (!!input.from !== !!input.to) throw badRequest("from and to go together");
    if (compare === "previous_period" && !input.from) throw badRequest("Comparing with the previous period needs a period");
    const bounds = input.from && input.to ? periodBounds(input.from, input.to, tz) : null;

    const base = {
        ...(input.scope?.campaign_id ? { campaign_id: input.scope.campaign_id } : {}),
        ...(input.scope?.lead_sheet_id ? { lead_sheet_ids: [input.scope.lead_sheet_id] } : {}),
    };
    const tracked = (await getAvailability(ctx.workspaceId)).tracked;
    // the cohort (anchor inside the period) and the scope go through the same builders the drill-down list uses
    const period = bounds ? { anchor, from: input.from!, to: input.to!, tz } : null;
    const main = await cohortStages(ctx, base, period, tracked);
    const prevPeriod = compare === "previous_period" ? previousPeriod(input.from!, input.to!) : null;
    const wantTimes = input.times !== false;

    const [undated, dims, durations, since, details, prev, trendResult] = await Promise.all([
        bounds
            ? (async () => {
                // leads of the selection with no date for the anchor: in no period (reported, never silently dropped)
                const all = await buildScope(ctx, base, false);
                const r = (await query(`SELECT COUNT(*) AS c ${FROM} WHERE ${all.where.join(" AND ")} AND ${anchorSql(anchor as FunnelAnchor)} IS NULL`, all.params)) as any[];
                return n(r[0]?.c);
            })()
            : Promise.resolve(0),
        breakdown === "none" ? Promise.resolve(null) : breakdownRows(ctx, breakdown as Exclude<Breakdown, "none">, main.where, main.params, tracked),
        wantTimes ? loadDurations(ctx.workspaceId, main.where, main.params, tracked) : Promise.resolve(null),
        trackingSince(ctx.workspaceId).catch(() => ({}) as Record<string, string>),
        tracked.length ? loadDetails(ctx.workspaceId, main.where, main.params, tracked) : Promise.resolve({} as Record<string, Record<string, unknown>>),
        prevPeriod ? cohortStages(ctx, base, { anchor, from: prevPeriod.from, to: prevPeriod.to, tz }, tracked) : Promise.resolve(null),
        trend === "none"
            ? Promise.resolve(null)
            : (() => {
                const span = input.from && input.to ? { from: input.from, to: input.to } : defaultTrendPeriod(trend as Bucket, tz, now);
                return runTrend(ctx, base, { bucket: trend as Bucket, ...span, tz, anchor: anchor as FunnelAnchor }, tracked, now);
            })(),
    ]);

    const times = durations ? timeBlocks(durations.byStage, main.stages) : {};
    const prevByKey = new Map(prev?.stages.map((s) => [s.key, s]) ?? []);
    const stages: FunnelStage[] = main.stages.map((s) => ({
        ...s,
        ...(details[s.key] ? { detail: details[s.key] } : {}),
        ...(times[s.key] ? { time_from_parent: times[s.key] } : {}),
        ...(prevByKey.has(s.key) ? { previous: compareStage(s, prevByKey.get(s.key)!) } : {}),
    }));

    const insights: Insight[] = [];
    const leak = biggestLeak(stages.map((s) => ({ key: s.key, label: s.label, reached: s.reached, waiting: s.waiting, ended: s.ended, ignored_not_moved: s.ignored_stopped })));
    if (leak) insights.push(leak);
    const labels = new Map(stages.map((s) => [s.key as string, s.label]));
    const slow = slowestStep(
        stages.filter((s) => s.time_from_parent).map((s) => ({
            from: s.parent!, to: s.key, from_label: labels.get(s.parent!) ?? s.parent!, to_label: s.label,
            n: s.time_from_parent!.n, median_seconds: s.time_from_parent!.median_seconds, p75_seconds: s.time_from_parent!.p75_seconds,
        })),
    );
    if (slow) insights.push(slow);
    if (dims && (dims.rows.length > 0) && (breakdown === "campaign" || breakdown === "lead_sheet")) {
        const best = bestGroup(
            dims.rows.map((r) => ({ id: r.id, label: r.label, numerator: r.stages.replied?.step?.numerator ?? 0, denominator: r.stages.replied?.step?.denominator ?? 0 })),
            breakdown,
        );
        if (best) insights.push(best);
    }

    const trackedKeys = new Set(stages.map((s) => s.key as string));
    return {
        meta: {
            unit: "lead",
            tz,
            anchor,
            from: input.from ?? null,
            to: input.to ?? null,
            bounds_utc: bounds ? { from: bounds.from.toISOString(), to: bounds.to.toISOString() } : null,
            generated_at: new Date().toISOString(),
            scope: { campaign_id: input.scope?.campaign_id ?? null, lead_sheet_id: input.scope?.lead_sheet_id ?? null },
            excluded: { ignored: main.ignored, undated },
            total_leads: main.stages[0]?.reached ?? 0,
            previous: prevPeriod && prev ? { ...prevPeriod, total_leads: prev.stages[0]?.reached ?? 0 } : null,
            tracking_since: since,
            times_truncated: durations?.truncated ?? false,
        },
        stages: [...stages, ...EXT_STAGES.filter((e) => !trackedKeys.has(e.key)).map((e) => ({ key: e.key, label: e.label, tracked: false as const, reason: e.reason }))],
        breakdown: dims ? { dimension: breakdown as Exclude<Breakdown, "none">, rows: dims.rows, truncated: dims.truncated } : null,
        trend: trendResult,
        insights,
    };
}

/** The default period of the UI (last 30 days ending today in the viewer's zone), exposed for tests and the legacy endpoint. */
export function defaultPeriod(tz: string, now = new Date()): { from: string; to: string } {
    const to = localDate(now, tz);
    const from = localDate(new Date(now.getTime() - 29 * 86_400_000), tz);
    return { from, to };
}
