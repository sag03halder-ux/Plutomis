/**
 * The Company Brain's audit and "Fill from your SOPs" (api-server routes/brain-check, migration 68). The workspace comes from the `x-workspace-id` header
 * that apiJson adds. Undoing a fix goes through the existing agent action ledger (agent-api undoAction) with the action id a fix returns.
 */

import { apiJson } from "./http";

export type Severity = "high" | "medium" | "low" | "info";
export type FindingStatus = "open" | "dismissed" | "fixed" | "snoozed";
export type ModelState = "used" | "not_requested" | "disabled" | "budget" | "unavailable";

export interface EvidenceSource { doc_id: string; doc_title: string; doc_version: number; chunk_index: number }
export interface Evidence {
  expected?: { label: string; quote: string; source?: EvidenceSource | null } | null;
  actual?: { label: string; text: string; href?: string | null } | null;
  other?: { label: string; quote: string; source?: EvidenceSource | null } | null;
}
export interface Finding {
  id: string;
  fingerprint: string;
  check_id: string;
  area: string;
  area_label: string;
  severity: Severity;
  title: string;
  detail: string;
  evidence: Evidence;
  fix: { kind: string; label: string } | null;
  status: FindingStatus;
  snoozed_until: string | null;
  first_seen_at: string | null;
  last_seen_at: string | null;
  resolved_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  fix_action_id: string | null;
  is_new: boolean;
}
export interface ScoreComponent { id: string; label: string; weight: number; score: number; open: Record<Severity, number>; note: string }
export interface Run {
  id: string;
  trigger: "manual" | "weekly" | "debounced" | "agent";
  status: "running" | "done" | "failed";
  cached: boolean;
  model_state: ModelState;
  score: number | null;
  components: ScoreComponent[];
  score_notes: string[];
  basis: "complete" | "deterministic_only" | null;
  findings_open: number;
  findings_new: number;
  findings_resolved: number;
  calls: number;
  tokens: number;
  skipped: { check: string; reason: string }[];
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
}
export interface BudgetLimits { run_max_calls: number; fill_max_calls: number; day_max_calls: number; day_max_tokens: number }
export interface BudgetView { state: "ok" | "exhausted"; limits: BudgetLimits; used: { calls: number; tokens: number }; resets_at: string }
export interface BrainSettings { model_checks_enabled: boolean; weekly_enabled: boolean; budget: BudgetLimits; overrides: Partial<Record<keyof BudgetLimits, number | null>> }
export interface Permissions { role: string; can_run: boolean; can_apply: boolean; can_configure: boolean }
export interface Overview {
  last_run: Run | null;
  running: Run | null;
  open: Record<Severity, number>;
  dismissed: number;
  snoozed: number;
  fixed: number;
  todo: Finding[];
  budget: BudgetView;
  settings: BrainSettings;
  pending_change: boolean;
  permissions: Permissions;
}
export interface Summary { has_run: boolean; score: number | null; high: number; open: number; last_run_at: string | null }

export interface FixPreview {
  kind: string;
  title: string;
  details: { label: string; from: string | null; to: string }[];
  notes: string[];
  undoable: boolean;
  open_url: string;
  needs_text: boolean;
  can_quote: boolean;
}
export interface FixResult { summary: string; action_id: string; undoable: boolean; open_url: string; notes: string[] }

export interface FillSource extends EvidenceSource { quote: string }
export interface ProposalEntry {
  id: string;
  fingerprint: string;
  label: string;
  section?: string;
  segment_name?: string | null;
  segment_id?: string | null;
  field?: string;
  value_kind?: "text" | "list" | "enum";
  area?: "knowledge" | "safety" | "content" | "booking";
  fix_kind?: string;
  payload?: Record<string, unknown>;
  quote_eligible?: boolean;
  current: string | string[] | null;
  proposed: string | string[];
  sources: FillSource[];
  confidence: "high" | "medium" | "low";
  decision: { status: "pending" | "applied" | "dismissed" | "failed"; by?: string | null; at?: string | null; edited?: boolean; note?: string | null; action_id?: string | null };
  is_new?: boolean;
}
export interface Proposal {
  id: string;
  kind: "profile_fill" | "settings_sync";
  status: "proposed" | "applied" | "dismissed" | "stale";
  created_at: string | null;
  created_by: string | null;
  decided_at: string | null;
  decided_by: string | null;
  base_revision: number;
  sources: { doc_id: string; title: string; version: number; role: string | null }[];
  entries: ProposalEntry[];
  counts: { pending: number; applied: number; dismissed: number };
  model: string | null;
  calls: number;
}
export interface FillOverview {
  profile_fill: Proposal | null;
  settings_sync: Proposal | null;
  sop_changed: { changed: boolean; docs: { title: string; reason: "edited" | "new" | "removed" }[] };
  sop_count: number;
  budget: BudgetView;
  permissions: Permissions;
}
export interface FillRunResult {
  reused: boolean;
  model_state: "used" | "budget" | "unavailable" | "reused";
  profile_fill: Proposal | null;
  settings_sync: Proposal | null;
  dropped: { reason: string; count: number }[];
  omitted_passages: number;
  calls: number;
  tokens: number;
}
export interface DecideResult {
  results: { entry_id: string; status: "applied" | "dismissed"; summary?: string; action_id?: string | null; undoable?: boolean; notes?: string[] }[];
  profile: { revision: number; diff_count: number } | null;
  proposal: Proposal;
}

const P = "/api/v1/brain-check";
type Ok<T> = { success: true; data: T };
const get = <T>(path: string, signal?: AbortSignal) => apiJson<Ok<T>>(`${P}${path}`, { signal }).then((r) => r.data);
const post = <T>(path: string, body: unknown = {}) => apiJson<Ok<T>>(`${P}${path}`, { method: "POST", body }).then((r) => r.data);

export const getOverview = (signal?: AbortSignal) => get<Overview>("/overview", signal);
export const getSummary = (signal?: AbortSignal) => get<Summary>("/summary", signal);
export const listFindings = (status: FindingStatus | "all", signal?: AbortSignal) => get<{ findings: Finding[] }>(`/findings?status=${status}`, signal).then((r) => r.findings);
export const runCheck = (body: { include_model?: boolean; force?: boolean }) => post<{ run: Run; reused: boolean }>("/runs", body);
export const dismissFinding = (id: string, note?: string) => post<{ finding: Finding }>(`/findings/${encodeURIComponent(id)}/dismiss`, note ? { note } : {});
export const snoozeFinding = (id: string, days: number) => post<{ finding: Finding }>(`/findings/${encodeURIComponent(id)}/snooze`, { days });
export const reopenFinding = (id: string) => post<{ finding: Finding }>(`/findings/${encodeURIComponent(id)}/reopen`);
export const previewFix = (id: string) => post<{ finding: Finding; preview: FixPreview }>(`/findings/${encodeURIComponent(id)}/fix/preview`);
export const applyFix = (id: string, edits?: { title?: string; body?: string; quote_allowed?: boolean }) => post<{ result: FixResult; finding: Finding }>(`/findings/${encodeURIComponent(id)}/fix`, edits ? { edits } : {});
export const getSettings = (signal?: AbortSignal) => get<BrainSettings>("/settings", signal);
export const saveSettings = (body: Partial<{ model_checks_enabled: boolean; weekly_enabled: boolean } & Record<keyof BudgetLimits, number | null>>) =>
  apiJson<Ok<BrainSettings>>(`${P}/settings`, { method: "PUT", body }).then((r) => r.data);

export const getFill = (signal?: AbortSignal) => get<FillOverview>("/fill", signal);
export const runFill = (force = false) => post<FillRunResult>("/fill", force ? { force: true } : {});
export const decideFill = (proposalId: string, decisions: { entry_id: string; action: "accept" | "dismiss"; value?: unknown; edits?: Record<string, unknown> }[], revision?: number) =>
  post<DecideResult>(`/fill/${encodeURIComponent(proposalId)}/decide`, { decisions, ...(revision !== undefined ? { revision } : {}) });
