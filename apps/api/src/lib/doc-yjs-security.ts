/**
 * Live docs: what the server accepts from a connection before it touches the shared document.
 *
 *   validateClientUpdate   a Yjs update is decoded and checked BEFORE it is applied: well formed, bounded, only the
 *                          document's own type and node names, no sub documents or binary blobs, no gaps and no references
 *                          to items the server does not have (those would sit in Yjs's pending buffers forever).
 *   sanitizeAwareness      presence is stamped by the server: a client cannot claim another name, another user's cursor
 *                          colour or another client id, and nothing but a small cursor travels.
 *   TokenBucket            per connection rate limit.
 */
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import { FRAGMENT, docSchema } from "./doc-yjs.js";

export class UpdateRejected extends Error {
    code: "malformed" | "too_large" | "invalid" | "missing";
    constructor(code: UpdateRejected["code"], message: string) {
        super(message);
        this.name = "UpdateRejected";
        this.code = code;
    }
}

export const LIMITS = {
    /** one Yjs update from one client (a paste of about 400 KB of text; also the biggest WebSocket frame we buffer) */
    maxUpdateBytes: 512 * 1024,
    /** the whole encoded document; a doc above it stays on the autosave editor (a live 2 MiB doc is about 13 MB of heap) */
    maxDocBytes: 2 * 1024 * 1024,
    /** structs in one update */
    maxStructs: 200_000,
    /** one awareness message */
    maxAwarenessBytes: 2048,
} as const;

let nodeNames: Set<string> | null = null;
let markNames: Set<string> | null = null;
function names() {
    if (!nodeNames || !markNames) {
        const schema = docSchema();
        nodeNames = new Set(Object.keys(schema.nodes).filter((n) => n !== "text" && n !== "doc"));
        markNames = new Set(Object.keys(schema.marks));
    }
    return { nodeNames, markNames: markNames! };
}

const ALLOWED_CONTENT = new Set(["ContentString", "ContentType", "ContentFormat", "ContentDeleted", "ContentAny"]);

/** Throws UpdateRejected unless `update` is safe to apply to a document whose state vector is `sv`. */
export function validateClientUpdate(update: Uint8Array, sv: Map<number, number>, maxBytes: number = LIMITS.maxUpdateBytes): { ends: Map<number, number>; empty: boolean } {
    if (update.byteLength > maxBytes) throw new UpdateRejected("too_large", "Update is too large");
    let decoded: ReturnType<typeof Y.decodeUpdate>;
    try {
        decoded = Y.decodeUpdate(update);
    } catch {
        throw new UpdateRejected("malformed", "Update could not be decoded");
    }
    const { structs, ds } = decoded as { structs: any[]; ds: any };
    if (structs.length > LIMITS.maxStructs) throw new UpdateRejected("too_large", "Update has too many items");

    // clock range each client's structs cover inside this update, checked for contiguity
    const ends = new Map<number, number>();
    const starts = new Map<number, number>();
    for (const s of structs) {
        if (!s || !s.id || typeof s.length !== "number" || s.length < 1) throw new UpdateRejected("malformed", "Bad struct");
        const kind = s.constructor?.name;
        if (kind !== "Item" && kind !== "GC") throw new UpdateRejected("invalid", "Unsupported struct");
        const { client, clock } = s.id;
        const end = ends.get(client);
        if (end === undefined) {
            if (clock > (sv.get(client) ?? 0)) throw new UpdateRejected("missing", "Update has a gap");
            starts.set(client, clock);
        } else if (clock > end) {
            throw new UpdateRejected("missing", "Update has a gap");
        }
        ends.set(client, Math.max(end ?? 0, clock + s.length));
    }
    const known = (id: { client: number; clock: number }) => id.clock < Math.max(sv.get(id.client) ?? 0, ends.get(id.client) ?? 0);

    const { nodeNames: nodes, markNames: marks } = names();
    for (const s of structs) {
        if (s.constructor?.name !== "Item") continue;
        const contentKind = s.content?.constructor?.name;
        if (!ALLOWED_CONTENT.has(contentKind)) throw new UpdateRejected("invalid", "Unsupported content");
        if (s.origin && !known(s.origin)) throw new UpdateRejected("missing", "Update refers to unknown content");
        if (s.rightOrigin && !known(s.rightOrigin)) throw new UpdateRejected("missing", "Update refers to unknown content");
        if (typeof s.parent === "string") {
            if (s.parent !== FRAGMENT) throw new UpdateRejected("invalid", "Unknown document part");
        } else if (s.parent && typeof s.parent.client === "number") {
            if (!known(s.parent)) throw new UpdateRejected("missing", "Update refers to unknown content");
        } else if (s.origin === null && s.rightOrigin === null) {
            throw new UpdateRejected("invalid", "Item without a parent");
        }
        if (s.parentSub !== null && s.parentSub !== undefined && (typeof s.parentSub !== "string" || s.parentSub.length > 64)) {
            throw new UpdateRejected("invalid", "Bad attribute name");
        }
        if (contentKind === "ContentType") {
            const type = s.content.type;
            const typeName = type?.constructor?.name;
            if (typeName === "YXmlElement" || typeName === "XmlElement") {
                const name = type.nodeName;
                if (typeof name !== "string" || !nodes.has(name)) throw new UpdateRejected("invalid", "Unknown node type");
            } else if (typeName !== "YXmlText" && typeName !== "XmlText") {
                throw new UpdateRejected("invalid", "Unsupported type");
            }
        }
        if (contentKind === "ContentFormat") {
            const key = String(s.content.key ?? "");
            if (key.length > 80 || !marks.has(key.split("--")[0]!)) throw new UpdateRejected("invalid", "Unknown mark");
        }
    }
    // deletions of things the document has never seen would wait in a pending buffer for ever
    const clients: Map<number, { clock: number; len: number }[]> | undefined = ds?.clients;
    if (clients) {
        for (const [client, items] of clients) {
            const limit = Math.max(sv.get(client) ?? 0, ends.get(client) ?? 0);
            for (const d of items) if (d.clock + d.len > limit) throw new UpdateRejected("missing", "Update deletes unknown content");
        }
    }
    // `ends`: how far each client's clocks reach after this update (the caller's state vector); `empty`: it carries nothing (a client
    // with nothing the server lacks answers a sync request with one), and must not become a row
    const dsClients: Map<number, unknown[]> | undefined = ds?.clients;
    return { ends, empty: structs.length === 0 && (!dsClients || dsClients.size === 0) };
}

// ---------------------------------------------------------------------------
// Awareness (presence)
// ---------------------------------------------------------------------------

export type PresenceIdentity = { id: string; name: string; colorIndex: number; mode: "edit" | "view" };

/** What the server keeps of a client's presence state: its identity (stamped by the server) and a small cursor. */
function cleanState(raw: unknown, who: PresenceIdentity): Record<string, unknown> {
    const state: Record<string, unknown> = { user: { id: who.id, name: who.name, colorIndex: who.colorIndex }, mode: who.mode };
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const cursor = (raw as any).cursor;
        if (cursor && typeof cursor === "object" && !Array.isArray(cursor)) {
            const text = JSON.stringify(cursor);
            if (text.length <= 600) state.cursor = cursor;
        }
        const typing = (raw as any).typing;
        if (typeof typing === "boolean") state.typing = typing;
    }
    return state;
}

/**
 * Rewrites an awareness update: only `ownClientId` may be updated (the first update of a connection fixes it through
 * `claim`), every state is replaced by the server stamped one. Returns null when there is nothing to forward.
 */
export function sanitizeAwareness(
    update: Uint8Array,
    who: PresenceIdentity,
    ownClientId: number | null,
): { out: Uint8Array; clientId: number } | null {
    if (update.byteLength > LIMITS.maxAwarenessBytes) throw new UpdateRejected("too_large", "Awareness update is too large");
    let decoder: decoding.Decoder;
    const entries: { clientId: number; clock: number; state: unknown }[] = [];
    try {
        decoder = decoding.createDecoder(update);
        const n = decoding.readVarUint(decoder);
        if (n > 4) throw new Error("too many");
        for (let i = 0; i < n; i++) {
            const clientId = decoding.readVarUint(decoder);
            const clock = decoding.readVarUint(decoder);
            const state = JSON.parse(decoding.readVarString(decoder));
            entries.push({ clientId, clock, state });
        }
    } catch {
        throw new UpdateRejected("malformed", "Awareness update could not be decoded");
    }
    const mine = entries.filter((e) => ownClientId === null || e.clientId === ownClientId);
    if (mine.length === 0) return null;
    const first = mine[0]!;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 1);
    encoding.writeVarUint(encoder, first.clientId);
    encoding.writeVarUint(encoder, first.clock);
    encoding.writeVarString(encoder, JSON.stringify(first.state === null ? null : cleanState(first.state, who)));
    return { out: encoding.toUint8Array(encoder), clientId: first.clientId };
}

// ---------------------------------------------------------------------------
// Rate limit
// ---------------------------------------------------------------------------

/** Classic token bucket. `take()` returns false when the caller is over the limit. */
export class TokenBucket {
    private tokens: number;
    private last: number;
    constructor(private capacity: number, private refillPerSecond: number, private now: () => number = Date.now) {
        this.tokens = capacity;
        this.last = now();
    }
    take(cost = 1): boolean {
        const t = this.now();
        this.tokens = Math.min(this.capacity, this.tokens + ((t - this.last) / 1000) * this.refillPerSecond);
        this.last = t;
        if (this.tokens < cost) return false;
        this.tokens -= cost;
        return true;
    }
}
