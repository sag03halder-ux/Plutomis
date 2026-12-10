import { describe, it, expect, vi, afterEach } from "vitest";
import {
  buildCommentPrompt,
  buildWorkingHours,
  normalizeKeywords,
  parseKeywordsColumn,
  pickMonitorToManage,
  readSchedule,
  runUntilExpired,
} from "../lib/content-automation.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import {
  ContentAutomationError,
  loadContentAutomation,
  saveContentAutomation,
} from "../services/content-automation.service.js";

afterEach(() => vi.useRealTimers());

describe("normalizeKeywords", () => {
  it("trims, collapses spaces, drops empties and dedupes case-insensitively (first casing wins)", () => {
    expect(normalizeKeywords(["  AI  SDR ", "ai sdr", "", "   ", "Sales Automation", "SALES automation"])).toEqual([
      "AI SDR",
      "Sales Automation",
    ]);
  });

  it("splits a comma or newline separated string", () => {
    expect(normalizeKeywords("a, b\nc,, a")).toEqual(["a", "b", "c"]);
  });

  it("caps length and count", () => {
    expect(normalizeKeywords(["x".repeat(500)])[0]).toHaveLength(200);
    expect(normalizeKeywords(Array.from({ length: 400 }, (_, i) => `k${i}`))).toHaveLength(300);
  });

  it("tolerates junk", () => {
    expect(normalizeKeywords(null)).toEqual([]);
    expect(parseKeywordsColumn("not json")).toEqual([]);
    expect(parseKeywordsColumn('["a","A","b"]')).toEqual(["a", "b"]);
    expect(parseKeywordsColumn(["x", "x"])).toEqual(["x"]);
  });
});

describe("working hours", () => {
  it("round-trips through the shape the feed engine reads", () => {
    const wh = buildWorkingHours({ days: [1, 3, 5], from: "09:00", to: "17:30" });
    expect(wh.monday).toEqual({ active: true, from: "09:00", to: "17:30" });
    expect(wh.tuesday.active).toBe(false);
    expect(readSchedule(JSON.stringify(wh))).toEqual({ days: [1, 3, 5], from: "09:00", to: "17:30" });
  });

  it("reads double-encoded JSON and falls back on garbage / null", () => {
    const wh = buildWorkingHours({ days: [2], from: "08:00", to: "12:00" });
    expect(readSchedule(JSON.stringify(JSON.stringify(wh))).days).toEqual([2]);
    expect(readSchedule(null).days).toEqual([1, 2, 3, 4, 5]);
    expect(readSchedule("{{{").from).toBe("09:00");
  });

  it("is accepted by the REAL isWithinWorkingHours (active day inside the window, inactive day outside)", () => {
    // 2026-11-02 is a Monday; 2026-11-03 a Tuesday. Timezone UTC.
    const hours = buildWorkingHours({ days: [1], from: "09:00", to: "17:00" });
    const at = (iso: string) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(iso));
      return isWithinWorkingHours({ working_hours: JSON.stringify(hours), schedule_timezone: "UTC" });
    };
    expect(at("2026-11-02T10:00:00Z")).toBe(true); // Monday 10:00
    expect(at("2026-11-02T18:00:00Z")).toBe(false); // Monday after hours
    expect(at("2026-11-03T10:00:00Z")).toBe(false); // Tuesday is off
  });
});

describe("runUntilExpired", () => {
  const now = new Date("2026-11-10T12:00:00Z");
  it("never expires without a date", () => expect(runUntilExpired(null, now)).toBe(false));
  it("is still running on the end date itself", () => expect(runUntilExpired("2026-11-10", now)).toBe(false));
  it("expires the day after", () => expect(runUntilExpired("2026-11-09", now)).toBe(true));
  it("accepts a Date", () => expect(runUntilExpired(new Date("2026-11-01T00:00:00Z"), now)).toBe(true));
});

describe("buildCommentPrompt", () => {
  it("carries voice, tone, audience, ICP and forbidden words, and keeps the comment rules", () => {
    const p = buildCommentPrompt({
      voice: { voice_prompt: "dry, specific, founder-to-founder", voice_tone: "casual", voice_audience: "B2B SaaS founders", forbidden_words: "synergy, leverage" },
      icp: { summary: "Heads of sales at 50-200 person SaaS" },
    });
    expect(p).toContain("dry, specific, founder-to-founder");
    expect(p).toContain("Tone: casual.");
    expect(p).toContain("B2B SaaS founders");
    expect(p).toContain("Heads of sales at 50-200 person SaaS");
    expect(p).toContain("synergy, leverage");
    expect(p).toMatch(/Never use em dashes/);
    expect(p).toMatch(/Output only the comment text/);
  });

  it("has sensible defaults with no voice or ICP", () => {
    const p = buildCommentPrompt({ voice: {}, icp: {} });
    expect(p).toContain("plain, warm and direct");
    expect(p).not.toContain("undefined");
    expect(p).not.toContain("Never use these words");
  });
});

describe("pickMonitorToManage", () => {
  const a = { id: "a", enabled: 0 };
  const b = { id: "b", enabled: 1 };
  it("keeps the linked monitor", () => expect(pickMonitorToManage([a, b], "a")).toEqual({ action: "update", monitor: a }));
  it("adopts the first enabled monitor when nothing is linked", () => expect(pickMonitorToManage([a, b], null)).toEqual({ action: "adopt", monitor: b }));
  it("adopts the first monitor when none is enabled", () => expect(pickMonitorToManage([a], null).monitor).toBe(a));
  it("ignores a stale link", () => expect(pickMonitorToManage([b], "gone").action).toBe("adopt"));
  it("creates only when the workspace has none", () => expect(pickMonitorToManage([], null)).toEqual({ action: "create", monitor: null }));
});

// ---------------------------------------------------------------------------
// Service: write-through sync against a recording fake database
// ---------------------------------------------------------------------------

// Before migration 67 the Business Profile tables do not exist: Content Automation must keep working (the write-through is skipped).
const noTable = (sql: string) => {
  if (/business_|profile_versions/.test(sql)) throw Object.assign(new Error("Table 't.business_profiles' doesn't exist"), { code: "ER_NO_SUCH_TABLE", errno: 1146 });
};

function makeDb(data: any = {}) {
  const executed: { sql: string; params: any[] }[] = [];
  const d = { monitors: [], feedJoined: [], feedIds: [], accounts: [], settings: null, voice: null, ...data };
  return {
    executed,
    query: async (sql: string) => {
      noTable(sql);
      // the shared keyword list falls back to the setup row (the profile tables are "missing" in this fake)
      if (sql.includes("keywords FROM content_automation_settings")) return d.settings ? [d.settings] : [];
      if (sql.includes("FROM trend_monitors")) return d.monitors;
      if (sql.includes("FROM feed_automation_settings f")) return d.feedJoined;
      if (sql.includes("SELECT id FROM feed_automation_settings")) return d.feedIds;
      if (sql.includes("FROM linkedin_accounts")) return d.accounts;
      throw new Error("unexpected query: " + sql.slice(0, 60));
    },
    queryOne: async (sql: string) => {
      noTable(sql);
      if (sql.includes("FROM content_automation_settings")) return d.settings;
      if (sql.includes("FROM post_content_configs")) return d.voice;
      if (sql.includes("FROM linkedin_accounts")) return d.accounts[0] ?? null;
      throw new Error("unexpected queryOne: " + sql.slice(0, 60));
    },
    execute: async (sql: string, params: any[]) => {
      noTable(sql);
      executed.push({ sql, params });
      return {};
    },
  };
}

const baseInput = (over: any = {}) => ({
  keywords: ["AI SDR", "sales automation"],
  icp: { summary: "Heads of sales", titles: ["VP Sales"], industries: ["SaaS"] },
  schedule: { days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00", timezone: "Asia/Kolkata" },
  daily_comment_limit: 12,
  run_until: "2026-12-31",
  comments_use_voice: true,
  engines: { trends: true, engagement: true },
  voice: { voice_prompt: "plain and direct", voice_tone: "casual", voice_audience: "founders", forbidden_words: "synergy", post_style: "conversational", post_format: "story" },
  ...over,
});

const run = (db: any, input: any, queues: any = { actionTrendMonitor: { add: vi.fn() } }) =>
  saveContentAutomation(db, { workspaceId: "ws1", userId: "u1", input, queues, log: { warn: vi.fn() } }).then((r) => ({ ...r, queues }));

const find = (db: any, needle: string) => db.executed.filter((e: any) => e.sql.includes(needle));

describe("saveContentAutomation", () => {
  it("saves the keyword list ONCE and copies it nowhere; hours/limit/timezone/prompt still go to the feed rows and the monitor is switched on", async () => {
    const db = makeDb({
      monitors: [{ id: "m1", name: "B2B", keywords: '["old"]', enabled: 0, created_at: "x" }],
      feedIds: [{ id: "f1" }, { id: "f2" }],
    });
    const { report, queues } = await run(db, baseInput());
    const kw = JSON.stringify(["AI SDR", "sales automation"]);

    // no copy of the list on the monitor or on the feed rows
    expect(find(db, "UPDATE trend_monitors SET keywords")).toHaveLength(0);
    const mon = find(db, "UPDATE trend_monitors SET enabled")[0];
    expect(mon.params).toEqual([1, "m1", "ws1"]);

    const feed = find(db, "UPDATE feed_automation_settings")[0];
    expect(feed.sql).not.toContain("keywords");
    expect(feed.sql).toContain("ai_prompt = ?");
    expect(feed.params[0]).toBe("Asia/Kolkata"); // schedule_timezone
    expect(JSON.parse(feed.params[1]).monday).toEqual({ active: true, from: "09:00", to: "17:00" }); // working_hours
    expect(feed.params[2]).toBe(12); // daily_interaction_limit
    expect(feed.params[3]).toBe(1); // is_active
    expect(feed.params[4]).toContain("plain and direct"); // derived comment prompt
    expect(feed.params[feed.params.length - 1]).toBe("ws1");

    const saved = find(db, "INSERT INTO content_automation_settings")[0];
    expect(saved.params[2]).toBe(kw);
    expect(saved.params[7]).toBe("2026-12-31"); // run_until
    expect(saved.params[9]).toBe("m1"); // linked monitor

    expect(report.monitor).toMatchObject({ action: "adopted", id: "m1" });
    expect(report.feed.updated).toBe(2);
    expect(queues.actionTrendMonitor.add).toHaveBeenCalledWith("action:trend-monitor-run", { monitor_id: "m1" }, expect.any(Object));
  });

  it("creates a monitor only when the workspace has none, and queues its first run", async () => {
    const db = makeDb();
    const { report, queues } = await run(db, baseInput({ engines: { trends: true, engagement: false } }));
    expect(find(db, "INSERT INTO trend_monitors")).toHaveLength(1);
    expect(report.monitor.action).toBe("created");
    expect(queues.actionTrendMonitor.add).toHaveBeenCalledTimes(1);
  });

  it("does not re-run a monitor whose keywords did not change and that is already enabled", async () => {
    const db = makeDb({
      monitors: [{ id: "m1", name: "B2B", keywords: "[]", enabled: 1, created_at: "x" }],
      // the shared list before this save (the setup row, because the fake has no profile tables)
      settings: { trend_monitor_id: "m1", keywords: '["sales automation","AI SDR"]' },
    });
    const { queues } = await run(db, baseInput({ engines: { trends: true, engagement: false } }));
    expect(queues.actionTrendMonitor.add).not.toHaveBeenCalled();
  });

  it("leaves the existing comment prompt alone when comments_use_voice is off", async () => {
    const db = makeDb({ feedIds: [{ id: "f1" }] });
    await run(db, baseInput({ comments_use_voice: false, engines: { trends: false, engagement: true } }));
    expect(find(db, "UPDATE feed_automation_settings")[0].sql).not.toContain("ai_prompt");
  });

  it("turning engines off disables the monitor and feed rows", async () => {
    const db = makeDb({ monitors: [{ id: "m1", name: "x", keywords: "[]", enabled: 1, created_at: "x" }], feedIds: [{ id: "f1" }] });
    await run(db, baseInput({ engines: { trends: false, engagement: false } }));
    expect(find(db, "UPDATE trend_monitors SET enabled")[0].params[0]).toBe(0);
    expect(find(db, "UPDATE feed_automation_settings")[0].params[3]).toBe(0);
  });

  it("creates a feed row for the first active account when engagement is on and none exists", async () => {
    const db = makeDb({ accounts: [{ id: "acc1", account_name: "Me" }] });
    const { report } = await run(db, baseInput({ engines: { trends: false, engagement: true } }));
    const ins = find(db, "INSERT INTO feed_automation_settings")[0];
    expect(ins.params[2]).toBe("acc1");
    expect(report.feed.created).toBe(1);
  });

  it("warns instead of failing when engagement is on but there is no active LinkedIn account", async () => {
    const db = makeDb();
    const { report } = await run(db, baseInput({ engines: { trends: false, engagement: true } }));
    expect(find(db, "INSERT INTO feed_automation_settings")).toHaveLength(0);
    expect(report.warnings).toContain("no_active_linkedin_account");
  });

  it("updates the active voice row, or inserts a default one when there is none", async () => {
    const withVoice = makeDb({ voice: { id: "v1" } });
    await run(withVoice, baseInput({ engines: { trends: false, engagement: false }, keywords: [] }));
    expect(find(withVoice, "UPDATE post_content_configs")[0].params.slice(-2)).toEqual(["v1", "ws1"]);

    const noVoice = makeDb();
    await run(noVoice, baseInput({ engines: { trends: false, engagement: false }, keywords: [] }));
    expect(find(noVoice, "INSERT INTO post_content_configs")).toHaveLength(1);
  });

  it("rejects turning an engine on with no keywords, bad hours, or an oversized list", async () => {
    await expect(run(makeDb(), baseInput({ keywords: [] }))).rejects.toBeInstanceOf(ContentAutomationError);
    await expect(run(makeDb(), baseInput({ schedule: { days: [1], from: "17:00", to: "09:00", timezone: "UTC" } }))).rejects.toThrow(/after they start/);
    const huge = Array.from({ length: 300 }, (_, i) => `k${i}-` + "x".repeat(195));
    await expect(run(makeDb(), baseInput({ keywords: huge }))).rejects.toThrow(/too long/);
  });
});

describe("loadContentAutomation", () => {
  it("first visit shows the shared list, never the old copies kept on a feed row or a monitor", async () => {
    const db = makeDb({
      monitors: [{ id: "m1", name: "B2B", keywords: '["AI SDR","pricing"]', enabled: 1, created_at: "x" }],
      feedJoined: [{ id: "f1", linkedin_account_id: "a1", is_active: 1, keywords: '["ai sdr","outbound"]', daily_interaction_limit: 9, working_hours: null, schedule_timezone: "UTC", account_name: "Me" }],
    });
    const s = await loadContentAutomation(db, "ws1");
    expect(s.exists).toBe(false);
    expect(s.settings.keywords).toEqual([]); // the shared list is empty; the one-time merge (cli/merge-shared-keywords) is what folds old copies into it
    expect(s.settings.daily_comment_limit).toBe(9);
    expect(s.settings.engines).toEqual({ trends: true, engagement: true });
    expect(s.targets.monitor).toMatchObject({ id: "m1", will_adopt: true, keyword_count: 0 });
    expect(s.targets.feed[0]).toMatchObject({ account_name: "Me", is_active: true, keyword_count: 0 });
  });

  it("takes run_until from the database's own formatting, not from a timezone-shifted Date", async () => {
    // A DATE stored as 2026-12-01 arrives as local midnight; east of UTC that Date is 2026-11-30 in UTC.
    const db = makeDb({ settings: { keywords: "[]", run_until: new Date("2026-11-30T23:00:00Z"), run_until_str: "2026-12-01", working_hours: null } });
    expect((await loadContentAutomation(db, "ws1")).settings.run_until).toBe("2026-12-01");
  });

  it("reads the saved row once it exists and reports engines from the real engine state", async () => {
    const db = makeDb({
      settings: { keywords: '["a"]', icp: '{"summary":"s","titles":["t"]}', working_hours: JSON.stringify(buildWorkingHours({ days: [1, 2], from: "10:00", to: "14:00" })), schedule_timezone: "UTC", daily_comment_limit: 7, run_until_str: "2026-12-01", comments_use_voice: 0, trend_monitor_id: "m1" },
      monitors: [{ id: "m1", name: "M", keywords: '["a"]', enabled: 0, created_at: "x" }],
    });
    const s = await loadContentAutomation(db, "ws1");
    expect(s.exists).toBe(true);
    expect(s.imported).toBe(false);
    expect(s.settings).toMatchObject({ keywords: ["a"], daily_comment_limit: 7, run_until: "2026-12-01", comments_use_voice: false });
    expect(s.settings.schedule).toEqual({ days: [1, 2], from: "10:00", to: "14:00", timezone: "UTC" });
    expect(s.settings.icp).toEqual({ summary: "s", titles: ["t"], industries: [] });
    expect(s.settings.engines).toEqual({ trends: false, engagement: false });
    expect(s.targets.monitor).toMatchObject({ id: "m1", will_adopt: false });
  });
});
