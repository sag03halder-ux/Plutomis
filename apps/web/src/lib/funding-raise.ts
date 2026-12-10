/**
 * Pure helpers of the Raise pages (raise profile, matches, pipeline board, funnel cuts): labels, money text, form validation, the home checklist,
 * the board columns, and the investor messages a founder can add to the Message Library. Tested. No dashes in any text a person reads.
 *
 * The investor templates follow the pattern of lib/warm-intro-templates.ts: constants here, created as ordinary workspace templates ONLY when a person
 * clicks, never automatically, and nothing is sent by creating them. They use only the variables the sender replaces.
 */
import { templatesApi } from "@/lib/api/templates-api";
import type { BusinessModel, BusinessPrefill, Cut, FunnelCuts, MatchSummary, PassReason, RaiseProfile, RaiseProfileInput, RaiseStatus, RaiseSummary, Target, TargetStage, Tier } from "@/lib/api/funding-raise-api";

/** The Business Profile tab of Settings (same link the setup kit uses). */
export const BUSINESS_PROFILE_HREF = "/settings?tab=business-profile";

export const TIER_LABEL: Record<Tier, string> = { strong: "Strong match", good: "Good match", stretch: "Stretch" };
export const TIER_SHORT: Record<Tier, string> = { strong: "Strong", good: "Good", stretch: "Stretch" };
export const TIER_TONE = { strong: "success", good: "info", stretch: "neutral" } as const;

export const ROUND_OPTIONS = [
  { key: "pre_seed", label: "Pre-seed" },
  { key: "seed", label: "Seed" },
  { key: "series_a", label: "Series A" },
  { key: "series_b", label: "Series B" },
  { key: "growth", label: "Growth" },
] as const;
export const STATUS_LABEL: Record<RaiseStatus, string> = { planning: "Planning", preparing: "Preparing", live: "Live", closed: "Closed" };
export const STATUS_HINT: Record<RaiseStatus, string> = {
  planning: "Thinking about it, nothing started",
  preparing: "Getting the deck and numbers ready",
  live: "Talking to investors now",
  closed: "The round is done",
};
export const STATUS_TONE = { planning: "neutral", preparing: "info", live: "success", closed: "neutral" } as const;

export const PASS_REASON_LABEL: Record<PassReason, string> = {
  too_early: "Too early for them",
  wrong_sector: "Wrong sector",
  no_lead: "They do not lead",
  fund_full: "Fund is full",
  no_reply: "No reply",
  other: "Other",
};
export const PASS_REASONS = Object.keys(PASS_REASON_LABEL) as PassReason[];

export const TARGET_STAGE_LABEL: Record<TargetStage, string> = {
  added: "Added",
  contacted: "Contacted",
  replied: "Replied",
  intro_call: "Intro call",
  partner_meeting: "Partner meeting",
  term_sheet: "Term sheet",
  passed: "Passed",
};
/** Every column can be moved to. Contacted and Replied also follow the people saved from the fund when you reach out to them. */
export const BOARD_COLUMNS: Array<{ key: TargetStage; label: string; hint: string }> = [
  { key: "added", label: "Added", hint: "In your target list" },
  { key: "contacted", label: "Contacted", hint: "You, or your outreach" },
  { key: "replied", label: "Replied", hint: "You, or your outreach" },
  { key: "intro_call", label: "Intro call", hint: "You mark this" },
  { key: "partner_meeting", label: "Partner meeting", hint: "You mark this" },
  { key: "term_sheet", label: "Term sheet", hint: "You mark this" },
  { key: "passed", label: "Passed", hint: "They said no, or you did" },
];
export const ALL_STAGES = BOARD_COLUMNS.map((c) => c.key);
/** The one step forward from each stage (the quick move on a board card and in the drawer). Term sheet and Passed have none. */
export const NEXT_STAGE: Partial<Record<TargetStage, TargetStage>> = { added: "contacted", contacted: "replied", replied: "intro_call", intro_call: "partner_meeting", partner_meeting: "term_sheet" };

export const BUSINESS_MODEL_LABEL: Record<BusinessModel, string> = {
  b2b_saas: "B2B SaaS", b2c_app: "Consumer app", marketplace: "Marketplace", services: "Services", hardware: "Hardware", d2c: "D2C", other: "Other",
};


/** "$2M", "$750k", "$1.5M". A dash for no value. */
export function usd(n: number | null | undefined): string {
  if (n === null || n === undefined) return "-";
  if (n >= 1_000_000) return `$${+(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${+(n / 1_000).toFixed(1)}k`;
  return `$${n}`;
}
/** The number of an input field: "" is null, anything not a finite number is NaN (so validation can say so). */
export function parseNumber(s: string): number | null {
  const t = s.replace(/[, ]/g, "").trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : Number.NaN;
}
export const numText = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

export function emptyProfile(): RaiseProfileInput {
  return {
    round_name: null, target_usd: null, min_cheque_usd: null, needs_lead: null, sectors: [], business_model: null,
    geography: { company_country: null, operate_in: [], open_to: [] },
    traction: { revenue: null, users: null, growth: null, summary: null },
    use_of_funds: null, runway_months: null, existing_investors: null, deck_url: null, dataroom_url: null, status: "planning",
  };
}

/** The editable part of a profile answer (what PUT takes). */
export function inputOf(p: RaiseProfile | RaiseProfileInput): RaiseProfileInput {
  return {
    round_name: p.round_name, target_usd: p.target_usd, min_cheque_usd: p.min_cheque_usd, needs_lead: p.needs_lead, sectors: p.sectors, business_model: p.business_model,
    geography: p.geography, traction: p.traction, use_of_funds: p.use_of_funds, runway_months: p.runway_months, existing_investors: p.existing_investors,
    deck_url: p.deck_url, dataroom_url: p.dataroom_url, status: p.status,
  };
}
/** The round select value of a profile: the stage key when round_name is one of the five, "custom" for other text, null for none. */
export function roundKeyOf(p: Pick<RaiseProfileInput, "round_name"> & { round_stage?: string | null }): string | null {
  const t = (p.round_name ?? "").trim();
  if (!t) return null;
  const hit = ROUND_OPTIONS.find((r) => r.label.toLowerCase() === t.toLowerCase() || r.key === t.toLowerCase().replace(/[\s-]+/g, "_")) ?? ROUND_OPTIONS.find((r) => r.key === p.round_stage);
  return hit ? hit.key : "custom";
}

/** "Seed, $2M, Fintech and AI" for a card. Empty parts are left out. */
export function profileSummaryLine(p: RaiseProfileInput, sectorLabel: (k: string) => string): string {
  const round = p.round_name?.trim() || null;
  const sectors = p.sectors.slice(0, 3).map(sectorLabel);
  const sectorText = sectors.length > 1 ? `${sectors.slice(0, -1).join(", ")} and ${sectors[sectors.length - 1]}` : sectors[0] ?? null;
  return [round, p.target_usd ? usd(p.target_usd) : null, sectorText].filter(Boolean).join(", ");
}

/** Enough for matching: a round, a target size and at least one sector. */
export const profileIsReady = (p: RaiseProfileInput) => !!p.round_name?.trim() && !!p.target_usd && p.sectors.length > 0;

export const MAX_SECTORS = 8;
export const MAX_PLACES = 10;
export type ProfileErrors = Partial<Record<"target_usd" | "min_cheque_usd" | "runway_months" | "deck_url" | "dataroom_url" | "revenue" | "users" | "growth" | "sectors" | "operate_in" | "open_to", string>>;
const isHttps = (s: string) => /^https:\/\/\S+\.\S+/i.test(s.trim());
const whole = (n: number | null) => n === null || (Number.isFinite(n) && Number.isInteger(n));
export function validateProfile(p: RaiseProfileInput): ProfileErrors {
  const e: ProfileErrors = {};
  const bad = (n: number | null) => n !== null && (!Number.isFinite(n) || n < 0);
  if (p.target_usd !== null && (!whole(p.target_usd) || p.target_usd <= 0)) e.target_usd = "Enter a whole number of dollars above 0.";
  if (!whole(p.min_cheque_usd) || bad(p.min_cheque_usd)) e.min_cheque_usd = "Enter a whole number of dollars, 0 or more.";
  else if (p.min_cheque_usd !== null && p.target_usd !== null && Number.isFinite(p.target_usd) && p.min_cheque_usd > p.target_usd) e.min_cheque_usd = "The smallest cheque cannot be above the round size.";
  if (!whole(p.runway_months) || (p.runway_months !== null && (p.runway_months < 0 || p.runway_months > 120))) e.runway_months = "Enter a whole number of months, 0 to 120.";
  if (p.deck_url && !isHttps(p.deck_url)) e.deck_url = "Use a full link that starts with https://";
  if (p.dataroom_url && !isHttps(p.dataroom_url)) e.dataroom_url = "Use a full link that starts with https://";
  if (bad(p.traction.revenue)) e.revenue = "Enter a number of 0 or more.";
  if (!whole(p.traction.users) || bad(p.traction.users)) e.users = "Enter a whole number, 0 or more.";
  if (p.traction.growth !== null && (!Number.isFinite(p.traction.growth) || p.traction.growth < -100)) e.growth = "Enter a number of -100 or more.";
  if (p.sectors.length > MAX_SECTORS) e.sectors = `Pick up to ${MAX_SECTORS} sectors.`;
  if (p.geography.operate_in.length > MAX_PLACES) e.operate_in = `List up to ${MAX_PLACES} places.`;
  if (p.geography.open_to.length > MAX_PLACES) e.open_to = `List up to ${MAX_PLACES} places.`;
  return e;
}

/** Trims text, turns empty text into null and drops empty list items, so the server never stores blanks. */
export function cleanProfile(p: RaiseProfileInput): RaiseProfileInput {
  const t = (s: string | null) => (s && s.trim() ? s.trim() : null);
  const list = (a: string[]) => [...new Set(a.map((x) => x.trim()).filter(Boolean))];
  return {
    ...p,
    round_name: t(p.round_name), use_of_funds: t(p.use_of_funds), existing_investors: t(p.existing_investors),
    deck_url: t(p.deck_url), dataroom_url: t(p.dataroom_url),
    sectors: list(p.sectors),
    geography: { company_country: t(p.geography.company_country), operate_in: list(p.geography.operate_in), open_to: list(p.geography.open_to) },
    traction: { ...p.traction, summary: t(p.traction.summary) },
  };
}
export const sameProfile = (a: RaiseProfileInput, b: RaiseProfileInput) => JSON.stringify(cleanProfile(inputOf(a))) === JSON.stringify(cleanProfile(inputOf(b)));
/** "Tokyo, Paris" text box to a list, and back. */
export const splitList = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
export const joinList = (a: string[]) => a.join(", ");

export const businessIsThin = (b: BusinessPrefill | undefined | null) => !b || (!b.what_we_do && !b.offer && b.competitors.length === 0 && b.proof_points.length === 0);

/* ---------- targets and the board ---------- */

export function groupByStage(targets: Target[]): Record<TargetStage, Target[]> {
  const out = Object.fromEntries(BOARD_COLUMNS.map((c) => [c.key, [] as Target[]])) as Record<TargetStage, Target[]>;
  for (const t of targets) (out[t.stage] ?? out.added).push(t);
  for (const k of Object.keys(out) as TargetStage[]) out[k].sort((a, b) => (b.snapshot?.score ?? -1) - (a.snapshot?.score ?? -1) || a.fund.name.localeCompare(b.fund.name));
  return out;
}
export interface RaiseNumbers { targets: number; contacted: number; replied: number; meetings: number; passed: number }
/**
 * Cumulative like the funnel: a target that reached a meeting also counts as contacted and replied. "passed" ones are only counted as passed.
 * Read from the server's counts per stage (the funnel cuts), so the home page never loads the list of targets to count them.
 */
export function raiseNumbers(cuts: Pick<FunnelCuts, "total" | "by_stage">): RaiseNumbers {
  const order: TargetStage[] = ["added", "contacted", "replied", "intro_call", "partner_meeting", "term_sheet"];
  const n: RaiseNumbers = { targets: cuts.total, contacted: 0, replied: 0, meetings: 0, passed: 0 };
  for (const s of cuts.by_stage) {
    if (s.key === "passed") { n.passed += s.total; continue; }
    const i = order.indexOf(s.key);
    if (i >= 1) n.contacted += s.total;
    if (i >= 2) n.replied += s.total;
    if (i >= 3) n.meetings += s.total;
  }
  return n;
}
/** What the checklist needs to know about the pipeline: how many investors, and whether any has moved past Added or been asked for a warm intro. From the funnel cuts. */
export interface PipelineFacts { total: number; progressed: boolean }
export function pipelineFacts(cuts: Pick<FunnelCuts, "total" | "by_stage" | "by_approach">): PipelineFacts {
  const beyondAdded = cuts.by_stage.some((s) => s.key !== "added" && s.total > 0);
  const warm = cuts.by_approach.some((a) => a.key === "warm" && a.total > 0);
  return { total: cuts.total, progressed: beyondAdded || warm };
}

export interface ChecklistItem { id: string; label: string; detail: string; done: boolean; to?: string; action?: "templates" }
/** `deck`: whether a pitch deck is uploaded (left out of the list when not known). */
export function checklist(input: { profile: RaiseProfileInput | null; business: BusinessPrefill | null; pipeline: PipelineFacts; templatesAdded?: boolean; deck?: boolean }): ChecklistItem[] {
  const { profile, business, pipeline } = input;
  const ready = !!profile && profileIsReady(profile);
  const progressed = pipeline.progressed;
  const count = pipeline.total;
  return [
    { id: "profile", label: "Save your raise profile", detail: ready ? "Round, size and sectors are saved." : "Round, size and sectors. Matches are ranked from these.", done: ready, to: "/raise/profile" },
    ...(input.deck === undefined ? [] : [{ id: "deck", label: "Upload your pitch deck", detail: input.deck ? "Your deck is ready to share, one private link per investor." : "Each investor gets a private link, so you see when they open it.", done: input.deck, to: "/raise/profile#deck" }]),
    { id: "business", label: "Fill in your Business Profile", detail: businessIsThin(business) ? "What you do and who competes with you. Used to warn about funds that back a competitor." : "What you do and your competitors are on file.", done: !businessIsThin(business), to: BUSINESS_PROFILE_HREF },
    { id: "matches", label: "Review your matches", detail: count > 0 ? "You have looked at matches and added investors." : "See who fits your round, with the reasons.", done: count > 0, to: "/raise/matches" },
    { id: "pipeline", label: "Add investors to your pipeline", detail: count >= 10 ? `${count} investors in your pipeline.` : "Aim for at least 10 investors you would be glad to talk to.", done: count >= 10, to: "/raise/matches" },
    { id: "reach", label: "Reach out or ask for intros", detail: progressed ? "At least one investor has moved past Added." : "Start a campaign yourself or ask for a warm intro. Nothing is sent for you.", done: progressed, to: "/raise/pipeline" },
    { id: "templates", label: "Add investor messages to your Message library", detail: "Five short messages you can edit before you use them.", done: !!input.templatesAdded, action: "templates" },
  ];
}

/* ---------- funnel cuts ---------- */

export interface CutRow { key: string; label: string; total: number; share: number; contacted?: number; replied?: number; meeting?: number; term_sheet?: number; passed?: number }
/** Rows of one cut: empty groups are hidden, the server's label is used, and the order is the given one or biggest first. */
export function cutRows(cuts: Array<Partial<Cut> & { key: string; label: string; total: number }>, total: number, order?: string[]): CutRow[] {
  const rows: CutRow[] = cuts.filter((c) => c.total > 0).map((c) => ({ ...c, share: total > 0 ? c.total / total : 0 }));
  if (order) rows.sort((a, b) => (order.indexOf(a.key) + 1 || 99) - (order.indexOf(b.key) + 1 || 99));
  else rows.sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
  return rows;
}
/** Below this many targets the cuts are hints, not findings. */
export const THIN_CUT_TOTAL = 20;

/* ---------- investor messages ---------- */

/**
 * The first message after connecting carries {{deck_link}}: at send time it becomes a private share link to the pitch deck uploaded on the Raise profile
 * (one link per investor, with a view count). With no deck uploaded the message is held, never sent with the raw variable, and the editor warns.
 * It is not in the connection note: a link in a note can hold the request back and the note is short.
 */
export interface InvestorTemplate { name: string; type: string; subject?: string; message: string }
export const INVESTOR_TEMPLATES: InvestorTemplate[] = [
  {
    name: "Investor: connection note",
    type: "connection_request",
    message: "Hi {{first_name}}, I am building {{Sender Current Company}} and follow what {{company}} backs. Would be glad to connect.",
  },
  {
    name: "Investor: first message after connecting",
    type: "follow_up",
    message:
      "Thanks for connecting, {{first_name}}. {{Sender First Name}} here from {{Sender Current Company}}. We are raising a round and {{company}} looks like a close fit for what we do. Our pitch deck is here, on a private link made for you: {{deck_link}}\n\nIf it is not a fit, tell me and I will not follow up.",
  },
  {
    name: "Investor: follow-up after no reply",
    type: "follow_up",
    message:
      "Hi {{first_name}}, a short follow up on my note about {{Sender Current Company}}. We are talking to a small group of investors this month and {{company}} is on the list. A quick reply either way helps, even if the answer is not now.",
  },
  {
    name: "Investor: email introduction",
    type: "email",
    subject: "{{Sender Current Company}}, a short intro for {{company}}",
    message:
      "Hi {{first_name}},\n\n{{Sender First Name}} here from {{Sender Current Company}}. We are raising a round and I think {{company}} is a fit for what we are building. I can send a one page summary, or we can talk for 20 minutes, whichever suits you.\n\nIf this is not a fit for {{company}}, a line to say so is very welcome.\n\nThanks,\n{{Sender First Name}}",
  },
  {
    name: "Investor: after the call, thank you and next step",
    type: "meeting",
    message:
      "Thanks for the time today, {{first_name}}. I will send the materials we discussed by the end of the week. If anyone else at {{company}} should see them, let me know and I will include them. Is there anything you would like me to cover before the next step?",
  },
];

/**
 * The EARLIER default text of an investor message that has a newer default, by name. A template in the library with this exact body (byte for byte, so it
 * was never edited) is updated to the new default when a person clicks the button again; one whose body differs in any way is never touched.
 */
export const PREVIOUS_INVESTOR_BODIES: Record<string, string[]> = {
  "Investor: first message after connecting": [
    "Thanks for connecting, {{first_name}}. {{Sender First Name}} here from {{Sender Current Company}}. We are raising a round and {{company}} looks like a close fit for what we do. May I send a one page summary? If it is not a fit, tell me and I will not follow up.",
  ],
};

export type AddInvestorTemplatesResult = {
  /** created now */
  added: string[];
  /** already in the library (whatever their body), including the ones updated */
  existing: string[];
  /** never edited and still the earlier default: changed to the new default */
  updated: string[];
  /** has a newer default but was edited by a person: left exactly as it is */
  left_alone: string[];
};
/** Creates the investor messages that are not in the library yet (matched by name) and brings never-edited earlier defaults up to date. Throws with the server's message when one cannot be created or updated. */
export async function addInvestorTemplates(workspaceId: string): Promise<AddInvestorTemplatesResult> {
  const list = await templatesApi.list(workspaceId);
  if (list.error) throw new Error(list.error.message);
  const have = new Map<string, NonNullable<typeof list.data>[number]>();
  for (const row of list.data ?? []) {
    const key = (row.name ?? "").trim().toLowerCase();
    if (!have.has(key)) have.set(key, row);
  }
  const added: string[] = [];
  const existing: string[] = [];
  const updated: string[] = [];
  const left_alone: string[] = [];
  for (const t of INVESTOR_TEMPLATES) {
    const row = have.get(t.name.toLowerCase());
    if (!row) {
      const { error } = await templatesApi.create({ name: t.name, type: t.type, message: t.message, ...(t.subject ? { subject: t.subject } : {}), workspace_id: workspaceId });
      if (error) throw new Error(error.message);
      added.push(t.name);
      continue;
    }
    existing.push(t.name);
    const earlier = PREVIOUS_INVESTOR_BODIES[t.name];
    if (!earlier || row.message === t.message) continue;
    if (earlier.includes(row.message)) {
      const { error } = await templatesApi.update(row.id, { message: t.message, workspace_id: workspaceId });
      if (error) throw new Error(error.message);
      updated.push(t.name);
    } else left_alone.push(t.name);
  }
  return { added, existing, updated, left_alone };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** What the button tells the person. Plain words, no dashes. */
export function addInvestorTemplatesSummary(r: AddInvestorTemplatesResult): { title: string; description: string } {
  const parts: string[] = [];
  if (r.added.length) parts.push(`Added ${plural(r.added.length, "investor message", "investor messages")} to your Message library`);
  if (r.updated.length) parts.push(`${r.added.length ? "updated" : "Updated"} ${plural(r.updated.length, "message", "messages")} with the pitch deck link`);
  const title = parts.length ? parts.join(", ") : "Already in your Message library";
  const description = [
    "Find them under Templates. Edit them before you use them. Nothing is sent.",
    r.left_alone.length ? `${plural(r.left_alone.length, "message you edited was", "messages you edited were")} left as it is.` : "",
  ].filter(Boolean).join(" ");
  return { title, description };
}

/* ---------- the raise workflow: the three steps and the one next action ---------- */

export type RaiseStepId = "round" | "matches" | "pipeline";
export interface RaiseStep { id: RaiseStepId; n: number; label: string; short: string; to: string; done: boolean; detail: string }

const plural2 = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
/** "Seed, $2M" (the round in a few words), or null when there is nothing to say yet. */
export function roundShort(p: RaiseProfileInput): string | null {
  return [p.round_name?.trim() || null, p.target_usd ? usd(p.target_usd) : null].filter(Boolean).join(", ") || null;
}
const matchesDetail = (m: MatchSummary | undefined): string => {
  if (!m || m.state === "needs_profile") return "Needs your round";
  if (m.counts) return plural2(m.counts.strong + m.counts.good, "good fit", "good fits");
  return "Ranking investors";
};

/**
 * The raise as three steps in order: set up the round, review the matches, work the pipeline. Each says whether it is done and one short fact, from the
 * cockpit summary. Without a summary (still loading, or it failed) every step is shown as not done, with no fact.
 */
export function raiseSteps(s: RaiseSummary | undefined): RaiseStep[] {
  const p = s ? inputOf(s.profile.profile) : null;
  const ready = !!p && profileIsReady(p);
  const total = s?.cuts.total ?? 0;
  const progressed = s ? pipelineFacts(s.cuts).progressed : false;
  return [
    { id: "round", n: 1, label: "Your round", short: "Round", to: "/raise/profile", done: ready, detail: !s ? "" : ready ? roundShort(p!) ?? "Saved" : "Start here" },
    { id: "matches", n: 2, label: "Matches", short: "Matches", to: "/raise/matches", done: total > 0, detail: !s ? "" : matchesDetail(s.matches) },
    { id: "pipeline", n: 3, label: "Pipeline", short: "Pipeline", to: "/raise/pipeline", done: progressed, detail: !s ? "" : total ? plural2(total, "investor", "investors") : "No investors yet" },
  ];
}

export interface NextAction { id: "profile" | "deck" | "matches" | "more" | "reach" | "work"; title: string; detail: string; cta: string; to: string }

/** The one thing to do next, in the order a raise goes. Never sends anything: every action opens a page where a person decides. */
export function nextAction(s: RaiseSummary): NextAction {
  const p = inputOf(s.profile.profile);
  const total = s.cuts.total;
  const facts = pipelineFacts(s.cuts);
  if (!profileIsReady(p)) return { id: "profile", title: "Tell us about your round", detail: "Add the round, the size and your sectors. It takes about three minutes, and investors are ranked from it with the reasons.", cta: "Set up your round", to: "/raise/profile" };
  if (!s.deck.deck) return { id: "deck", title: "Upload your pitch deck", detail: "Upload it once. Each investor then gets a private link, and you see when they open it.", cta: "Upload your deck", to: "/raise/profile#deck" };
  if (total === 0) {
    const fits = s.matches.counts ? s.matches.counts.strong + s.matches.counts.good : null;
    return { id: "matches", title: "Pick investors from your matches", detail: fits ? `${plural2(fits, "investor fits", "investors fit")} your round well. Add the ones you would be glad to talk to.` : "Investors are ranked for your round, each with the reasons. Add the ones you would be glad to talk to.", cta: "Review matches", to: "/raise/matches" };
  }
  if (total < 10) return { id: "more", title: "Add a few more investors", detail: `${plural2(total, "investor is", "investors are")} in your pipeline. Most rounds need 10 or more conversations, so aim for at least 10.`, cta: "Review matches", to: "/raise/matches" };
  if (!facts.progressed) return { id: "reach", title: "Reach out to your investors", detail: "Open an investor to share your deck, ask for a warm intro or note the first contact. Nothing is sent for you.", cta: "Open pipeline", to: "/raise/pipeline" };
  const waiting = s.cuts.by_stage.filter((x) => x.key === "contacted").reduce((n, x) => n + x.total, 0);
  return { id: "work", title: waiting ? `${plural2(waiting, "investor is", "investors are")} waiting on a reply` : "Keep your pipeline moving", detail: "Move investors as they reply, book calls and pass. The funnel shows where they drop off.", cta: "Open pipeline", to: "/raise/pipeline" };
}

/** The funnel of the raise, each stage counted cumulatively (an investor with a meeting was also contacted and replied; a pass keeps what was reached before it). */
export interface FunnelBar { key: "total" | "contacted" | "replied" | "meeting" | "term_sheet"; label: string; count: number; share: number; step: number | null }
export function funnelBars(cuts: Pick<FunnelCuts, "total" | "by_tier">): FunnelBar[] {
  const sum = (k: "contacted" | "replied" | "meeting" | "term_sheet") => cuts.by_tier.reduce((n, c) => n + (c[k] ?? 0), 0);
  const rows: Array<[FunnelBar["key"], string, number]> = [["total", "In pipeline", cuts.total], ["contacted", "Contacted", sum("contacted")], ["replied", "Replied", sum("replied")], ["meeting", "Meetings", sum("meeting")], ["term_sheet", "Term sheets", sum("term_sheet")]];
  return rows.map(([key, label, count], i) => {
    const prev = i === 0 ? null : rows[i - 1][2];
    return { key, label, count, share: cuts.total > 0 ? count / cuts.total : 0, step: prev ? Math.round((count / prev) * 100) : null };
  });
}

/** Views across every share link of the deck, and when it was last opened. */
export function deckViews(links: Array<{ view_count: number; last_viewed_at: string | null; status: string }>): { views: number; last: string | null; active: number } {
  let views = 0, last: string | null = null, active = 0;
  for (const l of links) {
    views += l.view_count;
    if (l.last_viewed_at && (!last || l.last_viewed_at > last)) last = l.last_viewed_at;
    if (l.status === "active") active++;
  }
  return { views, last, active };
}

/** The most a fit line holds: the second reason joins the first only when both fit on one line. */
export const FIT_LINE_MAX = 110;
/** The one line that explains the fit: the first reason, and the second too when both are short (the list shows the rest on demand). */
export function fitLine(reasons: string[]): { text: string; used: number } | null {
  const r = reasons.map((x) => x.trim()).filter(Boolean);
  if (!r.length) return null;
  const two = r.length > 1 ? `${r[0].replace(/\.?$/, ".")} ${r[1]}` : null;
  return two && two.length <= FIT_LINE_MAX ? { text: two, used: 2 } : { text: r[0], used: 1 };
}
