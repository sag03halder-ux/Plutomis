/**
 * Feed Automation must only comment and like inside its working hours.
 * The service used to call isWithinWorkingHours({ workingHours, scheduleTimezone }) while the function reads
 * `working_hours` and `schedule_timezone`, so it always answered "inside". These tests use the real service,
 * the real isWithinWorkingHours and the row shape the database returns (snake_case, JSON string).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn(), fetch: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));
vi.mock("../lib/unipile.js", () => ({ getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../lib/cronDelayUtils.js", () => ({ applyCronDelay: async () => {} }));
vi.mock("../services/ai/generate-insightful-comment.service.js", () => ({ generateInsightfulComment: vi.fn() }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: vi.fn() }));

import { runFeedAutoAccountAction } from "../services/feed-auto-account.service.js";
import { runCronFeedAutomationJob } from "../queues/cron-feed-automation.job.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
// Monday to Friday, 09:00 to 17:00, as the Feed Automation page and Content Automation store it (a JSON string)
const workingHours = JSON.stringify(Object.fromEntries(WEEKDAYS.map((d, i) => [d, { active: i < 5, from: "09:00", to: "17:00" }])));

const settingsRow = (over: Record<string, unknown> = {}) => ({
    id: "s1", workspace_id: "ws1", linkedin_account_id: "acc1", is_active: 1, keywords: '["sales"]',
    daily_interaction_limit: 10, interactions_today: 0, last_run_date: null,
    working_hours: workingHours, schedule_timezone: "UTC", ...over,
});
const accountRow = { id: "acc1", workspace_id: "ws1", status: "active", account_id: "uni-1", account_name: "Me", weekly_message_limit: 100, daily_metrics: null };

// 2026-11-02 is a Monday, 2026-11-07 a Saturday
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    mocks.queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM feed_automation_settings") ? settingsRow() : sql.includes("FROM linkedin_accounts") ? accountRow : null));
    mocks.query.mockResolvedValue([]);
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.fetch.mockResolvedValue(new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", mocks.fetch);
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("runFeedAutoAccountAction working hours", () => {
    it("does nothing after hours: no feed fetch, nothing written", async () => {
        at("2026-11-02T18:30:00Z"); // Monday evening
        const res: any = await runFeedAutoAccountAction({}, { settings_id: "s1", workspace_id: "ws1" }, log);
        expect(res).toMatchObject({ success: true, skipped: true, reason: "outside_working_hours" });
        expect(mocks.fetch).not.toHaveBeenCalled();
        // the only writes are the Engagement activity log and the last-check stamp (never the counters or commented posts)
        const writes = mocks.execute.mock.calls.map((c: any[]) => String(c[0]));
        expect(writes.every((sql) => sql.includes("INSERT INTO feed_activity") || sql.includes("SET last_outcome"))).toBe(true);
    });
    it("does nothing on an inactive day", async () => {
        at("2026-11-07T10:00:00Z"); // Saturday morning
        const res: any = await runFeedAutoAccountAction({}, { settings_id: "s1", workspace_id: "ws1" }, log);
        expect(res.reason).toBe("outside_working_hours");
        expect(mocks.fetch).not.toHaveBeenCalled();
    });
    it("runs inside working hours (it reaches the feed fetch)", async () => {
        at("2026-11-02T10:00:00Z"); // Monday morning
        const res: any = await runFeedAutoAccountAction({}, { settings_id: "s1", workspace_id: "ws1" }, log);
        expect(res.reason).not.toBe("outside_working_hours");
        expect(mocks.fetch).toHaveBeenCalledTimes(1);
    });
    it("uses the setting's timezone: 18:30 UTC Monday is 00:00 Tuesday in Asia/Kolkata, so a Monday-only window is closed, and 04:00 UTC (09:30 there) is open", async () => {
        const mondayOnly = JSON.stringify(Object.fromEntries(WEEKDAYS.map((d) => [d, { active: d === "monday", from: "09:00", to: "17:00" }])));
        mocks.queryOne.mockImplementation(async (sql: string) =>
            sql.includes("FROM feed_automation_settings") ? settingsRow({ working_hours: mondayOnly, schedule_timezone: "Asia/Kolkata" }) : sql.includes("FROM linkedin_accounts") ? accountRow : null,
        );
        at("2026-11-02T18:30:00Z");
        expect(((await runFeedAutoAccountAction({}, { settings_id: "s1" }, log)) as any).reason).toBe("outside_working_hours");
        at("2026-11-02T04:00:00Z"); // 09:30 in Kolkata, Monday
        expect(((await runFeedAutoAccountAction({}, { settings_id: "s1" }, log)) as any).reason).not.toBe("outside_working_hours");
    });
    it("a setting with no working hours is always open", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) =>
            sql.includes("FROM feed_automation_settings") ? settingsRow({ working_hours: null }) : sql.includes("FROM linkedin_accounts") ? accountRow : null,
        );
        at("2026-11-07T03:00:00Z");
        expect(((await runFeedAutoAccountAction({}, { settings_id: "s1" }, log)) as any).reason).not.toBe("outside_working_hours");
    });
});

describe("cron:feed-automation dispatcher working hours", () => {
    const dispatch = async () => {
        mocks.query.mockImplementation(async (sql: string) => (sql.includes("FROM feed_automation_settings") ? [settingsRow()] : []));
        return (await runCronFeedAutomationJob(null, null, log, { dryRun: true })) as any;
    };
    it("does not dispatch a setting outside its hours", async () => {
        at("2026-11-02T18:30:00Z");
        const r = await dispatch();
        expect(r.dispatched).toBe(0);
        expect(r.details).toEqual([{ settings_id: "s1", reason: "outside_working_hours" }]);
    });
    it("dispatches inside its hours", async () => {
        at("2026-11-02T10:00:00Z");
        const r = await dispatch();
        expect(r.dispatched).toBe(1);
    });
});
