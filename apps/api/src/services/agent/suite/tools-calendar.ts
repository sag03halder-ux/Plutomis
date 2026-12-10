/**
 * Agent tools for Calendar and booking. Reads and slot search go through the booking services. Booking is never
 * done by a tool call: propose_booking stores a draft that the person confirms on a card, and only then runs
 * createBooking with the same role rule as the Calendar page (a member books meetings they host; owner and admin any).
 */
import { z } from "zod";
import { createBooking, listBookings } from "../../booking/bookings.service.js";
import { listMeetingTypes, loadMeetingType } from "../../booking/meeting-types.service.js";
import { isAdminRole } from "../../booking/schedules.service.js";
import { computeSlots, isSlotAvailable } from "../../booking/slots.service.js";
import { AGENT_NAME, asNotFound, clip, ToolNotFound, ToolRefused, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";

const id = z.string().min(1).max(64);
const bctx = (c: SuiteCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log });
const isoInstant = z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), "must be an ISO date-time");
const tz = z.string().min(1).max(64).default("UTC").describe("IANA time zone of the person being met, for example Europe/Berlin");

async function booking<T>(fn: () => Promise<T>, _what?: string): Promise<T> {
    try {
        return await fn();
    } catch (err) {
        throw asNotFound(err);
    }
}

const LIST = z.object({
    range: z.enum(["upcoming", "past", "needs_outcome"]).default("upcoming"),
    mine: z.boolean().default(false).describe("Only meetings the person hosts"),
    person_id: id.optional(), lead_id: id.optional(), limit: z.number().int().min(1).max(30).default(10),
}).strict();
export const listMeetingsTool: SuiteTool<z.infer<typeof LIST>> = {
    name: "list_meetings", title: "Meetings", tier: "T0", effect: "read", minRole: "viewer",
    description: "List meetings (bookings): upcoming by default. Shows who, when, status and where.",
    schema: LIST,
    async run(a, ctx) {
        const out = await booking(() => listBookings(ctx.workspaceId, { range: a.range, host_user_id: a.mine ? ctx.userId : undefined, person_id: a.person_id, lead_id: a.lead_id, limit: a.limit }), "That record");
        return {
            result: {
                ok: true, count: out.bookings.length,
                ...untrusted({ meetings: out.bookings.map((b) => ({ id: b.id, starts_at: b.starts_at, ends_at: b.ends_at, status: b.status, attendee: clip(b.attendee.name, 100), host_user_id: b.host_user_id, location: b.location.kind, outcome: b.outcome.value, meeting_type_id: b.meeting_type_id, href: `/calendar?booking=${b.id}` })) }),
            },
        };
    },
};

export const listMeetingTypesTool: SuiteTool<Record<string, never>> = {
    name: "list_meeting_types", title: "Meeting types", tier: "T0", effect: "read", minRole: "viewer",
    description: "List the active meeting types (name, length, host). Needed to find free slots or propose a booking.",
    schema: z.object({}).strict() as any,
    async run(_a, ctx) {
        const types = await listMeetingTypes(bctx(ctx), { active: true });
        return { result: { ok: true, meeting_types: types.map((t) => ({ id: t.id, name: clip(t.name, 80), duration_min: t.duration_min, host_user_id: t.host_user_id, link_only: t.link_only })) } };
    },
};

const SLOTS = z.object({
    meeting_type_id: id, from: isoInstant, to: isoInstant, attendee_timezone: tz, limit: z.number().int().min(1).max(20).default(8),
}).strict();
export const findFreeSlotsTool: SuiteTool<z.infer<typeof SLOTS>> = {
    name: "find_free_slots", title: "Free slots", tier: "T0", effect: "read", minRole: "viewer",
    description: "Find free times for a meeting type between two instants (at most 62 days), as the host's schedule and calendar allow. Returns starts_at values to use with propose_booking.",
    schema: SLOTS,
    async run(a, ctx) {
        const mt = await booking(() => loadMeetingType(ctx.workspaceId, a.meeting_type_id), "That meeting type");
        if (mt.link_only_url) return { result: { ok: true, mode: "link_only", note: "This meeting type is booked on an external page.", url: mt.link_only_url } };
        if (!mt.host_user_id) return { result: { ok: false, error: "This meeting type has no host." } };
        const out = await booking(() => computeSlots({ workspaceId: ctx.workspaceId, host: mt.host_user_id!, meetingType: mt, from: a.from, to: a.to, attendeeTimezone: a.attendee_timezone, limit: a.limit, sign: false }), "That meeting type");
        if (out.mode !== "slots") return { result: { ok: true, mode: out.mode } };
        return {
            result: {
                ok: true, count: out.slots.length, provider_degraded: out.provider_degraded, host_timezone: out.host_timezone,
                slots: out.slots.map((s) => ({ starts_at: s.starts_at, ends_at: s.ends_at, attendee_local: s.attendee_local, host_local: s.host_local })),
            },
        };
    },
};

const PROPOSE = z.object({
    meeting_type_id: id,
    starts_at: isoInstant.describe("A starts_at from find_free_slots"),
    attendee_name: z.string().trim().min(1).max(255),
    attendee_email: z.string().trim().max(255).optional().describe("The attendee's email. It is shown on the card; an invite is sent to it when the person confirms"),
    attendee_timezone: tz,
    person_id: id.optional(), lead_id: id.optional(),
    notes: z.string().max(2000).optional(),
}).strict();

async function guard(a: z.infer<typeof PROPOSE>, ctx: SuiteCtx) {
    const mt = await booking(() => loadMeetingType(ctx.workspaceId, a.meeting_type_id), "That meeting type");
    if (!Number(mt.is_active)) throw new ToolNotFound("That meeting type");
    if (mt.link_only_url) throw new ToolRefused("This meeting type is booked on an external page, so I cannot book it here.", "link_only");
    if (!mt.host_user_id) throw new ToolRefused("This meeting type has no host.", "no_host");
    if (!isAdminRole(String(ctx.role)) && mt.host_user_id !== ctx.userId) throw new ToolRefused("You can only book meetings you host. Ask the host or an admin.", "forbidden");
    return mt;
}

export const proposeBookingTool: SuiteTool<z.infer<typeof PROPOSE>> = {
    name: "propose_booking", title: "Meeting booked", tier: "T1", effect: "external_action", minRole: "member", confirmLabel: "Book meeting", pendingTitle: "Meeting ready to book",
    description: "Prepare a booking for a free slot. NOTHING is booked: the person sees the time and the attendee on a card and presses Book, and you cannot book yourself. Tell them it is waiting for their confirmation.",
    schema: PROPOSE,
    confirm: () => "A booking creates a calendar event and may email the attendee, so it needs the person's confirmation.",
    async preflight(a, ctx) {
        const mt = await guard(a, ctx);
        const startMs = Date.parse(a.starts_at);
        const free = await isSlotAvailable({ workspaceId: ctx.workspaceId, host: mt.host_user_id!, meetingType: mt, attendeeTimezone: a.attendee_timezone, startMs });
        if (!free) throw new ToolRefused("That time is not free any more. Use find_free_slots to pick another.", "slot_unavailable");
        return {
            summary: `${clip(mt.name, 60)} with ${clip(a.attendee_name, 80)} on ${new Date(startMs).toISOString().replace("T", " ").slice(0, 16)} UTC`,
            openUrl: "/calendar",
            details: [
                { label: "Meeting", value: `${mt.name} (${mt.duration_min} min)` }, { label: "Starts", value: new Date(startMs).toISOString() },
                { label: "Attendee", value: a.attendee_name }, { label: "Invite to", value: a.attendee_email ?? "No email, no invite" },
            ],
        };
    },
    async run(a, ctx) {
        const mt = await guard(a, ctx);
        const res = await booking(() => createBooking(ctx.workspaceId, {
            meetingTypeId: mt.id, hostUserId: mt.host_user_id, startsAt: new Date(a.starts_at).toISOString(), attendeeName: a.attendee_name, attendeeEmail: a.attendee_email ?? null,
            attendeeEmailConfirmed: !!a.attendee_email, attendeeTimezone: a.attendee_timezone, leadId: a.lead_id ?? null, personId: a.person_id ?? null, notes: a.notes ?? null,
            source: "manual", idempotencyKey: `agent-${ctx.actionId ?? a.starts_at}-${a.meeting_type_id}`.slice(0, 191),
            actor: { type: "agent", id: AGENT_NAME, onBehalfOfUserId: ctx.userId },
        }), "That record");
        const b = res.booking;
        return {
            result: { ok: true, booking_id: b.id, status: b.status, created: res.created, warnings: res.warnings },
            // createBooking records meeting_booked with the agent as actor already
            action: { summary: `${clip(mt.name, 60)} with ${clip(a.attendee_name, 80)}, ${b.starts_at}`, entity: { type: "booking", id: b.id }, openUrl: `/calendar?booking=${b.id}`, noActivity: true },
        };
    },
};

export const CALENDAR_TOOLS: SuiteTool<any>[] = [listMeetingsTool, listMeetingTypesTool, findFreeSlotsTool, proposeBookingTool];
