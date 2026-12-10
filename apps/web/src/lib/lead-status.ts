/** How lead statuses are shown to people (the database keeps the raw values). */
export const STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  initialized: "Queued",
  viewing_profile: "Viewing profile",
  profile_viewed: "Profile viewed",
  sending_connection: "Sending request",
  connection_sent: "Request sent",
  accepted: "Connected",
  sending_message: "Sending message",
  reacting_to_post: "Reacting to post",
  endorsing_skill: "Endorsing skill",
  messaged: "Messaged",
  replied: "Replied",
  completed: "Completed",
  declined: "Declined",
  bounced: "Bounced",
  withdrawn: "Withdrawn",
  cancelled: "Cancelled",
  failed: "Failed",
  paused: "Paused",
  archived: "Archived",
  sending_inmail: "Sending InMail",
  commented: "Commented",
  ignored: "Ignored",
};

export const STATUS_COLORS: Record<string, string> = {
  replied: "bg-teal-100 text-teal-800 dark:bg-teal-500/15 dark:text-teal-300",
  accepted: "bg-green-100 text-green-800 dark:bg-green-500/15 dark:text-green-300",
  messaged: "bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300",
  completed: "bg-green-100 text-green-800 dark:bg-green-500/15 dark:text-green-300",
  connection_sent: "bg-orange-100 text-orange-800 dark:bg-orange-500/15 dark:text-orange-300",
  declined: "bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300",
  failed: "bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300",
  bounced: "bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300",
  cancelled: "bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300",
  viewing_profile: "bg-blue-100 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300",
  profile_viewed: "bg-blue-100 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300",
  sending_message: "bg-blue-100 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300",
  sending_connection: "bg-yellow-100 text-yellow-800 dark:bg-yellow-500/15 dark:text-yellow-300",
  paused: "bg-yellow-100 text-yellow-800 dark:bg-yellow-500/15 dark:text-yellow-300",
  reacting_to_post: "bg-indigo-100 text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-300",
  commented: "bg-indigo-100 text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-300",
  endorsing_skill: "bg-purple-100 text-purple-800 dark:bg-purple-500/15 dark:text-purple-300",
  sending_inmail: "bg-purple-100 text-purple-800 dark:bg-purple-500/15 dark:text-purple-300",
  ignored: "bg-slate-200 text-slate-700 dark:bg-slate-500/20 dark:text-slate-300",
};
const NEUTRAL = "bg-gray-100 text-gray-800 dark:bg-gray-500/15 dark:text-gray-300";

/** "some_status" -> a readable label, for statuses this file does not know. */
export function statusLabel(status: string | null | undefined): string {
  const s = status || "pending";
  if (STATUS_LABELS[s]) return STATUS_LABELS[s];
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function statusColor(status: string | null | undefined): string {
  return STATUS_COLORS[status || "pending"] ?? NEUTRAL;
}

/** Whole days since a date, or null. */
export function daysSince(value: string | null | undefined, now: number = Date.now()): number | null {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : Math.max(0, Math.floor((now - t) / 86_400_000));
}

export function relativeDays(value: string | null | undefined, now: number = Date.now()): string {
  const d = daysSince(value, now);
  if (d === null) return "—";
  if (d === 0) return "today";
  if (d === 1) return "yesterday";
  if (d < 30) return `${d} days ago`;
  const months = Math.floor(d / 30);
  return months === 1 ? "1 month ago" : `${months} months ago`;
}

/**
 * One CSV cell. Values that start with = + - or @ are prefixed with an apostrophe so a spreadsheet never runs
 * a lead's name or headline as a formula (CSV injection); quotes and line breaks are escaped.
 */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: unknown[][]): string {
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
}

/** What the automation will do next for a lead at this step, in plain words (the raw `process_step` means nothing to a customer). */
export const PROCESS_STEP_LABELS: Record<string, string> = {
  profile_view: "Waiting for its profile to be viewed",
  connection_request: "Waiting for the connection request to be sent",
  wait_acceptance: "Waiting for them to accept the connection request",
  accept_invitation: "Waiting for you to accept their invitation",
  follow_up_message: "In the follow-up messages",
  react_to_post: "Waiting to react to one of their posts",
  endorse_skill: "Waiting to endorse a skill",
  completed: "Finished: nothing more will be sent",
  skipped: "Skipped",
  failed: "Stopped after an error",
};

export function processStepLabel(step: string | null | undefined): string | null {
  if (!step) return null;
  return PROCESS_STEP_LABELS[step] ?? step.replace(/_/g, " ");
}

/** One sentence on where the lead stands right now. */
export function leadSummary(lead: Record<string, any>, now: number = Date.now()): string {
  // " 3 days ago", or nothing when the date is unknown: a sentence never carries the "no date" placeholder.
  const ago = (v: string | null | undefined) => (daysSince(v, now) === null ? "" : ` ${relativeDays(v, now)}`);
  switch (lead.status) {
    case "replied":
      return `They replied${ago(lead.response_date)}. Check the Messages tab and answer them.`;
    case "messaged":
      return `A follow-up was sent${ago(lead.last_follow_up_date)}. No reply yet.`;
    case "accepted":
      return `They accepted your request${ago(lead.accepted_date)}. ${processStepLabel(lead.process_step) ?? ""}`.trim();
    case "connection_sent": {
      const d = daysSince(lead.sent_date, now);
      return `Request sent${ago(lead.sent_date)}. ${d !== null && d >= 7 ? "No answer yet. It may be worth a message or a withdraw." : "Waiting for them to accept."}`;
    }
    case "failed":
    case "bounced":
      return lead.error_message ? `Stopped: ${lead.error_message}` : "Something went wrong and the sequence stopped for this lead.";
    case "declined":
      return "They declined or ignored the request.";
    case "withdrawn":
      return "The connection request was withdrawn.";
    case "completed":
      return "The sequence is finished for this lead.";
    default:
      return processStepLabel(lead.process_step) ?? "Not contacted yet.";
  }
}
