/**
 * Real-database check of Efficient mode (migration 107): the column exists and defaults to off, saving it round-trips, saving other settings never touches
 * it, tenancy (one workspace's switch never reaches another), and the whole path from the stored switch to the request sent to the model.
 *
 * Skipped unless DIET_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied (see the PR description).
 * It writes rows into workspaces dt-one and dt-two: never point it at a real database.
 */
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.DIET_TEST_DATABASE_URL;

describe.skipIf(!URL_)("Efficient mode on a real database", () => {
  let execute: any, queryOne: any, closePool: any, svc: any, plan: any;
  const WS1 = "dt-one", WS2 = "dt-two";
  const ctx = (workspaceId: string, role = "owner") => ({ workspaceId, userId: "u-" + role, role, log: { warn() {}, error() {}, info() {} } });

  beforeAll(async () => {
    process.env.DATABASE_URL = URL_;
    ({ execute, queryOne, closePool } = (await import("@plutomis/db")) as any);
    svc = await import("../services/copilot/settings.service.js");
    plan = await import("../services/agent/turn-plan.js");
    await execute(`DELETE FROM copilot_settings WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
  });
  afterAll(async () => {
    await execute(`DELETE FROM copilot_settings WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
    await closePool?.();
  });

  it("the column is a TINYINT(1) that defaults to 0", async () => {
    const c = await queryOne(`SELECT COLUMN_TYPE AS t, COLUMN_DEFAULT AS d, IS_NULLABLE AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'copilot_settings' AND COLUMN_NAME = 'efficient_mode'`);
    assert.deepEqual({ t: c.t, d: String(c.d), n: c.n }, { t: "tinyint(1)", d: "0", n: "NO" });
  });
  it("a workspace with no row, and one saved before the feature, read as off", async () => {
    const db0 = (await import("../services/business-profile/profile.service.js")).realDb;
    assert.equal((await svc.loadSettings(db0, WS1)).efficient_mode, false);
    await execute(`INSERT INTO copilot_settings (workspace_id) VALUES (?)`, [WS1]); // a row that never mentions the column
    assert.equal((await svc.loadSettings(db0, WS1)).efficient_mode, false);
  });
  it("an owner turns it on, it is stored as 1, and saving other settings keeps it", async () => {
    const db = (await import("../services/business-profile/profile.service.js")).realDb;
    const on = await svc.saveSettings(db, ctx(WS1), { efficient_mode: true });
    assert.equal(on.efficient_mode, true);
    assert.equal(Number((await queryOne(`SELECT efficient_mode AS e FROM copilot_settings WHERE workspace_id = ?`, [WS1])).e), 1);
    const renamed = await svc.saveSettings(db, ctx(WS1), { name: "Jarvis", daily_call_budget: 100 });
    assert.equal(renamed.efficient_mode, true);
    assert.equal(renamed.name, "Jarvis");
    const off = await svc.saveSettings(db, ctx(WS1), { efficient_mode: false });
    assert.equal(off.efficient_mode, false);
  });
  it("the first save of a brand new workspace can set it in the same statement", async () => {
    const db = (await import("../services/business-profile/profile.service.js")).realDb;
    const s = await svc.saveSettings(db, ctx(WS2, "admin"), { efficient_mode: true });
    assert.equal(s.efficient_mode, true);
    assert.equal(s.exists, true);
  });
  it("a member or viewer cannot change it and nothing is written", async () => {
    const db = (await import("../services/business-profile/profile.service.js")).realDb;
    await svc.saveSettings(db, ctx(WS1), { efficient_mode: true });
    for (const role of ["member", "viewer"]) {
      await assert.rejects(() => svc.saveSettings(db, ctx(WS1, role), { efficient_mode: false }), (e: any) => e.status === 403);
    }
    assert.equal((await svc.loadSettings(db, WS1)).efficient_mode, true);
  });
  it("tenancy: one workspace's switch never reaches another", async () => {
    const db = (await import("../services/business-profile/profile.service.js")).realDb;
    await svc.saveSettings(db, ctx(WS1), { efficient_mode: false });
    assert.equal((await svc.loadSettings(db, WS1)).efficient_mode, false);
    assert.equal((await svc.loadSettings(db, WS2)).efficient_mode, true);
    await svc.saveSettings(db, ctx(WS1), { efficient_mode: true });
    await svc.saveSettings(db, ctx(WS2), { efficient_mode: false });
    assert.equal((await svc.loadSettings(db, WS1)).efficient_mode, true);
    assert.equal((await svc.loadSettings(db, WS2)).efficient_mode, false);
  });
  it("from the stored switch to the plan of a turn: on gives the safe set, off gives nothing, the kill switch beats a stored on", async () => {
    const db = (await import("../services/business-profile/profile.service.js")).realDb;
    const a = await svc.loadSettings(db, WS1); // on
    const b = await svc.loadSettings(db, WS2); // off
    assert.equal(plan.planAgentTurn("show my tasks", [], a.efficient_mode, {}).diet.workFocus, true);
    assert.equal(plan.planAgentTurn("show my tasks", [], b.efficient_mode, {}).diet.workFocus, false);
    assert.equal(plan.planAgentTurn("show my tasks", [], a.efficient_mode, { AGENT_TOKEN_DIET: "off" }).diet.workFocus, false);
  });
});
