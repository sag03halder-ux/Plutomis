/**
 * An in-memory CalendarProvider for tests: busy intervals per calendar, events created through it (which also count as busy),
 * idempotent createEvent on eventId, and scriptable failures. Nothing here talks to a network.
 *
 *   fake.setBusy("primary", [{ start, end }])              external busy time
 *   fake.failNext("createEvent", "rate_limited")            the next call fails with that ProviderError
 *   fake.failNext("createEvent", "lost_response")           the call SUCCEEDS on the provider side but the caller sees a transient error
 *   fake.failNext("freeBusy", "auth_revoked", "ok")         a script: first call fails, second works
 *   fake.failAlways("createEvent", "transient")             until fake.failAlways("createEvent", null)
 *   fake.conflictOnDuplicate = true                         a repeated eventId answers `conflict` instead of the existing event
 */
import {
    ProviderError,
    type BusyInterval,
    type CalendarConnectionRef,
    type CalendarProvider,
    type CreateEventInput,
    type ProviderCalendar,
    type ProviderErrorCode,
    type ProviderEvent,
    type UpdateEventPatch,
} from "../../services/calendar/provider.js";

export type FakeMethod = "listCalendars" | "freeBusy" | "createEvent" | "updateEvent" | "cancelEvent" | "getEvent";
export type FakeBehavior = "ok" | "lost_response" | ProviderErrorCode;

type StoredEvent = ProviderEvent & { calendarId: string; summary: string; sendUpdates: "all" | "none"; attendeeEmail: string | null; sequence: number };

export class FakeCalendarProvider implements CalendarProvider {
    readonly name = "fake" as const;
    busy = new Map<string, BusyInterval[]>();
    events = new Map<string, StoredEvent>();
    calls: { method: FakeMethod; args: any }[] = [];
    conflictOnDuplicate = false;
    /** createEvent leaves meetUrl empty; getEvent returns it (Google creates the conference asynchronously) */
    asyncMeet = false;
    private queue = new Map<FakeMethod, FakeBehavior[]>();
    private always = new Map<FakeMethod, FakeBehavior>();

    setBusy(calendarId: string, intervals: BusyInterval[]) {
        this.busy.set(calendarId, intervals);
    }
    failNext(method: FakeMethod, ...behaviors: FakeBehavior[]) {
        this.queue.set(method, [...(this.queue.get(method) ?? []), ...behaviors]);
    }
    failAlways(method: FakeMethod, behavior: FakeBehavior | null) {
        if (behavior === null) this.always.delete(method);
        else this.always.set(method, behavior);
    }
    reset() {
        this.busy.clear();
        this.events.clear();
        this.calls = [];
        this.queue.clear();
        this.always.clear();
        this.conflictOnDuplicate = false;
        this.asyncMeet = false;
    }
    count(method: FakeMethod) {
        return this.calls.filter((c) => c.method === method).length;
    }
    activeEvents() {
        return [...this.events.values()].filter((e) => e.status !== "cancelled");
    }

    private next(method: FakeMethod, args: unknown): FakeBehavior {
        this.calls.push({ method, args });
        const q = this.queue.get(method);
        if (q && q.length > 0) return q.shift()!;
        return this.always.get(method) ?? "ok";
    }
    private throwFor(b: FakeBehavior, method: string): never {
        if (b === "lost_response") throw new ProviderError("transient", `${method}: response lost`);
        throw new ProviderError(b as ProviderErrorCode, `${method}: ${b}`);
    }
    private key(calendarId: string, eventId: string) {
        return `${calendarId}|${eventId}`;
    }

    async listCalendars(_conn: CalendarConnectionRef): Promise<ProviderCalendar[]> {
        const b = this.next("listCalendars", {});
        if (b !== "ok") this.throwFor(b, "listCalendars");
        return [{ id: "primary", summary: "Primary", primary: true, timeZone: "UTC", accessRole: "owner" }];
    }

    async freeBusy(_conn: CalendarConnectionRef, input: { calendarIds: string[]; timeMin: string; timeMax: string }): Promise<Record<string, BusyInterval[]>> {
        const b = this.next("freeBusy", input);
        if (b !== "ok") this.throwFor(b, "freeBusy");
        const min = Date.parse(input.timeMin);
        const max = Date.parse(input.timeMax);
        const out: Record<string, BusyInterval[]> = {};
        for (const id of input.calendarIds) {
            const list = [...(this.busy.get(id) ?? [])];
            for (const e of this.events.values()) if (e.calendarId === id && e.status !== "cancelled") list.push({ start: e.startsAt, end: e.endsAt });
            out[id] = list.filter((i) => Date.parse(i.start) < max && Date.parse(i.end) > min);
        }
        return out;
    }

    async createEvent(_conn: CalendarConnectionRef, input: CreateEventInput): Promise<ProviderEvent> {
        const b = this.next("createEvent", input);
        if (b !== "ok" && b !== "lost_response") this.throwFor(b, "createEvent");
        const key = this.key(input.calendarId, input.eventId);
        const existing = this.events.get(key);
        let result: ProviderEvent;
        if (existing) {
            if (this.conflictOnDuplicate) throw new ProviderError("conflict", "duplicate event id", false);
            result = this.publicView(existing);
        } else {
            const stored: StoredEvent = {
                externalEventId: input.eventId,
                htmlLink: `https://calendar.fake/${input.eventId}`,
                meetUrl: input.addMeet && !this.asyncMeet ? `https://meet.fake/${input.eventId}` : null,
                etag: '"1"',
                status: "confirmed",
                startsAt: input.startsAt,
                endsAt: input.endsAt,
                attendeeEmails: input.attendeeEmail ? [input.attendeeEmail] : [],
                calendarId: input.calendarId,
                summary: input.summary,
                sendUpdates: input.sendUpdates,
                attendeeEmail: input.attendeeEmail ?? null,
                sequence: 0,
            };
            this.events.set(key, stored);
            result = this.publicView(stored);
        }
        if (b === "lost_response") this.throwFor(b, "createEvent");
        return result;
    }

    async updateEvent(_conn: CalendarConnectionRef, calendarId: string, eventId: string, patch: UpdateEventPatch): Promise<ProviderEvent> {
        const b = this.next("updateEvent", { calendarId, eventId, patch });
        if (b !== "ok" && b !== "lost_response") this.throwFor(b, "updateEvent");
        const e = this.events.get(this.key(calendarId, eventId));
        if (!e) throw new ProviderError("not_found", "no such event", false);
        if (patch.startsAt) e.startsAt = patch.startsAt;
        if (patch.endsAt) e.endsAt = patch.endsAt;
        if (patch.summary) e.summary = patch.summary;
        e.sequence += 1;
        if (b === "lost_response") this.throwFor(b, "updateEvent");
        return this.publicView(e);
    }

    async cancelEvent(_conn: CalendarConnectionRef, calendarId: string, eventId: string, opts: { sendUpdates: "all" | "none" }): Promise<void> {
        const b = this.next("cancelEvent", { calendarId, eventId, opts });
        if (b !== "ok" && b !== "lost_response") this.throwFor(b, "cancelEvent");
        const e = this.events.get(this.key(calendarId, eventId));
        if (!e) throw new ProviderError("not_found", "no such event", false);
        e.status = "cancelled";
        e.sendUpdates = opts.sendUpdates;
        if (b === "lost_response") this.throwFor(b, "cancelEvent");
    }

    async getEvent(_conn: CalendarConnectionRef, calendarId: string, eventId: string): Promise<ProviderEvent | null> {
        const b = this.next("getEvent", { calendarId, eventId });
        if (b !== "ok") this.throwFor(b, "getEvent");
        const e = this.events.get(this.key(calendarId, eventId));
        if (!e) return null;
        if (this.asyncMeet && !e.meetUrl) e.meetUrl = `https://meet.fake/${eventId}`;
        return this.publicView(e);
    }

    private publicView(e: StoredEvent): ProviderEvent {
        const { externalEventId, htmlLink, meetUrl, etag, status, startsAt, endsAt, attendeeEmails } = e;
        return { externalEventId, htmlLink, meetUrl, etag, status, startsAt, endsAt, attendeeEmails: [...attendeeEmails] };
    }
}
