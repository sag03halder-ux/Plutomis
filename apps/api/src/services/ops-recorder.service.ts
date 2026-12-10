import crypto from "node:crypto";
import { execute } from "@plutomis/db";
import { countCapturedError, countJobRun, countUnipileFailure } from "../lib/ops-metrics.js";
import { errorFingerprint, normalizeErrorMessage, trimStack } from "../lib/error-fingerprint.js";

/**
 * Writes what the operators need to see: job runs, grouped server errors and failed Unipile calls. Every function here never throws and
 * never waits on anything slow: observing the app must not be able to break it.
 */

export type JobRunStatus = "completed" | "failed" | "soft_failed" | "stub";

export interface JobRunInput {
    queue: string;
    jobName: string;
    status: JobRunStatus;
    attempt?: number;
    durationMs?: number | null;
    error?: string | null;
    result?: unknown;
}

/** A job that "completed" with {success:false} did not do its work: BullMQ calls it done, we call it soft_failed and keep the reason. */
export function classifyJobResult(result: unknown): { status: "completed" | "soft_failed"; reason: string | null } {
    const r = result as any;
    if (r && typeof r === "object" && r.success === false) {
        return { status: "soft_failed", reason: String(r.reason ?? r.error ?? "success:false").slice(0, 300) };
    }
    return { status: "completed", reason: null };
}

function summarize(result: unknown): string | null {
    if (result === undefined || result === null) return null;
    try {
        return JSON.stringify(result).slice(0, 800);
    } catch {
        return null;
    }
}

export async function recordJobRun(run: JobRunInput, log?: { warn?: (o: unknown, m: string) => void }): Promise<void> {
    countJobRun({ queue: run.queue, jobName: run.jobName, status: run.status });
    try {
        await execute(
            `INSERT INTO job_runs (id, queue, job_name, status, attempt, duration_ms, error, result, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [crypto.randomUUID(), run.queue.slice(0, 60), run.jobName.slice(0, 80), run.status, run.attempt ?? 1, run.durationMs ?? null, run.error?.slice(0, 500) ?? null, summarize(run.result), new Date()],
        );
    } catch (err) {
        log?.warn?.({ err: err instanceof Error ? err.message : String(err), queue: run.queue }, "[OPS] could not record a job run");
    }
}

export interface CapturedError {
    source: "http" | "job" | "process";
    error: { name?: string; message?: string; stack?: string };
    method?: string | null;
    route?: string | null;
    statusCode?: number | null;
    userId?: string | null;
    workspaceId?: string | null;
    requestId?: string | null;
}

/** Groups an error with every earlier occurrence of the same bug (same place, same kind) and counts it. A resolved bug that comes back is reopened. */
export async function captureError(c: CapturedError, log?: { warn?: (o: unknown, m: string) => void }): Promise<void> {
    countCapturedError(c.source);
    try {
        const fingerprint = errorFingerprint(c.error, { source: c.source, method: c.method, route: c.route });
        const now = new Date();
        await execute(
            `INSERT INTO error_events (fingerprint, source, method, route, name, message, stack, status_code, occurrences, first_seen, last_seen, last_user_id, last_workspace_id, last_request_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE occurrences = occurrences + 1, last_seen = VALUES(last_seen), last_user_id = VALUES(last_user_id),
               last_workspace_id = VALUES(last_workspace_id), last_request_id = VALUES(last_request_id),
               state = IF(state = 'resolved', 'open', state)`,
            [
                fingerprint, c.source, c.method ?? null, c.route?.slice(0, 160) ?? null, (c.error.name ?? "Error").slice(0, 80),
                normalizeErrorMessage(c.error.message).slice(0, 500), trimStack(c.error.stack), c.statusCode ?? null, now, now,
                c.userId ?? null, c.workspaceId ?? null, c.requestId ?? null,
            ],
        );
    } catch (err) {
        log?.warn?.({ err: err instanceof Error ? err.message : String(err) }, "[OPS] could not capture an error");
    }
}

/** The Unipile account id inside a request URL (`account_id=...`), or null. */
export function unipileAccountFromUrl(url: string): string | null {
    const m = url.match(/[?&]account_id=([^&#]+)/);
    return m ? decodeURIComponent(m[1]).slice(0, 80) : null;
}

/** Counts a failed Unipile call by account, day and status code (429 means we were told to slow down). */
export async function recordUnipileEvent(accountId: string | null, statusCode: number): Promise<void> {
    countUnipileFailure(statusCode);
    if (!accountId) return;
    try {
        const now = new Date();
        await execute(
            `INSERT INTO unipile_events (day, account_id, status_code, occurrences, last_seen) VALUES (?, ?, ?, 1, ?)
             ON DUPLICATE KEY UPDATE occurrences = occurrences + 1, last_seen = VALUES(last_seen)`,
            [now.toISOString().slice(0, 10), accountId, statusCode, now],
        );
    } catch {
        // observing must never break the call that failed
    }
}
