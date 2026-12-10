/**
 * Live docs: how several api-server processes keep their copies of one doc in step.
 *
 * Every process that has a doc open holds a full replica (a Y.Doc). Yjs updates and awareness updates are commutative and
 * idempotent, so the relay only has to deliver every message to every OTHER process at least once, in any order:
 *
 *   publish(docId, kind, data)  hand a message to the other processes (never delivered back to the sender)
 *   subscribe(docId, handler)   receive them; returns the function that stops it. Reference counted per doc by the caller.
 *
 * Two implementations behind one interface: MemoryRelay (one process, and tests that simulate several processes by sharing one
 * object between servers) and RedisRelay (pub/sub; channel `docs:y:{docId}`; binary frames).
 * Persistence never goes through the relay: whoever applied an update from a client writes it to doc_yjs_updates itself.
 */
import { randomUUID } from "node:crypto";

export type RelayKind = "update" | "awareness" | "awareness-query";

export interface DocRelay {
    /** this process's id; a process ignores frames carrying its own id */
    readonly instanceId: string;
    publish(docId: string, kind: RelayKind, data: Uint8Array): Promise<void>;
    subscribe(docId: string, handler: (kind: RelayKind, data: Uint8Array) => void): Promise<() => void>;
    close(): Promise<void>;
}

const KINDS: RelayKind[] = ["update", "awareness", "awareness-query"];

/** The frame that goes over the wire: [kind:1][idLength:1][instanceId][payload]. */
export function encodeFrame(instanceId: string, kind: RelayKind, data: Uint8Array): Buffer {
    const id = Buffer.from(instanceId, "utf8");
    return Buffer.concat([Buffer.from([KINDS.indexOf(kind), id.length]), id, Buffer.from(data)]);
}

export function decodeFrame(frame: Uint8Array): { instanceId: string; kind: RelayKind; data: Uint8Array } | null {
    if (frame.length < 2) return null;
    const kind = KINDS[frame[0]!];
    const idLen = frame[1]!;
    if (!kind || frame.length < 2 + idLen) return null;
    return { kind, instanceId: Buffer.from(frame.subarray(2, 2 + idLen)).toString("utf8"), data: frame.subarray(2 + idLen) };
}

/** Shared by every MemoryRelay created from the same hub, so a test can run two "processes" in one. */
export class MemoryRelayHub {
    handlers = new Map<string, Set<{ instanceId: string; handler: (kind: RelayKind, data: Uint8Array) => void }>>();
}

export class MemoryRelay implements DocRelay {
    readonly instanceId: string;
    constructor(private hub: MemoryRelayHub = new MemoryRelayHub(), instanceId: string = randomUUID()) {
        this.instanceId = instanceId;
    }
    async publish(docId: string, kind: RelayKind, data: Uint8Array) {
        const set = this.hub.handlers.get(docId);
        if (!set) return;
        for (const h of [...set]) {
            if (h.instanceId === this.instanceId) continue;
            // a copy, as it would arrive over a network
            const copy = new Uint8Array(data);
            queueMicrotask(() => {
                try {
                    h.handler(kind, copy);
                } catch {
                    /* a failing receiver never breaks the sender */
                }
            });
        }
    }
    async subscribe(docId: string, handler: (kind: RelayKind, data: Uint8Array) => void) {
        let set = this.hub.handlers.get(docId);
        if (!set) this.hub.handlers.set(docId, (set = new Set()));
        const entry = { instanceId: this.instanceId, handler };
        set.add(entry);
        return () => {
            set!.delete(entry);
            if (set!.size === 0) this.hub.handlers.delete(docId);
        };
    }
    async close() {}
}

type RedisLike = { publish(channel: string, message: any): Promise<unknown>; duplicate(): any };

export const relayChannel = (docId: string) => `docs:y:${docId}`;

export class RedisRelay implements DocRelay {
    readonly instanceId: string;
    private sub: any = null;
    private handlers = new Map<string, Set<(kind: RelayKind, data: Uint8Array) => void>>();
    constructor(private redis: RedisLike, private log?: { warn?: (...a: any[]) => void }, instanceId: string = randomUUID()) {
        this.instanceId = instanceId;
    }
    private ensure() {
        if (this.sub) return this.sub;
        this.sub = this.redis.duplicate();
        this.sub.on?.("messageBuffer", (channel: Buffer, message: Buffer) => {
            const name = channel.toString("utf8");
            if (!name.startsWith("docs:y:")) return;
            const frame = decodeFrame(message);
            if (!frame || frame.instanceId === this.instanceId) return;
            for (const h of [...(this.handlers.get(name.slice("docs:y:".length)) ?? [])]) {
                try {
                    h(frame.kind, frame.data);
                } catch (err: any) {
                    this.log?.warn?.({ err: err?.message }, "[DOCS-LIVE] relay handler failed");
                }
            }
        });
        this.sub.on?.("error", (err: any) => this.log?.warn?.({ err: err?.message }, "[DOCS-LIVE] relay subscriber error"));
        return this.sub;
    }
    async publish(docId: string, kind: RelayKind, data: Uint8Array) {
        try {
            await this.redis.publish(relayChannel(docId), encodeFrame(this.instanceId, kind, data));
        } catch (err: any) {
            // Redis down: other processes catch up through the database when they next load or resync
            this.log?.warn?.({ err: err?.message }, "[DOCS-LIVE] relay publish failed");
        }
    }
    async subscribe(docId: string, handler: (kind: RelayKind, data: Uint8Array) => void) {
        let set = this.handlers.get(docId);
        if (!set) this.handlers.set(docId, (set = new Set()));
        set.add(handler);
        if (set.size === 1) await Promise.resolve(this.ensure().subscribe(relayChannel(docId))).catch((err: any) => this.log?.warn?.({ err: err?.message }, "[DOCS-LIVE] relay subscribe failed"));
        return () => {
            set!.delete(handler);
            if (set!.size === 0) {
                this.handlers.delete(docId);
                Promise.resolve(this.sub?.unsubscribe(relayChannel(docId))).catch(() => {});
            }
        };
    }
    async close() {
        this.handlers.clear();
        try {
            await this.sub?.quit();
        } catch {
            /* already closed */
        }
        this.sub = null;
    }
}
