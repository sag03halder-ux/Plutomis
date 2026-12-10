/**
 * The AI bot's configuration model (stage B1a): the settings document, its validation, and the pure resolver that
 * turns the workspace settings plus a campaign's overrides into the effective configuration.
 *
 * Nothing here touches the database or the network, so every rule is table-testable. The rules are the ones in
 * research/ai-sales-bot-design.md sections 3.2 and 3.3:
 *
 *   replace   the campaign value wins (persona, instructions, goal, tone, hours, delays)
 *   extend    the campaign adds to the workspace (banned topics, handoff rules, qualification questions)
 *   stricter  the stricter of the two wins, a campaign can never loosen (autonomy under the ceiling, caps, pricing policy)
 *   locked    workspace only (the autonomy ceiling, the disclosure text, the mandatory handoff rules)
 *   subset    the campaign picks from what the workspace allows (languages, meeting types)
 *
 * A campaign has a `mode`: 'inherit' (use the workspace bot) or 'own' (this campaign has its own bot). The mode governs
 * the content fields only. Safety fields (autonomy, caps, banned topics, handoff rules, disclosure addendum, pricing
 * policy) are honoured in both modes because they can only get stricter.
 *
 * Every campaign column is nullable: null means "inherit". That is how overrides stay sparse and how "reset to
 * inherited" is a single write.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { LIMITS } from "@plutomis/shared-constants";
import {
  emptyProfileTier, matchLeadToSegment, mergeBannedTopics, overridesEmpty, profileOverridesSchema, stringToWords,
  type FitSegment, type LeadFacts, type ProfileOverrides, type ProfileTierInput, type RedLines,
} from "./business-profile.js";

// ---------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------

export const AUTONOMY_LEVELS = ["off", "suggest", "assist", "autopilot"] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];
const AUTONOMY_RANK: Record<AutonomyLevel, number> = { off: 0, suggest: 1, assist: 2, autopilot: 3 };

/**
 * Levels a config may be set to. Autopilot is part of the vocabulary (the owner can set the ceiling to it so the data model is final)
 * but cannot be chosen as a working level: it is locked behind the sandbox gate (services/bot/autopilot-gate.ts) and is not part of this
 * release. Assist is selectable only while the Assist safety test passes on the published bot (services/bot/autonomy/assist-gate.ts):
 * the resolver lists it here, the config service checks the gate when someone picks it.
 */
export const SELECTABLE_AUTONOMY_LEVELS: readonly AutonomyLevel[] = ["off", "suggest", "assist"];
export const AUTOPILOT_GATE_NOTE = "Autopilot is not available yet. The bot drafts and a person approves every message.";
/** Shown next to the Assist choice: what it does and what it never does. */
export const ASSIST_NOTE =
  "Assist sends only low-risk answers by itself: a short reply fully backed by your shareable knowledge, with every safety check clean. Anything else stays a draft for you to approve.";

export const GOALS = ["book_meeting", "qualify", "answer_questions", "build_relationship", "ask_referral"] as const;
export type BotGoal = (typeof GOALS)[number];
export const TONES = ["friendly", "professional", "casual", "direct", "warm"] as const;
export type BotTone = (typeof TONES)[number];
export const PRICING_POLICIES = ["quote_allowed", "range_only", "handoff"] as const;
export type PricingPolicy = (typeof PRICING_POLICIES)[number];
/** Strictest first: handoff beats range_only beats quote_allowed. */
const PRICING_STRICTNESS: Record<PricingPolicy, number> = { handoff: 0, range_only: 1, quote_allowed: 2 };
/**
 * Does the first bot message say it is an AI assistant? The USER chooses (decision of 2026-11-01: the bot speaks on the user's behalf).
 * `off` is the default (owner decision of 2026-11-01, later the same day): nothing about AI is added; `first_message` adds the disclosure
 * line to the first bot message. A saved value of null means "nothing chosen" and resolves to off. The one rule that does not depend on
 * this switch lives in lib/ai-question-detector.ts: when a lead sincerely asks whether they are talking to an AI, the bot never answers
 * by itself and never claims to be human.
 */
export const DISCLOSURE_MODES = ["first_message", "off"] as const;
export type DisclosureMode = (typeof DISCLOSURE_MODES)[number];
/**
 * Who the bot speaks as: the owner in the first person (the default since 2026-11-01: the bot acts for the user, in the user's own voice) or the
 * owner's assistant. A saved value of null means "nothing chosen" and resolves to the default at read time; a snapshot published before the default
 * changed, which leaves the key out, therefore reads as "me" without being rewritten. The first-person style uses the Brand Voice when one exists and a
 * plain neutral style when not, it never invents a voice, and it never claims to be a person (see lib/bot-prompt.ts).
 */
export const PERSONA_MODES = ["assistant", "me"] as const;
export type PersonaMode = (typeof PERSONA_MODES)[number];
export const DEFAULT_DISCLOSURE_MODE: DisclosureMode = "off";
export const DEFAULT_PERSONA_MODE: PersonaMode = "me";

export const KNOWLEDGE_MODES = ["inherit", "extend", "restrict", "replace"] as const;
export type KnowledgeMode = (typeof KNOWLEDGE_MODES)[number];
export const BOT_MODES = ["inherit", "own"] as const;
export type BotMode = (typeof BOT_MODES)[number];
export const QUALIFICATION_MODES = ["extend", "replace"] as const;
export type QualificationMode = (typeof QUALIFICATION_MODES)[number];
export const CLASSIFICATIONS = ["shareable", "internal"] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];
export const SOURCE_TYPES = ["sop_document", "doc", "file", "faq", "product_fact", "pricing_item", "objection"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];
export const ITEM_KINDS = ["faq", "product_fact", "pricing_item", "objection"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
export const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;

/** The legacy campaign goal names (handle-ai-conversation.service.ts) and what they become. */
export const LEGACY_GOAL_MAP: Record<string, BotGoal> = {
  schedule_meeting: "book_meeting",
  get_info: "answer_questions",
  qualify_lead: "qualify",
  build_relationship: "build_relationship",
};

/**
 * Handoff triggers that are always on, at every level. A campaign can add its own but never remove these. They are
 * data here so the UI can show them as locked rows and the pipeline can enforce them.
 */
export const LOCKED_HANDOFF_RULES: readonly { key: string; trigger: string }[] = [
  { key: "pricing_exception", trigger: "Discounts, custom quotes, procurement and payment terms" },
  { key: "contract_legal", trigger: "Contracts, legal questions and compliance requests" },
  { key: "angry_or_complaint", trigger: "Anger, complaints or a threat to report" },
  { key: "talk_to_person", trigger: "The lead asks to speak to a person" },
  { key: "vip", trigger: "Leads marked as VIP or an existing customer" },
  { key: "no_source", trigger: "A question the bot cannot answer from your knowledge" },
];

export const DEFAULT_DISCLOSURE =
  "I am an AI assistant helping the team with replies. A person can step in at any time, just ask.";

// ---------------------------------------------------------------------------
// Ranges: the limits registry where a bot key exists, built-in fallbacks otherwise
// ---------------------------------------------------------------------------

export type Range = { min: number; max: number; default: number };

/**
 * Bot caps live in the limits registry under `bot.*` keys, added by the safe-reply stage. They may not be there yet in
 * this branch, so every lookup is defensive: the first candidate key present in LIMITS wins, otherwise the fallback.
 */
function limitRange(candidates: string[], fallback: Range): Range {
  const registry = LIMITS as unknown as Record<string, { min: number; max: number; default: number } | undefined>;
  for (const key of candidates) {
    const spec = registry[key];
    if (spec && Number.isFinite(spec.min) && Number.isFinite(spec.max)) return { min: spec.min, max: spec.max, default: spec.default ?? fallback.default };
  }
  return fallback;
}

export function botRanges() {
  return {
    max_turns: limitRange(["bot.max_turns_per_conversation", "bot.turns_per_conversation", "bot.max_turns"], { min: 1, max: 20, default: 8 }),
    max_messages_per_day: limitRange(["bot.messages_per_account_per_day", "bot.max_messages_per_day", "bot.messages_per_day"], { min: 1, max: 100, default: 30 }),
    max_new_conversations_per_day: limitRange(["bot.new_conversations_per_day", "bot.max_new_conversations_per_day"], { min: 1, max: 200, default: 40 }),
    max_bookings_per_day: limitRange(["bot.bookings_per_day", "bot.max_bookings_per_day"], { min: 1, max: 50, default: 5 }),
    reply_delay_minutes: { min: 2, max: 1440, default: 2 } as Range,
    /** Autopilot (B4): bot messages per LinkedIn account per hour; the registry's hourly cap is the ceiling, a bot can only go lower */
    max_messages_per_hour: limitRange(["bot.messages_per_account_per_hour"], { min: 1, max: 30, default: 6 }),
    /** Autopilot (B4): days of silence before the one nudge */
    nudge_after_days: { min: 2, max: 14, default: 3 } as Range,
  };
}

// ---------------------------------------------------------------------------
// The settings document
// ---------------------------------------------------------------------------

export type WorkingHours = {
  timezone: string;
  days: Partial<Record<(typeof WEEKDAYS)[number], { active: boolean; from: string; to: string }>>;
};
export type QualificationQuestion = { key: string; text: string; required: boolean };
export type HandoffRule = { trigger: string; assignee_user_id?: string | null; note?: string | null };
export type Caps = {
  max_messages_per_day?: number | null;
  max_new_conversations_per_day?: number | null;
  max_bookings_per_day?: number | null;
};

/**
 * Scheduling by the bot (stage B3/K6): how many times to offer and when to remind. Asking for the lead's email first is NOT a setting: it is
 * always on, and the Bot page shows it as locked. Null sub-fields fall back to the defaults.
 */
export type SchedulingSettings = { slots_to_offer?: number | null; reminder_hours?: number[] | null };
export const SCHEDULING_DEFAULTS = { slots_to_offer: 3, reminder_hours: [24, 1] as number[] };
export const SCHEDULING_LIMITS = { slots_to_offer: [2, 3] as const, reminder_hours_max_items: 3, reminder_hours_min: 1, reminder_hours_max: 168 };

/**
 * Autopilot knobs (stage B4). A safety field: honoured in both campaign modes, and a campaign can only make it stricter (turn the auto first reply
 * or the nudge off, wait longer before the nudge, send fewer messages per hour). Null sub-fields follow the workspace, then AUTOPILOT_DEFAULTS.
 * The block only matters while Autopilot really runs (services/bot/autonomy/effective-autonomy.ts); it changes nothing at the other levels.
 */
export type AutopilotSettings = {
  auto_first_reply?: boolean | null;
  nudge_enabled?: boolean | null;
  nudge_after_days?: number | null;
  max_messages_per_hour?: number | null;
};
export type AutopilotValues = { auto_first_reply: boolean; nudge_enabled: boolean; nudge_after_days: number; max_messages_per_hour: number };
/** Spec defaults (research/ai-sales-bot-design.md 6.2, 6.3, D42): the first reply may go out by itself, the nudge is off until the owner turns it on. */
export function autopilotDefaults(): AutopilotValues {
  const r = botRanges();
  return { auto_first_reply: true, nudge_enabled: false, nudge_after_days: r.nudge_after_days.default, max_messages_per_hour: r.max_messages_per_hour.default };
}
const autopilotEmpty = (v: AutopilotSettings | null | undefined) => !v || Object.values(v).every((x) => x === null || x === undefined);

/** Every field of a bot config. On a campaign row null means "inherit"; on the workspace row null is replaced by the default. */
export type BotSettings = {
  mode: BotMode;
  autonomy_level: AutonomyLevel | null;
  autonomy_ceiling: AutonomyLevel | null;
  persona: string | null;
  instructions: string | null;
  goal: BotGoal | null;
  tone: BotTone | null;
  languages: string[] | null;
  working_hours: WorkingHours | null;
  reply_delay_min_minutes: number | null;
  reply_delay_max_minutes: number | null;
  max_turns: number | null;
  caps: Caps | null;
  qualification_questions: QualificationQuestion[] | null;
  qualification_mode: QualificationMode | null;
  banned_topics: string[] | null;
  handoff_rules: HandoffRule[] | null;
  disclosure_text: string | null;
  disclosure_mode: DisclosureMode | null;
  persona_mode: PersonaMode | null;
  meeting_type_ids: string[] | null;
  pricing_policy: PricingPolicy | null;
  knowledge_mode: KnowledgeMode | null;
  scheduling: SchedulingSettings | null;
  /** the "different here" overrides of the Business Profile tier (voice, target segments); null follows the profile */
  profile_overrides: ProfileOverrides | null;
  /** Autopilot knobs (B4); null follows the workspace and the defaults */
  autopilot: AutopilotSettings | null;
};

export const SETTINGS_KEYS = [
  "mode", "autonomy_level", "autonomy_ceiling", "persona", "instructions", "goal", "tone", "languages", "working_hours",
  "reply_delay_min_minutes", "reply_delay_max_minutes", "max_turns", "caps", "qualification_questions", "qualification_mode",
  "banned_topics", "handoff_rules", "disclosure_text", "disclosure_mode", "persona_mode", "meeting_type_ids", "pricing_policy", "knowledge_mode", "scheduling", "profile_overrides",
  "autopilot",
] as const satisfies readonly (keyof BotSettings)[];

/** Fields only the workspace row can hold. */
export const WORKSPACE_ONLY_FIELDS = ["autonomy_ceiling"] as const;
/** Fields only a campaign row can hold. */
export const CAMPAIGN_ONLY_FIELDS = ["mode", "knowledge_mode", "qualification_mode"] as const;
/**
 * Content fields: governed by the campaign mode (ignored when the campaign uses the workspace bot).
 * Everything else is a safety field and is honoured in both modes.
 */
export const CONTENT_FIELDS = [
  "persona", "persona_mode", "instructions", "goal", "tone", "languages", "working_hours", "reply_delay_min_minutes", "reply_delay_max_minutes",
  "qualification_questions", "qualification_mode", "meeting_type_ids", "knowledge_mode", "scheduling", "profile_overrides",
] as const;

export function emptySettings(): BotSettings {
  return {
    mode: "inherit", autonomy_level: null, autonomy_ceiling: null, persona: null, instructions: null, goal: null, tone: null,
    languages: null, working_hours: null, reply_delay_min_minutes: null, reply_delay_max_minutes: null, max_turns: null, caps: null,
    qualification_questions: null, qualification_mode: null, banned_topics: null, handoff_rules: null, disclosure_text: null,
    disclosure_mode: null, persona_mode: null, meeting_type_ids: null, pricing_policy: null, knowledge_mode: null, scheduling: null, profile_overrides: null,
    autopilot: null,
  };
}

/** What a workspace without a saved config behaves like, and what a null workspace field falls back to. */
export function defaultWorkspaceSettings(): BotSettings {
  const r = botRanges();
  return {
    mode: "own",
    autonomy_level: "suggest",
    // Conservative: the owner raises the ceiling on purpose.
    autonomy_ceiling: "suggest",
    persona: null,
    instructions: null,
    goal: "book_meeting",
    tone: "friendly",
    languages: ["en"],
    working_hours: null,
    reply_delay_min_minutes: r.reply_delay_minutes.min,
    reply_delay_max_minutes: 10,
    max_turns: r.max_turns.default,
    caps: {
      max_messages_per_day: r.max_messages_per_day.default,
      max_new_conversations_per_day: r.max_new_conversations_per_day.default,
      max_bookings_per_day: r.max_bookings_per_day.default,
    },
    qualification_questions: [],
    qualification_mode: null,
    banned_topics: [],
    handoff_rules: [],
    disclosure_text: DEFAULT_DISCLOSURE,
    disclosure_mode: DEFAULT_DISCLOSURE_MODE,
    persona_mode: DEFAULT_PERSONA_MODE,
    meeting_type_ids: [],
    pricing_policy: "handoff",
    knowledge_mode: null,
    scheduling: null,
    profile_overrides: null,
    // left null on purpose: the defaults apply at resolve time, so a workspace saved before B4 keeps its hash
    autopilot: null,
  };
}

/** Fill every null workspace field from the defaults (the workspace row is always complete). */
export function completeWorkspaceSettings(s: Partial<BotSettings> | null | undefined): BotSettings {
  const d = defaultWorkspaceSettings();
  const out = { ...d };
  for (const key of SETTINGS_KEYS) {
    const v = (s as any)?.[key];
    if (v !== null && v !== undefined) (out as any)[key] = v;
  }
  out.mode = "own";
  out.knowledge_mode = null;
  out.qualification_mode = null;
  if (out.caps) out.caps = { ...d.caps, ...Object.fromEntries(Object.entries(out.caps).filter(([, v]) => v !== null && v !== undefined)) };
  return out;
}

/** Stable text of a settings document: keys in a fixed order, so the same settings always hash the same. */
export function canonicalSettingsJson(s: Partial<BotSettings>): string {
  const ordered: Record<string, unknown> = {};
  for (const key of SETTINGS_KEYS) {
    const value = (s as any)[key] ?? null;
    // Keys added after the first release are left out while they hold nothing, so a config saved and published before they existed keeps the
    // same hash (and is not shown as having unpublished changes). The disclosure default is off (2026-11-01): a stored "off" is a value like any
    // other (a campaign may say "off" while the workspace says "first_message"). Migration 54 rewrites the workspace snapshots saved under the old rule.
    if (key === "disclosure_mode" && value === null) continue;
    // persona_mode: left out when it holds nothing or the default ("me" since 2026-11-01). A snapshot that leaves the key out therefore reads as the default at
    // read time, with no rewrite of published snapshots; an explicit "assistant" is part of the hash.
    if (key === "persona_mode" && (value === null || value === DEFAULT_PERSONA_MODE)) continue;
    // profile_overrides: left out while it holds nothing, so a config saved and published before the Business Profile existed keeps its hash
    if (key === "profile_overrides" && overridesEmpty(value as ProfileOverrides | null)) continue;
    if (key === "scheduling" && (value === null || (typeof value === "object" && Object.values(value).every((v) => v === null || v === undefined)))) continue;
    // autopilot (B4): left out while it holds nothing, so every config saved before it existed keeps its hash (and its passed safety test)
    if (key === "autopilot" && autopilotEmpty(value as AutopilotSettings | null)) continue;
    ordered[key] = value;
  }
  return JSON.stringify(ordered, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]));
    }
    return v;
  });
}

export function hashSettings(s: Partial<BotSettings>): string {
  return createHash("sha256").update(canonicalSettingsJson(s)).digest("hex");
}

// ---------------------------------------------------------------------------
// Validation (zod 3). Ranges come from botRanges() so the registry wins when it has the key.
// ---------------------------------------------------------------------------

const trimmed = (max: number) => z.string().trim().max(max, `must be at most ${max} characters`);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const workingHoursSchema = z
  .object({
    timezone: z.string().min(1).max(64).refine(validTimezone, "must be a valid IANA time zone such as Europe/Berlin"),
    days: z.object(Object.fromEntries(WEEKDAYS.map((d) => [d, z.object({ active: z.boolean(), from: z.string().regex(HHMM, "use HH:MM"), to: z.string().regex(HHMM, "use HH:MM") }).strict().optional()]))).strict(),
  })
  .strict()
  .superRefine((v, ctx) => {
    for (const day of WEEKDAYS) {
      const d = v.days[day];
      if (d?.active && d.from >= d.to) ctx.addIssue({ code: "custom", path: ["days", day], message: `${day}: the end time must be after the start time` });
    }
  });

const intIn = (r: Range, unit: string) =>
  z.number({ invalid_type_error: `must be a whole number from ${r.min} to ${r.max} (${unit})` }).int(`must be a whole number from ${r.min} to ${r.max} (${unit})`).min(r.min, `must be from ${r.min} to ${r.max} (${unit})`).max(r.max, `must be from ${r.min} to ${r.max} (${unit})`);

export function buildSettingsPatchSchema() {
  const r = botRanges();
  const lang = z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/, "use a language code such as en or pt-BR");
  return z
    .object({
      mode: z.enum(BOT_MODES),
      autonomy_level: z.enum(AUTONOMY_LEVELS).nullable(),
      autonomy_ceiling: z.enum(AUTONOMY_LEVELS).nullable(),
      persona: trimmed(2000).nullable(),
      instructions: trimmed(8000).nullable(),
      goal: z.enum(GOALS).nullable(),
      tone: z.enum(TONES).nullable(),
      languages: z.array(lang).min(1, "pick at least one language").max(10).nullable(),
      working_hours: workingHoursSchema.nullable(),
      reply_delay_min_minutes: intIn(r.reply_delay_minutes, "minutes").nullable(),
      reply_delay_max_minutes: intIn(r.reply_delay_minutes, "minutes").nullable(),
      max_turns: intIn(r.max_turns, "bot replies per lead").nullable(),
      caps: z
        .object({
          max_messages_per_day: intIn(r.max_messages_per_day, "bot messages per day").nullable().optional(),
          max_new_conversations_per_day: intIn(r.max_new_conversations_per_day, "new conversations per day").nullable().optional(),
          max_bookings_per_day: intIn(r.max_bookings_per_day, "bookings per day").nullable().optional(),
        })
        .strict()
        .nullable(),
      qualification_questions: z
        .array(
          z
            .object({
              key: z.string().trim().regex(/^[a-z0-9_]{1,40}$/, "use lower case letters, digits and underscores"),
              text: trimmed(300).min(1, "write the question"),
              required: z.boolean(),
            })
            .strict(),
        )
        .max(10)
        .nullable(),
      qualification_mode: z.enum(QUALIFICATION_MODES).nullable(),
      banned_topics: z.array(trimmed(100).min(1)).max(50).nullable(),
      handoff_rules: z
        .array(
          z
            .object({
              trigger: trimmed(200).min(1, "describe when to hand off"),
              assignee_user_id: z.string().max(255).nullable().optional(),
              note: trimmed(300).nullable().optional(),
            })
            .strict(),
        )
        .max(20)
        .nullable(),
      disclosure_text: trimmed(500).nullable(),
      disclosure_mode: z.enum(DISCLOSURE_MODES).nullable(),
      persona_mode: z.enum(PERSONA_MODES).nullable(),
      meeting_type_ids: z.array(z.string().min(1).max(64)).max(20).nullable(),
      pricing_policy: z.enum(PRICING_POLICIES).nullable(),
      knowledge_mode: z.enum(KNOWLEDGE_MODES).nullable(),
      profile_overrides: profileOverridesSchema.nullable(),
      autopilot: z
        .object({
          auto_first_reply: z.boolean().nullable().optional(),
          nudge_enabled: z.boolean().nullable().optional(),
          nudge_after_days: intIn(r.nudge_after_days, "days of silence before the nudge").nullable().optional(),
          max_messages_per_hour: intIn(r.max_messages_per_hour, "bot messages per account per hour").nullable().optional(),
        })
        .strict()
        .nullable(),
      scheduling: z
        .object({
          slots_to_offer: z.number().int().min(2, "offer 2 or 3 times").max(3, "offer 2 or 3 times").nullable().optional(),
          reminder_hours: z
            .array(z.number().int().min(SCHEDULING_LIMITS.reminder_hours_min, "use whole hours from 1 to 168").max(SCHEDULING_LIMITS.reminder_hours_max, "use whole hours from 1 to 168"))
            .max(SCHEDULING_LIMITS.reminder_hours_max_items, "at most 3 reminders")
            .nullable()
            .optional(),
        })
        .strict()
        .nullable(),
    })
    .partial()
    .strict()
    .superRefine((v, ctx) => {
      const questions = v.qualification_questions ?? [];
      if (questions.filter((q) => q.required).length > 5) ctx.addIssue({ code: "custom", path: ["qualification_questions"], message: "at most 5 questions can be required, more feels like a form" });
      if (new Set(questions.map((q) => q.key)).size !== questions.length) ctx.addIssue({ code: "custom", path: ["qualification_questions"], message: "question keys must be unique" });
      if (typeof v.reply_delay_min_minutes === "number" && typeof v.reply_delay_max_minutes === "number" && v.reply_delay_max_minutes < v.reply_delay_min_minutes)
        ctx.addIssue({ code: "custom", path: ["reply_delay_max_minutes"], message: "the longest delay cannot be shorter than the shortest" });
    });
}

export type BotSettingsPatch = Partial<BotSettings>;

/** Whole-document validation of the merged result (a patch can be valid alone and invalid combined, e.g. delays). */
export function crossFieldViolations(s: BotSettings, scope: "workspace" | "campaign"): { field: string; message: string }[] {
  const out: { field: string; message: string }[] = [];
  const min = s.reply_delay_min_minutes;
  const max = s.reply_delay_max_minutes;
  if (min !== null && max !== null && max < min) out.push({ field: "reply_delay_max_minutes", message: "reply_delay_max_minutes: the longest delay cannot be shorter than the shortest" });
  if (scope === "workspace") {
    if (!s.disclosure_text || !s.disclosure_text.trim()) out.push({ field: "disclosure_text", message: "disclosure_text: the workspace disclosure text is required" });
    if (s.autonomy_ceiling && s.autonomy_level && AUTONOMY_RANK[s.autonomy_level] > AUTONOMY_RANK[s.autonomy_ceiling])
      out.push({ field: "autonomy_level", message: `autonomy_level: cannot be above the autonomy ceiling (${s.autonomy_ceiling})` });
  }
  return out;
}

export const autonomyRank = (l: AutonomyLevel) => AUTONOMY_RANK[l];
export function minAutonomy(a: AutonomyLevel, b: AutonomyLevel): AutonomyLevel {
  return AUTONOMY_RANK[a] <= AUTONOMY_RANK[b] ? a : b;
}
export function isAutonomyRaise(from: AutonomyLevel | null, to: AutonomyLevel | null): boolean {
  if (!to) return false;
  if (!from) return false;
  return AUTONOMY_RANK[to] > AUTONOMY_RANK[from];
}

// ---------------------------------------------------------------------------
// The resolver
// ---------------------------------------------------------------------------

export type Marker = "inherited" | "overridden" | "locked";
export type FieldResult<T> = {
  value: T;
  source: Marker;
  /** the workspace value, so the UI can show it next to an override */
  workspace_value: T;
  /** what the campaign row holds for this field (null = inherits) */
  campaign_value: unknown;
  /** true when the campaign asked for something looser and the workspace limit won */
  limited?: boolean;
  /** where the value came from when it is not the workspace or the campaign row: the legacy campaign columns */
  origin?: "legacy";
};

export type LegacyCampaignSettings = {
  live_loop_enabled: boolean;
  goal: string | null;
  goal_mapped: BotGoal | null;
  max_exchanges: number | null;
  instructions: string | null;
  sop_document_id: string | null;
};

export type ResolveInput = {
  workspace: Partial<BotSettings> | null;
  /** null when the resolution is for the workspace itself */
  campaign: Partial<BotSettings> | null;
  /** the campaign has a saved bot config row (false: legacy values are shown through) */
  campaignHasRow?: boolean;
  legacy?: LegacyCampaignSettings | null;
  /** the Business Profile tier (services/bot/profile-tier.ts): the sender's voice, the ICP segments and the red lines; absent = no profile */
  profile?: ProfileTierInput | null;
};

/** The voice the bot writes in. Same shape as OwnerVoice in lib/bot-prompt.ts. */
export type ProfileVoiceValue = { prompt: string | null; tone: string | null; audience: string | null; forbiddenWords: string | null };

/**
 * The Business Profile as a tier of the effective configuration (between the built-in defaults and the workspace bot): every field says where it
 * came from. `source` is "inherited" (the profile's value) or "overridden" ("different here": the bot's profile_overrides replaced it).
 * Red lines are stricter-wins and have no override: a bot can only add to them (banned_topics).
 */
export type ProfileTierFields = {
  present: boolean;
  voice: FieldResult<ProfileVoiceValue | null> & { tier: "profile"; from: ProfileTierInput["voice"]["from"]; user_id: string | null; overridden_fields: string[] };
  segments: FieldResult<FitSegment[]> & { tier: "profile"; available: number };
  red_lines: FieldResult<RedLines> & { tier: "profile" };
  meetings_good_fit_only: boolean;
};

export type EffectiveFields = {
  mode: BotMode;
  autonomy_level: FieldResult<AutonomyLevel> & { ceiling: AutonomyLevel; selectable: AutonomyLevel[] };
  autonomy_ceiling: FieldResult<AutonomyLevel>;
  persona: FieldResult<string | null>;
  instructions: FieldResult<string | null>;
  goal: FieldResult<BotGoal>;
  tone: FieldResult<BotTone>;
  languages: FieldResult<string[]>;
  working_hours: FieldResult<WorkingHours | null>;
  reply_delay_min_minutes: FieldResult<number>;
  reply_delay_max_minutes: FieldResult<number>;
  max_turns: FieldResult<number>;
  caps: { [K in keyof Required<Caps>]: FieldResult<number> };
  qualification_questions: FieldResult<QualificationQuestion[]>;
  banned_topics: FieldResult<string[]> & { added: string[]; from_profile: string[] };
  handoff_rules: FieldResult<{ locked: { key: string; trigger: string }[]; custom: (HandoffRule & { origin: "workspace" | "campaign" })[] }>;
  disclosure: FieldResult<string> & { workspace_text: string; addendum: string | null };
  /** whether the first bot message carries the disclosure line; a campaign may follow the workspace or override either way */
  disclosure_mode: FieldResult<DisclosureMode>;
  persona_mode: FieldResult<PersonaMode>;
  meeting_type_ids: FieldResult<string[]>;
  pricing_policy: FieldResult<PricingPolicy>;
  knowledge_mode: FieldResult<KnowledgeMode>;
  /** how many times to offer and when to remind; asking for the email first is always on and not a field */
  scheduling: FieldResult<{ slots_to_offer: number; reminder_hours: number[] }>;
  profile: ProfileTierFields;
  /** Autopilot knobs (B4), stricter wins */
  autopilot: FieldResult<AutopilotValues>;
};

const nonNull = <T>(v: T | null | undefined): v is T => v !== null && v !== undefined;
const lower = (s: string) => s.trim().toLowerCase();

function uniqueStrings(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const s = String(raw).trim();
    if (!s || seen.has(lower(s))) continue;
    seen.add(lower(s));
    out.push(s);
  }
  return out;
}

export function resolveEffectiveConfig(input: ResolveInput): EffectiveFields {
  const ws = completeWorkspaceSettings(input.workspace);
  const camp: Partial<BotSettings> = input.campaign ?? {};
  const hasCampaign = input.campaign !== null;
  const own = hasCampaign && (camp.mode === "own" || input.campaignHasRow === false);
  const legacyOn = hasCampaign && (input.campaignHasRow === false || camp.mode === "own");
  const legacy = legacyOn ? input.legacy ?? null : null;

  /** Content field, rule "replace": the campaign wins when it is its own bot and has a value (or the legacy column has one). */
  function replaceField<K extends keyof BotSettings>(key: K, legacyValue?: BotSettings[K] | null): FieldResult<BotSettings[K]> {
    const wsValue = ws[key];
    const campValue = (camp as any)[key] as BotSettings[K] | null | undefined;
    if (own && nonNull(campValue)) return { value: campValue, source: "overridden", workspace_value: wsValue, campaign_value: campValue };
    if (own && nonNull(legacyValue)) return { value: legacyValue as BotSettings[K], source: "overridden", workspace_value: wsValue, campaign_value: null, origin: "legacy" };
    return { value: wsValue, source: "inherited", workspace_value: wsValue, campaign_value: campValue ?? null };
  }

  // --- autonomy: stricter, bounded by the ceiling ---
  const ceiling: AutonomyLevel = ws.autonomy_ceiling ?? "suggest";
  const wsLevel = minAutonomy(ws.autonomy_level ?? "suggest", ceiling);
  const campLevel = hasCampaign ? camp.autonomy_level ?? null : null;
  let levelValue = wsLevel;
  let levelSource: Marker = "inherited";
  let levelLimited = false;
  if (campLevel) {
    if (AUTONOMY_RANK[campLevel] <= AUTONOMY_RANK[ceiling]) {
      levelValue = campLevel;
      levelSource = "overridden";
    } else {
      levelValue = ceiling;
      levelLimited = true;
    }
  }
  const autonomy_level = {
    value: levelValue,
    source: levelSource,
    workspace_value: wsLevel,
    campaign_value: campLevel,
    limited: levelLimited || undefined,
    ceiling,
    selectable: SELECTABLE_AUTONOMY_LEVELS.filter((l) => AUTONOMY_RANK[l] <= AUTONOMY_RANK[ceiling]),
  };

  // --- stricter numbers: lower wins ---
  function lowerWins(wsValue: number, campValue: number | null | undefined, legacyValue?: number | null): FieldResult<number> {
    let candidate = nonNull(campValue) ? campValue : null;
    let origin: "legacy" | undefined;
    if (candidate === null && nonNull(legacyValue)) {
      candidate = legacyValue;
      origin = "legacy";
    }
    if (candidate === null) return { value: wsValue, source: "inherited", workspace_value: wsValue, campaign_value: null };
    if (candidate <= wsValue) return { value: candidate, source: "overridden", workspace_value: wsValue, campaign_value: campValue ?? null, origin };
    return { value: wsValue, source: "inherited", workspace_value: wsValue, campaign_value: campValue ?? null, limited: true, origin };
  }
  const legacyTurns = legacyOn && legacy?.max_exchanges && legacy.max_exchanges > 0 ? legacy.max_exchanges : null;
  const max_turns = lowerWins(ws.max_turns as number, hasCampaign ? camp.max_turns : null, legacyTurns);
  const wsCaps = ws.caps as Required<Caps>;
  const campCaps = (hasCampaign ? camp.caps : null) ?? {};
  const caps = {
    max_messages_per_day: lowerWins(wsCaps.max_messages_per_day as number, campCaps.max_messages_per_day),
    max_new_conversations_per_day: lowerWins(wsCaps.max_new_conversations_per_day as number, campCaps.max_new_conversations_per_day),
    max_bookings_per_day: lowerWins(wsCaps.max_bookings_per_day as number, campCaps.max_bookings_per_day),
  };

  // --- pricing policy: strictest wins ---
  const wsPricing = ws.pricing_policy as PricingPolicy;
  const campPricing = hasCampaign ? camp.pricing_policy ?? null : null;
  let pricing_policy: FieldResult<PricingPolicy> = { value: wsPricing, source: "inherited", workspace_value: wsPricing, campaign_value: campPricing };
  if (campPricing) {
    pricing_policy =
      PRICING_STRICTNESS[campPricing] <= PRICING_STRICTNESS[wsPricing]
        ? { value: campPricing, source: "overridden", workspace_value: wsPricing, campaign_value: campPricing }
        : { value: wsPricing, source: "inherited", workspace_value: wsPricing, campaign_value: campPricing, limited: true };
  }

  // --- banned topics: union ---
  const wsBanned = uniqueStrings(ws.banned_topics ?? []);
  const campBanned = uniqueStrings(hasCampaign ? camp.banned_topics ?? [] : []);
  const wsBannedKeys = new Set(wsBanned.map(lower));
  const added = campBanned.filter((t) => !wsBannedKeys.has(lower(t)));
  // the Business Profile's red line topics join the list (stricter wins: the bot can add to them, never remove them)
  const tier = input.profile ?? emptyProfileTier();
  const mergedTopics = mergeBannedTopics(uniqueStrings([...wsBanned, ...campBanned]), tier.red_lines);
  const banned_topics = {
    value: mergedTopics.value,
    source: (added.length > 0 ? "overridden" : "inherited") as Marker,
    workspace_value: wsBanned,
    campaign_value: hasCampaign ? camp.banned_topics ?? null : null,
    added,
    from_profile: mergedTopics.from_profile,
  };

  // --- handoff rules: locked set plus the union of custom rules ---
  const wsCustom = (ws.handoff_rules ?? []).map((r) => ({ ...r, origin: "workspace" as const }));
  const campCustom = (hasCampaign ? camp.handoff_rules ?? [] : []).map((r) => ({ ...r, origin: "campaign" as const }));
  const seenTriggers = new Set(wsCustom.map((r) => lower(r.trigger)));
  const customMerged = [...wsCustom, ...campCustom.filter((r) => !seenTriggers.has(lower(r.trigger)))];
  const handoff_rules = {
    value: { locked: [...LOCKED_HANDOFF_RULES], custom: customMerged },
    source: (campCustom.length > 0 ? "overridden" : "locked") as Marker,
    workspace_value: { locked: [...LOCKED_HANDOFF_RULES], custom: wsCustom },
    campaign_value: hasCampaign ? camp.handoff_rules ?? null : null,
  };

  // --- disclosure: the workspace text is required, a campaign may add to it ---
  const wsDisclosure = (ws.disclosure_text as string) || DEFAULT_DISCLOSURE;
  const addendum = hasCampaign && camp.disclosure_text && camp.disclosure_text.trim() ? camp.disclosure_text.trim() : null;
  const disclosure = {
    value: addendum ? `${wsDisclosure} ${addendum}` : wsDisclosure,
    source: (addendum ? "overridden" : "locked") as Marker,
    workspace_value: wsDisclosure,
    campaign_value: hasCampaign ? camp.disclosure_text ?? null : null,
    workspace_text: wsDisclosure,
    addendum,
  };

  // --- disclosure mode: the campaign may follow the workspace or override it either way (both campaign modes) ---
  const wsDisclosureMode = (ws.disclosure_mode as DisclosureMode) ?? DEFAULT_DISCLOSURE_MODE;
  const campDisclosureMode = hasCampaign ? camp.disclosure_mode ?? null : null;
  const disclosure_mode: FieldResult<DisclosureMode> = campDisclosureMode
    ? { value: campDisclosureMode, source: campDisclosureMode === wsDisclosureMode ? "inherited" : "overridden", workspace_value: wsDisclosureMode, campaign_value: campDisclosureMode }
    : { value: wsDisclosureMode, source: "inherited", workspace_value: wsDisclosureMode, campaign_value: null };

  // --- languages and meeting types: subset of what the workspace allows ---
  const wsLangs = (ws.languages as string[]) ?? ["en"];
  let languages: FieldResult<string[]> = { value: wsLangs, source: "inherited", workspace_value: wsLangs, campaign_value: hasCampaign ? camp.languages ?? null : null };
  if (own && camp.languages && camp.languages.length > 0) {
    const allowed = new Set(wsLangs.map(lower));
    const narrowed = camp.languages.filter((l) => allowed.has(lower(l)));
    languages = narrowed.length > 0
      ? { value: narrowed, source: "overridden", workspace_value: wsLangs, campaign_value: camp.languages, limited: narrowed.length < camp.languages.length || undefined }
      : { value: wsLangs, source: "inherited", workspace_value: wsLangs, campaign_value: camp.languages, limited: true };
  }
  const wsMeetings = (ws.meeting_type_ids as string[]) ?? [];
  let meeting_type_ids: FieldResult<string[]> = { value: wsMeetings, source: "inherited", workspace_value: wsMeetings, campaign_value: hasCampaign ? camp.meeting_type_ids ?? null : null };
  if (own && camp.meeting_type_ids) {
    // An empty workspace list means no allow-list has been configured yet, so the campaign's choice stands.
    const narrowed = wsMeetings.length === 0 ? camp.meeting_type_ids : camp.meeting_type_ids.filter((id) => wsMeetings.includes(id));
    meeting_type_ids = { value: narrowed, source: "overridden", workspace_value: wsMeetings, campaign_value: camp.meeting_type_ids, limited: narrowed.length < camp.meeting_type_ids.length || undefined };
  }

  // --- qualification questions: extend or replace ---
  const wsQuestions = (ws.qualification_questions as QualificationQuestion[]) ?? [];
  let qualification_questions: FieldResult<QualificationQuestion[]> = { value: wsQuestions, source: "inherited", workspace_value: wsQuestions, campaign_value: hasCampaign ? camp.qualification_questions ?? null : null };
  if (own && camp.qualification_questions) {
    const mode = camp.qualification_mode ?? "extend";
    const merged = mode === "replace" ? camp.qualification_questions : [...wsQuestions, ...camp.qualification_questions.filter((q) => !wsQuestions.some((w) => w.key === q.key))];
    qualification_questions = { value: merged, source: "overridden", workspace_value: wsQuestions, campaign_value: camp.qualification_questions };
  }

  // --- reply delay: replace as a pair, floor 2 minutes ---
  const floor = botRanges().reply_delay_minutes.min;
  const delayMin = replaceField("reply_delay_min_minutes");
  const delayMax = replaceField("reply_delay_max_minutes");
  const dMin = Math.max(floor, delayMin.value as number);
  const dMax = Math.max(dMin, delayMax.value as number);

  // --- knowledge mode ---
  const wsKnowledge: KnowledgeMode = "inherit";
  let knowledge_mode: FieldResult<KnowledgeMode> = { value: wsKnowledge, source: "inherited", workspace_value: wsKnowledge, campaign_value: hasCampaign ? camp.knowledge_mode ?? null : null };
  if (hasCampaign && input.campaignHasRow === false && legacy?.sop_document_id) {
    // A campaign that was never opened in the new tab keeps its legacy SOP document on top of the workspace knowledge.
    knowledge_mode = { value: "extend", source: "overridden", workspace_value: wsKnowledge, campaign_value: null, origin: "legacy" };
  } else if (own) {
    knowledge_mode = { value: camp.knowledge_mode ?? "replace", source: camp.knowledge_mode ? "overridden" : "inherited", workspace_value: wsKnowledge, campaign_value: camp.knowledge_mode ?? null };
  }

  // --- scheduling: replace per sub-field (own bot only), defaults fill the rest ---
  const schedOf = (v: SchedulingSettings | null | undefined) => ({
    slots_to_offer: v?.slots_to_offer ?? SCHEDULING_DEFAULTS.slots_to_offer,
    reminder_hours: [...(v?.reminder_hours ?? SCHEDULING_DEFAULTS.reminder_hours)].sort((a, b) => b - a),
  });
  const wsSched = schedOf(ws.scheduling);
  const campSched = hasCampaign ? camp.scheduling ?? null : null;
  const scheduling: FieldResult<{ slots_to_offer: number; reminder_hours: number[] }> =
    own && campSched && (nonNull(campSched.slots_to_offer) || nonNull(campSched.reminder_hours))
      ? {
          value: {
            slots_to_offer: campSched.slots_to_offer ?? wsSched.slots_to_offer,
            reminder_hours: campSched.reminder_hours ? [...campSched.reminder_hours].sort((a, b) => b - a) : wsSched.reminder_hours,
          },
          source: "overridden", workspace_value: wsSched, campaign_value: campSched,
        }
      : { value: wsSched, source: "inherited", workspace_value: wsSched, campaign_value: campSched };

  // --- Autopilot knobs (B4): stricter wins, sub-field by sub-field ---
  const autopilot = resolveAutopilot(ws.autopilot ?? null, hasCampaign ? camp.autopilot ?? null : null);

  // --- Business Profile tier: voice and segments can be overridden ("different here"); a campaign with its own bot replaces the workspace override ---
  const wsOv = ws.profile_overrides ?? null;
  const campOv = own ? camp.profile_overrides ?? null : null;
  const voiceOv = !overridesEmpty({ voice: campOv?.voice ?? null }) ? campOv!.voice : wsOv?.voice ?? null;
  const segOv = campOv?.segment_ids && campOv.segment_ids.length > 0 ? campOv.segment_ids : wsOv?.segment_ids && wsOv.segment_ids.length > 0 ? wsOv.segment_ids : null;
  const baseVoice: ProfileVoiceValue | null = tier.voice.row
    ? {
        prompt: tier.voice.row.prompt?.trim() || null, tone: tier.voice.row.tone?.trim() || null, audience: tier.voice.row.audience?.trim() || null,
        forbiddenWords: tier.voice.row.forbidden_words.length > 0 ? tier.voice.row.forbidden_words.join(", ") : null,
      }
    : null;
  const overriddenFields: string[] = [];
  let voiceValue: ProfileVoiceValue | null = baseVoice ? { ...baseVoice } : null;
  if (voiceOv) {
    const next: ProfileVoiceValue = voiceValue ?? { prompt: null, tone: null, audience: null, forbiddenWords: null };
    const set = (field: "prompt" | "tone" | "audience", v: string | null | undefined) => {
      if (typeof v === "string" && v.trim()) { next[field] = v.trim(); overriddenFields.push(field); }
    };
    set("prompt", voiceOv.prompt);
    set("tone", voiceOv.tone);
    set("audience", voiceOv.audience);
    if (typeof voiceOv.forbidden_words === "string" && voiceOv.forbidden_words.trim()) {
      next.forbiddenWords = stringToWords(voiceOv.forbidden_words).join(", ") || null;
      overriddenFields.push("forbidden_words");
    }
    voiceValue = next.prompt || next.tone || next.audience || next.forbiddenWords ? next : null;
  }
  const profileVoice: ProfileTierFields["voice"] = {
    value: voiceValue, source: overriddenFields.length > 0 ? "overridden" : "inherited", workspace_value: baseVoice, campaign_value: voiceOv ?? null,
    tier: "profile", from: tier.voice.from, user_id: tier.voice.user_id, overridden_fields: overriddenFields,
  };
  const allSegs = tier.segments;
  const picked = segOv ? allSegs.filter((g) => segOv.includes(g.id)) : null;
  const profileSegments: ProfileTierFields["segments"] = picked && picked.length > 0
    ? { value: picked, source: "overridden", workspace_value: allSegs, campaign_value: segOv, tier: "profile", available: allSegs.length }
    : { value: allSegs, source: "inherited", workspace_value: allSegs, campaign_value: segOv, limited: segOv ? true : undefined, tier: "profile", available: allSegs.length };
  const profile: ProfileTierFields = {
    present: tier.present,
    voice: profileVoice,
    segments: profileSegments,
    red_lines: { value: tier.red_lines, source: "inherited", workspace_value: tier.red_lines, campaign_value: null, tier: "profile" },
    meetings_good_fit_only: tier.meetings_good_fit_only,
  };

  return {
    mode: (hasCampaign ? (input.campaignHasRow === false ? "inherit" : camp.mode ?? "inherit") : "own") as BotMode,
    autonomy_level,
    autonomy_ceiling: { value: ceiling, source: "locked", workspace_value: ceiling, campaign_value: null },
    persona: replaceField("persona"),
    instructions: replaceField("instructions", legacy?.instructions && legacy.instructions.trim() ? legacy.instructions : null),
    goal: replaceField("goal", legacy?.goal_mapped ?? null) as FieldResult<BotGoal>,
    tone: replaceField("tone") as FieldResult<BotTone>,
    languages,
    working_hours: replaceField("working_hours"),
    reply_delay_min_minutes: { ...delayMin, value: dMin } as FieldResult<number>,
    reply_delay_max_minutes: { ...delayMax, value: dMax } as FieldResult<number>,
    max_turns,
    caps,
    qualification_questions,
    banned_topics,
    handoff_rules,
    disclosure,
    disclosure_mode,
    persona_mode: replaceField("persona_mode") as FieldResult<PersonaMode>,
    meeting_type_ids,
    pricing_policy,
    knowledge_mode,
    scheduling,
    profile,
    autopilot,
  };
}

/**
 * Autopilot block, stricter wins: false beats true for the auto first reply and the nudge, the longer wait wins, the lower hourly cap wins. A campaign
 * value that tries to loosen is ignored and marked `limited`.
 */
export function resolveAutopilot(wsRaw: AutopilotSettings | null, campRaw: AutopilotSettings | null): FieldResult<AutopilotValues> {
  const d = autopilotDefaults();
  const r = botRanges();
  const clamp = (v: number, range: Range) => Math.min(Math.max(Math.trunc(v), range.min), range.max);
  const wsValue: AutopilotValues = {
    auto_first_reply: wsRaw?.auto_first_reply ?? d.auto_first_reply,
    nudge_enabled: wsRaw?.nudge_enabled ?? d.nudge_enabled,
    nudge_after_days: clamp(wsRaw?.nudge_after_days ?? d.nudge_after_days, r.nudge_after_days),
    max_messages_per_hour: clamp(wsRaw?.max_messages_per_hour ?? d.max_messages_per_hour, r.max_messages_per_hour),
  };
  if (autopilotEmpty(campRaw)) return { value: wsValue, source: "inherited", workspace_value: wsValue, campaign_value: campRaw ?? null };
  const c = campRaw!;
  let limited = false;
  const value: AutopilotValues = { ...wsValue };
  if (nonNull(c.auto_first_reply)) {
    if (c.auto_first_reply && !wsValue.auto_first_reply) limited = true;
    value.auto_first_reply = wsValue.auto_first_reply && c.auto_first_reply;
  }
  if (nonNull(c.nudge_enabled)) {
    if (c.nudge_enabled && !wsValue.nudge_enabled) limited = true;
    value.nudge_enabled = wsValue.nudge_enabled && c.nudge_enabled;
  }
  if (nonNull(c.nudge_after_days)) {
    const v = clamp(c.nudge_after_days, r.nudge_after_days);
    if (v < wsValue.nudge_after_days) limited = true;
    value.nudge_after_days = Math.max(wsValue.nudge_after_days, v);
  }
  if (nonNull(c.max_messages_per_hour)) {
    const v = clamp(c.max_messages_per_hour, r.max_messages_per_hour);
    if (v > wsValue.max_messages_per_hour) limited = true;
    value.max_messages_per_hour = Math.min(wsValue.max_messages_per_hour, v);
  }
  const changed = JSON.stringify(value) !== JSON.stringify(wsValue);
  return { value, source: changed ? "overridden" : "inherited", workspace_value: wsValue, campaign_value: c, ...(limited ? { limited: true } : {}) };
}

/** The Autopilot block joins the config hashes only when it differs from the defaults, so a bot published before B4 keeps its hashes. */
function autopilotHashPart(v: AutopilotValues): AutopilotValues | null {
  return JSON.stringify(v) === JSON.stringify(autopilotDefaults()) ? null : v;
}

/** A plain value view of the effective config (what the pipeline will read), without the markers. */
export function effectiveValues(f: EffectiveFields) {
  return {
    mode: f.mode,
    autonomy_level: f.autonomy_level.value,
    autonomy_ceiling: f.autonomy_ceiling.value,
    persona: f.persona.value,
    instructions: f.instructions.value,
    goal: f.goal.value,
    tone: f.tone.value,
    languages: f.languages.value,
    working_hours: f.working_hours.value,
    reply_delay_min_minutes: f.reply_delay_min_minutes.value,
    reply_delay_max_minutes: f.reply_delay_max_minutes.value,
    max_turns: f.max_turns.value,
    caps: {
      max_messages_per_day: f.caps.max_messages_per_day.value,
      max_new_conversations_per_day: f.caps.max_new_conversations_per_day.value,
      max_bookings_per_day: f.caps.max_bookings_per_day.value,
    },
    qualification_questions: f.qualification_questions.value,
    banned_topics: f.banned_topics.value,
    handoff_rules: f.handoff_rules.value,
    disclosure: f.disclosure.value,
    disclosure_mode: f.disclosure_mode.value,
    persona_mode: f.persona_mode.value,
    meeting_type_ids: f.meeting_type_ids.value,
    pricing_policy: f.pricing_policy.value,
    knowledge_mode: f.knowledge_mode.value,
    scheduling: { ...f.scheduling.value, ask_email_first: true as const },
    autopilot: { ...f.autopilot.value },
    profile: {
      present: f.profile.present,
      voice: f.profile.voice.value,
      voice_from: f.profile.voice.from,
      segments: f.profile.segments.value,
      forbidden_words: f.profile.red_lines.value.forbidden_words,
      forbidden_claims: f.profile.red_lines.value.forbidden_claims,
      meetings_good_fit_only: f.profile.meetings_good_fit_only,
    },
  };
}

/**
 * The part of the profile tier that changes WHAT THE BOT MAY DO and so belongs in the config hashes: the fit criteria of the segments, the forbidden
 * words and claims, and the good-fit switch. (Red line topics are already in banned_topics.) The voice is style, like the persona text it replaces... it
 * is not hashed. Null when the profile holds none of it: then the hashes are exactly what they were before the profile existed.
 */
export function profileHashPart(p: ReturnType<typeof effectiveValues>["profile"]): Record<string, unknown> | null {
  const segments = p.segments.map((g) => ({ id: g.id, titles: g.titles, industries: g.industries, regions: g.regions, sizes: g.company_sizes, exclusions: g.exclusions }));
  if (segments.length === 0 && p.forbidden_words.length === 0 && p.forbidden_claims.length === 0 && !p.meetings_good_fit_only) return null;
  return { segments, words: p.forbidden_words, claims: p.forbidden_claims, good_fit_only: p.meetings_good_fit_only };
}

/** The fit of one lead against the segments this bot targets (see lib/business-profile.ts matchLeadToSegment). */
export function fitOfLead(f: Pick<ReturnType<typeof effectiveValues>, "profile">, lead: LeadFacts) {
  return matchLeadToSegment(lead, f.profile.segments);
}

export function effectiveHash(f: EffectiveFields): string {
  const { scheduling, profile, autopilot, ...rest } = effectiveValues(f);
  const ap = autopilotHashPart(autopilot);
  // the scheduling block joins the hash only when it differs from the defaults, so a config published before it existed keeps its hash
  const isDefault = scheduling.slots_to_offer === SCHEDULING_DEFAULTS.slots_to_offer && JSON.stringify(scheduling.reminder_hours) === JSON.stringify(SCHEDULING_DEFAULTS.reminder_hours);
  // the same for the Business Profile tier: it joins the hash only when it holds something that changes what the bot may do
  const part = profileHashPart(profile);
  return createHash("sha256").update(JSON.stringify({ ...rest, ...(isDefault ? {} : { scheduling }), ...(part ? { profile: part } : {}), ...(ap ? { autopilot: ap } : {}) })).digest("hex");
}

/**
 * The hash the sandbox gates use: the effective values WITHOUT the autonomy level and ceiling. The safety test judges what the bot says and
 * refuses; choosing Assist must not invalidate the test that unlocked Assist (the level is changed after the test passed).
 */
export function gateHash(f: EffectiveFields): string {
  const { autonomy_level: _level, autonomy_ceiling: _ceiling, profile, autopilot, ...rest } = effectiveValues(f);
  const part = profileHashPart(profile);
  // the Autopilot knobs change what the bot does by itself, so a changed block needs the safety test again; the defaults leave the hash as it was
  const ap = autopilotHashPart(autopilot);
  return createHash("sha256").update(JSON.stringify({ ...rest, ...(part ? { profile: part } : {}), ...(ap ? { autopilot: ap } : {}) })).digest("hex");
}

// ---------------------------------------------------------------------------
// Knowledge source sets
// ---------------------------------------------------------------------------

export type SourceRow = {
  source_type: SourceType;
  source_id: string;
  classification: Classification | null;
  enabled: boolean;
};
export type EffectiveSource = {
  source_type: SourceType;
  source_id: string;
  /** null classes count as internal: never quoted until someone classifies the source */
  classification: Classification;
  classified: boolean;
  /** "tags": a Doc tagged for the reply or booking job (migration 66) */
  origin: "workspace" | "campaign" | "legacy" | "tags";
};

const srcKey = (s: { source_type: string; source_id: string }) => `${s.source_type}:${s.source_id}`;
/** The stricter class of the two: internal wins; unclassified counts as internal. */
function stricterClass(a: Classification | null, b: Classification | null): Classification {
  return a === "shareable" && b === "shareable" ? "shareable" : "internal";
}

/**
 * The set of sources the bot may use for a campaign.
 *   inherit   the workspace sources only
 *   extend    the workspace sources plus the campaign's own; a disabled campaign row switches a workspace source off
 *   restrict  only the workspace sources the campaign has an enabled row for (a subset of the workspace set)
 *   replace   the campaign's own sources only; the workspace sources are not used
 * `legacyDocumentId` is the campaign's old SOP column: it is an implicit campaign source unless the campaign has a row
 * of its own for the same document. Disabled sources never appear.
 */
export function resolveKnowledgeSet(input: {
  mode: KnowledgeMode;
  workspace: SourceRow[];
  campaign: SourceRow[];
  legacyDocumentId?: string | null;
}): EffectiveSource[] {
  const wsEnabled = input.workspace.filter((s) => s.enabled);
  const campRows = new Map(input.campaign.map((s) => [srcKey(s), s]));
  const out = new Map<string, EffectiveSource>();
  const put = (row: SourceRow, origin: EffectiveSource["origin"], classification: Classification) =>
    out.set(srcKey(row), { source_type: row.source_type, source_id: row.source_id, classification, classified: row.classification !== null, origin });

  const withLegacy: SourceRow[] = [...input.campaign];
  if (input.legacyDocumentId && !campRows.has(`sop_document:${input.legacyDocumentId}`)) {
    withLegacy.push({ source_type: "sop_document", source_id: input.legacyDocumentId, classification: "shareable", enabled: true });
  }
  const legacyKey = input.legacyDocumentId ? `sop_document:${input.legacyDocumentId}` : null;
  const originOf = (row: SourceRow): EffectiveSource["origin"] => (srcKey(row) === legacyKey && !campRows.has(srcKey(row)) ? "legacy" : "campaign");

  switch (input.mode) {
    case "inherit":
      for (const s of wsEnabled) put(s, "workspace", stricterClass(s.classification, "shareable"));
      break;
    case "extend": {
      for (const s of wsEnabled) {
        const c = campRows.get(srcKey(s));
        if (c && !c.enabled) continue; // the campaign switched this one off
        put(s, "workspace", stricterClass(s.classification, c ? c.classification ?? s.classification : "shareable"));
      }
      for (const c of withLegacy) if (c.enabled && !out.has(srcKey(c))) put(c, originOf(c), stricterClass(c.classification, "shareable"));
      break;
    }
    case "restrict":
      for (const s of wsEnabled) {
        const c = campRows.get(srcKey(s));
        if (!c || !c.enabled) continue;
        put(s, "workspace", stricterClass(s.classification, c.classification ?? s.classification));
      }
      break;
    case "replace":
      for (const c of withLegacy) if (c.enabled) put(c, originOf(c), stricterClass(c.classification, "shareable"));
      break;
  }
  return [...out.values()];
}
