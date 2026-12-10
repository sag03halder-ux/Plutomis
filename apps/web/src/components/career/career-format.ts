/**
 * Plain words for everything Career shows: stage names and tones, LinkedIn filter values, contact roles and statuses, dates. Pure and tested.
 * No em dashes anywhere: the product rule for UI text.
 */
import type { Tone } from "@/components/ds";
import type { ContactRole, ContactStatus, JobType, Seniority, Stage, WorkMode } from "@/lib/api/career-api";

export const STAGE_LABEL: Record<Stage, string> = {
  saved: "Saved",
  applied: "Applied",
  screening: "Screening",
  interview: "Interview",
  offer: "Offer",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

export const STAGE_TONE: Record<Stage, Tone> = {
  saved: "neutral",
  applied: "info",
  screening: "info",
  interview: "warning",
  offer: "success",
  rejected: "danger",
  withdrawn: "neutral",
};

/** The stages that are still moving: Rejected and Withdrawn are drawn quieter on the board. */
export const OPEN_STAGES: Stage[] = ["saved", "applied", "screening", "interview", "offer"];
export const isClosedStage = (s: Stage) => s === "rejected" || s === "withdrawn";

export const SENIORITY_LABEL: Record<Seniority, string> = {
  intern: "Internship",
  entry: "Entry level",
  associate: "Associate",
  mid_senior: "Mid to senior",
  director: "Director",
  executive: "Executive",
};

export const JOB_TYPE_LABEL: Record<JobType, string> = {
  full_time: "Full time",
  part_time: "Part time",
  contract: "Contract",
  temporary: "Temporary",
  internship: "Internship",
  volunteer: "Volunteer",
  other: "Other",
};

export const WORK_MODE_LABEL: Record<WorkMode, string> = { on_site: "On site", hybrid: "Hybrid", remote: "Remote" };

export const ROLE_LABEL: Record<ContactRole, string> = {
  hiring_manager: "Likely hiring manager",
  recruiter: "Recruiter",
  connection: "Your connection",
  alumni: "Went to your school",
  team: "Same team or field",
  other: "Works there",
};

/** The order people are shown in on the People tab: the strongest route first. */
export const ROLE_ORDER: ContactRole[] = ["hiring_manager", "recruiter", "connection", "alumni", "team", "other"];

export const CONTACT_STATUS_LABEL: Record<ContactStatus, string> = {
  to_contact: "To contact",
  contacted: "Contacted",
  replied: "Replied",
  not_now: "Not now",
};

export const POSTED_WITHIN_LABEL: Record<string, string> = { any: "Any time", "1": "Past 24 hours", "7": "Past week", "30": "Past month" };

/** "1st", "2nd", "3rd" for a LinkedIn degree; null when unknown. */
export function degreeLabel(d: number | null | undefined): string | null {
  if (d === 1) return "1st";
  if (d === 2) return "2nd";
  if (d === 3) return "3rd";
  return null;
}

const DAY = 24 * 3600 * 1000;

/** "today", "yesterday", "3 days ago", "2 weeks ago", "4 months ago". `now` is injectable for tests. */
export function relativeDay(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return "";
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / DAY);
  if (days < 0) {
    const ahead = -days;
    if (ahead === 1) return "tomorrow";
    if (ahead < 7) return `in ${ahead} days`;
    if (ahead < 30) return `in ${Math.round(ahead / 7)} ${Math.round(ahead / 7) === 1 ? "week" : "weeks"}`;
    return `in ${Math.round(ahead / 30)} ${Math.round(ahead / 30) === 1 ? "month" : "months"}`;
  }
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 30) {
    const w = Math.round(days / 7);
    return `${w} ${w === 1 ? "week" : "weeks"} ago`;
  }
  if (days < 365) {
    const m = Math.round(days / 30);
    return `${m} ${m === 1 ? "month" : "months"} ago`;
  }
  const y = Math.round(days / 365);
  return `${y} ${y === 1 ? "year" : "years"} ago`;
}

/** "12 Nov 2026, 09:30" in the person's locale; "" when empty. */
export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** "12 Nov 2026"; "" when empty. */
export function day(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** The value of an <input type="datetime-local"> for an ISO time (local clock), and back. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fromLocalInput(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** "USD 90,000 to 120,000", "From GBP 60,000", "Up to 80,000", or "" when nothing is set. */
export function salaryText(min: number | null | undefined, max: number | null | undefined, currency: string | null | undefined): string {
  const f = (n: number) => n.toLocaleString("en-US");
  const c = currency ? `${currency} ` : "";
  if (min != null && max != null) return min === max ? `${c}${f(min)}` : `${c}${f(min)} to ${f(max)}`;
  if (min != null) return `From ${c}${f(min)}`;
  if (max != null) return `Up to ${c}${f(max)}`;
  return "";
}

/** What the last run of an alert means, in plain words. */
export function alertStatusText(status: string | null | undefined, newCount: number): { text: string; tone: Tone } | null {
  switch (status) {
    case null:
    case undefined:
    case "":
      return null;
    case "ok":
      return { text: newCount === 0 ? "Last check: nothing new" : `Last check: ${newCount} new ${newCount === 1 ? "job" : "jobs"}`, tone: newCount ? "success" : "neutral" };
    case "no_account":
      return { text: "Connect your LinkedIn account so the alert can run", tone: "warning" };
    case "account_budget":
      return { text: "Skipped: your daily LinkedIn budget was used", tone: "info" };
    case "rate_limited":
      return { text: "Skipped: LinkedIn asked us to slow down", tone: "info" };
    case "invalid":
      return { text: "This search needs to be saved again", tone: "warning" };
    default:
      return { text: "The last check did not work. It tries again tomorrow.", tone: "danger" };
  }
}

/** A score 0..100 as a tone: 70 and up good, 45 and up fair. */
export function scoreTone(score: number): Tone {
  if (score >= 70) return "success";
  if (score >= 45) return "warning";
  return "danger";
}
export function scoreWord(score: number): string {
  if (score >= 70) return "Strong match";
  if (score >= 45) return "Partial match";
  return "Weak match";
}

/** Product rule: no em or en dashes in text we show, even when a model or a posting wrote one. */
export function noDashes(text: string): string {
  return String(text ?? "").replace(/\s*[–—]\s*/g, ", ");
}
