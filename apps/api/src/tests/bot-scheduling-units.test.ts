/** The scheduling state machine, planner and templates (pure): transitions, the email-first rule, placeholders, languages. */
import { describe, expect, it } from "vitest";
import {
    composeMessage, emailStatusOf, fillSchedulingPlaceholders, freshSchedState, planSchedulingTurn, saysCancel, saysReschedule, slotLabel, valuesFor, zoneNote,
    type OfferedSlot, type PlanInput, type SchedMessage, type SchedPlan, type SchedState,
} from "../lib/bot-scheduling.js";
import { DATE_LANGUAGES } from "../lib/bot-dates.js";

const NOW = Date.parse("2026-11-04T09:00:00Z"); // Wednesday 10:00 Berlin
const HOST = "Europe/Berlin";

const slot = (iso: string): OfferedSlot => ({ starts_at: iso, ends_at: new Date(Date.parse(iso) + 30 * 60_000).toISOString(), slot_token: `tok-${iso}`, label: iso });
const SLOTS = [slot("2026-11-10T08:30:00Z"), slot("2026-11-11T13:00:00Z"), slot("2026-11-12T09:00:00Z")];

/** applies a plan the way the live path does: facts now, milestones when "approved" */
function apply(state: SchedState, p: SchedPlan, opts: { approve?: boolean; slots?: OfferedSlot[] } = {}): SchedState {
    let next: SchedState = { ...state, ...p.facts } as SchedState;
    if (p.step.kind === "message" && p.step.tool === "propose_slots") next = { ...next, offered: opts.slots ?? SLOTS };
    if (opts.approve !== false && p.step.kind === "message") next = { ...next, ...p.onSend } as SchedState;
    return next;
}
const input = (state: SchedState, text: string, over: Partial<PlanInput> = {}): PlanInput => ({
    state, text, now: NOW, language: "en", leadZone: null, hostZone: HOST, capability: "slots", activeBooking: null, meetingIntent: false, hasLink: false, ...over,
});
const turn = (state: SchedState, text: string, over: Partial<PlanInput> = {}, opts: { approve?: boolean } = {}) => {
    const p = planSchedulingTurn(input(state, text, over));
    return { p, s: apply(state, p, opts), kind: p.step.kind === "message" ? p.step.message.kind : p.step.kind };
};
const msgOf = (p: SchedPlan) => (p.step.kind === "message" ? p.step.message : null);

describe("the email-first flow", () => {
    it("none -> awaiting_email: a meeting request asks for the address, never for a time", () => {
        const { p, s } = turn(freshSchedState(), "Sounds good, let's do a call", { meetingIntent: true });
        expect(msgOf(p)).toEqual({ kind: "ask_email", variant: "first" });
        expect(s.phase).toBe("awaiting_email");
        expect(s.email_asked).toBe(true);
        expect(p.step.kind === "message" && p.step.tool).toBe(null);
    });
    it("\"Yupp\" confirms the address and moves on to times (it repeated the question twice in production, 2026-11-20)", () => {
        let s = freshSchedState();
        s = turn(s, "Arrange a meet for tomorrow 10PM", { meetingIntent: true }).s;
        let t = turn(s, "subhajit@example.com");
        expect(msgOf(t.p)).toMatchObject({ kind: "confirm_email" });
        t = turn(t.s, "Yupp");
        expect(t.s.email).toBe("subhajit@example.com");
        expect(msgOf(t.p)).toMatchObject({ kind: "offer_slots" });
        expect(t.p.step.kind === "message" && t.p.step.tool).toBe("propose_slots");
    });
    it("a message that is not about meeting passes through when nothing is running", () => {
        expect(turn(freshSchedState(), "What does it cost?").p.step.kind).toBe("pass");
    });
    it("the full happy path: ask, address, confirm question, yes, offer, pick, book", () => {
        let s = freshSchedState();
        s = turn(s, "yes let's meet", { meetingIntent: true }).s;
        let t = turn(s, "anna@gmail.com");
        expect(msgOf(t.p)).toEqual({ kind: "confirm_email", email: "anna@gmail.com", hint: false });
        expect(t.s.email).toBeNull();
        expect(emailStatusOf(t.s)).toBe("needs_confirmation");
        expect(t.s.confirm_sent).toBe(true);
        t = turn(t.s, "yes");
        expect(t.s.email).toBe("anna@gmail.com");
        expect(emailStatusOf(t.s)).toBe("confirmed");
        const m = msgOf(t.p) as Extract<SchedMessage, { kind: "offer_slots" }>;
        expect(m).toEqual({ kind: "offer_slots", variant: "first" });
        expect(t.p.step.kind === "message" && t.p.step.tool).toBe("propose_slots");
        expect(t.s.phase).toBe("slot_offered");
        expect(t.s.offered_shown).toBe(true);
        t = turn(t.s, "Tuesday works");
        expect(t.s.phase).toBe("slot_chosen");
        expect(t.s.chosen?.starts_at).toBe(SLOTS[0]!.starts_at);
        expect(msgOf(t.p)).toMatchObject({ kind: "confirm_slot", invite: true, invitesSent: true, reschedule: false });
    });
    it("no slot is ever offered before the address is confirmed", () => {
        let s = turn(freshSchedState(), "let's meet", { meetingIntent: true }).s;
        for (const text of ["Tuesday at 3 works", "ok", "sounds good", "anna@gmail.com", "when are you free?"]) {
            const t = turn(s, text);
            const m = msgOf(t.p);
            expect(m?.kind === "offer_slots" || m?.kind === "confirm_slot", `${text}`).toBe(false);
            expect(t.s.email, text).toBeNull();
            if (text === "anna@gmail.com") s = t.s;
        }
    });
    it("a time named before the address is remembered for the offer", () => {
        let s = turn(freshSchedState(), "let's meet", { meetingIntent: true }).s;
        let t = turn(s, "Thursday afternoon works for me");
        expect(msgOf(t.p)).toMatchObject({ kind: "ask_email", variant: "nudge" });
        expect(t.s.constraint?.startDate).toBe("2026-11-05");
        t = turn(t.s, "anna@gmail.com");
        t = turn(t.s, "yes");
        expect(t.p.step.kind === "message" && t.p.step.constraint?.startDate).toBe("2026-11-05");
    });
    it("entry with the address and a time in the first message", () => {
        const { p, s } = turn(freshSchedState(), "Yes, Tuesday at 3 works. anna@gmail.com", { meetingIntent: true });
        expect(msgOf(p)).toMatchObject({ kind: "confirm_email", email: "anna@gmail.com" });
        expect(s.constraint).not.toBeNull();
    });
    it("a typo gets a suggestion, yes confirms the SUGGESTED address", () => {
        let s = turn(freshSchedState(), "meet", { meetingIntent: true }).s;
        let t = turn(s, "anna@gmial.com");
        expect(msgOf(t.p)).toEqual({ kind: "confirm_email", email: "anna@gmail.com", hint: true });
        expect(t.s.email_typed).toBe("anna@gmial.com");
        t = turn(t.s, "yes");
        expect(t.s.email).toBe("anna@gmail.com");
    });
    it("insisting on the typed address is accepted as typed and asked about once", () => {
        let s = turn(freshSchedState(), "meet", { meetingIntent: true }).s;
        s = turn(s, "anna@gmial.com").s;
        const t = turn(s, "no, it is anna@gmial.com");
        expect(msgOf(t.p)).toEqual({ kind: "confirm_email", email: "anna@gmial.com", hint: false });
        expect(t.s.hint_declined).toBe(true);
        expect(turn(t.s, "yes").s.email).toBe("anna@gmial.com");
    });
    it("a correction replaces the candidate and asks again", () => {
        let s = turn(freshSchedState(), "meet", { meetingIntent: true }).s;
        s = turn(s, "anna@gmail.com").s;
        const t = turn(s, "no, anna.berg@acme.io");
        expect(msgOf(t.p)).toEqual({ kind: "confirm_email", email: "anna.berg@acme.io", hint: false });
        expect(t.s.email).toBeNull();
        expect(t.s.confirm_rounds).toBe(2);
    });
    it("a plain no clears the candidate and asks for the address again", () => {
        let s = turn(freshSchedState(), "meet", { meetingIntent: true }).s;
        s = turn(s, "anna@gmail.com").s;
        const t = turn(s, "no");
        expect(msgOf(t.p)).toEqual({ kind: "ask_email", variant: "again" });
        expect(t.s.email_candidate).toBeNull();
    });
    it("a yes to a confirm question the lead never saw asks it again instead of confirming", () => {
        let s = turn(freshSchedState(), "meet", { meetingIntent: true }).s;
        s = turn(s, "anna@gmail.com", {}, { approve: false }).s; // the confirm draft was not sent
        expect(s.confirm_sent).toBe(false);
        const t = turn(s, "yes");
        expect(t.s.email).toBeNull();
        expect(msgOf(t.p)).toMatchObject({ kind: "confirm_email" });
    });
    it("an invalid address is asked for again, three failures go to a person", () => {
        let s = turn(freshSchedState(), "meet", { meetingIntent: true }).s;
        let t = turn(s, "anna@gmail");
        expect(msgOf(t.p)).toEqual({ kind: "ask_email", variant: "invalid" });
        t = turn(t.s, "anna@@x");
        t = turn(t.s, "annaatgmail");
        expect(t.p.step).toMatchObject({ kind: "handoff", reason: "scheduling_email_unclear" });
    });
    it("two addresses or an extra recipient go to a person, at high priority", () => {
        const s = turn(freshSchedState(), "meet", { meetingIntent: true }).s;
        expect(turn(s, "anna@gmail.com and bob@acme.io").p.step).toMatchObject({ kind: "handoff", reason: "scheduling_other_recipients", priority: "high" });
        expect(turn(s, "please cc my assistant sara@acme.io").p.step).toMatchObject({ kind: "handoff", reason: "scheduling_other_recipients" });
        expect(turn(freshSchedState(), "yes, cc bob@acme.io please", { meetingIntent: true }).p.step).toMatchObject({ kind: "handoff", reason: "scheduling_other_recipients" });
    });
    it("a lead who will not give an address gets the link when there is one, otherwise a person", () => {
        const s = turn(freshSchedState(), "meet", { meetingIntent: true }).s;
        expect(msgOf(turn(s, "I'd rather not share my email", { hasLink: true }).p)).toEqual({ kind: "share_link" });
        expect(turn(s, "I'd rather not share my email").p.step).toMatchObject({ kind: "handoff", reason: "scheduling_email_declined" });
        expect(turn(freshSchedState(), "yes but just send me a link", { meetingIntent: true, hasLink: true }).p.step).toMatchObject({ kind: "message", message: { kind: "share_link" } });
    });
    it("a question while waiting for the address passes to the normal flow and keeps the state", () => {
        const s = turn(freshSchedState(), "meet", { meetingIntent: true }).s;
        const t = turn(s, "what does the call cover?");
        expect(t.p.step.kind).toBe("pass");
        expect(t.s.phase).toBe("awaiting_email");
    });
    it("a yes with a question confirms the address and passes the rest to the normal flow", () => {
        let s = turn(freshSchedState(), "meet", { meetingIntent: true }).s;
        s = turn(s, "anna@gmail.com").s;
        const t = turn(s, "yes, and how long is the call?");
        expect(t.p.step.kind).toBe("pass");
        expect(t.s.email).toBe("anna@gmail.com");
        expect(t.s.phase).toBe("email_confirmed");
        // the next turn offers times
        expect(msgOf(turn(t.s, "ok").p)).toMatchObject({ kind: "offer_slots", variant: "first" });
    });
    it("the address is asked for at most three times", () => {
        let s = turn(freshSchedState(), "meet", { meetingIntent: true }).s;
        let last: ReturnType<typeof turn> | null = null;
        for (let i = 0; i < 4; i++) {
            last = turn(s, "ok");
            s = last.s;
        }
        expect(last!.p.step).toMatchObject({ kind: "handoff", reason: "scheduling_email_unclear" });
    });
});

describe("choosing a time", () => {
    const offered = (): SchedState => ({ ...freshSchedState(), phase: "slot_offered", email: "anna@gmail.com", offered: SLOTS, offered_shown: true, offer_round: 1, timezone: HOST, timezone_source: "host" });

    it.each([["the first one", 0], ["Wednesday", 1], ["Thursday at 10", 2], ["9:30", 0], ["der zweite", 1]])("%s picks slot %i", (text, i) => {
        const t = turn(offered(), text as string);
        expect(t.s.phase).toBe("slot_chosen");
        expect(t.s.chosen?.starts_at).toBe(SLOTS[i as number]!.starts_at);
    });
    it("none of those work offers fresh times and excludes the ones already shown", () => {
        const t = turn(offered(), "none of those work");
        expect(msgOf(t.p)).toEqual({ kind: "offer_slots", variant: "none_work" });
        expect(t.p.step.kind === "message" && t.p.step.excludeStarts).toEqual(SLOTS.map((x) => x.starts_at));
        expect(t.s.offer_round).toBe(2);
    });
    it("a new time asked for becomes the constraint of the next offer", () => {
        const t = turn(offered(), "how about Friday morning?");
        expect(msgOf(t.p)).toEqual({ kind: "offer_slots", variant: "adjust" });
        expect(t.p.step.kind === "message" && t.p.step.constraint?.startDate).toBe("2026-11-06");
    });
    it("an ambiguous date is asked about, not guessed", () => {
        const t = turn(offered(), "next Friday?");
        expect(msgOf(t.p)).toMatchObject({ kind: "clarify_date", reason: "next_weekday_this_week" });
        expect(t.s.phase).toBe("slot_offered");
    });
    it("a weekday two slots share is a clarifying question", () => {
        const s = { ...offered(), offered: [SLOTS[0]!, slot("2026-11-10T13:00:00Z"), SLOTS[2]!] };
        expect(msgOf(turn(s, "Tuesday").p)).toEqual({ kind: "clarify_slot", indexes: [0, 1] });
    });
    it("a bare yes to 'which one works?' asks which one instead of leaving the offer to the normal flow", () => {
        for (const text of ["yes", "ok", "sounds good", "ja gerne"]) {
            const t = turn(offered(), text);
            expect(msgOf(t.p), text).toEqual({ kind: "clarify_slot", indexes: [0, 1, 2] });
            expect(t.s.phase).toBe("slot_offered");
        }
    });
    it("a question about something else passes", () => {
        expect(turn(offered(), "who will I be speaking with?").p.step.kind).toBe("pass");
    });
    it("a different address while choosing goes back to confirmation and drops the old one", () => {
        const t = turn(offered(), "please use anna.berg@acme.io instead");
        expect(msgOf(t.p)).toMatchObject({ kind: "confirm_email", email: "anna.berg@acme.io" });
        expect(t.s.email).toBeNull();
        expect(t.s.phase).toBe("awaiting_email");
    });
    it("a slot pick without a confirmed address would book locally and say so (no invite promise)", () => {
        const t = turn({ ...offered(), email: null }, "the first one");
        expect(msgOf(t.p)).toMatchObject({ kind: "confirm_slot", invite: false, invitesSent: false });
    });
    it("offers that were never shown are offered again", () => {
        const t = turn({ ...offered(), offered_shown: false }, "the first one");
        expect(msgOf(t.p)).toMatchObject({ kind: "offer_slots", variant: "first" });
    });
    it("after the offer cap a person takes over", () => {
        const t = turn({ ...offered(), offer_round: 4 }, "none of those");
        expect(t.p.step).toMatchObject({ kind: "handoff", reason: "scheduling_slots_exhausted" });
    });
    it("slot_chosen: a changed mind picks another slot, a bare yes re-confirms the chosen one", () => {
        const chosen = { ...offered(), phase: "slot_chosen" as const, chosen: SLOTS[0]! };
        expect(turn(chosen, "actually Thursday").s.chosen?.starts_at).toBe(SLOTS[2]!.starts_at);
        expect(msgOf(turn(chosen, "yes please").p)).toMatchObject({ kind: "confirm_slot" });
    });
});

describe("capability", () => {
    it("a degraded calendar says a time will be confirmed shortly (and the pipeline hands off)", () => {
        const t = turn(freshSchedState(), "let's meet", { meetingIntent: true, capability: "degraded" });
        expect(msgOf(t.p)).toEqual({ kind: "calendar_degraded" });
    });
    it("a link-only setup with a link leaves the writer to share it, without one it is the scheduling_no_link handoff", () => {
        expect(turn(freshSchedState(), "let's meet", { meetingIntent: true, capability: "link_only", hasLink: true }).p.step.kind).toBe("pass");
        expect(turn(freshSchedState(), "let's meet", { meetingIntent: true, capability: "link_only" }).p.step).toMatchObject({ kind: "handoff", reason: "scheduling_no_link" });
    });
    it("the calendar going away mid flow re-routes instead of offering stale times", () => {
        const s = { ...freshSchedState(), phase: "slot_offered" as const, email: "a@b.co", offered: SLOTS, offered_shown: true };
        expect(msgOf(turn(s, "the first", { capability: "degraded" }).p)).toEqual({ kind: "calendar_degraded" });
    });
});

describe("reschedule and cancel", () => {
    const booking = { id: "b1", starts_at: "2026-11-10T14:00:00Z" };
    const booked = (): SchedState => ({ ...freshSchedState(), phase: "booked", booking_id: "b1", email: "anna@gmail.com", timezone: HOST, timezone_source: "host" });

    it.each([
        ["can we move the meeting to Thursday?", true], ["I need to reschedule", true], ["something came up, can't make it", true], ["können wir den Termin verschieben?", true], ["je dois décaler le rendez-vous", true],
        ["¿podemos cambiar la cita?", true], ["kunnen we het verzetten?", true], ["preciso remarcar", true], ["possiamo spostare l'appuntamento?", true], ["looking forward to it", false], ["thanks!", false],
    ])("saysReschedule(%s) = %s", (t, e) => expect(saysReschedule(t as string)).toBe(e));
    it.each([["please cancel the meeting", true], ["we need to cancel", true], ["Ich muss absagen", true], ["je dois annuler", true], ["tengo que cancelar", true], ["ik moet annuleren", true], ["devo annullare", true], ["don't cancel it", false], ["see you then", false]])(
        "saysCancel(%s) = %s", (t, e) => expect(saysCancel(t as string)).toBe(e));

    it("a reschedule request offers new times (the old one excluded) and a pick becomes a reschedule", () => {
        let t = turn(booked(), "can we move it to Thursday afternoon?", { activeBooking: booking });
        expect(msgOf(t.p)).toEqual({ kind: "offer_slots", variant: "reschedule" });
        expect(t.p.step.kind === "message" && t.p.step.excludeStarts).toEqual([booking.starts_at]);
        expect(t.s.intent).toBe("reschedule");
        expect(t.s.phase).toBe("slot_offered");
        t = turn(t.s, "the first one", { activeBooking: booking });
        expect(msgOf(t.p)).toMatchObject({ kind: "confirm_slot", reschedule: true });
    });
    it("a cancellation is acknowledged with the booking's time", () => {
        const t = turn(booked(), "sorry, we need to cancel", { activeBooking: booking });
        expect(msgOf(t.p)).toEqual({ kind: "cancel_ack", whenIso: booking.starts_at });
    });
    it("a booking made by a person is found through activeBooking even with no phase", () => {
        const t = turn(freshSchedState(), "I need to reschedule", { activeBooking: booking });
        expect(msgOf(t.p)).toMatchObject({ kind: "offer_slots", variant: "reschedule" });
    });
    it("other messages while booked pass", () => {
        expect(turn(booked(), "what should I prepare?", { activeBooking: booking }).p.step.kind).toBe("pass");
    });
    it("a reschedule in a link-only or degraded setup does not offer times", () => {
        expect(msgOf(turn(booked(), "reschedule please", { activeBooking: booking, capability: "degraded" }).p)).toEqual({ kind: "calendar_degraded" });
    });
});

describe("the lead's time zone", () => {
    it("uses the profile zone, a stated zone beats it, and the host zone is the last resort and is flagged", () => {
        const base = turn(freshSchedState(), "let's meet", { meetingIntent: true, leadZone: { tz: "America/New_York", source: "profile" } });
        expect(base.s.timezone).toBe("America/New_York");
        expect(base.s.timezone_source).toBe("profile");
        const stated = turn(freshSchedState(), "let's meet, I am on CET", { meetingIntent: true, leadZone: { tz: "America/New_York", source: "profile" } });
        expect(stated.s.timezone).toBe("Europe/Berlin");
        expect(stated.s.timezone_source).toBe("stated");
        const host = turn(freshSchedState(), "let's meet", { meetingIntent: true });
        expect(host.s.timezone).toBe(HOST);
        expect(host.s.timezone_source).toBe("host");
    });
});

describe("the words", () => {
    const SLOT3 = SLOTS;
    const msgs: SchedMessage[] = [
        { kind: "ask_email", variant: "first" }, { kind: "ask_email", variant: "invalid" }, { kind: "ask_email", variant: "again" }, { kind: "ask_email", variant: "nudge" },
        { kind: "confirm_email", email: "a@b.co", hint: false }, { kind: "confirm_email", email: "a@b.co", hint: true },
        { kind: "offer_slots", variant: "first" }, { kind: "offer_slots", variant: "none_work" }, { kind: "offer_slots", variant: "adjust" }, { kind: "offer_slots", variant: "nothing" }, { kind: "offer_slots", variant: "taken" }, { kind: "offer_slots", variant: "reschedule" },
        { kind: "confirm_slot", slot: SLOT3[0]!, invite: true, invitesSent: true, reschedule: false }, { kind: "confirm_slot", slot: SLOT3[0]!, invite: false, invitesSent: false, reschedule: false },
        { kind: "confirm_slot", slot: SLOT3[0]!, invite: true, invitesSent: true, reschedule: true }, { kind: "confirm_slot", slot: SLOT3[0]!, invite: false, invitesSent: false, reschedule: true },
        { kind: "clarify_slot", indexes: [0, 1] },
        { kind: "clarify_date", reason: "next_weekday_this_week", options: [{ kind: "date", value: "2026-11-05" }, { kind: "date", value: "2026-11-12" }] },
        { kind: "clarify_date", reason: "weekday_is_today", options: [{ kind: "date", value: "2026-11-04" }, { kind: "date", value: "2026-11-11" }] },
        { kind: "clarify_date", reason: "numeric_date_order", options: [{ kind: "date", value: "2026-11-05" }, { kind: "date", value: "2027-05-11" }] },
        { kind: "clarify_date", reason: "hour_ambiguous", options: [{ kind: "time", value: "7:00" }, { kind: "time", value: "19:00" }] },
        { kind: "clarify_date", reason: "past_date", options: [] }, { kind: "clarify_date", reason: "zone_offset", options: [] }, { kind: "clarify_date", reason: "this_weekday_passed", options: [{ kind: "date", value: "2026-11-09" }] },
        { kind: "clarify_date", reason: "weekend_this_week", options: [{ kind: "date", value: "2026-11-09" }] },
        { kind: "cancel_ack", whenIso: SLOT3[0]!.starts_at }, { kind: "share_link" }, { kind: "calendar_degraded" },
        { kind: "reminder", whenIso: SLOT3[0]!.starts_at, offsetMin: 1440, link: false }, { kind: "reminder", whenIso: SLOT3[0]!.starts_at, offsetMin: 60, link: false }, { kind: "reminder", whenIso: SLOT3[0]!.starts_at, offsetMin: 60, link: true },
        { kind: "rebook" },
    ];
    const values = (language: string, m: SchedMessage) =>
        valuesFor({
            language, tz: HOST, slots: SLOT3, email: "anna@gmail.com", whenIso: SLOT3[0]!.starts_at, meetingLink: "https://meet.example/abc", bookingLink: "https://cal.example/anna",
            options: m.kind === "clarify_date" ? m.options : [],
        });

    for (const lang of DATE_LANGUAGES) {
        it(`[${lang}] no template has a digit, at most one question, and every placeholder is filled`, () => {
            for (const m of msgs) {
                const raw = composeMessage(m, { language: lang, slotCount: 3, zoneAssumed: true });
                const withoutPlaceholders = raw.replace(/\{\{[^}]*\}\}/g, " ");
                expect(withoutPlaceholders, `${lang} ${m.kind}`).not.toMatch(/\d/);
                expect((raw.match(/\?/g) ?? []).length, `${lang} ${m.kind} ${raw}`).toBeLessThanOrEqual(1);
                expect(raw, `${lang} ${m.kind}`).not.toMatch(/[—–]/);
                const filled = fillSchedulingPlaceholders(raw, values(lang, m));
                expect(filled.unresolved, `${lang} ${m.kind} ${raw}`).toEqual([]);
                expect(filled.text).not.toMatch(/\{\{|\}\}/);
            }
        });
    }
    it("two offered slots use two placeholders, three use three", () => {
        const two = composeMessage({ kind: "offer_slots", variant: "none_work" }, { language: "en", slotCount: 2 });
        expect(two).toContain("{{slot:1}} or {{slot:2}}");
        expect(two).not.toContain("{{slot:3}}");
        const three = composeMessage({ kind: "offer_slots", variant: "none_work" }, { language: "en", slotCount: 3 });
        expect(three).toContain("{{slot:1}}, {{slot:2}} or {{slot:3}}");
    });
    it("slot labels are in the lead's zone and language", () => {
        const ms = Date.parse("2026-11-10T08:30:00Z");
        expect(slotLabel(ms, "Europe/Berlin", "en")).toMatch(/Tue.*10 Nov.*09:30/);
        expect(slotLabel(ms, "America/New_York", "en")).toMatch(/Tue.*Nov 10.*3:30\s?am/i);
        expect(slotLabel(ms, "Europe/Berlin", "de")).toMatch(/Di.*10.*Nov.*09:30/);
        expect(slotLabel(ms, "Asia/Kolkata", "en")).toMatch(/14:00/);
        expect(zoneNote("America/Sao_Paulo", "pt")).toBe("horário de Sao Paulo");
    });
    it("a token with no value is reported, never half written", () => {
        const r = fillSchedulingPlaceholders("Times: {{slot:1}} or {{slot:2}}", { "slot:1": "Tue 10 Nov, 09:30" });
        expect(r.unresolved).toEqual(["{{slot:2}}"]);
    });
    it("slot labels follow DST: the same wall time before and after the change", () => {
        expect(slotLabel(Date.parse("2027-03-27T14:00:00Z"), "Europe/Berlin", "en")).toMatch(/15:00/);
        expect(slotLabel(Date.parse("2027-03-29T13:00:00Z"), "Europe/Berlin", "en")).toMatch(/15:00/);
    });
});
