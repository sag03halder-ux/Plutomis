import { describe, it, expect } from "vitest";
import { fmt, tzOffsetMinutes, wallClockToInstant } from "../schedule-time";

describe("fmt", () => {
  const d = new Date(2026, 9, 29, 15, 5); // Thu 29 Oct 2026 3:05 PM, local

  it("formats every pattern the scheduler uses", () => {
    // These used to print "10M 29, 2026", "10MM 2026", "ThuE, 10M 29" and a literal "h:mm".
    expect(fmt(d, "MMM d, yyyy")).toBe("Oct 29, 2026");
    expect(fmt(d, "MMMM yyyy")).toBe("October 2026");
    expect(fmt(d, "EEEE, MMM d")).toBe("Thursday, Oct 29");
    expect(fmt(d, "h:mm a")).toBe("3:05 PM");
    expect(fmt(d, "d")).toBe("29");
    expect(fmt(d, "yyyy-MM-dd")).toBe("2026-10-29");
  });

  it("pads single-digit days and months in sortable keys", () => {
    expect(fmt(new Date(2026, 0, 5, 9, 0), "yyyy-MM-dd")).toBe("2026-01-05");
    expect(fmt(new Date(2026, 0, 5, 0, 7), "h:mm a")).toBe("12:07 AM");
  });
});

describe("wallClockToInstant", () => {
  const day = new Date(2026, 9, 29); // only the calendar day is used

  it("reads the time on the chosen timezone's clock, not the browser's", () => {
    // 9:00 in Mumbai (UTC+05:30) is 03:30 UTC wherever the browser is.
    expect(wallClockToInstant(day, "09:00", "UTC+05:30").toISOString()).toBe("2026-10-29T03:30:00.000Z");
    expect(wallClockToInstant(day, "09:00", "UTC-05:00").toISOString()).toBe("2026-10-29T14:00:00.000Z");
    expect(wallClockToInstant(day, "09:00", "UTC+00:00").toISOString()).toBe("2026-10-29T09:00:00.000Z");
  });

  it("crosses midnight correctly", () => {
    expect(wallClockToInstant(day, "01:00", "UTC+05:30").toISOString()).toBe("2026-10-28T19:30:00.000Z");
  });

  it("parses offsets and ignores junk", () => {
    expect(tzOffsetMinutes("UTC+05:30")).toBe(330);
    expect(tzOffsetMinutes("UTC-08:00")).toBe(-480);
    expect(tzOffsetMinutes("Europe/Paris")).toBe(0);
  });
});
