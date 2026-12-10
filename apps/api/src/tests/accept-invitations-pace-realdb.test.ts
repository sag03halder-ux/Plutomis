/**
 * Incoming invitations, end to end on a real database: set up while the day's connection budget is used up, then accepted, with an invitation that
 * is gone stopped instead of holding the queue. See accept-invitations-pace.test.ts for why.
 *
 * Unipile is faked (fetch). Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB with the schema and migrations applied.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sopFixture, type Fixture } from "./helpers/sop-fixture.js";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

vi.mock("../lib/unipile.js", () => ({ unipileFetch: vi.fn(), fetchLinkedInProfile: vi.fn(), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../lib/cron-delay.js", () => ({ applyCronDelay: async () => undefined }));

describe.skipIf(!URL_)("incoming invitations: own pace, end to end", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let F: Fixture;
    let INV: string, OUT: string;
    const INV_SHEET = () => `${F.SHEET}-inv`;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const today = new Date().toISOString().slice(0, 10);
    const posts: string[] = [];
    const realFetch = globalThis.fetch;

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        F = sopFixture("invpace", { execute, query, queryOne });
        await F.seed();
        // the day's 14 are already used by outreach
        await execute(`UPDATE linkedin_accounts SET weekly_connection_limit = 100, daily_metrics = ? WHERE id = ?`, [JSON.stringify({ [today]: { leads_initialized: 14, connections_sent: 14 } }), F.ACC]);
        await execute(`INSERT INTO lead_sheets (id, workspace_id, name, type, source_type, linkedin_account_id, lead_count) VALUES (?, ?, 'Incoming Invitations', 'incoming_invitations', 'incoming_invitations', ?, 3)`, [INV_SHEET(), F.WS, F.ACC]);
        await execute(`INSERT INTO lead_sheets (id, workspace_id, name, type, source_type, linkedin_account_id, lead_count) VALUES (?, ?, 'Outreach', 'linkedin_search', 'linkedin_search', ?, 1)`, [F.SHEET, F.WS, F.ACC]);
        INV = await F.campaign({ name: "Inbound Invitations", lead_sheet_id: INV_SHEET(), lead_sheet_type: "incoming_invitations", accept_incoming_requests: 1, working_hours: null, linkedin_account_ids: [F.ACC] });
        OUT = await F.campaign({ name: "Outreach", lead_sheet_id: F.SHEET, working_hours: null, linkedin_account_ids: [F.ACC] });
        const fresh = { campaign_id: null, assigned_account_id: null, accepted_date: null, connection_status: null, scheduled_for: null, status: "pending", process_step: null };
        for (const inv of ["inv-a", "inv-gone", "inv-b"]) {
            await F.lead(null as any, { ...fresh, lead_sheet_id: INV_SHEET(), invitation_id: inv, invitation_shared_secret: `secret-${inv}` });
        }
        await F.lead(null as any, { ...fresh, lead_sheet_id: F.SHEET });
        globalThis.fetch = vi.fn(async (url: any, init: any) => {
            const u = String(url);
            if (init?.method === "POST" && u.includes("/users/invite/received/")) {
                posts.push(u.split("/").pop()!);
                if (u.endsWith("/inv-gone")) return { ok: false, status: 404, text: async () => '{"type":"errors/resource_not_found"}', json: async () => ({}) } as any;
                return { ok: true, status: 200, json: async () => ({ object: "UserInvitationHandled" }), text: async () => "" } as any;
            }
            if (u.includes("/api/v1/users/")) return { ok: true, status: 200, json: async () => ({ first_name: "Jordan", last_name: "Lee", headline: "Head of Sales" }) } as any;
            return { ok: false, status: 500, json: async () => ({}), text: async () => "" } as any;
        }) as any;
    });
    afterAll(async () => {
        globalThis.fetch = realFetch;
        await execute?.(`DELETE FROM lead_sheets WHERE id IN (?, ?)`, [INV_SHEET(), F.SHEET]).catch(() => undefined);
        await F?.cleanup();
        await closePool?.();
    });

    it("sets up the invitations although the day's 14 are used, leaves the outreach lead waiting, and does not count the invitations", async () => {
        const { runCronInitializeLeadsJob } = await import("../queues/cron-initialize-leads.job.js");
        await runCronInitializeLeadsJob(null, null, log, {});
        const inv = await query(`SELECT status, process_step, assigned_account_id, campaign_id FROM leads WHERE lead_sheet_id = ?`, [INV_SHEET()]);
        expect(inv).toHaveLength(3);
        for (const r of inv) expect(r).toMatchObject({ status: "initialized", process_step: "accept_invitation", assigned_account_id: F.ACC, campaign_id: INV });
        const out = await query(`SELECT status, process_step, campaign_id FROM leads WHERE lead_sheet_id = ?`, [F.SHEET]);
        expect(out).toEqual([expect.objectContaining({ status: "pending", process_step: null, campaign_id: null })]);
        const acc = await queryOne(`SELECT daily_metrics FROM linkedin_accounts WHERE id = ?`, [F.ACC]);
        const m = typeof acc.daily_metrics === "string" ? JSON.parse(acc.daily_metrics) : acc.daily_metrics;
        expect(m[today].leads_initialized).toBe(14);
        void OUT;
    });

    it("accepts one invitation per tick, stops the one that is gone, and gets through all three in three ticks", async () => {
        const { runCronAcceptInvitationsJob } = await import("../queues/cron-accept-invitations.job.js");
        for (let i = 0; i < 3; i++) await runCronAcceptInvitationsJob(null, null, log, {});
        expect(posts.sort()).toEqual(["inv-a", "inv-b", "inv-gone"]);
        const rows = await query(`SELECT invitation_id, status, process_step, connection_status, error_message FROM leads WHERE lead_sheet_id = ? ORDER BY invitation_id`, [INV_SHEET()]);
        const by = Object.fromEntries(rows.map((r: any) => [r.invitation_id, r]));
        expect(by["inv-a"]).toMatchObject({ status: "accepted", process_step: "follow_up_message", connection_status: "connected" });
        expect(by["inv-b"]).toMatchObject({ status: "accepted", process_step: "follow_up_message", connection_status: "connected" });
        expect(by["inv-gone"]).toMatchObject({ status: "failed", process_step: "failed" });
        expect(by["inv-gone"].error_message).toMatch(/Invitation no longer available/);
        // the dates are written (strict MariaDB used to refuse the ISO strings, so no invitation was ever recorded as accepted)
        const dates = await query(`SELECT accepted_date, scheduled_for, profile_viewed_date FROM leads WHERE lead_sheet_id = ? AND status = 'accepted'`, [INV_SHEET()]);
        expect(dates).toHaveLength(2);
        for (const d of dates) for (const v of Object.values(d)) expect(Math.abs(new Date(v as any).getTime() - Date.now())).toBeLessThan(120_000);
        expect(log.error.mock.calls.filter((c: any[]) => /Incorrect datetime/.test(JSON.stringify(c)))).toEqual([]);
        // a fourth tick has nothing left to do
        posts.length = 0;
        await runCronAcceptInvitationsJob(null, null, log, {});
        expect(posts).toEqual([]);
    });
});
