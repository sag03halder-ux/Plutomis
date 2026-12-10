/**
 * Raise v1 investor matching: plain code, no model, no database. Weights and rules are in docs/funding-suite/raise-backend-plan.md section 5
 * (from docs/funding-suite/plan.md section 2.2):
 *
 *   stage 25 (hard filter) + sector 25 (actual portfolio beats stated) + cheque 15 + geography 10 + recent activity 15 + openness 10
 *
 * A signal is KNOWN or UNKNOWN. An unknown signal is left out of both the points and the denominator, so missing data never counts as a miss;
 * "signals_used" tells the founder how many of the six the score rests on. Reasons and warnings are template sentences built from the data
 * (no em dashes). Warnings never change the score.
 *
 * Thin data is capped (docs/funding-suite/matching-paging-plan.md section 2.4): the fit on the known signals is multiplied by the square root of the
 * share of the total weight that is known, so 100 needs all six signals known and perfect, and "strong" needs at least 4 known signals.
 */
import { SECTOR_LABELS, STAGE_LABELS, csv } from "../fundraising/funds.service.js";
import { STAGES, normalizeKey } from "../fundraising-portfolio/vocab.js";

export const WEIGHTS = { stage: 25, sector: 25, cheque: 15, geography: 10, activity: 15, openness: 10 } as const;
export type SignalKey = keyof typeof WEIGHTS;
export const SIGNAL_KEYS = Object.keys(WEIGHTS) as SignalKey[];
export const TOTAL_WEIGHT = SIGNAL_KEYS.reduce((sum, k) => sum + WEIGHTS[k], 0);
export const TIER_STRONG = 75;
export const TIER_GOOD = 55;
/** A "strong" tier needs this many known signals (a thin record never looks like a sure thing). */
export const STRONG_MIN_SIGNALS = 4;
/** Bump when the scorer or its tiers change: saved scores of an older version are scored again (see scores.service.ts). */
export const ALGO_VERSION = "2";
/** Labelled portfolio deals needed before the actual portfolio is trusted over what the fund states. */
export const MIN_LABELLED_DEALS = 3;
/** Share of the portfolio in the founder's sectors that counts as a full sector fit. */
export const FULL_SECTOR_SHARE = 0.2;

export type Tier = "strong" | "good" | "stretch";

export interface MatchProfile {
    round_stage: string | null;
    sectors: string[];
    target_usd: number | null;
    min_cheque_usd: number | null;
    company_country: string | null;
    operate_in: string[];
    open_to: string[];
}
export interface MatchFund {
    stages: string[];
    sectors: string[];
    cheque_min_usd: number | null;
    cheque_max_usd: number | null;
    country: string | null;
    cold_outreach: string | null;
    contact_method: string | null;
    investing_status: string | null;
    verified: boolean;
}
/** What the fund's portfolio says (vc_portfolio): the deals that carry a sector, by sector, and the newest stated year. */
export interface PortfolioStats {
    deals: number;
    labelled: number;
    bySector: Record<string, number>;
    last_year: number | null;
}
export interface CompetitorHit { company: string; year: number | null }
export type Breakdown = Record<SignalKey, number | null>;
export interface MatchResult {
    score: number;
    tier: Tier;
    signals_used: string;
    known: number;
    /** labelled portfolio deals in the founder's sectors, counted only when the portfolio is trusted (MIN_LABELLED_DEALS); 0 otherwise. A tie-break. */
    evidence: number;
    reasons: string[];
    warnings: string[];
    breakdown: Breakdown;
    /** the round stage is not in the stages the fund lists: excluded unless "show stretch matches" is on */
    stage_miss: boolean;
}

export const NO_PORTFOLIO: PortfolioStats = { deals: 0, labelled: 0, bySector: {}, last_year: null };

const round1 = (n: number) => Math.round(n * 10) / 10;
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** $250k, $1M, $1.5M, $2B. */
export function usd(n: number): string {
    const t = (v: number, unit: string) => `$${String(Math.round(v * 10) / 10).replace(/\.0$/, "")}${unit}`;
    if (n >= 1e9) return t(n / 1e9, "B");
    if (n >= 1e6) return t(n / 1e6, "M");
    if (n >= 1e3) return t(n / 1e3, "k");
    return `$${Math.round(n)}`;
}

const sectorLabel = (k: string) => (SECTOR_LABELS as Record<string, string>)[k] ?? k;
const stageLabel = (k: string) => (STAGE_LABELS as Record<string, string>)[k] ?? k;

/** "Seed", "pre-seed", "Series A" give a stage key; anything else (a bridge, a convertible) gives null. */
export const roundStageOf = (roundName: unknown): string | null => normalizeKey(roundName, STAGES);

// ---- names and countries ----------------------------------------------------------------------------------------------------------------------------

const LEGAL_SUFFIXES = new Set(["inc", "incorporated", "ltd", "limited", "llc", "llp", "pvt", "private", "corp", "corporation", "gmbh", "plc", "pte", "sa", "bv", "ag"]);

/** Lower case, no accents, "&" as "and", punctuation and legal suffixes (Inc, Ltd, LLC, Pvt ...) removed, spaces removed: "Acme, Inc." and "ACME" are the same name; "Stripe" and "Stripes" are not. */
export function normName(s: unknown): string {
    let words = String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
    while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1])) words = words.slice(0, -1);
    return words.join("");
}

/** The host of a web address or bare domain ("https://www.Acme.io/about" gives "acme.io"), or null when the text is not one. */
export function hostOf(s: unknown): string | null {
    const t = String(s ?? "").trim().toLowerCase();
    const m = t.match(/^(?:https?:\/\/)?(?:www\.)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[/:?#].*)?$/);
    return m ? m[1] : null;
}

export function competitorHits(competitors: string[], portfolio: Array<{ company: string; company_url?: string | null; year: number | null }>): CompetitorHit[] {
    const names = new Set<string>();
    const hosts = new Set<string>();
    for (const c of competitors) {
        const host = hostOf(c);
        if (host) hosts.add(host);
        else { const n = normName(c); if (n) names.add(n); }
    }
    if (!names.size && !hosts.size) return [];
    const seen = new Set<string>();
    const out: CompetitorHit[] = [];
    for (const p of portfolio) {
        const host = hostOf(p.company_url);
        if (!(names.has(normName(p.company)) || (host && hosts.has(host)))) continue;
        const key = `${normName(p.company)}|${p.year ?? 0}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ company: p.company, year: p.year && p.year > 0 ? p.year : null });
    }
    return out.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.company.localeCompare(b.company));
}

const COUNTRY_ALIASES: Record<string, string> = {
    us: "united states", usa: "united states", "united states of america": "united states", america: "united states",
    uk: "united kingdom", "great britain": "united kingdom", england: "united kingdom", britain: "united kingdom",
    uae: "united arab emirates",
};
export const normCountry = (s: unknown): string => {
    const t = String(s ?? "").toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();
    return COUNTRY_ALIASES[t] ?? t;
};
const GLOBAL_COUNTRIES = new Set(["global", "worldwide", "multiple", "international"]);

// ---- the six signals ---------------------------------------------------------------------------------------------------------------------------------

interface Signal { fraction: number | null; reasons: string[]; warnings: string[]; miss?: boolean; evidence?: number }
const unknown = (warnings: string[] = []): Signal => ({ fraction: null, reasons: [], warnings });

function stageSignal(p: MatchProfile, f: MatchFund): Signal {
    if (!f.stages.length) return unknown(["Has not stated stage."]);
    if (!p.round_stage) return unknown();
    if (f.stages.includes(p.round_stage)) return { fraction: 1, reasons: [`Invests at ${stageLabel(p.round_stage)}.`], warnings: [] };
    return { fraction: 0, reasons: [], warnings: [`Does not list ${stageLabel(p.round_stage)} (lists ${list(f.stages.map(stageLabel))}).`], miss: true };
}

function sectorSignal(p: MatchProfile, f: MatchFund, s: PortfolioStats): Signal {
    const mine = [...new Set(p.sectors.filter((x) => x !== "generalist"))];
    if (!mine.length) return unknown();
    const stated = f.sectors;
    const statedOverlap = stated.filter((x) => mine.includes(x));
    const mineLabels = list(mine.map(sectorLabel));
    if (s.labelled >= MIN_LABELLED_DEALS) {
        const n = mine.reduce((sum, k) => sum + (s.bySector[k] ?? 0), 0);
        const share = n / s.labelled;
        const fraction = Math.min(1, share / FULL_SECTOR_SHARE);
        if (n > 0) return { fraction, reasons: [`Backed ${n} of ${s.labelled} labelled deals in your sectors (${mineLabels}).`], warnings: [], evidence: n };
        const statedText = statedOverlap.length ? `States ${list(statedOverlap.map(sectorLabel))} but none` : "None";
        return { fraction: 0, reasons: [], warnings: [`${statedText} of ${s.labelled} labelled deals is in your sectors (${mineLabels}).`] };
    }
    if (!stated.length) return unknown();
    if (statedOverlap.length) return { fraction: 1, reasons: [`Lists ${list(statedOverlap.map(sectorLabel))} as a focus.`], warnings: [] };
    if (stated.includes("generalist")) return { fraction: 0.6, reasons: ["Generalist fund, open to any sector."], warnings: [] };
    return { fraction: 0, reasons: [], warnings: [`Lists ${list(stated.map(sectorLabel))} but not your sectors.`] };
}

function chequeSignal(p: MatchProfile, f: MatchFund): Signal {
    const lo = f.cheque_min_usd, hi = f.cheque_max_usd;
    const hasFund = lo !== null || hi !== null;
    const hasMine = p.target_usd !== null || p.min_cheque_usd !== null;
    const range = lo !== null && hi !== null ? `Writes ${usd(lo)} to ${usd(hi)} cheques.` : lo !== null ? `Writes cheques from ${usd(lo)}.` : hi !== null ? `Writes cheques up to ${usd(hi)}.` : "";
    if (!hasFund || !hasMine) return { fraction: null, reasons: [], warnings: [] };
    const warnings: string[] = [];
    if (p.target_usd !== null && lo !== null && lo > p.target_usd) warnings.push(`Smallest cheque (${usd(lo)}) is above your target of ${usd(p.target_usd)}.`);
    const need = Math.max(p.target_usd !== null ? p.target_usd * 0.1 : 0, p.min_cheque_usd ?? 0);
    if (hi !== null && need > 0 && hi < need) warnings.push(`Largest cheque (${usd(hi)}) is below ${usd(need)}, the least that makes sense for this round.`);
    return warnings.length ? { fraction: 0, reasons: [], warnings } : { fraction: 1, reasons: [range], warnings: [] };
}

function geographySignal(p: MatchProfile, f: MatchFund): Signal {
    const mine = [p.company_country, ...p.operate_in, ...p.open_to].map(normCountry).filter(Boolean);
    const country = normCountry(f.country);
    if (!mine.length || !country) return unknown();
    if (GLOBAL_COUNTRIES.has(country) || p.open_to.some((x) => GLOBAL_COUNTRIES.has(normCountry(x)))) return { fraction: 1, reasons: ["Invests globally."], warnings: [] };
    if (mine.includes(country)) return { fraction: 1, reasons: [`Invests in ${f.country}.`], warnings: [] };
    return { fraction: 0, reasons: [], warnings: ["Not investing in your region."] };
}

function activitySignal(f: MatchFund, s: PortfolioStats, now: Date): Signal {
    const warnings = f.investing_status === "paused" ? ["Marked as paused by our curators."] : [];
    if (s.last_year === null) return unknown(warnings);
    const y = now.getUTCFullYear();
    if (s.last_year >= y - 1) return { fraction: 1, reasons: [`Latest deal on file: ${s.last_year}.`], warnings };
    if (s.last_year >= y - 3) return { fraction: 0.5, reasons: [`Latest deal on file: ${s.last_year}.`], warnings };
    return { fraction: 0.2, reasons: [], warnings: [...warnings, `Latest deal on file is from ${s.last_year}.`] };
}

function opennessSignal(f: MatchFund): Signal {
    const cold = f.cold_outreach, method = f.contact_method;
    if (!cold && !method) return unknown();
    let fraction = cold === "always" ? 1 : cold === "sometimes" ? 0.7 : cold === "never" ? 0.2 : method === "intros" ? 0.3 : 0.8;
    if (method === "intros") fraction = Math.min(fraction, 0.4);
    const text = cold === "always" ? "Cold outreach welcome." : cold === "sometimes" ? "Sometimes takes cold outreach."
        : cold === "never" ? "Does not take cold outreach, so look for a warm intro."
        : method === "email" ? "Prefers email." : method === "deck" ? "Prefers a deck." : "Prefers warm intros.";
    return { fraction, reasons: [text], warnings: [] };
}

/** strong >= 75 with at least 4 known signals, good 55 to 74 (or 75 and over on fewer signals), stretch below 55; a stage miss is always stretch. */
export function tierOf(score: number, known: number, stageMiss = false): Tier {
    if (stageMiss) return "stretch";
    if (score >= TIER_STRONG) return known >= STRONG_MIN_SIGNALS ? "strong" : "good";
    return score >= TIER_GOOD ? "good" : "stretch";
}

/** Scores one fund for one profile. Pure: `stats` and `hits` are what the portfolio says (see matches.service.ts). */
export function scoreFund(profile: MatchProfile, fund: MatchFund, stats: PortfolioStats = NO_PORTFOLIO, hits: CompetitorHit[] = [], now = new Date()): MatchResult {
    const signals: Record<SignalKey, Signal> = {
        stage: stageSignal(profile, fund),
        sector: sectorSignal(profile, fund, stats),
        cheque: chequeSignal(profile, fund),
        geography: geographySignal(profile, fund),
        activity: activitySignal(fund, stats, now),
        openness: opennessSignal(fund),
    };
    let points = 0, weight = 0, known = 0;
    const breakdown = {} as Breakdown;
    for (const k of SIGNAL_KEYS) {
        const fr = signals[k].fraction;
        breakdown[k] = fr === null ? null : round1(WEIGHTS[k] * fr);
        if (fr === null) continue;
        known++;
        points += WEIGHTS[k] * fr;
        weight += WEIGHTS[k];
    }
    // the fit on what is known, then capped by how much is known: sqrt(known weight / total weight)
    const score = weight ? Math.round(((100 * points) / weight) * Math.sqrt(weight / TOTAL_WEIGHT)) : 0;
    const stage_miss = !!signals.stage.miss;
    const tier = tierOf(score, known, stage_miss);

    const reasons = SIGNAL_KEYS.flatMap((k) => signals[k].reasons);
    const warnings = SIGNAL_KEYS.flatMap((k) => signals[k].warnings);
    for (const h of hits.slice(0, 3)) warnings.push(`Backed a competitor you listed (${h.company}${h.year ? `, ${h.year}` : ""}).`);
    if (!fund.verified) reasons.push("This record has not been checked by a person yet.");
    return { score, tier, signals_used: `${known} of ${SIGNAL_KEYS.length}`, known, evidence: signals.sector.evidence ?? 0, reasons, warnings, breakdown, stage_miss };
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The final ranking: score, then known signals, then actual-portfolio evidence (all high first), then name, then fund id (so the order is total). */
export const sortMatches = <T extends { score: number; known: number; evidence?: number; name: string; id?: string }>(rows: T[]): T[] =>
    [...rows].sort((a, b) =>
        b.score - a.score || b.known - a.known || (b.evidence ?? 0) - (a.evidence ?? 0) ||
        cmp(nameKey(a.name), nameKey(b.name)) || cmp(String(a.id ?? ""), String(b.id ?? "")));

// ---- sort key and keyset cursor ---------------------------------------------------------------------------------------------------------------------

export const NAME_KEY_LENGTH = 40;
/** Lower case, no accents, anything that is not a letter or digit as one space, 40 characters, padded: so a prefix sorts before its extensions. */
export const nameKey = (name: unknown): string =>
    String(name ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, NAME_KEY_LENGTH).padEnd(NAME_KEY_LENGTH, " ");

/**
 * One fixed-width string whose plain (binary) ascending order is the final ranking: (100 - score) 3 digits, (6 - known) 1 digit, (999 - evidence) 3 digits,
 * the name key, the fund id. The database sorts on it and a page cursor is the key of the last row, so paging is exact and never skips or repeats.
 */
export const sortKeyOf = (score: number, known: number, evidence: number, name: unknown, fundId: string): string =>
    `${String(Math.max(0, 100 - score)).padStart(3, "0")}${String(Math.max(0, SIGNAL_KEYS.length - known))}${String(Math.max(0, 999 - Math.min(evidence, 999))).padStart(3, "0")}${nameKey(name)}${fundId}`;

const SORT_KEY_SHAPE = /^\d{7}[\s\S]{41,200}$/;
/** Opaque keyset cursor: the sort key of the last row served. */
export const encodeKeyCursor = (sortKey: string): string => Buffer.from(JSON.stringify({ k: sortKey }), "utf8").toString("base64url");
export function decodeKeyCursor(c: unknown): string | null {
    if (typeof c !== "string" || !c || c.length > 400) return null;
    try {
        const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
        return typeof v?.k === "string" && v.k.length <= 120 && SORT_KEY_SHAPE.test(v.k) ? v.k : null;
    } catch {
        return null;
    }
}

/** csv of the fund row into the list the scorer takes (kept here so the service and the tests parse alike). */
export const fundOfRow = (r: any): MatchFund => ({
    stages: csv(r.stages),
    sectors: csv(r.sectors),
    cheque_min_usd: r.cheque_min_usd === null || r.cheque_min_usd === undefined ? null : Number(r.cheque_min_usd),
    cheque_max_usd: r.cheque_max_usd === null || r.cheque_max_usd === undefined ? null : Number(r.cheque_max_usd),
    country: r.country ?? null,
    cold_outreach: r.cold_outreach ?? null,
    contact_method: r.contact_method ?? null,
    investing_status: r.investing_status ?? null,
    verified: !!r.reviewed_at,
});
