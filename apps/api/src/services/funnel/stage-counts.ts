/**
 * The per-stage numbers of a funnel: the SQL aggregates over the per-lead flag columns (stages.ts flagColumnsSql) and the
 * code that turns one aggregate row into stages. Shared by the funnel, its previous period, its trend buckets and its
 * breakdown rows, so every place computes a stage the same way.
 *
 * Row columns, for the stage at position i of the tracked list:
 *   r reached   imp implied   inf inferred   e ended   w waiting   m moved on   ig ignored that did not reach
 *   ignm ignored that reached and stopped   p people (added by the caller)
 *   s, igs (event stages only) reached AND reached the parent stage, and ignored ones that reached the parent but not this
 * Lead stages are nested, so their step conversion is reached(k) of reached(k-1). The event stages are not (a lead can book
 * without being marked qualified), so theirs is measured against their PARENT stage and only counts leads that reached it.
 */
import { makeRate, type Rate } from "./rates.js";
import {
    EXT_STAGES, TRACKED_STAGES, allStageKeys, isBaseStage, movedOnFlag, ownFlagName, parentOf, reachedFlag, stateFlag,
    type AnyStageKey, type Ext, type ExtKey,
} from "./stages.js";

export type TrackedStage = {
    key: AnyStageKey;
    label: string;
    hint: string;
    tracked: true;
    /** The stage this one is measured against: the one before it, or for the bot and booking stages their parent. */
    parent: string | null;
    /** Leads that reached this stage or any later one. */
    reached: number;
    /** The same as distinct people (a lead with no person counts as one). */
    people: number;
    /** Leads counted only through a later stage (no direct evidence for this one). */
    implied: number;
    /** Leads counted without this stage's own exact date (implied ones, status only, fallback dates). */
    inferred: number;
    quality: "exact" | "inferred";
    /** Reached a later stage; null when no later stage is tracked yet. */
    moved_on: number | null;
    waiting: number;
    ended: number;
    /** Ignored leads that did NOT reach this stage and are left out of its conversion denominators. */
    ignored_excluded: number;
    /** Ignored leads that reached this stage and stopped there (left out of the drop-off). */
    ignored_stopped: number;
    step: Rate | null;
    overall: Rate | null;
    /** Event stages: leads that reached the stage without having reached the parent (a booking without a reply). */
    outside_parent?: number;
    /** Extra facts of a stage: meeting sources and no-shows, deal value. */
    detail?: Record<string, unknown>;
};

const n = (v: unknown) => Number(v) || 0;

/**
 * The flag columns live in a derived table so each lead's evidence (dates, statuses and, for the bot, booking and deal stages,
 * event lookups) is evaluated ONCE per row. MariaDB merges a derived table into the query that reads it by default, which would
 * evaluate every flag again for every aggregate (hundreds of times per lead with the event stages on: 14 seconds at 12,000
 * leads instead of well under one). This statement prefix keeps the derived table materialized.
 */
export const materialized = (sql: string) => `SET STATEMENT optimizer_switch='derived_merge=off' FOR ${sql}`;

/** The aggregates of one stage over the flag columns of the derived table `t` (see stages.ts flagColumnsSql). */
export function stageAggregates(key: AnyStageKey, i: number, ext: Ext): string[] {
    const reached = reachedFlag(key, "t", ext);
    const own = ownFlagName(key);
    const moved = movedOnFlag(key, "t", ext);
    const out = [
        `SUM(${reached}) AS r${i}`,
        `SUM(${reached} AND NOT ${own ? `t.${own}` : "1"}) AS imp${i}`,
        // a lead stage is exact when its own date column is present (c); an event stage's events are exact by construction
        `SUM(${reached} AND NOT ${isBaseStage(key) ? `t.c${TRACKED_STAGES.findIndex((s) => s.key === key)}` : `t.${own}`}) AS inf${i}`,
        `SUM(${stateFlag(key, "ended", "t", ext)}) AS e${i}`,
        `SUM(${stateFlag(key, "waiting", "t", ext)}) AS w${i}`,
        `SUM(t.ign AND NOT ${reached}) AS ig${i}`,
        `SUM(t.ign AND ${reached}${moved ? ` AND NOT ${moved}` : ""}) AS ignm${i}`,
    ];
    if (moved) out.push(`SUM(${stateFlag(key, "moved_on", "t", ext)}) AS m${i}`);
    if (!isBaseStage(key)) {
        const parent = reachedFlag(parentOf(key), "t", ext);
        out.push(`SUM(${reached} AND ${parent}) AS s${i}`, `SUM(t.ign AND ${parent} AND NOT ${reached}) AS igs${i}`);
    }
    return out;
}

/** Only what a breakdown row or a trend bucket needs: reached, ignored-not-reached and, for event stages, the parent figures. */
export function slimAggregates(key: AnyStageKey, i: number, ext: Ext): string[] {
    const reached = reachedFlag(key, "t", ext);
    const out = [`SUM(${reached}) AS r${i}`, `SUM(t.ign AND NOT ${reached}) AS ig${i}`];
    if (!isBaseStage(key)) {
        const parent = reachedFlag(parentOf(key), "t", ext);
        out.push(`SUM(${reached} AND ${parent}) AS s${i}`, `SUM(t.ign AND ${parent} AND NOT ${reached}) AS igs${i}`);
    }
    return out;
}

/** The step conversion of the stage at position i from a row of (at least) the slim aggregates. Null for the first stage. */
export function stepRate(row: Record<string, unknown>, i: number, keys: AnyStageKey[]): Rate | null {
    if (i === 0) return null;
    const key = keys[i]!;
    if (isBaseStage(key)) return makeRate(n(row[`r${i}`]), n(row[`r${i - 1}`]) - (n(row[`ig${i}`]) - n(row[`ig${i - 1}`])));
    const pi = keys.indexOf(parentOf(key as ExtKey));
    return makeRate(n(row[`s${i}`]), n(row[`r${pi}`]) - n(row[`igs${i}`]));
}

const DEFS = new Map<string, { label: string; hint: string }>([...TRACKED_STAGES, ...EXT_STAGES].map((d) => [d.key, { label: d.label, hint: d.hint }]));

export function buildStages(row: Record<string, unknown>, ext: Ext = []): TrackedStage[] {
    const keys = allStageKeys(ext);
    const first = n(row.r0);
    return keys.map((key, i) => {
        const def = DEFS.get(key)!;
        const reached = n(row[`r${i}`]);
        const inferred = n(row[`inf${i}`]);
        const ignoredOut = n(row[`ig${i}`]);
        const base = isBaseStage(key);
        const stage: TrackedStage = {
            key,
            label: def.label,
            hint: def.hint,
            tracked: true,
            parent: i === 0 ? null : base ? keys[i - 1]! : parentOf(key as ExtKey),
            reached,
            people: n(row[`p${i}`]),
            implied: n(row[`imp${i}`]),
            inferred,
            quality: inferred > 0 ? "inferred" : "exact",
            moved_on: movedOnFlag(key, "t", ext) === null ? null : n(row[`m${i}`]),
            waiting: n(row[`w${i}`]),
            ended: n(row[`e${i}`]),
            ignored_excluded: ignoredOut,
            ignored_stopped: n(row[`ignm${i}`]),
            step: stepRate(row, i, keys),
            overall: i === 0 ? null : makeRate(reached, first - ignoredOut),
        };
        if (!base) stage.outside_parent = Math.max(0, reached - n(row[`s${i}`]));
        return stage;
    });
}
