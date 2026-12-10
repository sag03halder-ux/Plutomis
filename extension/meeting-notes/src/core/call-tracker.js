// What the Meet page's media looks like, without touching the audio: which remote audio tracks exist and are live, which microphone tracks the
// page opened, and since when the call has had no live remote audio. The page script (content/meet-main.js) feeds it; nothing here reads
// sound, page text, chat, captions or names. Pure: tracks are anything with { readyState, enabled, id } and addEventListener, the clock is injected.

export class CallTracker {
  constructor({ now = () => Date.now(), onChange = () => {} } = {}) {
    this.now = now;
    this.onChange = onChange;
    this.remote = new Map(); // track -> { pc, gone }
    this.mics = new Map(); // track -> { detached }
    this.everRemote = false;
    this.endedSince = null;
  }

  /** A remote audio track arrived on a peer connection. */
  addRemote(track, pc = null) {
    if (!track || track.kind !== "audio" || this.remote.has(track)) return;
    this.remote.set(track, { pc, gone: false });
    this.everRemote = true;
    this.endedSince = null;
    track.addEventListener?.("ended", () => this.#changed());
    this.#changed();
  }

  /** The page closed a peer connection: its remote tracks are gone even if the browser does not mark them ended. */
  pcClosed(pc) {
    let any = false;
    for (const entry of this.remote.values()) if (entry.pc === pc && !entry.gone) ((entry.gone = true), (any = true));
    if (any) this.#changed();
  }

  /** The page opened a microphone (getUserMedia audio track). */
  addMic(track) {
    if (!track || track.kind !== "audio" || this.mics.has(track)) return;
    this.mics.set(track, { detached: false });
    track.addEventListener?.("ended", () => this.#changed());
    this.#changed();
  }

  /** The page started or stopped sending a track on a peer connection (addTrack, replaceTrack). A microphone it stopped sending is not recorded. */
  senderTrack(track, attached) {
    const m = this.mics.get(track);
    if (!m) return;
    m.detached = !attached;
    this.#changed();
  }

  liveRemote() {
    return [...this.remote.entries()].filter(([t, e]) => !e.gone && t.readyState === "live").map(([t]) => t);
  }

  /** Microphone tracks that are open, enabled and still being sent (or never seen leaving). */
  liveMics() {
    return [...this.mics.entries()].filter(([t, e]) => !e.detached && t.readyState === "live" && t.enabled !== false).map(([t]) => t);
  }

  /** Call from time to time as well: a track can end without an event. */
  refresh() {
    this.#changed(true);
  }

  snapshot() {
    const live = this.liveRemote().length;
    if (live > 0) this.endedSince = null;
    else if (this.everRemote && this.endedSince === null) this.endedSince = this.now();
    return { remote_live: live, remote_total: this.remote.size, mic_live: this.liveMics().length, ever_remote: this.everRemote, ended_since: this.endedSince, call_started: live > 0 };
  }

  #changed(quiet = false) {
    const before = this.lastKey;
    const s = this.snapshot();
    const key = `${s.remote_live}/${s.remote_total}/${s.mic_live}/${s.ended_since !== null}`;
    this.lastKey = key;
    if (!quiet || key !== before) this.onChange(s);
  }
}
