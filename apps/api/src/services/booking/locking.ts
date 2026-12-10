/**
 * The per-host lock. MariaDB cannot declare "no two active bookings overlap", so every write that claims time for a host
 * (booking, hold, reschedule) first takes SELECT ... FOR UPDATE on the host's row in booking_host_locks and then checks for
 * overlaps inside the same transaction. Concurrent claims for one host therefore run one after the other; claims for
 * different hosts do not wait for each other. The unique key on bookings.active_start is the second line of defence.
 */
import { execute } from "@plutomis/db";
import { ACTIVE_SQL, toDb, type Tx } from "./common.js";

const known = new Set<string>();

/** Creates the lock row outside any transaction (INSERT IGNORE inside one would take gap locks and invite deadlocks). */
export async function ensureHostLockRow(workspaceId: string, hostUserId: string): Promise<void> {
    const key = `${workspaceId}|${hostUserId}`;
    if (known.has(key)) return;
    await execute(`INSERT IGNORE INTO booking_host_locks (workspace_id, host_user_id) VALUES (?, ?)`, [workspaceId, hostUserId]);
    if (known.size > 5000) known.clear();
    known.add(key);
}

export async function lockHost(tx: Tx, workspaceId: string, hostUserId: string): Promise<void> {
    await tx.query(`SELECT host_user_id FROM booking_host_locks WHERE workspace_id = ? AND host_user_id = ? FOR UPDATE`, [workspaceId, hostUserId]);
}

/** Active booking that touches [start - gap, end + gap), other than `exceptBookingId`. */
export async function findBookingConflict(tx: Tx, workspaceId: string, hostUserId: string, startMs: number, endMs: number, gapMs: number, exceptBookingId?: string) {
    const rows = await tx.query(
        `SELECT id FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND status IN (${ACTIVE_SQL}) AND starts_at < ? AND ends_at > ?${exceptBookingId ? " AND id <> ?" : ""} LIMIT 1`,
        [workspaceId, hostUserId, toDb(endMs + gapMs), toDb(startMs - gapMs), ...(exceptBookingId ? [exceptBookingId] : [])],
    );
    return rows[0] ?? null;
}

/** Active (unreleased, unexpired, unconsumed) holds touching [start - gap, end + gap). */
export async function findHolds(tx: Tx, workspaceId: string, hostUserId: string, startMs: number, endMs: number, gapMs: number, nowMs: number) {
    return (await tx.query(
        `SELECT id, lead_id, token_hash, meeting_type_id FROM slot_holds
       WHERE workspace_id = ? AND host_user_id = ? AND released_at IS NULL AND booking_id IS NULL AND expires_at > ? AND starts_at < ? AND ends_at > ?`,
        [workspaceId, hostUserId, toDb(nowMs), toDb(endMs + gapMs), toDb(startMs - gapMs)],
    )) as { id: string; lead_id: string | null; token_hash: string; meeting_type_id: string }[];
}
