/**
 * Registry-driven purge of everything a workspace owns (docs/nov-security-gaps.md, D2).
 *
 * The schema has no foreign key cascades and about 245 tables carry a `workspace_id`. The old DELETE route knew 19 of them. This service
 * finds the tables with a `workspace_id` column in information_schema (cached), deletes the workspace's rows in batches, and tolerates a
 * table that is not there. Three groups of tables:
 *
 *   1. explicit steps, in the order the old route used (accounts, campaigns, leads, sheets, then the Files service and the shared layer),
 *      because rows without their own workspace_id (leads by campaign_id, lead sheets by account) must be found through their parents
 *      before the parents are gone, and the Files objects in R2 must be listed before the `files` rows are deleted;
 *   2. every other discovered table, alphabetically;
 *   3. the DENYLIST: tables that are never purged here (billing and audit records that need retention).
 *
 * The purge runs in the background (startWorkspacePurge): the route deletes the workspaces row and its members first, so access ends at
 * once, answers 202, and the rows follow. A job row in `workspace_purge_jobs` (migration 224) lets an interrupted purge (a deploy, a crash)
 * be resumed by resumeWorkspacePurges; without that table the purge still runs, it is just not resumable.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { purgeWorkspaceFiles } from "./files.service.js";

type Logger = { info: (...a: any[]) => void; warn: (...a: any[]) => void; error: (...a: any[]) => void };
export interface PurgeContext {
    r2?: any;
    log: Logger;
}

// ---------------------------------------------------------------------------------------------------------------------
// The registry: what is special, and what must never be purged
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Tables that are never purged by this service, with the reason. Their rows stay (and show up as "retained" in the orphan report).
 * A new table whose name looks like billing, audit, payment, invoice, ledger or grant must be classified on purpose: the test in
 * tests/workspace-purge.test.ts fails until it is either added here or listed in PURGE_DESPITE_SENSITIVE_NAME.
 */
export const WORKSPACE_PURGE_DENYLIST: Readonly<Record<string, string>> = {
    ai_credit_ledger:
        "Financial ledger of AI credit movements. It is keyed by scope (user or organization); workspace_id is only attribution. Needed to reconcile balances and refunds after the workspace is gone.",
    ai_credit_purchases:
        "Payment records for credit packs (Razorpay order and payment ids, amounts). Tax and refund evidence belongs to the paying user or organization, not to the workspace.",
    ai_usage_events:
        "Per-call AI usage and cost records, matched to the credit ledger by idem_key. Kept so the ledger can be reconciled and AI cost per customer stays explainable.",
    suite_access_grants:
        "Trail of which platform admin opened a paid suite (funding, recruit, career) for which workspace and when it was revoked. Admin audit data.",
    // Opt-out, block and consent records are kept on purpose (owner decision 2026-12-06): proof of consent and of an opt-out must survive a
    // workspace deletion in case a dispute or a regulator asks later. Deleting them cannot be undone; keeping them can be revisited.
    contact_suppressions:
        "Opt-out (do-not-contact) records. Kept as proof that a person asked not to be contacted, should a complaint or regulator ask after the workspace is gone.",
    email_blacklist:
        "Addresses the workspace blocked from sending. Kept with the other opt-out and block records as evidence of who was not to be contacted.",
    meeting_notes_consents:
        "Consent records for meeting recordings and notes. Kept as proof that recording consent was given or refused, even after the recordings themselves are purged.",
    consent_records:
        "Consent ledger (migration 221): who gave or withdrew consent, on which channel, on what legal basis and when. Kept as proof of consent after the workspace is gone.",
    channel_suppressions:
        "Per-channel opt-outs, bounces and complaints (migration 221). Kept with the other opt-out records as evidence of who was not to be contacted.",
};

/**
 * Tables purged by workspace_id in this fixed order, before the generic pass. The first block is the old route's order (the Files rows
 * come after the R2 objects are removed); the rest is the shared layer the old route handled. Missing tables are skipped.
 */
export const ORDERED_WORKSPACE_TABLES: readonly string[] = [
    "feed_automation_settings",
    "scheduled_posts",
    "linkedin_accounts",
    "campaigns",
    "leads",
    "lead_sheets",
    // stored objects of the Files service are removed from R2 right before this point (see runPurgePass)
    "workspace_members",
    "entity_links",
    "activity_event_entities",
    "activity_events",
    "file_chunks",
    "files",
    "file_folders",
    "search_index",
    "storage_objects",
    "lead_stage_events",
    "funnels",
    "funnel_versions",
    "funnel_settings",
];

/** Position in ORDERED_WORKSPACE_TABLES where the R2 purge runs: right before the first Files table. */
const R2_BEFORE_TABLE = "workspace_members";

/**
 * Children that have no workspace_id of their own (or may carry none) and are found through their parent. Run before the parents are
 * deleted. `parent` is the table the sub-select reads.
 */
export const CHILD_STEPS: readonly { table: string; sql: string }[] = [
    { table: "lead_sheets", sql: "linkedin_account_id IN (SELECT id FROM linkedin_accounts WHERE workspace_id = ?)" },
    { table: "leads", sql: "campaign_id IN (SELECT id FROM campaigns WHERE workspace_id = ?)" },
];

// ---------------------------------------------------------------------------------------------------------------------
// Planning (pure)
// ---------------------------------------------------------------------------------------------------------------------

export interface PurgePlan {
    /** explicit steps, in order */
    ordered: string[];
    /** every other discovered table, alphabetical */
    generic: string[];
    /** discovered tables that are on the denylist */
    retained: string[];
}

export function planPurge(discovered: readonly string[], denylist: Readonly<Record<string, string>> = WORKSPACE_PURGE_DENYLIST): PurgePlan {
    const found = new Set(discovered);
    const ordered = ORDERED_WORKSPACE_TABLES.filter((t) => !(t in denylist));
    const orderedSet = new Set(ordered);
    const generic = [...found].filter((t) => !orderedSet.has(t) && !(t in denylist)).sort();
    const retained = [...found].filter((t) => t in denylist).sort();
    return { ordered, generic, retained };
}

const SAFE_TABLE = /^[A-Za-z0-9_]+$/;

// ---------------------------------------------------------------------------------------------------------------------
// Discovery (information_schema, cached)
// ---------------------------------------------------------------------------------------------------------------------

const DISCOVERY_TTL_MS = 60_000;
let discovered: { tables: string[]; until: number } | null = null;

export function resetWorkspaceTableCache(): void {
    discovered = null;
}

/** Base tables (never views) of the current schema that have a workspace_id column. Cached for 60 seconds, and forgotten when a purge starts. */
export async function discoverWorkspaceTables(): Promise<string[]> {
    if (discovered && discovered.until > Date.now()) return discovered.tables;
    const rows = (await query(
        `SELECT DISTINCT c.TABLE_NAME AS t
           FROM information_schema.COLUMNS c
           JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
          WHERE c.TABLE_SCHEMA = DATABASE() AND c.COLUMN_NAME = 'workspace_id' AND t.TABLE_TYPE = 'BASE TABLE'
          ORDER BY c.TABLE_NAME`,
    )) as { t: string }[];
    const tables = rows.map((r) => String(r.t)).filter((t) => SAFE_TABLE.test(t));
    discovered = { tables, until: Date.now() + DISCOVERY_TTL_MS };
    return tables;
}

// ---------------------------------------------------------------------------------------------------------------------
// Batched delete
// ---------------------------------------------------------------------------------------------------------------------

const missing = (err: any) => err?.errno === 1146 || err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1054 || err?.code === "ER_BAD_FIELD_ERROR";

export interface PurgeOptions {
    /** rows per DELETE (default WORKSPACE_PURGE_BATCH or 1000) */
    batchSize?: number;
    /** pause between batches in ms (default WORKSPACE_PURGE_SLEEP_MS or 10) */
    sleepMs?: number;
    /** sweeps over the tables that still had rows (default 3: the first full pass, then up to two "settle" passes for rows written meanwhile) */
    maxPasses?: number;
    onProgress?: (info: { table: string; deleted: number }) => void;
    /** Called after every batch and every removed file object; the caller throttles it (runWorkspacePurge: at most every 30 s) to keep the job's heartbeat fresh. */
    heartbeat?: () => void;
    /** minimum ms between job heartbeats (default 30000) */
    heartbeatMs?: number;
}

const envInt = (name: string, fallback: number, min: number) => {
    const n = Number(process.env[name]);
    return Number.isInteger(n) && n >= min ? n : fallback;
};
const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

/** Deletes `table` rows matching `where` in batches. Returns the number deleted, or null when the table (or column) does not exist. */
async function deleteInBatches(table: string, where: string, params: string[], batch: number, pause: number, beat?: () => void): Promise<number | null> {
    if (!SAFE_TABLE.test(table)) throw new Error(`unsafe table name ${table}`);
    let total = 0;
    try {
        for (let i = 0; i < 1_000_000; i++) {
            // LIMIT is a validated integer literal: it cannot be bound in a prepared DELETE
            const res = await execute(`DELETE FROM \`${table}\` WHERE ${where} LIMIT ${batch}`, params);
            const n = Number(res?.affectedRows ?? 0);
            total += n;
            beat?.();
            if (n < batch) break;
            await sleep(pause);
        }
    } catch (err: any) {
        if (missing(err)) return null;
        throw err;
    }
    return total;
}

export interface PurgeResult {
    workspace_id: string;
    deleted: Record<string, number>;
    total_rows: number;
    files_removed: number;
    /** tables on the plan that do not exist in this database */
    missing_tables: string[];
    /** discovered tables that were left alone on purpose */
    retained: string[];
    errors: { table: string; message: string }[];
    passes: number;
}

/**
 * Purge everything the workspace owns. Never throws for a single table: errors are collected in the result so the rest still runs.
 * Throws only when the table list cannot be discovered AND there is nothing to fall back to (the explicit steps still run first).
 */
export async function purgeWorkspaceData(ctx: PurgeContext, workspaceId: string, opts: PurgeOptions = {}): Promise<PurgeResult> {
    // Guard: a blank id must never reach a DELETE (it would match rows with an empty workspace_id).
    if (typeof workspaceId !== "string" || workspaceId.trim() === "") throw new Error("purgeWorkspaceData: workspaceId is required");
    const batch = opts.batchSize ?? envInt("WORKSPACE_PURGE_BATCH", 1000, 1);
    const pause = opts.sleepMs ?? envInt("WORKSPACE_PURGE_SLEEP_MS", 10, 0);
    const maxPasses = Math.max(1, opts.maxPasses ?? 3);
    const beat = opts.heartbeat;
    const result: PurgeResult = { workspace_id: workspaceId, deleted: {}, total_rows: 0, files_removed: 0, missing_tables: [], retained: [], errors: [], passes: 0 };
    const note = (table: string, n: number | null) => {
        if (n === null) {
            if (!result.missing_tables.includes(table)) result.missing_tables.push(table);
            return;
        }
        if (n > 0) {
            result.deleted[table] = (result.deleted[table] ?? 0) + n;
            result.total_rows += n;
            opts.onProgress?.({ table, deleted: n });
        }
    };
    const guarded = async (table: string, run: () => Promise<number | null>) => {
        try {
            note(table, await run());
        } catch (err: any) {
            result.errors.push({ table, message: String(err?.message ?? err).slice(0, 300) });
            ctx.log.warn(`workspace purge ${workspaceId}: ${table} failed: ${err?.message}`);
        }
    };

    let tablesFound: string[] = [];
    try {
        tablesFound = await discoverWorkspaceTables();
    } catch (err: any) {
        result.errors.push({ table: "(discovery)", message: String(err?.message ?? err).slice(0, 300) });
        ctx.log.error(`workspace purge ${workspaceId}: table discovery failed, running the explicit steps only: ${err?.message}`);
    }
    const plan = planPurge(tablesFound);
    result.retained = plan.retained;
    const touched = new Set<string>(); // tables that deleted something in the last pass: the next pass revisits only these
    let revisit: string[] = [];

    for (let pass = 1; pass <= maxPasses; pass++) {
        result.passes = pass;
        const before = new Map(Object.entries(result.deleted));
        const gained = (t: string) => (result.deleted[t] ?? 0) > (before.get(t) ?? 0);
        const visit = async (table: string) => {
            await guarded(table, () => deleteInBatches(table, "workspace_id = ?", [workspaceId], batch, pause, beat));
            if (gained(table)) touched.add(table);
        };
        if (pass === 1) {
            for (const step of CHILD_STEPS) {
                if (step.table in WORKSPACE_PURGE_DENYLIST) continue;
                await guarded(step.table, () => deleteInBatches(step.table, step.sql, [workspaceId], batch, pause, beat));
            }
            for (const table of plan.ordered) {
                if (table === R2_BEFORE_TABLE) {
                    // stored objects of the Files service first (best effort), then the rows
                    try {
                        result.files_removed += await purgeWorkspaceFiles({ r2: ctx.r2, log: ctx.log } as any, workspaceId, beat);
                    } catch (err: any) {
                        ctx.log.warn(`workspace purge ${workspaceId}: file objects skipped: ${err?.message}`);
                    }
                }
                await visit(table);
            }
            for (const table of plan.generic) await visit(table);
        } else {
            for (const table of revisit) await visit(table);
        }
        revisit = [...touched].sort();
        touched.clear();
        // Another pass only when this one still found rows: workers can write for a workspace that was just removed.
        if (revisit.length === 0) break;
    }
    return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// Background jobs (workspace_purge_jobs, migration 224)
// ---------------------------------------------------------------------------------------------------------------------

const JOB_STALE_MINUTES = 10;
const HEARTBEAT_MS = 30_000;
const FINISH_RETRY_MS = 1000;
const MAX_ATTEMPTS = 5;
const inFlight = new Set<string>();

export interface PurgeJob {
    id: string;
    purged_workspace_id: string;
    requested_by: string | null;
    status: "pending" | "running" | "done" | "failed";
    attempts: number;
    stats_json: string | null;
    error: string | null;
    created_at: string;
    started_at: string | null;
    finished_at: string | null;
}

async function createJob(workspaceId: string, requestedBy: string | null, log: Logger): Promise<string | null> {
    const id = randomUUID();
    try {
        await execute(`INSERT INTO workspace_purge_jobs (id, purged_workspace_id, requested_by, status, attempts) VALUES (?, ?, ?, 'pending', 0)`, [id, workspaceId, requestedBy]);
        return id;
    } catch (err: any) {
        // never let the bookkeeping stop the purge: the workspace row is already gone when this runs
        log.warn(`workspace purge ${workspaceId}: no job row (${missing(err) ? "migration 224 not applied" : err?.message}); it runs but cannot be resumed after a restart`);
        return null;
    }
}

async function claimJob(jobId: string): Promise<boolean> {
    const res = await execute(
        `UPDATE workspace_purge_jobs
            SET status = 'running', attempts = attempts + 1, started_at = COALESCE(started_at, NOW(3)), heartbeat_at = NOW(3), error = NULL
          WHERE id = ? AND attempts < ?
            AND (status = 'pending' OR (status IN ('running', 'failed') AND heartbeat_at < NOW(3) - INTERVAL ${JOB_STALE_MINUTES} MINUTE))`,
        [jobId, MAX_ATTEMPTS],
    );
    return Number(res?.affectedRows ?? 0) === 1;
}

async function finishJob(jobId: string, result: PurgeResult): Promise<void> {
    const failed = result.errors.length > 0;
    await execute(
        `UPDATE workspace_purge_jobs SET status = ?, finished_at = NOW(3), heartbeat_at = NOW(3), stats_json = ?, error = ? WHERE id = ?`,
        [failed ? "failed" : "done", JSON.stringify({ total_rows: result.total_rows, files_removed: result.files_removed, deleted: result.deleted, retained: result.retained, missing_tables: result.missing_tables, passes: result.passes }), failed ? result.errors.map((e) => `${e.table}: ${e.message}`).join("; ").slice(0, 1000) : null, jobId],
    );
}

/** Run one purge to the end (claims the job first when there is one). Resolves with the result, or null when another runner holds the job. */
export async function runWorkspacePurge(ctx: PurgeContext, workspaceId: string, jobId: string | null, opts: PurgeOptions = {}): Promise<PurgeResult | null> {
    if (inFlight.has(workspaceId)) return null;
    inFlight.add(workspaceId);
    try {
        if (jobId) {
            try {
                if (!(await claimJob(jobId))) return null;
            } catch (err: any) {
                if (!missing(err)) throw err;
                jobId = null;
            }
        }
        resetWorkspaceTableCache(); // a table added since the last purge must be seen
        const started = Date.now();
        ctx.log.info(`workspace purge ${workspaceId}: started${jobId ? ` (job ${jobId})` : ""}`);
        // Keep the job's heartbeat fresh from inside the batch and R2 loops (not only once per table), so one huge table or a long R2 purge
        // is never mistaken for a dead run and picked up a second time by an instance that boots meanwhile.
        const beatEvery = opts.heartbeatMs ?? HEARTBEAT_MS;
        let lastBeat = Date.now();
        const heartbeat = () => {
            opts.heartbeat?.();
            if (!jobId || Date.now() - lastBeat < beatEvery) return;
            lastBeat = Date.now();
            execute(`UPDATE workspace_purge_jobs SET heartbeat_at = NOW(3) WHERE id = ?`, [jobId]).catch(() => undefined);
        };
        const result = await purgeWorkspaceData(ctx, workspaceId, { ...opts, heartbeat });
        if (jobId) {
            // Retry once: a finished purge left 'running' would later be reported as "stopped reporting progress", which is misleading.
            try {
                await finishJob(jobId, result);
            } catch {
                await sleep(FINISH_RETRY_MS);
                await finishJob(jobId, result).catch((err: any) => ctx.log.warn(`workspace purge ${workspaceId}: could not record the result: ${err?.message}`));
            }
        }
        const line = `workspace purge ${workspaceId}: ${result.errors.length ? "finished with errors" : "done"}, ${result.total_rows} rows in ${Object.keys(result.deleted).length} tables, ${result.files_removed} files, ${Date.now() - started} ms`;
        if (result.errors.length) ctx.log.error(line);
        else ctx.log.info(line);
        return result;
    } finally {
        inFlight.delete(workspaceId);
    }
}

/**
 * Record the job and start the purge after the current request: the caller answers 202 at once. The promise is always caught here.
 * Returns the job id (null when the jobs table does not exist yet).
 */
export async function startWorkspacePurge(ctx: PurgeContext, workspaceId: string, requestedBy: string | null, opts: PurgeOptions = {}): Promise<{ jobId: string | null }> {
    const jobId = await createJob(workspaceId, requestedBy, ctx.log);
    setImmediate(() => {
        runWorkspacePurge(ctx, workspaceId, jobId, opts).catch((err: any) => ctx.log.error(`workspace purge ${workspaceId} crashed: ${err?.message}`));
    });
    return { jobId };
}

/**
 * Pick up purges that were interrupted: pending jobs, and running or failed ones whose heartbeat is older than 10 minutes (and have been
 * tried fewer than 5 times). Called shortly after the server starts. Runs them one after the other in the background.
 */
export async function resumeWorkspacePurges(ctx: PurgeContext, opts: PurgeOptions = {}): Promise<number> {
    let jobs: { id: string; purged_workspace_id: string }[] = [];
    try {
        // A job that was tried MAX_ATTEMPTS times and went quiet would otherwise stay 'running' forever: close it as failed, loudly.
        const exhausted = (await query(
            `SELECT id, purged_workspace_id, attempts FROM workspace_purge_jobs
              WHERE attempts >= ? AND status = 'running' AND heartbeat_at < NOW(3) - INTERVAL ${JOB_STALE_MINUTES} MINUTE LIMIT 50`,
            [MAX_ATTEMPTS],
        )) as { id: string; purged_workspace_id: string; attempts: number }[];
        for (const j of exhausted) {
            const message = `gave up after ${j.attempts} attempts: the purge stopped reporting progress (rows may remain; run the orphan report and purge again by hand)`;
            const res = await execute(
                `UPDATE workspace_purge_jobs SET status = 'failed', finished_at = NOW(3), error = ?
                  WHERE id = ? AND status = 'running' AND attempts >= ? AND heartbeat_at < NOW(3) - INTERVAL ${JOB_STALE_MINUTES} MINUTE`,
                [message, j.id, MAX_ATTEMPTS],
            );
            if (Number(res?.affectedRows ?? 0) === 1) ctx.log.error(`workspace purge ${j.purged_workspace_id} (job ${j.id}): ${message}`);
        }
        jobs = (await query(
            `SELECT id, purged_workspace_id FROM workspace_purge_jobs
              WHERE attempts < ? AND (status = 'pending' OR (status IN ('running', 'failed') AND heartbeat_at < NOW(3) - INTERVAL ${JOB_STALE_MINUTES} MINUTE))
              ORDER BY created_at LIMIT 10`,
            [MAX_ATTEMPTS],
        )) as any[];
    } catch (err: any) {
        if (missing(err)) return 0;
        throw err;
    }
    if (jobs.length === 0) return 0;
    ctx.log.info(`workspace purge: resuming ${jobs.length} interrupted job(s)`);
    void (async () => {
        for (const j of jobs) {
            await runWorkspacePurge(ctx, j.purged_workspace_id, j.id, opts).catch((err: any) => ctx.log.error(`workspace purge ${j.purged_workspace_id} crashed: ${err?.message}`));
        }
    })();
    return jobs.length;
}

export async function getPurgeJob(jobId: string): Promise<PurgeJob | null> {
    try {
        return ((await queryOne(`SELECT * FROM workspace_purge_jobs WHERE id = ? LIMIT 1`, [jobId])) as PurgeJob | null) ?? null;
    } catch (err: any) {
        if (missing(err)) return null;
        throw err;
    }
}
