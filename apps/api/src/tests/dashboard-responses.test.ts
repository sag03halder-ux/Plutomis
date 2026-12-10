/**
 * Campaign / workspace analytics (campaign_metrics.daily_metrics JSON, one row per campaign).
 * Regression tests for: the time range filtering nothing (a "YYYY-MM-DD" string was compared with a
 * Date), "all time" drawing years of empty days, and a lead-sheet campaign seeing none of its leads.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: queryMock, queryOne: vi.fn() }));

import { buildLiveAnalytics } from "../services/dashboard-responses.js";

const dayOffset = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const entry = (daysAgo, over = {}) => ({
    date: dayOffset(daysAgo),
    profile_views: 0,
    invites_sent: 0,
    accepted: 0,
    messages_sent: 0,
    inmails: 0,
    replies: 0,
    ...over,
});

let campaigns; // rows for the campaigns query
let metricRows; // campaign_metrics rows
let statusRows; // grouped lead counts
let leadRows; // rows for the leads fallback
function arrange({ campaign = { id: "camp-1", lead_sheet_id: null, status: "active" }, days = [], statuses = [], leads = [] } = {}) {
    campaigns = [campaign];
    metricRows = days.length ? [{ id: "m1", campaign_id: campaign.id, daily_metrics: JSON.stringify(days) }] : [];
    statusRows = statuses;
    leadRows = leads;
}

beforeEach(() => {
    queryMock.mockReset();
    arrange();
    queryMock.mockImplementation(async (sql) => {
        if (sql.includes("FROM campaign_metrics")) return metricRows;
        if (sql.includes("GROUP BY status")) return statusRows;
        if (sql.includes("FROM campaigns")) return campaigns;
        if (sql.includes("FROM leads")) return leadRows;
        return [];
    });
});

describe("time range", () => {
    const days = () => [
        entry(60, { invites_sent: 100 }), // two months ago
        entry(20, { invites_sent: 10 }),
        entry(5, { invites_sent: 3, messages_sent: 2 }),
        entry(0, { invites_sent: 1, replies: 1 }),
    ];

    it("7d counts only the last week (it used to count everything)", async () => {
        arrange({ days: days() });
        const r = await buildLiveAnalytics(null, "ws", { campaignId: "camp-1", timeRange: "7d" });
        expect(r.stats.invitesSent).toBe(4); // 3 + 1, not 114
        expect(r.stats.messagesSent).toBe(2);
        expect(r.stats.replies).toBe(1);
        const dates = r.chartData.invitesSent.map((p) => p.name);
        expect(dates[0] >= dayOffset(7)).toBe(true);
        expect(dates.at(-1)).toBe(dayOffset(0));
    });

    it("30d includes the last month but not older", async () => {
        arrange({ days: days() });
        const r = await buildLiveAnalytics(null, "ws", { campaignId: "camp-1", timeRange: "30d" });
        expect(r.stats.invitesSent).toBe(14); // 10 + 3 + 1
    });

    it("24h counts only today and yesterday's bucket", async () => {
        arrange({ days: [entry(3, { invites_sent: 9 }), entry(1, { invites_sent: 2 }), entry(0, { invites_sent: 1 })] });
        const r = await buildLiveAnalytics(null, "ws", { campaignId: "camp-1", timeRange: "24h" });
        expect(r.stats.invitesSent).toBe(3);
    });

    it("all time counts everything and the chart starts at the first day with data, not in 2020", async () => {
        arrange({ days: days() });
        const r = await buildLiveAnalytics(null, "ws", { campaignId: "camp-1", timeRange: "all" });
        expect(r.stats.invitesSent).toBe(114);
        const dates = r.chartData.invitesSent.map((p) => p.name);
        expect(dates[0]).toBe(dayOffset(60));
        expect(dates.length).toBeLessThanOrEqual(62); // consecutive days from the first entry to today
    });

    it("every day of the range is present in the chart, with zeros where nothing happened", async () => {
        arrange({ days: [entry(0, { invites_sent: 4 })] });
        const r = await buildLiveAnalytics(null, "ws", { campaignId: "camp-1", timeRange: "7d" });
        expect(r.chartData.invitesSent.length).toBeGreaterThanOrEqual(7);
        expect(r.chartData.invitesSent.at(-1).value).toBe(4);
        expect(r.chartData.invitesSent[0].value).toBe(0);
    });
});

describe("totals", () => {
    it("adds up the metric columns; leads gained = accepted; interactions = everything done", async () => {
        arrange({ days: [entry(1, { profile_views: 3, invites_sent: 2, accepted: 1, messages_sent: 2, inmails: 1, replies: 1 })] });
        const r = await buildLiveAnalytics(null, "ws", { campaignId: "camp-1", timeRange: "7d" });
        expect(r.stats).toMatchObject({ profileViews: 3, invitesSent: 2, accepted: 1, messagesSent: 2, inMails: 1, replies: 1, leadsGained: 1, totalInteractions: 9 });
    });
});

describe("the campaign's leads", () => {
    it("returns the real lead total and per-status counts, independent of the time range", async () => {
        arrange({ days: [entry(60, { invites_sent: 5 })], statuses: [{ status: "pending", n: 90 }, { status: "connection_sent", n: 40 }, { status: "accepted", n: "20" }] });
        const r = await buildLiveAnalytics(null, "ws", { campaignId: "camp-1", timeRange: "24h" });
        expect(r.totalCampaignLeads).toBe(150);
        expect(r.leadStatusCounts).toEqual({ pending: 90, connection_sent: 40, accepted: 20 });
    });

    it("a campaign tagged by campaign_id counts its own leads", async () => {
        arrange({ days: [entry(0, { invites_sent: 1 })] });
        await buildLiveAnalytics(null, "ws", { campaignId: "camp-1", timeRange: "7d" });
        const call = queryMock.mock.calls.find(([sql]) => sql.includes("GROUP BY status"));
        expect(call[0]).toContain("AND campaign_id = ?");
        expect(call[1]).toEqual(["ws", "camp-1"]);
    });

    it("a campaign bound to a lead sheet counts the SHEET's leads (their campaign_id is NULL)", async () => {
        arrange({ campaign: { id: "camp-2", lead_sheet_id: "sheet-9", status: "active" }, days: [entry(0, { invites_sent: 1 })] });
        await buildLiveAnalytics(null, "ws", { campaignId: "camp-2", timeRange: "7d" });
        const call = queryMock.mock.calls.find(([sql]) => sql.includes("GROUP BY status"));
        expect(call[0]).toContain("AND lead_sheet_id = ?");
        expect(call[0]).not.toContain("campaign_id = ?");
        expect(call[1]).toEqual(["ws", "sheet-9"]);
    });

    it("the workspace-wide view counts every lead in the workspace", async () => {
        arrange({ days: [entry(0, { invites_sent: 1 })], statuses: [{ status: "pending", n: 7 }] });
        const r = await buildLiveAnalytics(null, "ws", { timeRange: "7d" });
        expect(r.totalCampaignLeads).toBe(7);
        const call = queryMock.mock.calls.find(([sql]) => sql.includes("GROUP BY status"));
        expect(call[1]).toEqual(["ws"]);
    });
});

describe("fallback when a campaign has no metrics row yet (computed from the leads)", () => {
    const now = new Date();
    const lead = (over = {}) => ({ id: "l", status: "pending", ...over });

    it("scopes a lead-sheet campaign by its sheet, not by campaign_id", async () => {
        arrange({ campaign: { id: "camp-2", lead_sheet_id: "sheet-9", status: "active" }, leads: [lead({ status: "accepted", profile_viewed_date: now, sent_date: now, response_date: now })] });
        const r = await buildLiveAnalytics(null, "ws", { campaignId: "camp-2", timeRange: "7d" });
        const leadsCall = queryMock.mock.calls.find(([sql]) => sql.includes("SELECT * FROM leads"));
        expect(leadsCall[0]).toContain("lead_sheet_id = ?");
        expect(leadsCall[1]).toEqual(["ws", "sheet-9"]);
        expect(r.stats).toMatchObject({ profileViews: 1, invitesSent: 1, accepted: 1 });
        expect(r.totalCampaignLeads).toBe(1);
        expect(r.leadStatusCounts).toEqual({ accepted: 1 });
    });

    it("uses snake_case lead fields", async () => {
        arrange({ leads: [lead({ status: "replied", profile_viewed_date: now, sent_date: now, last_follow_up_date: now, has_connection_note: 1, inmail_sent_date: now, response_date: now })] });
        const r = await buildLiveAnalytics(null, "ws", { campaignId: "camp-1", timeRange: "7d" });
        expect(r.stats).toMatchObject({ profileViews: 1, invitesSent: 1, messagesSent: 2, inMails: 1, replies: 1 });
    });
});
