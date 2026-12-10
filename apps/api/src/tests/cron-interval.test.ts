import { describe, expect, it } from "vitest";
import { cronIntervalMinutes } from "../lib/cron-interval.js";
import { CRON_JOB_DEFINITIONS } from "../queues/cron-definitions.js";

describe("cronIntervalMinutes", () => {
    it("reads the shapes this app uses", () => {
        expect(cronIntervalMinutes("*/5 * * * *")).toBe(5);
        expect(cronIntervalMinutes("*/7 * * * *")).toBe(7);
        expect(cronIntervalMinutes("15 * * * *")).toBe(60);
        expect(cronIntervalMinutes("0 */6 * * *")).toBe(360);
        expect(cronIntervalMinutes("0 3 * * *")).toBe(1440);
        expect(cronIntervalMinutes("30 3 * * 1")).toBe(10080);
        expect(cronIntervalMinutes("0 4 1 * *")).toBe(43200);
        expect(cronIntervalMinutes("* * * * *")).toBe(1);
    });
    it("is null for anything else, so a check that needs an interval skips that job", () => {
        for (const odd of ["", "garbage", "*/5 * * *", "1,2,3 * * * *", "0 9-17 * * 1-5", undefined as any, null as any]) expect(cronIntervalMinutes(odd), String(odd)).toBeNull();
    });
    it("understands most of the real cron definitions", () => {
        const known = CRON_JOB_DEFINITIONS.filter((c) => cronIntervalMinutes(c.pattern) !== null).length;
        expect(known / CRON_JOB_DEFINITIONS.length).toBeGreaterThan(0.85);
    });
});
