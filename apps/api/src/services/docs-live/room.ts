/**
 * Live docs: one Room per open doc per process. A room is a relay and holds NO document: only its connections, the presence of the
 * people in it, the state vector of the stored document, a short ring of the latest updates, and the timers that keep the database
 * in step. The document exists only inside short jobs (see Room below).
 *
 *   relay     an update from a connection is checked against the state vector, handed to the other editors in the room and to the other
 *             processes (DocRelay), and buffered for the database
 *   persist   buffered updates are merged for a moment and appended to doc_yjs_updates (append only; MariaDB is the source of truth)
 *   derive    a few seconds after the last change the document is built from the stored updates, read as TipTap JSON, written through
 *             the docs service (content_json, markdown, versions, search, mentions, activity) and dropped
 *   compact   after many rows, or when quiet, snapshot + rows are folded into the snapshot (the engine builds the document and drops it)
 *   heartbeat while editors are connected, docs.live_active_until is kept in the future (REST saves are refused)
 *
 * Messages use the y-websocket wire format (message type 0 = sync, 1 = awareness) so any compatible client can talk to it.
 * Nothing from a connection is accepted before validateClientUpdate has checked it.
 */
import * as syncProtocol from "y-protocols/sync";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import { DocConversionError, docFromParts, readLiveDoc, replaceDocContent, stateVectorOfUpdate, updateEnds } from "../../lib/doc-yjs.js";
import { UpdateRejected, sanitizeAwareness, validateClientUpdate, type TokenBucket } from "../../lib/doc-yjs-security.js";
import { readDocForLive, saveLiveContent, snapshotLiveContent } from "../docs.service.js";
import { AwarenessMap, type AwarenessChange } from "./awareness-map.js";
import type { LiveConfig } from "./config.js";
import { jsEngine, type LiveEngine } from "./engine.js";
import { MemoryGuard } from "./memory-guard.js";
import * as store from "./persistence.js";
import { SnapshotCache } from "./snapshot-cache.js";
import type { DocRelay, RelayKind } from "./relay.js";

export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;
/** server to client only: who the server says this connection is, e.g. { id, name, colorIndex, mode } (awareness never echoes a client's own state back) */
export const MSG_IDENTITY = 2;

/** WebSocket close codes the server uses (4000 to 4999 are free for applications). */
export const CLOSE = {
    protocol: 1008,
    /** "try again later": a client that cannot keep up with the broadcasts */
    slowConsumer: 1013,
    /** the live session cannot be offered for this doc (not convertible, too big, server full); the page uses the autosave editor */
    notConvertible: 4500,
    tooBig: 1009,
    serverError: 1011,
    sessionEnded: 4401,
    accessChanged: 4403,
    gone: 4404,
    docTooLarge: 4413,
    rateLimited: 4429,
    shuttingDown: 4503,
} as const;

/** Thrown inside message handling to close the connection with a code. */
export class RoomClose extends Error {
    constructor(public code: number, public reason: string) {
        super(reason);
        this.name = "RoomClose";
    }
}

export interface LiveConn {
    id: string;
    userId: string;
    userName: string;
    workspaceId: string;
    mode: "edit" | "view";
    colorIndex: number;
    send(data: Uint8Array): void;
    close(code: number, reason: string): void;
    awarenessClientId: number | null;
    violations: number;
    lastResync: number;
    rate: { messages: TokenBucket; bytes: TokenBucket };
}

type Log = { warn?: (...a: any[]) => void; error?: (...a: any[]) => void; info?: (...a: any[]) => void };
/** Releases a slot when called. */
type Release = () => void;
/** At most `limit` holders at a time; the others wait in order. Bounds how much a burst of room loads allocates at once. */
export class Semaphore {
    private waiting: ((r: Release) => void)[] = [];
    private active = 0;
    /** how many holders there have been in all */
    acquired = 0;
    constructor(private limit: number) {}
    acquire(): Promise<Release> {
        const take = (): Release => {
            this.active++;
            this.acquired++;
            let done = false;
            return () => {
                if (done) return;
                done = true;
                this.active--;
                const next = this.waiting.shift();
                if (next) next(take());
            };
        };
        if (this.active < this.limit) return Promise.resolve(take());
        return new Promise((resolve) => this.waiting.push(resolve));
    }
}

/**
 * Keeps heavy synchronous work (building a document to derive content_json) from taking over the event loop, which also carries every
 * keystroke of every editor: jobs run one at a time, in order, and after a job that took t ms the next one waits
 * t * (1 - share) / share ms, so derives use at most `share` of the process (30 percent by default). With few rooms nothing waits
 * longer than the debounce; with many busy rooms content_json lags by seconds instead of every editor's latency spiking.
 */
export class Governor {
    private chain: Promise<unknown> = Promise.resolve();
    private nextAllowed = 0;
    ran = 0;
    delayedMs = 0;
    constructor(private share = 0.3, private now: () => number = () => performance.now()) {}
    run<T>(fn: () => T): Promise<T> {
        const result = this.chain.then(async () => {
            const wait = this.nextAllowed - this.now();
            if (wait > 1) {
                this.delayedMs += wait;
                await new Promise((r) => setTimeout(r, wait));
            }
            const t0 = this.now();
            try {
                return fn();
            } finally {
                const took = this.now() - t0;
                this.ran++;
                this.nextAllowed = this.now() + took * ((1 - this.share) / this.share);
            }
        });
        this.chain = result.catch(() => undefined);
        return result;
    }
}

type Deps = {
    relay: DocRelay;
    config: LiveConfig;
    log: Log;
    /** how many rooms this process has open (1 = nobody else); derives are spread out as it grows */
    roomCount?: () => number;
    loads?: Semaphore;
    /** the lane for background work (derive, compaction); interactive work (opening a room, answering a join, a restore) has its own, so a backlog of derives never delays a joining client */
    background?: Semaphore;
    guard?: MemoryGuard;
    engine?: LiveEngine;
    cache?: SnapshotCache;
    governor?: Governor;
};

/** colour slots: the client maps each to a design token (see sitev2 lib/docs/presence.ts) */
const COLORS = 6;
const encodeMsg = (type: number, write: (e: encoding.Encoder) => void) => {
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, type);
    write(e);
    return encoding.toUint8Array(e);
};
const syncMsg = (sub: number, payload: Uint8Array) => encodeMsg(MSG_SYNC, (e) => { encoding.writeVarUint(e, sub); encoding.writeVarUint8Array(e, payload); });

/** Where an accepted update came from: a connection of this process, the server itself (restore, rebuild), or another process. */
type Origin = LiveConn | "server" | "relay";

/**
 * A room is a relay, not a copy of the document. In steady state it holds only: the connections, the presence map (ephemeral),
 * the state vector of the document (a number per client that ever edited it, needed to check updates for gaps), a short ring of
 * the latest updates, and a few buffers waiting to be written. The document itself exists in memory only inside a job (a joining
 * client's diff, a derive of content_json, a compaction, a restore), is built from the stored updates, and is dropped when the job
 * ends. The encoded bytes (about 1x the document) may sit in the byte cache, never a Y.Doc.
 */
export class Room {
    readonly awareness = new AwarenessMap();
    readonly conns = new Set<LiveConn>();
    ready!: Promise<void>;
    closing = false;
    closed: Promise<void>;
    private resolveClosed!: () => void;

    private loaded = false;
    private relayBuffer: { kind: RelayKind; data: Uint8Array }[] = [];
    private unsubscribeRelay: (() => void) | null = null;
    approxBytes = 0;
    private version = 0;
    private fallbackActor = "";
    private lastEditor: string | null = null;
    /** how far each client's clock reaches in the stored document: updates are checked against it */
    private sv = new Map<number, number>();
    /** the latest updates (this process's and relayed ones), for a join that finds no cache entry and could miss a row not yet written */
    private ring: { at: number; update: Uint8Array }[] = [];
    private ringBytes = 0;
    private lastSweep = 0;

    private pending: Uint8Array[] = [];
    private persistTimer: ReturnType<typeof setTimeout> | null = null;
    private persistChain: Promise<void> = Promise.resolve();
    private rowsSinceCompact = 0;
    private bytesSinceCompact = 0;
    private compactTimer: ReturnType<typeof setTimeout> | null = null;

    private deriveTimer: ReturnType<typeof setTimeout> | null = null;
    private deriveFirstAt: number | null = null;
    private deriveChain: Promise<unknown> = Promise.resolve();
    private changeCounter = 0;
    /** changes since the last successful derive: a room nobody touched is released without reading or writing anything */
    private dirty = false;
    private lastInvalidLog = 0;

    private heartbeat: ReturnType<typeof setInterval> | null = null;
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    private colors = new Map<string, number>();

    constructor(readonly workspaceId: string, readonly docId: string, private deps: Deps) {
        this.closed = new Promise((r) => (this.resolveClosed = r));
        this.ready = this.load();
        this.ready.catch(() => {});
    }

    private get cfg() { return this.deps.config; }
    private get log() { return this.deps.log; }
    private get engine() { return this.deps.engine ?? jsEngine; }
    private get cache() { return this.deps.cache; }

    // ----- loading -------------------------------------------------------------------------------------------------

    /** Runs `fn` as a transient job: one of at most maxConcurrentLoads at a time, so the memory a job needs is bounded. */
    private async job<T>(fn: () => Promise<T> | T, background = false): Promise<T> {
        const release = await (background ? this.deps.background : this.deps.loads)?.acquire();
        try {
            return await fn();
        } finally {
            release?.();
        }
    }

    private async load() {
        // subscribe before reading the database: what another process publishes meanwhile is buffered and applied after
        this.unsubscribeRelay = await this.deps.relay.subscribe(this.docId, (kind, data) => this.onRelay(kind, data));
        await this.job(async () => {
            // Rooms opened in a burst are all created before the first of them has grown the heap, so the memory limit is checked
            // again here, when this room is about to take its turn.
            if (this.deps.guard?.refuseNewRoom(this.docId)) throw new RoomClose(CLOSE.notConvertible, "live_memory");
            const state = await store.loadState(this.workspaceId, this.docId, { maxBytes: this.cfg.maxDocBytes });
            if (!state) throw new RoomClose(CLOSE.gone, "gone");
            const merged = this.engine.merge(state.parts);
            state.parts.length = 0;
            this.sv = stateVectorOfUpdate(merged);
            this.approxBytes = state.bytes;
            this.rowsSinceCompact = state.updateRows;
            this.cache?.set(this.docId, merged); // the bytes may stay (up to the cache cap); no document does
        });
        const row = await readDocForLive(this.workspaceId, this.docId);
        if (!row) throw new RoomClose(CLOSE.gone, "gone");
        this.version = row.version;
        this.fallbackActor = row.created_by;
        // something outside the live editor changed the doc since the Y state was written: content_json wins
        if (row.live_hash !== row.content_hash) {
            let outside: unknown = null;
            try {
                outside = JSON.parse(row.content_json);
            } catch {
                /* keep what is stored */
            }
            if (outside && (await this.replaceWith(outside))) this.log.info?.({ doc: this.docId }, "[DOCS-LIVE] rebuilt from content_json");
            await store.markInSync(this.workspaceId, this.docId);
        }
        this.loaded = true;
        for (const m of this.relayBuffer.splice(0)) this.onRelay(m.kind, m.data);
        void this.deps.relay.publish(this.docId, "awareness-query", new Uint8Array());
        this.armIdle();
        if (this.rowsSinceCompact >= this.cfg.compactAfterRows) this.scheduleCompact(0);
    }

    /** The stored updates that make up the document now: the cache, else the database plus the ring. A caller must be inside job(). */
    private async currentParts(): Promise<Uint8Array[]> {
        const cached = this.cache?.get(this.docId);
        if (cached) return cached;
        const state = await store.loadState(this.workspaceId, this.docId);
        if (!state) throw new RoomClose(CLOSE.gone, "gone");
        // rows not yet written (this process's last 250 ms, or another process's) are in the ring
        const parts = [...state.parts, ...this.ring.map((r) => r.update)];
        const merged = this.engine.merge(parts);
        this.cache?.set(this.docId, merged);
        return [merged];
    }

    // ----- connections ---------------------------------------------------------------------------------------------

    /** A stable colour slot for a user while they are in the room; two people in one room never share one when avoidable. */
    colorFor(userId: string): number {
        const have = this.colors.get(userId);
        if (have !== undefined) return have;
        let h = 0;
        for (const ch of userId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        const taken = new Set(this.colors.values());
        let slot = h % COLORS;
        for (let i = 0; i < COLORS && taken.has(slot); i++) slot = (slot + 1) % COLORS;
        this.colors.set(userId, slot);
        return slot;
    }

    addConn(conn: LiveConn) {
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = null;
        this.conns.add(conn);
        if (conn.mode === "edit") this.startHeartbeat();
        conn.send(encodeMsg(MSG_IDENTITY, (e) => encoding.writeVarString(e, JSON.stringify({ id: conn.userId, name: conn.userName, colorIndex: conn.colorIndex, mode: conn.mode }))));
        // ask for what the client has, and tell it what we have; also the presence of everyone already here
        conn.send(syncMsg(syncProtocol.messageYjsSyncStep1, Y.encodeStateVector(this.sv)));
        const ids = this.awareness.ids();
        if (ids.length > 0) conn.send(encodeMsg(MSG_AWARENESS, (e) => encoding.writeVarUint8Array(e, this.awareness.encode(ids))));
    }

    removeConn(conn: LiveConn) {
        if (!this.conns.delete(conn)) return;
        if (conn.awarenessClientId !== null) this.afterAwareness({ added: [], updated: [], removed: this.awareness.remove([conn.awarenessClientId]) }, "leave");
        if (![...this.conns].some((c) => c.mode === "edit") && !this.closing) this.stopHeartbeat();
        if (![...this.conns].some((c) => c.userId === conn.userId)) this.colors.delete(conn.userId);
        if (this.conns.size === 0) {
            void this.settle();
            this.armIdle();
        }
    }

    private armIdle() {
        if (this.conns.size > 0 || this.closing) return;
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => this.onIdle?.(), this.cfg.roomIdleMs);
        this.idleTimer.unref?.();
    }
    /** set by the manager: called when the room has been empty for roomIdleMs */
    onIdle?: () => void;

    private startHeartbeat() {
        if (this.heartbeat) return;
        const beat = () => void store.markActive(this.workspaceId, this.docId, this.cfg.activeSeconds).catch((e) => this.log.warn?.({ err: e?.message }, "[DOCS-LIVE] heartbeat failed"));
        beat();
        this.heartbeat = setInterval(beat, this.cfg.heartbeatMs);
        this.heartbeat.unref?.();
    }
    private stopHeartbeat() {
        if (!this.heartbeat) return;
        clearInterval(this.heartbeat);
        this.heartbeat = null;
        void store.clearActive(this.workspaceId, this.docId).catch(() => {});
    }

    // ----- messages from a connection ------------------------------------------------------------------------------

    private violation(conn: LiveConn, why: string) {
        conn.violations++;
        this.log.warn?.({ doc: this.docId, conn: conn.id, why }, "[DOCS-LIVE] protocol violation");
        if (conn.violations > this.cfg.maxViolations) throw new RoomClose(CLOSE.protocol, "protocol_violation");
    }

    handleMessage(conn: LiveConn, data: Uint8Array) {
        if (!conn.rate.messages.take(1) || !conn.rate.bytes.take(data.byteLength)) throw new RoomClose(CLOSE.rateLimited, "rate_limited");
        let type: number;
        const dec = decoding.createDecoder(data);
        try {
            type = decoding.readVarUint(dec);
        } catch {
            return this.violation(conn, "empty message");
        }
        if (type === MSG_SYNC) return this.handleSync(conn, dec);
        if (type === MSG_AWARENESS) return this.handleAwareness(conn, dec);
        this.violation(conn, `unknown message type ${type}`);
    }

    private handleSync(conn: LiveConn, dec: decoding.Decoder) {
        let sub: number;
        let payload: Uint8Array;
        try {
            sub = decoding.readVarUint(dec);
            payload = decoding.readVarUint8Array(dec);
        } catch {
            return this.violation(conn, "bad sync message");
        }
        if (sub === syncProtocol.messageYjsSyncStep1) {
            try {
                Y.decodeStateVector(payload);
            } catch {
                return this.violation(conn, "bad state vector");
            }
            // the answer needs the document for a moment: built, diffed, dropped (or served from the byte cache)
            void this.answerStep1(conn, payload).catch((err) => this.log.warn?.({ doc: this.docId, err: err?.message }, "[DOCS-LIVE] join answer failed"));
            return;
        }
        if (sub !== syncProtocol.messageYjsSyncStep2 && sub !== syncProtocol.messageYjsUpdate) return this.violation(conn, `unknown sync type ${sub}`);
        if (conn.mode !== "edit") return; // a viewer's client may send an empty step 2; nothing from a viewer is ever applied
        this.applyClientUpdate(conn, payload);
    }

    private async answerStep1(conn: LiveConn, clientSv: Uint8Array) {
        const diff = await this.job(async () => this.engine.diff(await this.currentParts(), clientSv));
        conn.send(syncMsg(syncProtocol.messageYjsSyncStep2, diff));
    }

    private applyClientUpdate(conn: LiveConn, update: Uint8Array) {
        if (update.byteLength === 0) return;
        if (update.byteLength > this.cfg.maxUpdateBytes) throw new RoomClose(CLOSE.tooBig, "update_too_large");
        if (this.approxBytes + update.byteLength > this.cfg.maxDocBytes) throw new RoomClose(CLOSE.docTooLarge, "doc_too_large");
        let checked: { ends: Map<number, number>; empty: boolean };
        try {
            // structure, node and mark names, gaps and references are checked from the bytes and the state vector alone: no document
            checked = validateClientUpdate(update, this.sv, this.cfg.maxUpdateBytes);
        } catch (err) {
            if (!(err instanceof UpdateRejected)) throw err;
            if (err.code === "too_large") throw new RoomClose(CLOSE.tooBig, "update_too_large");
            if (err.code === "missing") {
                // the client is ahead of what we have (for instance after a restart): ask it for everything we lack
                const now = Date.now();
                if (now - conn.lastResync > 2000) {
                    conn.lastResync = now;
                    conn.send(syncMsg(syncProtocol.messageYjsSyncStep1, Y.encodeStateVector(this.sv)));
                    return;
                }
            }
            return this.violation(conn, err.message);
        }
        if (checked.empty) return;
        this.accept(update, conn, checked.ends);
    }

    private handleAwareness(conn: LiveConn, dec: decoding.Decoder) {
        let raw: Uint8Array;
        try {
            raw = decoding.readVarUint8Array(dec);
        } catch {
            return this.violation(conn, "bad awareness message");
        }
        let clean: ReturnType<typeof sanitizeAwareness>;
        try {
            clean = sanitizeAwareness(raw, { id: conn.userId, name: conn.userName, colorIndex: conn.colorIndex, mode: conn.mode }, conn.awarenessClientId);
        } catch (err) {
            if (err instanceof UpdateRejected) return this.violation(conn, err.message);
            throw err;
        }
        if (!clean) return;
        if (conn.awarenessClientId === null) {
            // a client id belongs to one connection
            for (const other of this.conns) {
                if (other === conn || other.awarenessClientId !== clean.clientId) continue;
                // the same person reconnecting while the server has not noticed the old socket is gone: the new one takes the id over
                if (other.userId !== conn.userId) return this.violation(conn, "client id in use");
                other.awarenessClientId = null;
            }
            conn.awarenessClientId = clean.clientId;
        }
        this.afterAwareness(this.awareness.apply(clean.out), conn);
        this.sweepAwareness();
    }

    // ----- accepted updates and presence ---------------------------------------------------------------------------

    private broadcast(msg: Uint8Array, except?: unknown) {
        for (const c of this.conns) {
            if (c === except) continue;
            try {
                c.send(msg);
            } catch (err: any) {
                this.log.warn?.({ err: err?.message }, "[DOCS-LIVE] send failed");
            }
        }
    }

    /** The bookkeeping every update gets, wherever it came from: state vector, ring, cache, size, and the other editors. */
    private note(update: Uint8Array, ends?: Map<number, number>) {
        for (const [client, clock] of ends ?? updateEnds(update)) if (clock > (this.sv.get(client) ?? 0)) this.sv.set(client, clock);
        this.ring.push({ at: Date.now(), update });
        this.ringBytes += update.byteLength;
        const cutoff = Date.now() - 10_000;
        while (this.ring.length > 1 && (this.ring[0]!.at < cutoff || this.ringBytes > 128 * 1024)) this.ringBytes -= this.ring.shift()!.update.byteLength;
        this.cache?.append(this.docId, update);
        this.approxBytes += update.byteLength;
    }

    /** An update from a connection of this process, or made by the server: written, relayed, shown to the others, derived later. */
    private accept(update: Uint8Array, origin: LiveConn | "server", ends?: Map<number, number>) {
        this.note(update, ends);
        this.broadcast(syncMsg(syncProtocol.messageYjsUpdate, update), origin);
        this.changeCounter++;
        this.dirty = true;
        if (typeof origin === "object") this.lastEditor = origin.userId;
        this.pending.push(update);
        this.schedulePersist();
        void this.deps.relay.publish(this.docId, "update", update);
        this.scheduleDerive();
    }

    private afterAwareness(change: AwarenessChange, origin: unknown) {
        const changed = [...change.added, ...change.updated, ...change.removed];
        if (changed.length === 0) return;
        const update = this.awareness.encode(changed);
        this.broadcast(encodeMsg(MSG_AWARENESS, (e) => encoding.writeVarUint8Array(e, update)), origin);
        if (origin !== "relay") void this.deps.relay.publish(this.docId, "awareness", update);
    }

    /** States nobody has renewed for 30 s go (a crashed process, a vanished tab); at most every 10 s. */
    private sweepAwareness() {
        const t = Date.now();
        if (t - this.lastSweep < 10_000) return;
        this.lastSweep = t;
        const dropped = this.awareness.sweep();
        if (dropped.length > 0) this.afterAwareness({ added: [], updated: [], removed: dropped }, "sweep");
    }

    private onRelay(kind: RelayKind, data: Uint8Array) {
        if (this.closing) return;
        if (!this.loaded) {
            if (this.relayBuffer.length < 500) this.relayBuffer.push({ kind, data });
            return;
        }
        try {
            if (kind === "update") {
                // another process wrote it to the database; here it only has to reach the people in this room
                this.note(data);
                this.broadcast(syncMsg(syncProtocol.messageYjsUpdate, data));
            } else if (kind === "awareness") {
                this.afterAwareness(this.awareness.apply(data), "relay");
                this.sweepAwareness();
            } else if (kind === "awareness-query") {
                const own = [...this.conns].map((c) => c.awarenessClientId).filter((x): x is number => x !== null && this.awareness.has(x));
                if (own.length > 0) void this.deps.relay.publish(this.docId, "awareness", this.awareness.encode(own));
            }
        } catch (err: any) {
            this.log.warn?.({ doc: this.docId, err: err?.message }, "[DOCS-LIVE] relay message ignored");
        }
    }

    // ----- persistence ---------------------------------------------------------------------------------------------

    private schedulePersist() {
        if (this.persistTimer) return;
        this.persistTimer = setTimeout(() => void this.flushPersist(), this.cfg.persistDebounceMs);
    }

    /** Appends everything buffered as one row. Resolves when it is stored (or has failed and been put back). */
    flushPersist(): Promise<void> {
        if (this.persistTimer) clearTimeout(this.persistTimer);
        this.persistTimer = null;
        this.persistChain = this.persistChain.then(async () => {
            if (this.pending.length === 0) return;
            const batch = this.pending.splice(0);
            const merged = batch.length === 1 ? batch[0]! : Y.mergeUpdates(batch);
            try {
                await store.appendUpdate(this.workspaceId, this.docId, merged, this.lastEditor);
                this.rowsSinceCompact++;
                this.bytesSinceCompact += merged.byteLength;
                // Rewriting the snapshot costs time in proportion to the document: do it when the rows are many AND hold a good share of
                // it (or are very many), and otherwise when typing stops.
                const many = this.rowsSinceCompact >= this.cfg.compactAfterRows;
                if (many && (this.bytesSinceCompact >= this.approxBytes * 0.25 || this.rowsSinceCompact >= this.cfg.compactAfterRows * 10)) this.scheduleCompact(0);
                else this.scheduleCompact(this.cfg.compactIdleMs);
            } catch (err: any) {
                this.pending.unshift(merged);
                this.log.error?.({ doc: this.docId, err: err?.message }, "[DOCS-LIVE] could not store an update");
                this.persistTimer = setTimeout(() => void this.flushPersist(), 2000);
            }
        });
        return this.persistChain;
    }

    private scheduleCompact(delay: number) {
        if (this.compactTimer) clearTimeout(this.compactTimer);
        this.compactTimer = setTimeout(() => void this.compactNow(), delay);
        this.compactTimer.unref?.();
    }

    async compactNow() {
        if (this.compactTimer) clearTimeout(this.compactTimer);
        this.compactTimer = null;
        await this.flushPersist();
        try {
            const res = await this.job(() => store.compact(this.workspaceId, this.docId, this.engine), true);
            if (res) {
                this.rowsSinceCompact = 0;
                this.bytesSinceCompact = 0;
                this.approxBytes = res.bytes;
                if (res.skipped > 0) this.log.warn?.({ doc: this.docId, skipped: res.skipped }, "[DOCS-LIVE] compaction skipped updates that could not be applied");
            }
        } catch (err: any) {
            this.log.warn?.({ doc: this.docId, err: err?.message }, "[DOCS-LIVE] compaction failed");
        }
    }

    // ----- derive: stored updates -> content_json --------------------------------------------------------------------

    private scheduleDerive() {
        const now = Date.now();
        this.deriveFirstAt ??= now;
        if (this.deriveTimer) clearTimeout(this.deriveTimer);
        // the more rooms are open, the less often each one is derived (each derive builds the document, writes it, indexes it)
        const factor = Math.min(4, 1 + Math.max(0, (this.deps.roomCount?.() ?? 1) - 1) / 250);
        // building a document costs about 0.3 ms per KB: a big doc is derived less often (500 KB: every 10 s, 1.9 MB: every 30 s)
        const bySize = Math.min(30_000, (this.approxBytes / 51_200) * 1000);
        const debounce = Math.max(this.cfg.deriveDebounceMs * factor, bySize);
        const wait = Math.min(debounce, Math.max(0, this.deriveFirstAt + Math.max(this.cfg.maxDeriveWaitMs, bySize * 1.5) - now));
        this.deriveTimer = setTimeout(() => void this.derive(), wait);
    }

    /** Writes the live document into the doc row now (serialised with other derives). */
    derive(o: { actorId?: string; via?: "live" | "restore" | "suggestion" } = {}): Promise<{ version: number; hash: string; changed: boolean } | null> {
        const run = this.deriveChain.then(() => this.doDerive(o, 0));
        this.deriveChain = run.catch(() => undefined);
        return run;
    }

    /** Builds the document from the stored updates, reads it as TipTap JSON, drops it. */
    private async readContent(): Promise<unknown> {
        return this.job(async () => {
            const parts = await this.currentParts();
            // the CPU part: governed, so that many busy rooms cannot starve the editors' own messages
            const read = () => {
                const { doc, skipped } = docFromParts(parts);
                try {
                    if (skipped > 0) this.log.warn?.({ doc: this.docId, skipped }, "[DOCS-LIVE] derive skipped updates that could not be applied");
                    return readLiveDoc(doc);
                } finally {
                    doc.destroy();
                }
            };
            return this.deps.governor ? this.deps.governor.run(read) : read();
        }, true);
    }

    private async doDerive(o: { actorId?: string; via?: "live" | "restore" | "suggestion" }, depth: number): Promise<{ version: number; hash: string; changed: boolean } | null> {
        if (this.deriveTimer) clearTimeout(this.deriveTimer);
        this.deriveTimer = null;
        this.deriveFirstAt = null;
        // never write a document that has not been loaded: nothing known about it would overwrite the real content
        if (!this.loaded) return null;
        await this.flushPersist();
        const counter = this.changeCounter;
        let json;
        try {
            json = await this.readContent();
        } catch (err: any) {
            this.log.error?.({ doc: this.docId, err: err?.message }, "[DOCS-LIVE] could not read the document");
            return null;
        }
        const res = await saveLiveContent(this.workspaceId, this.docId, json, {
            expectedVersion: this.version, actorId: o.actorId ?? this.lastEditor ?? this.fallbackActor, via: o.via, log: this.log,
        });
        switch (res.status) {
            case "saved":
            case "unchanged":
                this.version = res.version;
                if (counter === this.changeCounter) this.dirty = false;
                if (counter !== this.changeCounter) this.scheduleDerive();
                return { version: res.version, hash: res.hash, changed: res.status === "saved" };
            case "conflict": {
                if (depth >= 2) return null;
                const row = res.row;
                if (row.live_hash && row.live_hash === row.content_hash) {
                    // another process hosting this doc wrote it: take over its version and write ours on top if still different
                    this.version = row.version;
                    return this.doDerive(o, depth + 1);
                }
                // a write from outside the live editor landed while sessions were open: keep our text as a version, then show theirs
                await snapshotLiveContent(this.workspaceId, this.docId, json, "Live edits before an outside change", this.log);
                let outside: unknown = null;
                try {
                    outside = JSON.parse(row.content_json);
                } catch {
                    /* keep the live document */
                }
                this.version = row.version;
                if (outside) await this.replaceWith(outside);
                await store.markInSync(this.workspaceId, this.docId);
                return { version: row.version, hash: row.content_hash, changed: true };
            }
            case "gone":
                this.closeAll(CLOSE.gone, "gone");
                return null;
            case "archived":
                this.closeAll(CLOSE.accessChanged, "archived");
                return null;
            case "invalid": {
                const now = Date.now();
                if (now - this.lastInvalidLog > 60_000) {
                    this.lastInvalidLog = now;
                    this.log.warn?.({ doc: this.docId }, "[DOCS-LIVE] the live document is not valid content; not written to the doc row");
                }
                return null;
            }
        }
    }

    /**
     * Replaces everything in the document with `content` as ONE update: the document is built for the moment it takes, the
     * replacement is made, the update it produced is accepted like any other (written, relayed, shown to everyone) and the
     * document is dropped. Returns false when the content was already what is stored.
     */
    private async replaceWith(content: unknown, actor?: string): Promise<boolean> {
        await this.flushPersist();
        const update = await this.job(async () => {
            const parts = await this.currentParts();
            const { doc } = docFromParts(parts);
            const made: Uint8Array[] = [];
            doc.on("update", (u: Uint8Array) => made.push(u));
            try {
                return replaceDocContent(doc, content, "server") && made.length > 0 ? (made.length === 1 ? made[0]! : Y.mergeUpdates(made)) : null;
            } finally {
                doc.destroy();
            }
        });
        if (!update) return false;
        if (actor) this.lastEditor = actor;
        this.accept(update, "server");
        return true;
    }

    /**
     * A room with nobody in it can be older than the doc row (a REST save was accepted while it was empty). Before the next
     * person joins, take content_json when it is not what this room last wrote.
     */
    refreshIfOutside(): Promise<void> {
        const run = this.deriveChain.then(async () => {
            if (!this.loaded || this.closing || this.conns.size > 0) return;
            await this.flushPersist(); // the last leaver already wrote the room out (settle); this only waits for its tail
            const row = await readDocForLive(this.workspaceId, this.docId);
            if (!row) throw new RoomClose(CLOSE.gone, "gone");
            this.version = row.version;
            if (row.live_hash !== row.content_hash) {
                let outside: unknown = null;
                try {
                    outside = JSON.parse(row.content_json);
                } catch {
                    /* keep the room as it is */
                }
                if (outside) await this.replaceWith(outside);
                await this.flushPersist();
                await store.markInSync(this.workspaceId, this.docId);
            }
        });
        this.deriveChain = run.catch(() => undefined);
        return run;
    }

    /** Restore and accepted suggestions: replace the live content in one transaction and wait until the row has it. */
    async applyServerContent(doc: unknown, actorId: string, via: "restore" | "suggestion") {
        await this.ready;
        await this.derive();
        try {
            await this.replaceWith(doc, actorId);
        } catch (err) {
            if (err instanceof DocConversionError) throw err;
            throw err;
        }
        this.lastEditor = actorId;
        const out = await this.derive({ actorId, via });
        const row = await readDocForLive(this.workspaceId, this.docId);
        return { version: out?.version ?? row?.version ?? this.version, content_hash: out?.hash ?? row?.content_hash ?? "", changed: out?.changed ?? true };
    }

    // ----- shutdown ------------------------------------------------------------------------------------------------

    closeAll(code: number, reason: string) {
        for (const c of [...this.conns]) {
            try {
                c.close(code, reason);
            } catch {
                /* already closed */
            }
        }
    }

    /** Everything pending reaches the database. */
    async settle() {
        if (!this.loaded) return;
        try {
            await this.flushPersist();
            if (this.dirty) await this.derive();
            if (this.rowsSinceCompact > 0) await this.compactNow();
        } catch (err: any) {
            this.log.warn?.({ doc: this.docId, err: err?.message }, "[DOCS-LIVE] settle failed");
        }
    }

    async close(code: number = CLOSE.shuttingDown, reason = "shutting_down") {
        if (this.closing) return this.closed;
        this.closing = true;
        this.closeAll(code, reason);
        try {
            await this.ready.catch(() => {});
            await this.settle();
        } finally {
            if (this.idleTimer) clearTimeout(this.idleTimer);
            if (this.compactTimer) clearTimeout(this.compactTimer);
            if (this.deriveTimer) clearTimeout(this.deriveTimer);
            if (this.heartbeat) clearInterval(this.heartbeat);
            this.heartbeat = null;
            if (this.conns.size === 0) await store.clearActive(this.workspaceId, this.docId).catch(() => {});
            this.unsubscribeRelay?.();
            this.unsubscribeRelay = null;
            this.cache?.delete(this.docId); // an entry is only valid while this room hears the relay
            // nothing may keep the room's data reachable after it is released
            this.pending.length = 0;
            this.relayBuffer.length = 0;
            this.ring.length = 0;
            this.ringBytes = 0;
            this.sv = new Map();
            this.awareness.clear();
            this.colors.clear();
            this.conns.clear();
            this.onIdle = undefined;
            this.resolveClosed();
        }
    }
}

/** Why a new room was not opened (counted for the stats route). */
export type Refusal = "capacity" | "memory" | "too_large";

/** One Room per doc id in this process. */
export class RoomManager {
    private rooms = new Map<string, Room>();
    readonly guard: MemoryGuard;
    readonly refused: Record<Refusal, number> = { capacity: 0, memory: 0, too_large: 0 };
    private deps: Deps;
    readonly engine: LiveEngine;
    readonly cache: SnapshotCache;
    /** rooms are written out and released two at a time, so a mass departure does not become a mass allocation */
    private releases = new Semaphore(2);
    constructor(deps: Omit<Deps, "roomCount" | "loads" | "background" | "engine" | "cache" | "governor"> & { guard?: MemoryGuard }) {
        this.guard = deps.guard ?? new MemoryGuard({ softHeapMb: deps.config.memorySoftHeapMb, softRssMb: deps.config.memorySoftRssMb, log: deps.log });
        this.engine = jsEngine;
        this.cache = new SnapshotCache(deps.config.snapshotCacheBytes, this.engine.merge);
        this.deps = { ...deps, guard: this.guard, engine: this.engine, cache: this.cache, governor: new Governor(), roomCount: () => this.rooms.size, loads: new Semaphore(Math.max(1, deps.config.maxConcurrentLoads)), background: new Semaphore(Math.max(1, deps.config.maxConcurrentLoads)) };
    }

    peek(workspaceId: string, docId: string): Room | undefined {
        const r = this.rooms.get(docId);
        return r && r.workspaceId === workspaceId && !r.closing ? r : undefined;
    }

    async get(workspaceId: string, docId: string): Promise<Room> {
        for (;;) {
            let room = this.rooms.get(docId);
            if (room && room.workspaceId !== workspaceId) throw new RoomClose(CLOSE.gone, "gone"); // ids are unique; a mismatch means a foreign id
            if (room?.closing) {
                await room.closed;
                continue;
            }
            if (!room) {
                // Only NEW rooms are refused; a room that is already open keeps taking people and nobody is thrown out.
                const cap = this.deps.config.maxRooms;
                if (cap > 0 && this.rooms.size >= cap) {
                    this.refused.capacity++;
                    throw new RoomClose(CLOSE.notConvertible, "live_capacity");
                }
                if (this.guard.refuseNewRoom(docId)) {
                    this.refused.memory++;
                    throw new RoomClose(CLOSE.notConvertible, "live_memory");
                }
                room = new Room(workspaceId, docId, this.deps);
                const created = room;
                room.onIdle = () => {
                    if (created.conns.size === 0) void this.release(created);
                };
                this.rooms.set(docId, room);
                room.ready.catch((err) => {
                    if (err?.name === "DocTooLargeForLive") this.refused.too_large++;
                    if (err instanceof RoomClose && err.reason === "live_memory") this.refused.memory++;
                    if (this.rooms.get(docId) === created) this.rooms.delete(docId);
                    void created.close().catch(() => {});
                });
            }
            await room.ready;
            if (room.conns.size === 0) await room.refreshIfOutside();
            return room;
        }
    }

    private async release(room: Room) {
        const slot = await this.releases.acquire();
        try {
            // somebody may have come back while this waited its turn
            if (room.conns.size > 0 || room.closing) return;
            await room.close(CLOSE.shuttingDown, "idle");
            if (this.rooms.get(room.docId) === room) this.rooms.delete(room.docId);
        } finally {
            slot();
        }
    }

    count() { return this.rooms.size; }
    /** documents built for a moment since start (joins, derives, compactions, restores, opens) */
    transientLoads() { return (this.deps.loads?.acquired ?? 0) + (this.deps.background?.acquired ?? 0); }
    /** how long derives have been held back to protect the event loop, in total */
    deriveDelayedMs() { return Math.round(this.deps.governor?.delayedMs ?? 0); }
    all() { return [...this.rooms.values()]; }

    async closeAll(code?: number, reason?: string) {
        await Promise.all([...this.rooms.values()].map((r) => r.close(code, reason)));
        this.rooms.clear();
    }
}
