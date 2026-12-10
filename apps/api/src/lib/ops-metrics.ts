import client from "prom-client";

/**
 * Prometheus numbers for what the admin portal already records: job runs, captured errors, failed LinkedIn calls, admin sign-ins and
 * "view as" sessions, plus the portal's own list of open problems. The same events go to the database for the portal; these are the
 * counters Grafana can alert on.
 *
 * Every metric is fetched by name each time instead of being created once at import: the metrics plugin clears the registry when it starts,
 * and a metric created before that would silently stop being exported. Nothing here may throw: observing must not break what is observed.
 */

function counter(name: string, help: string, labelNames: string[]): client.Counter<string> {
    return (client.register.getSingleMetric(name) as client.Counter<string> | undefined) ?? new client.Counter({ name, help, labelNames });
}
function gauge(name: string, help: string, labelNames: string[]): client.Gauge<string> {
    return (client.register.getSingleMetric(name) as client.Gauge<string> | undefined) ?? new client.Gauge({ name, help, labelNames });
}
const safely = (fn: () => void): void => {
    try {
        fn();
    } catch {
        // a metric that cannot be written is not worth an error in the request
    }
};

export function countJobRun(run: { queue: string; jobName: string; status: string }): void {
    safely(() => counter("plutomis_job_runs_total", "Finished job runs by queue, job and result (completed, failed, soft_failed, stub)", ["queue", "job", "status"]).inc({ queue: run.queue.slice(0, 60), job: run.jobName.slice(0, 80), status: run.status }));
}

export function countCapturedError(source: string): void {
    safely(() => counter("plutomis_errors_captured_total", "Server errors captured for the admin Errors page, by where they happened (http, job, process)", ["source"]).inc({ source }));
}

/** Only failed Unipile calls are recorded, so this counts refusals and rate limits, not all traffic. */
export function countUnipileFailure(statusCode: number): void {
    safely(() => counter("plutomis_unipile_failed_requests_total", "Failed Unipile (LinkedIn) calls by HTTP status; 429 means we were told to slow down", ["status_code"]).inc({ status_code: String(statusCode) }));
}

/** Admin sign-ins by result, and every other admin change by whether it went through. Called from the audit writer. */
export function countAdminAudit(action: string, statusCode: number | null | undefined): void {
    safely(() => {
        const login = action.match(/^auth\.login(?:\.(failed|refused|throttled))?$/);
        if (login) {
            counter("plutomis_admin_logins_total", "Admin portal sign-ins by result (ok, failed, refused, throttled)", ["result"]).inc({ result: login[1] ?? "ok" });
            return;
        }
        if (action.startsWith("auth.")) return;
        counter("plutomis_admin_changes_total", "Changes made through the admin portal, by whether they went through", ["outcome"]).inc({ outcome: statusCode && statusCode >= 400 ? "refused" : "ok" });
    });
}

export function countImpersonationStart(mode: string): void {
    safely(() => counter("plutomis_impersonation_sessions_started_total", "View as user sessions started, by mode (read_only, write)", ["mode"]).inc({ mode }));
}

export function countImpersonationOutcome(kind: "writes" | "blocked"): void {
    safely(() => counter("plutomis_impersonation_requests_total", "Requests made while viewing as a user that changed data or were refused", ["outcome"]).inc({ outcome: kind === "writes" ? "write" : "blocked" }));
}

export interface IssueLike {
    key: string;
    severity: string;
    area: string;
}

/**
 * The admin portal's list of problems as numbers: how many of each severity, and one series per open problem (labelled with its key, so an
 * alert can say which cron or queue). A problem that is gone drops out of the output on the next scrape.
 */
export function setIssueGauges(issues: ReadonlyArray<IssueLike>): void {
    safely(() => {
        const totals = gauge("plutomis_admin_issues", "Open problems found by the admin portal's health check, by severity", ["severity"]);
        const active = gauge("plutomis_admin_issue_active", "1 for each open problem found by the admin portal's health check", ["key", "area", "severity"]);
        totals.reset();
        active.reset();
        for (const severity of ["critical", "warning", "info"]) totals.set({ severity }, issues.filter((i) => i.severity === severity).length);
        for (const i of issues) active.set({ key: i.key.slice(0, 100), area: i.area, severity: i.severity }, 1);
    });
}
