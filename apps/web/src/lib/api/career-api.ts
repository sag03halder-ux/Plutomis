/**
 * Plutomis Career (api-server routes/career, migration 130, flag CAREERS_SUITE). Types of the answers and one function per route.
 * The workspace goes in the x-workspace-id header that apiJson adds; the person is the signed-in user. Every Career record is private to that person.
 * Routes that read LinkedIn use the person's own connected account and its daily safe budget; AI routes use AI credits. Nothing here applies or sends.
 */
import { apiJson } from "./http";

type Env<T> = { success: true; data: T };
const B = "/api/v1/career";

export const STAGES = ["saved", "applied", "screening", "interview", "offer", "rejected", "withdrawn"] as const;
export type Stage = (typeof STAGES)[number];
export const SENIORITIES = ["intern", "entry", "associate", "mid_senior", "director", "executive"] as const;
export type Seniority = (typeof SENIORITIES)[number];
export const JOB_TYPES = ["full_time", "part_time", "contract", "temporary", "internship", "volunteer", "other"] as const;
export type JobType = (typeof JOB_TYPES)[number];
export const WORK_MODES = ["on_site", "hybrid", "remote"] as const;
export type WorkMode = (typeof WORK_MODES)[number];
export const CONTACT_ROLES = ["recruiter", "hiring_manager", "team", "connection", "alumni", "other"] as const;
export type ContactRole = (typeof CONTACT_ROLES)[number];
export const CONTACT_STATUSES = ["to_contact", "contacted", "replied", "not_now"] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];
export const SALARY_STEPS: Record<"USD" | "AUD" | "CAD" | "GBP", number[]> = {
  USD: [40, 60, 80, 100, 120, 140, 160, 180, 200],
  AUD: [40, 60, 80, 100, 120, 140, 160, 180, 200],
  CAD: [40, 60, 80, 100, 120, 140, 160, 180, 200],
  GBP: [20, 30, 40, 50, 60, 70, 80, 90, 100],
};

export interface LinkedInRef { id: string; label: string }

export interface JobFilters {
  keywords: string;
  locations?: LinkedInRef[];
  posted_within_days?: 1 | 7 | 30;
  sort?: "relevance" | "date";
  seniority?: Seniority[];
  job_types?: JobType[];
  work_modes?: WorkMode[];
  companies?: LinkedInRef[];
  easy_apply?: boolean;
  under_10_applicants?: boolean;
  in_your_network?: boolean;
  min_salary?: { currency: "USD" | "AUD" | "CAD" | "GBP"; value: number };
}

export interface JobCard {
  linkedin_job_id: string;
  title: string;
  company_name: string | null;
  company_linkedin_id: string | null;
  location: string | null;
  url: string;
  posted_at: string | null;
  application_id: string | null;
  application_stage: Stage | null;
}

export interface JobView extends JobCard {
  id: string;
  applicants: number | null;
  description: string | null;
  company_about: string | null;
  company_size: number | null;
  company_industry: string | null;
  source: "search" | "alert" | "manual";
  alert_new: boolean;
}

export interface SavedSearch {
  id: string;
  name: string;
  filters: JobFilters;
  summary: string;
  alert_enabled: boolean;
  alert_last_run_at: string | null;
  alert_last_status: string | null;
  alert_last_new: number;
  created_at: string | null;
}

export interface OwnLinkedIn {
  name: string | null;
  headline: string | null;
  about: string | null;
  location: string | null;
  open_to_work: boolean | null;
  experience: { title: string; company: string | null; current: boolean; description: string | null; start: string | null; end: string | null }[];
  education: { school: string; degree: string | null; field: string | null }[];
  skills: string[];
  certifications: string[];
  languages: string[];
}

export interface CareerProfile {
  target_titles: string[];
  target_locations: string[];
  seniority: Seniority[];
  work_modes: WorkMode[];
  min_salary: number | null;
  salary_currency: string | null;
  resume_text: string;
  highlights: string;
  linkedin: OwnLinkedIn | null;
  linkedin_read_at: string | null;
  updated_at: string | null;
}

export interface Completeness { done: number; total: number; steps: { key: "targets" | "resume" | "linkedin"; done: boolean; label: string }[] }

export interface ProfileAnswer {
  profile: CareerProfile;
  completeness: Completeness;
  account: { connected: boolean; name: string | null; calls_left_today: number };
}

export type ProfilePatch = Partial<Pick<CareerProfile, "target_titles" | "target_locations" | "seniority" | "work_modes" | "min_salary" | "salary_currency" | "resume_text" | "highlights">>;

export interface Application {
  id: string;
  job_id: string | null;
  linkedin_job_id: string | null;
  title: string;
  company_name: string;
  company_linkedin_id: string | null;
  location: string | null;
  url: string | null;
  stage: Stage;
  stage_at: string | null;
  applied_at: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  next_step: string | null;
  reminder_at: string | null;
  reminder_due: boolean;
  notes: string | null;
  fit_score: number | null;
  contacts: number;
  created_at: string;
  updated_at: string;
}

export interface ApplicationList { items: Application[]; counts: Record<Stage, number>; total: number }

export interface ApplicationPatch {
  title?: string;
  company_name?: string;
  location?: string | null;
  url?: string | null;
  description?: string | null;
  stage?: Stage;
  applied_at?: string | null;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_currency?: string | null;
  next_step?: string | null;
  reminder_at?: string | null;
  notes?: string | null;
}

export type NewApplication =
  | { linkedin_job_id: string; stage?: Stage }
  | { title: string; company_name: string; location?: string | null; url?: string | null; description?: string | null; stage?: Stage };

export interface Contact {
  id: string;
  application_id: string;
  role: ContactRole;
  name: string;
  headline: string | null;
  profile_url: string | null;
  provider_id: string;
  network_distance: number | null;
  why: string | null;
  status: ContactStatus;
  note_draft: { note: string; message: string } | null;
  lead_sheet_id: string | null;
  created_at: string;
}

export interface FitDoc { score: number; verdict: string; strengths: string[]; gaps: string[]; advice: string[] }
export interface TailorDoc { summary: string; bullets: { original: string; suggested: string; why: string }[]; keywords: string[]; warnings: string[] }
export interface CoverLetterDoc { subject: string; letter: string }
export interface PrepQuestion { question: string; why_they_ask: string; how_to_answer: string }
export interface InterviewPrepDoc { role_questions: PrepQuestion[]; behavioral_questions: PrepQuestion[]; company_questions: PrepQuestion[]; questions_to_ask: string[]; prepare: string[] }
export interface ProfileTipsDoc { headlines: string[]; about: string; skills_to_add: string[]; tips: string[] }

export type AiKind = "fit" | "tailor" | "cover_letter" | "interview_prep";
export interface CareerDocument<T = Record<string, unknown>> { id: string; kind: AiKind | "profile_tips" | "keywords"; application_id: string | null; body: T; created_at: string }

export interface TimelineEvent { id: string; kind: "created" | "stage" | "note" | "document" | "contact"; from_stage: Stage | null; to_stage: Stage | null; body: string | null; created_at: string | null }

export interface ApplicationDetail {
  application: Application;
  job: (JobView & { description: string | null }) | null;
  description: string | null;
  company_about: string | null;
  events: TimelineEvent[];
  contacts: Contact[];
  /** `keywords` is the last keyword check (POST /match keeps it). */
  documents: Partial<{ keywords: CareerDocument<KeywordCheck>; fit: CareerDocument<FitDoc>; tailor: CareerDocument<TailorDoc>; cover_letter: CareerDocument<CoverLetterDoc>; interview_prep: CareerDocument<InterviewPrepDoc> }>;
}

export interface KeywordCheck {
  score: number;
  matched: string[];
  missing: string[];
  required_missing: string[];
  terms_checked: number;
  years_asked: number | null;
  title_overlap: number;
  notes: string[];
  usable: boolean;
}

export interface HomeSummary {
  counts: Record<Stage, number>;
  total: number;
  applied_this_week: number;
  response_rate: number | null;
  due: Application[];
  upcoming: Application[];
  interviews: Application[];
  profile: Completeness;
  targets: string[];
  searches: { total: number; alerts_on: number };
  new_jobs: { items: JobView[]; total: number };
}

export interface ProfileTips { checks: string[]; has_linkedin: boolean; latest: CareerDocument<ProfileTipsDoc> | null }
export interface PeopleResult { contacts: Contact[]; found: number; searches: number; stopped: string | null }
export interface ListResult { lead_sheet_id: string; name: string; added: number; without_profile: number }

const get = async <T>(path: string, signal?: AbortSignal) => (await apiJson<Env<T>>(`${B}${path}`, { signal })).data;
const send = async <T>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown) => (await apiJson<Env<T>>(`${B}${path}`, { method, body })).data;
const e = encodeURIComponent;

export const careerApi = {
  status: (signal?: AbortSignal) => get<{ enabled: boolean }>("/status", signal),
  home: (signal?: AbortSignal) => get<HomeSummary>("/home", signal),
  profile: (signal?: AbortSignal) => get<ProfileAnswer>("/profile", signal),
  saveProfile: (patch: ProfilePatch) => send<ProfileAnswer>("PUT", "/profile", patch),
  readLinkedIn: () => send<ProfileAnswer>("POST", "/profile/linkedin"),
  profileTips: (signal?: AbortSignal) => get<ProfileTips>("/profile/tips", signal),
  writeProfileTips: () => send<ProfileTips>("POST", "/profile/tips"),

  lookup: (type: "location" | "company", q: string, signal?: AbortSignal) => get<{ items: LinkedInRef[] }>(`/lookup?type=${type}&q=${e(q)}`, signal),
  searchJobs: (filters: JobFilters, cursor?: string | null) => send<{ items: JobCard[]; next_cursor: string | null }>("POST", "/jobs/search", { filters, ...(cursor ? { cursor } : {}) }),
  alertJobs: (signal?: AbortSignal) => get<{ items: JobView[]; total: number }>("/jobs/alerts", signal),
  job: (linkedinJobId: string, signal?: AbortSignal) => get<JobView>(`/jobs/${e(linkedinJobId)}`, signal),
  markJob: (id: string, p: { seen?: boolean; dismissed?: boolean }) => send<{ id: string; seen: boolean; dismissed: boolean }>("PATCH", `/jobs/${e(id)}`, p),

  searches: (signal?: AbortSignal) => get<{ items: SavedSearch[] }>("/searches", signal),
  createSearch: (b: { name?: string | null; filters: JobFilters; alert_enabled?: boolean }) => send<SavedSearch>("POST", "/searches", b),
  patchSearch: (id: string, p: { name?: string; filters?: JobFilters; alert_enabled?: boolean }) => send<SavedSearch>("PATCH", `/searches/${e(id)}`, p),
  deleteSearch: (id: string) => send<{ deleted: true }>("DELETE", `/searches/${e(id)}`),

  applications: (stage?: Stage, signal?: AbortSignal) => get<ApplicationList>(`/applications${stage ? `?stage=${stage}` : ""}`, signal),
  createApplication: (b: NewApplication) => send<{ created: boolean; application: Application }>("POST", "/applications", b),
  application: (id: string, signal?: AbortSignal) => get<ApplicationDetail>(`/applications/${e(id)}`, signal),
  patchApplication: (id: string, p: ApplicationPatch) => send<Application>("PATCH", `/applications/${e(id)}`, p),
  deleteApplication: (id: string) => send<{ deleted: true }>("DELETE", `/applications/${e(id)}`),
  addNote: (id: string, body: string) => send<{ ok: true }>("POST", `/applications/${e(id)}/notes`, { body }),
  match: (id: string) => send<KeywordCheck>("POST", `/applications/${e(id)}/match`),
  writeAi: <T>(id: string, kind: AiKind) => send<CareerDocument<T>>("POST", `/applications/${e(id)}/ai/${kind}`),
  /** The latest AI document of that kind as a PRIVATE doc on the Docs page (`text`: the edited cover letter). Opens at /docs/<doc_id>. */
  saveToDocs: (id: string, kind: AiKind, text?: string | null) => send<{ doc_id: string; title: string }>("POST", `/applications/${e(id)}/docs/${kind}`, text ? { text } : {}),
  findPeople: (id: string) => send<PeopleResult>("POST", `/applications/${e(id)}/people`),
  saveList: (id: string, contactIds: string[], name?: string | null) => send<ListResult>("POST", `/applications/${e(id)}/list`, { contact_ids: contactIds, ...(name ? { name } : {}) }),

  patchContact: (id: string, p: { status?: ContactStatus; role?: ContactRole }) => send<Contact>("PATCH", `/contacts/${e(id)}`, p),
  deleteContact: (id: string) => send<{ deleted: true }>("DELETE", `/contacts/${e(id)}`),
  writeNote: (id: string) => send<Contact>("POST", `/contacts/${e(id)}/note`),
  /** Send the SAVED note of one person as a LinkedIn connection request from the person's own account (one person per call; the server sends the saved text, never the request's). */
  sendNote: (id: string) => send<{ sent: true; contact: Contact }>("POST", `/contacts/${e(id)}/send-note`),
};
