/**
 * Live docs: the ProseMirror schema the server uses and the two conversions between a doc's TipTap JSON (content_json)
 * and a Yjs document (the y-prosemirror layout under the XML fragment "default").
 *
 * The schema is built from the same TipTap extensions and options as the editor in sitev2
 * (components/docs/extensions.ts). Only what shapes the schema is repeated here (nodes, marks, attributes and their
 * defaults). A parity test in sitev2 loads the shared fixture document into the real editor and compares it with this
 * module's round trip, so a change on one side that the other lacks fails a test.
 *
 * Reading never mutates the live document: y-prosemirror removes content it considers invalid from the Y type it reads,
 * so the server always reads a throwaway copy of the state.
 */
import { Node as TipTapNode, getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Highlight from "@tiptap/extension-highlight";
import Mention from "@tiptap/extension-mention";
import { TableKit } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import type { DocNode } from "./doc-markdown.js";

/** The Y type every client and the server read and write. TipTap's Collaboration extension uses the same name. */
export const FRAGMENT = "default";

const Callout = TipTapNode.create({
    name: "callout",
    group: "block",
    content: "block+",
    defining: true,
    addAttributes() {
        return { kind: { default: "info" } };
    },
    parseHTML() {
        return [{ tag: "div[data-callout]" }];
    },
    renderHTML() {
        return ["div", { "data-callout": "" }, 0];
    },
});

const DocMention = Mention.extend({
    addAttributes() {
        return {
            entityType: { default: null },
            entityId: { default: null },
            label: { default: null },
            unavailable: { default: false },
            href: { default: null },
        };
    },
});

let cached: ReturnType<typeof getSchema> | null = null;

export function docSchema() {
    if (!cached) {
        cached = getSchema([
            StarterKit.configure({
                heading: { levels: [1, 2, 3] },
                link: { openOnClick: false, autolink: true, defaultProtocol: "https", HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" } },
            }),
            Highlight,
            TaskList,
            TaskItem.configure({ nested: true }),
            TableKit.configure({ table: { resizable: false } }),
            Callout,
            DocMention,
        ]);
    }
    return cached;
}

/** The id the conversion writes with. Fixed on purpose: converting the same JSON twice gives identical items, so two racing conversions merge without duplicating content. */
export const CONVERSION_CLIENT_ID = 1;

export class DocConversionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DocConversionError";
    }
}

/** Normal form of a document as the schema sees it (defaults filled in, empty text dropped). Throws DocConversionError when the schema rejects it. */
export function normalizeDoc(json: unknown): DocNode {
    try {
        const node = docSchema().nodeFromJSON(json);
        node.check();
        return node.toJSON() as DocNode;
    } catch (err: any) {
        throw new DocConversionError(`The document does not fit the editor schema: ${String(err?.message ?? err).slice(0, 160)}`);
    }
}

/** Fills `ydoc`'s fragment from `json`. The caller decides which client id the transaction carries. */
function writeFragment(ydoc: Y.Doc, json: DocNode) {
    const node = docSchema().nodeFromJSON(json);
    const fragment = ydoc.getXmlFragment(FRAGMENT);
    prosemirrorJSONToYXmlFragment(docSchema(), node.toJSON(), fragment);
}

/**
 * Builds the Yjs state for a doc that has none yet, from its content_json. The result is checked: reading the state
 * back must give exactly the normalised document, otherwise the doc cannot go live and keeps the autosave editor.
 */
export function jsonToYState(json: unknown): Uint8Array {
    const normal = normalizeDoc(json);
    const ydoc = new Y.Doc();
    ydoc.clientID = CONVERSION_CLIENT_ID;
    ydoc.transact(() => writeFragment(ydoc, normal));
    const state = Y.encodeStateAsUpdate(ydoc);
    ydoc.destroy();
    const back = yStateToJson(state);
    if (JSON.stringify(back) !== JSON.stringify(normal)) throw new DocConversionError("The document did not survive conversion unchanged");
    return state;
}

/** Reads the document out of a Yjs state (an update from encodeStateAsUpdate or mergeUpdates). */
export function yStateToJson(state: Uint8Array): DocNode {
    const copy = new Y.Doc();
    try {
        Y.applyUpdate(copy, state);
        return docFromYDoc(copy);
    } finally {
        copy.destroy();
    }
}

/**
 * A throwaway Y.Doc built from stored updates (snapshot first). The caller reads what it needs and destroys it; the server never
 * keeps one between jobs. An update that cannot be applied is skipped (and counted in `skipped`) instead of failing the load.
 */
export function docFromParts(parts: Uint8Array[]): { doc: Y.Doc; skipped: number } {
    const doc = new Y.Doc();
    let skipped = 0;
    for (const p of parts) {
        try {
            Y.applyUpdate(doc, p, "load");
        } catch {
            skipped++;
        }
    }
    return { doc, skipped };
}

/**
 * How far each client's clocks reach after this update (client -> clock + length of its last struct), without building a Y.Doc.
 * Unlike a state vector this does not need the update to start at clock 0, so it works for one small update of a long history.
 */
export function updateEnds(update: Uint8Array): Map<number, number> {
    const ends = new Map<number, number>();
    for (const s of Y.decodeUpdate(update).structs as { id: { client: number; clock: number }; length: number }[]) {
        const end = s.id.clock + s.length;
        if (end > (ends.get(s.id.client) ?? 0)) ends.set(s.id.client, end);
    }
    return ends;
}

/** The state vector of a whole stored state (snapshot plus updates, merged), without building a Y.Doc. */
export function stateVectorOfUpdate(update: Uint8Array): Map<number, number> {
    return Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update));
}

/** Reads a Y.Doc without touching it: the state is copied first. */
export function docFromYDoc(ydoc: Y.Doc): DocNode {
    const copy = new Y.Doc();
    try {
        Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc));
        const root = yXmlFragmentToProseMirrorRootNode(copy.getXmlFragment(FRAGMENT), docSchema());
        const json = root.toJSON() as DocNode;
        if (!json.content || json.content.length === 0) return { type: "doc", content: [{ type: "paragraph" }] };
        return json;
    } finally {
        copy.destroy();
    }
}

/**
 * Reads the live document in place, without copying it (about five times cheaper and far less garbage than docFromYDoc, which
 * matters when many rooms derive every few seconds). The reading runs inside a transaction with its own origin: if the
 * y-prosemirror reader ever removes a node the schema rejects, that deletion is an ordinary change of the document (persisted,
 * broadcast, relayed like any server change) instead of a silent one. Content that passed validateClientUpdate never needs it.
 */
export const READ_ORIGIN = "derive-read";
export function readLiveDoc(ydoc: Y.Doc): DocNode {
    let json!: DocNode;
    ydoc.transact(() => {
        json = yXmlFragmentToProseMirrorRootNode(ydoc.getXmlFragment(FRAGMENT), docSchema()).toJSON() as DocNode;
    }, READ_ORIGIN);
    if (!json.content || json.content.length === 0) return { type: "doc", content: [{ type: "paragraph" }] };
    return json;
}

/**
 * Replaces everything in the live document with `json` in ONE transaction (restore, accepted suggestion, an outside
 * save). Connected editors see it as a normal change. Returns false when the new content equals the old.
 */
export function replaceDocContent(ydoc: Y.Doc, json: unknown, origin: unknown): boolean {
    const normal = normalizeDoc(json);
    const before = JSON.stringify(readLiveDoc(ydoc));
    if (before === JSON.stringify(normal)) return false;
    ydoc.transact(() => {
        const fragment = ydoc.getXmlFragment(FRAGMENT);
        if (fragment.length > 0) fragment.delete(0, fragment.length);
        writeFragment(ydoc, normal);
    }, origin);
    return true;
}
