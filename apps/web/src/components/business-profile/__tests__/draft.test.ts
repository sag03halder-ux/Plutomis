import { describe, expect, it } from "vitest";
import type { ProfileView, Segment } from "@/lib/api/business-profile-api";
import { AREA_LABEL, blankSegment, dirtyAreas, draftFromView, isNewId, removeSegment, segmentLine, segmentOps, setPrimary, startMyVoice } from "../draft";

const seg = (id: string, over: Partial<Segment> = {}): Segment => ({ id, name: id, is_primary: false, summary: "", titles: [], industries: [], company_sizes: [], regions: [], pains: [], exclusions: [], angle: "", position: 0, ...over });
const view = (over: Partial<ProfileView> = {}): ProfileView => ({
  exists: true, empty: false, revision: 3, updated_at: null, updated_by: null,
  profile: { what_we_do: "We do", what_we_sell: "", offer_summary: "", proof_points: ["a"], competitors: [], how_we_sell: "", red_lines: { forbidden_words: [], forbidden_claims: ["x"], forbidden_topics: [] }, meetings_good_fit_only: false },
  segments: [seg("s1", { is_primary: true, titles: ["VP Sales"] }), seg("s2")], keywords: ["k1"],
  voice: { mine: null, workspace_default: { user_id: null, voice_prompt: "Dry", tone: "casual", post_style: "storytelling", audience: "founders", forbidden_words: ["synergy"], example_post_ids: [] }, mine_inherits: true },
  permissions: { role: "admin", can_edit_profile: true, can_edit_own_voice: true, can_edit_workspace_voice: true }, limits: {}, consumers: [], content_setup_available: false, ...over,
});

describe("draft from the server view", () => {
  it("copies every area and starts clean", () => {
    const d = draftFromView(view());
    expect(d.company.what_we_do).toBe("We do");
    expect(d.red_lines.forbidden_claims).toEqual(["x"]);
    expect(d.keywords).toEqual(["k1"]);
    expect(d.segments.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(d.voiceMine).toBeNull();
    expect(d.voiceDefault.tone).toBe("casual");
    expect(dirtyAreas(d, draftFromView(view()))).toEqual([]);
  });
  it("a workspace without a default voice gets a neutral one, not a crash", () => {
    const d = draftFromView(view({ voice: { mine: null, workspace_default: null, mine_inherits: true } }));
    expect(d.voiceDefault).toMatchObject({ voice_prompt: "", tone: "professional", forbidden_words: [] });
  });
});

describe("dirty areas", () => {
  it("names exactly the areas that changed, in a stable order", () => {
    const base = draftFromView(view());
    const d = draftFromView(view());
    d.keywords.push("k2");
    d.company.what_we_do = "Changed";
    d.red_lines.forbidden_words = ["w"];
    d.how_we_sell.meetings_good_fit_only = true;
    d.voiceMine = startMyVoice(d.voiceDefault);
    d.voiceDefault = { ...d.voiceDefault, tone: "bold" };
    d.segments = d.segments.slice(0, 1);
    expect(dirtyAreas(base, d)).toEqual(["company", "how_we_sell", "red_lines", "keywords", "segments", "voice_default", "voice_mine"]);
    for (const a of dirtyAreas(base, d)) expect(AREA_LABEL[a].length).toBeGreaterThan(2);
  });
  it("starting a voice copies the default without sharing its list", () => {
    const d = draftFromView(view());
    const mine = startMyVoice(d.voiceDefault);
    mine.forbidden_words.push("x");
    expect(d.voiceDefault.forbidden_words).toEqual(["synergy"]);
  });
});

describe("segment operations", () => {
  const base = draftFromView(view()).segments;
  it("only the changed fields of a changed segment are sent", () => {
    const next = base.map((s) => (s.id === "s2" ? { ...s, angle: "Speed", titles: ["CRO"] } : s));
    const ops = segmentOps(base, next);
    expect(ops.update).toEqual([{ id: "s2", patch: { titles: ["CRO"], angle: "Speed" } }]);
    expect(ops.create).toEqual([]);
    expect(ops.remove).toEqual([]);
    expect(ops.primary).toBeNull();
  });
  it("a new segment is created, a removed one is deleted, a new primary is named", () => {
    const added = blankSegment("Agency");
    expect(isNewId(added.id)).toBe(true);
    const next = setPrimary([...base.filter((s) => s.id !== "s1"), added], "s2");
    const ops = segmentOps(base, next);
    expect(ops.create.map((s) => s.name)).toEqual(["Agency"]);
    expect(ops.remove).toEqual(["s1"]);
    expect(ops.primary).toBe("s2");
    expect(next.filter((s) => s.is_primary)).toHaveLength(1);
  });
  it("removing the primary promotes the first remaining one, like the server", () => {
    const next = removeSegment(base, "s1");
    expect(next.map((s) => [s.id, s.is_primary])).toEqual([["s2", true]]);
    expect(removeSegment(base, "s2").find((s) => s.id === "s1")?.is_primary).toBe(true);
    expect(removeSegment([], "x")).toEqual([]);
  });
  it("new ids are unique", () => {
    expect(blankSegment().id).not.toBe(blankSegment().id);
  });
  it("the tab hint is a short line of what the segment is", () => {
    expect(segmentLine({ titles: ["VP Sales", "CRO", "Founder"], industries: ["SaaS"], summary: "" })).toBe("VP Sales, CRO · SaaS");
    expect(segmentLine({ titles: [], industries: [], summary: "" })).toBe("Nothing set yet");
    expect(segmentLine({ titles: [], industries: [], summary: "Heads of talent" })).toBe("Heads of talent");
  });
});
