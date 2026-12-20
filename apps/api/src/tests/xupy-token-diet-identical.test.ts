/**
 * "Diet off = the request of master": the exact parameters runAgentTurn sends to the model client (system prompt, history, tools, token params, ...) for
 * several messages, histories and roles, as a SHA-256 of their JSON. The hashes in GOLDEN were taken from the code of origin/master BEFORE the token diet
 * existed (this same test file, which only uses the API master has, run in a clean checkout of master with GOLDEN_PRINT=1). If any of them changes
 * while the diet is off, a normal workspace would be sent a different request than before, which is exactly what the diet must never do.
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runAgentTurn } from "../services/agent/agent.service.js";

const streamOf = (chunks: any[]) => (async function* () { for (const c of chunks) yield c; })();
const toolCall = (id: string, name: string, args: string) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: args } }] } }] });

const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `tsk_${String(i + 1).padStart(3, "0")}a9f`, title: `Task number ${i + 1} about the pilot`, status: "open", description: "A description that is long enough to make the list result big. ".repeat(3) }));
const bigTurn = (user: string, name: string, result: unknown, answer: string) => [
  { role: "user", content: user },
  { role: "assistant", content: null, tool_calls: [{ id: `call_${name}`, type: "function", function: { name, arguments: "{}" } }] },
  { role: "tool", tool_call_id: `call_${name}`, content: JSON.stringify(result) },
  { role: "assistant", content: answer },
];
const taskTurn = bigTurn("show my tasks", "list_tasks", { ok: true, tasks }, "Here are your 12 open tasks.");
const funnelTurn = bigTurn("how is the funnel doing", "get_funnel", { ok: true, stages: [{ name: "Invited", count: 420 }], note: "x".repeat(4000) }, "About 31% accept.");

const SCENARIOS: { name: string; message: string; history: any[]; role?: string; model?: string; maxOutputTokens?: number }[] = [
  { name: "hello", message: "hello", history: [] },
  { name: "build", message: "Create a campaign for CTOs at fintechs", history: [], model: "gpt-5.4", maxOutputTokens: 8000 },
  { name: "content", message: "write me a post about hiring", history: [] },
  { name: "tasks", message: "show my tasks", history: [] },
  { name: "tenth task after a funnel question", message: "mark the tenth task as done", history: [...taskTurn, ...funnelTurn] },
  { name: "yes do it after a build message", message: "yes, do it", history: [{ role: "user", content: "set up my workspace" }, { role: "assistant", content: "Which account?" }] },
  { name: "long old results", message: "and the third one?", history: [...taskTurn, ...funnelTurn, ...taskTurn] },
  { name: "viewer", message: "show my tasks", history: [], role: "viewer" },
  { name: "page context", message: "what is on this page", history: [] },
];

// what master (origin/master 3f3ba764) sent: one hash per scenario, over [first request, second request after a tool call]
const GOLDEN: Record<string, string> = {
  /*GOLDEN-START*/
  // INTENTIONALLY changed (Plutomis Community update, 2026-12-20): the assistant is called Pluto instead of Xupy in the prompt and the tool texts. Nothing else moved:
  // the hashes equal the previous code with only that word replaced.
  // INTENTIONALLY changed (chore/rename-plutomis-to-plutomis): the product name in the system prompt is now Plutomis, so every scenario's hash moved. Nothing else in the request changed.
  // INTENTIONALLY changed (fix/email-no-linkedin-fallback, 2026-11-16): update_campaign gained email_follow_ups and the prompt a rule that LinkedIn and email
  // follow-ups are separate sequences. Only scenarios offering update_campaign moved; content and viewer did not.
  // INTENTIONALLY changed (fix/xupy-icp-choice-daily, 2026-11-15): create_lead_sheet's and plan_outreach_in_a_box's descriptions and fields changed (Pluto makes lead
  // lists only from a post link, a search link, the three sync sources or the Daily ICP sheet). Every scenario that offers create_lead_sheet moved; "content" and
  // "viewer" (no create_lead_sheet in their tool set) are unchanged, which shows nothing else in the request changed.
  "hello": "07d3ebad3cdf441d4a7d5d454831c19b5d949765a62dbb50f2bf605a6b582853",
  "build": "ecace993df342e32f79075d736828de974204e6afb0f107aa014b7dbdf787dd7",
  "content": "4de5983cf0629b5f6c1e261a86b3e4099e33d11fb24d7ad551bdef21d15e5999",
  "tasks": "2200a4bcc61576e463d49d6fd7691a1ae5627e2cccf012709819563e05bbccbf",
  // INTENTIONALLY changed by the focus-inheritance fix (fix/xupy-focus-and-alert): master offered only the build tools here (no task tool); now every tool is
  // offered because the last turns used tools outside the build set and the message names tasks. Every other hash is still master's.
  "tenth task after a funnel question": "69d56d226fbd150c366eccd19b059938536e47cc72ab9afaffa42d96a2ff93e8",
  "yes do it after a build message": "937bc6b112effa18192a7dfebc206ecd795dc797e1ec0a60a0f9ea9f672bda09",
  "long old results": "eaf45b7fc254f9f8f57daa1a65b5921adcfd0ce45829b78ba8415a182150607a",
  "viewer": "017f8315b59c368934eeb23a91d4d0955c73d989e287a44933180017b57f0a7a",
  "page context": "3e9779910c604f6b0c267fedafed2e4c97d475409ba9b62d32953c7a776c245b",
  // INTENTIONALLY changed (feat/daily-icp-posts-champions, 2026-11-19): the Daily ICP schema in create_lead_sheet gained `sources` and `post_keywords`
  // (people posting about the problem, people who know you and changed jobs). Only scenarios that offer create_lead_sheet moved.
  /*GOLDEN-END*/
};

async function requestsFor(sc: (typeof SCENARIOS)[number], extra: Record<string, unknown> = {}) {
  const calls: any[] = [];
  let i = 0;
  const scripts = [[toolCall("c1", "no_such_tool", "{}")], [{ choices: [{ delta: { content: "done" } }] }]];
  const client = { chat: { completions: { create: async (params: any) => { calls.push(structuredClone(params)); return streamOf(scripts[Math.min(i++, 1)]); } } } };
  await runAgentTurn({
    client, model: sc.model ?? "gpt-5.4-mini", maxOutputTokens: sc.maxOutputTokens, history: sc.history, userMessage: sc.message,
    promptOptions: sc.name === "page context" ? { name: "Pluto", pageContext: { page: "campaigns" } } : { name: "Pluto" },
    ctx: { db: { query: async () => [], queryOne: async () => null, execute: async () => ({}) }, pool: {}, workspaceId: "ws1", userId: "u1", role: sc.role ?? "owner", log: { error() {} } },
    emit: () => {}, persist: async () => {}, ...extra,
  } as any);
  return calls;
}
const hashOf = (calls: any[]) => createHash("sha256").update(JSON.stringify(calls)).digest("hex");

beforeAll(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-05T10:00:00Z")); });
afterAll(() => { vi.useRealTimers(); });

describe("with the token diet off, the request to the model is the one master sent", () => {
  if (process.env.GOLDEN_PRINT) {
    it("prints the hashes", async () => {
      const out: Record<string, string> = {};
      for (const sc of SCENARIOS) out[sc.name] = hashOf(await requestsFor(sc));
      console.log("GOLDEN_JSON=" + JSON.stringify(out));
    });
    return;
  }
  for (const sc of SCENARIOS) {
    it(`${sc.name}: no diet option at all`, async () => {
      expect(GOLDEN[sc.name], "missing golden hash").toBeTruthy();
      expect(hashOf(await requestsFor(sc))).toBe(GOLDEN[sc.name]);
    });
    it(`${sc.name}: every flag explicitly off, reasoning effort unset`, async () => {
      const { DIET_OFF } = await import("../services/agent/token-diet.js");
      expect(hashOf(await requestsFor(sc, { diet: { ...DIET_OFF }, reasoningEffort: undefined }))).toBe(GOLDEN[sc.name]);
    });
  }
  it("covers a real tool-call second step and several histories", async () => {
    const calls = await requestsFor(SCENARIOS[3]);
    expect(calls).toHaveLength(2);
    expect(calls[1].messages.at(-1).role).toBe("tool");
    expect(Object.keys(calls[0]).sort()).toEqual(["max_completion_tokens", "messages", "model", "stream", "tool_choice", "tools"]);
  });
});
