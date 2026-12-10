import type { Tone } from "@/components/ds/tone";

/**
 * Which status tone a lead's status gets. The words come from `lib/lead-status.ts` (`statusLabel`); this only picks the colour
 * family, and every chip also carries its word, so colour is never the only signal.
 *   success  the person said yes or the sequence finished
 *   info     something is happening or we are waiting on them
 *   warning  paused, needs a person
 *   danger   it went wrong or they said no
 *   neutral  not started, or taken out
 */
const TONES: Record<string, Tone> = {
  replied: "success",
  accepted: "success",
  completed: "success",
  messaged: "info",
  connection_sent: "info",
  viewing_profile: "info",
  profile_viewed: "info",
  sending_message: "info",
  sending_connection: "info",
  reacting_to_post: "info",
  endorsing_skill: "info",
  commented: "info",
  sending_inmail: "info",
  paused: "warning",
  declined: "danger",
  failed: "danger",
  bounced: "danger",
  cancelled: "danger",
  pending: "neutral",
  initialized: "neutral",
  withdrawn: "neutral",
  archived: "neutral",
  ignored: "neutral",
};

export function leadStatusTone(status: string | null | undefined): Tone {
  return TONES[status || "pending"] ?? "neutral";
}
