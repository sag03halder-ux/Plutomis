/**
 * The server enforces the ranges the UI already has, on every write path that sets a registered limit.
 * Registry-driven: for each limit field a route accepts, send min-1, max+1, 0, a negative, 1.5, "100",
 * null and 1e9. Each must answer 400 with `violations[]` naming the allowed range, and write nothing.
 * The maximum (and the minimum) must be accepted.
 */
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS, LINKEDIN_WEEKLY_LIMIT_KEYS } from "@plutomis/shared-constants";
import type { LimitKey } from "@plutomis/shared-constants";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(),
    query: vi.fn(),
    execute: vi.fn(),
    userCanAccessWorkspace: vi.fn(),
    setWorkspaceKeywords: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({
    queryOne: mocks.queryOne,
    query: mocks.query,
    execute: mocks.execute,
    getPool: vi.fn(() => ({})),
}));
vi.mock("../lib/unipile.js", () => ({
    unipileFetch: vi.fn(),
    getUnipileConfig: () => ({ apiKey: "k", apiUrl: "https://unipile.test" }),
    applyUnipileAuthDomain: (url: string) => url,
}));
// keywords are ONE list for the workspace: a keywords field on a feed-settings write goes to the shared list (covered in shared-keywords-realdb.test.ts)
vi.mock("../services/shared-keywords-write.service.js", () => ({ setWorkspaceKeywords: mocks.setWorkspaceKeywords }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async () => {},
    userCanAccessWorkspace: mocks.userCanAccessWorkspace,
}));
vi.mock("../lib/posthog-capture.js", () => ({
    captureLinkedInConnected: vi.fn(),
    captureLinkedInDisconnected: vi.fn(),
    captureFeedAutomationUpdated: vi.fn(),
}));

import linkedinAccountsRoutes from "../routes/linkedin-accounts/index.js";
import feedAutomationSettingsRoutes from "../routes/feed-automation-settings/index.js";

const WORKSPACE_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const ACCOUNT = { id: "6fbf2d19-0000-4000-8000-000000000001", workspace_id: WORKSPACE_ID, account_id: "unipile-acc-1", status: "active" };
const SETTINGS_ID = "bbbbbbbb-0000-4000-8000-000000000001";

let app: ReturnType<typeof Fastify>;

beforeEach(async () => {
    vi.clearAllMocks();
    mocks.userCanAccessWorkspace.mockResolvedValue(true);
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.query.mockResolvedValue([]);
    mocks.setWorkspaceKeywords.mockResolvedValue({ keywords: [], changed: false, version: null });
    mocks.queryOne.mockImplementation(async (sql: string) =>
        sql.includes("FROM linkedin_accounts") ? ACCOUNT : sql.includes("FROM feed_automation_settings") ? { id: SETTINGS_ID, workspace_id: WORKSPACE_ID } : null,
    );
    app = Fastify({ logger: false });
    app.decorate("authenticate", async (request: any, _reply: any) => {
        request.auth = { userId: "user-1" };
    });
    await app.register(linkedinAccountsRoutes as any);
    await app.register(feedAutomationSettingsRoutes as any);
    await app.ready();
});

afterEach(async () => {
    await app.close();
});

interface Target {
    name: string;
    key: LimitKey;
    field: string;
    send: (value: unknown) => Promise<{ status: number; body: any }>;
}

async function post(url: string, payload: unknown) {
    const res = await app.inject({ method: "POST", url, payload: payload as any });
    return { status: res.statusCode, body: res.json() };
}
async function put(url: string, payload: unknown) {
    const res = await app.inject({ method: "PUT", url, payload: payload as any });
    return { status: res.statusCode, body: res.json() };
}

const targets: Target[] = [
    ...Object.entries(LINKEDIN_WEEKLY_LIMIT_KEYS).map(([field, key]) => ({
        name: `POST /linkedin-accounts/update-data ${field}`,
        key,
        field,
        send: (value: unknown) => post("/api/v1/linkedin-accounts/update-data", { account_id: ACCOUNT.account_id, [field]: value }),
    })),
    {
        name: "POST /feed-automation-settings daily_interaction_limit",
        key: "feed.daily_interaction_limit",
        field: "daily_interaction_limit",
        send: (value) => post("/api/v1/feed-automation-settings", { workspace_id: WORKSPACE_ID, linkedin_account_id: ACCOUNT.id, daily_interaction_limit: value }),
    },
    {
        name: "PUT /feed-automation-settings/:id daily_interaction_limit",
        key: "feed.daily_interaction_limit",
        field: "daily_interaction_limit",
        send: (value) => put(`/api/v1/feed-automation-settings/${SETTINGS_ID}`, { workspace_id: WORKSPACE_ID, daily_interaction_limit: value }),
    },
];

describe.each(targets)("$name", ({ key, field, send }) => {
    const { min, max } = LIMITS[key];
    const bad: [string, unknown][] = [
        ["min-1", min - 1],
        ["max+1", max + 1],
        ["0", 0],
        ["negative", -10],
        ["1.5", 1.5],
        ['"100"', "100"],
        ["null", null],
        ["1e9", 1e9],
    ];

    it.each(bad)("rejects %s with 400 and violations[], and writes nothing", async (_name, value) => {
        const { status, body } = await send(value);
        expect(status).toBe(400);
        expect(body.success).toBe(false);
        expect(body.violations).toEqual([expect.objectContaining({ field, key, min, max })]);
        expect(body.violations[0].message).toContain(`from ${min} to ${max}`);
        expect(typeof body.error.message).toBe("string");
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("accepts the maximum and the minimum and writes the value as sent", async () => {
        for (const ok of [max, min]) {
            mocks.execute.mockClear();
            const { status } = await send(ok);
            expect(status, String(ok)).toBeLessThan(300);
            expect(mocks.execute).toHaveBeenCalledTimes(1);
            expect(mocks.execute.mock.calls[0][1]).toContain(ok);
        }
    });
});

describe("POST /linkedin-accounts/update-data (other rules)", () => {
    const update = (payload: Record<string, unknown>) => post("/api/v1/linkedin-accounts/update-data", { account_id: ACCOUNT.account_id, ...payload });

    it("names every bad field when several are wrong", async () => {
        const { status, body } = await update({ weekly_connection_limit: 100000, weekly_message_limit: 5, weekly_inmail_limit: 100 });
        expect(status).toBe(400);
        expect(body.violations.map((v: any) => v.field).sort()).toEqual(["weekly_connection_limit", "weekly_message_limit"]);
    });
    it("is strict: an unknown field is a 400, not silently dropped", async () => {
        const { status, body } = await update({ weekly_connection_limit: 100, daily_connection_limit: 5000 });
        expect(status).toBe(400);
        expect(body.violations[0].field).toBe("daily_connection_limit");
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("leaves the delay fields as they were: stored as sent, no range or seat checks added", async () => {
        const { status } = await update({ connection_min_delay: 1, connection_max_delay: 5000, message_min_delay: 0 });
        expect(status).toBe(200);
        expect(mocks.execute.mock.calls[0][1]).toEqual([1, 5000, 0, ACCOUNT.account_id]);
    });
    it("rejects a missing account_id", async () => {
        const { status } = await post("/api/v1/linkedin-accounts/update-data", { weekly_connection_limit: 100 });
        expect(status).toBe(400);
    });
    it("still answers 404 for an account the caller cannot open", async () => {
        mocks.userCanAccessWorkspace.mockResolvedValue(false);
        const { status } = await update({ weekly_connection_limit: 100 });
        expect(status).toBe(404);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});

describe("feed-automation-settings (other rules)", () => {
    const create = (payload: Record<string, unknown>) => post("/api/v1/feed-automation-settings", { workspace_id: WORKSPACE_ID, linkedin_account_id: ACCOUNT.id, ...payload });
    const update = (payload: Record<string, unknown>) => put(`/api/v1/feed-automation-settings/${SETTINGS_ID}`, { workspace_id: WORKSPACE_ID, ...payload });
    const hours = Object.fromEntries(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map((d) => [d, { active: d !== "sunday", from: "09:00", to: "17:00" }]));

    it.each([["interactions_today", 0], ["commented_posts", "[]"], ["last_run_date", "2026-11-01"], ["is_admin", true]])("never accepts %s from the client", async (field, value) => {
        for (const call of [create, update]) {
            const { status, body } = await call({ [field]: value });
            expect(status).toBe(400);
            expect(body.violations[0].field).toBe(field);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("a normal save from the page (all its fields) goes through and writes the limit as sent", async () => {
        const { status } = await update({
            is_active: true, keywords: ["outbound sales"], min_likes: 1, max_likes: 500, min_comments: 0, daily_interaction_limit: 14,
            schedule_timezone: "Asia/Kolkata", working_hours: hours, ai_prompt: "Be brief.", lead_sheet_id: "sheet-1",
        });
        expect(status).toBe(200);
        const [sql, values] = mocks.execute.mock.calls[0];
        expect(sql).toContain("daily_interaction_limit = ?");
        expect(values).toContain(14);
        expect(sql).not.toContain("interactions_today");
        expect(values).toContain(JSON.stringify(hours));
        // the keywords went to the ONE shared list, not into a column of this row
        expect(sql).not.toContain("keywords");
        expect(mocks.setWorkspaceKeywords.mock.calls[0][2]).toEqual(["outbound sales"]);
    });
    it("accepts the legacy JSON-string forms of keywords and working_hours", async () => {
        const { status } = await update({ keywords: JSON.stringify(["a"]), working_hours: JSON.stringify(hours) });
        expect(status).toBe(200);
    });
    it("bounds keywords: 301 entries and a 201 character keyword are rejected", async () => {
        const many = await update({ keywords: Array.from({ length: 301 }, (_, i) => `k${i}`) });
        expect(many.status).toBe(400);
        expect(many.body.violations[0].field).toBe("keywords");
        expect((await update({ keywords: ["x".repeat(201)] })).status).toBe(400);
        expect((await update({ keywords: "not json" })).status).toBe(400);
        expect((await update({ keywords: Array.from({ length: 300 }, (_, i) => `k${i}`) })).status).toBe(200);
        expect(mocks.execute).toHaveBeenCalledTimes(1);
    });
    it.each([
        ["an unknown day", { ...hours, funday: hours.monday }],
        ["an unknown day field", { ...hours, monday: { active: true, from: "09:00", to: "17:00", x: 1 } }],
        ["a non-boolean active", { ...hours, monday: { active: "yes", from: "09:00", to: "17:00" } }],
        ["a bad time", { ...hours, monday: { active: true, from: "25:00", to: "17:00" } }],
        ["a time with seconds", { ...hours, monday: { active: true, from: "09:00:00", to: "17:00" } }],
        ["an array", [hours.monday]],
        ["a number", 5],
        ["a bare string", "monday to friday"],
    ])("rejects working_hours with %s", async (_n, working_hours) => {
        const { status, body } = await update({ working_hours });
        expect(status).toBe(400);
        expect(body.violations[0].field).toContain("working_hours");
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("rejects an unknown timezone and an over-long prompt", async () => {
        expect((await update({ schedule_timezone: "Mars/Olympus" })).status).toBe(400);
        expect((await update({ ai_prompt: "x".repeat(5001) })).status).toBe(400);
        expect((await update({ schedule_timezone: "UTC+05:30" })).status).toBe(200);
    });
    it("still requires linkedin_account_id on create", async () => {
        const { status } = await post("/api/v1/feed-automation-settings", { workspace_id: WORKSPACE_ID });
        expect(status).toBe(400);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("create writes the limit as sent (no `|| 10`) and leaves the counter to the server", async () => {
        const { status } = await create({ daily_interaction_limit: 1 });
        expect(status).toBe(201);
        const [sql, values] = mocks.execute.mock.calls[0];
        expect(sql).toContain("INSERT INTO feed_automation_settings");
        // columns: ..., daily_interaction_limit (10th), interactions_today (11th)
        expect(values[9]).toBe(1);
        expect(values[10]).toBeNull();
    });
});
