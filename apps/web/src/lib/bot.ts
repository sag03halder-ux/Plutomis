/**
 * Pure logic of the Bot screens: labels, the inherited/overridden chip, the autonomy choices bounded by the ceiling,
 * draft diffs and the plain-words summary. No React and no network, so it is unit tested (lib/__tests__/bot.test.ts).
 * Copy is plain: no em dashes.
 */

import { ApiError } from "@/lib/api/http";
import type {
  AutonomyLevel,
  BotGoal,
  BotSettings,
  BotTone,
  Classification,
  Effective,
  EffectiveSource,
  FieldResult,
  ItemKind,
  KnowledgeMode,
  SettingsPatch,
  SourceType,
  WorkingHours,
} from "@/lib/api/bot-api";

export const GOAL_OPTIONS: { value: BotGoal; label: string; hint: string }[] = [
  { value: "book_meeting", label: "Book a meeting", hint: "Turn interest into a booked conversation." },
  { value: "qualify", label: "Qualify the lead", hint: "Ask a few questions to see if it is a fit." },
  { value: "answer_questions", label: "Answer questions", hint: "Give clear answers from your knowledge." },
  { value: "build_relationship", label: "Build the relationship", hint: "Keep the conversation going without selling." },
  { value: "ask_referral", label: "Ask for a referral", hint: "Ask who else would care about this." },
];
export const TONE_OPTIONS: { value: BotTone; label: string }[] = [
  { value: "friendly", label: "Friendly" },
  { value: "professional", label: "Professional" },
  { value: "casual", label: "Casual" },
  { value: "direct", label: "Direct" },
  { value: "warm", label: "Warm" },
];
export const LANGUAGE_OPTIONS = [
  { value: "en", label: "English" },
  { value: "de", label: "German" },
  { value: "fr", label: "French" },
  { value: "es", label: "Spanish" },
  { value: "pt", label: "Portuguese" },
  { value: "it", label: "Italian" },
  { value: "nl", label: "Dutch" },
  { value: "hi", label: "Hindi" },
];
export const PRICING_OPTIONS: { value: "handoff" | "range_only" | "quote_allowed"; label: string; hint: string }[] = [
  { value: "handoff", label: "Hand pricing to a person", hint: "The bot answers the rest and says a person will send the numbers." },
  { value: "range_only", label: "Only a stored starting price", hint: "The bot may say a starting figure that you saved." },
  { value: "quote_allowed", label: "Quote saved prices", hint: "The bot may state prices marked as quotable in your pricing items." },
];

export const AUTONOMY_INFO: Record<AutonomyLevel, { label: string; summary: string }> = {
  off: { label: "Off", summary: "The bot does nothing. Stop requests and human takeover are still respected." },
  suggest: { label: "Suggest", summary: "The bot writes a draft with its sources. Nothing is sent until a person approves the exact text." },
  assist: { label: "Assist", summary: "The bot sends only low-risk answers by itself, fully backed by your shareable knowledge. Everything else waits for your approval." },
  autopilot: { label: "Autopilot", summary: "The bot replies and books meetings by itself inside your limits. Anything unusual goes to you." },
};
const AUTONOMY_ORDER: AutonomyLevel[] = ["off", "suggest", "assist", "autopilot"];

export interface AutonomyChoice {
  value: AutonomyLevel;
  label: string;
  summary: string;
  disabled: boolean;
  /** why it cannot be chosen, shown under the option */
  reason: string | null;
}

/**
 * The four levels with the ones that cannot be chosen marked. The platform's own checks never lock a level (they run in the background, and until
 * they are done replies stay drafts). A level is disabled only when the person cannot edit, when the Autopilot engine is not offered for the
 * workspace, or when it is above the ceiling and the person is not the workspace owner (the owner choosing it raises the ceiling with it).
 */
export function autonomyChoices(opts: {
  ceiling: AutonomyLevel;
  selectable: AutonomyLevel[];
  canEdit: boolean;
  autopilotNote: string;
  /** the workspace owner on the workspace bot: a level above the ceiling raises the ceiling, so it is not disabled */
  canRaiseCeiling?: boolean;
  /** the level that is chosen now */
  current?: AutonomyLevel | null;
}): AutonomyChoice[] {
  return AUTONOMY_ORDER.map((value) => {
    const aboveCeiling = AUTONOMY_ORDER.indexOf(value) > AUTONOMY_ORDER.indexOf(opts.ceiling) && !opts.canRaiseCeiling;
    const notOffered = !opts.selectable.includes(value);
    let reason: string | null = null;
    if (notOffered) reason = opts.autopilotNote;
    else if (aboveCeiling) reason = "Only the workspace owner can turn this on.";
    return { value, ...AUTONOMY_INFO[value], disabled: !opts.canEdit || aboveCeiling || notOffered, reason };
  });
}

export const KNOWLEDGE_MODE_INFO: Record<KnowledgeMode, { label: string; summary: string; warning?: string }> = {
  inherit: { label: "Use the workspace knowledge", summary: "The bot uses exactly the sources of the workspace bot." },
  extend: { label: "Workspace plus these", summary: "The workspace sources, plus the ones added here. You can switch a workspace source off for this campaign." },
  restrict: { label: "Only some workspace sources", summary: "The bot uses only the workspace sources that you select here." },
  replace: {
    label: "Only these sources",
    summary: "This campaign has its own knowledge set, for example its own SOP.",
    warning: "The bot will not use workspace knowledge in this campaign.",
  },
};
export const KNOWLEDGE_MODE_ORDER: KnowledgeMode[] = ["inherit", "extend", "restrict", "replace"];

export const SOURCE_TYPE_LABEL: Record<SourceType, string> = {
  sop_document: "SOP document",
  doc: "Doc",
  file: "File",
  faq: "FAQ",
  product_fact: "Product fact",
  pricing_item: "Pricing",
  objection: "Objection",
};
export const ITEM_KIND_INFO: Record<ItemKind, { label: string; plural: string; titleLabel: string; bodyLabel: string; hint: string }> = {
  faq: { label: "FAQ", plural: "FAQ answers", titleLabel: "Question", bodyLabel: "Approved answer", hint: "A question people ask and the answer you approve." },
  product_fact: { label: "Product fact", plural: "Product facts", titleLabel: "Fact", bodyLabel: "Details", hint: "A short fact about what you sell, who it is for or where it works." },
  pricing_item: { label: "Pricing item", plural: "Pricing items", titleLabel: "Plan or item", bodyLabel: "What is included", hint: "A price the bot may state, only when you allow it." },
  objection: { label: "Objection", plural: "Objections", titleLabel: "Objection", bodyLabel: "How to respond", hint: "Guidance for common pushback. Never shown to leads word for word." },
};

export const CLASS_INFO: Record<Classification, { label: string; hint: string }> = {
  shareable: { label: "Shareable", hint: "The bot may say or paraphrase this to a lead." },
  internal: { label: "Internal", hint: "Guides the bot but is never quoted to a lead." },
};

export const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export const DAY_LABEL: Record<(typeof DAYS)[number], string> = {
  monday: "Mon",
  tuesday: "Tue",
  wednesday: "Wed",
  thursday: "Thu",
  friday: "Fri",
  saturday: "Sat",
  sunday: "Sun",
};

/** Monday to Friday, 09:00 to 17:00, as the starting point when someone sets working hours. */
export function defaultWorkingHours(timezone = "UTC"): WorkingHours {
  const days: WorkingHours["days"] = {};
  for (const d of DAYS) days[d] = { active: d !== "saturday" && d !== "sunday", from: "09:00", to: "17:00" };
  return { timezone, days };
}

export function describeHours(h: WorkingHours | null | undefined): string {
  if (!h) return "Follows the campaign schedule";
  const active = DAYS.filter((d) => h.days[d]?.active);
  if (active.length === 0) return "No active days";
  const first = h.days[active[0]!]!;
  const same = active.every((d) => h.days[d]!.from === first.from && h.days[d]!.to === first.to);
  const range = (() => {
    const idx = active.map((d) => DAYS.indexOf(d));
    const contiguous = idx.every((v, i) => i === 0 || v === idx[i - 1]! + 1);
    return contiguous && active.length > 1 ? `${DAY_LABEL[active[0]!]} to ${DAY_LABEL[active[active.length - 1]!]}` : active.map((d) => DAY_LABEL[d]).join(", ");
  })();
  return same ? `${range}, ${first.from} to ${first.to} (${h.timezone})` : `${range}, hours differ by day (${h.timezone})`;
}

// ---------------------------------------------------------------------------
// The inherited / overridden chip
// ---------------------------------------------------------------------------

export type ChipKind = "inherited" | "overridden" | "locked" | "legacy";
export interface Chip {
  kind: ChipKind;
  label: string;
  /** tooltip text */
  hint: string;
  /** the campaign asked for a looser value and the workspace limit won */
  limited: boolean;
}

/** What the chip beside a field says. Never colour alone: the text is always there. */
export function chipFor(result: Pick<FieldResult, "source" | "limited" | "origin"> | null | undefined, workspaceLabel = "workspace"): Chip {
  if (!result) return { kind: "inherited", label: `Inherited from ${workspaceLabel}`, hint: "This follows your workspace setting. Change it here to override it.", limited: false };
  const limited = Boolean(result.limited);
  if (result.source === "locked") return { kind: "locked", label: "Locked", hint: "Set for the whole workspace. A campaign can add to it but not remove it.", limited };
  if (result.origin === "legacy") return { kind: "legacy", label: "From legacy settings", hint: "Taken from this campaign's old AI Conversation settings until you set it here.", limited };
  if (result.source === "overridden") return { kind: "overridden", label: "Overridden", hint: "Set for this campaign only.", limited };
  return {
    kind: "inherited",
    label: `Inherited from ${workspaceLabel}`,
    hint: limited ? "You asked for a looser value. The workspace limit applies." : "This follows your workspace setting. Change it here to override it.",
    limited,
  };
}

export const isOverridden = (value: unknown): boolean => value !== null && value !== undefined;

// ---------------------------------------------------------------------------
// Draft editing
// ---------------------------------------------------------------------------

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The fields of `draft` that differ from `saved`, as a patch for PUT. A null in the patch resets the field. */
export function diffPatch(saved: BotSettings, draft: BotSettings): SettingsPatch {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(draft) as (keyof BotSettings)[]) if (!same(saved[key], draft[key])) patch[key] = draft[key] ?? null;
  return patch as SettingsPatch;
}

export function countChanges(saved: BotSettings, draft: BotSettings): number {
  return Object.keys(diffPatch(saved, draft)).length;
}

/** Field errors by field name from an API validation failure (`violations[]`), plus a general message. */
export function violationsByField(error: unknown): { fields: Record<string, string>; message: string } {
  const fields: Record<string, string> = {};
  let message = "Something went wrong. Try again.";
  if (error instanceof ApiError) {
    message = error.message;
    const body = error.body as { violations?: { field: string; message: string }[] } | null;
    for (const v of body?.violations ?? []) {
      const clean = v.message.replace(new RegExp(`^${v.field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:?\\s*`), "");
      fields[v.field] ??= clean;
      // a nested path such as handoff_rules.0.trigger also marks its field (handoff_rules) so the section can show it
      const top = v.field.split(".")[0]!;
      if (top !== v.field) fields[top] ??= clean;
    }
  } else if (error instanceof Error) message = error.message;
  return { fields, message };
}

// ---------------------------------------------------------------------------
// Plain words
// ---------------------------------------------------------------------------

const GOAL_SENTENCE: Record<BotGoal, string> = {
  book_meeting: "Interested people are guided to book a meeting.",
  qualify: "The bot asks a few questions to see if the lead is a fit.",
  answer_questions: "The bot answers questions from your knowledge.",
  build_relationship: "The bot keeps the conversation going without selling.",
  ask_referral: "The bot asks who else would care about this.",
};

/** "What this campaign will do", from the effective values. */
export function summarizeEffective(e: Effective): string {
  const f = e.fields;
  const level = f.autonomy_level.value;
  const parts: string[] = [];
  parts.push(
    level === "off"
      ? "The bot is off. Nothing is drafted or sent."
      : level === "suggest"
        ? "Replies are drafted for you to approve."
        : level === "assist"
          ? "Low-risk answers are sent by the bot. Everything else waits for you."
          : "The bot replies and books inside your limits.",
  );
  if (level !== "off") {
    parts.push(GOAL_SENTENCE[f.goal.value]);
    parts.push(f.pricing_policy.value === "handoff" ? "Price questions go to a person." : f.pricing_policy.value === "range_only" ? "It may share a stored starting price." : "It may quote prices you marked as quotable.");
    parts.push(`It stops after ${f.max_turns.value} replies per lead.`);
  }
  return parts.join(" ");
}

export function sourceBadgeText(s: Pick<EffectiveSource, "classification" | "classified">): string {
  return s.classified ? CLASS_INFO[s.classification].label : "No class yet";
}

/** A score as a word for the preview, so nobody has to read a raw number. */
export function matchLabel(score: number): string {
  return score >= 0.8 ? "Strong match" : score >= 0.6 ? "Good match" : "Weak match";
}

export const WARNING_TEXT: Record<string, string> = {
  no_knowledge_sources: "No knowledge sources are attached yet.",
  cloudflare_not_configured: "The SOP search service is not configured on this server.",
  embedding_failed: "The SOP search could not read your question. SOP documents were skipped.",
  vector_query_failed: "The SOP search failed, so SOP documents were skipped for this question.",
  vector_filter_not_applied: "The SOP search returned results from outside this workspace and they were dropped. Check the retrieval index.",
  legacy_vectors_dropped: "Some SOP documents were indexed before workspace tags existed and are skipped. Re-index them.",
  vector_fallback_failed: "The fallback SOP search failed.",
};
export const warningText = (code: string) => WARNING_TEXT[code] ?? code;
