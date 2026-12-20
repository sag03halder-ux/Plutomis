/**
 * The limit registry (packages/shared-constants/src/limits.ts) and the one daily-budget function built on it.
 * Ranges are the ones the sitev2 controls already have: weekly 10 to 200, feed and comment limits 1 to 14.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { LIMITS, checkLimit, clampLimit, dailyFromWeekly, isWithinLimit, resolveLimit } from "@plutomis/shared-constants";
import type { LimitKey } from "@plutomis/shared-constants";

vi.mock("@plutomis/db", () => ({ execute: vi.fn() }));

import { effectiveDaily, effectiveFeedDailyLimit } from "../lib/daily-metrics.js";

const KEYS = Object.keys(LIMITS) as LimitKey[];

describe("registry values", () => {
    it("holds exactly the ranges the UI already has", () => {
        expect(LIMITS["linkedin.weekly_connection_limit"]).toMatchObject({ min: 10, max: 200, default: 100 });
        expect(LIMITS["linkedin.weekly_message_limit"]).toMatchObject({ min: 10, max: 200, default: 100 });
        expect(LIMITS["linkedin.weekly_inmail_limit"]).toMatchObject({ min: 10, max: 200, default: 100 });
        expect(LIMITS["feed.daily_interaction_limit"]).toMatchObject({ min: 1, max: 14, default: 10 });
        expect(LIMITS["content.daily_comment_limit"]).toMatchObject({ min: 1, max: 14, default: 10 });
    });
});

describe.each(KEYS)("%s", (key) => {
    const { min, max } = LIMITS[key];
    it("accepts the minimum and the maximum", () => {
        expect(isWithinLimit(key, min)).toBe(true);
        expect(isWithinLimit(key, max)).toBe(true);
        expect(checkLimit(key, max)).toBeNull();
    });
    it.each([["min-1", min - 1], ["max+1", max + 1], ["0", 0], ["negative", -10], ["1.5", 1.5], ['"100"', "100"], ["null", null], ["undefined", undefined], ["1e9", 1e9], ["NaN", NaN], ["Infinity", Infinity], ["true", true]])("rejects %s", (_n, value) => {
        expect(isWithinLimit(key, value)).toBe(false);
        expect(checkLimit(key, value, "field")).toMatchObject({ field: "field", key, min, max });
    });
    it("names the allowed range in the message", () => {
        expect(checkLimit(key, max + 1)!.message).toContain(`from ${min} to ${max}`);
    });
    it("clamps a stored value into the range and never returns something outside it", () => {
        expect(clampLimit(key, max + 1000)).toBe(max);
        expect(clampLimit(key, min - 5)).toBe(min);
        expect(clampLimit(key, 0)).toBe(min);
        expect(clampLimit(key, null)).toBe(LIMITS[key].default);
        expect(clampLimit(key, "abc")).toBe(LIMITS[key].default);
        expect(clampLimit(key, NaN)).toBe(LIMITS[key].default);
        expect(clampLimit(key, String(max))).toBe(max);
        expect(clampLimit(key, max - 0.5)).toBe(max - 1);
    });
});

describe("resolveLimit", () => {
    it("flags a value that was not used as stored", () => {
        expect(resolveLimit("linkedin.weekly_connection_limit", 100)).toEqual({ value: 100, adjusted: false, unset: false });
        expect(resolveLimit("linkedin.weekly_connection_limit", null)).toEqual({ value: 100, adjusted: false, unset: true });
        expect(resolveLimit("linkedin.weekly_connection_limit", 5000)).toEqual({ value: 200, adjusted: true, unset: false });
        expect(resolveLimit("linkedin.weekly_connection_limit", 0)).toEqual({ value: 10, adjusted: true, unset: false });
    });
});

describe("effectiveDaily (weekly to daily)", () => {
    const log = { warn: vi.fn() };
    const daily = (weekly: unknown, channel: "connection" | "message" | "inmail" = "connection") =>
        effectiveDaily({ id: "a1", weekly_connection_limit: weekly, weekly_message_limit: weekly, weekly_inmail_limit: weekly }, channel, log);

    it("is floor(weekly / 7) inside the range", () => {
        expect(daily(10)).toBe(1);
        expect(daily(100)).toBe(14);
        expect(daily(200)).toBe(28);
        expect(dailyFromWeekly(70)).toBe(10);
    });
    it("uses the default for an unset value instead of the old fallback of 20 or 10", () => {
        for (const unset of [null, undefined]) {
            expect(daily(unset, "connection")).toBe(14);
            expect(daily(unset, "message")).toBe(14);
            expect(daily(unset, "inmail")).toBe(14);
        }
        expect(log.warn).not.toHaveBeenCalled();
    });
    it("never turns 0 into 20 a day, and 1 to 6 a week into 0 a day: both clamp to the minimum (1 a day) and are logged", () => {
        for (const weekly of [0, 1, 6, -10]) {
            log.warn.mockClear();
            expect(daily(weekly)).toBe(1);
            expect(log.warn).toHaveBeenCalledTimes(1);
        }
    });
    it("clamps above the maximum and logs", () => {
        log.warn.mockClear();
        expect(daily(100000)).toBe(28);
        expect(daily(201)).toBe(28);
        expect(log.warn).toHaveBeenCalledTimes(2);
    });
    it("handles NaN and numeric strings from the driver", () => {
        expect(daily(NaN)).toBe(14);
        expect(daily("100")).toBe(14);
    });
    it("reads the column that belongs to the channel", () => {
        const account = { weekly_connection_limit: 70, weekly_message_limit: 140, weekly_inmail_limit: 10 };
        expect(effectiveDaily(account, "connection")).toBe(10);
        expect(effectiveDaily(account, "message")).toBe(20);
        expect(effectiveDaily(account, "inmail")).toBe(1);
    });
    it("falls back to the console when no logger is given", () => {
        const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
        expect(effectiveDaily({ id: "a2", weekly_message_limit: 0 }, "message")).toBe(1);
        expect(spy).toHaveBeenCalledOnce();
        spy.mockRestore();
    });
});

describe("effectiveFeedDailyLimit", () => {
    it("uses 10 when unset, keeps 1 to 14, clamps the rest instead of `|| 10`", () => {
        const log = { warn: vi.fn() };
        const limit = (v: unknown) => effectiveFeedDailyLimit({ id: "s1", daily_interaction_limit: v }, log);
        expect(limit(null)).toBe(10);
        expect(limit(1)).toBe(1);
        expect(limit(14)).toBe(14);
        expect(log.warn).not.toHaveBeenCalled();
        expect(limit(0)).toBe(1);
        expect(limit(50)).toBe(14);
        expect(log.warn).toHaveBeenCalledTimes(2);
    });
});

describe("one formula everywhere", () => {
    const srcRoot = join(__dirname, "..");
    const files = (dir: string): string[] =>
        readdirSync(dir).flatMap((n) => {
            const p = join(dir, n);
            if (statSync(p).isDirectory()) return n === "tests" ? [] : files(p);
            return p.endsWith(".ts") ? [p] : [];
        });
    const ts = files(srcRoot);

    it("no other file divides a weekly limit by 7 or falls back to 20 a day", () => {
        const offenders = ts.filter((f) => !f.endsWith("daily-metrics.ts") && /weekly_\w+_limit[^;\n]*\/\s*7/.test(readFileSync(f, "utf8")));
        expect(offenders).toEqual([]);
        expect(ts.filter((f) => /DAILY_LIMIT_FALLBACK/.test(readFileSync(f, "utf8")))).toEqual([]);
    });
    it("every call site reads the daily budget through effectiveDaily", () => {
        const expected = ["cron-send-connections.job", "cron-view-profiles.job", "cron-initialize-leads.job", "cron-handle-accepted.job", "cron-send-inmails.job", "cron-feed-automation.job", "process-ml-queue.job", "view-profile.service", "send-connection-request.service", "send-chat-message.service", "send-inmail.service"];
        for (const name of expected) {
            const file = ts.find((f) => f.endsWith(`${name}.ts`))!;
            expect(readFileSync(file, "utf8"), name).toMatch(/effectiveDaily\(/);
        }
        // comments a day (feed comments) are NOT the weekly message budget since the owner's 14-a-day decision: they read their own cap (lib/linkedin-budget.ts)
        const feed = ts.find((f) => f.endsWith("feed-auto-account.service.ts"))!;
        expect(readFileSync(feed, "utf8")).toMatch(/commentCapOf\(/);
    });
});
