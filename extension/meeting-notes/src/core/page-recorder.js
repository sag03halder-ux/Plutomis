// The recording engine's recorder, for audio that is recorded INSIDE the Meet page. A MediaStream cannot cross from a page to the service worker,
// so the page records (MediaRecorder next to its own audio graph) and this proxy gives the engine the same { start(), stop() -> Promise<Blob> } it
// uses for an offscreen recorder. `send(msg)` posts to the page; `receive(msg)` is called with what the page sent back. No chrome.* here.
import { base64ToBytes } from "./base64.js";

export function createPageRecorderFactory({ send, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id), blobTimeoutMs = 20_000 }) {
  const pending = new Map(); // rid -> { resolve, timer }
  const early = new Map(); // rid -> Blob that arrived before stop() was called (the page flushed it itself, for example when the banner was removed)
  const known = new Set();
  let dead = false; // the page is gone: nothing will ever answer
  let n = 0;
  const empty = () => new Blob([], { type: "audio/webm" });

  function settle(rid, blob) {
    const p = pending.get(rid);
    if (!p) return;
    pending.delete(rid);
    clearTimer(p.timer);
    p.resolve(blob);
  }

  return {
    /** stream: { channel } */
    makeRecorder(stream) {
      const rid = `${stream.channel}-${++n}`;
      known.add(rid);
      let stopped = null;
      return {
        rid,
        start: () => send({ t: "rec-start", rid, channel: stream.channel }),
        stop: () => {
          stopped ??= new Promise((resolve) => {
            if (dead) return resolve(early.get(rid) ?? empty());
            if (early.has(rid)) {
              const blob = early.get(rid);
              early.delete(rid);
              return resolve(blob);
            }
            pending.set(rid, { resolve, timer: setTimer(() => settle(rid, empty()), blobTimeoutMs) });
            send({ t: "rec-stop", rid });
          });
          return stopped;
        },
      };
    },
    /** A message from the page. Returns true when it was a chunk. */
    receive(msg) {
      if (msg?.t !== "blob" || !known.has(msg.rid)) return false;
      const bytes = msg.b64 ? base64ToBytes(msg.b64) : new Uint8Array(0);
      const blob = new Blob([bytes], { type: "audio/webm" });
      if (pending.has(msg.rid)) settle(msg.rid, blob);
      else if (bytes.length > 0) early.set(msg.rid, blob);
      return true;
    },
    /** The page is gone (tab closed, navigated): whatever was waiting for audio gets nothing. */
    failAll() {
      dead = true;
      for (const rid of [...pending.keys()]) settle(rid, empty());
    },
    get waiting() {
      return pending.size;
    },
  };
}
