import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, execute: mocks.execute }));

import { realCampaignLeadTotals, withRealCampaignLeadCounts } from "../services/campaign-lead-counts.service.js";

// the leads table: 56 people in list s1, 5 loose leads of campaign c3
beforeEach(() => {
    mocks.query.mockReset();
    mocks.execute.mockReset();
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.query.mockImplementation(async (sql: string) => {
        if (sql.includes("GROUP BY lead_sheet_id")) return [{ k: "s1", n: 56 }];
        if (sql.includes("GROUP BY campaign_id")) return [{ k: "c3", n: 5 }];
        return [];
    });
});

const camps = [
    { id: "c1", lead_sheet_id: "s1", total_leads: 14, import_status: "idle" },
    { id: "c2", lead_sheet_id: "s1", total_leads: 56, import_status: "idle" },
    { id: "c3", lead_sheet_id: null, total_leads: 0, import_status: null },
    { id: "c4", lead_sheet_id: null, total_leads: 9, import_status: null },
];

describe("campaign lead totals", () => {
    it("counts a campaign that uses a list as the people in the list, and one without on its own leads", async () => {
        const t = await realCampaignLeadTotals("w1", camps);
        expect([...t.entries()]).toEqual([["c1", 56], ["c2", 56], ["c3", 5], ["c4", 0]]);
    });
    it("replaces a drifted counter (14 shown, 56 real) and corrects only the rows that differ", async () => {
        const out = await withRealCampaignLeadCounts("w1", camps);
        expect(out.map((c) => c.total_leads)).toEqual([56, 56, 5, 0]);
        const written = mocks.execute.mock.calls.map(([, a]) => [a[1], a[0]]);
        expect(written).toEqual([["c1", 56], ["c3", 5], ["c4", 0]]);
    });
    it("leaves a campaign that is still importing to its importer", async () => {
        const out = await withRealCampaignLeadCounts("w1", [{ id: "c1", lead_sheet_id: "s1", total_leads: 14, import_status: "in_progress" }]);
        expect(out[0].total_leads).toBe(14);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("keeps the stored counters when the count fails, and when the write fails", async () => {
        mocks.query.mockRejectedValueOnce(new Error("db down"));
        const kept = await withRealCampaignLeadCounts("w1", camps);
        expect(kept.map((c) => c.total_leads)).toEqual([14, 56, 0, 9]);
        mocks.execute.mockRejectedValue(new Error("readonly"));
        const warn = vi.fn();
        const out = await withRealCampaignLeadCounts("w1", camps, { warn });
        expect(out.map((c) => c.total_leads)).toEqual([56, 56, 5, 0]);
        expect(warn).toHaveBeenCalled();
    });
    it("does nothing for no campaigns", async () => {
        expect(await withRealCampaignLeadCounts("w1", [])).toEqual([]);
        expect(mocks.query).not.toHaveBeenCalled();
    });
});
