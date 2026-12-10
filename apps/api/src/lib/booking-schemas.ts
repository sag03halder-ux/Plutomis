/**
 * zod 3 schemas for the booking API (contract: routes/booking/index.ts). Violations go out through lib/limits-zod.ts, so
 * the client always gets `violations[]` with field names. Time zones are IANA ids only.
 */
import { z } from "zod";
import { isValidEntityId } from "@plutomis/shared-constants";
import { isValidIanaTimeZone } from "../services/booking/tz.js";
import { normalizeEmail } from "../services/booking/common.js";

export const LOCATION_KINDS = ["meet", "custom_link", "phone", "in_person", "external_link"] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];
export const BOOKING_STATUSES = ["pending", "confirmed", "rescheduled", "cancelled", "completed", "no_show", "needs_attention"] as const;
export const BOOKING_SOURCES = ["manual", "booking_page", "bot", "link_only", "meeting_notes", "playbook"] as const;
export const OUTCOMES = ["held", "no_show", "rescheduled"] as const;
export const SLOT_STEPS = [5, 10, 15, 20, 30, 45, 60] as const;

const ws = { workspace_id: z.string().max(255).optional() };
const entityId = z.string().refine((v) => isValidEntityId(v), "must be a valid id");
const userId = z.string().min(1, "must be a user id").max(255, "must be a user id");
const tz = z.string({ required_error: "timezone is required", invalid_type_error: "timezone must be text" }).refine(isValidIanaTimeZone, "must be an IANA time zone id such as Europe/Berlin");
const isoInstant = (field: string) =>
    z
        .string({ required_error: `${field} is required`, invalid_type_error: `${field} must be an ISO date-time` })
        .refine((v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)), `${field} must be an ISO date-time with a zone designator`);
const minutes = (max: number) => z.number().int("must be a whole number of minutes").min(0).max(max);
const email = z
    .string({ invalid_type_error: "must be an email address" })
    .transform((v, ctx) => {
        const e = normalizeEmail(v);
        if (!e) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "must be a valid email address" });
        return e ?? "";
    });
const dateOnly = z.string().refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), "must be a date YYYY-MM-DD");
const plainText = (field: string, max: number) => z.string({ invalid_type_error: `${field} must be text` }).max(max, `${field} must be at most ${max} characters`);

// -- schedules -------------------------------------------------------------------------------------------------------

const weekday = z.number().int().min(1, "weekday must be 1 (Monday) to 7 (Sunday)").max(7, "weekday must be 1 (Monday) to 7 (Sunday)");
export const weeklyWindow = z
    .object({
        weekday,
        start_minute: z.number().int().min(0).max(1439),
        end_minute: z.number().int().min(1).max(1440),
    })
    .strict()
    .refine((w) => w.start_minute < w.end_minute, { message: "start_minute must be before end_minute", path: ["end_minute"] });

export const exceptionInput = z
    .object({
        kind: z.enum(["block", "open"], { errorMap: () => ({ message: "kind must be block or open" }) }),
        date: dateOnly,
        start_minute: z.number().int().min(0).max(1439).default(0),
        end_minute: z.number().int().min(1).max(1440).default(1440),
        label: plainText("label", 120).optional(),
        source: z.enum(["user", "holiday"]).default("user"),
    })
    .strict()
    .refine((w) => w.start_minute < w.end_minute, { message: "start_minute must be before end_minute", path: ["end_minute"] });

const scheduleFields = {
    name: z.string().trim().min(1, "name must be 1 to 120 characters").max(120, "name must be 1 to 120 characters"),
    timezone: tz,
    is_default: z.boolean(),
    min_notice_min: minutes(43200),
    max_days_ahead: z.number().int().min(1, "max_days_ahead must be 1 to 365").max(365, "max_days_ahead must be 1 to 365"),
    buffer_before_min: minutes(240),
    buffer_after_min: minutes(240),
    max_per_day: z.number().int().min(1).max(50).nullable(),
    weekly: z.array(weeklyWindow).max(56, "at most 56 weekly windows"),
    exceptions: z.array(exceptionInput).max(400, "at most 400 exceptions"),
};

export const createScheduleBody = z
    .object({ ...ws, user_id: userId.optional(), ...scheduleFields, name: scheduleFields.name.optional() })
    .partial({ is_default: true, min_notice_min: true, max_days_ahead: true, buffer_before_min: true, buffer_after_min: true, max_per_day: true, weekly: true, exceptions: true })
    .strict();
export const updateScheduleBody = z.object({ ...ws, ...scheduleFields }).partial().strict();
export const ruleBody = z.discriminatedUnion("rule_type", [
    z.object({ ...ws, rule_type: z.literal("weekly"), weekday, start_minute: z.number().int().min(0).max(1439), end_minute: z.number().int().min(1).max(1440) }).strict(),
    z.object({ ...ws, rule_type: z.literal("date_block"), date: dateOnly, start_minute: z.number().int().min(0).max(1439).default(0), end_minute: z.number().int().min(1).max(1440).default(1440), label: plainText("label", 120).optional(), source: z.enum(["user", "holiday"]).default("user") }).strict(),
    z.object({ ...ws, rule_type: z.literal("date_open"), date: dateOnly, start_minute: z.number().int().min(0).max(1439), end_minute: z.number().int().min(1).max(1440), label: plainText("label", 120).optional() }).strict(),
]);

// -- meeting types ---------------------------------------------------------------------------------------------------

export const questionInput = z
    .object({
        id: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, "id must be lowercase letters, digits and underscores"),
        label: z.string().trim().min(1).max(200),
        type: z.enum(["text", "textarea", "select"]).default("text"),
        required: z.boolean().default(false),
        options: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
    })
    .strict();

const slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "slug must be lowercase letters, digits and single dashes").max(80, "slug must be at most 80 characters");
const httpsUrl = (field: string) =>
    z
        .string()
        .max(1000, `${field} must be at most 1000 characters`)
        .refine((v) => {
            try {
                return new URL(v).protocol === "https:";
            } catch {
                return false;
            }
        }, `${field} must be an https URL`);

const meetingTypeFields = {
    name: z.string().trim().min(1, "name must be 1 to 120 characters").max(120, "name must be 1 to 120 characters"),
    slug,
    description: plainText("description", 2000).nullable(),
    duration_min: z.number().int().min(5, "duration_min must be 5 to 480").max(480, "duration_min must be 5 to 480"),
    slot_step_min: z.number().int().refine((v) => (SLOT_STEPS as readonly number[]).includes(v), `slot_step_min must be one of ${SLOT_STEPS.join(", ")}`),
    buffer_before_min: minutes(240).nullable(),
    buffer_after_min: minutes(240).nullable(),
    min_notice_min: minutes(43200).nullable(),
    location_kind: z.enum(LOCATION_KINDS, { errorMap: () => ({ message: `location_kind must be one of ${LOCATION_KINDS.join(", ")}` }) }),
    location_value: plainText("location_value", 500).nullable(),
    link_only_url: httpsUrl("link_only_url").nullable(),
    questions: z.array(questionInput).max(10, "at most 10 questions"),
    is_active: z.boolean(),
    is_bot_default: z.boolean(),
    // ICP segments (Business Profile) this meeting type is for; an empty list means any lead. The bot offers the type that matches the lead's segment.
    segment_ids: z.array(z.string().min(1).max(64)).max(12, "at most 12 segments"),
    host_user_id: userId.nullable(),
    schedule_id: entityId.nullable(),
    team_id: entityId.nullable(),
};

export const createMeetingTypeBody = z
    .object({ ...ws, ...meetingTypeFields })
    .partial()
    .required({ name: true, duration_min: true })
    .strict();
export const updateMeetingTypeBody = z.object({ ...ws, ...meetingTypeFields, version: z.number().int().min(1).optional() }).partial().strict();

export function checkLocation(kind: string, value: string | null | undefined): string | null {
    const v = (value ?? "").trim();
    if (kind === "meet") return v ? "location_value must be empty for a Google Meet location" : null;
    if (kind === "custom_link" || kind === "external_link") {
        try {
            const u = new URL(v);
            return u.protocol === "https:" || u.protocol === "http:" ? null : "location_value must be an http(s) link";
        } catch {
            return "location_value must be an http(s) link";
        }
    }
    if (kind === "phone") return /^[+0-9 ()-]{5,32}$/.test(v) ? null : "location_value must be a phone number";
    if (kind === "in_person") return v.length >= 3 ? null : "location_value must be an address";
    return null;
}

// -- slots and bookings ----------------------------------------------------------------------------------------------

export const slotsBody = z
    .object({
        ...ws,
        meeting_type_id: entityId,
        from: isoInstant("from"),
        to: isoInstant("to"),
        attendee_timezone: tz.optional(),
        exclude_booking_id: entityId.optional(),
        limit: z.number().int().min(1).max(500).optional(),
    })
    .strict();

export const createBookingBody = z
    .object({
        ...ws,
        meeting_type_id: entityId,
        host_user_id: userId.optional(),
        starts_at: isoInstant("starts_at"),
        attendee_name: z.string().trim().min(1, "attendee_name is required").max(255, "attendee_name must be at most 255 characters"),
        attendee_email: email.nullish(),
        attendee_email_confirmed: z.boolean().optional(),
        attendee_timezone: tz,
        lead_id: entityId.nullish(),
        person_id: entityId.nullish(),
        notes: plainText("notes", 4000).nullish(),
        answers: z.record(z.string().max(100), z.string().max(2000)).optional(),
        /** the API only records manual bookings and meetings booked on an external page; bot and booking_page come from their own flows */
        source: z.enum(["manual", "link_only"]).optional(),
        idempotency_key: z.string().min(8, "idempotency_key must be 8 to 191 characters").max(191, "idempotency_key must be 8 to 191 characters").optional(),
        offered_slot_token: z.string().max(2000).optional(),
        hold_token: z.string().max(200).optional(),
        override_availability: z.boolean().optional(),
    })
    .strict();

export const listBookingsQuery = z
    .object({
        ...ws,
        range: z.enum(["upcoming", "past", "needs_outcome", "all"]).optional(),
        status: z.enum(BOOKING_STATUSES).optional(),
        host_user_id: userId.optional(),
        lead_id: entityId.optional(),
        person_id: entityId.optional(),
        meeting_type_id: entityId.optional(),
        /** the calendar page asks for the bookings that overlap [from, to): oldest first, any status unless `status` is given */
        from: isoInstant("from").optional(),
        to: isoInstant("to").optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(300).optional(),
    })
    .strict()
    .refine((q) => (q.from === undefined) === (q.to === undefined), { message: "send from and to together", path: ["to"] })
    .refine((q) => q.from === undefined || q.to === undefined || Date.parse(q.to) > Date.parse(q.from), { message: "to must be after from", path: ["to"] });

export const patchBookingBody = z
    .object({
        ...ws,
        notes: plainText("notes", 4000).nullable().optional(),
        attendee_name: z.string().trim().min(1).max(255).optional(),
        attendee_email: email.nullable().optional(),
        attendee_email_confirmed: z.boolean().optional(),
        version: z.number().int().min(1).optional(),
    })
    .strict();

export const rescheduleBody = z
    .object({
        ...ws,
        starts_at: isoInstant("starts_at"),
        offered_slot_token: z.string().max(2000).optional(),
        notify_attendee: z.boolean().optional(),
        override_availability: z.boolean().optional(),
        version: z.number().int().min(1).optional(),
    })
    .strict();

export const cancelBody = z
    .object({ ...ws, reason: plainText("reason", 500).optional(), cancelled_by: z.enum(["host", "attendee"]).optional(), notify_attendee: z.boolean().optional(), version: z.number().int().min(1).optional() })
    .strict();

export const outcomeBody = z.object({ ...ws, outcome: z.enum(OUTCOMES, { errorMap: () => ({ message: `outcome must be one of ${OUTCOMES.join(", ")}` }) }), notes: plainText("notes", 4000).optional() }).strict();

export const createLinkBody = z
    .object({
        ...ws,
        meeting_type_id: entityId,
        lead_id: entityId,
        attendee_email: email.nullish(),
        expires_in_hours: z.number().int().min(1).max(24 * 90).optional(),
        max_uses: z.number().int().min(1).max(20).optional(),
    })
    .strict();

export const resolveLinkQuery = z
    .object({
        token: z.string().min(20).max(200),
        from: isoInstant("from").optional(),
        to: isoInstant("to").optional(),
        attendee_timezone: tz.optional(),
    })
    .strict();

export const publicBookBody = z
    .object({
        token: z.string().min(20).max(200),
        slot_token: z.string().min(20).max(2000),
        starts_at: isoInstant("starts_at"),
        attendee_name: z.string().trim().min(1, "attendee_name is required").max(255),
        attendee_email: email.nullish(),
        attendee_timezone: tz,
        notes: plainText("notes", 2000).nullish(),
        answers: z.record(z.string().max(100), z.string().max(2000)).optional(),
    })
    .strict();
