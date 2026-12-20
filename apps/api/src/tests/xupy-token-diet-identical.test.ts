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
  // INTENTIONALLY changed (fix/no-vendor-names, 2026-12-20): the skill catalog in the system prompt lost the words 'Powered by Apify' and 'Publora' from the skill descriptions
  // (Community calls neither service). Every scenario carries the catalog, so every hash moved; nothing else in the request changed.
  // INTENTIONALLY changed (Plutomis Community update, 2026-12-20): the assistant is called Pluto instead of Xupy in the prompt and the tool texts. Nothing else moved:
  // the hashes equal the previous code with only that word replaced.
  // INTENTIONALLY changed (chore/rename-plutomis-to-plutomis): the product name in the system prompt is now Plutomis, so every scenario's hash moved. Nothing else in the request changed.
  // INTENTIONALLY changed (fix/email-no-linkedin-fallback, 2026-11-16): update_campaign gained email_follow_ups and the prompt a rule that LinkedIn and email
  // follow-ups are separate sequences. Only scenarios offering update_campaign moved; content and viewer did not.
  // INTENTIONALLY changed (fix/xupy-icp-choice-daily, 2026-11-15): create_lead_sheet's and plan_outreach_in_a_box's descriptions and fields changed (Pluto makes lead
  // lists only from a post link, a search link, the three sync sources or the Daily ICP sheet). Every scenario that offers create_lead_sheet moved; "content" and
  // "viewer" (no create_lead_sheet in their tool set) are unchanged, which shows nothing else in the request changed.
  "hello": "918264f565e0af991f3efd673929ac5593ca13c7779919ce5df1775a7c17b460",
  "build": "975a7c170ae45ad29bee111620424b1374d2a7bb6feaecc1fefb2c8e6d2e2fad",
  "content": "309399a737cc2517ae929c99e61a2c9fdb753df618306133139ff7c21444a7a1",
  "tasks": "58edb6028c400cff2ee1a2b6c9af42f3209c5b33e63c8b7af8f65b0ca111a5ae",
  // INTENTIONALLY changed by the focus-inheritance fix (fix/xupy-focus-and-alert): master offered only the build tools here (no task tool); now every tool is
  // offered because the last turns used tools outside the build set and the message names tasks. Every other hash is still master's.
  "tenth task after a funnel question": "8ccb9d037af858ea1af2f7981219a1ea71ecf64b68d21256449ffa121100361d",
  "yes do it after a build message": "8c2e0806882c1e475aaf582f2aac16ecd34df5270128c8f25bb26ef9dccb5b4b",
  "long old results": "3dece630f56fd43da4675fc4946391ece1f8218985ee29a59fff7d5b3b350222",
  "viewer": "ade74481d028fa30126e67beee37fbc1df7004c40ff063a62ddf696342f3ad17",
  "page context": "4f618ea7a728a964eba509130d00a526fa7db17e9da4fae80b3c3865cf6fb929",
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
