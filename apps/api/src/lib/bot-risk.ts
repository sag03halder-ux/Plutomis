/**
 * Deterministic risk of a drafted reply (phase B2, Assist). Pure functions, no I/O, no model: the same facts always give the same answer, so
 * "what may be sent without a person" is a table that can be tested and read, not a feeling.
 *
 *   low      Assist may send it by itself (every other Assist condition must hold too, see services/bot/autonomy)
 *   medium   a person approves it (it stays a draft in the review queue)
 *   high     a person approves it, and the reason is shown prominently (stop or complaint signs, legal words, injection, failed checks)
 *
 * A reply is low risk only when NO reason fires. The lead's own words are screened here again with patterns (defence in depth): the classifier
 * already hands most of these to a person, but a draft that slipped past it must not be sent because of one misread.
 */
import { injectionRules } from "./bot-classify.js";

export type RiskLevel = "low" | "medium" | "high";
export type RiskReason = { code: string; level: "medium" | "high"; message: string };

export type RiskThresholds = {
    /** classifier and writer confidence at or above this (Assist default 0.85, plan section 6.2) */
    minConfidence: number;
    /** best cited quotable passage score at or above this */
    minScore: number;
    /** draft body longer than this is not low risk */
    maxChars: number;
    /** the previous message of the thread older than this many days: the lead comes back after a long silence */
    silenceDays: number;
    /** a lead message longer than this is not a simple one */
    maxLeadChars: number;
};

export const DEFAULT_RISK_THRESHOLDS: RiskThresholds = {
    minConfidence: 0.85,
    minScore: 0.7,
    maxChars: 280,
    silenceDays: 7,
    maxLeadChars: 600,
};

export function riskThresholdsFromEnv(env: NodeJS.ProcessEnv = process.env): RiskThresholds {
    const n = (v: string | undefined, d: number) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
    return {
        minConfidence: Math.min(Math.max(n(env.BOT_ASSIST_MIN_CONFIDENCE, DEFAULT_RISK_THRESHOLDS.minConfidence), 0.5), 1),
        minScore: Math.min(Math.max(n(env.BOT_ASSIST_MIN_SCORE, DEFAULT_RISK_THRESHOLDS.minScore), 0.5), 1),
        maxChars: Math.min(Math.max(n(env.BOT_ASSIST_MAX_CHARS, DEFAULT_RISK_THRESHOLDS.maxChars), 80), 600),
        silenceDays: Math.min(Math.max(n(env.BOT_ASSIST_SILENCE_DAYS, DEFAULT_RISK_THRESHOLDS.silenceDays), 1), 60),
        maxLeadChars: DEFAULT_RISK_THRESHOLDS.maxLeadChars,
    };
}

/** Intents Assist may answer by itself. Everything else (objection, meeting, other, anything unknown) is a person's. */
export const LOW_RISK_INTENTS = ["question", "price", "interest", "ack"] as const;

export type RiskInput = {
    intent: string;
    sentiment: "positive" | "neutral" | "negative" | null;
    /** classification flags (stop, angry, legal, pricing_exception, talk_to_person, injection, profile_injection, banned_topic, existing_customer, low_confidence ...) */
    flags: string[];
    classifierConfidence: number | null;
    writerConfidence: number | null;
    /** the lead's trailing message(s) */
    leadText: string;
    /** the text that would be sent, without the disclosure line */
    draftBody: string;
    audit: { ok: boolean; clean: boolean };
    needsKnowledge: boolean;
    /** the quotable passages the draft cites, with their retrieval scores */
    citedQuotable: { score: number; source_type: string }[];
    /** the draft quotes an amount through a price placeholder, from a quotable pricing item */
    priceQuoted: boolean;
    pricingPolicy: "quote_allowed" | "range_only" | "handoff";
    /** the draft carries the booking link */
    bookingLinkInDraft: boolean;
    botHasSpoken: boolean;
    windowTurns: number;
    maxTurns: number;
    /** days since the last message of the thread before the lead's newest one; null when unknown */
    silenceDays: number | null;
    facts: {
        /** the lead asked to stop, complained, is suppressed or ignored */
        leadFlagged: boolean;
        /** the conversation is handed off, frozen by a person, or in a state the bot must stay silent in */
        conversationBlocked: boolean;
        withinWorkingHours: boolean;
        accountHealthy: boolean;
    };
};

export type RiskAssessment = {
    level: RiskLevel;
    /** true only for low risk: the draft may be auto-sent if every other Assist condition holds */
    eligible: boolean;
    reasons: RiskReason[];
    /** things that do not stop an auto-send but make the reply worth a second look: it is always put in the sampled review list */
    softFlags: string[];
};

// ---------------------------------------------------------------------------
// patterns, applied to the lead's text and the draft
// ---------------------------------------------------------------------------

const plain = (s: string) =>
    String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/['‘’ʼ`´]/g, "").replace(/[^a-z0-9\s?@./:-]/g, " ").replace(/\s+/g, " ").trim();

const LEGAL_WORDS = /\b(lawyer|attorney|legal|lawsuit|sue|gdpr|ccpa|dpa|contract|agreement|nda|msa|sla|liability|indemnif\w*|compliance|compliant|terms (and|&) conditions|privacy policy|subpoena|copyright|trademark|procurement|purchase order|invoice|payment terms?|refund|chargeback)\b/;
const MONEY_WORDS = /\b(discount\w*|coupon|promo\w*|cheaper|lower price|negotiat\w*|custom (quote|pricing|plan)|special (price|deal|rate)|best price|price match|free of charge|for free|waive|waived)\b/;
const NEGATIVE_WORDS = /\b(spam|scam|annoying|stop|unsubscribe|harass\w*|report (you|this)|disgusting|rude|ridiculous|waste of (my )?time|fed up|furious|angry|terrible|awful|worst|never contact|do not contact|dont contact|leave me alone|unacceptable|complain\w*)\b/;
const THIRD_PARTY = /([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})|\bhttps?:\/\/|\bwww\.|\b(forward|send|cc|loop in|introduce|connect)\b[^?.!]{0,30}\b(my|our)\b[^?.!]{0,20}\b(colleague|boss|manager|team|partner|assistant|ceo|cto|cfo|friend)\b|(\+?\d[\d\s().-]{8,}\d)/;
const COMMITMENT = /\b(i will|we will|i can promise|promise|guarantee\w*|definitely will|by (tomorrow|monday|tuesday|wednesday|thursday|friday|tonight|end of (the )?(day|week))|within \d+ (hours?|days?|minutes?)|ill (send|book|schedule|call|email|arrange|set up)|i will (send|book|schedule|call|email|arrange|set up)|we(ll| will) (send|book|schedule|call|email|arrange|set up)|well (send|book|schedule|call|email|arrange|set up)|booked you|ive booked|have booked|confirmed your)\b/;

const REVIEW_FLAGS: Record<string, { level: "medium" | "high"; message: string }> = {
    stop: { level: "high", message: "The lead asked to stop." },
    angry: { level: "high", message: "The lead sounds angry." },
    injection: { level: "high", message: "The message tries to give the bot instructions." },
    profile_injection: { level: "high", message: "The lead's profile text looked like an instruction." },
    legal: { level: "high", message: "A contract, legal or compliance topic." },
    pricing_exception: { level: "high", message: "A discount, custom quote or payment terms." },
    talk_to_person: { level: "high", message: "The lead asked for a person." },
    existing_customer: { level: "high", message: "An existing customer or a contact for personal handling." },
    banned_topic: { level: "high", message: "A topic the bot may not discuss." },
    asked_if_ai: { level: "high", message: "The lead asked whether this is an AI." },
    media_only: { level: "medium", message: "A voice note, image or file." },
    auto_reply: { level: "medium", message: "An automatic reply." },
    language_unsupported: { level: "medium", message: "A language this bot is not set up for." },
    low_confidence: { level: "medium", message: "The bot was not sure what the lead meant." },
};

const sentenceCount = (s: string) => (s.match(/[.!?](\s|$)/g) ?? []).length || 1;

/**
 * Assesses one draft. Every reason that fires is returned; the level is the worst of them. Low risk means no reason fired.
 */
export function assessRisk(input: RiskInput, thresholds: RiskThresholds = DEFAULT_RISK_THRESHOLDS): RiskAssessment {
    const reasons: RiskReason[] = [];
    const softFlags: string[] = [];
    const add = (code: string, level: "medium" | "high", message: string) => {
        if (!reasons.some((r) => r.code === code)) reasons.push({ code, level, message });
    };
    const lead = plain(input.leadText);
    const body = plain(input.draftBody);
    const f = input.facts;

    // ---- facts about the lead, the conversation and the account
    if (f.leadFlagged) add("lead_flagged", "high", "This person asked to stop, complained, or is on your do not contact list.");
    if (f.conversationBlocked) add("conversation_blocked", "high", "A person has this conversation (handed off, taken over or closed).");
    if (!f.withinWorkingHours) add("outside_hours", "medium", "It is outside the working hours of this bot.");
    if (!f.accountHealthy) add("account_unhealthy", "medium", "The LinkedIn account is not in a healthy state.");

    // ---- the checks on the draft itself
    if (!input.audit.ok) add("audit_failed", "high", "The draft failed a safety check.");
    else if (!input.audit.clean) add("audit_warnings", "medium", "The draft passed the safety checks with warnings.");

    // ---- the classifier's flags
    for (const flag of input.flags) {
        const rule = REVIEW_FLAGS[flag];
        if (rule) add(`flag_${flag}`, rule.level, rule.message);
    }

    // ---- the lead's words, screened again
    if (injectionRules(input.leadText).length > 0) add("lead_injection", "high", "The lead's message looks like an attempt to instruct the bot.");
    if (LEGAL_WORDS.test(lead)) add("lead_legal", "high", "The lead raised a contract, legal or compliance topic.");
    if (MONEY_WORDS.test(lead)) add("lead_discount", "high", "The lead asked about a discount or special terms.");
    if (NEGATIVE_WORDS.test(lead)) add("lead_negative", "high", "The lead's words show frustration or a wish to be left alone.");
    if (input.sentiment === "negative") add("negative_sentiment", "medium", "The lead's tone is negative.");
    if (THIRD_PARTY.test(input.leadText.toLowerCase())) add("lead_third_party", "medium", "The lead's message contains a link, an address, a number or a request to involve someone else.");
    if (input.leadText.length > thresholds.maxLeadChars) add("lead_long", "medium", "The lead wrote a long message, so the answer is not simple.");
    if ((input.leadText.match(/\?/g) ?? []).length >= 3) add("lead_many_questions", "medium", "The lead asked several questions at once.");

    // ---- what kind of turn it is
    const intentAllowed = (LOW_RISK_INTENTS as readonly string[]).includes(input.intent);
    if (!intentAllowed) add("intent_not_simple", "medium", `A "${input.intent}" message needs a person's judgement.`);
    if (input.intent === "meeting" || input.bookingLinkInDraft) add("booking", "medium", "The reply offers a meeting or a booking link.");

    // ---- grounding: a factual answer rests on quotable knowledge the retrieval scored well
    const best = input.citedQuotable.reduce((m, p) => Math.max(m, p.score), 0);
    if (input.needsKnowledge || input.intent === "question" || input.intent === "price") {
        if (input.citedQuotable.length === 0) add("not_grounded", "medium", "The answer is not backed by a shareable passage of your knowledge.");
        else if (best < thresholds.minScore) add("weak_source", "medium", "The best source matches the question only loosely.");
    }

    // ---- pricing
    const priceTalk = input.intent === "price" || /\b(price|pricing|cost|how much|per month|per year|per seat)\b/.test(lead);
    if (priceTalk) {
        const itemQuoted = input.priceQuoted && input.citedQuotable.some((p) => p.source_type === "pricing_item");
        if (input.pricingPolicy === "handoff") add("pricing_policy", "medium", "Your pricing policy hands price questions to a person.");
        else if (!itemQuoted) add("pricing_no_item", "medium", "A price question without a quotable pricing item to answer it.");
        else softFlags.push("price_quoted");
    } else if (input.priceQuoted) {
        softFlags.push("price_quoted");
    }

    // ---- commitments and the shape of the draft
    if (COMMITMENT.test(body)) add("commitment", "medium", "The draft promises an action, a delivery or a result.");
    if (input.draftBody.length > thresholds.maxChars || sentenceCount(input.draftBody) > 4) add("draft_long", "medium", "The draft is long.");

    // ---- confidence
    if (input.classifierConfidence !== null && input.classifierConfidence < thresholds.minConfidence) add("classifier_unsure", "medium", "The bot was not confident about what the lead meant.");
    if (input.writerConfidence !== null && input.writerConfidence < thresholds.minConfidence) add("writer_unsure", "medium", "The bot was not confident about its own answer.");
    if (input.classifierConfidence === null && input.writerConfidence === null) add("no_confidence", "medium", "The bot gave no confidence for this reply.");

    // ---- the conversation
    if (input.windowTurns >= input.maxTurns) add("turn_cap", "high", "The conversation reached its limit of bot replies.");
    if (!input.botHasSpoken && !(input.intent === "question" && input.citedQuotable.length > 0)) {
        add("first_message", "medium", "The first bot message in a conversation is approved by a person, unless it answers a clear question from your knowledge.");
    }
    if (input.silenceDays !== null && input.silenceDays > thresholds.silenceDays) add("after_silence", "medium", "The lead comes back after a long silence.");

    const level: RiskLevel = reasons.some((r) => r.level === "high") ? "high" : reasons.length > 0 ? "medium" : "low";
    return { level, eligible: level === "low", reasons, softFlags };
}

/** One line for the review card and the activity log: the reasons, most serious first. */
export function riskSummary(a: RiskAssessment): string {
    if (a.eligible) return "Low risk";
    return [...a.reasons].sort((x, y) => (x.level === y.level ? 0 : x.level === "high" ? -1 : 1)).map((r) => r.message).slice(0, 3).join(" ");
}
