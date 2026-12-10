import { describe, expect, it } from "vitest";
import { extraBody, llmEndpoint, outputBudget, providerRpm, takeSlot } from "../services/bot/llm.js";

const NIM = "https://integrate.api.nvidia.com/v1";

describe("where the model calls go", () => {
  it("is Groq with GROQ_API_KEY by default, for every group", () => {
    expect(llmEndpoint({ GROQ_API_KEY: "g" } as any)).toMatchObject({ apiKey: "g", baseURL: "https://api.groq.com/openai/v1", provider: "groq" });
    expect(llmEndpoint({ GROQ_API_KEY: "g" } as any, "BRAIN_LLM").provider).toBe("groq");
    expect(llmEndpoint({} as any).apiKey).toBeUndefined();
  });
  it("sends the bot group to a custom provider (for example NVIDIA NIM) when both its key and its URL are set, without a trailing slash", () => {
    expect(llmEndpoint({ GROQ_API_KEY: "g", BOT_LLM_API_KEY: "k", BOT_LLM_BASE_URL: `${NIM}/` } as any)).toEqual({ apiKey: "k", baseURL: NIM, provider: "custom", prefix: "BOT_LLM" });
  });
  it("lets the Brain group have its own provider while the bot group stays on Groq", () => {
    const env = { GROQ_API_KEY: "g", BRAIN_LLM_API_KEY: "n", BRAIN_LLM_BASE_URL: NIM } as any;
    expect(llmEndpoint(env, "BRAIN_LLM")).toMatchObject({ apiKey: "n", baseURL: NIM, provider: "custom", prefix: "BRAIN_LLM" });
    expect(llmEndpoint(env, "BOT_LLM")).toMatchObject({ apiKey: "g", provider: "groq" });
  });
  it("the Brain group falls back to the bot group's provider, then to Groq", () => {
    expect(llmEndpoint({ GROQ_API_KEY: "g", BOT_LLM_API_KEY: "k", BOT_LLM_BASE_URL: NIM } as any, "BRAIN_LLM")).toMatchObject({ apiKey: "k", prefix: "BOT_LLM" });
    expect(llmEndpoint({ GROQ_API_KEY: "g" } as any, "BRAIN_LLM").provider).toBe("groq");
  });
  it("stays on Groq when only half of a custom setting is there, so a typo cannot send traffic nowhere", () => {
    expect(llmEndpoint({ GROQ_API_KEY: "g", BOT_LLM_API_KEY: "k" } as any).provider).toBe("groq");
    expect(llmEndpoint({ GROQ_API_KEY: "g", BRAIN_LLM_BASE_URL: "https://x" } as any, "BRAIN_LLM").provider).toBe("groq");
  });
});

describe("extra fields for a custom provider", () => {
  it("reads a JSON object for the right group, and nothing else", () => {
    const body = '{"chat_template_kwargs":{"enable_thinking":false}}';
    expect(extraBody({ BRAIN_LLM_EXTRA_BODY: body } as any, "BRAIN_LLM")).toEqual({ chat_template_kwargs: { enable_thinking: false } });
    expect(extraBody({ BRAIN_LLM_EXTRA_BODY: body } as any, "BOT_LLM")).toEqual({});
    expect(extraBody({} as any)).toEqual({});
    expect(extraBody({ BOT_LLM_EXTRA_BODY: "not json" } as any)).toEqual({});
    expect(extraBody({ BOT_LLM_EXTRA_BODY: "[1,2]" } as any)).toEqual({});
    expect(extraBody({ BOT_LLM_EXTRA_BODY: '"text"' } as any)).toEqual({});
  });
});

describe("pacing calls to a provider with a per-minute limit", () => {
  const clock = () => { let t = 1_000_000; return { now: () => t, sleep: async (ms: number) => { t += ms; }, at: () => t }; };
  it("lets calls through up to the limit, then makes the next one wait for the oldest to leave the 60 second window", async () => {
    const c = clock();
    expect(await takeSlot("k1", 3, c.now, c.sleep)).toBe(0);
    c.sleep(10_000); // time passes between calls
    expect(await takeSlot("k1", 3, c.now, c.sleep)).toBe(0);
    expect(await takeSlot("k1", 3, c.now, c.sleep)).toBe(0);
    const start = c.at();
    const waited = await takeSlot("k1", 3, c.now, c.sleep);
    expect(waited).toBeGreaterThan(0);
    expect(c.at() - start).toBeGreaterThanOrEqual(49_000); // the first call was 60 s old only after ~50 s more
  });
  it("never lets more than the limit start inside any 60 seconds", async () => {
    const c = clock();
    const starts: number[] = [];
    for (let i = 0; i < 12; i++) { await takeSlot("k2", 5, c.now, c.sleep); starts.push(c.at()); }
    for (let i = 5; i < starts.length; i++) expect(starts[i]! - starts[i - 5]!).toBeGreaterThanOrEqual(60_000);
  });
  it("keeps providers apart", async () => {
    const c = clock();
    await takeSlot("a", 1, c.now, c.sleep);
    expect(await takeSlot("b", 1, c.now, c.sleep)).toBe(0);
  });
  it("defaults to 38 a minute (NVIDIA allows 40), reads <prefix>_RPM, and 0 turns it off", () => {
    expect(providerRpm({} as any)).toBe(38);
    expect(providerRpm({ BRAIN_LLM_RPM: "20" } as any, "BRAIN_LLM")).toBe(20);
    expect(providerRpm({ BRAIN_LLM_RPM: "0" } as any, "BRAIN_LLM")).toBe(0);
    expect(providerRpm({ BRAIN_LLM_RPM: "abc" } as any, "BRAIN_LLM")).toBe(38);
  });
});

describe("the output budget of a reasoning model", () => {
  it("is what the caller asked for unless the group sets a bigger one, and never smaller", () => {
    expect(outputBudget(4000, {} as any)).toBe(4000);
    expect(outputBudget(4000, { BRAIN_LLM_MAX_TOKENS: "16384" } as any, "BRAIN_LLM")).toBe(16384);
    expect(outputBudget(20000, { BRAIN_LLM_MAX_TOKENS: "16384" } as any, "BRAIN_LLM")).toBe(20000);
    expect(outputBudget(4000, { BRAIN_LLM_MAX_TOKENS: "nope" } as any, "BRAIN_LLM")).toBe(4000);
  });
});
