/**
 * Realtime signals (F6): "something changed, refetch". Never a payload that drives UI state.
 *
 *   publish(workspaceId, event)   writers call it AFTER their write committed; it never throws.
 *   subscribe(workspaceId, userId, send, close)   one SSE connection registers here (routes/realtime).
 *
 * Transport: Redis pub/sub on channel `rt:{workspace_id}`, so every API process fans the event out to its own
 * connections. There is ONE shared subscriber connection per process (a duplicate of the BullMQ/ioredis
 * connection, created lazily on the first subscription) however many browsers are connected.
 * Without Redis (tests, a dev box) publish() dispatches to this process directly.
 *
 * Filtering: an event may carry `audience` (user ids). The publisher computes it from what it knows (members of a
 * private channel or DM, the recipient of a notification); a connection whose user is not in it never sees the
 * event, and the audience list itself is never sent to the browser. No audience = everyone in the workspace.
 */

export type RealtimeEvent = {
    /** "message.created" | "message.updated" | "channel.changed" | "comment.changed" | "notification.created" | "task.changed" ... */
    type: string;
    /** user ids that may receive it; omit for the whole workspace */
    audience?: string[] | null;
    [key: string]: unknown;
};

type Redisish = {
    publish(channel: string, message: string): Promise<unknown>;
    duplicate(): any;
};

type Listener = { userId: string; send: (type: string, data: Record<string, unknown>) => void; close: () => void };

let logger: { warn?: (...a: any[]) => void; error?: (...a: any[]) => void } = {};

let publisher: Redisish | null = null;
let subscriber: any = null;
const listeners = new Map<string, Set<Listener>>(); // workspace_id -> connections
const subscribed = new Set<string>(); // redis channels this process listens to

/** Per user and workspace in this process; a runaway tab loop must not hold unlimited sockets. */
export const MAX_STREAMS_PER_USER = 6;

export const channelFor = (workspaceId: string) => `rt:${workspaceId}`;

/** Called once at boot with the shared ioredis connection. Safe to call again (tests). */
export function initRealtime(redis: Redisish | null, log?: typeof logger) {
    publisher = redis;
    logger = log ?? {};
    subscriber = null;
    subscribed.clear();
}

function ensureSubscriber() {
    if (subscriber || !publisher) return subscriber;
    try {
        subscriber = publisher.duplicate();
        subscriber.on?.("message", (channel: string, raw: string) => {
            if (!channel.startsWith("rt:")) return;
            try {
                const { event } = JSON.parse(raw);
                dispatchLocal(channel.slice(3), event);
            } catch (err: any) {
                logger.warn?.({ err: err?.message }, "[REALTIME] bad message ignored");
            }
        });
        subscriber.on?.("error", (err: any) => logger.warn?.({ err: err?.message }, "[REALTIME] subscriber error"));
        // after a reconnect ioredis resubscribes by itself
    } catch (err: any) {
        subscriber = null;
        logger.warn?.({ err: err?.message }, "[REALTIME] could not create subscriber");
    }
    return subscriber;
}

/** Deliver to this process's connections, honouring the audience. */
export function dispatchLocal(workspaceId: string, event: RealtimeEvent) {
    const set = listeners.get(workspaceId);
    if (!set || set.size === 0 || !event || typeof event.type !== "string") return;
    const { audience, type, ...data } = event;
    for (const l of [...set]) {
        if (Array.isArray(audience) && !audience.includes(l.userId)) continue;
        try {
            l.send(type, data);
        } catch (err: any) {
            logger.warn?.({ err: err?.message }, "[REALTIME] send failed");
        }
    }
}

/** Fire and forget. Returns whether the event was handed to the transport; never throws. */
export async function publish(workspaceId: string, event: RealtimeEvent): Promise<boolean> {
    try {
        if (!workspaceId || !event || typeof event.type !== "string" || !event.type) return false;
        if (!publisher) {
            dispatchLocal(workspaceId, event);
            return true;
        }
        await publisher.publish(channelFor(workspaceId), JSON.stringify({ event }));
        return true;
    } catch (err: any) {
        logger.warn?.({ err: err?.message, type: event?.type }, "[REALTIME] publish failed");
        return false;
    }
}

/** Register a connection. Returns the function that removes it. */
export function subscribe(workspaceId: string, userId: string, send: Listener["send"], close: Listener["close"] = () => {}): () => void {
    let set = listeners.get(workspaceId);
    if (!set) listeners.set(workspaceId, (set = new Set()));
    const mine = [...set].filter((l) => l.userId === userId);
    while (mine.length >= MAX_STREAMS_PER_USER) {
        const oldest = mine.shift()!;
        set.delete(oldest);
        try {
            oldest.close();
        } catch {
            /* already gone */
        }
    }
    const listener: Listener = { userId, send, close };
    set.add(listener);
    if (publisher) {
        const sub = ensureSubscriber();
        const channel = channelFor(workspaceId);
        if (sub && !subscribed.has(channel)) {
            subscribed.add(channel);
            Promise.resolve(sub.subscribe(channel)).catch((err: any) => {
                subscribed.delete(channel);
                logger.warn?.({ err: err?.message }, "[REALTIME] subscribe failed");
            });
        }
    }
    return () => {
        const current = listeners.get(workspaceId);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) {
            listeners.delete(workspaceId);
            const channel = channelFor(workspaceId);
            if (subscriber && subscribed.delete(channel)) {
                Promise.resolve(subscriber.unsubscribe(channel)).catch(() => {});
            }
        }
    };
}

/** Test helper and graceful shutdown. */
export async function closeRealtime() {
    for (const set of listeners.values()) for (const l of set) try { l.close(); } catch { /* ignore */ }
    listeners.clear();
    subscribed.clear();
    if (subscriber) {
        try { await subscriber.quit(); } catch { /* ignore */ }
    }
    subscriber = null;
}

export function connectionCount(workspaceId?: string): number {
    if (workspaceId) return listeners.get(workspaceId)?.size ?? 0;
    let n = 0;
    for (const s of listeners.values()) n += s.size;
    return n;
}
