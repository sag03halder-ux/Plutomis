/**
 * Funnel client: POST /api/v1/funnel (api-server routes/funnel). The workspace goes in the x-workspace-id header that
 * apiJson adds. The server computes every number; this module only types the answer.
 */
import { apiJson } from "./http";

export type FunnelAnchor = "contacted_in_period" | "added_in_period";
export type FunnelBreakdown = "campaign" | "lead_sheet" | "account" | "actor" | "none";
export type TrendBucket = "day" | "week" | "month";
export type FunnelState = "reached" | "moved_on" | "waiting" | "ended";

export interface FunnelRate {
  numerator: number;
  denominator: number;
  /** Null under 5 (counts only) and for an empty denominator. */
  rate: number | null;
  /** Fewer than 20 leads in the denominator. */
  directional: boolean;
  counts_only: boolean;
}

/** Time between a stage and the one it is measured against, from exact events only. */
export interface FunnelTimeBlock {
  from: string;
  /** Leads with both exact times. */
  n: number;
  /** Null under 5 leads (counts only). */
  median_seconds: number | null;
  p75_seconds: number | null;
  directional: boolean;
  counts_only: boolean;
  /** n of the leads that reached the stage. */
  coverage: { n: number; of: number };
}
export interface FunnelComparison {
  reached: number;
  step: FunnelRate | null;
  overall: FunnelRate | null;
  /** Percentage points; null unless both samples are 20 or more. */
  delta_points: number | null;
  comparable: boolean;
}

export interface FunnelStage {
  key: string;
  label: string;
  hint: string;
  tracked: true;
  /** The stage the step conversion and the time are measured against. */
  parent: string | null;
  ignored_stopped: number;
  /** Bot and booking stages: leads that reached the stage without having reached the parent. */
  outside_parent?: number;
  /** Meeting sources, no-shows, cancellations (meetings) and won value per currency (deals). */
  detail?: Record<string, unknown>;
  time_from_parent?: FunnelTimeBlock;
  previous?: FunnelComparison;
  reached: number;
  people: number;
  implied: number;
  inferred: number;
  quality: "exact" | "inferred";
  /** Null when no later stage is tracked yet. */
  moved_on: number | null;
  waiting: number;
  ended: number;
  ignored_excluded: number;
  step: FunnelRate | null;
  overall: FunnelRate | null;
}
export interface UntrackedStage {
  key: string;
  label: string;
  tracked: false;
  reason: string;
}

export interface FunnelBreakdownRow {
  id: string | null;
  label: string;
  leads: number;
  stages: Record<string, { reached: number; step: FunnelRate | null }>;
}

export interface BiggestLeak {
  kind: "biggest_leak";
  from_stage: string;
  to_stage: string;
  from_label: string;
  to_label: string;
  sample: number;
  lost: number;
  waiting: number;
  ended: number;
  directional: boolean;
}

export interface SlowestStep {
  kind: "slowest_step";
  from_stage: string;
  to_stage: string;
  from_label: string;
  to_label: string;
  median_seconds: number;
  p75_seconds: number | null;
  n: number;
  directional: boolean;
  waits_on: "lead" | "us" | "schedule";
}
export interface BestGroup {
  kind: "best_group";
  dimension: string;
  metric: "reply_rate";
  id: string | null;
  label: string;
  numerator: number;
  denominator: number;
  rate: number;
  runner_up: { label: string; numerator: number; denominator: number; rate: number } | null;
  clear: boolean;
  directional: boolean;
}
export type FunnelInsight = BiggestLeak | SlowestStep | BestGroup;

export interface TrendPoint {
  label: string;
  start_utc: string;
  end_utc: string;
  days: number;
  partial: boolean;
  maturing: boolean;
  leads: number;
  stages: Record<string, { reached: number; step: FunnelRate | null }>;
}
export interface FunnelTrend {
  bucket: TrendBucket;
  tz: string;
  from: string;
  to: string;
  anchor: FunnelAnchor;
  points: TrendPoint[];
}

export interface FunnelResult {
  meta: {
    unit: "lead";
    tz: string;
    anchor: FunnelAnchor;
    from: string | null;
    to: string | null;
    bounds_utc: { from: string; to: string } | null;
    generated_at: string;
    scope: { campaign_id: string | null; lead_sheet_id: string | null };
    excluded: { ignored: number; undated: number };
    total_leads: number;
    previous: { from: string; to: string; total_leads: number } | null;
    tracking_since: Record<string, string>;
    times_truncated: boolean;
  };
  stages: Array<FunnelStage | UntrackedStage>;
  breakdown: { dimension: Exclude<FunnelBreakdown, "none">; rows: FunnelBreakdownRow[]; truncated: boolean } | null;
  trend: FunnelTrend | null;
  insights: FunnelInsight[];
}

export interface FunnelRequest {
  scope?: { campaign_id?: string; lead_sheet_id?: string };
  anchor?: FunnelAnchor;
  from?: string;
  to?: string;
  tz?: string;
  breakdown?: FunnelBreakdown;
  trend?: TrendBucket;
  compare?: "none" | "previous_period";
  /** false skips the time between stages (the dashboard widget). */
  times?: boolean;
}

export const funnelApi = {
  run: async (req: FunnelRequest, signal?: AbortSignal): Promise<FunnelResult> =>
    (await apiJson<{ success: true; data: FunnelResult }>("/api/v1/funnel", { method: "POST", body: req, signal })).data,
};

export interface QualifiedMark {
  /** ISO time of the mark. */
  at: string | null;
  /** Who made it: a person, the AI bot or the system. */
  by: "human" | "bot" | "system" | "contact";
  actor_id: string | null;
  /** Where it was written: human (a person's mark), derived (the bot's qualified transitions), backfill, hook, drift. */
  source: string;
  note: string | null;
}

/** A person marks a reply as qualified, with an optional note. Append-only: there is no way to take it back. */
export const markQualified = async (leadId: string, note?: string): Promise<{ lead_id: string; qualified: true; newly_marked: boolean }> =>
  (await apiJson<{ success: true; data: { lead_id: string; qualified: true; newly_marked: boolean } }>("/api/v1/funnel/qualified", { method: "POST", body: { lead_id: leadId, ...(note?.trim() ? { note: note.trim() } : {}) } })).data;

/** Every qualified mark of a lead, oldest first. */
export const qualifiedHistory = async (leadId: string, signal?: AbortSignal): Promise<{ lead_id: string; marks: QualifiedMark[] }> =>
  (await apiJson<{ success: true; data: { lead_id: string; marks: QualifiedMark[] } }>(`/api/v1/funnel/qualified/${encodeURIComponent(leadId)}`, { signal })).data;
