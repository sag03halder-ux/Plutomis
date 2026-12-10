import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), flagged: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne }));
vi.mock("../services/admin-access.service.js", () => ({ anyPlatformAdminFlagged: mocks.flagged }));

import { collectIssues } from "../services/admin-health.service.js";

type Handlers = Array<[RegExp, unknown]>;
const wire = (rows: Handlers = [], one: Handlers = []) => {
    mocks.query.mockImplementation(async (sql: string) => { for (const [re, v] of rows) if (re.test(sql)) return typeof v === "function" ? (v as any)() : v; return []; });
    mocks.queryOne.mockImplementation(async (sql: string) => { for (const [re, v] of one) if (re.test(sql)) return typeof v === "function" ? (v as any)() : v; return null; });
};
const NOW = new Date("2026-11-01T12:00:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);
const crons = [{ jobName: "cron:send-connections", pattern: "*/5 * * * *" }, { jobName: "cron:daily", pattern: "0 3 * * *" }, { jobName: "cron:odd", pattern: "weird" }];
const run = (queues?: any) => collectIssues({ crons, queues, now: NOW });
const keys = async (queues?: any) => (await run(queues)).map((i) => i.key);
beforeEach(() => { Object.values(mocks).forEach((m) => m.mockReset()); mocks.flagged.mockResolvedValue(true); wire(); });

describe("collectIssues: healthy", () => {
    it("finds nothing wrong when everything is fine", async () => {
        wire([[/FROM job_runs/, [{ job_name: "cron:send-connections", last_ok: ago(3), last_run: ago(3), bad_24h: 0, runs_24h: 280 }]]]);
        expect(await run({ q: { name: "q", getJobCounts: async () => ({ failed: 0, waiting: 3 }) } })).toEqual([]);
    });
});

describe("cron checks", () => {
    it("warns when a cron has not succeeded for much longer than its schedule allows, and gets louder when it is very late", async () => {
        wire([[/FROM job_runs/, [{ job_name: "cron:send-connections", last_ok: ago(60), last_run: ago(5), bad_24h: 1, runs_24h: 100 }]]]);
        const issues = await run();
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatchObject({ key: "cron-overdue:cron:send-connections", severity: "warning", area: "jobs" });
        wire([[/FROM job_runs/, [{ job_name: "cron:send-connections", last_ok: ago(60 * 24), last_run: ago(5), bad_24h: 1, runs_24h: 100 }]]]);
        expect((await run())[0].severity).toBe("critical");
    });
    it("is critical when a cron fails more than half of its recent runs", async () => {
        wire([[/FROM job_runs/, [{ job_name: "cron:send-connections", last_ok: ago(2), last_run: ago(1), bad_24h: 6, runs_24h: 10 }]]]);
        expect((await run())[0]).toMatchObject({ key: "cron-failing:cron:send-connections", severity: "critical", count: 6 });
    });
    it("a few failures among many runs are not reported", async () => {
        wire([[/FROM job_runs/, [{ job_name: "cron:send-connections", last_ok: ago(2), last_run: ago(1), bad_24h: 3, runs_24h: 280 }]]]);
        expect(await keys()).toEqual([]);
    });
    it("does not report crons it has never seen run or whose schedule it cannot read", async () => {
        wire([[/FROM job_runs/, [{ job_name: "cron:odd", last_ok: ago(9999), last_run: ago(9999), bad_24h: 0, runs_24h: 0 }]]]);
        expect(await keys()).toEqual([]);
    });
    it("lists crons that are scheduled but have no implementation once, as information, and never as failing or overdue", async () => {
        wire([[/FROM job_runs/, [
            { job_name: "cron:send-connections", last_ok: null, last_run: ago(2), bad_24h: 0, runs_24h: 40, stub: 1 },
            { job_name: "cron:daily", last_ok: null, last_run: ago(60), bad_24h: 0, runs_24h: 1, stub: 1 },
        ]]]);
        const issues = await run();
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatchObject({ key: "crons-not-implemented", severity: "info", count: 2 });
        expect(issues[0].detail).toContain("cron:send-connections, cron:daily");
    });
    it("a cron that once worked and now returns the stub answer is still checked like any other", async () => {
        wire([[/FROM job_runs/, [{ job_name: "cron:send-connections", last_ok: ago(600), last_run: ago(2), bad_24h: 0, runs_24h: 40, stub: 1 }]]]);
        expect((await keys())).toEqual(["cron-overdue:cron:send-connections"]);
    });
    it("reports a cron that has run but never succeeded", async () => {
        wire([[/FROM job_runs/, [{ job_name: "cron:daily", last_ok: null, last_run: ago(30), bad_24h: 2, runs_24h: 2 }]]]);
        const [issue] = await run();
        expect(issue.key).toBe("cron-overdue:cron:daily");
        expect(issue.detail).toMatch(/never succeeded/);
    });
});

describe("queue checks", () => {
    const q = (name: string, counts: any) => ({ name, getJobCounts: async () => counts });
    it("flags many failed jobs and a growing backlog, with the severity rising", async () => {
        const issues = await run({ a: q("email-send", { failed: 30, waiting: 10 }), b: q("lead-import", { failed: 95, waiting: 6000 }) });
        const byKey = Object.fromEntries(issues.map((i) => [i.key, i.severity]));
        expect(byKey).toEqual({ "queue-failed:email-send": "warning", "queue-failed:lead-import": "critical", "queue-backlog:lead-import": "critical" });
    });
    it("skips a queue that cannot be read", async () => {
        expect(await keys({ a: { name: "x", getJobCounts: async () => { throw new Error("redis"); } }, b: q("ok", { failed: 0, waiting: 0 }) })).toEqual([]);
    });
});

describe("the other checks", () => {
    it("reports open error groups seen in the last day", async () => {
        wire([], [[/FROM error_events/, { groups_open: 2, total: 9 }]]);
        expect((await run())[0]).toMatchObject({ key: "errors-open", severity: "warning", count: 2 });
        wire([], [[/FROM error_events/, { groups_open: 7, total: 90 }]]);
        expect((await run())[0].severity).toBe("critical");
    });
    it("reports LinkedIn accounts that are down under active campaigns, rate limiting and refused credentials", async () => {
        wire([[/FROM unipile_events/, [{ status_code: 429, n: 130, accounts: 4 }, { status_code: 401, n: 2, accounts: 2 }]]], [[/FROM linkedin_accounts la/, { n: 3 }]]);
        const byKey = Object.fromEntries((await run()).map((i) => [i.key, i]));
        expect(byKey["linkedin-disconnected"]).toMatchObject({ severity: "warning", count: 3 });
        expect(byKey["unipile-429"]).toMatchObject({ severity: "critical", count: 130 });
        expect(byKey["unipile-auth"]).toMatchObject({ severity: "warning", count: 2 });
        wire([[/FROM unipile_events/, [{ status_code: 429, n: 5, accounts: 1 }]]]);
        expect(await keys()).toEqual([]);                                    // a few 429s are normal
    });
    it("reports email account errors", async () => {
        wire([], [[/FROM email_accounts/, { n: 2 }]]);
        expect((await run())[0]).toMatchObject({ key: "email-errors", area: "email", count: 2 });
    });
    it("a payment webhook that is not processed after 15 minutes is critical", async () => {
        wire([], [[/FROM payment_webhook_events/, { n: 1 }]]);
        expect((await run())[0]).toMatchObject({ key: "webhooks-unprocessed", severity: "critical", area: "billing" });
    });
    it("reports a burst of failed admin sign-ins and bootstrap mode", async () => {
        mocks.flagged.mockResolvedValue(false);
        wire([], [[/FROM admin_audit_log/, { n: 14 }]]);
        const issues = await run();
        expect(issues.map((i) => i.key).sort()).toEqual(["admin-bootstrap", "admin-login-failures"]);
        mocks.flagged.mockResolvedValue(true);
        wire();
        expect(await keys()).toEqual([]);
    });
    it("reports daily leads sheets that stopped early", async () => {
        wire([], [[/FROM lead_sheets/, { n: 2 }]]);
        expect((await run())[0]).toMatchObject({ key: "daily-leads-stopped", area: "leads", count: 2 });
    });
});

describe("robustness and order", () => {
    it("a check that cannot run (a missing table) is skipped and the others still report", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => { if (/lead_sheets/.test(sql)) throw new Error("Unknown column icp_last_run_stats"); if (/FROM email_accounts/.test(sql)) return { n: 1 }; return null; });
        mocks.query.mockResolvedValue([]);
        const warn = vi.fn();
        const issues = await collectIssues({ crons: [], queues: undefined, now: NOW }, { warn });
        expect(issues.map((i) => i.key)).toEqual(["email-errors"]);
        expect(warn).toHaveBeenCalledWith(expect.objectContaining({ check: "leads" }), expect.any(String));
    });
    it("lists the worst first", async () => {
        wire([], [[/FROM payment_webhook_events/, { n: 1 }], [/FROM email_accounts/, { n: 1 }], [/FROM error_events/, { groups_open: 1 }]]);
        expect((await run()).map((i) => i.severity)).toEqual(["critical", "warning", "warning"]);
    });
});
