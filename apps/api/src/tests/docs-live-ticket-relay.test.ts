import { describe, expect, it, vi } from "vitest";
import { MemoryRelay, MemoryRelayHub, RedisRelay, decodeFrame, encodeFrame, relayChannel } from "../services/docs-live/relay.js";
import { TicketLedger, mintTicket, verifyTicket } from "../services/docs-live/ticket.js";
import { liveConfigFromEnv } from "../services/docs-live/config.js";

const SECRET = "test-secret-with-enough-length-0123456789";
const who = { uid: "u1", ws: "w1", doc: "d1", sid: "s1" };

describe("live tickets", () => {
    it("round trips and carries who, where and which doc", () => {
        const { ticket } = mintTicket(SECRET, who, 60);
        const p = verifyTicket(SECRET, ticket)!;
        expect(p).toMatchObject({ uid: "u1", ws: "w1", doc: "d1", sid: "s1", v: 1 });
        expect(p.jti).toMatch(/^[0-9a-f]{32}$/);
    });
    it("expires after its lifetime", () => {
        const now = 1_000_000;
        const { ticket } = mintTicket(SECRET, who, 60, now);
        expect(verifyTicket(SECRET, ticket, now + 59_000)).not.toBeNull();
        expect(verifyTicket(SECRET, ticket, now + 61_000)).toBeNull();
    });
    it("rejects a changed payload, a wrong key, a missing secret and junk", () => {
        const { ticket } = mintTicket(SECRET, who, 60);
        const [body, sig] = ticket.split(".");
        const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), uid: "admin" })).toString("base64url");
        expect(verifyTicket(SECRET, `${forged}.${sig}`)).toBeNull();
        expect(verifyTicket("another-secret-another-secret-0000000", ticket)).toBeNull();
        expect(verifyTicket("", ticket)).toBeNull();
        for (const junk of [undefined, null, 5, "", "a", "a.b", "a.b.c", "x".repeat(5000), `${body}.`, `.${sig}`]) expect(verifyTicket(SECRET, junk)).toBeNull();
        expect(() => mintTicket("", who, 60)).toThrow();
    });
    it("the ledger lets a ticket id through once", async () => {
        const ledger = new TicketLedger();
        expect(await ledger.consume("a", Date.now() + 60_000)).toBe(true);
        expect(await ledger.consume("a", Date.now() + 60_000)).toBe(false);
        expect(await ledger.consume("b", Date.now() + 60_000)).toBe(true);
    });
    it("the ledger uses Redis SET NX when it has Redis, and falls back when Redis fails", async () => {
        const seen = new Set<string>();
        const redis = { set: vi.fn(async (k: string, _v: string, _ex: string, _ttl: number, _nx: string) => (seen.has(k) ? null : (seen.add(k), "OK"))) };
        const ledger = new TicketLedger(redis);
        expect(await ledger.consume("j1", Date.now() + 60_000)).toBe(true);
        expect(await ledger.consume("j1", Date.now() + 60_000)).toBe(false);
        const broken = new TicketLedger({ set: async () => { throw new Error("down"); } });
        expect(await broken.consume("j2", Date.now() + 60_000)).toBe(true);
        expect(await broken.consume("j2", Date.now() + 60_000)).toBe(false);
    });
});

describe("relay", () => {
    it("frames survive encode and decode", () => {
        const f = encodeFrame("inst-1", "update", new Uint8Array([1, 2, 3]));
        const d = decodeFrame(f)!;
        expect([d.instanceId, d.kind, Array.from(d.data)]).toEqual(["inst-1", "update", [1, 2, 3]]);
        expect(decodeFrame(new Uint8Array([9, 0]))).toBeNull();
        expect(decodeFrame(new Uint8Array([0]))).toBeNull();
        expect(decodeFrame(new Uint8Array([0, 200, 1]))).toBeNull();
    });
    it("MemoryRelay delivers to the other instances only, per doc", async () => {
        const hub = new MemoryRelayHub();
        const a = new MemoryRelay(hub, "a");
        const b = new MemoryRelay(hub, "b");
        const gotA: string[] = [];
        const gotB: string[] = [];
        const stopA = await a.subscribe("doc1", (k) => gotA.push(k));
        await b.subscribe("doc1", (k, d) => gotB.push(`${k}:${d[0]}`));
        await b.subscribe("doc2", (k) => gotB.push(`other:${k}`));
        await a.publish("doc1", "update", new Uint8Array([7]));
        await new Promise((r) => setTimeout(r, 5));
        expect(gotA).toEqual([]);
        expect(gotB).toEqual(["update:7"]);
        stopA();
        await b.publish("doc1", "awareness", new Uint8Array([1]));
        await new Promise((r) => setTimeout(r, 5));
        expect(gotA).toEqual([]);
    });
    it("RedisRelay publishes a binary frame on the doc channel and ignores its own frames", async () => {
        const published: { channel: string; message: Buffer }[] = [];
        const handlers: Record<string, (...a: any[]) => void> = {};
        const sub = { on: (e: string, h: any) => { handlers[e] = h; }, subscribe: vi.fn(async () => 1), unsubscribe: vi.fn(async () => 1), quit: vi.fn(async () => "OK") };
        const redis = { publish: async (channel: string, message: Buffer) => { published.push({ channel, message }); return 1; }, duplicate: () => sub };
        const relay = new RedisRelay(redis, undefined, "me");
        const got: string[] = [];
        const stop = await relay.subscribe("d9", (k, d) => got.push(`${k}:${d[0]}`));
        expect(sub.subscribe).toHaveBeenCalledWith(relayChannel("d9"));
        await relay.publish("d9", "update", new Uint8Array([5]));
        expect(published[0]!.channel).toBe("docs:y:d9");
        handlers.messageBuffer!(Buffer.from("docs:y:d9"), published[0]!.message); // own frame: ignored
        handlers.messageBuffer!(Buffer.from("docs:y:d9"), encodeFrame("other", "update", new Uint8Array([6])));
        handlers.messageBuffer!(Buffer.from("docs:y:zzz"), encodeFrame("other", "update", new Uint8Array([8])));
        handlers.messageBuffer!(Buffer.from("docs:y:d9"), Buffer.from([1]));
        expect(got).toEqual(["update:6"]);
        stop();
        expect(sub.unsubscribe).toHaveBeenCalled();
        await relay.close();
    });
    it("RedisRelay survives Redis failing", async () => {
        const relay = new RedisRelay({ publish: async () => { throw new Error("down"); }, duplicate: () => ({ on() {}, subscribe: async () => { throw new Error("down"); } }) }, { warn() {} });
        await expect(relay.publish("d", "update", new Uint8Array([1]))).resolves.toBeUndefined();
        await expect(relay.subscribe("d", () => {})).resolves.toBeTypeOf("function");
    });
});

describe("live config", () => {
    it("is on by default and off for false, 0 and off", () => {
        const keep = process.env.DOCS_LIVE_ENABLED;
        try {
            delete process.env.DOCS_LIVE_ENABLED;
            expect(liveConfigFromEnv().enabled).toBe(true);
            for (const v of ["false", "0", "off", "FALSE"]) {
                process.env.DOCS_LIVE_ENABLED = v;
                expect(liveConfigFromEnv().enabled).toBe(false);
            }
        } finally {
            if (keep === undefined) delete process.env.DOCS_LIVE_ENABLED;
            else process.env.DOCS_LIVE_ENABLED = keep;
        }
    });
});
