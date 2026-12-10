/**
 * CRM client: people, companies, custom properties, tags, saved views, pipelines, deals, merge and backfill.
 * Talks to /api/v1/crm/* (api-server routes/crm). The workspace goes in the x-workspace-id header that apiJson adds.
 * Every response is { success: true, data }; this module returns `data`.
 */

import { API_URL } from "../auth-api";
import { apiJson } from "./http";
import { getAuthHeader } from "./api-context";

export type CrmObjectType = "person" | "company" | "deal";
export type PropertyDataType = "text" | "number" | "boolean" | "date" | "select" | "multi_select" | "link" | "user";
export type PropertyValue = string | number | boolean | string[] | null;
export type PropertyValues = Record<string, PropertyValue>;

export interface Tag {
  id: string;
  name: string;
  color: string | null;
  usage?: number;
}

export interface PropertyOption {
  id: string;
  label: string;
  color: string | null;
  sort: number;
}

export interface PropertyDefinition {
  id: string;
  object_type: CrmObjectType;
  key: string;
  label: string;
  data_type: PropertyDataType;
  is_multi: boolean;
  is_system: boolean;
  agent_writable: boolean;
  sort: number;
  options: PropertyOption[];
}

export interface PersonRow {
  id: string;
  full_name: string;
  headline: string | null;
  location: string | null;
  avatar_url: string | null;
  profile_url: string | null;
  company: { id: string; name: string } | null;
  company_name: string | null;
  primary_email: string | null;
  owner_user_id: string | null;
  hidden: boolean;
  last_interaction_at: string | null;
  created_at: string | null;
  lead_count: number;
  tags: Tag[];
  properties: PropertyValues;
  /** Only in the Outreach view (or with include_outreach). */
  outreach?: OutreachSummary | null;
  /** Outreach view only: a lead that has no person. `id` is then `lead:<lead id>`. */
  unlinked?: boolean;
  lead_id?: string;
  lead_sheet_id?: string | null;
  /** Outreach view: the person's (or lead's) meeting notes the viewer may see. Null when there are none. */
  meeting_notes?: { count: number; state: "ready" | "processing" | "failed"; latest_id: string; started_at: string | null; actions_pending?: number } | null;
}

/** One lead of a person, in the shape the lead drawer reads, plus what the Outreach list shows. */
export type OutreachLead = Record<string, any> & {
  id: string;
  status: string;
  campaign_id: string | null;
  campaign_name: string | null;
  lead_sheet_id: string | null;
  sheet_name: string | null;
  messages_sent: number;
  last_activity_label: string;
  last_activity_at: string | null;
};

export interface OutreachCampaign {
  campaign_id: string | null;
  name: string | null;
  sheet_id: string | null;
  sheet_name: string | null;
  status: string;
  lead_id: string;
}

export interface OutreachSummary {
  /** Furthest-along lead; replied always wins (see api-server services/crm/outreach-summary.ts). */
  status: string;
  lead_count: number;
  messages_sent: number;
  last_activity_at: string | null;
  last_activity_label: string;
  campaigns: OutreachCampaign[];
  leads: OutreachLead[];
}

export interface OutreachCounts {
  lead_status_counts: Record<string, number>;
  person_status_counts: Record<string, number>;
  totals: { leads: number; people: number; unlinked_leads: number };
}

export interface CompanyRow {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  logo_url: string | null;
  industry: string | null;
  size: string | null;
  linkedin_company_id: string | null;
  owner_user_id: string | null;
  hidden: boolean;
  created_at: string | null;
  people_count: number;
  open_deals: number;
  tags: Tag[];
  properties: PropertyValues;
}

export interface PropertyFilter {
  definition_id: string;
  op: string;
  value?: unknown;
}

export type CampaignState = "active" | "not_active" | "no_campaign";

export interface ListOption {
  id: string;
  name: string;
  lead_count: number;
  /** The campaign to show for the list: the active one if any, else the most recently updated. */
  campaign: { id: string; name: string; status: string } | null;
  campaigns: { id: string; name: string; status: string }[];
  state: CampaignState;
}

/** A campaign of the workspace with its lead count (the sheet's leads for a campaign with a sheet, else the leads pointing at it). */
export interface CampaignOption {
  id: string;
  name: string;
  status: string;
  lead_sheet_id: string | null;
  lead_count: number;
}

export interface ListOptions {
  lists: ListOption[];
  /** Every campaign, by name. Absent on an api-server that does not have it yet. */
  campaigns?: CampaignOption[];
  states: Record<CampaignState, { leads: number }>;
  truncated: boolean;
}

export interface FunnelFilter {
  stage?: string;
  /** One step of a saved funnel instead of a built-in stage: its id, the 0-based step and the saved version (default: current). */
  funnel_id?: string;
  step?: number;
  version?: number;
  state?: "reached" | "moved_on" | "waiting" | "ended";
  anchor?: "contacted_in_period" | "added_in_period";
  from?: string;
  to?: string;
  tz?: string;
}

export interface ListFilters {
  q?: string;
  company_id?: string;
  owner?: string;
  tag_ids?: string[];
  tag_mode?: "any" | "all";
  campaign_id?: string;
  /** Leads in these lead sheets. The Outreach rail sends one id. */
  lead_sheet_ids?: string[];
  /** Still accepted by the API; the UI no longer sends it. */
  campaign_state?: CampaignState;
  /** The leads behind a funnel bar and/or a funnel cohort (see lib/funnel.ts drillUrl). */
  funnel?: FunnelFilter;
  has_email?: boolean;
  /** Outreach view: only rows with at least one meeting note. */
  has_notes?: boolean;
  /** People with ANY lead in one of these (raw lead) statuses. */
  outreach_status?: string[];
  properties?: PropertyFilter[];
}

export interface ListSort {
  field: string;
  dir?: "asc" | "desc";
}

export interface ListRequest {
  filters?: ListFilters;
  sort?: ListSort;
  cursor?: string | null;
  limit?: number;
  view_id?: string;
  include_outreach?: boolean;
  /** "outreach": one row per person with leads plus the leads that have no person. */
  mode?: "people" | "outreach";
}

export interface ListPage<T> {
  items: T[];
  next_cursor: string | null;
  total: number | null;
}

export interface SavedView {
  id: string;
  object_type: CrmObjectType;
  name: string;
  visibility: "workspace" | "private";
  owner_user_id: string;
  filters: ListFilters | null;
  columns: string[] | null;
  sort: ListSort | null;
  editable: boolean;
}

export interface PersonDetail extends PersonRow {
  first_name: string | null;
  last_name: string | null;
  source: string;
  first_interaction_at: string | null;
  redirected_from: string | null;
  company_detail: { id: string; name: string; domain: string | null; logo_url: string | null } | null;
  identifiers: { kind: string; value: string }[];
  leads: {
    id: string;
    campaign_id: string | null;
    campaign_name: string | null;
    lead_sheet_id: string;
    sheet_name: string | null;
    status: string;
    process_step: string | null;
    sent_date: string | null;
    accepted_date: string | null;
    response_date: string | null;
    created_at: string | null;
  }[];
  deals: DealBrief[];
  linked: { type: string; id: string; kind: string }[];
}

export interface DealBrief {
  id: string;
  title: string;
  value: number | null;
  currency: string;
  status: "open" | "won" | "lost";
  stage_id?: string;
  stage_name: string | null;
}

export interface CompanyDetail {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  logo_url: string | null;
  industry: string | null;
  size: string | null;
  linkedin_company_id: string | null;
  owner_user_id: string | null;
  hidden: boolean;
  created_at: string | null;
  tags: Tag[];
  properties: PropertyValues;
  identifiers: { kind: string; value: string }[];
  people: { id: string; full_name: string; headline: string | null; avatar_url: string | null; primary_email: string | null; last_interaction_at: string | null }[];
  deals: DealBrief[];
}

export interface TimelineEvent {
  id: string;
  derived: boolean;
  actor_type: string;
  actor_id: string | null;
  action: string;
  occurred_at: string;
  payload: Record<string, unknown> | null;
  source: string;
}

export type StageKind = "open" | "won" | "lost";
export interface Stage {
  id: string;
  pipeline_id: string;
  name: string;
  sort: number;
  probability: number;
  kind: StageKind;
}
export interface Pipeline {
  id: string;
  name: string;
  is_default: boolean;
  sort: number;
  stages: Stage[];
}

export interface Deal {
  id: string;
  pipeline_id: string;
  stage_id: string;
  title: string;
  person_id: string | null;
  company_id: string | null;
  person_name: string | null;
  company_name: string | null;
  value: number | null;
  currency: string;
  expected_close: string | null;
  owner_user_id: string | null;
  status: "open" | "won" | "lost";
  lost_reason: string | null;
  closed_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  tags: Tag[];
  properties: PropertyValues;
}

export interface DealInput {
  title: string;
  pipeline_id?: string;
  stage_id?: string;
  person_id?: string | null;
  company_id?: string | null;
  value?: number | null;
  currency?: string;
  expected_close?: string | null;
  owner_user_id?: string | null;
  properties?: PropertyValues;
  tag_ids?: string[];
}

export interface MergeProposal {
  token: string;
  survivor: { id: string; full_name: string; headline: string | null; company_name: string | null; primary_email: string | null };
  merged: { id: string; full_name: string; headline: string | null; company_name: string | null; primary_email: string | null };
  fields: { field: string; survivor: unknown; merged: unknown; result: unknown; filled_from_merged: boolean }[];
  moves: {
    identifiers: { kind: string; value: string }[];
    leads: number;
    deals: number;
    property_values_moved: number;
    property_values_dropped: number;
    tags: number;
    links: number;
    activity_events: number;
  };
}

export interface BackfillRun {
  id: string;
  dry_run: boolean;
  status: "queued" | "running" | "completed" | "failed";
  stats: Record<string, number | unknown[]>;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface BackfillReport {
  leads_total: number;
  leads_linked: number;
  leads_remaining: number;
  people: number;
  companies: number;
  runs: BackfillRun[];
}

type Envelope<T> = { success: true; data: T };
const unwrap = async <T>(p: Promise<Envelope<T>>): Promise<T> => (await p).data;
const get = <T>(path: string, signal?: AbortSignal) => unwrap(apiJson<Envelope<T>>(path, { signal }));
const send = <T>(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) =>
  unwrap(apiJson<Envelope<T>>(path, { method, body: body ?? (method === "DELETE" ? undefined : {}) }));

const B = "/api/v1/crm";

export const crmApi = {
  listPeople: (req: ListRequest, signal?: AbortSignal) =>
    unwrap(apiJson<Envelope<ListPage<PersonRow>>>(`${B}/people/list`, { method: "POST", body: req, signal })),
  getPerson: (id: string, signal?: AbortSignal) => get<PersonDetail>(`${B}/people/${encodeURIComponent(id)}`, signal),
  updatePerson: (id: string, patch: Record<string, unknown>) => send<PersonDetail>("PATCH", `${B}/people/${encodeURIComponent(id)}`, patch),
  timeline: (id: string, before?: string | null, signal?: AbortSignal) =>
    get<{ items: TimelineEvent[]; next_before: string | null }>(
      `${B}/people/${encodeURIComponent(id)}/timeline?limit=50${before ? `&before=${encodeURIComponent(before)}` : ""}`,
      signal,
    ),
  /** The lead sheets with their campaigns, and lead counts per campaign state, for the People filter pickers. */
  listOptions: (signal?: AbortSignal) => unwrap(apiJson<Envelope<ListOptions>>(`${B}/people/list-options`, { method: "POST", body: {}, signal })),
  outreachSummary: (req: { filters?: ListFilters; view_id?: string }, signal?: AbortSignal) =>
    unwrap(apiJson<Envelope<OutreachCounts>>(`${B}/people/outreach-summary`, { method: "POST", body: req, signal })),
  /** CSV of the leads behind the filters. Returns the file and whether the server cut it at its cap. */
  exportOutreach: async (req: { filters?: ListFilters; view_id?: string }): Promise<{ blob: Blob; rows: number; truncated: boolean }> => {
    const response = await fetch(`${API_URL}${B}/people/outreach-export`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", ...getAuthHeader() },
      body: JSON.stringify(req),
    });
    if (!response.ok) {
      const json = await response.json().catch(() => null);
      throw new Error(json?.error?.message || `Export failed (${response.status})`);
    }
    return { blob: await response.blob(), rows: Number(response.headers.get("x-export-rows") ?? 0), truncated: response.headers.get("x-export-truncated") === "1" };
  },
  bulkTag: (body: { person_ids: string[]; add_tag_ids?: string[]; remove_tag_ids?: string[] }) => send<{ updated: number }>("POST", `${B}/people/bulk-tag`, body),
  /** POST /crm/people/bulk-owner: set (or clear, with null) the owner of the people picked. */
  bulkOwner: (body: { person_ids: string[]; owner_user_id: string | null }) => send<{ updated: number; changed: number }>("POST", `${B}/people/bulk-owner`, body),

  listCompanies: (req: ListRequest, signal?: AbortSignal) =>
    unwrap(apiJson<Envelope<ListPage<CompanyRow>>>(`${B}/companies/list`, { method: "POST", body: req, signal })),
  getCompany: (id: string, signal?: AbortSignal) => get<CompanyDetail>(`${B}/companies/${encodeURIComponent(id)}`, signal),
  updateCompany: (id: string, patch: Record<string, unknown>) => send<CompanyDetail>("PATCH", `${B}/companies/${encodeURIComponent(id)}`, patch),

  listProperties: (objectType?: CrmObjectType, signal?: AbortSignal) => get<PropertyDefinition[]>(`${B}/properties${objectType ? `?object_type=${objectType}` : ""}`, signal),
  createProperty: (body: { object_type: CrmObjectType; label: string; data_type: PropertyDataType; options?: { label: string; color?: string | null }[]; agent_writable?: boolean }) =>
    send<PropertyDefinition>("POST", `${B}/properties`, body),
  updateProperty: (id: string, body: { label?: string; agent_writable?: boolean; options?: { id?: string; label: string; color?: string | null }[] }) =>
    send<PropertyDefinition>("PATCH", `${B}/properties/${id}`, body),
  deleteProperty: (id: string) => send<{ deleted: true }>("DELETE", `${B}/properties/${id}`),

  listTags: (signal?: AbortSignal) => get<Tag[]>(`${B}/tags`, signal),
  createTag: (body: { name: string; color?: string | null }) => send<Tag>("POST", `${B}/tags`, body),
  updateTag: (id: string, body: { name?: string; color?: string | null }) => send<Tag>("PATCH", `${B}/tags/${id}`, body),
  deleteTag: (id: string) => send<{ deleted: true }>("DELETE", `${B}/tags/${id}`),

  listViews: (objectType: CrmObjectType, signal?: AbortSignal) => get<SavedView[]>(`${B}/views?object_type=${objectType}`, signal),
  createView: (body: { object_type: CrmObjectType; name: string; visibility?: "workspace" | "private"; filters?: ListFilters | null; columns?: string[] | null; sort?: ListSort | null }) =>
    send<SavedView>("POST", `${B}/views`, body),
  updateView: (id: string, body: Partial<{ name: string; visibility: "workspace" | "private"; filters: ListFilters | null; columns: string[] | null; sort: ListSort | null }>) =>
    send<SavedView>("PATCH", `${B}/views/${id}`, body),
  deleteView: (id: string) => send<{ deleted: true }>("DELETE", `${B}/views/${id}`),

  listPipelines: (signal?: AbortSignal) => get<Pipeline[]>(`${B}/pipelines`, signal),
  createPipeline: (name: string) => send<Pipeline>("POST", `${B}/pipelines`, { name }),
  updatePipeline: (id: string, body: { name?: string; is_default?: boolean }) => send<Pipeline>("PATCH", `${B}/pipelines/${id}`, body),
  deletePipeline: (id: string) => send<{ deleted: true }>("DELETE", `${B}/pipelines/${id}`),
  createStage: (pipelineId: string, body: { name: string; probability?: number; kind?: StageKind }) => send<Stage>("POST", `${B}/pipelines/${pipelineId}/stages`, body),
  updateStage: (id: string, body: { name?: string; probability?: number; kind?: StageKind }) => send<Stage>("PATCH", `${B}/stages/${id}`, body),
  deleteStage: (id: string) => send<{ deleted: true }>("DELETE", `${B}/stages/${id}`),
  reorderStages: (pipelineId: string, stageIds: string[]) => send<Pipeline>("POST", `${B}/pipelines/${pipelineId}/stages/reorder`, { stage_ids: stageIds }),

  listDeals: (filters: { pipeline_id?: string; status?: "open" | "won" | "lost"; owner?: string; person_id?: string; company_id?: string; q?: string }, signal?: AbortSignal) =>
    unwrap(apiJson<Envelope<{ items: Deal[]; truncated: boolean }>>(`${B}/deals/list`, { method: "POST", body: filters, signal })),
  createDeal: (body: DealInput) => send<Deal>("POST", `${B}/deals`, body),
  updateDeal: (id: string, body: Partial<Omit<DealInput, "pipeline_id" | "stage_id">>) => send<Deal>("PATCH", `${B}/deals/${id}`, body),
  deleteDeal: (id: string) => send<{ deleted: true }>("DELETE", `${B}/deals/${id}`),
  moveDeal: (id: string, body: { stage_id: string; lost_reason?: string | null }) => send<Deal>("POST", `${B}/deals/${id}/move`, body),

  proposeMerge: (survivorId: string, mergedId: string) => send<MergeProposal>("POST", `${B}/merge/proposal`, { survivor_id: survivorId, merged_id: mergedId }),
  applyMerge: (survivorId: string, mergedId: string, token: string) => send<{ merge_id: string; undo_until: string }>("POST", `${B}/merge/apply`, { survivor_id: survivorId, merged_id: mergedId, token }),
  undoMerge: (mergeId: string) => send<{ restored_id: string }>("POST", `${B}/merge/${mergeId}/undo`),

  startBackfill: (dryRun: boolean, resumeRunId?: string) => send<BackfillRun>("POST", `${B}/backfill/start`, { dry_run: dryRun, ...(resumeRunId ? { resume_run_id: resumeRunId } : {}) }),
  backfillReport: (signal?: AbortSignal) => get<BackfillReport>(`${B}/backfill/report`, signal),
};
