/**
 * Alerts and opportunities of the proactive Pluto (migration 71): the registry of alert types with their switches and thresholds, the validation of the
 * settings, and the pure rules (sample sizes, rate comparison, cooldown). The rules are deterministic and honest about small samples, the same way the funnel
 * is: under 5 people only counts are shown (never an alert), under 20 the result is directional (a bigger change is needed and the alert says so).
 *
 * An alert never acts. It is a "Needs you" row with a link to the screen that fixes it, and at most one bell notification per fingerprint per cooldown.
 */

export const COUNTS_ONLY_BELOW = 5;
export const DIRECTIONAL_BELOW = 20;

export const ALERT_TYPES = [
    "reply_rate_drop", "accept_rate_drop", "campaign_stalled", "sender_account_problem", "replies_waiting_long", "interested_no_meeting", "meetings_need_outcome",
    "brain_check_high", "opportunity", "unanswered_question",
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

export type ParamSpec = { key: string; label: string; unit: string; min: number; max: number; default: number };
export type AlertSpec = {
    type: AlertType;
    label: string;
    description: string;
    kind: "alert" | "opportunity";
    default_enabled: boolean;
    params: ParamSpec[];
    /** the Today list already has a row for this (stalled campaigns, broken accounts, meetings without outcome, Brain check): the alert is a notification and a briefing item, not a second row */
    has_today_row?: boolean;
};

export const ALERT_SPECS: Record<AlertType, AlertSpec> = {
    reply_rate_drop: {
        type: "reply_rate_drop", kind: "alert", default_enabled: true, label: "Reply rate dropped", description: "The reply rate of the last 14 days is lower than the 14 days before, with enough people in both periods.",
        params: [{ key: "min_drop_points", label: "Smallest drop to flag", unit: "points", min: 1, max: 50, default: 5 }],
    },
    accept_rate_drop: {
        type: "accept_rate_drop", kind: "alert", default_enabled: true, label: "Acceptance rate dropped", description: "The share of connection requests that were accepted fell compared with the 14 days before.",
        params: [{ key: "min_drop_points", label: "Smallest drop to flag", unit: "points", min: 1, max: 50, default: 5 }],
    },
    campaign_stalled: {
        type: "campaign_stalled", kind: "alert", default_enabled: true, has_today_row: true, label: "Campaign stalled", description: "A running campaign has people still to contact and has not moved for some days.",
        params: [{ key: "stall_days", label: "No movement for", unit: "days", min: 2, max: 30, default: 3 }],
    },
    sender_account_problem: {
        type: "sender_account_problem", kind: "alert", default_enabled: true, has_today_row: true, label: "Sender account problem", description: "A LinkedIn account that campaigns send from needs reconnecting.", params: [],
    },
    replies_waiting_long: {
        type: "replies_waiting_long", kind: "alert", default_enabled: true, label: "Replies waiting for a person", description: "People who replied are still waiting for an answer after more than the hours below.",
        params: [{ key: "after_hours", label: "Waiting longer than", unit: "hours", min: 4, max: 168, default: 24 }],
    },
    interested_no_meeting: {
        type: "interested_no_meeting", kind: "alert", default_enabled: true, label: "Interested but no meeting offered", description: "The reply bot marked a lead as qualified and no meeting was offered or booked after the hours below.",
        params: [{ key: "after_hours", label: "No meeting after", unit: "hours", min: 12, max: 336, default: 48 }],
    },
    meetings_need_outcome: {
        type: "meetings_need_outcome", kind: "alert", default_enabled: true, has_today_row: true, label: "Meetings need an outcome", description: "Meetings ended and nobody marked them held, no show or rescheduled, so the funnel is missing them.",
        params: [{ key: "after_hours", label: "Ended more than", unit: "hours", min: 1, max: 168, default: 24 }],
    },
    brain_check_high: {
        type: "brain_check_high", kind: "alert", default_enabled: true, has_today_row: true, label: "High priority Brain check findings", description: "Your setup disagrees with your SOP or red lines (already a row on Today).", params: [],
    },
    opportunity: {
        type: "opportunity", kind: "opportunity", default_enabled: true, label: "A clearly better campaign, list or template", description: "One campaign, lead list or template gets clearly more replies than the rest, with enough people to be sure.",
        params: [{ key: "min_lift_points", label: "Smallest lead over the rest", unit: "points", min: 2, max: 50, default: 5 }],
    },
    unanswered_question: {
        type: "unanswered_question", kind: "opportunity", default_enabled: true, label: "A question many leads ask that no SOP answers", description: "From the Brain check coverage gaps: add the answer to your SOP or bot knowledge.",
        params: [{ key: "min_asked", label: "Asked at least", unit: "times", min: 3, max: 50, default: 5 }],
    },
};

export const COOLDOWN_HOURS = { min: 6, max: 720, default: 72 } as const;

export type TypeConfig = { enabled: boolean } & Record<string, number | boolean>;
export type AlertConfig = { cooldown_hours: number; types: Record<AlertType, TypeConfig> };

export const defaultAlertConfig = (): AlertConfig => ({
    cooldown_hours: COOLDOWN_HOURS.default,
    types: Object.fromEntries(ALERT_TYPES.map((t) => [t, { enabled: ALERT_SPECS[t].default_enabled, ...Object.fromEntries(ALERT_SPECS[t].params.map((p) => [p.key, p.default])) }])) as Record<AlertType, TypeConfig>,
});

const parseJson = (v: unknown): any => {
    if (v == null || v === "") return null;
    if (typeof v !== "string") return v;
    try {
        return JSON.parse(v);
    } catch {
        return null;
    }
};

/** Stored JSON to a complete config. A missing or out-of-range value falls back to the default (a stored value can never exceed the registry range). */
export function readAlertConfig(raw: unknown): AlertConfig {
    const out = defaultAlertConfig();
    const stored = parseJson(raw);
    if (!stored || typeof stored !== "object") return out;
    if (Number.isInteger(stored.cooldown_hours) && stored.cooldown_hours >= COOLDOWN_HOURS.min && stored.cooldown_hours <= COOLDOWN_HOURS.max) out.cooldown_hours = stored.cooldown_hours;
    for (const t of ALERT_TYPES) {
        const s = stored.types?.[t];
        if (!s || typeof s !== "object") continue;
        if (typeof s.enabled === "boolean") out.types[t]!.enabled = s.enabled;
        for (const p of ALERT_SPECS[t].params) if (Number.isInteger(s[p.key]) && s[p.key] >= p.min && s[p.key] <= p.max) out.types[t]![p.key] = s[p.key];
    }
    return out;
}

export type Violation = { field: string; message: string };

/** A settings patch from the screen: { cooldown_hours?, types?: { <type>: { enabled?, <param>? } } }. Every value must be inside the registry range. */
export function checkAlertPatch(raw: any): { ok: true; patch: { cooldown_hours?: number; types: Partial<Record<AlertType, Record<string, number | boolean>>> } } | { ok: false; violations: Violation[] } {
    const violations: Violation[] = [];
    const patch: { cooldown_hours?: number; types: Partial<Record<AlertType, Record<string, number | boolean>>> } = { types: {} };
    for (const k of Object.keys(raw ?? {})) if (!["cooldown_hours", "types"].includes(k)) violations.push({ field: k, message: `${k} is not a setting you can change` });
    if (raw?.cooldown_hours !== undefined) {
        if (!Number.isInteger(raw.cooldown_hours) || raw.cooldown_hours < COOLDOWN_HOURS.min || raw.cooldown_hours > COOLDOWN_HOURS.max) violations.push({ field: "cooldown_hours", message: `cooldown_hours is a whole number from ${COOLDOWN_HOURS.min} to ${COOLDOWN_HOURS.max}` });
        else patch.cooldown_hours = raw.cooldown_hours;
    }
    if (raw?.types !== undefined) {
        if (!raw.types || typeof raw.types !== "object" || Array.isArray(raw.types)) violations.push({ field: "types", message: "types is an object keyed by alert type" });
        else {
            for (const [type, v] of Object.entries<any>(raw.types)) {
                const spec = ALERT_SPECS[type as AlertType];
                if (!spec) { violations.push({ field: `types.${type}`, message: `${type} is not an alert type` }); continue; }
                if (!v || typeof v !== "object") { violations.push({ field: `types.${type}`, message: "must be an object" }); continue; }
                const clean: Record<string, number | boolean> = {};
                for (const [k, val] of Object.entries(v)) {
                    if (k === "enabled") {
                        if (typeof val !== "boolean") violations.push({ field: `types.${type}.enabled`, message: "enabled is true or false" });
                        else clean.enabled = val;
                        continue;
                    }
                    const p = spec.params.find((x) => x.key === k);
                    if (!p) { violations.push({ field: `types.${type}.${k}`, message: `${k} is not a threshold of ${spec.label}` }); continue; }
                    if (!Number.isInteger(val) || (val as number) < p.min || (val as number) > p.max) violations.push({ field: `types.${type}.${k}`, message: `${p.label} is a whole number of ${p.unit} from ${p.min} to ${p.max}` });
                    else clean[k] = val as number;
                }
                patch.types[type as AlertType] = clean;
            }
        }
    }
    return violations.length ? { ok: false, violations } : { ok: true, patch };
}

export function mergeAlertConfig(current: AlertConfig, patch: { cooldown_hours?: number; types: Partial<Record<AlertType, Record<string, number | boolean>>> }): AlertConfig {
    const next: AlertConfig = { cooldown_hours: patch.cooldown_hours ?? current.cooldown_hours, types: { ...current.types } };
    for (const [t, v] of Object.entries(patch.types)) next.types[t as AlertType] = { ...next.types[t as AlertType]!, ...v } as TypeConfig;
    return next;
}

// ---- rules --------------------------------------------------------------------------------------------------------------------------

export type Sample = { num: number; den: number };
const rate = (s: Sample) => (s.den > 0 ? s.num / s.den : 0);

export type RateComparison =
    | { state: "counts_only"; delta_points: null; reason: string }
    | { state: "steady"; delta_points: number; directional: boolean }
    | { state: "dropped"; delta_points: number; directional: boolean };

/**
 * Did a rate drop? Under 5 people in either period the answer is "counts only": no alert is ever made from it. With 5 to 19 the drop must be at least twice the
 * threshold and the alert is marked directional. With 20 or more in both periods the drop must reach the threshold.
 */
export function compareRates(cur: Sample, prev: Sample, minDropPoints: number): RateComparison {
    if (cur.den < COUNTS_ONLY_BELOW || prev.den < COUNTS_ONLY_BELOW) return { state: "counts_only", delta_points: null, reason: `Fewer than ${COUNTS_ONLY_BELOW} people in a period: only counts are shown, no rate.` };
    const delta = Math.round((rate(cur) - rate(prev)) * 1000) / 10;
    const directional = cur.den < DIRECTIONAL_BELOW || prev.den < DIRECTIONAL_BELOW;
    const needed = directional ? minDropPoints * 2 : minDropPoints;
    return -delta >= needed ? { state: "dropped", delta_points: delta, directional } : { state: "steady", delta_points: delta, directional };
}

/** Wilson lower bound of a proportion (95%). */
export function wilsonLow(k: number, n: number, z = 1.96): number {
    if (n <= 0) return 0;
    const p = k / n;
    const d = 1 + (z * z) / n;
    const c = p + (z * z) / (2 * n);
    const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
    return Math.max(0, (c - m) / d);
}

/**
 * Is a group clearly better than the rest? Only with 20 or more people in the group and in the rest (never directional: an opportunity needs a firm sample),
 * a lead of at least `minLiftPoints`, and the group's Wilson lower bound above the rest's rate, so luck on a small count does not pass.
 */
export function clearlyHigher(group: Sample, rest: Sample, minLiftPoints: number): { yes: boolean; lift_points: number } {
    const lift = Math.round((rate(group) - rate(rest)) * 1000) / 10;
    const enough = group.den >= DIRECTIONAL_BELOW && rest.den >= DIRECTIONAL_BELOW && group.num >= 3;
    return { yes: enough && lift >= minLiftPoints && wilsonLow(group.num, group.den) > rate(rest), lift_points: lift };
}

export const alertFingerprint = (type: AlertType, subject: string, period: string) => `${type}:${subject}:${period}`.slice(0, 190);

/** The cooldown: a fingerprint that was notified before is not notified again until `cooldownHours` have passed. A cleared and returned alert keeps its row. */
export function shouldNotify(lastNotifiedAt: Date | string | null | undefined, now: Date, cooldownHours: number): boolean {
    if (!lastNotifiedAt) return true;
    const t = new Date(lastNotifiedAt as any).getTime();
    if (Number.isNaN(t)) return true;
    return now.getTime() - t >= cooldownHours * 3_600_000;
}

export type AlertSeverity = "danger" | "warning" | "info";
export type FoundAlert = {
    type: AlertType;
    fingerprint: string;
    severity: AlertSeverity;
    title: string;
    detail: string;
    href: string;
    action_label: string;
    evidence: { label: string; value: number };
    /** the sample behind a rate (so the screen can say "directional" or show the counts) */
    sample?: { num: number; den: number; directional: boolean } | null;
    /** people who should hear about it besides owners and admins: the owner of the account, the host of the meeting */
    also_users?: string[];
    /** a request the person can send to Pluto to act on it (a plan or a draft, never a send) */
    copilot_prompt?: string | null;
};
