/**
 * The learning loop (migration 72): the pure rules. No database and no network in this file, so every rule is table-testable.
 *
 *   - the closed lists: signal kinds and statuses, proposal kinds and statuses, defaults and ranges
 *   - redaction of everything that becomes a signal: emails, links, phone numbers, handles, long numbers, the names of leads and people
 *   - the word level diff between a bot draft and what was sent (what people removed and added, how heavily it was edited)
 *   - the guard on what the model may write into a proposal: no ids, no addresses, no links, no phone numbers, no prices
 *   - the shapes of the model's reply (handles S1, T2, never ids) and of each kind of change
 *   - fingerprints (the same idea has the same fingerprint, which is how a dismissed idea stays away)
 */
import { z } from "zod";
import { contentTokens, fingerprint, fold, sha } from "./brain-check.js";

// ---------------------------------------------------------------------------
// Closed lists and defaults
// ---------------------------------------------------------------------------

export const SIGNAL_KINDS = ["objection", "question", "draft_removed", "draft_added", "handoff_reason", "lost_reason", "outcome_pattern", "coverage_gap"] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];
export const SIGNAL_LABEL: Record<SignalKind, string> = {
    objection: "Objection", question: "Question asked", draft_removed: "Removed from drafts", draft_added: "Added to drafts", handoff_reason: "Handoff reason",
    lost_reason: "Lost deal", outcome_pattern: "Outcome pattern", coverage_gap: "Not covered by an SOP",
};
/** Outcome patterns are statistics, not wording: they give the model context but never support a proposal on their own. */
export const CONTEXT_ONLY_KINDS: readonly SignalKind[] = ["outcome_pattern"];

export const SIGNAL_STATUSES = ["new", "used", "dismissed"] as const;
export type SignalStatus = (typeof SIGNAL_STATUSES)[number];

export const PROPOSAL_KINDS = ["sop_edit", "new_objection_answer", "new_faq", "playbook_rule_tweak", "template_edit", "profile_red_line"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
export const PROPOSAL_LABEL: Record<ProposalKind, string> = {
    sop_edit: "SOP edit", new_objection_answer: "New objection answer", new_faq: "New FAQ", playbook_rule_tweak: "Playbook rule change", template_edit: "Template edit", profile_red_line: "New red line",
};
export const PROPOSAL_STATUSES = ["proposed", "accepted", "dismissed", "stale"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];
export const PROPOSAL_SOURCES = ["weekly", "manual", "agent", "experiment"] as const;
export type ProposalSource = (typeof PROPOSAL_SOURCES)[number];

export const LEARNING_DEFAULTS = {
    min_occurrences: 3,
    experiment_min_sample: 100,
    suppress_days: 30,
    window_days: 90,
    /** the model reads at most this many signals and candidate targets per scan */
    max_signals_for_model: 30,
    max_proposals_per_scan: 6,
    max_calls_per_scan: 3,
    max_evidence_refs: 25,
    weekly_days: 7,
} as const;
export const LEARNING_RANGES = {
    min_occurrences: { min: 2, max: 20 },
    experiment_min_sample: { min: 30, max: 5000 },
} as const;

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

const NAME_WORD = "[A-Z\\u00C0-\\u00DE][\\p{L}'\\u2019-]{1,}";
/** A keyword that matches in any case while the name after it must start with a capital letter (the u flag has no inline case switch). */
const ci = (words: string[]) => `(?:${words.map((w) => [...w].map((c) => (/[a-z]/i.test(c) ? `[${c.toLowerCase()}${c.toUpperCase()}]` : c === " " ? "\\s+" : c === "'" ? "['\\u2019]" : c)).join("")).join("|")})`;
const GREETING_RE = new RegExp(`\\b(${ci(["hi", "hello", "hey", "dear", "thanks", "thank you", "cheers", "regards", "best", "sincerely", "good morning", "good afternoon", "good evening"])})[,\\s]+(${NAME_WORD}(?:\\s+${NAME_WORD})?)`, "gu");
const INTRO_RE = new RegExp(`\\b(${ci(["my name is", "i am", "i'm", "this is", "it's", "call me", "name's"])})\\s+(${NAME_WORD}(?:\\s+${NAME_WORD})?)`, "gu");
const TITLE_RE = new RegExp(`\\b(${ci(["mr", "mrs", "ms", "miss", "dr", "prof"])})\\.?\\s+(${NAME_WORD}(?:\\s+${NAME_WORD})?)`, "gu");
const SIGNOFF_RE = new RegExp(`(^|\\n)\\s*[-\\u2013\\u2014]\\s*(${NAME_WORD}(?:\\s+${NAME_WORD})?)\\s*$`, "gu");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Removes everything that could identify a person from text that becomes a signal. Order matters: links and addresses first, then numbers, then names.
 * Names are removed in two ways: the names the caller knows (the lead and the person the record is about) wherever they appear, and the
 * patterns people use to say a name (a greeting, "my name is", a title, a sign-off). Company and product names stay: they are what an SOP is about.
 */
export function redactSignalText(input: unknown, opts: { names?: (string | null | undefined)[]; max?: number } = {}): string {
    let t = String(input ?? "");
    t = t
        .replace(/https?:\/\/\S+/gi, "[link]")
        .replace(/\bwww\.\S+/gi, "[link]")
        .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]")
        .replace(/\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|ai|app|dev|de|uk|in|fr|nl|es|it|us|ca|au|ch|se|no|dk|biz|info|me|ly|so|to|xyz)(?:\/\S*)?\b/gi, (m) => (/^[\d.]+$/.test(m) ? m : "[link]"))
        .replace(/(^|[\s(])@[A-Za-z0-9_.]{2,}/g, "$1[handle]")
        .replace(/\+?\d[\d\s().-]{6,}\d/g, "[number]")
        .replace(/\b\d{5,}\b/g, "[number]");
    const known = new Set<string>();
    for (const full of opts.names ?? []) {
        const name = String(full ?? "").trim();
        if (!name) continue;
        if (name.length >= 2) known.add(name);
        for (const part of name.split(/\s+/)) if (part.length >= 2) known.add(part);
    }
    for (const n of [...known].sort((a, b) => b.length - a.length)) t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(n)}(?![\\p{L}\\p{N}])`, "giu"), "[name]");
    t = t
        .replace(TITLE_RE, (_m, g) => `${g} [name]`)
        .replace(GREETING_RE, (_m, g) => `${g} [name]`)
        .replace(INTRO_RE, (_m, g) => `${g} [name]`)
        .replace(SIGNOFF_RE, (_m, lead) => `${lead}- [name]`);
    // "call me on [number]" and "mail [email]" say nothing about the topic: the whole contact request goes, not just the address
    t = t.replace(/[\s,;.]*\b(?:call|phone|ring|mail|e-?mail|write|text|reach|contact|ping|dm|message)\b(?:\s+(?:me|us|him|her|them))?(?:\s+(?:on|at|to|via|by))?\s+\[(?:number|email|link|handle)\]\.?/gi, "");
    t = t.replace(/(\[name\][\s,]*){2,}/g, "[name] ").replace(/\s+/g, " ").trim();
    const max = opts.max ?? 300;
    return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** True when redacted text still holds something that must never be stored. Used as a last check before a signal is written. */
export function leaksPersonalData(text: string): boolean {
    return /[\w.+-]+@[\w-]+\.[\w.-]+/.test(text) || /https?:\/\//i.test(text) || /\bwww\./i.test(text) || /\+?\d[\d\s().-]{6,}\d/.test(text);
}

// ---------------------------------------------------------------------------
// Fingerprints
// ---------------------------------------------------------------------------

/** The same idea in different words gets the same fingerprint: the first eight content words of the text, sorted. 40 hex characters. */
export function contentFingerprint(kind: string, text: string): string {
    const tokens = [...new Set(contentTokens(text))].sort().slice(0, 8);
    return sha(`${kind}␟${tokens.join(" ") || fold(text)}`).slice(0, 40);
}
export const idFingerprint = (...parts: (string | number | null | undefined)[]) => sha(parts.map((p) => String(p ?? "")).join("␟")).slice(0, 40);
export { fingerprint };

// ---------------------------------------------------------------------------
// Draft edits: what the SOP did not know
// ---------------------------------------------------------------------------

export type WordDiff = { removed: string[]; added: string[]; ratio: number; changed: number; before_words: number; after_words: number };
const MAX_DIFF_WORDS = 400;

/** Word level diff by the longest common subsequence. `ratio` is the share of words that changed (0 same, 1 completely different). */
export function wordDiff(before: string, after: string): WordDiff {
    const a = String(before ?? "").split(/\s+/).filter(Boolean).slice(0, MAX_DIFF_WORDS);
    const b = String(after ?? "").split(/\s+/).filter(Boolean).slice(0, MAX_DIFF_WORDS);
    const norm = (w: string) => fold(w);
    const na = a.map(norm);
    const nb = b.map(norm);
    const n = a.length;
    const m = b.length;
    const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = na[i] === nb[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    const removed: string[] = [];
    const added: string[] = [];
    let curR: string[] = [];
    let curA: string[] = [];
    const flush = () => {
        if (curR.length) removed.push(curR.join(" "));
        if (curA.length) added.push(curA.join(" "));
        curR = [];
        curA = [];
    };
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (na[i] === nb[j]) { flush(); i++; j++; }
        else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) curR.push(a[i++]!);
        else curA.push(b[j++]!);
    }
    while (i < n) curR.push(a[i++]!);
    while (j < m) curA.push(b[j++]!);
    flush();
    const lcs = dp[0]![0]!;
    const changed = n - lcs + (m - lcs);
    const ratio = n + m === 0 ? 0 : changed / (n + m);
    return { removed, added, ratio: Math.round(ratio * 1000) / 1000, changed, before_words: n, after_words: m };
}

/** A draft counts as heavily edited when at least a third of its words changed. */
export const HEAVY_EDIT_RATIO = 0.33;
export const isHeavyEdit = (d: WordDiff) => d.ratio >= HEAVY_EDIT_RATIO && d.changed >= 6;

/** Removed or added phrases worth counting: split into clauses (at sentence ends, semicolons and " and "), then two to twelve words with some content. */
export function usablePhrases(runs: string[]): string[] {
    const clauses = runs.flatMap((r) => r.split(/[.!?;]+\s+|[.!?;]+$|\s+(?:and|but|while)\s+/i));
    return clauses.map((r) => r.replace(/^[\s,.;:!?-]+|[\s,.;:!?-]+$/g, "")).filter((r) => {
        const words = r.split(/\s+/).filter(Boolean);
        return words.length >= 2 && words.length <= 12 && contentTokens(r).length >= 2;
    });
}

// ---------------------------------------------------------------------------
// What the model may write
// ---------------------------------------------------------------------------

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const LONG_ID_RE = /\b[0-9a-f]{24,}\b/i;
const MONEY_RE = /(?:[$€£₹]\s?\d|\b\d[\d,.]*\s?(?:usd|eur|gbp|inr|dollars?|euros?|pounds?|rupees?)\b|\b\d[\d,.]*\s?(?:k|m)\s?(?:per|\/)\s?(?:month|year|seat|user)\b|\bper (?:month|year|seat|user)\b.*\d)/i;

/** A reason when the text holds something the model must never output (an id, an address, a link, a phone number, a price), else null. */
export function outputProblem(text: string): string | null {
    const t = String(text ?? "");
    if (UUID_RE.test(t) || LONG_ID_RE.test(t)) return "an id";
    if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(t)) return "an email address";
    if (/https?:\/\/|\bwww\./i.test(t)) return "a link";
    if (/\+?\d[\d\s().-]{7,}\d/.test(t)) return "a phone number";
    if (MONEY_RE.test(t)) return "a price";
    return null;
}

const text = (max: number) => z.string().trim().min(1).max(max);
const handle = (prefix: string) => z.string().trim().regex(new RegExp(`^${prefix}\\d{1,3}$`, "i")).transform((s) => s.toUpperCase());

const CHANGES = {
    sop_edit: z.object({ text: text(1500) }).strict(),
    new_objection_answer: z.object({ objection: text(300), answer: text(1200) }).strict(),
    new_faq: z.object({ question: text(300), answer: text(1200) }).strict(),
    playbook_rule_tweak: z.object({
        field: z.enum(["delay_minutes", "cooldown_hours", "action_text"]),
        number: z.number().int().min(0).max(60 * 24 * 30).optional(),
        action_index: z.number().int().min(0).max(5).optional(),
        text: text(1200).optional(),
    }).strict(),
    template_edit: z.object({ message: text(2000) }).strict(),
    profile_red_line: z.object({ list: z.enum(["forbidden_words", "forbidden_claims", "forbidden_topics"]), phrase: text(160) }).strict(),
} as const;
export type ProposalChange<K extends ProposalKind = ProposalKind> = z.infer<(typeof CHANGES)[K]>;

export const PREFIX: Record<ProposalKind, "D" | "K" | "R" | "M" | "P"> = { sop_edit: "D", new_objection_answer: "K", new_faq: "K", playbook_rule_tweak: "R", template_edit: "M", profile_red_line: "P" };

const proposalShape = z.object({
    kind: z.enum(PROPOSAL_KINDS),
    target: z.string().trim().max(8).optional(),
    title: text(160),
    rationale: text(500),
    signals: z.array(handle("S")).min(1).max(8),
    change: z.record(z.unknown()),
}).strict();
export const proposalReplySchema = z.object({ proposals: z.array(z.unknown()).max(30) }).strict();

export type RawProposal = { kind: ProposalKind; target: string | null; title: string; rationale: string; signals: string[]; change: any };
export type ProposalDrop = { index: number; reason: string };

/**
 * Validates the model's reply. Anything outside the shape is dropped with a reason, never repaired: wrong keys, an unknown kind, signal or
 * target handles that are not handles, text with an id, address, link, phone number or price. Handle lookups (does S3 exist?) are the service's job.
 */
export function parseProposalReply(reply: unknown): { proposals: RawProposal[]; dropped: ProposalDrop[] } | null {
    const top = proposalReplySchema.safeParse(reply);
    if (!top.success) return null;
    const proposals: RawProposal[] = [];
    const dropped: ProposalDrop[] = [];
    top.data.proposals.forEach((raw, index) => {
        const p = proposalShape.safeParse(raw);
        if (!p.success) { dropped.push({ index, reason: "wrong shape" }); return; }
        const c = (CHANGES[p.data.kind] as z.ZodTypeAny).safeParse(p.data.change);
        if (!c.success) { dropped.push({ index, reason: "wrong change for this kind" }); return; }
        const change = c.data as any;
        const texts = [p.data.title, p.data.rationale, ...Object.values(change).filter((v) => typeof v === "string")] as string[];
        for (const t of texts) {
            const bad = outputProblem(t);
            if (bad) { dropped.push({ index, reason: `contains ${bad}` }); return; }
        }
        if (p.data.kind === "playbook_rule_tweak") {
            if (change.field === "action_text" ? !change.text : change.number === undefined) { dropped.push({ index, reason: "the change does not say the new value" }); return; }
        }
        const needsTarget = p.data.kind !== "new_objection_answer" && p.data.kind !== "new_faq" && p.data.kind !== "profile_red_line";
        const target = p.data.target ? p.data.target.toUpperCase() : null;
        if (needsTarget && (!target || !new RegExp(`^${PREFIX[p.data.kind]}\\d{1,3}$`).test(target))) { dropped.push({ index, reason: "no valid target" }); return; }
        proposals.push({ kind: p.data.kind, target: needsTarget ? target : null, title: p.data.title, rationale: p.data.rationale, signals: [...new Set(p.data.signals)], change });
    });
    return { proposals, dropped };
}

/** The fingerprint of a proposal: the kind, what it is about and the content words of the change. */
export function proposalFingerprint(kind: ProposalKind, targetKey: string | null, change: Record<string, unknown>): string {
    const body = Object.values(change).filter((v) => typeof v === "string" || typeof v === "number").map(String).join(" ");
    const tokens = [...new Set(contentTokens(body))].sort().slice(0, 10).join(" ");
    return idFingerprint("proposal", kind, targetKey ?? "", tokens || fold(body));
}

/** Does a signal count enough, in the workspace's own threshold, to support a proposal? Context only kinds never do. */
export const signalQualifies = (s: { kind: SignalKind; count: number; status: SignalStatus }, minOccurrences: number) =>
    s.status !== "dismissed" && !CONTEXT_ONLY_KINDS.includes(s.kind) && s.count >= minOccurrences;

/** A short text diff for display and for the stored `diff_json`: lines removed and added, from a word diff over the two texts. */
export function lineDiff(before: string, after: string): { op: "same" | "add" | "del"; text: string }[] {
    const a = String(before ?? "").split(/\r?\n/);
    const b = String(after ?? "").split(/\r?\n/);
    const n = a.length;
    const m = b.length;
    const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    const out: { op: "same" | "add" | "del"; text: string }[] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) { out.push({ op: "same", text: a[i]! }); i++; j++; }
        else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ op: "del", text: a[i++]! });
        else out.push({ op: "add", text: b[j++]! });
    }
    while (i < n) out.push({ op: "del", text: a[i++]! });
    while (j < m) out.push({ op: "add", text: b[j++]! });
    return out;
}
