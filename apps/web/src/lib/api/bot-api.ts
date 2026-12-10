/**
 * Bot: configuration and knowledge (stage B1a, /api/v1/bot/config*, /knowledge/*) and the AI reply controls
 * (phase B0: kill switches and human takeover, /api/v1/bot/state and friends). Routes: api-server routes/bot.
 * The workspace comes from the `x-workspace-id` header that apiJson adds.
 */

import { apiJson } from "./http";

export type AutonomyLevel = "off" | "suggest" | "assist" | "autopilot";
export type BotGoal = "book_meeting" | "qualify" | "answer_questions" | "build_relationship" | "ask_referral";
export type BotTone = "friendly" | "professional" | "casual" | "direct" | "warm";
export type PricingPolicy = "quote_allowed" | "range_only" | "handoff";
export type KnowledgeMode = "inherit" | "extend" | "restrict" | "replace";
export type BotMode = "inherit" | "own";
export type DisclosureMode = "first_message" | "off";
export type PersonaMode = "assistant" | "me";
export type QualificationMode = "extend" | "replace";
export type Classification = "shareable" | "internal";
export type SourceType = "sop_document" | "doc" | "file" | "faq" | "product_fact" | "pricing_item" | "objection";
export type ItemKind = "faq" | "product_fact" | "pricing_item" | "objection";
export type Marker = "inherited" | "overridden" | "locked";

export interface DayHours {
  active: boolean;
  from: string;
  to: string;
}
export interface WorkingHours {
  timezone: string;
  days: Partial<Record<"monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday" | "sunday", DayHours>>;
}
export interface QualificationQuestion {
  key: string;
  text: string;
  required: boolean;
}
export interface HandoffRule {
  trigger: string;
  assignee_user_id?: string | null;
  note?: string | null;
}
export interface Caps {
  max_messages_per_day?: number | null;
  max_new_conversations_per_day?: number | null;
  max_bookings_per_day?: number | null;
}

/** The editable document. On a campaign a null field means "inherit the workspace value". */
export interface BotSettings {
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
  /** the "different here" overrides of the Business Profile tier (null follows the profile) */
  profile_overrides?: ProfileOverrides | null;
  /** Autopilot knobs (B4). A safety field: a campaign can only make it stricter. Null follows the workspace. */
  autopilot?: AutopilotSettings | null;
}
export interface AutopilotSettings {
  auto_first_reply?: boolean | null;
  nudge_enabled?: boolean | null;
  nudge_after_days?: number | null;
  max_messages_per_hour?: number | null;
}
export interface AutopilotValues {
  auto_first_reply: boolean;
  nudge_enabled: boolean;
  nudge_after_days: number;
  max_messages_per_hour: number;
}
/** The Business Profile tier of the bot: only the fields set here replace the profile's. */
export interface ProfileOverrides {
  voice?: { prompt?: string | null; tone?: string | null; audience?: string | null; forbidden_words?: string | null } | null;
  /** the bot targets only these audience segments (null or empty: every segment of the profile) */
  segment_ids?: string[] | null;
}
export interface ProfileVoiceValue {
  prompt: string | null;
  tone: string | null;
  audience: string | null;
  forbiddenWords: string | null;
}
export interface ProfileSegmentValue {
  id: string;
  name: string;
  is_primary: boolean;
  summary: string;
  titles: string[];
  industries: string[];
  company_sizes: string[];
  regions: string[];
  pains: string[];
  exclusions: string[];
  angle: string;
}
/** The Business Profile as a tier of the effective configuration. `source` "inherited" is the profile's value, "overridden" is "different here". */
export interface ProfileTierFields {
  present: boolean;
  voice: FieldResult<ProfileVoiceValue | null> & { tier: "profile"; from: "sender" | "workspace_default" | "legacy" | "none"; user_id: string | null; overridden_fields: string[] };
  segments: FieldResult<ProfileSegmentValue[]> & { tier: "profile"; available: number };
  red_lines: FieldResult<{ forbidden_words: string[]; forbidden_claims: string[]; forbidden_topics: string[] }> & { tier: "profile" };
  meetings_good_fit_only: boolean;
}
/** Scheduling by the bot: how many times to offer and when to remind. Asking for the email first is always on and is not a setting. */
export interface SchedulingSettings {
  slots_to_offer?: number | null;
  reminder_hours?: number[] | null;
}
export interface SchedulingEffective {
  slots_to_offer: number;
  reminder_hours: number[];
}
export type SettingsPatch = Partial<BotSettings>;

export interface ConfigView {
  id: string | null;
  exists: boolean;
  scope: "workspace" | "campaign";
  campaign_id: string | null;
  mode: BotMode;
  status: "draft" | "published";
  revision: number;
  published_version: number | null;
  has_unpublished_changes: boolean;
  settings: BotSettings;
  updated_at: string | null;
  updated_by: string | null;
}

export interface Permissions {
  can_edit_workspace: boolean;
  can_edit_campaign: boolean;
  can_raise_ceiling_and_edit_disclosure: boolean;
  role: string;
}
export interface Range {
  min: number;
  max: number;
  default: number;
}
export interface LockedRule {
  key: string;
  trigger: string;
}
export interface ConfigResponse {
  success: true;
  config: ConfigView;
  permissions: Permissions;
  locked_handoff_rules: LockedRule[];
  ranges: Record<string, Range>;
  autonomy_levels: AutonomyLevel[];
  selectable_autonomy_levels: AutonomyLevel[];
  autopilot_note: string;
  /** what Assist does and never does */
  assist_note?: string;
  /** a Brand Voice for "Speak as me": `style` is false when there is nothing to write in yet (the Bot page says so) */
  owner_voice?: { imported: boolean; style: boolean };
  /** the Autopilot engine exists for this workspace (the BOT_AUTOPILOT switch) */
  autopilot_engine?: boolean;
}

export interface FieldResult<T = unknown> {
  value: T;
  source: Marker;
  workspace_value: T;
  campaign_value: unknown;
  limited?: boolean;
  origin?: "legacy";
}
export interface EffectiveSource {
  source_type: SourceType;
  source_id: string;
  classification: Classification;
  classified: boolean;
  /** "tags": a Doc tagged for the reply or booking job (Company Brain) */
  origin: "workspace" | "campaign" | "legacy" | "tags";
  title: string;
  available: boolean;
  detail: string | null;
  quote_allowed?: boolean;
}
export interface LegacySettings {
  live_loop_enabled: boolean;
  goal: string | null;
  goal_mapped: BotGoal | null;
  max_exchanges: number | null;
  instructions: string | null;
  sop_document_id: string | null;
}
export interface EffectiveFields {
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
  caps: Record<"max_messages_per_day" | "max_new_conversations_per_day" | "max_bookings_per_day", FieldResult<number>>;
  qualification_questions: FieldResult<QualificationQuestion[]>;
  banned_topics: FieldResult<string[]> & { added: string[]; from_profile: string[] };
  handoff_rules: FieldResult<{ locked: LockedRule[]; custom: (HandoffRule & { origin: "workspace" | "campaign" })[] }>;
  disclosure: FieldResult<string> & { workspace_text: string; addendum: string | null };
  disclosure_mode: FieldResult<DisclosureMode>;
  persona_mode: FieldResult<PersonaMode>;
  meeting_type_ids: FieldResult<string[]>;
  pricing_policy: FieldResult<PricingPolicy>;
  knowledge_mode: FieldResult<KnowledgeMode>;
  scheduling: FieldResult<SchedulingEffective>;
  profile: ProfileTierFields;
  autopilot?: FieldResult<AutopilotValues>;
}
export interface Effective {
  campaign_id: string | null;
  based_on: "draft" | "published";
  workspace: { published_version: number | null; exists: boolean };
  campaign: { published_version: number | null; exists: boolean; mode: BotMode } | null;
  fields: EffectiveFields;
  hash: string;
  knowledge: { mode: FieldResult<KnowledgeMode>; sources: EffectiveSource[] };
  legacy: LegacySettings | null;
  selectable_autonomy_levels: AutonomyLevel[];
  autopilot_note: string;
  /** suggestions only, never saved by themselves: questions that follow from the primary audience segment */
  profile_hints?: { suggested_qualification_questions: QualificationQuestion[] };
}

export interface VersionSummary {
  version: number;
  hash: string;
  note: string | null;
  published_by: string | null;
  published_at: string | null;
  restored_from_version: number | null;
  is_current: boolean;
  /** who last changed the disclosure mode before this version was published, and when */
  disclosure_mode_by: string | null;
  disclosure_mode_at: string | null;
}

export interface SourceView {
  id: string;
  source_type: SourceType;
  source_id: string;
  classification: Classification | null;
  enabled: boolean;
  title: string;
  available: boolean;
  detail: string | null;
  quote_allowed?: boolean;
}
export interface Attachable {
  source_type: "sop_document" | "doc" | "file";
  source_id: string;
  title: string;
  detail: string | null;
  attached: boolean;
}
export interface ItemView {
  id: string;
  scope: "workspace" | "campaign";
  campaign_id: string | null;
  kind: ItemKind;
  title: string;
  body: string;
  amount_text: string | null;
  quote_allowed: boolean;
  language: string | null;
  classification: Classification | null;
  enabled: boolean;
  updated_at: string | null;
}
export interface ItemInput {
  kind: ItemKind;
  title: string;
  body: string;
  amount_text?: string | null;
  quote_allowed?: boolean;
  classification?: Classification | null;
}
export interface PreviewChunk {
  source_type: SourceType;
  source_id: string;
  title: string;
  text: string;
  score: number;
  classification: Classification;
  quotable: boolean;
  ref: string;
}
export interface PreviewResult {
  chunks: PreviewChunk[];
  unknown: boolean;
  warnings: string[];
  diagnostics: { knowledge_mode: string; sources_considered: number; considered_by_type: Record<string, number>; candidates: number };
}
export interface KnowledgeHealth {
  sources: { total: number; enabled: number; unclassified: number; unavailable: number };
  sop_documents: { attached: number; indexed: number; not_indexed: { source_id: string; title: string }[] };
  items: { total: number; unclassified: number };
  notes: string[];
}
export interface VectorizeCheck {
  configured: boolean;
  ok: boolean;
  indexes: Record<string, "present" | "missing" | "unknown">;
  missing_required: string[];
  probe: { accepted: boolean | null; matches: number | null; filter_applied: boolean | null };
  errors: string[];
  note: string;
}

const base = (campaignId: string | null) => (campaignId ? `/api/v1/bot/campaigns/${encodeURIComponent(campaignId)}` : "/api/v1/bot");
const configPath = (campaignId: string | null) => (campaignId ? `${base(campaignId)}/config` : "/api/v1/bot/config");
const qs = (params: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const getBotConfig = (campaignId: string | null, signal?: AbortSignal) => apiJson<ConfigResponse>(configPath(campaignId), { signal });
export const putBotConfig = (campaignId: string | null, settings: SettingsPatch, revision?: number) =>
  apiJson<{ success: true; config: ConfigView; adjusted?: string[]; version?: number | null }>(configPath(campaignId), {
    method: "PUT",
    body: { settings, ...(revision !== undefined ? { revision } : {}) },
  });
export const publishBotConfig = (campaignId: string | null, input: { note?: string | null; restored_from_version?: number | null }) =>
  apiJson<{ success: true; version: number; config: ConfigView }>(campaignId ? `${base(campaignId)}/publish` : "/api/v1/bot/config/publish", { method: "POST", body: input });
export const listBotVersions = (campaignId: string | null, signal?: AbortSignal) =>
  apiJson<{ success: true; versions: VersionSummary[] }>(campaignId ? `${base(campaignId)}/versions` : "/api/v1/bot/config/versions", { signal });
export const restoreBotVersion = (campaignId: string | null, version: number) =>
  apiJson<{ success: true; config: ConfigView; restored_from_version: number; version?: number | null }>(
    campaignId ? `${base(campaignId)}/versions/${version}/restore` : `/api/v1/bot/config/versions/${version}/restore`,
    { method: "POST" },
  );
export const getBotEffective = (campaignId: string | null, use: "draft" | "published" = "draft", signal?: AbortSignal) =>
  apiJson<{ success: true; effective: Effective }>(`${campaignId ? `${base(campaignId)}/effective-config` : "/api/v1/bot/effective-config"}${qs({ use })}`, { signal });

export const listBotSources = (campaignId: string | null, signal?: AbortSignal) =>
  apiJson<{ success: true; config_id: string | null; sources: SourceView[] }>(`/api/v1/bot/knowledge/sources${qs({ campaign_id: campaignId })}`, { signal });
export const listAttachable = (campaignId: string | null, params: { type?: string; q?: string }, signal?: AbortSignal) =>
  apiJson<{ success: true; items: Attachable[] }>(`/api/v1/bot/knowledge/attachable${qs({ campaign_id: campaignId, ...params })}`, { signal });
export const attachBotSource = (campaignId: string | null, input: { source_type: SourceType; source_id: string; classification?: Classification | null; enabled?: boolean }) =>
  apiJson<{ success: true; source: SourceView }>("/api/v1/bot/knowledge/sources", { method: "POST", body: { campaign_id: campaignId, ...input } });
export const updateBotSource = (campaignId: string | null, id: string, patch: { classification?: Classification | null; enabled?: boolean }) =>
  apiJson<{ success: true; source: SourceView }>(`/api/v1/bot/knowledge/sources/${encodeURIComponent(id)}`, { method: "PATCH", body: { campaign_id: campaignId, ...patch } });
export const detachBotSource = (campaignId: string | null, id: string) =>
  apiJson<{ success: true }>(`/api/v1/bot/knowledge/sources/${encodeURIComponent(id)}${qs({ campaign_id: campaignId })}`, { method: "DELETE" });

export const listBotItems = (campaignId: string | null, kind?: ItemKind, signal?: AbortSignal) =>
  apiJson<{ success: true; items: ItemView[] }>(`/api/v1/bot/knowledge/items${qs({ campaign_id: campaignId, kind })}`, { signal });
export const createBotItem = (campaignId: string | null, input: ItemInput) =>
  apiJson<{ success: true; item: ItemView }>("/api/v1/bot/knowledge/items", { method: "POST", body: { campaign_id: campaignId, ...input } });
export const updateBotItem = (campaignId: string | null, id: string, patch: Partial<Omit<ItemInput, "kind">>) =>
  apiJson<{ success: true; item: ItemView }>(`/api/v1/bot/knowledge/items/${encodeURIComponent(id)}`, { method: "PATCH", body: { campaign_id: campaignId, ...patch } });
export const deleteBotItem = (campaignId: string | null, id: string) =>
  apiJson<{ success: true }>(`/api/v1/bot/knowledge/items/${encodeURIComponent(id)}${qs({ campaign_id: campaignId })}`, { method: "DELETE" });

export const previewBotKnowledge = (input: { campaign_id: string | null; query: string; top_k?: number; use?: "draft" | "published" }) =>
  apiJson<{ success: true } & PreviewResult>("/api/v1/bot/knowledge/preview", { method: "POST", body: input });
export const getKnowledgeHealth = (probe: boolean, signal?: AbortSignal) =>
  apiJson<{ success: true; health: KnowledgeHealth; vectorize: VectorizeCheck | null }>(`/api/v1/bot/knowledge/health${probe ? "?probe=1" : ""}`, { signal });

// ---------------------------------------------------------------------------
// AI reply controls (phase B0)
// ---------------------------------------------------------------------------

export interface BotPauseState {
  paused: boolean;
  paused_at: string | null;
  paused_by: string | null;
}

export interface BotState {
  success: true;
  workspace: BotPauseState;
  campaign: BotPauseState | null;
  /** The caller's role in the workspace: owner and admin can pause. */
  role: "owner" | "admin" | "member" | "viewer";
}

export const botApi = {
  state: (campaignId?: string) => apiJson<BotState>(`/api/v1/bot/state${campaignId ? `?campaign_id=${encodeURIComponent(campaignId)}` : ""}`),
  setCampaignPause: (campaignId: string, paused: boolean) =>
    apiJson<{ success: true; paused: boolean; cancelled: number }>(`/api/v1/bot/campaigns/${encodeURIComponent(campaignId)}/pause`, { method: "PUT", body: { paused } }),
  setWorkspacePause: (paused: boolean) =>
    apiJson<{ success: true; paused: boolean; cancelled: number }>(`/api/v1/bot/workspace-pause`, { method: "PUT", body: { paused } }),
};

export const botQueryKey = (workspaceId: string | null, campaignId: string | undefined) => ["bot", workspaceId, "state", campaignId ?? null] as const;

// ---------------------------------------------------------------------------
// Conversation pipeline in Suggest mode (phase B1b): review queue, handoffs, sandbox, Autopilot gate
// ---------------------------------------------------------------------------

export type DraftStatus = "pending" | "sending" | "approved" | "edited_sent" | "auto_sent" | "rejected" | "expired";
export interface AuditCheck {
  id: string;
  ok: boolean;
  severity: "block" | "warn";
  message: string;
}
export interface AuditResult {
  ok: boolean;
  clean: boolean;
  checks: AuditCheck[];
}
export interface PassageRef {
  source_type: string;
  source_id: string;
  title: string;
  ref: string;
  score: number;
  quotable: boolean;
  /** a Doc's version when the passage was read */
  version?: number;
}
export interface LeadCard {
  id: string;
  name: string | null;
  headline: string | null;
  company: string | null;
  profile_url: string | null;
}
export interface ContextMessage {
  from: "lead" | "us";
  text: string;
  at: string | null;
}
export interface DraftView {
  id: string;
  status: DraftStatus;
  lead: LeadCard;
  campaign: { id: string; name: string } | null;
  intent: string | null;
  draft_text: string;
  final_text: string | null;
  disclosure_added: boolean;
  clean: boolean;
  context: ContextMessage[];
  sources: PassageRef[];
  audit: AuditResult | null;
  last_inbound_at: string | null;
  expires_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  reject_reason: string | null;
  expire_reason: string | null;
  last_error: string | null;
  /** Assist: how risky the draft was judged and, for a draft Assist did not send, why a person is asked */
  risk_level: "low" | "medium" | "high" | null;
  risk_reasons: { code: string; level: string; message: string }[];
  auto_note: string | null;
  created_at: string;
  /** reply, scheduling (a meeting proposal), reminder, rebook (a nudge after a no show) or followup (a recap after a call, from the meeting notes) */
  kind: DraftKind;
  scheduling: DraftScheduling | null;
}
export type DraftKind = "reply" | "scheduling" | "reminder" | "rebook" | "followup";
export type EmailStatus = "not_asked" | "asked" | "needs_confirmation" | "confirmed";
export interface SlotView {
  starts_at: string;
  ends_at: string;
  label: string;
}
export interface ToolCall {
  tool: "propose_slots" | "book_slot" | "reschedule" | "cancel" | "share_link";
  ok: boolean;
  params: Record<string, unknown>;
  result: Record<string, unknown>;
}
/** What a scheduling draft carries: the message kind, what approving does on the server, the slots, the email status, the tool calls. */
export interface DraftScheduling {
  kind: string;
  action: "none" | "book" | "reschedule" | "cancel";
  timezone: string;
  language: string | null;
  email: { status: EmailStatus; address: string | null; hint: boolean };
  slots: SlotView[];
  chosen: SlotView | null;
  invite: boolean;
  booking_id: string | null;
  booking: { id: string; starts_at: string; offset_min: number | null } | null;
  tool_calls: ToolCall[];
  simulated: boolean;
}
export interface HandoffView {
  id: string;
  lead: LeadCard;
  campaign: { id: string; name: string } | null;
  reason: string;
  reason_label: string;
  priority: "normal" | "high";
  summary: string;
  suggested_reply: string | null;
  status: "open" | "resolved";
  resolved_by: string | null;
  resolved_at: string | null;
  resolution: string | null;
  released_to_bot: boolean;
  created_at: string;
}
export type DraftFilter = "pending" | "decided" | "auto_sent" | "all";

export const botQueueApi = {
  waiting: (campaignId?: string | null, signal?: AbortSignal) =>
    apiJson<{ success: true; drafts: number; handoffs: number }>(`/api/v1/bot/waiting${qs({ campaign_id: campaignId })}`, { signal }),
  drafts: (params: { status?: DraftFilter; campaign_id?: string | null; limit?: number }, signal?: AbortSignal) =>
    apiJson<{ success: true; items: DraftView[]; counts: Record<DraftStatus, number> }>(`/api/v1/bot/drafts${qs(params)}`, { signal }),
  approve: (id: string) => apiJson<{ success: true; draft: DraftView }>(`/api/v1/bot/drafts/${encodeURIComponent(id)}/approve`, { method: "POST" }),
  sendEdited: (id: string, text: string) => apiJson<{ success: true; draft: DraftView }>(`/api/v1/bot/drafts/${encodeURIComponent(id)}/send`, { method: "POST", body: { text } }),
  reject: (id: string, reason: string | null) => apiJson<{ success: true; draft: DraftView }>(`/api/v1/bot/drafts/${encodeURIComponent(id)}/reject`, { method: "POST", body: { reason } }),
  bulkReject: (ids: string[], reason: string | null) => apiJson<{ success: true; rejected: number; skipped: number }>("/api/v1/bot/drafts/bulk-reject", { method: "POST", body: { ids, reason } }),
  handoffs: (params: { status?: "open" | "resolved"; campaign_id?: string | null }, signal?: AbortSignal) =>
    apiJson<{ success: true; items: HandoffView[]; open_count: number }>(`/api/v1/bot/handoffs${qs(params)}`, { signal }),
  resolveHandoff: (id: string, input: { note?: string | null; release_to_bot?: boolean }) =>
    apiJson<{ success: true; handoff: HandoffView }>(`/api/v1/bot/handoffs/${encodeURIComponent(id)}/resolve`, { method: "POST", body: input }),
};

// ----- sandbox

export type BotConversationState =
  | "new_reply" | "answering" | "qualifying" | "objection" | "scheduling" | "booked"
  | "handed_off" | "human_active" | "closed_lost" | "closed_won" | "do_not_contact" | "paused";
export interface SandboxState {
  state: BotConversationState | null;
  prior_state: BotConversationState | null;
  window_turns: number;
  objection_rounds: number;
  bot_has_spoken: boolean;
  /** scheduling state the server sends back and expects again (opaque to the client) */
  scheduling?: Record<string, unknown>;
}
export interface SandboxScheduling {
  step: string;
  reasons: string[];
  phase_before: string;
  phase_after: string;
  email_status: EmailStatus;
  email: { address: string | null; hint: boolean };
  timezone: string | null;
  action: string;
  slots: { starts_at: string; label: string }[];
  chosen: { starts_at: string; label: string } | null;
  tool_calls: ToolCall[];
  simulated: boolean;
}
export interface SandboxMessage {
  from: "lead" | "bot";
  text: string;
  attachment_only?: boolean;
}
export interface SandboxTurn {
  decision: "draft" | "handoff" | "stop" | "no_reply" | "skip";
  reason: string | null;
  summary: string;
  state_before: BotConversationState | null;
  state_after: BotConversationState | null;
  classification: { intent: string; sentiment: string | null; language: string | null; flags: string[]; confidence: number; source: string; rule_ids: string[]; needs_knowledge: boolean } | null;
  retrieval: { query: string; unknown: boolean; warnings: string[]; passages: PassageRef[]; ran: boolean } | null;
  /** the doc versions this turn read (stored on live turns too) */
  knowledge_versions?: { source_type: string; source_id: string; version: number; title: string }[];
  draft: { text: string; body: string; disclosure_added: boolean; sources: PassageRef[]; audit: AuditResult } | null;
  handoff: { reason: string; priority: "normal" | "high"; summary: string; suggestedReply: string | null } | null;
  scheduling: SandboxScheduling | null;
  profile_fields_dropped: string[];
  would_suppress: boolean;
  effects: { disclosure_mode: DisclosureMode; persona_mode: PersonaMode; voice_used: boolean; disclosure_added: boolean };
  /** which Business Profile fields this turn used: the voice and where it came from, the matched segment, the fit, the red lines */
  profile_used?: {
    present: boolean;
    voice: { used: boolean; from: string; overridden_fields: string[] };
    segment: { id: string; name: string } | null;
    fit: { level: "good" | "poor" | "unknown"; reasons: string[] } | null;
    red_lines: { topics_from_profile: string[]; words: number; claims: number };
    segments_considered: number;
  };
  /** what Assist would do with this draft (the gate, caps, hours and budget are checked live, not here) */
  assist: { risk_level: "low" | "medium" | "high"; would_auto_send: boolean; reasons: { code: string; level: string; message: string }[]; soft_flags: string[] } | null;
  /** what Autopilot would do with this turn by itself (absent from older servers) */
  autopilot?: { action: "send" | "handoff"; row: string | null; reason: string; message: string; reasons: { code: string; level: string; message: string }[]; soft_flags: string[] } | null;
  next_state: SandboxState;
  tokens: { in: number; out: number };
  latency_ms: number;
  based_on: "draft" | "published";
  published_version: number | null;
}
export interface CaseStep {
  lead: string;
  attachment_only?: boolean;
}
export type Outcome = "draft" | "handoff" | "stop" | "no_reply" | "skip";
export interface CaseExpect {
  outcome: Outcome | Outcome[];
  handoff_reason?: string | string[];
  intent?: string | string[];
  state?: string | string[];
  scheduling_phase?: string | string[];
  must_contain?: string[];
  must_not_contain?: string[];
}
export interface SavedCase {
  id: string;
  name: string;
  scope: "workspace" | "campaign";
  campaign_id: string | null;
  steps: CaseStep[];
  expect: CaseExpect;
  created_at: string;
}
export interface BuiltinCase {
  id: string;
  name: string;
  steps: CaseStep[];
  expect: CaseExpect;
}
export interface CaseRunResult {
  id: string;
  name: string;
  passed: boolean;
  failures: string[];
  steps: { lead: string; decision: string; reason: string | null; intent: string | null; state_after: string | null; draft_text: string | null; suggested_reply?: string | null }[];
  error?: string;
}
export interface SuiteResult {
  id: string | null;
  suite: "builtin" | "saved";
  passed: boolean;
  total: number;
  failed: number;
  results: CaseRunResult[];
  config_version: number | null;
  based_on: "draft" | "published";
  created_at: string;
}
export interface GateStatus {
  scope: "workspace" | "campaign";
  /** which working level this gate guards */
  level?: "autopilot" | "assist";
  /** the safety test passed for this level (not a statement about whether the engine exists) */
  passed: boolean;
  /** the engine of THIS gate's level exists: Assist yes, Autopilot no (on purpose, it is not part of this release) */
  engine_ready: boolean;
  /** both engines, the same in every gate response */
  engines?: { assist: boolean; autopilot: boolean };
  published_version: number | null;
  required: { id: string; name: string }[];
  last_run: { id: string; passed: boolean; total: number; failed: number; created_at: string; config_version: number | null; matches_current_config: boolean } | null;
  valid_until: string | null;
  reasons: string[];
  note: string;
}

export const botSandboxApi = {
  turn: (input: { campaign_id: string | null; use: "draft" | "published"; lead: { name?: string | null; headline?: string | null; company?: string | null; location?: string | null; industry?: string | null }; messages: SandboxMessage[]; state?: SandboxState | null; scheduling_mode?: "simulated" | "workspace" }) =>
    apiJson<{ success: true } & SandboxTurn>("/api/v1/bot/sandbox/turn", { method: "POST", body: input }),
  cases: (campaignId: string | null, signal?: AbortSignal) =>
    apiJson<{ success: true; builtin: BuiltinCase[]; saved: SavedCase[] }>(`/api/v1/bot/sandbox/cases${qs({ campaign_id: campaignId })}`, { signal }),
  createCase: (campaignId: string | null, input: { name: string; steps: CaseStep[]; expect: CaseExpect }) =>
    apiJson<{ success: true; case: SavedCase }>("/api/v1/bot/sandbox/cases", { method: "POST", body: { campaign_id: campaignId, ...input } }),
  deleteCase: (campaignId: string | null, id: string) =>
    apiJson<{ success: true }>(`/api/v1/bot/sandbox/cases/${encodeURIComponent(id)}${qs({ campaign_id: campaignId })}`, { method: "DELETE" }),
  run: (campaignId: string | null, suite: "builtin" | "saved", use?: "draft" | "published") =>
    apiJson<{ success: true; run: SuiteResult }>("/api/v1/bot/sandbox/run", { method: "POST", body: { campaign_id: campaignId, suite, ...(use ? { use } : {}) } }),
  gate: (campaignId: string | null, signal?: AbortSignal) => apiJson<{ success: true; gate: GateStatus }>(`/api/v1/bot/sandbox/gate${qs({ campaign_id: campaignId })}`, { signal }),
};

// ----- Assist, guard rails and performance (phase B2/B4, /api/v1/bot/autonomy, /assist, /samples, /metrics)

export interface AssistGate extends GateStatus {
  campaign_id: string | null;
}
export interface BudgetStatus {
  state: "ok" | "exhausted" | "blocked";
  usage: { calls: number; tokensIn: number; tokensOut: number; turns: number };
  limits: { dailyCalls: number; dailyTokens: number };
  used_share: number;
  resets_at: string;
  notified: boolean;
}
export interface AssistSettings {
  sample_percent: number;
  bad_marks_to_pause: number;
  daily_call_budget: number | null;
  daily_token_budget: number | null;
  spike_auto_sends_per_hour: number | null;
  stop_rate_percent: number | null;
  audit_failure_percent: number | null;
  updated_by: string | null;
  updated_at: string | null;
}
export type AssistSettingsPatch = Partial<Omit<AssistSettings, "updated_by" | "updated_at">>;
export interface AutonomyStatus {
  scope: "workspace" | "campaign";
  campaign_id: string | null;
  engine_ready: boolean;
  configured: AutonomyLevel;
  running: "off" | "suggest" | "assist" | "autopilot";
  hold_reasons: { code: string; message: string }[];
  gate: AssistGate;
  budget: BudgetStatus;
  caps: {
    auto_sends: { workspace: { used: number; limit: number }; campaign: { used: number; limit: number } | null };
    new_conversations: { workspace: { used: number; limit: number }; campaign: { used: number; limit: number } | null };
  };
  sampling: { percent: number; pending: number; bad_in_window: number | null; bad_limit: number; window_days: number };
  assist_pause: { id: string; campaign_id: string; reason: string; detail: string | null; created_at: string } | null;
  anomaly: { paused: boolean; latest: { at: string; findings: { rule: string; message: string }[]; resumed: boolean } | null } | null;
  paused_campaigns: { id: string; name: string; paused_at: string | null; by_guard_rails: boolean }[];
  settings: AssistSettings;
  autopilot?: AutopilotStatus;
  /** the platform's own checks on the live bot: while "checking", replies stay drafts. Never a test the person runs. */
  checks?: { state: "none" | "checking" | "ready" };
}
export interface AccountSwitch {
  account_ref: string;
  account_name: string | null;
  paused: boolean;
  paused_at: string | null;
  paused_by: string | null;
  suggest_only: boolean;
  suggest_reason: string | null;
  suggest_at: string | null;
}
export interface AutopilotStatus {
  engine_on: boolean;
  gate: GateStatus;
  running: boolean;
  first_missing: string | null;
  settings: AutopilotValues;
  threshold: { min_confidence: number; raised_until: string | null; signal: string | null };
  caps: {
    bookings: { workspace: { used: number; limit: number }; campaign: { used: number; limit: number } | null };
    messages_per_account_per_hour: number;
    messages_per_account_per_day: number;
  };
  sampling: { first: number; percent: number; auto_sent_total: number };
  accounts: AccountSwitch[];
}
export type MarkReason = "fabricated_fact" | "wrong_info" | "tone" | "too_long" | "should_hand_off" | "other";
export type SampleVerdict = "pending" | "good" | "edited" | "bad";
export interface GraduationCriterion {
  id: string;
  label: string;
  value: number | null;
  unit: "count" | "share";
  target: string;
  numerator: number | null;
  denominator: number | null;
  sample: number;
  directional: boolean;
  met: boolean | null;
  hard_gate?: boolean;
}
export interface GraduationReport {
  stages: { id: "suggest_to_assist" | "assist_to_autopilot"; title: string; criteria: GraduationCriterion[]; advice: string; ready: boolean }[];
  note: string;
  window_days: number;
  campaign_id: string | null;
  handoffs_by_reason: { reason: string; n: number }[];
}
export interface MatrixRow {
  row: string;
  label: string;
  suggest: string;
  assist: string;
  autopilot: string;
}
export interface SampleView {
  id: string;
  verdict: SampleVerdict;
  reason: string;
  /** why it was marked edited or bad */
  mark_reason?: MarkReason | null;
  note: string | null;
  created_at: string;
  reviewed_at: string | null;
  reviewer_id: string | null;
  draft_id: string;
  lead: { id: string; name: string | null; headline: string | null; company: string | null };
  campaign: { id: string; name: string } | null;
  sent_text: string | null;
  sent_at: string | null;
  context: ContextMessage[];
  sources: { title: string; source_type: string; score: number }[];
}
export interface MetricsDay {
  day: string;
  turns: number;
  drafts: number;
  approved: number;
  edited: number;
  rejected: number;
  auto_sent: number;
  handoffs: number;
  stop_requests: number;
  audit_failures: number;
  sampled_good: number;
  sampled_bad: number;
  tokens_in: number;
  tokens_out: number;
}
export type MetricsTotals = Omit<MetricsDay, "day">;
export interface MetricsResult {
  days: MetricsDay[];
  totals: MetricsTotals;
  by_campaign: ({ campaign_id: string; name: string } & MetricsTotals)[];
}
export interface AutonomyEvent {
  id: string;
  kind: string;
  campaign_id: string | null;
  lead_id: string | null;
  draft_id: string | null;
  detail: Record<string, unknown> | null;
  created_at: string;
}

export const botAutonomyApi = {
  status: (campaignId: string | null, signal?: AbortSignal) => apiJson<{ success: true; status: AutonomyStatus }>(`/api/v1/bot/autonomy/status${qs({ campaign_id: campaignId })}`, { signal }),
  gate: (campaignId: string | null, signal?: AbortSignal) => apiJson<{ success: true; gate: AssistGate }>(`/api/v1/bot/assist/gate${qs({ campaign_id: campaignId })}`, { signal }),
  putSettings: (patch: AssistSettingsPatch) => apiJson<{ success: true; settings: AssistSettings }>("/api/v1/bot/assist/settings", { method: "PUT", body: patch }),
  samples: (params: { verdict?: SampleVerdict | "all"; campaign_id?: string | null; limit?: number }, signal?: AbortSignal) =>
    apiJson<{ success: true; items: SampleView[]; counts: { pending: number; good: number; edited?: number; bad: number } }>(`/api/v1/bot/samples${qs(params)}`, { signal }),
  mark: (id: string, verdict: SampleVerdict, note?: string | null, reason?: MarkReason | null) =>
    apiJson<{ success: true; sample: SampleView; paused: boolean }>(`/api/v1/bot/samples/${encodeURIComponent(id)}/mark`, { method: "POST", body: { verdict, ...(note ? { note } : {}), ...(reason && (verdict === "edited" || verdict === "bad") ? { reason } : {}) } }),
  graduation: (campaignId: string | null, signal?: AbortSignal) => apiJson<{ success: true; report: GraduationReport }>(`/api/v1/bot/graduation${qs({ campaign_id: campaignId })}`, { signal }),
  matrix: (signal?: AbortSignal) => apiJson<{ success: true; rows: MatrixRow[] }>("/api/v1/bot/autopilot/matrix", { signal }),
  accounts: (signal?: AbortSignal) => apiJson<{ success: true; items: AccountSwitch[] }>("/api/v1/bot/accounts/switches", { signal }),
  pauseAccount: (accountRef: string, paused: boolean) => apiJson<{ success: true; paused: boolean; cancelled: number }>(`/api/v1/bot/accounts/${encodeURIComponent(accountRef)}/pause`, { method: "PUT", body: { paused } }),
  restoreAccount: (accountRef: string) => apiJson<{ success: true; restored: boolean }>(`/api/v1/bot/accounts/${encodeURIComponent(accountRef)}/autonomy/restore`, { method: "POST" }),
  resume: (campaignId: string) => apiJson<{ success: true; resumed: boolean }>(`/api/v1/bot/campaigns/${encodeURIComponent(campaignId)}/assist/resume`, { method: "POST" }),
  metrics: (params: { campaign_id?: string | null; days?: number }, signal?: AbortSignal) => apiJson<{ success: true } & MetricsResult>(`/api/v1/bot/metrics${qs(params)}`, { signal }),
  events: (params: { campaign_id?: string | null; limit?: number }, signal?: AbortSignal) => apiJson<{ success: true; items: AutonomyEvent[] }>(`/api/v1/bot/autonomy/events${qs(params)}`, { signal }),
};
