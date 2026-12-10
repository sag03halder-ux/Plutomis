/**
 * Presence for one room, without a Y.Doc: the y-protocols awareness wire format (varuint count, then client id, clock and a JSON
 * state per entry) over a plain Map. y-protocols' own Awareness needs a Y.Doc to hang on; a stateless room has none.
 *
 * Rules are those of y-protocols: an entry is applied when its clock is newer (or equal and it removes a present state); a removal
 * bumps the clock so it wins over the state it removes; states that have not been renewed for `timeoutMs` are dropped by sweep().
 */
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";

export type AwarenessChange = { added: number[]; updated: number[]; removed: number[] };

type Entry = { clock: number; state: unknown | null; lastUpdated: number };

export class AwarenessMap {
    private entries = new Map<number, Entry>();
    constructor(private timeoutMs = 30_000, private now: () => number = Date.now) {}

    /** Client ids that currently have a state. */
    ids(): number[] {
        const out: number[] = [];
        for (const [id, e] of this.entries) if (e.state !== null) out.push(id);
        return out;
    }
    has(id: number) { return this.entries.get(id)?.state != null; }
    get(id: number): unknown | undefined { const e = this.entries.get(id); return e?.state ?? undefined; }
    get size() { return this.ids().length; }

    /** The update that tells a peer about `ids` (a removed id is written as a null state). */
    encode(ids: number[]): Uint8Array {
        const known = ids.filter((id) => this.entries.has(id));
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, known.length);
        for (const id of known) {
            const entry = this.entries.get(id)!;
            encoding.writeVarUint(e, id);
            encoding.writeVarUint(e, entry.clock);
            encoding.writeVarString(e, JSON.stringify(entry.state));
        }
        return encoding.toUint8Array(e);
    }

    /** Applies an update that was already sanitised (or came from another process). Returns what changed. */
    apply(update: Uint8Array): AwarenessChange {
        const change: AwarenessChange = { added: [], updated: [], removed: [] };
        const d = decoding.createDecoder(update);
        const n = decoding.readVarUint(d);
        const t = this.now();
        for (let i = 0; i < n; i++) {
            const id = decoding.readVarUint(d);
            const clock = decoding.readVarUint(d);
            const state = JSON.parse(decoding.readVarString(d));
            const prev = this.entries.get(id);
            const curr = prev?.clock ?? 0;
            if (curr < clock || (curr === clock && state === null && prev?.state != null)) {
                if (state === null) {
                    if (prev?.state != null) change.removed.push(id);
                } else if (prev?.state == null) change.added.push(id);
                else change.updated.push(id);
                this.entries.set(id, { clock, state, lastUpdated: t });
            }
        }
        return change;
    }

    /** Removes these clients (a connection closed). Returns the ids that really had a state. */
    remove(ids: number[]): number[] {
        const removed: number[] = [];
        for (const id of ids) {
            const e = this.entries.get(id);
            if (!e || e.state === null) continue;
            this.entries.set(id, { clock: e.clock + 1, state: null, lastUpdated: this.now() });
            removed.push(id);
        }
        return removed;
    }

    /** Drops states nobody has renewed for the timeout, and forgets old removals. Returns the ids that were dropped. */
    sweep(): number[] {
        const t = this.now();
        const dropped: number[] = [];
        for (const [id, e] of [...this.entries]) {
            if (e.state !== null && t - e.lastUpdated > this.timeoutMs) {
                this.entries.set(id, { clock: e.clock + 1, state: null, lastUpdated: t });
                dropped.push(id);
            } else if (e.state === null && t - e.lastUpdated > this.timeoutMs * 2) this.entries.delete(id);
        }
        return dropped;
    }

    clear() { this.entries.clear(); }
}
