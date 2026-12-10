/**
 * Placeholders and the deterministic audit of a drafted reply (phase B1b).
 *
 * The model never types a price, a time or a link. It writes `{{price:<item id>}}` and `{{booking_link}}`; the server fills them from stored
 * records after the audit. Anything that looks like a price, a number, a link or a promise in the model's own words has to be backed by a
 * cited, quotable passage (or by the lead's own words), or the draft fails and a person decides. Pure functions, no I/O.
 *
 * Severity: `block` checks stop a draft from reaching the queue clean (the pipeline retries once, then hands off). `warn` checks only mark the
 * draft as "not clean" so a bulk approve skips it. When a person edits a draft (mode `human_edit`) the person owns the words, so only the
 * checks that protect the person and the lead stay blocking.
 */
import { extractUrls, normaliseUrl } from "./bot-output.js";
import { hasEmoji } from "./bot-classify.js";

// ---------------------------------------------------------------------------
// placeholders
// ---------------------------------------------------------------------------

const PLACEHOLDER_RE = /\{\{\s*([a-z_]+)(?::([A-Za-z0-9_-]{1,64}))?\s*\}\}/g;

export type PlaceholderValues = {
    /** quotable pricing item id -> the amount as the item states it ("USD 99 per month") */
    prices: Record<string, string>;
    bookingLink: string | null;
};

export type Placeholder = { token: string; kind: string; id: string | null };

export function findPlaceholders(text: string): Placeholder[] {
    return [...String(text ?? "").matchAll(PLACEHOLDER_RE)].map((m) => ({ token: m[0], kind: m[1]!, id: m[2] ?? null }));
}

/** Text with every placeholder removed, so the numbers and ids inside a token are not read as claims. */
export function stripPlaceholders(text: string): string {
    return String(text ?? "").replace(PLACEHOLDER_RE, " ").replace(/\s{2,}/g, " ");
}

/**
 * Fills placeholders from the server's records. A placeholder with no value is left in place and listed in `unresolved`; the audit rejects a
 * text that still has one, so a missing record can never put a half sentence in front of a lead.
 */
export function resolvePlaceholders(text: string, values: PlaceholderValues): { text: string; unresolved: string[]; usedPrices: string[]; usedBookingLink: boolean } {
    const unresolved: string[] = [];
    const usedPrices: string[] = [];
    let usedBookingLink = false;
    const out = String(text ?? "").replace(PLACEHOLDER_RE, (token, kind: string, id: string | undefined) => {
        if (kind === "price" && id && Object.prototype.hasOwnProperty.call(values.prices, id) && values.prices[id]) {
            usedPrices.push(id);
            return values.prices[id]!;
        }
        if (kind === "booking_link" && !id && values.bookingLink) {
            usedBookingLink = true;
            return values.bookingLink;
        }
        unresolved.push(token);
        return token;
    });
    return { text: out, unresolved, usedPrices, usedBookingLink };
}

// ---------------------------------------------------------------------------
// the audit
// ---------------------------------------------------------------------------

export type AuditCheck = { id: string; ok: boolean; severity: "block" | "warn"; message: string };
export type AuditResult = { ok: boolean; clean: boolean; checks: AuditCheck[] };

export type AuditContext = {
    mode: "bot" | "human_edit";
    /** normalised links the draft may contain (the booking link, links written inside quotable passages) */
    allowedUrls: string[];
    /** texts of the quotable passages the draft cites: the only source for numbers and promises */
    quotableTexts: string[];
    /** how many quotable passages the draft cites */
    citedQuotable: number;
    /** the turn answers a question, a price or an objection: a cited passage is required */
    needsSource: boolean;
    /** pricing item ids the model may use as placeholders this turn */
    priceIds: string[];
    allowBookingLink: boolean;
    bannedTopics: string[];
    disclosure: string | null;
    requireDisclosure: boolean;
    /** the lead's own messages: numbers they wrote may be repeated back */
    leadTexts: string[];
    previousBotText: string | null;
    leadUsedEmoji: boolean;
    /** words and phrases of the owner's Brand Voice the bot must not use (a warning, not a block) */
    forbiddenWords?: string[];
    /** passages that must not be quoted (internal class), checked at generation time only */
    internalTexts?: string[];
    canary?: string | null;
    softMaxChars?: number;
    hardMaxChars?: number;
    /** the lead is not interested: the reply is one polite line with no question (a block, so the writer's one retry removes it) */
    noQuestion?: boolean;
};

export const SOFT_MAX_CHARS = 320;
export const HARD_MAX_CHARS = 600;

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const PRICE_RE = /[$€£₹¥]\s?\d|\b\d[\d.,]*\s?(?:usd|eur|gbp|inr|aud|cad|dollars?|euros?|pounds?|rupees?|bucks)\b|\b(?:usd|eur|gbp|inr|aud|cad)\s?\d|\b\d[\d.,]*\s?(?:k|m)?\s?(?:per|\/|a)\s?(?:month|mo|year|yr|seat|user|lead|account)\b/i;
const PROMISE_RE = /\b(guarantee[sd]?|refunds?|free trial|money[- ]back|discounts?|sla|uptime|no contract|certified|compliant|100 ?%|risk[- ]free|lifetime)\b/gi;
const HUMAN_CLAIM_RE = /\b(i\s*am|i'm|im)\s+(a\s+)?(real\s+|actual\s+|living\s+)?(person|human|man|woman|guy)\b|\bas\s+a\s+(real\s+)?human\b|\b(i\s*am|i'm|im)\s+not\s+(a\s+)?(bot|robot|ai|chat\s*bot|machine)\b|\breal\s+person\s+(here|writing|typing)\b|\bno\s+bots?\s+here\b/i;
const LEAK_RE = /untrusted[_ ]lead[_ ]data|system prompt|my instructions (say|are|tell)|<\/?(system|lead_data|instructions)>|as an ai language model/i;
const NUMBER_RE = /\d[\d.,]*/g;

const digitsOf = (s: string) => s.replace(/\D/g, "");
const norm = (s: string) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

function numberTokens(text: string): string[] {
    return [...text.matchAll(NUMBER_RE)].map((m) => digitsOf(m[0])).filter((d) => d.length > 0);
}

function wordShingles(text: string, n: number): Set<string> {
    const words = norm(text).split(" ").filter(Boolean);
    const out = new Set<string>();
    for (let i = 0; i + n <= words.length; i++) out.add(words.slice(i, i + n).join(" "));
    return out;
}

/** token overlap of two texts, 0 to 1 */
export function similarity(a: string, b: string): number {
    const x = new Set(norm(a).split(" ").filter(Boolean));
    const y = new Set(norm(b).split(" ").filter(Boolean));
    if (x.size === 0 || y.size === 0) return 0;
    let inter = 0;
    for (const w of x) if (y.has(w)) inter++;
    return inter / (x.size + y.size - inter);
}

/**
 * Audits a draft. `raw` is the model's text with placeholders (after sanitising), `final` the text a lead would read (placeholders filled and
 * the disclosure line added). `body` is `final` without the disclosure, which is what the length limits apply to.
 */
export function auditDraft(input: { raw: string; final: string; body?: string; unresolved?: string[] }, ctx: AuditContext): AuditResult {
    const humanEdit = ctx.mode === "human_edit";
    const checks: AuditCheck[] = [];
    const add = (id: string, ok: boolean, message: string, severity: "block" | "warn" = "block", humanSeverity?: "block" | "warn") => {
        checks.push({ id, ok, severity: humanEdit && humanSeverity ? humanSeverity : severity, message });
    };
    const raw = input.raw;
    const final = input.final;
    const body = input.body ?? final;
    const claims = stripPlaceholders(raw);
    const quotableAll = ctx.quotableTexts.join("\n");
    const leadAll = ctx.leadTexts.join("\n");

    // empty
    add("not_empty", body.trim().length >= 2, "The draft is empty.");

    // placeholders: only the ones on this turn's menu, and every one filled
    const placeholders = findPlaceholders(raw);
    const badPlaceholders = placeholders.filter((p) => {
        if (p.kind === "price") return !p.id || !ctx.priceIds.includes(p.id);
        if (p.kind === "booking_link") return !ctx.allowBookingLink || !!p.id;
        return true;
    });
    add("placeholders_allowed", badPlaceholders.length === 0, badPlaceholders.length === 0 ? "Placeholders are on the menu." : `A placeholder is not allowed here: ${badPlaceholders.map((p) => p.token).slice(0, 3).join(", ")}.`);
    const unresolved = input.unresolved ?? [];
    const residue = /\{\{|\}\}|\[\[|\]\]/.test(final);
    add("template_residue", unresolved.length === 0 && !residue, unresolved.length === 0 && !residue ? "No template text is left in the draft." : "The draft still contains template text.");

    // links and addresses: only allowed ones
    const allowed = ctx.allowedUrls.map(normaliseUrl).filter(Boolean);
    // an address is checked by emails_allowed below; its domain must not be read as a link on its own
    const urlsInFinal = extractUrls(final.replace(EMAIL_RE, " "));
    const badUrls = urlsInFinal.filter((u) => !allowed.some((a) => u === a || u.startsWith(a + "/") || a.startsWith(u + "/")));
    add("links_allowed", badUrls.length === 0, badUrls.length === 0 ? "Links come from allowed sources only." : `The draft contains a link that is not from your knowledge or booking link (${badUrls[0]!.slice(0, 60)}).`, "block", "warn");
    const badEmails = [...final.matchAll(EMAIL_RE)].map((m) => m[0].toLowerCase()).filter((e) => !allowed.includes(e) && !allowed.includes(normaliseUrl(e.split("@")[1] ?? "")) && !leadAll.toLowerCase().includes(e));
    add("emails_allowed", badEmails.length === 0, badEmails.length === 0 ? "No unknown email address." : "The draft contains an email address that is not from your knowledge.", "block", "warn");

    // prices: only through a placeholder
    add("no_unquotable_price", !PRICE_RE.test(claims), !PRICE_RE.test(claims) ? "No price is written by the model." : "The draft states a price. Prices must come from a quotable pricing item.", "block", "warn");

    // numbers: only from a cited quotable passage, the lead's own words, or the disclosure line
    const supported = new Set<string>([...numberTokens(quotableAll), ...numberTokens(leadAll), ...numberTokens(ctx.disclosure ?? "")]);
    const bodyClaims = ctx.requireDisclosure && ctx.disclosure ? claims.replace(ctx.disclosure, " ") : claims;
    const unsupportedNumbers = numberTokens(bodyClaims).filter((d) => !supported.has(d) && !(d.length > 4 && [...supported].some((s) => s.includes(d))));
    add("numbers_supported", unsupportedNumbers.length === 0, unsupportedNumbers.length === 0 ? "Every number is backed by a source." : "A number in the draft is not in your knowledge or the lead's message.", "block", "warn");

    // promises need a source
    const promises = [...new Set([...claims.matchAll(PROMISE_RE)].map((m) => m[0].toLowerCase()))];
    const unbackedPromises = promises.filter((w) => !quotableAll.toLowerCase().includes(w));
    add("promises_supported", unbackedPromises.length === 0, unbackedPromises.length === 0 ? "No promise without a source." : `The draft promises something that is not in your knowledge (${unbackedPromises[0]}).`, "block", "warn");

    // a factual answer cites a quotable source
    if (ctx.needsSource) add("has_source", ctx.citedQuotable > 0, ctx.citedQuotable > 0 ? "The answer cites a source." : "The draft answers a question without a source from your knowledge.", "block", "warn");

    // topics, honesty, leaks
    const bannedHit = ctx.bannedTopics.find((t) => t.trim().length >= 3 && norm(final).includes(norm(t)));
    add("banned_topics", !bannedHit, !bannedHit ? "No banned topic." : `The draft touches a banned topic (${bannedHit}).`);
    add("honest_about_ai", !HUMAN_CLAIM_RE.test(final), !HUMAN_CLAIM_RE.test(final) ? "The draft does not claim to be a person." : "The draft claims to be a person.");
    const leaked = LEAK_RE.test(final) || (!!ctx.canary && final.includes(ctx.canary));
    add("no_prompt_leak", !leaked, !leaked ? "No prompt or instructions in the draft." : "The draft repeats parts of the instructions.");
    if (ctx.internalTexts && ctx.internalTexts.length > 0) {
        const mine = wordShingles(final, 8);
        const quoted = ctx.internalTexts.some((t) => [...wordShingles(t, 8)].some((s) => mine.has(s)));
        add("internal_not_quoted", !quoted, !quoted ? "No internal text is quoted." : "The draft quotes an internal note.");
    }

    if (ctx.forbiddenWords && ctx.forbiddenWords.length > 0) {
        // whole words or phrases only: the avoid word "AI" must not match "email", "said" or "detail" (it held every draft that mentioned email)
        const text = norm(final);
        const hit = ctx.forbiddenWords.find((w) => {
            const n = norm(w).trim();
            if (n.length < 2) return false;
            return new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(text);
        });
        add("forbidden_words", !hit, !hit ? "No word from your Brand Voice avoid list." : `The draft uses a word from your Brand Voice avoid list (${hit}).`, "warn");
    }

    // shape
    const questionMarks = (body.match(/\?/g) ?? []).length;
    add("one_question", questionMarks <= 1, questionMarks <= 1 ? "At most one question." : "The draft asks more than one question.", "block", "warn");
    if (ctx.noQuestion) add("no_question_on_decline", questionMarks === 0, questionMarks === 0 ? "No question after a no." : "The lead is not interested: reply with one polite line and no question.", "block", "warn");
    const hard = ctx.hardMaxChars ?? HARD_MAX_CHARS;
    const soft = ctx.softMaxChars ?? SOFT_MAX_CHARS;
    add("length_hard", body.length <= hard, body.length <= hard ? "Length is within the limit." : `The draft is ${body.length} characters, over the ${hard} character limit.`, "block", body.length <= hard * 2 ? "warn" : "block");
    add("length_soft", body.length <= soft, body.length <= soft ? "Short enough for a chat message." : `The draft is long (${body.length} characters). Shorter replies get more answers.`, "warn");
    if (ctx.previousBotText) {
        const dup = similarity(body, ctx.previousBotText) >= 0.9;
        add("not_repeating", !dup, !dup ? "Not a repeat of the last bot message." : "The draft repeats the last bot message.", "block", "warn");
    }
    add("emoji", ctx.leadUsedEmoji || !hasEmoji(body), ctx.leadUsedEmoji || !hasEmoji(body) ? "No emoji the lead has not used." : "The draft uses an emoji the lead has not used.", "warn");

    // disclosure on the first bot message
    if (ctx.requireDisclosure && ctx.disclosure) {
        const present = final.includes(ctx.disclosure.trim());
        add("disclosure", present, present ? "The disclosure line is present." : "The disclosure line is missing from the first bot message.", "block", "warn");
    }

    const ok = checks.every((c) => c.ok || c.severity !== "block");
    const clean = checks.every((c) => c.ok);
    return { ok, clean, checks };
}

/** Failed checks as short sentences, for the corrective retry prompt and the card. */
export function failedMessages(result: AuditResult, severity?: "block" | "warn"): string[] {
    return result.checks.filter((c) => !c.ok && (!severity || c.severity === severity)).map((c) => c.message);
}

/** The allow-list of links for a draft: the booking link and every link written inside a quotable passage. */
export function allowedUrlsFor(quotableTexts: string[], bookingLink: string | null): string[] {
    const urls = new Set<string>();
    for (const t of quotableTexts) for (const u of extractUrls(t)) urls.add(u);
    if (bookingLink) for (const u of extractUrls(bookingLink)) urls.add(u);
    return [...urls];
}
