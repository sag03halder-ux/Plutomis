import { describe, expect, it } from "vitest";
import { sampleSlots } from "../booking-sample-slots";
import { localDateOf, weekdayOf } from "../calendar-time";

const range = { from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" };
const now = Date.parse("2026-11-03T09:00:00Z");

describe("sampleSlots", () => {
  it("makes weekday times inside 09:00 to 17:00 in the viewer's zone, none in the past", () => {
    const slots = sampleSlots(range, "Europe/Berlin", 30, now);
    expect(slots.length).toBeGreaterThan(40);
    for (const s of slots) {
      const ms = Date.parse(s.starts_at);
      expect(ms).toBeGreaterThan(now);
      expect(weekdayOf(localDateOf(ms, "Europe/Berlin"))).toBeLessThanOrEqual(5);
      const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", hourCycle: "h23" }).format(ms));
      expect(hour).toBeGreaterThanOrEqual(9);
      expect(hour).toBeLessThan(17);
      expect(Date.parse(s.ends_at) - ms).toBe(30 * 60_000);
      expect(s.slot_token.startsWith("sample-")).toBe(true);
    }
  });
  it("is the same every time and never contains a duplicate", () => {
    const a = sampleSlots(range, "Asia/Kolkata", 60, now);
    const b = sampleSlots(range, "Asia/Kolkata", 60, now);
    expect(a).toEqual(b);
    expect(new Set(a.map((s) => s.starts_at)).size).toBe(a.length);
  });
  it("stays inside the asked range", () => {
    const slots = sampleSlots({ from: "2026-11-10T00:00:00Z", to: "2026-11-12T00:00:00Z" }, "UTC", 30, now);
    expect(slots.every((s) => s.starts_at >= "2026-11-10" && s.starts_at < "2026-11-12")).toBe(true);
  });
});
