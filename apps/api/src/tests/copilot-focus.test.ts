import { afterEach, describe, expect, it } from "vitest";
import { TOOL_DEFS } from "../services/agent/tools.js";
import { filterToolDefsForRole } from "../services/agent/suite/index.js";
import { focusOf, focusTools } from "../services/agent/tool-focus.js";
import { createLeadSheetTool } from "../services/agent/suite/tools-copilot-build.js";
import { AGENT_BUILD_MODEL, AGENT_MODEL } from "../services/agent/openai-client.js";
import { MAX_STEPS } from "../services/agent/agent.service.js";
import { buildSystemPrompt } from "../services/agent/prompt.js";

const all = filterToolDefsForRole(TOOL_DEFS as any[], "owner");
const names = (tools: any[]) => tools.map((t) => t.function.name as string);

describe("which kind of work a message is", () => {
  it("building outreach and setting up is build", () => {
    for (const m of [
      "Create a campaign for heads of recruiting at staffing agencies in Germany",
      "Complete the entire setup of my workspace",
      "set me up",
      "make a lead sheet and two follow-ups",
      "I want a daily ICP lead sheet",
      "turn on the reply bot",
    ]) expect(focusOf(m, []), m).toBe("build");
  });
  it("posts and trends are content", () => {
    for (const m of ["write me a post about cold email", "what is trending in my keywords", "revise the hook of my last post"]) expect(focusOf(m, []), m).toBe("content");
  });
  it("a mixed or unclear message offers everything", () => {
    expect(focusOf("write a post about my campaign", [])).toBe("all");
    expect(focusOf("hello", [])).toBe("all");
    expect(focusOf("", [])).toBe("all");
  });
  it("a short answer keeps the focus of the person's previous message", () => {
    const history = [{ role: "user", content: "Create a campaign for CTOs" }, { role: "assistant", content: "Which account?" }];
    expect(focusOf("the first one, yes do it", history)).toBe("build");
    expect(focusOf("hello", [{ role: "user", content: "write me a post" }])).toBe("content");
  });
  it("this message wins over an older one when it is clear", () => {
    expect(focusOf("now write me a post", [{ role: "user", content: "Create a campaign" }])).toBe("content");
  });
});

describe("the tools offered", () => {
  it("every name in the focus sets is a real tool (a typo would silently hide a tool)", () => {
    const real = new Set(names(all));
    const offeredBuild = names(focusTools(all, "create a campaign", []));
    for (const n of ["create_campaign_draft", "create_lead_sheet", "propose_plan", "propose_profile_changes", "propose_setup_changes", "create_template", "propose_bot_config", "propose_booking_setup", "get_setup"]) {
      expect(real.has(n), n).toBe(true);
      expect(offeredBuild, n).toContain(n);
    }
  });
  it("a build request does not see post and trend tools, and is far smaller", () => {
    const offered = names(focusTools(all, "Complete the entire setup of my workspace", []));
    for (const n of ["load_skill", "list_post_options", "create_post", "create_post_from_trend", "list_trends", "run_trend_scan", "search_crm", "create_deal"]) expect(offered, n).not.toContain(n);
    expect(offered.length).toBeLessThan(all.length * 0.6);
  });
  it("a content request does not see the build tools", () => {
    const offered = names(focusTools(all, "write me a post about hiring", []));
    for (const n of ["create_campaign_draft", "create_lead_sheet", "propose_plan"]) expect(offered, n).not.toContain(n);
    expect(offered).toContain("create_post");
  });
  it("an unclear request is offered every tool", () => {
    expect(focusTools(all, "hello", [])).toHaveLength(all.length);
  });
  it("a viewer is still never offered a write tool: the role filter runs before the focus", () => {
    const viewer = filterToolDefsForRole(TOOL_DEFS as any[], "viewer");
    expect(names(focusTools(viewer, "create a campaign", []))).not.toContain("create_campaign_draft");
  });
});

describe("how a build turn runs", () => {
  it("uses the larger model and a step budget that fits a whole setup", () => {
    expect(AGENT_BUILD_MODEL).not.toBe(AGENT_MODEL);
    expect(MAX_STEPS).toBeGreaterThanOrEqual(16);
  });
  it("the prompt tells the model to do the whole setup and what a plan may contain", () => {
    const p = buildSystemPrompt(new Date("2026-11-05T10:00:00Z"));
    expect(p).toContain("COMPLETE SETUP");
    expect(p).toMatch(/profile and the content setup are NEVER plan steps/);
    expect(p).toMatch(/use the first one and say its NAME/);
  });
});

describe("the Daily ICP leads sheet (create_lead_sheet, source icp_daily)", () => {
  const own = { id: "acc1", account_id: "li-1", account_name: "Dana", is_premium: 0, status: "active", daily_import_limit: null, leads_imported_today: null };
  const ctx: any = { workspaceId: "w1", userId: "u1", role: "member", db: { query: async () => [own], queryOne: async () => null, execute: async () => ({ affectedRows: 1 }) } };
  const base = { name: "Heads of sales", source_type: "icp_daily", linkedin_account_id: "Dana" };
  const prev = process.env.DAILY_LEADS_ENABLED;
  afterEach(() => { if (prev === undefined) delete process.env.DAILY_LEADS_ENABLED; else process.env.DAILY_LEADS_ENABLED = prev; });

  it("is offered as a source and takes an icp object", () => {
    const ok = createLeadSheetTool.schema.safeParse({ ...base, icp: { job_keywords: ["SDR"] } });
    expect(ok.success).toBe(true);
    expect((ok as any).data.icp.daily_target).toBe(14);
    expect(createLeadSheetTool.schema.safeParse({ ...base, icp: { job_keywords: [] } }).success).toBe(false);
  });
  it("needs the icp, and only that source takes one", async () => {
    process.env.DAILY_LEADS_ENABLED = "true";
    await expect(createLeadSheetTool.preflight!({ ...base } as any, ctx)).rejects.toThrow(/needs the icp/);
    await expect(createLeadSheetTool.preflight!({ name: "x", source_type: "existing_connections", linkedin_account_id: "Dana", icp: { job_keywords: ["SDR"] } } as any, ctx)).rejects.toThrow(/only for source_type icp_daily/);
  });
  it("is refused while the feature is off, like the screen that hides the option", async () => {
    delete process.env.DAILY_LEADS_ENABLED;
    await expect(createLeadSheetTool.preflight!({ ...base, icp: { job_keywords: ["SDR"], daily_target: 14, max_people_per_company: 2 } } as any, ctx)).rejects.toThrow(/not switched on/);
  });
  it("always waits for the person, because it finds people by itself every day", async () => {
    process.env.DAILY_LEADS_ENABLED = "true";
    const reason = await createLeadSheetTool.confirm!({ ...base, icp: { job_keywords: ["SDR"] } } as any, ctx);
    expect(reason).toMatch(/always waits for you/);
    const p = await createLeadSheetTool.plan!.describe({ ...base, icp: { job_keywords: ["SDR"], daily_target: 14, max_people_per_company: 2 } } as any, ctx);
    expect(p.needsAck).toBe(true);
    expect(p.creates).toMatch(/up to 14 new decision makers by itself/);
    expect(p.limits.join(" ")).toMatch(/Delete the sheet to stop it/);
    expect(p.limits.join(" ")).toMatch(/Once you press Start on that campaign, each day.s new people go into it by themselves/);
    expect(p.willNot.join(" ")).toMatch(/Contact anyone until you press Start/);
  });
});

import { createWithRetry, deltaText, retryDelayMs } from "../services/agent/agent.service.js";
import { agentEndpoint } from "../services/agent/openai-client.js";

describe("other model providers (Mistral)", () => {
  it("reads text sent as a string or as a list of parts, and drops thinking parts", () => {
    expect(deltaText("hello")).toBe("hello");
    expect(deltaText([{ type: "text", text: "Hel" }, { type: "thinking", thinking: "secret" }, { type: "text", text: "lo" }])).toBe("Hello");
    expect(deltaText(["a", { type: "text", text: "b" }])).toBe("ab");
    expect(deltaText(null)).toBe("");
    expect(deltaText(undefined)).toBe("");
  });
  it("waits for Retry-After on a rate limit (at most 20 s) and tries again", async () => {
    expect(retryDelayMs({ headers: { get: () => "3" } }, 0)).toBe(3000);
    expect(retryDelayMs({ headers: { get: () => "300" } }, 0)).toBe(20000);
    expect(retryDelayMs({}, 1)).toBe(8000);
    const waits: number[] = [];
    let n = 0;
    const out = await createWithRetry(async () => { if (n++ < 2) throw Object.assign(new Error("rate"), { status: 429 }); return "ok"; }, async (ms) => { waits.push(ms); });
    expect(out).toBe("ok");
    expect(waits).toEqual([4000, 8000]);
  });
  it("gives up after the retries, and never retries another error", async () => {
    let n = 0;
    await expect(createWithRetry(async () => { n++; throw Object.assign(new Error("rate"), { status: 429 }); }, async () => {}, 2)).rejects.toThrow("rate");
    expect(n).toBe(3);
    let m = 0;
    await expect(createWithRetry(async () => { m++; throw Object.assign(new Error("bad"), { status: 400 }); }, async () => {})).rejects.toThrow("bad");
    expect(m).toBe(1);
  });
  it("Pluto can use its own endpoint without touching the other features", () => {
    const keep = { ...process.env };
    process.env.OPENAI_API_KEY = "openai-key";
    delete process.env.AGENT_API_KEY; delete process.env.AGENT_BASE_URL; delete process.env.OPENAI_BASE_URL;
    expect(agentEndpoint()).toEqual({ apiKey: "openai-key", baseURL: "https://api.openai.com/v1" });
    process.env.AGENT_API_KEY = "mistral-key";
    process.env.AGENT_BASE_URL = "https://api.mistral.ai/v1";
    expect(agentEndpoint()).toEqual({ apiKey: "mistral-key", baseURL: "https://api.mistral.ai/v1" });
    process.env.OPENAI_API_KEY = keep.OPENAI_API_KEY as any;
    for (const k of ["OPENAI_API_KEY", "AGENT_API_KEY", "AGENT_BASE_URL", "OPENAI_BASE_URL"]) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; }
  });
});
