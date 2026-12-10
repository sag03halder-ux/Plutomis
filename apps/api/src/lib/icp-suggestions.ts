/** Plain-language hints for a run that found fewer leads than the target, from what the run counted. Pure. */
import type { Icp } from "./icp.js";

export interface RunCounts {
    added: number;
    target: number;
    job_pages: number;
    jobs_seen: number;
    jobs_stale: number;
    companies_seen: number;
    skipped_known: number;
    skipped_headcount: number;
    skipped_industry: number;
    no_decision_maker: number;
    stopped: string;
}

const MAX_HINTS = 4;
const SHARE = 0.3;
const MIN_COMPANIES = 3;

function sizeRange(icp: Icp): string | null {
    if (icp.headcount_min !== undefined && icp.headcount_max !== undefined) return `${icp.headcount_min} to ${icp.headcount_max} employees`;
    if (icp.headcount_min !== undefined) return `${icp.headcount_min} or more employees`;
    if (icp.headcount_max !== undefined) return `${icp.headcount_max} or fewer employees`;
    return null;
}

export function suggestBroadening(run: RunCounts, icp: Icp): string[] {
    if (run.added >= run.target) return [];
    const hints: string[] = [];

    if (run.stopped === "rate_limited") hints.push("LinkedIn asked us to slow down. The rest will be tried on the next run.");
    else if (run.stopped === "account_budget") hints.push("This LinkedIn account reached its daily limit for this feature. It continues tomorrow.");
    else if (run.stopped === "errors") hints.push("LinkedIn returned errors. The next run will try again.");
    else if (run.stopped === "budget") hints.push("The run stopped at its limit for one run. The rest will be tried tomorrow.");

    const considered = run.companies_seen - run.skipped_known;
    if (considered >= MIN_COMPANIES) {
        const range = sizeRange(icp);
        if (range && run.skipped_headcount / considered >= SHARE) hints.push(`${run.skipped_headcount} of ${considered} companies were outside ${range}. Widen the size range to find more.`);
        if (icp.industries?.length && run.skipped_industry / considered >= SHARE) hints.push(`${run.skipped_industry} of ${considered} companies were in other industries. Add industries, or leave the list empty.`);
        if (run.no_decision_maker / considered >= SHARE) {
            hints.push(icp.decision_maker_titles?.length
                ? `For ${run.no_decision_maker} of ${considered} companies nobody had these titles. Add more titles, or leave them empty to use the defaults.`
                : `For ${run.no_decision_maker} of ${considered} companies we found nobody with an owner or executive title.`);
        }
    }
    if (run.stopped === "no_more_jobs" && icp.job_keywords.length < 5) hints.push("Few jobs matched. Add more job titles, or broader ones.");
    if (run.jobs_seen > 0 && run.jobs_stale / run.jobs_seen >= 0.5) hints.push(`${run.jobs_stale} of ${run.jobs_seen} jobs were older than two weeks and were skipped.`);
    return hints.slice(0, MAX_HINTS);
}
