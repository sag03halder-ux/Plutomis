// The offscreen document: the only place that touches audio. It turns the tab-capture stream id the popup obtained (after the person's click)
// into a MediaStream, optionally adds the microphone as a second channel ("you"), and hands both to the recording engine.
import { createApi } from "./core/api.js";
import { RecordingEngine } from "./core/engine.js";
// @test-only-start
import { ENV_NAME } from "./config.js";
// @test-only-end

let engine = null;

const sha256 = async (blob) => {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

function makeRecorder(stream) {
  const rec = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 32000 });
  const parts = [];
  rec.ondataavailable = (e) => e.data?.size && parts.push(e.data);
  let stopped = null;
  return {
    start: () => rec.start(), // no timeslice: one complete WebM file when it stops
    stop: () => {
      stopped ??= new Promise((resolve) => {
        rec.onstop = () => resolve(new Blob(parts, { type: "audio/webm" }));
        if (rec.state !== "inactive") rec.stop();
        else resolve(new Blob(parts, { type: "audio/webm" }));
      });
      return stopped;
    },
  };
}

function serialiseError(err) {
  return { code: err?.code ?? err?.name ?? "error", message: err?.message ?? String(err), status: err?.status ?? null, extra: err?.extra ?? null };
}

// @test-only-start
/** A real audio stream for the browser test (a two-tone signal through the real MediaRecorder), standing in for the tab capture. */
function toneStream() {
  const ctx = new AudioContext();
  const dest = ctx.createMediaStreamDestination();
  for (const f of [440, 660]) {
    const osc = ctx.createOscillator();
    osc.frequency.value = f;
    osc.connect(dest);
    osc.start();
  }
  return dest.stream;
}
// @test-only-end

async function start({ origin, token, bookingId, otherRecording, calendarEventRef, meetingUrl, streamId, withMic, chunkMs }) {
  if (engine && engine.state !== "idle" && engine.state !== "done" && engine.state !== "error") return { ok: false, error: { code: "busy", message: "A recording is already running." } };
  const api = createApi({ origin, getToken: async () => token });
  engine = new RecordingEngine({
    api,
    makeRecorder,
    sha256,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id),
    uuid: () => crypto.randomUUID(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    onStatus: (status) => chrome.runtime.sendMessage({ type: "status", status }).catch(() => {}),
  });
  const streams = {};
  let micWarning = null;
  try {
    let tab = null;
    // @prod-only-start
    tab = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } }, video: false });
    // @prod-only-end
    // @test-only-start
    if (ENV_NAME === "test" && streamId === "test-tone") tab = toneStream();
    // @test-only-end
    streams.them = tab;
    // @prod-only-start
    // capturing a tab mutes it for the person: play it back so they still hear the call
    const ctx = new AudioContext();
    ctx.createMediaStreamSource(tab).connect(ctx.destination);
    // @prod-only-end
    if (withMic) {
      try {
        streams.you = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      } catch {
        micWarning = "The microphone was not allowed, so only the other people on the call are recorded.";
      }
    }
    await engine.start({ bookingId, otherRecording, calendarEventRef, meetingUrl, streams, chunkMs: chunkMs || undefined });
    return { ok: true, micWarning };
  } catch (err) {
    for (const s of Object.values(streams)) s.getTracks().forEach((t) => t.stop());
    return { ok: false, error: serialiseError(err) };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== "offscreen") return;
  (async () => {
    if (msg.type === "start") return sendResponse(await start(msg));
    if (msg.type === "stop") return sendResponse({ ok: true, status: await engine?.stop("user") });
    if (msg.type === "cancel") {
      await engine?.cancel();
      return sendResponse({ ok: true });
    }
    sendResponse({ ok: false });
  })().catch((err) => sendResponse({ ok: false, error: serialiseError(err) }));
  return true;
});
