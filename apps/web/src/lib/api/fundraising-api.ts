/**
 * Fundraising client: /api/v1/fundraising (api-server routes/fundraising). The VC fund directory and the fundraising pipeline.
 * The workspace goes in the x-workspace-id header that apiJson adds. The server computes every number; this module only types the answer.
 */
import { apiJson } from "./http";

export interface FundFilters {
  q?: string;
  stage?: string;
  sector?: string;
  /** one type or several (sent as a comma separated list) */
  fund_type?: string | string[];
  /** only funds that take cold outreach (sometimes or always) */
  cold_outreach?: boolean;
  /** only funds with an email on file, for the fund or for a person at it */
  has_email?: boolean;
  cheque?: string;
  city?: string;
  active?: boolean;
}
export type ContactMethod = "email" | "deck" | "intros";
export type ColdOutreach = "always" | "sometimes" | "never";
export type InvestingStatus = "active" | "selective" | "paused" | "unknown";

export interface FundSummary {
  id: string;
  slug: string;
  name: string;
  website: string | null;
  description: string | null;
  hq_city: string | null;
  fund_type: string;
  fund_type_label: string;
  country: string;
  stages: string[];
  sectors: string[];
  cheque_min_usd: number | null;
  cheque_max_usd: number | null;
  investing: InvestingStatus;
  people_count: number;
  decision_makers: number;
  contact_method: ContactMethod | null;
  cold_outreach: ColdOutreach | null;
  /** an email is on file for the fund or someone at it (the address itself is on the fund page) */
  has_email: boolean;
  verified: boolean;
}
export interface FundPerson {
  id: string;
  name: string;
  title: string | null;
  kind: string;
  decision_maker: boolean;
  linkedin_url: string | null;
  email: string | null;
  twitter_url: string | null;
  has_linkedin: boolean;
  source_url: string | null;
  verified: boolean;
  /** "unconfirmed": the name was not found in the fund's own page text. Such a person is hidden by default and never used for lists or outreach. An older server sends nothing (read as "page"). */
  evidence?: "page" | "unconfirmed";
}
export interface FundProfile extends FundSummary {
  /** `people` is the first 50; the count of the whole team and of its decision makers without a LinkedIn profile come from the server (an older server sends neither). */
  people_total?: number;
  people_without_linkedin?: number;
  /** How many more people were not found on the fund's page (not in `people`, not in people_total). An older server sends nothing. */
  people_unconfirmed?: number;
  linkedin_url: string | null;
  contact_email: string | null;
  twitter_url: string | null;
  source_url: string | null;
  reviewed_at: string | null;
  people: FundPerson[];
}
export interface FundFacets {
  total: number;
  types: Array<{ key: string; label: string; funds: number }>;
  stages: Array<{ key: string; label: string }>;
  sectors: Array<{ key: string; label: string }>;
  cheques: Array<{ key: string; label: string }>;
  cities: Array<{ city: string; funds: number }>;
}
export interface SaveListResult {
  lead_sheet_id: string;
  name: string;
  funds: number;
  added: number;
  duplicates: number;
  linked: number;
  without_linkedin: Array<{ name: string; fund: string }>;
  without_linkedin_total: number;
}

export type PipelineKey = "added" | "contacted" | "replied" | "intro_call" | "partner_meeting" | "term_sheet";
export type Markable = "intro_call" | "partner_meeting" | "term_sheet" | "passed";
export type PipelineState = "reached" | "moved_on" | "waiting" | "ended";
export interface PipelineStage {
  key: PipelineKey;
  label: string;
  hint: string;
  reached: number;
  implied: number;
  moved_on: number | null;
  ended_here: number;
  waiting: number | null;
  step_rate: number | null;
}
export interface PipelineFunnel {
  investors: number;
  funds: number;
  passed: number;
  ended: number;
  stages: PipelineStage[];
}
export interface PipelinePerson {
  lead_id: string;
  person_id: string | null;
  name: string;
  headline: string | null;
  company: string | null;
  fund: { id: string; name: string; slug: string } | null;
  stage: PipelineKey;
  implied: boolean;
  passed: boolean;
  ended: boolean;
}
export interface LeadPipeline {
  lead_id: string;
  fund_id: string;
  stage: PipelineKey;
  implied: boolean;
  passed: boolean;
  ended: boolean;
  history: Array<{ stage: string; at: string; actor_id: string | null; note: string | null }>;
}

const qs = (o: object) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) if (v !== undefined && v !== null && v !== "" && v !== false) p.set(k, v === true ? "1" : Array.isArray(v) ? v.join(",") : String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};
type Env<T> = { success: true; data: T };
const B = "/api/v1/fundraising";

/** A page of the directory: 50 at most. next_offset is where the next page starts (null at the end). */
export interface FundPage { items: FundSummary[]; total: number; next_offset?: number | null }
export const searchFunds = async (f: FundFilters & { limit?: number; offset?: number }, signal?: AbortSignal) =>
  (await apiJson<Env<FundPage>>(`${B}/funds${qs(f)}`, { signal })).data;
/** The people of one fund, 50 at a time (decision makers first). People not found on the fund's page only come with `includeUnconfirmed`, and `total` follows that. */
export const getFundPeoplePage = async (slug: string, offset: number, signal?: AbortSignal, includeUnconfirmed = false) =>
  (await apiJson<Env<{ items: FundPerson[]; total: number; unconfirmed_total?: number; next_offset: number | null }>>(`${B}/funds/${encodeURIComponent(slug)}/people${qs({ limit: 50, offset, include_unconfirmed: includeUnconfirmed })}`, { signal })).data;
export const fundFacets = async (signal?: AbortSignal) => (await apiJson<Env<FundFacets>>(`${B}/funds/facets`, { signal })).data;
export const getFund = async (slug: string, signal?: AbortSignal) => (await apiJson<Env<FundProfile>>(`${B}/funds/${encodeURIComponent(slug)}`, { signal })).data;
export const saveFundsAsList = async (body: { name: string; fund_ids?: string[]; filters?: FundFilters; linkedin_account_id?: string | null }) =>
  (await apiJson<Env<SaveListResult>>(`${B}/funds/save-list`, { method: "POST", body })).data;

export const getPipeline = async (signal?: AbortSignal) => (await apiJson<Env<PipelineFunnel>>(`${B}/pipeline`, { signal })).data;
export const getPipelinePeople = async (q: { stage: PipelineKey; state: PipelineState; limit?: number; offset?: number }, signal?: AbortSignal) =>
  (await apiJson<Env<{ total: number; items: PipelinePerson[]; next_offset?: number | null }>>(`${B}/pipeline/people${qs(q)}`, { signal })).data;
export const getLeadPipeline = async (leadId: string, signal?: AbortSignal) => (await apiJson<Env<LeadPipeline>>(`${B}/pipeline/leads/${encodeURIComponent(leadId)}`, { signal })).data;
export const markInvestorStage = async (leadId: string, stage: Markable, note?: string) =>
  (await apiJson<Env<{ lead_id: string; stage: string }>>(`${B}/pipeline/mark`, { method: "POST", body: { lead_id: leadId, stage, ...(note?.trim() ? { note: note.trim() } : {}) } })).data;
export const undoInvestorMark = async (leadId: string) => (await apiJson<Env<{ lead_id: string }>>(`${B}/pipeline/undo`, { method: "POST", body: { lead_id: leadId } })).data;
