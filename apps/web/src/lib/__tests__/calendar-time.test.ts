import { describe, expect, it } from "vitest";
import {
  addDays, addMonths, canonicalZone, clockShiftMinutes, clockToMinute, dayBounds, formatClock, formatDayShort, formatInstant, formatOffset, isValidTimeZone, listTimeZones, localDateOf,
  minuteToClock, monthGrid, offsetMinutes, partsInZone, startOfWeek, wallMinuteOn, wallToUtc, weekDates, weekdayOf, zoneAbbreviation, zoneLabel,
} from "../calendar-time";

const iso = (ms: number) => new Date(ms).toISOString();

describe("offsets and wall clocks", () => {
  it("reads the wall clock of an instant in a zone, including half-hour and 45 minute zones", () => {
    const t = Date.parse("2026-11-05T10:00:00Z");
    expect(partsInZone(t, "Europe/Berlin")).toMatchObject({ hour: 11, minute: 0, day: 5 });
    expect(partsInZone(t, "Asia/Kolkata")).toMatchObject({ hour: 15, minute: 30 });
    expect(partsInZone(t, "Asia/Kathmandu")).toMatchObject({ hour: 15, minute: 45 });
    expect(partsInZone(t, "Australia/Adelaide")).toMatchObject({ hour: 20, minute: 30 });
    expect(offsetMinutes(t, "Asia/Kolkata")).toBe(330);
    expect(offsetMinutes(t, "America/New_York")).toBe(-300);
    expect(offsetMinutes(Date.parse("2026-07-05T10:00:00Z"), "America/New_York")).toBe(-240);
  });

  it("knows the weekday and local date across the date line", () => {
    const t = Date.parse("2026-11-04T22:00:00Z"); // Wed 22:00 UTC
    expect(localDateOf(t, "Pacific/Auckland")).toBe("2026-11-05");
    expect(localDateOf(t, "America/Los_Angeles")).toBe("2026-11-04");
    expect(weekdayOf("2026-11-05")).toBe(4);
    expect(partsInZone(t, "Pacific/Auckland").weekday).toBe(4);
  });
});

describe("wallToUtc and day bounds on DST days (Europe/Berlin)", () => {
  it("a normal day round trips", () => {
    expect(iso(wallToUtc("2026-11-05", 9 * 60, "Europe/Berlin"))).toBe("2026-11-05T08:00:00.000Z");
    expect(iso(wallToUtc("2026-07-05", 9 * 60, "Europe/Berlin"))).toBe("2026-07-05T07:00:00.000Z");
  });

  it("spring forward 2026-03-29: 02:30 does not exist and moves forward; the day is 23 hours", () => {
    expect(iso(wallToUtc("2026-03-29", 2 * 60 + 30, "Europe/Berlin"))).toBe("2026-03-29T01:30:00.000Z"); // 03:30 CEST
    expect(partsInZone(wallToUtc("2026-03-29", 2 * 60 + 30, "Europe/Berlin"), "Europe/Berlin").hour).toBe(3);
    const { start, end } = dayBounds("2026-03-29", "Europe/Berlin");
    expect(iso(start)).toBe("2026-03-28T23:00:00.000Z");
    expect(iso(end)).toBe("2026-03-29T22:00:00.000Z");
    expect((end - start) / 3_600_000).toBe(23);
    expect(clockShiftMinutes("2026-03-29", "Europe/Berlin")).toBe(60);
  });

  it("fall back 2026-10-25: 02:30 happens twice and takes the earlier one; the day is 25 hours", () => {
    expect(iso(wallToUtc("2026-10-25", 2 * 60 + 30, "Europe/Berlin"))).toBe("2026-10-25T00:30:00.000Z"); // 02:30 CEST
    const { start, end } = dayBounds("2026-10-25", "Europe/Berlin");
    expect((end - start) / 3_600_000).toBe(25);
    expect(clockShiftMinutes("2026-10-25", "Europe/Berlin")).toBe(-60);
  });

  it("an ordinary day and a half-hour zone have no clock change", () => {
    expect(clockShiftMinutes("2026-11-05", "Europe/Berlin")).toBe(0);
    expect(clockShiftMinutes("2026-03-29", "Asia/Kolkata")).toBe(0);
    expect(dayBounds("2026-11-05", "Asia/Kolkata").end - dayBounds("2026-11-05", "Asia/Kolkata").start).toBe(86_400_000);
  });

  it("Lord Howe (30 minute DST) and Adelaide change by their own amounts", () => {
    expect(Math.abs(clockShiftMinutes("2026-10-04", "Australia/Lord_Howe"))).toBe(30);
    expect(clockShiftMinutes("2026-10-04", "Australia/Adelaide")).toBe(60);
  });

  it("wall minutes clip to the day: a meeting across midnight spans both days", () => {
    const s = Date.parse("2026-11-05T22:30:00Z"); // 23:30 Berlin
    expect(wallMinuteOn(s, "2026-11-05", "Europe/Berlin")).toBe(23 * 60 + 30);
    expect(wallMinuteOn(s + 3_600_000, "2026-11-05", "Europe/Berlin")).toBe(1440);
    expect(wallMinuteOn(s + 3_600_000, "2026-11-06", "Europe/Berlin")).toBe(30);
    expect(wallMinuteOn(s - 86_400_000, "2026-11-05", "Europe/Berlin")).toBe(0);
  });

  it("wall minutes on the fall back day count the repeated hour at the same wall time", () => {
    const first = Date.parse("2026-10-25T00:30:00Z"); // 02:30 CEST
    const second = Date.parse("2026-10-25T01:30:00Z"); // 02:30 CET
    expect(wallMinuteOn(first, "2026-10-25", "Europe/Berlin")).toBe(150);
    expect(wallMinuteOn(second, "2026-10-25", "Europe/Berlin")).toBe(150);
  });
});

describe("calendar grids", () => {
  it("the month grid has 42 days starting on a Monday and contains the whole month", () => {
    const g = monthGrid("2026-11-15");
    expect(g).toHaveLength(42);
    expect(weekdayOf(g[0])).toBe(1);
    expect(g[0]).toBe("2026-10-26");
    expect(g).toContain("2026-11-30");
    expect(g[41]).toBe("2026-12-06");
    expect(monthGrid("2026-11-15", 7)[0]).toBe("2026-11-01");
  });

  it("week dates run Monday to Sunday and addDays and addMonths cross boundaries", () => {
    expect(weekDates("2026-11-05")).toEqual(["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08"]);
    expect(startOfWeek("2026-11-08")).toBe("2026-11-02");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-01");
    expect(addMonths("2026-01-31", -1)).toBe("2025-12-01");
  });
});

describe("zones and labels", () => {
  it("accepts IANA ids and rejects offsets and junk", () => {
    expect(isValidTimeZone("Europe/Berlin")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
    expect(isValidTimeZone("+05:30")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone(5)).toBe(false);
  });

  it("the picker list has current names only: Kolkata not Calcutta, no Etc/ ids, UTC present, sorted", () => {
    const zones = listTimeZones();
    expect(zones).toContain("Asia/Kolkata");
    expect(zones).toContain("Europe/Berlin");
    expect(zones).toContain("UTC");
    expect(zones).not.toContain("Asia/Calcutta");
    expect(zones.some((z) => z.startsWith("Etc/"))).toBe(false);
    expect(zones.some((z) => /^GMT[+-]/.test(z))).toBe(false);
    expect([...zones].sort((a, b) => a.localeCompare(b))).toEqual(zones);
    expect(canonicalZone("Asia/Calcutta")).toBe("Asia/Kolkata");
  });

  it("labels carry the abbreviation and the offset, never an offset alone", () => {
    const winter = Date.parse("2026-11-05T10:00:00Z");
    const summer = Date.parse("2026-07-05T10:00:00Z");
    expect(zoneLabel("Europe/Berlin", winter)).toBe("Europe/Berlin (CET, UTC+1)");
    expect(zoneLabel("Europe/Berlin", summer)).toBe("Europe/Berlin (CEST, UTC+2)");
    expect(zoneLabel("Asia/Kolkata", winter)).toBe("Asia/Kolkata (UTC+5:30)");
    expect(zoneLabel("America/St_Johns", winter)).toBe("America/St Johns (UTC-3:30)");
    expect(zoneLabel("UTC", winter)).toBe("UTC");
    expect(formatOffset(-240)).toBe("UTC-4");
    expect(formatOffset(345)).toBe("UTC+5:45");
    expect(zoneAbbreviation(winter, "Europe/Berlin")).toBe("CET");
  });

  it("formats instants with weekday and day number so a wrong month is obvious", () => {
    const t = Date.parse("2026-11-04T13:00:00Z");
    expect(formatInstant(t, "Europe/Berlin")).toBe("Wed 4 Nov, 14:00 CET");
    expect(formatInstant(t, "Asia/Kolkata", { withZone: false })).toBe("Wed 4 Nov, 18:30");
    expect(formatClock(t, "America/New_York", true)).toBe("8:00 AM");
    expect(formatClock(Date.parse("2026-11-04T23:05:00Z"), "UTC", true)).toBe("11:05 PM");
    expect(formatDayShort("2026-11-04")).toBe("Wed 4 Nov");
  });

  it("converts clock text and minutes both ways", () => {
    expect(clockToMinute("09:30")).toBe(570);
    expect(clockToMinute("9:30")).toBe(570);
    expect(clockToMinute("24:00")).toBe(1440);
    expect(clockToMinute("24:30")).toBeNull();
    expect(clockToMinute("25:00")).toBeNull();
    expect(clockToMinute("9:60")).toBeNull();
    expect(clockToMinute("nine")).toBeNull();
    expect(minuteToClock(570)).toBe("09:30");
    expect(minuteToClock(1440)).toBe("24:00");
  });
});
