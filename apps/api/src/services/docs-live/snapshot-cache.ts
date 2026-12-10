/**
 * Live docs: an optional byte cache of encoded document states (about 1x the document, not the 6.6x of a Y.Doc), so a client that
 * joins an open room is answered without reading the database. Entries are plain bytes: a merged base plus the small updates that
 * arrived since, folded into the base when they pile up. An entry is valid only while its room is open (the room is subscribed to
 * the relay and sees every update), so rooms delete their entry when they close. A cap in bytes (DOCS_LIVE_SNAPSHOT_CACHE_MB) with
 * least-recently-used eviction bounds it; 0 switches it off.
 */
type Entry = { base: Uint8Array; tail: Uint8Array[]; tailBytes: number };

export type SnapshotCacheStats = { entries: number; bytes: number; max_bytes: number; hits: number; misses: number; evictions: number };

export class SnapshotCache {
    private map = new Map<string, Entry>();
    private total = 0;
    hits = 0;
    misses = 0;
    evictions = 0;
    constructor(private maxBytes: number, private merge: (parts: Uint8Array[]) => Uint8Array) {}

    private size(e: Entry) { return e.base.byteLength + e.tailBytes; }

    /** The stored updates (base first) or null. Counts a hit or a miss. */
    get(docId: string): Uint8Array[] | null {
        const e = this.map.get(docId);
        if (!e) { this.misses++; return null; }
        this.hits++;
        this.map.delete(docId); // most recently used goes last
        this.map.set(docId, e);
        this.squashTail(e);
        return [e.base, ...e.tail];
    }

    has(docId: string) { return this.map.has(docId); }

    set(docId: string, state: Uint8Array) {
        this.delete(docId);
        if (this.maxBytes <= 0 || state.byteLength > this.maxBytes) return;
        const e: Entry = { base: state, tail: [], tailBytes: 0 };
        this.map.set(docId, e);
        this.total += this.size(e);
        this.evict();
    }

    /** An accepted update: kept next to the base; folded into it once there are many. */
    append(docId: string, update: Uint8Array) {
        const e = this.map.get(docId);
        if (!e) return;
        const before = this.size(e);
        e.tail.push(update);
        e.tailBytes += update.byteLength;
        // folded when the tail has grown to half the base (and at least 64 KB): the copying cost per update stays constant however big
        // the document is; a reader merges the tail with the base anyway
        if (e.tail.length > 256) this.squashTail(e);
        if (e.tailBytes > Math.max(64 * 1024, e.base.byteLength / 2)) {
            e.base = this.merge([e.base, ...e.tail]);
            e.tail = [];
            e.tailBytes = 0;
        }
        this.total += this.size(e) - before;
        this.evict();
    }

    delete(docId: string) {
        const e = this.map.get(docId);
        if (!e) return;
        this.total -= this.size(e);
        this.map.delete(docId);
    }

    /** Many small updates become one (merging only the tail, never the base): applying one update is much cheaper than applying thousands. */
    private squashTail(e: Entry) {
        if (e.tail.length <= 8) return;
        const before = this.size(e);
        e.tail = [this.merge(e.tail)];
        e.tailBytes = e.tail[0]!.byteLength;
        this.total += this.size(e) - before;
    }

    private evict() {
        while (this.total > this.maxBytes && this.map.size > 0) {
            const [oldest] = this.map.keys();
            this.delete(oldest!);
            this.evictions++;
        }
    }

    stats(): SnapshotCacheStats {
        return { entries: this.map.size, bytes: this.total, max_bytes: this.maxBytes, hits: this.hits, misses: this.misses, evictions: this.evictions };
    }
}
