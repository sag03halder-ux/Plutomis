// Fakes for the recording engine and the API, shared by the tests.
export class FakeTrack {
  constructor() { this.listeners = {}; this.stopped = false; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  stop() { this.stopped = true; }
  end() { (this.listeners.ended ?? []).forEach((fn) => fn()); }
}
export class FakeStream {
  constructor() { this.track = new FakeTrack(); }
  getTracks() { return [this.track]; }
}

/** A recorder that "records" a numbered WebM blob each time it is stopped. */
export function recorderFactory(log) {
  let n = 0;
  return () => {
    const id = ++n;
    let running = false;
    return {
      id,
      start() { running = true; log.push(`start#${id}`); },
      async stop() { if (running) log.push(`stop#${id}`); running = false; return new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, id])], { type: "audio/webm" }); },
    };
  };
}

export class FakeClock {
  constructor(start = 1_700_000_000_000) { this.t = start; this.timers = []; }
  now = () => this.t;
  setTimer = (fn, ms) => { const timer = { fn, at: this.t + ms, id: this.timers.length + 1 }; this.timers.push(timer); return timer.id; };
  clearTimer = (id) => { this.timers = this.timers.filter((x) => x.id !== id); };
  sleep = async (ms) => { this.t += ms; };
  /** Moves time forward, firing due timers in order (and awaiting what they started). */
  async advance(ms) {
    const target = this.t + ms;
    for (;;) {
      const due = this.timers.filter((x) => x.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timers = this.timers.filter((x) => x !== due);
      this.t = due.at;
      due.fn();
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
    }
    this.t = target;
  }
}

/** An API double with the same surface as core/api.js: records every call, can be scripted to fail. */
export function fakeApi(over = {}) {
  const calls = [];
  const received = new Map();
  const api = {
    calls, received,
    script: {},
    async createSession(body) { calls.push(["createSession", body]); if (api.script.createSession) throw api.script.createSession; return { session: { session_id: "sess-1" } }; },
    async putChunk(id, c) {
      calls.push(["putChunk", c.channel, c.index]);
      const f = api.script.putChunk?.(c);
      if (f) throw f;
      received.set(`${c.channel}:${c.index}`, c.sha256);
      return { success: true };
    },
    async finalize(id, totals, endedAt) { calls.push(["finalize", totals, endedAt]); if (api.script.finalize) throw api.script.finalize; return { state: "processing" }; },
    async cancel(id) { calls.push(["cancel", id]); },
    ...over,
  };
  return api;
}
