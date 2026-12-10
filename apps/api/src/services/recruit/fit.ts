/**
 * How well a candidate fits a job, by rules: which must-haves are met (and where the evidence is), which are missing, red flags, a 0 to 100 score, a tier
 * and one plain line that says why. Pure and deterministic (no model, no clock except `nowMonth`), so it runs on every candidate for free. The AI line
 * (fit-ai.ts) only adds a sentence on top of this when a person asks for it.
 *
 * Score (only the parts that can be judged count; the rest are left out and the weights re-spread):
 *   must-haves 55   share of must-haves met
 *   title      15   the job title's words in the current title or headline
 *   years      15   years of experience against the job's range (half marks one year short, none further)
 *   nice       10   share of nice-to-haves met
 *   location    5   on-site or hybrid jobs: the candidate's location shares a word with the job's (remote jobs: full marks)
 * Tier: strong = score >= 75 with every must-have met; good = score >= 50; otherwise weak. With fewer than two parts judged the tier is "unknown".
 */
import type { CandidateProfile } from "./profile.js";

export interface FitJob {
    title: string;
    must_haves: string[];
    nice_to_haves: string[];
    min_years: number | null;
    max_years: number | null;
    location_text: string | null;
    workplace: string | null;
}

export type FitTier = "strong" | "good" | "weak" | "unknown";
export interface FitEvidence { requirement: string; where: string }
export interface FitResult {
    score: number;
    tier: FitTier;
    met: FitEvidence[];
    missing: string[];
    nice_met: string[];
    flags: string[];
    years: number | null;
    line: string;
    /** how many of the five parts could be judged */
    judged: number;
}

const SYNONYMS: Record<string, string[]> = {
    javascript: ["js", "ecmascript"],
    typescript: ["ts"],
    kubernetes: ["k8s"],
    postgresql: ["postgres", "psql"],
    golang: ["go", "go lang"],
    "machine learning": ["ml"],
    "artificial intelligence": ["ai"],
    "node.js": ["nodejs", "node"],
    "react": ["react.js", "reactjs"],
    "vue": ["vue.js", "vuejs"],
    "amazon web services": ["aws"],
    "google cloud": ["gcp", "google cloud platform"],
    "continuous integration": ["ci/cd", "ci cd"],
    "user experience": ["ux"],
    "search engine optimization": ["seo"],
    "business development": ["bizdev"],
    "account executive": ["ae"],
    "sales development representative": ["sdr"],
};

const STOP = new Set(["and", "or", "of", "in", "with", "the", "a", "an", "at", "for", "to", "on", "experience", "years", "year", "yrs", "strong", "solid", "good", "knowledge", "skills", "skill", "plus", "proven", "hands-on", "hands", "working"]);

/** Lower case, keeps letters, digits and + # . / (C++, C#, Node.js, CI/CD), collapses spaces. */
export const norm = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9+#./ ]+/g, " ").replace(/\s+/g, " ").trim()} `;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The whole phrase occurs in the text as words (not inside a longer word: "java" is not found in "javascript"). */
const hasPhrase = (text: string, phrase: string) => {
    const p = phrase.trim();
    if (!p) return false;
    return new RegExp(`(^|[^a-z0-9+#])${escape(p)}(?=$|[^a-z0-9+#])`).test(text);
};

/** "5+ years of Go" -> { years: 5, term: "go" }. The years part is checked against the whole career, the term like any other requirement. */
export function parseRequirement(req: string): { years: number | null; term: string } {
    const r = req.trim();
    const m = r.match(/^(\d{1,2})\s*\+?\s*(?:years?|yrs?)\s*(?:of|in|with)?\s*(.*)$/i) ?? r.match(/^(.*?)\s*[,(-]?\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\)?$/i);
    if (!m) return { years: null, term: r };
    if (/^\d/.test(r)) return { years: Number(m[1]), term: m[2].trim() };
    return { years: Number(m[2]), term: m[1].trim() };
}

/** The spellings a requirement may appear under (itself, its synonyms, and the word it is a synonym of). */
export function variants(term: string): string[] {
    const t = norm(term).trim();
    if (!t) return [];
    const out = new Set([t]);
    for (const [canon, alts] of Object.entries(SYNONYMS)) {
        if (canon === t || alts.includes(t)) {
            out.add(canon);
            alts.forEach((a) => out.add(a));
        }
    }
    return [...out];
}

/** Where a term is found, best place first, or null. A term of several words also matches when every meaningful word is in the same field. */
export function findTerm(term: string, p: CandidateProfile): string | null {
    const fields: Array<[string, string]> = [
        ["skills", norm(p.skills.join(" , "))],
        ["current title", norm(`${p.current_title} ${p.headline}`)],
        ["past roles", norm(p.positions.map((x) => `${x.title} ${x.company}`).join(" , "))],
        ["role descriptions", norm(p.positions.map((x) => x.description).join(" "))],
        ["about", norm(p.summary)],
        ["education", norm(p.education.join(" , "))],
    ];
    const vs = variants(term);
    for (const [where, text] of fields) {
        if (vs.some((v) => hasPhrase(text, v))) return where;
    }
    const words = norm(term).trim().split(" ").filter((w) => w.length > 1 && !STOP.has(w));
    if (words.length >= 2) {
        for (const [where, text] of fields) if (words.every((w) => variants(w).some((v) => hasPhrase(text, v)))) return where;
    }
    return null;
}

/** Years of experience: the reported number, else the span of the positions with dates, counting overlapping roles once. Null when nothing has a date. */
export function yearsOfExperience(p: CandidateProfile, nowMonth: number): number | null {
    if (p.years_reported !== null) return Math.round(p.years_reported * 10) / 10;
    const ranges = p.positions
        .filter((x) => x.start !== null)
        .map((x) => [x.start as number, Math.min(x.end ?? nowMonth, nowMonth)] as [number, number])
        .filter(([a, b]) => b >= a)
        .sort((a, b) => a[0] - b[0]);
    if (!ranges.length) return null;
    let total = 0;
    let [cs, ce] = ranges[0];
    for (const [s, e] of ranges.slice(1)) {
        if (s <= ce) ce = Math.max(ce, e);
        else {
            total += ce - cs;
            [cs, ce] = [s, e];
        }
    }
    total += ce - cs;
    return Math.round((total / 12) * 10) / 10;
}

/** Three or more roles that lasted under a year, started in the last five years. */
function shortStints(p: CandidateProfile, nowMonth: number): number {
    return p.positions.filter((x) => x.start !== null && x.start >= nowMonth - 60 && !x.current && x.end !== null && x.end - x.start < 12).length;
}

const words = (s: string | null | undefined) => new Set(norm(s ?? "").trim().split(" ").filter((w) => w.length > 2 && !STOP.has(w)));

export const nowMonthOf = (d: Date) => d.getUTCFullYear() * 12 + d.getUTCMonth();

const listText = (xs: string[], max = 2) => (xs.length <= max ? xs.join(" and ") : `${xs.slice(0, max).join(", ")} and ${xs.length - max} more`);

export function scoreFit(job: FitJob, p: CandidateProfile, now: Date): FitResult {
    const nowMonth = nowMonthOf(now);
    const parts: Array<[number, number]> = []; // [weight, 0..1]
    const met: FitEvidence[] = [];
    const missing: string[] = [];
    const flags: string[] = [];
    const years = yearsOfExperience(p, nowMonth);
    const thin = !p.skills.length && !p.positions.length && !p.summary;

    const must = job.must_haves.map((s) => s.trim()).filter(Boolean);
    for (const req of must) {
        const { years: needYears, term } = parseRequirement(req);
        const where = term ? findTerm(term, p) : "years";
        const yearsOk = needYears === null || years === null || years >= needYears;
        if (where && yearsOk) met.push({ requirement: req, where });
        else missing.push(req);
    }
    if (must.length && !thin) parts.push([55, met.length / must.length]);

    const titleWords = words(job.title);
    if (titleWords.size && (p.current_title || p.headline)) {
        const have = words(`${p.current_title} ${p.headline}`);
        const share = [...titleWords].filter((w) => have.has(w) || variants(w).some((v) => have.has(v.trim()))).length / titleWords.size;
        parts.push([15, share >= 0.5 ? 1 : share]);
    }

    if ((job.min_years !== null || job.max_years !== null) && years !== null) {
        let v = 1;
        if (job.min_years !== null && years < job.min_years) {
            v = years >= job.min_years - 1 ? 0.5 : 0;
            flags.push(`About ${formatYears(years)} of experience, the job asks for ${job.min_years}+`);
        }
        if (job.max_years !== null && years > job.max_years + 3) flags.push(`About ${formatYears(years)} of experience, more senior than the ${job.max_years} years this job is set for`);
        parts.push([15, v]);
    }

    const nice = job.nice_to_haves.map((s) => s.trim()).filter(Boolean);
    const niceMet = nice.filter((n) => findTerm(parseRequirement(n).term || n, p));
    if (nice.length && !thin) parts.push([10, niceMet.length / nice.length]);

    const remote = (job.workplace ?? "").toLowerCase() === "remote";
    if (!remote && job.location_text && p.location) {
        const jw = words(job.location_text);
        const cw = words(p.location);
        const same = [...jw].some((w) => cw.has(w));
        parts.push([5, same ? 1 : 0]);
        if (!same) flags.push(`Based in ${p.location}, the job is in ${job.location_text}`);
    } else if (remote) parts.push([5, 1]);

    const stints = shortStints(p, nowMonth);
    if (stints >= 3) flags.push(`${stints} roles under a year in the last five years`);
    if (thin) flags.push("Thin profile: no skills or experience on file yet. Refresh the profile for a better read");

    const weight = parts.reduce((n, [w]) => n + w, 0);
    const score = weight ? Math.round((parts.reduce((n, [w, v]) => n + w * v, 0) / weight) * 100) : 0;
    const judged = parts.length;
    const tier: FitTier = judged < 2 ? "unknown" : score >= 75 && missing.length === 0 ? "strong" : score >= 50 ? "good" : "weak";

    // one short line: must-haves, experience (the years flag when there is one), open to work, the first other flag
    const bits: string[] = [];
    const yearsFlag = flags.find((x) => /of experience/.test(x));
    const otherFlag = flags.find((x) => x !== yearsFlag);
    if (thin) bits.push("Not enough on the profile to judge");
    else {
        if (must.length) bits.push(missing.length ? `Meets ${met.length} of ${must.length} must-haves (missing ${listText(missing)})` : `Meets all ${must.length} must-haves`);
        if (yearsFlag) bits.push(yearsFlag);
        else if (years !== null) bits.push(`${formatYears(years).replace(/^./, (c) => c.toUpperCase())} of experience`);
        if (p.open_to_work) bits.push("Open to work");
        if (otherFlag) bits.push(otherFlag);
    }
    const line = bits.length ? (bits.join(". ") + ".").slice(0, 300) : "";

    return { score, tier, met, missing, nice_met: niceMet, flags, years, line, judged };
}

export function formatYears(y: number): string {
    const r = Math.round(y);
    return r === 1 ? "1 year" : `${r} years`;
}
