/** zod contracts of the booking API (no database): IANA-only zones, strict bodies, location rules, violations[] shape. */
import { describe, expect, it } from "vitest";
import { checkLocation, createBookingBody, createMeetingTypeBody, createScheduleBody, listBookingsQuery, outcomeBody, publicBookBody, resolveLinkQuery, ruleBody, slotsBody } from "../lib/booking-schemas.js";
import { zodViolations } from "../lib/limits-zod.js";

const ID = "11111111-1111-4111-8111-111111111111";
const fieldsOf = (schema: any, data: unknown) => {
    const r = schema.safeParse(data);
    return r.success ? [] : zodViolations(r.error).map((v) => v.field);
};

describe("booking schemas", () => {
    it("create booking: lowercases the email, accepts a valid body, rejects bad zones, unknown keys and bot as a source", () => {
        const ok = createBookingBody.safeParse({ meeting_type_id: ID, starts_at: "2026-11-03T14:00:00Z", attendee_name: " Jane ", attendee_email: "Jane@Example.COM", attendee_timezone: "Europe/Berlin" });
        expect(ok.success).toBe(true);
        if (ok.success) {
            expect(ok.data.attendee_email).toBe("jane@example.com");
            expect(ok.data.attendee_name).toBe("Jane");
        }
        const fields = fieldsOf(createBookingBody, { meeting_type_id: "no pe!", starts_at: "tomorrow", attendee_name: "", attendee_timezone: "UTC+2", attendee_email: "bad", source: "bot", extra: 1 });
        for (const f of ["meeting_type_id", "starts_at", "attendee_name", "attendee_timezone", "attendee_email", "source", "extra"]) expect(fields, f).toContain(f);
    });

    it("zones: offsets, abbreviations and POSIX ids are refused everywhere a zone is taken", () => {
        for (const tz of ["+05:30", "EST", "Etc/GMT+5", "UTC-05:00"]) {
            expect(fieldsOf(createScheduleBody, { timezone: tz })).toContain("timezone");
            expect(fieldsOf(slotsBody, { meeting_type_id: ID, from: "2026-11-03T00:00:00Z", to: "2026-11-04T00:00:00Z", attendee_timezone: tz })).toContain("attendee_timezone");
            expect(fieldsOf(resolveLinkQuery, { token: "x".repeat(30), attendee_timezone: tz })).toContain("attendee_timezone");
        }
        expect(createScheduleBody.safeParse({ timezone: "Asia/Kolkata" }).success).toBe(true);
    });

    it("schedules: weekday and minute ranges, window order, caps", () => {
        expect(fieldsOf(createScheduleBody, { timezone: "UTC", weekly: [{ weekday: 0, start_minute: 0, end_minute: 60 }] })).toContain("weekly.0.weekday");
        expect(fieldsOf(createScheduleBody, { timezone: "UTC", weekly: [{ weekday: 1, start_minute: 600, end_minute: 600 }] })).toContain("weekly.0.end_minute");
        expect(fieldsOf(createScheduleBody, { timezone: "UTC", weekly: [{ weekday: 1, start_minute: 0, end_minute: 1441 }] })).toContain("weekly.0.end_minute");
        expect(fieldsOf(createScheduleBody, { timezone: "UTC", max_days_ahead: 400 })).toContain("max_days_ahead");
        expect(createScheduleBody.safeParse({ timezone: "UTC", weekly: [{ weekday: 7, start_minute: 0, end_minute: 1440 }], exceptions: [{ kind: "block", date: "2026-12-25", label: "Christmas", source: "holiday" }] }).success).toBe(true);
        expect(fieldsOf(createScheduleBody, { timezone: "UTC", exceptions: [{ kind: "block", date: "2026-02-30" }] })).toContain("exceptions.0.date");
    });

    it("rules: discriminated by rule_type", () => {
        expect(ruleBody.safeParse({ rule_type: "weekly", weekday: 2, start_minute: 540, end_minute: 1020 }).success).toBe(true);
        expect(ruleBody.safeParse({ rule_type: "date_block", date: "2026-12-24" }).success).toBe(true);
        expect(ruleBody.safeParse({ rule_type: "date_open", date: "2026-12-24" }).success).toBe(false);
        expect(ruleBody.safeParse({ rule_type: "other" }).success).toBe(false);
    });

    it("meeting types: duration, step list, https link-only URL, slug shape", () => {
        expect(createMeetingTypeBody.safeParse({ name: "Intro", duration_min: 15 }).success).toBe(true);
        const f = fieldsOf(createMeetingTypeBody, { name: "", duration_min: 3, slot_step_min: 7, slug: "Bad Slug", link_only_url: "http://calendly.com/x", location_kind: "zoom" });
        for (const x of ["name", "duration_min", "slot_step_min", "slug", "link_only_url", "location_kind"]) expect(f, x).toContain(x);
        expect(fieldsOf(createMeetingTypeBody, { duration_min: 30 })).toContain("name");
    });

    it("location values match their kind", () => {
        expect(checkLocation("meet", null)).toBeNull();
        expect(checkLocation("meet", "https://x.example")).not.toBeNull();
        expect(checkLocation("custom_link", "https://zoom.example.com/j/1")).toBeNull();
        expect(checkLocation("custom_link", "javascript:alert(1)")).not.toBeNull();
        expect(checkLocation("external_link", "nope")).not.toBeNull();
        expect(checkLocation("phone", "+49 30 1234567")).toBeNull();
        expect(checkLocation("phone", "call me")).not.toBeNull();
        expect(checkLocation("in_person", "Berlin, Alexanderplatz 1")).toBeNull();
        expect(checkLocation("in_person", "")).not.toBeNull();
    });

    it("list, outcome and public book", () => {
        expect(listBookingsQuery.safeParse({ range: "needs_outcome", limit: "20" }).success).toBe(true);
        expect(fieldsOf(listBookingsQuery, { range: "soon", limit: "500", status: "gone" })).toEqual(expect.arrayContaining(["range", "limit", "status"]));
        expect(outcomeBody.safeParse({ outcome: "no_show", notes: "did not join" }).success).toBe(true);
        expect(fieldsOf(outcomeBody, { outcome: "maybe" })).toContain("outcome");
        const pub = { token: "t".repeat(30), slot_token: "s".repeat(30), starts_at: "2026-11-03T14:00:00Z", attendee_name: "Jane", attendee_timezone: "UTC" };
        expect(publicBookBody.safeParse(pub).success).toBe(true);
        expect(fieldsOf(publicBookBody, { ...pub, lead_id: ID })).toContain("lead_id");
        expect(fieldsOf(publicBookBody, { ...pub, token: "short" })).toContain("token");
    });
});
