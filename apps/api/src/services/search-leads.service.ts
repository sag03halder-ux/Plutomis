/**
 * Leads in the search index, between the nightly reconciles.
 *
 * Eleven services INSERT into leads (imports, auto imports, invitations, ...). Rather than hook every one of them, a cron
 * (cron:search-leads, every 2 minutes) finds the rows that changed since a stored watermark and indexes them, using the
 * same SELECT as the nightly reconcile (lib/search-lead-sql.ts).
 *
 * Two streams, each with its own cursor in search_watermark (migration 42):
 *   leads_updated  rows by updated_at          (leads_updated_at_idx)
 *   leads_created  rows with updated_at NULL, by created_at   (the few code paths that never set updated_at)
 * A row with both NULL is invisible to a time cursor; the nightly reconcile covers those.
 *
 * Why it cannot skip a row: the window of a pass is (cursor, T] where T = database now minus SAFETY_SECONDS, so a row
 * whose transaction commits a little after its timestamp is still inside a later window. Inside the window rows go in
 * (timestamp, id) order, 500 at a time, and the cursor moves after each batch, so a crashed or slow pass resumes where it
 * stopped. Indexing is an upsert, so re-running a batch changes nothing. Each row is written under its own workspace_id.
 *
 * Deletions: a rotating chunk of the index's lead rows is checked against leads on every pass (leads_prune cursor); rows
 * whose lead is gone, or no longer has a name, are removed. The nightly reconcile prunes everything.
 */
import { execute, query } from "@plutomis/db";
import { indexSourceRowsById, pruneSourceChunk, pruneSourceRowsById } from "./search-index.service.js";

export const LEAD_BATCH = 500;
export const SAFETY_SECONDS = 30;
export const MAX_BATCHES_PER_STREAM = 10;
export const PRUNE_CHUNK = 20_000;

const EPOCH = "1970-01-02 00:00:00.000";
const FMT = "'%Y-%m-%d %H:%i:%s.%f'";

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void } | null | undefined;

type Stream = { name: string; col: "updated_at" | "created_at"; extra: string };
const STREAMS: Stream[] = [
    { name: "leads_updated", col: "updated_at", extra: "" },
    { name: "leads_created", col: "created_at", extra: "updated_at IS NULL AND " },
];

async function ensureCursors(): Promise<void> {
    for (const name of [...STREAMS.map((s) => s.name), "leads_prune"]) {
        await execute("INSERT IGNORE INTO search_watermark (name, last_ts, last_id, last_ws) VALUES (?, ?, '', '')", [name, EPOCH]);
    }
}

async function readCursor(name: string): Promise<{ ts: string; id: string; ws: string }> {
    const rows = (await query(`SELECT DATE_FORMAT(last_ts, ${FMT}) AS ts, last_id, last_ws FROM search_watermark WHERE name = ?`, [name])) as any[];
    return { ts: String(rows[0]?.ts ?? EPOCH), id: String(rows[0]?.last_id ?? ""), ws: String(rows[0]?.last_ws ?? "") };
}

async function writeCursor(name: string, ts: string, id: string, ws = ""): Promise<void> {
    await execute("UPDATE search_watermark SET last_ts = ?, last_id = ?, last_ws = ?, updated_at = NOW(3) WHERE name = ?", [ts, id, ws, name]);
}

export type StreamStats = { indexed: number; batches: number; caughtUp: boolean };

async function runStream(stream: Stream, target: string): Promise<StreamStats> {
    const stats: StreamStats = { indexed: 0, batches: 0, caughtUp: false };
    for (let i = 0; i < MAX_BATCHES_PER_STREAM; i++) {
        const cur = await readCursor(stream.name);
        const c = stream.col;
        const rows = (await query(
            `SELECT id, DATE_FORMAT(${c}, ${FMT}) AS ts FROM leads
              WHERE ${stream.extra}${c} >= ? AND ${c} <= ? AND (${c} > ? OR id > ?)
              ORDER BY ${c}, id LIMIT ${LEAD_BATCH}`,
            [cur.ts, target, cur.ts, cur.id],
        )) as { id: string; ts: string }[];
        if (rows.length > 0) {
            const ids = rows.map((r) => r.id);
            await indexSourceRowsById("lead", ids);
            // a lead whose name was emptied is no longer indexable: drop its row
            await pruneSourceRowsById("lead", ids);
            stats.indexed += rows.length;
            stats.batches++;
            const last = rows[rows.length - 1]!;
            await writeCursor(stream.name, last.ts, last.id);
        }
        if (rows.length < LEAD_BATCH) {
            // Everything up to the target is indexed: the next pass starts at the target (never backwards).
            const reached = rows.length > 0 && rows[rows.length - 1]!.ts > cur.ts ? rows[rows.length - 1]!.ts : cur.ts;
            if (reached < target) await writeCursor(stream.name, target, "");
            stats.caughtUp = true;
            break;
        }
    }
    return stats;
}

export type IncrementalStats = { indexed: number; pruned: number; streams: Record<string, StreamStats> };

/**
 * One pass of the incremental lead indexer. Safe to run any number of times, concurrently or after a crash. `target`
 * can be passed by tests; in production it is the database clock minus SAFETY_SECONDS.
 */
export async function runIncrementalLeadIndex(log?: Log, opts: { target?: string } = {}): Promise<IncrementalStats> {
    const target =
        opts.target ??
        String(((await query(`SELECT DATE_FORMAT(NOW(3) - INTERVAL ${SAFETY_SECONDS} SECOND, ${FMT}) AS t`)) as any[])[0]?.t);
    const out: IncrementalStats = { indexed: 0, pruned: 0, streams: {} };
    await ensureCursors();
    for (const stream of STREAMS) {
        out.streams[stream.name] = await runStream(stream, target);
        out.indexed += out.streams[stream.name]!.indexed;
    }
    // Deleted leads: check the next chunk of index rows, wrapping around at the end.
    const cur = await readCursor("leads_prune");
    const res = await pruneSourceChunk("lead", { ws: cur.ws, id: cur.id }, PRUNE_CHUNK);
    out.pruned = res.deleted;
    await writeCursor("leads_prune", EPOCH, res.next?.id ?? "", res.next?.ws ?? "");
    log?.info?.(out, "[SEARCH] incremental lead index");
    return out;
}

/**
 * Index one lead now (or remove it when it is gone). Looked up inside the workspace: a lead id of another workspace
 * matches nothing and nothing is written. Never throws.
 */
export async function indexLeadNow(workspaceId: string, leadId: string, log?: Log): Promise<void> {
    try {
        if (!workspaceId || !leadId) return;
        const n = await indexSourceRowsById("lead", [leadId], workspaceId);
        if (n === 0) {
            await execute(
                `DELETE FROM search_index WHERE workspace_id = ? AND entity_type = 'lead' AND entity_id = ?
                   AND NOT EXISTS (SELECT 1 FROM leads t WHERE t.id = search_index.entity_id AND t.workspace_id = search_index.workspace_id AND t.name IS NOT NULL AND t.name <> '')`,
                [workspaceId, leadId],
            );
        }
    } catch (err: any) {
        log?.warn?.({ err: String(err?.message ?? err) }, "[SEARCH] lead not indexed");
    }
}
