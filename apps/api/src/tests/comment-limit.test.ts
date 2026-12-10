import { describe, it, expect } from "vitest";
import { COMMENT_LIMIT, SETTINGS_INPUT, normalizeCommentLimit } from "../lib/content-automation-schema.js";
import { TOOL_DEFS, executeTool } from "../services/agent/tools.js";
import { loadContentAutomation } from "../services/content-automation.service.js";

// Comments per day is 1 to 14 (the Feed Automation slider's range), default 10. It used to allow 50.

const valid = (n: number) => ({
  keywords: ["outbound sales"], icp: { summary: "", titles: [], industries: [] },
  schedule: { days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00", timezone: "UTC" },
  daily_comment_limit: n, run_until: null, comments_use_voice: true, engines: { trends: true, engagement: true },
  voice: { voice_prompt: "", voice_tone: "professional", voice_audience: "", forbidden_words: "", post_style: "conversational", post_format: "story" },
});

describe("comments per day range", () => {
  it("is 1 to 14 with a default of 10", () => {
    expect(COMMENT_LIMIT).toEqual({ min: 1, max: 14, default: 10 });
  });
  it("the shared Setup schema accepts 1 and 14 and rejects 0, 15 and 50", () => {
    expect(SETTINGS_INPUT.safeParse(valid(1)).success).toBe(true);
    expect(SETTINGS_INPUT.safeParse(valid(14)).success).toBe(true);
    for (const n of [0, 15, 50, -1, 1.5]) expect(SETTINGS_INPUT.safeParse(valid(n)).success, String(n)).toBe(false);
  });
  it("the agent's proposal tool schema advertises 14 and rejects 15 and 50", async () => {
    const props = (TOOL_DEFS as any[]).find((t) => t.function.name === "propose_setup_changes").function.parameters.properties;
    expect(props.daily_comment_limit).toMatchObject({ minimum: 1, maximum: 14 });
    for (const n of [15, 50]) {
      const out: any = await executeTool("propose_setup_changes", { daily_comment_limit: n }, { db: {}, workspaceId: "ws1", userId: "u1", log: {} } as any);
      expect(out.result.ok, String(n)).toBe(false);
      expect(JSON.stringify(out.result)).toContain("daily_comment_limit");
    }
  });
  it("normalizeCommentLimit clamps an out-of-range stored value instead of trusting it", () => {
    expect(normalizeCommentLimit(50)).toBe(14);
    expect(normalizeCommentLimit(15)).toBe(14);
    expect(normalizeCommentLimit(14)).toBe(14);
    expect(normalizeCommentLimit(7)).toBe(7);
    for (const bad of [0, -3, null, undefined, "abc", NaN]) expect(normalizeCommentLimit(bad as any), String(bad)).toBe(10);
  });
  it("loading Setup shows an old row's 50, or a feed row's 20, as 14", async () => {
    const mk = (settings: any, feed: any[]) => ({
      query: async (sql: string) => (sql.includes("FROM trend_monitors") ? [] : sql.includes("FROM feed_automation_settings f") ? feed : sql.includes("FROM linkedin_accounts") ? [] : []),
      queryOne: async (sql: string) => (sql.includes("FROM content_automation_settings") ? settings : null),
    });
    const withRow: any = await loadContentAutomation(mk({ keywords: '["a b"]', icp: "{}", working_hours: null, schedule_timezone: "UTC", daily_comment_limit: 50, run_until_str: null, comments_use_voice: 1, trend_monitor_id: null }, []) as any, "ws1");
    expect(withRow.settings.daily_comment_limit).toBe(14);
    const fromFeed: any = await loadContentAutomation(mk(null, [{ id: "f1", linkedin_account_id: "a1", is_active: 1, keywords: '["a b"]', daily_interaction_limit: 20, working_hours: null, schedule_timezone: "UTC", account_name: "Me" }]) as any, "ws1");
    expect(fromFeed.settings.daily_comment_limit).toBe(14);
  });
});
