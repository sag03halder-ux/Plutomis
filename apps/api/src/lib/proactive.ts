/**
 * The pure rules of the proactive Pluto (migration 71): briefing periods, the cadence a person chose, quiet days, how candidates are ranked and capped,
 * and the plain template that words a briefing when the model is off or the daily budget is used up. Nothing here touches the database or the clock
 * (every function takes `now`), so each rule is tested on its own.
 */

export const BRIEFING_KINDS = ["daily", "weekly"] as const;
export type BriefingKind = (typeof BRIEFING_KINDS)[number];
export const CADENCES = ["off", "daily", "weekly"] as const;
export type Cadence = (typeof CADENCES)[number];

/** "Today I would do these 5 things" and "the three things to change this week". */
export const BRIEFING_CAPS: Record<BriefingKind, number> = { daily: 5, weekly: 3 };

export const DEFAULT_PREFS = { briefing_cadence: "off" as Cadence, briefing_hour: 8, tz: "UTC", quiet_days: [0, 6] as number[], bell: true };

export type UserPrefs = { briefing_cadence: Cadence; briefing_hour: number; tz: string; quiet_days: number[]; bell: boolean; setup_card_closed: boolean };

export function isValidTimeZone(tz: unknown): tz is string {
    if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return false;
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

export type LocalParts = { date: string; hour: number; weekday: number };

/** The calendar date, hour and weekday (0 = Sunday) of `now` in `tz`. Falls back to UTC for a zone the runtime does not know. */
export function localParts(now: Date, tz: string): LocalParts {
    const zone = isValidTimeZone(tz) ? tz : "UTC";
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
    return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) % 24, weekday: weekday < 0 ? 0 : weekday };
}

/** ISO 8601 week of a local date: Monday is the first day, week 1 holds the first Thursday. Returns "2026-W45". */
export function isoWeekKey(date: string): string {
    const [y, m, d] = date.split("-").map(Number) as [number, number, number];
    const t = new Date(Date.UTC(y, m - 1, d));
    const day = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - day);
    const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
    const week = Math.ceil(((t.getTime() - yearStart) / 86_400_000 + 1) / 7);
    return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** The unique key of a briefing: the local date for a daily one, the ISO week for a weekly one. */
export function periodKey(kind: BriefingKind, now: Date, tz: string): string {
    const p = localParts(now, tz);
    return kind === "daily" ? p.date : isoWeekKey(p.date);
}

export function parseQuietDays(raw: unknown): number[] {
    let v: unknown = raw;
    if (typeof raw === "string") {
        try {
            v = JSON.parse(raw);
        } catch {
            v = null;
        }
    }
    if (!Array.isArray(v)) return [];
    return [...new Set(v.filter((n): n is number => Number.isInteger(n) && n >= 0 && n <= 6))].sort();
}

/**
 * Is a briefing of `kind` due for this person right now? It is when the cadence asks for that kind, it is not a quiet day in their zone and their local hour
 * has reached the hour they chose. A weekly briefing comes on the first day of the ISO week that is not quiet (Monday normally), so a quiet Monday
 * moves it to Tuesday instead of skipping the week. Whether one already exists is the database's job (the period key is unique).
 */
export function briefingDue(prefs: Pick<UserPrefs, "briefing_cadence" | "briefing_hour" | "tz" | "quiet_days">, kind: BriefingKind, now: Date): boolean {
    if (prefs.briefing_cadence !== kind) return false;
    const p = localParts(now, prefs.tz);
    if (prefs.quiet_days.includes(p.weekday)) return false;
    return p.hour >= prefs.briefing_hour;
}

// ---- candidates ---------------------------------------------------------------------------------------------------------------------

export const CANDIDATE_KINDS = [
    "account_problem", "campaign_cannot_send", "alert", "replies_waiting", "handoffs", "approvals", "meetings_outcome", "brain_check_high", "playbook_proposals",
    "funnel_change", "opportunity", "setup_step", "other_attention",
] as const;
export type CandidateKind = (typeof CANDIDATE_KINDS)[number];

/** Higher comes first. Broken things that stop sending, then people waiting on a human, then housekeeping, then improvements. */
export const BASE_SCORE: Record<CandidateKind, number> = {
    account_problem: 100, campaign_cannot_send: 95, alert: 85, replies_waiting: 80, handoffs: 78, approvals: 70, meetings_outcome: 65, brain_check_high: 60,
    playbook_proposals: 58, funnel_change: 55, opportunity: 50, setup_step: 40, other_attention: 30,
};

/** What the weekly "three things to change" may hold: things to change, not things to answer today. */
export const WEEKLY_KINDS: ReadonlySet<CandidateKind> = new Set(["campaign_cannot_send", "alert", "brain_check_high", "playbook_proposals", "funnel_change", "opportunity", "setup_step", "account_problem"]);

export type Severity = "danger" | "warning" | "info";
export type Evidence = { label: string; value: number };
export type Candidate = { key: string; kind: CandidateKind; severity: Severity; title: string; detail: string; href: string; evidence: Evidence };
export type BriefingItem = Candidate & { rank: number };

/** The score of a candidate: its kind's base plus up to ten points for how big the evidence is (a log scale, so 200 replies do not drown a broken account). */
export const scoreOf = (c: Candidate): number => BASE_SCORE[c.kind] + Math.min(10, Math.log2(1 + Math.max(0, c.evidence.value)));

/** Ranks, drops duplicates by key, filters for the briefing kind and caps. Deterministic: ties break on the key. */
export function rankCandidates(all: Candidate[], kind: BriefingKind, cap = BRIEFING_CAPS[kind]): BriefingItem[] {
    const seen = new Set<string>();
    const pool = all.filter((c) => {
        if (seen.has(c.key)) return false;
        seen.add(c.key);
        return kind === "daily" || WEEKLY_KINDS.has(c.kind);
    });
    pool.sort((a, b) => scoreOf(b) - scoreOf(a) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return pool.slice(0, Math.max(0, cap)).map((c, i) => ({ ...c, rank: i + 1 }));
}

/** The plain summary: the fallback when the model is off, unavailable or the daily budget is used up. Never names anything that is not in an item. */
export function templateText(kind: BriefingKind, items: Pick<Candidate, "title">[]): string {
    if (items.length === 0) {
        return kind === "daily" ? "Nothing needs you today. No replies, drafts, meetings or broken setups are waiting." : "Nothing stands out this week. Your numbers are steady and nothing needs a change.";
    }
    const n = items.length;
    const lead = kind === "daily" ? `Today I would do ${n === 1 ? "this one thing" : `these ${n} things`}.` : `This week I would change ${n === 1 ? "this one thing" : `these ${n} things`}.`;
    return `${lead} ${items.map((it, i) => `${i + 1}. ${it.title.replace(/[.\s]+$/, "")}.`).join(" ")}`;
}

/** The model may only reword: its text is kept when it is short, has no link and no number that is not in the items. Otherwise the template is used. */
export function acceptModelText(text: string, items: Candidate[]): string | null {
    const t = String(text ?? "").replace(/\s+/g, " ").trim();
    if (t.length < 20 || t.length > 600) return null;
    if (/https?:\/\/|www\.|\[.*\]\(.*\)|<[a-z/][^>]*>/i.test(t)) return null;
    const allowed = new Set<string>();
    for (const it of items) for (const m of `${it.title} ${it.detail} ${it.evidence.value}`.match(/\d+(?:[.,]\d+)?/g) ?? []) allowed.add(m);
    for (const m of t.match(/\d+(?:[.,]\d+)?/g) ?? []) {
        if (!allowed.has(m) && !["1", "2", "3", "4", "5"].includes(m)) return null;
    }
    return t;
}

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** Validates a preferences patch from the settings screen. Returns the cleaned patch or the problems, field by field. */
export function checkPrefsPatch(raw: any): { ok: true; patch: Partial<Omit<UserPrefs, "setup_card_closed">> } | { ok: false; violations: { field: string; message: string }[] } {
    const violations: { field: string; message: string }[] = [];
    const patch: Partial<Omit<UserPrefs, "setup_card_closed">> = {};
    const allowed = ["briefing_cadence", "briefing_hour", "tz", "quiet_days", "bell"];
    for (const k of Object.keys(raw ?? {})) if (!allowed.includes(k)) violations.push({ field: k, message: `${k} is not a setting you can change` });
    if (raw?.briefing_cadence !== undefined) {
        if (!(CADENCES as readonly string[]).includes(raw.briefing_cadence)) violations.push({ field: "briefing_cadence", message: "briefing_cadence is off, daily or weekly" });
        else patch.briefing_cadence = raw.briefing_cadence;
    }
    if (raw?.briefing_hour !== undefined) {
        if (!Number.isInteger(raw.briefing_hour) || raw.briefing_hour < 0 || raw.briefing_hour > 23) violations.push({ field: "briefing_hour", message: "briefing_hour is a whole number from 0 to 23" });
        else patch.briefing_hour = raw.briefing_hour;
    }
    if (raw?.tz !== undefined) {
        if (!isValidTimeZone(raw.tz)) violations.push({ field: "tz", message: "tz must be an IANA time zone such as Europe/Berlin" });
        else patch.tz = raw.tz;
    }
    if (raw?.quiet_days !== undefined) {
        if (!Array.isArray(raw.quiet_days) || raw.quiet_days.some((n: unknown) => !Number.isInteger(n) || (n as number) < 0 || (n as number) > 6) || raw.quiet_days.length > 7) violations.push({ field: "quiet_days", message: "quiet_days is a list of weekday numbers from 0 (Sunday) to 6 (Saturday)" });
        else patch.quiet_days = [...new Set<number>(raw.quiet_days)].sort();
    }
    if (raw?.bell !== undefined) {
        if (typeof raw.bell !== "boolean") violations.push({ field: "bell", message: "bell is true or false" });
        else patch.bell = raw.bell;
    }
    return violations.length ? { ok: false, violations } : { ok: true, patch };
}
