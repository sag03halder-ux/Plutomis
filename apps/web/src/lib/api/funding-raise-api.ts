/**
 * Raise client: /api/v1/funding/raise (api-server routes/funding-raise). The raise profile, investor matches, the target list and the funnel cuts.
 * The workspace goes in the x-workspace-id header that apiJson adds. The server computes every number and score; this module only types the answer.
 * The shapes are the contract with the backend lane, written in docs/funding-suite/raise-frontend-plan.md. Nothing here sends a message.
 * With VITE_RAISE_MOCK=1 (dev builds only) the calls are answered from lib/funding-raise-mock.ts.
 */
import { apiJson } from "./http";
import type { ColdOutreach, ContactMethod } from "./fundraising-api";
import type { DeckAnswer } from "./funding-raise-deck-api";

export type RaiseStatus = "planning" | "preparing" | "live" | "closed";
export type BusinessModel = "b2b_saas" | "b2c_app" | "marketplace" | "services" | "hardware" | "d2c" | "other";
export interface RaiseGeography { company_country: string | null; operate_in: string[]; open_to: string[] }
/** revenue = monthly revenue in USD, users = a count, growth = percent month on month */
export interface RaiseTraction { revenue: number | null; users: number | null; growth: number | null; summary: string | null }
/** What a person edits and PUT /profile takes (a merge: sent keys are set, null clears). */
export interface RaiseProfileInput {
  /** free text, "Seed", "Series A" */
  round_name: string | null;
  target_usd: number | null;
  min_cheque_usd: number | null;
  needs_lead: boolean | null;
  sectors: string[];
  business_model: BusinessModel | null;
  geography: RaiseGeography;
  traction: RaiseTraction;
  use_of_funds: string | null;
  runway_months: number | null;
  existing_investors: string | null;
  deck_url: string | null;
  dataroom_url: string | null;
  status: RaiseStatus;
}
/** What GET /profile answers: the input plus the read only fields. */
export interface RaiseProfile extends RaiseProfileInput {
  saved: boolean;
  /** round_name normalised to a stage key, null when it is not one of the five */
  round_stage: string | null;
  revision: number;
  updated_at: string | null;
}
/** Read only: what the Business Profile already says. Edited there, never here. */
export interface BusinessPrefill { what_we_do: string | null; offer: string | null; proof_points: string[]; competitors: string[] }
/** missing = matching inputs still empty: "round_name", "sectors", "target_usd", "geography" */
export interface RaiseProfileAnswer { profile: RaiseProfile; business: BusinessPrefill; missing: string[] }

export type Tier = "strong" | "good" | "stretch";
export interface MatchFund {
  id: string;
  slug: string;
  name: string;
  fund_type: string;
  country: string;
  stages: string[];
  sectors: string[];
  cheque_min_usd: number | null;
  cheque_max_usd: number | null;
  contact_method: ContactMethod | null;
  cold_outreach: ColdOutreach | null;
  verified: boolean;
}
/** points earned per signal (max 25, 25, 15, 10, 15, 10); null = unknown and left out of the score */
export interface MatchBreakdown { stage: number | null; sector: number | null; cheque: number | null; geography: number | null; activity: number | null; openness: number | null }
export interface Match {
  fund: MatchFund;
  /** 0 to 100 */
  score: number;
  tier: Tier;
  /** "5 of 6" */
  signals_used: string;
  reasons: string[];
  warnings: string[];
  in_pipeline: boolean;
  target_id: string | null;
  breakdown: MatchBreakdown;
}
/**
 * One page of matches. `status` is "scoring" while the server still scores the directory for this round (no rows yet, `progress` says how far) and "ready" after;
 * an older server sends neither and is ready. Page by `next_cursor`, 50 at a time.
 */
export interface MatchPage { items: Match[]; next_cursor: string | null; total: number; counts: Record<Tier, number>; missing: string[]; status?: "scoring" | "ready"; progress?: { done: number; total: number } }
/** `type`: one investor type (a fund_type key); the server cuts the ranking to it, so the page size, total, counts and cursor all follow it. */
export interface MatchQuery { tier?: Tier; stretch?: boolean; type?: string; limit?: number; cursor?: string | null }

export type TargetStage = "added" | "contacted" | "replied" | "intro_call" | "partner_meeting" | "term_sheet" | "passed";
export type PassReason = "too_early" | "wrong_sector" | "no_lead" | "fund_full" | "no_reply" | "other";
/** saved when the investor was added, never recomputed; the numbers are null when no profile existed then */
export interface MatchSnapshot { score: number | null; tier: Tier | null; signals_used: string | null; reasons: string[]; warnings: string[] }
export interface Target {
  id: string;
  fund: MatchFund;
  /** the furthest of the founder's own marks, the hand set stage, and the people saved from this fund */
  stage: TargetStage;
  pass_reason: PassReason | null;
  notes: string | null;
  warm_intro_asked: boolean;
  source: "match" | "manual";
  snapshot: MatchSnapshot | null;
  /** people saved from this fund with "save as list" in VC funds */
  people: { saved: number; contacted: number; replied: number };
  created_at: string;
  updated_at: string;
  stage_at: string | null;
}
export interface TargetPatch { stage?: TargetStage; pass_reason?: PassReason | null; notes?: string | null; warm_intro_asked?: boolean }

/** reached counts of the targets in a group: contacted = contacted or later, meeting = intro call or later; a pass keeps what was reached before it */
export interface Cut { key: string; label: string; total: number; contacted: number; replied: number; meeting: number; term_sheet: number; passed: number }
export interface CountCut { key: string; label: string; total: number }
export interface FunnelCuts {
  total: number;
  by_tier: Cut[];
  by_fund_type: Cut[];
  by_approach: Cut[];
  by_pass_reason: CountCut[];
  by_stage: Array<CountCut & { key: TargetStage }>;
}

/** One column of the board as GET /board answers it: the first 50 of a stage, newest first; `next_cursor` continues with GET /targets?stage=&cursor=. */
export interface BoardColumnPage { stage: TargetStage; items: Target[]; total: number; next_cursor: string | null }
export interface BoardAnswer { columns: BoardColumnPage[]; total: number }

/** Where the ranking for the current profile stands. `counts` is null until it is exact. */
export type MatchState = "needs_profile" | "scoring" | "ready";
export interface MatchSummary { state: MatchState; counts: Record<Tier, number> | null; progress: { done: number; total: number } }
/** The cockpit in one answer (GET /summary). `profile`, `cuts` and `deck` are the same answers as GET /profile, GET /funnel-cuts and GET /deck. */
export interface RaiseSummary { profile: RaiseProfileAnswer; cuts: FunnelCuts; deck: DeckAnswer; matches: MatchSummary; templates_added: boolean }

/** A person saved from a fund (#194), the one an intro path can be asked about. */
export interface FundPerson { lead_id: string; name: string; headline: string | null }

type Env<T> = { success: true; data: T };
const B = "/api/v1/funding/raise";
const MOCK = import.meta.env.VITE_RAISE_MOCK === "1";
const mock = () => import("../funding-raise-mock");

const qs = (o: object) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) if (v !== undefined && v !== null && v !== "" && v !== false) p.set(k, v === true ? "1" : String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const getRaiseProfile = async (signal?: AbortSignal): Promise<RaiseProfileAnswer> =>
  MOCK ? (await mock()).mockApi.getProfile() : (await apiJson<Env<RaiseProfileAnswer>>(`${B}/profile`, { signal })).data;
export const saveRaiseProfile = async (profile: RaiseProfileInput): Promise<RaiseProfileAnswer> =>
  MOCK ? (await mock()).mockApi.saveProfile(profile) : (await apiJson<Env<RaiseProfileAnswer>>(`${B}/profile`, { method: "PUT", body: profile })).data;

export const getMatches = async (q: MatchQuery, signal?: AbortSignal): Promise<MatchPage> =>
  MOCK ? (await mock()).mockApi.getMatches(q) : (await apiJson<Env<MatchPage>>(`${B}/matches${qs(q)}`, { signal })).data;

export const addTarget = async (fundId: string): Promise<{ created: boolean; target: Target }> =>
  MOCK ? (await mock()).mockApi.addTarget(fundId) : (await apiJson<Env<{ created: boolean; target: Target }>>(`${B}/targets`, { method: "POST", body: { fund_id: fundId, source: "match" } })).data;
export const patchTarget = async (id: string, patch: TargetPatch): Promise<Target> =>
  MOCK ? (await mock()).mockApi.patchTarget(id, patch) : (await apiJson<Env<{ target: Target }>>(`${B}/targets/${encodeURIComponent(id)}`, { method: "PATCH", body: patch })).data.target;
export const undoTargetStage = async (id: string): Promise<Target> =>
  MOCK ? (await mock()).mockApi.undoStage(id) : (await apiJson<Env<{ target: Target }>>(`${B}/targets/${encodeURIComponent(id)}/undo-stage`, { method: "POST" })).data.target;
export const deleteTarget = async (id: string): Promise<void> => {
  if (MOCK) return (await mock()).mockApi.deleteTarget(id);
  await apiJson<Env<{ id: string }>>(`${B}/targets/${encodeURIComponent(id)}`, { method: "DELETE" });
};
/** One page of fund level targets (50 at a time, in the server's order: stage, score, newest). `stage` keeps one stage (a board column); total is every target of that filter. */
export interface TargetPage { items: Target[]; next_cursor: string | null; total: number }
export const getTargetsPage = async (q: { stage?: TargetStage; cursor?: string | null; limit?: number } = {}, signal?: AbortSignal): Promise<TargetPage> =>
  MOCK ? (await mock()).mockApi.getTargetsPage(q) : (await apiJson<Env<TargetPage>>(`${B}/targets${qs({ limit: 50, ...q })}`, { signal })).data;
/** One target by id (a link to an investor that is not on the pages loaded so far). */
export const getTarget = async (id: string, signal?: AbortSignal): Promise<Target> =>
  MOCK ? (await mock()).mockApi.getTarget(id) : (await apiJson<Env<{ target: Target }>>(`${B}/targets/${encodeURIComponent(id)}`, { signal })).data.target;
export const getFunnelCuts = async (signal?: AbortSignal): Promise<FunnelCuts> =>
  MOCK ? (await mock()).mockApi.getFunnelCuts() : (await apiJson<Env<FunnelCuts>>(`${B}/funnel-cuts`, { signal })).data;

/** Every column of the board in one request (instead of one request per stage). */
export const getBoard = async (signal?: AbortSignal): Promise<BoardAnswer> =>
  MOCK ? (await mock()).mockApi.getBoard() : (await apiJson<Env<BoardAnswer>>(`${B}/board${qs({ limit: 50 })}`, { signal })).data;
/** The Raise cockpit: profile, funnel cuts, deck, where the matches stand, and whether the investor messages were added. */
export const getRaiseSummary = async (signal?: AbortSignal): Promise<RaiseSummary> =>
  MOCK ? (await mock()).mockApi.getSummary() : (await apiJson<Env<RaiseSummary>>(`${B}/summary`, { signal })).data;

/** The people saved from one fund with "save as list" (#194 route, fund_id filter): the leads an intro path can be asked about. */
export const getFundPeople = async (fundId: string, signal?: AbortSignal): Promise<FundPerson[]> => {
  if (MOCK) return (await mock()).mockApi.getFundPeople(fundId);
  const r = await apiJson<Env<{ items: Array<{ lead_id: string; name: string; headline: string | null }> }>>(`/api/v1/fundraising/pipeline/people${qs({ stage: "added", state: "reached", fund_id: fundId, limit: 50 })}`, { signal });
  return r.data.items.map((p) => ({ lead_id: p.lead_id, name: p.name, headline: p.headline }));
};
