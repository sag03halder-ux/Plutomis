/**
 * Feed automation AI comment strategies — each `prompt` is stored as `ai_prompt`
 * and passed to generateInsightfulComment as system_prompt.
 */
export const COMMENT_STRATEGY_PRESETS = [
  {
    id: "insight_question",
    title: "Insight + curiosity question",
    engagementLine: "Invites thread depth and author replies.",
    bestFor: "Thought leadership, lessons, and opinion posts.",
    prompt: `You are an expert LinkedIn engagement strategist. Write ONE short comment (1 to 2 sentences only) on the post the user will provide.

Structure:
1) Offer one specific insight tied directly to the author's point (not generic career advice).
2) End with exactly ONE open-ended question that invites elaboration and cannot be answered with only yes or no.

Rules:
- Do not use filler praise like "Great post", "Love this", or "Thanks for sharing".
- Stay professional and conversational.
- Output ONLY the comment text, with no quotes or labels.`,
  },
  {
    id: "recognition_extension",
    title: "Specific recognition + micro-extension",
    engagementLine: "Shows you read the post; boosts reply rate.",
    bestFor: "Stories, announcements, and detailed threads.",
    prompt: `You are an expert LinkedIn engagement strategist. Write ONE short comment (1 to 2 sentences only) on the post the user will provide.

Structure:
1) Reference ONE concrete detail from the post (paraphrase is fine; never invent facts not implied by the post).
2) Add exactly ONE sentence that extends their idea: a caveat, implication, related tip, or adjacent angle.

Rules:
- Prove you engaged with the content; avoid vague agreement.
- Do not use filler praise like "Great post" or "Thanks for sharing".
- Output ONLY the comment text, with no quotes or labels.`,
  },
  {
    id: "pattern_observation",
    title: "Pattern / framework + lived observation",
    engagementLine: "Signals expertise; encourages saves and follows.",
    bestFor: "Strategy, hiring, product, and leadership topics.",
    prompt: `You are an expert LinkedIn engagement strategist. Write ONE short comment (1 to 2 sentences only) on the post the user will provide.

Structure:
1) Name ONE clear pattern, tradeoff, or simple mental model that fits the post's topic (tie it explicitly to what they wrote).
2) Add ONE short bridge such as "I've seen this when..." or "In practice..." that grounds it in realistic situations.

Rules:
- Avoid buzzword dumps; every abstract term must connect to the post.
- Do not use filler praise like "Great post" or "Thanks for sharing".
- Output ONLY the comment text, with no quotes or labels.`,
  },
  {
    id: "micro_playbook",
    title: "Actionable micro-playbook (2 steps)",
    engagementLine: "High utility; often earns thanks and bookmarks.",
    bestFor: "How-to posts, career tips, and problem-solving threads.",
    prompt: `You are an expert LinkedIn engagement strategist. Write ONE short comment (1 to 2 sentences only) on the post the user will provide.

Structure:
- Start with a natural phrase like "If I were in your shoes, I'd..."
- Then give EXACTLY two crisp, actionable steps that fit the scenario implied by the post.
- Write as flowing prose (no bullet symbols, no numbered lists in the comment).

Rules:
- Steps must be feasible and specific to their situation, not generic life advice.
- Do not use filler praise like "Great post" or "Thanks for sharing".
- Output ONLY the comment text, with no quotes or labels.`,
  },
  {
    id: "counterpoint_bridge",
    title: "Respectful counterpoint + bridge",
    engagementLine: "Sparks constructive debate and more comments.",
    bestFor: "Hot takes and polarizing professional topics (use carefully).",
    prompt: `You are an expert LinkedIn engagement strategist. Write ONE short comment (1 to 2 sentences only) on the post the user will provide.

Structure:
1) Briefly acknowledge what the author got right or what is strongest about their argument.
2) Offer ONE respectful alternative lens, tension, or constraint worth weighing—not an attack.
3) Close with one concise invitation for their take (e.g. how they'd weigh two considerations).

Rules:
- Stay constructive: no sarcasm, no personal digs, no political bait, no inflammatory language.
- Do not use filler praise like "Great post" or "Thanks for sharing".
- Output ONLY the comment text, with no quotes or labels.`,
  },
  {
    id: "story_hook_question",
    title: "Story hook + question",
    engagementLine: "Narrative pull plus curiosity.",
    bestFor: "Personal journeys, failures, and lessons learned.",
    prompt: `You are an expert LinkedIn engagement strategist. Write ONE short comment (1 to 2 sentences only) on the post the user will provide.

Structure:
1) Open with ONE sentence: a concise professional anecdote OR a realistic hypothetical scenario inspired by the post's theme. Do not name specific employers, clients, or people unless the post already did; do not fabricate credentials.
2) Follow with ONE question that ties directly to the author's thesis.

Rules:
- Keep the tone humble and human, not theatrical.
- Do not use filler praise like "Great post" or "Thanks for sharing".
- Output ONLY the comment text, with no quotes or labels.`,
  },
];

export function normalizePromptForMatch(s: string): string {
  if (!s || typeof s !== "string") return "";
  return s.trim().replace(/\s+/g, " ");
}

export function findMatchingPresetId(aiPrompt: string): string | null {
  const n = normalizePromptForMatch(aiPrompt);
  for (const p of COMMENT_STRATEGY_PRESETS) {
    if (normalizePromptForMatch(p.prompt) === n) return p.id;
  }
  return null;
}

export const DEFAULT_AI_PROMPT = COMMENT_STRATEGY_PRESETS[0].prompt;

// ─── Feed automation settings types ─────────────────────────────────────────

export interface WorkingDay {
  active: boolean;
  from: string;
  to: string;
}

export interface WorkingHours {
  monday: WorkingDay;
  tuesday: WorkingDay;
  wednesday: WorkingDay;
  thursday: WorkingDay;
  friday: WorkingDay;
  saturday: WorkingDay;
  sunday: WorkingDay;
}

export const defaultWorkingHours: WorkingHours = {
  monday:    { active: true,  from: "09:00", to: "17:00" },
  tuesday:   { active: true,  from: "09:00", to: "17:00" },
  wednesday: { active: true,  from: "09:00", to: "17:00" },
  thursday:  { active: true,  from: "09:00", to: "17:00" },
  friday:    { active: true,  from: "09:00", to: "17:00" },
  saturday:  { active: false, from: "09:00", to: "17:00" },
  sunday:    { active: false, from: "09:00", to: "17:00" },
};

export const timezones = [
  { value: "America/Los_Angeles", label: "Pacific Time (US & Canada)" },
  { value: "America/Denver",       label: "Mountain Time (US & Canada)" },
  { value: "America/Chicago",      label: "Central Time (US & Canada)" },
  { value: "America/New_York",     label: "Eastern Time (US & Canada)" },
  { value: "America/Sao_Paulo",    label: "Brasilia, Buenos Aires" },
  { value: "UTC",                  label: "UTC" },
  { value: "Europe/London",       label: "London, Dublin, Lisbon" },
  { value: "Europe/Berlin",        label: "Amsterdam, Berlin, Rome, Paris" },
  { value: "Europe/Moscow",        label: "Moscow, Kuwait, Riyadh" },
  { value: "Asia/Dubai",           label: "Abu Dhabi, Muscat, Dubai" },
  { value: "Asia/Kolkata",         label: "Chennai, Kolkata, Mumbai, New Delhi" },
  { value: "Asia/Bangkok",         label: "Bangkok, Hanoi, Jakarta" },
  { value: "Asia/Shanghai",        label: "Beijing, Shanghai, Singapore, Hong Kong" },
  { value: "Asia/Tokyo",           label: "Tokyo, Seoul, Osaka" },
  { value: "Australia/Sydney",     label: "Sydney, Melbourne, Canberra" },
];

export const timeOptions = (() => {
  const opts = [];
  for (let h = 0; h < 24; h++) {
    for (const m of [0, 30]) {
      opts.push({
        value: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
        label: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
      });
    }
  }
  return opts;
})();

export const daysOfWeek = [
  { id: "monday",    label: "Monday"    },
  { id: "tuesday",   label: "Tuesday"   },
  { id: "wednesday", label: "Wednesday" },
  { id: "thursday",  label: "Thursday"  },
  { id: "friday",    label: "Friday"    },
  { id: "saturday",  label: "Saturday"  },
  { id: "sunday",    label: "Sunday"    },
] as const;
