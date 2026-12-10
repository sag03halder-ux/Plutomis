import type { FunnelFilter, ListFilters } from "@/lib/api/crm-api";
import { ANCHOR_SHORT, DATE_RE, STAGE_LABELS, STATE_LABELS, periodLabel } from "@/lib/funnel";

/**
 * State of CRM People, kept in the URL so it can be linked and the back button works:
 *
 *   /crm/people?view=outreach&status=replied,messaged&sheet=<id>&q=<text>&sort=progression
 *   /crm/people?view=outreach&campaign=<id>
 *   /crm/people?view=outreach&by=campaigns        (the rail shows the campaign names, none selected)
 *
 * `view` absent means "All people". In both views the rail lists either the lead sheets or the campaigns (`by`), and
 * one name at a time can be selected: `sheet` or `campaign`, never both. The same three params mean the same in All people
 * (people with a lead in that sheet or campaign) and in Outreach (the leads), and they stay when the view is switched. Selecting a name filters the table, the counters and
 * the CSV to that lead sheet or campaign. `by` is only written while nothing is selected (a selection implies it).
 * A funnel bar opens the Outreach view with extra params (additive, ignored by older links):
 *   /crm/people?view=outreach&campaign=<id>&stage=replied&state=moved_on&from=2026-10-01&to=2026-10-31&anchor=contacted_in_period&tz=Europe/Berlin
 * `stage` (added, profile_viewed, request_sent, accepted, first_message, replied), `state` (reached, moved_on, waiting,
 * ended), `from` and `to` (the viewer's local dates, together), `anchor` and `tz`. They show as one removable chip.
 * Params of the two earlier versions still load: `list` (several lead sheets) keeps its first id as `sheet`, `campaignState`
 * is ignored and removed the next time the state is written.
 * The old Lead Tracker had no URL state of its own; /lead-tracker redirects here and its (optional) campaign, status and
 * q params are carried over by mapLegacyTrackerSearch.
 */

export type PeopleView = "all" | "outreach";
export type ScopeBy = "sheets" | "campaigns";
export const DEFAULT_SCOPE_BY: ScopeBy = "sheets";

export interface OutreachParams {
  view: PeopleView;
  /** Raw lead statuses, OR-ed: a person with ANY lead in one of them matches. */
  statuses: string[];
  /** The selected campaign (single selection), or null. */
  campaign: string | null;
  /** The selected lead sheet (single selection), or null. At most one of `campaign` and `sheet` is set. */
  sheet: string | null;
  /** Which names the rail lists: the lead sheets or the campaigns. */
  by: ScopeBy;
  q: string;
  sort: OutreachSort;
  /** The funnel bar the list was opened from, when there is one. Absent otherwise. */
  funnel?: FunnelParams;
  /** Only rows with meeting notes (`notes=1`). Absent when off. */
  notes?: boolean;
}

export interface FunnelParams {
  stage?: string;
  /** One step of a saved funnel (phase F4): its id, the 0-based step and, optionally, the saved version. Replaces `stage`. */
  funnel_id?: string;
  step?: number;
  version?: number;
  /** Only for the chip text ("Funnel name: step name"); never sent to the server. */
  label?: string;
  state?: "reached" | "moved_on" | "waiting" | "ended";
  from?: string;
  to?: string;
  anchor?: "contacted_in_period" | "added_in_period";
  tz?: string;
}
const FUNNEL_KEYS = ["stage", "state", "from", "to", "anchor", "tz"] as const;
/** URL names of the saved funnel params (funnel_id, step, version and the chip label). */
const SAVED_KEYS = ["funnel_id", "step", "fv", "fl"] as const;
const FUNNEL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const STAGE_PARAM_RE = /^[a-z_]{1,32}$/;
const STATES = ["reached", "moved_on", "waiting", "ended"] as const;
const ANCHORS = ["contacted_in_period", "added_in_period"] as const;
const TZ_RE = /^[A-Za-z0-9_+\-/]{1,64}$/;

/** Reads the funnel params; unknown or malformed values are dropped. A period needs both dates. */
export function parseFunnelParams(sp: URLSearchParams): FunnelParams | undefined {
  const stage = (sp.get("stage") ?? "").trim().toLowerCase();
  const out: FunnelParams = {};
  const fid = (sp.get("funnel_id") ?? "").trim();
  const step = Number(sp.get("step"));
  if (FUNNEL_ID_RE.test(fid) && Number.isInteger(step) && step >= 0 && step <= 9 && sp.get("step") !== null) {
    out.funnel_id = fid;
    out.step = step;
    const fv = Number(sp.get("fv"));
    if (Number.isInteger(fv) && fv >= 1) out.version = fv;
    const fl = (sp.get("fl") ?? "").trim().slice(0, 100);
    if (fl) out.label = fl;
    const state = sp.get("state");
    out.state = (STATES as readonly string[]).includes(state ?? "") ? (state as FunnelParams["state"]) : "reached";
  } else if (STAGE_PARAM_RE.test(stage)) {
    out.stage = stage;
    const state = sp.get("state");
    out.state = (STATES as readonly string[]).includes(state ?? "") ? (state as FunnelParams["state"]) : "reached";
  }
  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";
  if (DATE_RE.test(from) && DATE_RE.test(to) && from <= to) {
    out.from = from;
    out.to = to;
    const anchor = sp.get("anchor");
    out.anchor = (ANCHORS as readonly string[]).includes(anchor ?? "") ? (anchor as FunnelParams["anchor"]) : "contacted_in_period";
    const tz = sp.get("tz") ?? "";
    if (TZ_RE.test(tz)) out.tz = tz;
  }
  return out.stage || out.funnel_id || out.from ? out : undefined;
}

/** The API filter of the funnel params. */
export const funnelToFilter = (f: FunnelParams | undefined): { funnel?: FunnelFilter } => {
  if (!f) return {};
  const { label: _label, ...rest } = f;
  return { funnel: rest };
};

/** The chip text: "Replied, moved on, Oct 1 to Oct 31, contacted cohort". */
export function funnelChipLabel(f: FunnelParams): string {
  const parts: string[] = [];
  if (f.funnel_id) parts.push(f.label || `Saved funnel, step ${(f.step ?? 0) + 1}`, STATE_LABELS[f.state ?? "reached"]);
  else if (f.stage) parts.push(STAGE_LABELS[f.stage] ?? f.stage.replace(/_/g, " "), STATE_LABELS[f.state ?? "reached"]);
  if (f.from && f.to) parts.push(periodLabel(f.from, f.to), ANCHOR_SHORT[f.anchor ?? "contacted_in_period"]);
  return parts.join(", ");
}

export const OUTREACH_SORTS = [
  { value: "recent", label: "Recent activity" },
  { value: "progression", label: "Furthest along" },
  { value: "score", label: "Lead score" },
  { value: "name", label: "Name (A-Z)" },
] as const;
export type OutreachSort = (typeof OUTREACH_SORTS)[number]["value"];
export const DEFAULT_OUTREACH_SORT: OutreachSort = "recent";

/** The headline numbers, in the order a lead moves through the sequence. Each one is a one-click status filter. */
export const OUTREACH_TILES: Array<{ key: string; label: string; statuses: string[]; hint: string }> = [
  { key: "replied", label: "Replied", statuses: ["replied"], hint: "People waiting for your answer" },
  { key: "accepted", label: "Connected", statuses: ["accepted", "messaged"], hint: "Accepted your request" },
  { key: "waiting", label: "Waiting", statuses: ["connection_sent"], hint: "Request sent, no answer yet" },
  { key: "queued", label: "In the queue", statuses: ["pending", "initialized", "viewing_profile", "profile_viewed", "sending_connection"], hint: "Not contacted yet" },
  { key: "problem", label: "Needs a look", statuses: ["failed", "bounced", "declined", "withdrawn"], hint: "Failed, bounced, declined or withdrawn" },
];

export const sumCounts = (counts: Record<string, number>, statuses: string[]): number => statuses.reduce((n, s) => n + (counts[s] ?? 0), 0);

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const cleanId = (raw: string | null | undefined): string | null => {
  const v = (raw ?? "").trim();
  return ID_RE.test(v) ? v : null;
};
/** The first valid id of a comma separated or repeated param (the earlier multi-select lists keep their first entry). */
const firstId = (raw: string[]): string | null => raw.flatMap((v) => v.split(",")).map(cleanId).find((v): v is string => !!v) ?? null;

const STATUS_RE = /^[a-z_]{1,50}$/;
const cleanStatuses = (raw: string | null): string[] =>
  [...new Set((raw ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => s && s !== "all" && STATUS_RE.test(s)))].slice(0, 25);

export function parseOutreachParams(sp: URLSearchParams): OutreachParams {
  const sort = sp.get("sort");
  const outreach = sp.get("view") === "outreach";
  // the lead sheet or campaign selection is shared by both views
  const campaign = cleanId(sp.get("campaign"));
  const sheet = !campaign ? cleanId(sp.get("sheet")) ?? firstId(sp.getAll("list")) : null;
  return {
    view: outreach ? "outreach" : "all",
    statuses: cleanStatuses(sp.get("status")),
    campaign,
    sheet,
    by: campaign ? "campaigns" : sheet ? "sheets" : sp.get("by") === "campaigns" ? "campaigns" : DEFAULT_SCOPE_BY,
    q: sp.get("q") ?? "",
    sort: OUTREACH_SORTS.some((s) => s.value === sort) ? (sort as OutreachSort) : DEFAULT_OUTREACH_SORT,
    ...(outreach ? funnelOf(sp) : {}),
    ...(outreach && sp.get("notes") === "1" ? { notes: true } : {}),
  };
}
const funnelOf = (sp: URLSearchParams): { funnel?: FunnelParams } => {
  const funnel = parseFunnelParams(sp);
  return funnel ? { funnel } : {};
};

/** Writes the view state into a copy of `base`, leaving unrelated params alone and dropping defaults. */
export function writeOutreachParams(base: URLSearchParams, next: Partial<OutreachParams>): URLSearchParams {
  const sp = new URLSearchParams(base);
  const set = (key: string, value: string | null) => (value ? sp.set(key, value) : sp.delete(key));
  // params of the earlier versions are dropped whenever the state is written
  sp.delete("list");
  sp.delete("campaignState");
  if (next.view !== undefined) {
    if (next.view === "outreach") sp.set("view", "outreach");
    else {
      // the lead sheet or campaign selection (campaign, sheet, by) is the same filter in both views and stays
      for (const k of ["view", "status", "sort", "q", "notes", ...FUNNEL_KEYS, ...SAVED_KEYS]) sp.delete(k);
    }
  }
  if (next.statuses !== undefined) set("status", next.statuses.length ? next.statuses.join(",") : null);
  // single selection: choosing a campaign clears the sheet and the other way round
  if (next.campaign !== undefined) {
    set("campaign", cleanId(next.campaign));
    if (next.campaign) sp.delete("sheet");
  }
  if (next.sheet !== undefined) {
    set("sheet", cleanId(next.sheet));
    if (next.sheet) sp.delete("campaign");
  }
  if (next.by !== undefined && !sp.has("campaign") && !sp.has("sheet")) set("by", next.by === DEFAULT_SCOPE_BY ? null : next.by);
  if (sp.has("campaign") || sp.has("sheet")) sp.delete("by");
  if (next.notes !== undefined) set("notes", next.notes ? "1" : null);
  if (next.q !== undefined) set("q", next.q.trim() || null);
  if (next.sort !== undefined) set("sort", next.sort === DEFAULT_OUTREACH_SORT ? null : next.sort);
  // the funnel filter: `null` removes it, an object replaces it
  if ("funnel" in next) {
    for (const k of [...FUNNEL_KEYS, ...SAVED_KEYS]) sp.delete(k);
    const f = next.funnel;
    if (f) for (const k of FUNNEL_KEYS) if (f[k]) sp.set(k, f[k]!);
    if (f?.funnel_id && f.step !== undefined) {
      sp.set("funnel_id", f.funnel_id);
      sp.set("step", String(f.step));
      if (f.version) sp.set("fv", String(f.version));
      if (f.label) sp.set("fl", f.label);
    }
  }
  return sp;
}

/** Where /lead-tracker goes: the Outreach view, with the old campaign, status and q params mapped over. */
export function mapLegacyTrackerSearch(search: string): string {
  const old = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const next = new URLSearchParams({ view: "outreach" });
  const status = cleanStatuses(old.get("status"));
  if (status.length) next.set("status", status.join(","));
  const campaign = cleanId(old.get("campaign") || old.get("campaign_id"));
  const sheet = firstId([...old.getAll("sheet"), ...old.getAll("list"), ...old.getAll("lists"), ...old.getAll("lead_sheet_id")]);
  if (campaign) next.set("campaign", campaign);
  else if (sheet) next.set("sheet", sheet);
  const q = (old.get("q") ?? old.get("search") ?? "").trim();
  if (q) next.set("q", q);
  return `/crm/people?${next.toString()}`;
}

/** The selection of the URL state, as the API filters: one lead sheet or one campaign. Empty values are left out. */
export function scopeFromParams(p: Pick<OutreachParams, "campaign" | "sheet">): Pick<ListFilters, "campaign_id" | "lead_sheet_ids"> {
  if (p.campaign) return { campaign_id: p.campaign };
  if (p.sheet) return { lead_sheet_ids: [p.sheet] };
  return {};
}

/** The inverse, for restoring a saved view: both fields are set, absent ones clear the selection. A view saved by an earlier version with several lists keeps the first. */
export function paramsFromScope(f: ListFilters): Pick<OutreachParams, "campaign" | "sheet"> & { by?: ScopeBy } {
  const campaign = cleanId(f.campaign_id);
  const sheet = campaign ? null : firstId(f.lead_sheet_ids ?? []);
  return { campaign, sheet, ...(campaign ? { by: "campaigns" as const } : sheet ? { by: "sheets" as const } : {}) };
}

/** The filters without the selection (what the filter bar itself owns). Also drops the campaign status of the earlier version. */
export function withoutScope(f: ListFilters): ListFilters {
  const { campaign_id: _c, lead_sheet_ids: _l, campaign_state: _s, ...rest } = f;
  return rest;
}

/** A saved filter set with its selection normalised to one sheet or campaign, so it compares equal to what the URL state produces. */
export function normalizeScope(f: ListFilters): ListFilters {
  return { ...withoutScope(f), ...scopeFromParams(paramsFromScope(f)) };
}

export const hasScope = (p: Pick<OutreachParams, "campaign" | "sheet">): boolean => !!(p.campaign || p.sheet);

/** The status buttons: a tile is active when the selected statuses are exactly its statuses. */
export const sameStatuses = (a: string[], b: string[]): boolean => a.length === b.length && a.every((s) => b.includes(s));

/** Toggles a name of the rail: selecting the selected one again clears it. */
export function toggleScope(p: Pick<OutreachParams, "campaign" | "sheet">, by: ScopeBy, id: string): { campaign: string | null; sheet: string | null; by: ScopeBy } {
  const current = by === "campaigns" ? p.campaign : p.sheet;
  if (current === id) return { campaign: null, sheet: null, by };
  return by === "campaigns" ? { campaign: id, sheet: null, by } : { campaign: null, sheet: id, by };
}
