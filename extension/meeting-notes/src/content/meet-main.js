// Runs INSIDE the Google Meet page (the page's own JavaScript world, at document start). It does exactly two things:
//   1. It watches which audio tracks the call uses: the remote audio that arrives on a peer connection ("them") and the microphone the page opens
//      ("you"). Collecting a track does nothing to it: no audio is read until the service worker decides to record.
//   2. Once told to record, it mixes the remote audio with Web Audio, records "them" and "you" with MediaRecorder here in the page (a stream cannot
//      leave the page) and hands every finished chunk to the bridge content script over a private MessageChannel.
// It does NOT read the page text, chat, captions, participant names or any element of the page. It talks to nobody except the bridge.
import { CallTracker } from "../core/call-tracker.js";

(() => {
  if (window.__gpMeetTapInstalled) return;
  Object.defineProperty(window, "__gpMeetTapInstalled", { value: true });

  const channel = new MessageChannel();
  const port = channel.port1;
  const send = (msg, transfer = []) => {
    try {
      port.postMessage(msg, transfer);
    } catch {
      /* the bridge is gone */
    }
  };

  const tracker = new CallTracker({ onChange: () => { syncGraph(); sendState(); } });

  // ---- tap the page's media (wrappers keep the page working exactly as before) ----
  try {
    const OrigPC = window.RTCPeerConnection;
    if (OrigPC) {
      const origAddTrack = OrigPC.prototype.addTrack;
      const origAddTransceiver = OrigPC.prototype.addTransceiver;
      const origClose = OrigPC.prototype.close;
      OrigPC.prototype.addTrack = function (track, ...rest) {
        try { if (track?.kind === "audio") tracker.senderTrack(track, true); } catch { /* never break the page */ }
        return origAddTrack.call(this, track, ...rest);
      };
      OrigPC.prototype.addTransceiver = function (trackOrKind, ...rest) {
        try { if (trackOrKind?.kind === "audio") tracker.senderTrack(trackOrKind, true); } catch { /* never break the page */ }
        return origAddTransceiver.call(this, trackOrKind, ...rest);
      };
      OrigPC.prototype.close = function (...a) {
        try { tracker.pcClosed(this); } catch { /* never break the page */ }
        return origClose.apply(this, a);
      };
      const Wrapped = class RTCPeerConnection extends OrigPC {
        constructor(...args) {
          super(...args);
          try {
            this.addEventListener("track", (ev) => ev.track?.kind === "audio" && tracker.addRemote(ev.track, this));
            this.addEventListener("connectionstatechange", () => (this.connectionState === "closed" || this.connectionState === "failed") && tracker.pcClosed(this));
          } catch { /* never break the page */ }
        }
      };
      window.RTCPeerConnection = Wrapped;
      if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = Wrapped;
    }
    const OrigSender = window.RTCRtpSender;
    if (OrigSender?.prototype.replaceTrack) {
      const origReplace = OrigSender.prototype.replaceTrack;
      OrigSender.prototype.replaceTrack = function (next) {
        try {
          if (this.track?.kind === "audio") tracker.senderTrack(this.track, false);
          if (next?.kind === "audio") tracker.senderTrack(next, true);
        } catch { /* never break the page */ }
        return origReplace.call(this, next);
      };
    }
    const md = navigator.mediaDevices;
    if (md?.getUserMedia) {
      const origGum = md.getUserMedia.bind(md);
      md.getUserMedia = async (constraints) => {
        const stream = await origGum(constraints);
        try { stream.getAudioTracks().forEach((t) => tracker.addMic(t)); } catch { /* never break the page */ }
        return stream;
      };
    }
  } catch {
    /* if the page's media cannot be tapped, nothing is recorded */
  }

  // ---- the audio graph, built only after the service worker asked to record ----
  let ctx = null;
  let themDest = null;
  let youDest = null;
  let wantYou = true;
  const sources = new Map(); // track -> { node, to }

  function buildGraph(withYou) {
    wantYou = withYou;
    if (ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    themDest = ctx.createMediaStreamDestination();
    youDest = ctx.createMediaStreamDestination();
    // a destination with nothing connected (a muted microphone, a quiet call) would give a recording with no audio frames at all; this keeps real,
    // silent frames flowing so every chunk is a complete file the server can read
    const silence = ctx.createConstantSource();
    silence.offset.setValueAtTime(0, 0);
    silence.connect(themDest);
    silence.connect(youDest);
    silence.start();
  }

  function connect(track, dest) {
    if (sources.has(track)) return;
    try {
      const node = ctx.createMediaStreamSource(new MediaStream([track]));
      node.connect(dest);
      sources.set(track, { node });
    } catch {
      /* a track that cannot be tapped is left out */
    }
  }

  function syncGraph() {
    if (!ctx) return;
    const want = new Set([...tracker.liveRemote(), ...(wantYou ? tracker.liveMics() : [])]);
    for (const [track, s] of sources) {
      if (!want.has(track)) {
        try { s.node.disconnect(); } catch { /* already gone */ }
        sources.delete(track);
      }
    }
    for (const t of tracker.liveRemote()) connect(t, themDest);
    if (wantYou) for (const t of tracker.liveMics()) connect(t, youDest);
  }

  function teardown() {
    for (const s of sources.values()) {
      try { s.node.disconnect(); } catch { /* already gone */ }
    }
    sources.clear();
    try { ctx?.close(); } catch { /* already closed */ }
    ctx = themDest = youDest = null;
  }

  // ---- recorders (one MediaRecorder per rid; the service worker rotates them) ----
  const recorders = new Map(); // rid -> { mr, parts, channel, delivered }

  function startRecorder(rid, ch) {
    const dest = ch === "you" ? youDest : themDest;
    if (!ctx || !dest) return send({ t: "rec-error", rid, message: "not prepared" });
    const mr = new MediaRecorder(dest.stream, { mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 32000 });
    const entry = { mr, parts: [], channel: ch, delivered: false };
    mr.ondataavailable = (e) => e.data?.size && entry.parts.push(e.data);
    recorders.set(rid, entry);
    mr.start();
  }

  async function deliver(rid, entry) {
    if (entry.delivered) return;
    entry.delivered = true;
    const buf = await new Blob(entry.parts, { type: "audio/webm" }).arrayBuffer();
    send({ t: "blob", rid, channel: entry.channel, buf }, [buf]);
  }

  function stopRecorder(rid) {
    const entry = recorders.get(rid);
    if (!entry) return send({ t: "blob", rid, channel: null, buf: new ArrayBuffer(0) });
    const { mr } = entry;
    mr.onstop = () => void deliver(rid, entry).then(() => recorders.delete(rid));
    if (mr.state !== "inactive") mr.stop();
    else void deliver(rid, entry).then(() => recorders.delete(rid));
  }

  function stopAll() {
    for (const rid of [...recorders.keys()]) stopRecorder(rid);
    // let the last chunks leave before the graph goes away
    setTimeout(teardown, 1500);
  }

  // ---- state for the service worker (counts only) ----
  function sendState() {
    send({ t: "state", snap: tracker.snapshot(), ctx: ctx ? ctx.state : "none", recording: recorders.size });
  }
  setInterval(() => { tracker.refresh(); sendState(); }, 3000);

  port.onmessage = async (ev) => {
    const m = ev.data;
    try {
      if (m.t === "prepare") {
        buildGraph(m.you !== false);
        if (ctx.state !== "running") await ctx.resume().catch(() => {});
        syncGraph();
        send({ t: "prepared", ok: ctx.state === "running", ctx: ctx.state });
      } else if (m.t === "rec-start") startRecorder(m.rid, m.channel);
      else if (m.t === "rec-stop") stopRecorder(m.rid);
      else if (m.t === "abort") stopAll();
      else if (m.t === "get-state") sendState();
    } catch (err) {
      send({ t: "rec-error", rid: m.rid ?? null, message: String(err?.message ?? err) });
    }
  };

  // hand the other end of the private channel to the bridge. The bridge listens first and keeps the event from the page's own scripts.
  window.postMessage({ __gp: "meet-tap-init" }, location.origin, [channel.port2]);
  sendState();
})();
