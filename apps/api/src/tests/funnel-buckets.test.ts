/** Trend buckets, previous period and statistics: DST days, half hour zones, week and month edges, percentiles, small samples. */
import { describe, expect, it } from "vitest";
import { bucketBounds, previousPeriod, shiftDate } from "../services/funnel/period.js";
import { defaultTrendPeriod } from "../services/funnel/trend.service.js";
import { percentile, summarizeDurations, wilson } from "../services/funnel/stats.js";
import { bestGroup, slowestStep } from "../services/funnel/insights.js";

const iso = (d: Date) => d.toISOString();
const hours = (b: { start: Date; end: Date }) => (b.end.getTime() - b.start.getTime()) / 3_600_000;

describe("bucketBounds: day", () => {
    it("Europe/Amsterdam across the fall back: three local days, the middle one has 25 hours", () => {
        const b = bucketBounds("2026-10-24", "2026-10-26", "Europe/Amsterdam", "day");
        expect(b.map((x) => x.label)).toEqual(["2026-10-24", "2026-10-25", "2026-10-26"]);
        expect(b.map(hours)).toEqual([24, 25, 24]);
        expect(iso(b[1]!.start)).toBe("2026-10-24T22:00:00.000Z");
        expect(iso(b[1]!.end)).toBe("2026-10-25T23:00:00.000Z");
    });
    it("Europe/Amsterdam spring forward 2027-03-28 has 23 hours", () => {
        const b = bucketBounds("2027-03-27", "2027-03-29", "Europe/Amsterdam", "day");
        expect(b.map(hours)).toEqual([24, 23, 24]);
    });
    it("America/New_York: 25 hours on 2026-11-01 and 23 on 2027-03-14", () => {
        expect(bucketBounds("2026-11-01", "2026-11-01", "America/New_York", "day").map(hours)).toEqual([25]);
        expect(bucketBounds("2027-03-14", "2027-03-14", "America/New_York", "day").map(hours)).toEqual([23]);
    });
    it("half hour and 45 minute zones start on their own local midnight", () => {
        expect(iso(bucketBounds("2026-10-10", "2026-10-10", "Asia/Kolkata", "day")[0]!.start)).toBe("2026-10-09T18:30:00.000Z");
        expect(iso(bucketBounds("2026-10-10", "2026-10-10", "Asia/Kathmandu", "day")[0]!.start)).toBe("2026-10-09T18:15:00.000Z");
    });
    it("Australia/Adelaide, southern hemisphere: 23 hours on 2026-10-04", () => {
        const [b] = bucketBounds("2026-10-04", "2026-10-04", "Australia/Adelaide", "day");
        expect(hours(b!)).toBe(23);
        expect(iso(b!.start)).toBe("2026-10-03T14:30:00.000Z");
    });
    it("the number of day buckets equals the number of local days, and buckets tile the period without gaps", () => {
        for (const tz of ["Europe/Amsterdam", "Asia/Kolkata", "America/New_York", "Australia/Adelaide", "Pacific/Auckland"]) {
            const b = bucketBounds("2026-09-01", "2026-12-15", tz, "day");
            expect(b).toHaveLength(106);
            for (let i = 1; i < b.length; i++) expect(b[i]!.start.getTime()).toBe(b[i - 1]!.end.getTime());
        }
    });
});

describe("bucketBounds: week and month", () => {
    it("weeks start on Monday and a full week across the fall back has 169 hours", () => {
        const b = bucketBounds("2026-10-19", "2026-11-01", "Europe/Amsterdam", "week");
        expect(b.map((x) => x.label)).toEqual(["2026-10-19", "2026-10-26"]);
        expect(b.map(hours)).toEqual([169, 168]);
        expect(b.every((x) => !x.partial)).toBe(true);
    });
    it("a period that starts mid week or ends mid week has partial first and last buckets", () => {
        const b = bucketBounds("2026-10-21", "2026-10-28", "Europe/Amsterdam", "week");
        expect(b.map((x) => [x.label, x.days, x.partial])).toEqual([["2026-10-21", 5, true], ["2026-10-26", 3, true]]);
    });
    it("months are calendar months in the local zone, the edges are partial", () => {
        const b = bucketBounds("2026-09-15", "2026-11-10", "Europe/Amsterdam", "month");
        expect(b.map((x) => [x.label, x.days, x.partial])).toEqual([["2026-09-15", 16, true], ["2026-10-01", 31, false], ["2026-11-01", 10, true]]);
        expect(hours(b[1]!)).toBe(31 * 24 + 1);
    });
    it("Kolkata weeks and a southern hemisphere month keep their local boundaries", () => {
        const w = bucketBounds("2026-10-05", "2026-10-11", "Asia/Kolkata", "week");
        expect(w).toHaveLength(1);
        expect(iso(w[0]!.start)).toBe("2026-10-04T18:30:00.000Z");
        expect(iso(w[0]!.end)).toBe("2026-10-11T18:30:00.000Z");
        const m = bucketBounds("2026-10-01", "2026-10-31", "Australia/Adelaide", "month");
        expect(iso(m[0]!.start)).toBe("2026-09-30T14:30:00.000Z");
        expect(iso(m[0]!.end)).toBe("2026-10-31T13:30:00.000Z");
    });
    it("refuses an unknown zone, a bad bucket and too many buckets", () => {
        expect(() => bucketBounds("2026-10-01", "2026-10-02", "Mars/Base", "day")).toThrow(/IANA/);
        expect(() => bucketBounds("2026-10-01", "2026-10-02", "UTC", "hour" as any)).toThrow(/bucket/);
        expect(() => bucketBounds("2025-01-01", "2026-10-02", "UTC", "day")).toThrow(/more than 400/);
    });
});

describe("previous period and defaults", () => {
    it("the previous period has the same number of local days and ends the day before", () => {
        expect(previousPeriod("2026-10-01", "2026-10-31")).toEqual({ from: "2026-08-31", to: "2026-09-30" });
        expect(previousPeriod("2026-10-25", "2026-10-25")).toEqual({ from: "2026-10-24", to: "2026-10-24" });
        expect(previousPeriod("2028-03-01", "2028-03-01")).toEqual({ from: "2028-02-29", to: "2028-02-29" });
        expect(previousPeriod("2026-01-01", "2026-01-30")).toEqual({ from: "2025-12-02", to: "2025-12-31" });
        expect(shiftDate("2026-03-01", -1)).toBe("2026-02-28");
    });
    it("the default trend periods end today in the viewer's zone", () => {
        const now = new Date("2026-11-01T23:30:00Z"); // already Monday 2026-11-02 in Amsterdam
        expect(defaultTrendPeriod("day", "Europe/Amsterdam", now)).toEqual({ from: "2026-10-04", to: "2026-11-02" });
        expect(defaultTrendPeriod("week", "UTC", now)).toEqual({ from: "2026-08-10", to: "2026-11-01" });
        expect(defaultTrendPeriod("month", "UTC", new Date("2026-01-15T12:00:00Z"))).toEqual({ from: "2025-02-01", to: "2026-01-15" });
    });
});

describe("statistics", () => {
    it("percentile interpolates between ranks and handles one and no values", () => {
        expect(percentile([], 0.5)).toBeNull();
        expect(percentile([7], 0.75)).toBe(7);
        expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
        expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3);
        expect(percentile([10, 20, 30, 40, 50], 0.75)).toBe(40);
        expect(percentile([1, 2, 3, 4], 0.75)).toBe(3.25);
        expect(percentile([1, 2, 3], 2)).toBe(3);
    });
    it("summaries: nothing under 5, directional under 20, bad values dropped", () => {
        expect(summarizeDurations([])).toEqual({ n: 0, median_seconds: null, p75_seconds: null, directional: true, counts_only: true });
        expect(summarizeDurations([60, 120, 30, 90])).toMatchObject({ n: 4, median_seconds: null, counts_only: true });
        const s = summarizeDurations([10, 50, 30, 20, 40, -5, Number.NaN]);
        expect(s).toMatchObject({ n: 5, median_seconds: 30, p75_seconds: 40, directional: true, counts_only: false });
        const big = summarizeDurations(Array.from({ length: 20 }, (_, i) => i + 1));
        expect(big).toMatchObject({ n: 20, median_seconds: 10.5, directional: false });
    });
    it("wilson interval: none for no trials, wider for fewer trials, within 0..1", () => {
        expect(wilson(0, 0)).toBeNull();
        const a = wilson(50, 100)!;
        const b = wilson(5, 10)!;
        expect(a.high - a.low).toBeLessThan(b.high - b.low);
        expect(a.low).toBeCloseTo(0.404, 2);
        expect(a.high).toBeCloseTo(0.596, 2);
        expect(wilson(0, 10)!.low).toBe(0);
        expect(wilson(10, 10)!.high).toBe(1);
    });
});

describe("slowest step", () => {
    const step = (from: string, to: string, n: number, median: number | null) => ({ from, to, from_label: from, to_label: to, n, median_seconds: median, p75_seconds: median === null ? null : median * 1.5 });
    it("never picks the queue step, needs 5 leads, prefers 20 or more, and says who is waited for", () => {
        const s = slowestStep([step("added", "profile_viewed", 500, 900_000), step("profile_viewed", "request_sent", 400, 3_600), step("request_sent", "accepted", 300, 200_000), step("accepted", "first_message", 100, 90_000)]);
        expect(s).toMatchObject({ from_stage: "request_sent", to_stage: "accepted", median_seconds: 200_000, n: 300, directional: false, waits_on: "lead" });
        const small = slowestStep([step("accepted", "first_message", 6, 500_000), step("first_message", "replied", 40, 10_000)]);
        expect(small).toMatchObject({ to_stage: "replied", directional: false });
        const onlySmall = slowestStep([step("accepted", "first_message", 6, 500_000), step("first_message", "replied", 9, 700_000)]);
        expect(onlySmall).toMatchObject({ to_stage: "replied", directional: true, n: 9 });
        expect(slowestStep([step("accepted", "first_message", 4, null)])).toBeNull();
        expect(slowestStep([step("added", "profile_viewed", 50, 5)])).toBeNull();
    });
});

describe("best group", () => {
    const g = (id: string | null, label: string, k: number, n: number) => ({ id, label, numerator: k, denominator: n });
    it("claims nothing with fewer than two comparable groups or an all zero field", () => {
        expect(bestGroup([g("a", "A", 5, 10)], "campaign")).toBeNull();
        expect(bestGroup([g("a", "A", 5, 10), g("b", "B", 1, 4)], "campaign")).toBeNull();
        expect(bestGroup([g("a", "A", 0, 50), g("b", "B", 0, 60)], "campaign")).toBeNull();
        expect(bestGroup([g(null, "Other", 9, 10), g("a", "A", 5, 10)], "campaign")).toBeNull();
    });
    it("is clear only when both samples are 20 or more and the intervals do not overlap", () => {
        const clear = bestGroup([g("a", "A", 60, 100), g("b", "B", 20, 100), g("c", "C", 1, 5)], "campaign")!;
        expect(clear).toMatchObject({ id: "a", clear: true, directional: false, runner_up: { label: "B" } });
        const close = bestGroup([g("a", "A", 46, 100), g("b", "B", 40, 100)], "campaign")!;
        expect(close).toMatchObject({ id: "a", clear: false, directional: false });
        const small = bestGroup([g("a", "A", 8, 10), g("b", "B", 3, 10)], "lead_sheet")!;
        expect(small).toMatchObject({ id: "a", clear: false, directional: true, dimension: "lead_sheet" });
    });
});
