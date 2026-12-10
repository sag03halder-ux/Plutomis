/**
 * The conversation state machine of the AI bot (phase B1b): the 12 states of research/ai-sales-bot-design.md section 2.2 and the transition
 * table, as pure functions. Nothing here touches the database, so every row of the table is testable.
 *
 * The server decides, the model proposes: a transition happens only through a named event, and an event that has no row for the current state
 * changes nothing (`nextState` returns null). Silent states (handed_off, human_active, closed_lost, closed_won, do_not_contact, paused) never
 * let the bot speak; only a person (release), a stop request or a human message moves out of or between them, and a lead who writes again in a
 * closed_lost conversation hands it to a person (closed_lost -> handed_off).
 */

export const BOT_STATES = [
    "new_reply", "answering", "qualifying", "objection", "scheduling", "booked",
    "handed_off", "human_active", "closed_lost", "closed_won", "do_not_contact", "paused",
] as const;
export type BotState = (typeof BOT_STATES)[number];

/** States in which the bot may draft or speak. */
export const ACTIVE_STATES: readonly BotState[] = ["new_reply", "answering", "qualifying", "objection", "scheduling", "booked"];
/** States in which the bot stays silent on the thread. */
export const SILENT_STATES: readonly BotState[] = ["handed_off", "human_active", "closed_lost", "closed_won", "do_not_contact", "paused"];

export const BOT_STATE_EVENTS = [
    "lead_reply",          // the first inbound after outreach: nothing classified yet
    "lead_question",
    "lead_interest",
    "lead_wants_meeting",
    "lead_objection",
    "objection_unresolved",
    "qualified_book",
    "qualified_handoff",
    "slots_exhausted",
    "booking_confirmed",
    "lead_declines",
    "stop_request",
    "human_message",
    "handoff",
    "release",
    "pause",
    "resume",
    "mark_won",            // a person only
    "resume_after_freeze", // the 7 day freeze ended and the lead wrote again
] as const;
export type BotStateEvent = (typeof BOT_STATE_EVENTS)[number];

export const isBotState = (v: unknown): v is BotState => typeof v === "string" && (BOT_STATES as readonly string[]).includes(v);
export const isActiveState = (s: BotState | null | undefined): boolean => !s || ACTIVE_STATES.includes(s);
export const isSilentState = (s: BotState | null | undefined): boolean => !!s && SILENT_STATES.includes(s);

const ACTIVE_SET = new Set<BotState>(ACTIVE_STATES);

/**
 * The next state for `event`, or null when the event does not apply in `from` (the state stays). `prior` is the state to return to on
 * release or resume. `from` null means there is no conversation yet.
 */
export function nextState(from: BotState | null, event: BotStateEvent, prior?: BotState | null): BotState | null {
    const active = from === null || ACTIVE_SET.has(from);
    switch (event) {
        case "lead_reply":
            return from === null ? "new_reply" : null;
        case "lead_question":
            return active ? "answering" : null;
        case "lead_interest":
            return from === null || from === "new_reply" || from === "answering" ? "qualifying" : null;
        case "lead_wants_meeting":
            return from === null || from === "new_reply" || from === "answering" || from === "qualifying" || from === "objection" || from === "booked" ? "scheduling" : null;
        case "lead_objection":
            return active ? "objection" : null;
        case "objection_unresolved":
            return from === "objection" ? "handed_off" : null;
        case "qualified_book":
            return from === "qualifying" ? "scheduling" : null;
        case "qualified_handoff":
            return from === "qualifying" ? "handed_off" : null;
        case "slots_exhausted":
            return from === "scheduling" ? "handed_off" : null;
        case "booking_confirmed":
            return from === "scheduling" ? "booked" : null;
        case "lead_declines":
            return active ? "closed_lost" : null;
        case "stop_request":
            return from === "do_not_contact" ? null : "do_not_contact";
        case "human_message":
            return from === "do_not_contact" || from === "closed_won" || from === "human_active" ? null : "human_active";
        case "handoff":
            // a lost conversation where the lead writes again goes to a person too (turn-gate.ts: never a silent skip)
            return active || from === "closed_lost" ? "handed_off" : null;
        case "release":
            return from === "human_active" || from === "handed_off" ? (prior && ACTIVE_SET.has(prior) ? prior : "answering") : null;
        case "pause":
            return from === "do_not_contact" || from === "paused" ? null : "paused";
        case "resume":
            return from === "paused" ? (prior && ACTIVE_SET.has(prior) ? prior : "answering") : null;
        case "mark_won":
            return from === "closed_won" || from === "do_not_contact" ? null : "closed_won";
        case "resume_after_freeze":
            return from === "human_active" ? "answering" : null;
    }
    return null;
}

/** The state to remember as "prior" when entering `to` from `from`: only active states are worth returning to. */
export function priorFor(from: BotState | null, to: BotState, previousPrior: BotState | null): BotState | null {
    if (!isSilentState(to)) return null;
    if (from && ACTIVE_SET.has(from)) return from;
    return previousPrior && ACTIVE_SET.has(previousPrior) ? previousPrior : null;
}

/** The event a classified intent causes. Intents with no effect on the state (acknowledgements, small talk) return null. */
export function eventForIntent(intent: string): BotStateEvent | null {
    switch (intent) {
        case "question":
        case "price":
        case "is_ai":
            return "lead_question";
        case "interest":
            return "lead_interest";
        case "meeting":
            return "lead_wants_meeting";
        case "objection":
            return "lead_objection";
        case "not_interested":
            return "lead_declines";
        case "stop":
        case "abuse":
        case "complaint":
            return "stop_request";
        default:
            return null;
    }
}
