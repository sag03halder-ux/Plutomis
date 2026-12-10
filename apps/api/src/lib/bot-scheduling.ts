/**
 * The scheduling state machine and planner of the AI bot (stage B3/K6). Pure: no database, no clock except the `now` passed in, no model.
 *
 * The conversation state machine of lib/bot-states.ts keeps its 12 states (scheduling, booked ...). Inside `scheduling` this file adds the
 * email-first sub states of the owner's rule "no calendar invite before the lead gave an address and confirmed it back":
 *
 *   none ──meeting──▶ awaiting_email ──yes──▶ email_confirmed ──slots shown──▶ slot_offered ──pick──▶ slot_chosen ──booked──▶ booked
 *                         │  ▲ (typo hint, correction)                              ▲  │ none work / other time                │
 *                         │  └──────────────┘                                       └──┘                                       └─▶ reschedule: slot_offered
 *
 * Two kinds of change reach the state:
 *   facts      the lead said or did something (gave an address, said yes, picked a slot): applied when the turn is planned;
 *   milestones a message actually went out (the ask, the confirm question, the offer): applied when a person approves the draft, so a
 *              draft that is rejected or superseded never makes the bot believe the lead saw it.
 *
 * The model only ever chooses an intent. Everything the lead reads that is a time, a date, an address or a link is a PLACEHOLDER the server
 * fills from stored records (`{{slot:1}}`, `{{invite_email}}`, `{{when}}`, `{{zone}}`, `{{date:1}}`, `{{time:1}}`, `{{meeting_link}}`, `{{booking_link}}`),
 * and the templates below contain no digits at all, so the audit's "no number the sources do not back" rule holds for every scheduling draft.
 */
import { addDaysToDate, localDateOf, localParts } from "../services/booking/tz.js";
import {
    constraintToWindows, fold, isFlexible, matchOfferedSlot, resolveDatePhrase, saysNoneWork, zoneFromText, DATE_LANGUAGES,
    type AmbiguityReason, type DateConstraint, type DateLanguage,
} from "./bot-dates.js";
import { asksForLink, parseConfirmation, parseEmailReply, refusesEmail } from "./bot-email.js";

// ---------------------------------------------------------------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------------------------------------------------------------

export const SCHED_PHASES = ["none", "awaiting_email", "email_confirmed", "slot_offered", "slot_chosen", "booked"] as const;
export type SchedPhase = (typeof SCHED_PHASES)[number];
export const isSchedPhase = (v: unknown): v is SchedPhase => typeof v === "string" && (SCHED_PHASES as readonly string[]).includes(v);

export type OfferedSlot = { starts_at: string; ends_at: string; slot_token: string; label: string };

export type SchedState = {
    phase: SchedPhase;
    intent: "book" | "reschedule";
    /** the address the lead typed or we suggested, waiting for the lead's yes */
    email_candidate: string | null;
    /** what the lead actually typed when the candidate is our typo suggestion */
    email_typed: string | null;
    /** the lead refused our suggestion once: the typed address is asked about as it is */
    hint_declined: boolean;
    /** confirmed back by the lead: the only address an invite may go to */
    email: string | null;
    email_asked: boolean;
    confirm_sent: boolean;
    ask_rounds: number;
    confirm_rounds: number;
    timezone: string | null;
    timezone_source: "profile" | "stated" | "host" | null;
    language: string | null;
    constraint: DateConstraint | null;
    offered: OfferedSlot[];
    offered_shown: boolean;
    offer_round: number;
    chosen: OfferedSlot | null;
    booking_id: string | null;
    meeting_type_id: string | null;
};

export function freshSchedState(): SchedState {
    return {
        phase: "none", intent: "book", email_candidate: null, email_typed: null, hint_declined: false, email: null, email_asked: false, confirm_sent: false, ask_rounds: 0, confirm_rounds: 0,
        timezone: null, timezone_source: null, language: null, constraint: null, offered: [], offered_shown: false, offer_round: 0, chosen: null, booking_id: null, meeting_type_id: null,
    };
}

export const MAX_ASK_ROUNDS = 3;
export const MAX_CONFIRM_ROUNDS = 3;
export const MAX_OFFER_ROUNDS = 4;

/** the part of the state a person sees on the review card */
export type EmailStatus = "not_asked" | "asked" | "needs_confirmation" | "confirmed";
export function emailStatusOf(s: Pick<SchedState, "email" | "email_candidate" | "email_asked">): EmailStatus {
    if (s.email) return "confirmed";
    if (s.email_candidate) return "needs_confirmation";
    return s.email_asked ? "asked" : "not_asked";
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the plan
// ---------------------------------------------------------------------------------------------------------------------------------

export type DateOption = { kind: "date"; value: string } | { kind: "time"; value: string };

export type SchedMessage =
    | { kind: "ask_email"; variant: "first" | "invalid" | "again" | "nudge" }
    | { kind: "confirm_email"; email: string; hint: boolean }
    | { kind: "offer_slots"; variant: "first" | "none_work" | "adjust" | "nothing" | "taken" | "reschedule" }
    | { kind: "confirm_slot"; slot: OfferedSlot; invite: boolean; invitesSent: boolean; reschedule: boolean }
    | { kind: "clarify_slot"; indexes: number[] }
    | { kind: "clarify_date"; reason: AmbiguityReason; options: DateOption[] }
    | { kind: "cancel_ack"; whenIso: string }
    | { kind: "share_link" }
    | { kind: "calendar_degraded" }
    | { kind: "reminder"; whenIso: string; offsetMin: number; link: boolean }
    | { kind: "rebook" };

export type SchedStep =
    | { kind: "message"; message: SchedMessage; /** the tool to run before the message is written */ tool: "propose_slots" | null; constraint?: DateConstraint | null; excludeStarts?: string[] }
    | { kind: "handoff"; reason: string; priority: "normal" | "high" }
    | { kind: "pass" };

export type SchedPlan = {
    step: SchedStep;
    /** facts, applied to the stored state when the turn is saved */
    facts: Partial<SchedState>;
    /** applied when a person approves (sends) the draft the plan produced */
    onSend: Partial<SchedState>;
    /** what the plan did, for the turn log */
    reasons: string[];
};

export type ZoneInfo = { tz: string; source: "profile" | "stated" | "host" };

export type PlanInput = {
    state: SchedState;
    text: string;
    now: number;
    language: string | null;
    leadZone: ZoneInfo | null;
    hostZone: string;
    capability: "slots" | "link_only" | "degraded";
    /** the lead's upcoming bot or person booking, for reschedule and cancel */
    activeBooking: { id: string; starts_at: string } | null;
    /** the classifier said the lead wants to meet (entry into the flow from no phase) */
    meetingIntent: boolean;
    /** a link the bot may share (link-only meeting type) */
    hasLink: boolean;
    /** entry from an acknowledgement rule ("ok", "sure") is only read in a phase that waits for an answer */
    ackOnly?: boolean;
};

// ---------------------------------------------------------------------------------------------------------------------------------
// reschedule and cancel wording
// ---------------------------------------------------------------------------------------------------------------------------------

const RESCHEDULE_RE = new RegExp(
    "(?<![a-z])(?:" +
        [
            "re-?schedule", "move (?:the|our|this|my) (?:meeting|call|appointment|session|slot|demo)", "move it", "postpone", "push (?:it|the (?:meeting|call)) back", "another (?:time|day)", "different (?:time|day)", "other time", "change (?:the|our) (?:time|date)",
            "(?:can|could) we (?:do|find|pick|move)(?: it)? (?:another|a different|a later|an earlier)", "can(?:'?t| not|not) make it", "won'?t (?:be able|make it)", "something came up", "conflict", "clash",
            "verschieb\\w*", "umbuch\\w*", "verleg\\w*", "anderen termin", "anderer termin", "anderen tag", "andere zeit", "kann (?:leider )?nicht", "klappt (?:leider )?nicht", "es ist etwas dazwischen gekommen", "terminverschiebung",
            "decal\\w*", "reporter", "changer (?:l'?heure|la date|le rendez-vous|l'horaire)", "autre (?:moment|jour|creneau)", "je ne (?:peux|pourrai) pas", "j'ai un empechement", "empechement",
            "reprogram\\w*", "cambiar (?:la|el) (?:cita|hora|fecha|reunion|llamada)", "mover (?:la|el) (?:cita|reunion|llamada)", "otro (?:dia|horario|momento)", "no (?:puedo|podre) (?:asistir|ir)", "me ha surgido",
            "verzet\\w*", "verplaats\\w*", "andere (?:tijd|dag)", "een andere (?:tijd|dag)", "kan (?:helaas )?niet", "er is iets tussengekomen",
            "remarc\\w*", "adiar", "mudar (?:o )?(?:horario|dia|a reuniao)", "outro (?:horario|dia)", "nao (?:posso|vou conseguir)", "surgiu (?:um|uma)",
            "riprogramm\\w*", "spostare", "sposta\\w*", "cambiare (?:l'?orario|la data|l'appuntamento)", "altro (?:orario|giorno)", "non (?:posso|riesco)", "e successo un imprevisto", "imprevisto",
        ].join("|") +
        ")(?![a-z])",
);
const CANCEL_RE = new RegExp(
    "(?<![a-z])(?:" +
        [
            "cancel\\w*", "call (?:it|this) off", "no longer (?:needed|necessary|interested)", "drop (?:the|our) (?:meeting|call)", "scrap (?:the|our) (?:meeting|call)", "forget (?:the|our) (?:meeting|call)",
            "absag\\w*", "stornier\\w*", "nicht mehr noetig", "brauchen wir nicht mehr",
            "annul\\w*", "plus besoin", "supprimer (?:le|notre) (?:rendez-vous|rdv)",
            "cancel\\w*", "anular", "ya no (?:es necesario|hace falta)",
            "annuler", "annuleren", "niet meer nodig", "laat maar",
            "cancelar", "nao e mais necessario", "desmarcar",
            "annullare", "annulla\\w*", "non serve piu", "disdire",
        ].join("|") +
        ")(?![a-z])",
);
const CANCEL_NEGATED_RE = /(?<![a-z])(?:don'?t|do not|please don'?t|nicht|ne pas|no|geen|nao|non)\s+(?:cancel|absagen|annuler|cancelar|annuleren|annullare)/;

export const saysReschedule = (text: string) => RESCHEDULE_RE.test(fold(text));
export const saysCancel = (text: string) => {
    const f = fold(text);
    return CANCEL_RE.test(f) && !CANCEL_NEGATED_RE.test(f);
};

// ---------------------------------------------------------------------------------------------------------------------------------
// the planner
// ---------------------------------------------------------------------------------------------------------------------------------

const msg = (message: SchedMessage, extra: Partial<Extract<SchedStep, { kind: "message" }>> = {}): SchedStep => ({ kind: "message", message, tool: null, ...extra });
const handoff = (reason: string, priority: "normal" | "high" = "normal"): SchedStep => ({ kind: "handoff", reason, priority });
const plan = (step: SchedStep, facts: Partial<SchedState> = {}, onSend: Partial<SchedState> = {}, reasons: string[] = []): SchedPlan => ({ step, facts, onSend, reasons });

/** The zone offers are shown in: stated in this message, remembered, the profile's, or the host's own (and said so). */
export function pickZone(state: SchedState, text: string, leadZone: ZoneInfo | null, hostZone: string, now: number): ZoneInfo {
    const stated = zoneFromText(text, state.timezone ?? leadZone?.tz ?? hostZone, now);
    if (stated) return { tz: stated, source: "stated" };
    // a zone we only assumed (the host's) never outranks the lead's own zone once it is known
    if (state.timezone && state.timezone_source && !(state.timezone_source === "host" && leadZone)) return { tz: state.timezone, source: state.timezone_source };
    if (leadZone) return leadZone;
    return { tz: hostZone, source: "host" };
}

function constraintOf(text: string, tz: string, now: number, language: string | null) {
    return resolveDatePhrase(text, { now, tz, language });
}

/** drops a constraint that already lies in the past */
function liveConstraint(c: DateConstraint | null, now: number): DateConstraint | null {
    if (!c) return null;
    return constraintToWindows(c, now, { maxDays: 120 }).length > 0 ? c : null;
}

function clarification(r: Extract<ReturnType<typeof resolveDatePhrase>, { status: "ambiguous" }>): SchedStep {
    let options: DateOption[] = r.options.map((value) => ({ kind: "date", value }));
    if (r.reason === "hour_ambiguous" && r.hour !== undefined) {
        const h = r.hour;
        options = [{ kind: "time", value: `${h}:00` }, { kind: "time", value: `${h + 12}:00` }];
    }
    return msg({ kind: "clarify_date", reason: r.reason, options });
}

export function planSchedulingTurn(input: PlanInput): SchedPlan {
    const { state, text, now } = input;
    const language = state.language ?? input.language ?? null;
    const zone = pickZone(state, text, input.leadZone, input.hostZone, now);
    const zoneFacts: Partial<SchedState> = { timezone: zone.tz, timezone_source: zone.source, language: language ?? state.language };

    // ---- a booking exists: reschedule or cancel ---------------------------------------------------------------------------------
    const bookingId = state.booking_id ?? input.activeBooking?.id ?? null;
    if ((state.phase === "booked" || (state.phase === "none" && input.activeBooking)) && bookingId) {
        const booking = input.activeBooking;
        if (saysCancel(text) && booking) return plan(msg({ kind: "cancel_ack", whenIso: booking.starts_at }), { ...zoneFacts, booking_id: bookingId }, {}, ["cancel"]);
        if (saysReschedule(text) && booking) {
            if (input.capability === "degraded") return plan(msg({ kind: "calendar_degraded" }), zoneFacts, {}, ["calendar_degraded"]);
            if (input.capability === "link_only") return input.hasLink ? plan(msg({ kind: "share_link" }), zoneFacts, {}, ["link"]) : plan(handoff("scheduling_no_link"), zoneFacts, {}, ["no_link"]);
            const r = constraintOf(text, zone.tz, now, language);
            if (r.status === "ambiguous") return plan(clarification(r), { ...zoneFacts, intent: "reschedule", booking_id: bookingId, phase: "booked" }, {}, ["ambiguous_date"]);
            const constraint = r.status === "ok" ? liveConstraint(r.constraint, now) : null;
            return plan(
                msg({ kind: "offer_slots", variant: "reschedule" }, { tool: "propose_slots", constraint, excludeStarts: [booking.starts_at] }),
                { ...zoneFacts, intent: "reschedule", booking_id: bookingId, constraint, offered: [], chosen: null, offered_shown: false, offer_round: 1, phase: "booked" },
                { phase: "slot_offered", offered_shown: true },
                ["reschedule"],
            );
        }
        if (state.phase === "booked") return plan({ kind: "pass" }, zoneFacts, {}, ["booked_pass"]);
    }

    // ---- entry ------------------------------------------------------------------------------------------------------------------
    if (state.phase === "none") {
        if (!input.meetingIntent) return plan({ kind: "pass" }, {}, {}, ["not_scheduling"]);
        if (input.capability === "degraded") return plan(msg({ kind: "calendar_degraded" }), { ...zoneFacts }, {}, ["calendar_degraded"]);
        if (input.capability === "link_only") return input.hasLink ? plan({ kind: "pass" }, {}, {}, ["link_only_writer"]) : plan(handoff("scheduling_no_link"), {}, {}, ["no_link"]);
        // the lead may already have named a time or an address in the same message
        const r = constraintOf(text, zone.tz, now, language);
        const constraint = r.status === "ok" ? liveConstraint(r.constraint, now) : null;
        const facts: Partial<SchedState> = { ...zoneFacts, phase: "awaiting_email", intent: "book", constraint, ask_rounds: 1, offered: [], chosen: null };
        const parsed = parseEmailReply(text);
        if (parsed.kind === "others") return plan(handoff("scheduling_other_recipients", "high"), {}, {}, ["other_recipients"]);
        if (parsed.kind === "one") return emailCandidatePlan(state, facts, parsed.email, parsed.hint, ["entry_with_email"]);
        if (refusesEmail(text) || asksForLink(text)) return declinePlan(input, facts, ["entry_declined"]);
        return plan(msg({ kind: "ask_email", variant: "first" }), facts, { email_asked: true }, ["ask_email"]);
    }

    // ---- awaiting the address -------------------------------------------------------------------------------------------------------
    if (state.phase === "awaiting_email") return planAwaitingEmail(input, zoneFacts, zone);

    // ---- the address is confirmed: show times --------------------------------------------------------------------------------------
    if (state.phase === "email_confirmed") return planOffer(input, zoneFacts, zone, "first", ["email_confirmed_offer"]);

    // ---- times were offered (or one was chosen) ---------------------------------------------------------------------------------------------
    if (state.phase === "slot_offered" || state.phase === "slot_chosen") return planSlotChoice(input, zoneFacts, zone);

    return plan({ kind: "pass" }, {}, {}, ["unhandled_phase"]);
}

function emailCandidatePlan(state: SchedState, base: Partial<SchedState>, typed: string, hint: string | null, reasons: string[]): SchedPlan {
    const useHint = !!hint && !(state.hint_declined && state.email_typed === typed);
    const candidate = useHint ? hint! : typed;
    const rounds = (state.confirm_rounds ?? 0) + 1;
    if (rounds > MAX_CONFIRM_ROUNDS) return plan(handoff("scheduling_email_unclear"), {}, {}, [...reasons, "confirm_rounds_exceeded"]);
    return plan(
        msg({ kind: "confirm_email", email: candidate, hint: useHint }),
        { ...base, phase: "awaiting_email", email_candidate: candidate, email_typed: typed, confirm_sent: false, confirm_rounds: rounds },
        { confirm_sent: true },
        [...reasons, useHint ? "typo_hint" : "confirm_email"],
    );
}

function declinePlan(input: PlanInput, base: Partial<SchedState>, reasons: string[]): SchedPlan {
    // the lead does not want to give an address: a link is the honest fallback, otherwise a person decides
    if (input.hasLink) return plan(msg({ kind: "share_link" }), { ...base, phase: "none" }, {}, [...reasons, "link_fallback"]);
    return plan(handoff("scheduling_email_declined"), { ...base, phase: "none" }, {}, [...reasons, "handoff_declined"]);
}

function planAwaitingEmail(input: PlanInput, zoneFacts: Partial<SchedState>, zone: ZoneInfo): SchedPlan {
    const { state, text, now } = input;
    const language = state.language ?? input.language;
    const parsed = parseEmailReply(text);
    if (parsed.kind === "others") return plan(handoff("scheduling_other_recipients", "high"), {}, {}, ["other_recipients"]);

    // a candidate is waiting for the lead's yes or no
    if (state.email_candidate) {
        const c = parseConfirmation(text, state.email_candidate);
        // typing the typed address back after our suggestion means "no, as typed"
        if (c.kind === "no" && c.email) {
            const typedAgain = state.email_typed && c.email === state.email_typed;
            const hint = parsed.kind === "one" ? parsed.hint : null;
            const next = emailCandidatePlan({ ...state, hint_declined: state.hint_declined || !!typedAgain }, zoneFacts, c.email, hint, ["email_corrected"]);
            if (typedAgain && next.step.kind === "message") next.facts.hint_declined = true;
            return next;
        }
        if (c.kind === "yes" && state.confirm_sent) {
            if (c.extra) {
                // "yes, and what does the call cover?": confirm now, answer the question in the normal flow with the offer pending
                return plan({ kind: "pass" }, { ...zoneFacts, email: state.email_candidate, email_candidate: null, phase: "email_confirmed" }, {}, ["email_confirmed_with_question"]);
            }
            const confirmed = state.email_candidate;
            const next = planOffer({ ...input, state: { ...state, email: confirmed, email_candidate: null, phase: "email_confirmed" } }, { ...zoneFacts, email: confirmed, email_candidate: null, phase: "email_confirmed" }, zone, "first", ["email_confirmed"]);
            return next;
        }
        if (c.kind === "yes" && !state.confirm_sent) {
            // a yes to a question the lead has not seen: ask it again
            return emailCandidatePlan(state, zoneFacts, state.email_typed ?? state.email_candidate, null, ["confirm_not_seen"]);
        }
        if (c.kind === "no") return plan(msg({ kind: "ask_email", variant: "again" }), { ...zoneFacts, email_candidate: null, email_typed: null, confirm_sent: false, ask_rounds: state.ask_rounds + 1 }, { email_asked: true }, ["email_rejected"]);
        if (parsed.kind === "one") return emailCandidatePlan(state, zoneFacts, parsed.email, parsed.hint, ["email_replaced"]);
        if (refusesEmail(text)) return declinePlan(input, zoneFacts, ["declined_after_candidate"]);
        // not an answer: let the normal flow handle it (a question, small talk); the confirmation stays pending
        if (c.extra || /\?/.test(text) || text.trim().split(/\s+/).length > 6) return plan({ kind: "pass" }, zoneFacts, {}, ["pass_while_confirming"]);
        return emailCandidatePlan(state, zoneFacts, state.email_typed ?? state.email_candidate, null, ["confirm_again"]);
    }

    // no candidate yet
    if (parsed.kind === "one") return emailCandidatePlan(state, zoneFacts, parsed.email, parsed.hint, ["email_given"]);
    if (parsed.kind === "invalid") {
        if (state.ask_rounds >= MAX_ASK_ROUNDS) return plan(handoff("scheduling_email_unclear"), {}, {}, ["invalid_rounds_exceeded"]);
        return plan(msg({ kind: "ask_email", variant: "invalid" }), { ...zoneFacts, ask_rounds: state.ask_rounds + 1 }, { email_asked: true }, ["email_invalid"]);
    }
    if (refusesEmail(text) || asksForLink(text)) return declinePlan(input, zoneFacts, ["declined"]);
    // a time named while we wait for the address is remembered for the offer
    const r = constraintOf(text, zone.tz, now, language);
    const facts: Partial<SchedState> = { ...zoneFacts };
    if (r.status === "ok") facts.constraint = liveConstraint(r.constraint, now) ?? state.constraint;
    if (/\?/.test(text) && r.status === "none") return plan({ kind: "pass" }, zoneFacts, {}, ["question_while_waiting"]);
    if (state.ask_rounds >= MAX_ASK_ROUNDS) return plan(handoff("scheduling_email_unclear"), {}, {}, ["ask_rounds_exceeded"]);
    // an acknowledgement ("ok", "sounds good") or a time with no address: ask for the address again, gently
    const variant = state.email_asked ? "nudge" : "first";
    return plan(msg({ kind: "ask_email", variant }), { ...facts, ask_rounds: state.ask_rounds + 1 }, { email_asked: true }, ["ask_email_again"]);
}

/** Times to offer: the tool runs, then the message lists them. `variant` says why (first offer, none worked, adjusted, nothing found, taken). */
function planOffer(input: PlanInput, facts: Partial<SchedState>, zone: ZoneInfo, variant: Extract<SchedMessage, { kind: "offer_slots" }>["variant"], reasons: string[]): SchedPlan {
    const { state, text, now } = input;
    const language = state.language ?? input.language;
    if (input.capability === "degraded") return plan(msg({ kind: "calendar_degraded" }), facts, {}, [...reasons, "calendar_degraded"]);
    if (input.capability === "link_only") return input.hasLink ? plan(msg({ kind: "share_link" }), facts, {}, [...reasons, "link"]) : plan(handoff("scheduling_no_link"), facts, {}, [...reasons, "no_link"]);
    if ((state.offer_round ?? 0) >= MAX_OFFER_ROUNDS) return plan(handoff("scheduling_slots_exhausted"), facts, {}, [...reasons, "offer_rounds_exceeded"]);
    // the lead's own words in this message (a named time) beat the one remembered from earlier
    let constraint = state.constraint;
    // a time the lead named before we knew their zone was read in the assumed one: it is their own clock time, so it moves to their zone
    if (constraint && !constraint.explicitZone && constraint.tz !== zone.tz && zone.source !== "host") constraint = { ...constraint, tz: zone.tz };
    const r = constraintOf(text, zone.tz, now, language);
    if (r.status === "ambiguous") return plan(clarification(r), facts, {}, [...reasons, "ambiguous_date"]);
    if (r.status === "ok") constraint = liveConstraint(r.constraint, now) ?? constraint;
    return plan(
        msg({ kind: "offer_slots", variant }, { tool: "propose_slots", constraint, excludeStarts: state.offered.map((s) => s.starts_at) }),
        { ...facts, constraint, offered: [], chosen: null, offered_shown: false, offer_round: (state.offer_round ?? 0) + 1 },
        { phase: "slot_offered", offered_shown: true },
        reasons,
    );
}

function planSlotChoice(input: PlanInput, zoneFacts: Partial<SchedState>, zone: ZoneInfo): SchedPlan {
    const { state, text, now } = input;
    const language = state.language ?? input.language;
    // a new address while choosing: back to confirmation (never reuse the old confirmation for a different address)
    const parsed = parseEmailReply(text);
    if (parsed.kind === "others") return plan(handoff("scheduling_other_recipients", "high"), {}, {}, ["other_recipients"]);
    if (parsed.kind === "one" && parsed.email !== state.email) {
        return emailCandidatePlan({ ...state, confirm_rounds: 0 }, { ...zoneFacts, email: null, phase: "awaiting_email" }, parsed.email, parsed.hint, ["email_changed"]);
    }
    if (input.capability !== "slots") return planOffer(input, zoneFacts, zone, "adjust", ["capability_changed"]);

    if (!state.offered_shown || state.offered.length === 0) {
        // nothing the lead has seen to choose from: offer again
        return planOffer(input, zoneFacts, zone, "first", ["offer_not_seen"]);
    }
    const m = matchOfferedSlot(text, state.offered, { now, tz: zone.tz, language });
    if (m.kind === "one") {
        const slot = state.offered[m.index]!;
        const invite = !!state.email;
        return plan(
            msg({ kind: "confirm_slot", slot, invite, invitesSent: invite, reschedule: state.intent === "reschedule" }),
            { ...zoneFacts, phase: "slot_chosen", chosen: slot },
            {},
            ["slot_chosen"],
        );
    }
    if (m.kind === "ambiguous") return plan(msg({ kind: "clarify_slot", indexes: m.indexes.slice(0, 3) }), zoneFacts, {}, ["slot_ambiguous"]);
    if (m.kind === "none_work") {
        const r = constraintOf(text, zone.tz, now, language);
        if (r.status === "ambiguous") return plan(clarification(r), zoneFacts, {}, ["ambiguous_date"]);
        return planOffer({ ...input, state: { ...state, phase: "email_confirmed" } }, zoneFacts, zone, "none_work", ["none_work"]);
    }
    // no match: a new time to look for, an open invitation, or something that is not about the times
    const r = constraintOf(text, zone.tz, now, language);
    if (r.status === "ambiguous") return plan(clarification(r), zoneFacts, {}, ["ambiguous_date"]);
    if (r.status === "ok") return planOffer(input, zoneFacts, zone, "adjust", ["new_time_asked"]);
    if (isFlexible(text) || saysNoneWork(text)) return planOffer(input, zoneFacts, zone, "none_work", ["flexible"]);
    if (state.phase === "slot_chosen" && state.chosen && /^(?:yes|ok|okay|sure|ja|oui|si|sim|vale|klopt|perfect|great|passt)\b/.test(fold(text))) {
        const invite = !!state.email;
        return plan(msg({ kind: "confirm_slot", slot: state.chosen, invite, invitesSent: invite, reschedule: state.intent === "reschedule" }), zoneFacts, {}, ["slot_reconfirmed"]);
    }
    // a bare "yes" or "sounds good" to "which one works for you?" is an answer without a choice: ask which one, never leave it to the normal flow
    const shortReply = text.trim().split(/\s+/).filter(Boolean).length <= 4 && !/\?/.test(text);
    if (shortReply && state.offered.length > 0 && !refusesEmail(text)) {
        return plan(msg({ kind: "clarify_slot", indexes: state.offered.slice(0, 3).map((_, i) => i) }), zoneFacts, {}, ["no_choice_made"]);
    }
    return plan({ kind: "pass" }, zoneFacts, {}, ["not_about_times"]);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// labels
// ---------------------------------------------------------------------------------------------------------------------------------

const LOCALES: Record<string, string> = { en: "en-GB", de: "de-DE", fr: "fr-FR", es: "es-ES", nl: "nl-NL", pt: "pt-PT", it: "it-IT" };
const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(key: string, make: () => Intl.DateTimeFormat) {
    let f = fmtCache.get(key);
    if (!f) {
        f = make();
        fmtCache.set(key, f);
    }
    return f;
}
const langOf = (language: string | null | undefined): DateLanguage => {
    const l = String(language ?? "en").toLowerCase().slice(0, 2) as DateLanguage;
    return DATE_LANGUAGES.includes(l) ? l : "en";
};

/** "Tue 10 Nov, 09:30" in the lead's zone and language (12 hour clock for US zones). */
export function slotLabel(startMs: number, tz: string, language: string | null): string {
    const l = langOf(language);
    const us = tz.startsWith("America/") && l === "en";
    const locale = us ? "en-US" : LOCALES[l]!;
    return fmt(`slot:${locale}:${tz}`, () => new Intl.DateTimeFormat(locale, { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: us ? "h12" : "h23" })).format(new Date(startMs));
}

/** "Tue 10 Nov" for a local date (the date is a calendar date, so it is formatted at noon UTC in UTC to avoid any zone shift). */
export function dateLabel(date: string, language: string | null): string {
    const l = langOf(language);
    return fmt(`date:${l}`, () => new Intl.DateTimeFormat(LOCALES[l]!, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" })).format(new Date(`${date}T12:00:00Z`));
}

/** "Berlin time" style note, from the IANA id (the id itself is never shown). */
export function zoneNote(tz: string, language: string | null): string {
    const city = tz.split("/").pop()!.replace(/_/g, " ");
    switch (langOf(language)) {
        case "de": return `${city} Zeit`;
        case "fr": return `heure de ${city}`;
        case "es": return `hora de ${city}`;
        case "nl": return `${city} tijd`;
        case "pt": return `horário de ${city}`;
        case "it": return `ora di ${city}`;
        default: return `${city} time`;
    }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the words (no digits anywhere: times, dates and addresses arrive through placeholders)
// ---------------------------------------------------------------------------------------------------------------------------------

type Words = {
    ask_first: string; ask_invalid: string; ask_again: string; ask_nudge: string;
    confirm: string; confirm_hint: string;
    or: string;
    offer_first: string; offer_none_work: string; offer_adjust: string; offer_nothing: string; offer_taken: string; offer_reschedule: string;
    zone_assumed: string;
    slot_invite: string; slot_local: string; slot_reschedule_invite: string; slot_reschedule_local: string;
    clarify_slot: string;
    date_next: string; date_today: string; date_order: string; date_hour: string; date_past: string; date_zone: string; date_this_passed: string; date_weekend: string;
    cancel: string; link: string; degraded: string;
    reminder_day: string; reminder_hour: string; reminder_hour_link: string; rebook: string;
};

const WORDS: Record<DateLanguage, Words> = {
    en: {
        ask_first: "Happy to set that up. What is the best email address for the calendar invite?",
        ask_invalid: "That does not look like a full email address. Could you send it again?",
        ask_again: "No problem. What is the best email address for the calendar invite?",
        ask_nudge: "Sounds good. What is the best email address for the calendar invite?",
        confirm: "I will send the invite to {{invite_email}}. Is that right?",
        confirm_hint: "Just to be sure, did you mean {{invite_email}}? I will send the invite there once you confirm.",
        or: "or",
        offer_first: "Thanks, I will use {{invite_email}}. Here are a few times, all in {{zone}}: {{slots}}. Which one works for you?",
        offer_none_work: "No problem, here are some other times in {{zone}}: {{slots}}. Do any of these work?",
        offer_adjust: "Here are the times closest to that in {{zone}}: {{slots}}. Which one suits you?",
        offer_nothing: "I could not find an open time then. The next ones in {{zone}} are {{slots}}. Does one of them work?",
        offer_taken: "Sorry, that time was just taken. Here are fresh options in {{zone}}: {{slots}}. Which one works?",
        offer_reschedule: "Of course, let us move it. Here are new times in {{zone}}: {{slots}}. Which one works for you?",
        zone_assumed: "If you are in a different time zone, tell me and I will adjust.",
        slot_invite: "Great, {{when}} it is. The calendar invite is on its way to {{invite_email}}.",
        slot_local: "Great, {{when}} it is. The team will send you the details.",
        slot_reschedule_invite: "Done, we are now set for {{when}}. You will get an updated invite at {{invite_email}}.",
        slot_reschedule_local: "Done, we are now set for {{when}}. The team will send you the details.",
        clarify_slot: "Just to check, do you mean {{slots}}?",
        date_next: "Just to be sure, do you mean {{dates}}?",
        date_today: "Do you mean today or {{date:2}}?",
        date_order: "Just to be sure, do you mean {{dates}}?",
        date_hour: "Do you mean {{times}}?",
        date_past: "That date has already passed. Which day works for you?",
        date_zone: "Which city or time zone are you in? Then I can show the right times.",
        date_this_passed: "That day has passed this week. Do you mean {{date:1}}?",
        date_weekend: "Do you mean {{date:1}}?",
        cancel: "Understood, I have cancelled our meeting on {{when}}. If you would like to find another time, just let me know.",
        link: "Happy to. You can pick a time that suits you here: {{booking_link}}",
        degraded: "Happy to set that up. I will confirm a time with you shortly.",
        reminder_day: "A quick reminder that we are meeting {{when}}. Looking forward to it.",
        reminder_hour: "See you in about an hour, {{when}}.",
        reminder_hour_link: "See you in about an hour, {{when}}. Here is the link: {{meeting_link}}",
        rebook: "We missed you today. Would you like to find another time? I can send a few options.",
    },
    de: {
        ask_first: "Gerne richte ich das ein. Welche E-Mail-Adresse soll ich für die Kalendereinladung verwenden?",
        ask_invalid: "Das sieht noch nicht nach einer vollständigen E-Mail-Adresse aus. Könnten Sie sie bitte noch einmal schicken?",
        ask_again: "Kein Problem. Welche E-Mail-Adresse soll ich für die Kalendereinladung verwenden?",
        ask_nudge: "Sehr gern. Welche E-Mail-Adresse soll ich für die Kalendereinladung verwenden?",
        confirm: "Ich schicke die Einladung an {{invite_email}}. Stimmt das so?",
        confirm_hint: "Zur Sicherheit: Meinten Sie {{invite_email}}? Ich schicke die Einladung dorthin, sobald Sie bestätigen.",
        or: "oder",
        offer_first: "Danke, ich verwende {{invite_email}}. Hier sind ein paar Termine, alle in {{zone}}: {{slots}}. Welcher passt Ihnen?",
        offer_none_work: "Kein Problem, hier sind weitere Termine in {{zone}}: {{slots}}. Passt einer davon?",
        offer_adjust: "Das sind die Termine, die dem am nächsten kommen, in {{zone}}: {{slots}}. Welcher passt Ihnen?",
        offer_nothing: "Zu dieser Zeit habe ich nichts Freies gefunden. Die nächsten Termine in {{zone}} sind {{slots}}. Passt einer davon?",
        offer_taken: "Leider wurde dieser Termin gerade vergeben. Hier sind neue Vorschläge in {{zone}}: {{slots}}. Welcher passt?",
        offer_reschedule: "Selbstverständlich, wir verschieben das. Hier sind neue Termine in {{zone}}: {{slots}}. Welcher passt Ihnen?",
        zone_assumed: "Falls Sie in einer anderen Zeitzone sind, sagen Sie es mir, dann passe ich es an.",
        slot_invite: "Sehr gut, {{when}} steht. Die Kalendereinladung geht an {{invite_email}}.",
        slot_local: "Sehr gut, {{when}} steht. Das Team schickt Ihnen die Details.",
        slot_reschedule_invite: "Erledigt, wir sind jetzt für {{when}} verabredet. Die aktualisierte Einladung geht an {{invite_email}}.",
        slot_reschedule_local: "Erledigt, wir sind jetzt für {{when}} verabredet. Das Team schickt Ihnen die Details.",
        clarify_slot: "Zur Sicherheit: Meinen Sie {{slots}}?",
        date_next: "Zur Sicherheit: Meinen Sie {{dates}}?",
        date_today: "Meinen Sie heute oder {{date:2}}?",
        date_order: "Zur Sicherheit: Meinen Sie {{dates}}?",
        date_hour: "Meinen Sie {{times}}?",
        date_past: "Dieses Datum liegt schon in der Vergangenheit. Welcher Tag passt Ihnen?",
        date_zone: "In welcher Stadt oder Zeitzone sind Sie? Dann zeige ich die richtigen Zeiten.",
        date_this_passed: "Dieser Tag ist diese Woche schon vorbei. Meinen Sie {{date:1}}?",
        date_weekend: "Meinen Sie {{date:1}}?",
        cancel: "Verstanden, ich habe unseren Termin am {{when}} abgesagt. Wenn Sie einen neuen Termin finden möchten, sagen Sie einfach Bescheid.",
        link: "Gerne. Hier können Sie sich eine passende Zeit aussuchen: {{booking_link}}",
        degraded: "Gerne richte ich das ein. Ich bestätige Ihnen in Kürze einen Termin.",
        reminder_day: "Eine kurze Erinnerung: Wir treffen uns {{when}}. Ich freue mich darauf.",
        reminder_hour: "Bis gleich, in etwa einer Stunde, {{when}}.",
        reminder_hour_link: "Bis gleich, in etwa einer Stunde, {{when}}. Hier ist der Link: {{meeting_link}}",
        rebook: "Wir haben Sie heute vermisst. Möchten Sie einen neuen Termin finden? Ich kann Ihnen ein paar Vorschläge schicken.",
    },
    fr: {
        ask_first: "Avec plaisir. Quelle est la meilleure adresse e-mail pour l'invitation au calendrier ?",
        ask_invalid: "Cela ne ressemble pas encore à une adresse e-mail complète. Pouvez-vous me l'envoyer à nouveau ?",
        ask_again: "Pas de souci. Quelle est la meilleure adresse e-mail pour l'invitation au calendrier ?",
        ask_nudge: "Très bien. Quelle est la meilleure adresse e-mail pour l'invitation au calendrier ?",
        confirm: "J'enverrai l'invitation à {{invite_email}}. C'est bien cela ?",
        confirm_hint: "Pour être sûr : vouliez-vous dire {{invite_email}} ? J'enverrai l'invitation à cette adresse dès que vous confirmez.",
        or: "ou",
        offer_first: "Merci, j'utiliserai {{invite_email}}. Voici quelques créneaux, tous en {{zone}} : {{slots}}. Lequel vous convient ?",
        offer_none_work: "Pas de souci, voici d'autres créneaux en {{zone}} : {{slots}}. L'un d'eux vous convient-il ?",
        offer_adjust: "Voici les créneaux les plus proches en {{zone}} : {{slots}}. Lequel vous convient ?",
        offer_nothing: "Je n'ai rien trouvé de libre à ce moment-là. Les prochains en {{zone}} sont {{slots}}. L'un d'eux vous convient-il ?",
        offer_taken: "Désolé, ce créneau vient d'être pris. Voici de nouvelles options en {{zone}} : {{slots}}. Lequel vous convient ?",
        offer_reschedule: "Bien sûr, déplaçons-le. Voici de nouveaux créneaux en {{zone}} : {{slots}}. Lequel vous convient ?",
        zone_assumed: "Si vous êtes dans un autre fuseau horaire, dites-le-moi et j'ajusterai.",
        slot_invite: "Parfait, c'est noté pour {{when}}. L'invitation au calendrier part vers {{invite_email}}.",
        slot_local: "Parfait, c'est noté pour {{when}}. L'équipe vous enverra les détails.",
        slot_reschedule_invite: "C'est fait, nous sommes maintenant fixés pour {{when}}. Vous recevrez une invitation mise à jour à {{invite_email}}.",
        slot_reschedule_local: "C'est fait, nous sommes maintenant fixés pour {{when}}. L'équipe vous enverra les détails.",
        clarify_slot: "Pour vérifier, voulez-vous dire {{slots}} ?",
        date_next: "Pour être sûr, voulez-vous dire {{dates}} ?",
        date_today: "Voulez-vous dire aujourd'hui ou {{date:2}} ?",
        date_order: "Pour être sûr, voulez-vous dire {{dates}} ?",
        date_hour: "Voulez-vous dire {{times}} ?",
        date_past: "Cette date est déjà passée. Quel jour vous conviendrait ?",
        date_zone: "Dans quelle ville ou quel fuseau horaire êtes-vous ? Je pourrai alors montrer les bons horaires.",
        date_this_passed: "Ce jour est déjà passé cette semaine. Voulez-vous dire {{date:1}} ?",
        date_weekend: "Voulez-vous dire {{date:1}} ?",
        cancel: "Compris, j'ai annulé notre rendez-vous du {{when}}. Si vous souhaitez trouver un autre moment, dites-le-moi.",
        link: "Avec plaisir. Vous pouvez choisir un créneau ici : {{booking_link}}",
        degraded: "Avec plaisir. Je vous confirme un créneau très bientôt.",
        reminder_day: "Un petit rappel : nous nous voyons {{when}}. Au plaisir de vous retrouver.",
        reminder_hour: "À tout à l'heure, dans environ une heure, {{when}}.",
        reminder_hour_link: "À tout à l'heure, dans environ une heure, {{when}}. Voici le lien : {{meeting_link}}",
        rebook: "Nous ne vous avons pas vu aujourd'hui. Souhaitez-vous trouver un autre moment ? Je peux vous envoyer quelques options.",
    },
    es: {
        ask_first: "Encantado de organizarlo. ¿Cuál es el mejor correo electrónico para la invitación del calendario?",
        ask_invalid: "Eso todavía no parece un correo completo. ¿Puedes enviarlo de nuevo?",
        ask_again: "Sin problema. ¿Cuál es el mejor correo electrónico para la invitación del calendario?",
        ask_nudge: "Perfecto. ¿Cuál es el mejor correo electrónico para la invitación del calendario?",
        confirm: "Enviaré la invitación a {{invite_email}}. ¿Es correcto?",
        confirm_hint: "Solo para estar seguro: ¿querías decir {{invite_email}}? Enviaré la invitación allí en cuanto lo confirmes.",
        or: "o",
        offer_first: "Gracias, usaré {{invite_email}}. Estas son algunas opciones, todas en {{zone}}: {{slots}}. ¿Cuál te viene bien?",
        offer_none_work: "Sin problema, aquí hay otras opciones en {{zone}}: {{slots}}. ¿Te sirve alguna?",
        offer_adjust: "Estas son las opciones más cercanas en {{zone}}: {{slots}}. ¿Cuál te viene bien?",
        offer_nothing: "No encontré nada libre en ese momento. Las siguientes en {{zone}} son {{slots}}. ¿Te sirve alguna?",
        offer_taken: "Lo siento, esa hora se acaba de ocupar. Aquí hay nuevas opciones en {{zone}}: {{slots}}. ¿Cuál te viene bien?",
        offer_reschedule: "Por supuesto, lo movemos. Aquí hay nuevas opciones en {{zone}}: {{slots}}. ¿Cuál te viene bien?",
        zone_assumed: "Si estás en otra zona horaria, dímelo y lo ajusto.",
        slot_invite: "Perfecto, queda para {{when}}. La invitación del calendario va camino de {{invite_email}}.",
        slot_local: "Perfecto, queda para {{when}}. El equipo te enviará los detalles.",
        slot_reschedule_invite: "Hecho, quedamos ahora para {{when}}. Recibirás una invitación actualizada en {{invite_email}}.",
        slot_reschedule_local: "Hecho, quedamos ahora para {{when}}. El equipo te enviará los detalles.",
        clarify_slot: "Para confirmar, ¿te refieres a {{slots}}?",
        date_next: "Solo para estar seguro, ¿te refieres a {{dates}}?",
        date_today: "¿Te refieres a hoy o a {{date:2}}?",
        date_order: "Solo para estar seguro, ¿te refieres a {{dates}}?",
        date_hour: "¿Te refieres a {{times}}?",
        date_past: "Esa fecha ya pasó. ¿Qué día te viene bien?",
        date_zone: "¿En qué ciudad o zona horaria estás? Así te muestro las horas correctas.",
        date_this_passed: "Ese día ya pasó esta semana. ¿Te refieres a {{date:1}}?",
        date_weekend: "¿Te refieres a {{date:1}}?",
        cancel: "Entendido, he cancelado nuestra reunión del {{when}}. Si quieres buscar otro momento, avísame.",
        link: "Encantado. Puedes elegir la hora que mejor te venga aquí: {{booking_link}}",
        degraded: "Encantado de organizarlo. Te confirmo una hora en breve.",
        reminder_day: "Un pequeño recordatorio: nos vemos {{when}}. Tengo ganas de hablar.",
        reminder_hour: "Nos vemos en aproximadamente una hora, {{when}}.",
        reminder_hour_link: "Nos vemos en aproximadamente una hora, {{when}}. Aquí tienes el enlace: {{meeting_link}}",
        rebook: "Hoy te echamos de menos. ¿Quieres que busquemos otro momento? Puedo enviarte algunas opciones.",
    },
    nl: {
        ask_first: "Graag regel ik dat. Wat is het beste e-mailadres voor de agenda-uitnodiging?",
        ask_invalid: "Dat lijkt nog geen volledig e-mailadres. Kun je het nog een keer sturen?",
        ask_again: "Geen probleem. Wat is het beste e-mailadres voor de agenda-uitnodiging?",
        ask_nudge: "Prima. Wat is het beste e-mailadres voor de agenda-uitnodiging?",
        confirm: "Ik stuur de uitnodiging naar {{invite_email}}. Klopt dat?",
        confirm_hint: "Voor de zekerheid: bedoelde je {{invite_email}}? Ik stuur de uitnodiging daarheen zodra je bevestigt.",
        or: "of",
        offer_first: "Dank je, ik gebruik {{invite_email}}. Hier zijn een paar momenten, allemaal in {{zone}}: {{slots}}. Welk moment past je?",
        offer_none_work: "Geen probleem, hier zijn andere momenten in {{zone}}: {{slots}}. Past er een?",
        offer_adjust: "Dit zijn de dichtstbijzijnde momenten in {{zone}}: {{slots}}. Welk moment past je?",
        offer_nothing: "Ik vond dan niets vrij. De eerstvolgende in {{zone}} zijn {{slots}}. Past er een?",
        offer_taken: "Sorry, dat moment is net bezet. Hier zijn nieuwe opties in {{zone}}: {{slots}}. Welk moment past je?",
        offer_reschedule: "Natuurlijk, we verplaatsen het. Hier zijn nieuwe momenten in {{zone}}: {{slots}}. Welk moment past je?",
        zone_assumed: "Als je in een andere tijdzone zit, laat het me weten, dan pas ik het aan.",
        slot_invite: "Top, {{when}} staat. De agenda-uitnodiging is onderweg naar {{invite_email}}.",
        slot_local: "Top, {{when}} staat. Het team stuurt je de details.",
        slot_reschedule_invite: "Gedaan, we staan nu voor {{when}}. Je krijgt een bijgewerkte uitnodiging op {{invite_email}}.",
        slot_reschedule_local: "Gedaan, we staan nu voor {{when}}. Het team stuurt je de details.",
        clarify_slot: "Even checken, bedoel je {{slots}}?",
        date_next: "Voor de zekerheid, bedoel je {{dates}}?",
        date_today: "Bedoel je vandaag of {{date:2}}?",
        date_order: "Voor de zekerheid, bedoel je {{dates}}?",
        date_hour: "Bedoel je {{times}}?",
        date_past: "Die datum is al geweest. Welke dag past je?",
        date_zone: "In welke stad of tijdzone zit je? Dan laat ik de juiste tijden zien.",
        date_this_passed: "Die dag is deze week al voorbij. Bedoel je {{date:1}}?",
        date_weekend: "Bedoel je {{date:1}}?",
        cancel: "Begrepen, ik heb onze afspraak van {{when}} geannuleerd. Wil je een ander moment vinden, laat het me dan weten.",
        link: "Graag. Je kunt hier een moment kiezen dat je past: {{booking_link}}",
        degraded: "Graag regel ik dat. Ik bevestig binnenkort een moment met je.",
        reminder_day: "Een korte herinnering: we spreken elkaar {{when}}. Ik kijk ernaar uit.",
        reminder_hour: "Tot zo, over ongeveer een uur, {{when}}.",
        reminder_hour_link: "Tot zo, over ongeveer een uur, {{when}}. Hier is de link: {{meeting_link}}",
        rebook: "We hebben je vandaag gemist. Wil je een ander moment vinden? Ik kan een paar opties sturen.",
    },
    pt: {
        ask_first: "Com prazer, vou organizar. Qual é o melhor e-mail para o convite do calendário?",
        ask_invalid: "Isso ainda não parece um e-mail completo. Pode enviar novamente?",
        ask_again: "Sem problema. Qual é o melhor e-mail para o convite do calendário?",
        ask_nudge: "Combinado. Qual é o melhor e-mail para o convite do calendário?",
        confirm: "Vou enviar o convite para {{invite_email}}. Está correto?",
        confirm_hint: "Só para ter certeza: você quis dizer {{invite_email}}? Envio o convite para lá assim que confirmar.",
        or: "ou",
        offer_first: "Obrigado, vou usar {{invite_email}}. Aqui estão alguns horários, todos em {{zone}}: {{slots}}. Qual funciona para você?",
        offer_none_work: "Sem problema, aqui estão outros horários em {{zone}}: {{slots}}. Algum deles funciona?",
        offer_adjust: "Estes são os horários mais próximos em {{zone}}: {{slots}}. Qual funciona para você?",
        offer_nothing: "Não encontrei nada livre nesse momento. Os próximos em {{zone}} são {{slots}}. Algum deles funciona?",
        offer_taken: "Desculpe, esse horário acabou de ser ocupado. Aqui estão novas opções em {{zone}}: {{slots}}. Qual funciona?",
        offer_reschedule: "Claro, vamos mudar. Aqui estão novos horários em {{zone}}: {{slots}}. Qual funciona para você?",
        zone_assumed: "Se você estiver em outro fuso horário, me diga e eu ajusto.",
        slot_invite: "Perfeito, ficou para {{when}}. O convite do calendário está a caminho de {{invite_email}}.",
        slot_local: "Perfeito, ficou para {{when}}. A equipe enviará os detalhes.",
        slot_reschedule_invite: "Pronto, agora estamos marcados para {{when}}. Você receberá um convite atualizado em {{invite_email}}.",
        slot_reschedule_local: "Pronto, agora estamos marcados para {{when}}. A equipe enviará os detalhes.",
        clarify_slot: "Só para confirmar, você quer dizer {{slots}}?",
        date_next: "Só para ter certeza, você quer dizer {{dates}}?",
        date_today: "Você quer dizer hoje ou {{date:2}}?",
        date_order: "Só para ter certeza, você quer dizer {{dates}}?",
        date_hour: "Você quer dizer {{times}}?",
        date_past: "Essa data já passou. Qual dia funciona para você?",
        date_zone: "Em que cidade ou fuso horário você está? Assim mostro os horários certos.",
        date_this_passed: "Esse dia já passou nesta semana. Você quer dizer {{date:1}}?",
        date_weekend: "Você quer dizer {{date:1}}?",
        cancel: "Entendido, cancelei nossa reunião de {{when}}. Se quiser encontrar outro horário, é só avisar.",
        link: "Com prazer. Você pode escolher um horário aqui: {{booking_link}}",
        degraded: "Com prazer, vou organizar. Confirmo um horário com você em breve.",
        reminder_day: "Um lembrete rápido: vamos nos encontrar {{when}}. Estou ansioso.",
        reminder_hour: "Até já, daqui a cerca de uma hora, {{when}}.",
        reminder_hour_link: "Até já, daqui a cerca de uma hora, {{when}}. Aqui está o link: {{meeting_link}}",
        rebook: "Sentimos a sua falta hoje. Quer encontrar outro horário? Posso enviar algumas opções.",
    },
    it: {
        ask_first: "Volentieri. Qual è il miglior indirizzo e-mail per l'invito del calendario?",
        ask_invalid: "Non sembra ancora un indirizzo e-mail completo. Puoi inviarlo di nuovo?",
        ask_again: "Nessun problema. Qual è il miglior indirizzo e-mail per l'invito del calendario?",
        ask_nudge: "Perfetto. Qual è il miglior indirizzo e-mail per l'invito del calendario?",
        confirm: "Invierò l'invito a {{invite_email}}. È corretto?",
        confirm_hint: "Per sicurezza: intendevi {{invite_email}}? Invierò l'invito lì appena confermi.",
        or: "oppure",
        offer_first: "Grazie, userò {{invite_email}}. Ecco alcuni orari, tutti in {{zone}}: {{slots}}. Quale ti va bene?",
        offer_none_work: "Nessun problema, ecco altri orari in {{zone}}: {{slots}}. Ne va bene uno?",
        offer_adjust: "Ecco gli orari più vicini in {{zone}}: {{slots}}. Quale ti va bene?",
        offer_nothing: "Non ho trovato nulla di libero in quel momento. I prossimi in {{zone}} sono {{slots}}. Ne va bene uno?",
        offer_taken: "Mi dispiace, quell'orario è appena stato preso. Ecco nuove opzioni in {{zone}}: {{slots}}. Quale ti va bene?",
        offer_reschedule: "Certo, spostiamolo. Ecco nuovi orari in {{zone}}: {{slots}}. Quale ti va bene?",
        zone_assumed: "Se sei in un altro fuso orario, dimmelo e lo adatto.",
        slot_invite: "Perfetto, allora {{when}}. L'invito del calendario sta arrivando a {{invite_email}}.",
        slot_local: "Perfetto, allora {{when}}. Il team ti invierà i dettagli.",
        slot_reschedule_invite: "Fatto, ora siamo fissati per {{when}}. Riceverai un invito aggiornato a {{invite_email}}.",
        slot_reschedule_local: "Fatto, ora siamo fissati per {{when}}. Il team ti invierà i dettagli.",
        clarify_slot: "Per essere sicuro, intendi {{slots}}?",
        date_next: "Per sicurezza, intendi {{dates}}?",
        date_today: "Intendi oggi oppure {{date:2}}?",
        date_order: "Per sicurezza, intendi {{dates}}?",
        date_hour: "Intendi {{times}}?",
        date_past: "Quella data è già passata. Quale giorno ti va bene?",
        date_zone: "In quale città o fuso orario sei? Così ti mostro gli orari giusti.",
        date_this_passed: "Quel giorno è già passato questa settimana. Intendi {{date:1}}?",
        date_weekend: "Intendi {{date:1}}?",
        cancel: "Capito, ho annullato il nostro incontro del {{when}}. Se vuoi trovare un altro momento, fammi sapere.",
        link: "Volentieri. Puoi scegliere un orario qui: {{booking_link}}",
        degraded: "Volentieri. Ti confermo un orario a breve.",
        reminder_day: "Un breve promemoria: ci vediamo {{when}}. Non vedo l'ora.",
        reminder_hour: "A tra poco, tra circa un'ora, {{when}}.",
        reminder_hour_link: "A tra poco, tra circa un'ora, {{when}}. Ecco il link: {{meeting_link}}",
        rebook: "Oggi ci siamo persi. Vuoi trovare un altro momento? Posso inviarti alcune opzioni.",
    },
};

export const SCHEDULING_PLACEHOLDER_KINDS = ["slot", "invite_email", "when", "zone", "date", "time", "meeting_link", "booking_link"] as const;

const joinOr = (items: string[], language: string | null): string => {
    const or = WORDS[langOf(language)].or;
    if (items.length <= 1) return items.join("");
    return `${items.slice(0, -1).join(", ")} ${or} ${items[items.length - 1]}`;
};

/** The message a plan produced, with placeholders, and the tokens it uses (so the server knows what to fill). */
export function composeMessage(message: SchedMessage, o: { language: string | null; slotCount?: number; zoneAssumed?: boolean }): string {
    const w = WORDS[langOf(o.language)];
    const slotsText = (n: number) => joinOr(Array.from({ length: Math.max(1, n) }, (_, i) => `{{slot:${i + 1}}}`), o.language);
    const withZoneNote = (t: string) => (o.zoneAssumed ? `${t} ${w.zone_assumed}` : t);
    switch (message.kind) {
        case "ask_email":
            return message.variant === "invalid" ? w.ask_invalid : message.variant === "again" ? w.ask_again : message.variant === "nudge" ? w.ask_nudge : w.ask_first;
        case "confirm_email":
            return message.hint ? w.confirm_hint : w.confirm;
        case "offer_slots": {
            const key = ({ first: "offer_first", none_work: "offer_none_work", adjust: "offer_adjust", nothing: "offer_nothing", taken: "offer_taken", reschedule: "offer_reschedule" } as const)[message.variant];
            let t = w[key].replace("{{slots}}", slotsText(o.slotCount ?? 3));
            // the lead already confirmed the address earlier: only the first offer repeats it
            if (message.variant !== "first") t = t.replace(/\{\{invite_email\}\}/g, "{{invite_email}}");
            return withZoneNote(t);
        }
        case "confirm_slot":
            return message.reschedule ? (message.invite ? w.slot_reschedule_invite : w.slot_reschedule_local) : message.invite ? w.slot_invite : w.slot_local;
        case "clarify_slot":
            return w.clarify_slot.replace("{{slots}}", joinOr(message.indexes.map((i) => `{{slot:${i + 1}}}`), o.language));
        case "clarify_date": {
            switch (message.reason) {
                case "next_weekday_this_week": return w.date_next.replace("{{dates}}", joinOr(message.options.map((_, i) => `{{date:${i + 1}}}`), o.language));
                case "weekday_is_today": return w.date_today;
                case "numeric_date_order": return w.date_order.replace("{{dates}}", joinOr(message.options.map((_, i) => `{{date:${i + 1}}}`), o.language));
                case "hour_ambiguous": return w.date_hour.replace("{{times}}", joinOr(message.options.map((_, i) => `{{time:${i + 1}}}`), o.language));
                case "past_date": return w.date_past;
                case "zone_offset": return w.date_zone;
                case "this_weekday_passed": return w.date_this_passed;
                case "weekend_this_week": return w.date_weekend;
            }
            return w.date_past;
        }
        case "cancel_ack": return w.cancel;
        case "share_link": return w.link;
        case "calendar_degraded": return w.degraded;
        case "reminder": return message.offsetMin <= 90 ? (message.link ? w.reminder_hour_link : w.reminder_hour) : w.reminder_day;
        case "rebook": return w.rebook;
    }
}

export type PlaceholderValues = Record<string, string>;

const SCHED_PLACEHOLDER_RE = /\{\{\s*([a-z_]+)(?::([0-9]{1,2}))?\s*\}\}/g;

/** Fills `{{slot:1}}`, `{{invite_email}}` ... from server values keyed "kind" or "kind:id". A token with no value stays and is reported. */
export function fillSchedulingPlaceholders(text: string, values: PlaceholderValues): { text: string; unresolved: string[]; used: string[] } {
    const unresolved: string[] = [];
    const used: string[] = [];
    const out = String(text ?? "").replace(SCHED_PLACEHOLDER_RE, (token, kind: string, id: string | undefined) => {
        if (!(SCHEDULING_PLACEHOLDER_KINDS as readonly string[]).includes(kind)) return token;
        const key = id ? `${kind}:${id}` : kind;
        const v = values[key];
        if (v) {
            used.push(key);
            return v;
        }
        unresolved.push(token);
        return token;
    });
    return { text: out, unresolved, used };
}

/** The values for the placeholders of one message: labels in the lead's zone and language. */
export function valuesFor(o: {
    language: string | null; tz: string; slots?: OfferedSlot[]; email?: string | null; whenIso?: string | null; options?: DateOption[]; meetingLink?: string | null; bookingLink?: string | null;
}): PlaceholderValues {
    const v: PlaceholderValues = {};
    (o.slots ?? []).forEach((s, i) => (v[`slot:${i + 1}`] = slotLabel(Date.parse(s.starts_at), o.tz, o.language)));
    if (o.email) v.invite_email = o.email;
    if (o.whenIso) v.when = `${slotLabel(Date.parse(o.whenIso), o.tz, o.language)} (${zoneNote(o.tz, o.language)})`;
    v.zone = zoneNote(o.tz, o.language);
    (o.options ?? []).forEach((opt, i) => {
        if (opt.kind === "date") v[`date:${i + 1}`] = dateLabel(opt.value, o.language);
        else v[`time:${i + 1}`] = opt.value.length === 4 ? `0${opt.value}` : opt.value;
    });
    if (o.meetingLink) v.meeting_link = o.meetingLink;
    if (o.bookingLink) v.booking_link = o.bookingLink;
    return v;
}

// small utilities the services share --------------------------------------------------------------------------------------------

export function localDayOf(iso: string, tz: string): string {
    return localDateOf(Date.parse(iso), tz);
}
export function localMinuteOf(iso: string, tz: string): number {
    const p = localParts(Date.parse(iso), tz);
    return p.hour * 60 + p.minute;
}
export { addDaysToDate };
