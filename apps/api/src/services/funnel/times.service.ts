/**
 * Time between stages, from EXACT events only (research/funnel-view.md 2.6), plus the facts about the event stages
 * (meeting sources, no-shows, deal value) and when each stage started being tracked.
 *
 * For a stage and the stage it is measured against (its parent), the duration of a lead is the time between its two exact
 * events, counted when both exist and the later one is not before the earlier one. Median and 75th percentile are computed in
 * Node from the durations (linear interpolation). Honesty rules:
 *   - the answer says how many leads it is based on (`n`) and how many leads reached the stage (`coverage.of`), so a median
 *     over a few leads that have exact times is visible as such;
 *   - under 5 leads no number is given, under 20 it is directional, and with no exact events at all `n` is 0;
 *   - bound and inferred events never enter (a "last reply" date is not a first reply time);
 *   - it only measures leads that DID get to the stage (survivor bias); the waiting counts sit next to it.
 * Every statement filters by workspace_id first and reads only the leads of the selection (same scope SQL as the counts).
 */
import { query } from "@plutomis/db";
import { FROM } from "../crm/outreach.service.js";
import { summarizeDurations, type DurationSummary } from "./stats.js";
import { allStageKeys, isBaseStage, parentOf, type AnyStageKey, type Ext, type ExtKey } from "./stages.js";
import type { TrackedStage } from "./stage-counts.js";

export const TIMES_ROW_LIMIT = 200_000;
const n = (v: unknown) => Number(v) || 0;

export type TimeBlock = DurationSummary & {
    /** The stage the time is measured from. */
    from: string;
    /** Leads with both exact times, of the leads that reached the stage. */
    coverage: { n: number; of: number };
};

const parentKey = (keys: AnyStageKey[], i: number): AnyStageKey => (isBaseStage(keys[i]!) ? keys[i - 1]! : parentOf(keys[i] as ExtKey));

/** The durations in seconds per stage (keyed by the destination stage), for the leads of `where`. Rows beyond the limit are cut and reported. */
export async function loadDurations(workspaceId: string, where: string, params: any[], ext: Ext): Promise<{ byStage: Record<string, number[]>; truncated: boolean }> {
    const keys = allStageKeys(ext);
    // one pass over the workspace's exact events pivots them into one row per lead (the first exact time of each stage); a deal counts
    // only while it is still won. That row is joined to the leads of the selection, so the cost does not grow with the number of stages.
    const pivot = keys
        .map((k, i) => `MIN(CASE WHEN x.stage = '${k}'${k === "deal_won" ? " AND dl.id IS NOT NULL" : ""} THEN TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', x.occurred_at) DIV 1000 END) AS e${i}`)
        .join(", ");
    const rows = (await query(
        `SELECT ev.* FROM (SELECT l.id ${FROM} WHERE ${where}) t
           JOIN (SELECT x.lead_id, ${pivot}
                   FROM lead_stage_events x
                   LEFT JOIN deals dl ON dl.workspace_id = x.workspace_id AND dl.id = x.step_ref AND dl.status = 'won' AND x.stage = 'deal_won'
                  WHERE x.workspace_id = ? AND x.quality = 'exact' AND x.stage IN (${keys.map((k) => `'${k}'`).join(",")})
                  GROUP BY x.lead_id HAVING COUNT(DISTINCT x.stage) >= 2) ev ON ev.lead_id = t.id
          LIMIT ${TIMES_ROW_LIMIT + 1}`,
        [...params, workspaceId],
    )) as any[];
    const truncated = rows.length > TIMES_ROW_LIMIT;
    const byStage: Record<string, number[]> = {};
    keys.forEach((k, i) => {
        if (i === 0) return;
        const pi = keys.indexOf(parentKey(keys, i));
        const list: number[] = [];
        for (const r of rows.slice(0, TIMES_ROW_LIMIT)) {
            const a = r[`e${pi}`];
            const b = r[`e${i}`];
            if (a === null || a === undefined || b === null || b === undefined) continue;
            const ms = n(b) - n(a);
            if (ms >= 0) list.push(ms / 1000);
        }
        byStage[k] = list;
    });
    return { byStage, truncated };
}

/** The time block of every stage after the first, with coverage against the stage's reached count. */
export function timeBlocks(byStage: Record<string, number[]>, stages: TrackedStage[]): Record<string, TimeBlock> {
    const out: Record<string, TimeBlock> = {};
    for (const s of stages) {
        if (!s.parent) continue;
        const durations = byStage[s.key] ?? [];
        out[s.key] = { from: s.parent, ...summarizeDurations(durations), coverage: { n: durations.length, of: s.reached } };
    }
    return out;
}

/** When each stage's exact events start in this workspace (the date a time figure can be trusted from). */
export async function trackingSince(workspaceId: string): Promise<Record<string, string>> {
    const rows = (await query(
        `SELECT stage, MIN(occurred_at) AS since FROM lead_stage_events WHERE workspace_id = ? AND quality = 'exact' GROUP BY stage`,
        [workspaceId],
    )) as any[];
    return Object.fromEntries(rows.map((r) => [r.stage, new Date(r.since).toISOString()]));
}

/** Meeting sources, no-shows, cancellations and won deal value of the leads in the selection. Fixed statements, bound parameters. */
export async function loadDetails(workspaceId: string, where: string, params: any[], ext: Ext): Promise<Record<string, Record<string, unknown>>> {
    const out: Record<string, Record<string, unknown>> = {};
    const scoped = `JOIN (SELECT l.id ${FROM} WHERE ${where}) s ON s.id = x.lead_id`;
    if (ext.includes("meeting_booked")) {
        const [sources, sides] = await Promise.all([
            query(`SELECT COALESCE(x.step_ref, 'unknown') AS ref, COUNT(DISTINCT x.lead_id) AS c FROM lead_stage_events x ${scoped} WHERE x.workspace_id = ? AND x.stage = 'meeting_booked' GROUP BY ref`, [...params, workspaceId]) as Promise<any[]>,
            query(`SELECT x.stage, COUNT(DISTINCT x.lead_id) AS c FROM lead_stage_events x ${scoped} WHERE x.workspace_id = ? AND x.stage IN ('meeting_no_show', 'meeting_canceled') GROUP BY x.stage`, [...params, workspaceId]) as Promise<any[]>,
        ]);
        const side = Object.fromEntries(sides.map((r) => [r.stage, n(r.c)]));
        out.meeting_booked = { sources: Object.fromEntries(sources.map((r) => [r.ref, n(r.c)])), canceled: side.meeting_canceled ?? 0 };
        out.meeting_held = { no_show: side.meeting_no_show ?? 0 };
    }
    if (ext.includes("deal_won")) {
        const deals = (await query(
            `SELECT dl.id, dl.currency, dl.value FROM lead_stage_events x JOIN deals dl ON dl.workspace_id = x.workspace_id AND dl.id = x.step_ref AND dl.status = 'won' ${scoped}
              WHERE x.workspace_id = ? AND x.stage = 'deal_won' GROUP BY dl.id, dl.currency, dl.value`,
            [...params, workspaceId],
        )) as any[];
        const byCurrency = new Map<string, { total: number; deals: number }>();
        for (const d of deals) {
            const cur = byCurrency.get(d.currency) ?? { total: 0, deals: 0 };
            cur.total += d.value === null ? 0 : Number(d.value);
            cur.deals += 1;
            byCurrency.set(d.currency, cur);
        }
        // currencies are kept apart and never converted
        out.deal_won = { value: [...byCurrency.entries()].map(([currency, v]) => ({ currency, total: Math.round(v.total * 100) / 100, deals: v.deals })) };
    }
    return out;
}
