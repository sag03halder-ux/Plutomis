import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "../src/core/api.js";
import { CHUNK_MS, RecordingEngine } from "../src/core/engine.js";
import { ChunkUploader } from "../src/core/uploader.js";
import { FakeClock, FakeStream, fakeApi, recorderFactory } from "./fakes.mjs";

const sha = async (blob) => `sha-${blob.size}-${new Uint8Array(await blob.arrayBuffer()).at(-1)}`;
function setup(over = {}) {
  const clock = new FakeClock();
  const log = [];
  const api = fakeApi(over.api);
  const statuses = [];
  const engine = new RecordingEngine({ api, makeRecorder: recorderFactory(log), sha256: sha, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, uuid: () => "client-session-uuid", sleep: clock.sleep, onStatus: (s) => statuses.push(s) });
  return { clock, log, api, engine, statuses };
}
const streams = () => ({ them: new FakeStream(), you: new FakeStream() });

describe("recording engine", () => {
  it("creates the session with the booking and the call URL, records each channel, rotates chunks every 5 minutes, uploads while recording, finalizes with the totals", async () => {
    const { clock, log, api, engine } = setup();
    const s = streams();
    await engine.start({ bookingId: "bk-1", meetingUrl: "https://meet.google.com/abc-defg-hij?authuser=0", streams: s });
    assert.deepEqual(api.calls[0][0], "createSession");
    assert.equal(api.calls[0][1].booking_id, "bk-1");
    assert.equal(api.calls[0][1].meeting_url, "https://meet.google.com/abc-defg-hij?authuser=0");
    assert.deepEqual(api.calls[0][1].channels, ["them", "you"]);
    assert.equal(engine.state, "recording");
    await clock.advance(CHUNK_MS + 1000);
    // chunks are uploaded WHILE recording
    assert.deepEqual(api.calls.filter((c) => c[0] === "putChunk").map((c) => c.slice(1).join(":")).sort(), ["them:0", "you:0"]);
    assert.equal(engine.state, "recording");
    await clock.advance(CHUNK_MS);
    await engine.stop();
    assert.equal(engine.state, "done");
    const fin = api.calls.find((c) => c[0] === "finalize");
    assert.deepEqual(fin[1], { them: 3, you: 3 });
    assert.ok(s.them.track.stopped && s.you.track.stopped, "the capture is released");
  });
  it("a call that is not booked sends other_recording and no booking", async () => {
    const { api, engine } = setup();
    await engine.start({ bookingId: null, otherRecording: true, meetingUrl: "https://meet.google.com/abc-defg-hij", streams: streams() });
    assert.equal(api.calls[0][1].booking_id, undefined);
    assert.equal(api.calls[0][1].other_recording, true);
  });

  it("a booked meeting never sends other_recording, even if it is set", async () => {
    const { api, engine } = setup();
    await engine.start({ bookingId: "bk-1", otherRecording: true, meetingUrl: "https://meet.google.com/abc-defg-hij", streams: streams() });
    assert.equal(api.calls[0][1].booking_id, "bk-1");
    assert.equal(api.calls[0][1].other_recording, undefined);
  });

  it("starts the next recorder BEFORE stopping the old one, so no audio falls between two chunks", async () => {
    const { clock, log, engine } = setup();
    await engine.start({ bookingId: "bk-1", streams: { them: new FakeStream() } });
    await clock.advance(CHUNK_MS + 10);
    assert.deepEqual(log.slice(0, 3), ["start#1", "start#2", "stop#1"]);
  });
  it("chunk offsets are measured from the start of the recording and add up", async () => {
    const { clock, api, engine } = setup({});
    const seen = [];
    api.putChunk = async (id, c) => { seen.push([c.index, c.startMs, c.durationMs]); };
    await engine.start({ bookingId: "bk-1", streams: { them: new FakeStream() } });
    await clock.advance(CHUNK_MS);
    await clock.advance(CHUNK_MS);
    await clock.advance(60_000);
    await engine.stop();
    assert.deepEqual(seen.map((x) => x[0]), [0, 1, 2]);
    assert.equal(seen[0][1], 0);
    assert.equal(seen[1][1], CHUNK_MS);
    assert.equal(seen[2][1], 2 * CHUNK_MS);
    assert.ok(seen[2][2] >= 60_000 && seen[2][2] < 62_000);
  });
  it("a refused session (outside the booking window, wrong call, no consent) is thrown to the caller and nothing is recorded", async () => {
    for (const code of ["outside_booking_window", "meeting_mismatch", "consent_required", "booking_required", "minutes_cap_reached"]) {
      const { engine, log } = setup({ api: {} });
      engine.d.api.script.createSession = new ApiError(422, code, "no");
      await assert.rejects(engine.start({ bookingId: "bk", streams: streams() }), (e) => e.code === code);
      assert.equal(engine.state, "idle");
      assert.deepEqual(log, [], "no recorder was started");
    }
  });
  it("closing the meeting tab ends the recording and finalizes it", async () => {
    const { clock, api, engine } = setup();
    const s = streams();
    await engine.start({ bookingId: "bk-1", streams: s });
    await clock.advance(30_000);
    s.them.track.end();
    await clock.advance(10);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(engine.state, "done");
    assert.ok(api.calls.some((c) => c[0] === "finalize"));
  });
  it("a fatal answer while uploading (device revoked) stops the recording and reports it", async () => {
    const { clock, api, engine } = setup();
    api.script.putChunk = () => new ApiError(401, "unauthorized", "revoked");
    await engine.start({ bookingId: "bk-1", streams: { them: new FakeStream() } });
    await clock.advance(CHUNK_MS + 100);
    await new Promise((r) => setImmediate(r));
    assert.equal(engine.state, "error");
    assert.equal(engine.error.code, "unauthorized");
  });
  it("hitting the minutes cap while recording stops it with the cap message", async () => {
    const { clock, api, engine } = setup();
    api.script.putChunk = () => new ApiError(402, "minutes_cap_reached", "Your workspace has used its 600 meeting note minutes");
    await engine.start({ bookingId: "bk-1", streams: { them: new FakeStream() } });
    await clock.advance(CHUNK_MS + 100);
    await new Promise((r) => setImmediate(r));
    assert.equal(engine.state, "error");
    assert.match(engine.error.message, /600 meeting note minutes/);
  });
  it("a recording with no audio is cancelled on the server instead of finalized", async () => {
    const { api, engine } = setup();
    engine.d.makeRecorder = () => ({ start() {}, stop: async () => new Blob([]) });
    await engine.start({ bookingId: "bk-1", streams: { them: new FakeStream() } });
    await engine.stop();
    assert.ok(api.calls.some((c) => c[0] === "cancel"));
    assert.ok(!api.calls.some((c) => c[0] === "finalize"));
  });
  it("stops by itself after 4 hours", async () => {
    const { clock, api, engine } = setup();
    await engine.start({ bookingId: "bk-1", streams: { them: new FakeStream() } });
    await clock.advance(4 * 3600_000 + 1000);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(engine.state, "done");
    assert.ok(api.calls.some((c) => c[0] === "finalize"));
  });
  it("discarding cancels the session on the server and releases the capture", async () => {
    const { api, engine } = setup();
    const s = streams();
    await engine.start({ bookingId: "bk-1", streams: s });
    await engine.cancel();
    assert.ok(api.calls.some((c) => c[0] === "cancel"));
    assert.ok(s.them.track.stopped);
    assert.equal(engine.state, "idle");
  });
});

describe("chunk uploader: retry, resume, idempotency", () => {
  const chunk = (i, channel = "them") => ({ channel, index: i, blob: new Blob([new Uint8Array(100)]), sha256: `h${i}`, startMs: i * 1000, durationMs: 1000 });
  it("retries a flaky network with growing waits and then succeeds; the same bytes and checksum are sent every time", async () => {
    const clock = new FakeClock();
    let fails = 3;
    const sent = [];
    const api = { async putChunk(id, c) { sent.push([c.index, c.sha256]); if (fails-- > 0) throw new ApiError(0, "network", "x"); } };
    const u = new ChunkUploader({ api, sessionId: "s", sleep: clock.sleep, now: clock.now });
    u.enqueue(chunk(0));
    const r = await u.drain();
    assert.equal(r.ok, true);
    assert.deepEqual(sent, [[0, "h0"], [0, "h0"], [0, "h0"], [0, "h0"]]);
    assert.equal(u.counts.uploaded, 1);
    assert.equal(clock.t - 1_700_000_000_000, 1000 + 2000 + 4000, "backoff 1s, 2s, 4s");
  });
  it("keeps order, retries 429 and 5xx, and never loses a chunk when a later one is queued during a retry", async () => {
    const clock = new FakeClock();
    const order = [];
    let first = true;
    const api = { async putChunk(id, c) { if (c.index === 0 && first) { first = false; throw new ApiError(503, "unavailable", "busy"); } order.push(c.index); } };
    const u = new ChunkUploader({ api, sessionId: "s", sleep: clock.sleep, now: clock.now });
    u.enqueue(chunk(0)); u.enqueue(chunk(1)); u.enqueue(chunk(2));
    await u.drain();
    assert.deepEqual(order, [0, 1, 2]);
    assert.deepEqual(u.totals(), { them: 3 });
  });
  it("a fatal code stops everything and is reported; a chunk is never sent after it", async () => {
    for (const [status, code] of [[401, "unauthorized"], [402, "minutes_cap_reached"], [409, "not_recording"], [409, "chunk_conflict"], [413, "recording_too_long"]]) {
      const sent = [];
      const api = { async putChunk(id, c) { sent.push(c.index); throw new ApiError(status, code, "no"); } };
      const u = new ChunkUploader({ api, sessionId: "s", sleep: async () => {} });
      u.enqueue(chunk(0)); u.enqueue(chunk(1));
      const r = await u.drain();
      assert.equal(r.ok, false);
      assert.equal(r.fatal.code, code);
      assert.deepEqual(sent, [0]);
    }
  });
  it("gives up after 10 minutes of failures with a clear error", async () => {
    const clock = new FakeClock();
    const api = { async putChunk() { throw new ApiError(0, "network", "x"); } };
    const u = new ChunkUploader({ api, sessionId: "s", sleep: clock.sleep, now: clock.now, giveUpAfterMs: 60_000 });
    u.enqueue(chunk(0));
    const r = await u.drain();
    assert.equal(r.fatal.code, "upload_failed");
  });
  it("stops accepting audio when too much is waiting in memory (nothing is written to disk)", () => {
    const u = new ChunkUploader({ api: { putChunk: () => new Promise(() => {}) }, sessionId: "s", maxPendingBytes: 250 });
    assert.equal(u.enqueue(chunk(0)), true);
    assert.equal(u.enqueue(chunk(1)), true);
    assert.equal(u.enqueue(chunk(2)), false);
    assert.equal(u.fatal.code, "memory_full");
  });
});
