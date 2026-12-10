/**
 * A saved funnel's steps compiled to SQL (phase F4), in the two shapes the rest of the funnel code needs:
 *
 *   inline   `chainSql` and `stepStateSql`: boolean expressions on a lead alias with bound parameters. The Outreach drill-down
 *            (lead-scope.ts) and the real-database tests use them, exactly like stateSql of the built-in funnel.
 *   flags    `ruleColumns` and `chainFlag`: each step's rules become one column x<N> of the per-lead derived table (evaluated once
 *            per lead), and the counts combine the flag columns. The same idea as stages.ts flagColumnsSql, and for the same
 *            reason: evaluating rules once per lead instead of once per aggregate keeps the funnel fast.
 *
 * The two are written from the same rule text and the same stage builders, and the tests compare both against each other and an
 * independent JS oracle, so a bar and the list behind it cannot disagree.
 *
 * Semantics: a lead is at step k when it passes steps 0..k, where passing a step means reached(stage) (the built-in "this stage or
 * any later one" reading, with the workspace's tracked event stages) AND the step's rules. A step whose stage this workspace does
 * not track yet (qualified, meeting, deal) is UNAVAILABLE: it is left out of the chain and reported as "not tracked yet", never as
 * zero. moved on = passes the next available step; ended and waiting split the rest by the lead's dead-end status.
 */
import { badRequest } from "../crm/common.js";
import type { Definition } from "./definition.js";
import { stepLabel } from "./definition.js";
import { compileRules, type Refs, type Rule, type Sql } from "./rules.js";
import {
    EXT_STAGES, FUNNEL_STATES, isBaseStage, isDeadEndSql, normalizeExt, reachedFlag, reachedSql,
    type AnyStageKey, type Ext, type ExtKey, type FunnelState,
} from "./stages.js";

export type CompiledStep = {
    index: number;
    label: string;
    stage: AnyStageKey | null;
    available: boolean;
    reason: string | null;
    rules: Sql | null;
};

/** Every rule of a definition, for resolving the ids they name. */
export const allRules = (def: Definition): Rule[] => def.steps.flatMap((s) => s.rules as Rule[]);

/** Compiles the steps for a lead alias. Steps whose stage the workspace does not track are marked unavailable and not compiled. */
export function compileSteps(def: Definition, refs: Refs, ext: Ext, alias: string): CompiledStep[] {
    const tracked = normalizeExt(ext);
    return def.steps.map((step, index) => {
        const stage = (step.stage as AnyStageKey | undefined) ?? null;
        const available = !stage || isBaseStage(stage) || tracked.includes(stage as ExtKey);
        const base = { index, label: stepLabel(step, index), stage, available, reason: available ? null : EXT_STAGES.find((e) => e.key === stage)!.reason };
        if (!available) return { ...base, rules: null };
        const previous = index > 0 ? ((def.steps[index - 1]!.stage as AnyStageKey | undefined) ?? undefined) : undefined;
        return { ...base, rules: compileRules(step.rules as Rule[], step.match, { alias, refs, stage: stage ?? undefined, previousStage: previous }) };
    });
}

export const availableSteps = (steps: CompiledStep[]) => steps.filter((s) => s.available);

/** The position (in the definition) of the next available step after `k`, or null. */
export function nextAvailable(steps: CompiledStep[], k: number): number | null {
    for (let j = k + 1; j < steps.length; j++) if (steps[j]!.available) return j;
    return null;
}

function requireAvailable(steps: CompiledStep[], k: number): CompiledStep {
    const step = steps[k];
    if (!step) throw badRequest("The funnel has no such step");
    if (!step.available) throw badRequest(`${step.label} is not tracked yet`);
    return step;
}

// ---------------------------------------------------------------------------------------------- inline

/** Passing steps 0..k, on the lead alias the steps were compiled for. Parameters come in textual order. */
export function chainSql(steps: CompiledStep[], ext: Ext, k: number, a: string): Sql {
    const parts: string[] = [];
    const params: Sql["params"] = [];
    for (const step of steps.slice(0, k + 1)) {
        if (!step.available) continue;
        if (step.stage && step.stage !== "added") parts.push(reachedSql(step.stage, a, ext));
        if (step.rules) {
            parts.push(step.rules.sql);
            params.push(...step.rules.params);
        }
    }
    return { sql: parts.length ? `(${parts.join(" AND ")})` : "1", params };
}

/**
 * A step and a state as a lead condition (the drill-down uses this, as the built-in funnel uses stateSql):
 *   reached   passes the step
 *   moved_on  passes the step and the next available one (400 when there is none)
 *   ended     passes the step, not the next one, and the lead's status is a dead end
 *   waiting   passes the step, not the next one, and is not a dead end
 */
export function stepStateSql(steps: CompiledStep[], ext: Ext, k: number, state: FunnelState, a: string): Sql {
    if (!(FUNNEL_STATES as readonly string[]).includes(state)) throw badRequest("state must be reached, moved_on, waiting or ended");
    const step = requireAvailable(steps, k);
    const reached = chainSql(steps, ext, k, a);
    if (state === "reached") return reached;
    const next = nextAvailable(steps, k);
    if (state === "moved_on") {
        if (next === null) throw badRequest(`Nothing after ${step.label} is tracked yet, so "moved on" is not available`);
        const moved = chainSql(steps, ext, next, a);
        return { sql: `(${reached.sql} AND ${moved.sql})`, params: [...reached.params, ...moved.params] };
    }
    const dead = state === "ended" ? isDeadEndSql(a) : `NOT ${isDeadEndSql(a)}`;
    if (next === null) return { sql: `(${reached.sql} AND ${dead})`, params: reached.params };
    const moved = chainSql(steps, ext, next, a);
    return { sql: `(${reached.sql} AND NOT ${moved.sql} AND ${dead})`, params: [...reached.params, ...moved.params] };
}

// ---------------------------------------------------------------------------------------------- flags

/** The per-lead columns of the rules: `(<rules>) AS x<N>`, and their parameters in column order. */
export function ruleColumns(steps: CompiledStep[]): { sql: string; params: Sql["params"] } {
    const cols: string[] = [];
    const params: Sql["params"] = [];
    for (const step of steps) {
        if (!step.available || !step.rules) continue;
        cols.push(`${step.rules.sql} AS x${step.index}`);
        params.push(...step.rules.params);
    }
    return { sql: cols.join(", "), params };
}

/** Passing steps 0..k over the flag columns of alias t (the stage flags of stages.ts and the x columns). */
export function chainFlag(steps: CompiledStep[], ext: Ext, k: number, t = "t"): string {
    const parts: string[] = [];
    for (const step of steps.slice(0, k + 1)) {
        if (!step.available) continue;
        if (step.stage && step.stage !== "added") parts.push(reachedFlag(step.stage, t, ext));
        if (step.rules) parts.push(`${t}.x${step.index}`);
    }
    return parts.length ? `(${parts.join(" AND ")})` : "1";
}
