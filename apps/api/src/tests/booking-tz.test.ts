/** IANA time zone arithmetic for bookings: validation, gaps, overlaps, half-hour zones, southern hemisphere, date line. */
import { describe, expect, it } from "vitest";
import { addDaysToDate, assertIanaTimeZone, isoWeekdayOfDate, isValidIanaTimeZone, localDateOf, localParts, minuteOfDay, offsetMsAt, presentInstant, wallToUtc } from "../services/booking/tz.js";

const iso = (ms: number) => new Date(ms).toISOString();
const H = 60;

describe("zone id validation (IANA only)", () => {
    it("accepts region ids and UTC", () => {
        for (const z of ["UTC", "Europe/Berlin", "America/New_York", "Asia/Kolkata", "Australia/Adelaide", "America/Argentina/Buenos_Aires", "America/Indiana/Indianapolis", "Pacific/Kiritimati"]) {
            expect(isValidIanaTimeZone(z), z).toBe(true);
        }
    });
    it("rejects offsets, abbreviations, POSIX style ids (inverted sign), legacy UTC+hh:mm strings and junk", () => {
        for (const z of ["+05:30", "-08:00", "UTC+05:30", "UTC-05:00", "EST", "PST8PDT", "Etc/GMT+5", "Etc/GMT-14", "GMT", "Europe/Atlantis", "", "Europe/Berlin; DROP", "a".repeat(80), 5, null, undefined]) {
            expect(isValidIanaTimeZone(z as any), String(z)).toBe(false);
        }
    });
    it("assertIanaTimeZone throws a RangeError naming the field", () => {
        expect(() => assertIanaTimeZone("UTC-05:00", "attendee_timezone")).toThrow(/attendee_timezone must be an IANA/);
    });
});

describe("wall clock to instant", () => {
    it("spring-forward gap maps to the transition instant, never into the gap (New York 2026-03-08)", () => {
        // 02:00 EST -> 03:00 EDT at 07:00Z. 02:30 does not exist.
        expect(iso(wallToUtc("2026-03-08", 2 * H + 30, "America/New_York"))).toBe("2026-03-08T07:00:00.000Z");
        expect(iso(wallToUtc("2026-03-08", 2 * H, "America/New_York"))).toBe("2026-03-08T07:00:00.000Z");
        expect(iso(wallToUtc("2026-03-08", 3 * H, "America/New_York"))).toBe("2026-03-08T07:00:00.000Z");
        expect(iso(wallToUtc("2026-03-08", 1 * H + 59, "America/New_York"))).toBe("2026-03-08T06:59:00.000Z");
    });
    it("fall-back overlap maps to the earlier occurrence (New York 2026-11-01)", () => {
        // 01:30 happens at 05:30Z (EDT) and 06:30Z (EST): the earlier wins.
        expect(iso(wallToUtc("2026-11-01", 1 * H + 30, "America/New_York"))).toBe("2026-11-01T05:30:00.000Z");
        expect(iso(wallToUtc("2026-11-01", 2 * H, "America/New_York"))).toBe("2026-11-01T07:00:00.000Z");
    });
    it("Europe/Berlin transitions (2026-03-29 gap, 2026-10-25 overlap)", () => {
        expect(iso(wallToUtc("2026-03-29", 2 * H + 30, "Europe/Berlin"))).toBe("2026-03-29T01:00:00.000Z");
        expect(iso(wallToUtc("2026-10-25", 2 * H + 30, "Europe/Berlin"))).toBe("2026-10-25T00:30:00.000Z");
    });
    it("half-hour zones keep their offset: Asia/Kolkata +5:30, Asia/Kathmandu +5:45, Australia/Adelaide +9:30/+10:30", () => {
        expect(iso(wallToUtc("2026-11-03", 9 * H, "Asia/Kolkata"))).toBe("2026-11-03T03:30:00.000Z");
        expect(iso(wallToUtc("2026-11-03", 9 * H, "Asia/Kathmandu"))).toBe("2026-11-03T03:15:00.000Z");
        expect(iso(wallToUtc("2026-07-01", 9 * H, "Australia/Adelaide"))).toBe("2026-06-30T23:30:00.000Z"); // ACST +9:30
        expect(iso(wallToUtc("2026-01-15", 9 * H, "Australia/Adelaide"))).toBe("2026-01-14T22:30:00.000Z"); // ACDT +10:30
        // Adelaide DST start 2026-10-04 02:00 ACST -> 03:00 ACDT (transition 16:30Z on the 3rd)
        expect(iso(wallToUtc("2026-10-04", 2 * H + 30, "Australia/Adelaide"))).toBe("2026-10-03T16:30:00.000Z");
    });
    it("southern hemisphere has the opposite season (Sydney)", () => {
        expect(iso(wallToUtc("2026-01-12", 9 * H, "Australia/Sydney"))).toBe("2026-01-11T22:00:00.000Z"); // AEDT +11
        expect(iso(wallToUtc("2026-07-13", 9 * H, "Australia/Sydney"))).toBe("2026-07-12T23:00:00.000Z"); // AEST +10
    });
    it("Lord Howe has a 30 minute DST shift", () => {
        // 2026-10-04 02:00 LHST (+10:30) -> 02:30 LHDT (+11): the gap is 02:00 to 02:30
        expect(iso(wallToUtc("2026-10-04", 2 * H + 10, "Australia/Lord_Howe"))).toBe("2026-10-03T15:30:00.000Z");
        expect(iso(wallToUtc("2026-10-04", 2 * H + 30, "Australia/Lord_Howe"))).toBe("2026-10-03T15:30:00.000Z");
    });
    it("end of day (minute 1440) is the next local midnight, also on a 23 and a 25 hour day", () => {
        expect(wallToUtc("2026-03-08", 1440, "America/New_York") - wallToUtc("2026-03-08", 0, "America/New_York")).toBe(23 * 3600_000);
        expect(wallToUtc("2026-11-01", 1440, "America/New_York") - wallToUtc("2026-11-01", 0, "America/New_York")).toBe(25 * 3600_000);
    });
    it("round trip: every wall time in a year reads back the same unless it fell in a gap, in 8 zones", () => {
        for (const tz of ["America/New_York", "Europe/Berlin", "Asia/Kolkata", "Australia/Adelaide", "Australia/Sydney", "Pacific/Auckland", "America/Sao_Paulo", "Pacific/Pago_Pago"]) {
            let date = "2026-01-01";
            for (let d = 0; d < 365; d++, date = addDaysToDate(date, 1)) {
                for (const minute of [0, 59, 60, 119, 120, 150, 179, 180, 600, 1439]) {
                    const t = wallToUtc(date, minute, tz);
                    const p = localParts(t, tz);
                    const wall = p.hour * 60 + p.minute;
                    const sameDate = localDateOf(t, tz) === date;
                    if (sameDate && wall === minute) continue;
                    // the only allowed deviation is a nonexistent wall time, which lands exactly on the first instant after the gap
                    const before = localParts(t - 60_000, tz);
                    const gapStart = before.hour * 60 + before.minute + 1;
                    expect(offsetMsAt(t, tz)).not.toBe(offsetMsAt(t - 60_000, tz));
                    expect(gapStart).toBeLessThanOrEqual(minute + (sameDate ? 0 : 1440));
                }
            }
        }
    });
});

describe("calendar helpers", () => {
    it("date arithmetic is independent of any zone", () => {
        expect(addDaysToDate("2026-02-28", 1)).toBe("2026-03-01");
        expect(addDaysToDate("2026-12-31", 1)).toBe("2027-01-01");
        expect(addDaysToDate("2024-03-01", -1)).toBe("2024-02-29");
    });
    it("ISO weekday: Monday 1 to Sunday 7", () => {
        expect(isoWeekdayOfDate("2026-11-02")).toBe(1);
        expect(isoWeekdayOfDate("2026-11-08")).toBe(7);
    });
    it("date line: 09:00 in Auckland on Monday is Sunday 09:00 in Pago Pago", () => {
        const t = wallToUtc("2026-11-02", 9 * H, "Pacific/Auckland");
        expect(presentInstant(t, "Pacific/Auckland")).toMatchObject({ date: "2026-11-02", time: "09:00", weekday: "Mon", offset_minutes: 13 * 60 });
        expect(presentInstant(t, "Pacific/Pago_Pago")).toMatchObject({ date: "2026-11-01", time: "09:00", weekday: "Sun", offset_minutes: -11 * 60 });
        expect(presentInstant(t, "Pacific/Kiritimati")).toMatchObject({ date: "2026-11-02", time: "10:00", offset_minutes: 14 * 60 }); // UTC+14, one hour ahead of Auckland
    });
    it("US and EU change clocks on different dates: the New York to Berlin gap is 6h, 5h, 6h across March 2026", () => {
        const gap = (date: string) => {
            const t = wallToUtc(date, 9 * H, "America/New_York");
            return (offsetMsAt(t, "Europe/Berlin") - offsetMsAt(t, "America/New_York")) / 3600_000;
        };
        expect(gap("2026-03-03")).toBe(6); // both on standard time
        expect(gap("2026-03-10")).toBe(5); // US already on DST, EU not yet
        expect(gap("2026-03-17")).toBe(5);
        expect(gap("2026-03-24")).toBe(5);
        expect(gap("2026-03-31")).toBe(6); // EU switched on the 29th
        // and in autumn the other way round
        expect(gap("2026-10-27")).toBe(5); // EU back on 25 Oct, US still on DST until 1 Nov
        expect(gap("2026-11-03")).toBe(6);
    });
    it("minuteOfDay and localDateOf read the wall clock of the zone", () => {
        const t = Date.UTC(2026, 10, 3, 3, 30); // 09:00 in Kolkata
        expect(minuteOfDay(t, "Asia/Kolkata")).toBe(540);
        expect(localDateOf(Date.UTC(2026, 10, 3, 23, 30), "Asia/Kolkata")).toBe("2026-11-04");
    });
});
