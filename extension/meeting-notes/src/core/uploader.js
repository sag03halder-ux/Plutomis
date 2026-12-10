// Uploads chunks while the recording goes on. Chunks wait in MEMORY only (nothing is written to disk) until the server confirmed them.
// A chunk is identified by (channel, index) and carries its SHA-256, so sending it again is always safe: the server answers
// "duplicate" for the same bytes. Retries back off; a fatal answer (revoked device, minutes cap, a recording the server closed) stops everything.

export const FATAL_CODES = new Set(["unauthorized", "minutes_cap_reached", "not_recording", "chunk_conflict", "recording_too_long", "recording_too_large", "not_found", "unsupported_audio", "chunk_too_large"]);

export class ChunkUploader {
  constructor({ api, sessionId, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onProgress = () => {}, maxPendingBytes = 150 * 1024 * 1024, giveUpAfterMs = 10 * 60 * 1000, now = () => Date.now(), maxBackoffMs = 30_000 }) {
    Object.assign(this, { api, sessionId, sleep, onProgress, maxPendingBytes, giveUpAfterMs, now, maxBackoffMs });
    this.queue = [];
    this.uploaded = new Map(); // `${channel}:${index}` -> bytes
    this.running = null;
    this.fatal = null;
    this.retrying = null;
    this.pendingBytes = 0;
  }

  get counts() {
    return { uploaded: this.uploaded.size, pending: this.queue.length, bytesUploaded: [...this.uploaded.values()].reduce((a, b) => a + b, 0), pendingBytes: this.pendingBytes, retrying: this.retrying };
  }

  /** Per channel: how many chunks have been handed over (the numbers finalize needs). */
  totals() {
    const out = {};
    for (const k of [...this.uploaded.keys(), ...this.queue.map((c) => `${c.channel}:${c.index}`)]) {
      const [channel, index] = k.split(":");
      out[channel] = Math.max(out[channel] ?? 0, Number(index) + 1);
    }
    return out;
  }

  /** Adds a chunk { channel, index, blob, sha256, startMs, durationMs }. Returns false when memory is full (the caller stops recording). */
  enqueue(chunk) {
    if (this.fatal) return false;
    if (this.pendingBytes + chunk.blob.size > this.maxPendingBytes) {
      this.fatal = { code: "memory_full", message: "Uploads are too far behind, so the recording was stopped. Check your connection." };
      return false;
    }
    this.queue.push({ ...chunk, firstTryAt: null });
    this.pendingBytes += chunk.blob.size;
    this.onProgress(this.counts);
    this.running ??= this.#run().finally(() => (this.running = null));
    return true;
  }

  async #run() {
    while (this.queue.length && !this.fatal) {
      const c = this.queue[0];
      c.firstTryAt ??= this.now();
      let attempt = 0;
      for (;;) {
        try {
          await this.api.putChunk(this.sessionId, c);
          break;
        } catch (err) {
          if (!err.retryable || FATAL_CODES.has(err.code)) {
            this.fatal = { code: err.code, message: err.message, status: err.status, extra: err.extra };
            this.onProgress(this.counts);
            return;
          }
          if (this.now() - c.firstTryAt > this.giveUpAfterMs) {
            this.fatal = { code: "upload_failed", message: "Could not upload for a long time. The recording was stopped." };
            this.onProgress(this.counts);
            return;
          }
          this.retrying = { attempt: ++attempt, code: err.code };
          this.onProgress(this.counts);
          await this.sleep(Math.min(this.maxBackoffMs, 1000 * 2 ** (attempt - 1)));
        }
      }
      this.retrying = null;
      this.queue.shift();
      this.pendingBytes -= c.blob.size;
      this.uploaded.set(`${c.channel}:${c.index}`, c.blob.size);
      this.onProgress(this.counts);
    }
  }

  /** Resolves when the queue is empty (or a fatal error stopped it). */
  async drain() {
    while (this.running) await this.running;
    return { ok: !this.fatal, fatal: this.fatal };
  }
}
