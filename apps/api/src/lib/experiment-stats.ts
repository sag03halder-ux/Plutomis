/**
 * Honest statistics for the A/B experiment tracker (migration 72). Pure: no database. An experiment never controls sending; this file only reads two
 * pairs of counters (successes out of trials per arm) and says what they do and do not show.
 *
 *   state            meaning
 *   not_enough_data  an arm has fewer trials than the minimum sample (default 100): the numbers are shown, nothing is concluded, no winner
 *   directional      the minimum sample is reached but an arm has fewer than 20 successes or fewer than 20 failures, where the normal approximation is not
 *                    reliable: the direction and the interval are shown, no winner
 *   no_clear_difference  enough data and the 95% interval of the difference includes 0: a tie as far as the data can tell
 *   winner           enough data and the interval excludes 0: the better arm is named
 *
 * The interval is Newcombe's hybrid score interval for the difference of two proportions (built on Wilson intervals, sound for small counts); the p value is
 * the pooled two-proportion z test. A winner is never declared under the minimum sample, however large the difference looks.
 */

export type ArmCounts = { trials: number; successes: number };
export type ExperimentState = "not_enough_data" | "directional" | "no_clear_difference" | "winner";
export type ArmStat = { trials: number; successes: number; rate: number | null; ci: [number, number] | null; clamped: boolean };
export type Comparison = {
    state: ExperimentState;
    min_sample: number;
    a: ArmStat;
    b: ArmStat;
    /** rate of B minus rate of A, in percentage points of 0..1 (0.02 = two points) */
    diff: number | null;
    diff_ci: [number, number] | null;
    p_value: number | null;
    /** who is ahead so far (set for directional, no_clear_difference and not_enough_data when both arms have trials); never a winner unless state is winner */
    leader: "A" | "B" | null;
    winner: "A" | "B" | null;
    /** trials still missing before the minimum sample in the smaller arm */
    missing_trials: number;
    notes: string[];
};

export const MIN_EVENTS = 20;
const Z95 = 1.959964;

function wilson(x: number, n: number, z = Z95): [number, number] {
    if (n <= 0) return [0, 1];
    const p = x / n;
    const z2 = z * z;
    const denom = 1 + z2 / n;
    const centre = (p + z2 / (2 * n)) / denom;
    const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
    return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** Standard normal CDF (Abramowitz and Stegun 7.1.26 on erf, accurate to about 1e-7). */
export function normalCdf(x: number): number {
    const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
    return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

const arm = (c: ArmCounts): ArmStat => {
    const trials = Math.max(0, Math.floor(Number(c.trials) || 0));
    const raw = Math.max(0, Math.floor(Number(c.successes) || 0));
    const successes = Math.min(raw, trials);
    return { trials, successes, rate: trials > 0 ? successes / trials : null, ci: trials > 0 ? wilson(successes, trials) : null, clamped: raw > trials };
};

/** Compares arm B against arm A. `minSample` is per arm. */
export function compareArms(aIn: ArmCounts, bIn: ArmCounts, minSample = 100): Comparison {
    const a = arm(aIn);
    const b = arm(bIn);
    const notes: string[] = [];
    if (a.clamped || b.clamped) notes.push("The counters show more successes than attempts for an arm, so they were capped. Check the campaign counters.");
    const smaller = Math.min(a.trials, b.trials);
    const base: Comparison = { state: "not_enough_data", min_sample: minSample, a, b, diff: null, diff_ci: null, p_value: null, leader: null, winner: null, missing_trials: Math.max(0, minSample - smaller), notes };
    if (a.trials === 0 || b.trials === 0) {
        notes.push("Both arms need activity before there is anything to compare.");
        return base;
    }
    const pa = a.rate!;
    const pb = b.rate!;
    const diff = pb - pa;
    const [la, ua] = a.ci!;
    const [lb, ub] = b.ci!;
    const lo = diff - Math.sqrt((pb - lb) ** 2 + (ua - pa) ** 2);
    const hi = diff + Math.sqrt((ub - pb) ** 2 + (pa - la) ** 2);
    const pooled = (a.successes + b.successes) / (a.trials + b.trials);
    const se = Math.sqrt(pooled * (1 - pooled) * (1 / a.trials + 1 / b.trials));
    const z = se > 0 ? diff / se : 0;
    const p = se > 0 ? 2 * (1 - normalCdf(Math.abs(z))) : 1;
    const full: Comparison = { ...base, diff, diff_ci: [lo, hi], p_value: Math.min(1, Math.max(0, p)), leader: diff === 0 ? null : diff > 0 ? "B" : "A" };

    if (smaller < minSample) {
        notes.push(`Not enough data yet: each arm needs at least ${minSample} attempts, and the smaller one has ${smaller}. No winner can be named before that.`);
        return { ...full, state: "not_enough_data" };
    }
    const fewEvents = [a, b].some((s) => s.successes < MIN_EVENTS || s.trials - s.successes < MIN_EVENTS);
    if (fewEvents) {
        notes.push(`Directional only: an arm has fewer than ${MIN_EVENTS} successes or fewer than ${MIN_EVENTS} failures, so the difference could easily be chance.`);
        return { ...full, state: "directional" };
    }
    if (lo > 0 || hi < 0) {
        const winner = diff > 0 ? "B" : "A";
        return { ...full, state: "winner", winner, leader: winner };
    }
    notes.push("The data cannot tell the two texts apart. Keep the current text or let it run longer.");
    return { ...full, state: "no_clear_difference" };
}

export const METRICS = {
    reply_rate: { label: "Reply rate", trials: "messages sent", successes: "replies" },
    acceptance_rate: { label: "Acceptance rate", trials: "connection requests sent", successes: "accepted" },
} as const;
export type MetricKey = keyof typeof METRICS;

export type Counters = { sent: number; accepted: number; messages: number; replies: number };
/** What an arm achieved since it was assigned: the campaign counters now, minus the counters at the moment of assignment. */
export function armCounts(metric: MetricKey, now: Counters, baseline: Counters | null): ArmCounts {
    const base = baseline ?? { sent: 0, accepted: 0, messages: 0, replies: 0 };
    const d = (k: keyof Counters) => Math.max(0, (Number(now[k]) || 0) - (Number(base[k]) || 0));
    return metric === "acceptance_rate" ? { trials: d("sent"), successes: d("accepted") } : { trials: d("messages"), successes: d("replies") };
}

export const percent = (r: number | null, digits = 1) => (r === null ? null : `${(r * 100).toFixed(digits)}%`);
