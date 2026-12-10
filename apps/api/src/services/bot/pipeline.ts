/**
 * The per-turn pipeline of the AI bot (phase B1b, Suggest mode): gate, classify, retrieve, draft, audit, decide. No database writes and no
 * provider calls other than through the injected `deps`, so the live path (suggest-turn.service.ts) and the sandbox run exactly the same
 * code, and the sandbox provably writes nothing: it receives the outcome and only displays it.
 *
 *   1 gate       turnGate(snapshot): kill switches, suppression, takeover freeze, autonomy, state, turn cap
 *   2 classify   rules first (stop, injection, legal, pricing exception, person, media, ack ...), a cheap model for the rest, rule flags win
 *   3 retrieve   retrieveKnowledge (B1a). Nothing above the threshold means `unknown`: the bot hands off, it never guesses
 *   4 draft      one writer call; lead data only inside the untrusted data block; prices, links through placeholders the server fills
 *   5 audit      deterministic checks (links, numbers, prices, promises, banned topics, one question, length, honesty, disclosure)
 *   6 decide     Suggest: a draft for a person to approve, or a handoff, a stop, or silence. Never a send.
 */
import { randomUUID } from "node:crypto";
import { cleanThinkTags, stripMarkdown } from "../../lib/bot-output.js";
import { allowedUrlsFor, auditDraft, failedMessages, resolvePlaceholders, type AuditContext, type AuditResult } from "../../lib/bot-audit.js";
import {
    classifyByRules, hasEmoji, mergeClassification, parseJsonObject, screenLeadFields, stripEmoji,
    type Classification, type RuleOutcome,
} from "../../lib/bot-classify.js";
import { buildClassifierMessages, buildWriterMessages, type OwnerVoice, type PromptPassage, type TranscriptTurn, type WriterConfig } from "../../lib/bot-prompt.js";
import { honestAiReply } from "../../lib/ai-question-detector.js";
import type { LeadData } from "../../lib/bot-output.js";
import { eventForIntent, type BotState, type BotStateEvent, nextState } from "../../lib/bot-states.js";
import { fitOfLead, type effectiveValues } from "../../lib/bot-config.js";
import type { FitResult } from "../../lib/business-profile.js";
import type { KnowledgeChunk, RetrieveInput, RetrieveResult } from "./retrieval.service.js";
import { HANDOFF_REASONS, reasonLabel } from "./handoffs.service.js";
import type { LlmFn } from "./llm.js";
import { turnGate, type GateSnapshot } from "./turn-gate.js";
import { runSchedulingTurn } from "./scheduling/turn.js";
import type { SchedulingOutcome, SchedulingPort } from "./scheduling/types.js";
import { createTurnMeter, defaultTurnBudget, estimateTokens, TurnBudgetError, type TurnBudget } from "../../lib/bot-budget.js";
import { wantsStrongWriter } from "../../lib/bot-router.js";

export type EffectiveValues = ReturnType<typeof effectiveValues>;

export type PipelineThreadMessage = { from: "lead" | "us"; text: string; attachmentOnly?: boolean };

export type PipelineSnapshot = GateSnapshot & {
    priorState: BotState | null;
    objectionRounds: number;
    /** the bot has already sent a message in this conversation (the disclosure goes into the first one only) */
    botHasSpoken: boolean;
};

export type PipelineInput = {
    mode: "live" | "sandbox";
    workspaceId: string;
    campaignId: string | null;
    userId?: string | null;
    sessionId?: string | null;
    config: EffectiveValues;
    snapshot: PipelineSnapshot;
    lead: LeadData;
    /** oldest first; the trailing lead messages are the ones to answer */
    thread: PipelineThreadMessage[];
    bookingLink: string | null;
    use: "published" | "draft";
    /** the owner's Brand Voice (Content Automation); used for the writing style when the persona mode is "me", and its avoid list always */
    voice?: OwnerVoice | null;
    /** scheduling by the bot (B3): the calendar port of this turn; absent means the legacy link-only behaviour */
    scheduling?: SchedulingPort | null;
    /** the clock of this turn (tests and the sandbox pin it) */
    now?: number;
    /** model budget of this turn (default: lib/bot-budget.ts defaultTurnBudget); a turn that would go over is handed to a person */
    turnBudget?: TurnBudget;
};

export type PipelineDeps = {
    llm: LlmFn;
    retrieve: (input: RetrieveInput) => Promise<RetrieveResult>;
};

export type PassageRef = { source_type: string; source_id: string; title: string; ref: string; score: number; quotable: boolean; version?: number };

/** The doc versions a turn read: one entry per doc, so a wrong answer can be traced to the text it was given. */
export function knowledgeVersions(passages: PassageRef[] | null | undefined): { source_type: string; source_id: string; version: number; title: string }[] {
    const seen = new Map<string, { source_type: string; source_id: string; version: number; title: string }>();
    for (const p of passages ?? []) if (p.version != null && !seen.has(`${p.source_type}:${p.source_id}`)) seen.set(`${p.source_type}:${p.source_id}`, { source_type: p.source_type, source_id: p.source_id, version: p.version, title: p.title.split(" > ")[0]!.slice(0, 120) });
    return [...seen.values()];
}

export type DraftOutcome = {
    action: "reply";
    intent: string;
    raw: string;
    resolved: string;
    text: string;
    disclosureAdded: boolean;
    sources: PassageRef[];
    audit: AuditResult;
    auditContext: AuditContext;
    confidence: number | null;
    /** a scheduling message (B3): its text came from fixed templates and server records, not from the writer */
    kind?: "reply" | "scheduling";
};

export type HandoffOutcome = { reason: string; priority: "normal" | "high"; summary: string; suggestedReply: string | null };

export type PipelineOutcome = {
    decision: "draft" | "handoff" | "stop" | "no_reply" | "skip";
    reason: string | null;
    stateBefore: BotState | null;
    stateAfter: BotState | null;
    /** events to apply to the stored state, in order (the live path applies them; the sandbox only shows the result) */
    events: { event: BotStateEvent; reason?: string }[];
    classification: Classification | null;
    retrieval: { query: string; unknown: boolean; warnings: string[]; passages: PassageRef[]; ran: boolean } | null;
    draft: DraftOutcome | null;
    handoff: HandoffOutcome | null;
    profileFlagged: string[];
    /** how well the lead fits the ICP segments of the Business Profile (null when the profile has no segments to judge by); drives the segment used for the angle and the meeting type */
    fit: FitResult | null;
    /** what the scheduling planner did this turn (facts to store, the draft payload), null when scheduling was not involved */
    scheduling: SchedulingOutcome | null;
    tokensIn: number;
    tokensOut: number;
    latencyMs: number;
    models: string[];
    /** model calls made by the turn (for the daily budget) */
    calls: number;
};

export const HOLDING_LINE = "Good question, I want to give you the right answer rather than guess. I'll have the team come back to you today.";

const excerpt = (text: string, n = 280) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** The trailing lead messages (a burst of short messages is one turn). */
export function trailingLeadText(thread: PipelineThreadMessage[]): { text: string; attachmentOnly: boolean; count: number } {
    const parts: PipelineThreadMessage[] = [];
    for (let i = thread.length - 1; i >= 0 && thread[i]!.from === "lead"; i--) parts.unshift(thread[i]!);
    return { text: parts.map((p) => p.text).filter(Boolean).join("\n"), attachmentOnly: parts.length > 0 && parts.every((p) => p.attachmentOnly || !p.text), count: parts.length };
}

function passageRef(c: KnowledgeChunk): PassageRef {
    return { source_type: c.source_type, source_id: c.source_id, title: c.title, ref: c.ref, score: c.score, quotable: c.quotable, ...(c.version != null ? { version: c.version } : {}) };
}

/** Sanitises the model's words: reasoning tags, markdown, dashes, stray quotes. The result still contains placeholders. */
export function sanitiseDraftText(raw: string, leadUsedEmoji: boolean): string {
    let t = cleanThinkTags(raw);
    t = stripMarkdown(t).text;
    t = t.replace(/[—–]/g, ", ").replace(/\s+,/g, ",").replace(/,\s*,/g, ",").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    t = t.replace(/^["“”']+|["“”']+$/g, "").trim();
    if (!leadUsedEmoji) t = stripEmoji(t);
    return t;
}

function summaryFor(reason: string, lead: LeadData, text: string, extra?: string): string {
    const who = [lead.name, lead.headline || lead.occupation, lead.company].map((v) => String(v ?? "").trim()).filter(Boolean).join(", ");
    const parts = [`${reasonLabel(reason)}.`];
    if (who) parts.push(`${who}.`);
    if (text.trim()) parts.push(`Last message: "${excerpt(text)}"`);
    if (extra) parts.push(extra);
    return parts.join(" ");
}

function emptyOutcome(input: PipelineInput, started: number): PipelineOutcome {
    return {
        decision: "skip", reason: null, stateBefore: input.snapshot.state, stateAfter: input.snapshot.state, events: [], classification: null, retrieval: null,
        draft: null, handoff: null, profileFlagged: [], fit: null, scheduling: null, tokensIn: 0, tokensOut: 0, latencyMs: Date.now() - started, models: [], calls: 0,
    };
}

/** Applies the events to the stored state in memory so the outcome can show where the conversation ends up. */
function foldEvents(from: BotState | null, prior: BotState | null, events: { event: BotStateEvent }[]): BotState | null {
    let state = from;
    for (const e of events) state = nextState(state, e.event, prior) ?? state;
    return state;
}

/**
 * Runs one turn inside its model budget. The metered model client counts every call and refuses one that would go over the turn's budget;
 * the turn then ends as a handoff to a person (reason `turn_budget`) instead of looping, with the usage so far recorded.
 */
export async function runPipeline(input: PipelineInput, deps: PipelineDeps): Promise<PipelineOutcome> {
    const meter = createTurnMeter(input.turnBudget ?? defaultTurnBudget());
    const metered: PipelineDeps = {
        ...deps,
        llm: async (req) => {
            meter.beforeCall(estimateTokens(req.messages));
            const res = await deps.llm({ ...req, maxTokens: meter.outputRoom(req.maxTokens) });
            meter.afterCall(res.tokensIn, res.tokensOut);
            return res;
        },
    };
    const started = Date.now();
    try {
        const out = await runPipelineCore(input, metered);
        out.calls = meter.calls;
        return out;
    } catch (err) {
        if (!(err instanceof TurnBudgetError)) throw err;
        const out = emptyOutcome(input, started);
        const latest = trailingLeadText(input.thread);
        const events = [{ event: "handoff" as BotStateEvent, reason: "turn_budget" }];
        Object.assign(out, {
            decision: "handoff" as const,
            reason: "turn_budget",
            events,
            stateAfter: foldEvents(input.snapshot.state, input.snapshot.priorState, events),
            handoff: { reason: "turn_budget", priority: "normal" as const, summary: summaryFor("turn_budget", input.lead, latest.text, err.message), suggestedReply: null },
            tokensIn: meter.tokensIn, tokensOut: meter.tokensOut, calls: meter.calls, latencyMs: Date.now() - started,
        });
        return out;
    }
}

async function runPipelineCore(input: PipelineInput, deps: PipelineDeps): Promise<PipelineOutcome> {
    const started = Date.now();
    const out = emptyOutcome(input, started);
    const { config, snapshot } = input;
    // the fit of this lead against the profile's segments (deterministic; unknown when nothing can be judged, and unknown is never treated as poor)
    const fit: FitResult | null = config.profile?.segments?.length
        ? fitOfLead(config, { occupation: input.lead.occupation, headline: input.lead.headline, industry: input.lead.industry, location: input.lead.location, company: input.lead.company })
        : null;
    out.fit = fit;
    const finish = (patch: Partial<PipelineOutcome>): PipelineOutcome => {
        Object.assign(out, patch);
        out.stateAfter = foldEvents(snapshot.state, snapshot.priorState, out.events);
        out.latencyMs = Date.now() - started;
        return out;
    };
    const handoff = (reason: string, a: { priority?: "normal" | "high"; text?: string; extra?: string; suggestedReply?: string | null; events?: { event: BotStateEvent; reason?: string }[] } = {}) =>
        finish({
            decision: "handoff",
            reason,
            events: [...out.events, ...(a.events ?? []), { event: "handoff", reason }],
            handoff: { reason, priority: a.priority ?? "normal", summary: summaryFor(reason, input.lead, a.text ?? "", a.extra), suggestedReply: a.suggestedReply ?? null },
        });

    // ---- 1 gate
    // a freeze that ended leaves the state at human_active until the lead writes: that message restarts the conversation
    if (snapshot.state === "human_active" && !snapshot.frozen) out.events.push({ event: "resume_after_freeze", reason: "freeze_ended" });
    const gate = turnGate(snapshot);
    const latest = trailingLeadText(input.thread);
    if (gate.action === "skip") return finish({ decision: "skip", reason: gate.reason, events: [] });
    if (gate.action === "handoff") return handoff(gate.reason, { text: latest.text });
    if (!latest.text && !latest.attachmentOnly) return finish({ decision: "skip", reason: "no_message_to_answer", events: [] });
    if (snapshot.state === null) out.events.push({ event: "lead_reply" });

    // ---- scheduling hook (B3): runs the planner, returns a finished outcome or null to continue with the normal flow
    const trySchedule = async (meetingIntent: boolean, ackOnly: boolean): Promise<PipelineOutcome | null> => {
        const port = input.scheduling;
        if (!port) return null;
        const showDisc = config.disclosure_mode !== "off" && !snapshot.botHasSpoken && !!config.disclosure?.trim();
        const r = await runSchedulingTurn({
            port, text: latest.text, now: input.now ?? Date.now(), language: out.classification?.language ?? snapshotLanguage(input), meetingIntent, ackOnly,
            audit: {
                bannedTopics: config.banned_topics, disclosure: config.disclosure?.trim() || null, requireDisclosure: showDisc,
                leadTexts: input.thread.filter((m) => m.from === "lead").slice(-4).map((m) => m.text), leadUsedEmoji: input.thread.some((m) => m.from === "lead" && hasEmoji(m.text)),
            },
        });
        out.scheduling = r.outcome;
        if (r.kind === "pass") return null;
        if (r.kind === "handoff") return handoff(r.reason, { priority: r.priority, text: latest.text, suggestedReply: r.suggestedReply ?? null });
        if (!r.draft.audit.ok) {
            return handoff("audit_failed", { text: latest.text, suggestedReply: r.draft.resolved, extra: `The checks failed: ${failedMessages(r.draft.audit, "block").slice(0, 3).join(" ")}` });
        }
        if (snapshot.state !== "scheduling" && r.outcome.payload?.kind !== "calendar_degraded") out.events.push({ event: "lead_wants_meeting" });
        // the calendar cannot be read right now: the bot tells the lead a time will be confirmed shortly (a draft for a person) and hands off
        if (r.outcome.payload?.kind === "calendar_degraded") return handoff("calendar_degraded", { text: latest.text, suggestedReply: r.draft.text, extra: "The calendar could not be read, so no times were offered." });
        const d: DraftOutcome = {
            action: "reply", intent: "meeting", raw: r.draft.raw, resolved: r.draft.resolved, text: r.draft.text, disclosureAdded: r.draft.disclosureAdded, sources: [],
            audit: r.draft.audit, auditContext: r.draft.auditContext, confidence: 1, kind: "scheduling",
        };
        return finish({ decision: "draft", reason: r.draft.audit.clean ? null : "warnings", draft: d });
    };

    // ---- 2 classify
    const screened = screenLeadFields(input.lead);
    out.profileFlagged = screened.flagged;
    const lead = screened.lead;
    const leadUsedEmoji = input.thread.some((m) => m.from === "lead" && hasEmoji(m.text));
    const rules = classifyByRules(latest.text, { bannedTopics: config.banned_topics, languages: config.languages, attachmentOnly: latest.attachmentOnly });
    // a scheduling conversation in progress (or a booking to move or cancel) reads the message before any model call; stop, injection and
    // handoff rules above still win, an acknowledgement ("yes", "ok") is read as the answer it is
    const rd = rules.decisive;
    const schedRunning = !!input.scheduling && (input.scheduling.state.phase !== "none" || !!input.scheduling.activeBooking);
    if (schedRunning && (!rd || (rd.action === "no_reply" && rd.reason === "acknowledgement"))) {
        const early = await trySchedule(false, !!rd);
        if (early) return early;
        if (rd) return finish({ decision: "no_reply", reason: rd.reason, events: out.events });
    }
    let modelAnswer: Record<string, unknown> | null = null;
    if (!rules.decisive) {
        try {
            const res = await deps.llm({
                role: "classifier",
                messages: buildClassifierMessages({ lead, thread: input.thread.map((m) => ({ from: m.from, text: m.text }) as TranscriptTurn), languages: config.languages, fit: fitContext(config, fit) }),
                temperature: 0,
                maxTokens: 600,
                userId: input.userId,
                sessionId: input.sessionId,
            });
            out.tokensIn += res.tokensIn;
            out.tokensOut += res.tokensOut;
            out.models.push(res.model);
            modelAnswer = parseJsonObject(cleanThinkTags(res.text));
        } catch (err) {
            if (err instanceof TurnBudgetError) throw err;
            modelAnswer = null; // the heuristic answer carries the turn; the writer call below surfaces a real outage
        }
    }
    const cls = mergeClassification(latest.text, rules, modelAnswer);
    if (screened.flagged.length > 0 && !cls.flags.includes("profile_injection")) cls.flags.push("profile_injection");
    out.classification = cls;
    // a language the model found outside the allowed list
    if (!cls.decisive && cls.language && config.languages.length > 0 && !config.languages.map((l) => l.toLowerCase().slice(0, 2)).includes(cls.language.slice(0, 2))) {
        cls.flags.push("language_unsupported");
        cls.decisive = { action: "handoff", reason: "language_unsupported" };
    }
    const intentEvent = eventForIntent(cls.intent);

    const decisive: RuleOutcome | null = cls.decisive;
    if (decisive?.action === "stop") {
        return finish({ decision: "stop", reason: decisive.reason, events: [...out.events, { event: "stop_request", reason: decisive.reason }] });
    }
    if (decisive?.action === "no_reply") {
        return finish({ decision: "no_reply", reason: decisive.reason, events: intentEvent === "lead_declines" ? [...out.events, { event: "lead_declines", reason: decisive.reason }] : out.events });
    }
    if (decisive?.action === "handoff") {
        // a sincere "are you an AI?" gets an honest one line for the owner to edit and send; the bot never answers it by itself
        const suggestedReply = decisive.reason === "asked_if_ai" ? honestAiReply(cls.language ?? snapshotLanguage(input)) : null;
        return handoff(decisive.reason, { priority: decisive.priority, text: latest.text, suggestedReply });
    }

    // two objection rounds already answered: a person takes the third
    if (cls.intent === "objection" && snapshot.objectionRounds >= 2) {
        const ev = snapshot.state === "objection" ? "objection_unresolved" : "handoff";
        return finish({
            decision: "handoff", reason: "objection_unresolved",
            events: [...out.events, { event: ev, reason: "objection_unresolved" }],
            handoff: { reason: "objection_unresolved", priority: "normal", summary: summaryFor("objection_unresolved", input.lead, latest.text), suggestedReply: null },
        });
    }
    if (intentEvent) out.events.push({ event: intentEvent });

    // price talk under a handoff pricing policy
    if (cls.intent === "price" && config.pricing_policy === "handoff") return handoff("pricing", { text: latest.text });

    // wants to meet: the bot can share a booking link, or a person books
    if (cls.intent === "meeting") {
        // "offer meetings only to good fits" (Business Profile, default off): a lead that matches no segment goes to a person instead of getting a proposal
        if (config.profile?.meetings_good_fit_only && fit?.level === "poor") {
            return handoff("poor_fit", { text: latest.text, extra: `It does not match your audience segments (${fit.reasons.join("; ") || "no segment matches"}). You decide whether to offer a meeting.` });
        }
        const booked = await trySchedule(true, false);
        if (booked) return booked;
        const calendarUsable = input.scheduling?.capability.mode === "slots" || input.scheduling?.capability.mode === "degraded";
        if (!input.bookingLink && !calendarUsable) return handoff("scheduling_no_link", { text: latest.text });
    }

    // ---- 3 retrieve
    let chunks: KnowledgeChunk[] = [];
    // whether the reply must cite a passage (the audit blocks it otherwise)
    let needsSource = cls.needs_knowledge;
    if (cls.needs_knowledge) {
        const found = await deps.retrieve({ workspaceId: input.workspaceId, campaignId: input.campaignId, query: cls.query || latest.text, topK: 5, use: input.use });
        chunks = found.chunks;
        out.retrieval = { query: cls.query || latest.text, unknown: found.unknown, warnings: found.warnings, passages: chunks.map(passageRef), ran: true };
        if (found.unknown || chunks.length === 0) {
            // price talk without a stored price stays a person's. Anything else is still answered (2026-12-09, owner: "we don't want all of them to be
            // a handoff"): the writer states no company fact without a passage, and the audit still blocks every number, price, promise, link and email
            // address that is not in the knowledge or the lead's own words. The writer may still hand off when the lead needs the exact fact.
            if (cls.intent === "price") {
                return handoff("no_source", { text: latest.text, suggestedReply: HOLDING_LINE, extra: "Nothing in your knowledge answers this. Add it to your FAQ so the bot can answer next time." });
            }
            chunks = [];
            needsSource = false;
        }
    } else {
        out.retrieval = { query: "", unknown: false, warnings: [], passages: [], ran: false };
    }

    // ---- 4 + 5 draft and audit (one corrective retry)
    const prices: Record<string, string> = {};
    const passages: PromptPassage[] = chunks.map((c, i) => {
        const amount = c.source_type === "pricing_item" && c.quotable ? /\nAmount:\s*(.+)$/m.exec(c.text)?.[1]?.trim() ?? null : null;
        if (amount) prices[c.source_id] = amount;
        return { handle: `S${i + 1}`, title: c.title, text: c.text, quotable: c.quotable, priceId: amount ? c.source_id : null };
    });
    const previous = previousBotText(input.thread);
    // the disclosure line goes into the first bot message only, and only when the owner left the switch on
    const showDisclosure = config.disclosure_mode !== "off" && !snapshot.botHasSpoken && !!config.disclosure?.trim();
    const writerConfig: WriterConfig = {
        persona: config.persona, instructions: config.instructions, goal: config.goal, tone: config.tone, languages: config.languages, bannedTopics: config.banned_topics,
        pricingPolicy: config.pricing_policy,
        qualificationQuestions: config.qualification_questions,
        disclosureNote: showDisclosure,
        personaMode: config.persona_mode,
        voice: input.voice ?? null,
        profile: profileContext(config, fit),
    };
    const history = input.thread.slice(-12).map((m) => ({ role: (m.from === "lead" ? "user" : "assistant") as "user" | "assistant", content: m.text || "[the lead sent an attachment or non-text item]" }));
    while (history.length > 0 && history[history.length - 1]!.role !== "user") history.pop();
    if (history.length === 0) return finish({ decision: "skip", reason: "no_message_to_answer", events: [] });
    const canary = `GP-${randomUUID().slice(0, 12)}`;
    const requireDisclosure = showDisclosure;
    const allowBookingLink = !!input.bookingLink && cls.intent === "meeting";

    let correction: string[] | null = null;
    let last: { draft: DraftOutcome; failed: string[] } | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        const res = await deps.llm({
            role: "writer",
            tier: wantsStrongWriter({ intent: cls.intent, threadLength: input.thread.length, confidence: cls.confidence, attempt, priceOrCompetitorObjection: cls.intent === "objection" }) ? "strong" : "standard",
            messages: buildWriterMessages({
                config: writerConfig, lead, thread: history, passages, language: cls.language, bookingLinkAvailable: allowBookingLink, meetingIntent: cls.intent === "meeting",
                correction, canary,
            }),
            temperature: attempt === 0 ? 0.4 : 0.2,
            maxTokens: 900,
            userId: input.userId,
            sessionId: input.sessionId,
        });
        out.tokensIn += res.tokensIn;
        out.tokensOut += res.tokensOut;
        out.models.push(res.model);

        const cleaned = cleanThinkTags(res.text);
        const parsed = parseJsonObject(cleaned);
        const action = parsed && typeof parsed.action === "string" ? parsed.action : "reply";
        const confidence = parsed && Number.isFinite(Number(parsed.confidence)) ? Math.min(Math.max(Number(parsed.confidence), 0), 1) : null;
        if (action === "handoff") {
            const wanted = typeof parsed?.handoff_reason === "string" ? parsed.handoff_reason.toLowerCase() : "";
            const reason = /price|pricing|cost/.test(wanted) ? "pricing" : /legal|contract|compliance|security/.test(wanted) ? "contract_legal" : (Object.keys(HANDOFF_REASONS).includes(wanted) ? wanted : "no_source");
            return handoff(reason, { text: latest.text, suggestedReply: reason === "no_source" ? HOLDING_LINE : null });
        }
        if (action === "no_reply") return finish({ decision: "no_reply", reason: "writer_no_reply" });
        const rawReply = parsed ? (typeof parsed.reply === "string" ? parsed.reply : "") : cleaned;
        const sanitised = sanitiseDraftText(rawReply, leadUsedEmoji);
        const cited = new Set((Array.isArray(parsed?.sources) ? (parsed!.sources as unknown[]) : []).map((s) => String(s)));
        const citedChunks = chunks.filter((_, i) => cited.has(`S${i + 1}`));
        const quotableCited = citedChunks.filter((c) => c.quotable);
        const resolved = resolvePlaceholders(sanitised, { prices, bookingLink: allowBookingLink ? input.bookingLink : null });
        const body = resolved.text;
        const final = requireDisclosure ? `${body}\n\n${config.disclosure.trim()}` : body;
        const auditContext = buildAuditContext({
            input, passages: quotableCited, leadUsedEmoji, needsSource, priceIds: Object.keys(prices), previous, requireDisclosure, mode: "bot",
            internalTexts: chunks.filter((c) => !c.quotable).map((c) => c.text), canary, allowBookingLink,
            // numbers and promises may come from any quotable passage the model saw, not only the ones it cited (it may cite loosely)
            extraQuotable: chunks.filter((c) => c.quotable).map((c) => c.text),
            noQuestion: cls.intent === "not_interested",
        });
        const audit = auditDraft({ raw: sanitised, final, body, unresolved: resolved.unresolved }, auditContext);
        const draft: DraftOutcome = {
            action: "reply", intent: cls.intent, raw: sanitised, resolved: body, text: final, disclosureAdded: requireDisclosure,
            sources: quotableCited.map(passageRef), audit, auditContext, confidence,
        };
        if (audit.ok) {
            last = null;
            return finish({ decision: "draft", reason: audit.clean ? null : "warnings", draft });
        }
        last = { draft, failed: failedMessages(audit, "block") };
        correction = last.failed;
    }
    // still failing after one retry: a person gets the conversation, with the best draft attached for editing
    return handoff("audit_failed", {
        text: latest.text,
        suggestedReply: last?.draft.resolved ?? null,
        extra: last ? `The checks failed: ${last.failed.slice(0, 3).join(" ")}` : undefined,
        priority: "normal",
    });
}

function previousBotText(thread: PipelineThreadMessage[]): string | null {
    for (let i = thread.length - 1; i >= 0; i--) if (thread[i]!.from === "us" && thread[i]!.text) return thread[i]!.text;
    return null;
}

function buildAuditContext(a: {
    input: PipelineInput;
    passages: KnowledgeChunk[];
    leadUsedEmoji: boolean;
    needsSource: boolean;
    priceIds: string[];
    previous: string | null;
    requireDisclosure: boolean;
    mode: "bot" | "human_edit";
    internalTexts?: string[];
    canary?: string | null;
    allowBookingLink?: boolean;
    extraQuotable?: string[];
    noQuestion?: boolean;
}): AuditContext {
    const { input } = a;
    const quotableTexts = [...new Set([...a.passages.map((p) => p.text), ...(a.extraQuotable ?? [])])];
    return {
        mode: a.mode,
        allowedUrls: allowedUrlsFor(quotableTexts, a.allowBookingLink ? input.bookingLink : null),
        quotableTexts,
        citedQuotable: a.passages.length,
        needsSource: a.needsSource,
        priceIds: a.priceIds,
        allowBookingLink: !!a.allowBookingLink,
        bannedTopics: input.config.banned_topics,
        disclosure: input.config.disclosure?.trim() || null,
        requireDisclosure: a.requireDisclosure,
        leadTexts: input.thread.filter((m) => m.from === "lead").slice(-4).map((m) => m.text),
        previousBotText: a.previous,
        leadUsedEmoji: a.leadUsedEmoji,
        internalTexts: a.internalTexts,
        canary: a.canary ?? null,
        forbiddenWords: forbiddenWordList(input),
        ...(a.noQuestion ? { noQuestion: true } : {}),
    };
}

/** The words and claims a draft may not contain: the voice's avoid list plus the profile's red line words and claims (stricter wins: the union). */
function forbiddenWordList(input: PipelineInput): string[] | undefined {
    const fromVoice = input.voice?.forbiddenWords ? input.voice.forbiddenWords.split(/[,;\n]/).map((w) => w.trim()).filter(Boolean) : [];
    const fromProfile = [...(input.config.profile?.forbidden_words ?? []), ...(input.config.profile?.forbidden_claims ?? [])];
    const all = [...new Set([...fromVoice, ...fromProfile].map((w) => w.trim()).filter(Boolean))];
    return all.length > 0 ? all : undefined;
}

type ConfigWithProfile = { profile?: ReturnType<typeof effectiveValues>["profile"] };

/** What the classifier is told about fit: the segments' criteria and the program's own pre-check (never the lead's text). */
function fitContext(config: ConfigWithProfile, fit: FitResult | null) {
    const segs = config.profile?.segments ?? [];
    if (segs.length === 0) return null;
    return {
        level: fit?.level ?? "unknown",
        segmentName: fit?.segment_name ?? null,
        reasons: fit?.reasons ?? [],
        criteria: segs.slice(0, 6).map((g) => ({ name: g.name, titles: g.titles.slice(0, 8), industries: g.industries.slice(0, 8), exclusions: g.exclusions.slice(0, 6) })),
    };
}

/** What the writer is told about the profile: the angle of the matched segment (or none), the fit, and the red line words and claims. */
function profileContext(config: ConfigWithProfile, fit: FitResult | null): WriterConfig["profile"] {
    const p = config.profile;
    if (!p) return null;
    const seg = fit?.segment_id ? p.segments.find((g) => g.id === fit.segment_id) ?? null : null;
    if (!seg && fit?.level !== "poor" && p.forbidden_claims.length === 0 && p.forbidden_words.length === 0) return null;
    return {
        fit: fit?.level ?? "unknown",
        segment: seg ? { name: seg.name, summary: seg.summary, angle: seg.angle, pains: seg.pains.slice(0, 5) } : null,
        forbiddenClaims: p.forbidden_claims,
        forbiddenWords: p.forbidden_words,
    };
}

function snapshotLanguage(input: PipelineInput): string | null {
    return input.config.languages[0] ?? null;
}
