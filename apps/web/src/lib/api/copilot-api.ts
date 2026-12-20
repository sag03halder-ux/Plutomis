/**
 * Pluto (migration 69): settings and the daily budget, plans (approve, run, undo), the approval inbox and what Pluto created.
 * Routes: api-server routes/copilot. The workspace comes from the `x-workspace-id` header that apiJson adds.
 */

import { apiJson } from "./http";

export type CopilotMode = "ask" | "suggest";
export interface CopilotSettings {
  name: string;
  enabled: boolean;
  daily_call_budget: number;
  modes: Record<string, CopilotMode>;
  ai_marking: boolean;
  /** Efficient mode (migration 107): Pluto sends the model fewer tokens per step. Off by default. */
  efficient_mode: boolean;
  revision: number;
  exists: boolean;
}
export interface CopilotUsage {
  used: number;
  budget: number;
  remaining: number;
  exhausted: boolean;
  resets_at: string;
}
export interface CopilotSettingsView {
  settings: CopilotSettings;
  usage: CopilotUsage;
  can_edit: boolean;
  role: string;
  domains: { key: string; label: string }[];
  limits: { name_max: number; budget: { min: number; max: number; default: number } };
}

export type Risk = "low" | "medium" | "high";
export interface PlanStep {
  id: string;
  position: number;
  kind: string;
  title: string;
  target: string | null;
  risk: Risk;
  needs_ack: boolean;
  acknowledged: boolean;
  status: "pending" | "approved" | "running" | "done" | "failed" | "skipped";
  preview: { creates: string | null; changes: string | null; limits: string[]; will_not: string[]; details: { label: string; value: string }[] };
  entity: { type: string; id: string } | null;
  open_url: string | null;
  error: string | null;
  action: { id: string; status: string; undoable: boolean } | null;
}
export interface Plan {
  id: string;
  title: string;
  summary: string | null;
  status: "draft" | "approved" | "running" | "done" | "failed" | "cancelled";
  risk: Risk;
  approval_mode: string | null;
  error: string | null;
  created_at: string | null;
  approved_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  undone_at: string | null;
  counts: { total: number; done: number; failed: number; approved: number };
  can_undo: boolean;
  undone: boolean;
  steps: PlanStep[];
}
export interface UndoReport {
  undone: number;
  refused: { step: number; title: string; reason: string }[];
  plan: Plan;
}

export interface ApprovalItem {
  id: string;
  title: string;
  summary: string | null;
  kind: string;
  created_at: string | null;
  href: string;
  internal: boolean;
}
export interface ApprovalGroup {
  key: "plans" | "confirmations" | "memories" | "meeting_actions" | "playbook_actions" | "bot_drafts" | "bot_handoffs";
  label: string;
  count: number;
  href: string;
  bulk_count: number;
  items: ApprovalItem[];
}
export interface Approvals {
  total: number;
  bulk_approvable: number;
  read_only: boolean;
  groups: ApprovalGroup[];
}

export interface AiCreatedRef {
  entity_type: string;
  entity_id: string;
  plan_id: string | null;
  created_by: string;
  created_at: string;
}

type Wrapped<T> = { success: true; data: T };
const data = async <T>(p: Promise<Wrapped<T>>) => (await p).data;

export const copilotApi = {
  settings: () => data(apiJson<Wrapped<CopilotSettingsView>>("/api/v1/copilot/settings")),
  saveSettings: (patch: Partial<Pick<CopilotSettings, "name" | "enabled" | "daily_call_budget" | "modes" | "ai_marking" | "efficient_mode">> & { revision?: number }) =>
    data(apiJson<Wrapped<{ settings: CopilotSettings; usage: CopilotUsage }>>("/api/v1/copilot/settings", { method: "PUT", body: patch })),
  plan: (id: string) => data(apiJson<Wrapped<{ plan: Plan }>>(`/api/v1/copilot/plans/${id}`)).then((d) => d.plan),
  approvePlan: (id: string, steps: "all" | string[], acknowledge: string[] = []) =>
    data(apiJson<Wrapped<{ plan: Plan }>>(`/api/v1/copilot/plans/${id}/approve`, { method: "POST", body: { steps, acknowledge_step_ids: acknowledge } })).then((d) => d.plan),
  runPlan: (id: string) => data(apiJson<Wrapped<{ plan: Plan }>>(`/api/v1/copilot/plans/${id}/run`, { method: "POST", body: {} })).then((d) => d.plan),
  cancelPlan: (id: string) => data(apiJson<Wrapped<{ plan: Plan }>>(`/api/v1/copilot/plans/${id}/cancel`, { method: "POST", body: {} })).then((d) => d.plan),
  retryPlan: (id: string) => data(apiJson<Wrapped<{ plan: Plan }>>(`/api/v1/copilot/plans/${id}/retry`, { method: "POST", body: {} })).then((d) => d.plan),
  undoPlan: (id: string) => data(apiJson<Wrapped<UndoReport>>(`/api/v1/copilot/plans/${id}/undo`, { method: "POST", body: {} })),
  approvals: () => data(apiJson<Wrapped<Approvals>>("/api/v1/approvals")),
  bulkApprove: (kinds?: ("memories" | "meeting_actions" | "playbook_actions")[]) =>
    data(apiJson<Wrapped<{ approved: { memories: number; meeting_actions: number; playbook_actions?: number }; failed: { kind: string; id: string; error: string }[]; approvals: Approvals }>>("/api/v1/approvals/bulk-approve", { method: "POST", body: kinds ? { kinds } : {} })),
  aiCreated: (entityType: "campaign" | "lead_sheet" | "template" | "doc") =>
    data(apiJson<Wrapped<{ items: AiCreatedRef[]; name: string }>>(`/api/v1/copilot/ai-created?entity_type=${entityType}`)),
};
