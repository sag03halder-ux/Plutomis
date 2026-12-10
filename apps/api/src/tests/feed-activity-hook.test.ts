import { describe, it, expect, vi, beforeEach } from "vitest";

// The hook that writes feed_activity after a feed automation run: it records the outcome and can never change or fail the run.
const { state } = vi.hoisted(() => ({ state: { executes: [] as any[], executeThrows: false, accountStatus: "disconnected" } }));
vi.mock("@plutomis/db", () => ({
  queryOne: vi.fn(async (sql: string) => {
    if (sql.includes("FROM feed_automation_settings")) return { id: "s1", workspace_id: "ws1", linkedin_account_id: "acc1", is_active: 1 };
    if (sql.includes("FROM linkedin_accounts")) return { id: "acc1", status: state.accountStatus, account_id: "u1" };
    return null; // no previous activity row
  }),
  execute: vi.fn(async (sql: string, params: any[]) => {
    if (state.executeThrows) throw new Error("db down");
    state.executes.push({ sql, params });
  }),
  query: vi.fn(async () => []),
}));

import { runFeedAutoAccountAction } from "../services/feed-auto-account.service.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
beforeEach(() => { state.executes = []; state.executeThrows = false; state.accountStatus = "disconnected"; });

describe("feed automation run records its outcome", () => {
  it("writes a skipped row and stamps the settings row, returning the unchanged result", async () => {
    const result: any = await runFeedAutoAccountAction({}, { settings_id: "s1", workspace_id: "ws1" }, log);
    expect(result).toMatchObject({ success: true, skipped: true, reason: "account_not_active" });
    const insert = state.executes.find((e) => e.sql.includes("INSERT INTO feed_activity"));
    expect(insert.params[1]).toBe("ws1");
    expect(insert.params).toContain("skipped");
    expect(insert.params).toContain("account_not_active");
    expect(state.executes.some((e) => e.sql.includes("UPDATE feed_automation_settings SET last_outcome"))).toBe(true);
  });

  it("a failing log write changes nothing about the run and does not throw", async () => {
    state.executeThrows = true;
    const result: any = await runFeedAutoAccountAction({}, { settings_id: "s1", workspace_id: "ws1" }, log);
    expect(result).toMatchObject({ success: true, skipped: true, reason: "account_not_active" });
    expect(log.warn).toHaveBeenCalled();
  });
});
