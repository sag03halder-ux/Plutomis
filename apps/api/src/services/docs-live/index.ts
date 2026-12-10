/**
 * Live docs (migration 63). Wiring: configuration, the ticket for the route, the bridge the docs service uses, and
 * attaching the WebSocket endpoint to the api-server's http server.
 */
import type { Server } from "node:http";
import { DocsError, setLiveBridge, userNames } from "../docs.service.js";
import { resolveLiveAccess } from "./access.js";
import { liveConfigFromEnv, type LiveConfig } from "./config.js";
import { MemoryRelay, RedisRelay, type DocRelay } from "./relay.js";
import { LIVE_PATH, attachLiveServer, type LiveServer, type LiveStats } from "./ws-server.js";
import { RoomClose } from "./room.js";
import { mintTicket } from "./ticket.js";

export { LIVE_PATH } from "./ws-server.js";
export { liveConfigFromEnv } from "./config.js";

let config: LiveConfig = liveConfigFromEnv();
let server: LiveServer | null = null;

export const liveConfig = () => config;
export const liveServer = () => server;

/** Numbers for the admin stats route; `{ enabled: false }` when live editing is not running in this process. */
export function liveStats(): LiveStats | { enabled: false } {
    return server ? server.stats() : { enabled: false };
}

export type LiveTicketResponse =
    | { enabled: false }
    | { enabled: true; ticket: string; expires_at: string; mode: "edit" | "view"; path: string; user: { id: string; name: string }; limits: { max_update_bytes: number; max_doc_bytes: number } };

/** `POST /docs/:id/live-ticket`: the same visibility and role rules as the other Docs routes (a missing or foreign doc is a 404). */
export async function issueLiveTicket(workspaceId: string, userId: string, sessionId: string | undefined, docId: string): Promise<LiveTicketResponse> {
    if (!config.enabled || !config.ticketSecret || !server) return { enabled: false };
    const access = await resolveLiveAccess(workspaceId, userId, docId);
    if (!access) throw new DocsError(404, "not_found", "Doc not found");
    const { ticket, expiresAt } = mintTicket(config.ticketSecret, { uid: userId, ws: workspaceId, doc: docId, sid: sessionId ?? "" }, config.ticketTtlSeconds);
    const name = (await userNames([userId]).catch(() => new Map<string, string>())).get(userId) ?? "You";
    return {
        enabled: true, ticket, expires_at: new Date(expiresAt).toISOString(), mode: access.mode, path: LIVE_PATH, user: { id: userId, name },
        limits: { max_update_bytes: config.maxUpdateBytes, max_doc_bytes: config.maxDocBytes },
    };
}

/** Starts live editing on a running http server. Safe to call once at boot; returns null when it is switched off. */
export function startDocsLive(opts: { httpServer: Server; redis?: any; log: any; config?: Partial<LiveConfig>; relay?: DocRelay }): LiveServer | null {
    config = { ...liveConfigFromEnv(), ...(opts.config ?? {}) };
    if (!config.enabled) {
        opts.log.info?.("[DOCS-LIVE] disabled (DOCS_LIVE_ENABLED=false)");
        return null;
    }
    if (!config.ticketSecret) {
        opts.log.warn?.("[DOCS-LIVE] no ticket secret configured; live editing stays off");
        return null;
    }
    const relay = opts.relay ?? (opts.redis ? new RedisRelay(opts.redis, opts.log) : new MemoryRelay());
    server = attachLiveServer({ httpServer: opts.httpServer, relay, config, log: opts.log, redis: opts.redis });
    setLiveBridge({
        enabled: true,
        flushDerive: async (ws, docId) => {
            await server?.manager.peek(ws, docId)?.derive();
        },
        applyContent: async (ws, docId, doc, actorId, via) => {
            let room;
            try {
                room = await server!.manager.get(ws, docId);
            } catch (err) {
                // the server is full or low on memory: the restore is not lost, it just cannot go through the live document right now
                if (err instanceof RoomClose) throw new DocsError(503, "live_busy", "Live editing is busy right now. Try again in a moment.");
                throw err;
            }
            return room.applyServerContent(doc, actorId, via);
        },
    });
    opts.log.info?.({ relay: opts.relay ? "custom" : opts.redis ? "redis" : "memory" }, "[DOCS-LIVE] enabled");
    return server;
}

export async function stopDocsLive() {
    setLiveBridge(null);
    const s = server;
    server = null;
    await s?.close();
}

