/**
 * Job search filters: what the person can ask for, checked with zod, and the body Unipile's LinkedIn search takes for it. Pure.
 *
 * The vocabulary is the one Unipile's own validation schema lists for `{ api: "classic", category: "jobs" }` (POST /api/v1/linkedin/search): keywords,
 * location ids, date_posted in days, sort_by, seniority (LinkedIn "experience level"), job_type, presence (on site / hybrid / remote), company ids,
 * easy_apply, under_10_applicants, in_your_network and minimum_salary (USD/AUD/CAD in thousands 40..200, GBP 20..100). Location and company ids come
 * from the search parameters lookup; the label is kept next to each id so a saved search reads well without another call.
 */
import { z } from "zod";

export const SENIORITIES = ["intern", "entry", "associate", "mid_senior", "director", "executive"] as const;
export const JOB_TYPES = ["full_time", "part_time", "contract", "temporary", "internship", "volunteer", "other"] as const;
export const WORK_MODES = ["on_site", "hybrid", "remote"] as const;
export const POSTED_WITHIN = [1, 7, 30] as const;
export const SALARY_STEPS: Record<string, readonly number[]> = {
    USD: [40, 60, 80, 100, 120, 140, 160, 180, 200],
    AUD: [40, 60, 80, 100, 120, 140, 160, 180, 200],
    CAD: [40, 60, 80, 100, 120, 140, 160, 180, 200],
    GBP: [20, 30, 40, 50, 60, 70, 80, 90, 100],
};

const linkedinRef = z.object({ id: z.string().regex(/^\d{1,20}$/, "must be a LinkedIn id"), label: z.string().trim().min(1).max(120) }).strict();

export const jobFilters = z
    .object({
        keywords: z.string().trim().min(1, "Type a job title or a few words").max(200),
        locations: z.array(linkedinRef).max(5).optional(),
        posted_within_days: z.union([z.literal(1), z.literal(7), z.literal(30)]).optional(),
        sort: z.enum(["relevance", "date"]).optional(),
        seniority: z.array(z.enum(SENIORITIES)).max(SENIORITIES.length).optional(),
        job_types: z.array(z.enum(JOB_TYPES)).max(JOB_TYPES.length).optional(),
        work_modes: z.array(z.enum(WORK_MODES)).max(WORK_MODES.length).optional(),
        companies: z.array(linkedinRef).max(10).optional(),
        easy_apply: z.boolean().optional(),
        under_10_applicants: z.boolean().optional(),
        in_your_network: z.boolean().optional(),
        min_salary: z
            .object({ currency: z.enum(["USD", "AUD", "CAD", "GBP"]), value: z.number().int() })
            .strict()
            .refine((s) => SALARY_STEPS[s.currency].includes(s.value), { message: "Pick one of the salary steps LinkedIn offers", path: ["value"] })
            .optional(),
    })
    .strict();

export type JobFilters = z.infer<typeof jobFilters>;

const uniq = <T>(xs: T[] | undefined): T[] => [...new Set(xs ?? [])];

/** The Unipile search body for these filters. Empty lists and false switches are left out (LinkedIn treats a missing filter as "any"). */
export function toUnipileJobSearch(f: JobFilters, opts: { alert?: boolean } = {}): Record<string, unknown> {
    const body: Record<string, unknown> = { api: "classic", category: "jobs", keywords: f.keywords.trim() };
    const locations = uniq(f.locations?.map((l) => l.id));
    if (locations.length) body.location = locations;
    // an alert looks at the last day only, newest first: it runs once a day and keeps what it has already seen
    const days = opts.alert ? 1 : f.posted_within_days;
    if (days) body.date_posted = days;
    const sort = opts.alert ? "date" : f.sort;
    if (sort) body.sort_by = sort;
    if (f.seniority?.length) body.seniority = uniq(f.seniority);
    if (f.job_types?.length) body.job_type = uniq(f.job_types);
    if (f.work_modes?.length) body.presence = uniq(f.work_modes);
    const companies = uniq(f.companies?.map((c) => c.id));
    if (companies.length) body.company = companies;
    if (f.easy_apply) body.easy_apply = true;
    if (f.under_10_applicants) body.under_10_applicants = true;
    if (f.in_your_network) body.in_your_network = true;
    if (f.min_salary) body.minimum_salary = { currency: f.min_salary.currency, value: f.min_salary.value };
    return body;
}

const LABELS: Record<string, string> = {
    intern: "Internship level", entry: "Entry level", associate: "Associate", mid_senior: "Mid to senior", director: "Director", executive: "Executive",
    full_time: "Full time", part_time: "Part time", contract: "Contract", temporary: "Temporary", internship: "Internship", volunteer: "Volunteer", other: "Other",
    on_site: "On site", hybrid: "Hybrid", remote: "Remote",
};

/** A short plain-words summary of a search ("Product manager · Remote · Berlin · last 7 days"), for saved search names and alerts. */
export function describeFilters(f: JobFilters): string {
    const parts: string[] = [f.keywords.trim()];
    if (f.work_modes?.length) parts.push(f.work_modes.map((m) => LABELS[m]).join(" or "));
    if (f.locations?.length) parts.push(f.locations.map((l) => l.label).join(", "));
    if (f.seniority?.length) parts.push(f.seniority.map((s) => LABELS[s]).join(", "));
    if (f.job_types?.length) parts.push(f.job_types.map((s) => LABELS[s]).join(", "));
    if (f.companies?.length) parts.push(f.companies.map((c) => c.label).join(", "));
    if (f.posted_within_days) parts.push(f.posted_within_days === 1 ? "last 24 hours" : `last ${f.posted_within_days} days`);
    if (f.min_salary) parts.push(`${f.min_salary.currency} ${f.min_salary.value}k+`);
    if (f.easy_apply) parts.push("Easy Apply");
    if (f.under_10_applicants) parts.push("under 10 applicants");
    if (f.in_your_network) parts.push("in your network");
    return parts.join(" · ").slice(0, 300);
}

/** Saved filters read back from the database: re-validated, so an old or hand-edited row can never reach LinkedIn unchecked. Null when unusable. */
export function parseStoredFilters(raw: unknown): JobFilters | null {
    try {
        const v = typeof raw === "string" ? JSON.parse(raw) : raw;
        const parsed = jobFilters.safeParse(v);
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}
