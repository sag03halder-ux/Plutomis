/**
 * Live docs: the engine for the two heavy transient jobs, answering a joining client (a diff against its state vector) and
 * compaction (the stored updates folded into one garbage collected state). Both take the stored updates as plain bytes and return
 * bytes; nothing is kept. The diff is computed without a Y.Doc (Y.mergeUpdates and Y.diffUpdate read the updates lazily);
 * compaction builds a Y.Doc for the moment it takes, because only a Doc garbage collects deleted content.
 *
 * A WebAssembly engine (ywasm, the Rust port of Yjs) was measured and left out: see "Engine spike" in DOCS_LIVE_EDITING.md and
 * scripts/docs-live-engine-spike.mts. It is a seam: an engine only has to honour this interface, binary update format v1 is shared.
 */
import * as Y from "yjs";

export interface LiveEngine {
    readonly name: "js" | "wasm";
    /** One update holding everything in `parts` (cheap, lazy, keeps deleted content). */
    merge(parts: Uint8Array[]): Uint8Array;
    /** What a client whose state vector is `sv` lacks. */
    diff(parts: Uint8Array[], sv: Uint8Array): Uint8Array;
    /** The whole document as one garbage collected update. Updates that cannot be applied are skipped and counted. */
    compact(parts: Uint8Array[]): { state: Uint8Array; skipped: number };
}

/** Merges updates; if one of them is poisoned, the good ones are still merged (through a Doc, which skips what cannot apply). */
export function safeMerge(parts: Uint8Array[]): Uint8Array {
    if (parts.length === 1) return parts[0]!;
    try {
        return Y.mergeUpdates(parts);
    } catch {
        const doc = new Y.Doc();
        try {
            for (const p of parts) {
                try { Y.applyUpdate(doc, p); } catch { /* a poisoned update is left out */ }
            }
            return Y.encodeStateAsUpdate(doc);
        } finally {
            doc.destroy();
        }
    }
}

export const jsEngine: LiveEngine = {
    name: "js",
    merge: safeMerge,
    diff(parts, sv) {
        return Y.diffUpdate(safeMerge(parts), sv);
    },
    compact(parts) {
        const doc = new Y.Doc();
        let skipped = 0;
        try {
            for (const p of parts) {
                try { Y.applyUpdate(doc, p); } catch { skipped++; }
            }
            return { state: Y.encodeStateAsUpdate(doc), skipped };
        } finally {
            doc.destroy();
        }
    },
};
