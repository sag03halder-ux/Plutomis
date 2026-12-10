import type { Application, ApplicationDetail, Contact, JobCard, KeywordCheck } from "@/lib/api/career-api";

export const app = (over: Partial<Application> = {}): Application => ({
  id: "app-1", job_id: "job-1", linkedin_job_id: "4001", title: "Senior Product Designer", company_name: "Northwind", company_linkedin_id: "77", location: "Berlin",
  url: "https://www.linkedin.com/jobs/view/4001/", stage: "saved", stage_at: "2026-11-01T10:00:00.000Z", applied_at: null, salary_min: null, salary_max: null, salary_currency: null,
  next_step: null, reminder_at: null, reminder_due: false, notes: null, fit_score: null, contacts: 0, created_at: "2026-11-01T10:00:00.000Z", updated_at: "2026-11-01T10:00:00.000Z", ...over,
});

export const job = (over: Partial<JobCard> = {}): JobCard => ({
  linkedin_job_id: "4001", title: "Senior Product Designer", company_name: "Northwind", company_linkedin_id: "77", location: "Berlin", url: "https://www.linkedin.com/jobs/view/4001/",
  posted_at: "2026-11-05T09:00:00.000Z", application_id: null, application_stage: null, ...over,
});

export const contact = (over: Partial<Contact> = {}): Contact => ({
  id: "c-1", application_id: "app-1", role: "recruiter", name: "Sam Lee", headline: "Talent partner at Northwind", profile_url: "https://www.linkedin.com/in/samlee/",
  provider_id: "p1", network_distance: 2, why: "Recruits at Northwind", status: "to_contact", note_draft: null, lead_sheet_id: null, created_at: "2026-11-02T10:00:00.000Z", ...over,
});

export const check: KeywordCheck = { score: 62, matched: ["figma", "design systems"], missing: ["user research", "a/b testing"], required_missing: ["user research"], terms_checked: 4, years_asked: 5, title_overlap: 50, notes: ["The posting asks for user research."], usable: true };

export const detail = (over: Partial<ApplicationDetail> = {}): ApplicationDetail => ({
  application: app(), job: null, description: "We are looking for a product designer with Figma and design systems experience. You have 5+ years.", company_about: null,
  events: [{ id: "e1", kind: "created", from_stage: null, to_stage: "saved", body: null, created_at: "2026-11-01T10:00:00.000Z" }], contacts: [], documents: {}, ...over,
});
