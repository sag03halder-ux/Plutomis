import { describe, it, expect, vi } from "vitest";
import { MAX_STEPS, runAgentTurn, sanitizeHistory } from "../services/agent/agent.service.js";
import { agentTokenParams } from "../services/agent/openai-client.js";

const streamOf = (chunks: any[]) => (async function* () { for (const c of chunks) yield c; })();
const text = (t: string) => ({ choices: [{ delta: { content: t } }] });
const call = (index: number, id: string | undefined, name: string | undefined, args: string) => ({
  choices: [{ delta: { tool_calls: [{ index, ...(id ? { id } : {}), function: { ...(name ? { name } : {}), arguments: args } }] } }],
});
const fakeClient = (scripts: any[][]) => {
  let i = 0;
  const calls: any[] = []; // a snapshot per request: the loop keeps appending to its live messages array
  const create = vi.fn(async (params: any) => {
    calls.push(structuredClone(params));
    return streamOf(scripts[Math.min(i++, scripts.length - 1)]);
  });
  return { chat: { completions: { create } }, create, calls };
};

function harness(scripts: any[][], opts: any = {}) {
  const client = fakeClient(scripts);
  const events: [string, any][] = [];
  const persisted: any[] = [];
  const db: any = {
    query: async (sql: string) => (sql.includes("trending_topics") ? [{ id: "t1", ai_trend_name: "Trend", ai_summary: "s", ai_signal_score: 80, ai_sentiment: "positive", cross_source_count: 2, matched_keywords: "[]", created_at: "2026-10-30T00:00:00Z" }] : []),
    queryOne: async () => null,
    execute: async () => ({ affectedRows: 1 }),
  };
  const run = () => runAgentTurn({
    client, model: "gpt-5.4-mini", history: opts.history ?? [], userMessage: "what is trending?",
    ctx: { db, pool: {}, workspaceId: "ws1", userId: "u1", log: { error: vi.fn() } },
    emit: (e: string, d: any) => events.push([e, d]),
    persist: async (m: any) => { persisted.push(m); },
    signal: opts.signal,
    maxSteps: opts.maxSteps,
  });
  return { client, events, persisted, run };
}

describe("runAgentTurn", () => {
  it("streams a plain answer and persists it", async () => {
    const h = harness([[text("Hello "), text("there.")]]);
    const r = await h.run();
    expect(h.events).toEqual([["text", { delta: "Hello " }], ["text", { delta: "there." }]]);
    expect(h.persisted).toEqual([{ role: "assistant", openai: { role: "assistant", content: "Hello there." }, parts: [{ type: "text", text: "Hello there." }] }]);
    expect(r).toMatchObject({ aborted: false, steps: 1 });
  });

  it("assembles a tool call whose arguments arrive in pieces, runs it, and feeds the result back", async () => {
    const h = harness([
      [text("Let me check. "), call(0, "call_1", "list_trends", '{"lim'), call(0, undefined, undefined, 'it":3}')],
      [text("Here is what stands out.")],
    ]);
    await h.run();

    expect(h.events.map(([e]) => e)).toEqual(["text", "tool_start", "tool_result", "text"]);
    expect(h.events[1][1]).toEqual({ id: "call_1", name: "list_trends" });
    const result = h.events[2][1];
    expect(result).toMatchObject({ id: "call_1", name: "list_trends", ok: true });
    expect(result.ui.type).toBe("trend_list");
    expect(result.ui.data.trends[0].id).toBe("t1");

    // the second model call sees the assistant tool call AND the tool result, in order
    const second = h.client.calls[1].messages;
    const tail = second.slice(-2);
    expect(tail[0]).toMatchObject({ role: "assistant", tool_calls: [{ id: "call_1", type: "function", function: { name: "list_trends", arguments: '{"limit":3}' } }] });
    expect(tail[1]).toMatchObject({ role: "tool", tool_call_id: "call_1" });
    expect(JSON.parse(tail[1].content).trends[0].name).toBe("Trend");

    // persisted order: assistant(tool call) -> tool(ui) -> assistant(answer)
    expect(h.persisted.map((m) => m.role)).toEqual(["assistant", "tool", "assistant"]);
    expect(h.persisted[1].parts[0]).toMatchObject({ type: "tool", name: "list_trends", ui: { type: "trend_list" } });
  });

  it("runs several tool calls from one step, keyed by index", async () => {
    const h = harness([[call(0, "a", "list_trends", "{}"), call(1, "b", "list_posts", "{}")], [text("done")]]);
    await h.run();
    expect(h.events.filter(([e]) => e === "tool_start").map(([, d]) => d.name)).toEqual(["list_trends", "list_posts"]);
    expect(h.persisted.filter((m) => m.role === "tool")).toHaveLength(2);
  });

  it("sends the right request: system prompt first, tools, streaming, and max_completion_tokens (not max_tokens) for gpt-5", async () => {
    const h = harness([[text("hi")]]);
    await h.run();
    const params = h.client.calls[0];
    expect(params.stream).toBe(true);
    expect(params.messages[0].role).toBe("system");
    expect(params.messages.at(-1)).toEqual({ role: "user", content: "what is trending?" });
    expect(params.tools.length).toBeGreaterThan(0);
    expect(params.max_completion_tokens).toBeGreaterThan(0);
    expect(params).not.toHaveProperty("max_tokens");
    expect(agentTokenParams("gpt-4o-mini", 100)).toEqual({ max_tokens: 100 });
  });

  it("survives a tool that throws: the model is told it failed and can still answer", async () => {
    const client = fakeClient([[call(0, "x", "list_trends", "{}")], [text("Sorry, I could not read the trends.")]]);
    const events: any[] = [];
    await runAgentTurn({
      client, model: "gpt-5.4-mini", history: [], userMessage: "q",
      ctx: { db: { query: async () => { throw new Error("db down"); }, queryOne: async () => null, execute: async () => ({}) }, pool: {}, workspaceId: "ws1", userId: "u1", log: { error: vi.fn() } },
      emit: (e: string, d: any) => events.push([e, d]), persist: async () => {},
    });
    const res = events.find(([e]) => e === "tool_result")[1];
    expect(res.ok).toBe(false);
    expect(events.at(-1)).toEqual(["text", { delta: "Sorry, I could not read the trends." }]);
  });

  it("stops at the step limit and says so, instead of looping or going silent", async () => {
    const h = harness([[call(0, "loop", "list_trends", "{}")]], { maxSteps: 3 });
    const r = await h.run();
    expect(h.client.create).toHaveBeenCalledTimes(3);
    expect(r).toMatchObject({ limited: true });
    expect(h.events.at(-1)![1].delta).toMatch(/step limit/);
    expect(MAX_STEPS).toBeGreaterThan(1);
  });

  it("stops immediately when the client disconnects", async () => {
    const ac = new AbortController();
    const h = harness([[text("one "), text("two "), text("three")]], { signal: ac.signal });
    const origEmit = h.events.push.bind(h.events);
    h.events.push = ((e: any) => { origEmit(e); ac.abort(); return h.events.length; }) as any;
    const r = await h.run();
    expect(r).toEqual({ aborted: true });
    expect(h.events.length).toBeLessThan(3);
    expect(h.persisted).toHaveLength(0);
  });

  it("propagates a model error so the route can report it", async () => {
    const client = { chat: { completions: { create: async () => { throw Object.assign(new Error("rate limited"), { status: 429 }); } } } };
    await expect(runAgentTurn({ client, model: "m", history: [], userMessage: "q", ctx: { db: {} as any }, emit: () => {}, persist: async () => {} })).rejects.toMatchObject({ status: 429 });
  });
});

describe("sanitizeHistory", () => {
  it("drops leading orphaned tool/assistant messages so the model never sees a tool result without its call", () => {
    const h = [{ role: "tool", tool_call_id: "x", content: "{}" }, { role: "assistant", content: "hi" }, { role: "user", content: "q" }, { role: "assistant", content: "a" }];
    expect(sanitizeHistory(h)).toEqual([{ role: "user", content: "q" }, { role: "assistant", content: "a" }]);
  });
  it("returns [] when there is no user message", () => {
    expect(sanitizeHistory([{ role: "assistant", content: "x" }])).toEqual([]);
  });
});
