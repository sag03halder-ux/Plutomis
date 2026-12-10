/**
 * The browser side of live docs: a small Yjs provider for the api-server's WebSocket (wire format of y-websocket: message type
 * 0 = sync, 1 = awareness). Framework free, so it can be unit tested with a fake socket.
 *
 * Connection life cycle (the state machine behind the status chip):
 *
 *   connecting    first attempt, nothing synced yet
 *   live          connected and in sync, this person can edit
 *   readonly      connected and in sync, the server says this person can only read
 *   reconnecting  the socket dropped after a sync; retrying with backoff. Typing continues and stays in the local Y.Doc
 *   offline       the browser says it has no network; waits for it. Typing continues
 *   failed        stopped on purpose, see `failure` (access ended, session ended, doc too big, live mode unavailable ...)
 *
 * Nothing typed is ever dropped: every edit lives in the local Y.Doc, and every (re)connection starts with the sync handshake,
 * which sends everything the server lacks and receives everything this side lacks. Each connection asks for a fresh one-use
 * ticket first (`getTicket`).
 */
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import type * as Y from "yjs";

export type LiveStatus = "connecting" | "live" | "readonly" | "reconnecting" | "offline" | "failed";
export type LiveFailure =
  | "disabled"      // the server has live mode switched off
  | "unreachable"   // could not open a socket (for example a proxy that drops Upgrade) before ever syncing
  | "not_convertible"
  | "gone"          // doc deleted or hidden
  | "access"        // no longer allowed to open it
  | "session"       // signed out
  | "too_large"     // the doc or one change is over the size limit
  | "protocol";

export interface LiveTicket {
  enabled: boolean;
  ticket?: string;
  mode?: "edit" | "view";
  path?: string;
  user?: { id: string; name: string };
}

export interface LiveProviderOptions {
  docId: string;
  ydoc: Y.Doc;
  /** Asks the API for a one-use ticket. Throws an object with a numeric `status` for HTTP failures. */
  getTicket: () => Promise<LiveTicket>;
  /** Builds the WebSocket address from the ticket response. */
  buildUrl: (ticket: LiveTicket) => string;
  WebSocketImpl?: typeof WebSocket;
  /** timers, injectable for tests */
  setTimeoutImpl?: typeof setTimeout;
  clearTimeoutImpl?: typeof clearTimeout;
  /** fixed jitter for tests */
  random?: () => number;
}

export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;
export const MSG_IDENTITY = 2;

/** WebSocket close codes the server uses (see services/docs-live/room.ts). */
export const CLOSE = { tooBig: 1009, session: 4401, accessChanged: 4403, gone: 4404, notConvertible: 4500, docTooLarge: 4413, rateLimited: 4429, shuttingDown: 4503 } as const;

type Listener = () => void;

export class LiveProvider {
  readonly ydoc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  status: LiveStatus = "connecting";
  failure: LiveFailure | null = null;
  /** the server's reason for a 4500 refusal: not_convertible, doc_too_large_for_live, live_capacity, live_memory */
  failureDetail: string | null = null;
  mode: "edit" | "view" = "edit";
  /** true once the first sync with the server finished; stays true across reconnects */
  hasSynced = false;
  /** true while this side holds changes the server may not have (offline, reconnecting, handshake not finished) */
  hasUnsynced = false;
  user: { id: string; name: string } | null = null;
  /** bytes of document changes sent and received since this provider was made (not the first sync): the doc's growth, for the size shown */
  bytesSinceOpen = 0;
  /** who the server says this connection is (id, name, colour slot, edit or view); presence never echoes it back */
  identity: { id: string; name: string; colorIndex: number; mode: "edit" | "view" } | null = null;

  private opts: LiveProviderOptions;
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private attempt = 0;
  private failedBeforeSync = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private keepAlive: ReturnType<typeof setInterval> | null = null;
  private lastMessageAt = 0;
  private wanted = false;
  private connecting = false;
  private synced = false;
  private onlineHandler = () => { if (this.wanted && this.status === "offline") this.retryNow(); };
  private offlineHandler = () => { if (this.wanted && this.status !== "failed") this.setStatus("offline"); };

  constructor(opts: LiveProviderOptions) {
    this.opts = opts;
    this.ydoc = opts.ydoc;
    this.awareness = new awarenessProtocol.Awareness(opts.ydoc);
    this.ydoc.on("update", this.onLocalUpdate);
    this.awareness.on("update", this.onLocalAwareness);
  }

  // ----- subscription ----------------------------------------------------------------------------------------------

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    for (const l of [...this.listeners]) l();
  }
  private setStatus(next: LiveStatus) {
    if (this.status === next) return;
    this.status = next;
    this.emit();
  }

  /** The state of the connection as the UI shows it, derived in one place. */
  private refreshStatus() {
    if (this.status === "failed") return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return this.setStatus("offline");
    if (this.synced) return this.setStatus(this.mode === "view" ? "readonly" : "live");
    this.setStatus(this.hasSynced ? "reconnecting" : "connecting");
  }

  // ----- connect / disconnect --------------------------------------------------------------------------------------

  connect() {
    if (this.wanted) return;
    this.wanted = true;
    this.failure = null;
    if (this.status === "failed") this.status = "connecting";
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.onlineHandler);
      window.addEventListener("offline", this.offlineHandler);
    }
    void this.open();
  }

  /** Stops the connection. The Y.Doc keeps everything; connect() can be called again. */
  disconnect() {
    this.wanted = false;
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.onlineHandler);
      window.removeEventListener("offline", this.offlineHandler);
    }
    this.clearRetry();
    this.stopKeepAlive();
    const ws = this.ws;
    this.ws = null;
    this.synced = false;
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      try { ws.close(1000, "leaving"); } catch { /* already closed */ }
    }
    awarenessProtocol.removeAwarenessStates(this.awareness, [this.ydoc.clientID], "disconnect");
  }

  destroy() {
    this.disconnect();
    this.ydoc.off("update", this.onLocalUpdate);
    this.awareness.off("update", this.onLocalAwareness);
    this.awareness.destroy();
    this.listeners.clear();
  }

  private fail(failure: LiveFailure) {
    this.failure = failure;
    this.status = "failed";
    this.synced = false;
    this.dropRemotePresence();
    this.clearRetry();
    this.stopKeepAlive();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      try { ws.close(1000, "done"); } catch { /* gone */ }
    }
    this.emit();
  }

  private timeout(fn: () => void, ms: number) {
    return (this.opts.setTimeoutImpl ?? setTimeout)(fn, ms);
  }
  private clearRetry() {
    if (this.retryTimer) (this.opts.clearTimeoutImpl ?? clearTimeout)(this.retryTimer);
    this.retryTimer = null;
  }
  private retryNow() {
    this.clearRetry();
    void this.open();
  }
  private scheduleRetry(minMs = 0) {
    if (!this.wanted || this.status === "failed") return;
    this.clearRetry();
    const rnd = (this.opts.random ?? Math.random)();
    const backoff = Math.min(15_000, 1000 * 2 ** Math.min(this.attempt, 4));
    this.attempt++;
    this.retryTimer = this.timeout(() => void this.open(), Math.max(minMs, backoff * (0.7 + rnd * 0.6)));
  }

  private async open() {
    if (!this.wanted || this.connecting || this.status === "failed") return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return this.setStatus("offline");
    this.connecting = true;
    this.refreshStatus();
    let ticket: LiveTicket;
    try {
      ticket = await this.opts.getTicket();
    } catch (err: any) {
      this.connecting = false;
      const status = Number(err?.status);
      if (status === 404) return this.fail("gone");
      if (status === 401) return this.fail("session");
      if (status === 403) return this.fail("access");
      return this.noteFailedAttempt();
    }
    this.connecting = false;
    if (!this.wanted) return;
    if (!ticket.enabled || !ticket.ticket) return this.fail("disabled");
    this.mode = ticket.mode ?? "edit";
    this.user = ticket.user ?? null;
    const Impl = this.opts.WebSocketImpl ?? WebSocket;
    let ws: WebSocket;
    try {
      ws = new Impl(this.opts.buildUrl(ticket));
    } catch {
      return this.noteFailedAttempt();
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.lastMessageAt = Date.now();
      this.startKeepAlive();
      this.sendStep1();
      this.sendAwareness([this.ydoc.clientID]);
    };
    ws.onmessage = (ev) => this.onMessage(new Uint8Array(ev.data as ArrayBuffer));
    ws.onerror = () => { /* the close event that follows carries the outcome */ };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.synced = false;
      this.stopKeepAlive();
      this.onSocketClosed(ev.code, opened, typeof (ev as { reason?: unknown }).reason === "string" ? (ev as { reason: string }).reason : "");
    };
  }

  /** A connection attempt that never produced a synced socket. A proxy that drops Upgrade ends up here for good. */
  private noteFailedAttempt() {
    if (!this.hasSynced) {
      this.failedBeforeSync++;
      if (this.failedBeforeSync >= 2) return this.fail("unreachable");
    }
    this.refreshStatus();
    this.scheduleRetry();
  }

  /** Without a connection nobody else's presence can be trusted: their carets and avatars go until the next sync. */
  private dropRemotePresence() {
    const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.ydoc.clientID);
    if (others.length > 0) awarenessProtocol.removeAwarenessStates(this.awareness, others, "disconnect");
  }

  private onSocketClosed(code: number, opened: boolean, reason = "") {
    this.dropRemotePresence();
    this.hasUnsynced = this.hasUnsynced || this.localSince;
    switch (code) {
      case CLOSE.session: return this.fail("session");
      case CLOSE.gone: return this.fail("gone");
      case CLOSE.docTooLarge:
      case CLOSE.tooBig: return this.fail("too_large");
      case CLOSE.notConvertible: this.failureDetail = reason || null; return this.fail(this.hasSynced ? "protocol" : "not_convertible");
      case CLOSE.rateLimited: this.refreshStatus(); return this.scheduleRetry(10_000);
      case CLOSE.shuttingDown: this.refreshStatus(); return this.scheduleRetry(1500);
      case CLOSE.accessChanged: this.refreshStatus(); return this.scheduleRetry(300); // the next ticket says what is still allowed (a 404 ends it)
      case 1008: return this.fail("protocol");
    }
    if (!opened && !this.hasSynced) return this.noteFailedAttempt();
    this.refreshStatus();
    this.scheduleRetry();
  }

  // ----- keep alive ------------------------------------------------------------------------------------------------

  private startKeepAlive() {
    this.stopKeepAlive();
    this.keepAlive = setInterval(() => {
      const ws = this.ws;
      if (!ws) return;
      if (Date.now() - this.lastMessageAt > 55_000) {
        try { ws.close(4000, "stale"); } catch { /* gone */ }
        return;
      }
      this.sendStep1(); // cheap, and the answer proves the path is alive
    }, 20_000);
  }
  private stopKeepAlive() {
    if (this.keepAlive) clearInterval(this.keepAlive);
    this.keepAlive = null;
  }

  // ----- wire ------------------------------------------------------------------------------------------------------

  private send(data: Uint8Array) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(data);
  }
  private sendStep1() {
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, MSG_SYNC);
    syncProtocol.writeSyncStep1(e, this.ydoc);
    this.send(encoding.toUint8Array(e));
  }
  private sendAwareness(ids: number[]) {
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, MSG_AWARENESS);
    encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, ids));
    this.send(encoding.toUint8Array(e));
  }

  /** Set while edits were made that the server has not acknowledged by finishing a handshake. */
  private localSince = false;

  private onLocalUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this) return;
    if (this.mode === "view") return; // nothing a read-only person types leaves this browser
    if (this.hasSynced) this.bytesSinceOpen += update.byteLength;
    if (!this.synced || !this.ws || this.ws.readyState !== 1) {
      this.localSince = true;
      this.hasUnsynced = true;
      this.emit();
      return; // stays in the Y.Doc, the next handshake sends it
    }
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, MSG_SYNC);
    syncProtocol.writeUpdate(e, update);
    this.send(encoding.toUint8Array(e));
  };

  private onLocalAwareness = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin === this) return;
    const own = [...added, ...updated, ...removed].filter((id) => id === this.ydoc.clientID);
    if (own.length > 0) this.sendAwareness(own);
  };

  private onMessage(data: Uint8Array) {
    this.lastMessageAt = Date.now();
    let dec: decoding.Decoder;
    let type: number;
    try {
      dec = decoding.createDecoder(data);
      type = decoding.readVarUint(dec);
    } catch {
      return;
    }
    if (type === MSG_SYNC) {
      const reply = encoding.createEncoder();
      encoding.writeVarUint(reply, MSG_SYNC);
      let sub: number;
      try {
        sub = syncProtocol.readSyncMessage(dec, reply, this.ydoc, this);
      } catch {
        return; // a message that does not decode is ignored; the server is the one that polices input
      }
      if (encoding.length(reply) > 1) {
        this.send(encoding.toUint8Array(reply));
        // the reply to the server's step 1 carries everything this side has that the server lacks
        if (sub === syncProtocol.messageYjsSyncStep1) {
          this.localSince = false;
          this.hasUnsynced = false;
          this.emit();
        }
      }
      if (sub === syncProtocol.messageYjsUpdate) this.bytesSinceOpen += data.byteLength;
      if (sub === syncProtocol.messageYjsSyncStep2 && !this.synced) {
        this.synced = true;
        this.hasSynced = true;
        this.attempt = 0;
        this.failedBeforeSync = 0;
        this.refreshStatus();
        // presence: say who is here now that the socket is ready
        this.sendAwareness([this.ydoc.clientID]);
        this.emit();
      }
    } else if (type === MSG_IDENTITY) {
      try {
        const v = JSON.parse(decoding.readVarString(dec));
        if (typeof v?.id === "string") {
          this.identity = { id: v.id, name: String(v.name ?? ""), colorIndex: Number.isInteger(v.colorIndex) ? v.colorIndex : 0, mode: v.mode === "view" ? "view" : "edit" };
          this.mode = this.identity.mode;
          this.refreshStatus();
          this.emit();
        }
      } catch {
        /* ignore */
      }
    } else if (type === MSG_AWARENESS) {
      try {
        awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(dec), this);
      } catch {
        /* ignore */
      }
      this.emit();
    }
  }

  /** True when closing the page now could lose typing. */
  get unsavedWork(): boolean {
    return this.hasUnsynced || this.status === "reconnecting" || this.status === "offline";
  }
}
