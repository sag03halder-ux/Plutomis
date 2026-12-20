/**
 * The proactive Pluto (migration 71): briefings, preferences, alerts and their settings, the setup score, the "Set me up" interview and the checklist a
 * launch plan ends with. Routes: api-server routes/proactive. The workspace comes from the `x-workspace-id` header that apiJson adds.
 */

import { apiJson } from "./http";

type Wrapped<T> = { success: true; data: T };
const data = async <T>(p: Promise<Wrapped<T>>) => (await p).data;

export type BriefingKind = "daily" | "weekly";
export type Cadence = "off" | "daily" | "weekly";
export interface BriefingItem {
  key: string;
  kind: string;
  severity: "danger" | "warning" | "info";
  title: string;
  detail: string;
  href: string;
  evidence: { label: string; value: number };
  rank: number;
}
export interface Briefing {
  id: string;
  kind: BriefingKind;
  period_key: string;
  items: BriefingItem[];
  text: string;
  text_source: "template" | "model";
  generated_at: string | null;
  read_at: string | null;
  tz: string;
}
export interface ProactivePrefs {
  briefing_cadence: Cadence;
  briefing_hour: number;
  tz: string;
  quiet_days: number[];
  bell: boolean;
  setup_card_closed: boolean;
  exists?: boolean;
}

export interface AlertParam { key: string; label: string; unit: string; min: number; max: number; default: number }
export interface AlertSpecView { type: string; label: string; description: string; kind: "alert" | "opportunity"; params: AlertParam[] }
export interface AlertView {
  type: string;
  fingerprint: string;
  severity: "danger" | "warning" | "info";
  title: string;
  detail: string;
  href: string;
  action_label: string;
  evidence: { label: string; value: number };
  sample?: { num: number; den: number; directional: boolean } | null;
  copilot_prompt?: string | null;
  kind: "alert" | "opportunity";
  has_today_row: boolean;
  first_seen_at: string | null;
}
export interface AlertConfig {
  cooldown_hours: number;
  types: Record<string, { enabled: boolean } & Record<string, number | boolean>>;
  revision: number;
  exists: boolean;
}
export interface AlertsResponse {
  alerts: AlertView[];
  heavy_ready: boolean;
  config: AlertConfig;
  can_edit: boolean;
  specs: AlertSpecView[];
  cooldown: { min: number; max: number; default: number };
}

export type SetupCopilotAction =
  | { kind: "screen"; label: string; href: string }
  | { kind: "ask"; label: string; prompt: string; href: string }
  | { kind: "interview"; label: string; href: string };
export interface SetupItem {
  key: string;
  label: string;
  weight: number;
  why: string;
  state: "done" | "partial" | "todo";
  detail: string;
  points: number;
  skipped_until: string | null;
  action: SetupCopilotAction;
  human_only: boolean;
}
export interface SetupView {
  score: number;
  total_weight: number;
  items: SetupItem[];
  next: string | null;
  done: number;
  computed_at: string;
  threshold: number;
  below_threshold: boolean;
  cached: boolean;
  card_closed: boolean;
  choices: { calendar_local: boolean };
}

export type InterviewStepKey = "company" | "audience" | "selling" | "red_lines" | "voice" | "meetings";
export interface InterviewQuestion { key: string; label: string; hint: string; kind: "short" | "long" | "list" | "select"; max: number; options?: { value: string; label: string }[]; required?: boolean }
export interface InterviewStepSpec { key: InterviewStepKey; title: string; intro: string; questions: InterviewQuestion[] }
export interface Proposals {
  sop_doc: { id: string; title: string; href: string } | null;
  profile_fill: { proposal_id: string; fields: number; href: string } | { skipped: string } | null;
  plan: { id: string; title: string; steps: number; href: string } | { skipped: string } | null;
  brain_check: { score: number | null; open_findings: number; href: string } | { skipped: string } | null;
  applied: false;
}
export interface Interview {
  id: string;
  status: "in_progress" | "review" | "finished";
  step: InterviewStepKey;
  answers: Partial<Record<InterviewStepKey, Record<string, string>>>;
  skipped: InterviewStepKey[];
  progress: { answered: number; total: number; steps_done: number; steps_total: number };
  missing_required: { step: InterviewStepKey; key: string; label: string }[];
  proposals: Proposals | null;
  created_at: string | null;
  updated_at: string | null;
  finished_at: string | null;
}

export interface ChecklistItem { key: string; label: string; state: "ok" | "todo" | "info"; detail: string; href: string | null }
export interface LaunchChecklist { campaign: { id: string; name: string; status: string; href: string }; items: ChecklistItem[] }

export const proactiveApi = {
  currentBriefing: (kind: BriefingKind = "daily") => data(apiJson<Wrapped<{ briefing: Briefing | null; prefs: ProactivePrefs; can_have_briefing: boolean }>>(`/api/v1/copilot/briefings/current?kind=${kind}`)),
  generateBriefing: (kind: BriefingKind) => data(apiJson<Wrapped<{ briefing: Briefing; created: boolean }>>("/api/v1/copilot/briefings/generate", { method: "POST", body: { kind } })),
  readBriefing: (id: string) => data(apiJson<Wrapped<{ briefing: Briefing }>>(`/api/v1/copilot/briefings/${id}/read`, { method: "POST", body: {} })),
  prefs: () => data(apiJson<Wrapped<{ prefs: ProactivePrefs; defaults: ProactivePrefs }>>("/api/v1/copilot/proactive/prefs")),
  savePrefs: (patch: Partial<Pick<ProactivePrefs, "briefing_cadence" | "briefing_hour" | "tz" | "quiet_days" | "bell">>) =>
    data(apiJson<Wrapped<{ prefs: ProactivePrefs }>>("/api/v1/copilot/proactive/prefs", { method: "PUT", body: patch })),
  alerts: () => data(apiJson<Wrapped<AlertsResponse>>("/api/v1/copilot/alerts")),
  saveAlertSettings: (patch: { cooldown_hours?: number; types?: Record<string, Record<string, number | boolean>>; revision?: number }) =>
    data(apiJson<Wrapped<{ config: AlertConfig }>>("/api/v1/copilot/alerts/settings", { method: "PUT", body: patch })),
  setup: (fresh = false) => data(apiJson<Wrapped<{ setup: SetupView }>>(`/api/v1/copilot/setup${fresh ? "?fresh=1" : ""}`)).then((d) => d.setup),
  skipSetup: (key: string, skip: boolean) => data(apiJson<Wrapped<{ setup: SetupView }>>("/api/v1/copilot/setup/skip", { method: "POST", body: { key, skip } })).then((d) => d.setup),
  closeSetupCard: (closed: boolean) => data(apiJson<Wrapped<{ setup: SetupView }>>("/api/v1/copilot/setup/card", { method: "POST", body: { closed } })).then((d) => d.setup),
  chooseLocalCalendar: (on: boolean) => data(apiJson<Wrapped<{ setup: SetupView }>>("/api/v1/copilot/setup/local-calendar", { method: "POST", body: { on } })).then((d) => d.setup),
  interview: () => data(apiJson<Wrapped<{ interview: Interview | null; steps: InterviewStepSpec[] }>>("/api/v1/copilot/interview")),
  startInterview: () => data(apiJson<Wrapped<{ interview: Interview; resumed: boolean }>>("/api/v1/copilot/interview/start", { method: "POST", body: {} })),
  saveAnswer: (id: string, step: string, key: string, value: string) =>
    data(apiJson<Wrapped<{ interview: Interview }>>(`/api/v1/copilot/interview/${id}/answer`, { method: "PUT", body: { step, key, value } })).then((d) => d.interview),
  setInterviewStep: (id: string, step: string) => data(apiJson<Wrapped<{ interview: Interview }>>(`/api/v1/copilot/interview/${id}/step`, { method: "POST", body: { step } })).then((d) => d.interview),
  skipInterviewStep: (id: string, step: string, skip: boolean) => data(apiJson<Wrapped<{ interview: Interview }>>(`/api/v1/copilot/interview/${id}/skip`, { method: "POST", body: { step, skip } })).then((d) => d.interview),
  reviewInterview: (id: string) => data(apiJson<Wrapped<{ interview: Interview }>>(`/api/v1/copilot/interview/${id}/review`, { method: "POST", body: {} })).then((d) => d.interview),
  finishInterview: (id: string) => data(apiJson<Wrapped<{ interview: Interview }>>(`/api/v1/copilot/interview/${id}/finish`, { method: "POST", body: {} })).then((d) => d.interview),
  deleteInterview: (id: string) => data(apiJson<Wrapped<{ deleted: number }>>(`/api/v1/copilot/interview/${id}`, { method: "DELETE" })),
  deleteAllInterviews: () => data(apiJson<Wrapped<{ deleted: number }>>("/api/v1/copilot/interview", { method: "DELETE" })),
  checklist: (planId: string) => data(apiJson<Wrapped<{ checklist: LaunchChecklist | null }>>(`/api/v1/copilot/plans/${planId}/checklist`)).then((d) => d.checklist),
};
