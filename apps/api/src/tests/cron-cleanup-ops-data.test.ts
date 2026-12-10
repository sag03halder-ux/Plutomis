import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ execute: mocks.execute }));

import { runCronCleanupOpsDataJob } from "../queues/cron-cleanup-ops-data.job.js";
import { CRON_JOB_DEFINITIONS } from "../queues/cron-definitions.js";

const NOW = new Date("2026-11-01T12:00:00Z");
const DAY = 86_400_000;
beforeEach(() => { mocks.execute.mockReset(); mocks.execute.mockResolvedValue({ affectedRows: 0 }); });

describe("cron:cleanup-ops-data", () => {
    it("deletes job runs after 14 days, Unipile counts after 60 and settled error groups after 90, and never the audit trail", async () => {
        await runCronCleanupOpsDataJob(undefined, NOW);
        const calls = mocks.execute.mock.calls;
        expect(calls.map((c) => c[0].replace(/ LIMIT \d+$/, ""))).toEqual([
            "DELETE FROM job_runs WHERE finished_at < ?",
            "DELETE FROM unipile_events WHERE last_seen < ?",
            "DELETE FROM error_events WHERE state IN ('resolved', 'ignored') AND last_seen < ?",
        ]);
        expect(calls[0][1][0]).toEqual(new Date(NOW.getTime() - 14 * DAY));
        expect(calls[1][1][0]).toEqual(new Date(NOW.getTime() - 60 * DAY));
        expect(calls[2][1][0]).toEqual(new Date(NOW.getTime() - 90 * DAY));
        expect(calls.some((c) => /admin_audit_log/.test(c[0]))).toBe(false);
        expect(calls.some((c) => /state = 'open'/.test(c[0]))).toBe(false);
    });
    it("deletes in batches until a batch comes back short, and reports the totals", async () => {
        mocks.execute.mockResolvedValueOnce({ affectedRows: 5000 }).mockResolvedValueOnce({ affectedRows: 5000 }).mockResolvedValueOnce({ affectedRows: 120 }).mockResolvedValue({ affectedRows: 0 });
        const out = await runCronCleanupOpsDataJob(undefined, NOW);
        expect(out.job_runs).toBe(10120);
        expect(out).toMatchObject({ unipile_events: 0, error_events: 0, success: true });
        expect(mocks.execute.mock.calls[0][0]).toMatch(/LIMIT 5000$/);
    });
    it("is registered to run daily", () => {
        expect(CRON_JOB_DEFINITIONS.find((c) => c.jobName === "cron:cleanup-ops-data")).toMatchObject({ pattern: "10 4 * * *" });
    });
});
