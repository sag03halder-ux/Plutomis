import type { Severity, ModelState } from "@/lib/api/brain-check-api";
import type { Tone } from "@/components/ds";

export const SEVERITY_TONE: Record<Severity, Tone> = { high: "danger", medium: "warning", low: "info", info: "neutral" };
export const SEVERITY_LABEL: Record<Severity, string> = { high: "High", medium: "Medium", low: "Low", info: "Note" };
export const AREA_ORDER = ["messaging", "pricing", "audience", "bot", "content", "booking", "setup", "coverage", "consistency"] as const;

export function scoreTone(score: number | null): Tone {
  if (score === null) return "neutral";
  return score >= 80 ? "success" : score >= 55 ? "warning" : "danger";
}

export const SKIPPED_LABEL: Record<string, string> = { pricing: "Pricing against the SOP", bot_setup: "Bot setup against the SOP", contradictions: "Contradictions between documents", answer_drafts: "Drafting answers for gaps" };
export const SKIP_REASON: Record<string, string> = { budget: "the daily model budget is used up", unavailable: "the model could not be reached", no_sop: "there is no SOP to read" };

/** `credits`: AI credits are enforced, so the daily model limit is called what it is, a safety limit (credits are the allowance). */
export function skipReason(reason: string, credits = false): string {
  return reason === "budget" && credits ? "the daily safety limit is reached" : SKIP_REASON[reason] ?? reason;
}

export function modelStateText(s: ModelState | undefined, credits = false): string {
  switch (s) {
    case "used": return "Judged checks ran with the model";
    case "budget": return credits ? "Judged checks paused: the daily safety limit is reached" : "Judged checks paused: model budget used up";
    case "unavailable": return "Judged checks skipped: the model could not be reached";
    case "disabled": return "Judged checks are off for scheduled runs";
    default: return "Deterministic checks only";
  }
}

export const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export function listText(v: string | string[] | null | undefined): string {
  if (v === null || v === undefined) return "";
  return Array.isArray(v) ? v.join(", ") : v;
}
