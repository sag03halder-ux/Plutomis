/**
 * The stateless relay without a database: a room holds no Y.Doc; documents exist only inside jobs and are dropped.
 * Persistence and the docs service are in-memory fakes; Room, RoomManager, the byte cache, the awareness map and the engines are real.
 */
import { describe, expect, it, vi } from "vitest";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

const db = vi.hoisted(() => ({
    snapshot: new Uint8Array(),
    rows: [] as Uint8Array[],
    appends: 0,
    saved: [] as unknown[],
    created: 0,
    destroyed: 0,
    poison: false,
}));

vi.mock("../lib/doc-yjs.js", async () => {
    const actual = await vi.importActual<any>("../lib/doc-yjs.js");
    return {
        ...actual,
        docFromParts: (parts: Uint8Array[]) => {
            const r = actual.docFromParts(parts);
            db.created++;
            const destroy = r.doc.destroy.bind(r.doc);
            r.doc.destroy = () => { db.destroyed++; destroy(); };
            return r;
        },
    };
});
vi.mock("../services/docs-live/persistence.js", async () => {
    const actual = await vi.importActual<any>("../services/docs-live/persistence.js");
    return {
        ...actual,
        loadState: async () => {
            const parts = [db.snapshot, ...db.rows, ...(db.poison ? [new Uint8Array([9, 9, 9, 9])] : [])];
            return { parts, bytes: parts.reduce((n, p) => n + p.byteLength, 0), updateRows: db.rows.length, converted: false };
        },
        appendUpdate: async (_w: string, _d: string, u: Uint8Array) => { db.appends++; db.rows.push(u); },
        compact: async (_w: string, _d: string, engine: any) => {
            const { state, skipped } = engine.compact([db.snapshot, ...db.rows]);
            db.snapshot = state; db.rows = [];
            return { bytes: state.byteLength, merged: 1, skipped };
        },
        markActive: async () => {}, clearActive: async () => {}, markInSync: async () => {},
    };
});
vi.mock("../services/docs.service.js", () => ({
    readDocForLive: async (_w: string, id: string) => ({ id, workspace_id: "w", title: "t", version: 1, content_json: "{}", content_hash: "h", live_hash: "h", archived_at: null, visibility: "workspace", created_by: "u1" }),
    saveLiveContent: async (_w: string, _d: string, content: unknown) => { db.saved.push(content); return { status: "saved", version: 2, hash: "h2" }; },
    snapshotLiveContent: async () => {},
}));

import { jsonToYState, yStateToJson, FRAGMENT } from "../lib/doc-yjs.js";
import { TokenBucket } from "../lib/doc-yjs-security.js";
import { AwarenessMap } from "../services/docs-live/awareness-map.js";
import { jsEngine, safeMerge } from "../services/docs-live/engine.js";
import { MemoryRelay, MemoryRelayHub } from "../services/docs-live/relay.js";
import { MSG_AWARENESS, MSG_SYNC, RoomManager, type LiveConn } from "../services/docs-live/room.js";
import { SnapshotCache } from "../services/docs-live/snapshot-cache.js";
import { liveConfigFromEnv, type LiveConfig } from "../services/docs-live/config.js";

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc0 = { type: "doc", content: Array.from({ length: 30 }, (_, i) => para(`paragraph ${i} `.repeat(10))) };
const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
const config = (over: Partial<LiveConfig> = {}): LiveConfig => ({ ...liveConfigFromEnv(), enabled: true, ticketSecret: "s", memorySoftHeapMb: 0, memorySoftRssMb: 0, maxRooms: 0, roomIdleMs: 5000, persistDebounceMs: 5, deriveDebounceMs: 20, maxDeriveWaitMs: 100, ...over });
const waitFor = async (cond: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 5)); } };

function reset() {
    db.snapshot = jsonToYState(doc0);
    db.rows = []; db.appends = 0; db.saved = []; db.created = 0; db.destroyed = 0; db.poison = false;
    log.warn.mockClear();
}

type Fake = LiveConn & { out: Uint8Array[] };
let n = 0;
const fakeConn = (mode: "edit" | "view" = "edit"): Fake => {
    const out: Uint8Array[] = [];
    n++;
    return { id: `c${n}`, userId: `u${n}`, userName: "U", workspaceId: "w", mode, colorIndex: 0, send: (d) => out.push(d), close() {}, awarenessClientId: null, violations: 0, lastResync: 0, rate: { messages: new TokenBucket(1000, 1000), bytes: new TokenBucket(1e8, 1e8) }, out };
};
const syncFrame = (sub: number, payload: Uint8Array) => { const e = encoding.createEncoder(); encoding.writeVarUint(e, MSG_SYNC); encoding.writeVarUint(e, sub); encoding.writeVarUint8Array(e, payload); return encoding.toUint8Array(e); };
const frames = (c: Fake, type: number, sub?: number) => c.out.filter((m) => { const d = decoding.createDecoder(m); return decoding.readVarUint(d) === type && (sub === undefined || decoding.readVarUint(d) === sub); });
const payloadOf = (m: Uint8Array) => { const d = decoding.createDecoder(m); decoding.readVarUint(d); decoding.readVarUint(d); return decoding.readVarUint8Array(d); };

/** A client with its own Y.Doc that has synced the stored document and types into paragraph 0. */
function editor(snapshot: Uint8Array) {
    const d = new Y.Doc();
    Y.applyUpdate(d, snapshot);
    const ups: Uint8Array[] = [];
    d.on("update", (u: Uint8Array) => ups.push(u));
    const type = (text: string) => { const t = (d.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlText; t.insert(t.length, text); };
    return { d, ups, type };
}

describe("a room is a relay: it holds no Y.Doc", () => {
    it("typing through a room: updates are checked, relayed, written, derived; no document is alive afterwards", async () => {
        reset();
        const m = new RoomManager({ relay: new MemoryRelay(), config: config(), log });
        const room = await m.get("w", "d1");
        const a = fakeConn(), b = fakeConn();
        room.addConn(a); room.addConn(b);
        const ed = editor(db.snapshot);
        for (let i = 0; i < 20; i++) { ed.type(` w${i}`); }
        for (const u of ed.ups) room.handleMessage(a, syncFrame(syncProtocol.messageYjsUpdate, u));
        // the other editor sees every update; the author sees none of its own
        expect(frames(b, MSG_SYNC, syncProtocol.messageYjsUpdate)).toHaveLength(20);
        expect(frames(a, MSG_SYNC, syncProtocol.messageYjsUpdate)).toHaveLength(0);
        await waitFor(() => db.saved.length > 0);
        expect(JSON.stringify(db.saved.at(-1))).toContain("w19");
        await room.flushPersist();
        expect(db.appends).toBeGreaterThan(0);
        // nothing in the room is a Y.Doc, and every document a job built was dropped
        for (const v of Object.values(room)) expect(v instanceof Y.Doc).toBe(false);
        expect(db.created).toBeGreaterThan(0);
        expect(db.destroyed).toBe(db.created);
        await m.closeAll();
    });

    it("a joining client is answered with a diff built for the moment: it gets the stored document plus what was typed, nothing is kept", async () => {
        reset();
        const m = new RoomManager({ relay: new MemoryRelay(), config: config(), log });
        const room = await m.get("w", "d1");
        const typist = fakeConn();
        room.addConn(typist);
        const ed = editor(db.snapshot);
        ed.type(" typed before the join");
        for (const u of ed.ups) room.handleMessage(typist, syncFrame(syncProtocol.messageYjsUpdate, u));
        const joiner = fakeConn();
        room.addConn(joiner);
        // the server asks the joiner for its state first
        expect(frames(joiner, MSG_SYNC, syncProtocol.messageYjsSyncStep1)).toHaveLength(1);
        room.handleMessage(joiner, syncFrame(syncProtocol.messageYjsSyncStep1, Y.encodeStateVector(new Y.Doc())));
        await waitFor(() => frames(joiner, MSG_SYNC, syncProtocol.messageYjsSyncStep2).length > 0);
        const got = new Y.Doc();
        Y.applyUpdate(got, payloadOf(frames(joiner, MSG_SYNC, syncProtocol.messageYjsSyncStep2)[0]!));
        expect(JSON.stringify(yStateToJson(Y.encodeStateAsUpdate(got)))).toContain("typed before the join");
        expect(JSON.stringify(yStateToJson(Y.encodeStateAsUpdate(got)))).toContain("paragraph 29");
        expect(db.destroyed).toBe(db.created);
        await m.closeAll();
    });

    it("a reconnecting client only gets what it lacks (the diff against its state vector)", async () => {
        reset();
        const m = new RoomManager({ relay: new MemoryRelay(), config: config(), log });
        const room = await m.get("w", "d1");
        const c = fakeConn();
        room.addConn(c);
        const full = new Y.Doc();
        Y.applyUpdate(full, db.snapshot);
        const sv = Y.encodeStateVector(full);
        const ed = editor(db.snapshot);
        ed.type(" later");
        for (const u of ed.ups) room.handleMessage(c, syncFrame(syncProtocol.messageYjsUpdate, u));
        room.handleMessage(c, syncFrame(syncProtocol.messageYjsSyncStep1, sv));
        await waitFor(() => frames(c, MSG_SYNC, syncProtocol.messageYjsSyncStep2).length > 0);
        const diff = payloadOf(frames(c, MSG_SYNC, syncProtocol.messageYjsSyncStep2)[0]!);
        expect(diff.byteLength).toBeLessThan(db.snapshot.byteLength / 5);
        Y.applyUpdate(full, diff);
        expect(JSON.stringify(yStateToJson(Y.encodeStateAsUpdate(full)))).toContain("later");
        await m.closeAll();
    });

    it("the byte cache answers joins without reading the database; with the cache off every join reads it; both give the same answer", async () => {
        reset();
        let loads = 0;
        const answer = async (cacheMb: number) => {
            const m = new RoomManager({ relay: new MemoryRelay(), config: config({ snapshotCacheBytes: cacheMb * 1048576 }), log });
            const room = await m.get("w", "d1");
            const c = fakeConn();
            room.addConn(c);
            const before = m.cache.stats();
            room.handleMessage(c, syncFrame(syncProtocol.messageYjsSyncStep1, Y.encodeStateVector(new Y.Doc())));
            await waitFor(() => frames(c, MSG_SYNC, syncProtocol.messageYjsSyncStep2).length > 0);
            const after = m.cache.stats();
            await m.closeAll();
            loads++;
            return { diff: payloadOf(frames(c, MSG_SYNC, syncProtocol.messageYjsSyncStep2)[0]!), hits: after.hits - before.hits, misses: after.misses - before.misses };
        };
        const withCache = await answer(8);
        const without = await answer(0);
        expect(withCache.hits).toBe(1);
        expect(withCache.misses).toBe(0);
        expect(without.misses).toBe(1);
        expect(without.hits).toBe(0);
        const d1 = new Y.Doc(), d2 = new Y.Doc();
        Y.applyUpdate(d1, withCache.diff); Y.applyUpdate(d2, without.diff);
        expect(yStateToJson(Y.encodeStateAsUpdate(d1))).toEqual(yStateToJson(Y.encodeStateAsUpdate(d2)));
        expect(loads).toBe(2);
    });

    it("checks updates against the state vector without a document: gaps are asked for again, garbage counts as a violation, empty updates are not stored", async () => {
        reset();
        const m = new RoomManager({ relay: new MemoryRelay(), config: config(), log });
        const room = await m.get("w", "d1");
        const c = fakeConn();
        room.addConn(c);
        const ed = editor(db.snapshot);
        ed.type("a"); ed.type("b");
        const stepsBefore = frames(c, MSG_SYNC, syncProtocol.messageYjsSyncStep1).length;
        room.handleMessage(c, syncFrame(syncProtocol.messageYjsUpdate, ed.ups[1]!)); // the second without the first: a gap
        expect(frames(c, MSG_SYNC, syncProtocol.messageYjsSyncStep1).length).toBe(stepsBefore + 1); // the server asks for what it lacks
        expect(db.rows).toHaveLength(0);
        room.handleMessage(c, syncFrame(syncProtocol.messageYjsUpdate, new Uint8Array([255, 255, 1]))); // garbage
        expect(c.violations).toBe(1);
        room.handleMessage(c, syncFrame(syncProtocol.messageYjsSyncStep2, Y.encodeStateAsUpdate(new Y.Doc()))); // what an empty client answers a sync request with
        await room.flushPersist();
        expect(db.appends).toBe(0);
        room.handleMessage(c, syncFrame(syncProtocol.messageYjsUpdate, ed.ups[0]!));
        room.handleMessage(c, syncFrame(syncProtocol.messageYjsUpdate, ed.ups[1]!));
        await room.flushPersist();
        expect(db.appends).toBeGreaterThan(0);
        await m.closeAll();
    });

    it("viewers' updates are ignored; relayed updates from another process reach the room's editors and are not written twice", async () => {
        reset();
        const hub = new MemoryRelayHub();
        const m1 = new RoomManager({ relay: new MemoryRelay(hub), config: config(), log });
        const m2 = new RoomManager({ relay: new MemoryRelay(hub), config: config(), log });
        const r1 = await m1.get("w", "d1"), r2 = await m2.get("w", "d1");
        const typist = fakeConn(), watcher = fakeConn(), viewer = fakeConn("view");
        r1.addConn(typist); r2.addConn(watcher); r1.addConn(viewer);
        const ed = editor(db.snapshot);
        ed.type(" across processes");
        r1.handleMessage(viewer, syncFrame(syncProtocol.messageYjsUpdate, ed.ups[0]!));
        await r1.flushPersist();
        expect(db.appends).toBe(0); // a viewer's update was dropped
        r1.handleMessage(typist, syncFrame(syncProtocol.messageYjsUpdate, ed.ups[0]!));
        await waitFor(() => frames(watcher, MSG_SYNC, syncProtocol.messageYjsUpdate).length === 1);
        await r1.flushPersist(); await r2.flushPersist();
        expect(db.appends).toBe(1); // only the process the editor is connected to writes it
        // the watching process knows the new clock: a follow-up update from its own editor is not a gap
        const second = fakeConn();
        r2.addConn(second);
        ed.type("!");
        r2.handleMessage(second, syncFrame(syncProtocol.messageYjsUpdate, ed.ups[1]!));
        expect(second.violations).toBe(0);
        expect(frames(second, MSG_SYNC, syncProtocol.messageYjsSyncStep1).length).toBe(1); // only the greeting, no resync request
        await m1.closeAll(); await m2.closeAll();
    });

    it("restore: the new content is made as one update in a transient document, relayed to everyone and stored", async () => {
        reset();
        const m = new RoomManager({ relay: new MemoryRelay(), config: config(), log });
        const room = await m.get("w", "d1");
        const a = fakeConn();
        room.addConn(a);
        const out = await room.applyServerContent({ type: "doc", content: [para("Restored text")] }, "u9", "restore");
        expect(out.changed).toBe(true);
        expect(frames(a, MSG_SYNC, syncProtocol.messageYjsUpdate).length).toBe(1);
        const d = new Y.Doc();
        Y.applyUpdate(d, db.snapshot);
        for (const r of db.rows) Y.applyUpdate(d, r);
        expect(JSON.stringify(yStateToJson(Y.encodeStateAsUpdate(d)))).toContain("Restored text");
        expect(JSON.stringify(yStateToJson(Y.encodeStateAsUpdate(d)))).not.toContain("paragraph 3 ");
        expect(db.destroyed).toBe(db.created);
        await m.closeAll();
    });

    it("an update row that cannot be applied is skipped when joins, derives and compactions build the document (the document is not lost)", async () => {
        reset();
        db.poison = true;
        const m = new RoomManager({ relay: new MemoryRelay(), config: config(), log });
        const room = await m.get("w", "d1");
        const c = fakeConn();
        room.addConn(c);
        const ed = editor(db.snapshot);
        ed.type(" survives");
        room.handleMessage(c, syncFrame(syncProtocol.messageYjsUpdate, ed.ups[0]!));
        await waitFor(() => db.saved.length > 0);
        expect(JSON.stringify(db.saved.at(-1))).toContain("survives");
        db.poison = false;
        await m.closeAll();
        // compaction with a poisoned row: skipped and counted
        const parts = [db.snapshot, new Uint8Array([9, 9, 9, 9])];
        const res = jsEngine.compact(parts);
        expect(res.skipped).toBe(1);
        expect(JSON.stringify(yStateToJson(res.state))).toContain("paragraph 0");
        expect(JSON.stringify(yStateToJson(safeMerge(parts)))).toContain("paragraph 0");
    });
});

describe("awareness map", () => {
    it("round trips with y-protocols in both directions and follows its clock rules", () => {
        const yp = new awarenessProtocol.Awareness(new Y.Doc());
        yp.setLocalState({ user: { id: "u1" }, cursor: { a: 1 } });
        const map = new AwarenessMap();
        const change = map.apply(awarenessProtocol.encodeAwarenessUpdate(yp, [yp.clientID]));
        expect(change.added).toEqual([yp.clientID]);
        expect(map.get(yp.clientID)).toEqual({ user: { id: "u1" }, cursor: { a: 1 } });
        // the other way: an update written by the map is understood by y-protocols
        const other = new awarenessProtocol.Awareness(new Y.Doc());
        awarenessProtocol.applyAwarenessUpdate(other, map.encode([yp.clientID]), "t");
        expect(other.getStates().get(yp.clientID)).toEqual({ user: { id: "u1" }, cursor: { a: 1 } });
        // an older clock is ignored, a newer one updates
        yp.setLocalState({ user: { id: "u1" }, cursor: { a: 2 } });
        expect(map.apply(awarenessProtocol.encodeAwarenessUpdate(yp, [yp.clientID])).updated).toEqual([yp.clientID]);
        expect(map.apply(awarenessProtocol.encodeAwarenessUpdate(yp, [yp.clientID]))).toEqual({ added: [], updated: [], removed: [] });
    });
    it("removal wins over the state it removes and is understood by y-protocols; sweep drops states nobody renewed", () => {
        let t = 0;
        const map = new AwarenessMap(30_000, () => t);
        const yp = new awarenessProtocol.Awareness(new Y.Doc());
        yp.setLocalState({ x: 1 });
        map.apply(awarenessProtocol.encodeAwarenessUpdate(yp, [yp.clientID]));
        expect(map.remove([yp.clientID])).toEqual([yp.clientID]);
        expect(map.ids()).toEqual([]);
        const watcher = new awarenessProtocol.Awareness(new Y.Doc());
        awarenessProtocol.applyAwarenessUpdate(watcher, awarenessProtocol.encodeAwarenessUpdate(yp, [yp.clientID]), "t");
        awarenessProtocol.applyAwarenessUpdate(watcher, map.encode([yp.clientID]), "t");
        expect(watcher.getStates().has(yp.clientID)).toBe(false);
        yp.setLocalState({ x: 2 });
        const m2 = new AwarenessMap(30_000, () => t);
        m2.apply(awarenessProtocol.encodeAwarenessUpdate(yp, [yp.clientID]));
        t = 29_000;
        expect(m2.sweep()).toEqual([]);
        t = 31_000;
        expect(m2.sweep()).toEqual([yp.clientID]);
        expect(m2.ids()).toEqual([]);
    });
});

describe("snapshot cache", () => {
    const merge = (parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
    const bytes = (n: number, v = 1) => new Uint8Array(n).fill(v);
    it("counts hits and misses and evicts the least recently used entry when over the cap", () => {
        const c = new SnapshotCache(100, merge);
        c.set("a", bytes(40)); c.set("b", bytes(40));
        expect(c.get("a")).not.toBeNull(); // a is now the most recent
        c.set("c", bytes(40)); // over the cap: b goes
        expect(c.get("b")).toBeNull();
        expect(c.get("a")).not.toBeNull();
        expect(c.get("c")).not.toBeNull();
        expect(c.stats()).toMatchObject({ entries: 2, bytes: 80, hits: 3, misses: 1, evictions: 1, max_bytes: 100 });
    });
    it("is off at 0 bytes and never stores an entry bigger than the cap", () => {
        const off = new SnapshotCache(0, merge);
        off.set("a", bytes(1));
        expect(off.get("a")).toBeNull();
        const small = new SnapshotCache(10, merge);
        small.set("big", bytes(50));
        expect(small.has("big")).toBe(false);
    });
    it("keeps appended updates next to the base, folds them in when they pile up, and accounts the bytes", () => {
        const c = new SnapshotCache(1_000_000, merge);
        c.set("a", bytes(10, 1));
        c.append("a", bytes(5, 2));
        expect(c.get("a")!.map((p) => p.byteLength)).toEqual([10, 5]);
        for (let i = 0; i < 70; i++) c.append("a", bytes(1, 3));
        const parts = c.get("a")!;
        expect(parts.length).toBeLessThan(10);
        expect(parts.reduce((n, p) => n + p.byteLength, 0)).toBe(10 + 5 + 70);
        expect(c.stats().bytes).toBe(85);
        c.delete("a");
        expect(c.stats()).toMatchObject({ entries: 0, bytes: 0 });
        c.append("missing", bytes(1)); // no entry: ignored
    });
});

describe("engine: the diff and the compaction are made from bytes, and equal what a document would give", () => {

    /** a recorded stream: a snapshot, then typing, formatting, deletes and a new block by two clients */
    function stream() {
        const snap = jsonToYState(doc0);
        const d = new Y.Doc();
        Y.applyUpdate(d, snap);
        const updates: Uint8Array[] = [];
        d.on("update", (u: Uint8Array) => updates.push(u));
        const f = d.getXmlFragment(FRAGMENT);
        for (let i = 0; i < 60; i++) {
            const t = (f.get(i % f.length) as Y.XmlElement).get(0) as Y.XmlText;
            if (i % 4 === 3 && t.length > 8) t.delete(2, 3); else t.insert(Math.min(t.length, i), `k${i} `);
        }
        const p = new Y.XmlElement("paragraph"); p.insert(0, [new Y.XmlText("appended block")]); f.insert(f.length, [p]);
        ((f.get(1) as Y.XmlElement).get(0) as Y.XmlText).format(0, 5, { bold: {} });
        return { snap, updates };
    }
    const content = (state: Uint8Array) => JSON.stringify(yStateToJson(state));
    const ref = () => { const { snap, updates } = stream(); const d = new Y.Doc(); Y.applyUpdate(d, snap); updates.forEach((u) => Y.applyUpdate(d, u)); return { snap, updates, d }; };

    it("js: diff without a document equals the document's own diff, for a fresh client and for a client that has the snapshot", () => {
        const { snap, updates, d } = ref();
        const fresh = jsEngine.diff([snap, ...updates], Y.encodeStateVector(new Y.Doc()));
        expect(content(fresh)).toEqual(content(Y.encodeStateAsUpdate(d)));
        const base = new Y.Doc(); Y.applyUpdate(base, snap);
        const diff = jsEngine.diff([snap, ...updates], Y.encodeStateVector(base));
        Y.applyUpdate(base, diff);
        expect(content(Y.encodeStateAsUpdate(base))).toEqual(content(Y.encodeStateAsUpdate(d)));
    });
});

void MSG_AWARENESS;
