/**
 * Pure helpers of the Assist screens (phase B2/B4): wording for the guard rail events and hold reasons, the share of a cap
 * used, and the rates of the Performance tab with their sample-size caveat. No React, no network, unit tested in
 * lib/__tests__/bot-autonomy.test.ts. Copy is plain: no em dashes.
 */
import type { AutonomyEvent, DraftView, MetricsTotals } from "@/lib/api/bot-api";

/** Below this many items a percentage is shown as directional only (same rule as the funnel). */
export const DIRECTIONAL_BELOW = 20;

export const EVENT_LABEL: Record<string, string> = {
  auto_sent: "Sent a reply by itself",
  audit_failed_at_send: "The final safety check refused a reply",
  anomaly_paused: "The bot was paused by the guard rails",
  assist_paused: "Assist was paused",
  assist_resumed: "Assist was resumed",
  budget_exhausted: "The daily model budget ran out",
  sample_marked: "A sampled reply was marked",
  autopilot_sent: "Autopilot sent a message by itself",
  autopilot_held: "Autopilot did not send a message by itself",
  autopilot_decision: "Autopilot decided on a reply",
  anomaly_signal: "A warning sign raised the confidence bar for 24 hours",
  send_failed: "LinkedIn refused a message",
  booking_done: "The bot booked a meeting",
  booking_failed: "A booking could not be completed",
  account_paused: "The bot was paused on a LinkedIn account",
  account_resumed: "The bot was resumed on a LinkedIn account",
  account_downgraded: "A LinkedIn account dropped to drafts only after a restriction signal",
  account_restored: "Automatic sending was switched back on for a LinkedIn account",
  nudge_sent: "Autopilot sent its one nudge after silence",
};

/** Why Autopilot held a message back or handed it over, in plain words. */
export const AUTOPILOT_REASON_LABEL: Record<string, string> = {
  autopilot_not_low_risk: "not low risk",
  autopilot_low_confidence: "not confident enough",
  objection_round_limit: "a second objection round",
  objection_not_auto: "an objection it does not answer by itself",
  not_in_matrix: "a kind of message it does not send by itself",
  cap_reached: "a daily or hourly limit",
  cap_bookings: "the daily booking limit",
  config_changed: "the bot changed after the reply was written",
  engine_off: "Autopilot is switched off",
  autopilot_gate: "our own checks on the bot were not finished",
  turn_cap: "the reply limit of the conversation",
};

/** One sentence for an event of the guard rail log. */
export function describeEvent(e: Pick<AutonomyEvent, "kind" | "detail">): string {
  const base = EVENT_LABEL[e.kind] ?? e.kind.replace(/_/g, " ");
  const d = (e.detail ?? {}) as Record<string, any>;
  if (e.kind === "anomaly_paused" && Array.isArray(d.findings) && d.findings[0]?.message) return `${base}: ${d.findings[0].message}`;
  if (e.kind === "assist_paused" && d.detail) return `${base}: ${d.detail}`;
  if (e.kind === "sample_marked" && d.verdict) return `A sampled reply was marked ${d.verdict}`;
  if (e.kind === "audit_failed_at_send" && Array.isArray(d.failed) && d.failed[0]) return `${base}: ${d.failed[0]}`;
  if ((e.kind === "autopilot_held" || e.kind === "autopilot_decision") && typeof d.reason === "string" && d.action !== "send") {
    if (e.kind === "autopilot_decision" && d.action === "none") return "Autopilot had nothing to send";
    return `${e.kind === "autopilot_decision" ? "Autopilot handed a conversation to a person" : base}: ${AUTOPILOT_REASON_LABEL[d.reason] ?? String(d.reason).replace(/_/g, " ")}`;
  }
  return base;
}

/** Share of a cap used, 0 to 1 (capped at 1), safe for a zero limit. */
export function shareOf(used: number, limit: number): number {
  if (!(limit > 0)) return 0;
  return Math.min(1, Math.max(0, used / limit));
}

export type Tone = "ok" | "warn" | "full";
export const toneOf = (share: number): Tone => (share >= 1 ? "full" : share >= 0.8 ? "warn" : "ok");

export const formatCount = (n: number) => n.toLocaleString("en-US");
/** 1,234,567 as "1.2M", 45,000 as "45k", small numbers as they are. */
export function compact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(n);
}

export interface Rate {
  numerator: number;
  denominator: number;
  /** "12 percent" or null when there is nothing to divide */
  percent: string | null;
  /** fewer than DIRECTIONAL_BELOW items: shown with "directional only" */
  directional: boolean;
}
export function rate(numerator: number, denominator: number): Rate {
  if (denominator <= 0) return { numerator, denominator, percent: null, directional: true };
  const p = (numerator / denominator) * 100;
  return { numerator, denominator, percent: `${p >= 10 || Number.isInteger(p) ? Math.round(p) : p.toFixed(1)} percent`, directional: denominator < DIRECTIONAL_BELOW };
}

export interface PerformanceTiles {
  sent: number;
  autoShare: Rate;
  editRate: Rate;
  rejectRate: Rate;
  handoffRate: Rate;
  badRate: Rate;
  stops: number;
  auditFailures: number;
  tokens: number;
}

/** The tiles of the Performance tab from the totals of a window. */
export function performanceTiles(t: MetricsTotals): PerformanceTiles {
  const sentByPerson = t.approved + t.edited;
  const sent = sentByPerson + t.auto_sent;
  const reviewed = t.sampled_good + t.sampled_bad;
  return {
    sent,
    autoShare: rate(t.auto_sent, sent),
    editRate: rate(t.edited, sentByPerson),
    rejectRate: rate(t.rejected, t.approved + t.edited + t.rejected),
    handoffRate: rate(t.handoffs, t.turns),
    badRate: rate(t.sampled_bad, reviewed),
    stops: t.stop_requests,
    auditFailures: t.audit_failures,
    tokens: t.tokens_in + t.tokens_out,
  };
}

/** Why a person is asked about a draft, most serious first, at most `max` sentences. */
export function riskReasonLines(d: Pick<DraftView, "risk_reasons">, max = 3): string[] {
  return [...d.risk_reasons]
    .sort((a, b) => (a.level === b.level ? 0 : a.level === "high" ? -1 : 1))
    .slice(0, max)
    .map((r) => r.message);
}

export const RISK_LABEL: Record<"low" | "medium" | "high", string> = { low: "Low risk", medium: "Needs your look", high: "Needs your decision" };

export const SAMPLE_REASON_LABEL: Record<string, string> = { random: "Random sample", soft_flag: "Worth a second look", first_20: "One of the first 20" };

export const MARK_REASON_LABEL: Record<string, string> = {
  fabricated_fact: "Made up a fact",
  wrong_info: "Wrong information",
  tone: "Tone",
  too_long: "Too long",
  should_hand_off: "Should have gone to a person",
  other: "Other",
};

/** A criterion of the graduation report as a short value: a share in percent or a count. */
export function criterionValue(c: { value: number | null; unit: "count" | "share" }): string {
  if (c.value === null) return "No data yet";
  if (c.unit === "share") {
    const p = c.value * 100;
    return `${p >= 10 || Number.isInteger(p) ? Math.round(p) : p.toFixed(1)} percent`;
  }
  return formatCount(c.value);
}
