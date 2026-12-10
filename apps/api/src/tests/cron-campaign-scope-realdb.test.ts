/**
 * The LinkedIn crons only look at leads of the account's ACTIVE campaigns, and never at ignored leads.
 *
 * Each cron reads the account's oldest N leads in a step and acts on the first that belongs to an active campaign. The campaign check used to run
 * after the LIMIT: on 2026-11-12 100 leads of a paused campaign held the 20 places of cron:send-connections for one account (and 1,622 old
 * accepted leads the 50 places of cron:handle-accepted), so the active campaign sent no connection request and no follow-up, with no error.
 *
 * Here one account has a paused campaign with 30 OLD leads at every step (older than anything of the active campaign, so they sort first) and an
 * active campaign with an ignored lead (also older) and one real lead. Every cron must pick the active campaign's real lead.
 *
 * Real database (the SQL is what matters). Unipile, the profile view call and the queues are faked. Skipped unless CRM_TEST_DATABASE_URL points at
 * a throwaway MariaDB with the schema and migrations applied.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sopFixture, type Fixture } from "./helpers/sop-fixture.js";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

const mocks = vi.hoisted(() => ({ viewProfile: vi.fn(async (_db: any, args: any) => ({ success: true, lead_id: args.lead_id })) }));
vi.mock("@plutomis/db", async (importOriginal) => (await import("./helpers/sop-fixture.js")).claimStandIn(importOriginal as any));
vi.mock("../services/view-profile.service.js", () => ({ viewProfile: (...a: any[]) => (mocks.viewProfile as any)(...a) }));
vi.mock("../services/check-connection.service.js", () => ({ checkConnection: async () => ({ is_connected: false }) }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: vi.fn(), fetchLinkedInProfile: vi.fn(), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../lib/cron-delay.js", () => ({ applyCronDelay: async () => undefined }));

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

describe.skipIf(!URL_)("LinkedIn crons only take leads of the account's active campaigns", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let jobs: Record<string, any>;
    let F: Fixture;
    let ACTIVE: string, PAUSED: string;
    const PAUSED_SHEET = () => `${F.SHEET}-paused`;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const queue = () => ({ getJobCounts: async () => ({ waiting: 0 }), getJob: async () => null, add: vi.fn(async (..._a: any[]) => ({})) });
    /** lead ids the cron enqueued (or viewed) for THIS fixture's account: other test files share the database */
    const mine = async (ids: string[]) => {
        if (!ids.length) return [];
        const rows = await query(`SELECT id FROM leads WHERE assigned_account_id = ? AND id IN (${ids.map(() => "?").join(",")})`, [F.ACC, ...ids]);
        const set = new Set(rows.map((r: any) => r.id));
        return ids.filter((id) => set.has(id));
    };
    const enqueued = (q: any) => mine(q.add.mock.calls.map((c: any[]) => c[1]?.lead_id).filter(Boolean));

    /** 30 old leads of the paused campaign in one state (they sort before every active-campaign lead) */
    const pausedBacklog = async (over: Record<string, any>) => {
        for (let i = 0; i < 30; i++) {
            await F.lead(PAUSED, { lead_sheet_id: PAUSED_SHEET(), created_at: ago(60), updated_at: ago(60), accepted_date: ago(60), scheduled_for: ago(60), ...over });
        }
        // and 30 with no campaign at all, sheet of no campaign (the leads the account-id repair moved onto the account)
        for (let i = 0; i < 30; i++) {
            await F.lead(null as any, { lead_sheet_id: `${F.SHEET}-orphan`, created_at: ago(59), updated_at: ago(59), accepted_date: ago(59), scheduled_for: ago(59), ...over });
        }
    };
    /** an ignored lead of the ACTIVE campaign, older than the real one: it must never be taken */
    const ignored = (over: Record<string, any>) => F.lead(ACTIVE, { created_at: ago(30), updated_at: ago(30), accepted_date: ago(30), scheduled_for: ago(30), ...over, status: "ignored", process_step: "ignored" });

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        jobs = {
            connect: (await import("../queues/cron-send-connections.job.js")).runCronSendConnectionsJob,
            view: (await import("../queues/cron-view-profiles.job.js")).runCronViewProfilesJob,
            review: (await import("../queues/cron-view-connected-profiles.job.js")).runCronViewConnectedProfilesJob,
            followUp: (await import("../queues/cron-handle-accepted.job.js")).runCronHandleAcceptedJob,
            inmail: (await import("../queues/cron-send-inmails.job.js")).runCronSendInMailsJob,
        };
        F = sopFixture("scope", { execute, query, queryOne });
        await F.seed();
        PAUSED = await F.campaign({ name: "Old paused", status: "paused", lead_sheet_id: PAUSED_SHEET(), working_hours: null, message_template: "Old {{first_name}}", follow_up_messages: [{ message: "Old follow-up", delay: 0 }], enable_inmail: 1, inmail_body: "Old InMail" });
        ACTIVE = await F.campaign({ name: "Active", working_hours: null, message_template: "Hi {{first_name}}", follow_up_messages: [{ message: "Hello again {{first_name}}", delay: 0 }], enable_inmail: 1, inmail_body: "InMail hi" });
    });
    afterAll(async () => {
        await F?.cleanup();
        await closePool?.();
    });
    beforeEach(async () => {
        mocks.viewProfile.mockClear();
        log.warn.mockClear();
        await execute(`DELETE FROM leads WHERE assigned_account_id = ?`, [F.ACC]);
    });

    it("cron:send-connections sends the active campaign's lead, not the paused backlog or the ignored lead", async () => {
        const state = { status: "profile_viewed", process_step: "connection_request", connection_status: null, accepted_date: null };
        await pausedBacklog(state);
        await ignored(state);
        const lead = await F.lead(ACTIVE, { ...state, updated_at: ago(1) });
        const q = queue();
        await jobs.connect(null, q, log);
        expect(await enqueued(q)).toEqual([lead]);
        expect(q.add.mock.calls.find((c: any[]) => c[1].lead_id === lead)?.[1].message).toBe("Hi Jordan");
    });

    it("cron:view-profiles views the active campaign's lead", async () => {
        const state = { status: "initialized", process_step: "profile_view", connection_status: null, accepted_date: null };
        await pausedBacklog(state);
        await ignored(state);
        const lead = await F.lead(ACTIVE, { ...state, scheduled_for: ago(1) });
        const q = queue();
        await jobs.view(null, q, log);
        expect(await enqueued(q)).toEqual([lead]);
    });

    it("cron:view-connected-profiles re-views the active campaign's accepted lead, as that campaign", async () => {
        const state = { status: "accepted", process_step: "follow_up_message", connection_status: "connected" };
        await pausedBacklog(state);
        await ignored({ ...state, connection_status: "connected" });
        const lead = await F.lead(ACTIVE, { ...state, accepted_date: ago(1) });
        await jobs.review(null, null, log);
        const picked = await mine(mocks.viewProfile.mock.calls.map((c: any[]) => c[1].lead_id));
        expect(picked).toEqual([lead]);
        expect(mocks.viewProfile.mock.calls.find((c: any[]) => c[1].lead_id === lead)?.[1].campaign_id).toBe(ACTIVE);
    });

    it("cron:handle-accepted sends the active campaign's follow-up", async () => {
        const state = { status: "accepted", process_step: "follow_up_message", connection_status: "viewed", sent_follow_up_indexes: null };
        await pausedBacklog(state);
        await ignored(state);
        const lead = await F.lead(ACTIVE, { ...state, accepted_date: ago(2) });
        const q = queue();
        await jobs.followUp(null, q, log);
        expect(await enqueued(q)).toEqual([lead]);
    });

    it("cron:send-inmails sends the active campaign's InMail", async () => {
        const state = { status: "initialized", process_step: "profile_view", is_open_profile: 1, inmail_sent_date: null };
        await pausedBacklog(state);
        await ignored({ ...state, is_open_profile: 1 });
        const lead = await F.lead(ACTIVE, { ...state, created_at: ago(1) });
        const q = queue();
        await jobs.inmail(null, q, log);
        expect(await enqueued(q)).toEqual([lead]);
    });

    it("cron:initialize-leads starts the pending lead of the sheet and never an ignored one", async () => {
        const { runCronInitializeLeadsJob } = await import("../queues/cron-initialize-leads.job.js");
        await execute(`INSERT IGNORE INTO lead_sheets (id, workspace_id, name, type, source_type, lead_count) VALUES (?, ?, 'Scope sheet', 'linkedin_search', 'linkedin_search', 0)`, [F.SHEET, F.WS]);
        const fresh = { campaign_id: null, assigned_account_id: null, accepted_date: null, connection_status: null, scheduled_for: null };
        const ign = await F.lead(null as any, { ...fresh, status: "ignored", process_step: "ignored", ignored_previous_status: "pending", created_at: ago(5) });
        const pending = await F.lead(null as any, { ...fresh, status: "pending", process_step: null, created_at: ago(1) });
        try {
            await runCronInitializeLeadsJob(null, null, log, {});
            const rows = await query(`SELECT id, status, process_step, assigned_account_id, campaign_id FROM leads WHERE id IN (?, ?)`, [ign, pending]);
            const byId = Object.fromEntries(rows.map((r: any) => [r.id, r]));
            expect(byId[ign]).toMatchObject({ status: "ignored", process_step: "ignored", assigned_account_id: null, campaign_id: null });
            expect(byId[pending]).toMatchObject({ status: "initialized", process_step: "profile_view", assigned_account_id: F.ACC, campaign_id: ACTIVE });
        }
        finally {
            await execute(`DELETE FROM leads WHERE id IN (?, ?)`, [ign, pending]);
            await execute(`DELETE FROM lead_sheets WHERE id = ?`, [F.SHEET]);
            await execute(`UPDATE linkedin_accounts SET daily_metrics = NULL WHERE id = ?`, [F.ACC]);
        }
    });

    it("does nothing (and does not warn) when only the paused campaign has leads", async () => {
        await pausedBacklog({ status: "profile_viewed", process_step: "connection_request", connection_status: null });
        const q = queue();
        await jobs.connect(null, q, log);
        expect(await enqueued(q)).toEqual([]);
        expect(log.warn.mock.calls.filter((c: any[]) => c[0]?.account_id === F.ACC)).toEqual([]);
    });

    it("takes the most overdue lead across two active campaigns (not always the first campaign)", async () => {
        const OTHER = await F.campaign({ name: "Second active", lead_sheet_id: `${F.SHEET}-second`, working_hours: null, message_template: "Second {{first_name}}" });
        try {
            const state = { status: "profile_viewed", process_step: "connection_request", connection_status: null, accepted_date: null };
            await F.lead(ACTIVE, { ...state, updated_at: ago(1) });
            const older = await F.lead(OTHER, { ...state, lead_sheet_id: `${F.SHEET}-second`, updated_at: ago(3) });
            const q = queue();
            await jobs.connect(null, q, log);
            expect(await enqueued(q)).toEqual([older]);
            expect(q.add.mock.calls.find((c: any[]) => c[1].lead_id === older)?.[1].message).toBe("Second Jordan");
        }
        finally {
            await execute(`DELETE FROM leads WHERE campaign_id = ?`, [OTHER]);
            await execute(`DELETE FROM campaigns WHERE id = ?`, [OTHER]);
        }
    });
});
