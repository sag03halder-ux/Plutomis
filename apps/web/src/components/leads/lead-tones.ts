import type { Tone } from "@/components/ds/tone";

/**
 * How a lead's grade, status and buying intent are coloured, in one place, built only from tokens (`--primary`, the status
 * tones in `ds/tone.ts`) so light and dark both hold. Labels still come from `lib/lead-score` and `lib/lead-status`; this file
 * only decides the colour. Colour is never the only signal: every chip also carries a word.
 */

/** Grade chips: one blue ramp, strongest first, the same family as the quality bar on the Lists page. */
export const GRADE_CHIP: Record<string, string> = {
  elite: "bg-primary text-primary-foreground",
  hot: "bg-primary/15 text-primary",
  warm: "bg-primary/[0.07] text-primary ring-1 ring-inset ring-primary/25",
  cold: "bg-muted text-muted-foreground",
};

/** Bars of the four score parts, strongest first. */
export const SCORE_PART_BAR: Record<string, string> = {
  profile_score: "bg-primary",
  engagement_score: "bg-primary/75",
  activity_score: "bg-primary/50",
  intent_score: "bg-primary/30",
};

const STATUS_TONE: Record<string, Tone> = {
  replied: "success",
  accepted: "success",
  completed: "success",
  messaged: "info",
  viewing_profile: "info",
  profile_viewed: "info",
  sending_message: "info",
  reacting_to_post: "info",
  commented: "info",
  endorsing_skill: "info",
  sending_inmail: "info",
  connection_sent: "warning",
  sending_connection: "warning",
  paused: "warning",
  declined: "danger",
  failed: "danger",
  bounced: "danger",
  cancelled: "danger",
};

/** The tone of a lead status; unknown, pending, ignored, archived and the rest are neutral. */
export function statusTone(status: string | null | undefined): Tone {
  return STATUS_TONE[status || "pending"] ?? "neutral";
}

/** The tone of a buying-intent level. */
export function intentTone(level: string | null | undefined): Tone {
  if (level === "high") return "success";
  if (level === "medium") return "warning";
  return "neutral";
}
