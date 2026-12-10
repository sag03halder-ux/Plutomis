import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), collectIssues: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, execute: vi.fn(), queryOne: vi.fn() }));
vi.mock("../services/admin-health.service.js", () => ({ collectIssues: mocks.collectIssues }));

import metricsPlugin from "../plugins/metrics.js";

async function app() {
    const f = Fastify();
    await f.register(metricsPlugin);
    await f.ready();
    return f;
}

beforeEach(() => {
    mocks.query.mockReset();
    mocks.query.mockResolvedValue([]);
    mocks.collectIssues.mockReset();
});

describe("/metrics carries the admin health check", () => {
    it("exports the open problems, and checks only once a minute however often it is scraped", async () => {
        mocks.collectIssues.mockResolvedValue([{ key: "cron-failing:cron:daily-leads", severity: "critical", area: "jobs" }, { key: "errors-open", severity: "warning", area: "errors" }]);
        const f = await app();
        const first = (await f.inject({ method: "GET", url: "/metrics" })).body;
        await f.inject({ method: "GET", url: "/metrics" });
        await f.inject({ method: "GET", url: "/metrics" });
        expect(first).toContain('plutomis_admin_issues{severity="critical"} 1');
        expect(first).toContain('plutomis_admin_issues{severity="warning"} 1');
        expect(first).toContain('plutomis_admin_issue_active{key="cron-failing:cron:daily-leads",area="jobs",severity="critical"} 1');
        expect(mocks.collectIssues).toHaveBeenCalledTimes(1);
        await f.close();
    });
    it("still answers when the health check fails", async () => {
        mocks.collectIssues.mockRejectedValue(new Error("db down"));
        const f = await app();
        const res = await f.inject({ method: "GET", url: "/metrics" });
        expect(res.statusCode).toBe(200);
        expect(res.body).toContain("plutomis_http_requests_total");
        await f.close();
    });
});
