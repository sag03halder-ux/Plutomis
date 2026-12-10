/**
 * Recording sessions: create, chunked resumable upload, finalize, cancel, and manual upload. Everything here runs as a device
 * (extension) or as a logged-in member (manual upload) and is scoped by workspace and by the person who owns the session.
 *
 * Chunk rules (what makes a retry safe): a chunk is identified by (channel, index). The same index with the same SHA-256 is a
 * duplicate and answers 200 again (a lost response is harmless); the same index with other bytes is a 409. The bytes are written
 * to a private temp file first, the row is inserted inside the transaction that also checks the recording's state and size
 * budget, and only then is the file renamed into place, so two parallel uploads of one index cannot both win.
 */
import { randomUUID } from "node:crypto";
import { createWriteStream, promises as fs } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Transform, type Readable } from "node:stream";
import path from "node:path";
import { execute, query, queryOne } from "@plutomis/db";
import { fromDb, isDuplicateKey, isoOrNull, toDb, withTransaction } from "../booking/common.js";
import { bookedMeetKeys } from "./notes.service.js";
import { recordingWindow } from "../../lib/meeting-calendar.js";
import { calendarMeetingsFor } from "./calendar-meetings.service.js";
import { MN_LIMITS, bookingWindow, meetingKey, platformOf, sanitizeMeetingHint, sha256, sniffAudio, type Channel } from "../../lib/meeting-notes.js";
import { MeetingNotesError, conflict, invalid, notFound, forbidden, unprocessable } from "./errors.js";
import { assertWithinCap, getSettings, hasConsent } from "./settings.service.js";
import { recordActivity } from "../activity.service.js";
import { resolveLinks } from "./access.js";
import { MEETING_NOTES_PROCESS_JOB, enqueueMeetingNotes } from "./queue.js";
import { chunkFile, commitTemp, deleteRecordingAudio, discardTemp, fileExists, recordingDir, writeTemp } from "./audio-store.js";
import { ensureTmpRoot, maxUploadBytes, recordWindowMinutes } from "./config.js";
import type { Ctx, DeviceAuth } from "./devices.service.js";

const ctxOf = (d: DeviceAuth): Ctx => ({ workspaceId: d.workspaceId, userId: d.userId, role: d.role });

export type SessionOut = ReturnType<typeof shapeSession>;
function shapeSession(r: any, chunks: { channel: string; idx: number }[] = []) {
    const received: Record<string, number[]> = {};
    for (const c of chunks) (received[c.channel] ??= []).push(Number(c.idx));
    return {
        session_id: r.id as string,
        state: r.state as string,
        step: (r.step ?? null) as string | null,
        booking_id: (r.booking_id ?? null) as string | null,
        lead_id: (r.lead_id ?? null) as string | null,
        calendar_event_ref: (r.calendar_event_ref ?? null) as string | null,
        record_mode: (r.record_mode ?? "click") as "click" | "auto",
        started_at: isoOrNull(r.started_at),
        duration_ms: Number(r.duration_ms),
        bytes_total: Number(r.bytes_total),
        received,
        limits: { max_chunk_bytes: MN_LIMITS.maxChunkBytes, max_chunk_ms: MN_LIMITS.maxChunkMs, max_recording_ms: MN_LIMITS.maxRecordingMs, max_chunks: MN_LIMITS.maxChunksPerRecording },
    };
}

async function loadOwned(d: DeviceAuth, id: string): Promise<any> {
    const row = await queryOne<any>(`SELECT * FROM meeting_recordings WHERE workspace_id = ? AND id = ? AND device_id = ? AND created_by = ?`, [d.workspaceId, id, d.deviceId, d.userId]);
    if (!row) throw notFound("Session");
    return row;
}

async function chunkList(workspaceId: string, id: string) {
    return query<any>(`SELECT channel, idx FROM meeting_recording_chunks WHERE workspace_id = ? AND recording_id = ? ORDER BY channel, idx`, [workspaceId, id]);
}

/** The booking a device may record: confirmed or pending, in this workspace, visible to the person. Everything else is a 422 with its own code. */
async function bookingForRecording(d: DeviceAuth, input: { booking_id?: string | null; meeting_url?: string | null }, now: number) {
    if (!input.booking_id) throw unprocessable("booking_required", "Choose the booked meeting you want to record. Only meetings booked in Plutomis can be recorded.");
    const links = await resolveLinks(ctxOf(d), { booking_id: input.booking_id });
    const b = await queryOne<any>(`SELECT id, status, starts_at, ends_at, meet_url, location_kind, location_value FROM bookings WHERE workspace_id = ? AND id = ?`, [d.workspaceId, input.booking_id]);
    if (!b) throw notFound("Booking");
    if (!["confirmed", "pending"].includes(b.status)) throw unprocessable("booking_not_active", `A ${b.status} meeting cannot be recorded.`);
    const { before, after } = recordWindowMinutes();
    const w = bookingWindow(fromDb(b.starts_at), fromDb(b.ends_at), before, after);
    if (now < w.opens_ms || now > w.closes_ms) {
        throw unprocessable("outside_booking_window", now < w.opens_ms ? `This meeting can be recorded from ${before} minutes before it starts.` : `This meeting ended more than ${after} minutes ago and can no longer be recorded.`, { opens_at: new Date(w.opens_ms).toISOString(), closes_at: new Date(w.closes_ms).toISOString() });
    }
    // the call in the tab must be the call that was booked (when both are known): compared by meeting code or number only
    const reported = meetingKey(input.meeting_url);
    const booked = [b.meet_url, b.location_value].map((v) => meetingKey(v)).filter((k): k is string => !!k && (k.startsWith("meet:") || k.startsWith("zoom:")));
    if (reported && booked.length > 0 && !booked.includes(reported)) throw unprocessable("meeting_mismatch", "This tab is not the meeting you booked. Open the booked meeting and try again.");
    return { links, booking: b };
}

/**
 * A calendar meeting a device may record: the workspace switch is on, the person is not a viewer, the event is still on their calendar (read from Google
 * again, not from the cache), it passes the same rules as the list (own calendar, Meet link, not declined, not solo, not a booking), its window is open
 * and the tab's call is the event's call.
 */
async function calendarMeetingForRecording(d: DeviceAuth, input: { calendar_event_ref: string; meeting_url?: string | null }, now: number) {
    if (d.role === "viewer") throw forbidden("Viewers cannot record");
    if (!(await getSettings(d.workspaceId)).allow_auto_record) throw unprocessable("auto_record_off", "Recording meetings from the calendar is switched off for this workspace. An owner or admin can switch it on in Settings, Meeting notes.");
    const bookedKeys = await bookedMeetKeys(d.workspaceId, d.userId, now);
    const lookup = await calendarMeetingsFor(d.workspaceId, d.userId, { now, strict: true, bookedKeys });
    const meeting = lookup.meetings.find((m) => m.event_ref === input.calendar_event_ref);
    if (!meeting) {
        const why = lookup.status === "ok" ? "This meeting is not on your calendar any more, or it is not one that can be recorded (cancelled, declined, only you, or no Google Meet link)." : "Plutomis cannot read your Google Calendar. Reconnect it in Settings.";
        throw unprocessable("calendar_event_not_found", why, { calendar_status: lookup.status });
    }
    const w = recordingWindow(Date.parse(meeting.starts_at), Date.parse(meeting.ends_at));
    if (now < w.opens_ms || now > w.closes_ms) {
        throw unprocessable("outside_event_window", now < w.opens_ms ? "This meeting can be recorded from 2 minutes before it starts." : "This meeting ended more than 15 minutes ago and can no longer be recorded.", { opens_at: meeting.opens_at, closes_at: meeting.closes_at });
    }
    const reported = meetingKey(input.meeting_url);
    if (!reported || reported !== meeting.meeting_key) throw unprocessable("meeting_mismatch", "This tab is not the call of that calendar meeting.");
    return meeting;
}

export async function createSession(
    d: DeviceAuth,
    input: { client_session_id: string; booking_id?: string | null; other_recording?: boolean; calendar_event_ref?: string | null; record_mode?: "click" | "auto"; lead_id?: string | null; title?: string | null; meeting_url?: string | null; started_at?: string; mime?: string; channels?: string[] },
    now = Date.now(),
) {
    const existing = await queryOne<any>(`SELECT * FROM meeting_recordings WHERE workspace_id = ? AND device_id = ? AND client_session_id = ?`, [d.workspaceId, d.deviceId, input.client_session_id]);
    if (existing) return { created: false, session: shapeSession(existing, await chunkList(d.workspaceId, existing.id)) };

    if (!(await hasConsent(d.workspaceId, d.userId))) throw unprocessable("consent_required", "Read and accept the recording notice before the first recording.");
    let links: { booking_id: string | null; lead_id: string | null; person_id: string | null };
    const eventRef = !input.booking_id && input.calendar_event_ref ? input.calendar_event_ref : null;
    if (input.booking_id && input.calendar_event_ref) throw invalid("calendar_event_ref", "Send a booking or a calendar meeting, not both");
    // "auto" = the extension started it without a click. The workspace owner's switch governs every automatic recording, booked or from the calendar.
    const mode = input.record_mode === "auto" ? "auto" : "click";
    if (mode === "auto") {
        if (d.role === "viewer") throw forbidden("Viewers cannot record");
        if (!input.booking_id && !eventRef) throw invalid("record_mode", "An automatic recording needs a booking or a calendar meeting");
        if (!(await getSettings(d.workspaceId)).allow_auto_record) throw unprocessable("auto_record_off", "Recording meetings automatically is switched off for this workspace. An owner or admin can switch it on in Settings, Meeting notes.");
    }
    if (eventRef) {
        await calendarMeetingForRecording(d, { calendar_event_ref: eventRef, meeting_url: input.meeting_url }, now);
        links = { booking_id: null, lead_id: null, person_id: null };
    } else if (!input.booking_id && input.other_recording) {
        // a call that is not booked in Plutomis: the same rule as uploading a recording that is not tied to a booking
        if (d.role !== "owner" && d.role !== "admin") throw forbidden("Only an owner or admin can record a call that is not booked in Plutomis");
        if (!(await getSettings(d.workspaceId)).allow_other_recordings) throw unprocessable("other_recordings_off", "Recording calls that are not booked in Plutomis is switched off for this workspace. An admin can switch it on in Settings, Meeting notes.");
        links = { booking_id: null, lead_id: null, person_id: null };
    } else {
        links = (await bookingForRecording(d, input, now)).links as any;
    }
    // one automatic recording per meeting and person: a second start for the same meeting (a reload, a second tab) is refused, not doubled
    if (mode === "auto") {
        const prior = await queryOne<any>(
            `SELECT id FROM meeting_recordings WHERE workspace_id = ? AND created_by = ? AND record_mode = 'auto' AND state <> 'failed' AND ${eventRef ? "calendar_event_ref = ?" : "booking_id = ?"} LIMIT 1`,
            [d.workspaceId, d.userId, eventRef ?? links.booking_id],
        );
        if (prior) throw conflict("already_recorded", "This meeting is already being recorded or was recorded.");
    }
    const open = await queryOne<any>(`SELECT COUNT(*) AS n FROM meeting_recordings WHERE workspace_id = ? AND device_id = ? AND state = 'recording' AND COALESCE(last_chunk_at, created_at) > ?`, [d.workspaceId, d.deviceId, toDb(now - MN_LIMITS.abandonedAfterMs)]);
    if (Number(open?.n ?? 0) >= 3) throw new MeetingNotesError(429, "too_many_sessions", "This device already has recordings in progress");
    await assertWithinCap(d.workspaceId, 0, now);
    const hint = sanitizeMeetingHint(input.meeting_url);
    const started = Math.min(input.started_at ? Date.parse(input.started_at) : now, now + 5 * 60_000);
    const id = randomUUID();
    try {
        await execute(
            `INSERT INTO meeting_recordings (id, workspace_id, created_by, device_id, client_session_id, source, platform, title, state, booking_id, calendar_event_ref, record_mode, lead_id, person_id, link_source, meeting_hint, started_at, mime, has_channels)
             VALUES (?, ?, ?, ?, ?, 'extension', ?, ?, 'recording', ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?)`,
            [id, d.workspaceId, d.userId, d.deviceId, input.client_session_id, platformOf(hint), input.title?.trim() || null, links.booking_id, eventRef, mode, links.lead_id, links.person_id, hint, toDb(started), (input.mime ?? "audio/webm").slice(0, 64), (input.channels ?? []).includes("you") && (input.channels ?? []).includes("them") ? 1 : 0],
        );
    } catch (err) {
        if (isDuplicateKey(err)) {
            const again = await queryOne<any>(`SELECT * FROM meeting_recordings WHERE workspace_id = ? AND device_id = ? AND client_session_id = ?`, [d.workspaceId, d.deviceId, input.client_session_id]);
            if (again) return { created: false, session: shapeSession(again, await chunkList(d.workspaceId, again.id)) };
        }
        throw err;
    }
    const row = await queryOne<any>(`SELECT * FROM meeting_recordings WHERE workspace_id = ? AND id = ?`, [d.workspaceId, id]);
    return { created: true, session: shapeSession(row) };
}

export async function getSession(d: DeviceAuth, id: string) {
    const row = await loadOwned(d, id);
    return shapeSession(row, await chunkList(d.workspaceId, id));
}

export type ChunkInput = { channel: Channel; idx: number; bytes: Buffer; sha256: string | null; startMs: number; durationMs: number };

export async function putChunk(d: DeviceAuth, id: string, c: ChunkInput, now = Date.now()) {
    const rec = await loadOwned(d, id);
    if (rec.state !== "recording") throw conflict("not_recording", "This recording is no longer accepting audio");
    if (c.bytes.length < 1 || c.bytes.length > MN_LIMITS.maxChunkBytes) throw new MeetingNotesError(413, "chunk_too_large", `A chunk is at most ${MN_LIMITS.maxChunkBytes} bytes`);
    if (!Number.isInteger(c.idx) || c.idx < 0 || c.idx >= MN_LIMITS.maxChunksPerRecording) throw invalid("index", "chunk index is out of range");
    if (!Number.isInteger(c.durationMs) || c.durationMs < 0 || c.durationMs > MN_LIMITS.maxChunkMs) throw invalid("duration_ms", "chunk duration is out of range");
    if (!Number.isInteger(c.startMs) || c.startMs < 0 || c.startMs + c.durationMs > MN_LIMITS.maxRecordingMs) throw new MeetingNotesError(413, "recording_too_long", "Recordings are limited to 4 hours");
    const digest = sha256(c.bytes);
    if (!c.sha256 || !/^[0-9a-f]{64}$/i.test(c.sha256)) throw invalid("x-chunk-sha256", "send the SHA-256 of the chunk in X-Chunk-Sha256");
    if (digest !== c.sha256.toLowerCase()) throw new MeetingNotesError(422, "checksum_mismatch", "The chunk arrived damaged, send it again");
    const kind = sniffAudio(c.bytes.subarray(0, 16));
    if (!kind || kind.ext !== "webm") throw new MeetingNotesError(415, "unsupported_audio", "Chunks must be WebM audio");

    const existing = await queryOne<any>(`SELECT sha256 FROM meeting_recording_chunks WHERE workspace_id = ? AND recording_id = ? AND channel = ? AND idx = ?`, [d.workspaceId, id, c.channel, c.idx]);
    const finalFile = chunkFile(id, c.channel, c.idx, "webm");
    if (existing) return duplicateOrConflict(existing.sha256, digest, id, c, finalFile);

    await assertWithinCap(d.workspaceId, Math.max(Number(rec.duration_ms), c.startMs + c.durationMs), now);

    const temp = await writeTemp(id, c.bytes);
    try {
        await withTransaction(async (tx) => {
            // the recording row is locked FIRST: a finalize or a cancel cannot slip in between the checks and the insert, and two
            // transactions that both touch the row cannot deadlock on the foreign key's shared lock
            const locked: any[] = await tx.query(`SELECT state, bytes_total FROM meeting_recordings WHERE workspace_id = ? AND id = ? FOR UPDATE`, [d.workspaceId, id]);
            if (locked.length === 0) throw notFound("Session");
            if (locked[0].state !== "recording") throw new MeetingNotesError(409, "not_recording", "This recording is no longer accepting audio");
            if (Number(locked[0].bytes_total) + c.bytes.length > MN_LIMITS.maxBytesPerRecording) throw new MeetingNotesError(413, "recording_too_large", "This recording has reached its size limit");
            await tx.query(`INSERT INTO meeting_recording_chunks (workspace_id, recording_id, channel, idx, bytes, sha256, start_ms, duration_ms, ext) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'webm')`, [d.workspaceId, id, c.channel, c.idx, c.bytes.length, digest, c.startMs, c.durationMs]);
            await tx.query(`UPDATE meeting_recordings SET bytes_total = bytes_total + ?, duration_ms = GREATEST(duration_ms, ?), last_chunk_at = ? WHERE workspace_id = ? AND id = ?`, [c.bytes.length, c.startMs + c.durationMs, toDb(now), d.workspaceId, id]);
        });
    } catch (err) {
        await discardTemp(temp);
        if (isDuplicateKey(err)) {
            const row = await queryOne<any>(`SELECT sha256 FROM meeting_recording_chunks WHERE workspace_id = ? AND recording_id = ? AND channel = ? AND idx = ?`, [d.workspaceId, id, c.channel, c.idx]);
            if (row) return duplicateOrConflict(row.sha256, digest, id, c, finalFile);
        }
        // the recording may have been cancelled or deleted while this chunk was in flight: leave no audio behind
        if (!(await queryOne<any>(`SELECT id FROM meeting_recordings WHERE workspace_id = ? AND id = ?`, [d.workspaceId, id]))) await deleteRecordingAudio(id).catch(() => {});
        if (err instanceof MeetingNotesError) throw err;
        if ((err as any)?.code === "ER_NO_REFERENCED_ROW_2") throw notFound("Session");
        throw err;
    }
    try {
        await commitTemp(temp, finalFile);
    } catch (err) {
        await discardTemp(temp);
        await execute(`DELETE FROM meeting_recording_chunks WHERE workspace_id = ? AND recording_id = ? AND channel = ? AND idx = ?`, [d.workspaceId, id, c.channel, c.idx]);
        if (!(await queryOne<any>(`SELECT id FROM meeting_recordings WHERE workspace_id = ? AND id = ?`, [d.workspaceId, id]))) await deleteRecordingAudio(id).catch(() => {});
        throw new MeetingNotesError(503, "storage_unavailable", "The chunk could not be stored, send it again");
    }
    return { index: c.idx, channel: c.channel, duplicate: false, bytes: c.bytes.length };
}

async function duplicateOrConflict(storedSha: string, digest: string, id: string, c: ChunkInput, finalFile: string) {
    if (storedSha !== digest) throw conflict("chunk_conflict", "A different chunk with this index was already received");
    // the row can outlive its file after a crash between commit and rename: put the bytes back
    if (!(await fileExists(finalFile))) await commitTemp(await writeTemp(id, c.bytes), finalFile);
    return { index: c.idx, channel: c.channel, duplicate: true, bytes: c.bytes.length };
}

export async function finalizeSession(d: DeviceAuth, id: string, input: { total_chunks: Partial<Record<Channel, number>>; ended_at?: string }, now = Date.now()) {
    await loadOwned(d, id);
    const outcome = await withTransaction(async (tx) => {
        const rows: any[] = await tx.query(`SELECT * FROM meeting_recordings WHERE workspace_id = ? AND id = ? FOR UPDATE`, [d.workspaceId, id]);
        const rec = rows[0];
        if (!rec) throw notFound("Session");
        if (rec.state !== "recording") return { already: true as const, state: rec.state as string };
        const have: any[] = await tx.query(`SELECT channel, idx FROM meeting_recording_chunks WHERE workspace_id = ? AND recording_id = ? ORDER BY channel, idx`, [d.workspaceId, id]);
        const byChannel = new Map<string, Set<number>>();
        for (const h of have) (byChannel.get(h.channel) ?? byChannel.set(h.channel, new Set()).get(h.channel)!).add(Number(h.idx));
        const missing: { channel: string; index: number }[] = [];
        let expected = 0;
        for (const [channel, n] of Object.entries(input.total_chunks)) {
            expected += n ?? 0;
            for (let i = 0; i < (n ?? 0); i++) if (!byChannel.get(channel)?.has(i)) missing.push({ channel, index: i });
        }
        for (const [channel, set] of byChannel) if (!(channel in input.total_chunks) || [...set].some((i) => i >= (input.total_chunks as any)[channel])) missing.push({ channel, index: -1 });
        if (missing.length > 0) return { missing: missing.slice(0, 50) };
        if (expected === 0) return { empty: true as const };
        const ended = input.ended_at ? Math.min(Date.parse(input.ended_at), now) : now;
        await tx.query(
            `UPDATE meeting_recordings SET state = 'processing', step = 'queued', expected_chunks = ?, progress_total = ?, progress_done = 0, finalized_at = ?, ended_at = ?, has_channels = ?, attempts = 0 WHERE workspace_id = ? AND id = ? AND state = 'recording'`,
            [expected, expected, toDb(now), toDb(ended), byChannel.has("you") && byChannel.has("them") ? 1 : 0, d.workspaceId, id],
        );
        return { queued: true as const };
    });
    if ("already" in outcome) return { state: outcome.state, queued: false };
    if ("missing" in outcome) throw conflict("missing_chunks", "Some chunks have not arrived yet", { missing: outcome.missing });
    if ("empty" in outcome) {
        await deleteSession(d, id);
        throw new MeetingNotesError(422, "no_audio", "Nothing was recorded");
    }
    await enqueueMeetingNotes(MEETING_NOTES_PROCESS_JOB, { recording_id: id, workspace_id: d.workspaceId });
    return { state: "processing", queued: true };
}

/** The device cancels its own recording: the audio and the row are removed (cancelling after finalize is the app's delete). */
export async function deleteSession(d: DeviceAuth, id: string) {
    const rec = await loadOwned(d, id);
    if (rec.state !== "recording") throw conflict("not_recording", "Only a recording in progress can be cancelled here");
    await execute(`DELETE FROM meeting_recordings WHERE workspace_id = ? AND id = ? AND state = 'recording'`, [d.workspaceId, id]);
    await deleteRecordingAudio(id);
}

// ---------------------------------------------------------------------------------------------------------------------
// Manual upload
// ---------------------------------------------------------------------------------------------------------------------

class SizeGuard extends Transform {
    bytes = 0;
    constructor(private limit: number) {
        super();
    }
    _transform(chunk: Buffer, _enc: string, cb: (err?: Error | null, data?: Buffer) => void) {
        this.bytes += chunk.length;
        if (this.bytes > this.limit) return cb(new MeetingNotesError(413, "file_too_large", `This file is larger than the ${Math.floor(this.limit / 1024 / 1024)} MB limit`));
        cb(null, chunk);
    }
}

export async function ingestUpload(ctx: Ctx, input: { stream: Readable; title?: string | null; booking_id?: string | null; lead_id?: string | null; started_at?: string | null; other_recording?: boolean }, now = Date.now()) {
    if (ctx.role === "viewer") throw forbidden("Viewers cannot upload recordings");
    if (!(await hasConsent(ctx.workspaceId, ctx.userId))) throw unprocessable("consent_required", "Read and accept the recording notice before uploading a recording.");
    // a recording belongs to a booked meeting; only an owner or admin may upload one that does not, and only when the workspace allows it
    let other = false;
    if (!input.booking_id) {
        if (!input.other_recording) throw unprocessable("booking_required", "Choose the booked meeting this recording belongs to.");
        if (ctx.role !== "owner" && ctx.role !== "admin") throw forbidden("Only an owner or admin can upload a recording that is not tied to a booking");
        if (!(await getSettings(ctx.workspaceId)).allow_other_recordings) throw unprocessable("other_recordings_off", "Uploading recordings that are not tied to a booking is switched off for this workspace.");
        other = true;
    }
    await assertWithinCap(ctx.workspaceId, 0, now);
    const links = await resolveLinks(ctx, { booking_id: input.booking_id, lead_id: other ? input.lead_id : null });
    const id = randomUUID();
    ensureTmpRoot();
    const dir = recordingDir(id);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const partial = path.join(dir, "upload.part");
    const guard = new SizeGuard(maxUploadBytes());
    try {
        await pipeline(input.stream, guard, createWriteStream(partial, { mode: 0o600 }));
        const fh = await fs.open(partial, "r");
        const head = Buffer.alloc(16);
        await fh.read(head, 0, 16, 0);
        await fh.close();
        const kind = sniffAudio(head);
        if (!kind) throw new MeetingNotesError(415, "unsupported_audio", "Upload a webm, mp3, m4a, mp4 or wav recording");
        if (guard.bytes === 0) throw invalid("file", "The file is empty");
        const finalFile = chunkFile(id, "mix", 0, kind.ext);
        await fs.rename(partial, finalFile);
        const started = input.started_at ? Math.min(Date.parse(input.started_at), now) : now;
        const manual = !!(links.booking_id || links.lead_id);
        await execute(
            `INSERT INTO meeting_recordings (id, workspace_id, created_by, source, title, state, step, booking_id, lead_id, person_id, link_source, started_at, ended_at, bytes_total, expected_chunks, progress_total, mime, finalized_at)
             VALUES (?, ?, ?, 'upload', ?, 'processing', 'queued', ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
            [id, ctx.workspaceId, ctx.userId, input.title?.trim() || null, links.booking_id, links.lead_id, links.person_id, manual ? "manual" : "none", toDb(started), toDb(started), guard.bytes, kind.mime, toDb(now)],
        );
        await execute(`INSERT INTO meeting_recording_chunks (workspace_id, recording_id, channel, idx, bytes, sha256, start_ms, duration_ms, ext) VALUES (?, ?, 'mix', 0, ?, ?, 0, 0, ?)`, [ctx.workspaceId, id, guard.bytes, "0".repeat(64), kind.ext]);
        if (other) {
            // the one way around the booking rule leaves a trace on the person's timeline
            await recordActivity(null, { workspace_id: ctx.workspaceId, actor_type: "user", actor_id: ctx.userId, entity: { type: "user", id: ctx.userId }, action: "note_added", payload: { kind: "meeting_note", unbooked_recording: true, note_id: id }, source: "meeting_notes", source_ref: `${id}:unbooked` });
        }
    } catch (err) {
        await execute(`DELETE FROM meeting_recordings WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, id]).catch(() => {});
        await deleteRecordingAudio(id).catch(() => {});
        throw err;
    }
    await enqueueMeetingNotes(MEETING_NOTES_PROCESS_JOB, { recording_id: id, workspace_id: ctx.workspaceId });
    return { id, state: "processing" };
}
