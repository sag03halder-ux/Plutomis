/**
 * The learning loop and the AI quality view (api /api/v1/learning, migration 72). The workspace comes from the `x-workspace-id` header that apiJson adds.
 * Everything here proposes or measures; accepting a proposal needs an admin or owner and can be undone through the agent action ledger (agent-api undoAction).
 */
import { apiJson } from "./http";

export type SignalKind = "objection" | "question" | "draft_removed" | "draft_added" | "handoff_reason" | "lost_reason" | "outcome_pattern" | "coverage_gap";
export type ProposalKind = "sop_edit" | "new_objection_answer" | "new_faq" | "playbook_rule_tweak" | "template_edit" | "profile_red_line";
export type ProposalStatus = "proposed" | "accepted" | "dismissed" | "stale";

export interface Signal {
  id: string;
  kind: SignalKind;
  kind_label: string;
  summary: string;
  count: number;
  first_seen_at: string | null;
  last_seen_at: string | null;
  evidence_count: number;
  status: "new" | "used" | "dismissed";
  qualifies: boolean;
  needs: number;
  meta: Record<string, unknown>;
}
export interface DiffLine { op: "same" | "add" | "del"; text: string }
export interface Proposal {
  id: string;
  kind: ProposalKind;
  kind_label: string;
  title: string;
  rationale: string | null;
  status: ProposalStatus;
  source: "weekly" | "manual" | "agent" | "experiment";
  target: { type: string | null; id: string | null; label: string | null };
  diff: Record<string, any>;
  lines: DiffLine[];
  signals: { id: string; kind: string; summary: string; count: number }[];
  evidence_total: number;
  decided_by: string | null;
  decided_at: string | null;
  applied_ref: { type: string | null; id: string | null };
  ledger_action_id: string | null;
  undoable: boolean;
  experiment_id: string | null;
  note: string | null;
  created_at: string | null;
  open_url: string | null;
}
export interface Permissions { role: string; can_dismiss: boolean; can_scan: boolean; can_accept: boolean; can_configure: boolean }
export interface LearningSettings { weekly_enabled: boolean; min_occurrences: number; experiment_min_sample: number; last_scan_at: string | null; last_weekly_at: string | null }
export interface Overview {
  settings: LearningSettings;
  signals: { total: number; qualifying: number; by_kind: Record<string, number>; dismissed: number };
  proposals: { proposed: number; accepted: number; dismissed: number; stale: number };
  budget: { state: "ok" | "exhausted"; limits: { day_max_calls: number; day_max_tokens: number }; used: { calls: number; tokens: number }; resets_at: string } | null;
  last_scan_at: string | null;
  permissions: Permissions;
}
export interface ScanResult {
  scan: { created: number; updated: number; skipped: number; failed_sources: string[]; total_seen: number };
  proposals: { state: "ok" | "no_signals" | "budget" | "unavailable" | "no_targets"; created: Proposal[]; suppressed: number; dropped: { reason: string }[]; calls: number; message: string | null };
}
export interface AcceptResult { proposal: Proposal; summary: string; action_id: string; undoable: boolean; open_url: string; notes: string[] }

export type ExperimentStatus = "proposed" | "ready" | "running" | "concluded" | "stopped" | "dismissed";
export interface ArmStat { trials: number; successes: number; rate: number | null; ci: [number, number] | null; clamped: boolean }
export interface Comparison {
  state: "not_enough_data" | "directional" | "no_clear_difference" | "winner";
  min_sample: number;
  a: ArmStat;
  b: ArmStat;
  diff: number | null;
  diff_ci: [number, number] | null;
  p_value: number | null;
  leader: "A" | "B" | null;
  winner: "A" | "B" | null;
  missing_trials: number;
  notes: string[];
}
export interface Arm {
  label: "A" | "B";
  template_id: string | null;
  template_name: string | null;
  template_version: number | null;
  text: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  campaign_status: string | null;
  assigned_at: string | null;
  uses_text: boolean | null;
  trials: number;
  successes: number;
  rate: number | null;
  ci: [number, number] | null;
}
export interface Experiment {
  id: string;
  name: string;
  hypothesis: string | null;
  status: ExperimentStatus;
  metric: "reply_rate" | "acceptance_rate";
  metric_label: string;
  trials_label: string;
  successes_label: string;
  split_rule: string;
  min_sample: number;
  stop_rule: "min_sample" | "manual";
  source: string;
  ai_created: boolean;
  template_id: string;
  variant_template_id: string | null;
  variant_text: string;
  arms: Arm[];
  comparison: Comparison | null;
  result: Record<string, any> | null;
  adoption_proposal_id: string | null;
  created_at: string | null;
  started_at: string | null;
  concluded_at: string | null;
  next_step: string;
  note: string;
}
export interface ExperimentInput { name: string; hypothesis?: string; template_id: string; variant_text: string; metric: "reply_rate" | "acceptance_rate"; min_sample?: number; stop_rule?: "min_sample" | "manual" }

export interface RatePoint { week: string; numerator: number; denominator: number; rate: number | null; directional: boolean }
export interface RateBlock { enough_data: boolean; numerator: number; denominator: number; rate: number | null; points: RatePoint[]; note: string | null }
export interface GoldenCheck { id: string; ok: boolean; message: string }
export interface GoldenResult { id: string; title: string; group: string; passed: boolean; skipped?: boolean; checks: GoldenCheck[]; reply: string; tool_calls: string[] }
export interface GoldenRun { id: string; mode: "fake" | "real"; total: number; passed: number; failed: number; skipped: number; calls: number; tokens_in: number; tokens_out: number; results?: GoldenResult[]; created_at: string | null; run_by: string | null; stopped_reason: string | null }
export interface CostDay { day: string; bot_calls: number; brain_calls: number; copilot_calls: number; tokens: number }
export interface Quality {
  generated_at: string;
  window_days: number;
  weeks: string[];
  permissions: { can_run_golden: boolean; sees_cost: boolean };
  bot_safety: { enough_data: boolean; runs: { scope: string; suite: string; passed: boolean; total: number; failed: number; at: string | null }[]; note: string | null };
  copilot_scenarios: { enough_data: boolean; runs: GoldenRun[]; note: string | null };
  sop_health: { enough_data: boolean; latest: number | null; change: number | null; points: { at: string | null; score: number; basis: string }[]; note: string | null };
  proposals: { proposed: number; accepted: number; dismissed: number; stale: number; acceptance: RateBlock; enough_data: boolean };
  draft_edit_rate: RateBlock;
  handoff_rate: RateBlock;
  stop_rate: RateBlock;
  assist_sampling: RateBlock;
  cost: { enough_data: boolean; series: CostDay[]; total_calls: number; total_tokens: number; note: string; window_days: number } | null;
}

const P = "/api/v1/learning";
type Ok<T> = { success: true; data: T };
const get = <T>(path: string, signal?: AbortSignal) => apiJson<Ok<T>>(`${P}${path}`, { signal }).then((r) => r.data);
const post = <T>(path: string, body: unknown = {}) => apiJson<Ok<T>>(`${P}${path}`, { method: "POST", body }).then((r) => r.data);
const enc = encodeURIComponent;

export const getOverview = (signal?: AbortSignal) => get<Overview>("/overview", signal);
export const getSummary = (signal?: AbortSignal) => get<{ proposals_open: number; oldest: string | null; signals_qualifying: number }>("/summary", signal);
export const saveSettings = (body: Partial<Pick<LearningSettings, "weekly_enabled" | "min_occurrences" | "experiment_min_sample">>) => apiJson<Ok<LearningSettings>>(`${P}/settings`, { method: "PUT", body }).then((r) => r.data);
export const runScan = () => post<ScanResult>("/scan");
export const listSignals = (status: string, signal?: AbortSignal) => get<{ signals: Signal[]; min_occurrences: number }>(`/signals?status=${status}`, signal);
export const dismissSignal = (id: string) => post<{ signal: Signal }>(`/signals/${enc(id)}/dismiss`);
export const reopenSignal = (id: string) => post<{ signal: Signal }>(`/signals/${enc(id)}/reopen`);
export const listProposals = (status: string, signal?: AbortSignal) => get<{ proposals: Proposal[] }>(`/proposals?status=${status}`, signal).then((r) => r.proposals);
export const acceptProposal = (id: string, edits?: { title?: string; body?: string }) => post<AcceptResult>(`/proposals/${enc(id)}/accept`, edits ? { edits } : {});
export const dismissProposal = (id: string, note?: string) => post<{ proposal: Proposal }>(`/proposals/${enc(id)}/dismiss`, note ? { note } : {});
export const dismissProposals = (ids: string[]) => post<{ dismissed: number; skipped: number }>("/proposals/dismiss", { ids });
export const listExperiments = (signal?: AbortSignal) => get<{ experiments: Experiment[] }>("/experiments", signal).then((r) => r.experiments);
export const createExperiment = (body: ExperimentInput) => post<{ experiment: Experiment }>("/experiments", body).then((r) => r.experiment);
export const setupExperiment = (id: string) => post<{ experiment: Experiment }>(`/experiments/${enc(id)}/setup`).then((r) => r.experiment);
export const assignArm = (id: string, label: "A" | "B", campaignId: string) => post<{ experiment: Experiment }>(`/experiments/${enc(id)}/arms/${label}`, { campaign_id: campaignId }).then((r) => r.experiment);
export const stopExperiment = (id: string) => post<{ experiment: Experiment }>(`/experiments/${enc(id)}/stop`).then((r) => r.experiment);
export const dismissExperiment = (id: string) => post<{ experiment: Experiment }>(`/experiments/${enc(id)}/dismiss`).then((r) => r.experiment);
export const adoptExperiment = (id: string) => post<{ experiment: Experiment; proposal: Proposal | null; message: string }>(`/experiments/${enc(id)}/adopt`);
export const getQuality = (days: number, signal?: AbortSignal) => get<Quality>(`/quality?days=${days}`, signal);
export const runGolden = (mode: "fake" | "real") => post<{ run: GoldenRun }>("/quality/golden", { mode }).then((r) => r.run);
export const getGoldenRun = (id: string, signal?: AbortSignal) => get<{ run: GoldenRun }>(`/quality/golden/${enc(id)}`, signal).then((r) => r.run);
