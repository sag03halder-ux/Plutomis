/**
 * Daily new-job alerts for saved searches. OFF twice over: the Career suite must be on for the workspace (CAREERS_SUITE or an admin grant), and the person must have
 * turned the alert on for that search (alert_enabled defaults to 0).
 *
 * Each alert runs at most once per UTC day, costs ONE LinkedIn search (jobs posted in the last 24 hours, newest first) through the person's own account,
 * counted against the shared per-account daily cap. A search whose account has used its calls for the day, or has no account, is marked as handled for the
 * day and tried again tomorrow. A 429 from LinkedIn stops the whole run. New jobs land in the person's "New from alerts" list and one bell notification
 * says how many: nothing is applied to and nothing is sent.
 */
import { LinkedInRateLimited } from "../../lib/linkedin-limits.js";
import { notify } from "../notify.service.js";
import type { CrmContext } from "../crm/common.js";
import { parseFundingSuite } from "../funding-suite/flag.js";
import { CAREERS_SUITE_FLAG, careerSuiteEnabled } from "./flag.js";
import { adminGrantedWorkspaces, ensureFreshSuiteAccess } from "../suite-access/grants.js";
import { parseStoredFilters, toUnipileJobSearch } from "./filters.js";
import { callsLeft, ownAccount, realCareerLinkedIn, type CareerLinkedInFactory } from "./linkedin.js";
import { dueAlertSearches, recordAlertRun, upsertJobs } from "./store.js";

/** Alerts per run; the job runs hourly, so this is up to 120 alerts a day across the server. */
export const ALERTS_PER_RUN = 5;

export interface AlertDeps {
    linkedin: CareerLinkedInFactory;
    notify: typeof notify;
    now: () => Date;
}

export async function runCareerAlerts(log?: any, deps: Partial<AlertDeps> = {}) {
    const d: AlertDeps = { linkedin: realCareerLinkedIn, notify, now: () => new Date(), ...deps };
    const result = { ran: 0, new_jobs: 0, statuses: [] as string[] };
    const setting = parseFundingSuite(process.env[CAREERS_SUITE_FLAG]);
    // a super admin can open Career for a workspace without the env flag (migration 182): those workspaces get their alerts too
    await ensureFreshSuiteAccess(60_000, log);
    const granted = adminGrantedWorkspaces("career");
    if (setting.mode === "off" && granted.length === 0) return { success: true, enabled: false, ...result };
    // only the workspaces the suite is on for are read, so a switched-off workspace can never hold up the others
    const only = setting.mode === "all" ? null : [...new Set([...(setting.mode === "workspaces" ? setting.ids : []), ...granted])];
    const rows = await dueAlertSearches(ALERTS_PER_RUN * 2, d.now(), only);
    for (const row of rows) {
        if (result.ran >= ALERTS_PER_RUN) break;
        if (!careerSuiteEnabled(row.workspace_id)) continue;
        result.ran++;
        const ctx: CrmContext = { workspaceId: String(row.workspace_id), userId: String(row.user_id), role: "member" };
        const filters = parseStoredFilters(row.filters_json);
        if (!filters) {
            await recordAlertRun(row.id, "invalid", 0, d.now());
            result.statuses.push("invalid");
            continue;
        }
        const account = await ownAccount(ctx);
        if (!account) {
            await recordAlertRun(row.id, "no_account", 0, d.now());
            result.statuses.push("no_account");
            continue;
        }
        if ((await callsLeft(account.account_id)) <= 0) {
            await recordAlertRun(row.id, "account_budget", 0, d.now());
            result.statuses.push("account_budget");
            continue;
        }
        try {
            const { items } = await d.linkedin(account).searchJobs(toUnipileJobSearch(filters, { alert: true }), null, 25);
            const fresh = await upsertJobs(ctx, items, "alert", String(row.id));
            await recordAlertRun(row.id, "ok", fresh.size, d.now());
            result.statuses.push("ok");
            result.new_jobs += fresh.size;
            if (fresh.size > 0) {
                await d.notify(null, {
                    workspace_id: ctx.workspaceId, user_id: ctx.userId, type: "career_job_alert",
                    title: fresh.size === 1 ? "1 new job for your search" : `${fresh.size} new jobs for your search`,
                    body: `${String(row.name).slice(0, 120)}: new on LinkedIn in the last day.`,
                    action_url: "/career/jobs?tab=alerts",
                }, log);
            }
        } catch (err: any) {
            const limited = err instanceof LinkedInRateLimited || err?.name === "LinkedInRateLimited";
            const budget = err?.name === "LinkedInBudgetExhausted";
            await recordAlertRun(row.id, limited ? "rate_limited" : budget ? "account_budget" : "error", 0, d.now());
            result.statuses.push(limited ? "rate_limited" : budget ? "account_budget" : "error");
            log?.warn?.({ search_id: row.id, err: String(err?.message ?? err).slice(0, 200) }, "[CAREER_ALERTS] search failed");
            if (limited) break;
        }
    }
    return { success: true, enabled: true, ...result };
}
