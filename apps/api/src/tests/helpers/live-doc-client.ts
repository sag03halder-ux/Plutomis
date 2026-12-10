/**
 * A simulated editor for the live docs tests: a Y.Doc and an Awareness object speaking the y-websocket wire format over a real
 * WebSocket to a real server. It plays the part of the browser's provider (sync step 1 and 2, updates, presence).
 */
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import WebSocket from "ws";
import * as Y from "yjs";

export const FRAGMENT = "default";

export type ConnectResult =
    | { ok: true; client: LiveTestClient }
    | { ok: false; status: number };

export class LiveTestClient {
    ydoc: Y.Doc;
    awareness: awarenessProtocol.Awareness;
    ws!: WebSocket;
    synced = false;
    closed: { code: number; reason: string } | null = null;
    received = 0;
    identity: { id: string; name: string; colorIndex: number; mode: string } | null = null;
    constructor(ydoc?: Y.Doc) {
        this.ydoc = ydoc ?? new Y.Doc();
        this.awareness = new awarenessProtocol.Awareness(this.ydoc);
    }

    static connect(url: string, ydoc?: Y.Doc): Promise<ConnectResult> {
        const client = new LiveTestClient(ydoc);
        return new Promise((resolve) => {
            const ws = new WebSocket(url);
            client.ws = ws;
            ws.binaryType = "nodebuffer";
            ws.on("unexpected-response", (_req, res) => {
                res.resume();
                resolve({ ok: false, status: res.statusCode ?? 0 });
            });
            ws.on("error", () => { /* surfaces as unexpected-response or close */ });
            ws.on("open", () => {
                client.attach();
                resolve({ ok: true, client });
            });
            ws.on("close", (code, reason) => { client.closed = { code, reason: reason.toString() }; });
        });
    }

    private attach() {
        const ws = this.ws;
        ws.on("message", (data: Buffer) => this.onMessage(new Uint8Array(data)));
        this.ydoc.on("update", this.onLocalUpdate);
        this.awareness.on("update", this.onLocalAwareness);
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, 0);
        syncProtocol.writeSyncStep1(e, this.ydoc);
        this.send(encoding.toUint8Array(e));
        this.announce({});
    }

    private onLocalUpdate = (update: Uint8Array, origin: unknown) => {
        if (origin === this) return;
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, 0);
        syncProtocol.writeUpdate(e, update);
        this.send(encoding.toUint8Array(e));
    };
    private onLocalAwareness = ({ added, updated, removed }: any, origin: unknown) => {
        if (origin === this) return;
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, 1);
        encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [...added, ...updated, ...removed]));
        this.send(encoding.toUint8Array(e));
    };

    announce(state: Record<string, unknown>) {
        this.awareness.setLocalState({ user: { id: "lies", name: "Mallory" }, ...state });
    }

    send(data: Uint8Array) {
        if (this.ws.readyState === WebSocket.OPEN) this.ws.send(data);
    }

    private onMessage(data: Uint8Array) {
        this.received++;
        const dec = decoding.createDecoder(data);
        const type = decoding.readVarUint(dec);
        if (type === 0) {
            const reply = encoding.createEncoder();
            encoding.writeVarUint(reply, 0);
            const sub = syncProtocol.readSyncMessage(dec, reply, this.ydoc, this);
            if (sub === syncProtocol.messageYjsSyncStep2) this.synced = true;
            if (encoding.length(reply) > 1) this.send(encoding.toUint8Array(reply));
        } else if (type === 1) {
            awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(dec), this);
        } else if (type === 2) {
            this.identity = JSON.parse(decoding.readVarString(dec));
        }
    }

    /** Sends raw bytes as one frame (malformed input, oversize input). */
    raw(bytes: Uint8Array) { this.send(bytes); }
    /** Sends a Yjs update in a sync "update" frame without applying it locally. */
    sendUpdate(update: Uint8Array) {
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, 0);
        syncProtocol.writeUpdate(e, update);
        this.send(encoding.toUint8Array(e));
    }

    text(): string {
        return JSON.stringify(this.ydoc.getXmlFragment(FRAGMENT).toJSON());
    }
    /** Appends text to the first paragraph. */
    type(text: string) {
        const p = this.ydoc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement;
        const t = p.get(p.length - 1) as Y.XmlText;
        t.insert(t.length, text);
    }

    close() { try { this.ws.close(); } catch { /* gone */ } }
    async closedWithin(ms = 3000) { await waitFor(() => this.closed !== null, ms, "socket to close"); return this.closed!; }
    destroy() { this.close(); this.awareness.destroy(); this.ydoc.destroy(); }
}

export async function waitFor(cond: () => boolean | Promise<boolean>, ms = 4000, what = "condition") {
    const end = Date.now() + ms;
    for (;;) {
        if (await cond()) return;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 15));
    }
}
