/**
 * The little indicator on an Outreach row: does this person (or lead) have meeting notes, and are they ready, still processing or failed.
 * One query per page of rows, on the indexes (workspace_id, person_id) and (workspace_id, lead_id) of meeting_recordings. Only notes the person
 * asking may see are counted (hidden people, private notes).
 */
import { query } from "@plutomis/db";
import { fromDb } from "../booking/common.js";
import { visibleSql } from "./access.js";

export type NoteIndicator = { count: number; state: "ready" | "processing" | "failed"; latest_id: string; started_at: string | null; /** next actions of these notes still waiting for a decision */ actions_pending: number };
type Ctx = { workspaceId: string; userId: string; role: string };

/** Key of a row: the person id, or `lead:<id>` for a lead without a person. `leadsOf` maps a person id to the ids of their leads. */
export async function loadNoteIndicators(ctx: Ctx, rows: { personId: string | null; leadId: string | null }[], leadsOf: Map<string, string[]> = new Map()): Promise<Map<string, NoteIndicator>> {
    const out = new Map<string, NoteIndicator>();
    const personIds = [...new Set(rows.map((r) => r.personId).filter(Boolean))] as string[];
    const leadIds = [...new Set([...rows.map((r) => r.leadId).filter(Boolean), ...personIds.flatMap((p) => leadsOf.get(p) ?? [])])] as string[];
    if (personIds.length === 0 && leadIds.length === 0) return out;
    const vis = visibleSql(ctx, "r");
    const ors: string[] = [];
    const params: string[] = [ctx.workspaceId, ...vis.params];
    if (personIds.length) (ors.push(`r.person_id IN (${personIds.map(() => "?").join(",")})`), params.push(...personIds));
    if (leadIds.length) (ors.push(`r.lead_id IN (${leadIds.map(() => "?").join(",")})`), params.push(...leadIds));
    const found = await query<any>(
        `SELECT r.id, r.person_id, r.lead_id, r.state, r.summary_state, r.started_at,
            (SELECT COUNT(*) FROM meeting_note_actions na WHERE na.workspace_id = r.workspace_id AND na.note_id = r.id AND na.status = 'proposed') AS actions_pending FROM meeting_recordings r
          WHERE r.workspace_id = ? AND ${vis.sql} AND r.state <> 'recording' AND (${ors.join(" OR ")}) ORDER BY r.started_at DESC LIMIT 2000`,
        params,
    );
    const leadToPerson = new Map<string, string>();
    for (const [p, ls] of leadsOf) for (const l of ls) leadToPerson.set(l, p);
    const rank = { ready: 3, processing: 2, failed: 1 } as const;
    const apply = (key: string, n: any) => {
        const state: NoteIndicator["state"] = n.state === "failed" ? "failed" : n.state === "processing" || n.summary_state === "pending" ? "processing" : "ready";
        const cur = out.get(key);
        const pending = Number(n.actions_pending ?? 0);
        if (!cur) return void out.set(key, { count: 1, state, latest_id: n.id, started_at: n.started_at ? new Date(fromDb(n.started_at)).toISOString() : null, actions_pending: pending });
        cur.count++;
        cur.actions_pending += pending;
        if (rank[state] > rank[cur.state]) (cur.state = state), (cur.latest_id = n.id);
    };
    const seen = new Set<string>();
    for (const n of found) {
        const key = n.person_id && personIds.includes(n.person_id) ? n.person_id : leadToPerson.get(n.lead_id) ?? (n.lead_id ? `lead:${n.lead_id}` : null);
        if (!key) continue;
        const dedupe = `${key}|${n.id}`;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        apply(key, n);
    }
    return out;
}
