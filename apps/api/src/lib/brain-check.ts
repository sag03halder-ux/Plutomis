/**
 * Company Brain P2 (migration 68): the pure rules of the Brain Check and of filling the Business Profile from the SOPs. No database and no network
 * in this file, so every rule is table-testable.
 *
 *   - finding shape, fingerprints, severity order and the closed lists (areas, fix kinds)
 *   - text folding and the forbidden word / claim matcher (case, accents, hyphens and spacing, simple inflections, leet, spaced out letters,
 *     negation aware for instructions)
 *   - lexical helpers (content tokens, similarity, coverage of a question by passages), money and fact extraction
 *   - segment against filter overlap, coverage gap ranking, contradiction candidate selection (capped)
 *   - the SOP health score and its components
 *   - the budget state
 */
import { createHash } from "node:crypto";

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

export const SEVERITIES = ["high", "medium", "low", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2, info: 3 };

export const AREAS = ["messaging", "pricing", "audience", "bot", "content", "booking", "setup", "coverage", "consistency"] as const;
export type Area = (typeof AREAS)[number];
export const AREA_LABEL: Record<Area, string> = {
    messaging: "Messages", pricing: "Pricing", audience: "Audience", bot: "Reply bot", content: "Content automation", booking: "Booking",
    setup: "Setup", coverage: "Coverage gaps", consistency: "Contradictions",
};

export const FINDING_STATUSES = ["open", "dismissed", "fixed", "snoozed"] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

export const FIX_KINDS = [
    "knowledge_item_create", "pricing_item_update", "pricing_stop_quoting", "bot_banned_topics_add", "bot_handoff_rule_add", "bot_disclosure_set",
    "meeting_type_assign_segment", "content_sync",
] as const;
export type FixKind = (typeof FIX_KINDS)[number];

export type EvidenceSource = { doc_id: string; doc_title: string; doc_version: number; chunk_index: number };
export type Evidence = {
    /** what the SOP or the profile says */
    expected?: { label: string; quote: string; source?: EvidenceSource | null } | null;
    /** the setting or the text that does not match, with a deep link */
    actual?: { label: string; text: string; href?: string | null } | null;
    /** a second quote for contradictions */
    other?: { label: string; quote: string; source?: EvidenceSource | null } | null;
};
export type FixSpec = { kind: FixKind; label: string; payload: Record<string, any> };
export type FindingDraft = {
    fingerprint: string;
    check_id: string;
    area: Area;
    severity: Severity;
    title: string;
    detail: string;
    evidence: Evidence;
    fix: FixSpec | null;
};

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** A stable id for a finding: the check, what it is about and what is wrong. 32 hex characters. */
export const fingerprint = (...parts: (string | number | null | undefined)[]) => sha(parts.map((p) => String(p ?? "")).join("␟")).slice(0, 32);

export const clip = (s: unknown, n: number) => {
    const t = String(s ?? "").replace(/\s+/g, " ").trim();
    return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/** Deterministic JSON for hashing: object keys sorted. */
export function stable(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
}
export const hashOf = (value: unknown) => sha(stable(value));

// ---------------------------------------------------------------------------
// Folding and the forbidden word / claim matcher
// ---------------------------------------------------------------------------

const ZERO_WIDTH = /[​-‏⁠﻿­]/;
const LEET: Record<string, string> = { "@": "a", "$": "s", "0": "o", "3": "e", "1": "i", "!": "i" };

/** Lowercase, no accents, no zero width characters, every run of other characters one space. `map[i]` is the index in the original of folded char i. */
export function foldWithMap(text: string, leet = false): { folded: string; map: number[] } {
    let folded = "";
    const map: number[] = [];
    const push = (ch: string, i: number) => {
        if (ch === " " && (folded.length === 0 || folded.endsWith(" "))) return;
        folded += ch;
        map.push(i);
    };
    const src = String(text ?? "");
    for (let i = 0; i < src.length; i++) {
        const raw = src[i]!;
        if (ZERO_WIDTH.test(raw)) continue;
        let ch = raw;
        if (leet && LEET[ch]) ch = LEET[ch]!;
        const plain = ch.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
        if (plain.length === 0) continue;
        for (const c of plain) {
            if (/[\p{L}\p{N}]/u.test(c)) push(c, i);
            else push(" ", i);
        }
    }
    if (folded.endsWith(" ")) {
        folded = folded.slice(0, -1);
        map.pop();
    }
    return { folded, map };
}
export const fold = (text: string) => foldWithMap(text, false).folded;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SUFFIX = "(?:s|es|ed|d|ing)?";

export type TermMatch = { index: number; length: number; snippet: string; variant: "exact" | "inflected" | "spaced" | "leet" | "similar" };

function snippetAround(original: string, map: number[], start: number, end: number, radius = 60): string {
    const a = map[Math.max(0, start)] ?? 0;
    const b = (map[Math.min(map.length - 1, Math.max(start, end - 1))] ?? original.length - 1) + 1;
    const from = Math.max(0, a - radius);
    const to = Math.min(original.length, b + radius);
    return `${from > 0 ? "…" : ""}${original.slice(from, to).replace(/\s+/g, " ").trim()}${to < original.length ? "…" : ""}`;
}

/** Words that, just before a match, mean the text is telling someone NOT to say it. */
const NEGATIONS = /\b(?:never|not|no|dont|don t|do not|avoid|without|cannot|can t|won t|must not|should not|shouldn t|refuse|stop|ban|banned|forbidden|prohibited)\b/;

/**
 * Does `term` (a forbidden word, a short phrase or a topic) appear in `text`? Matches ignoring case, accents, hyphens and spacing, simple inflections
 * (plural, ed, ing), letters spelled out ("g.u.a.r.a.n.t.e.e") and common character swaps ("gu@rantee"). With `allowNegated` a match that follows a
 * negation within six words ("never promise guaranteed results") is ignored, which is what an instruction to a model looks like.
 */
export function findTerm(text: string, term: string, opts: { allowNegated?: boolean } = {}): TermMatch | null {
    const t = fold(term);
    if (t.length < 2) return null;
    const words = t.split(" ");
    const body = words.map(escapeRe).join("\\s");
    const exact = new RegExp(`(?:^|\\s)(${body}${SUFFIX})(?=\\s|$)`);
    const spaced = words.length === 1 && t.length >= 4 ? new RegExp(`(?:^|\\s)(${t.split("").map(escapeRe).join("\\s?")})(?=\\s|$)`) : null;
    const attempts: { leet: boolean; re: RegExp | null; variant: TermMatch["variant"] }[] = [
        { leet: false, re: exact, variant: "exact" },
        { leet: false, re: spaced, variant: "spaced" },
        ...(/\d/.test(t) ? [] : [{ leet: true, re: exact, variant: "leet" as const }]),
    ];
    for (const a of attempts) {
        if (!a.re) continue;
        const { folded, map } = foldWithMap(text, a.leet);
        const m = a.re.exec(folded);
        if (!m) continue;
        const start = m.index + (m[0]!.length - m[1]!.length);
        if (opts.allowNegated) {
            const before = folded.slice(Math.max(0, start - 60), start).split(" ").slice(-7).join(" ");
            if (NEGATIONS.test(before)) continue;
        }
        const variant: TermMatch["variant"] = a.variant === "exact" && m[1] !== t ? "inflected" : a.variant;
        return { index: start, length: m[1]!.length, snippet: snippetAround(String(text), map, start, start + m[1]!.length), variant };
    }
    return null;
}

const STOP = new Set(("a an and are as at be but by can do does for from had has have how i if in into is it its just may more most my no not of on one or our out over so some such than that the their them then there these they this to up us was we were what when which who why will with would you your about after all also any been being both each get got here his her him how our own same she should those through too very via want").split(" "));

/** Stems lightly: plural, ed and ing endings only. */
const stem0 = (w: string) => (w.length > 5 && w.endsWith("ing") ? w.slice(0, -3) : w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 4 && w.endsWith("es") ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w.length > 4 && w.endsWith("ed") ? w.slice(0, -2) : w);
const stem = (w: string) => {
    let s = stem0(w);
    while (s.length > 4 && s.endsWith("e")) s = s.slice(0, -1);
    return s;
};

export function contentTokens(text: string): string[] {
    return fold(text).split(" ").filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w)).map(stem);
}
export const tokenSet = (text: string) => new Set(contentTokens(text));

export function jaccard(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 || b.size === 0) return 0;
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    return inter / (a.size + b.size - inter);
}

/** The share of `q`'s tokens that `passage` contains. 1 means every content word of the question is in the passage. */
export function coverage(q: Set<string>, passage: Set<string>): number {
    if (q.size === 0) return 0;
    let n = 0;
    for (const x of q) if (passage.has(x)) n++;
    return n / q.size;
}

export type ClaimMatch = TermMatch;
/**
 * A forbidden CLAIM is a sentence, so besides the phrase itself (the same normalized match as a word) a looser match counts: most of its
 * significant words appearing close together ("guaranteed 10x ROI" against "we guarantee a 10x return on investment"). The loose match is reported as
 * "similar" so the finding can say it is a judgment call.
 */
export function findClaim(text: string, claim: string, opts: { allowNegated?: boolean } = {}): ClaimMatch | null {
    const direct = findTerm(text, claim, opts);
    if (direct) return direct;
    const sig = [...new Set(contentTokens(claim))];
    if (sig.length < 2) return null;
    const { folded, map } = foldWithMap(text, false);
    const words = folded.split(" ");
    const starts: number[] = [];
    let pos = 0;
    for (const w of words) {
        starts.push(pos);
        pos += w.length + 1;
    }
    const stemmed = words.map((w) => stem(w));
    const need = Math.max(2, Math.ceil(sig.length * 0.8));
    const window = Math.max(sig.length + 4, 8);
    for (let i = 0; i < words.length; i++) {
        if (!sig.includes(stemmed[i]!)) continue;
        const seen = new Set<string>();
        let last = i;
        for (let j = i; j < Math.min(words.length, i + window); j++) {
            if (sig.includes(stemmed[j]!)) {
                seen.add(stemmed[j]!);
                last = j;
            }
        }
        if (seen.size >= need) {
            if (opts.allowNegated && NEGATIONS.test(words.slice(Math.max(0, i - 7), i).join(" "))) continue;
            const start = starts[i]!;
            const end = starts[last]! + words[last]!.length;
            return { index: start, length: end - start, snippet: snippetAround(String(text), map, start, end), variant: "similar" };
        }
    }
    return null;
}

// ---------------------------------------------------------------------------
// Money and facts
// ---------------------------------------------------------------------------

const CUR = "(?:[$€£₹]|usd|eur|gbp|inr|rs\\.?|aud|cad)";
const MONEY_A = new RegExp(`${CUR}\\s?(\\d[\\d.,]*)\\s?([km])?\\b`, "gi");
const MONEY_B = new RegExp(`(\\d[\\d.,]*)\\s?([km])?\\s?(?:usd|eur|gbp|inr|aud|cad|dollars?|euros?|pounds?|rupees?)\\b`, "gi");

function toNumber(raw: string, suffix?: string): number | null {
    let s = raw.replace(/[^\d.,]/g, "");
    if (!s) return null;
    // "1,200" and "1.200" (thousands) against "1,5" and "1.5" (decimals): a separator followed by exactly three digits is a thousands separator
    s = s.replace(/[.,](?=\d{3}(?:[.,]|$))/g, "");
    s = s.replace(",", ".");
    const n = Number.parseFloat(s);
    if (!Number.isFinite(n)) return null;
    const mult = suffix?.toLowerCase() === "k" ? 1000 : suffix?.toLowerCase() === "m" ? 1_000_000 : 1;
    return Math.round(n * mult * 100) / 100;
}

/** Money amounts in a text as numbers: "USD 1,200", "$99/month", "49 euros", "2k usd". */
export function extractAmounts(text: string): number[] {
    const out = new Set<number>();
    for (const re of [MONEY_A, MONEY_B]) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(String(text ?? "")))) {
            const n = toNumber(m[1]!, m[2]);
            if (n !== null && n > 0) out.add(n);
        }
    }
    return [...out].sort((a, b) => a - b);
}

/** Every amount the item says is stated in the passage text. */
export function amountsStated(itemAmountText: string, passageText: string): boolean {
    const want = extractAmounts(itemAmountText);
    if (want.length === 0) return false;
    const have = new Set(extractAmounts(passageText));
    return want.every((n) => have.has(n));
}

const UNITS = "(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|%|percent|business days|working days|seats?|users?|leads?|messages?|calls?)";
const FACT = new RegExp(`(\\d[\\d.,]*)\\s?(${UNITS})(?!\\w)`, "gi");
const UNIT_CANON: Record<string, string> = { min: "minute", mins: "minute", minutes: "minute", minute: "minute", hr: "hour", hrs: "hour", hours: "hour", hour: "hour", days: "day", day: "day", weeks: "week", week: "week", months: "month", month: "month", years: "year", year: "year", percent: "%", "%": "%" };

/** Numbers with a unit ("30 minutes", "14 days", "20%") and money amounts, normalized, for comparing what two passages say. */
export function factTokens(text: string): Set<string> {
    const out = new Set<string>();
    for (const n of extractAmounts(text)) out.add(`$${n}`);
    FACT.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = FACT.exec(String(text ?? "")))) {
        const n = toNumber(m[1]!);
        const u = m[2]!.toLowerCase();
        if (n !== null) out.add(`${n} ${UNIT_CANON[u] ?? u.replace(/s$/, "")}`);
    }
    return out;
}

/** The first number of minutes a text gives for a call ("30 minute", "45-minute", "one hour"), or null. */
export function minutesIn(text: string): number | null {
    const m = /(\d{1,3})\s?[- ]?(?:minutes?|mins?)\b/i.exec(text) ?? null;
    if (m) return Number(m[1]);
    const h = /(\d(?:[.,]\d)?)\s?[- ]?(?:hours?|hrs?)\b/i.exec(text);
    if (h) return Math.round(Number(h[1]!.replace(",", ".")) * 60);
    if (/\bhalf an hour\b/i.test(text)) return 30;
    if (/\bone hour\b/i.test(text)) return 60;
    return null;
}

// ---------------------------------------------------------------------------
// Quotes from untrusted text
// ---------------------------------------------------------------------------

/** True when `quote` appears in `text` ignoring case, accents and punctuation. A quote the model made up (or altered) is rejected. */
export function quoteAppears(quote: string, text: string): boolean {
    const q = fold(quote);
    return q.length >= 8 && fold(text).includes(q);
}

/** Text from outside the person's own typing, made safe to put inside a delimited block: the delimiters cannot be forged. */
export function neutralizeDelimiters(s: string): string {
    return String(s ?? "").replace(/<<<|>>>/g, (m) => m.split("").join(" ")).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");
}

/** A lead's words shown in a finding: no addresses, links or long numbers. */
export function redactPersonal(s: string, max = 220): string {
    return clip(
        String(s ?? "")
            .replace(/https?:\/\/\S+/gi, "[link]")
            .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
            .replace(/\+?\d[\d\s().-]{7,}\d/g, "[number]"),
        max,
    );
}

// ---------------------------------------------------------------------------
// Audience: ICP segments against lead sheet and campaign filters
// ---------------------------------------------------------------------------

/** Two titles or industries overlap when they are equal once folded, or one holds all the words of the other. */
export function termsOverlap(a: string, b: string): boolean {
    const x = fold(a);
    const y = fold(b);
    if (!x || !y) return false;
    if (x === y) return true;
    const xw = x.split(" ");
    const yw = y.split(" ");
    const [short, long] = xw.length <= yw.length ? [xw, new Set(yw)] : [yw, new Set(xw)];
    if (short.length === 1 && short[0]!.length < 3) return false;
    return short.every((w) => long.has(w) || [...long].some((l) => l.length > 4 && w.length > 4 && (l.startsWith(w) || w.startsWith(l))));
}

export function overlapShare(a: string[], b: string[]): { share: number; matched: string[] } {
    const matched = a.filter((x) => b.some((y) => termsOverlap(x, y)));
    return { share: a.length === 0 ? 0 : matched.length / a.length, matched };
}

const itemText = (i: unknown): string => (typeof i === "string" ? i : i && typeof i === "object" ? String((i as any).name ?? (i as any).title ?? (i as any).text ?? (i as any).label ?? (i as any).value ?? "") : "");

/** Job titles and industries a lead sheet or campaign filters on, from its `selected_filters` (axis to items) and keywords. */
export function filterTerms(selectedFilters: unknown, keywords: unknown): { titles: string[]; industries: string[]; keywords: string[] } {
    const out = { titles: [] as string[], industries: [] as string[], keywords: [] as string[] };
    let f = selectedFilters;
    for (let i = 0; i < 2 && typeof f === "string"; i++) {
        try { f = JSON.parse(f); } catch { f = null; }
    }
    if (f && typeof f === "object" && !Array.isArray(f)) {
        for (const [axis, items] of Object.entries(f as Record<string, unknown>)) {
            if (!Array.isArray(items)) continue;
            const names = items.map(itemText).map((s) => s.trim()).filter(Boolean);
            if (/industr/i.test(axis)) out.industries.push(...names);
            else if (/title|position|role|job/i.test(axis) && !/seniority|function|level/i.test(axis)) out.titles.push(...names);
        }
    }
    let k = keywords;
    for (let i = 0; i < 2 && typeof k === "string"; i++) {
        try { k = JSON.parse(k); } catch { k = null; }
    }
    if (Array.isArray(k)) {
        for (const x of k) {
            if (x && typeof x === "object" && (x as any).type === "exclude") continue;
            const t = itemText(x).trim();
            if (t) out.keywords.push(t);
        }
    }
    const uniq = (l: string[]) => [...new Set(l.map((s) => s.trim()).filter(Boolean))].slice(0, 60);
    return { titles: uniq(out.titles), industries: uniq(out.industries), keywords: uniq(out.keywords) };
}

export type SegmentLite = { id: string; name: string; titles: string[]; industries: string[]; exclusions: string[] };
export type AudienceVerdict =
    | { kind: "ok"; best: string }
    | { kind: "no_overlap"; titles: string[]; industries: string[] }
    | { kind: "excluded"; segment: string; term: string; on: "title" | "industry" | "keyword" }
    | { kind: "unchecked" };

/**
 * Deterministic overlap of a sheet's (or campaign's) title and industry filters with the ICP segments.
 *   unchecked   no segment has titles or industries, or the sheet filters on neither: nothing to compare
 *   excluded    a filter term equals an exclusion of a segment that otherwise matches
 *   no_overlap  the sheet filters on titles and/or industries and not one of them matches any segment
 */
export function judgeAudience(filters: { titles: string[]; industries: string[]; keywords: string[] }, segments: SegmentLite[]): AudienceVerdict {
    const withCriteria = segments.filter((s) => s.titles.length > 0 || s.industries.length > 0);
    if (withCriteria.length === 0 || (filters.titles.length === 0 && filters.industries.length === 0)) return { kind: "unchecked" };
    let best: { name: string; score: number } | null = null;
    for (const s of withCriteria) {
        const t = overlapShare(filters.titles, s.titles).matched.length;
        const i = overlapShare(filters.industries, s.industries).matched.length;
        const score = t + i;
        if (score > 0 && (!best || score > best.score)) best = { name: s.name, score };
    }
    if (best) {
        const seg = withCriteria.find((s) => s.name === best!.name)!;
        for (const ex of seg.exclusions) {
            const onTitle = filters.titles.find((x) => termsOverlap(x, ex));
            if (onTitle) return { kind: "excluded", segment: seg.name, term: onTitle, on: "title" };
            const onInd = filters.industries.find((x) => termsOverlap(x, ex));
            if (onInd) return { kind: "excluded", segment: seg.name, term: onInd, on: "industry" };
        }
        return { kind: "ok", best: best.name };
    }
    return { kind: "no_overlap", titles: filters.titles.slice(0, 8), industries: filters.industries.slice(0, 8) };
}

// ---------------------------------------------------------------------------
// Coverage gaps: questions leads asked that no passage answers
// ---------------------------------------------------------------------------

export type AskedQuestion = { text: string; source: "bot" | "meeting"; at?: string | null };
export type Passage = { key: string; text: string };
export type CoverageGap = { text: string; count: number; sources: { bot: number; meeting: number }; best_score: number; last_at: string | null };

export const COVERAGE_THRESHOLD = 0.6;

/** Groups near identical questions (same content words) and counts them. The longest wording of a group represents it. */
export function clusterQuestions(questions: AskedQuestion[], similarity = 0.6): { text: string; tokens: Set<string>; count: number; sources: { bot: number; meeting: number }; last_at: string | null }[] {
    const groups: { text: string; tokens: Set<string>; count: number; sources: { bot: number; meeting: number }; last_at: string | null }[] = [];
    for (const q of questions) {
        const tokens = tokenSet(q.text);
        if (tokens.size < 2) continue;
        const g = groups.find((x) => jaccard(x.tokens, tokens) >= similarity);
        if (g) {
            g.count++;
            g.sources[q.source]++;
            if (q.text.length > g.text.length) g.text = q.text;
            if (q.at && (!g.last_at || q.at > g.last_at)) g.last_at = q.at;
            for (const t of tokens) g.tokens.add(t);
        } else groups.push({ text: q.text, tokens, count: 1, sources: { bot: q.source === "bot" ? 1 : 0, meeting: q.source === "meeting" ? 1 : 0 }, last_at: q.at ?? null });
    }
    return groups;
}

/** The questions no passage answers (lexical coverage under the threshold), most asked first. */
export function rankCoverageGaps(questions: AskedQuestion[], passages: Passage[], opts: { threshold?: number; limit?: number } = {}): CoverageGap[] {
    const threshold = opts.threshold ?? COVERAGE_THRESHOLD;
    const sets = passages.map((p) => tokenSet(p.text));
    const gaps: CoverageGap[] = [];
    for (const g of clusterQuestions(questions)) {
        let best = 0;
        for (const s of sets) best = Math.max(best, coverage(g.tokens, s));
        if (best < threshold) gaps.push({ text: g.text, count: g.count, sources: g.sources, best_score: Math.round(best * 100) / 100, last_at: g.last_at });
    }
    gaps.sort((a, b) => b.count - a.count || (b.last_at ?? "").localeCompare(a.last_at ?? "") || a.text.localeCompare(b.text));
    return gaps.slice(0, opts.limit ?? 10);
}

// ---------------------------------------------------------------------------
// Contradictions: candidate pairs of passages from different docs
// ---------------------------------------------------------------------------

export type DocChunkRef = { doc_id: string; doc_title: string; doc_version: number; chunk_index: number; text: string };
export type PairCandidate = { a: DocChunkRef; b: DocChunkRef; similarity: number; facts_a: string[]; facts_b: string[] };

export const MAX_CONTRADICTION_PAIRS = 6;

/**
 * Pairs of passages from DIFFERENT docs about the same thing (lexical similarity) that state different numbers or amounts. A pair where one side's
 * facts contain the other's adds detail rather than conflicts and is skipped. The list is capped, most similar first, so the model judges a few.
 */
export function selectContradictionCandidates(chunks: DocChunkRef[], cap = MAX_CONTRADICTION_PAIRS, minSimilarity = 0.22): PairCandidate[] {
    const info = chunks.map((c) => ({ c, tokens: tokenSet(c.text), facts: factTokens(c.text) })).filter((x) => x.facts.size > 0 && x.tokens.size >= 4);
    const out: PairCandidate[] = [];
    for (let i = 0; i < info.length; i++) {
        for (let j = i + 1; j < info.length; j++) {
            const a = info[i]!;
            const b = info[j]!;
            if (a.c.doc_id === b.c.doc_id) continue;
            const sim = jaccard(a.tokens, b.tokens);
            if (sim < minSimilarity) continue;
            const onlyA = [...a.facts].filter((f) => !b.facts.has(f));
            const onlyB = [...b.facts].filter((f) => !a.facts.has(f));
            if (onlyA.length === 0 || onlyB.length === 0) continue; // equal, or one only adds detail
            // a conflict is about the same kind of fact: a shared unit or both money
            const unit = (f: string) => f.split(" ")[1] ?? "$";
            if (!onlyA.some((f) => onlyB.some((g) => unit(f) === unit(g)))) continue;
            out.push({ a: a.c, b: b.c, similarity: Math.round(sim * 1000) / 1000, facts_a: onlyA.slice(0, 4), facts_b: onlyB.slice(0, 4) });
        }
    }
    out.sort((x, y) => y.similarity - x.similarity || x.a.doc_id.localeCompare(y.a.doc_id) || x.a.chunk_index - y.a.chunk_index);
    // one pair per doc pair and topic keeps the cap from being used up by one document
    const seen = new Set<string>();
    const picked: PairCandidate[] = [];
    for (const p of out) {
        const key = [p.a.doc_id, p.b.doc_id].sort().join("|") + `|${picked.filter((q) => [q.a.doc_id, q.b.doc_id].sort().join("|") === [p.a.doc_id, p.b.doc_id].sort().join("|")).length}`;
        if (seen.has(key)) continue;
        seen.add(key);
        picked.push(p);
        if (picked.length >= cap) break;
    }
    return picked;
}

// ---------------------------------------------------------------------------
// SOP health score
// ---------------------------------------------------------------------------

export type ScoreFinding = { area: Area; check_id: string; severity: Severity; status: FindingStatus };
export type ScoreComponent = { id: string; label: string; weight: number; score: number; open: Record<Severity, number>; note: string };
export type HealthScore = { score: number; components: ScoreComponent[]; basis: "complete" | "deterministic_only"; notes: string[] };

const PENALTY: Record<Severity, number> = { high: 25, medium: 12, low: 5, info: 0 };
const GROUPS: { id: string; label: string; weight: number; areas: Area[]; note: string }[] = [
    { id: "setup", label: "Setup completeness", weight: 30, areas: ["setup"], note: "Follow-ups, senders, working hours, bot knowledge, profile sections, SOPs with a role and an AI job." },
    { id: "compliance", label: "Red lines", weight: 30, areas: ["messaging", "content"], note: "Forbidden words and claims against your messages, bot instructions, drafts and content setup." },
    { id: "alignment", label: "Settings follow the SOP", weight: 25, areas: ["pricing", "bot", "audience", "booking"], note: "Pricing, bot setup, audience filters and meeting types against the SOP and the profile." },
    { id: "knowledge", label: "SOP quality", weight: 20, areas: ["coverage", "consistency"], note: "Questions leads ask that no SOP answers, and documents that disagree." },
];

/** 0 to 100. Starts at 100 per component and loses 25, 12 or 5 points for each open high, medium or low finding. Dismissed, snoozed and fixed findings do not count. */
export function computeHealthScore(findings: ScoreFinding[], opts: { modelRan: boolean; hasSop: boolean }): HealthScore {
    const open = findings.filter((f) => f.status === "open");
    const components: ScoreComponent[] = GROUPS.map((g) => {
        const mine = open.filter((f) => g.areas.includes(f.area));
        const counts: Record<Severity, number> = { high: 0, medium: 0, low: 0, info: 0 };
        for (const f of mine) counts[f.severity]++;
        const penalty = mine.reduce((n, f) => n + PENALTY[f.severity], 0);
        let score = Math.max(0, 100 - penalty);
        let note = g.note;
        if (g.id === "knowledge" && !opts.hasSop) {
            score = Math.min(score, 40);
            note = "No SOP is marked with a role yet, so there is little to check against.";
        }
        return { id: g.id, label: g.label, weight: g.weight, score, open: counts, note };
    });
    const total = Math.round(components.reduce((n, c) => n + c.score * c.weight, 0) / components.reduce((n, c) => n + c.weight, 0));
    const notes: string[] = [];
    if (!opts.modelRan) notes.push("The checks that need judgment (pricing, bot setup, contradictions) have not run, so the score covers the deterministic checks only.");
    return { score: Math.max(0, Math.min(100, total)), components, basis: opts.modelRan ? "complete" : "deterministic_only", notes };
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

export const BRAIN_BUDGET_DEFAULTS = { run_max_calls: 6, fill_max_calls: 3, day_max_calls: 40, day_max_tokens: 300_000 } as const;
export const BRAIN_BUDGET_RANGES = {
    run_max_calls: { min: 1, max: 12 }, fill_max_calls: { min: 1, max: 6 }, day_max_calls: { min: 2, max: 200 }, day_max_tokens: { min: 20_000, max: 2_000_000 },
} as const;

export type BudgetLimits = { run_max_calls: number; fill_max_calls: number; day_max_calls: number; day_max_tokens: number };
export type BudgetUsage = { calls: number; tokens: number };
export type BudgetState = "ok" | "exhausted";

export function resolveBudget(raw: Partial<Record<keyof BudgetLimits, number | null | undefined>> | null): BudgetLimits {
    const out = { ...BRAIN_BUDGET_DEFAULTS } as BudgetLimits;
    for (const k of Object.keys(BRAIN_BUDGET_DEFAULTS) as (keyof BudgetLimits)[]) {
        const v = raw?.[k];
        if (v === null || v === undefined || !Number.isFinite(Number(v))) continue;
        const r = BRAIN_BUDGET_RANGES[k];
        out[k] = Math.max(r.min, Math.min(r.max, Math.floor(Number(v))));
    }
    return out;
}

/** exhausted when the day's calls or tokens are used up. A call that is about to start needs one call of room. */
export function budgetState(limits: BudgetLimits, used: BudgetUsage): BudgetState {
    return used.calls >= limits.day_max_calls || used.tokens >= limits.day_max_tokens ? "exhausted" : "ok";
}
