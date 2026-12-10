/**
 * Plutomis Recruit (api-server routes/recruit, flag RECRUITER_SUITE). The workspace goes in the x-workspace-id header that apiJson adds.
 * A 404 on any route but /status means the suite is off for the workspace (see isRecruitOff).
 */
import { ApiError, apiJson } from "./http";

const B = "/api/v1/recruit";

export const STAGES = ["sourced", "contacted", "replied", "screening", "interview", "offer", "hired", "rejected"] as const;
/** Agency mode's own stages (see recruit-agency-api.ts). An in-house workspace never sees them. */
export const AGENCY_ONLY_STAGES = ["submitted", "client_interview", "placed", "client_rejected"] as const;
export type Stage = (typeof STAGES)[number] | (typeof AGENCY_ONLY_STAGES)[number];
export const REJECTION_REASONS = ["not_a_fit", "skills", "experience", "location", "salary", "no_reply", "declined", "withdrew", "hired_elsewhere", "other"] as const;
/** Why a client said no (agency mode). Shares the codes it has in common with the in-house reasons. */
export const CLIENT_REJECTION_REASONS = ["not_a_fit", "skills", "experience", "salary", "culture", "location", "notice_period", "position_filled", "other"] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number] | (typeof CLIENT_REJECTION_REASONS)[number];
export type SearchApi = "classic" | "sales_navigator" | "recruiter";
export type JobStatus = "draft" | "open" | "paused" | "closed";
export type Workplace = "on_site" | "hybrid" | "remote";
export type EmploymentType = "full_time" | "part_time" | "contract" | "temporary" | "internship";
export type JobSeniority = "entry" | "associate" | "mid_senior" | "director" | "executive";
export type Seniority = "entry" | "senior" | "manager" | "director" | "vp" | "cxo" | "owner";
export type FitTier = "strong" | "good" | "weak" | "unknown";

export interface LocationRef { id: string; title?: string | null }

export interface SearchCriteria {
  keywords?: string | null;
  titles?: string[];
  skills?: string[];
  required_skills?: string[];
  locations?: LocationRef[];
  min_years?: number | null;
  max_years?: number | null;
  seniority?: Seniority[];
  open_to_work?: boolean;
  exclude_companies?: string[];
  hide_viewed_days?: number | null;
}

export interface Job {
  id: string;
  title: string;
  status: JobStatus;
  location_text: string | null;
  locations: Array<{ id: string; title: string | null }>;
  workplace: Workplace | null;
  employment_type: EmploymentType | null;
  seniority: JobSeniority | null;
  min_years: number | null;
  max_years: number | null;
  description: string | null;
  must_haves: string[];
  nice_to_haves: string[];
  salary: { min: number | null; max: number | null; currency: string | null; period: string | null } | null;
  hiring_manager: { id: string | null; name: string | null } | null;
  linkedin_account_id: string | null;
  lead_sheet_id: string | null;
  meeting_type_id: string | null;
  search: SearchCriteria | null;
  linkedin: { job_id: string | null; project_id: string | null; status: "draft" | "published" | "closed" | "checkpoint" | null; publish_options: any; applicants_synced_at: string | null };
  counts: Partial<Record<Stage, number>>;
  total: number;
  created_at: string | null;
  updated_at: string | null;
  starting_criteria?: SearchCriteria;
  /** agency mode only */
  client?: { id: string; name: string } | null;
}

export type JobInput = Partial<{
  title: string;
  status: JobStatus;
  location_text: string | null;
  locations: LocationRef[];
  workplace: Workplace | null;
  employment_type: EmploymentType | null;
  seniority: JobSeniority | null;
  min_years: number | null;
  max_years: number | null;
  description: string | null;
  must_haves: string[];
  nice_to_haves: string[];
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  salary_period: "year" | "month" | "hour" | null;
  hiring_manager_id: string | null;
  hiring_manager_name: string | null;
  linkedin_account_id: string | null;
  meeting_type_id: string | null;
  client_id: string | null;
}>;

export interface Fit {
  score: number;
  tier: FitTier;
  met: Array<{ requirement: string; where: string }>;
  missing: string[];
  nice_met: string[];
  flags: string[];
  years: number | null;
  line: string;
  judged: number;
  ai_line?: string | null;
  ai_at?: string | null;
}

export interface Candidate {
  id: string;
  job_id: string;
  lead_id: string | null;
  profile_id: string | null;
  name: string;
  headline: string | null;
  location: string | null;
  current_title: string | null;
  current_company: string | null;
  profile_url: string | null;
  picture_url: string | null;
  source: string;
  open_to_work: boolean;
  stage: Stage;
  stage_auto: boolean;
  stored_stage: Stage;
  rejection_reason: RejectionReason | null;
  tags: string[];
  fit: Fit | null;
  lead_status: string | null;
  stage_at: string | null;
  created_at: string | null;
}

export interface CandidateDetail extends Candidate {
  profile: { summary: string; skills: string[]; positions: Array<{ title: string; company: string; current: boolean; start: number | null; end: number | null }>; education: string[] } | null;
  history: Array<{ from: Stage | null; to: Stage; rejection_reason: RejectionReason | null; actor_id: string | null; at: string | null }>;
  notes: Array<{ id: string; author_id: string | null; body: string; at: string | null }>;
  other_jobs: Array<{ job_id: string; title: string }>;
}

export interface SearchPerson {
  profile_id: string;
  public_id: string | null;
  name: string;
  headline: string;
  location: string;
  current_title: string;
  current_company: string;
  profile_url: string | null;
  picture_url: string | null;
  open_to_work: boolean;
  skills: string[];
  fit: Fit;
  in_this_job: boolean;
  in_other_jobs: number;
  /** agency mode only: the talent pool's owner of this person (null when they are not in the pool yet) */
  pool?: { person_id: string; owner_id: string | null; last_touched_at: string | null } | null;
}

/** agency mode only: people a colleague already owned when they were added */
export interface OwnedByOthers { person_id: string; name: string | null; owner_id: string | null; last_touched_at: string | null }

export interface SearchResult { api: SearchApi; items: SearchPerson[]; cursor: string | null; total: number | null; unused: string[]; calls_left: number }

export interface Account {
  id: string;
  name: string;
  type: SearchApi;
  status: string | null;
  picture_url: string | null;
  searches: SearchApi[];
  default_search: SearchApi;
  inmail_balance: number | null;
  calls_left: number | null;
}

export interface CandidateList { items: Candidate[]; total: number; counts: Partial<Record<Stage, number>>; next_offset: number | null }

const qs = (o: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};
const data = async <T>(p: Promise<{ success: true; data: T }>) => (await p).data;

/** The suite being off answers 404 on every route except /status: the page shows a calm message instead of an error. */
export const isRecruitOff = (e: unknown) => e instanceof ApiError && e.status === 404 && e.code === "not_found" && e.message === "Not found";

export const recruitApi = {
  status: (signal?: AbortSignal) => data(apiJson<{ success: true; data: { enabled: boolean } }>(`${B}/status`, { signal })),
  accounts: (budget = false, signal?: AbortSignal) => data(apiJson<{ success: true; data: Account[] }>(`${B}/accounts${budget ? "?budget=1" : ""}`, { signal })),
  jobs: (status?: JobStatus, signal?: AbortSignal, clientId?: string) => data(apiJson<{ success: true; data: Job[] }>(`${B}/jobs${qs({ status, client_id: clientId })}`, { signal })),
  job: (id: string, signal?: AbortSignal) => data(apiJson<{ success: true; data: Job }>(`${B}/jobs/${encodeURIComponent(id)}`, { signal })),
  createJob: (body: JobInput) => data(apiJson<{ success: true; data: Job }>(`${B}/jobs`, { method: "POST", body })),
  updateJob: (id: string, body: JobInput) => data(apiJson<{ success: true; data: Job }>(`${B}/jobs/${encodeURIComponent(id)}`, { method: "PATCH", body })),
  deleteJob: (id: string) => data(apiJson<{ success: true; data: { deleted: true; lead_sheet_id: string | null } }>(`${B}/jobs/${encodeURIComponent(id)}`, { method: "DELETE" })),
  search: (id: string, body: { criteria: SearchCriteria; api?: SearchApi; cursor?: string | null }) => data(apiJson<{ success: true; data: SearchResult }>(`${B}/jobs/${encodeURIComponent(id)}/search`, { method: "POST", body })),
  candidates: (id: string, f: { stage?: Stage; q?: string; tier?: FitTier; tag?: string; sort?: "fit" | "newest" | "name"; limit?: number; offset?: number } = {}, signal?: AbortSignal) =>
    data(apiJson<{ success: true; data: CandidateList }>(`${B}/jobs/${encodeURIComponent(id)}/candidates${qs(f)}`, { signal })),
  addCandidates: (id: string, people: Array<SearchPerson & { source_api: SearchApi | "manual" }>) =>
    data(apiJson<{ success: true; data: { added: number; already_in_job: number; invalid: number; total: number; owned_by_others?: OwnedByOthers[] } }>(`${B}/jobs/${encodeURIComponent(id)}/candidates`, { method: "POST", body: { people } })),
  bulk: (id: string, body: { ids: string[]; stage?: Stage; rejection_reason?: RejectionReason | null; add_tags?: string[]; remove_tags?: string[]; remove?: true }) =>
    data(apiJson<{ success: true; data: { changed: number; not_found: number } }>(`${B}/jobs/${encodeURIComponent(id)}/candidates/bulk`, { method: "POST", body })),
  prepareLinkedIn: (id: string, company_name: string) => data(apiJson<{ success: true; data: Job }>(`${B}/jobs/${encodeURIComponent(id)}/linkedin/prepare`, { method: "POST", body: { company_name } })),
  publishLinkedIn: (id: string) => data(apiJson<{ success: true; data: Job & { checkpoint: boolean } }>(`${B}/jobs/${encodeURIComponent(id)}/linkedin/publish`, { method: "POST", body: {} })),
  closeLinkedIn: (id: string) => data(apiJson<{ success: true; data: Job }>(`${B}/jobs/${encodeURIComponent(id)}/linkedin/close`, { method: "POST", body: {} })),
  importApplicants: (id: string) => data(apiJson<{ success: true; data: { found: number; added: number; already_in_job: number; invalid: number; more: boolean } }>(`${B}/jobs/${encodeURIComponent(id)}/applicants/import`, { method: "POST", body: {} })),
  candidate: (id: string, signal?: AbortSignal) => data(apiJson<{ success: true; data: CandidateDetail }>(`${B}/candidates/${encodeURIComponent(id)}`, { signal })),
  patchCandidate: (id: string, body: { stage?: Stage; rejection_reason?: RejectionReason | null; tags?: string[] }) => data(apiJson<{ success: true; data: CandidateDetail }>(`${B}/candidates/${encodeURIComponent(id)}`, { method: "PATCH", body })),
  refreshCandidate: (id: string) => data(apiJson<{ success: true; data: CandidateDetail }>(`${B}/candidates/${encodeURIComponent(id)}/refresh`, { method: "POST", body: {} })),
  explainCandidate: (id: string) => data(apiJson<{ success: true; data: { line: string; credits: number } }>(`${B}/candidates/${encodeURIComponent(id)}/explain`, { method: "POST", body: {} })),
  addNote: (id: string, body: string) => data(apiJson<{ success: true; data: { id: string; body: string; at: string } }>(`${B}/candidates/${encodeURIComponent(id)}/notes`, { method: "POST", body: { body } })),
  deleteNote: (id: string, noteId: string) => data(apiJson<{ success: true; data: { deleted: true } }>(`${B}/candidates/${encodeURIComponent(id)}/notes/${encodeURIComponent(noteId)}`, { method: "DELETE" })),
};
