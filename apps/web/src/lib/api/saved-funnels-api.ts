/**
 * Saved funnels client (api-server routes/funnel/saved.ts): the list, the builder's save and preview, versions, run, import and
 * export, the CSV files and the funnel the Dashboard widget shows. The server compiles a definition to safe SQL and counts; this
 * module only types the answers.
 */
import { API_URL } from "../auth-api";
import { apiJson, ApiError } from "./http";
import { getAuthHeader } from "./api-context";
import type { FunnelAnchor, FunnelBreakdown, FunnelRequest, FunnelResult, FunnelStage, UntrackedStage } from "./funnel-api";

// ---------------------------------------------------------------------------------------------- definition

/** The rule language of a custom step. A closed set; the server rejects anything else. */
export type RuleType =
  | "lead_status" | "connection_state" | "replied" | "email_present" | "company_size" | "industry" | "campaign" | "lead_sheet" | "tag"
  | "deal_stage" | "deal_status" | "booking_status" | "booking_outcome" | "bot_state" | "within_days_of_previous";

export type Rule = { negate?: boolean } & (
  | { type: "lead_status"; values: string[] }
  | { type: "connection_state"; value: "not_requested" | "request_pending" | "connected" }
  | { type: "replied"; value: boolean }
  | { type: "email_present"; value: boolean }
  | { type: "company_size"; values: string[] }
  | { type: "industry"; op: "is_one_of" | "contains"; values: string[] }
  | { type: "campaign" | "lead_sheet" | "tag" | "deal_stage"; ids: string[] }
  | { type: "deal_status" | "booking_status" | "booking_outcome" | "bot_state"; values: string[] }
  | { type: "within_days_of_previous"; op: "within" | "after"; days: number }
);

export interface FunnelStep {
  /** A built-in stage (the same stages the Outreach funnel counts). Optional when the step is only rules. */
  stage?: string;
  label?: string;
  match: "all" | "any";
  rules: Rule[];
}

export type DefaultPeriod = { kind: "all" } | { kind: "last_days"; days: number };

export interface FunnelDefinition {
  schema: 1;
  steps: FunnelStep[];
  scope: { campaign_id?: string; lead_sheet_id?: string };
  period: DefaultPeriod;
  anchor: FunnelAnchor;
}

export type Visibility = "private" | "workspace";

export interface SavedFunnel {
  id: string;
  name: string;
  description: string | null;
  visibility: Visibility;
  owner_user_id: string;
  version: number;
  archived: boolean;
  definition: FunnelDefinition;
  created_by: string;
  updated_by: string | null;
  created_at: string | null;
  updated_at: string | null;
  can_edit: boolean;
  can_share: boolean;
}

export interface FunnelVersionRow {
  version: number;
  name: string;
  description: string | null;
  change_note: string | null;
  created_by: string;
  created_at: string | null;
}

export interface FunnelExportFile {
  format: "plutomis-funnel";
  version: 1;
  name: string;
  description: string | null;
  definition: FunnelDefinition;
}

// ---------------------------------------------------------------------------------------------- run result

export type SavedStage = FunnelStage & { index: number; stage: string | null; kind: "stage" | "rules" | "stage_rules" };
export type SavedUntracked = UntrackedStage & { index: number; stage: string | null; kind: "stage" | "rules" | "stage_rules" };

export interface SavedFunnelResult extends Omit<FunnelResult, "meta" | "stages" | "trend"> {
  meta: Omit<FunnelResult["meta"], "unit"> & {
    unit: "lead";
    mode: "custom";
    funnel: { id: string | null; name: string; version: number | null };
    unavailable_steps: number;
  };
  stages: Array<SavedStage | SavedUntracked>;
  trend: null;
}

export interface SavedRunRequest extends Omit<FunnelRequest, "trend"> {
  /** Run a saved version (default: the current one). */
  version?: number;
  /** Fill the scope, period and anchor from the definition's defaults where the request leaves them out. */
  defaults?: boolean;
}

// ---------------------------------------------------------------------------------------------- client

type Ok<T> = { success: true; data: T };
const B = "/api/v1/funnels";

async function blobPost(path: string, body: unknown): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(`${API_URL}${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...getAuthHeader() },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const json = await response.json().catch(() => null);
    const raw = json?.error;
    throw new ApiError((typeof raw === "string" ? raw : raw?.message) || `Export failed (${response.status})`, response.status, typeof raw?.code === "string" ? raw.code : null, json);
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  return { blob: await response.blob(), filename: /filename="([^"]+)"/.exec(disposition)?.[1] ?? "funnel.csv" };
}

export const savedFunnelsApi = {
  list: async (opts: { scope?: "all" | "mine" | "shared"; archived?: boolean } = {}, signal?: AbortSignal) => {
    const q = new URLSearchParams();
    if (opts.scope && opts.scope !== "all") q.set("scope", opts.scope);
    if (opts.archived) q.set("archived", "1");
    const qs = q.toString();
    return (await apiJson<Ok<{ funnels: SavedFunnel[]; limit: number; active: number }>>(`${B}${qs ? `?${qs}` : ""}`, { signal })).data;
  },
  get: async (id: string, signal?: AbortSignal) => (await apiJson<Ok<SavedFunnel>>(`${B}/${encodeURIComponent(id)}`, { signal })).data,
  create: async (body: { name: string; description?: string | null; definition: FunnelDefinition; visibility?: Visibility }) =>
    (await apiJson<Ok<SavedFunnel>>(B, { method: "POST", body })).data,
  update: async (id: string, body: { version: number; name?: string; description?: string | null; definition?: FunnelDefinition; visibility?: Visibility }) =>
    (await apiJson<Ok<SavedFunnel>>(`${B}/${encodeURIComponent(id)}`, { method: "PATCH", body })).data,
  duplicate: async (id: string) => (await apiJson<Ok<SavedFunnel>>(`${B}/${encodeURIComponent(id)}/duplicate`, { method: "POST" })).data,
  archive: async (id: string) => (await apiJson<Ok<SavedFunnel>>(`${B}/${encodeURIComponent(id)}/archive`, { method: "POST" })).data,
  restore: async (id: string) => (await apiJson<Ok<SavedFunnel>>(`${B}/${encodeURIComponent(id)}/restore`, { method: "POST" })).data,
  versions: async (id: string, signal?: AbortSignal) => (await apiJson<Ok<{ versions: FunnelVersionRow[] }>>(`${B}/${encodeURIComponent(id)}/versions`, { signal })).data.versions,
  run: async (id: string, req: SavedRunRequest, signal?: AbortSignal) =>
    (await apiJson<Ok<SavedFunnelResult>>(`${B}/${encodeURIComponent(id)}/run`, { method: "POST", body: req, signal })).data,
  preview: async (definition: FunnelDefinition, req: Omit<SavedRunRequest, "version">, signal?: AbortSignal) =>
    (await apiJson<Ok<SavedFunnelResult>>(`${B}/preview`, { method: "POST", body: { definition, ...req }, signal })).data,
  exportFile: async (id: string) => (await apiJson<Ok<FunnelExportFile>>(`${B}/${encodeURIComponent(id)}/export`)).data,
  importFile: async (file: unknown) => (await apiJson<Ok<SavedFunnel>>(`${B}/import`, { method: "POST", body: file })).data,
  csv: (id: string, req: SavedRunRequest) => blobPost(`${B}/${encodeURIComponent(id)}/csv`, { ...req, times: true }),
  builtinCsv: (req: FunnelRequest) => blobPost("/api/v1/funnel/csv", { ...req, times: true }),
  widget: async (signal?: AbortSignal) =>
    (await apiJson<Ok<{ widget_funnel_id: string | null; funnel: { id: string; name: string; version: number } | null }>>(`${B}/widget`, { signal })).data,
  setWidget: async (funnelId: string | null) => (await apiJson<Ok<{ widget_funnel_id: string | null }>>(`${B}/widget`, { method: "PUT", body: { funnel_id: funnelId } })).data,
};

export type { FunnelBreakdown };
