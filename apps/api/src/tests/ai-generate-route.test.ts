import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import Fastify from "fastify";

// /ai/generate over real HTTP: the Compose dialog's edit actions send a system
// prompt and ask for skill rules. Only the model client and the guards are faked.

const seen = vi.hoisted(() => ({ calls: [] as any[] }));
const nextReply = vi.hoisted(() => ({ text: "rewritten" }));
const draft = vi.hoisted(() => ({ calls: [] as any[], result: null as any, quotaOk: true, spent: 0, released: 0 }));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async () => {} }));
vi.mock("../lib/posthog-capture.js", () => ({ captureAiMessageSent: () => {} }));
vi.mock("../services/ai/index.js", () => ({
  GROQ_REWRITE_MODEL: "openai/gpt-oss-120b",
  GROQ_JSON_MODEL: "test-json",
  cleanThinkTags: (s: string) => s,
  generateGroqResponseText: async () => ({ generatedText: "x" }),
  generateInsightfulComment: async () => ({ generatedText: "x" }),
  groqChatJson: async () => ({}),
  createGroqClient: () => ({
    chat: { completions: { create: async (args: any) => { seen.calls.push(args); return { choices: [{ message: { content: nextReply.text } }] }; } } },
  }),
}));

vi.mock("../services/ai/post-draft.js", () => ({
  draftPost: async (input: any, deps: any) => { draft.calls.push({ input, deps }); return draft.result; },
}));
vi.mock("../services/trends/generate-post.service.js", () => ({
  // same contract as the real one: the slot is taken at the check, spend() keeps it, release() gives it back unless spend() ran
  checkDraftQuota: async () => {
    if (!draft.quotaOk) return { ok: false, used: 200, quota: 200, message: "This workspace has used its 200 AI post drafts for today. The limit resets at midnight UTC." };
    let settled = false;
    return { ok: true, spend: async () => { settled = true; draft.spent++; }, release: async () => { if (!settled) { settled = true; draft.released++; } } };
  },
  loadDraftContext: async () => ({ config: { voice_tone: "dry", default_include_hashtags: 0 }, trainingPosts: [], audience: "CFOs" }),
}));

import aiRoutes from "../routes/ai/index.js";

let app: any, base = "";
beforeAll(async () => {
  app = Fastify();
  app.decorate("db", {});
  app.decorate("authenticate", async (req: any) => { req.auth = { userId: "u1" }; req.workspace = { id: "ws1" }; });
  await app.register(aiRoutes);
  base = await app.listen({ port: 0, host: "127.0.0.1" });
});
afterAll(async () => { await app.close(); });

const post = (body: any) => fetch(`${base}/api/v1/ai/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("POST /api/v1/ai/generate", () => {
  it("adds humanizer rules after the caller's system prompt when skills=humanize", async () => {
    seen.calls.length = 0;
    const res = await post({ prompt: "text", system: "MY SYSTEM", skills: "humanize" });
    expect(res.status).toBe(200);
    expect((await res.json()).data.text).toBe("rewritten");
    const sys = seen.calls[0].messages[0].content as string;
    expect(sys.startsWith("MY SYSTEM")).toBe(true);
    expect(sys).toContain("WRITING RULES (from our skill library)");
    expect(sys).toContain("SELF-CHECK");
    expect(seen.calls[0].messages[1]).toEqual({ role: "user", content: "text" });
  });
  it("edit skills for selection edits carry the never-invent note", async () => {
    seen.calls.length = 0;
    await post({ prompt: "text", system: "S", skills: "edit" });
    expect(seen.calls[0].messages[0].content).toContain("Never add facts, numbers, names");
  });
  it("leaves the system prompt alone without skills", async () => {
    seen.calls.length = 0;
    await post({ prompt: "text", system: "ONLY THIS" });
    expect(seen.calls[0].messages[0].content).toBe("ONLY THIS");
  });
  it("works with skills but no system prompt", async () => {
    seen.calls.length = 0;
    await post({ prompt: "text", skills: "post" });
    expect(seen.calls[0].messages[0].content).toContain("WRITING RULES");
  });
  it("asks the default gpt-oss model for low reasoning effort, and not other models", async () => {
    seen.calls.length = 0;
    await post({ prompt: "text" });
    expect(seen.calls[0].reasoning_effort).toBe("low");
    await post({ prompt: "text", model: "llama-3.3-70b-versatile" });
    expect(seen.calls[1].reasoning_effort).toBeUndefined();
  });
  it("turns non-breaking hyphens in the reply into plain ones", async () => {
    nextReply.text = "take\u2011home test";
    const res = await post({ prompt: "text" });
    expect((await res.json()).data.text).toBe("take-home test");
    nextReply.text = "rewritten";
  });
  it("strips em/en dashes from writing replies (skills set) but not from plain generation", async () => {
    nextReply.text = "Fast \u2014 and cheap";
    const withSkills = await (await post({ prompt: "t", skills: "edit" })).json();
    expect(withSkills.data.text).toBe("Fast, and cheap");
    const without = await (await post({ prompt: "t" })).json();
    expect(without.data.text).toBe("Fast \u2014 and cheap");
    nextReply.text = "rewritten";
  });
  it("rejects an unknown skills value", async () => {
    const res = await post({ prompt: "text", skills: "../../etc/passwd" });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(600);
  });
});

const get = (path: string) => fetch(`${base}${path}`);
const draftPostReq = (body: any) => fetch(`${base}/api/v1/ai/draft-post`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("GET /api/v1/ai/post-options", () => {
  it("returns the 20 formulas, goals, lengths and angles from the skill files", async () => {
    const res = await get("/api/v1/ai/post-options");
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.formulas).toHaveLength(20);
    expect(data.formulas[0]).toMatchObject({ code: "F1", name: "Platform Risk Anaphora" });
    expect(data.goals.map((g: any) => g.value)).toEqual(["comments", "reposts", "likes", "saves"]);
    expect(data.lengths.map((l: any) => l.value)).toEqual(["short", "medium", "long"]);
    expect(data.angles).toHaveLength(10);
  });
});

describe("POST /api/v1/ai/draft-post", () => {
  const good = { ok: true, content: "A post.", formula: { code: "F10", name: "Contrarian" }, needs_input: ["a date"], unverified_numbers: [], short_on_material: true, model: "gpt-5.4-mini" };
  it("drafts with the engine, the workspace voice and audience, and spends one generation", async () => {
    draft.calls.length = 0; draft.spent = 0; draft.quotaOk = true; draft.result = good;
    const res = await draftPostReq({ topic: "We cut hiring time", formula_code: "F10", goal: "comments", length: "short", angle_code: "A1", tone: "casual" });
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data).toMatchObject({ content: "A post.", formula: { code: "F10" }, needs_input: ["a date"], short_on_material: true, model: "gpt-5.4-mini" });
    const { input, deps } = draft.calls[0];
    expect(input).toMatchObject({ topic: "We cut hiring time", formulaCode: "F10", goal: "comments", length: "short", angleCode: "A1", tone: "casual", audience: "CFOs" });
    expect(deps.voiceConfig.voice_tone).toBe("dry");
    expect(deps.allowHashtags).toBe(false);
    expect(draft.spent).toBe(1);
  });
  it("400s on bad input without calling the engine", async () => {
    draft.calls.length = 0;
    for (const bad of [{}, { topic: "x" }, { topic: "fine topic", formula_code: "X1" }, { topic: "fine topic", goal: "viral" }, { topic: "fine topic", length: "huge" }, { topic: "t".repeat(2001) }]) {
      const res = await draftPostReq(bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect(draft.calls).toHaveLength(0);
  });
  it("429s when the daily quota is used and does not draft", async () => {
    draft.calls.length = 0; draft.quotaOk = false;
    const res = await draftPostReq({ topic: "a fine topic" });
    expect(res.status).toBe(429);
    const json = await res.json();
    expect(json).toMatchObject({ reason: "quota_exceeded", code: "post_draft_daily_limit" });
    expect(json.error).toBe("This workspace has used its 200 AI post drafts for today. The limit resets at midnight UTC.");
    expect(json.error).not.toMatch(/\u2014/); // no em dash in UI text
    expect(draft.calls).toHaveLength(0);
    draft.quotaOk = true;
  });
  it("maps engine failures to clear errors, does not spend a generation and gives the slot back", async () => {
    draft.spent = 0; draft.released = 0;
    draft.result = { ok: false, reason: "model_failed" };
    const a = await draftPostReq({ topic: "a fine topic" });
    expect(a.status).toBe(503);
    draft.result = { ok: false, reason: "unknown_formula" };
    const b = await draftPostReq({ topic: "a fine topic", formula_code: "F77" });
    expect(b.status).toBe(400);
    expect((await b.json()).error).toContain("hook formula");
    expect(draft.spent).toBe(0);
    expect(draft.released).toBe(2);
  });
  it("keeps the slot of a draft that came out (release after spend is a no-op)", async () => {
    draft.spent = 0; draft.released = 0; draft.result = good;
    const res = await draftPostReq({ topic: "a fine topic" });
    expect(res.status).toBe(200);
    expect(draft.spent).toBe(1);
    expect(draft.released).toBe(0);
  });
});
