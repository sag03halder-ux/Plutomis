/**
 * Small statistics for the funnel: percentiles of durations, the summary a "time between stages" cell shows, and the Wilson
 * score interval used to say whether one group is clearly ahead of another. Pure functions.
 */
import { COUNTS_ONLY_BELOW, DIRECTIONAL_BELOW } from "./rates.js";

/** The p-th percentile (0 to 1) of an ASCENDING list by linear interpolation between the two nearest ranks. Null for an empty list. */
export function percentile(sortedAsc: readonly number[], p: number): number | null {
    const n = sortedAsc.length;
    if (n === 0) return null;
    if (n === 1) return sortedAsc[0]!;
    const pos = Math.min(Math.max(p, 0), 1) * (n - 1);
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return sortedAsc[lo]! + (sortedAsc[hi]! - sortedAsc[lo]!) * (pos - lo);
}

export type DurationSummary = {
    /** Leads with both exact events. */
    n: number;
    /** Null under 5 samples (counts only) and when there are none. */
    median_seconds: number | null;
    p75_seconds: number | null;
    directional: boolean;
    counts_only: boolean;
};

/** Seconds between two stages for a set of leads. Under 5 samples no number is given; under 20 it is marked directional. */
export function summarizeDurations(secondsList: readonly number[]): DurationSummary {
    const sorted = [...secondsList].filter((s) => Number.isFinite(s) && s >= 0).sort((a, b) => a - b);
    const n = sorted.length;
    const counts_only = n < COUNTS_ONLY_BELOW;
    return {
        n,
        median_seconds: counts_only ? null : percentile(sorted, 0.5),
        p75_seconds: counts_only ? null : percentile(sorted, 0.75),
        directional: n < DIRECTIONAL_BELOW,
        counts_only,
    };
}

/** The 95 percent Wilson score interval of k successes in n trials. Null when n is 0. */
export function wilson(k: number, n: number, z = 1.96): { low: number; high: number } | null {
    if (n <= 0) return null;
    const p = Math.min(Math.max(k, 0), n) / n;
    const z2 = z * z;
    const denom = 1 + z2 / n;
    const centre = (p + z2 / (2 * n)) / denom;
    const margin = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
    return { low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}
