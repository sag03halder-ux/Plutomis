/**
 * Autopilot within limits (phase B4): the decision step of the pipeline for the Autopilot level. Pure functions, no I/O, no model, no clock: the same
 * facts always give the same answer, so "what the bot may send by itself" is a table that is tested row by row.
 *
 * The rows are the Autopilot column of research/ai-sales-bot-design.md section 6.2:
 *
 *   FAQ answer (grounded, low risk)             auto
 *   qualifying question                         auto
 *   objection response                          auto for round 1 (any objection except a "no need" that asks back), then handoff
 *   offer slots, scheduling logistics           auto
 *   book, reschedule                            auto inside caps (the caps are claimed at send time), with a confirmation to the lead
 *   cancel on the lead's request                auto
 *   send resource                               auto if allow-listed (the audit blocks every link that is not)
 *   CRM notes, tags, stage forward              auto (the state machine and the scheduling milestones do this on send)
 *   not interested close                        auto (one fixed, localised line, no model)
 *   stop handling, suppress, handoff, notify    auto (before this step, at every level)
 *   nudge after silence                         auto, at most 1
 *   mandatory handoffs                          pricing exceptions, contracts, legal, anger, VIPs, unsourced facts: decided by the classifier and the
 *                                               pipeline BEFORE this step, never overridden here
 *
 * A turn that is not low risk is a HANDOFF in Autopilot (Assist would leave a draft; Autopilot never sends below the threshold and never leaves a
 * silent draft behind: a person gets the conversation with the draft attached as the suggested reply).
 *
 * Low risk for Autopilot (6.2): an intent of the matrix; classifier and writer confidence at or above the threshold (default 0.80, raised by 0.05 for
 * 24 hours after an anomaly signal); no risk flag; the audit passed clean with a shareable citation behind every fact; no price unless the policy is
 * quote_allowed and the price came through a placeholder; no link that is not allow-listed; under the turn cap; inside working hours. The caps and the
 * stale checks run again at send time (services/bot/autonomy/autopilot-send.service.ts).
 */
import { assessRisk, riskSummary, riskThresholdsFromEnv, type RiskInput, type RiskReason, type RiskThresholds } from "./bot-risk.js";

// ---------------------------------------------------------------------------------------------------------------- thresholds

export const AUTOPILOT_MIN_CONFIDENCE = 0.8;
/** how much an anomaly signal raises the confidence threshold, for 24 hours */
export const THRESHOLD_RAISE = 0.05;
export const THRESHOLD_RAISE_HOURS = 24;

/** The Autopilot thresholds: the Assist ones (env overrides included) with the Autopilot confidence floor, raised after an anomaly signal. */
export function autopilotThresholds(env: NodeJS.ProcessEnv = process.env, raised = false): RiskThresholds {
    const base = riskThresholdsFromEnv(env);
    const raw = env.BOT_AUTOPILOT_MIN_CONFIDENCE;
    const own = raw !== undefined && raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : AUTOPILOT_MIN_CONFIDENCE;
    // never below 0.6 (a misconfigured env cannot make Autopilot careless), never above 0.99
    const floor = Math.min(Math.max(own, 0.6), 0.99);
    return { ...base, minConfidence: Math.min(raised ? floor + THRESHOLD_RAISE : floor, 0.99) };
}

// ---------------------------------------------------------------------------------------------------------------- objection playbooks

export type ObjectionPlaybook = { id: string; label: string; auto_ok: boolean; note: string };

/**
 * The objection playbooks of section 5.2 and whether Autopilot may answer round 1 by itself (`auto_ok`). The reply itself still needs a shareable
 * source (objections always retrieve knowledge; nothing above the threshold is a handoff) and every low-risk condition. Round 2 is always a person's.
 * An objection that matches no playbook is answered in round 1 like an auto_ok one (2026-12-09).
 */
export const OBJECTION_PLAYBOOKS: (ObjectionPlaybook & { re: RegExp })[] = [
    { id: "price", label: "Too expensive", auto_ok: true, note: "One round with a stored value fact, then a person", re: /\b(too (expensive|pricey|costly|much)|no budget|not (in|within) (the |our )?budget|cant afford|cannot afford|out of (our )?budget|over (our )?budget)\b/ },
    { id: "timing", label: "Bad timing", auto_ok: true, note: "Agree and ask when to check back", re: /\b(bad timing|not (the right )?time|not now|maybe later|later this year|next (quarter|year|month)|busy (right now|at the moment)|check back)\b/ },
    { id: "competitor", label: "Already use something", auto_ok: true, note: "Ask what works; a differentiator only from knowledge; never name or bash", re: /\b(already (have|use|using|got|work with)|we (already )?(use|have|work with)|happy with (our|what)|locked in|under contract with|competitor|alternative)\b/ },
    { id: "in_house", label: "Do it in-house", auto_ok: true, note: "Ask what they have; one fact if relevant", re: /\b(in ?house|build it ourselves|do it ourselves|our own team|internal team)\b/ },
    { id: "skeptical", label: "Does it really work", auto_ok: true, note: "Only with a stored proof item (the audit needs a source)", re: /\b(does (it|this|that) (really )?work|not convinced|sounds too good|skeptical|sceptical|prove it)\b/ },
    { id: "no_need", label: "No need or not a priority", auto_ok: false, note: "A person decides whether to follow up", re: /\b(not a priority|dont need|do not need|no need|dont see (the )?(value|need))\b/ },
];

const plain = (s: string) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/['‘’ʼ`´]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();

/** The playbook of an objection, by the lead's words. Null: no known playbook (not auto_ok). */
export function objectionPlaybook(text: string): ObjectionPlaybook | null {
    const t = plain(text);
    const hit = OBJECTION_PLAYBOOKS.find((p) => p.re.test(t));
    return hit ? { id: hit.id, label: hit.label, auto_ok: hit.auto_ok, note: hit.note } : null;
}

// ---------------------------------------------------------------------------------------------------------------- the matrix

export type AutonomyCell = "auto" | "approval" | "off" | "human" | "auto_max_1" | "auto_round_1" | "auto_inside_caps" | "auto_if_allow_listed" | "auto_after_first";

/** Section 6.2 as data: the UI shows it and the tests read it. Only the Autopilot column is decided in this file. */
export const AUTONOMY_MATRIX: { row: string; label: string; suggest: AutonomyCell; assist: AutonomyCell; autopilot: AutonomyCell }[] = [
    { row: "faq_answer", label: "Send FAQ answer (grounded, low risk)", suggest: "approval", assist: "auto", autopilot: "auto" },
    { row: "qualifying_question", label: "Send qualifying question", suggest: "approval", assist: "auto_after_first", autopilot: "auto" },
    { row: "objection", label: "Send objection response", suggest: "approval", assist: "approval", autopilot: "auto_round_1" },
    { row: "offer_slots", label: "Offer slots", suggest: "approval", assist: "approval", autopilot: "auto" },
    { row: "book", label: "Book, reschedule", suggest: "human", assist: "approval", autopilot: "auto_inside_caps" },
    { row: "cancel", label: "Cancel on the lead's request", suggest: "approval", assist: "auto", autopilot: "auto" },
    { row: "resource", label: "Send resource", suggest: "approval", assist: "auto_if_allow_listed", autopilot: "auto" },
    { row: "crm_notes", label: "CRM notes, tags, tasks", suggest: "auto", assist: "auto", autopilot: "auto" },
    { row: "crm_stage", label: "CRM stage forward to Qualified or Meeting booked", suggest: "approval", assist: "auto", autopilot: "auto" },
    { row: "not_interested_close", label: "Not interested close", suggest: "approval", assist: "auto", autopilot: "auto" },
    { row: "conversation_reply", label: "Small talk, general conversation and a polite reply to a no (low risk)", suggest: "approval", assist: "approval", autopilot: "auto" },
    { row: "safety", label: "Stop handling, suppress, handoff, notify", suggest: "auto", assist: "auto", autopilot: "auto" },
    { row: "nudge", label: "Nudge after silence", suggest: "off", assist: "approval", autopilot: "auto_max_1" },
];

/** The row of the Autopilot column a sent message belongs to (what the turn record and the sampled list say). */
export type AutopilotRow =
    | "faq_answer" | "qualifying_question" | "objection_round_1" | "price_quote" | "share_link" | "offer_slots" | "scheduling_logistics"
    | "book" | "reschedule" | "cancel" | "not_interested_close" | "nudge" | "conversation_reply";

export type AutopilotFacts = RiskInput["facts"];

export type AutopilotTurn =
    | {
          kind: "reply";
          intent: string;
          /** objection rounds answered BEFORE this turn */
          objectionRounds: number;
          leadText: string;
          risk: RiskInput;
          /** the draft carries a link (an allow-listed resource: the audit blocks every other link) */
          hasLink: boolean;
      }
    | {
          kind: "scheduling";
          /** the template kind (lib/bot-scheduling.ts SchedMessage) */
          message: string;
          action: "none" | "book" | "reschedule" | "cancel";
          audit: { ok: boolean; clean: boolean };
          flags: string[];
          facts: AutopilotFacts;
          windowTurns: number;
          maxTurns: number;
      }
    | { kind: "close"; facts: AutopilotFacts }
    | { kind: "nudge"; facts: AutopilotFacts; nudgesSent: number; maxNudges: number };

export type AutopilotDecision = {
    action: "send" | "handoff";
    row: AutopilotRow | null;
    /** a stable code: the matrix row on a send, the handoff reason on a handoff */
    reason: string;
    /** one sentence for the owner */
    message: string;
    reasons: RiskReason[];
    /** reasons to always copy the sent message into the sampled review list */
    softFlags: string[];
    /** the send must take a booking slot of today (book and reschedule) */
    needsBookingCap: boolean;
};

const send = (row: AutopilotRow, message: string, softFlags: string[] = [], needsBookingCap = false): AutopilotDecision => ({ action: "send", row, reason: row, message, reasons: [], softFlags, needsBookingCap });
const handoff = (reason: string, message: string, reasons: RiskReason[] = []): AutopilotDecision => ({ action: "handoff", row: null, reason, message, reasons, softFlags: [], needsBookingCap: false });

/** Risk flags that keep any message (also a template) from going out by itself. */
const HARD_FLAGS = new Set(["stop", "angry", "injection", "profile_injection", "legal", "pricing_exception", "talk_to_person", "existing_customer", "banned_topic", "asked_if_ai", "language_unsupported", "low_confidence"]);

function factReasons(f: AutopilotFacts): RiskReason[] {
    const out: RiskReason[] = [];
    if (f.leadFlagged) out.push({ code: "lead_flagged", level: "high", message: "This person asked to stop, complained, or is on your do not contact list." });
    if (f.conversationBlocked) out.push({ code: "conversation_blocked", level: "high", message: "A person has this conversation (handed off, taken over or closed)." });
    if (!f.withinWorkingHours) out.push({ code: "outside_hours", level: "medium", message: "It is outside the working hours of this bot." });
    if (!f.accountHealthy) out.push({ code: "account_unhealthy", level: "medium", message: "The LinkedIn account is not in a healthy state." });
    return out;
}

/** Message kinds of the scheduling templates that are logistics (asking for the address, confirming it, offering or clarifying times). */
const LOGISTICS = new Set(["ask_email", "confirm_email", "offer_slots", "clarify_slot", "clarify_date", "share_link"]);

const CONFIDENCE_BAND = 0.05;

export type DecideOptions = {
    /** the campaign's auto_first_reply toggle (default on in Autopilot) */
    autoFirstReply: boolean;
    thresholds?: RiskThresholds;
};

/**
 * The Autopilot decision for one finished turn. `send` means: the matrix allows it AND it is low risk; the caps and the send-time recheck still
 * apply. Everything else is a handoff with the reasons.
 */
export function decideAutopilot(turn: AutopilotTurn, opts: DecideOptions): AutopilotDecision {
    const thresholds = opts.thresholds ?? autopilotThresholds();

    if (turn.kind === "close" || turn.kind === "nudge") {
        const facts = factReasons(turn.facts);
        if (facts.length > 0) return handoff("autopilot_not_low_risk", facts.map((r) => r.message).join(" "), facts);
        if (turn.kind === "close") return send("not_interested_close", "One polite closing line, no rebuttal.");
        if (turn.nudgesSent >= turn.maxNudges) return handoff("nudge_limit", "The one nudge after silence was already sent.");
        return send("nudge", "One nudge after the lead went silent.", ["nudge"]);
    }

    if (turn.kind === "scheduling") {
        const reasons = factReasons(turn.facts);
        for (const f of turn.flags) if (HARD_FLAGS.has(f)) reasons.push({ code: `flag_${f}`, level: "high", message: "The message carries a risk flag." });
        if (!turn.audit.ok) reasons.push({ code: "audit_failed", level: "high", message: "The message failed a safety check." });
        else if (!turn.audit.clean) reasons.push({ code: "audit_warnings", level: "medium", message: "The message passed the safety checks with warnings." });
        if (turn.windowTurns >= turn.maxTurns) reasons.push({ code: "turn_cap", level: "high", message: "The conversation reached its limit of bot replies." });
        if (reasons.length > 0) return handoff("autopilot_not_low_risk", reasons.map((r) => r.message).slice(0, 3).join(" "), reasons);
        if (turn.action === "book") return send("book", "Books the chosen time and confirms it to the lead.", ["booking"], true);
        if (turn.action === "reschedule") return send("reschedule", "Moves the meeting and confirms the new time to the lead.", ["booking"], true);
        if (turn.action === "cancel") return send("cancel", "Cancels the meeting the lead asked to cancel and confirms it.", ["booking"]);
        if (turn.message === "offer_slots") return send("offer_slots", "Offers open times in the lead's time zone.");
        if (LOGISTICS.has(turn.message)) return send(turn.message === "share_link" ? "share_link" : "scheduling_logistics", "A scheduling step from a fixed template.");
        return handoff("not_in_matrix", "This kind of scheduling message is sent by a person.");
    }

    // ---- a written reply
    const { intent } = turn;
    let row: AutopilotRow | null = null;
    if (intent === "question") row = "faq_answer";
    else if (intent === "interest") row = "qualifying_question";
    else if (intent === "price") row = "price_quote";
    else if (intent === "meeting") row = "share_link";
    // 2026-11-25 (owner): small talk ("ack") and general conversation ("other") are answered by Autopilot too, and a written "not interested" reply
    // gets a polite reply with no question. Every risk check below still applies; only the "needs a person's judgement" rule for these intents is lifted.
    else if (intent === "ack" || intent === "other") row = "conversation_reply";
    else if (intent === "not_interested") {
        if (/\?/.test(turn.risk.draftBody)) return handoff("not_in_matrix", "A \"not interested\" reply that asks a question is sent by a person. Autopilot only closes politely.");
        row = "conversation_reply";
    }
    else if (intent === "objection") {
        if (turn.objectionRounds >= 1) return handoff("objection_round_limit", "Autopilot answers one objection round by itself. The next one goes to a person.");
        // 2026-12-09 (owner): an objection that matches no playbook ("I do everything manually") gets its round 1 too, under every risk check below.
        // "No need" is a polite no: a reply without a question goes out like the not interested reply, one that asks something stays a person's.
        const playbook = objectionPlaybook(turn.leadText);
        if (playbook && !playbook.auto_ok) {
            if (/\?/.test(turn.risk.draftBody)) return handoff("objection_not_auto", `The "${playbook.label}" objection is answered by a person when the reply asks something.`);
            row = "conversation_reply";
        } else row = "objection_round_1";
    }
    if (!row) return handoff("not_in_matrix", `A "${intent}" message is answered by a person in Autopilot.`);

    const risk = assessRisk(turn.risk, thresholds);
    // what the Autopilot column allows that Assist does not: an objection round 1 and a booking link are matrix rows here, and the first reply may go
    // out by itself when the campaign's auto_first_reply toggle is on
    const allowed = new Set<string>();
    if (row === "objection_round_1" || row === "share_link" || row === "conversation_reply") allowed.add("intent_not_simple");
    if (row === "share_link") allowed.add("booking");
    if (opts.autoFirstReply) allowed.add("first_message");
    const blocking = risk.reasons.filter((r) => !allowed.has(r.code));
    if (blocking.length > 0) {
        const code = blocking.some((r) => r.code === "classifier_unsure" || r.code === "writer_unsure" || r.code === "no_confidence") ? "autopilot_low_confidence" : "autopilot_not_low_risk";
        return handoff(code, riskSummary({ ...risk, reasons: blocking, eligible: false }), blocking);
    }
    const soft = [...risk.softFlags];
    if (/\d/.test(turn.risk.draftBody) && !soft.includes("number_quoted")) soft.push("number_quoted");
    if (turn.hasLink) soft.push("resource_sent");
    const confidences = [turn.risk.classifierConfidence, turn.risk.writerConfidence].filter((c): c is number => c !== null);
    if (confidences.length > 0 && Math.min(...confidences) < thresholds.minConfidence + CONFIDENCE_BAND) soft.push("confidence_near_threshold");
    if (!turn.risk.botHasSpoken) soft.push("first_reply");
    const messages: Record<AutopilotRow, string> = {
        faq_answer: "A grounded answer from your shareable knowledge.",
        qualifying_question: "One qualifying question.",
        objection_round_1: "Round 1 of an objection playbook. A second round goes to a person.",
        price_quote: "A stored, quotable price.",
        share_link: "Your allow-listed booking link.",
        offer_slots: "", scheduling_logistics: "", book: "", reschedule: "", cancel: "", not_interested_close: "", nudge: "",
        conversation_reply: "A short low-risk reply to small talk, general conversation or a polite no.",
    };
    return send(row, messages[row], soft);
}

// ---------------------------------------------------------------------------------------------------------------- sampling

export const AUTOPILOT_SAMPLE_FIRST = 20;
export const AUTOPILOT_SAMPLE_PERCENT = 10;

/**
 * Sampling review for Autopilot (6.3): 100 percent of the first 20 auto-sent turns of a campaign, then 10 percent at random, plus 100 percent of the
 * turns with a soft flag (a number quoted, a resource sent, a booking, confidence just above the threshold).
 */
export function autopilotSampleDecision(a: { priorAutoSent: number; softFlags: string[]; rand?: () => number; percent?: number }): { sample: boolean; reason: "soft_flag" | "first_20" | "random" | null } {
    if (a.softFlags.length > 0) return { sample: true, reason: "soft_flag" };
    if (a.priorAutoSent < AUTOPILOT_SAMPLE_FIRST) return { sample: true, reason: "first_20" };
    const p = Math.min(Math.max(a.percent ?? AUTOPILOT_SAMPLE_PERCENT, 0), 100);
    if (p > 0 && (a.rand ?? Math.random)() * 100 < p) return { sample: true, reason: "random" };
    return { sample: false, reason: null };
}

// ---------------------------------------------------------------------------------------------------------------- fixed lines

/** The not interested close: one gracious line, no "why", no rebuttal (5.7.4). Localised, never written by a model. */
export const CLOSE_LINES: Record<string, string> = {
    en: "Understood, thanks for letting me know. All the best.",
    de: "Verstanden, danke für die Rückmeldung. Alles Gute.",
    fr: "Bien compris, merci de m'avoir répondu. Bonne continuation.",
    es: "Entendido, gracias por avisarme. Mucho éxito.",
    nl: "Begrepen, bedankt voor je reactie. Het beste.",
    pt: "Entendido, obrigado por avisar. Tudo de bom.",
    it: "Capito, grazie per avermelo detto. Buon lavoro.",
};

/** The nudge after silence: one short line, one question, no "just checking in", no pressure (5.1). Localised, never written by a model. */
export const NUDGE_LINES: Record<string, string> = {
    en: "Is this still something you would like to look at? Happy to pick it up whenever it suits you.",
    de: "Ist das für Sie noch ein Thema? Ich greife es gern auf, wann immer es passt.",
    fr: "Est-ce toujours un sujet pour vous ? Je reprends volontiers quand cela vous convient.",
    es: "¿Sigue siendo algo que le interesa ver? Lo retomo cuando le venga bien.",
    nl: "Is dit nog iets waar je naar wilt kijken? Ik pak het graag op wanneer het jou uitkomt.",
    pt: "Ainda é algo que gostaria de ver? Retomo quando for melhor para si.",
    it: "È ancora qualcosa che vorrebbe valutare? Riprendo volentieri quando le è comodo.",
};

export const lineFor = (lines: Record<string, string>, language: string | null | undefined) => lines[String(language ?? "").toLowerCase().slice(0, 2)] ?? lines.en!;

// ---------------------------------------------------------------------------------------------------------------- nudge eligibility

/** States a nudge may follow (D42: only leads in qualifying or scheduling). */
export const NUDGE_STATES = ["qualifying", "scheduling"] as const;

export type NudgeCandidate = {
    state: string | null;
    substate: string | null;
    /** the last bot message, and the last inbound message (ms since epoch, null: none) */
    lastBotAt: number | null;
    lastInboundAt: number | null;
    nudgesSent: number;
    frozen: boolean;
    suppressed: boolean;
};

/** Whether the one nudge is due now. Pure: the clock is passed in. */
export function nudgeDue(c: NudgeCandidate, settings: { enabled: boolean; afterDays: number }, now: number): { due: boolean; reason: string } {
    if (!settings.enabled) return { due: false, reason: "nudge_off" };
    if (c.suppressed) return { due: false, reason: "suppressed" };
    if (c.frozen) return { due: false, reason: "human_active" };
    if (!c.state || !(NUDGE_STATES as readonly string[]).includes(c.state)) return { due: false, reason: "state" };
    if (c.nudgesSent >= 1) return { due: false, reason: "nudge_limit" };
    if (!c.lastBotAt) return { due: false, reason: "bot_never_spoke" };
    if (c.lastInboundAt && c.lastInboundAt > c.lastBotAt) return { due: false, reason: "lead_spoke_last" };
    if (now - c.lastBotAt < settings.afterDays * 86_400_000) return { due: false, reason: "too_soon" };
    return { due: true, reason: "due" };
}
