/**
 * How complete the event log is for a workspace: for each hooked stage, the leads that have the stage's date, the leads that
 * have an event for it, and the difference (what the reconcile job still has to add). `drift` is the number of events of a hooked
 * stage that the reconcile job had to add after the hooks went live, in the last 7 days: it should be 0, and a number above it
 * names the write site whose hook is missing. Admin only (it scans the workspace's leads once per stage).
 */
import { query } from "@plutomis/db";
import { LEAD_DERIVATIONS } from "./reconcile.service.js";

const n = (v: unknown) => Number(v) || 0;

export type StageHealth = { stage: string; leads_with_date: number; leads_with_event: number; missing: number; drift_7d: number };

export async function eventHealth(workspaceId: string): Promise<{ stages: StageHealth[]; events_total: number; last_event_at: string | null }> {
    const exactOnly = LEAD_DERIVATIONS.filter((d) => d.quality === "'exact'" || d.quality.startsWith("IF("));
    const stages: StageHealth[] = [];
    for (const d of exactOnly) {
        const [r] = (await query(
            `SELECT COUNT(*) AS dated,
                    SUM(EXISTS (SELECT 1 FROM lead_stage_events x WHERE x.workspace_id = l.workspace_id AND x.lead_id = l.id AND x.stage = '${d.stage}')) AS with_event
               FROM leads l WHERE l.workspace_id = ? AND ${d.where}`,
            [workspaceId],
        )) as any[];
        const [drift] = (await query(
            `SELECT COUNT(*) AS c FROM lead_stage_events WHERE workspace_id = ? AND stage = ? AND source = 'drift' AND recorded_at >= NOW(3) - INTERVAL 7 DAY`,
            [workspaceId, d.stage],
        )) as any[];
        stages.push({ stage: d.stage, leads_with_date: n(r.dated), leads_with_event: n(r.with_event), missing: n(r.dated) - n(r.with_event), drift_7d: n(drift.c) });
    }
    const [tot] = (await query(`SELECT COUNT(*) AS c, MAX(recorded_at) AS last FROM lead_stage_events WHERE workspace_id = ?`, [workspaceId])) as any[];
    return { stages, events_total: n(tot.c), last_event_at: tot.last ? new Date(tot.last).toISOString() : null };
}
