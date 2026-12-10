/** Period bounds in the viewer's time zone: DST days, half hour and 45 minute zones, nonexistent midnight, validation. */
import { describe, expect, it } from "vitest";
import { localDate, periodBounds } from "../services/funnel/period.js";

const iso = (d: Date) => d.toISOString();
const bounds = (from: string, to: string, tz: string) => {
    const b = periodBounds(from, to, tz);
    return [iso(b.from), iso(b.to), b.days] as const;
};

describe("periodBounds", () => {
    it("Europe/Berlin: the 25 hour day when the clocks go back (Sunday 2026-10-25)", () => {
        expect(bounds("2026-10-25", "2026-10-25", "Europe/Berlin")).toEqual(["2026-10-24T22:00:00.000Z", "2026-10-25T23:00:00.000Z", 1]);
    });
    it("Europe/Berlin: the 23 hour day when the clocks go forward (Sunday 2027-03-28)", () => {
        expect(bounds("2027-03-28", "2027-03-28", "Europe/Berlin")).toEqual(["2027-03-27T23:00:00.000Z", "2027-03-28T22:00:00.000Z", 1]);
    });
    it("Europe/Berlin: a month across the change keeps local midnights (31 days)", () => {
        expect(bounds("2026-10-01", "2026-10-31", "Europe/Berlin")).toEqual(["2026-09-30T22:00:00.000Z", "2026-10-31T23:00:00.000Z", 31]);
    });
    it("America/Los_Angeles: 25 hour day 2026-11-01 and 23 hour day 2027-03-14", () => {
        expect(bounds("2026-11-01", "2026-11-01", "America/Los_Angeles")).toEqual(["2026-11-01T07:00:00.000Z", "2026-11-02T08:00:00.000Z", 1]);
        expect(bounds("2027-03-14", "2027-03-14", "America/Los_Angeles")).toEqual(["2027-03-14T08:00:00.000Z", "2027-03-15T07:00:00.000Z", 1]);
    });
    it("Asia/Kolkata (+5:30) and Asia/Kathmandu (+5:45) start on their own local midnight", () => {
        expect(bounds("2026-10-10", "2026-10-10", "Asia/Kolkata")).toEqual(["2026-10-09T18:30:00.000Z", "2026-10-10T18:30:00.000Z", 1]);
        expect(bounds("2026-10-10", "2026-10-10", "Asia/Kathmandu")).toEqual(["2026-10-09T18:15:00.000Z", "2026-10-10T18:15:00.000Z", 1]);
    });
    it("Australia/Adelaide: the 23 hour day on 2026-10-04 (southern hemisphere, half hour zone)", () => {
        expect(bounds("2026-10-04", "2026-10-04", "Australia/Adelaide")).toEqual(["2026-10-03T14:30:00.000Z", "2026-10-04T13:30:00.000Z", 1]);
    });
    it("a local midnight that does not exist starts at the first instant after the jump (Africa/Cairo, 2026-04-24)", () => {
        const [from] = bounds("2026-04-24", "2026-04-24", "Africa/Cairo");
        expect(from).toBe("2026-04-23T22:00:00.000Z");
    });
    it("UTC and an event at 23:30 local on a boundary land in the right day", () => {
        const b = periodBounds("2026-10-24", "2026-10-24", "Europe/Berlin");
        const lateLocal = new Date("2026-10-24T21:30:00.000Z"); // 23:30 CEST on the 24th
        const earlyNext = new Date("2026-10-24T22:30:00.000Z"); // 00:30 CEST on the 25th
        expect(lateLocal >= b.from && lateLocal < b.to).toBe(true);
        expect(earlyNext >= b.to).toBe(true);
    });
    it("counts local calendar days, not 24 hour blocks", () => {
        expect(periodBounds("2026-10-24", "2026-10-26", "Europe/Berlin").days).toBe(3);
    });
    it("rejects bad input with a plain message", () => {
        expect(() => periodBounds("2026-13-01", "2026-13-02", "UTC")).toThrow(/not a real date/);
        expect(() => periodBounds("2026-02-30", "2026-03-01", "UTC")).toThrow(/not a real date/);
        expect(() => periodBounds("26-1-1", "2026-03-01", "UTC")).toThrow(/like 2026-10-31/);
        expect(() => periodBounds("2026-03-02", "2026-03-01", "UTC")).toThrow(/must not be after/);
        expect(() => periodBounds("2026-03-01", "2026-03-02", "Mars/Base")).toThrow(/IANA/);
        expect(() => periodBounds("2020-01-01", "2026-03-02", "UTC")).toThrow(/at most/);
    });
    it("localDate reads the viewer's day", () => {
        expect(localDate(new Date("2026-10-24T22:30:00.000Z"), "Europe/Berlin")).toBe("2026-10-25");
        expect(localDate(new Date("2026-10-24T22:30:00.000Z"), "America/Los_Angeles")).toBe("2026-10-24");
    });
});
