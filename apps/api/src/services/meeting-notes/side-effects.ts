/** What a finished note touches outside its own tables: the search entry (title and a short snippet only), the bell and the timeline. Never fails the job. */
import { query, queryOne } from "@plutomis/db";
import { upsertSearchDocument, removeSearchDocument } from "../search-index.service.js";
import { notify } from "../notify.service.js";
import { recordActivity } from "../activity.service.js";
import { fromDb } from "../booking/common.js";

const SNIPPET_CHARS = 400;

export function displayTitle(r: { title?: string | null; summary_title?: string | null; attendee?: string | null; started_ms: number }): string {
    if (r.title?.trim()) return r.title.trim();
    if (r.summary_title?.trim()) return r.summary_title.trim();
    if (r.attendee?.trim()) return `Call with ${r.attendee.trim()}`;
    return `Call on ${new Date(r.started_ms).toISOString().slice(0, 10)}`;
}

export async function indexNote(workspaceId: string, recordingId: string): Promise<void> {
    try {
        const r = await queryOne<any>(
            `SELECT r.id, r.title, r.created_by, r.booking_id, r.lead_id, r.person_id, r.started_at, s.title AS summary_title, s.summary, b.attendee_name,
               (EXISTS (SELECT 1 FROM people p WHERE p.workspace_id = r.workspace_id AND p.id = r.person_id AND p.hidden = 1)) AS hidden_person
             FROM meeting_recordings r LEFT JOIN meeting_summaries s ON s.workspace_id = r.workspace_id AND s.recording_id = r.id
             LEFT JOIN bookings b ON b.workspace_id = r.workspace_id AND b.id = r.booking_id WHERE r.workspace_id = ? AND r.id = ?`,
            [workspaceId, recordingId],
        );
        if (!r) return removeSearchDocument({ workspaceId, entityType: "meeting_note", entityId: recordingId });
        const linked = !!(r.booking_id || r.lead_id || r.person_id);
        await upsertSearchDocument({
            workspaceId,
            entityType: "meeting_note",
            entityId: recordingId,
            title: displayTitle({ title: r.title, summary_title: r.summary_title, attendee: r.attendee_name, started_ms: fromDb(r.started_at) }),
            body: r.summary ? String(r.summary).slice(0, SNIPPET_CHARS) : null,
            tags: "Meeting note",
            visibility: linked ? "workspace" : "private",
            ownerUserId: linked ? null : r.created_by,
            hidden: !!Number(r.hidden_person),
            href: `/meeting-notes/${recordingId}`,
        });
    } catch {
        /* search is a convenience */
    }
}

export async function unindexNote(workspaceId: string, recordingId: string): Promise<void> {
    await removeSearchDocument({ workspaceId, entityType: "meeting_note", entityId: recordingId }).catch(() => {});
}

export async function announceReady(workspaceId: string, recordingId: string, log?: any): Promise<void> {
    try {
        const r = await queryOne<any>(`SELECT r.created_by, r.title, r.booking_id, r.lead_id, r.person_id, r.started_at, s.title AS summary_title, b.attendee_name FROM meeting_recordings r LEFT JOIN meeting_summaries s ON s.workspace_id = r.workspace_id AND s.recording_id = r.id LEFT JOIN bookings b ON b.workspace_id = r.workspace_id AND b.id = r.booking_id WHERE r.workspace_id = ? AND r.id = ?`, [workspaceId, recordingId]);
        if (!r) return;
        const title = displayTitle({ title: r.title, summary_title: r.summary_title, attendee: r.attendee_name, started_ms: fromDb(r.started_at) });
        await notify(null, { workspace_id: workspaceId, user_id: r.created_by, type: "meeting_note_ready", title: "Meeting notes are ready", body: title, action_url: `/meeting-notes/${recordingId}` }, log);
        const entity = r.booking_id ? { type: "booking" as const, id: r.booking_id } : r.lead_id ? { type: "lead" as const, id: r.lead_id } : r.person_id ? { type: "person" as const, id: r.person_id } : null;
        if (entity) {
            const also: { type: "lead" | "person" | "deal"; id: string }[] = [];
            if (r.lead_id && entity.type !== "lead") also.push({ type: "lead", id: r.lead_id });
            if (r.person_id && entity.type !== "person") also.push({ type: "person", id: r.person_id });
            // the person's open deals show the note on their own timelines too
            if (r.person_id) {
                const deals = await query<any>(`SELECT id FROM deals WHERE workspace_id = ? AND person_id = ? AND status = 'open' ORDER BY updated_at DESC LIMIT 5`, [workspaceId, r.person_id]).catch(() => []);
                for (const d of deals) also.push({ type: "deal", id: d.id });
            }
            await recordActivity(null, { workspace_id: workspaceId, actor_type: "system", entity, also, action: "note_added", payload: { kind: "meeting_note", note_id: recordingId, title, href: `/meeting-notes/${recordingId}` }, source: "meeting_notes", source_ref: `${recordingId}:ready` });
        }
    } catch {
        /* never fails the job */
    }
}
