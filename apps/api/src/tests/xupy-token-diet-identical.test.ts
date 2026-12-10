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
  // INTENTIONALLY changed (chore/rename-plutomis-to-plutomis): the product name in the system prompt is now Plutomis, so every scenario's hash moved. Nothing else in the request changed.
  // INTENTIONALLY changed (fix/email-no-linkedin-fallback, 2026-11-16): update_campaign gained email_follow_ups and the prompt a rule that LinkedIn and email
  // follow-ups are separate sequences. Only scenarios offering update_campaign moved; content and viewer did not.
  // INTENTIONALLY changed (fix/xupy-icp-choice-daily, 2026-11-15): create_lead_sheet's and plan_outreach_in_a_box's descriptions and fields changed (Xupy makes lead
  // lists only from a post link, a search link, the three sync sources or the Daily ICP sheet). Every scenario that offers create_lead_sheet moved; "content" and
  // "viewer" (no create_lead_sheet in their tool set) are unchanged, which shows nothing else in the request changed.
  "hello": "deed3e362b98e1e09a5511d463d5048c96a784880a294572b16ec8f5ae3febe2",
  "build": "45bb1b371fd5e7ac4c0a478625429dc5c20724d321097f7915ae4bc512e1f4d3",
  "content": "80357a1e5cae5ab8a424ef6bf2912c40a740783c2efb68fb025a11b4b285061c",
  "tasks": "816cfddf20965deb4a9e61b3972d94c90442be08aa11899c1e7a697732f54e38",
  // INTENTIONALLY changed by the focus-inheritance fix (fix/xupy-focus-and-alert): master offered only the build tools here (no task tool); now every tool is
  // offered because the last turns used tools outside the build set and the message names tasks. Every other hash is still master's.
  "tenth task after a funnel question": "51616f75a6e820561540187cd47f34bc5bfa4fb110971371794b562f975c0ecb",
  "yes do it after a build message": "71d7a636d7a32b5ad03cf50bf82838b309db4bb93980cc735c2a4a356cede99f",
  "long old results": "864ddc40c727f4e5b8a6c07d0550f1475373b27c26fc8e58b1f492ef0134c53c",
  "viewer": "e309b599bee80161b63225b26301aa36c6284421e450c8cf30d1c1c0fb1fba9a",
  "page context": "ce2cd3cd18d7d1817f8a01da262c351821d6f1aa2d37e2b0dfeb2e57c1966379",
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
    promptOptions: sc.name === "page context" ? { name: "Xupy", pageContext: { page: "campaigns" } } : { name: "Xupy" },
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
