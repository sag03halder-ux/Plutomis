/**
 * Why a company may be ready to buy right now, from what we already know when we pick a lead: the job it is hiring for, how long it
 * has been open, how fast the company is growing and what the job post says. Pure.
 *
 * The weights are judgment, not measured: they have not been checked against which leads accepted or replied. The outcome insights
 * (lib/icp-insights.ts) are how that gets checked once there is data.
 */

export type SignalKey = "leader_hire" | "many_open_roles" | "fast_growing" | "fresh_posting" | "building_language" | "funding_mention" | "funding_found"
    // the daily sources beyond hiring (2026-11-19): a post about the problem, and someone who knows you starting a new job
    | "pain_post" | "new_role";

export interface BuyingSignal {
    key: SignalKey;
    label: string;
}

export interface SignalInput {
    jobTitle: string | null;
    description: string | null;
    /** How many matching jobs this company had in this run's job pages. */
    openRoles: number;
    growth12m: number | null;
    postedAt: Date | null;
    now: Date;
    /** A funding line found by search (the date is usually unknown, so it only says funding was found), when the search extra is on. */
    fundingEvidence?: string | null;
}

const WEIGHTS: Record<SignalKey, number> = { leader_hire: 2, many_open_roles: 2, fast_growing: 2, fresh_posting: 1, building_language: 2, funding_mention: 2, funding_found: 2, pain_post: 3, new_role: 3 };
const HIGH_AT = 5;
const MEDIUM_AT = 3;
const MANY_ROLES = 3;
const FAST_GROWTH_PERCENT = 20;
const FRESH_DAYS = 7;

const LEADER_TITLE = /(^|[^a-z])(head of|vp|svp|evp|vice president|chief|director|general manager)([^a-z]|$)/i;
const BUILDING = /\b(build(ing)? (out )?(the|a|our|an)\b[^.]{0,40}\b(team|function|department|practice|program)|from (the ground up|scratch)|greenfield|first (dedicated )?(hire|head|sales|marketing|vp)|newly (created|formed|established)|brand[- ]new (role|team|function|department)|new (role|function|department))\b/i;
const FUNDING = /\b(series [a-d]\b|seed (round|funded|stage)|recently (raised|funded)|raised \$?[\d.]+\s?(m|million|b|billion)|venture[- ]backed|funded by)/i;

/** A job's posting time from the shapes LinkedIn gives: an ISO string, or epoch seconds or milliseconds. */
export function parsePostedAt(value: unknown): Date | null {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return new Date(value < 1e11 ? value * 1000 : value);
    if (typeof value === "string" && value.trim()) {
        const t = Date.parse(value);
        return Number.isFinite(t) ? new Date(t) : null;
    }
    return null;
}

export function buyingSignals(input: SignalInput): { signals: BuyingSignal[]; level: "high" | "medium" | "low" } {
    const signals: BuyingSignal[] = [];
    const add = (key: SignalKey, label: string) => signals.push({ key, label });

    if (input.jobTitle && LEADER_TITLE.test(input.jobTitle)) add("leader_hire", `Hiring a leader: ${input.jobTitle}`);
    if (input.openRoles >= MANY_ROLES) add("many_open_roles", `${input.openRoles} open roles in this area`);
    if (typeof input.growth12m === "number" && input.growth12m >= FAST_GROWTH_PERCENT) add("fast_growing", `Headcount +${input.growth12m}% in 12 months`);
    if (input.postedAt) {
        const days = Math.floor((input.now.getTime() - input.postedAt.getTime()) / 86_400_000);
        if (days >= 0 && days <= FRESH_DAYS) add("fresh_posting", days === 0 ? "Posted today" : `Posted ${days} day${days === 1 ? "" : "s"} ago`);
    }
    if (input.description && BUILDING.test(input.description)) add("building_language", "The job post talks about building something new");
    if (input.fundingEvidence) add("funding_found", `Funding found: ${input.fundingEvidence}`);
    else if (input.description && FUNDING.test(input.description)) add("funding_mention", "The job post mentions funding");

    const score = signalScore(signals);
    return { signals, level: score >= HIGH_AT ? "high" : score >= MEDIUM_AT ? "medium" : "low" };
}

/** The weighted sum behind the level. The daily leads run uses it to look at the likeliest buyers first. */
export function signalScore(signals: BuyingSignal[]): number {
    return signals.reduce((sum, s) => sum + WEIGHTS[s.key], 0);
}
