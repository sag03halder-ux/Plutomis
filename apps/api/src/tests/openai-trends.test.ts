import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openAiTokenParams } from "../services/ai/openai-trends.js";

describe("openAiTokenParams", () => {
  it("uses max_completion_tokens for the GPT-5 family (max_tokens is rejected with HTTP 400)", () => {
    const p = openAiTokenParams("gpt-5.4-mini", 4000, 0.2);
    expect(p).toEqual({ max_completion_tokens: 4000, temperature: 0.2 });
    expect(p).not.toHaveProperty("max_tokens");
  });

  it("keeps max_tokens for older chat models", () => {
    expect(openAiTokenParams("gpt-4o-mini", 4000, 0.2)).toEqual({ max_tokens: 4000, temperature: 0.2 });
  });

  it("drops temperature for o-series reasoning models", () => {
    expect(openAiTokenParams("o3-mini", 1000, 0.2)).toEqual({ max_completion_tokens: 1000 });
  });
});

describe("openai-trends source", () => {
  // The api-server is `"type": "module"`: a CommonJS require() inside the client
  // factory threw "require is not defined" on every call from 2026-09-20 and
  // silently emptied the Trends pipeline. Keep it a static ES import.
  it("never calls require() (ES module package)", () => {
    const src = readFileSync(fileURLToPath(new URL("../services/ai/openai-trends.ts", import.meta.url)), "utf8");
    const code = src.split("\n").filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*")).join("\n");
    expect(code).not.toMatch(/\brequire\s*\(/);
  });
});

describe("analyzeBatch failure reporting", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.OPENAI_API_KEY = "sk-test";
  });

  it("counts a failed AI call in stats instead of looking like 'no trends'", async () => {
    vi.doMock("../services/ai/openai-trends.js", () => ({
      openAiChatJson: vi.fn().mockRejectedValue(new Error("401 Incorrect API key provided")),
    }));
    const { analyzeBatch } = await import("../services/trends/ai-trend-analyzer.service.js");
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const stats = { failedBatches: 0, lastError: null as string | null };
    const items = [{ source_type: "rss", title: "t", summary: "s", content: "c", url: "https://x.test", raw_score: 1 }];

    const trends = await analyzeBatch({ keywords: ["k"], items }, log, stats);

    expect(trends).toEqual([]);
    expect(stats.failedBatches).toBe(1);
    expect(stats.lastError).toContain("401");
  });

  it("leaves stats clean when the model returns trends", async () => {
    vi.doMock("../services/ai/openai-trends.js", () => ({
      openAiChatJson: vi.fn().mockResolvedValue({ trends: [{ trend_name: "X", summary: "Y" }] }),
    }));
    const { analyzeBatch } = await import("../services/trends/ai-trend-analyzer.service.js");
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const stats = { failedBatches: 0, lastError: null as string | null };
    const items = [{ source_type: "rss", title: "t", summary: "s", content: "c", url: "https://x.test", raw_score: 1 }];

    const trends = await analyzeBatch({ keywords: ["k"], items }, log, stats);

    expect(trends).toHaveLength(1);
    expect(stats.failedBatches).toBe(0);
  });
});
