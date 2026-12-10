/**
 * One scheduling turn (stage B3/K6): the pure planner of lib/bot-scheduling.ts decides what the turn needs, this file runs the tool it asks
 * for (propose_slots, through the injected port), writes the message from the fixed templates, fills every time, address and link from
 * server records, and audits the result. The model is not involved: it only picked the intent upstream (meeting) and the lead's words are
 * data for the resolvers. No database writes here: the live path stores the outcome, the sandbox only displays it.
 */
import { auditDraft, allowedUrlsFor, type AuditContext, type AuditResult } from "../../../lib/bot-audit.js";
import {
    composeMessage, emailStatusOf, fillSchedulingPlaceholders, planSchedulingTurn, slotLabel, valuesFor,
    type OfferedSlot, type SchedMessage, type SchedPlan, type SchedState,
} from "../../../lib/bot-scheduling.js";
import type { DateConstraint } from "../../../lib/bot-dates.js";
import type { SchedulingDraftPayload, SchedulingOutcome, SchedulingPort, ToolCallLog } from "./types.js";

export type SchedTurnInput = {
    port: SchedulingPort;
    text: string;
    now: number;
    /** the language the lead writes in (classifier or rules), may be null */
    language: string | null;
    meetingIntent: boolean;
    ackOnly?: boolean;
    /** a conflict at approval time: offer fresh times without reading the lead's words again */
    forced?: { variant: Extract<SchedMessage, { kind: "offer_slots" }>["variant"]; constraint: DateConstraint | null; excludeStarts: string[]; intent: "book" | "reschedule" };
    /** audit inputs of the surrounding pipeline */
    audit: { bannedTopics: string[]; disclosure: string | null; requireDisclosure: boolean; leadTexts: string[]; leadUsedEmoji: boolean };
};

export type SchedDraft = {
    text: string;
    raw: string;
    resolved: string;
    disclosureAdded: boolean;
    audit: AuditResult;
    auditContext: AuditContext;
};

export type SchedTurnResult =
    | { kind: "pass"; outcome: SchedulingOutcome }
    | { kind: "handoff"; reason: string; priority: "normal" | "high"; outcome: SchedulingOutcome; suggestedReply?: string | null }
    | { kind: "draft"; draft: SchedDraft; outcome: SchedulingOutcome };

const baseOutcome = (port: SchedulingPort, plan: SchedPlan, step: string): SchedulingOutcome => {
    const after = { ...port.state, ...plan.facts } as SchedState;
    return {
        step, reasons: plan.reasons, phase_before: port.state.phase, phase_after: (plan.facts.phase ?? port.state.phase) as string,
        email_status: emailStatusOf({ ...after, ...plan.onSend } as SchedState), timezone: (plan.facts.timezone ?? port.state.timezone) ?? null,
        facts: plan.facts, on_send: plan.onSend, payload: null,
    };
};

/** Builds the audit context for a scheduling message: the server's own facts are the quotable source for the numbers in it. */
export function schedulingAuditContext(a: { port: SchedulingPort; values: Record<string, string>; email: string | null; audit: SchedTurnInput["audit"]; link: string | null }): AuditContext {
    const facts = Object.values(a.values);
    return {
        mode: "bot",
        allowedUrls: allowedUrlsFor([], a.link),
        quotableTexts: facts,
        citedQuotable: 0,
        needsSource: false,
        priceIds: [],
        allowBookingLink: !!a.link,
        bannedTopics: a.audit.bannedTopics,
        disclosure: a.audit.disclosure,
        requireDisclosure: a.audit.requireDisclosure,
        // the address the lead wrote (or our typo suggestion of it) may be repeated back to them
        leadTexts: [...a.audit.leadTexts, ...(a.email ? [a.email] : [])],
        // the state machine bounds the rounds, a repeated question is part of the flow
        previousBotText: null,
        leadUsedEmoji: a.audit.leadUsedEmoji,
    };
}

/**
 * The free slot that starts exactly at the one time the lead asked for, or null. Only a single day and a single clock time count
 * ("tomorrow 10PM", "Friday at 3"), never a range ("Friday afternoon") or several days: those still get a choice of times.
 */
export function slotAtExactTime(c: DateConstraint | null, slots: OfferedSlot[]): OfferedSlot | null {
    if (!c || !c.exact || !c.startDate || c.startDate !== c.endDate || c.timeFrom == null) return null;
    const parts = (iso: string) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: c.tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
            .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
        return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
    };
    return slots.find((s) => { const p = parts(s.starts_at); return p.date === c.startDate && p.minutes === c.timeFrom; }) ?? null;
}

export async function runSchedulingTurn(a: SchedTurnInput): Promise<SchedTurnResult> {
    const { port } = a;
    const cap = port.capability;
    const capability = cap.mode === "slots" ? "slots" : cap.mode === "link_only" ? "link_only" : cap.mode === "degraded" ? "degraded" : null;
    const none: SchedPlan = { step: { kind: "pass" }, facts: {}, onSend: {}, reasons: ["no_capability"] };
    if (!capability) return { kind: "pass", outcome: baseOutcome(port, none, "pass") };

    const plan: SchedPlan = a.forced
        ? {
              step: { kind: "message", message: { kind: "offer_slots", variant: a.forced.variant }, tool: "propose_slots", constraint: a.forced.constraint, excludeStarts: a.forced.excludeStarts },
              facts: { intent: a.forced.intent, offered: [], offered_shown: false, chosen: null, phase: a.forced.intent === "reschedule" ? "booked" : "email_confirmed", offer_round: (port.state.offer_round ?? 0) + 1 },
              onSend: { phase: "slot_offered", offered_shown: true },
              reasons: ["conflict_reoffer"],
          }
        : planSchedulingTurn({
        state: port.state, text: a.text, now: a.now, language: a.language, leadZone: port.leadZone, hostZone: cap.hostZone, capability,
        activeBooking: port.activeBooking, meetingIntent: a.meetingIntent, hasLink: !!cap.link, ackOnly: a.ackOnly,
    });
    const step = plan.step;
    if (step.kind === "pass") return { kind: "pass", outcome: baseOutcome(port, plan, "pass") };
    if (step.kind === "handoff") return { kind: "handoff", reason: step.reason, priority: step.priority, outcome: baseOutcome(port, plan, `handoff:${step.reason}`) };

    const language = (plan.facts.language ?? port.state.language ?? a.language) ?? null;
    const tz = (plan.facts.timezone ?? port.state.timezone ?? cap.hostZone) as string;
    const zoneAssumed = (plan.facts.timezone_source ?? port.state.timezone_source) === "host";
    const toolCalls: ToolCallLog[] = [];
    let message: SchedMessage = step.message;
    let facts = { ...plan.facts };
    let onSend = { ...plan.onSend };
    let slots: OfferedSlot[] = [];

    if (step.tool === "propose_slots") {
        const res = await port.proposeSlots({
            tz, constraint: step.constraint ?? null, excludeStarts: step.excludeStarts ?? [], count: port.slotsToOffer, language, now: a.now,
            excludeBookingId: port.state.intent === "reschedule" || facts.intent === "reschedule" ? (port.state.booking_id ?? port.activeBooking?.id ?? null) : null,
        });
        toolCalls.push(res.log);
        if (res.result.mode === "link_only") {
            message = { kind: "share_link" };
            onSend = {};
            facts = { ...facts, offered: [], offered_shown: false };
        } else if (res.result.slots.length === 0) {
            return { kind: "handoff", reason: res.result.degraded ? "scheduling_calendar_unavailable" : "scheduling_no_slots", priority: "normal", outcome: { ...baseOutcome(port, plan, "handoff:scheduling_no_slots"), payload: null } };
        } else {
            slots = res.result.slots;
            facts = { ...facts, offered: slots };
            if (message.kind === "offer_slots" && res.result.widened && message.variant !== "reschedule") message = { kind: "offer_slots", variant: "nothing" };
            // The lead named one exact time on one day ("tomorrow 10PM"), we know their zone, and that very time is free: take it instead of
            // offering it back for them to pick again. Approving the draft books first and re-checks the slot (execute.ts), as for any pick.
            const asked = step.constraint ?? null;
            const exactSlot = message.kind === "offer_slots" && !res.result.widened && !zoneAssumed ? slotAtExactTime(asked, slots) : null;
            if (exactSlot) {
                const email = (facts.email ?? port.state.email ?? null) as string | null;
                const reschedule = (facts.intent ?? port.state.intent) === "reschedule";
                message = { kind: "confirm_slot", slot: exactSlot, invite: !!email, invitesSent: !!email, reschedule };
                facts = { ...facts, offered: [exactSlot], offered_shown: true, chosen: exactSlot, phase: "slot_chosen" };
                onSend = {};
                slots = [];
            }
        }
    }

    // ---- what each placeholder stands for, from stored records only
    const email = (facts.email ?? port.state.email ?? null) as string | null;
    const shownEmail = message.kind === "confirm_email" ? message.email : email;
    const valueSlots = message.kind === "clarify_slot" ? port.state.offered : message.kind === "confirm_slot" ? [message.slot] : slots;
    const whenIso = message.kind === "confirm_slot" ? message.slot.starts_at : message.kind === "cancel_ack" ? message.whenIso : message.kind === "reminder" ? message.whenIso : null;
    const link = message.kind === "share_link" ? cap.link : null;
    const values = valuesFor({
        language, tz, slots: valueSlots, email: shownEmail, whenIso, options: message.kind === "clarify_date" ? message.options : undefined, bookingLink: link,
    });
    const template = composeMessage(message, { language, slotCount: valueSlots.length || undefined, zoneAssumed });
    const filled = fillSchedulingPlaceholders(template, values);
    if (filled.unresolved.length > 0) {
        return { kind: "handoff", reason: "audit_failed", priority: "normal", outcome: baseOutcome(port, plan, "handoff:unresolved_placeholder") };
    }

    const auditContext = schedulingAuditContext({ port, values, email: shownEmail, audit: a.audit, link });
    const body = filled.text;
    const text = a.audit.requireDisclosure && a.audit.disclosure ? `${body}\n\n${a.audit.disclosure.trim()}` : body;
    // the text has no placeholders left, so it is also the raw text the approval audit re-reads
    const audit = auditDraft({ raw: body, final: text, body, unresolved: [] }, auditContext);

    const chosen = message.kind === "confirm_slot" ? message.slot : null;
    const action: SchedulingDraftPayload["action"] = message.kind === "confirm_slot" ? (message.reschedule ? "reschedule" : "book") : message.kind === "cancel_ack" ? "cancel" : "none";
    const after = { ...port.state, ...facts, ...onSend } as SchedState;
    const outcome = baseOutcome(port, { ...plan, facts, onSend }, message.kind);
    outcome.payload = {
        version: 1, kind: message.kind, variant: "variant" in message ? (message as any).variant : undefined, action, language, timezone: tz,
        email: { status: emailStatusOf(after), address: shownEmail, hint: message.kind === "confirm_email" ? message.hint : false },
        // labels are written for the zone the message uses (the lead may have stated another zone since the times were first offered)
        slots: (slots.length ? slots : message.kind === "clarify_slot" ? port.state.offered : []).map((x) => ({ ...x, label: slotLabel(Date.parse(x.starts_at), tz, language) })),
        chosen: chosen ? { ...chosen, label: slotLabel(Date.parse(chosen.starts_at), tz, language) } : null, booking_id: (facts.booking_id ?? port.state.booking_id ?? port.activeBooking?.id ?? null) as string | null,
        meeting_type_id: cap.meetingType?.id ?? null, invite: message.kind === "confirm_slot" ? message.invite : !!email,
        facts, on_send: onSend, tool_calls: toolCalls, raw: template, values, simulated: cap.simulated || undefined,
    };
    return { kind: "draft", draft: { text, raw: body, resolved: body, disclosureAdded: a.audit.requireDisclosure && !!a.audit.disclosure, audit, auditContext }, outcome };
}
