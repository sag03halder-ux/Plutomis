/**
 * "Best things to mention" for the AI follow-ups: a short ranked list, built in code from the lead's own data, so the model does not have to hunt
 * for the two or three facts that fit the sender's offer. Pure functions, no I/O.
 *
 * Every line of the list is a piece of text that is ALREADY in the lead data the model is given (a headline, a sentence of the About text, a post, ...):
 * nothing is added, nothing is summarised, so a quote taken from the list is checked against the same data as any other quote.
 *
 * Ranking (higher first): the lead's hiring signal, a recent post, a sentence of their About text, their role (headline), the company, a line of
 * experience, skills that overlap the offer, the industry, the time at the company, education, and the location only when it matters. A post, an About
 * sentence or a role that shares words with the offer, the audience, the step's goal or the SOP ranks higher; a recent post ranks higher than an old one.
 */
import { foldWords } from "./follow-up-name.js";

export type FactKind = "name" | "first_name" | "headline" | "title" | "company" | "tenure" | "location" | "industry" | "experience" | "skills" | "education" | "about" | "post" | "hiring";
/** One piece of lead data: its label as the model sees it, its value (already cleaned and cut), and for a post its date. */
export type FactEntry = { kind: FactKind; label: string; value: string; date?: string };

const STOP = new Set((
    "the and for with that this from your you our are was were will would could should have has had not but can all any more most about into over than then them their they what when where which while who how why " +
    "also just very much many some such only other each both being been does did done get got make made use used using one two three four five six seven eight nine ten first second third next last new " +
    "good great best well want need like help helps helping team teams work works working company companies business businesses sales"
).split(" "));

/** The words (4 letters or more, no stop words) of the texts that say what the sender offers and to whom. */
export function keywordsFrom(texts: string[]): Set<string> {
    const out = new Set<string>();
    for (const t of texts) for (const w of foldWords(t)) if (w.length >= 4 && !/^\d+$/.test(w) && !STOP.has(w)) out.add(w);
    return out;
}

const overlap = (text: string, kw: Set<string>): number => {
    if (kw.size === 0) return 0;
    const seen = new Set<string>();
    for (const w of foldWords(text)) if (kw.has(w)) seen.add(w);
    return seen.size;
};

const DAY = 24 * 60 * 60 * 1000;
function recencyBonus(date: string | undefined, now: Date): number {
    if (!date) return 0;
    const t = new Date(date).getTime();
    if (Number.isNaN(t)) return 0;
    const days = (now.getTime() - t) / DAY;
    if (days < 0) return 0;
    if (days <= 30) return 15;
    if (days <= 90) return 8;
    if (days <= 365) return 3;
    return 0;
}

/** The sentence of a text that shares the most words with the keywords (the first one when none does), at most `max` characters. A sentence is a substring of the text. */
export function bestSentence(text: string, kw: Set<string>, max = 220): string {
    const parts = text.split(/(?<=[.!?])\s+/).map((p) => p.trim()).filter((p) => p.length >= 8);
    if (parts.length === 0) return text.slice(0, max).trim();
    let best = parts[0]!;
    let bestScore = overlap(best, kw);
    for (const p of parts.slice(1)) {
        const s = overlap(p, kw);
        if (s > bestScore) {
            best = p;
            bestScore = s;
        }
    }
    return best.length > max ? best.slice(0, max).replace(/\s+\S*$/, "").trim() : best;
}

export type Mention = { kind: FactKind; text: string; score: number; usable: boolean };

/**
 * The lead's best things to mention, best first (at most `max`, default 4). `usable` marks the ones worth building a message on (a hiring signal, a post, a
 * line of About, a role, a company, a line of experience, skills that fit); the tenure, the industry, the education and the location are only extras.
 */
export function rankMentions(entries: FactEntry[], kw: Set<string>, opts: { now?: Date; senderLocation?: string; max?: number } = {}): Mention[] {
    const now = opts.now ?? new Date();
    const out: Mention[] = [];
    const push = (kind: FactKind, text: string, score: number, usable: boolean) => {
        const t = text.trim();
        if (t) out.push({ kind, text: t, score, usable });
    };
    const by = (k: FactKind) => entries.filter((e) => e.kind === k && e.value.trim());
    const ov = (s: string) => Math.min(overlap(s, kw), 5);

    for (const e of by("hiring")) push("hiring", `hiring: ${e.value}`, 60 + 6 * ov(e.value), true);
    for (const e of by("post")) push("post", `recent post${e.date ? ` (${e.date})` : ""}: ${bestSentence(e.value, kw, 260)}`, 50 + recencyBonus(e.date, now) + 6 * ov(e.value), true);
    for (const e of by("about")) push("about", `About, in their words: ${bestSentence(e.value, kw)}`, 40 + 6 * ov(e.value), true);
    const headline = by("headline")[0];
    const title = by("title")[0];
    const company = by("company")[0];
    const role = headline ?? title;
    if (role) push("headline", role.value, 30 + 4 * ov(role.value), true);
    // the company on its own only when the role line does not already hold it
    if (company && !(role && foldWords(role.value).join(" ").includes(foldWords(company.value).join(" ")))) push("company", `company: ${company.value}`, 22 + 4 * ov(company.value), true);
    for (const e of by("experience").slice(0, 2)) push("experience", e.value, 20 + 4 * ov(e.value), true);
    const fitting = by("skills").flatMap((e) => e.value.split(/\s*,\s*/)).filter((s) => overlap(s, kw) > 0);
    if (fitting.length) push("skills", `skills: ${fitting.slice(0, 4).join(", ")}`, 18 + 4 * Math.min(fitting.length, 3), true);
    for (const e of by("industry")) push("industry", `industry: ${e.value}`, 8 + 4 * ov(e.value), false);
    for (const e of by("tenure")) push("tenure", `time at company: ${e.value}`, 14, false);
    for (const e of by("education").slice(0, 1)) push("education", `education: ${e.value}`, 6, false);
    for (const e of by("location")) {
        const same = !!opts.senderLocation && foldWords(opts.senderLocation).join(" ") === foldWords(e.value).join(" ");
        if (same || ov(e.value) > 0) push("location", `location: ${e.value}`, 10, false);
    }
    const seen = new Set<string>();
    const unique = out.filter((m) => {
        const k = foldWords(m.text).join(" ");
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
    // best first; a tie keeps the order above (a stable sort)
    return unique.map((m, i) => ({ m, i })).sort((a, b) => b.m.score - a.m.score || a.i - b.i).map((x) => x.m).slice(0, opts.max ?? 4);
}
