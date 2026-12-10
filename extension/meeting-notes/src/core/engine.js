// The recording engine. It knows nothing about chrome.*: streams, recorders, the API, the clock and timers are injected, so the whole
// flow (session, rotating chunks per channel, upload, stop, finalize, errors) runs under node:test with fakes.
//
// Chunks: a MediaRecorder started without a timeslice yields ONE complete WebM file when it stops. Every `chunkMs` the engine starts a new
// recorder on the same stream and then stops the old one, so each chunk plays on its own and the server can transcribe chunks
// independently (a timeslice would give fragments that only the first one has a header).

import { ChunkUploader } from "./uploader.js";

export const CHUNK_MS = 5 * 60 * 1000;
export const MAX_RECORDING_MS = 4 * 60 * 60 * 1000;

export class RecordingEngine {
  /**
   * deps: { api, makeRecorder(stream) -> { start(), stop() -> Promise<Blob> }, sha256(blob) -> Promise<hex>, now(), setTimer(fn, ms) -> id, clearTimer(id),
   *         uuid(), sleep(ms), onStatus(status), onCaptureStopped?() }
   * `streams` are anything makeRecorder understands: a MediaStream from tab capture, or { channel } for a recorder that lives in the Meet page.
   * onCaptureStopped runs once every recorder has been stopped (Stop, error or halt): the page may then take its banner down.
   */
  constructor(deps) {
    this.d = deps;
    this.state = "idle"; // idle | starting | recording | finishing | done | error
    this.channels = new Map(); // channel -> { stream, recorder, index, startedAt }
    this.uploader = null;
    this.sessionId = null;
    this.error = null;
    this.timer = null;
    this.stopTimer = null;
  }

  status() {
    const c = this.uploader?.counts ?? { uploaded: 0, pending: 0, bytesUploaded: 0, pendingBytes: 0, retrying: null };
    return { state: this.state, mode: this.recordMode ?? "click", stopReason: this.stopReason ?? null, sessionId: this.sessionId, startedAt: this.startedAt ?? null, elapsedMs: this.startedAt ? (this.endedAt ?? this.d.now()) - this.startedAt : 0, uploaded: c.uploaded, pending: c.pending, bytesUploaded: c.bytesUploaded, retrying: c.retrying, error: this.error };
  }
  #emit() {
    this.d.onStatus?.(this.status());
  }

  /**
   * Starts: creates the session (the server checks booking, window, call and consent), then records every given stream.
   * streams: { them: MediaStream, you?: MediaStream }. Rejects with the API error when the server refuses.
   * calendarEventRef: a meeting on the person's Google Calendar (instead of a booking). recordMode: "click" (the person pressed Record) or "auto".
   */
  async start({ bookingId, otherRecording = false, calendarEventRef, recordMode = "click", meetingUrl, streams, chunkMs = CHUNK_MS }) {
    if (this.state !== "idle") throw new Error("already recording");
    this.state = "starting";
    this.#emit();
    this.chunkMs = chunkMs;
    this.recordMode = recordMode;
    const channels = Object.keys(streams);
    let created;
    try {
      created = await this.d.api.createSession({ client_session_id: this.d.uuid(), booking_id: bookingId || undefined, ...(calendarEventRef && !bookingId ? { calendar_event_ref: calendarEventRef } : {}), ...(recordMode === "auto" ? { record_mode: "auto" } : {}), ...(otherRecording && !bookingId && !calendarEventRef ? { other_recording: true } : {}), meeting_url: meetingUrl ?? undefined, channels, started_at: new Date(this.d.now()).toISOString() });
    } catch (err) {
      this.state = "idle";
      this.#emit();
      throw err;
    }
    this.sessionId = created.session.session_id;
    this.startedAt = this.d.now();
    this.uploader = new ChunkUploader({ api: this.d.api, sessionId: this.sessionId, sleep: this.d.sleep, now: this.d.now, onProgress: () => this.#progress() });
    for (const [channel, stream] of Object.entries(streams)) {
      const entry = { stream, recorder: this.d.makeRecorder(stream), index: 0, startedAt: this.d.now() };
      this.channels.set(channel, entry);
      entry.recorder.start();
      // when the tab (or the microphone) ends, the recording ends: closing the tab, leaving the call page or unplugging the mic
      for (const track of stream.getTracks?.() ?? []) track.addEventListener?.("ended", () => channel === "them" && this.state === "recording" && void this.stop("tab_closed"));
    }
    this.state = "recording";
    this.timer = this.d.setTimer(() => void this.#rotate(), this.chunkMs);
    this.stopTimer = this.d.setTimer(() => void this.stop("max_length"), MAX_RECORDING_MS);
    this.#emit();
    return { sessionId: this.sessionId };
  }

  #progress() {
    if (this.uploader?.fatal && this.state === "recording") void this.#fail(this.uploader.fatal);
    else this.#emit();
  }

  async #cut(entry, channel) {
    const stoppedAt = this.d.now();
    const blob = await entry.recorder.stop();
    const startMs = entry.startedAt - this.startedAt;
    const durationMs = Math.max(0, stoppedAt - entry.startedAt);
    if (blob && blob.size > 0) {
      const index = entry.index++;
      const ok = this.uploader.enqueue({ channel, index, blob, sha256: await this.d.sha256(blob), startMs, durationMs });
      if (!ok) await this.#fail(this.uploader.fatal);
    }
  }

  async #rotate() {
    if (this.state !== "recording") return;
    this.timer = this.d.setTimer(() => void this.#rotate(), this.chunkMs);
    for (const [channel, entry] of this.channels) {
      const old = entry.recorder;
      const next = this.d.makeRecorder(entry.stream);
      next.start(); // the new recorder is running before the old one stops: no gap in the audio
      const nextStartedAt = this.d.now();
      entry.recorder = old;
      await this.#cut(entry, channel);
      entry.recorder = next;
      entry.startedAt = nextStartedAt;
    }
  }

  async #fail(fatal) {
    if (this.state === "error") return;
    this.error = { code: fatal.code, message: fatal.message, extra: fatal.extra };
    this.#halt();
    this.state = "error";
    this.endedAt = this.d.now();
    // best effort: what was already uploaded still becomes a note, unless the server says the recording is closed or we are not allowed
    this.#emit();
  }

  #halt() {
    if (this.timer != null) this.d.clearTimer(this.timer);
    if (this.stopTimer != null) this.d.clearTimer(this.stopTimer);
    this.timer = this.stopTimer = null;
    for (const entry of this.channels.values()) {
      try {
        entry.recorder.stop().catch(() => {});
      } catch {
        /* already stopped */
      }
      for (const track of entry.stream.getTracks?.() ?? []) track.stop?.();
    }
    this.#captureStopped();
  }

  #captureStopped() {
    if (this.captureStopped) return;
    this.captureStopped = true;
    try {
      this.d.onCaptureStopped?.();
    } catch {
      /* the page may already be gone */
    }
  }

  /** Stops, uploads what is left and finalizes. `reason` is only for the status line. */
  async stop(reason = "user") {
    if (this.state !== "recording") return this.status();
    this.state = "finishing";
    this.stopReason = reason;
    if (this.timer != null) this.d.clearTimer(this.timer);
    if (this.stopTimer != null) this.d.clearTimer(this.stopTimer);
    this.endedAt = this.d.now();
    this.#emit();
    for (const [channel, entry] of this.channels) {
      await this.#cut(entry, channel);
      for (const track of entry.stream.getTracks?.() ?? []) track.stop?.();
    }
    this.#captureStopped();
    const drained = await this.uploader.drain();
    if (!drained.ok) {
      this.error = { code: drained.fatal.code, message: drained.fatal.message, extra: drained.fatal.extra };
      this.state = "error";
      this.#emit();
      return this.status();
    }
    const totals = this.uploader.totals();
    try {
      if (Object.values(totals).every((n) => n === 0) || Object.keys(totals).length === 0) {
        await this.d.api.cancel(this.sessionId).catch(() => {});
        this.state = "done";
        this.empty = true;
        this.#emit();
        return this.status();
      }
      await this.d.api.finalize(this.sessionId, totals, new Date(this.endedAt).toISOString());
      this.state = "done";
    } catch (err) {
      this.error = { code: err.code ?? "finalize_failed", message: err.message, extra: err.extra };
      this.state = "error";
    }
    this.#emit();
    return this.status();
  }

  /** Discards the recording: the server deletes what it has received. */
  async cancel() {
    if (this.state === "idle" || this.state === "done") return;
    this.#halt();
    this.state = "idle";
    if (this.sessionId) await this.d.api.cancel(this.sessionId).catch(() => {});
    this.#emit();
  }
}
