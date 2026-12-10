import { describe, expect, it } from "vitest";
import { groupSlotsByDate, isLinkToken, monthCells, monthRange, monthStart, publicErrorMessage } from "../public-booking";

describe("isLinkToken", () => {
  it("tells lead links from slugs", () => {
    expect(isLinkToken("bkl_" + "a".repeat(43))).toBe(true);
    expect(isLinkToken("ana-silva")).toBe(false);
    expect(isLinkToken("bkl_short")).toBe(false);
    expect(isLinkToken("bkl-" + "a".repeat(43))).toBe(false);
  });
});

describe("monthRange", () => {
  const now = Date.parse("2026-11-05T10:00:00Z");
  it("starts at now for the current month and at local midnight for later months", () => {
    expect(monthRange("2026-11-05", "Europe/Berlin", now)).toEqual({ from: "2026-11-05T10:00:00.000Z", to: "2026-11-30T23:00:00.000Z" });
    expect(monthRange("2026-12-01", "Europe/Berlin", now)).toEqual({ from: "2026-11-30T23:00:00.000Z", to: "2026-12-31T23:00:00.000Z" });
  });
  it("is null for a month that is over", () => {
    expect(monthRange("2026-10-10", "Europe/Berlin", now)).toBeNull();
  });
  it("a March month in Berlin is one hour shorter than 31 days (spring forward) and stays under the 45 day cap", () => {
    const r = monthRange("2026-03-01", "Europe/Berlin", Date.parse("2026-02-01T00:00:00Z"))!;
    expect((Date.parse(r.to) - Date.parse(r.from)) / 3_600_000).toBe(31 * 24 - 1);
    expect((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000).toBeLessThan(45);
  });
  it("uses the visitor's zone for the month edges: Auckland's December begins the day before in UTC", () => {
    const r = monthRange("2026-12-15", "Pacific/Auckland", Date.parse("2026-11-01T00:00:00Z"))!;
    expect(r.from).toBe("2026-11-30T11:00:00.000Z");
  });
  it("month start", () => {
    expect(monthStart("2026-11-17")).toBe("2026-11-01");
  });
});

describe("groupSlotsByDate", () => {
  const slots = [{ starts_at: "2026-11-05T23:30:00Z" }, { starts_at: "2026-11-05T09:00:00Z" }, { starts_at: "2026-11-06T08:00:00Z" }];
  it("groups into the visitor's local days in time order", () => {
    const berlin = groupSlotsByDate(slots, "Europe/Berlin");
    expect([...berlin.keys()]).toEqual(["2026-11-05", "2026-11-06"]);
    expect(berlin.get("2026-11-06")!.map((s) => s.starts_at)).toEqual(["2026-11-05T23:30:00Z", "2026-11-06T08:00:00Z"]);
  });
  it("the same slots fall on different days for a visitor across the date line", () => {
    const la = groupSlotsByDate(slots, "America/Los_Angeles");
    expect([...la.keys()]).toEqual(["2026-11-05", "2026-11-06"]);
    expect(la.get("2026-11-05")!).toHaveLength(2);
    const nz = groupSlotsByDate(slots, "Pacific/Auckland");
    // Auckland is UTC+13 in November: 09:00Z is 22:00 on the 5th, 23:30Z is 12:30 on the 6th
    expect([...nz.keys()]).toEqual(["2026-11-05", "2026-11-06"]);
    expect(nz.get("2026-11-05")!).toHaveLength(1);
    expect(nz.get("2026-11-06")!).toHaveLength(2);
  });
  it("a half-hour zone puts 09:00 UTC at 14:30 on the same day", () => {
    expect([...groupSlotsByDate([{ starts_at: "2026-11-05T20:00:00Z" }], "Asia/Kolkata").keys()]).toEqual(["2026-11-06"]);
  });
});

describe("monthCells", () => {
  it("marks the days that have times and the days outside the month", () => {
    const cells = monthCells("2026-11-05", new Set(["2026-11-05", "2026-11-12"]));
    expect(cells).toHaveLength(42);
    expect(cells.find((c) => c.date === "2026-11-12")).toMatchObject({ inMonth: true, available: true });
    expect(cells.find((c) => c.date === "2026-11-06")).toMatchObject({ inMonth: true, available: false });
    expect(cells[0]).toMatchObject({ date: "2026-10-26", inMonth: false });
  });
});

describe("publicErrorMessage", () => {
  it("is calm and never shows internals", () => {
    expect(publicErrorMessage({ status: 404, code: "not_found", message: "Link not found" })).toBe("This link is not valid.");
    expect(publicErrorMessage({ status: 409, code: "slot_unavailable", message: "x" })).toMatch(/just taken/);
    expect(publicErrorMessage({ status: 409, code: "reschedule_limit", message: "x" })).toMatch(/moved twice/);
    expect(publicErrorMessage({ status: 429, code: "too_many_bookings", message: "x" })).toMatch(/tomorrow/);
    expect(publicErrorMessage({ status: 429, code: null, message: "x" })).toMatch(/minute/);
    expect(publicErrorMessage({ status: 0, code: "network", message: "x" })).toMatch(/connection/);
    expect(publicErrorMessage({ status: 500, code: null, message: "boom stack" })).not.toMatch(/boom/);
  });
});
