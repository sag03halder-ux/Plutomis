/**
 * cron:view-connected-profiles re-views leads that ACCEPTED, and nothing before acceptance.
 *
 * On 2026-11-07 the job also took every lead with no connection_status ("v1 stuck leads"): six brand-new leads (status initialized, step
 * profile_view) were viewed as post-connection views, their step never moved to the connection request, and the views spent the account's
 * daily view budget, so only 7 of the 14 leads set up that day got a connection request.
 *
 * Real database (the job's SQL is what matters); viewProfile is faked so no Unipile call is made and we can see which lead the job picked.
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB with the schema and migrations applied.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sopFixture, type Fixture } from "./helpers/sop-fixture.js";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

const mocks = vi.hoisted(() => ({ viewProfile: vi.fn(async (_db: any, args: any) => ({ success: true, lead_id: args.lead_id })) }));
vi.mock("@plutomis/db", async (importOriginal) => (await import("./helpers/sop-fixture.js")).claimStandIn(importOriginal as any));
vi.mock("../services/view-profile.service.js", () => ({ viewProfile: (...a: any[]) => (mocks.viewProfile as any)(...a) }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: vi.fn(), fetchLinkedInProfile: vi.fn(), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));

describe.skipIf(!URL_)("cron:view-connected-profiles leaves first-view leads alone", () => {
    let execute: any, query: any, queryOne: any, closePool: any, runJob: any;
    let F: Fixture;
    let CAMP: string;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const picked = () => mocks.viewProfile.mock.calls.map((c: any[]) => c[1].lead_id);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ runCronViewConnectedProfilesJob: runJob } = await import("../queues/cron-view-connected-profiles.job.js"));
        F = sopFixture("vcf", { execute, query, queryOne });
        await F.seed();
        CAMP = await F.campaign({ name: "First views", working_hours: null });
    });
    afterAll(async () => {
        await F?.cleanup();
        await closePool?.();
    });
    beforeEach(async () => {
        mocks.viewProfile.mockClear();
        await execute(`DELETE FROM leads WHERE assigned_account_id = ?`, [F.ACC]);
    });

    // the leads the daily pipeline is working on: no connection_status yet
    const newLead = () => F.lead(CAMP, { status: "initialized", process_step: "profile_view", connection_status: null, accepted_date: null, scheduled_for: new Date() });
    const viewedWaitingForRequest = () => F.lead(CAMP, { status: "profile_viewed", process_step: "connection_request", connection_status: null, accepted_date: null });

    const requestSent = () => F.lead(CAMP, { status: "connection_sent", process_step: "wait_acceptance", connection_status: null, accepted_date: null });

    it("does not take a new lead that waits for its first profile view", async () => {
        await newLead();
        await runJob(null, null, log);
        expect(picked()).toEqual([]);
    });

    it("does not take a viewed lead that waits for its connection request", async () => {
        await viewedWaitingForRequest();
        await runJob(null, null, log);
        expect(picked()).toEqual([]);
    });

    it("does not take a lead whose request is sent and pending (no connection_status)", async () => {
        await requestSent();
        await runJob(null, null, log);
        expect(picked()).toEqual([]);
    });

    it("does not take an older lead with no step and no connection_status", async () => {
        await F.lead(CAMP, { status: "connection_sent", process_step: null, connection_status: null, accepted_date: null });
        await F.lead(CAMP, { status: null, process_step: null, connection_status: null, accepted_date: null });
        await runJob(null, null, log);
        expect(picked()).toEqual([]);
    });

    it("does not take a lead that was already re-viewed after accepting (connection_status viewed)", async () => {
        await F.lead(CAMP, { status: "accepted", process_step: "follow_up_message", connection_status: "viewed" });
        await runJob(null, null, log);
        expect(picked()).toEqual([]);
    });

    it("re-views a lead that accepted, as a post-connection view, and skips every pre-acceptance lead around it", async () => {
        await newLead();
        await viewedWaitingForRequest();
        await requestSent();
        const accepted = await F.lead(CAMP, { status: "accepted", process_step: "follow_up_message", connection_status: "connected" });
        await runJob(null, null, log);
        expect(picked()).toEqual([accepted]);
        expect(mocks.viewProfile.mock.calls[0][1].post_connection_view).toBe(true);
    });

    it("also takes an older row marked accepted without a connection_status", async () => {
        await newLead();
        const legacy = await F.lead(CAMP, { status: "accepted", process_step: "follow_up_message", connection_status: null });
        await runJob(null, null, log);
        expect(picked()).toEqual([legacy]);
    });

    it("never takes an ignored accepted lead", async () => {
        await F.lead(CAMP, { status: "ignored", process_step: "follow_up_message", connection_status: "connected" });
        await runJob(null, null, log);
        expect(picked()).toEqual([]);
    });
});
