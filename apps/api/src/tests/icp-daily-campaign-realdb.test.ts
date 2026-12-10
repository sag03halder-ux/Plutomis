/**
 * A Daily ICP leads sheet that a running campaign uses: the people the daily job adds ("pending") must be picked up by the campaign by themselves
 * (cron:initialize-leads), exactly like the people of a LinkedIn search sheet. Before the sheet type was known to the shared constants, those leads
 * were given the wrong start status and were never contacted.
 *
 * Skipped unless ICP_CAMPAIGN_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied. It writes rows into
 * the workspace icp-camp-ws: never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it, beforeAll, afterAll, vi } from "vitest";
import { LEAD_SHEET_TYPE, getInitialProcessStep, getInitialStatus, isOutbound, supportsMultiAccount } from "@plutomis/shared-constants";

const URL_ = process.env.ICP_CAMPAIGN_TEST_DATABASE_URL;

describe("shared constants know the Daily ICP leads sheet", () => {
  it("starts its leads like a LinkedIn search sheet", () => {
    expect(LEAD_SHEET_TYPE.ICP_DAILY).toBe("icp_daily");
    expect(getInitialStatus("icp_daily")).toBe(getInitialStatus("linkedin_search"));
    expect(getInitialProcessStep("icp_daily")).toBe(getInitialProcessStep("linkedin_search"));
    expect(supportsMultiAccount("icp_daily")).toBe(true);
    expect(isOutbound("icp_daily")).toBe(true);
    // an unknown type still falls back to "pending", so nothing else changed
    expect(getInitialStatus("something_else")).toBe("pending");
  });
});

describe.skipIf(!URL_)("a campaign picks up the people a Daily ICP leads sheet adds", () => {
  const WS = "icp-camp-ws";
  const ACC = randomUUID(), CAMP = randomUUID(), SHEET = randomUUID(), SHEET2 = randomUUID(), CAMP2 = randomUUID();
  let execute: any, query: any, closePool: any, run: any;
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const lead = async (sheet: string, n: number) => {
    const id = randomUUID();
    await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', NOW(), NOW())`, [id, WS, sheet, `p-${id.slice(0, 8)}-${n}`, `Lead ${n}`, `Lead${n}`]);
    return id;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = URL_;
    ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
    ({ runCronInitializeLeadsJob: run } = await import("../queues/cron-initialize-leads.job.js"));
    await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [WS, WS, "u-icp"]);
    await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status) VALUES (?, ?, ?, ?, ?, 'ICP sender', 'active')`, [ACC, WS, `uni-${ACC.slice(0, 6)}`, `prov-${ACC.slice(0, 6)}`, "u-icp"]);
    for (const [id, type] of [[SHEET, "icp_daily"], [SHEET2, "linkedin_search"]]) {
      await execute(`INSERT INTO lead_sheets (id, name, workspace_id, type, source_type, lead_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, NOW(), NOW())`, [id, `sheet ${type}`, WS, type, type]);
    }
    for (const [id, sheet] of [[CAMP, SHEET], [CAMP2, SHEET2]]) {
      await execute(`INSERT INTO campaigns (id, workspace_id, name, status, linkedin_account_id, linkedin_account_ids, lead_sheet_id) VALUES (?, ?, 'camp', 'active', ?, ?, ?)`, [id, WS, ACC, JSON.stringify([ACC]), sheet]);
    }
  });
  afterAll(async () => {
    for (const t of ["leads", "campaigns", "lead_sheets", "linkedin_accounts"]) await execute(`DELETE FROM ${t} WHERE workspace_id = ?`, [WS]).catch(() => undefined);
    await execute(`DELETE FROM workspaces WHERE id = ?`, [WS]);
    await closePool?.();
  });

  it("an ICP sheet's pending leads enter the campaign (assigned, started like a search sheet) and are not picked twice", async () => {
    const icp = [await lead(SHEET, 1), await lead(SHEET, 2), await lead(SHEET, 3)];
    const search = [await lead(SHEET2, 1)];
    const out = await run(null, null, log);
    expect(out.success).toBe(true);
    const rows = await query(`SELECT id, status, process_step, campaign_id, assigned_account_id, lead_sheet_id FROM leads WHERE workspace_id = ?`, [WS]);
    const byId = new Map(rows.map((r: any) => [r.id, r]));
    const control: any = byId.get(search[0]!);
    for (const id of icp) {
      const r: any = byId.get(id);
      expect(r.campaign_id).toBe(CAMP);
      expect(r.assigned_account_id).toBe(ACC);
      // the same start state a LinkedIn search sheet's leads get: not "pending" any more, so the next run leaves them alone
      expect([r.status, r.process_step]).toEqual([control.status, control.process_step]);
      expect(r.status).not.toBe("pending");
    }
    const again = await run(null, null, log);
    expect(again.total_initialized).toBe(0);
  });
});
