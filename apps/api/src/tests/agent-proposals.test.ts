import { describe, it, expect } from "vitest";
import { applySetupChanges, diffSetup, formFromState } from "../lib/agent-setup-changes.js";
import { loadContentAutomation } from "../services/content-automation.service.js";
import { ProposalError, applyProposal, dismissProposal } from "../services/agent/proposals.service.js";

// Before migration 67 the Business Profile tables do not exist: the setup save skips its write-through.
const noTable = (sql: string) => {
  if (/business_|profile_versions/.test(sql)) throw Object.assign(new Error("Table 't.business_profiles' doesn't exist"), { code: "ER_NO_SUCH_TABLE", errno: 1146 });
};

type Opts = { proposal?: any; claimRows?: number; failOn?: RegExp; keywords?: string };

function makeDb(o: Opts = {}) {
  const executed: { sql: string; params: any[] }[] = [];
  const asked: { sql: string; params: any[] }[] = [];
  const data = {
    settings: { keywords: o.keywords ?? '["AI SDR"]', icp: "{}", working_hours: null, schedule_timezone: "UTC", daily_comment_limit: 10, run_until_str: null, comments_use_voice: 1, trend_monitor_id: "m1" },
    monitors: [{ id: "m1", name: "M", keywords: o.keywords ?? '["AI SDR"]', enabled: 1, created_at: "x" }],
  };
  const db = {
    executed, asked,
    query: async (sql: string) => {
      noTable(sql);
      // the shared keyword list falls back to the setup row (the profile tables are "missing" in this fake)
      if (sql.includes("keywords FROM content_automation_settings")) return data.settings ? [data.settings] : [];
      if (sql.includes("FROM trend_monitors")) return data.monitors;
      if (sql.includes("FROM feed_automation_settings f") || sql.includes("SELECT id FROM feed_automation_settings")) return [];
      if (sql.includes("FROM linkedin_accounts")) return [];
      throw new Error("unexpected query " + sql.slice(0, 60));
    },
    queryOne: async (sql: string, params: any[]) => {
      noTable(sql);
      if (sql.includes("FROM agent_proposals")) { asked.push({ sql, params }); return o.proposal ?? null; }
      if (sql.includes("FROM content_automation_settings")) return data.settings;
      if (sql.includes("FROM post_content_configs")) return { id: "v1", voice_tone: "casual" };
      throw new Error("unexpected queryOne " + sql.slice(0, 60));
    },
    execute: async (sql: string, params: any[]) => {
      noTable(sql);
      if (o.failOn?.test(sql)) throw new Error("boom: " + sql.slice(0, 30));
      executed.push({ sql, params });
      if (sql.includes("SET status = 'applying'")) return { affectedRows: o.claimRows ?? 1 };
      return { affectedRows: 1 };
    },
  };
  return db;
}

/** A proposal exactly as propose_setup_changes would have stored it against the CURRENT state. */
async function proposalFor(changes: any, status = "pending") {
  const probe = makeDb();
  const state = await loadContentAutomation(probe, "ws1");
  const before = formFromState(state);
  const diff = diffSetup(before, applySetupChanges(before, changes));
  return { id: "p1", workspace_id: "ws1", user_id: "u1", status, changes: JSON.stringify(changes), diff: JSON.stringify(diff) };
}
const args = (extra: any = {}) => ({ proposalId: "p1", workspaceId: "ws1", userId: "u1", queues: { actionTrendMonitor: { add: async () => {} } }, log: { warn() {} }, ...extra });
const statuses = (db: any) => db.executed.filter((e: any) => e.sql.includes("UPDATE agent_proposals")).map((e: any) => e.sql.match(/status = '(\w+)'/)?.[1] ?? e.params[0]);

describe("applyProposal", () => {
  it("claims, saves through the SAME save path as the Setup page, and marks applied", async () => {
    const db = makeDb({ proposal: await proposalFor({ keywords_add: ["outbound sales"] }) });
    const out = await applyProposal(db, args());
    expect(statuses(db)).toEqual(["applying", "applied"]);
    // the list is saved ONCE (the setup row here, because the fake has no profile tables); the monitor is not given a copy
    const saved = db.executed.find((e) => e.sql.includes("INSERT INTO content_automation_settings"))!;
    expect(JSON.parse(saved.params[2])).toEqual(["AI SDR", "outbound sales"]);
    expect(db.executed.some((e) => /UPDATE trend_monitors SET keywords/.test(e.sql))).toBe(false);
    expect(out.report.monitor).toMatchObject({ action: "updated" });
  });

  it("only ever looks the proposal up by id AND workspace AND user", async () => {
    const db = makeDb({ proposal: await proposalFor({ keywords_add: ["x"] }) });
    await applyProposal(db, args());
    expect(db.asked[0].params).toEqual(["p1", "ws1", "u1"]);
    expect(db.asked[0].sql).toMatch(/workspace_id = \? AND user_id = \?/);
  });

  it("404s a proposal that is not this user's (nothing is written)", async () => {
    const db = makeDb({ proposal: null });
    await expect(applyProposal(db, args())).rejects.toMatchObject({ code: "not_found", status: 404 });
    expect(db.executed).toHaveLength(0);
  });

  it.each(["applied", "dismissed", "stale", "applying"])("refuses a proposal that is already %s, without touching anything", async (status) => {
    const db = makeDb({ proposal: await proposalFor({ keywords_add: ["x"] }, status) });
    await expect(applyProposal(db, args())).rejects.toMatchObject({ code: "not_pending", status: 409 });
    expect(db.executed).toHaveLength(0);
  });

  it("loses a double-click race cleanly: the second claim affects 0 rows and nothing is saved", async () => {
    const db = makeDb({ proposal: await proposalFor({ keywords_add: ["x"] }), claimRows: 0 });
    await expect(applyProposal(db, args())).rejects.toMatchObject({ code: "not_pending" });
    expect(db.executed.map((e) => e.sql).some((s) => s.includes("trend_monitors"))).toBe(false);
  });

  it("marks it STALE and applies nothing when the setup changed since it was proposed", async () => {
    const proposal = await proposalFor({ keywords_add: ["outbound sales"] });
    // the user has since edited their keywords in Setup: the diff the card showed is no longer true
    const db = makeDb({ proposal, keywords: '["AI SDR","outbound sales"]' });
    await expect(applyProposal(db, args())).rejects.toMatchObject({ code: "stale", status: 409 });
    expect(statuses(db)).toEqual(["applying", "stale"]);
    expect(db.executed.some((e) => e.sql.includes("UPDATE trend_monitors"))).toBe(false);
  });

  it("releases the proposal back to pending if saving fails, so a failure does not burn it", async () => {
    const db = makeDb({ proposal: await proposalFor({ keywords_add: ["x"] }), failOn: /UPDATE trend_monitors/ });
    await expect(applyProposal(db, args())).rejects.toThrow(/boom/);
    expect(statuses(db)).toEqual(["applying", "pending"]);
  });

  it("never applies a change that fails the Setup page's own validation", async () => {
    const bad = await proposalFor({ keywords_add: ["x"] });
    const tampered = { ...bad, changes: JSON.stringify({ keywords_add: ["x"], schedule: { from: "20:00", to: "08:00" } }), diff: bad.diff };
    const db = makeDb({ proposal: tampered });
    await expect(applyProposal(db, args())).rejects.toBeInstanceOf(ProposalError);
    expect(db.executed.some((e) => e.sql.includes("UPDATE trend_monitors"))).toBe(false);
  });
});

describe("dismissProposal", () => {
  it("dismisses a pending proposal belonging to this user and workspace", async () => {
    const db = makeDb();
    await dismissProposal(db, { proposalId: "p1", workspaceId: "ws1", userId: "u1" });
    const e = db.executed[0];
    expect(e.sql).toMatch(/status = 'pending'/);
    expect(e.params).toEqual(["p1", "ws1", "u1"]);
  });
  it("409s when it was already handled or is not theirs", async () => {
    const db: any = { execute: async () => ({ affectedRows: 0 }) };
    await expect(dismissProposal(db, { proposalId: "p1", workspaceId: "ws1", userId: "u1" })).rejects.toMatchObject({ code: "not_pending", status: 409 });
  });
});
