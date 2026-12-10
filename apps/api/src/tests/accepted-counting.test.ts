/**
 * "Accepted" must be counted ONCE per lead. In production one campaign showed 48 accepted in its daily
 * metrics and 72 on the campaign for 27 leads that had actually accepted:
 *   - the post-connection profile view counted "accepted" again for every lead it viewed (~2x), and
 *   - the relation webhook / accept-invitation added a direct `accepted_count + 1` on top of
 *     incrementCampaignMetric, which already bumps campaigns.accepted_count (~+1 more).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(),
    query: vi.fn(),
    execute: vi.fn(),
    increment: vi.fn(),
    fetchProfile: vi.fn(),
}));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.increment }));
vi.mock("../lib/unipile.js", () => ({ fetchLinkedInProfile: mocks.fetchProfile, unipileFetch: vi.fn() }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({
    resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-1", row: { id: "acc-1", daily_metrics: null, weekly_connection_limit: 100 } }),
}));

import { viewProfile } from "../services/view-profile.service.js";
import { handleRelationWebhook } from "../services/relation-webhook.service.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const metricNames = () => mocks.increment.mock.calls.map(([, input]) => input.metric_name);
const directAcceptedBumps = () => mocks.execute.mock.calls.filter(([sql]) => /UPDATE campaigns SET accepted_count/.test(sql));

beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    Object.values(log).forEach((f) => f.mockReset());
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.increment.mockResolvedValue({ success: true });
    mocks.query.mockImplementation(async (sql) => (sql.includes("FROM campaigns WHERE lead_sheet_id") ? [{ id: "camp-1" }] : []));
});

describe("viewProfile counts 'accepted' only when it first discovers the connection", () => {
    const lead = (over = {}) => ({ id: "lead-1", status: "initialized", process_step: "profile_view", lead_sheet_id: "sheet-1", campaign_id: "camp-1", assigned_account_id: "acc-1", ...over });
    const run = (input) => viewProfile(null, { lead_id: "lead-1", profile_id: "p1", account_id: "acc-1", ...input }, log);
    beforeEach(() => {
        mocks.fetchProfile.mockResolvedValue({ provider_id: "prov-1", is_relationship: true, work_experience: [] });
    });

    it("the first view of a lead who is already connected counts one acceptance", async () => {
        mocks.queryOne.mockResolvedValue(lead());
        await run({});
        expect(metricNames().filter((m) => m === "accepted")).toHaveLength(1);
        expect(metricNames()).toContain("profile_views");
    });

    it("the post-connection view (after the acceptance was counted) counts as a re-view, NOT as a profile view or a second acceptance", async () => {
        mocks.queryOne.mockResolvedValue(lead({ status: "accepted", process_step: "follow_up_message" }));
        await run({ post_connection_view: true });
        // re-views have their own counter so they never use up the first views connection requests need
        expect(metricNames()).toContain("profile_reviews");
        expect(metricNames()).not.toContain("profile_views");
        expect(metricNames()).not.toContain("accepted");
    });

    it("a lead that is not connected counts no acceptance", async () => {
        mocks.fetchProfile.mockResolvedValue({ provider_id: "prov-1", is_relationship: false, work_experience: [] });
        mocks.queryOne.mockResolvedValue(lead());
        await run({});
        expect(metricNames()).not.toContain("accepted");
    });
});

describe("the relation webhook counts an acceptance once, without a direct accepted_count bump", () => {
    // the event names the account that received it; the webhook only touches that account's leads (see backend-hardening-realdb.test.ts)
    const event = { event: "new_relation", account_id: "uni-1", user_provider_id: "prov-1", user_full_name: "X" };
    const withLead = (lead: any) => {
        mocks.queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM linkedin_accounts") ? { id: "acc-1", workspace_id: "ws-1" } : null));
        mocks.query.mockImplementation(async (sql: string) => (sql.includes("FROM leads") ? [lead] : sql.includes("FROM campaigns WHERE lead_sheet_id") ? [{ id: "camp-1" }] : []));
    };

    it("first acceptance: one metric increment, and no extra `UPDATE campaigns SET accepted_count`", async () => {
        withLead({ id: "lead-1", status: "connection_sent", campaign_id: "camp-1", lead_sheet_id: "sheet-1" });
        await handleRelationWebhook(null, event, log);
        expect(metricNames().filter((m) => m === "accepted")).toHaveLength(1);
        expect(directAcceptedBumps()).toHaveLength(0);
    });

    it("a repeated webhook for an already accepted lead counts nothing", async () => {
        withLead({ id: "lead-1", status: "accepted", campaign_id: "camp-1", lead_sheet_id: "sheet-1", accepted_date: new Date() });
        await handleRelationWebhook(null, event, log);
        expect(mocks.query).toHaveBeenCalled(); // it did find and process the lead: the empty result below is the "already counted" rule, not a miss
        expect(metricNames()).not.toContain("accepted");
        expect(directAcceptedBumps()).toHaveLength(0);
    });
});
