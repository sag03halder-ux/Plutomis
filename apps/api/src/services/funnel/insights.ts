/**
 * Insights: the "biggest leak", the "slowest step" and the "best campaign or lead sheet". The largest drop-off between two tracked stages, with the sample size. Pure function of
 * the stage numbers, so it is easy to test and the same on the campaign tab and the workspace page.
 *
 * Rules:
 *   - Pairs start at "profile viewed": the step from "lead imported" is mostly leads waiting in the queue behind the daily
 *     caps, not a leak.
 *   - The drop-off of a pair is the leads that reached the earlier stage and did not move on (waiting + ended). Ignored
 *     leads are left out, as in the conversion rates.
 *   - Pairs with a sample under DIRECTIONAL_BELOW are only chosen when no larger sample has a drop-off, and are marked
 *     directional.
 *   - Nothing is returned when there is no drop-off, or when every pair has fewer than 5 leads.
 */
import { COUNTS_ONLY_BELOW, DIRECTIONAL_BELOW } from "./rates.js";
import { wilson } from "./stats.js";

export type LeakInput = { key: string; label: string; reached: number; waiting: number; ended: number; ignored_not_moved: number };
export type BiggestLeak = {
    kind: "biggest_leak";
    from_stage: string;
    to_stage: string;
    from_label: string;
    to_label: string;
    /** Leads that reached the earlier stage, ignored ones left out. */
    sample: number;
    lost: number;
    waiting: number;
    ended: number;
    directional: boolean;
};

export function biggestLeak(stages: LeakInput[]): BiggestLeak | null {
    let best: BiggestLeak | null = null;
    for (let i = 1; i < stages.length - 1; i++) {
        const from = stages[i]!;
        const to = stages[i + 1]!;
        const ignored = from.ignored_not_moved;
        const sample = from.reached - ignored;
        const lost = from.waiting + from.ended - ignored;
        if (sample < COUNTS_ONLY_BELOW || lost <= 0) continue;
        const candidate: BiggestLeak = {
            kind: "biggest_leak",
            from_stage: from.key,
            to_stage: to.key,
            from_label: from.label,
            to_label: to.label,
            sample,
            lost,
            waiting: from.waiting,
            ended: Math.max(0, from.ended - ignored),
            directional: sample < DIRECTIONAL_BELOW,
        };
        const better = !best || (best.directional && !candidate.directional) || (best.directional === candidate.directional && candidate.lost > best.lost);
        if (better) best = candidate;
    }
    return best;
}

// ---------------------------------------------------------------------------------------------- slowest step

export type TimeStepInput = { from: string; to: string; from_label: string; to_label: string; n: number; median_seconds: number | null; p75_seconds: number | null };
export type SlowestStep = {
    kind: "slowest_step";
    from_stage: string;
    to_stage: string;
    from_label: string;
    to_label: string;
    median_seconds: number;
    p75_seconds: number | null;
    n: number;
    directional: boolean;
    /** Who the time is spent waiting for: the lead answering or accepting, the meeting date, or us. */
    waits_on: "lead" | "us" | "schedule";
};

const WAITS_ON: Record<string, SlowestStep["waits_on"]> = { accepted: "lead", replied: "lead", meeting_booked: "lead", meeting_held: "schedule" };

/**
 * The step with the longest median time between two stages, from exact events only.
 *   - the step from "lead imported" is queue time behind the daily caps, not a slow step, so it is never chosen;
 *   - a step needs 5 leads with both exact times (no median is given under 5);
 *   - a step with 20 or more is preferred; a smaller one is chosen only when no larger one exists, and is marked directional.
 */
export function slowestStep(steps: TimeStepInput[]): SlowestStep | null {
    let best: SlowestStep | null = null;
    for (const s of steps) {
        if (s.from === "added" || s.n < COUNTS_ONLY_BELOW || s.median_seconds === null) continue;
        const candidate: SlowestStep = {
            kind: "slowest_step",
            from_stage: s.from,
            to_stage: s.to,
            from_label: s.from_label,
            to_label: s.to_label,
            median_seconds: s.median_seconds,
            p75_seconds: s.p75_seconds,
            n: s.n,
            directional: s.n < DIRECTIONAL_BELOW,
            waits_on: WAITS_ON[s.to] ?? "us",
        };
        const better = !best || (best.directional && !candidate.directional) || (best.directional === candidate.directional && candidate.median_seconds > best.median_seconds);
        if (better) best = candidate;
    }
    return best;
}

// ---------------------------------------------------------------------------------------------- best campaign or lead sheet

export type GroupInput = { id: string | null; label: string; numerator: number; denominator: number };
export type BestGroup = {
    kind: "best_group";
    dimension: string;
    metric: "reply_rate";
    id: string | null;
    label: string;
    numerator: number;
    denominator: number;
    rate: number;
    runner_up: { label: string; numerator: number; denominator: number; rate: number } | null;
    /** The 95 percent intervals of the best group and the runner up do not overlap, and both have 20 or more leads. */
    clear: boolean;
    directional: boolean;
};

/**
 * The group (campaign or lead sheet) with the best reply rate among the leads that were messaged. Groups under 5 leads are not
 * compared at all; with fewer than two comparable groups nothing is claimed. It is called "clear" only when both samples are
 * 20 or more and the Wilson intervals do not overlap; otherwise it is shown as ahead but not clearly, and directional under 20.
 */
export function bestGroup(rows: GroupInput[], dimension: string): BestGroup | null {
    const ranked = rows
        .filter((r) => r.id !== null && r.denominator >= COUNTS_ONLY_BELOW)
        .map((r) => ({ ...r, rate: r.numerator / r.denominator }))
        .sort((a, b) => b.rate - a.rate || b.denominator - a.denominator);
    if (ranked.length < 2 || ranked[0]!.rate === 0) return null;
    const [top, next] = ranked as [(typeof ranked)[number], (typeof ranked)[number]];
    const a = wilson(top.numerator, top.denominator)!;
    const b = wilson(next.numerator, next.denominator)!;
    return {
        kind: "best_group",
        dimension,
        metric: "reply_rate",
        id: top.id,
        label: top.label,
        numerator: top.numerator,
        denominator: top.denominator,
        rate: top.rate,
        runner_up: { label: next.label, numerator: next.numerator, denominator: next.denominator, rate: next.rate },
        clear: top.denominator >= DIRECTIONAL_BELOW && next.denominator >= DIRECTIONAL_BELOW && a.low > b.high,
        directional: top.denominator < DIRECTIONAL_BELOW,
    };
}
