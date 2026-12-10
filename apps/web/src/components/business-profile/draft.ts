/**
 * The editable draft of the Business profile page and the pure rules around it: what is dirty, what the save has to send, how a segment is kept in
 * the draft before it exists on the server. No React here, so it is unit tested (lib-level tests in __tests__/profile-draft.test.ts).
 */
import type { ProfileView, RedLines, Segment, Voice } from "@/lib/api/business-profile-api";

export interface SegmentDraft extends Omit<Segment, "position"> {
  /** "new-<n>" until the server has created it */
  id: string;
}
export interface VoiceDraft {
  voice_prompt: string;
  tone: string;
  post_style: string;
  audience: string;
  forbidden_words: string[];
}
export interface Draft {
  company: { what_we_do: string; what_we_sell: string; offer_summary: string; proof_points: string[]; competitors: string[] };
  how_we_sell: { how_we_sell: string; meetings_good_fit_only: boolean };
  red_lines: RedLines;
  keywords: string[];
  segments: SegmentDraft[];
  voiceMine: VoiceDraft | null;
  voiceDefault: VoiceDraft;
}

export const isNewId = (id: string) => id.startsWith("new-");

const voiceOf = (v: Voice | null | undefined): VoiceDraft => ({
  voice_prompt: v?.voice_prompt ?? "",
  tone: v?.tone ?? "professional",
  post_style: v?.post_style ?? "conversational",
  audience: v?.audience ?? "",
  forbidden_words: [...(v?.forbidden_words ?? [])],
});

export function draftFromView(view: ProfileView): Draft {
  const p = view.profile;
  return {
    company: { what_we_do: p.what_we_do, what_we_sell: p.what_we_sell, offer_summary: p.offer_summary, proof_points: [...p.proof_points], competitors: [...p.competitors] },
    how_we_sell: { how_we_sell: p.how_we_sell, meetings_good_fit_only: p.meetings_good_fit_only },
    red_lines: { forbidden_words: [...p.red_lines.forbidden_words], forbidden_claims: [...p.red_lines.forbidden_claims], forbidden_topics: [...p.red_lines.forbidden_topics] },
    keywords: [...view.keywords],
    segments: view.segments.map(({ position: _p, ...s }) => ({ ...s, titles: [...s.titles], industries: [...s.industries], company_sizes: [...s.company_sizes], regions: [...s.regions], pains: [...s.pains], exclusions: [...s.exclusions] })),
    voiceMine: view.voice.mine ? voiceOf(view.voice.mine) : null,
    voiceDefault: voiceOf(view.voice.workspace_default),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export type Area = "company" | "how_we_sell" | "red_lines" | "keywords" | "segments" | "voice_default" | "voice_mine";
export const AREA_LABEL: Record<Area, string> = {
  company: "Company", how_we_sell: "How we sell", red_lines: "Red lines", keywords: "Keywords", segments: "Audience", voice_default: "Workspace voice", voice_mine: "Your voice",
};

/** Which areas of the draft differ from what the server holds. */
export function dirtyAreas(base: Draft, draft: Draft): Area[] {
  const out: Area[] = [];
  if (!same(base.company, draft.company)) out.push("company");
  if (!same(base.how_we_sell, draft.how_we_sell)) out.push("how_we_sell");
  if (!same(base.red_lines, draft.red_lines)) out.push("red_lines");
  if (!same(base.keywords, draft.keywords)) out.push("keywords");
  if (!same(base.segments, draft.segments)) out.push("segments");
  if (!same(base.voiceDefault, draft.voiceDefault)) out.push("voice_default");
  if (!same(base.voiceMine, draft.voiceMine)) out.push("voice_mine");
  return out;
}

export type SegmentOps = {
  create: SegmentDraft[];
  update: { id: string; patch: Partial<SegmentDraft> }[];
  remove: string[];
  /** the segment that should be primary after the save, when it changed */
  primary: string | null;
};

const SEG_FIELDS = ["name", "summary", "titles", "industries", "company_sizes", "regions", "pains", "exclusions", "angle"] as const;

/** What the save has to send for the segments: a changed segment sends only the fields that changed. */
export function segmentOps(base: SegmentDraft[], draft: SegmentDraft[]): SegmentOps {
  const byId = new Map(base.map((s) => [s.id, s]));
  const keep = new Set(draft.map((s) => s.id));
  const create = draft.filter((s) => isNewId(s.id));
  const remove = base.filter((s) => !keep.has(s.id)).map((s) => s.id);
  const update: SegmentOps["update"] = [];
  for (const s of draft) {
    const old = byId.get(s.id);
    if (!old) continue;
    const patch: Record<string, unknown> = {};
    for (const f of SEG_FIELDS) if (!same(old[f], s[f])) patch[f] = s[f];
    if (Object.keys(patch).length > 0) update.push({ id: s.id, patch: patch as Partial<SegmentDraft> });
  }
  const wasPrimary = base.find((s) => s.is_primary)?.id ?? null;
  const nowPrimary = draft.find((s) => s.is_primary)?.id ?? null;
  return { create, update, remove, primary: nowPrimary !== wasPrimary ? nowPrimary : null };
}

let counter = 0;
export function blankSegment(name = "New segment"): SegmentDraft {
  counter += 1;
  return { id: `new-${counter}`, name, is_primary: false, summary: "", titles: [], industries: [], company_sizes: [], regions: [], pains: [], exclusions: [], angle: "" };
}

/** Makes one segment primary in the draft (and only that one). */
export function setPrimary(segments: SegmentDraft[], id: string): SegmentDraft[] {
  return segments.map((s) => ({ ...s, is_primary: s.id === id }));
}

/** Removes a segment; when it was the primary the first remaining one becomes primary (the server does the same). */
export function removeSegment(segments: SegmentDraft[], id: string): SegmentDraft[] {
  const was = segments.find((s) => s.id === id);
  const rest = segments.filter((s) => s.id !== id);
  if (was?.is_primary && rest.length > 0 && !rest.some((s) => s.is_primary)) rest[0] = { ...rest[0]!, is_primary: true };
  return rest;
}

/** A first voice of your own starts as a copy of the workspace voice, so "yours" is never blank because one field was typed. */
export const startMyVoice = (defaultVoice: VoiceDraft): VoiceDraft => ({ ...defaultVoice, forbidden_words: [...defaultVoice.forbidden_words] });

export const TONES = ["professional", "casual", "authoritative", "friendly", "humorous", "bold"];
export const POST_STYLES = ["conversational", "storytelling", "data_driven", "educational", "provocative"];
export const labelOf = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** A one line summary of a segment for the tab hint: titles and industries. */
export function segmentLine(s: Pick<SegmentDraft, "titles" | "industries" | "summary">): string {
  const parts = [s.titles.slice(0, 2).join(", "), s.industries.slice(0, 2).join(", ")].filter(Boolean);
  return parts.length ? parts.join(" · ") : s.summary.slice(0, 60) || "Nothing set yet";
}
