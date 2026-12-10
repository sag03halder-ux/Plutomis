/**
 * The five status tones and what each means across the product. Colour never carries meaning alone: every badge,
 * chip or dot is paired with a word or an icon.
 *
 *   success  working or good      Active, Connected, Running, Posted, Replied, Healthy, Done
 *   info     waiting or informing Scheduled, In progress, Request sent, Waiting for working hours, Daily limit reached
 *   warning  needs a person       Needs review, Needs a look, Draft needs edit, Low balance
 *   danger   broken or negative   Failed, Declined, Disconnected, Rejected, Overdue
 *   neutral  inactive             Draft, Idle, Pending, Paused, Queued, Backlog, Not set up
 */
export type Tone = "success" | "info" | "warning" | "danger" | "neutral";

export const TONES: readonly Tone[] = ["success", "info", "warning", "danger", "neutral"] as const;

/** Tinted pill: background tint plus readable text. */
export const toneSurface: Record<Tone, string> = {
  success: "bg-success-bg text-success-fg",
  info: "bg-info-bg text-info-fg",
  warning: "bg-warning-bg text-warning-fg",
  danger: "bg-danger-bg text-danger-fg",
  neutral: "bg-neutral-bg text-neutral-fg",
};

/** Dots, bars and icons. */
export const toneSolid: Record<Tone, string> = {
  success: "bg-success",
  info: "bg-info",
  warning: "bg-warning",
  danger: "bg-danger",
  neutral: "bg-neutral",
};

/** Text on the page background. */
export const toneText: Record<Tone, string> = {
  success: "text-success-fg",
  info: "text-info-fg",
  warning: "text-warning-fg",
  danger: "text-danger-fg",
  neutral: "text-neutral-fg",
};

/** Border for banners and alert rows. */
export const toneBorder: Record<Tone, string> = {
  success: "border-success/30",
  info: "border-info/30",
  warning: "border-warning/40",
  danger: "border-danger/30",
  neutral: "border-border",
};
