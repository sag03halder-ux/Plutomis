/**
 * Live docs configuration. Read from the environment once; tests pass their own object.
 *
 *   DOCS_LIVE_ENABLED         "false" or "0" turns live editing off (clients fall back to the autosave editor). Default on.
 *   DOCS_LIVE_TICKET_SECRET   key for connection tickets; defaults to BETTER_AUTH_SECRET (domain separated).
 *   DOCS_LIVE_MAX_*           connection caps (see below)
 *
 * Memory (a live doc is about 6.6 times its size in heap; this process also runs the API and the workers):
 *   DOCS_LIVE_IDLE_ROOM_SECONDS      an empty room is released this long after its last connection left (default 30)
 *   DOCS_LIVE_MAX_ROOMS              rooms open at the same time in this process (default 100); a new one is refused beyond it
 *   DOCS_LIVE_MAX_DOC_MB             a doc above this stays on the autosave editor (default 2)
 *   DOCS_LIVE_MEMORY_SOFT_MB         process heapUsed above this refuses NEW rooms (default 400); 0 switches the check off
 *   DOCS_LIVE_MEMORY_SOFT_RSS_MB     process RSS above this refuses NEW rooms (default 1000); 0 switches the check off
 *   DOCS_LIVE_MAX_CONCURRENT_LOADS   transient document loads at once: opens, derives, joins, compactions (default 2)
 *   DOCS_LIVE_SNAPSHOT_CACHE_MB      byte cache of encoded document states for joins (default 64; 0 = off)
 * Refusals close the socket with 4500 and a reason (live_capacity, live_memory, doc_too_large_for_live); the page then uses autosave.
 */
import { LIMITS } from "../../lib/doc-yjs-security.js";

export type LiveConfig = {
    enabled: boolean;
    ticketSecret: string;
    ticketTtlSeconds: number;
    maxUpdateBytes: number;
    maxDocBytes: number;
    /** a WebSocket frame can never be larger than this */
    maxMessageBytes: number;
    maxConnectionsPerUserPerDoc: number;
    maxConnectionsPerUser: number;
    maxConnectionsPerDoc: number;
    maxConnectionsTotal: number;
    /** messages: bucket size and refill per second; bytes likewise */
    rateMessages: { capacity: number; perSecond: number };
    rateBytes: { capacity: number; perSecond: number };
    /** access (role, visibility, session) is checked again this often for every open connection */
    recheckMs: number;
    /** derive content_json this long after the last change, at most maxDeriveWaitMs after the first */
    deriveDebounceMs: number;
    maxDeriveWaitMs: number;
    persistDebounceMs: number;
    /** compact after this many pending update rows, or this long after the last change */
    compactAfterRows: number;
    compactIdleMs: number;
    /** heartbeat of docs.live_active_until: written every heartbeatMs, valid for activeSeconds */
    heartbeatMs: number;
    activeSeconds: number;
    /** an empty room is kept this long before it is released */
    roomIdleMs: number;
    /** rooms open at once in this process; 0 = no cap */
    maxRooms: number;
    /** heap and RSS (MB) above which new rooms are refused; 0 = check off */
    memorySoftHeapMb: number;
    memorySoftRssMb: number;
    /** rooms loading from the database at once (bounds the transient memory of a burst of opens) */
    maxConcurrentLoads: number;
    /** byte cap of the encoded-state cache; 0 = off */
    snapshotCacheBytes: number;
    /** a socket that has this many bytes queued unsent is a slow consumer and is closed (1013) */
    maxBufferedBytes: number;
    /** protocol violations tolerated per connection */
    maxViolations: number;
};

const num = (key: string, fallback: number) => {
    const n = Number(process.env[key]);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};
/** like num, but 0 is allowed (it switches a check off) */
const num0 = (key: string, fallback: number) => {
    const raw = process.env[key];
    if (raw === undefined || raw.trim() === "") return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
};

export function liveConfigFromEnv(): LiveConfig {
    const flag = (process.env.DOCS_LIVE_ENABLED ?? "").trim().toLowerCase();
    return {
        enabled: !(flag === "false" || flag === "0" || flag === "off"),
        ticketSecret: process.env.DOCS_LIVE_TICKET_SECRET || process.env.BETTER_AUTH_SECRET || "",
        ticketTtlSeconds: 60,
        maxUpdateBytes: LIMITS.maxUpdateBytes,
        maxDocBytes: Math.round(num("DOCS_LIVE_MAX_DOC_MB", LIMITS.maxDocBytes / 1048576) * 1048576),
        maxMessageBytes: LIMITS.maxUpdateBytes + 1024,
        maxConnectionsPerUserPerDoc: num("DOCS_LIVE_MAX_PER_USER_PER_DOC", 5),
        maxConnectionsPerUser: num("DOCS_LIVE_MAX_PER_USER", 20),
        maxConnectionsPerDoc: num("DOCS_LIVE_MAX_PER_DOC", 50),
        maxConnectionsTotal: num("DOCS_LIVE_MAX_TOTAL", 3000),
        rateMessages: { capacity: 200, perSecond: 100 },
        rateBytes: { capacity: 2 * 1024 * 1024, perSecond: 1024 * 1024 },
        recheckMs: 15_000,
        deriveDebounceMs: 2_000,
        maxDeriveWaitMs: 10_000,
        persistDebounceMs: 250,
        compactAfterRows: 50,
        compactIdleMs: 10_000,
        heartbeatMs: 8_000,
        activeSeconds: 24,
        roomIdleMs: Math.round(num("DOCS_LIVE_IDLE_ROOM_SECONDS", 30) * 1000),
        maxRooms: num0("DOCS_LIVE_MAX_ROOMS", 1000),
        memorySoftHeapMb: num0("DOCS_LIVE_MEMORY_SOFT_MB", 400),
        memorySoftRssMb: num0("DOCS_LIVE_MEMORY_SOFT_RSS_MB", 1000),
        maxConcurrentLoads: num("DOCS_LIVE_MAX_CONCURRENT_LOADS", 2),
        maxBufferedBytes: 2 * 1024 * 1024,
        snapshotCacheBytes: Math.round(num0("DOCS_LIVE_SNAPSHOT_CACHE_MB", 64) * 1048576),
        maxViolations: 5,
    };
}
