/**
 * Incoming invitations have their own pace (owner's decision, 2026-11-16).
 *
 * Leads of an incoming invitations sheet used to be set up (pending -> accept_invitation) from the account's daily connection budget (14 a day at
 * 100/week). On 2026-11-16 an outreach campaign used all 14 at 14:01 UTC, so the invitations campaign switched on at 17:39 set up nothing and accepted
 * nobody. Accepting an invitation sends no connection request, so those leads no longer use or count against that budget; cron:accept-invitations
 * still accepts one per account every 15 minutes in working hours. Every other sheet type keeps the budget exactly as before.
 *
 * Also: one invitation that cannot be accepted no longer holds the queue (the same lead was picked every tick).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(),
    query: vi.fn(),
    execute: vi.fn(),
    incrementCampaignMetric: vi.fn(),
    acceptInvitation: vi.fn(),
}));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.incrementCampaignMetric }));
vi.mock("../services/accept-invitation.service.js", () => ({ acceptInvitation: mocks.acceptInvitation }));

import { INCOMING_INVITATIONS_INIT_BATCH, runCronInitializeLeadsJob, usesConnectionBudget } from "../queues/cron-initialize-leads.job.js";
import { invitationGone, runCronAcceptInvitationsJob } from "../queues/cron-accept-invitations.job.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";

const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const ACC = "acc-1";
const today = new Date().toISOString().slice(0, 10);
const usedUp = JSON.stringify({ [today]: { leads_initialized: 14, connections_sent: 14 } });

function initWorld(sheetType: string, dailyMetrics: string | null, pending: number) {
    mocks.query.mockImplementation(async (sql: string, params: any[]) => {
        if (sql.includes("FROM campaigns")) return [{ id: "camp-1", name: "C", status: "active", lead_sheet_id: "sheet-1", linkedin_account_ids: JSON.stringify([ACC]), linkedin_account_id: null, working_hours: null }];
        if (sql.includes("FROM lead_sheets")) return [{ type: sheetType, source_type: sheetType }];
        if (sql.includes("FROM linkedin_accounts")) return [{ id: ACC, account_name: "Robin", status: "active", weekly_connection_limit: 100, daily_metrics: dailyMetrics }];
        if (sql.includes("FROM leads")) return Array.from({ length: Math.min(pending, Number(params[params.length - 1])) }, (_, i) => ({ id: `lead-${i}`, status: "pending" }));
        return [];
    });
    mocks.execute.mockImplementation(async () => ({ affectedRows: 1 }));
}
const initUpdates = () => mocks.execute.mock.calls.filter((c: any[]) => /^UPDATE leads SET assigned_account_id/.test(c[0]));

beforeEach(() => {
    for (const m of Object.values(mocks)) m.mockReset();
});

describe("usesConnectionBudget", () => {
    it("is false only for incoming invitations", () => {
        expect(usesConnectionBudget("incoming_invitations")).toBe(false);
        expect(usesConnectionBudget("INCOMING_INVITATIONS")).toBe(false);
        for (const t of ["linkedin_search", "sales_navigator", "post_engagers", "icp_daily", "custom_list", "existing_connections", "sent_connection_requests", "LINKEDIN_SEARCH", ""]) {
            expect(usesConnectionBudget(t)).toBe(true);
        }
    });
});

describe("cron:initialize-leads and the daily connection budget", () => {
    it("sets up invitation leads when the day's 14 are already used, as accept_invitation, and does not count them", async () => {
        initWorld("incoming_invitations", usedUp, 104);
        const result: any = await runCronInitializeLeadsJob({}, null, log());
        const ups = initUpdates();
        expect(ups).toHaveLength(INCOMING_INVITATIONS_INIT_BATCH);
        expect(result.total_initialized).toBe(INCOMING_INVITATIONS_INIT_BATCH);
        // assigned_account_id, assigned_at, status, process_step, ...
        expect(ups[0][1][0]).toBe(ACC);
        expect(ups[0][1][2]).toBe("initialized");
        expect(ups[0][1][3]).toBe("accept_invitation");
        expect(mocks.incrementCampaignMetric).not.toHaveBeenCalled();
    });

    it("sets up only what is pending when fewer than a batch wait", async () => {
        initWorld("incoming_invitations", null, 7);
        const result: any = await runCronInitializeLeadsJob({}, null, log());
        expect(result.total_initialized).toBe(7);
        expect(mocks.incrementCampaignMetric).not.toHaveBeenCalled();
    });

    it("keeps the budget for every other sheet: nothing is set up once the 14 are used", async () => {
        for (const t of ["linkedin_search", "icp_daily", "post_engagers"]) {
            mocks.execute.mockReset();
            initWorld(t, usedUp, 30);
            const result: any = await runCronInitializeLeadsJob({}, null, log());
            expect(initUpdates()).toHaveLength(0);
            expect(result.total_initialized).toBe(0);
        }
        expect(mocks.incrementCampaignMetric).not.toHaveBeenCalled();
    });

    it("keeps the budget for every other sheet: at most 14 a day, and they are counted", async () => {
        initWorld("linkedin_search", null, 30);
        const result: any = await runCronInitializeLeadsJob({}, null, log());
        expect(result.total_initialized).toBe(14);
        expect(mocks.incrementCampaignMetric).toHaveBeenCalledTimes(1);
        expect(mocks.incrementCampaignMetric.mock.calls[0][1]).toMatchObject({ metric_name: "leads_initialized", account_id: ACC, increment_by: 14 });
    });
});

describe("cron:accept-invitations: one invitation that fails never holds the queue", () => {
    function acceptWorld() {
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM campaigns")) return [{ id: "camp-1", name: "Inbound", status: "active", accept_incoming_requests: 1, lead_sheet_id: "sheet-1", linkedin_account_ids: JSON.stringify([ACC]), working_hours: null }];
            if (sql.includes("FROM leads")) return [{ id: "lead-stuck", status: "initialized", process_step: "accept_invitation" }];
            return [];
        });
        mocks.queryOne.mockImplementation(async () => ({ id: ACC, status: "active" }));
        mocks.execute.mockImplementation(async () => ({ affectedRows: 1 }));
    }

    it("takes the lead touched longest ago", async () => {
        acceptWorld();
        mocks.acceptInvitation.mockResolvedValue({ success: true });
        await runCronAcceptInvitationsJob({}, null, log());
        const sel = mocks.query.mock.calls.find((c: any[]) => String(c[0]).includes("FROM leads"));
        expect(sel?.[0]).toMatch(/process_step = \? ORDER BY updated_at ASC LIMIT 1/);
        expect(mocks.acceptInvitation).toHaveBeenCalledWith({}, { lead_id: "lead-stuck", action: "accept", campaign_id: "camp-1" }, expect.anything());
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("stops a lead whose invitation is gone (404/410), with a note", async () => {
        for (const status of [404, 410]) {
            acceptWorld();
            mocks.acceptInvitation.mockRejectedValue(new LinkedInServiceError(status, '{"type":"errors/resource_not_found"}'));
            const result: any = await runCronAcceptInvitationsJob({}, null, log());
            expect(result.errors).toBe(1);
            const [sql, params] = mocks.execute.mock.calls[0];
            expect(sql).toMatch(/SET status = 'failed', process_step = 'failed', error_message = \?/);
            expect(sql).toMatch(/WHERE id = \? AND process_step = 'accept_invitation'/);
            expect(params[0]).toMatch(/Invitation no longer available/);
            expect(params[2]).toBe("lead-stuck");
            mocks.execute.mockReset();
        }
    });

    it("sends any other failure to the back of the queue and keeps the lead", async () => {
        for (const err of [new LinkedInServiceError(500, "oops"), new LinkedInServiceError(429, "slow down"), new LinkedInServiceError(400, "bad"), new Error("network down")]) {
            acceptWorld();
            mocks.acceptInvitation.mockRejectedValue(err);
            await runCronAcceptInvitationsJob({}, null, log());
            const [sql, params] = mocks.execute.mock.calls[0];
            expect(sql).toBe("UPDATE leads SET updated_at = ? WHERE id = ? AND process_step = 'accept_invitation'");
            expect(params[1]).toBe("lead-stuck");
            mocks.execute.mockReset();
        }
    });

    it("writes nothing on a dry run", async () => {
        acceptWorld();
        const result: any = await runCronAcceptInvitationsJob({}, null, log(), { dryRun: true });
        expect(result.total_accepted).toBe(1);
        expect(mocks.acceptInvitation).not.toHaveBeenCalled();
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("invitationGone reads the status out of the service's error", () => {
        expect(invitationGone(new LinkedInServiceError(404, "x"))).toBe(true);
        expect(invitationGone(new LinkedInServiceError(410, "x"))).toBe(true);
        expect(invitationGone(new LinkedInServiceError(400, "x"))).toBe(false);
        expect(invitationGone(new LinkedInServiceError(500, "404"))).toBe(false);
        expect(invitationGone(undefined)).toBe(false);
        expect(invitationGone(new Error("404"))).toBe(false); // only the connection service's own errors carry a status
    });
});
