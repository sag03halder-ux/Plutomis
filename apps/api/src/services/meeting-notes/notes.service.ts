/** Reading, linking, deleting and retrying meeting notes, as a logged-in member. Every read is scoped by workspace and by visibleSql(). */
import { execute, query, queryOne } from "@plutomis/db";
import { fromDb, isoOrNull, toDb } from "../booking/common.js";
import { conflict, forbidden, notFound, unprocessable } from "./errors.js";
import { bookingWindow, meetingKey, type Brief } from "../../lib/meeting-notes.js";
import { recordWindowMinutes } from "./config.js";
import { isAdminRole, resolveLinks, visibleSql } from "./access.js";
import { displayTitle, indexNote, unindexNote } from "./side-effects.js";
import { deleteRecordingAudio, audioExists } from "./audio-store.js";
import { MEETING_NOTES_PROCESS_JOB, MEETING_NOTES_SUMMARIZE_JOB, enqueueMeetingNotes } from "./queue.js";
import type { Ctx } from "./devices.service.js";

const parseBrief = (s: unknown): Brief | null => {
    try {
        const v = s ? JSON.parse(String(s)) : null;
        return v && typeof v === "object" ? (v as Brief) : null;
    } catch {
        return null;
    }
};
const json = (s: unknown): any[] => {
    try {
        const v = s ? JSON.parse(String(s)) : [];
        return Array.isArray(v) ? v : [];
    } catch {
        return [];
    }
};

const SELECT = `r.*, l.name AS lead_name, b.attendee_name AS booking_attendee, b.starts_at AS booking_starts_at, b.outcome AS booking_outcome, b.status AS booking_status,
  s.title AS summary_title, s.summary AS summary_text, s.suggested_outcome, s.outcome_reason, s.actions_state,
  (SELECT COUNT(*) FROM meeting_note_actions na WHERE na.workspace_id = r.workspace_id AND na.note_id = r.id AND na.status = 'proposed') AS actions_proposed`;
const FROM = `FROM meeting_recordings r
  LEFT JOIN leads l ON l.workspace_id = r.workspace_id AND l.id = r.lead_id
  LEFT JOIN bookings b ON b.workspace_id = r.workspace_id AND b.id = r.booking_id
  LEFT JOIN meeting_summaries s ON s.workspace_id = r.workspace_id AND s.recording_id = r.id`;

export function shapeNote(r: any, now = Date.now()) {
    const startedMs = fromDb(r.started_at);
    const audioLeft = !r.audio_deleted_at && r.audio_delete_by ? fromDb(r.audio_delete_by) > now : false;
    return {
        id: r.id as string,
        title: displayTitle({ title: r.title, summary_title: r.summary_title, attendee: r.booking_attendee, started_ms: startedMs }),
        custom_title: (r.title ?? null) as string | null,
        state: r.state as string,
        step: (r.step ?? null) as string | null,
        progress: { done: Number(r.progress_done), total: Number(r.progress_total) },
        summary_state: r.summary_state as string,
        source: r.source as string,
        platform: (r.platform ?? null) as string | null,
        started_at: isoOrNull(r.started_at),
        ended_at: isoOrNull(r.ended_at),
        duration_ms: Number(r.duration_ms),
        language: (r.language ?? null) as string | null,
        has_channels: Number(r.has_channels) === 1,
        created_by: r.created_by as string,
        lead: r.lead_id ? { id: r.lead_id as string, name: (r.lead_name ?? null) as string | null } : null,
        booking: r.booking_id ? { id: r.booking_id as string, attendee_name: (r.booking_attendee ?? null) as string | null, starts_at: isoOrNull(r.booking_starts_at), outcome: (r.booking_outcome ?? "none") as string, status: (r.booking_status ?? null) as string | null } : null,
        person_id: (r.person_id ?? null) as string | null,
        link_source: r.link_source as string,
        suggested_outcome: (r.suggested_outcome ?? null) as string | null,
        actions: { state: (r.actions_state ?? "none") as string, proposed: Number(r.actions_proposed ?? 0) },
        excerpt: r.summary_text ? String(r.summary_text).slice(0, 240) : null,
        error: r.error_code ? { code: r.error_code as string, message: (r.error_message ?? "") as string } : null,
        audio_deleted: !!r.audio_deleted_at,
        can_retry: r.state === "failed" && audioLeft,
        created_at: isoOrNull(r.created_at),
    };
}

export type ListFilter = { q?: string; lead_id?: string; person_id?: string; deal_id?: string; booking_id?: string; state?: string; from?: string; to?: string; mine?: string; deep?: string; limit?: number; cursor?: string };

export async function listNotes(ctx: Ctx, f: ListFilter) {
    const vis = visibleSql(ctx, "r");
    const where = ["r.workspace_id = ?", vis.sql, "r.state <> 'recording'"];
    const params: (string | number)[] = [ctx.workspaceId, ...vis.params];
    if (f.lead_id) {
        // the notes of this lead and of the person behind it (a person can have a lead in several campaigns)
        const lead = await queryOne<any>(`SELECT person_id FROM leads WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, f.lead_id]);
        if (lead?.person_id) (where.push("(r.lead_id = ? OR r.person_id = ?)"), params.push(f.lead_id, lead.person_id));
        else (where.push("r.lead_id = ?"), params.push(f.lead_id));
    }
    if (f.person_id) (where.push("r.person_id = ?"), params.push(f.person_id));
    if (f.deal_id) {
        // a deal's notes are the notes of its person; a deal that is missing or in another workspace is the same 404
        const deal = await queryOne<any>(`SELECT person_id FROM deals WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, f.deal_id]);
        if (!deal) throw notFound("Deal");
        if (deal.person_id) (where.push("r.person_id = ?"), params.push(deal.person_id));
        else where.push("1 = 0");
    }
    if (f.booking_id) (where.push("r.booking_id = ?"), params.push(f.booking_id));
    if (f.state) (where.push("r.state = ?"), params.push(f.state));
    if (f.mine === "true") (where.push("r.created_by = ?"), params.push(ctx.userId));
    if (f.from) (where.push("r.started_at >= ?"), params.push(toDb(Date.parse(f.from))));
    if (f.to) (where.push("r.started_at < ?"), params.push(toDb(Date.parse(f.to))));
    if (f.q) {
        const like = `%${f.q.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
        const deep = f.deep === "true" ? " OR EXISTS (SELECT 1 FROM meeting_transcripts t WHERE t.workspace_id = r.workspace_id AND t.recording_id = r.id AND t.text LIKE ?)" : "";
        where.push(`(r.title LIKE ? OR s.title LIKE ? OR s.summary LIKE ? OR l.name LIKE ? OR b.attendee_name LIKE ?${deep})`);
        params.push(like, like, like, like, like);
        if (deep) params.push(like);
    }
    if (f.cursor) {
        const c = decodeCursor(f.cursor);
        if (c) {
            where.push("(r.started_at < ? OR (r.started_at = ? AND r.id < ?))");
            params.push(toDb(c.s), toDb(c.s), c.id);
        }
    }
    const limit = Math.min(Math.max(Math.trunc(f.limit ?? 30), 1), 100);
    const rows = await query<any>(`SELECT ${SELECT} ${FROM} WHERE ${where.join(" AND ")} ORDER BY r.started_at DESC, r.id DESC LIMIT ${limit + 1}`, params);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { notes: page.map((r) => shapeNote(r)), next_cursor: rows.length > limit && last ? Buffer.from(JSON.stringify({ s: fromDb(last.started_at), id: last.id })).toString("base64url") : null };
}
function decodeCursor(c: string): { s: number; id: string } | null {
    try {
        const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
        return typeof v.s === "number" && typeof v.id === "string" && v.id.length <= 64 ? v : null;
    } catch {
        return null;
    }
}

/** The row when `ctx` may see it; missing, foreign and hidden are the same 404. */
export async function loadVisible(ctx: Ctx, id: string): Promise<any> {
    const vis = visibleSql(ctx, "r");
    const row = await queryOne<any>(`SELECT ${SELECT} ${FROM} WHERE r.workspace_id = ? AND r.id = ? AND ${vis.sql}`, [ctx.workspaceId, id, ...vis.params]);
    if (!row) throw notFound();
    return row;
}

export async function getNote(ctx: Ctx, id: string) {
    const row = await loadVisible(ctx, id);
    const [segments, summary] = await Promise.all([
        query<any>(`SELECT seq, start_ms, end_ms, channel, text FROM meeting_transcripts WHERE workspace_id = ? AND recording_id = ? ORDER BY seq LIMIT 20000`, [ctx.workspaceId, id]),
        queryOne<any>(`SELECT * FROM meeting_summaries WHERE workspace_id = ? AND recording_id = ?`, [ctx.workspaceId, id]),
    ]);
    return {
        note: shapeNote(row),
        summary: summary
            ? {
                  title: summary.title ?? null,
                  summary: summary.summary as string,
                  brief: parseBrief(summary.brief_json),
                  action_items: json(summary.action_items_json),
                  objections: json(summary.objections_json),
                  questions: json(summary.questions_json),
                  next_steps: json(summary.next_steps_json),
                  suggested_outcome: summary.suggested_outcome as string,
                  outcome_reason: (summary.outcome_reason ?? null) as string | null,
                  model: (summary.model ?? null) as string | null,
                  generated_at: isoOrNull(summary.generated_at),
              }
            : null,
        transcript: segments.map((s) => ({ seq: Number(s.seq), start_ms: Number(s.start_ms), end_ms: Number(s.end_ms), channel: s.channel as string, text: s.text as string })),
    };
}

const canChange = (ctx: Ctx, row: any) => {
    if (ctx.role === "viewer") throw forbidden("Viewers cannot change meeting notes");
    if (!isAdminRole(ctx.role) && row.created_by !== ctx.userId) throw forbidden("You can only change notes you recorded");
};

export async function patchNote(ctx: Ctx, id: string, patch: { title?: string | null; booking_id?: string | null; lead_id?: string | null }) {
    const row = await loadVisible(ctx, id);
    canChange(ctx, row);
    const set: string[] = [];
    const params: (string | number | null)[] = [];
    if (patch.title !== undefined) (set.push("title = ?"), params.push(patch.title?.trim() || null));
    if (patch.booking_id !== undefined || patch.lead_id !== undefined) {
        // a link change replaces both ids: whatever is not sent becomes empty (the booking brings its own lead and person)
        const links = await resolveLinks(ctx, { booking_id: patch.booking_id ?? null, lead_id: patch.lead_id ?? null });
        // a recording belongs to a booked meeting: only an admin can detach it
        if (!links.booking_id && !links.lead_id && !isAdminRole(ctx.role)) throw unprocessable("booking_required", "A recording has to stay linked to its meeting. Pick another meeting instead.");
        set.push("booking_id = ?", "lead_id = ?", "person_id = ?", "link_source = ?");
        params.push(links.booking_id, links.lead_id, links.person_id, links.booking_id || links.lead_id ? "manual" : "none");
    }
    if (set.length) await execute(`UPDATE meeting_recordings SET ${set.join(", ")} WHERE workspace_id = ? AND id = ?`, [...params, ctx.workspaceId, id]);
    await indexNote(ctx.workspaceId, id);
    return (await getNote(ctx, id)).note;
}

export async function deleteNote(ctx: Ctx, id: string) {
    const row = await loadVisible(ctx, id);
    canChange(ctx, row);
    await execute(`DELETE FROM meeting_recordings WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, id]);
    // whatever the job or the upload left on disk goes with it; usage already counted stays counted
    await deleteRecordingAudio(id);
    await unindexNote(ctx.workspaceId, id);
}

export async function retryNote(ctx: Ctx, id: string, now = Date.now()) {
    const row = await loadVisible(ctx, id);
    canChange(ctx, row);
    if (row.state !== "failed") throw conflict("not_failed", "Only a failed note can be retried");
    if (row.audio_deleted_at || !row.audio_delete_by || fromDb(row.audio_delete_by) <= now || !(await audioExists(id))) throw conflict("audio_gone", "The audio of this recording was deleted after 24 hours. Upload it again.");
    const res = await execute(`UPDATE meeting_recordings SET state = 'processing', step = 'queued', error_code = NULL, error_message = NULL, progress_done = 0 WHERE workspace_id = ? AND id = ? AND state = 'failed'`, [ctx.workspaceId, id]);
    if (res.affectedRows === 1) await enqueueMeetingNotes(MEETING_NOTES_PROCESS_JOB, { recording_id: id, workspace_id: ctx.workspaceId });
    return (await getNote(ctx, id)).note;
}

export async function regenerateSummary(ctx: Ctx, id: string) {
    const row = await loadVisible(ctx, id);
    canChange(ctx, row);
    if (row.state !== "ready") throw conflict("not_ready", "The transcript is not ready yet");
    const has = await queryOne<any>(`SELECT COUNT(*) AS n FROM meeting_transcripts WHERE workspace_id = ? AND recording_id = ?`, [ctx.workspaceId, id]);
    if (Number(has?.n ?? 0) === 0) throw conflict("no_transcript", "There is no transcript to summarize");
    if (row.summary_state === "pending") return (await getNote(ctx, id)).note;
    await execute(`UPDATE meeting_recordings SET summary_state = 'pending', step = 'summarizing' WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, id]);
    await enqueueMeetingNotes(MEETING_NOTES_SUMMARIZE_JOB, { recording_id: id, workspace_id: ctx.workspaceId });
    return (await getNote(ctx, id)).note;
}

/**
 * The meetings the popup may offer: bookings the device owner can see that are pending or confirmed and whose recording window is open now or
 * opens within a few hours. `can_record_now` says whether the window is open; `meeting_key` lets the popup compare the booked call with the tab
 * (a Meet code or Zoom number, never a URL).
 */
/**
 * The Meet links of every booking of this host around now, with no limit and no visibility filter: a calendar event whose link is a booking's belongs to the
 * booking (and so is not offered again as a calendar meeting, even when the person may not see that booking).
 */
export async function bookedMeetKeys(workspaceId: string, userId: string, now = Date.now()): Promise<string[]> {
    const { before, after } = recordWindowMinutes();
    const rows = await query<any>(
        `SELECT meet_url, location_value FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND status IN ('confirmed','pending') AND starts_at < ? AND ends_at > ?`,
        [workspaceId, userId, toDb(now + 4 * 3600_000 + before * 60_000), toDb(now - after * 60_000)],
    );
    const keys = new Set<string>();
    for (const r of rows) for (const v of [r.meet_url, r.location_value]) {
        const k = meetingKey(v);
        if (k && (k.startsWith("meet:") || k.startsWith("zoom:"))) keys.add(k);
    }
    return [...keys];
}

export async function nearbyMeetings(workspaceId: string, userId: string, role = "member", now = Date.now()) {
    const { before, after } = recordWindowMinutes();
    const hidden = isAdminRole(role) ? "" : "AND NOT EXISTS (SELECT 1 FROM people hp WHERE hp.workspace_id = b.workspace_id AND hp.id = b.person_id AND hp.hidden = 1)";
    const rows = await query<any>(
        `SELECT b.id, b.attendee_name, b.starts_at, b.ends_at, b.status, b.meet_url, b.location_value, b.lead_id FROM bookings b WHERE b.workspace_id = ? AND b.host_user_id = ? AND b.status IN ('confirmed','pending') ${hidden}
         AND b.starts_at < ? AND b.ends_at > ? ORDER BY b.starts_at LIMIT 12`,
        [workspaceId, userId, toDb(now + 4 * 3600_000 + before * 60_000), toDb(now - after * 60_000)],
    );
    return rows.map((r) => {
        const w = bookingWindow(fromDb(r.starts_at), fromDb(r.ends_at), before, after);
        const key = [r.meet_url, r.location_value].map((v) => meetingKey(v)).find((k) => k && (k.startsWith("meet:") || k.startsWith("zoom:"))) ?? null;
        return {
            booking_id: r.id as string, attendee_name: r.attendee_name as string, starts_at: isoOrNull(r.starts_at), ends_at: isoOrNull(r.ends_at), lead_id: (r.lead_id ?? null) as string | null,
            can_record_now: now >= w.opens_ms && now <= w.closes_ms, opens_at: new Date(w.opens_ms).toISOString(), closes_at: new Date(w.closes_ms).toISOString(), meeting_key: key,
        };
    });
}
