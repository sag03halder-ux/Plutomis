/**
 * Pure helpers of the funnel builder and the saved funnel screens: the rule catalogue (what a person can pick, in plain words), the
 * definition drafts, a client side check that mirrors the server's limits (the server stays the judge), plain-language summaries of
 * steps and rules, the drill-down link of one step into the Outreach view, and the presets.
 */
import type { FunnelAnchor, FunnelRequest, FunnelState } from "@/lib/api/funnel-api";
import type { DefaultPeriod, FunnelDefinition, FunnelStep, Rule, RuleType, SavedFunnel } from "@/lib/api/saved-funnels-api";
import { STAGE_LABELS } from "@/lib/funnel";
import { STATUS_LABELS } from "@/lib/lead-status";

export const MIN_STEPS = 2;
export const MAX_STEPS = 10;
export const MAX_RULES_PER_STEP = 6;
export const MAX_SAVED_FUNNELS = 50;
export const MAX_IDS = 20;
export const PERIOD_CHOICES: Array<{ value: string; label: string; period: DefaultPeriod }> = [
  { value: "all", label: "All time", period: { kind: "all" } },
  { value: "7", label: "Last 7 days", period: { kind: "last_days", days: 7 } },
  { value: "30", label: "Last 30 days", period: { kind: "last_days", days: 30 } },
  { value: "90", label: "Last 90 days", period: { kind: "last_days", days: 90 } },
  { value: "180", label: "Last 180 days", period: { kind: "last_days", days: 180 } },
  { value: "365", label: "Last 12 months", period: { kind: "last_days", days: 365 } },
];
export const periodValue = (p: DefaultPeriod): string => (p.kind === "all" ? "all" : String(p.days));
export const periodFromValue = (v: string): DefaultPeriod => PERIOD_CHOICES.find((c) => c.value === v)?.period ?? { kind: "all" };
export const periodText = (p: DefaultPeriod): string => (p.kind === "all" ? "all time" : `the last ${p.days} days`);

/** The built-in stages a step can be, in funnel order, with the group the picker shows them under. */
export const STAGE_CHOICES: Array<{ key: string; label: string; group: "Outreach" | "Replies and results" }> = [
  { key: "added", label: STAGE_LABELS.added!, group: "Outreach" },
  { key: "profile_viewed", label: STAGE_LABELS.profile_viewed!, group: "Outreach" },
  { key: "request_sent", label: STAGE_LABELS.request_sent!, group: "Outreach" },
  { key: "accepted", label: STAGE_LABELS.accepted!, group: "Outreach" },
  { key: "first_message", label: STAGE_LABELS.first_message!, group: "Outreach" },
  { key: "replied", label: STAGE_LABELS.replied!, group: "Replies and results" },
  { key: "qualified", label: STAGE_LABELS.qualified!, group: "Replies and results" },
  { key: "meeting_booked", label: STAGE_LABELS.meeting_booked!, group: "Replies and results" },
  { key: "meeting_held", label: STAGE_LABELS.meeting_held!, group: "Replies and results" },
  { key: "deal_won", label: STAGE_LABELS.deal_won!, group: "Replies and results" },
];

type Option = { value: string; label: string };
const opts = (pairs: Array<[string, string]>): Option[] => pairs.map(([value, label]) => ({ value, label }));

export const LEAD_STATUS_OPTIONS: Option[] = [
  "pending", "initialized", "viewing_profile", "profile_viewed", "connection_sent", "accepted", "messaged", "replied", "completed", "declined", "failed", "withdrawn",
  "paused", "archived", "bounced", "cancelled", "ignored",
].map((value) => ({ value, label: STATUS_LABELS[value] ?? value }));
export const CONNECTION_OPTIONS = opts([["not_requested", "No request sent yet"], ["request_pending", "Request sent, not accepted"], ["connected", "Connected"]]);
export const COMPANY_SIZE_OPTIONS = ["1-10", "11-50", "51-200", "201-500", "501-1000", "1001-5000", "5001-10000", "10001+"].map((v) => ({ value: v, label: `${v} employees` }));
export const DEAL_STATUS_OPTIONS = opts([["open", "Open"], ["won", "Won"], ["lost", "Lost"]]);
export const BOOKING_STATUS_OPTIONS = opts([
  ["pending", "Pending"], ["confirmed", "Confirmed"], ["rescheduled", "Rescheduled"], ["cancelled", "Cancelled"], ["completed", "Completed"], ["no_show", "No-show"], ["needs_attention", "Needs attention"],
]);
export const BOOKING_OUTCOME_OPTIONS = opts([["none", "No outcome yet"], ["held", "Held"], ["no_show", "No-show"], ["rescheduled", "Rescheduled"]]);
export const BOT_STATE_OPTIONS = opts([
  ["new_reply", "New reply"], ["answering", "Answering"], ["qualifying", "Qualifying"], ["objection", "Handling an objection"], ["scheduling", "Scheduling"], ["booked", "Booked"],
  ["handed_off", "Handed to a person"], ["human_active", "A person is handling it"], ["closed_lost", "Closed, lost"], ["closed_won", "Closed, won"], ["do_not_contact", "Do not contact"], ["paused", "Paused"],
]);

/** What each rule asks for. `source` names where the choices come from. */
export type RuleKind = "values" | "single" | "boolean" | "ids" | "text" | "timing";
export interface RuleSpec {
  type: RuleType;
  label: string;
  group: "Lead" | "Where the lead is" | "Company and CRM" | "Meetings and bot" | "Timing";
  kind: RuleKind;
  options?: Option[];
  /** For `ids`: which list the choices come from. */
  source?: "campaigns" | "lead_sheets" | "tags" | "deal_stages";
  hint?: string;
}

export const RULE_SPECS: RuleSpec[] = [
  { type: "lead_status", label: "Lead status", group: "Lead", kind: "values", options: LEAD_STATUS_OPTIONS, hint: "The status the lead has now" },
  { type: "connection_state", label: "Connection", group: "Lead", kind: "single", options: CONNECTION_OPTIONS },
  { type: "replied", label: "Has replied", group: "Lead", kind: "boolean" },
  { type: "email_present", label: "Has an email address", group: "Lead", kind: "boolean" },
  { type: "campaign", label: "Campaign", group: "Where the lead is", kind: "ids", source: "campaigns" },
  { type: "lead_sheet", label: "Lead sheet", group: "Where the lead is", kind: "ids", source: "lead_sheets" },
  { type: "tag", label: "Tag on the person", group: "Where the lead is", kind: "ids", source: "tags" },
  { type: "company_size", label: "Company size", group: "Company and CRM", kind: "values", options: COMPANY_SIZE_OPTIONS },
  { type: "industry", label: "Industry", group: "Company and CRM", kind: "text", hint: "Matches the lead's or the company's industry" },
  { type: "deal_status", label: "Deal status", group: "Company and CRM", kind: "values", options: DEAL_STATUS_OPTIONS },
  { type: "deal_stage", label: "Deal stage", group: "Company and CRM", kind: "ids", source: "deal_stages" },
  { type: "booking_status", label: "Meeting status", group: "Meetings and bot", kind: "values", options: BOOKING_STATUS_OPTIONS },
  { type: "booking_outcome", label: "Meeting outcome", group: "Meetings and bot", kind: "values", options: BOOKING_OUTCOME_OPTIONS },
  { type: "bot_state", label: "Bot conversation", group: "Meetings and bot", kind: "values", options: BOT_STATE_OPTIONS },
  { type: "within_days_of_previous", label: "Time since the step before", group: "Timing", kind: "timing", hint: "Needs a stage on this step and on the step before it. Uses exact times only" },
];
export const ruleSpec = (type: RuleType): RuleSpec => RULE_SPECS.find((s) => s.type === type) ?? RULE_SPECS[0]!;

/** A new rule of a type with a sensible first value (the editor shows it straight away). */
export function newRule(type: RuleType): Rule {
  switch (type) {
    case "lead_status": return { type, values: ["replied"] };
    case "connection_state": return { type, value: "connected" };
    case "replied": return { type, value: true };
    case "email_present": return { type, value: true };
    case "company_size": return { type, values: ["51-200"] };
    case "industry": return { type, op: "contains", values: [] };
    case "campaign": case "lead_sheet": case "tag": case "deal_stage": return { type, ids: [] };
    case "deal_status": return { type, values: ["won"] };
    case "booking_status": return { type, values: ["confirmed"] };
    case "booking_outcome": return { type, values: ["held"] };
    case "bot_state": return { type, values: ["booked"] };
    case "within_days_of_previous": return { type, op: "within", days: 7 };
  }
}

/** True when the rule has a value the server will accept (a rule with no values is not valid yet). */
export function ruleComplete(rule: Rule): boolean {
  if ("ids" in rule) return rule.ids.length > 0;
  if ("values" in rule) return rule.values.length > 0 && rule.values.every((v) => v.trim().length > 0);
  if (rule.type === "within_days_of_previous") return Number.isInteger(rule.days) && rule.days >= 1 && rule.days <= 365;
  return true;
}

export type Lookups = {
  campaigns: Map<string, string>;
  lead_sheets: Map<string, string>;
  tags: Map<string, string>;
  deal_stages: Map<string, string>;
};
export const emptyLookups = (): Lookups => ({ campaigns: new Map(), lead_sheets: new Map(), tags: new Map(), deal_stages: new Map() });

const list = (names: string[]): string => (names.length <= 2 ? names.join(" or ") : `${names.slice(0, 2).join(", ")} or ${names.length - 2} more`);

/** "Lead status is Replied or Messaged", "Company size is not 1-10". */
export function describeRule(rule: Rule, lookups: Lookups = emptyLookups()): string {
  const not = rule.negate ? "is not" : "is";
  const spec = ruleSpec(rule.type);
  const label = (o: Option[] | undefined, v: string) => o?.find((x) => x.value === v)?.label ?? v;
  switch (rule.type) {
    case "lead_status": case "company_size": case "deal_status": case "booking_status": case "booking_outcome": case "bot_state":
      return `${spec.label} ${not} ${list(rule.values.map((v) => label(spec.options, v)))}`;
    case "connection_state":
      return `${spec.label} ${not}: ${label(spec.options, rule.value)}`;
    case "replied": case "email_present":
      return rule.value !== !!rule.negate ? spec.label : `No: ${spec.label.toLowerCase()}`;
    case "industry":
      return `Industry ${rule.op === "contains" ? (rule.negate ? "does not contain" : "contains") : rule.negate ? "is not" : "is"} ${list(rule.values)}`;
    case "campaign": case "lead_sheet": case "tag": case "deal_stage": {
      const map = lookups[ruleSpec(rule.type).source!];
      return `${spec.label} ${not} ${list(rule.ids.map((id) => map.get(id) ?? "(removed)"))}`;
    }
    case "within_days_of_previous":
      return `${rule.negate ? "Not " : ""}${rule.op === "within" ? `within ${rule.days} days of` : `more than ${rule.days} days after`} the step before`;
  }
}

export const stepName = (step: FunnelStep, index: number): string =>
  step.label?.trim() || (step.stage ? STAGE_LABELS[step.stage] ?? step.stage : `Step ${index + 1}`);

// ---------------------------------------------------------------------------------------------- drafts

export const emptyStep = (stage?: string): FunnelStep => ({ ...(stage ? { stage } : {}), match: "all", rules: [] });

export const blankDefinition = (): FunnelDefinition => ({
  schema: 1,
  steps: [emptyStep("request_sent"), emptyStep("replied")],
  scope: {},
  period: { kind: "last_days", days: 90 },
  anchor: "contacted_in_period",
});

export interface Preset { id: string; name: string; description: string; definition: () => FunnelDefinition }
const def = (steps: FunnelStep[], extra: Partial<FunnelDefinition> = {}): FunnelDefinition => ({ ...blankDefinition(), steps, ...extra });
export const PRESETS: Preset[] = [
  { id: "outreach_to_reply", name: "Request to reply", description: "Request sent, accepted, first message, replied", definition: () => def(["request_sent", "accepted", "first_message", "replied"].map((s) => emptyStep(s))) },
  { id: "reply_to_meeting", name: "Reply to meeting", description: "Replied, qualified, meeting booked, meeting held", definition: () => def(["replied", "qualified", "meeting_booked", "meeting_held"].map((s) => emptyStep(s))) },
  {
    id: "large_companies",
    name: "Large companies only",
    description: "Request sent to replied, for companies with 201 or more employees",
    definition: () => def([
      { stage: "request_sent", match: "all", rules: [{ type: "company_size", values: ["201-500", "501-1000", "1001-5000", "5001-10000", "10001+"] }] },
      emptyStep("accepted"),
      emptyStep("replied"),
    ]),
  },
  {
    id: "fast_replies",
    name: "Fast replies",
    description: "Accepted, then replied within 3 days",
    definition: () => def([emptyStep("accepted"), { stage: "replied", match: "all", rules: [{ type: "within_days_of_previous", op: "within", days: 3 }] }]),
  },
];

/** Problems a draft has, in the words the builder shows (the server checks again, with the same limits). */
export function draftIssues(name: string, d: FunnelDefinition): string[] {
  const out: string[] = [];
  if (name.trim().length < 2) out.push("Give the funnel a name of at least 2 characters");
  if (d.steps.length < MIN_STEPS) out.push(`A funnel needs at least ${MIN_STEPS} steps`);
  if (d.steps.length > MAX_STEPS) out.push(`A funnel has at most ${MAX_STEPS} steps`);
  d.steps.forEach((s, i) => {
    const n = i + 1;
    if (!s.stage && s.rules.length === 0) out.push(`Step ${n} needs a stage or at least one rule`);
    if (!s.stage && s.rules.length > 0 && !s.label?.trim()) out.push(`Name step ${n}, it has no stage`);
    s.rules.forEach((r) => {
      if (!ruleComplete(r)) out.push(`Step ${n}: finish the rule "${ruleSpec(r.type).label}"`);
      if (r.type === "within_days_of_previous" && (i === 0 || !s.stage || !d.steps[i - 1]!.stage)) out.push(`Step ${n}: the timing rule needs a stage here and on the step before`);
    });
    if (s.rules.filter((r) => r.type === "within_days_of_previous").length > 1) out.push(`Step ${n}: use the timing rule once`);
  });
  if (d.scope.campaign_id && d.scope.lead_sheet_id) out.push("Pick a campaign or a lead sheet, not both");
  return out;
}

/** Stable text of a definition, to tell whether the editor has unsaved changes. */
export const definitionKey = (d: FunnelDefinition): string => JSON.stringify(d);

export const STEP_COUNT_TEXT = (n: number) => `${n} step${n === 1 ? "" : "s"}`;

// ---------------------------------------------------------------------------------------------- running and drilling

export interface SavedControls {
  /** Overrides the definition's scope when set. */
  campaign: string | null;
  sheet: string | null;
  range: "default" | "7d" | "30d" | "90d" | "all";
  anchor: FunnelAnchor | "default";
  breakdown: FunnelRequest["breakdown"];
  compare: boolean;
}
export const DEFAULT_SAVED_CONTROLS: SavedControls = { campaign: null, sheet: null, range: "default", anchor: "default", breakdown: "none", compare: false };

export interface SavedDrill {
  funnelId: string;
  step: number;
  version?: number | null;
  /** The label shown in the chip of the Outreach view: "Funnel name: step name". */
  label?: string;
  state?: FunnelState;
  campaign?: string | null;
  sheet?: string | null;
  from?: string | null;
  to?: string | null;
  anchor?: FunnelAnchor;
  tz?: string;
}

/** The Outreach view URL of the people behind one step of a saved funnel. The bar and that list are the same query. */
export function savedDrillUrl(d: SavedDrill): string {
  const sp = new URLSearchParams({ view: "outreach" });
  if (d.campaign) sp.set("campaign", d.campaign);
  else if (d.sheet) sp.set("sheet", d.sheet);
  sp.set("funnel_id", d.funnelId);
  sp.set("step", String(d.step));
  if (d.version) sp.set("fv", String(d.version));
  sp.set("state", d.state ?? "reached");
  if (d.label) sp.set("fl", d.label.slice(0, 100));
  if (d.from && d.to) {
    sp.set("from", d.from);
    sp.set("to", d.to);
    sp.set("anchor", d.anchor ?? "contacted_in_period");
    if (d.tz) sp.set("tz", d.tz);
  }
  return `/crm/people?${sp.toString()}`;
}

export const visibilityLabel = (v: SavedFunnel["visibility"]): string => (v === "workspace" ? "Shared with the workspace" : "Private");

const dayMs = 86_400_000;
const localDay = (instant: Date, tz: string): string => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
};
export const lastDays = (days: number, tz: string, now = new Date()): { from: string; to: string } => ({ from: localDay(new Date(now.getTime() - (days - 1) * dayMs), tz), to: localDay(now, tz) });

/** The period of a set of controls: the definition's default, a preset, or none. */
export function savedPeriod(c: Pick<SavedControls, "range">, def: FunnelDefinition, tz: string, now = new Date()): { from: string; to: string } | null {
  if (c.range === "all") return null;
  if (c.range === "default") return def.period.kind === "last_days" ? lastDays(def.period.days, tz, now) : null;
  return lastDays(Number.parseInt(c.range, 10), tz, now);
}

/** The run request of a set of controls. Everything is explicit (the definition's defaults are filled in here), so "all time" really is all time. */
export function toSavedRequest(c: SavedControls, def: FunnelDefinition, tz: string, now = new Date()) {
  const period = savedPeriod(c, def, tz, now);
  const anchor = c.anchor === "default" ? def.anchor : c.anchor;
  const overridden = !!(c.campaign || c.sheet);
  const scope = overridden ? (c.campaign ? { campaign_id: c.campaign } : { lead_sheet_id: c.sheet! }) : def.scope;
  return {
    scope: { ...scope },
    tz,
    ...(period ? { ...period, anchor } : {}),
    ...(c.breakdown && c.breakdown !== "none" ? { breakdown: c.breakdown } : {}),
    ...(c.compare && period ? { compare: "previous_period" as const } : {}),
  };
}

/** Saves a Blob as a file download (CSV exports). */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
