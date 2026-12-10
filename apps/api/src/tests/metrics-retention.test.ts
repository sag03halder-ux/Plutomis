/** "All time" analytics only covered 90 days because the history was cut to 90 days in four places. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, execute: mocks.execute, queryOne: vi.fn() }));

import { CAMPAIGN_METRICS_RETENTION_DAYS, campaignMetricsCutoffDay } from "../lib/metrics-retention.js";
import { runCleanupMetricsBatchAction } from "../services/cleanup-metrics-batch.service.js";

const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

describe("retention window", () => {
    it("is two years, and the cutoff day is exactly that far back (UTC)", () => {
        expect(CAMPAIGN_METRICS_RETENTION_DAYS).toBe(730);
        expect(campaignMetricsCutoffDay(new Date("2026-10-29T12:00:00Z"))).toBe("2024-10-29");
    });
});

describe("cleanup worker", () => {
    beforeEach(() => { mocks.query.mockReset(); mocks.execute.mockReset(); mocks.execute.mockResolvedValue({ affectedRows: 1 }); });

    it("keeps history older than 90 days (it used to delete it) and trims only what is past the window", async () => {
        mocks.query.mockResolvedValue([{ id: "m1", daily_metrics: JSON.stringify([{ date: day(5) }, { date: day(100) }, { date: day(400) }, { date: day(800) }]) }]);
        const r = await runCleanupMetricsBatchAction(null, { metric_ids: ["m1"] }, { error: vi.fn() });
        expect(r).toEqual({ trimmed: 1, failed: 0 });
        const saved = JSON.parse(mocks.execute.mock.calls[0][1][0]);
        expect(saved.map((e) => e.date)).toEqual([day(5), day(100), day(400)]);
    });

    it("writes nothing when nothing is old enough", async () => {
        mocks.query.mockResolvedValue([{ id: "m1", daily_metrics: JSON.stringify([{ date: day(5) }, { date: day(300) }]) }]);
        expect(await runCleanupMetricsBatchAction(null, { metric_ids: ["m1"] }, { error: vi.fn() })).toEqual({ trimmed: 0, failed: 0 });
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});
