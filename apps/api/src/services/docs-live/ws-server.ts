/**
 * Live docs: the WebSocket endpoint  GET /api/v1/docs/live?ticket=...  (HTTP Upgrade on the api-server's own port).
 *
 * The ticket (see ticket.ts) is the credential. Before the upgrade completes the server checks, in this order and answering
 * the same way for every failure of a kind: the ticket (401), that it was not used before (401), the session (401), the
 * doc (404: missing, foreign, deleted and private-of-someone-else are the same), and the connection caps (429).
 * After that every connection is re-checked on a timer (role, doc visibility, session) and closed when access ended.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { TokenBucket } from "../../lib/doc-yjs-security.js";
import { userNames } from "../docs.service.js";
import { resolveLiveAccess, sessionStillValid } from "./access.js";
import type { LiveConfig } from "./config.js";
import type { DocRelay } from "./relay.js";
import { CLOSE, RoomClose, RoomManager, type LiveConn, type Room } from "./room.js";
import type { MemoryReading } from "./memory-guard.js";
import { TicketLedger, verifyTicket } from "./ticket.js";

export const LIVE_PATH = "/api/v1/docs/live";

type Log = { warn?: (...a: any[]) => void; error?: (...a: any[]) => void; info?: (...a: any[]) => void };

const STATUS_TEXT: Record<number, string> = { 400: "Bad Request", 401: "Unauthorized", 404: "Not Found", 429: "Too Many Requests", 500: "Internal Server Error", 503: "Service Unavailable" };

function reject(socket: Duplex, status: number) {
    try {
        socket.write(`HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? "Error"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    } catch {
        /* socket already gone */
    }
    socket.destroy();
}

type Tracked = { conn: LiveConn; ws: WebSocket; docId: string; sessionId: string; alive: boolean; room: Room | null };

export type LiveServer = {
    manager: RoomManager;
    wss: WebSocketServer;
    connectionCount(): number;
    /** numbers for the admin stats route: rooms, connections, process memory, the limits, refusals so far */
    stats(): LiveStats;
    /** Closes every connection of a user (optionally in one workspace); used when access is removed explicitly. */
    closeUserConnections(userId: string, reason?: string, workspaceId?: string): number;
    /** Runs the access re-check for every connection now (tests, and a hook for member removal). */
    recheckNow(): Promise<void>;
    close(): Promise<void>;
};

export type LiveStats = {
    enabled: true;
    rooms: number;
    max_rooms: number;
    connections: number;
    rss_mb: number;
    heap_mb: number;
    external_mb: number;
    soft_heap_mb: number;
    soft_rss_mb: number;
    /** true while new rooms are being refused for memory */
    over_memory_limit: boolean;
    max_doc_mb: number;
    refused: { capacity: number; memory: number; too_large: number };
    /** the encoded-state cache: a join served from it reads no database */
    cache: { entries: number; mb: number; max_mb: number; hits: number; misses: number; evictions: number };
    /** documents built for a moment (joins, derives, compactions, restores) since start; none is kept */
    transient_loads: number;
    /** total time derives were held back so the event loop stays free for the editors */
    derive_delayed_ms: number;
};

export function attachLiveServer(opts: { httpServer: Server; relay: DocRelay; config: LiveConfig; log: Log; redis?: any }): LiveServer {
    const { httpServer, relay, config: cfg, log } = opts;
    const manager = new RoomManager({ relay, config: cfg, log });
    const ledger = new TicketLedger(opts.redis ?? null);
    const wss = new WebSocketServer({ noServer: true, maxPayload: cfg.maxMessageBytes, perMessageDeflate: false });
    const tracked = new Set<Tracked>();
    const perUser = new Map<string, number>();
    const perUserDoc = new Map<string, number>();
    const perDoc = new Map<string, number>();
    const bump = (m: Map<string, number>, k: string, d: number) => {
        const n = (m.get(k) ?? 0) + d;
        if (n <= 0) m.delete(k);
        else m.set(k, n);
    };
    let reserved = 0; // upgrades in progress that already hold a slot
    const slots = (uid: string, ws: string, doc: string) => ({ u: `${ws}:${uid}`, ud: `${ws}:${uid}:${doc}`, d: `${ws}:${doc}` });
    const canTake = (uid: string, ws: string, doc: string) => {
        const k = slots(uid, ws, doc);
        return (
            tracked.size + reserved < cfg.maxConnectionsTotal &&
            (perUser.get(k.u) ?? 0) < cfg.maxConnectionsPerUser &&
            (perUserDoc.get(k.ud) ?? 0) < cfg.maxConnectionsPerUserPerDoc &&
            (perDoc.get(k.d) ?? 0) < cfg.maxConnectionsPerDoc
        );
    };
    const take = (uid: string, ws: string, doc: string, d: 1 | -1) => {
        const k = slots(uid, ws, doc);
        bump(perUser, k.u, d);
        bump(perUserDoc, k.ud, d);
        bump(perDoc, k.d, d);
    };

    async function onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
        socket.on("error", () => {});
        let released = false;
        let handled = false;
        let slot: { uid: string; ws: string; doc: string } | null = null;
        const release = () => {
            if (slot && !released) {
                released = true;
                reserved--;
                take(slot.uid, slot.ws, slot.doc, -1);
            }
        };
        try {
            if (!cfg.enabled || !cfg.ticketSecret) return reject(socket, 404);
            const url = new URL(req.url ?? "/", "http://localhost");
            if (url.pathname !== LIVE_PATH) return reject(socket, 404);
            const payload = verifyTicket(cfg.ticketSecret, url.searchParams.get("ticket"));
            if (!payload) return reject(socket, 401);
            if (!(await ledger.consume(payload.jti, payload.exp))) return reject(socket, 401);
            if (!(await sessionStillValid(payload.sid, payload.uid))) return reject(socket, 401);
            const access = await resolveLiveAccess(payload.ws, payload.uid, payload.doc);
            if (!access) return reject(socket, 404);
            if (!canTake(payload.uid, payload.ws, payload.doc)) return reject(socket, 429);
            slot = { uid: payload.uid, ws: payload.ws, doc: payload.doc };
            reserved++;
            take(slot.uid, slot.ws, slot.doc, 1);
            // a client that hangs up before the handshake finishes must not keep its slot
            socket.once("close", () => { if (!handled) release(); });
            const names = await userNames([payload.uid]).catch(() => new Map<string, string>());
            wss.handleUpgrade(req, socket as any, head, (ws) => {
                handled = true;
                reserved--; // from here on `tracked` carries it
                void onConnection(ws, payload, access, names.get(payload.uid) ?? "A teammate", () => take(slot!.uid, slot!.ws, slot!.doc, -1));
                released = true;
            });
        } catch (err: any) {
            release();
            log.error?.({ err: err?.message }, "[DOCS-LIVE] upgrade failed");
            reject(socket, 500);
        }
    }

    async function onConnection(ws: WebSocket, p: { uid: string; ws: string; doc: string; sid: string }, access: { mode: "edit" | "view" }, name: string, freeSlot: () => void) {
        ws.binaryType = "nodebuffer";
        let room: Room | null = null;
        const conn: LiveConn = {
            id: randomUUID(), userId: p.uid, userName: name, workspaceId: p.ws, mode: access.mode, colorIndex: 0,
            send: (data) => {
                if (ws.readyState !== ws.OPEN) return;
                // a client that cannot keep up would make the server queue every broadcast for it: cut it off instead
                if (ws.bufferedAmount > cfg.maxBufferedBytes) { ws.close(CLOSE.slowConsumer, "slow_consumer"); return; }
                ws.send(data, { binary: true });
            },
            close: (code, reason) => { try { ws.close(code, reason.slice(0, 100)); } catch { /* gone */ } },
            awarenessClientId: null, violations: 0, lastResync: 0,
            rate: { messages: new TokenBucket(cfg.rateMessages.capacity, cfg.rateMessages.perSecond), bytes: new TokenBucket(cfg.rateBytes.capacity, cfg.rateBytes.perSecond) },
        };
        const entry: Tracked = { conn, ws, docId: p.doc, sessionId: p.sid, alive: true, room: null };
        tracked.add(entry);
        let ready = false;
        const queue: Buffer[] = [];
        let queuedBytes = 0;
        let closed = false;
        const finish = () => {
            if (closed) return;
            closed = true;
            tracked.delete(entry);
            freeSlot();
            if (room) room.removeConn(conn);
        };
        const handle = (data: Buffer) => {
            try {
                room!.handleMessage(conn, data);
            } catch (err) {
                if (err instanceof RoomClose) return conn.close(err.code, err.reason);
                log.error?.({ err: (err as any)?.message }, "[DOCS-LIVE] message failed");
                conn.close(CLOSE.serverError, "server_error");
            }
        };
        ws.on("message", (data, isBinary) => {
            if (!isBinary) return conn.close(1003, "binary_only");
            const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer);
            if (!ready) {
                queuedBytes += buf.byteLength;
                if (queue.length >= 50 || queuedBytes > 1024 * 1024) return conn.close(CLOSE.protocol, "too_early");
                queue.push(buf);
                return;
            }
            handle(buf);
        });
        ws.on("pong", () => { entry.alive = true; });
        ws.on("error", (err) => log.warn?.({ err: err?.message }, "[DOCS-LIVE] socket error"));
        ws.on("close", finish);
        try {
            room = await manager.get(p.ws, p.doc);
            if (closed || ws.readyState !== ws.OPEN) return finish();
            entry.room = room;
            conn.colorIndex = room.colorFor(p.uid);
            room.addConn(conn);
            ready = true;
            for (const m of queue.splice(0)) handle(m);
        } catch (err: any) {
            const gone = err instanceof RoomClose ? err : null;
            if (!gone) log.error?.({ err: err?.message, code: err?.name }, "[DOCS-LIVE] could not open the doc");
            // 4500 tells the client to use the autosave editor: not convertible, too big for live, server full or low on memory
            const fallback = err?.name === "DocConversionError" ? "not_convertible" : err?.name === "DocTooLargeForLive" ? "doc_too_large_for_live" : null;
            conn.close(gone?.code ?? (fallback ? CLOSE.notConvertible : CLOSE.serverError), gone?.reason ?? fallback ?? "server_error");
            finish();
        }
    }

    // ----- keep alive and access re-check ----------------------------------------------------------------------------
    const pinger = setInterval(() => {
        for (const t of tracked) {
            if (!t.alive) { t.ws.terminate(); continue; }
            t.alive = false;
            try { t.ws.ping(); } catch { /* gone */ }
        }
    }, 25_000);
    pinger.unref?.();

    async function check(t: Tracked) {
        try {
            if (!(await sessionStillValid(t.sessionId, t.conn.userId))) return t.conn.close(CLOSE.sessionEnded, "session_ended");
            const access = await resolveLiveAccess(t.conn.workspaceId, t.conn.userId, t.docId);
            if (!access) return t.conn.close(CLOSE.accessChanged, "access_revoked");
            if (access.mode !== t.conn.mode) return t.conn.close(CLOSE.accessChanged, "permissions_changed");
        } catch (err: any) {
            log.warn?.({ err: err?.message }, "[DOCS-LIVE] access re-check failed"); // a database blip never throws people out
        }
    }
    async function recheckNow() {
        const list = [...tracked];
        for (let i = 0; i < list.length; i += 20) await Promise.all(list.slice(i, i + 20).map(check));
    }
    const rechecker = setInterval(() => void recheckNow(), cfg.recheckMs);
    rechecker.unref?.();

    httpServer.on("upgrade", (req, socket, head) => {
        const path = (req.url ?? "").split("?")[0];
        if (path !== LIVE_PATH) return; // not ours; other upgrade listeners (none today) may take it
        void onUpgrade(req, socket, head);
    });

    return {
        manager,
        wss,
        connectionCount: () => tracked.size,
        stats(): LiveStats {
            const r: MemoryReading = manager.guard.reading();
            const lim = manager.guard.limits();
            const round = (n: number) => Math.round(n * 10) / 10;
            return {
                enabled: true, rooms: manager.count(), max_rooms: cfg.maxRooms, connections: tracked.size,
                rss_mb: round(r.rssMb), heap_mb: round(r.heapMb), external_mb: round(r.externalMb),
                soft_heap_mb: lim.softHeapMb, soft_rss_mb: lim.softRssMb, over_memory_limit: manager.guard.exceeded() !== null,
                max_doc_mb: round(cfg.maxDocBytes / 1048576), refused: { ...manager.refused },
                cache: (() => { const c = manager.cache.stats(); return { entries: c.entries, mb: round(c.bytes / 1048576), max_mb: round(c.max_bytes / 1048576), hits: c.hits, misses: c.misses, evictions: c.evictions }; })(),
                transient_loads: manager.transientLoads(), derive_delayed_ms: manager.deriveDelayedMs(),
            };
        },
        closeUserConnections(userId, reason = "access_revoked", workspaceId) {
            let n = 0;
            for (const t of tracked) {
                if (t.conn.userId !== userId || (workspaceId && t.conn.workspaceId !== workspaceId)) continue;
                t.conn.close(CLOSE.accessChanged, reason);
                n++;
            }
            return n;
        },
        recheckNow,
        async close() {
            clearInterval(pinger);
            clearInterval(rechecker);
            for (const t of [...tracked]) t.conn.close(CLOSE.shuttingDown, "shutting_down");
            await manager.closeAll();
            wss.close();
        },
    };
}
