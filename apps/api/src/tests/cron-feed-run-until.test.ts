import { describe, it, expect, vi, beforeEach } from "vitest";

// The Content Automation "run until" filter in the scheduled feed dispatcher.
const { state, settingsRows, inlineAction } = vi.hoisted(() => ({
  state: { ended: [] as any[], endedThrows: false },
  settingsRows: [
    { id: "s-ended", workspace_id: "ws-ended", linkedin_account_id: "a1", daily_interaction_limit: 10, interactions_today: 0 },
    { id: "s-live", workspace_id: "ws-live", linkedin_account_id: "a2", daily_interaction_limit: 10, interactions_today: 0 },
  ],
  inlineAction: vi.fn(async (_db: any, args: any) => ({ success: true, settings_id: args.settings_id })),
}));

vi.mock("@plutomis/db", () => ({
  query: vi.fn(async (sql: string) => {
    if (sql.includes("content_automation_settings")) {
      if (state.endedThrows) throw Object.assign(new Error("Table 'content_automation_settings' doesn't exist"), { code: "ER_NO_SUCH_TABLE" });
      return state.ended;
    }
    if (sql.includes("FROM feed_automation_settings")) return settingsRows;
    throw new Error("unexpected query: " + sql.slice(0, 50));
  }),
  queryOne: vi.fn(async () => ({ id: "acc", status: "active", account_name: "Acc", daily_metrics: null, weekly_message_limit: null })),
}));
vi.mock("../lib/cronDelayUtils.js", () => ({ applyCronDelay: async () => {} }));
vi.mock("../services/feed-auto-account.service.js", () => ({ runFeedAutoAccountAction: inlineAction }));

import { runCronFeedAutomationJob } from "../queues/cron-feed-automation.job.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const dispatched = (r: any) => r.details.filter((d: any) => d.action === "would_dispatch").map((d: any) => d.settings_id);

beforeEach(() => {
  state.ended = [];
  state.endedThrows = false;
  inlineAction.mockClear();
});

describe("cron:feed-automation run_until filter", () => {
  it("skips a workspace whose Content Automation end date has passed, and runs the others", async () => {
    state.ended = [{ workspace_id: "ws-ended" }];
    const r = await runCronFeedAutomationJob(null, null, log, { dryRun: true });
    expect(dispatched(r)).toEqual(["s-live"]);
  });

  it("runs everything when nothing has ended", async () => {
    const r = await runCronFeedAutomationJob(null, null, log, { dryRun: true });
    expect(dispatched(r).sort()).toEqual(["s-ended", "s-live"]);
  });

  it("behaves exactly as before when migration 31 is not applied (table missing)", async () => {
    state.endedThrows = true;
    const r = await runCronFeedAutomationJob(null, null, log, { dryRun: true });
    expect(dispatched(r).sort()).toEqual(["s-ended", "s-live"]);
    expect(log.warn).toHaveBeenCalled();
  });

  it("does not filter a manual inline run (it is deliberate)", async () => {
    state.ended = [{ workspace_id: "ws-ended" }];
    await runCronFeedAutomationJob(null, null, log, { inline: true });
    expect(inlineAction).toHaveBeenCalledTimes(2);
  });
});
