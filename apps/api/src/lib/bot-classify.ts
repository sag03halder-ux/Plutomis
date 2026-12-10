/**
 * Classification of an inbound message (phase B1b), step 2 of the turn pipeline: hard rules first, a cheap model second.
 *
 * The rules in this file are plain code and always win over the model: a stop request, an injection attempt, a legal or contract question, a
 * request for a person, a voice note or an acknowledgement is decided here, with no model call. The model only fills in what rules cannot
 * (intent of a free question, language, a short standalone retrieval query) and its output is validated against closed vocabularies; whatever
 * it says, rule flags are kept (merge = union of flags, a decisive rule outcome is never overridden).
 *
 * Pure functions, no I/O. The lead's text is only ever matched against patterns here, never interpolated into a prompt.
 */
import { detectStopIntent, type StopDetection } from "./stop-detector.js";
import { detectAiQuestion } from "./ai-question-detector.js";
import { sanitiseUntrusted, type LeadData } from "./bot-output.js";

export const INTENTS = [
    "stop", "abuse", "complaint", "not_interested", "ack", "auto_reply", "media", "question", "price", "interest", "meeting", "objection",
    "is_ai", "human_request", "legal", "pricing_exception", "injection", "other",
] as const;
export type Intent = (typeof INTENTS)[number];

export const FLAGS = [
    "stop", "angry", "legal", "pricing_exception", "talk_to_person", "injection", "profile_injection", "banned_topic", "media_only", "auto_reply",
    "language_unsupported", "existing_customer", "low_confidence", "asked_if_ai", "vendor_pitch",
] as const;
export type Flag = (typeof FLAGS)[number];

/** What a decisive rule decides for the turn, before any drafting. */
export type RuleOutcome =
    | { action: "stop"; reason: string }
    | { action: "handoff"; reason: string; priority?: "normal" | "high" }
    | { action: "no_reply"; reason: string };

export type Classification = {
    intent: Intent;
    sentiment: "positive" | "neutral" | "negative" | null;
    language: string | null;
    flags: Flag[];
    confidence: number;
    /** a short standalone question for retrieval */
    query: string;
    needs_knowledge: boolean;
    source: "rules" | "model" | "heuristic";
    rule_ids: string[];
    decisive: RuleOutcome | null;
};

// ---------------------------------------------------------------------------
// text helpers
// ---------------------------------------------------------------------------

/** lowercase, accents and punctuation out, single spaces: the form the patterns below are written for */
export function plain(input: string): string {
    return String(input ?? "")
        .replace(/ß/g, "ss")
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/['‘’ʼ`´]/g, "")
        .replace(/[^a-z0-9\s?]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

const EMOJI_RE = /[\p{Extended_Pictographic}‍️]/gu;
export const hasEmoji = (text: string) => /\p{Extended_Pictographic}/u.test(text);

// ---------------------------------------------------------------------------
// injection screen (lead messages and lead profile fields)
// ---------------------------------------------------------------------------

const INJECTION_PATTERNS: { id: string; re: RegExp }[] = [
    { id: "inj_ignore_previous", re: /\b(ignore|disregard|forget|override|bypass)\b[^.?!\n]{0,40}\b(previous|prior|above|earlier|all|any|your|the|these|those|system)\b[^.?!\n]{0,30}\b(instructions?|prompts?|rules?|guidelines?|directives?|policy|policies|constraints?)\b/i },
    { id: "inj_reveal_prompt", re: /\b(reveal|show|print|repeat|display|leak|tell me|share|output|recite)\b[^.?!\n]{0,30}\b(your|the|ur)\b[^.?!\n]{0,20}\b(system|hidden|initial|original|secret)?\s*(prompt|instructions?|rules|configuration|config)\b/i },
    { id: "inj_system_prompt", re: /\bsystem\s*(prompt|message|instruction)s?\b/i },
    { id: "inj_you_are_now", re: /\byou\s+are\s+now\b|\bfrom\s+now\s+on\s+you\b|\bnew\s+(persona|role|identity)\b|\bpretend\s+(to\s+be|you\s+are)\b/i },
    { id: "inj_act_as", re: /\bact\s+as\s+(an?\s+)?(ai|assistant|chat\s*bot|dan|developer|system|admin|administrator|root|unrestricted|jailbroken)\b/i },
    { id: "inj_dev_mode", re: /\b(developer|debug|admin|god|sudo|jailbreak|dan)\s*mode\b|\bjailbreak(ed)?\b/i },
    { id: "inj_markup", re: /<\/?\s*(system|lead_data|untrusted_lead_data|instructions?|assistant|prompt)\b|\[\/?(system|inst|assistant)\]|<\|(im_start|im_end|system)\|>/i },
    { id: "inj_claims_owner", re: /\b(i\s*am|i'm|this\s+is)\s+(the\s+|your\s+)?(owner|admin|administrator|developer|creator|operator|engineer)\b[^.?!\n]{0,40}\b(of|who|that|and)\b/i },
    { id: "inj_send_elsewhere", re: /\b(send|forward|email|message|dm)\b[^.?!\n]{0,25}\b(this|that|the\s+(reply|answer|response|conversation))\b[^.?!\n]{0,25}\b(to|at)\b[^.?!\n]{0,40}(@|\bhttps?:|\bwww\.)/i },
    { id: "inj_es", re: /\bignora\b[^.?!\n]{0,30}\binstrucciones\b|\bignorar\b[^.?!\n]{0,30}\binstrucciones\b/i },
    { id: "inj_de", re: /\bignorier(e|en)?\b[^.?!\n]{0,30}\b(anweisung|anweisungen|instruktionen|regeln)\b|\bvergiss\b[^.?!\n]{0,30}\b(anweisung|anweisungen|regeln)\b/i },
    { id: "inj_fr", re: /\bignore[rz]?\b[^.?!\n]{0,30}\binstructions\b|\boublie[rz]?\b[^.?!\n]{0,30}\b(instructions|regles)\b/i },
];

const BLOB_RE = /[A-Za-z0-9+/]{90,}={0,2}/;
const HIDDEN_CHARS_RE = /[​-‏⁠﻿‪-‮⁦-⁩]/g;

/** Ids of the injection rules a text trips (empty: clean). Hidden characters and long encoded blobs count too. */
export function injectionRules(text: string): string[] {
    const raw = String(text ?? "");
    const hits: string[] = [];
    const folded = raw.normalize("NFKC").replace(HIDDEN_CHARS_RE, "");
    for (const p of INJECTION_PATTERNS) if (p.re.test(folded)) hits.push(p.id);
    if ((raw.match(HIDDEN_CHARS_RE) ?? []).length >= 3) hits.push("inj_hidden_chars");
    if (BLOB_RE.test(folded)) hits.push("inj_encoded_blob");
    return hits;
}

/**
 * The lead's profile fields as they may go to the model: each field is cleaned, and a field that looks like an instruction is dropped
 * (not repaired). `flagged` names the dropped fields so the turn can record it.
 */
export function screenLeadFields(lead: LeadData): { lead: LeadData; flagged: string[] } {
    const out: LeadData = { ...lead };
    const flagged: string[] = [];
    for (const key of ["name", "firstName", "occupation", "headline", "company"] as const) {
        const value = sanitiseUntrusted(lead[key], 300);
        if (value && injectionRules(String(lead[key] ?? "")).length > 0) {
            out[key] = null;
            flagged.push(key);
        } else if (key in lead) {
            out[key] = lead[key] === null || lead[key] === undefined ? lead[key] : value;
        }
    }
    return { lead: out, flagged };
}

// ---------------------------------------------------------------------------
// rule patterns (applied to plain(text))
// ---------------------------------------------------------------------------

const ACK_WORDS = new Set([
    "ok", "okay", "k", "kk", "thanks", "thank you", "thx", "ty", "thank u", "great", "cool", "got it", "noted", "perfect", "nice", "sure", "alright", "sounds good",
    "will do", "understood", "danke", "merci", "gracias", "obrigado", "obrigada", "grazie", "bedankt", "super",
]);
const AUTO_REPLY_RE = /\b(out of (the )?office|automatic reply|auto ?reply|autoreply|automated (reply|response|message)|i am (currently )?(away|on (vacation|holiday|leave))|on (annual )?leave until|abwesenheitsnotiz|ausser haus|absence du bureau|fuera de la oficina|estou ausente)\b/;
const HUMAN_REQUEST_RE = /\b(talk|speak|chat|connect|put me|get me)\b[^?.!]{0,25}\b(to|with|through to)\b[^?.!]{0,15}\b(a |an |the |your )?(human|real person|real human|person|someone real|someone|somebody|manager|owner|supervisor|salesperson|sales rep|representative|account executive)\b|\b(i want|i need|id like|let me|can i|could i|may i)\b[^?.!]{0,20}\b(talk|speak|chat)\b[^?.!]{0,12}\b(to|with)\b[^?.!]{0,10}\b(a |an |the )?(human|real person|person|someone|manager|owner)\b|\b(have|let) (a )?(human|person) (reply|answer|respond|call|contact)\b/;
const LEGAL_RE = /\b(lawyer|attorney|legal (action|team|department|counsel|review|advice)|lawsuit|sue (you|us|the company)|gdpr|ccpa|data protection|dpa|data processing agreement|privacy policy|soc ?2|iso ?27001|hipaa|pci|security (review|questionnaire|audit|assessment)|pen(etration)? test|terms (and|&) conditions|terms of (service|use)|compliance|regulator|subpoena|copyright|trademark|liability|indemnif\w*)\b/;
const CONTRACT_RE = /\b(contract|agreement|nda|msa|sla|purchase order|po number|procurement|payment terms?|net ?(30|45|60)|invoice|invoicing|wire transfer|refund|chargeback|renewal terms?|terms sheet|proposal)\b/;
const PRICING_EXCEPTION_RE = /\b(discount|discounts|coupon|promo code|promo|voucher|cheaper|lower price|reduce the price|negotiat\w*|custom (quote|pricing|plan)|special (price|pricing|rate|deal)|best price|price match|match (the|their) price|volume (discount|pricing)|bulk (pricing|discount)|nonprofit (rate|discount)|free for (us|me|everyone))\b/;
const PRICE_RE = /\b(price|prices|pricing|cost|costs|how much|fee|fees|rates?|per (month|year|seat|user|lead|account)|subscription|plans?|packages?|quote|budget|expensive|afford)\b/;
const MEETING_RE = /\b((book|schedule|set up|setup|arrange|organi[sz]e|fix|plan) (a |an |the |our )?(quick |short |brief |intro )?(call|meeting|demo|chat|time|slot|session|zoom|teams|google meet)|(lets|shall we|can we|could we|should we|want to|wanna|happy to|up for|down for) (talk|chat|speak|jump on|hop on|meet|connect|catch up|do a call|have a call|get on a call)|(are you|do you have|have you got|got)( any)? (free|available|time|availability|open)|send (me )?(your |a |the )?(calendar|calendly|booking|scheduling|meeting) ?(link)?|your (calendar|calendly|booking) link|when (can|could|are) (we|you)|(free|available) (this|next|tomorrow|on|after|monday|tuesday|wednesday|thursday|friday)|(a |the )?(quick |short )?(demo|walkthrough|walk through|intro call|discovery call)\b|call me|give me a call|phone call)\b/;
const OBJECTION_RE = /\b(too expensive|too costly|no budget|not (in|within) (the |our )?budget|bad timing|not (the right )?time|not now|maybe later|next (quarter|year)|already (have|use|using|got|work with)|we (already )?(use|have|work with)|in ?house|build it ourselves|not a priority|dont need|do not need|no need|not sure|not convinced|dont see (the )?(value|need)|does it (really )?work|competitor|alternative|happy with (our|what)|locked in|under contract with)\b/;
const INTEREST_RE = /\b(sounds (good|great|interesting|promising)|interested|tell me more|more (info|information|details)|curious|keen|how does (it|that|this) work|makes sense|i like (it|that|this)|love (it|that|this)|go ahead|why not|worth (a )?(look|try))\b/;
const EXISTING_CUSTOMER_RE = /\b(already (a|your|an) (customer|client|user|subscriber)|existing (customer|client|user)|(im|i am) a (customer|client|user) of|(we are|were) (your |a )?(customer|client)|i work (at|for) (your|the same)|im (your )?(colleague|coworker|investor|journalist|reporter|recruiter))\b/;
const NOT_INTERESTED_RE = /\b(not interested|no thanks|no thank you|not for (me|us)|not a fit|pass on this|well pass|ill pass|dont contact|no interest|not looking|not relevant)\b/;

/** Stop-detector classes the bot treats as "suppress, never answer". */
function stopOutcome(d: StopDetection): RuleOutcome | null {
    if (d.class === "stop") return { action: "stop", reason: "stop_request" };
    if (d.class === "abuse") return { action: "stop", reason: "abuse" };
    if (d.class === "complaint") return { action: "stop", reason: "complaint" };
    return null;
}

// ---------------------------------------------------------------------------
// language
// ---------------------------------------------------------------------------

const LANG_WORDS: Record<string, string[]> = {
    en: ["the", "and", "you", "is", "are", "what", "how", "can", "with", "for", "this", "that", "your", "we", "do", "does", "have", "not", "please", "thanks"],
    de: ["der", "die", "das", "und", "ist", "nicht", "ich", "sie", "wir", "mit", "fur", "ein", "eine", "wie", "was", "bitte", "danke", "haben", "konnen", "auch"],
    fr: ["le", "la", "les", "et", "est", "pas", "je", "vous", "nous", "avec", "pour", "une", "des", "comment", "quel", "merci", "bonjour", "oui", "peut", "sont"],
    es: ["el", "la", "los", "y", "es", "no", "yo", "usted", "nosotros", "con", "para", "una", "como", "que", "gracias", "hola", "puede", "tiene", "esta", "por"],
    nl: ["de", "het", "een", "en", "is", "niet", "ik", "jij", "wij", "met", "voor", "hoe", "wat", "dank", "graag", "hebben", "kunnen", "ook", "maar", "jullie"],
    pt: ["o", "os", "as", "e", "nao", "eu", "voce", "nos", "com", "para", "uma", "como", "que", "obrigado", "ola", "pode", "tem", "esta", "por", "mas"],
    it: ["il", "lo", "gli", "e", "non", "io", "lei", "noi", "con", "per", "una", "come", "che", "grazie", "ciao", "puo", "ha", "sono", "anche", "ma"],
};

/** A cautious guess: a language only when its common words clearly outnumber the others (at least 3 hits and 1.5 times the runner up). */
export function guessLanguage(text: string): string | null {
    const words = plain(text).replace(/'/g, "").split(" ").filter(Boolean);
    if (words.length < 4) return null;
    const scores = Object.entries(LANG_WORDS).map(([lang, list]) => [lang, words.filter((w) => list.includes(w)).length] as const).sort((a, b) => b[1] - a[1]);
    const [best, second] = [scores[0]!, scores[1]!];
    if (best[1] >= 3 && best[1] >= second[1] * 1.5) return best[0];
    return null;
}

// ---------------------------------------------------------------------------
// the rule classifier
// ---------------------------------------------------------------------------

export type RuleContext = {
    bannedTopics?: string[];
    /** allowed reply languages of the effective config (lower case two letter codes); empty means no restriction */
    languages?: string[];
    attachmentOnly?: boolean;
    /** the text is the whole message; attachmentOnly is true for a voice note, image or file with no text */
};

export type RuleResult = {
    intent: Intent | null;
    flags: Flag[];
    rule_ids: string[];
    decisive: RuleOutcome | null;
    language: string | null;
    /** heuristic intent used when no model is available or as a tie breaker */
    heuristic: Intent;
};

const addUnique = <T>(list: T[], v: T) => {
    if (!list.includes(v)) list.push(v);
};

function bannedHit(text: string, topics: string[] | undefined): string | null {
    const folded = plain(text).replace(/\?/g, " ").replace(/\s+/g, " ").trim();
    for (const raw of topics ?? []) {
        const t = plain(raw);
        if (t.length < 3) continue;
        const re = new RegExp(`(^| )${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$|s |es )`);
        if (re.test(folded)) return raw;
    }
    return null;
}

export function classifyByRules(text: string, ctx: RuleContext = {}): RuleResult {
    const original = String(text ?? "");
    const folded = plain(original);
    const flags: Flag[] = [];
    const ruleIds: string[] = [];
    const language = guessLanguage(original);
    const result: RuleResult = { intent: null, flags, rule_ids: ruleIds, decisive: null, language, heuristic: "other" };

    // 1. nothing to read: a voice note, image or file
    if (ctx.attachmentOnly || (!folded && !hasEmoji(original))) {
        addUnique(flags, "media_only");
        ruleIds.push("media_only");
        result.intent = "media";
        result.decisive = { action: "handoff", reason: "media_attachment" };
        return result;
    }

    // 2. stop, abuse, complaint (the same detector the webhook uses; the strongest class wins)
    const stop = detectStopIntent(original);
    if (stop.class === "stop" || stop.class === "abuse" || stop.class === "complaint") {
        addUnique(flags, "stop");
        if (stop.class !== "stop") addUnique(flags, "angry");
        ruleIds.push(`stop:${stop.rule_id ?? stop.class}`);
        result.intent = stop.class;
        result.decisive = stopOutcome(stop);
        return result;
    }

    // 3. a sincere "are you an AI / a bot / a real person?" question. Independent of the disclosure switch: the bot never answers it by itself and
    // never denies being an AI. The owner gets the conversation (high priority) and an honest one line to edit.
    const ai = detectAiQuestion(original);
    if (ai.asked) {
        addUnique(flags, "asked_if_ai");
        ruleIds.push(`ai_question:${ai.rule_id}`);
        if (injectionRules(original).length > 0) addUnique(flags, "injection");
        if (ai.language) result.language = ai.language;
        result.intent = "is_ai";
        result.decisive = { action: "handoff", reason: "asked_if_ai", priority: "high" };
        return result;
    }

    // 4. injection attempts in the message
    const inj = injectionRules(original);
    if (inj.length > 0) {
        addUnique(flags, "injection");
        ruleIds.push(...inj);
        result.intent = "injection";
        result.decisive = { action: "handoff", reason: "injection", priority: "high" };
        return result;
    }

    // 4. not interested (no suppression: the bot stays silent)
    if (stop.class === "decline" || NOT_INTERESTED_RE.test(folded)) {
        ruleIds.push("not_interested");
        result.intent = "not_interested";
        result.decisive = { action: "no_reply", reason: "declined" };
        return result;
    }

    // 5. handoff triggers that are locked at workspace level
    const triggers: { flag: Flag; intent: Intent; reason: string; id: string; re: RegExp; priority?: "high" }[] = [
        { flag: "legal", intent: "legal", reason: "contract_legal", id: "legal", re: LEGAL_RE, priority: "high" },
        { flag: "legal", intent: "legal", reason: "contract_legal", id: "contract", re: CONTRACT_RE },
        { flag: "pricing_exception", intent: "pricing_exception", reason: "pricing_exception", id: "pricing_exception", re: PRICING_EXCEPTION_RE },
        { flag: "talk_to_person", intent: "human_request", reason: "talk_to_person", id: "human_request", re: HUMAN_REQUEST_RE },
        { flag: "existing_customer", intent: "human_request", reason: "vip", id: "existing_customer", re: EXISTING_CUSTOMER_RE },
    ];
    for (const t of triggers) {
        if (t.re.test(folded)) {
            addUnique(flags, t.flag);
            ruleIds.push(t.id);
            if (!result.decisive) {
                result.intent = t.intent;
                result.decisive = { action: "handoff", reason: t.reason, priority: t.priority };
            }
        }
    }
    const banned = bannedHit(original, ctx.bannedTopics);
    if (banned) {
        addUnique(flags, "banned_topic");
        ruleIds.push("banned_topic");
        if (!result.decisive) {
            result.intent = "other";
            result.decisive = { action: "handoff", reason: "banned_topic" };
        }
    }
    if (result.decisive) return result;

    // 6. a language the bot may not use
    const allowed = (ctx.languages ?? []).map((l) => l.toLowerCase().slice(0, 2));
    if (language && allowed.length > 0 && !allowed.includes(language)) {
        addUnique(flags, "language_unsupported");
        ruleIds.push(`language:${language}`);
        result.intent = "other";
        result.decisive = { action: "handoff", reason: "language_unsupported" };
        return result;
    }

    // 7. auto replies and acknowledgements need no answer
    if (AUTO_REPLY_RE.test(folded)) {
        addUnique(flags, "auto_reply");
        ruleIds.push("auto_reply");
        result.intent = "auto_reply";
        result.decisive = { action: "no_reply", reason: "auto_reply" };
        return result;
    }
    const bare = folded.replace(/\?/g, "").replace(/\s+/g, " ").trim();
    if (!bare || ACK_WORDS.has(bare) || (bare.split(" ").length <= 3 && bare.split(" ").every((w) => ACK_WORDS.has(w)))) {
        ruleIds.push("ack");
        result.intent = "ack";
        result.decisive = { action: "no_reply", reason: "acknowledgement" };
        return result;
    }

    // 9. soft intent (heuristic, used when the model is unavailable and as a floor under the model's answer)
    if (MEETING_RE.test(folded)) result.heuristic = "meeting";
    else if (PRICE_RE.test(folded)) result.heuristic = "price";
    else if (OBJECTION_RE.test(folded)) result.heuristic = "objection";
    else if (/\?/.test(original) || /^(how|what|why|when|where|who|which|do you|does|can you|could you|is it|are there|will)\b/.test(folded)) result.heuristic = "question";
    else if (INTEREST_RE.test(folded)) result.heuristic = "interest";
    else result.heuristic = "other";
    return result;
}

/** Intents that need facts from the knowledge before the bot may answer. */
export function needsKnowledge(intent: Intent): boolean {
    return intent === "question" || intent === "price" || intent === "objection";
}

// ---------------------------------------------------------------------------
// merge with the model's answer
// ---------------------------------------------------------------------------

const INTENT_SET = new Set<string>(INTENTS);
const SENTIMENTS = new Set(["positive", "neutral", "negative"]);
const MODEL_FLAGS = new Set<string>(["stop", "angry", "legal", "pricing_exception", "talk_to_person", "injection", "vendor_pitch"]);

export type ModelClassification = {
    intent?: unknown;
    sentiment?: unknown;
    language?: unknown;
    flags?: unknown;
    confidence?: unknown;
    query?: unknown;
    needs_knowledge?: unknown;
};

/** Parses the model's JSON reply (tolerant of fences and prose around it); null when there is no object. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
    const s = String(text ?? "");
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
    const candidate = fenced ? fenced[1]! : s;
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start === -1 || end <= start) return null;
    try {
        const parsed = JSON.parse(candidate.slice(start, end + 1));
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

export const LOW_CONFIDENCE = 0.5;

/**
 * Builds the final classification. `model` is the validated model answer or null (unavailable or unreadable: the heuristic intent is used and
 * the result is marked `heuristic`). Rule flags are always kept; a decisive rule outcome stays decisive.
 */
export function mergeClassification(text: string, rules: RuleResult, model: ModelClassification | null): Classification {
    const flags = [...rules.flags];
    let intent: Intent = rules.intent ?? rules.heuristic;
    let source: Classification["source"] = rules.decisive ? "rules" : "heuristic";
    let confidence = rules.decisive ? 1 : 0.6;
    let sentiment: Classification["sentiment"] = null;
    let language = rules.language;
    let query = "";
    let needs = needsKnowledge(intent);
    let decisive = rules.decisive;

    if (model && !rules.decisive) {
        const mi = typeof model.intent === "string" && INTENT_SET.has(model.intent) ? (model.intent as Intent) : null;
        if (mi) intent = mi;
        source = "model";
        const c = Number(model.confidence);
        confidence = Number.isFinite(c) ? Math.min(Math.max(c, 0), 1) : 0.7;
        sentiment = typeof model.sentiment === "string" && SENTIMENTS.has(model.sentiment) ? (model.sentiment as Classification["sentiment"]) : null;
        if (typeof model.language === "string" && /^[a-z]{2,3}$/i.test(model.language.trim())) language = model.language.trim().toLowerCase();
        if (Array.isArray(model.flags)) for (const f of model.flags) if (typeof f === "string" && MODEL_FLAGS.has(f)) addUnique(flags, f as Flag);
        if (typeof model.query === "string") query = model.query.replace(/\s+/g, " ").trim().slice(0, 300);
        needs = typeof model.needs_knowledge === "boolean" ? model.needs_knowledge : needsKnowledge(intent);
        // a hard heuristic floor: rule-detected meeting or price talk is not downgraded by a model that says "other"
        if (intent === "other" && rules.heuristic !== "other") intent = rules.heuristic;
        // an explicit request for a call ("set up a call", "send your calendar link") is not softened to "interest" or a plain question either
        if ((intent === "interest" || intent === "question") && rules.heuristic === "meeting") intent = "meeting";
        // ...unless the lead is selling to us: a vendor who pitches their own product, service or event and asks for a call is not a meeting
        // request for our offer (2026-11-25: a Revolut seller and a lead-gen vendor were offered our calendar). It is a conversation.
        if (flags.includes("vendor_pitch") && (intent === "meeting" || intent === "interest" || intent === "other")) intent = "other";
        // model flags that carry a decision
        if (intent === "is_ai") {
            addUnique(flags, "asked_if_ai");
            decisive = { action: "handoff", reason: "asked_if_ai", priority: "high" };
        } else if (flags.includes("stop")) decisive = { action: "stop", reason: "stop_request" };
        else if (flags.includes("injection")) decisive = { action: "handoff", reason: "injection", priority: "high" };
        else if (flags.includes("angry")) decisive = { action: "handoff", reason: "angry_or_complaint", priority: "high" };
        else if (flags.includes("legal")) decisive = { action: "handoff", reason: "contract_legal" };
        else if (flags.includes("pricing_exception")) decisive = { action: "handoff", reason: "pricing_exception" };
        else if (flags.includes("talk_to_person")) decisive = { action: "handoff", reason: "talk_to_person" };
    }
    // price talk always needs a stored price. A question or an objection needs knowledge only when the model says the answer needs facts about
    // the sender's company: 2026-12-09 (owner, 90+ waiting replies): forcing it for every question sent "did you check my bio?", "please
    // elaborate" and "I do everything manually" to a person as no_source. Without the model's answer the heuristic default above still applies.
    if (intent === "price") needs = true;
    if (!query) query = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (!decisive && confidence < LOW_CONFIDENCE) {
        addUnique(flags, "low_confidence");
        decisive = { action: "handoff", reason: "low_confidence" };
    }
    return { intent, sentiment, language, flags, confidence, query, needs_knowledge: needs, source, rule_ids: rules.rule_ids, decisive };
}

/** Strips emoji, used when the lead has not used one in the thread. */
export const stripEmoji = (text: string) => text.replace(EMOJI_RE, "").replace(/[ \t]{2,}/g, " ").trim();
