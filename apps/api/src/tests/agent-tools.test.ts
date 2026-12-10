import { describe, it, expect, vi } from "vitest";
import { TOOL_DEFS, executeTool } from "../services/agent/tools.js";

// Before migration 67 the Business Profile tables do not exist: the setup reads and saves skip the profile.
const noTable = (sql: string) => {
  if (/business_|profile_versions/.test(sql)) throw Object.assign(new Error("Table 't.business_profiles' doesn't exist"), { code: "ER_NO_SUCH_TABLE", errno: 1146 });
};

function makeDb(data: any = {}) {
  const executed: { sql: string; params: any[] }[] = [];
  const queries: { sql: string; params: any[] }[] = [];
  const d = { trends: [], generated: [], manual: [], monitors: [], feedJoined: [], accounts: [], settings: null, voice: null, topic: null, linked: [], ...data };
  return {
    executed, queries,
    query: async (sql: string, params: any[] = []) => {
      noTable(sql);
      // the shared keyword list falls back to the setup row (the profile tables are "missing" in this fake)
      if (sql.includes("keywords FROM content_automation_settings")) return d.settings ? [d.settings] : [];
      queries.push({ sql, params });
      if (sql.includes("FROM trending_topics")) return d.trends;
      if (sql.includes("FROM generated_posts") && sql.includes("trend_id")) return d.linked;
      if (sql.includes("FROM generated_posts")) return d.generated;
      if (sql.includes("FROM scheduled_posts")) return d.manual;
      if (sql.includes("FROM trend_monitors")) return d.monitors;
      if (sql.includes("FROM feed_automation_settings f")) return d.feedJoined;
      if (sql.includes("FROM linkedin_accounts")) return d.accounts;
      throw new Error("unexpected query: " + sql.slice(0, 70));
    },
    queryOne: async (sql: string) => {
      noTable(sql);
      if (sql.includes("FROM content_automation_settings")) return d.settings;
      if (sql.includes("FROM post_content_configs")) return d.voice;
      if (sql.includes("FROM trending_topics")) return d.topic;
      throw new Error("unexpected queryOne: " + sql.slice(0, 70));
    },
    execute: async (sql: string, params: any[]) => { executed.push({ sql, params }); return { affectedRows: 1 }; },
  };
}
const ctx = (db: any, over: any = {}) => ({ db, pool: {}, workspaceId: "ws1", userId: "u1", conversationId: "c1", log: { error: vi.fn() }, ...over });
const trend = (o: any = {}) => ({ id: "t1", ai_trend_name: "Outreach raises $120M", topic_title: "x", ai_summary: "S".repeat(500), ai_signal_score: 92, ai_sentiment: "positive", cross_source_count: 3, matched_keywords: '["AI SDR"]', ai_analyzed_at: "2026-10-30T10:00:00Z", created_at: "2026-10-30T09:00:00Z", ...o });

describe("tool definitions", () => {
  it("are valid function tools with unique names", () => {
    const names = TOOL_DEFS.map((t: any) => t.function.name);
    expect(new Set(names).size).toBe(names.length);
    // The Content Automation tools come first and in this order; the workspace suite tools (migration 59) are appended after
    // them and are covered by agent-suite-registry.test.ts.
    expect(names.slice(0, 19)).toEqual(["get_setup", "list_trends", "get_trend", "list_posts", "create_post_from_trend", "create_post", "list_post_options", "get_post", "revise_post", "run_trend_scan", "search_workspace", "load_skill", "propose_setup_changes", "list_docs", "read_doc", "suggest_doc_edit", "list_canvases", "read_canvas", "propose_canvas_changes"]);
    for (const t of TOOL_DEFS as any[]) expect(t.function.parameters.type).toBe("object");
  });
  it("gives the agent NO tool that applies settings (only a proposal tool)", () => {
    const names = TOOL_DEFS.map((t: any) => t.function.name);
    // set_doc_ai_use (Company Brain, migration 66) only PREPARES a change: the person presses Apply on a card (see agent-suite-registry.test.ts).
    // save_interview_answer (migration 71) only stores one plain text answer in the person's own setup interview; it changes no setting (proactive-realdb.test.ts).
    expect(names.filter((n: string) => n !== "set_doc_ai_use" && n !== "save_interview_answer").some((n: string) => /apply|save|update_setup|set_/.test(n))).toBe(false);
  });
});

describe("load_skill and post direction", () => {
  it("load_skill returns a real skill's text and its reference list", async () => {
    const out: any = await executeTool("load_skill", { name: "linkedin-post-writer" }, ctx(makeDb()));
    expect(out.ui).toBeNull();
    expect(out.result.ok).toBe(true);
    expect(out.result.content).toContain("Post Writer");
    expect(out.result.references).toContain("references/humanizer-checklist.md");
  });
  it("load_skill refuses an unknown skill and lists what exists", async () => {
    const out: any = await executeTool("load_skill", { name: "../../etc/passwd" }, ctx(makeDb()));
    expect(out.result.ok).toBe(false);
    expect(out.result.available).toContain("linkedin-post-writer");
  });
  it("create_post_from_trend passes the direction to the generator, trimmed", async () => {
    const generatePost = vi.fn(async () => ({ ok: true, generated_post_id: "p1", content: "body", model: "m" }));
    const db = makeDb({ topic: { ai_trend_name: "T", topic_title: "T" } });
    await executeTool("create_post_from_trend", { trend_id: "t1", direction: "  contrarian hook for founders  " }, ctx(db, { generatePost }));
    expect((generatePost.mock.calls[0] as any)[2].direction).toBe("contrarian hook for founders");
  });
  it("create_post_from_trend works without a direction and rejects an oversized one", async () => {
    const generatePost = vi.fn(async () => ({ ok: true, generated_post_id: "p1", content: "body", model: "m" }));
    const db = makeDb({ topic: { ai_trend_name: "T", topic_title: "T" } });
    await executeTool("create_post_from_trend", { trend_id: "t1" }, ctx(db, { generatePost }));
    expect((generatePost.mock.calls[0] as any)[2].direction).toBeUndefined();
    const bad: any = await executeTool("create_post_from_trend", { trend_id: "t1", direction: "x".repeat(601) }, ctx(db, { generatePost }));
    expect(bad.result.ok).toBe(false);
    expect(generatePost).toHaveBeenCalledTimes(1);
  });
});

describe("get_setup", () => {
  it("lists the connected LinkedIn accounts so the agent knows whether engagement can be switched on", async () => {
    const withAcc: any = await executeTool("get_setup", {}, ctx(makeDb({ accounts: [{ id: "a1", account_name: "Dana Lee" }] })));
    expect(withAcc.result.linkedin_accounts).toEqual(["Dana Lee"]);
    // ...and their ids, so a campaign or lead sheet can be created without asking the person for an id
    expect(withAcc.result.sender_accounts).toEqual([{ id: "a1", name: "Dana Lee" }]);
    const none: any = await executeTool("get_setup", {}, ctx(makeDb()));
    expect(none.result.linkedin_accounts).toEqual([]);
    expect(none.result.sender_accounts).toEqual([]);
    expect(none.result.saved).toBe(false);
    expect(none.result.sender_accounts_note).toMatch(/no connected LinkedIn account/);
  });
  it("sender_accounts are the caller's own accounts: a teammate's account is not offered, because every tool would refuse it", async () => {
    const db = makeDb({ accounts: [{ id: "a1", account_name: "Dana Lee" }] });
    await executeTool("get_setup", {}, ctx(db));
    const own = db.queries.filter((q) => q.sql.includes("FROM linkedin_accounts") && q.sql.includes("user_id = ?"));
    expect(own).toHaveLength(1);
    expect(own[0].params).toEqual(["ws1", "u1"]);
  });
});

describe("post types and the new tools", () => {
  it("list_post_options gives the agent the same 20 formulas, goals, lengths and angles the picker uses", async () => {
    const out: any = await executeTool("list_post_options", {}, ctx(makeDb()));
    expect(out.ui).toBeNull();
    expect(out.result.formulas).toHaveLength(20);
    expect(out.result.formulas[3]).toMatchObject({ code: "F4", name: "Time-Anchor Confession", goals: ["comments"] });
    expect(out.result.goals.map((g: any) => g.value)).toEqual(["comments", "reposts", "likes", "saves"]);
    expect(out.result.angles).toHaveLength(10);
    expect(JSON.stringify(out.result)).not.toContain("```");
  });
  it("create_post_from_trend passes formula, goal, length and angle through (codes upper-cased)", async () => {
    const generatePost = vi.fn(async () => ({ ok: true, generated_post_id: "p1", content: "body", formula: { code: "F10", name: "Contrarian + Historical Receipts" }, needs_input: [], unverified_numbers: [] }));
    const db = makeDb({ topic: { ai_trend_name: "T", topic_title: "T" } });
    const out: any = await executeTool("create_post_from_trend", { trend_id: "t1", formula_code: "f10", goal: "comments", length: "long", angle_code: "a1" }, ctx(db, { generatePost }));
    const arg = (generatePost.mock.calls[0] as any)[2];
    expect(arg).toMatchObject({ trend_id: "t1", formula_code: "F10", goal: "comments", length: "long", angle_code: "A1" });
    expect(out.result.formula.code).toBe("F10");
    expect(out.ui.data.formula.name).toContain("Contrarian");
  });
  it("create_post writes from the user's topic with no trend, and carries warnings to the card", async () => {
    const generatePost = vi.fn(async () => ({ ok: true, generated_post_id: "p2", content: "body", formula: { code: "F4", name: "Time-Anchor Confession" }, needs_input: ["your real number"], unverified_numbers: ["2019"], short_on_material: true }));
    const out: any = await executeTool("create_post", { topic: "We dropped the take-home test. Time to hire fell from 52 to 31 days.", formula_code: "F4" }, ctx(makeDb(), { generatePost }));
    const arg = (generatePost.mock.calls[0] as any)[2];
    expect(arg.trend_id).toBeNull();
    expect(arg.topic).toContain("take-home");
    expect(out.result.needs_input).toEqual(["your real number"]);
    expect(out.ui.data.trend_id).toBeNull();
    expect(out.ui.data.notes.join(" ")).toMatch(/Fill in: your real number/);
    expect(out.ui.data.notes.join(" ")).toMatch(/Check these numbers.*2019/);
    expect(out.ui.data.notes.join(" ")).toMatch(/short/);
  });
  it("create_post validates: topic needed, formula code shape, goal enum", async () => {
    const generatePost = vi.fn();
    for (const bad of [{}, { topic: "x" }, { topic: "fine topic", formula_code: "G4" }, { topic: "fine topic", goal: "viral" }]) {
      const out: any = await executeTool("create_post", bad, ctx(makeDb(), { generatePost }));
      expect(out.result.ok, JSON.stringify(bad)).toBe(false);
    }
    expect(generatePost).not.toHaveBeenCalled();
  });
  it("a failed draft explains why, including an unknown formula", async () => {
    const out: any = await executeTool("create_post", { topic: "something to write", formula_code: "F99" }, ctx(makeDb(), { generatePost: async () => ({ ok: false, reason: "unknown_formula" }) }));
    expect(out.result.message).toContain("list_post_options");
  });
  it("get_post reads an AI draft in full, or a manual post with the HTML stripped, and scopes to the workspace", async () => {
    const db: any = makeDb();
    db.queryOne = async (sql: string, params: any[]) => {
      db.seen = { sql, params };
      if (sql.includes("FROM generated_posts")) return { id: "g1", status: "review", content: "Full text", post_type: "F4" };
      return null;
    };
    const out: any = await executeTool("get_post", { post_id: "g1" }, ctx(db));
    expect(out.result).toMatchObject({ id: "g1", source: "ai", formula: "F4", content: "Full text" });
    expect(db.seen.params).toEqual(["g1", "ws1"]);
    const db2: any = makeDb();
    db2.queryOne = async (sql: string) => (sql.includes("FROM scheduled_posts") ? { id: "m1", status: "draft", content: "<p>Hello <b>there</b></p>" } : null);
    expect(((await executeTool("get_post", { post_id: "m1" }, ctx(db2))) as any).result).toMatchObject({ source: "manual", content: "Hello there" });
    const db3: any = makeDb(); db3.queryOne = async () => null;
    expect(((await executeTool("get_post", { post_id: "zz" }, ctx(db3))) as any).result.ok).toBe(false);
  });
  it("revise_post updates only a draft in review, in this workspace, and records history", async () => {
    const db: any = makeDb();
    db.queryOne = async () => ({ id: "g1", status: "review", content: "Old text" });
    const revise = vi.fn(async () => ({ ok: true, content: "New text" }));
    const out: any = await executeTool("revise_post", { post_id: "g1", instruction: "make it shorter" }, ctx(db, { revise }));
    expect(revise).toHaveBeenCalledWith({ content: "Old text", instruction: "make it shorter", mode: "edit" }, expect.anything());
    const upd = db.executed.find((e: any) => e.sql.includes("UPDATE generated_posts"));
    expect(upd.params).toEqual(["New text", "g1", "ws1"]);
    expect(upd.sql).toContain("status = 'review'");
    expect(db.executed.some((e: any) => e.sql.includes("post_generation_history") && e.sql.includes("'revised'"))).toBe(true);
    expect(out.ui.data.revised).toBe(true);
  });
  it("revise_post refuses a scheduled or published post, a missing one, and reports a model failure without writing", async () => {
    const mk = (row: any) => { const d: any = makeDb(); d.queryOne = async () => row; return d; };
    const revise = vi.fn(async () => ({ ok: true, content: "x" }));
    const sched = mk({ id: "g1", status: "scheduled", content: "c" });
    expect(((await executeTool("revise_post", { post_id: "g1", instruction: "shorter" }, ctx(sched, { revise }))) as any).result.error).toContain("scheduled");
    expect(((await executeTool("revise_post", { post_id: "g1", instruction: "shorter" }, ctx(mk(null), { revise }))) as any).result.ok).toBe(false);
    expect(revise).not.toHaveBeenCalled();
    const fail = mk({ id: "g1", status: "review", content: "c" });
    const out: any = await executeTool("revise_post", { post_id: "g1", instruction: "shorter" }, ctx(fail, { revise: async () => ({ ok: false, reason: "model_failed" }) }));
    expect(out.result.ok).toBe(false);
    expect(fail.executed).toHaveLength(0);
  });
  it("run_trend_scan queues the monitor, and refuses with no keywords, a recent run, or no queue", async () => {
    const add = vi.fn(async () => ({}));
    const old = new Date(Date.now() - 3600_000).toISOString();
    // the monitors follow the ONE shared list (here the setup row's, because the fake has no profile tables)
    const db = makeDb({ settings: { keywords: '["a b"]' }, monitors: [{ id: "m1", name: "Live", keywords: "[]", enabled: 1, last_run_at: old }] });
    const out: any = await executeTool("run_trend_scan", {}, ctx(db, { queues: { actionTrendMonitor: { add } } }));
    expect(out.result.ok).toBe(true);
    expect(add).toHaveBeenCalledWith("action:trend-monitor-run", { monitor_id: "m1" }, expect.any(Object));
    const none: any = await executeTool("run_trend_scan", {}, ctx(makeDb({ settings: { keywords: "[]" }, monitors: [{ id: "m1", name: "x", keywords: '["old copy"]', enabled: 1, last_run_at: null }] }), { queues: { actionTrendMonitor: { add } } }));
    expect(none.result.ok).toBe(false);
    const recent: any = await executeTool("run_trend_scan", {}, ctx(makeDb({ settings: { keywords: '["a b"]' }, monitors: [{ id: "m1", name: "x", keywords: "[]", enabled: 1, last_run_at: new Date().toISOString() }] }), { queues: { actionTrendMonitor: { add } } }));
    expect(recent.result.error).toContain("10 minutes");
    expect(add).toHaveBeenCalledTimes(1);
    const noQueue: any = await executeTool("run_trend_scan", {}, ctx(db, {}));
    expect(noQueue.result.ok).toBe(false);
  });
});

describe("list_trends", () => {
  it("scopes to the workspace, defaults to 8, and returns compact rows + a UI payload", async () => {
    const db = makeDb({ trends: [trend()] });
    const out = await executeTool("list_trends", "{}", ctx(db));
    const q = db.queries[0];
    expect(q.params).toEqual(["ws1", 8]);
    expect(q.sql).toContain("workspace_id = ?");
    expect(out.result.trends[0]).toMatchObject({ id: "t1", name: "Outreach raises $120M", signal: 92, keywords: ["AI SDR"] });
    expect(out.result.trends[0].summary.length).toBeLessThanOrEqual(280);
    expect(out.ui).toEqual({ type: "trend_list", data: { trends: out.result.trends } });
  });
  it("applies filters as parameters (never string-built)", async () => {
    const db = makeDb();
    await executeTool("list_trends", { limit: 3, min_signal: 60, sentiment: "negative", query: "x'; DROP TABLE trending_topics;--" }, ctx(db));
    const q = db.queries[0];
    expect(q.params[0]).toBe("ws1");
    expect(q.params).toContain(60);
    expect(q.params).toContain("negative");
    expect(q.params).toContain("%x'; DROP TABLE trending_topics;--%");
    expect(q.sql).not.toContain("DROP TABLE");
    expect(q.params[q.params.length - 1]).toBe(3);
  });
  it("says so when there are none", async () => {
    const out = await executeTool("list_trends", {}, ctx(makeDb()));
    expect(out.result.count).toBe(0);
    expect(out.result.note).toMatch(/No active trends/);
  });
  it("rejects bad arguments without querying", async () => {
    const db = makeDb();
    const out = await executeTool("list_trends", { limit: 999 }, ctx(db));
    expect(out.result.ok).toBe(false);
    expect(db.queries).toHaveLength(0);
  });
});

describe("get_trend", () => {
  it("returns not found for a trend outside the workspace (queried with the workspace id)", async () => {
    const db = makeDb({ topic: null });
    const out = await executeTool("get_trend", { trend_id: "other-ws-trend" }, ctx(db));
    expect(out.result.ok).toBe(false);
    expect(out.ui).toBeNull();
  });
  it("returns detail with entities, http(s) sources only, and linked posts", async () => {
    const db = makeDb({
      topic: trend({ ai_why_trending: "because", ai_entities: '{"companies":["Outreach"]}', cluster_external_ids: '[{"url":"https://a.test/x"},{"url":"javascript:alert(1)"}]' }),
      linked: [{ id: "p1", status: "review" }],
    });
    const out = await executeTool("get_trend", { trend_id: "t1" }, ctx(db));
    expect(out.result.entities.companies).toEqual(["Outreach"]);
    expect(out.result.source_urls).toEqual(["https://a.test/x"]);
    expect(out.result.sources).toBe(3); // the agreeing-source COUNT is not overwritten by the URL list
    expect(out.result.posts_from_this_trend).toEqual([{ id: "p1", status: "review" }]);
    expect(out.ui?.type).toBe("trend_detail");
  });
});

describe("list_posts", () => {
  it("merges AI drafts and manual posts, newest first, and does not double-count a promoted draft", async () => {
    const db = makeDb({
      generated: [{ id: "g1", status: "review", content: "<p>AI  draft</p>", created_at: "2026-10-30T10:00:00Z", scheduled_for: null }, { id: "shared", status: "scheduled", content: "x", created_at: "2026-10-29T10:00:00Z", scheduled_for: "2026-11-01T09:00:00Z" }],
      manual: [{ id: "m1", status: "scheduled", content: "manual", created_at: "2026-10-30T12:00:00Z", scheduled_for: "2026-11-02T09:00:00Z" }, { id: "shared", status: "scheduled", content: "x", created_at: "2026-10-29T10:00:00Z", scheduled_for: "2026-11-01T09:00:00Z" }],
    });
    const out = await executeTool("list_posts", {}, ctx(db));
    expect(out.result.posts.map((p: any) => p.id)).toEqual(["m1", "g1", "shared"]);
    expect(out.result.posts[1].preview).toBe("AI draft");
    expect(out.result.posts[0].source).toBe("manual");
  });
});

describe("create_post_from_trend", () => {
  it("creates a draft in review and says it is NOT published", async () => {
    const generatePost = vi.fn(async () => ({ ok: true, generated_post_id: "gp1", content: "Draft text" }));
    const db = makeDb({ topic: trend() });
    const out = await executeTool("create_post_from_trend", { trend_id: "t1" }, ctx(db, { generatePost }));
    expect(generatePost).toHaveBeenCalledWith({}, expect.anything(), { trend_id: "t1", template_id: null, post_content_config_id: null, user_id: "u1", workspace_id: "ws1" });
    expect(out.result).toMatchObject({ ok: true, post_id: "gp1", status: "review" });
    expect(out.result.note).toMatch(/Not published/);
    expect(out.ui).toEqual({ type: "post_draft", data: expect.objectContaining({ id: "gp1", status: "review", trend_name: "Outreach raises $120M" }) });
  });
  it("explains quota and other failures instead of pretending", async () => {
    const out = await executeTool("create_post_from_trend", { trend_id: "t1" }, ctx(makeDb(), { generatePost: async () => ({ ok: false, reason: "quota_exceeded" }) }));
    expect(out.result).toMatchObject({ ok: false, reason: "quota_exceeded" });
    expect(out.result.message).toMatch(/AI post drafts are used up/i);
    const told = await executeTool("create_post_from_trend", { trend_id: "t1" }, ctx(makeDb(), { generatePost: async () => ({ ok: false, reason: "quota_exceeded", error: "This workspace has used its 200 AI post drafts for today. The limit resets at midnight UTC." }) }));
    expect(told.result.message).toBe("This workspace has used its 200 AI post drafts for today. The limit resets at midnight UTC.");
    expect(out.ui).toBeNull();
  });
});

describe("propose_setup_changes (the only way settings can change)", () => {
  const stateDb = (extra: any = {}) => makeDb({
    settings: { keywords: '["AI SDR"]', icp: "{}", working_hours: null, schedule_timezone: "UTC", daily_comment_limit: 10, run_until_str: null, comments_use_voice: 1, trend_monitor_id: null },
    monitors: [{ id: "m1", name: "M", keywords: '["AI SDR"]', enabled: 1, created_at: "x" }],
    ...extra,
  });

  it("reports how many keywords the list has before and after, and warns that keywords_add only appends", async () => {
    const out = await executeTool("propose_setup_changes", { keywords_add: ["outbound sales", "cold email"], reason: "narrow" }, ctx(stateDb()));
    expect(out.result).toMatchObject({ ok: true, keywords_before: 1, keywords_after: 3 });
    expect(out.result.keyword_warning).toMatch(/keywords_replace/);
    const replaced = await executeTool("propose_setup_changes", { keywords_replace: ["outbound sales", "cold email"], reason: "narrow" }, ctx(stateDb()));
    expect(replaced.result).toMatchObject({ ok: true, keywords_before: 1, keywords_after: 2 });
    expect(replaced.result.keyword_warning).toBeUndefined();
  });

  it("stores a pending proposal, changes NOTHING, and tells the model it is not applied", async () => {
    const db = stateDb();
    const out = await executeTool("propose_setup_changes", { keywords_add: ["outbound sales"], reason: "ICP shift" }, ctx(db));
    expect(out.result).toMatchObject({ ok: true, status: "pending_user_approval" });
    expect(out.result.note).toMatch(/NOT applied/);
    expect(out.result.would).toContain("add keywords: outbound sales");
    const writes = db.executed.map((e: any) => e.sql);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain("INSERT INTO agent_proposals");
    expect(writes.some((s: string) => /UPDATE (trend_monitors|feed_automation_settings|post_content_configs)|INSERT INTO content_automation_settings/.test(s))).toBe(false);
    const p = db.executed[0].params;
    expect(p[1]).toBe("ws1");
    expect(p[2]).toBe("u1");
    expect(JSON.parse(p[4])).toEqual({ keywords_add: ["outbound sales"] });
    expect(JSON.parse(p[5]).keywords.added).toEqual(["outbound sales"]);
    expect(out.ui).toEqual({ type: "proposal", data: { proposal_id: p[0], diff: expect.any(Object), reason: "ICP shift" } });
  });

  it("refuses a no-op instead of making an empty card", async () => {
    const db = stateDb();
    const out = await executeTool("propose_setup_changes", { keywords_add: ["ai sdr"] }, ctx(db));
    expect(out.result).toMatchObject({ ok: true, no_change: true });
    expect(db.executed).toHaveLength(0);
    expect(out.ui).toBeNull();
  });

  it("rejects invalid values with the same rules as the Setup page (so the model can correct itself)", async () => {
    const db = stateDb();
    // hours that end before they start are caught NOW, not later when the user presses Apply
    const backwards = await executeTool("propose_setup_changes", { schedule: { from: "20:00", to: "08:00" } }, ctx(db));
    expect(backwards.result.ok).toBe(false);
    expect(backwards.result.error).toMatch(/end after they start/);
    const bad = await executeTool("propose_setup_changes", { schedule: { from: "25:99" } }, ctx(db));
    expect(bad.result.ok).toBe(false);
    expect(bad.result.error).toMatch(/schedule\.from/);
    expect(db.executed).toHaveLength(0);
  });

  it("will not leave an engine on with no keywords", async () => {
    const db = stateDb();
    const out = await executeTool("propose_setup_changes", { keywords_replace: [] }, ctx(db));
    expect(out.result.ok).toBe(false);
    expect(out.result.error).toMatch(/no keywords/);
    expect(db.executed).toHaveLength(0);
  });

  it("requires at least one change", async () => {
    const out = await executeTool("propose_setup_changes", { reason: "just because" }, ctx(stateDb()));
    expect(out.result.ok).toBe(false);
  });
});

describe("executeTool robustness", () => {
  it("rejects malformed JSON arguments and unknown tools", async () => {
    expect((await executeTool("list_trends", "{not json", ctx(makeDb()))).result.ok).toBe(false);
    expect((await executeTool("drop_database", {}, ctx(makeDb()))).result.error).toMatch(/Unknown tool/);
  });
  it("treats empty-string arguments as {}", async () => {
    const out = await executeTool("list_trends", "", ctx(makeDb()));
    expect(out.result.count).toBe(0);
  });
});
