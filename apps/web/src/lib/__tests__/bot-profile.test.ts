import { describe, expect, it } from "vitest";
import type { QualificationQuestion, SandboxTurn } from "../api/bot-api";
import { profileUsedLines } from "../bot-queue";
import { clearVoiceOverride, hasVoiceOverride, nextQuestionKey, overridesOrNull, segmentChoice, setSegmentOverride, setVoiceOverride, suggestionsNotYetAdded, voiceSeed } from "../bot-profile";

describe("voice override", () => {
  it("starts from the inherited voice so the person edits instead of typing from nothing", () => {
    expect(voiceSeed({ prompt: "Dry", tone: "casual", audience: "founders", forbiddenWords: "synergy" })).toEqual({ prompt: "Dry", tone: "casual", audience: "founders", forbidden_words: "synergy" });
    expect(voiceSeed(null)).toEqual({ prompt: "", tone: "professional", audience: "", forbidden_words: "" });
  });
  it("sets one field at a time and keeps the others", () => {
    const a = setVoiceOverride(null, { tone: "bold" });
    const b = setVoiceOverride(a, { prompt: "Warm" });
    expect(b).toEqual({ voice: { tone: "bold", prompt: "Warm" } });
    expect(hasVoiceOverride(b)).toBe(true);
  });
  it("blank fields are not an override, and clearing it keeps the segment choice", () => {
    expect(hasVoiceOverride({ voice: { prompt: "  ", tone: null } })).toBe(false);
    expect(hasVoiceOverride(null)).toBe(false);
    expect(clearVoiceOverride({ voice: { tone: "bold" }, segment_ids: ["s1"] })).toEqual({ segment_ids: ["s1"] });
    expect(clearVoiceOverride(null)).toBeNull();
  });
  it("an override with nothing in it is stored as null, so it stays out of the config hash", () => {
    expect(overridesOrNull({ voice: { prompt: "", tone: null }, segment_ids: [] })).toBeNull();
    expect(overridesOrNull(null)).toBeNull();
    expect(overridesOrNull({})).toBeNull();
    expect(overridesOrNull({ voice: { tone: "bold" } })).toEqual({ voice: { tone: "bold" } });
    expect(overridesOrNull({ voice: { tone: "" }, segment_ids: ["s1"] })).toEqual({ segment_ids: ["s1"] });
  });
});

describe("segment choice", () => {
  it("every segment unless the bot narrowed it; ids that no longer exist are ignored", () => {
    expect(segmentChoice(null, ["a", "b"])).toEqual({ overridden: false, ids: ["a", "b"] });
    expect(segmentChoice({ segment_ids: ["b"] }, ["a", "b"])).toEqual({ overridden: true, ids: ["b"] });
    expect(segmentChoice({ segment_ids: ["gone"] }, ["a", "b"])).toEqual({ overridden: false, ids: ["a", "b"] });
  });
  it("setting none goes back to the profile", () => {
    expect(setSegmentOverride({ voice: { tone: "bold" }, segment_ids: ["a"] }, null)).toEqual({ voice: { tone: "bold" } });
    expect(setSegmentOverride(null, ["a"])).toEqual({ segment_ids: ["a"] });
    expect(setSegmentOverride({ segment_ids: ["a"] }, [])).toEqual({});
  });
});

describe("qualification suggestions", () => {
  const q = (key: string, text: string): QualificationQuestion => ({ key, text, required: false });
  it("hides a suggestion that is already a question by key or by wording", () => {
    const sug = [q("fit_role", "Which role?"), q("fit_size", "How big?"), q("fit_pain", "Slow hiring?")];
    expect(suggestionsNotYetAdded(sug, [q("fit_role", "Something else"), q("x", "how big?")]).map((s) => s.key)).toEqual(["fit_pain"]);
    expect(suggestionsNotYetAdded(sug, [])).toHaveLength(3);
  });
  it("makes a unique key when it was already taken", () => {
    expect(nextQuestionKey("fit_role", [])).toBe("fit_role");
    expect(nextQuestionKey("fit_role", [q("fit_role", "a"), q("fit_role_2", "b")])).toBe("fit_role_3");
  });
});

describe("sandbox: which profile fields a turn used", () => {
  const turn = (p: SandboxTurn["profile_used"]) => ({ profile_used: p });
  it("says nothing when the workspace has no profile", () => {
    expect(profileUsedLines(turn(undefined))).toEqual([]);
    expect(profileUsedLines(turn({ present: false, voice: { used: false, from: "none", overridden_fields: [] }, segment: null, fit: null, red_lines: { topics_from_profile: [], words: 0, claims: 0 }, segments_considered: 0 }))).toEqual([]);
  });
  it("names the voice, the matched segment and the red lines", () => {
    const lines = profileUsedLines(turn({
      present: true, voice: { used: true, from: "sender", overridden_fields: ["tone"] }, segment: { id: "s1", name: "Enterprise" },
      fit: { level: "good", reasons: ["title matches VP Sales"] }, red_lines: { topics_from_profile: ["competitor pricing"], words: 2, claims: 1 }, segments_considered: 3,
    }));
    expect(lines[0]).toBe("Voice: the sender's own voice, with tone different here.");
    expect(lines[1]).toBe('Audience: matched "Enterprise" (title matches VP Sales).');
    expect(lines[2]).toBe("Red lines applied: 1 topic, 2 words, 1 claim.");
  });
  it("says a poor fit does not get a meeting push and an unknown lead cannot be matched", () => {
    const base = { present: true, voice: { used: false, from: "none", overridden_fields: [] }, segment: null, red_lines: { topics_from_profile: [], words: 0, claims: 0 }, segments_considered: 2 };
    expect(profileUsedLines(turn({ ...base, fit: { level: "poor", reasons: [] } }))).toContain("Audience: this lead matches none of your segments, so the bot does not push for a meeting.");
    expect(profileUsedLines(turn({ ...base, fit: { level: "unknown", reasons: [] } }))).toContain("Audience: not enough is known about the lead to match a segment.");
    expect(profileUsedLines(turn({ ...base, fit: null }))[0]).toBe("Voice: none yet, so a plain style.");
  });
});
