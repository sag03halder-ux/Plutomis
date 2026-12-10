/**
 * Playbooks: rules "when X happens, propose Y" (api-server routes/playbooks, migration 70). The workspace comes from the `x-workspace-id` header that
 * apiJson adds. A playbook only PROPOSES: tasks, drafts, CRM changes, quotes and next meetings wait for a click and never send or book on their own.
 */

import { apiJson } from "./http";

export type Trigger =
  | "lead_replied" | "lead_interested" | "meeting_booked" | "meeting_reminder_due" | "meeting_held_positive" | "meeting_held_negative" | "meeting_no_show"
  | "quote_created" | "deal_stage_changed" | "deal_stalled" | "deal_won" | "deal_lost" | "brain_check_high";
export type Autonomy = "off" | "suggest" | "act_with_undo";
export type PlaybookStatus = "draft" | "on" | "off";
export type ReviewState = "accepted" | "needs_review" | "dismissed";
export type StepKind = "create_task" | "followup_message_draft" | "crm_update" | "next_meeting_proposal" | "create_quote_doc" | "sop_suggestion" | "memory_proposal";

export type Step =
  | { kind: "create_task"; title: string; description?: string; due_in_days?: number; priority?: "none" | "low" | "medium" | "high" }
  | { kind: "followup_message_draft"; subject?: string; body: string; style?: "template" | "voice" }
  | { kind: "crm_update"; op: "note"; note: string }
  | { kind: "crm_update"; op: "field"; field_label: string; value: string }
  | { kind: "crm_update"; op: "stage"; stage_name: string }
  | { kind: "crm_update"; op: "next_step_date"; in_days: number }
  | { kind: "next_meeting_proposal"; purpose?: string; when_text?: string }
  | { kind: "create_quote_doc"; item_titles?: string[]; scope_note?: string }
  | { kind: "sop_suggestion"; proposed_markdown: string; rationale: string; doc_id?: string }
  | { kind: "memory_proposal"; title: string; body: string };

export interface Conditions {
  segment_ids?: string[];
  campaign_ids?: string[];
  deal_stage_ids?: string[];
  value_min?: number;
  value_max?: number;
  sources?: string[];
  has_meeting_notes?: boolean;
  hours_since_last_touch_min?: number;
  hours_since_last_touch_max?: number;
  owner_user_ids?: string[];
}

export interface RuleSource { doc_id: string; doc_title: string; doc_version: number; chunk_index: number; quote: string }
export interface Rule {
  id: string;
  position: number;
  title: string;
  trigger: Trigger;
  trigger_label: string;
  when: string;
  conditions: Conditions;
  conditions_text: string[];
  actions: Step[];
  actions_text: string[];
  autonomy: Autonomy;
  autonomy_text: string;
  cooldown_hours: number;
  max_per_lead_per_week: number;
  delay_minutes: number;
  delay_text: string;
  enabled: boolean;
  review_state: ReviewState;
  runs_alone: boolean;
  who_approves: string;
  source: RuleSource | null;
  sop_changed: boolean;
  sop_removed: boolean;
}
export interface Playbook {
  id: string;
  name: string;
  description: string | null;
  status: PlaybookStatus;
  source: "manual" | "sop" | "template";
  template_key: string | null;
  scope: { type: "workspace" | "segment" | "campaign"; id: string | null; name: string | null };
  ai_created: boolean;
  created_by: string;
  revision: number;
  last_triggered_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  rule_count: number;
  needs_review: number;
  sop_changed: boolean;
  waiting: number;
  rules?: Rule[];
}
export interface Settings { kill_switch: boolean; daily_cap: number; quiet_start: number | null; quiet_end: number | null; timezone: string }
export interface Permissions { role: string; can_edit: boolean; can_approve: boolean }
export interface Overview { settings: Settings; waiting: number; oldest_waiting_at: string | null; proposals_last_24h: number; playbooks_on: number; playbooks_total: number; permissions: Permissions }

export interface Flag { code: string; severity: "check" | "info"; message: string; items?: string[]; at?: number[] }
export interface PlaybookAction {
  id: string;
  run_id: string;
  playbook_id: string;
  playbook_name: string;
  rule_id: string;
  rule_title: string | null;
  trigger: Trigger | null;
  trigger_label: string | null;
  kind: StepKind;
  label: string;
  status: "proposed" | "approved" | "executed" | "skipped" | "failed" | "expired";
  autonomy: "suggest" | "act_with_undo";
  title: string;
  payload: Record<string, any>;
  evidence: { trigger?: string; trigger_label?: string; rule_title?: string; playbook_name?: string; event_at?: string | null; source?: RuleSource | null; verdict_by?: string | null };
  flags: Flag[];
  lead_id: string | null;
  person_id: string | null;
  deal_id: string | null;
  booking_id: string | null;
  subject: { lead_name: string | null; person_name: string | null; deal_title: string | null };
  edited: boolean;
  decided_by: string | null;
  decided_at: string | null;
  executed_at: string | null;
  executed_ref: { type: string; id: string } | null;
  ledger_action_id: string | null;
  undoable: boolean;
  undone: boolean;
  error: string | null;
  expires_at: string | null;
  created_at: string | null;
  already_done?: boolean;
}
export interface Run {
  id: string;
  rule_id: string;
  rule_title: string | null;
  trigger: Trigger;
  trigger_label: string;
  status: "pending" | "scheduled" | "active" | "done" | "skipped" | "failed";
  reason: string | null;
  reason_text: string | null;
  subject: string | null;
  event_at: string | null;
  due_at: string | null;
  created_at: string | null;
  actions: number;
  executed: number;
  waiting: number;
  dropped: { kind: string; reason: string }[];
}
export interface TemplateInfo { key: string; name: string; summary: string; when: string; enabled_count: number; rules: { title: string; trigger_label: string; timing: string; actions: string[] }[] }
export interface TestTarget { type: "lead" | "booking" | "deal"; id: string; label: string; hint: string }
export interface TestTargets { leads: TestTarget[]; bookings: TestTarget[]; deals: TestTarget[] }
export interface DryRule {
  rule_id: string;
  title: string;
  trigger: Trigger;
  trigger_label: string;
  status: "would_propose" | "conditions_not_met" | "held_back" | "out_of_scope" | "nothing_to_propose" | "not_applicable" | "switched_off";
  reason: string | null;
  failed_conditions: string[];
  timing: string;
  actions: { kind: StepKind; label: string; title: string; autonomy: "suggest" | "act_with_undo"; runs_alone: boolean; flags: { severity: string; message: string }[]; preview: string | null }[];
  dropped: { kind: string; reason: string }[];
}
export interface DryRun { playbook: { id: string; name: string; status: string }; target: { type: string; id: string }; kill_switch: boolean; note: string; rules: DryRule[] }
export interface CompileResult {
  playbook: Playbook | null;
  created: number;
  model: string;
  calls: number;
  tokens: number;
  omitted_passages: number;
  dropped: { reason: string; count: number }[];
  docs: { doc_id: string; title: string; version: number }[];
}
export interface MeetingPrompt { booking_id: string; attendee_name: string; starts_at: string | null }
export interface ApproveBody { edits?: Record<string, unknown>; confirm_flags?: boolean }
export interface RuleBody { title: string; trigger: Trigger; conditions?: Conditions; actions: Step[]; autonomy?: Autonomy; cooldown_hours?: number; max_per_lead_per_week?: number; delay_minutes?: number; enabled?: boolean }

const P = "/api/v1/playbooks";
const e = encodeURIComponent;
const qs = (p: Record<string, string | number | undefined | null>) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== null && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
};
const post = <T>(path: string, body: unknown = {}) => apiJson<T>(path, { method: "POST", body });

export const playbooksApi = {
  overview: (signal?: AbortSignal) => apiJson<Overview & { success: true }>(`${P}/overview`, { signal }),
  settings: (signal?: AbortSignal) => apiJson<{ settings: Settings; permissions: Permissions }>(`${P}/settings`, { signal }),
  updateSettings: (body: Partial<Settings>) => apiJson<{ settings: Settings }>(`${P}/settings`, { method: "PUT", body }),
  list: (signal?: AbortSignal) => apiJson<{ playbooks: Playbook[] }>(P, { signal }),
  get: (id: string, signal?: AbortSignal) => apiJson<{ playbook: Playbook; permissions: Permissions }>(`${P}/${e(id)}`, { signal }),
  create: (body: { name: string; description?: string | null; scope?: { type: string; id?: string }; rules?: RuleBody[] }) => post<{ playbook: Playbook }>(P, body),
  update: (id: string, body: { name?: string; description?: string | null; scope?: { type: string; id?: string }; revision?: number }) => apiJson<{ playbook: Playbook }>(`${P}/${e(id)}`, { method: "PATCH", body }),
  setStatus: (id: string, status: "on" | "off", revision?: number) => post<{ playbook: Playbook }>(`${P}/${e(id)}/status`, { status, revision }),
  remove: (id: string) => apiJson<{ deleted: boolean }>(`${P}/${e(id)}`, { method: "DELETE" }),
  addRule: (id: string, body: RuleBody) => post<{ playbook: Playbook }>(`${P}/${e(id)}/rules`, body),
  updateRule: (id: string, ruleId: string, body: RuleBody) => apiJson<{ playbook: Playbook }>(`${P}/${e(id)}/rules/${e(ruleId)}`, { method: "PUT", body }),
  deleteRule: (id: string, ruleId: string) => apiJson<{ playbook: Playbook }>(`${P}/${e(id)}/rules/${e(ruleId)}`, { method: "DELETE" }),
  reorder: (id: string, order: string[]) => post<{ playbook: Playbook }>(`${P}/${e(id)}/rules/order`, { order }),
  review: (id: string, ruleId: string, decision: "accept" | "dismiss", edits?: RuleBody) => post<{ playbook: Playbook }>(`${P}/${e(id)}/rules/${e(ruleId)}/review`, { decision, edits }),
  runs: (id: string, signal?: AbortSignal) => apiJson<{ runs: Run[] }>(`${P}/${e(id)}/runs`, { signal }),
  testTargets: (signal?: AbortSignal) => apiJson<TestTargets>(`${P}/test-targets`, { signal }),
  test: (id: string, target: { type: string; id: string }) => post<DryRun>(`${P}/${e(id)}/test`, { target }),
  templates: (signal?: AbortSignal) => apiJson<{ templates: TemplateInfo[] }>(`${P}/templates`, { signal }),
  enableTemplate: (key: string, name?: string) => post<{ playbook: Playbook }>(`${P}/templates/${e(key)}/enable`, name ? { name } : {}),
  compile: () => post<CompileResult>(`${P}/compile`, {}),
  actions: (p: { status?: "waiting" | "done" | "all"; lead_id?: string | null; person_id?: string | null; deal_id?: string | null; playbook_id?: string; limit?: number } = {}, signal?: AbortSignal) =>
    apiJson<{ total: number; actions: PlaybookAction[] }>(`${P}/actions${qs(p)}`, { signal }),
  approve: (id: string, body: ApproveBody = {}) => post<{ action: PlaybookAction }>(`${P}/actions/${e(id)}/approve`, body),
  skip: (id: string) => post<{ action: PlaybookAction }>(`${P}/actions/${e(id)}/skip`),
  undo: (id: string) => post<{ action: PlaybookAction }>(`${P}/actions/${e(id)}/undo`),
  slots: (id: string) => post<{ action: PlaybookAction }>(`${P}/actions/${e(id)}/slots`),
  approveInternal: (filter: { lead_id?: string; deal_id?: string; person_id?: string } = {}) => post<{ executed: string[]; failed: { id: string; error: string }[]; skipped_not_internal: number }>(`${P}/actions/approve-internal`, filter),
  meetingPrompts: (p: { lead_id?: string | null; person_id?: string | null }, signal?: AbortSignal) => apiJson<{ prompts: MeetingPrompt[] }>(`${P}/meeting-prompts${qs(p)}`, { signal }),
  meetingResult: (bookingId: string, result: "went_well" | "not_now") => post<{ queued: boolean }>(`${P}/meetings/${e(bookingId)}/result`, { result }),
};

export function playbooksErrorMessage(err: unknown): string {
  const m = (err as { message?: string } | null)?.message;
  return typeof m === "string" && m ? m : "Something went wrong. Try again.";
}
