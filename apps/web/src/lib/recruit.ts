/** Words and tones of Plutomis Recruit, in one place so every screen says the same thing. Plain English, no dashes as punctuation. */
import type { Tone } from "@/components/ds";
import type { EmploymentType, FitTier, JobSeniority, JobStatus, RejectionReason, SearchApi, Seniority, Stage, Workplace } from "@/lib/api/recruit-api";

export const RECRUIT_NAME = "Recruit";

export const STAGE_LABEL: Record<Stage, string> = {
  sourced: "Sourced", contacted: "Contacted", replied: "Replied", screening: "Screening", interview: "Interview", offer: "Offer", hired: "Hired", rejected: "Rejected",
  submitted: "Submitted to client", client_interview: "Client interview", placed: "Placed", client_rejected: "Client rejected",
};
export const STAGE_HINT: Record<Stage, string> = {
  sourced: "Saved to this job, not contacted yet",
  contacted: "A request, message, InMail or email went out",
  replied: "They answered",
  screening: "You are screening them",
  interview: "Interviews are planned or done",
  offer: "An offer is out",
  hired: "They accepted",
  rejected: "Not moving forward",
  submitted: "On a shortlist the client has",
  client_interview: "The client is interviewing them",
  placed: "They started, or signed",
  client_rejected: "The client said no",
};
/** The board's columns, in order (Rejected is a column too, at the end). */
export const BOARD_STAGES: Stage[] = ["sourced", "contacted", "replied", "screening", "interview", "offer", "hired", "rejected"];
/** Agency mode's columns: the agency's own screening, then the client's part, and the two ways out. */
export const AGENCY_BOARD_STAGES: Stage[] = ["sourced", "contacted", "replied", "screening", "submitted", "client_interview", "offer", "placed", "rejected", "client_rejected"];
export const boardStages = (agency: boolean): Stage[] => (agency ? AGENCY_BOARD_STAGES : BOARD_STAGES);
/** The stages that end a candidate's run in a job (a reason is asked for these). */
export const isRejectedStage = (s: Stage) => s === "rejected" || s === "client_rejected";
export const STAGE_TONE: Record<Stage, Tone> = {
  sourced: "neutral", contacted: "info", replied: "info", screening: "warning", interview: "warning", offer: "warning", hired: "success", rejected: "danger",
  submitted: "info", client_interview: "warning", placed: "success", client_rejected: "danger",
};

export const REJECTION_LABEL: Record<RejectionReason, string> = {
  not_a_fit: "Not a fit", skills: "Missing skills", experience: "Not enough experience", location: "Location", salary: "Salary expectations",
  no_reply: "No reply", declined: "Not interested", withdrew: "Withdrew", hired_elsewhere: "Took another job", other: "Other",
  culture: "Team or culture fit", notice_period: "Notice period too long", position_filled: "Role filled another way",
};

export const JOB_STATUS_LABEL: Record<JobStatus, string> = { draft: "Draft", open: "Open", paused: "Paused", closed: "Closed" };
export const JOB_STATUS_TONE: Record<JobStatus, Tone> = { draft: "neutral", open: "success", paused: "warning", closed: "neutral" };
export const WORKPLACE_LABEL: Record<Workplace, string> = { on_site: "On site", hybrid: "Hybrid", remote: "Remote" };
export const EMPLOYMENT_LABEL: Record<EmploymentType, string> = { full_time: "Full time", part_time: "Part time", contract: "Contract", temporary: "Temporary", internship: "Internship" };
export const JOB_SENIORITY_LABEL: Record<JobSeniority, string> = { entry: "Entry level", associate: "Associate", mid_senior: "Mid to senior", director: "Director", executive: "Executive" };
export const SENIORITY_LABEL: Record<Seniority, string> = { entry: "Entry", senior: "Senior", manager: "Manager", director: "Director", vp: "VP", cxo: "C-level", owner: "Owner or partner" };

export const TIER_LABEL: Record<FitTier, string> = { strong: "Strong fit", good: "Good fit", weak: "Weak fit", unknown: "Not enough to judge" };
export const TIER_TONE: Record<FitTier, Tone> = { strong: "success", good: "info", weak: "neutral", unknown: "neutral" };

export const SEARCH_LABEL: Record<SearchApi, string> = { classic: "LinkedIn search", sales_navigator: "Sales Navigator", recruiter: "LinkedIn Recruiter" };
export const SEARCH_HINT: Record<SearchApi, string> = {
  classic: "Works with any LinkedIn account. Titles, keywords and locations; skills go into the keywords.",
  sales_navigator: "Needs a Sales Navigator seat. Adds seniority and years of experience.",
  recruiter: "Needs a Recruiter seat. Adds required skills, years, seniority, open to work and hiding people you viewed.",
};
export const SOURCE_LABEL: Record<string, string> = {
  search_classic: "LinkedIn search", search_sales_navigator: "Sales Navigator", search_recruiter: "LinkedIn Recruiter", applicant: "Applied on LinkedIn", manual: "Added by hand", talent_pool: "Talent pool",
};

export function salaryText(s: { min: number | null; max: number | null; currency: string | null; period: string | null } | null): string | null {
  if (!s || (s.min === null && s.max === null)) return null;
  const f = (n: number) => n.toLocaleString("en-US");
  const range = s.min !== null && s.max !== null ? `${f(s.min)} to ${f(s.max)}` : s.min !== null ? `From ${f(s.min)}` : `Up to ${f(s.max!)}`;
  return [range, s.currency, s.period ? (s.period === "hour" ? "an hour" : `a ${s.period}`) : null].filter(Boolean).join(" ");
}

export const yearsText = (min: number | null, max: number | null) =>
  min === null && max === null ? null : min !== null && max !== null ? `${min} to ${max} years` : min !== null ? `${min}+ years` : `Up to ${max} years`;

/** "Berlin, Hybrid"; a location that already says the workplace ("Remote") is not repeated. Null when neither is set. */
export function placeText(location: string | null, workplace: Workplace | null): string | null {
  const w = workplace ? WORKPLACE_LABEL[workplace] : null;
  const l = location?.trim() || null;
  if (l && w && l.toLowerCase() === w.toLowerCase()) return l;
  return [l, w].filter(Boolean).join(", ") || null;
}
