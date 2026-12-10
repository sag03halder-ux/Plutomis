/**
 * Mock answers of the Raise API (same shapes as lib/api/funding-raise-api.ts, which are the contract of docs/funding-suite/raise-backend-plan.md).
 * Used by the tests as fixtures and, with VITE_RAISE_MOCK=1 in a dev build, as a stand in for the server. The fund names are made up.
 * State lives in memory for one page load.
 */
import type {
  BoardAnswer, BusinessPrefill, Cut, FundPerson, FunnelCuts, Match, MatchFund, MatchPage, MatchQuery, RaiseProfile, RaiseProfileAnswer, RaiseProfileInput, RaiseSummary, Target, TargetPatch, TargetStage, Tier,
} from "@/lib/api/funding-raise-api";
import type { DeckAnswer } from "@/lib/api/funding-raise-deck-api";
import { BOARD_COLUMNS, PASS_REASON_LABEL, emptyProfile, inputOf } from "@/lib/funding-raise";

export const mockBusiness: BusinessPrefill = {
  what_we_do: "We help small sales teams get more replies from LinkedIn outreach.",
  offer: "Done with you LinkedIn and email outreach, with an AI assistant that drafts and a person who presses start.",
  proof_points: ["120 teams use it", "Average reply rate up 2x"],
  competitors: ["Acme Reach"],
};

export const mockProfileInput = (): RaiseProfileInput => ({
  ...emptyProfile(),
  round_name: "Seed", target_usd: 2_000_000, min_cheque_usd: 100_000, needs_lead: true, sectors: ["b2b_saas", "ai"], business_model: "b2b_saas",
  geography: { company_country: "India", operate_in: ["India", "United States"], open_to: ["India", "Singapore"] },
  traction: { revenue: 15_000, users: 120, growth: 18, summary: "Revenue doubled in two quarters with no paid marketing." },
  use_of_funds: "Hiring two engineers and a sales lead.", runway_months: 9, existing_investors: "Two angels", deck_url: "https://example.com/deck", dataroom_url: null, status: "live",
});
export const mockProfile = (over: Partial<RaiseProfile> = {}): RaiseProfile => ({ ...mockProfileInput(), saved: true, round_stage: "seed", revision: 3, updated_at: "2026-11-05T10:00:00.000Z", ...over });
export const emptyProfileAnswer = (): RaiseProfileAnswer => ({
  profile: { ...emptyProfile(), saved: false, round_stage: null, revision: 0, updated_at: null },
  business: { what_we_do: null, offer: null, proof_points: [], competitors: [] },
  missing: ["round_name", "sectors", "target_usd", "geography"],
});

const fund = (i: number, name: string, over: Partial<MatchFund> = {}): MatchFund => ({
  id: `fund-${i}`, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name, fund_type: "vc", country: "India", stages: ["pre_seed", "seed"], sectors: ["b2b_saas", "ai"],
  cheque_min_usd: 250_000, cheque_max_usd: 1_500_000, contact_method: "email", cold_outreach: "sometimes", verified: true, ...over,
});

const m = (f: MatchFund, score: number, tier: Tier, over: Partial<Match> = {}): Match => ({
  fund: f, score, tier, signals_used: "6 of 6", in_pipeline: false, target_id: null, warnings: [],
  breakdown: { stage: 25, sector: 20, cheque: 15, geography: 10, activity: 15, openness: 7 },
  reasons: ["Invests at Seed. Writes $250k to $1.5M cheques.", "Backed 9 of 31 labelled deals in your sectors.", "Takes cold outreach."], ...over,
});

export const mockMatches = (): Match[] => [
  m(fund(1, "Northwind Ventures"), 91, "strong"),
  m(fund(2, "Lakeside Capital", { contact_method: "intros", cold_outreach: "never" }), 84, "strong", { reasons: ["Invests at Seed. Writes $500k to $2M cheques.", "Backed 6 of 20 labelled deals in your sectors.", "Prefers warm intros."] }),
  m(fund(3, "Harbor Seed Fund", { verified: false }), 78, "strong", { signals_used: "5 of 6", reasons: ["Invests at Seed.", "States B2B SaaS and AI.", "Not checked by a person yet."] }),
  m(fund(4, "Ridge Partners"), 71, "good", { warnings: ["Backed a competitor you listed (Acme Reach, 2025)."] }),
  m(fund(5, "Quill Angels", { fund_type: "angel_network", cheque_min_usd: 25_000, cheque_max_usd: 150_000 }), 66, "good", { reasons: ["Writes $25k to $150k cheques.", "Latest deal on file: 2025."] }),
  m(fund(6, "Meridian Growth", { stages: ["series_a", "series_b"], cheque_min_usd: 3_000_000, cheque_max_usd: 10_000_000 }), 52, "stretch", { warnings: ["Does not list your stage (Seed).", "Minimum cheque is above your round size."] }),
  m(fund(7, "Pebble Labs", { fund_type: "accelerator", cheque_min_usd: null, cheque_max_usd: null, sectors: [], contact_method: "deck", cold_outreach: null }), 48, "stretch", { signals_used: "3 of 6", reasons: ["Takes a deck through its form."], warnings: ["Has not stated sectors or a cheque range."] }),
];

const target = (i: number, f: MatchFund, stage: TargetStage, over: Partial<Target> = {}): Target => ({
  id: `target-${i}`, fund: f, stage, stage_at: "2026-11-02T10:00:00.000Z", pass_reason: null, notes: null, warm_intro_asked: false, source: "match",
  snapshot: { score: 90 - i * 4, tier: i < 3 ? "strong" : "good", reasons: ["Invests at Seed. Writes $250k to $1.5M cheques.", "Takes cold outreach."], warnings: [], signals_used: "6 of 6" },
  people: { saved: i % 2 ? 1 : 0, contacted: 0, replied: 0 }, created_at: "2026-10-28T09:00:00.000Z", updated_at: "2026-11-02T10:00:00.000Z", ...over,
});

export const mockTargets = (): Target[] => {
  const ms = mockMatches();
  return [
    target(1, ms[0].fund, "added"),
    target(2, ms[1].fund, "contacted", { warm_intro_asked: true }),
    target(3, ms[2].fund, "replied", { people: { saved: 2, contacted: 2, replied: 1 } }),
    target(4, ms[3].fund, "intro_call", { notes: "Call booked for Thursday." }),
    target(5, ms[4].fund, "passed", { pass_reason: "no_lead", snapshot: { score: 66, tier: "good", reasons: ["Writes $25k to $150k cheques."], warnings: [], signals_used: "6 of 6" } }),
  ];
};

const cut = (key: string, label: string, over: Partial<Cut> = {}): Cut => ({ key, label, total: 0, contacted: 0, replied: 0, meeting: 0, term_sheet: 0, passed: 0, ...over });
export const mockCuts = (): FunnelCuts => ({
  total: 5,
  by_tier: [cut("strong", "Strong", { total: 3, contacted: 2, replied: 1 }), cut("good", "Good", { total: 2, contacted: 1, replied: 1, meeting: 1, passed: 1 }), cut("none", "No match saved")],
  by_fund_type: [cut("vc", "Venture capital", { total: 4, contacted: 3, replied: 2, meeting: 1 }), cut("angel_network", "Angel network", { total: 1, passed: 1 })],
  by_approach: [cut("warm", "Warm", { total: 1, contacted: 1 }), cut("cold", "Cold", { total: 4, contacted: 2, replied: 2, meeting: 1, passed: 1 })],
  by_pass_reason: [{ key: "no_lead", label: PASS_REASON_LABEL.no_lead, total: 1 }],
  by_stage: BOARD_COLUMNS.map((c) => ({ key: c.key, label: c.label, total: c.key === "term_sheet" || c.key === "partner_meeting" ? 0 : 1 })),
});

export const mockDeckAnswer = (withDeck = true): DeckAnswer => ({
  deck: withDeck ? { name: "Seed deck.pdf", kind: "pdf", mime: "application/pdf", size_bytes: 2_400_000, uploaded_at: "2026-11-01T10:00:00.000Z", uploaded_by: "u1" } : null,
  links: withDeck
    ? [
        { id: "l1", token: "t1", path: "/deck/t1", label: "Seed list", target_id: null, status: "active", created_at: "2026-11-01T10:00:00.000Z", expires_at: null, revoked_at: null, view_count: 12, last_viewed_at: "2026-11-06T09:00:00.000Z" },
        { id: "l2", token: "t2", path: "/deck/t2", label: null, target_id: "target-2", status: "active", created_at: "2026-11-02T10:00:00.000Z", expires_at: "2026-12-02T10:00:00.000Z", revoked_at: null, view_count: 3, last_viewed_at: "2026-11-05T09:00:00.000Z" },
      ]
    : [],
  limits: { max_upload_mb: 20, kinds: ["pdf", "pptx"] },
});
/** The board answer of a list of targets: each stage newest first, 50 at most, with its total. */
export const boardOf = (list: Target[]): BoardAnswer => ({
  columns: BOARD_COLUMNS.map((c) => {
    const all = list.filter((t) => t.stage === c.key);
    return { stage: c.key, items: all.slice(0, 50), total: all.length, next_cursor: all.length > 50 ? "50" : null };
  }),
  total: list.length,
});
export const mockSummary = (over: Partial<RaiseSummary> = {}): RaiseSummary => ({
  profile: { profile: mockProfile(), business: mockBusiness, missing: [] },
  cuts: mockCuts(),
  deck: mockDeckAnswer(),
  matches: { state: "ready", counts: { strong: 3, good: 2, stretch: 2 }, progress: { done: 7, total: 7 } },
  templates_added: false,
  ...over,
});

const sleep = (ms = 150) => new Promise((r) => setTimeout(r, ms));
export const mockFundPeople = (): FundPerson[] => [{ lead_id: "lead-1", name: "Ann Alpha", headline: "Partner at Northwind Ventures" }];

/** In memory stand in for the server. */
let profile: RaiseProfile | null = null;
let targets: Target[] = mockTargets();
const stageOrder = BOARD_COLUMNS.map((c) => c.key as string);
export const mockApi = {
  async getProfile(): Promise<RaiseProfileAnswer> { await sleep(); return { profile: profile ?? mockProfile(), business: mockBusiness, missing: [] }; },
  async saveProfile(p: RaiseProfileInput): Promise<RaiseProfileAnswer> {
    await sleep();
    profile = { ...inputOf(p), saved: true, round_stage: p.round_name?.toLowerCase().replace(/[\s-]+/g, "_") ?? null, revision: (profile?.revision ?? 3) + 1, updated_at: new Date().toISOString() };
    return { profile, business: mockBusiness, missing: [] };
  },
  async getMatches(q: MatchQuery): Promise<MatchPage> {
    await sleep();
    const byFund = new Map(targets.map((t) => [t.fund.id, t.id]));
    const all = mockMatches().map((x) => ({ ...x, in_pipeline: byFund.has(x.fund.id), target_id: byFund.get(x.fund.id) ?? null }));
    const ofType = q.type ? all.filter((x) => x.fund.fund_type === q.type) : all;
    const counts = { strong: 0, good: 0, stretch: 0 };
    for (const x of ofType) counts[x.tier]++;
    const items = ofType.filter((x) => (q.tier ? x.tier === q.tier : q.stretch ? true : x.tier !== "stretch"));
    return { items, next_cursor: null, total: items.length, counts, missing: [] };
  },
  async addTarget(fundId: string): Promise<{ created: boolean; target: Target }> {
    await sleep();
    const existing = targets.find((t) => t.fund.id === fundId);
    if (existing) return { created: false, target: existing };
    const mt = mockMatches().find((x) => x.fund.id === fundId);
    if (!mt) throw new Error("Not found");
    const now = new Date().toISOString();
    const t: Target = {
      id: `target-${targets.length + 10}`, fund: mt.fund, stage: "added", stage_at: null, pass_reason: null, notes: null, warm_intro_asked: false, source: "match",
      snapshot: { score: mt.score, tier: mt.tier, reasons: mt.reasons, warnings: mt.warnings, signals_used: mt.signals_used }, people: { saved: 0, contacted: 0, replied: 0 }, created_at: now, updated_at: now,
    };
    targets = [t, ...targets];
    return { created: true, target: t };
  },
  async patchTarget(id: string, patch: TargetPatch): Promise<Target> {
    await sleep();
    const t = targets.find((x) => x.id === id);
    if (!t) throw new Error("Not found");
    const next: Target = { ...t, ...patch, pass_reason: patch.stage ? (patch.stage === "passed" ? patch.pass_reason ?? t.pass_reason : null) : patch.pass_reason !== undefined ? patch.pass_reason : t.pass_reason, stage_at: patch.stage ? new Date().toISOString() : t.stage_at };
    targets = targets.map((x) => (x.id === id ? next : x));
    return next;
  },
  async undoStage(id: string): Promise<Target> {
    await sleep();
    const t = targets.find((x) => x.id === id);
    if (!t) throw new Error("Not found");
    const prev = stageOrder[Math.max(0, stageOrder.indexOf(t.stage) - 1)] as TargetStage;
    const next = { ...t, stage: t.stage === "passed" ? ("replied" as TargetStage) : prev, pass_reason: null };
    targets = targets.map((x) => (x.id === id ? next : x));
    return next;
  },
  async deleteTarget(id: string): Promise<void> { await sleep(); targets = targets.filter((x) => x.id !== id); },
  async getTargetsPage(q: { stage?: TargetStage; cursor?: string | null; limit?: number } = {}): Promise<{ items: Target[]; next_cursor: string | null; total: number }> {
    await sleep();
    const all = targets.filter((t) => !q.stage || t.stage === q.stage);
    const limit = Math.min(q.limit ?? 50, 50);
    const at = q.cursor ? Number(q.cursor) || 0 : 0;
    return { items: all.slice(at, at + limit), next_cursor: at + limit < all.length ? String(at + limit) : null, total: all.length };
  },
  async getTarget(id: string): Promise<Target> { await sleep(); const t = targets.find((x) => x.id === id); if (!t) throw new Error("Not found"); return t; },
  async getFunnelCuts(): Promise<FunnelCuts> { await sleep(); return mockCuts(); },
  async getBoard(): Promise<BoardAnswer> { await sleep(); return boardOf(targets); },
  async getSummary(): Promise<RaiseSummary> { await sleep(); return mockSummary({ profile: { profile: profile ?? mockProfile(), business: mockBusiness, missing: [] } }); },
  async getFundPeople(fundId: string): Promise<FundPerson[]> { await sleep(); return fundId === "fund-1" ? mockFundPeople() : []; },
};
