/**
 * Runs a saved (or draft) funnel definition exactly like the built-in funnel (phase F4).
 *
 * Same building blocks as funnel.service.ts: the selection (workspace, campaign or lead sheet, hidden people, cohort period) comes
 * from buildScope of the Outreach service; the lead evidence and dead ends from the per-lead flag columns of stages.ts; counts are
 * conditional sums over one materialized derived table; rates go through makeRate (counts first, directional under 20, counts only
 * under 5); times come from EXACT events only; insights are the built-in ones. What differs is the chain: a lead is at step k when
 * it passes steps 0..k (custom-chain.ts), and each step is a built-in stage, a set of safe rules, or both.
 *
 * Honesty rules carried over: a step the workspace cannot track yet is listed as "not tracked yet" and left out of the chain (never
 * zero); `implied` counts leads reached only through a later stage; `moved_on` is null for the last step; ignored leads stay counted
 * where they stopped but are left out of the denominators of the steps they never reached; time between two steps exists only
 * when both are built-in stages with exact events, and says how many leads it is based on.
 *
 * Result shape = the built-in FunnelResult, so the same screens can show it: stages in definition order (key `step_<index>`, the
 * built-in stage key in `stage` when the step has one), breakdown rows keyed by step, no trend.
 */
import { query } from "@plutomis/db";
import { badRequest, type CrmContext } from "../crm/common.js";
import { FROM, GROUP_KEY, buildScope } from "../crm/outreach.service.js";
import { getAvailability } from "./availability.js";
import { allRules, availableSteps, chainFlag, compileSteps, nextAvailable, ruleColumns, type CompiledStep } from "./custom-chain.js";
import type { Definition } from "./definition.js";
import {
    BREAKDOWN_COLUMNS, BREAKDOWNS, COMPARES, compareStage, foldBreakdown, type Breakdown, type BreakdownRow, type FunnelInput, type FunnelResult, type Insight, type StageComparison,
} from "./funnel.service.js";
import { biggestLeak, slowestStep } from "./insights.js";
import { isValidTimeZone, localDate, periodBounds, previousPeriod, shiftDate } from "./period.js";
import { makeRate, type Rate } from "./rates.js";
import { resolveRefs, type Refs, type Rule } from "./rules.js";
import { materialized } from "./stage-counts.js";
import { summarizeDurations } from "./stats.js";
import {
    EXT_STAGES, STAGE_KEYS, TRACKED_STAGES, anchorSql, flagColumnsSql, isBaseStage, ownFlagName, FUNNEL_ANCHORS,
    type AnyStageKey, type Ext, type FunnelAnchor,
} from "./stages.js";
import { TIMES_ROW_LIMIT, trackingSince, type TimeBlock } from "./times.service.js";

const n = (v: unknown) => Number(v) || 0;
const HINTS = new Map<string, string>([...TRACKED_STAGES, ...EXT_STAGES].map((s) => [s.key, s.hint]));

export type CustomRunInput = FunnelInput & {
    /** Fill what the request leaves out (scope, anchor, period) from the definition's defaults. */
    defaults?: boolean;
};

export type CustomStage = {
    index: number;
    key: string;
    /** The built-in stage of the step, if it has one. */
    stage: string | null;
    kind: "stage" | "rules" | "stage_rules";
    label: string;
    hint: string;
    tracked: true;
    parent: string | null;
    reached: number;
    people: number;
    implied: number;
    inferred: number;
    quality: "exact" | "inferred";
    moved_on: number | null;
    waiting: number;
    ended: number;
    ignored_excluded: number;
    ignored_stopped: number;
    /** Against the previous available step (the first step: against every lead of the selection). */
    step: Rate;
    /** Against every lead of the selection. */
    overall: Rate;
    time_from_parent?: TimeBlock;
    previous?: StageComparison;
};
export type CustomUntracked = { index: number; key: string; stage: string | null; kind: "stage" | "rules" | "stage_rules"; label: string; tracked: false; reason: string };

export type CustomFunnelResult = Omit<FunnelResult, "stages" | "meta" | "trend"> & {
    meta: Omit<FunnelResult["meta"], "unit"> & { unit: "lead"; mode: "custom"; funnel: { id: string | null; name: string; version: number | null }; unavailable_steps: number };
    stages: Array<CustomStage | CustomUntracked>;
    trend: null;
};

type Cohort = { where: string; params: any[]; stages: CustomStage[]; total: number; ignored: number };

const kindOf = (s: CompiledStep, hasRules: boolean): CustomStage["kind"] => (s.stage ? (hasRules ? "stage_rules" : "stage") : "rules");

async function runCohort(
    ctx: CrmContext, base: Record<string, unknown>, period: { from: string; to: string; tz: string; anchor: string } | null, steps: CompiledStep[], ext: Ext,
): Promise<Cohort> {
    const scope = await buildScope(ctx, { ...base, ...(period ? { funnel: period } : {}) }, false);
    const where = scope.where.join(" AND ");
    const avail = availableSteps(steps);
    const rc = ruleColumns(steps);
    const aggs = ["COUNT(*) AS total", "SUM(t.ign) AS ignored_total"];
    avail.forEach((s, i) => {
        const chain = chainFlag(steps, ext, s.index);
        const next = nextAvailable(steps, s.index);
        const nextChain = next === null ? null : chainFlag(steps, ext, next);
        const own = s.stage ? ownFlagName(s.stage) : null;
        const recorded = !s.stage ? "1" : isBaseStage(s.stage) ? `t.c${STAGE_KEYS.indexOf(s.stage)}` : `t.${own}`;
        aggs.push(
            `SUM(${chain}) AS r${i}`,
            `SUM(${chain} AND NOT ${own ? `t.${own}` : "1"}) AS imp${i}`,
            `SUM(${chain} AND NOT ${recorded}) AS inf${i}`,
            `SUM(${chain} AND ${nextChain ? `NOT ${nextChain}` : "1"} AND t.dead) AS e${i}`,
            `SUM(${chain} AND ${nextChain ? `NOT ${nextChain}` : "1"} AND NOT t.dead) AS w${i}`,
            `SUM(t.ign AND NOT ${chain}) AS ig${i}`,
            `SUM(t.ign AND ${chain}${nextChain ? ` AND NOT ${nextChain}` : ""}) AS ignm${i}`,
        );
        if (nextChain) aggs.push(`SUM(${chain} AND ${nextChain}) AS m${i}`);
    });
    const cols = [flagColumnsSql("l", "all", ext), rc.sql].filter(Boolean).join(", ");
    // People: a person reached a step when ANY of their leads did. One pass computes the per-lead flags once; window functions OR each
    // person's chain flags (MAX over the group) and mark one row per person (rn = 1), so the people counts need no second scan of the leads.
    const personCols = avail.map((s, i) => `MAX(${chainFlag(steps, ext, s.index, "t0")}) OVER (PARTITION BY t0.gk) AS pm${i}`);
    const inner = `SELECT t0.*${personCols.length ? `, ${personCols.join(", ")}` : ""}, ROW_NUMBER() OVER (PARTITION BY t0.gk ORDER BY t0.rid) AS rn
                     FROM (SELECT l.id AS rid, ${GROUP_KEY} AS gk, ${cols} ${FROM} WHERE ${where}) t0`;
    avail.forEach((_, i) => aggs.push(`SUM(CASE WHEN t.rn = 1 THEN t.pm${i} ELSE 0 END) AS p${i}`));
    const rows = (await query(materialized(`SELECT ${aggs.join(", ")} FROM (${inner}) t`), [...rc.params, ...scope.params])) as any[];
    const people: any[] = [{}];
    const row: Record<string, unknown> = { ...(rows[0] ?? {}), ...(people[0] ?? {}) };
    const total = n(row.total);
    const stages: CustomStage[] = avail.map((s, i) => {
        const reached = n(row[`r${i}`]);
        const inferred = n(row[`inf${i}`]);
        const ig = n(row[`ig${i}`]);
        const hasRules = !!s.rules;
        const next = nextAvailable(steps, s.index);
        const prevIg = i === 0 ? 0 : n(row[`ig${i - 1}`]);
        const prevReached = i === 0 ? total : n(row[`r${i - 1}`]);
        const overall = makeRate(reached, total - ig);
        return {
            index: s.index,
            key: `step_${s.index}`,
            stage: s.stage,
            kind: kindOf(s, hasRules),
            label: s.label,
            hint: s.stage ? `${HINTS.get(s.stage) ?? ""}${hasRules ? ", and the rules of this step" : ""}` : "Leads that match the rules of this step",
            tracked: true as const,
            parent: i === 0 ? null : `step_${avail[i - 1]!.index}`,
            reached,
            people: n(row[`p${i}`]),
            implied: n(row[`imp${i}`]),
            inferred,
            quality: inferred > 0 ? ("inferred" as const) : ("exact" as const),
            moved_on: next === null ? null : n(row[`m${i}`]),
            waiting: n(row[`w${i}`]),
            ended: n(row[`e${i}`]),
            ignored_excluded: ig,
            ignored_stopped: n(row[`ignm${i}`]),
            step: i === 0 ? overall : makeRate(reached, prevReached - (ig - prevIg)),
            overall,
        };
    });
    return { where, params: [...rc.params, ...scope.params], stages, total, ignored: n(row.ignored_total) };
}

/** Time between two consecutive available steps that are both built-in stages, from exact events of the leads that passed the later step. */
async function stepDurations(ctx: CrmContext, cohort: Cohort, steps: CompiledStep[], ext: Ext): Promise<{ byIndex: Map<number, number[]>; truncated: boolean }> {
    const avail = availableSteps(steps);
    const pairs = avail.flatMap((s, i) => (i > 0 && s.stage && avail[i - 1]!.stage && avail[i - 1]!.stage !== s.stage ? [{ s, p: avail[i - 1]! }] : []));
    const byIndex = new Map<number, number[]>();
    if (pairs.length === 0) return { byIndex, truncated: false };
    const stages = [...new Set(avail.flatMap((s) => (s.stage ? [s.stage] : [])))] as AnyStageKey[];
    const rc = ruleColumns(steps);
    const pivot = stages
        .map((k, i) => `MIN(CASE WHEN x.stage = '${k}'${k === "deal_won" ? " AND dl.id IS NOT NULL" : ""} THEN TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', x.occurred_at) DIV 1000 END) AS e${i}`)
        .join(", ");
    const cols = [flagColumnsSql("l", "all", ext), rc.sql].filter(Boolean).join(", ");
    const chains = pairs.map(({ s }) => `${chainFlag(steps, ext, s.index)} AS k${s.index}`).join(", ");
    const rows = (await query(
        materialized(`SELECT s.*, ev.* FROM (SELECT t.id AS sid, ${chains} FROM (SELECT l.id, ${cols} ${FROM} WHERE ${cohort.where}
                  AND l.id IN (SELECT y.lead_id FROM lead_stage_events y WHERE y.workspace_id = ? AND y.quality = 'exact' AND y.stage IN (${stages.map((k) => `'${k}'`).join(",")}) GROUP BY y.lead_id HAVING COUNT(DISTINCT y.stage) >= 2)) t) s
           JOIN (SELECT x.lead_id, ${pivot}
                   FROM lead_stage_events x
                   LEFT JOIN deals dl ON dl.workspace_id = x.workspace_id AND dl.id = x.step_ref AND dl.status = 'won' AND x.stage = 'deal_won'
                  WHERE x.workspace_id = ? AND x.quality = 'exact' AND x.stage IN (${stages.map((k) => `'${k}'`).join(",")})
                  GROUP BY x.lead_id HAVING COUNT(DISTINCT x.stage) >= 2) ev ON ev.lead_id = s.sid
          LIMIT ${TIMES_ROW_LIMIT + 1}`),
        [...cohort.params, ctx.workspaceId, ctx.workspaceId],
    )) as any[];
    const truncated = rows.length > TIMES_ROW_LIMIT;
    for (const { s, p } of pairs) {
        const a = stages.indexOf(p.stage as AnyStageKey);
        const b = stages.indexOf(s.stage as AnyStageKey);
        const list: number[] = [];
        for (const r of rows.slice(0, TIMES_ROW_LIMIT)) {
            if (!n(r[`k${s.index}`])) continue;
            const from = r[`e${a}`];
            const to = r[`e${b}`];
            if (from === null || from === undefined || to === null || to === undefined) continue;
            const ms = n(to) - n(from);
            if (ms >= 0) list.push(ms / 1000);
        }
        byIndex.set(s.index, list);
    }
    return { byIndex, truncated };
}

async function breakdown(ctx: CrmContext, dimension: Exclude<Breakdown, "none">, cohort: Cohort, steps: CompiledStep[], ext: Ext): Promise<{ rows: BreakdownRow[]; truncated: boolean }> {
    const avail = availableSteps(steps);
    const rc = ruleColumns(steps);
    const aggs = ["COUNT(*) AS leads", ...avail.flatMap((s, i) => {
        const chain = chainFlag(steps, ext, s.index);
        return [`SUM(${chain}) AS r${i}`, `SUM(t.ign AND NOT ${chain}) AS ig${i}`];
    })];
    const cols = [flagColumnsSql("l", "all", ext), rc.sql].filter(Boolean).join(", ");
    const raw = (await query(
        materialized(`SELECT t.k1, t.k2, ${aggs.join(", ")} FROM (SELECT ${BREAKDOWN_COLUMNS[dimension]}, ${cols} ${FROM} WHERE ${cohort.where}) t GROUP BY t.k1, t.k2`),
        cohort.params,
    )) as any[];
    return foldBreakdown(ctx, dimension, raw, (id, label, row) => {
        const leads = row.leads ?? 0;
        const stages: BreakdownRow["stages"] = {};
        avail.forEach((s, i) => {
            const reached = row[`r${i}`] ?? 0;
            const ig = row[`ig${i}`] ?? 0;
            stages[`step_${s.index}`] = {
                reached,
                step: i === 0 ? makeRate(reached, leads - ig) : makeRate(reached, (row[`r${i - 1}`] ?? 0) - (ig - (row[`ig${i - 1}`] ?? 0))),
            };
        });
        return { id, label, leads, stages };
    });
}

export type RunMeta = { id: string | null; name: string; version: number | null };

/**
 * Runs a validated definition. `refs` are the resolved ids of its rules (resolveRefs). Request fields win over the definition's
 * defaults, which apply only with `input.defaults`.
 */
export async function runDefinition(ctx: CrmContext, def: Definition, refs: Refs, funnel: RunMeta, input: CustomRunInput, now = new Date()): Promise<CustomFunnelResult> {
    const tz = input.tz || "UTC";
    if (!isValidTimeZone(tz)) throw badRequest("tz must be an IANA time zone such as Europe/Berlin");
    const anchor = input.anchor ?? (input.defaults ? def.anchor : "contacted_in_period");
    if (!(FUNNEL_ANCHORS as readonly string[]).includes(anchor)) throw badRequest("anchor must be contacted_in_period or added_in_period");
    const dimension = input.breakdown ?? "none";
    if (!(BREAKDOWNS as readonly string[]).includes(dimension)) throw badRequest("breakdown must be campaign, lead_sheet, account, actor or none");
    const compare = input.compare ?? "none";
    if (!(COMPARES as readonly string[]).includes(compare)) throw badRequest("compare must be none or previous_period");
    if (!!input.from !== !!input.to) throw badRequest("from and to go together");
    let from = input.from;
    let to = input.to;
    if (!from && input.defaults && def.period.kind === "last_days") {
        to = localDate(now, tz);
        from = shiftDate(to, -(def.period.days - 1));
    }
    if (compare === "previous_period" && !from) throw badRequest("Comparing with the previous period needs a period");
    const bounds = from && to ? periodBounds(from, to, tz) : null;
    const scopeIn = input.scope ?? (input.defaults ? def.scope : undefined);
    const campaign_id = scopeIn?.campaign_id;
    const lead_sheet_id = campaign_id ? undefined : scopeIn?.lead_sheet_id;
    const base = { ...(campaign_id ? { campaign_id } : {}), ...(lead_sheet_id ? { lead_sheet_ids: [lead_sheet_id] } : {}) };

    const ext = (await getAvailability(ctx.workspaceId)).tracked;
    const steps = compileSteps(def, refs, ext, "l");
    const avail = availableSteps(steps);
    const period = bounds ? { anchor, from: from!, to: to!, tz } : null;
    const main = await runCohort(ctx, base, period, steps, ext);
    const prevPeriod = compare === "previous_period" ? previousPeriod(from!, to!) : null;
    const wantTimes = input.times !== false;

    const [undated, dims, durations, since, prev] = await Promise.all([
        bounds
            ? (async () => {
                  // leads of the selection with no date for the anchor: in no period (reported, never silently dropped)
                  const all = await buildScope(ctx, base, false);
                  const r = (await query(`SELECT COUNT(*) AS c ${FROM} WHERE ${all.where.join(" AND ")} AND ${anchorSql(anchor as FunnelAnchor)} IS NULL`, all.params)) as any[];
                  return n(r[0]?.c);
              })()
            : Promise.resolve(0),
        dimension === "none" || avail.length === 0 ? Promise.resolve(null) : breakdown(ctx, dimension as Exclude<Breakdown, "none">, main, steps, ext),
        wantTimes ? stepDurations(ctx, main, steps, ext) : Promise.resolve(null),
        trackingSince(ctx.workspaceId).catch(() => ({}) as Record<string, string>),
        prevPeriod ? runCohort(ctx, base, { anchor, from: prevPeriod.from, to: prevPeriod.to, tz }, steps, ext) : Promise.resolve(null),
    ]);

    const prevByIndex = new Map(prev?.stages.map((s) => [s.index, s]) ?? []);
    const stages: CustomStage[] = main.stages.map((s) => {
        const list = durations?.byIndex.get(s.index);
        const out: CustomStage = { ...s };
        if (list) {
            const parentIndex = Number(s.parent!.slice(5));
            out.time_from_parent = { from: `step_${parentIndex}`, ...summarizeDurations(list), coverage: { n: list.length, of: s.reached } };
        }
        const p = prevByIndex.get(s.index);
        if (p) out.previous = compareStage(s as any, p as any);
        return out;
    });

    const insights: Insight[] = [];
    const leakInputs = stages.map((s) => ({ key: s.key, label: s.label, reached: s.reached, waiting: s.waiting, ended: s.ended, ignored_not_moved: s.ignored_stopped }));
    // the built-in funnel's first step is "lead imported", whose step to the next is queue time; a funnel that starts elsewhere gets a
    // stand-in so its first real step is looked at (index 0 of the list is never read as the "from" stage)
    if (stages[0] && stages[0].stage !== "added") leakInputs.unshift({ key: "cohort", label: "Every lead", reached: main.total, waiting: 0, ended: 0, ignored_not_moved: 0 });
    const leak = biggestLeak(leakInputs);
    if (leak) insights.push(leak);
    const byKey = new Map(stages.map((s) => [s.key, s]));
    const slow = slowestStep(
        stages.filter((s) => s.time_from_parent).map((s) => {
            const p = byKey.get(s.parent!)!;
            return {
                from: p.stage ?? p.key, to: s.stage ?? s.key, from_label: p.label, to_label: s.label,
                n: s.time_from_parent!.n, median_seconds: s.time_from_parent!.median_seconds, p75_seconds: s.time_from_parent!.p75_seconds,
            };
        }),
    );
    if (slow) insights.push(slow);

    const unavailable: CustomUntracked[] = steps
        .filter((s) => !s.available)
        .map((s) => ({ index: s.index, key: `step_${s.index}`, stage: s.stage, kind: kindOf(s, def.steps[s.index]!.rules.length > 0), label: s.label, tracked: false as const, reason: s.reason ?? "Not tracked yet" }));
    const all = [...stages, ...unavailable].sort((a, b) => a.index - b.index);

    return {
        meta: {
            unit: "lead",
            mode: "custom",
            funnel,
            unavailable_steps: unavailable.length,
            tz,
            anchor,
            from: from ?? null,
            to: to ?? null,
            bounds_utc: bounds ? { from: bounds.from.toISOString(), to: bounds.to.toISOString() } : null,
            generated_at: new Date().toISOString(),
            scope: { campaign_id: campaign_id ?? null, lead_sheet_id: lead_sheet_id ?? null },
            excluded: { ignored: main.ignored, undated },
            total_leads: main.total,
            previous: prevPeriod && prev ? { ...prevPeriod, total_leads: prev.total } : null,
            tracking_since: since,
            times_truncated: durations?.truncated ?? false,
        },
        stages: all,
        breakdown: dims ? { dimension: dimension as Exclude<Breakdown, "none">, rows: dims.rows, truncated: dims.truncated } : null,
        trend: null,
        insights,
    };
}

/** Validates the ids a definition's rules and default scope name (404 when foreign or missing) and returns the resolved references. */
export async function resolveDefinition(ctx: CrmContext, def: Definition): Promise<Refs> {
    return resolveRefs(ctx.workspaceId, allRules(def) as Rule[]);
}

