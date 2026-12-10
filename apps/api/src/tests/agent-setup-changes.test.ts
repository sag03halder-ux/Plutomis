import { describe, it, expect } from "vitest";
import { applySetupChanges, diffSetup, formFromState, isEmptyDiff } from "../lib/agent-setup-changes.js";

const state = {
  settings: {
    keywords: ["AI SDR", "cold email"],
    icp: { summary: "Heads of sales", titles: ["VP Sales"], industries: ["SaaS"] },
    schedule: { days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00", timezone: "UTC" },
    daily_comment_limit: 10,
    run_until: null,
    comments_use_voice: true,
    engines: { trends: true, engagement: false },
  },
  voice: { voice_prompt: "plain", voice_tone: "casual", voice_audience: "founders", forbidden_words: "", post_style: "conversational", post_format: "story" },
};
const base = () => formFromState(state);

describe("applySetupChanges", () => {
  it("adds keywords case-insensitively without duplicating", () => {
    expect(applySetupChanges(base(), { keywords_add: ["ai sdr", "outbound sales", "Outbound Sales"] }).keywords).toEqual(["AI SDR", "cold email", "outbound sales"]);
  });
  it("removes case-insensitively", () => {
    expect(applySetupChanges(base(), { keywords_remove: ["COLD EMAIL"] }).keywords).toEqual(["AI SDR"]);
  });
  it("replace, then remove, then add (documented order)", () => {
    const next = applySetupChanges(base(), { keywords_replace: ["a", "b", "c"], keywords_remove: ["b"], keywords_add: ["d"] });
    expect(next.keywords).toEqual(["a", "c", "d"]);
  });
  it("only touches the ICP fields it is given", () => {
    const next = applySetupChanges(base(), { icp: { titles: ["CRO"] } });
    expect(next.icp).toEqual({ summary: "Heads of sales", titles: ["CRO"], industries: ["SaaS"] });
  });
  it("merges partial schedule, engines and voice; null clears run_until", () => {
    const withEnd = { ...base(), run_until: "2026-12-31" };
    const next = applySetupChanges(withEnd, { schedule: { to: "18:00" }, engines: { engagement: true }, voice: { voice_tone: "bold" }, run_until: null, daily_comment_limit: 12 });
    expect(next.schedule).toEqual({ days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00", timezone: "UTC" });
    expect(next.engines).toEqual({ trends: true, engagement: true });
    expect(next.voice.voice_tone).toBe("bold");
    expect(next.voice.voice_prompt).toBe("plain");
    expect(next.run_until).toBeNull();
    expect(next.daily_comment_limit).toBe(12);
  });
  it("never mutates its input", () => {
    const form = base();
    const snapshot = JSON.stringify(form);
    applySetupChanges(form, { keywords_add: ["x"], icp: { summary: "y" }, schedule: { days: [1] } });
    expect(JSON.stringify(form)).toBe(snapshot);
  });
});

describe("diffSetup", () => {
  it("is empty when nothing changes, including a no-op add", () => {
    expect(isEmptyDiff(diffSetup(base(), applySetupChanges(base(), { keywords_add: ["ai sdr"] })))).toBe(true);
  });
  it("reports only what changed", () => {
    const after = applySetupChanges(base(), { keywords_add: ["outbound sales"], keywords_remove: ["AI SDR"], engines: { engagement: true }, daily_comment_limit: 14 });
    expect(diffSetup(base(), after)).toEqual({
      keywords: { added: ["outbound sales"], removed: ["AI SDR"] },
      daily_comment_limit: { from: 10, to: 14 },
      engines: { engagement: { from: false, to: true } },
    });
  });
  it("is deterministic (apply re-computes it and compares)", () => {
    const changes = { keywords_add: ["a"], icp: { summary: "s" }, voice: { voice_tone: "bold" } };
    expect(JSON.stringify(diffSetup(base(), applySetupChanges(base(), changes)))).toBe(JSON.stringify(diffSetup(base(), applySetupChanges(base(), changes))));
  });
});
