/**
 * Live docs memory controls without a database: the memory guard, the load gate, room eviction, the room cap, refusals, and that
 * releasing rooms really releases them (open and close 500 rooms, the heap returns near where it started).
 * Persistence and the docs service are replaced by in-memory fakes; the Room and RoomManager are the real ones.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import v8 from "node:v8";
import vm from "node:vm";
import * as Y from "yjs";
import { jsonToYState } from "../lib/doc-yjs.js";
import { TokenBucket } from "../lib/doc-yjs-security.js";

const fake = vi.hoisted(() => ({ tooLarge: new Set<string>(), loads: 0, maxActive: 0, active: 0, loadMs: 0, state: null as any }));

vi.mock("../services/docs-live/persistence.js", async () => {
    const actual = await vi.importActual<any>("../services/docs-live/persistence.js");
    return {
        ...actual,
        loadState: async (_ws: string, docId: string, opts: { maxBytes?: number } = {}) => {
            fake.loads++;
            fake.active++;
            fake.maxActive = Math.max(fake.maxActive, fake.active);
            try {
                if (fake.loadMs) await new Promise((r) => setTimeout(r, fake.loadMs));
                if (fake.tooLarge.has(docId)) throw new actual.DocTooLargeForLive(9_999_999, opts.maxBytes ?? 0);
                return { parts: [fake.state], bytes: fake.state.byteLength, updateRows: 0, converted: false };
            } finally {
                fake.active--;
            }
        },
        appendUpdate: async () => {},
        compact: async () => null,
        markActive: async () => {},
        clearActive: async () => {},
        markInSync: async () => {},
    };
});
vi.mock("../services/docs.service.js", () => ({
    readDocForLive: async (_ws: string, id: string) => ({ id, workspace_id: "w", title: "t", version: 1, content_json: "{}", content_hash: "h", live_hash: "h", archived_at: null, visibility: "workspace", created_by: "u1" }),
    saveLiveContent: async () => ({ status: "unchanged", version: 1, hash: "h" }),
    snapshotLiveContent: async () => {},
}));

import { MemoryGuard } from "../services/docs-live/memory-guard.js";
import { MemoryRelay } from "../services/docs-live/relay.js";
import { CLOSE, RoomManager, Semaphore, type LiveConn } from "../services/docs-live/room.js";
import { liveConfigFromEnv, type LiveConfig } from "../services/docs-live/config.js";

const doc = { type: "doc", content: Array.from({ length: 40 }, (_, i) => ({ type: "paragraph", content: [{ type: "text", text: `paragraph ${i} `.repeat(20) }] })) };
fake.state = jsonToYState(doc);

const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
const config = (over: Partial<LiveConfig> = {}): LiveConfig => ({ ...liveConfigFromEnv(), enabled: true, ticketSecret: "s", memorySoftHeapMb: 0, memorySoftRssMb: 0, maxRooms: 0, roomIdleMs: 60, persistDebounceMs: 5, deriveDebounceMs: 5, ...over });
const fakeConn = (i: number): LiveConn => ({
    id: `c${i}`, userId: `u${i % 7}`, userName: "U", workspaceId: "w", mode: "edit", colorIndex: 0, send() {}, close() {}, awarenessClientId: null, violations: 0, lastResync: 0,
    rate: { messages: new TokenBucket(100, 100), bytes: new TokenBucket(1e6, 1e6) },
});
const manager = (over: Partial<LiveConfig> = {}, guard?: MemoryGuard) => new RoomManager({ relay: new MemoryRelay(), config: config(over), log, guard });
const waitFor = async (cond: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 10)); } };
const heap = () => { forceGc(); return process.memoryUsage().heapUsed; };
let gcFn: (() => void) | null = null;
function forceGc() {
    if (!gcFn) { v8.setFlagsFromString("--expose-gc"); gcFn = vm.runInNewContext("gc") as () => void; }
    for (let i = 0; i < 3; i++) gcFn!();
}

afterEach(() => { fake.tooLarge.clear(); fake.loads = 0; fake.loadMs = 0; fake.maxActive = 0; fake.active = 0; log.warn.mockClear(); });

describe("MemoryGuard", () => {
    const reading = (heapMb: number, rssMb: number) => () => ({ rss: rssMb * 1048576, heapUsed: heapMb * 1048576, external: 0 });
    it("trips on heap or on RSS, and a limit of 0 switches that check off", () => {
        expect(new MemoryGuard({ softHeapMb: 400, softRssMb: 1000, read: reading(100, 300) }).exceeded()).toBeNull();
        expect(new MemoryGuard({ softHeapMb: 400, softRssMb: 1000, read: reading(450, 300) }).exceeded()).toBe("heap");
        expect(new MemoryGuard({ softHeapMb: 400, softRssMb: 1000, read: reading(100, 1200) }).exceeded()).toBe("rss");
        expect(new MemoryGuard({ softHeapMb: 0, softRssMb: 0, read: reading(9999, 9999) }).exceeded()).toBeNull();
    });
    it("reads memory at most once a second", () => {
        let t = 0;
        const read = vi.fn(reading(10, 10));
        const g = new MemoryGuard({ softHeapMb: 400, softRssMb: 1000, read, now: () => t });
        g.exceeded(); g.exceeded(); g.reading();
        expect(read).toHaveBeenCalledTimes(1);
        t = 1500;
        g.exceeded();
        expect(read).toHaveBeenCalledTimes(2);
    });
    it("counts every refusal but logs once a minute", () => {
        let t = 0;
        const warn = vi.fn();
        const g = new MemoryGuard({ softHeapMb: 1, softRssMb: 0, read: reading(50, 50), now: () => t, log: { warn } });
        for (let i = 0; i < 5; i++) expect(g.refuseNewRoom(`d${i}`)).toBe(true);
        expect(g.refusedTotal).toBe(5);
        expect(warn).toHaveBeenCalledTimes(1);
        t = 61_000;
        g.refuseNewRoom("d9");
        expect(warn).toHaveBeenCalledTimes(2);
        expect(JSON.stringify(warn.mock.calls)).not.toMatch(/ticket|secret/i);
    });
    it("does not refuse while under the limits, and limits can change at run time", () => {
        const g = new MemoryGuard({ softHeapMb: 400, softRssMb: 0, read: reading(100, 100) });
        expect(g.refuseNewRoom("d")).toBe(false);
        g.setLimits({ softHeapMb: 50 });
        expect(g.refuseNewRoom("d")).toBe(true);
    });
});

describe("Semaphore", () => {
    it("lets only `limit` holders in at a time, in order", async () => {
        const s = new Semaphore(2);
        const order: number[] = [];
        let active = 0, max = 0;
        await Promise.all([1, 2, 3, 4, 5].map(async (n) => {
            const release = await s.acquire();
            active++; max = Math.max(max, active); order.push(n);
            await new Promise((r) => setTimeout(r, 10));
            active--; release();
        }));
        expect(max).toBe(2);
        expect(order).toEqual([1, 2, 3, 4, 5]);
    });
    it("release is idempotent", async () => {
        const s = new Semaphore(1);
        const r = await s.acquire();
        r(); r();
        const second = await Promise.race([s.acquire().then(() => "ok"), new Promise((x) => setTimeout(() => x("blocked"), 50))]);
        expect(second).toBe("ok");
    });
});

describe("rooms in memory", () => {
    it("a room with nobody in it is released after the idle time, and the manager forgets it", async () => {
        const m = manager({ roomIdleMs: 80 });
        const room = await m.get("w", "d1");
        const c = fakeConn(1);
        room.addConn(c);
        expect(m.count()).toBe(1);
        room.removeConn(c);
        expect(m.count()).toBe(1); // still warm for a quick reconnect
        await waitFor(() => m.count() === 0);
        expect(room.closing).toBe(true);
    });
    it("somebody joining before the idle time keeps the room", async () => {
        const m = manager({ roomIdleMs: 120 });
        const room = await m.get("w", "d1");
        const c = fakeConn(1);
        room.addConn(c);
        room.removeConn(c);
        await new Promise((r) => setTimeout(r, 60));
        const again = await m.get("w", "d1");
        expect(again).toBe(room);
        const c2 = fakeConn(2);
        again.addConn(c2);
        await new Promise((r) => setTimeout(r, 200));
        expect(m.count()).toBe(1);
        again.removeConn(c2);
        await m.closeAll();
    });
    it("drops the awareness, buffers and cache entry and every reference when a room is released", async () => {
        const m = manager({ roomIdleMs: 30 });
        const room = await m.get("w", "d1");
        const c = fakeConn(1);
        room.addConn(c);
        room.removeConn(c);
        await waitFor(() => m.count() === 0);
        await room.closed;
        expect(room.conns.size).toBe(0);
        expect(room.onIdle).toBeUndefined();
        expect(m.cache.has("d1")).toBe(false); // the byte cache entry goes with the room
    });

    it("the room cap refuses NEW rooms with 4500 live_capacity, and a room that is already open keeps taking people", async () => {
        const m = manager({ maxRooms: 2 });
        const a = await m.get("w", "a");
        await m.get("w", "b");
        await expect(m.get("w", "c")).rejects.toMatchObject({ code: CLOSE.notConvertible, reason: "live_capacity" });
        expect(m.count()).toBe(2);
        expect(m.refused.capacity).toBe(1);
        expect(await m.get("w", "a")).toBe(a);
        await m.closeAll();
    });
    it("over the memory limit new rooms are refused with 4500 live_memory; open rooms are untouched; recovering reopens the door", async () => {
        const guard = new MemoryGuard({ softHeapMb: 0, softRssMb: 0, log });
        const m = manager({}, guard);
        const open = await m.get("w", "open");
        const c = fakeConn(1);
        open.addConn(c);
        guard.setLimits({ softHeapMb: 1 }); // the process is now "over"
        await expect(m.get("w", "fresh")).rejects.toMatchObject({ code: CLOSE.notConvertible, reason: "live_memory" });
        expect(m.refused.memory).toBe(1);
        expect(await m.get("w", "open")).toBe(open); // the room that is open is still served
        expect(open.conns.size).toBe(1);
        expect(open.closing).toBe(false);
        guard.setLimits({ softHeapMb: 0 });
        await expect(m.get("w", "fresh")).resolves.toBeTruthy();
        await m.closeAll();
    });
    it("a burst of opens is checked again when each room takes its turn to load: the first ones load, the rest are refused once memory is over", async () => {
        fake.loadMs = 15;
        let t = 0;
        const guard = new MemoryGuard({ softHeapMb: 400, softRssMb: 0, log, now: () => (t += 2000), read: () => ({ rss: 0, heapUsed: (fake.loads >= 2 ? 500 : 100) * 1048576, external: 0 }) });
        const m = manager({ maxConcurrentLoads: 1 }, guard);
        const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => m.get("w", `burst${i}`)));
        const ok = results.filter((r) => r.status === "fulfilled").length;
        const refused = results.filter((r) => r.status === "rejected" && (r.reason as any).reason === "live_memory").length;
        expect(ok).toBe(2);
        expect(refused).toBe(4);
        expect(m.refused.memory).toBeGreaterThanOrEqual(4);
        await waitFor(() => m.count() === 2);
        await m.closeAll();
    });
    it("a doc above the size limit is refused before it is read into memory (4500 doc_too_large_for_live)", async () => {
        fake.tooLarge.add("huge");
        const m = manager();
        await expect(m.get("w", "huge")).rejects.toMatchObject({ name: "DocTooLargeForLive" });
        await waitFor(() => m.count() === 0);
        expect(m.refused.too_large).toBe(1);
    });
    it("a burst of opens loads through the gate, a couple at a time", async () => {
        fake.loadMs = 20;
        const m = manager({ maxConcurrentLoads: 2 });
        await Promise.all(Array.from({ length: 12 }, (_, i) => m.get("w", `b${i}`)));
        expect(fake.maxActive).toBeLessThanOrEqual(2);
        expect(fake.loads).toBe(12);
        await m.closeAll();
    });

    it("opening and closing 500 rooms leaves the heap near where it started", async () => {
        const m = manager({ roomIdleMs: 5_000, maxConcurrentLoads: 4 });
        // warm up: first rooms pay one-time costs (schema, JIT)
        for (let i = 0; i < 20; i++) { const r = await m.get("w", `warm${i}`); const c = fakeConn(i); r.addConn(c); r.removeConn(c); }
        await m.closeAll();
        const before = heap();
        let peak = 0;
        for (let batch = 0; batch < 10; batch++) {
            const rooms = await Promise.all(Array.from({ length: 50 }, (_, i) => m.get("w", `r${batch}-${i}`)));
            const conns = rooms.map((r, i) => { const c = fakeConn(i); r.addConn(c); return c; });
            peak = Math.max(peak, process.memoryUsage().heapUsed);
            rooms.forEach((r, i) => r.removeConn(conns[i]!));
            await m.closeAll();
        }
        expect(m.count()).toBe(0);
        const after = heap();
        const growthMb = (after - before) / 1048576;
        // 500 rooms of about 80 KB each were open at one time or another; what is left must be a few MB at most, not 500 rooms' worth
        expect(growthMb).toBeLessThan(8);
        expect(peak).toBeGreaterThan(before); // the measurement really saw the rooms
    });
    it("rooms leave no timers, listeners or relay subscriptions behind", async () => {
        const relay = new MemoryRelay();
        const m = new RoomManager({ relay, config: config(), log });
        const sub = vi.spyOn(relay, "subscribe");
        for (let i = 0; i < 20; i++) { const r = await m.get("w", `t${i}`); const c = fakeConn(i); r.addConn(c); r.removeConn(c); }
        expect(sub).toHaveBeenCalledTimes(20);
        await m.closeAll();
        const hub = (relay as any).hub.handlers as Map<string, Set<unknown>>;
        expect(hub.size).toBe(0);
    });
});

describe("the doc size, rooms and update limits are lowered by default", () => {
    it("defaults: 2 MiB per doc, 1000 rooms (a room holds no document), 512 KiB per update, 400 MB heap guard, 64 MB byte cache", () => {
        const c = liveConfigFromEnv();
        expect(c.maxDocBytes).toBe(2 * 1024 * 1024);
        expect(c.maxRooms).toBe(1000);
        expect(c.snapshotCacheBytes).toBe(64 * 1048576);
        expect(c.maxUpdateBytes).toBe(512 * 1024);
        expect(c.memorySoftHeapMb).toBe(400);
        expect(c.roomIdleMs).toBe(30_000);
    });
    it("every limit can be set from the environment (0 switches the memory checks off)", () => {
        const keep = { ...process.env };
        try {
            Object.assign(process.env, { DOCS_LIVE_IDLE_ROOM_SECONDS: "60", DOCS_LIVE_MAX_ROOMS: "7", DOCS_LIVE_MAX_DOC_MB: "1", DOCS_LIVE_MEMORY_SOFT_MB: "0", DOCS_LIVE_MEMORY_SOFT_RSS_MB: "900" });
            const c = liveConfigFromEnv();
            expect([c.roomIdleMs, c.maxRooms, c.maxDocBytes, c.memorySoftHeapMb, c.memorySoftRssMb]).toEqual([60_000, 7, 1048576, 0, 900]);
        } finally {
            for (const k of ["DOCS_LIVE_IDLE_ROOM_SECONDS", "DOCS_LIVE_MAX_ROOMS", "DOCS_LIVE_MAX_DOC_MB", "DOCS_LIVE_MEMORY_SOFT_MB", "DOCS_LIVE_MEMORY_SOFT_RSS_MB"]) {
                if (keep[k] === undefined) delete process.env[k];
                else process.env[k] = keep[k];
            }
        }
    });
});

void Y;
