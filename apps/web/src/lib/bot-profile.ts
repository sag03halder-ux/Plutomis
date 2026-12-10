/**
 * Pure helpers of the Business Profile tier on the Bot screens: how a "different here" override is written, read and cleared, which segments a bot
 * targets, and which qualification question suggestions are still new. Unit tested in lib/__tests__/bot-profile.test.ts.
 */
import type { ProfileOverrides, ProfileVoiceValue, QualificationQuestion } from "@/lib/api/bot-api";

export const VOICE_TONES = ["professional", "casual", "authoritative", "friendly", "humorous", "bold"];

type VoiceOv = NonNullable<ProfileOverrides["voice"]>;

const filled = (x: unknown) => x !== null && x !== undefined && String(x).trim() !== "";

export const hasVoiceOverride = (ov: ProfileOverrides | null | undefined): boolean => !!ov?.voice && Object.values(ov.voice).some(filled);

/** An override with nothing in it is stored as null (it stays out of the config hash, so nothing shows as an unpublished change). */
export function overridesOrNull(ov: ProfileOverrides | null | undefined): ProfileOverrides | null {
  if (!ov) return null;
  const voice = ov.voice && Object.values(ov.voice).some(filled) ? ov.voice : null;
  const ids = ov.segment_ids && ov.segment_ids.length > 0 ? ov.segment_ids : null;
  if (!voice && !ids) return null;
  return { ...(voice ? { voice } : {}), ...(ids ? { segment_ids: ids } : {}) };
}

/** Starting a voice override copies what is inherited, so the person edits instead of typing from nothing. */
export function voiceSeed(v: ProfileVoiceValue | null | undefined): VoiceOv {
  return { prompt: v?.prompt ?? "", tone: v?.tone ?? "professional", audience: v?.audience ?? "", forbidden_words: v?.forbiddenWords ?? "" };
}

export function setVoiceOverride(ov: ProfileOverrides | null | undefined, patch: VoiceOv): ProfileOverrides {
  return { ...(ov ?? {}), voice: { ...(ov?.voice ?? {}), ...patch } };
}

export function clearVoiceOverride(ov: ProfileOverrides | null | undefined): ProfileOverrides | null {
  if (!ov) return null;
  const { voice: _v, ...rest } = ov;
  return rest;
}

export function setSegmentOverride(ov: ProfileOverrides | null | undefined, ids: string[] | null): ProfileOverrides | null {
  const { segment_ids: _s, ...rest } = ov ?? {};
  return ids && ids.length > 0 ? { ...rest, segment_ids: ids } : rest;
}

/** The segments a bot targets: the override list narrowed to ids that still exist, else every segment. */
export function segmentChoice(ov: ProfileOverrides | null | undefined, allIds: string[]): { overridden: boolean; ids: string[] } {
  const wanted = (ov?.segment_ids ?? []).filter((id) => allIds.includes(id));
  return wanted.length > 0 ? { overridden: true, ids: wanted } : { overridden: false, ids: allIds };
}

/** Suggestions whose key or wording is not already one of the bot's questions. */
export function suggestionsNotYetAdded(suggestions: QualificationQuestion[], existing: QualificationQuestion[]): QualificationQuestion[] {
  const keys = new Set(existing.map((q) => q.key));
  const texts = new Set(existing.map((q) => q.text.trim().toLowerCase()));
  return suggestions.filter((s) => !keys.has(s.key) && !texts.has(s.text.trim().toLowerCase()));
}

export function nextQuestionKey(base: string, existing: QualificationQuestion[]): string {
  const taken = new Set(existing.map((q) => q.key));
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}_${i}`;
  return key;
}
