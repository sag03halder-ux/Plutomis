/**
 * Live docs: the database side (migration 63).
 *
 *   loadState        snapshot + every pending update of a doc; converts content_json into a Y.Doc the first time, atomically
 *   appendUpdate     one row per (merged) Yjs update, append only
 *   compact          merges snapshot + updates into a new snapshot and deletes exactly the rows it merged, in one transaction
 *   markActive       the heartbeat REST saves look at (docs.live_active_until)
 *
 * Every statement filters by workspace_id.
 */
import { execute, getPool, query, queryOne } from "@plutomis/db";
import { jsEngine, type LiveEngine } from "./engine.js";
import { jsonToYState } from "../../lib/doc-yjs.js";
import { EMPTY_DOC } from "../../lib/doc-markdown.js";

/** The doc is bigger than live editing is allowed to hold in memory: it stays on the autosave editor. */
export class DocTooLargeForLive extends Error {
    constructor(public bytes: number, public maxBytes: number) {
        super(`Doc is ${bytes} bytes, live editing holds at most ${maxBytes}`);
        this.name = "DocTooLargeForLive";
    }
}

export type LoadedState = {
    /** the snapshot state followed by every pending update, ready for Y.applyUpdate one after another */
    parts: Uint8Array[];
    bytes: number;
    updateRows: number;
    /** true when this call created the Y state from content_json */
    converted: boolean;
};

const toBytes = (b: any): Uint8Array => (b ? new Uint8Array(b.buffer ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : b) : new Uint8Array());

/** Parses stored content, falling back to an empty document (the same fallback docs.service uses). */
function parseContent(text: string) {
    try {
        return JSON.parse(text);
    } catch {
        return EMPTY_DOC;
    }
}

/**
 * Loads the stored Yjs state of a doc. The first time (no snapshot row) it converts content_json: INSERT IGNORE on the
 * snapshot's primary key makes that one atomic step, so two processes opening the doc at the same time cannot both convert;
 * the loser simply reads what the winner wrote. Returns null when the doc does not exist in this workspace.
 * Throws DocConversionError when the content cannot be converted without change (the doc then stays on the autosave editor).
 */
export async function loadState(workspaceId: string, docId: string, opts: { maxBytes?: number } = {}): Promise<LoadedState | null> {
    // sizes first, from the database, so a doc that is too big is refused before its bytes are read into memory
    const doc = (await queryOne(`SELECT LENGTH(content_json) AS json_bytes FROM docs WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL LIMIT 1`, [docId, workspaceId])) as any;
    if (!doc) return null;
    const max = opts.maxBytes ?? 0;
    let converted = false;
    const sizes = (await queryOne(
        `SELECT s.byte_size AS snap_bytes, (SELECT COALESCE(SUM(u.byte_size), 0) FROM doc_yjs_updates u WHERE u.doc_id = s.doc_id AND u.workspace_id = s.workspace_id) AS update_bytes
           FROM doc_yjs_snapshots s WHERE s.doc_id = ? AND s.workspace_id = ? LIMIT 1`,
        [docId, workspaceId],
    )) as any;
    if (max > 0) {
        const bytes = sizes ? Number(sizes.snap_bytes) + Number(sizes.update_bytes) : Number(doc.json_bytes);
        if (bytes > max) throw new DocTooLargeForLive(bytes, max);
    }
    let snap = sizes ? ((await queryOne(`SELECT state FROM doc_yjs_snapshots WHERE doc_id = ? AND workspace_id = ? LIMIT 1`, [docId, workspaceId])) as any) : null;
    if (!snap) {
        const full = (await queryOne(`SELECT content_json FROM docs WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL LIMIT 1`, [docId, workspaceId])) as any;
        if (!full) return null;
        doc.content_json = full.content_json;
        const state = jsonToYState(parseContent(doc.content_json));
        const res = await execute(
            `INSERT IGNORE INTO doc_yjs_snapshots (doc_id, workspace_id, state, byte_size) VALUES (?, ?, ?, ?)`,
            [docId, workspaceId, Buffer.from(state), state.byteLength],
        );
        converted = (res.affectedRows ?? 0) > 0;
        snap = (await queryOne(`SELECT state FROM doc_yjs_snapshots WHERE doc_id = ? AND workspace_id = ? LIMIT 1`, [docId, workspaceId])) as any;
        if (!snap) return null; // the doc vanished meanwhile
    }
    const rows = (await query(`SELECT update_data FROM doc_yjs_updates WHERE doc_id = ? AND workspace_id = ? ORDER BY id ASC`, [docId, workspaceId])) as any[];
    const parts = [toBytes(snap.state), ...rows.map((r) => toBytes(r.update_data))];
    return { parts, bytes: parts.reduce((n, p) => n + p.byteLength, 0), updateRows: rows.length, converted };
}

export async function appendUpdate(workspaceId: string, docId: string, update: Uint8Array, actorId: string | null): Promise<void> {
    await execute(
        `INSERT INTO doc_yjs_updates (doc_id, workspace_id, update_data, byte_size, actor_id) VALUES (?, ?, ?, ?, ?)`,
        [docId, workspaceId, Buffer.from(update), update.byteLength, actorId],
    );
}

export async function pendingUpdateCount(workspaceId: string, docId: string): Promise<number> {
    const row = (await queryOne(`SELECT COUNT(*) AS n FROM doc_yjs_updates WHERE doc_id = ? AND workspace_id = ?`, [docId, workspaceId])) as any;
    return Number(row?.n ?? 0);
}

/**
 * Folds the pending updates into the snapshot. Built from the database (never from one process's memory), so it is correct
 * however many processes write: it reads snapshot and rows under a lock on the snapshot row, writes the merged state and
 * deletes only the row ids it read. Returns the new snapshot size, or null when there was nothing to do.
 */
export async function compact(workspaceId: string, docId: string, engine: LiveEngine = jsEngine): Promise<{ bytes: number; merged: number; skipped: number } | null> {
    const conn = await getPool().getConnection();
    try {
        await conn.beginTransaction();
        const [snaps] = (await conn.query(`SELECT state FROM doc_yjs_snapshots WHERE doc_id = ? AND workspace_id = ? FOR UPDATE`, [docId, workspaceId])) as any;
        if (!snaps[0]) {
            await conn.rollback();
            return null;
        }
        const [rows] = (await conn.query(`SELECT id, update_data FROM doc_yjs_updates WHERE doc_id = ? AND workspace_id = ? ORDER BY id ASC`, [docId, workspaceId])) as any;
        if (rows.length === 0) {
            await conn.rollback();
            return null;
        }
        // the engine builds the document for the moment it takes and drops it; an update that cannot be applied is skipped
        const { state: merged, skipped } = engine.compact([toBytes(snaps[0].state), ...rows.map((r: any) => toBytes(r.update_data))]);
        const ids: number[] = rows.map((r: any) => Number(r.id));
        await conn.query(
            `UPDATE doc_yjs_snapshots SET state = ?, byte_size = ?, last_compacted_id = ? WHERE doc_id = ? AND workspace_id = ?`,
            [Buffer.from(merged), merged.byteLength, ids.reduce((a, b) => Math.max(a, b), 0), docId, workspaceId],
        );
        for (let i = 0; i < ids.length; i += 500) {
            const chunk = ids.slice(i, i + 500);
            await conn.query(`DELETE FROM doc_yjs_updates WHERE doc_id = ? AND workspace_id = ? AND id IN (${chunk.map(() => "?").join(",")})`, [docId, workspaceId, ...chunk]);
        }
        await conn.commit();
        return { bytes: merged.byteLength, merged: ids.length, skipped };
    } catch (err) {
        try {
            await conn.rollback();
        } catch {
            /* connection already gone */
        }
        throw err;
    } finally {
        conn.release();
    }
}

/** Heartbeat: editing sessions are open for `seconds` more (database clock). */
export async function markActive(workspaceId: string, docId: string, seconds: number): Promise<void> {
    await execute(`UPDATE docs SET live_active_until = DATE_ADD(NOW(3), INTERVAL ? SECOND) WHERE id = ? AND workspace_id = ?`, [Math.max(1, Math.round(seconds)), docId, workspaceId]);
}

export async function clearActive(workspaceId: string, docId: string): Promise<void> {
    await execute(`UPDATE docs SET live_active_until = NULL WHERE id = ? AND workspace_id = ?`, [docId, workspaceId]);
}

/** After a rebuild from content_json (an outside write): the Y state now matches the row. */
export async function markInSync(workspaceId: string, docId: string): Promise<void> {
    await execute(`UPDATE docs SET live_hash = content_hash WHERE id = ? AND workspace_id = ? AND (live_hash IS NULL OR live_hash <> content_hash)`, [docId, workspaceId]);
}
