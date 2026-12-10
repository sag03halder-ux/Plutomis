/**
 * Campaign progress: where every lead of the campaign is right now.
 *
 * Each lead has exactly one status, so the stages below are a partition: their counts add up to the number of leads
 * and the percentages (of all leads) add up to 100. A lead keeps only its CURRENT status, not its history, so "Replied"
 * means "currently in the replied status", not "ever replied".
 */

/** One colour per stage: no two stages share one, so neighbouring parts of the bar can always be told apart. */
export type ProgressTone = "muted" | "blue" | "amber" | "green" | "pink" | "violet" | "teal" | "red" | "slate" | "orange";

export interface ProgressStage {
  key: string;
  label: string;
  hint: string;
  statuses: string[];
  tone: ProgressTone;
}

/** In funnel order. Statuses that are not listed fall into the last stage ("Other"). */
export const PROGRESS_STAGES: ProgressStage[] = [
  { key: "waiting", label: "Not started", hint: "Queued, nothing done yet", statuses: ["pending", "initialized"], tone: "muted" },
  {
    key: "warming",
    label: "Engaging",
    hint: "Profile viewed or engaged, invite not sent yet",
    statuses: ["viewing_profile", "profile_viewed", "reacting_to_post", "endorsing_skill", "commented", "sending_connection"],
    tone: "blue",
  },
  { key: "invited", label: "Invite sent", hint: "Waiting for them to accept", statuses: ["connection_sent"], tone: "amber" },
  { key: "accepted", label: "Accepted", hint: "Connected, message not sent yet", statuses: ["accepted", "sending_message", "sending_inmail"], tone: "green" },
  { key: "messaged", label: "Messaged", hint: "Message or InMail sent, no reply yet", statuses: ["messaged"], tone: "pink" },
  { key: "replied", label: "Replied", hint: "They answered", statuses: ["replied"], tone: "violet" },
  { key: "completed", label: "Completed", hint: "Finished the whole sequence", statuses: ["completed"], tone: "teal" },
  {
    key: "stopped",
    label: "Stopped",
    hint: "Declined, failed, withdrawn, bounced, cancelled, archived or paused",
    statuses: ["declined", "failed", "withdrawn", "bounced", "cancelled", "canceled", "archived", "paused"],
    tone: "red",
  },
  {
    key: "ignored",
    label: "Ignored",
    hint: "Marked ignore: the campaign skips them until you stop ignoring them",
    statuses: ["ignored"],
    tone: "slate",
  },
  { key: "other", label: "Other", hint: "Any other status", statuses: [], tone: "orange" },
];

export interface ProgressRow extends ProgressStage {
  count: number;
  /** Share of ALL the campaign's leads, 0-100, rounded to one decimal. */
  percent: number;
}

/**
 * What the campaign runner cares about, in three groups that add up to the leads still in the campaign:
 *  - goal: the lead replied (the goal) or went through the whole sequence (completed)
 *  - ended: it ended without that (declined, failed, withdrawn, bounced, cancelled, archived)
 *  - in progress: everything else, including leads not started yet and paused ones
 * Ignored leads are out of the campaign and are not counted in any of them.
 */
export const GOAL_STATUSES = ["replied", "completed"];
export const ENDED_STATUSES = ["declined", "failed", "withdrawn", "bounced", "cancelled", "canceled", "archived"];

export interface CampaignProgress {
  total: number;
  rows: ProgressRow[];
  /** Leads still in the campaign (every lead except the ignored ones): what the three groups below divide. */
  active: number;
  goal: number;
  goalPercent: number;
  ended: number;
  endedPercent: number;
  inProgress: number;
  inProgressPercent: number;
  /** Leads that are past "Not started" (what the big number shows). */
  started: number;
  startedPercent: number;
  replied: number;
  repliedPercent: number;
  completed: number;
  completedPercent: number;
}

const pct = (n: number, total: number) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0);

export function buildCampaignProgress(total: number, byStatus: Record<string, number>): CampaignProgress {
  const stageOf = new Map<string, string>();
  for (const stage of PROGRESS_STAGES) for (const status of stage.statuses) stageOf.set(status, stage.key);

  const counts = new Map<string, number>();
  for (const [status, n] of Object.entries(byStatus)) {
    const key = stageOf.get(status) ?? "other";
    counts.set(key, (counts.get(key) ?? 0) + (n ?? 0));
  }

  // The total comes from the same query as the status counts; if they ever disagree, never show more than 100%.
  const counted = [...counts.values()].reduce((a, b) => a + b, 0);
  const denominator = Math.max(total, counted);

  const rows = PROGRESS_STAGES.map((stage) => {
    const count = counts.get(stage.key) ?? 0;
    return { ...stage, count, percent: pct(count, denominator) };
  });
  const get = (key: string) => rows.find((r) => r.key === key)?.count ?? 0;
  const started = Math.max(0, denominator - get("waiting"));
  const active = Math.max(0, denominator - get("ignored"));
  const sumOf = (statuses: string[]) => statuses.reduce((sum, status) => sum + (byStatus[status] ?? 0), 0);
  const goal = Math.min(active, sumOf(GOAL_STATUSES));
  const ended = Math.min(active - goal, sumOf(ENDED_STATUSES));
  const inProgress = active - goal - ended;

  return {
    total: denominator,
    rows,
    active,
    goal,
    goalPercent: pct(goal, active),
    ended,
    endedPercent: pct(ended, active),
    inProgress,
    inProgressPercent: pct(inProgress, active),
    started,
    startedPercent: pct(started, denominator),
    replied: get("replied"),
    repliedPercent: pct(get("replied"), denominator),
    completed: get("completed"),
    completedPercent: pct(get("completed"), denominator),
  };
}

/**
 * What a campaign has done so far, counted from its leads' CURRENT statuses (the same lead counts the campaign overview returns).
 * The campaign row's own counters (sent_count, accepted_count, ...) are only as good as the code that increments them and read zero
 * for seeded or imported data, so the list screens fall back to this when a counter is missing. A lead keeps one status, so a lead
 * that moved on counts for every step it must have passed: a replied lead was invited, accepted and messaged.
 */
export interface LeadDerivedCounts {
  invitesSent: number;
  accepted: number;
  messagesSent: number;
  replies: number;
}

const AFTER_MESSAGE = ["messaged", "replied", "completed"];
const AFTER_ACCEPT = ["accepted", "sending_message", "sending_inmail", ...AFTER_MESSAGE];
const AFTER_INVITE = ["connection_sent", ...AFTER_ACCEPT];

export function leadDerivedCounts(byStatus: Record<string, number> | undefined | null): LeadDerivedCounts {
  const sum = (statuses: string[]) => statuses.reduce((n, st) => n + (Number(byStatus?.[st]) || 0), 0);
  return { invitesSent: sum(AFTER_INVITE), accepted: sum(AFTER_ACCEPT), messagesSent: sum(AFTER_MESSAGE), replies: sum(["replied"]) };
}

/** The stored counter when it has a value, otherwise the lead-derived one (a stored 0 next to leads that got that far is a counter that was never kept). */
export const counterOrDerived = (stored: unknown, derived: number): number => {
  const n = Math.max(0, Number(stored) || 0);
  return n > 0 ? n : derived;
};
