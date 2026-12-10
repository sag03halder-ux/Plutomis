/**
 * cron:booking-sweeper, every minute:
 *  1. expire holds whose time is up;
 *  2. reconcile bookings stuck in `pending` for more than 10 minutes (a crash or a provider outage between the DB insert and
 *     the provider call): ask the provider by event id, confirm what exists, retry the create once, otherwise flag
 *     `needs_attention` and notify the host. Never cancels anything;
 *  3. retry provider writes that could not be delivered (a cancel or a time change recorded as pending_cancel / pending_update).
 * Every step is idempotent and one failing row does not stop the rest. The age checks use the database clock, the same clock
 * that wrote created_at / updated_at.
 */
import { query } from "@plutomis/db";
import { expireHolds } from "./holds.service.js";
import { PENDING_STALE_MS, reconcilePending, retryExternalSync } from "./bookings.service.js";
import { MS } from "./tz.js";

const BATCH = 100;

export async function runBookingSweeper(log?: { info?: (...a: any[]) => void; warn?: (...a: any[]) => void; error?: (...a: any[]) => void }, now = Date.now()) {
    const result = { holds_expired: 0, pending_reconciled: 0, pending_flagged: 0, sync_retried: 0, errors: 0 };
    try {
        result.holds_expired = await expireHolds(now);
    } catch (err) {
        result.errors++;
        log?.error?.({ err }, "booking-sweeper: expiring holds failed");
    }
    const stale = (await query(`SELECT * FROM bookings WHERE status = 'pending' AND created_at <= NOW(3) - INTERVAL ? MINUTE ORDER BY created_at LIMIT ${BATCH}`, [Math.floor(PENDING_STALE_MS / MS.MINUTE)])) as any[];
    for (const row of stale) {
        try {
            const state = await reconcilePending(row.workspace_id, row);
            if (state === "confirmed") result.pending_reconciled++;
            else if (state === "needs_attention") result.pending_flagged++;
        } catch (err) {
            result.errors++;
            log?.error?.({ err, bookingId: row.id }, "booking-sweeper: reconcile failed");
        }
    }
    const unsynced = (await query(`SELECT * FROM bookings WHERE external_sync_state IN ('pending_cancel','pending_update') AND updated_at <= NOW(3) - INTERVAL 2 MINUTE ORDER BY updated_at LIMIT ${BATCH}`)) as any[];
    for (const row of unsynced) {
        try {
            if ((await retryExternalSync(row.workspace_id, row)) === "synced") result.sync_retried++;
        } catch (err) {
            result.errors++;
            log?.error?.({ err, bookingId: row.id }, "booking-sweeper: sync retry failed");
        }
    }
    log?.info?.(result, "booking-sweeper done");
    return result;
}
