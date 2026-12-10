/**
 * The processing job of a recording: transcribe every chunk, merge, store the transcript, DELETE THE AUDIO and verify it is gone,
 * then summarize. The order matters: audio never waits for the (slower, flakier) summary.
 *
 *   state processing  -> transcribing (per chunk, results kept so a retry skips finished chunks)
 *                     -> merge + one transaction that stores the transcript and flips the recording to `ready`
 *                     -> audio deleted and verified (audio_deleted_at) -> usage -> summary -> bell, timeline, search
 *   a permanent failure sets state `failed` and keeps the audio for a retry until audio_delete_by (24 hours at most)
 *   a recording deleted while the job runs is noticed at every step and its audio removed
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { execute, query, queryOne } from "@plutomis/db";
import { fromDb, toDb, withTransaction } from "../booking/common.js";
import { MN_LIMITS, mergeSegments, toBrief, type Channel, type ChunkResult, type TranscriptSegment } from "../../lib/meeting-notes.js";
import { campaignOfNote, fillSuggestedAnswers, type RetrieveFn } from "./brief.service.js";
import type { LlmFn } from "../bot/llm.js";
import { TranscribeError, type TranscribeFn, type TranscribeOutput } from "./transcribe.js";
import { summarizeTranscript, SummaryError } from "./summarize.js";
import { AudioDeleteError, chunkFile, deleteRecordingAudio, fileExists, readChunk, recordingDir } from "./audio-store.js";
import { canSplit, splitAudio } from "./audio-split.js";
import { providerMaxBytes, segmentSeconds } from "./config.js";
import { addUsage } from "./settings.service.js";
import { announceReady, indexNote } from "./side-effects.js";
import { liveNotes } from "../live/events.js";
import { MEETING_NOTES_ACTIONS_JOB, enqueueMeetingNotes, type MeetingNotesJobData } from "./queue.js";
import { reserveCredits, withUsageScope, type Reservation } from "../ai-credits/meter.js";
import { audioBlocks } from "../../lib/ai-credits.js";

export type PipelineDeps = { transcribe: TranscribeFn; llm: LlmFn; now?: () => number; retrieve?: RetrieveFn };
export type JobAttempt = { made: number; max: number };

const MIME: Record<string, string> = { webm: "audio/webm", ogg: "audio/ogg", mp3: "audio/mpeg", m4a: "audio/mp4", mp4: "video/mp4", wav: "audio/wav" };

class Stop extends Error {}

async function stillProcessing(workspaceId: string, id: string): Promise<any | null> {
    return queryOne<any>(`SELECT * FROM meeting_recordings WHERE workspace_id = ? AND id = ? AND state = 'processing'`, [workspaceId, id]);
}

/** Delete the audio of a recording and record the verified deletion. Returns false (and arms the sweeper) when it could not be verified. */
export async function removeAudioAndRecord(workspaceId: string, id: string, log?: any, now = Date.now()): Promise<boolean> {
    try {
        await deleteRecordingAudio(id);
    } catch (err) {
        log?.error?.({ recordingId: id, kind: err instanceof AudioDeleteError ? "verify" : "io" }, "[meeting-notes] audio could not be deleted, the sweeper will retry");
        await execute(`UPDATE meeting_recordings SET audio_delete_by = COALESCE(audio_delete_by, ?) WHERE workspace_id = ? AND id = ? AND audio_deleted_at IS NULL`, [toDb(now), workspaceId, id]).catch(() => {});
        return false;
    }
    await execute(`UPDATE meeting_recordings SET audio_deleted_at = ?, audio_delete_by = NULL WHERE workspace_id = ? AND id = ?`, [toDb(now), workspaceId, id]);
    await execute(`UPDATE meeting_recording_chunks SET result_json = NULL WHERE workspace_id = ? AND recording_id = ?`, [workspaceId, id]);
    return true;
}

async function markFailed(workspaceId: string, id: string, code: string, message: string, now: number) {
    await execute(
        `UPDATE meeting_recordings SET state = 'failed', step = NULL, error_code = ?, error_message = ?, audio_delete_by = COALESCE(audio_delete_by, ?) WHERE workspace_id = ? AND id = ? AND state = 'processing'`,
        [code.slice(0, 48), message.slice(0, 255), toDb(now + MN_LIMITS.failedAudioKeepMs), workspaceId, id],
    );
    void liveNotes(workspaceId, id, "needs_you"); // Live Activity (no-op unless LIVE_ACTIVITIES_ENABLED)
}

async function transcribeFile(deps: PipelineDeps, file: string, ext: string, offsetMs: number, partsDir: string): Promise<{ results: { start_ms: number; out: TranscribeOutput }[] }> {
    const size = (await fs.stat(file)).size;
    if (size <= providerMaxBytes()) {
        const out = await deps.transcribe({ bytes: await readChunk(file), filename: `audio.${ext}`, mime: MIME[ext] ?? "application/octet-stream" });
        return { results: [{ start_ms: offsetMs, out }] };
    }
    if (!canSplit()) throw new TranscribeError("too_large", "This file is too large to transcribe on this server", false);
    const parts = await splitAudio(file, partsDir);
    const results: { start_ms: number; out: TranscribeOutput }[] = [];
    for (let i = 0; i < parts.length; i++) {
        const out = await deps.transcribe({ bytes: await readChunk(parts[i]), filename: `part-${i}.ogg`, mime: "audio/ogg" });
        results.push({ start_ms: offsetMs + i * segmentSeconds() * 1000, out });
    }
    return { results };
}

export async function runProcessJob(data: MeetingNotesJobData, deps: PipelineDeps, log?: any, attempt: JobAttempt = { made: 1, max: 1 }): Promise<{ status: string }> {
    const now = () => (deps.now ? deps.now() : Date.now());
    const { workspace_id: ws, recording_id: id } = data;
    const rec = await stillProcessing(ws, id);
    if (!rec) {
        // deleted or already done: whatever audio is left must go
        if (!(await queryOne<any>(`SELECT id FROM meeting_recordings WHERE workspace_id = ? AND id = ?`, [ws, id]))) await deleteRecordingAudio(id).catch(() => {});
        return { status: "skipped" };
    }
    await execute(`UPDATE meeting_recordings SET step = 'transcribing', attempts = attempts + 1, error_code = NULL, error_message = NULL WHERE workspace_id = ? AND id = ?`, [ws, id]);
    void liveNotes(ws, id, "transcribing", log); // Live Activity (no-op unless LIVE_ACTIVITIES_ENABLED)
    let transcribeCredit: Reservation | null = null;
    try {
        const chunks = await query<any>(`SELECT channel, idx, ext, start_ms, state, result_json FROM meeting_recording_chunks WHERE workspace_id = ? AND recording_id = ? ORDER BY channel, idx`, [ws, id]);
        if (chunks.length === 0) throw new TranscribeError("no_audio", "There is no audio to transcribe", false);
        // AI credits (off unless switched on): the recording is charged per started 15 minutes, once, before the first chunk goes to the provider. With too few
        // credits in enforce mode the recording is marked failed with a clear reason and its audio is kept for the usual retry window.
        if (chunks.some((c) => c.state !== "transcribed")) {
            transcribeCredit = await reserveCredits({ workspaceId: ws, userId: rec.created_by ?? null, action: "meetings.transcribe", quantity: audioBlocks(Number(rec.duration_ms ?? 0) / 1000), idempotencyKey: `mn-transcribe:${id}`, entity: { type: "meeting", id } }, { log });
            if (transcribeCredit.blocked) throw new TranscribeError("credits_exhausted", "Not enough AI credits to write up this recording. Add credits in Settings, then retry.", false);
        }
        const done: ChunkResult[] = [];
        const providers = new Set<string>();
        let model = "";
        let language: string | null = null;
        let durationS = 0;
        let finished = chunks.filter((c) => c.state === "transcribed").length;
        for (const c of chunks) {
            if (!(await stillProcessing(ws, id))) throw new Stop();
            if (c.state === "transcribed" && c.result_json) {
                const saved = JSON.parse(c.result_json);
                done.push({ channel: c.channel, start_ms: Number(c.start_ms), segments: saved.segments });
                if (saved.provider) providers.add(saved.provider);
                model = saved.model || model;
                language = language ?? saved.language ?? null;
                durationS = Math.max(durationS, saved.end_s ?? 0);
                continue;
            }
            const file = chunkFile(id, c.channel, Number(c.idx), c.ext);
            if (!(await fileExists(file))) throw new TranscribeError("audio_missing", "The audio of this recording is gone", false);
            const { results } = await (transcribeCredit ? withUsageScope(transcribeCredit, { workspaceId: ws, action: "meetings.transcribe" }, () => transcribeFile(deps, file, c.ext, Number(c.start_ms), path.join(recordingDir(id), `parts-${c.channel}-${c.idx}`))) : transcribeFile(deps, file, c.ext, Number(c.start_ms), path.join(recordingDir(id), `parts-${c.channel}-${c.idx}`)));
            const segments = results.flatMap((r) => r.out.segments.map((s) => ({ ...s, start: s.start + (r.start_ms - Number(c.start_ms)) / 1000, end: s.end + (r.start_ms - Number(c.start_ms)) / 1000 })));
            const last = results[results.length - 1].out;
            const endS = Math.max(0, ...segments.map((s) => s.end), (results.length - 1) * segmentSeconds() + (last.duration_s ?? 0));
            const saved = { segments, provider: last.provider, model: last.model, language: last.language, end_s: Number(c.start_ms) / 1000 + endS };
            await execute(`UPDATE meeting_recording_chunks SET state = 'transcribed', result_json = ? WHERE workspace_id = ? AND recording_id = ? AND channel = ? AND idx = ?`, [JSON.stringify(saved), ws, id, c.channel, c.idx]);
            finished++;
            await execute(`UPDATE meeting_recordings SET progress_done = ? WHERE workspace_id = ? AND id = ?`, [finished, ws, id]);
            done.push({ channel: c.channel as Channel, start_ms: Number(c.start_ms), segments });
            providers.add(last.provider);
            model = last.model;
            language = language ?? last.language;
            durationS = Math.max(durationS, saved.end_s);
        }

        await execute(`UPDATE meeting_recordings SET step = 'merging' WHERE workspace_id = ? AND id = ?`, [ws, id]);
        const transcript = mergeSegments(done);
        const durationMs = Math.max(Number(rec.duration_ms), Math.round(durationS * 1000), transcript.length ? transcript[transcript.length - 1].end_ms : 0);
        await storeTranscript(ws, id, transcript, { provider: [...providers].join("+") || null, model, language, durationMs, hasChannels: done.some((d) => d.channel === "you") && done.some((d) => d.channel === "them") });
        // the transcript is safe in the database: the audio goes now, before anything slow
        await removeAudioAndRecord(ws, id, log, now());
        await addUsage(ws, durationMs / 1000, now()).catch(() => {});
        if (transcript.length === 0) {
            await execute(`UPDATE meeting_recordings SET step = NULL, summary_state = 'none', error_code = 'no_speech', error_message = 'No speech was found in this recording' WHERE workspace_id = ? AND id = ?`, [ws, id]);
            await indexNote(ws, id);
            return { status: "ready_empty" };
        }
        await runSummaryStep(ws, id, transcript, deps, log);
        await announceReady(ws, id, log);
        await indexNote(ws, id);
        return { status: "ready" };
    } catch (err: any) {
        if (err instanceof Stop) {
            if (!(await queryOne<any>(`SELECT id FROM meeting_recordings WHERE workspace_id = ? AND id = ?`, [ws, id]))) await deleteRecordingAudio(id).catch(() => {});
            return { status: "cancelled" };
        }
        const retryable = err instanceof TranscribeError ? err.retryable : !(err instanceof SummaryError);
        // no row left: the person deleted it while the job ran
        if (!(await queryOne<any>(`SELECT id FROM meeting_recordings WHERE workspace_id = ? AND id = ?`, [ws, id]))) {
            await deleteRecordingAudio(id).catch(() => {});
            return { status: "cancelled" };
        }
        if (retryable && attempt.made < attempt.max) {
            await execute(`UPDATE meeting_recordings SET step = 'queued' WHERE workspace_id = ? AND id = ? AND state = 'processing'`, [ws, id]);
            throw err;
        }
        const code = err instanceof TranscribeError ? err.code : "processing_failed";
        const message = err instanceof TranscribeError ? err.message : "Processing failed";
        log?.warn?.({ recordingId: id, code }, "[meeting-notes] processing failed");
        await transcribeCredit?.refund("The recording was not written up");
        await markFailed(ws, id, code, message, now());
        return { status: "failed" };
    }
}

async function storeTranscript(ws: string, id: string, segments: TranscriptSegment[], meta: { provider: string | null; model: string; language: string | null; durationMs: number; hasChannels: boolean }) {
    await withTransaction(async (tx) => {
        const rows: any[] = await tx.query(`SELECT id FROM meeting_recordings WHERE workspace_id = ? AND id = ? AND state = 'processing' FOR UPDATE`, [ws, id]);
        if (rows.length === 0) throw new Stop();
        await tx.query(`DELETE FROM meeting_transcripts WHERE workspace_id = ? AND recording_id = ?`, [ws, id]);
        for (let i = 0; i < segments.length; i += 200) {
            const slice = segments.slice(i, i + 200);
            await tx.query(`INSERT INTO meeting_transcripts (workspace_id, recording_id, seq, start_ms, end_ms, channel, text) VALUES ${slice.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(",")}`, slice.flatMap((s, j) => [ws, id, i + j, s.start_ms, s.end_ms, s.channel, s.text]));
        }
        await tx.query(
            `UPDATE meeting_recordings SET state = 'ready', step = 'summarizing', summary_state = ?, provider = ?, model = ?, language = ?, duration_ms = ?, has_channels = ?, error_code = NULL, error_message = NULL WHERE workspace_id = ? AND id = ?`,
            [segments.length ? "pending" : "none", meta.provider, meta.model.slice(0, 64), meta.language, meta.durationMs, meta.hasChannels ? 1 : 0, ws, id],
        );
    });
}

/** Summary and brief for a stored transcript (also used by regenerate). Never throws: a failed summary leaves the transcript alone and says so. */
export async function runSummaryStep(ws: string, id: string, transcript: TranscriptSegment[], deps: Pick<PipelineDeps, "llm" | "retrieve">, log?: any): Promise<boolean> {
    let credit: Reservation | null = null;
    try {
        const ctx = await queryOne<any>(`SELECT r.started_at, r.created_by, r.lead_id, r.duration_ms, b.attendee_name FROM meeting_recordings r LEFT JOIN bookings b ON b.workspace_id = r.workspace_id AND b.id = r.booking_id WHERE r.workspace_id = ? AND r.id = ?`, [ws, id]);
        if (!ctx) return false;
        // AI credits (off unless switched on): the summary and next steps are one charge; a regenerate is charged again. With too few credits in enforce mode the
        // summary is marked failed with a clear reason and the transcript is left alone.
        const regen = await queryOne<any>(`SELECT regen_count FROM meeting_summaries WHERE workspace_id = ? AND recording_id = ?`, [ws, id]);
        credit = await reserveCredits({ workspaceId: ws, userId: ctx.created_by ?? null, action: "meetings.notes", idempotencyKey: `mn-notes:${id}:${regen ? Number(regen.regen_count ?? 0) + 1 : 0}`, entity: { type: "meeting", id } }, { log });
        if (credit.blocked) {
            await execute(`UPDATE meeting_recordings SET summary_state = 'failed', step = NULL, error_code = 'credits_exhausted', error_message = 'Not enough AI credits to write the summary. Add credits in Settings, then regenerate it.' WHERE workspace_id = ? AND id = ?`, [ws, id]);
            return false;
        }
        const { summary, model } = await withUsageScope(credit, { workspaceId: ws, action: "meetings.notes" }, () => summarizeTranscript(deps.llm, transcript, { attendee: ctx.attendee_name ?? null, startedAt: new Date(fromDb(ctx.started_at)).toISOString(), userId: ctx.created_by }));
        const durationMs = Math.max(Number(ctx.duration_ms ?? 0), transcript.length ? transcript[transcript.length - 1].end_ms : 0);
        let brief = toBrief(summary, durationMs);
        brief = await fillSuggestedAnswers(brief, { workspaceId: ws, campaignId: await campaignOfNote(ws, ctx.lead_id ?? null), retrieve: deps.retrieve, log });
        // the older columns stay filled, so every older reader (the agent tools, the legacy fields of the API) keeps working
        const legacy = {
            actions: brief.action_items.map((a) => ({ text: a.text, owner: a.owner, due_hint: a.due_hint })),
            objections: brief.objections.map((o) => ({ text: o.text, response: o.response })),
            questions: brief.questions.map((q) => q.text),
            next_steps: brief.next_steps.map((n) => n.text),
        };
        const res = await execute(
            `INSERT INTO meeting_summaries (workspace_id, recording_id, title, summary, action_items_json, objections_json, questions_json, next_steps_json, brief_json, suggested_outcome, outcome_reason, model, actions_state)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending' FROM meeting_recordings WHERE workspace_id = ? AND id = ?
             ON DUPLICATE KEY UPDATE title = VALUES(title), summary = VALUES(summary), action_items_json = VALUES(action_items_json), objections_json = VALUES(objections_json), questions_json = VALUES(questions_json),
               next_steps_json = VALUES(next_steps_json), brief_json = VALUES(brief_json), suggested_outcome = VALUES(suggested_outcome), outcome_reason = VALUES(outcome_reason), model = VALUES(model),
               regen_count = regen_count + 1, generated_at = NOW(3), actions_state = IF(actions_state = 'ready', 'ready', 'pending')`,
            [ws, id, summary.title ?? null, summary.summary, JSON.stringify(legacy.actions), JSON.stringify(legacy.objections), JSON.stringify(legacy.questions), JSON.stringify(legacy.next_steps), JSON.stringify(brief), summary.suggested_outcome, summary.outcome_reason ?? null, model.slice(0, 64), ws, id],
        );
        if (res.affectedRows === 0) return false;
        await execute(`UPDATE meeting_recordings SET summary_state = 'ready', step = NULL WHERE workspace_id = ? AND id = ?`, [ws, id]);
        // the proposals of the next actions are a separate step with its own model call
        await enqueueMeetingNotes(MEETING_NOTES_ACTIONS_JOB, { recording_id: id, workspace_id: ws }).catch(() => false);
        return true;
    } catch (err: any) {
        log?.warn?.({ recordingId: id, kind: err?.name }, "[meeting-notes] summary failed");
        await credit?.refund("The summary was not written");
        await execute(`UPDATE meeting_recordings SET summary_state = 'failed', step = NULL WHERE workspace_id = ? AND id = ?`, [ws, id]);
        return false;
    }
}

/** The queue job that summarizes (or re-summarizes) a stored transcript. */
export async function runSummarizeJob(data: MeetingNotesJobData, deps: Pick<PipelineDeps, "llm" | "retrieve">, log?: any) {
    const { workspace_id: ws, recording_id: id } = data;
    const rec = await queryOne<any>(`SELECT id FROM meeting_recordings WHERE workspace_id = ? AND id = ? AND state = 'ready'`, [ws, id]);
    if (!rec) return { status: "skipped" };
    const rows = await query<any>(`SELECT start_ms, end_ms, channel, text FROM meeting_transcripts WHERE workspace_id = ? AND recording_id = ? ORDER BY seq`, [ws, id]);
    const segments: TranscriptSegment[] = rows.map((r) => ({ start_ms: Number(r.start_ms), end_ms: Number(r.end_ms), channel: r.channel, text: r.text }));
    const ok = segments.length > 0 && (await runSummaryStep(ws, id, segments, deps, log));
    if (ok) await indexNote(ws, id);
    return { status: ok ? "ready" : "failed" };
}
