import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ harvest: vi.fn() }));
vi.mock("../services/job-board-harvest.service.js", () => ({ runJobTitleHarvest: mocks.harvest }));

import { jobTitlesHarvestEnabled, runCronJobTitlesJob } from "../queues/cron-job-titles.job.js";
import { CRON_JOB_DEFINITIONS } from "../queues/cron-definitions.js";

afterEach(() => { delete process.env.JOB_TITLES_HARVEST_ENABLED; mocks.harvest.mockReset(); });

describe("cron:job-titles", () => {
    it("does nothing, and reads no job board, until it is switched on", async () => {
        expect(jobTitlesHarvestEnabled()).toBe(false);
        expect(await runCronJobTitlesJob(null, undefined)).toEqual({ success: true, enabled: false, dry_run: false });
        process.env.JOB_TITLES_HARVEST_ENABLED = "yes";
        expect(jobTitlesHarvestEnabled()).toBe(false);                   // only the exact word "true" turns it on
        expect(mocks.harvest).not.toHaveBeenCalled();
    });
    it("does nothing on a dry run even when switched on", async () => {
        process.env.JOB_TITLES_HARVEST_ENABLED = "true";
        expect(await runCronJobTitlesJob(null, undefined, { dryRun: true })).toEqual({ success: true, enabled: true, dry_run: true });
        expect(mocks.harvest).not.toHaveBeenCalled();
    });
    it("runs one harvest when switched on and reports what it did", async () => {
        process.env.JOB_TITLES_HARVEST_ENABLED = "true";
        mocks.harvest.mockResolvedValueOnce({ requests: 120, boards_found: 40, missing: 70, errors: 10, titles_seen: 3000, promoted: 4, stopped: "limit" });
        const log = { info: vi.fn() };
        const out = await runCronJobTitlesJob(null, log);
        expect(mocks.harvest).toHaveBeenCalledWith({ log });
        expect(out).toMatchObject({ success: true, enabled: true, requests: 120, promoted: 4 });
    });
    it("is registered to run weekly", () => {
        expect(CRON_JOB_DEFINITIONS.find((c) => c.jobName === "cron:job-titles")).toMatchObject({ pattern: "30 3 * * 1" });
    });
});
