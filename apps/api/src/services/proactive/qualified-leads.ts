/**
 * Reads the funnel's append-only event table for one question of the interested-leads alert: how many leads were marked qualified, a while ago, and have neither
 * a booking nor an offered time. This file only reads; nothing in the proactive Pluto writes to the funnel's events.
 */
import { optional, type Db } from "./common.js";

const HIDDEN = "AND NOT EXISTS (SELECT 1 FROM people hp WHERE hp.workspace_id = l.workspace_id AND hp.id = l.person_id AND hp.hidden = 1)";

export async function countQualifiedWithoutMeeting(db: Db, workspaceId: string, olderThan: string, since: string, hideHiddenPeople: boolean): Promise<{ n: number } | null> {
    return (await optional(() => db.queryOne(
        `SELECT COUNT(DISTINCT e.lead_id) AS n FROM lead_stage_events e JOIN leads l ON l.workspace_id = e.workspace_id AND l.id = e.lead_id
          WHERE e.workspace_id = ? AND e.stage = 'qualified' AND e.occurred_at < ? AND e.occurred_at >= ? ${hideHiddenPeople ? HIDDEN : ""}
            AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.workspace_id = e.workspace_id AND b.lead_id = e.lead_id AND b.status NOT IN ('cancelled'))
            AND NOT EXISTS (SELECT 1 FROM bot_scheduling_state s WHERE s.workspace_id = e.workspace_id AND s.lead_id = e.lead_id AND s.phase IN ('slot_offered','slot_chosen','booked'))`,
        [workspaceId, olderThan, since],
    ), null)) as { n: number } | null;
}
