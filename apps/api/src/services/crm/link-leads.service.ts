/**
 * Links new and changed leads to people, between the manual backfills (no lead left behind).
 *
 * Eleven code paths INSERT into leads and none of them calls ensurePersonForLead, and the backfill is a manual admin job.
 * So a cron (cron:crm-link-leads, every 3 minutes) finds leads that have no person yet and runs ensurePersonForLead on them,
 * the same function the backfill uses (identity resolution is idempotent and safe under concurrency).
 *
 * Three cursors in search_watermark (migration 42, shared table, names prefixed crm_link_):
 *   crm_link_updated  leads by updated_at, only those with person_id IS NULL
 *   crm_link_created  leads with updated_at NULL, by created_at
 *   crm_link_sweep    a rotating pass over ALL unlinked leads by id, wrapping at the end. It is the safety net for rows
 *                     the time cursors cannot see (both timestamps NULL) and for rows whose linking failed once: every
 *                     unlinked lead is looked at again within one rotation. Leads with nothing to identify them by cost
 *                     no query, so unlinkable leads do not make the rotation expensive.
 *
 * Why a time cursor cannot skip a row: the window of a pass is (cursor, T] with T = database now minus SAFETY_SECONDS, so a
 * row whose transaction commits a little after its timestamp is still inside a later window; inside the window rows go in
 * (timestamp, id) order and the cursor moves after each batch, so a crashed or slow pass resumes where it stopped.
 *
 * Leads that cannot be linked (no LinkedIn id and no email) stay unlinked on purpose. The Outreach view lists them as
 * "lead rows without a profile", so they are still counted and clickable.
 * Each lead is linked inside ITS OWN workspace_id; a lead without one is skipped.
 */
import { execute, query } from "@plutomis/db";
import { LEAD_COLUMNS } from "./backfill.service.js";
import { ensurePersonForLead, type LeadRow } from "./identity.service.js";
import { indexPerson } from "../search-sources.service.js";

export const LINK_BATCH = 100;
export const MAX_BATCHES_PER_STREAM = 5;
export const SWEEP_BATCH = 100;
export const SAFETY_SECONDS = 30;
export const PASS_BUDGET_MS = 90_000;

const EPOCH = "1970-01-02 00:00:00.000";
const FMT = "'%Y-%m-%d %H:%i:%s.%f'";

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void } | null | undefined;

type Stream = { name: string; col: "updated_at" | "created_at"; extra: string };
const STREAMS: Stream[] = [
    { name: "crm_link_updated", col: "updated_at", extra: "" },
    { name: "crm_link_created", col: "created_at", extra: "updated_at IS NULL AND " },
];
const SWEEP = "crm_link_sweep";

export type LinkStats = { scanned: number; linked: number; people_created: number; unlinkable: number; errors: number; skipped_no_workspace: number };
const emptyStats = (): LinkStats => ({ scanned: 0, linked: 0, people_created: 0, unlinkable: 0, errors: 0, skipped_no_workspace: 0 });

async function ensureCursors(): Promise<void> {
    for (const name of [...STREAMS.map((s) => s.name), SWEEP]) {
        await execute("INSERT IGNORE INTO search_watermark (name, last_ts, last_id, last_ws) VALUES (?, ?, '', '')", [name, EPOCH]);
    }
}

async function readCursor(name: string): Promise<{ ts: string; id: string }> {
    const rows = (await query(`SELECT DATE_FORMAT(last_ts, ${FMT}) AS ts, last_id FROM search_watermark WHERE name = ?`, [name])) as any[];
    return { ts: String(rows[0]?.ts ?? EPOCH), id: String(rows[0]?.last_id ?? "") };
}

async function writeCursor(name: string, ts: string, id: string): Promise<void> {
    await execute("UPDATE search_watermark SET last_ts = ?, last_id = ?, updated_at = NOW(3) WHERE name = ?", [ts, id, name]);
}

/** Links one batch of leads. A failure on one lead is counted and logged, never stops the batch. */
async function linkBatch(leads: LeadRow[], stats: LinkStats, log: Log): Promise<void> {
    for (const lead of leads) {
        stats.scanned++;
        const ws = typeof lead.workspace_id === "string" ? lead.workspace_id : "";
        if (!ws) {
            stats.skipped_no_workspace++;
            continue;
        }
        try {
            const res = await ensurePersonForLead(ws, lead, { source: "link" });
            if (res.status === "no_identifiers") {
                stats.unlinkable++;
                continue;
            }
            stats.linked++;
            if (res.created) {
                stats.people_created++;
                await indexPerson(ws, res.person_id, log as any);
            }
        } catch (err: any) {
            stats.errors++;
            log?.warn?.({ lead_id: lead.id, err: String(err?.message ?? err) }, "[CRM_LINK] lead failed");
        }
    }
}

async function runStream(stream: Stream, target: string, stats: LinkStats, log: Log, deadline: number): Promise<void> {
    for (let i = 0; i < MAX_BATCHES_PER_STREAM && Date.now() < deadline; i++) {
        const cur = await readCursor(stream.name);
        const c = stream.col;
        const rows = (await query(
            `SELECT ${LEAD_COLUMNS}, DATE_FORMAT(${c}, ${FMT}) AS ts FROM leads
              WHERE person_id IS NULL AND ${stream.extra}${c} >= ? AND ${c} <= ? AND (${c} > ? OR id > ?)
              ORDER BY ${c}, id LIMIT ${LINK_BATCH}`,
            [cur.ts, target, cur.ts, cur.id],
        )) as (LeadRow & { ts: string })[];
        if (rows.length > 0) {
            await linkBatch(rows, stats, log);
            const last = rows[rows.length - 1]!;
            await writeCursor(stream.name, last.ts, last.id);
        }
        if (rows.length < LINK_BATCH) {
            // Everything up to the target is handled: the next pass starts at the target (never backwards).
            const reached = rows.length > 0 && rows[rows.length - 1]!.ts > cur.ts ? rows[rows.length - 1]!.ts : cur.ts;
            if (reached < target) await writeCursor(stream.name, target, "");
            return;
        }
    }
}

async function runSweep(stats: LinkStats, log: Log): Promise<void> {
    const cur = await readCursor(SWEEP);
    const rows = (await query(`SELECT ${LEAD_COLUMNS} FROM leads WHERE person_id IS NULL AND id > ? ORDER BY id LIMIT ${SWEEP_BATCH}`, [cur.id])) as LeadRow[];
    if (rows.length > 0) await linkBatch(rows, stats, log);
    // a short batch means the end of the table: start the next rotation from the beginning
    await writeCursor(SWEEP, EPOCH, rows.length < SWEEP_BATCH ? "" : rows[rows.length - 1]!.id);
}

/**
 * One pass. Safe to run any number of times, concurrently or after a crash. `target` can be passed by tests; in production
 * it is the database clock minus SAFETY_SECONDS. A pass stops starting new batches after `budgetMs` so it never overruns
 * the next cron tick by much; the cursors make the next pass continue.
 */
export async function runIncrementalLeadLinking(log?: Log, opts: { target?: string; budgetMs?: number } = {}): Promise<LinkStats> {
    const target =
        opts.target ??
        String(((await query(`SELECT DATE_FORMAT(NOW(3) - INTERVAL ${SAFETY_SECONDS} SECOND, ${FMT}) AS t`)) as any[])[0]?.t);
    const stats = emptyStats();
    const deadline = Date.now() + (opts.budgetMs ?? PASS_BUDGET_MS);
    await ensureCursors();
    for (const stream of STREAMS) await runStream(stream, target, stats, log, deadline);
    await runSweep(stats, log);
    log?.info?.(stats, "[CRM_LINK] incremental lead linking");
    return stats;
}
