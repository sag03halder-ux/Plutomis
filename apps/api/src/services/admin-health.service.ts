import { query, queryOne } from "@plutomis/db";
import { cronIntervalMinutes } from "../lib/cron-interval.js";
import { countDanglingReferences, type DanglingCounts } from "../lib/linkedin-account-lifecycle.js";
import { anyPlatformAdminFlagged } from "./admin-access.service.js";
import { parseAllowlist } from "../lib/platform-admin.js";

/**
 * The automatic bug finder: a list of things that look wrong right now, each with how bad it is and what it is about. Every check runs on its
 * own and a check that cannot run (a table that does not exist yet, a database hiccup) is skipped, never allowed to hide the others.
 */

export type Severity = "critical" | "warning" | "info";
export type IssueArea = "jobs" | "errors" | "linkedin" | "email" | "billing" | "security" | "leads" | "system";

export interface Issue {
    key: string;
    severity: Severity;
    area: IssueArea;
    title: string;
    detail: string;
    count?: number;
}

export interface CronDefinition {
    jobName: string;
    pattern: string;
}

export interface HealthInputs {
    crons: ReadonlyArray<CronDefinition>;
    queues: Record<string, { name: string; getJobCounts: (...types: string[]) => Promise<Record<string, number>> }> | undefined;
    now?: Date;
}

const GRACE_MINUTES = 10;
const FAILED_WARN = 25;
const FAILED_CRITICAL = 90;
const WAITING_WARN = 500;
const WAITING_CRITICAL = 5000;

const n = (v: unknown) => Number(v ?? 0);
const hours = (ms: number) => (ms / 3_600_000 < 10 ? (ms / 3_600_000).toFixed(1) : String(Math.round(ms / 3_600_000)));

async function cronChecks(input: HealthInputs): Promise<Issue[]> {
    const now = (input.now ?? new Date()).getTime();
    const since = new Date(now - 24 * 3_600_000);
    const rows = (await query(
        `SELECT job_name, MAX(CASE WHEN status = 'completed' THEN finished_at END) AS last_ok, MAX(finished_at) AS last_run,
                SUM(CASE WHEN status IN ('failed', 'soft_failed') AND finished_at > ? THEN 1 ELSE 0 END) AS bad_24h, SUM(CASE WHEN finished_at > ? THEN 1 ELSE 0 END) AS runs_24h,
                MAX(CASE WHEN status = 'stub' THEN 1 ELSE 0 END) AS stub
           FROM job_runs WHERE queue = 'cron-orchestration' GROUP BY job_name`,
        [since, since],
    )) as any[];
    const byName = new Map(rows.map((r) => [String(r.job_name), r]));
    const issues: Issue[] = [];
    const stubs = input.crons.filter((c) => n(byName.get(c.jobName)?.stub) > 0 && !byName.get(c.jobName)?.last_ok).map((c) => c.jobName);
    if (stubs.length > 0) {
        issues.push({ key: "crons-not-implemented", severity: "info", area: "jobs", title: `${stubs.length} scheduled ${stubs.length === 1 ? "cron has" : "crons have"} no implementation`, detail: `${stubs.join(", ")} run on schedule but no worker handles them, so they do nothing.`, count: stubs.length });
    }
    for (const cron of input.crons) {
        const row = byName.get(cron.jobName);
        const interval = cronIntervalMinutes(cron.pattern);
        if (!row || interval === null || stubs.includes(cron.jobName)) continue;   // never recorded or a stub: the system page says so, it is not a failure
        const bad = n(row.bad_24h), runs = n(row.runs_24h);
        if (bad >= 3 && bad * 2 >= runs) {
            issues.push({ key: `cron-failing:${cron.jobName}`, severity: "critical", area: "jobs", title: `${cron.jobName} is failing`, detail: `${bad} of its last ${runs} runs in 24 hours failed.`, count: bad });
            continue;
        }
        const lastOk = row.last_ok ? new Date(row.last_ok).getTime() : 0;
        const allowed = Math.max(interval * 2, 15) * 60_000 + GRACE_MINUTES * 60_000;
        if (now - lastOk > allowed) {
            issues.push({
                key: `cron-overdue:${cron.jobName}`, severity: now - lastOk > allowed * 6 ? "critical" : "warning", area: "jobs", title: `${cron.jobName} has not succeeded for ${hours(now - lastOk)} hours`,
                detail: lastOk ? `It should run every ${interval} minutes; the last success was ${new Date(lastOk).toISOString()}.` : `It has run but never succeeded (every ${interval} minutes).`,
            });
        }
    }
    return issues;
}

async function queueChecks(input: HealthInputs): Promise<Issue[]> {
    const issues: Issue[] = [];
    for (const queue of Object.values(input.queues ?? {})) {
        let counts: Record<string, number>;
        try { counts = await queue.getJobCounts("failed", "waiting"); } catch { continue; }
        if (counts.failed >= FAILED_WARN) {
            issues.push({ key: `queue-failed:${queue.name}`, severity: counts.failed >= FAILED_CRITICAL ? "critical" : "warning", area: "jobs", title: `${counts.failed} failed jobs in ${queue.name}`, detail: "Failed jobs are kept (up to 100) until someone retries or clears them.", count: counts.failed });
        }
        if (counts.waiting >= WAITING_WARN) {
            issues.push({ key: `queue-backlog:${queue.name}`, severity: counts.waiting >= WAITING_CRITICAL ? "critical" : "warning", area: "jobs", title: `${counts.waiting} jobs waiting in ${queue.name}`, detail: "The queue is not being worked as fast as it is filled.", count: counts.waiting });
        }
    }
    return issues;
}

async function errorChecks(): Promise<Issue[]> {
    const row = await queryOne(
        `SELECT COUNT(*) AS groups_open, COALESCE(SUM(occurrences), 0) AS total FROM error_events WHERE state = 'open' AND last_seen > ?`,
        [new Date(Date.now() - 24 * 3_600_000)],
    );
    const groups = n(row?.groups_open);
    if (groups === 0) return [];
    return [{ key: "errors-open", severity: groups >= 5 ? "critical" : "warning", area: "errors", title: `${groups} open error ${groups === 1 ? "group" : "groups"} seen in the last 24 hours`, detail: "Server errors that nobody has resolved or ignored yet. Open the Errors page.", count: groups }];
}

let danglingCache: { at: number; counts: DanglingCounts } | null = null;

/** References to LinkedIn accounts that no longer exist (counts only). Cached 10 minutes: it reads the account-id index of the big tables. */
async function danglingAccountCheck(): Promise<Issue[]> {
    if (!danglingCache || Date.now() - danglingCache.at > 10 * 60_000) danglingCache = { at: Date.now(), counts: await countDanglingReferences() };
    const c = danglingCache.counts;
    const rows = c.leads + c.campaigns + c.lead_sheets + c.feed_settings + c.scheduled_posts;
    if (rows === 0) return [];
    return [{
        key: "linkedin-dangling-account-refs",
        severity: "warning",
        area: "linkedin",
        title: `${rows} ${rows === 1 ? "record points" : "records point"} at ${c.dead_ids} LinkedIn ${c.dead_ids === 1 ? "account that no longer exists" : "accounts that no longer exist"}`,
        detail: `${c.leads} leads, ${c.campaigns} campaigns, ${c.lead_sheets} lists, ${c.feed_settings} feed settings, ${c.scheduled_posts} scheduled posts in ${c.workspaces} workspaces (${c.single_account_workspaces} with a single account, which scripts/repair-dead-linkedin-accounts.mjs can fix). Customers see "choose an account" instead of their conversation.`,
        count: rows,
    }];
}

async function linkedinChecks(): Promise<Issue[]> {
    const issues: Issue[] = [];
    issues.push(...(await danglingAccountCheck().catch(() => [])));
    const broken = await queryOne(
        `SELECT COUNT(*) AS n FROM linkedin_accounts la WHERE la.removed_at IS NULL AND (la.status <> 'active'
            AND EXISTS (SELECT 1 FROM campaigns c WHERE c.workspace_id = la.workspace_id AND c.status = 'active'))`,
    );
    if (n(broken?.n) > 0) {
        issues.push({ key: "linkedin-disconnected", severity: "warning", area: "linkedin", title: `${n(broken?.n)} LinkedIn ${n(broken?.n) === 1 ? "account is" : "accounts are"} not active but their workspace has active campaigns`, detail: "Those campaigns cannot send until the account is reconnected.", count: n(broken?.n) });
    }
    const today = new Date().toISOString().slice(0, 10);
    const rows = (await query(`SELECT status_code, SUM(occurrences) AS n, COUNT(DISTINCT account_id) AS accounts FROM unipile_events WHERE day = ? GROUP BY status_code`, [today])) as any[];
    const limited = rows.find((r) => n(r.status_code) === 429);
    if (limited && n(limited.n) >= 20) {
        issues.push({ key: "unipile-429", severity: n(limited.n) >= 100 ? "critical" : "warning", area: "linkedin", title: `LinkedIn told us to slow down ${n(limited.n)} times today`, detail: `${n(limited.accounts)} account(s) were rate limited. Daily limits may be too high.`, count: n(limited.n) });
    }
    const auth = rows.filter((r) => n(r.status_code) === 401 || n(r.status_code) === 403).reduce((s, r) => s + n(r.accounts), 0);
    if (auth > 0) {
        issues.push({ key: "unipile-auth", severity: "warning", area: "linkedin", title: `${auth} LinkedIn account(s) were refused today (401 or 403)`, detail: "Credentials or permissions may have expired. Ask the customers to reconnect.", count: auth });
    }
    return issues;
}

async function emailChecks(): Promise<Issue[]> {
    const row = await queryOne(`SELECT COUNT(*) AS n FROM email_accounts WHERE error_message IS NOT NULL AND error_message <> ''`);
    return n(row?.n) > 0
        ? [{ key: "email-errors", severity: "warning", area: "email", title: `${n(row?.n)} email ${n(row?.n) === 1 ? "account reports" : "accounts report"} an error`, detail: "Sending or syncing is failing for these accounts.", count: n(row?.n) }]
        : [];
}

async function billingChecks(): Promise<Issue[]> {
    const row = await queryOne(`SELECT COUNT(*) AS n FROM payment_webhook_events WHERE processed_at IS NULL AND received_at < ?`, [new Date(Date.now() - 15 * 60_000)]);
    return n(row?.n) > 0
        ? [{ key: "webhooks-unprocessed", severity: "critical", area: "billing", title: `${n(row?.n)} payment webhook ${n(row?.n) === 1 ? "event is" : "events are"} unprocessed after 15 minutes`, detail: "A payment may not be reflected in the customer's plan.", count: n(row?.n) }]
        : [];
}

async function securityChecks(): Promise<Issue[]> {
    const issues: Issue[] = [];
    const row = await queryOne(`SELECT COUNT(*) AS n FROM admin_audit_log WHERE action IN ('auth.login.failed', 'auth.login.refused', 'auth.login.throttled') AND created_at > ?`, [new Date(Date.now() - 3_600_000)]);
    if (n(row?.n) >= 10) {
        issues.push({ key: "admin-login-failures", severity: "warning", area: "security", title: `${n(row?.n)} failed admin sign-ins in the last hour`, detail: "Someone may be guessing admin passwords. Check the audit log for the addresses.", count: n(row?.n) });
    }
    if (!(await anyPlatformAdminFlagged()) && parseAllowlist(process.env.PLATFORM_ADMIN_EMAILS).size === 0) {
        issues.push({ key: "admin-bootstrap", severity: "warning", area: "security", title: "Admin access is in bootstrap mode", detail: "Any user with the admin or super_admin role can open this portal, including whitelabel customers. Flag the platform operators (or set PLATFORM_ADMIN_EMAILS) to close it." });
    }
    return issues;
}

async function leadsEngineChecks(): Promise<Issue[]> {
    const row = await queryOne(
        `SELECT COUNT(*) AS n FROM lead_sheets WHERE type = 'icp_daily' AND icp_last_run_stats IS NOT NULL AND JSON_VALUE(icp_last_run_stats, '$.stopped') IN ('errors', 'rate_limited', 'account_budget')`,
    );
    return n(row?.n) > 0
        ? [{ key: "daily-leads-stopped", severity: "warning", area: "leads", title: `${n(row?.n)} daily leads ${n(row?.n) === 1 ? "sheet" : "sheets"} stopped early at the last run`, detail: "Errors, LinkedIn limits or the daily call budget ended the run before the target.", count: n(row?.n) }]
        : [];
}

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

/** Runs every check, skips the ones that cannot run, and returns the issues with the worst first. */
export async function collectIssues(input: HealthInputs, log?: { warn?: (o: unknown, m: string) => void }): Promise<Issue[]> {
    const checks: Array<[string, () => Promise<Issue[]>]> = [
        ["crons", () => cronChecks(input)], ["queues", () => queueChecks(input)], ["errors", errorChecks], ["linkedin", linkedinChecks],
        ["email", emailChecks], ["billing", billingChecks], ["security", securityChecks], ["leads", leadsEngineChecks],
    ];
    const out: Issue[] = [];
    for (const [name, run] of checks) {
        try { out.push(...(await run())); }
        catch (err) { log?.warn?.({ check: name, err: err instanceof Error ? err.message : String(err) }, "[ADMIN_HEALTH] a check could not run"); }
    }
    return out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.key.localeCompare(b.key));
}
