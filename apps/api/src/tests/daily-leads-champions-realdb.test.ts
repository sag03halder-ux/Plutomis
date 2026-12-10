/**
 * The champions source on a real database: who is watched (people who know you, not in a live sequence, not ignored, not already on the
 * sheet, not looked at lately), and a connected Daily ICP lead starting at the follow-up (no profile view, no connection request).
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB with the schema and migrations applied (195 creates daily_lead_watch).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

describe.skipIf(!URL_)("Daily ICP champions on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    const WS = `ws-champ-${randomUUID().slice(0, 8)}`, OTHER = `${WS}-other`;
    const SHEET = randomUUID(), ACC = randomUUID();
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const lead = async (over: Record<string, any>) => {
        const row = { id: randomUUID(), workspace_id: WS, lead_sheet_id: `${SHEET}-old`, name: "Old Contact", status: "replied", created_at: ago(120), updated_at: ago(60), ...over };
        await execute(`INSERT INTO leads (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, Object.values(row));
        return row.id as string;
    };

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        await execute(`INSERT INTO lead_sheets (id, workspace_id, name, type, source_type, linkedin_account_id, lead_count) VALUES (?, ?, 'ICP', 'icp_daily', 'icp_daily', ?, 0)`, [SHEET, WS, ACC]);
    });
    afterAll(async () => {
        for (const t of ["leads", "campaigns", "lead_sheets", "linkedin_accounts", "daily_lead_watch"]) await execute?.(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS, OTHER]).catch(() => undefined);
        await closePool?.();
    });

    it("watches people who know you, newest first, and leaves out everyone who should be left alone", async () => {
        const { championWatchList } = await import("../services/daily-leads/daily-leads.service.js");
        await lead({ profile_id: "pA", name: "Ann", company_id: "oldA", current_company: "Old A" });                 // replied two months ago: watched
        await lead({ profile_id: "pB", status: "accepted", updated_at: ago(10) });                                   // a live follow-up sequence
        await lead({ profile_id: "pC" });
        await lead({ profile_id: "pC", lead_sheet_id: SHEET, status: "pending", updated_at: ago(90) });              // already on this sheet
        await lead({ profile_id: "pD" });
        await lead({ profile_id: "pD", status: "ignored", updated_at: ago(90) });                                    // a person ignored them
        await lead({ profile_id: "pE", status: "accepted", updated_at: ago(90) });                                   // accepted three months ago
        await lead({ profile_id: "pF", status: "messaged", updated_at: ago(70) });                                   // messaged ten weeks ago
        await lead({ profile_id: "pG", status: "connection_sent" });                                                 // does not know you yet
        await lead({ profile_id: "pH", workspace_id: OTHER });                                                       // another workspace
        await lead({ profile_id: "pI" });
        await lead({ profile_id: "pI", status: "connection_sent", lead_sheet_id: "x", updated_at: ago(90) });        // in another sequence

        const list = await championWatchList({ id: SHEET, workspace_id: WS });
        expect(list.map((w) => w.profile_id)).toEqual(["pA", "pF", "pE"]);
        expect(list[0]).toEqual({ profile_id: "pA", name: "Ann", known_company_id: "oldA", known_company: "Old A", relation: "replied" });
        expect(list[1].relation).toBe("accepted");
        expect((await championWatchList({ id: SHEET, workspace_id: WS }, 1)).map((w) => w.profile_id)).toEqual(["pA"]);
    });

    it("remembers each person's headline per workspace, and the latest one wins", async () => {
        const { lastChampionHeadlines, recordChampionHeadline } = await import("../services/daily-leads/daily-leads.service.js");
        await recordChampionHeadline(WS, "pA", "Head of Growth at Old A");
        await recordChampionHeadline(WS, "pA", "VP Sales at Acme");
        await recordChampionHeadline(OTHER, "pA", "Something else");
        await recordChampionHeadline(WS, "pLong", "x".repeat(800));
        const seen = await lastChampionHeadlines(WS, ["pA", "pLong", "pNone"]);
        expect(seen.get("pA")).toBe("VP Sales at Acme");
        expect(seen.get("pLong")).toHaveLength(500);
        expect(seen.has("pNone")).toBe(false);
    });

    it("a connected Daily ICP lead starts at the follow-up when it joins the campaign; any other lead starts as before", async () => {
        const { runCronInitializeLeadsJob } = await import("../queues/cron-initialize-leads.job.js");
        await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, weekly_connection_limit) VALUES (?, ?, ?, ?, 'u1', 'Acc', 'active', 100)`, [ACC, WS, `uni-${ACC}`, `prov-${ACC}`]);
        const camp = randomUUID();
        await execute(`INSERT INTO campaigns (id, workspace_id, name, status, linkedin_account_id, linkedin_account_ids, lead_sheet_id, follow_up_messages) VALUES (?, ?, 'ICP', 'active', ?, ?, ?, '[]')`, [camp, WS, ACC, JSON.stringify([ACC]), SHEET]);
        await execute(`DELETE FROM leads WHERE lead_sheet_id = ?`, [SHEET]);
        const champ = await lead({ profile_id: "pChamp", lead_sheet_id: SHEET, status: "pending", connection_status: "connected", updated_at: new Date() });
        const plain = await lead({ profile_id: "pPlain", lead_sheet_id: SHEET, status: "pending", updated_at: new Date() });
        await runCronInitializeLeadsJob(null, null, log, {});
        const rows = await query(`SELECT id, status, process_step, connection_status, accepted_date, campaign_id, assigned_account_id FROM leads WHERE id IN (?, ?)`, [champ, plain]);
        const by = Object.fromEntries(rows.map((r: any) => [r.id, r]));
        expect(by[champ]).toMatchObject({ status: "accepted", process_step: "follow_up_message", connection_status: "connected", campaign_id: camp, assigned_account_id: ACC });
        expect(by[champ].accepted_date).not.toBeNull();
        expect(by[plain]).toMatchObject({ status: "initialized", process_step: "profile_view", campaign_id: camp });
        expect(by[plain].accepted_date).toBeNull();
    });

    it("a connected lead goes to the sheet's own account in a multi-account campaign; given to an account it is not connected to, it starts as usual", async () => {
        const { runCronInitializeLeadsJob } = await import("../queues/cron-initialize-leads.job.js");
        const ACC2 = randomUUID(), ACC3 = randomUUID();
        for (const id of [ACC2, ACC3]) {
            await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, weekly_connection_limit) VALUES (?, ?, ?, ?, 'u1', 'Acc', 'active', 100)`, [id, WS, `uni-${id}`, `prov-${id}`]);
        }
        // the sheet's account (ACC) is the second account of the campaign: round robin would give the first lead to ACC2
        const multiSheet = randomUUID();
        await execute(`INSERT INTO lead_sheets (id, workspace_id, name, type, source_type, linkedin_account_id, lead_count) VALUES (?, ?, 'ICP multi', 'icp_daily', 'icp_daily', ?, 0)`, [multiSheet, WS, ACC]);
        await execute(`INSERT INTO campaigns (id, workspace_id, name, status, linkedin_account_id, linkedin_account_ids, lead_sheet_id, follow_up_messages) VALUES (?, ?, 'ICP multi', 'active', ?, ?, ?, '[]')`, [randomUUID(), WS, ACC2, JSON.stringify([ACC2, ACC]), multiSheet]);
        const champ = await lead({ profile_id: "pMulti", lead_sheet_id: multiSheet, status: "pending", connection_status: "connected", updated_at: new Date() });
        // a campaign that does not use the sheet's account at all
        const otherSheet = randomUUID();
        await execute(`INSERT INTO lead_sheets (id, workspace_id, name, type, source_type, linkedin_account_id, lead_count) VALUES (?, ?, 'ICP other', 'icp_daily', 'icp_daily', ?, 0)`, [otherSheet, WS, ACC]);
        await execute(`INSERT INTO campaigns (id, workspace_id, name, status, linkedin_account_id, linkedin_account_ids, lead_sheet_id, follow_up_messages) VALUES (?, ?, 'ICP other', 'active', ?, ?, ?, '[]')`, [randomUUID(), WS, ACC3, JSON.stringify([ACC3]), otherSheet]);
        const stranger = await lead({ profile_id: "pStranger", lead_sheet_id: otherSheet, status: "pending", connection_status: "connected", updated_at: new Date() });
        await runCronInitializeLeadsJob(null, null, log, {});
        const rows = await query(`SELECT id, status, process_step, connection_status, accepted_date, assigned_account_id FROM leads WHERE id IN (?, ?)`, [champ, stranger]);
        const by = Object.fromEntries(rows.map((r: any) => [r.id, r]));
        expect(by[champ]).toMatchObject({ status: "accepted", process_step: "follow_up_message", connection_status: "connected", assigned_account_id: ACC });
        expect(by[stranger]).toMatchObject({ status: "initialized", process_step: "profile_view", connection_status: null, assigned_account_id: ACC3 });
        expect(by[stranger].accepted_date).toBeNull();
    });
});
