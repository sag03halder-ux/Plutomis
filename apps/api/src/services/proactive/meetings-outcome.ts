/**
 * The one question "how many meetings ended and still have no outcome?", asked by every surface that says it: the Needs you row on Today, the Alerts card
 * and the briefing. One query and one grace period (the alert's "ended more than N hours ago" setting) so the numbers always agree. Read only.
 */
import { optional, type Db } from "./common.js";

/** Same default as the alert setting `meetings_need_outcome.after_hours`. */
export const OUTCOME_GRACE_HOURS_DEFAULT = 24;

export type OutcomeScope = {
    workspaceId: string;
    /** a meeting counts when it ended at or before this moment (already shifted back by the grace period), as a DB datetime string */
    endedBefore: string;
    /** non-admins only see meetings they host and never one of a hidden person */
    hostUserId?: string | null;
    hideHiddenPeople?: boolean;
};

const HIDDEN = " AND NOT EXISTS (SELECT 1 FROM people hp WHERE hp.workspace_id = b.workspace_id AND hp.id = b.person_id AND hp.hidden = 1)";

export async function countMeetingsNeedingOutcome(db: Db, s: OutcomeScope): Promise<{ n: number; oldest: unknown } | null> {
    const host = s.hostUserId ? " AND b.host_user_id = ?" : "";
    return (await optional(() => db.queryOne(
        `SELECT COUNT(*) AS n, MIN(b.ends_at) AS oldest FROM bookings b WHERE b.workspace_id = ? AND b.status = 'confirmed' AND b.outcome = 'none' AND b.ends_at <= ?${host}${s.hideHiddenPeople ? HIDDEN : ""}`,
        [s.workspaceId, s.endedBefore, ...(s.hostUserId ? [s.hostUserId] : [])],
    ), null)) as { n: number; oldest: unknown } | null;
}
