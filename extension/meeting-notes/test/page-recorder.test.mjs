import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bytesToBase64 } from "../src/core/base64.js";
import { createPageRecorderFactory } from "../src/core/page-recorder.js";
import { RecordingEngine } from "../src/core/engine.js";
import { FakeClock, fakeApi } from "./fakes.mjs";

const webm = (n) => bytesToBase64(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, n]));
const timers = () => {
  const list = [];
  return { setTimer: (fn, ms) => list.push({ fn, ms }) - 1, clearTimer: (i) => (list[i] = null), fire: () => list.forEach((t) => t?.fn()), list };
};

describe("the page recorder proxy", () => {
  it("start and stop become messages to the page and stop resolves with the chunk the page sends back", async () => {
    const sent = [];
    const f = createPageRecorderFactory({ send: (m) => sent.push(m) });
    const rec = f.makeRecorder({ channel: "them" });
    rec.start();
    assert.deepEqual(sent[0], { t: "rec-start", rid: rec.rid, channel: "them" });
    const stopped = rec.stop();
    assert.deepEqual(sent[1], { t: "rec-stop", rid: rec.rid });
    assert.equal(f.receive({ t: "blob", rid: rec.rid, b64: webm(7) }), true);
    const blob = await stopped;
    assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [0x1a, 0x45, 0xdf, 0xa3, 7]);
    assert.equal(f.waiting, 0);
  });
  it("every recorder has its own id, and stop twice sends one stop", async () => {
    const sent = [];
    const f = createPageRecorderFactory({ send: (m) => sent.push(m) });
    const a = f.makeRecorder({ channel: "them" });
    const b = f.makeRecorder({ channel: "you" });
    assert.notEqual(a.rid, b.rid);
    const p1 = a.stop();
    const p2 = a.stop();
    assert.equal(p1, p2);
    assert.equal(sent.filter((m) => m.t === "rec-stop").length, 1);
    f.failAll();
    await p1;
  });
  it("a chunk the page flushed on its own (the banner was removed) is kept for the stop that follows", async () => {
    const sent = [];
    const f = createPageRecorderFactory({ send: (m) => sent.push(m) });
    const rec = f.makeRecorder({ channel: "them" });
    rec.start();
    f.receive({ t: "blob", rid: rec.rid, b64: webm(9) });
    const blob = await rec.stop();
    assert.equal(blob.size, 5);
    assert.equal(sent.some((m) => m.t === "rec-stop"), false, "nothing left to ask the page for");
  });
  it("an empty answer, an unknown id and other messages are ignored or empty", async () => {
    const f = createPageRecorderFactory({ send: () => {} });
    assert.equal(f.receive({ t: "blob", rid: "nope", b64: webm(1) }), false);
    assert.equal(f.receive({ t: "state" }), false);
    const rec = f.makeRecorder({ channel: "you" });
    const p = rec.stop();
    f.receive({ t: "blob", rid: rec.rid, b64: "" });
    assert.equal((await p).size, 0);
  });
  it("the page vanishing gives every waiting stop an empty chunk instead of hanging", async () => {
    const f = createPageRecorderFactory({ send: () => {} });
    const ps = [f.makeRecorder({ channel: "them" }).stop(), f.makeRecorder({ channel: "you" }).stop()];
    assert.equal(f.waiting, 2);
    f.failAll();
    assert.deepEqual((await Promise.all(ps)).map((b) => b.size), [0, 0]);
  });
  it("after the page is gone a later stop resolves at once with an empty chunk (no 20 second wait while the tab is already closed)", async () => {
    const sent = [];
    const f = createPageRecorderFactory({ send: (m) => sent.push(m) });
    const rec = f.makeRecorder({ channel: "them" });
    f.failAll();
    assert.equal((await rec.stop()).size, 0);
    assert.equal(sent.some((m) => m.t === "rec-stop"), false);
    assert.equal(f.waiting, 0);
  });
  it("a page that never answers times out with an empty chunk", async () => {
    const t = timers();
    const f = createPageRecorderFactory({ send: () => {}, setTimer: t.setTimer, clearTimer: t.clearTimer, blobTimeoutMs: 20_000 });
    const p = f.makeRecorder({ channel: "them" }).stop();
    assert.equal(t.list[0].ms, 20_000);
    t.fire();
    assert.equal((await p).size, 0);
  });
});

describe("the engine with page recorders (automatic mode)", () => {
  function setup() {
    const clock = new FakeClock();
    const api = fakeApi();
    const sent = [];
    const factory = createPageRecorderFactory({ send: (m) => sent.push(m), setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    // the "page": answers each rec-stop with a numbered chunk
    const page = (m) => m.t === "rec-stop" && queueMicrotask(() => factory.receive({ t: "blob", rid: m.rid, b64: webm(sent.filter((x) => x.t === "rec-stop").length) }));
    const real = factory.makeRecorder;
    let captureStopped = 0;
    const engine = new RecordingEngine({
      api, makeRecorder: (s) => { const r = real(s); return { ...r, stop: () => { const p = r.stop(); page(sent.at(-1)); return p; } }; },
      sha256: async (b) => `sha-${b.size}`, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, uuid: () => "client-session-uuid", sleep: clock.sleep, onStatus: () => {}, onCaptureStopped: () => captureStopped++,
    });
    return { clock, api, sent, engine, captured: () => captureStopped };
  }
  const streams = () => ({ them: { channel: "them", getTracks: () => [] }, you: { channel: "you", getTracks: () => [] } });

  it("creates the session with the calendar event and mode auto, rotates the chunks, uploads in order and finalizes on stop", async () => {
    const { clock, api, sent, engine, captured } = setup();
    await engine.start({ calendarEventRef: "evt1", recordMode: "auto", meetingUrl: "https://meet.google.com/abc-defg-hij", streams: streams(), chunkMs: 60_000 });
    assert.deepEqual(api.calls[0][1].calendar_event_ref, "evt1");
    assert.equal(api.calls[0][1].record_mode, "auto");
    assert.equal(api.calls[0][1].booking_id, undefined);
    assert.equal(api.calls[0][1].other_recording, undefined);
    assert.deepEqual(sent.filter((m) => m.t === "rec-start").map((m) => m.channel), ["them", "you"]);
    await clock.advance(61_000);
    await clock.advance(61_000);
    await engine.stop("user");
    assert.equal(engine.state, "done");
    assert.equal(engine.status().stopReason, "user");
    assert.equal(engine.status().mode, "auto");
    const uploads = api.calls.filter((c) => c[0] === "putChunk").map((c) => `${c[1]}${c[2]}`);
    assert.deepEqual([...new Set(uploads)].sort(), ["them0", "them1", "them2", "you0", "you1", "you2"]);
    assert.deepEqual(api.calls.find((c) => c[0] === "finalize")[1], { them: 3, you: 3 });
    assert.equal(captured(), 1, "the page is told once that capture stopped (the banner can go)");
  });
  it("a booking in auto mode sends the booking and the mode", async () => {
    const { api, engine } = setup();
    await engine.start({ bookingId: "bk-1", recordMode: "auto", meetingUrl: "https://meet.google.com/abc-defg-hij", streams: streams() });
    assert.equal(api.calls[0][1].booking_id, "bk-1");
    assert.equal(api.calls[0][1].record_mode, "auto");
    assert.equal(api.calls[0][1].calendar_event_ref, undefined);
  });
  it("a click recording sends no mode at all (the server's default)", async () => {
    const { api, engine } = setup();
    await engine.start({ bookingId: "bk-1", meetingUrl: "https://meet.google.com/abc-defg-hij", streams: streams() });
    assert.equal(api.calls[0][1].record_mode, undefined);
    assert.equal(engine.status().mode, "click");
  });
  it("when the server refuses, nothing records and the page is never told to start", async () => {
    const { sent, engine, api } = setup();
    api.script.createSession = Object.assign(new Error("off"), { code: "auto_record_off", status: 422 });
    await assert.rejects(engine.start({ calendarEventRef: "evt1", recordMode: "auto", streams: streams() }), { code: "auto_record_off" });
    assert.equal(sent.length, 0);
    assert.equal(engine.state, "idle");
  });
  it("a refused chunk (minutes cap) halts the recorders and tells the page to take the banner down", async () => {
    const { clock, api, engine, captured } = setup();
    api.script.putChunk = () => Object.assign(new Error("cap"), { code: "minutes_cap_reached", status: 402, retryable: false });
    await engine.start({ calendarEventRef: "evt1", recordMode: "auto", streams: streams(), chunkMs: 60_000 });
    await clock.advance(61_000);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(engine.state, "error");
    assert.equal(engine.error.code, "minutes_cap_reached");
    assert.equal(captured(), 1);
  });
});
