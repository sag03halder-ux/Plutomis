/**
 * Housekeeping, every few minutes and daily:
 *   - a recording nobody finished (the browser died) is finalized from the chunks that arrived, or removed when it has none
 *   - audio is deleted for: failed recordings past audio_delete_by (24 hours after the failure), ready recordings whose deletion
 *     could not be verified, and any directory under the audio root that is older than 24 hours or has no recording row
 *   - transcripts older than the workspace retention are deleted (the whole note: transcript, summary, metadata)
 */
import { execute, query, queryOne } from "@plutomis/db";
import { fromDb, toDb } from "../booking/common.js";
import { MN_LIMITS } from "../../lib/meeting-notes.js";
import { listAudioDirs, removeStray } from "./audio-store.js";
import { removeAudioAndRecord } from "./pipeline.js";
import { MEETING_NOTES_PROCESS_JOB, enqueueMeetingNotes } from "./queue.js";
import { unindexNote } from "./side-effects.js";
import { workspacesWithRetention } from "./settings.service.js";

const STRAY_GRACE_MS = 15 * 60 * 1000;

export async function sweepMeetingAudio(log?: any, now = Date.now()) {
    const out = { abandoned_finalized: 0, abandoned_removed: 0, expired_failed: 0, unverified_retried: 0, orphans_removed: 0 };

    // 1. abandoned sessions
    const stale = await query<any>(`SELECT id, workspace_id, created_by, started_at, meeting_hint, last_chunk_at FROM meeting_recordings WHERE state = 'recording' AND COALESCE(last_chunk_at, created_at) < ? LIMIT 200`, [toDb(now - MN_LIMITS.abandonedAfterMs)]);
    for (const r of stale) {
        const have = await query<any>(`SELECT channel, COUNT(*) AS n, MAX(idx) AS maxi FROM meeting_recording_chunks WHERE workspace_id = ? AND recording_id = ? GROUP BY channel`, [r.workspace_id, r.id]);
        if (have.length === 0) {
            await execute(`DELETE FROM meeting_recordings WHERE workspace_id = ? AND id = ? AND state = 'recording'`, [r.workspace_id, r.id]);
            await removeAudioAndRecord(r.workspace_id, r.id, log, now).catch(() => false);
            out.abandoned_removed++;
            continue;
        }
        // finalize from what arrived: only if each channel is gap free, otherwise it keeps what is contiguous from 0
        const total = have.reduce((n, h) => n + Number(h.n), 0);
        const claimed = await execute(`UPDATE meeting_recordings SET state = 'processing', step = 'queued', expected_chunks = ?, progress_total = ?, finalized_at = ?, ended_at = ? WHERE workspace_id = ? AND id = ? AND state = 'recording'`, [total, total, toDb(now), toDb(r.last_chunk_at ? fromDb(r.last_chunk_at) : now), r.workspace_id, r.id]);
        if (claimed.affectedRows === 1) {
            await enqueueMeetingNotes(MEETING_NOTES_PROCESS_JOB, { recording_id: r.id, workspace_id: r.workspace_id });
            out.abandoned_finalized++;
        }
    }

    // 2. failed recordings past their audio deadline and ready recordings whose deletion was not verified
    const due = await query<any>(
        `SELECT id, workspace_id, state FROM meeting_recordings WHERE audio_deleted_at IS NULL AND state IN ('failed','ready') AND (state = 'ready' OR audio_delete_by <= ?) LIMIT 200`,
        [toDb(now)],
    );
    for (const r of due) {
        const ok = await removeAudioAndRecord(r.workspace_id, r.id, log, now);
        if (ok) r.state === "failed" ? out.expired_failed++ : out.unverified_retried++;
    }

    // 3. orphans on disk: older than 24 hours whatever they are, or without a recording that still holds audio and older than a short grace
    for (const d of await listAudioDirs()) {
        const age = now - d.mtimeMs;
        let orphan = age > MN_LIMITS.orphanAudioMs;
        if (!orphan && age > STRAY_GRACE_MS) {
            if (!d.isRecordingId) orphan = true;
            else {
                const row = await queryOne<any>(`SELECT state, audio_deleted_at FROM meeting_recordings WHERE id = ?`, [d.name]);
                orphan = !row || !!row.audio_deleted_at;
            }
        }
        if (!orphan) continue;
        try {
            await removeStray(d.dir);
            out.orphans_removed++;
            if (d.isRecordingId) await execute(`UPDATE meeting_recordings SET audio_deleted_at = COALESCE(audio_deleted_at, ?) WHERE id = ? AND audio_deleted_at IS NULL`, [toDb(now), d.name]).catch(() => {});
        } catch (err: any) {
            log?.error?.({ dir: d.name, kind: err?.name }, "[meeting-notes] orphan audio could not be removed");
        }
    }
    return out;
}

/** Deletes whole notes older than each workspace's retention (by the time of the call). Returns how many were removed. */
export async function sweepRetention(log?: any, now = Date.now()) {
    let removed = 0;
    for (const w of await workspacesWithRetention()) {
        const cutoff = toDb(now - w.retention_days * 86_400_000);
        for (;;) {
            const batch = await query<any>(`SELECT id FROM meeting_recordings WHERE workspace_id = ? AND state IN ('ready','failed') AND started_at < ? LIMIT 200`, [w.workspace_id, cutoff]);
            if (batch.length === 0) break;
            for (const r of batch) {
                await execute(`DELETE FROM meeting_recordings WHERE workspace_id = ? AND id = ?`, [w.workspace_id, r.id]);
                await removeAudioAndRecord(w.workspace_id, r.id, log, now).catch(() => false);
                await unindexNote(w.workspace_id, r.id);
                removed++;
            }
        }
    }
    // workspaces without a settings row use the default retention
    const defaults = await query<any>(`SELECT r.workspace_id, r.id FROM meeting_recordings r LEFT JOIN meeting_notes_settings s ON s.workspace_id = r.workspace_id WHERE s.workspace_id IS NULL AND r.state IN ('ready','failed') AND r.started_at < ? LIMIT 500`, [toDb(now - MN_LIMITS.defaultRetentionDays * 86_400_000)]);
    for (const r of defaults) {
        await execute(`DELETE FROM meeting_recordings WHERE workspace_id = ? AND id = ?`, [r.workspace_id, r.id]);
        await removeAudioAndRecord(r.workspace_id, r.id, log, now).catch(() => false);
        await unindexNote(r.workspace_id, r.id);
        removed++;
    }
    return { removed };
}
