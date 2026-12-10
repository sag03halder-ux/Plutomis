/**
 * First profile views and post-acceptance re-views each have their OWN daily counter under the account's daily limit (weekly / 7),
 * and the limit is actually enforced inside viewProfile (it used to read an undefined counter and never fired, so the re-view job
 * viewed 60 to 70 profiles a day on a 14-a-day account and used up the first views connection requests need).
 *
 * Real database, the real viewProfile, resolver and incrementCampaignMetric. Only Unipile's profile fetch is faked.
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB with the schema and migrations applied.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sopFixture, type Fixture } from "./helpers/sop-fixture.js";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

const mocks = vi.hoisted(() => ({
    fetchProfile: vi.fn(async (profileId: string) => ({ provider_id: profileId, first_name: "Jordan", last_name: "Lee", headline: "Head of Sales", is_relationship: false })),
}));
vi.mock("@plutomis/db", async (importOriginal) => (await import("./helpers/sop-fixture.js")).claimStandIn(importOriginal as any));
vi.mock("../lib/unipile.js", () => ({
    unipileFetch: vi.fn(),
    fetchLinkedInProfile: (...a: any[]) => (mocks.fetchProfile as any)(...a),
    getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }),
}));
vi.mock("../services/linkedin-company.service.js", () => ({ getCompanyWebsite: vi.fn(async () => null) }));

const today = () => new Date().toISOString().slice(0, 10);

describe.skipIf(!URL_)("profile view counters and the daily view limit", () => {
    let execute: any, query: any, queryOne: any, closePool: any, viewProfile: any, runReviewJob: any;
    let F: Fixture;
    let CAMP: string;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const counters = async () => {
        const row = await queryOne(`SELECT daily_metrics FROM linkedin_accounts WHERE id = ?`, [F.ACC]);
        const m = typeof row.daily_metrics === "string" ? JSON.parse(row.daily_metrics || "{}") : row.daily_metrics ?? {};
        return m[today()] ?? {};
    };
    const setCounters = (day: Record<string, number>) =>
        execute(`UPDATE linkedin_accounts SET daily_metrics = ?, weekly_connection_limit = 100 WHERE id = ?`, [JSON.stringify({ [today()]: day }), F.ACC]);
    const campaignViews = async () => Number((await queryOne(`SELECT profile_views_count n FROM campaigns WHERE id = ?`, [CAMP]))?.n ?? 0);
    const firstView = (leadId: string) => viewProfile(null, { lead_id: leadId, profile_id: `p-${leadId}`, account_id: `uni-${F.RUN}`, campaign_id: CAMP }, log);
    const reView = (leadId: string) => viewProfile(null, { lead_id: leadId, profile_id: `p-${leadId}`, account_id: `uni-${F.RUN}`, campaign_id: CAMP, post_connection_view: true }, log);
    const newLead = () => F.lead(CAMP, { status: "initialized", process_step: "profile_view", connection_status: null, accepted_date: null });
    const acceptedLead = () => F.lead(CAMP, { status: "accepted", process_step: "follow_up_message", connection_status: "connected" });

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ viewProfile } = await import("../services/view-profile.service.js"));
        ({ runCronViewConnectedProfilesJob: runReviewJob } = await import("../queues/cron-view-connected-profiles.job.js"));
        F = sopFixture("vpc", { execute, query, queryOne });
        await F.seed();
        CAMP = await F.campaign({ name: "Counters", working_hours: null });
    });
    afterAll(async () => {
        await F?.cleanup();
        await closePool?.();
    });
    beforeEach(async () => {
        mocks.fetchProfile.mockClear();
        await execute(`DELETE FROM leads WHERE assigned_account_id = ?`, [F.ACC]);
        await execute(`UPDATE campaigns SET profile_views_count = 0 WHERE id = ?`, [CAMP]);
        await setCounters({});
    });

    it("a first view counts as a profile view (account and campaign)", async () => {
        const lead = await newLead();
        const r = await firstView(lead);
        expect(r.success).toBe(true);
        expect(await counters()).toMatchObject({ profiles_viewed: 1 });
        expect((await counters()).profiles_reviewed ?? 0).toBe(0);
        expect(await campaignViews()).toBe(1);
    });

    it("a re-view of an accepted lead counts on its own counter, not as a profile view", async () => {
        const lead = await acceptedLead();
        const r = await reView(lead);
        expect(r.success).toBe(true);
        const c = await counters();
        expect(c.profiles_reviewed).toBe(1);
        expect(c.profiles_viewed ?? 0).toBe(0);
        expect(await campaignViews()).toBe(0);
    });

    it("refuses a first view once the day's 14 first views are used, without calling LinkedIn", async () => {
        await setCounters({ profiles_viewed: 14 });
        const lead = await newLead();
        const r = await firstView(lead);
        expect(r).toMatchObject({ success: false, skipped: true, skip_reason: "daily_profile_view_limit" });
        expect(mocks.fetchProfile).not.toHaveBeenCalled();
    });

    it("re-views used up do not block first views (separate counters)", async () => {
        await setCounters({ profiles_reviewed: 14 });
        const fresh = await newLead();
        expect((await firstView(fresh)).success).toBe(true);
        const accepted = await acceptedLead();
        const r = await reView(accepted);
        expect(r).toMatchObject({ success: false, skipped: true, skip_reason: "daily_profile_review_limit" });
    });

    it("the re-view job skips an account whose re-views for the day are used up", async () => {
        await setCounters({ profiles_reviewed: 14 });
        await acceptedLead();
        log.info.mockClear();
        const res = await runReviewJob(null, null, log);
        expect(mocks.fetchProfile).not.toHaveBeenCalled();
        // the job itself stops for this account before it picks a lead (the view step's own check is the second guard)
        expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ account_id: F.ACC }), "[CRON_VIEW_CONNECTED] Daily re-view limit reached for account");
        expect(res.total_viewed).toBe(0);
    });

    it("first views used up do not stop re-views (separate counters)", async () => {
        await setCounters({ profiles_viewed: 14 });
        await acceptedLead();
        await runReviewJob(null, null, log);
        expect(mocks.fetchProfile).toHaveBeenCalledTimes(1);
        expect((await counters()).profiles_reviewed).toBe(1);
    });
});
