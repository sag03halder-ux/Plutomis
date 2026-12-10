/**
 * Plutomis Recruit, agency mode (api-server routes/recruit/agency.ts, migration 121). Only reachable with the Recruit suite on for the workspace; every
 * route but /settings answers 409 agency_mode_off while agency mode is off (see isAgencyOff). The workspace goes in the x-workspace-id header.
 * The client's public page (/shortlist/<token>) uses getPublicShortlist / sendPublicFeedback: no login, no cookies, no workspace header.
 */
import { API_URL } from "../auth-api";
import { ApiError, apiJson } from "./http";
import type { OwnedByOthers, Stage } from "./recruit-api";

const B = "/api/v1/recruit";
const P = "/api/v1/public/recruit-shortlist";
type Env<T> = { success: true; data: T };
const data = async <T>(p: Promise<Env<T>>) => (await p).data;
const enc = encodeURIComponent;
const qs = (o: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "" && v !== false) p.set(k, v === true ? "1" : String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const isAgencyOff = (e: unknown) => e instanceof ApiError && e.status === 409 && e.code === "agency_mode_off";

export interface RecruitSettings { agency_mode: boolean; can_change: boolean; updated_at: string | null; pool_added?: number }

// ---- clients
export type ClientStatus = "prospect" | "active" | "paused" | "inactive";
export type FeeType = "percent" | "fixed";
export interface Contact { name: string; title: string | null; email: string | null; phone: string | null }
export interface Client {
  id: string;
  name: string;
  website: string | null;
  domain: string | null;
  linkedin_company_id: string | null;
  status: ClientStatus;
  contacts: Contact[];
  fee: { type: FeeType | null; percent: number | null; fixed: number | null; currency: string | null };
  guarantee_days: number | null;
  notes: string | null;
  owner_id: string | null;
  last_touched_at: string | null;
  last_touched_by: string | null;
  jobs: { total: number; open: number };
  placements: number;
  created_at: string | null;
  updated_at: string | null;
}
export type ClientInput = Partial<{
  name: string; website: string | null; linkedin_company_id: string | null; status: ClientStatus; contacts: Array<Partial<Contact>>; fee_type: FeeType | null; fee_percent: number | null;
  fee_fixed: number | null; fee_currency: string | null; guarantee_days: number | null; notes: string | null; owner_id: string | null;
}>;
export interface SimilarClient { id: string; name: string; owner_id: string | null; last_touched_at: string | null; match: "name" | "website" | "linkedin" }

// ---- pool
export interface PoolPerson {
  id: string; name: string; headline: string | null; location: string | null; current_title: string | null; current_company: string | null; profile_url: string | null; picture_url: string | null;
  open_to_work: boolean; skills: string[]; owner_id: string | null; last_touched_at: string | null; last_touched_by: string | null;
  jobs: Array<{ job_id: string; title: string; stage: Stage; candidate_id: string }>; created_at: string | null; in_job?: boolean;
}
export interface PoolPage { items: PoolPerson[]; total: number; next_offset: number | null }
export interface AddResult { added: number; already_in_job: number; invalid: number; total: number; not_found?: number; owned_by_others?: OwnedByOthers[] }

// ---- shortlists
export const SHAREABLE_FIELDS = ["headline", "current_role", "location", "years", "note", "fit", "skills"] as const;
export type ShareField = (typeof SHAREABLE_FIELDS)[number];
export type Feedback = "interested" | "not_interested" | "question";
export type LinkStatus = "active" | "expired" | "revoked";
export interface ShareLink { id: string; status: LinkStatus; expires_at: string | null; revoked_at: string | null; view_count: number; last_viewed_at: string | null; created_at: string | null }
export interface ShortlistSummary {
  id: string; job_id: string; client_id: string | null; title: string; intro: string | null; hide_names: boolean; fields: ShareField[]; created_at: string | null; updated_at: string | null;
  candidates: number; feedback: { interested: number; not_interested: number; question: number; name_requests: number }; link: ShareLink | null;
}
export interface ShortlistItem {
  id: string;
  candidate: { id: string; name: string; headline: string | null; location: string | null; current_title: string | null; current_company: string | null; picture_url: string | null; stage: Stage; stage_label: string; fit_score: number | null; fit_tier: string | null };
  note: string | null; note_ai_at: string | null; fields: ShareField[] | null; name_revealed: boolean; name_requested_at: string | null;
  feedback: Feedback | null; feedback_comment: string | null; feedback_at: string | null; position: number;
}
export interface Shortlist extends Omit<ShortlistSummary, "candidates" | "feedback" | "link"> { items: ShortlistItem[]; links: ShareLink[] }

export interface PublicCandidate {
  item_id: string; label: string; name: string | null; name_hidden: boolean; name_requested: boolean;
  headline?: string | null; current_role?: string | null; location?: string | null; years?: number | null; note?: string | null;
  fit?: { summary: string | null; matches: string[] } | null; skills?: string[]; feedback: Feedback | null; feedback_comment: string | null;
}
export interface PublicShortlist { title: string; intro: string | null; agency: string | null; client: string | null; job: { title: string; location: string | null; workplace: string | null }; hide_names: boolean; candidates: PublicCandidate[] }

// ---- placements
export type InvoiceStatus = "not_sent" | "sent" | "paid";
export interface Placement {
  id: string; candidate_id: string; candidate_name: string | null; job_id: string; job_title: string | null; client_id: string | null; client_name: string | null; recruiter_id: string | null;
  start_date: string; salary: number | null; currency: string | null; fee_amount: number | null; fee_edited: boolean; fee_from_terms: number | null; guarantee_end: string | null;
  in_guarantee: boolean; invoice_status: InvoiceStatus; notes: string | null; created_at: string | null;
}
export type PlacementInput = Partial<{ start_date: string; salary: number | null; currency: string | null; fee_amount: number | null; guarantee_end: string | null; invoice_status: InvoiceStatus; recruiter_id: string | null; notes: string | null }>;
export type Money = Record<string, number>;
export interface RevenueSummary {
  totals: { placements: number; fees: Money; unpaid: Money; paid: Money };
  by_month: Array<{ month: string; placements: number; fees: Money }>;
  by_client: Array<{ client_id: string | null; name: string; placements: number; fees: Money }>;
  by_recruiter: Array<{ recruiter_id: string | null; placements: number; fees: Money }>;
}
export interface CandidateAgency {
  person: PoolPerson | null;
  client_id: string | null;
  shortlists: Array<{ shortlist_id: string; title: string; feedback: Feedback | null; comment: string | null; at: string | null; name_requested: boolean }>;
  placement: Placement | null;
}

// ---- contact details (one set per person: shared by every job they are in and their talent pool entry)
export type ContactSource = "manual" | "linkedin" | "csv" | "reply";
export interface ContactEntry { value: string; source: ContactSource; primary: boolean; at: string | null; by: string | null }
export interface Contacts { emails: ContactEntry[]; phones: ContactEntry[]; removed: { at: string; by: string | null } | null; can_edit: boolean; can_remove: boolean; leads: number }
export type ContactsInput = { emails?: Array<{ value: string; primary?: boolean }>; phones?: Array<{ value: string; primary?: boolean }> };
export type ContactOwner = { kind: "candidates" | "pool"; id: string };

// ---- business development
export interface HiringPerson { profile_id: string | null; lead_id: string | null; name: string; headline: string | null; location: string | null; profile_url: string | null; picture_url: string | null }
export interface HiringRole { title: string; url: string | null; posted_at: string | null; location: string | null }
export interface HiringCompany {
  key: string; name: string; linkedin_company_id: string | null; website: string | null; industry: string | null; headcount: number | null; roles: HiringRole[]; people: HiringPerson[];
  client: { id: string; name: string; owner_id: string | null; status: string } | null; source: "daily_leads" | "linkedin";
}

export const agencyApi = {
  settings: (signal?: AbortSignal) => data(apiJson<Env<RecruitSettings>>(`${B}/settings`, { signal })),
  setAgencyMode: (on: boolean) => data(apiJson<Env<RecruitSettings>>(`${B}/settings`, { method: "PATCH", body: { agency_mode: on } })),

  clients: (f: { q?: string; status?: ClientStatus; owner_id?: string } = {}, signal?: AbortSignal) => data(apiJson<Env<Client[]>>(`${B}/clients${qs(f)}`, { signal })),
  client: (id: string, signal?: AbortSignal) => data(apiJson<Env<Client>>(`${B}/clients/${enc(id)}`, { signal })),
  checkClient: (f: { name?: string; website?: string; linkedin_company_id?: string; exclude?: string }, signal?: AbortSignal) => data(apiJson<Env<{ similar: SimilarClient[] }>>(`${B}/clients/check${qs(f)}`, { signal })),
  createClient: (body: ClientInput) => data(apiJson<Env<{ client: Client; similar: SimilarClient[] }>>(`${B}/clients`, { method: "POST", body })),
  updateClient: (id: string, body: ClientInput) => data(apiJson<Env<{ client: Client; similar: SimilarClient[] }>>(`${B}/clients/${enc(id)}`, { method: "PATCH", body })),
  deleteClient: (id: string) => data(apiJson<Env<{ deleted: true; jobs_unlinked: number }>>(`${B}/clients/${enc(id)}`, { method: "DELETE" })),

  pool: (f: { q?: string; owner_id?: string; in_jobs?: "any" | "none" | "some"; open_to_work?: boolean; not_in_job?: string; limit?: number; offset?: number } = {}, signal?: AbortSignal) =>
    data(apiJson<Env<PoolPage>>(`${B}/pool${qs({ ...f, open_to_work: f.open_to_work ? "1" : undefined })}`, { signal })),
  poolPerson: (id: string, signal?: AbortSignal) => data(apiJson<Env<PoolPerson>>(`${B}/pool/${enc(id)}`, { signal })),
  reassignPerson: (id: string, owner_id: string | null) => data(apiJson<Env<PoolPerson>>(`${B}/pool/${enc(id)}`, { method: "PATCH", body: { owner_id } })),
  addPoolToJob: (jobId: string, person_ids: string[]) => data(apiJson<Env<AddResult>>(`${B}/jobs/${enc(jobId)}/pool`, { method: "POST", body: { person_ids } })),

  shortlists: (jobId: string, signal?: AbortSignal) => data(apiJson<Env<ShortlistSummary[]>>(`${B}/jobs/${enc(jobId)}/shortlists`, { signal })),
  createShortlist: (jobId: string, body: { title?: string; intro?: string | null; hide_names?: boolean; fields?: ShareField[]; candidate_ids?: string[] }) => data(apiJson<Env<Shortlist>>(`${B}/jobs/${enc(jobId)}/shortlists`, { method: "POST", body })),
  shortlist: (id: string, signal?: AbortSignal) => data(apiJson<Env<Shortlist>>(`${B}/shortlists/${enc(id)}`, { signal })),
  preview: (id: string, signal?: AbortSignal) => data(apiJson<Env<PublicShortlist>>(`${B}/shortlists/${enc(id)}/preview`, { signal })),
  updateShortlist: (id: string, body: { title?: string; intro?: string | null; hide_names?: boolean; fields?: ShareField[] }) => data(apiJson<Env<Shortlist>>(`${B}/shortlists/${enc(id)}`, { method: "PATCH", body })),
  deleteShortlist: (id: string) => data(apiJson<Env<{ deleted: true }>>(`${B}/shortlists/${enc(id)}`, { method: "DELETE" })),
  addItems: (id: string, candidate_ids: string[]) => data(apiJson<Env<{ added: number; already: number; not_found: number }>>(`${B}/shortlists/${enc(id)}/items`, { method: "POST", body: { candidate_ids } })),
  updateItem: (id: string, itemId: string, body: { note?: string | null; fields?: ShareField[] | null; name_revealed?: boolean; position?: number }) => data(apiJson<Env<Shortlist>>(`${B}/shortlists/${enc(id)}/items/${enc(itemId)}`, { method: "PATCH", body })),
  removeItem: (id: string, itemId: string) => data(apiJson<Env<Shortlist>>(`${B}/shortlists/${enc(id)}/items/${enc(itemId)}`, { method: "DELETE" })),
  draftNote: (id: string, itemId: string) => data(apiJson<Env<{ draft: string; credits: number }>>(`${B}/shortlists/${enc(id)}/items/${enc(itemId)}/draft-note`, { method: "POST", body: {} })),
  createLink: (id: string, expires_in_days?: number) => data(apiJson<Env<{ link: ShareLink; token: string; path: string; moved_to_submitted: number }>>(`${B}/shortlists/${enc(id)}/links`, { method: "POST", body: expires_in_days ? { expires_in_days } : {} })),
  updateLink: (linkId: string, expires_in_days: number) => data(apiJson<Env<ShareLink>>(`${B}/share-links/${enc(linkId)}`, { method: "PATCH", body: { expires_in_days } })),
  revokeLink: (linkId: string) => data(apiJson<Env<ShareLink>>(`${B}/share-links/${enc(linkId)}/revoke`, { method: "POST", body: {} })),

  candidateAgency: (id: string, signal?: AbortSignal) => data(apiJson<Env<CandidateAgency>>(`${B}/candidates/${enc(id)}/agency`, { signal })),
  savePlacement: (candidateId: string, body: PlacementInput) => data(apiJson<Env<Placement>>(`${B}/candidates/${enc(candidateId)}/placement`, { method: "PUT", body })),
  placements: (f: { from?: string; to?: string; client_id?: string; recruiter_id?: string; invoice_status?: InvoiceStatus } = {}, signal?: AbortSignal) => data(apiJson<Env<Placement[]>>(`${B}/placements${qs(f)}`, { signal })),
  summary: (f: { from?: string; to?: string } = {}, signal?: AbortSignal) => data(apiJson<Env<RevenueSummary>>(`${B}/placements/summary${qs(f)}`, { signal })),
  patchPlacement: (id: string, body: { invoice_status?: InvoiceStatus; notes?: string | null; recruiter_id?: string | null }) => data(apiJson<Env<Placement>>(`${B}/placements/${enc(id)}`, { method: "PATCH", body })),
  deletePlacement: (id: string) => data(apiJson<Env<{ deleted: true }>>(`${B}/placements/${enc(id)}`, { method: "DELETE" })),

  contacts: (o: ContactOwner, signal?: AbortSignal) => data(apiJson<Env<Contacts>>(`${B}/${o.kind}/${enc(o.id)}/contacts`, { signal })),
  setContacts: (o: ContactOwner, body: ContactsInput) => data(apiJson<Env<Contacts>>(`${B}/${o.kind}/${enc(o.id)}/contacts`, { method: "PUT", body })),
  removeContacts: (o: ContactOwner) => data(apiJson<Env<Contacts>>(`${B}/${o.kind}/${enc(o.id)}/contacts/remove`, { method: "POST", body: {} })),

  hiringFromLeads: (f: { q?: string; days?: number } = {}, signal?: AbortSignal) => data(apiJson<Env<{ companies: HiringCompany[]; sheets: number; days: number }>>(`${B}/bd/daily-leads${qs(f)}`, { signal })),
  searchJobs: (body: { keywords: string; account_id: string; location_ids?: string[]; posted_within_days?: number | null; cursor?: string | null }) => data(apiJson<Env<{ companies: HiringCompany[]; cursor: string | null; calls_left: number }>>(`${B}/bd/jobs-search`, { method: "POST", body })),
  hiringManagers: (body: { company_id: string; account_id: string; keywords?: string | null }) => data(apiJson<Env<{ people: HiringPerson[]; calls_left: number }>>(`${B}/bd/hiring-managers`, { method: "POST", body })),
  saveList: (body: { name: string; people: HiringPerson[]; linkedin_account_id?: string | null }) => data(apiJson<Env<{ lead_sheet_id: string; name: string; added: number }>>(`${B}/bd/lists`, { method: "POST", body })),
};

// ---- the client's side (no login, no cookies, no workspace)
export class PublicShortlistError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.name = "PublicShortlistError"; this.status = status; }
  /** Unknown, expired and revoked links all answer 404. */
  get inactive() { return this.status === 404; }
}
async function publicFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { credentials: "omit", referrerPolicy: "no-referrer", ...init });
  } catch {
    throw new PublicShortlistError("Network error", 0);
  }
  const body: any = await res.json().catch(() => null);
  if (!res.ok || !body?.data) throw new PublicShortlistError(body?.error?.message || `Request failed (${res.status})`, res.status);
  return body.data as T;
}
export const getPublicShortlist = (token: string, signal?: AbortSignal) => publicFetch<PublicShortlist>(`${P}/${enc(token)}`, { signal });
export const sendPublicFeedback = (token: string, body: { item_id: string; verdict?: Feedback | null; comment?: string | null; ask_name?: true }) =>
  publicFetch<PublicCandidate>(`${P}/${enc(token)}/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
