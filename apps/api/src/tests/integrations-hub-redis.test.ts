/**
 * Rate limiter and sweep lock against a real Redis. Skipped unless HUB_TEST_REDIS_URL points at a THROWAWAY Redis
 * (for example redis://127.0.0.1:26398); it uses a unique key prefix per run and flushes nothing else.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.HUB_TEST_REDIS_URL;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!URL_)("integrations hub on a real Redis", () => {
    let redis: any, RateLimiter: any, RateLimitedError: any, sweepMod: any, createLimiterRedis: any, limiterRedisOptions: any, IORedisCtor: any;
    const prefix = `t${randomUUID().slice(0, 8)}`;
    let n = 0; // a fresh key space per limiter: the provider windows are shared by design
    // timeoutMs is generous so a loaded CI machine never reads a slow answer as "Redis is down"; the outage tests set their own
    const limiter = (limits: any, extra: any = {}) => new RateLimiter({ redis, prefix: `${prefix}${n++}`, getLimits: (p: string) => (p === "prov" ? limits : null), timeoutMs: 5000, ...extra });
    const sec = (limit: number) => ({ name: "1s", windowMs: 1000, limit });

    beforeAll(async () => {
        const IORedis = (await import("ioredis")).default;
        redis = new IORedis(URL_!, { maxRetriesPerRequest: null });
        ({ RateLimiter, RateLimitedError, createLimiterRedis, limiterRedisOptions } = await import("../services/integrations/rate-limiter.js"));
        IORedisCtor = IORedis;
        sweepMod = await import("../services/integrations/health-sweep.js");
        process.env.INTEGRATIONS_REDIS_PREFIX = prefix;
    });
    afterAll(async () => {
        const keys = await redis.keys(`*${prefix}*`);
        if (keys.length) await redis.del(...keys);
        delete process.env.INTEGRATIONS_REDIS_PREFIX;
        await redis.quit();
    });

    it("grants up to the account limit per window and then tells the caller how long to wait", async () => {
        const l = limiter({ provider: [sec(100)], account: [sec(3)] });
        const id = randomUUID();
        for (let i = 0; i < 3; i++) expect((await l.tryAcquire("prov", id)).allowed).toBe(true);
        const denied = await l.tryAcquire("prov", id);
        expect(denied).toMatchObject({ allowed: false, reason: "account:1s" });
        expect(denied.retryAfterMs).toBeGreaterThan(0);
        expect(denied.retryAfterMs).toBeLessThanOrEqual(1000);
        await sleep(denied.retryAfterMs + 1100);
        expect((await l.tryAcquire("prov", id)).allowed).toBe(true);
    });

    it("accounts are independent, the provider windows are shared by all accounts", async () => {
        const l = limiter({ provider: [sec(4)], account: [sec(3)] });
        const a = randomUUID(), b = randomUUID();
        for (let i = 0; i < 3; i++) expect((await l.tryAcquire("prov", a)).allowed).toBe(true);
        expect((await l.tryAcquire("prov", a)).reason).toBe("account:1s");
        expect((await l.tryAcquire("prov", b)).allowed).toBe(true); // b has its own budget, uses the 4th provider permit
        const r = await l.tryAcquire("prov", b);
        expect(r).toMatchObject({ allowed: false, reason: "provider:1s" }); // the shared provider window is exhausted
    });

    it("is all or nothing across windows: a denied call consumes no permit anywhere", async () => {
        const l = limiter({ provider: [sec(100)], account: [sec(2), { name: "1d", windowMs: 86_400_000, limit: 3 }] });
        const id = randomUUID();
        expect((await l.tryAcquire("prov", id)).allowed).toBe(true);
        expect((await l.tryAcquire("prov", id)).allowed).toBe(true);
        expect((await l.tryAcquire("prov", id)).allowed).toBe(false); // per-second window full; the day window must NOT have counted this call
        await sleep(2100);
        expect((await l.tryAcquire("prov", id)).allowed).toBe(true); // 3rd of the day
        await sleep(1100);
        const day = await l.tryAcquire("prov", id);
        expect(day).toMatchObject({ allowed: false, reason: "account:1d" });
        expect(day.retryAfterMs).toBeGreaterThan(3600_000);
    });

    it("never over-grants under concurrency", async () => {
        const l = limiter({ provider: [sec(1000)], account: [{ name: "10s", windowMs: 10_000, limit: 7 }] });
        const id = randomUUID();
        const results = await Promise.all(Array.from({ length: 40 }, () => l.tryAcquire("prov", id)));
        expect(results.filter((r: any) => r.allowed)).toHaveLength(7);
    });

    it("acquire waits for room within maxWaitMs and throws when it cannot", async () => {
        const l = limiter({ provider: [sec(100)], account: [sec(1)] });
        const id = randomUUID();
        await l.acquire("prov", id);
        const t0 = Date.now();
        await l.acquire("prov", id, { maxWaitMs: 3000 });
        expect(Date.now() - t0).toBeGreaterThan(200);
        const l2 = limiter({ provider: [sec(100)], account: [{ name: "1h", windowMs: 3600_000, limit: 1 }] });
        const id2 = randomUUID();
        await l2.acquire("prov", id2);
        await expect(l2.acquire("prov", id2, { maxWaitMs: 500 })).rejects.toBeInstanceOf(RateLimitedError);
    });

    it("penalize blocks the account for Retry-After, grows without it, and never shortens a longer block", async () => {
        const l = limiter({ provider: [sec(100)], account: [sec(100)] });
        const a = randomUUID(), b = randomUUID();
        const p = await l.penalize("prov", a, { retryAfterMs: 5000 });
        expect(p.blockedMs).toBeGreaterThan(4000);
        const denied = await l.tryAcquire("prov", a);
        expect(denied).toMatchObject({ allowed: false, reason: "account_blocked" });
        expect(denied.retryAfterMs).toBeGreaterThan(3000);
        expect((await l.tryAcquire("prov", b)).allowed).toBe(true); // another account is untouched
        const shorter = await l.penalize("prov", a, { retryAfterMs: 100 });
        expect(shorter.blockedMs).toBeGreaterThan(3000);
        // no Retry-After: exponential, 1 s then 2 s then 4 s
        const c = randomUUID();
        const s1 = (await l.penalize("prov", c)).blockedMs;
        const s2 = (await l.penalize("prov", c)).blockedMs;
        const s3 = (await l.penalize("prov", c)).blockedMs;
        expect(s1).toBeLessThanOrEqual(1000);
        expect(s2).toBeGreaterThan(1000);
        expect(s3).toBeGreaterThan(2000);
        // provider scope blocks every account
        await l.penalize("prov", null, { retryAfterMs: 3000 });
        expect(await l.tryAcquire("prov", b)).toMatchObject({ allowed: false, reason: "provider_blocked" });
    });


    it("is EXACT: no span of one window length holds more than the limit, even for a burst on each side of a boundary", async () => {
        const limit = 10, windowMs = 2000;
        const l = limiter({ provider: [{ name: "big", windowMs: 60_000, limit: 1000 }], account: [{ name: "2s", windowMs, limit }] });
        const id = randomUUID();
        const grants: number[] = [];
        const burst = async () => {
            const rs = await Promise.all(Array.from({ length: 15 }, () => l.tryAcquire("prov", id)));
            for (const r of rs) if (r.allowed) grants.push(r.serverTimeMs);
            return rs.filter((r: any) => r.allowed).length;
        };
        expect(await burst()).toBe(10); // the reported scenario: a full burst ...
        await sleep(1000);
        expect(await burst()).toBe(0); // ... then a second burst one second later must get nothing (the old weighted counter granted 8 here)
        await sleep(1100);
        expect(await burst()).toBe(10); // the first burst has aged out
        // steady hammering across several boundaries
        const end = Date.now() + 4500;
        while (Date.now() < end) { const r = await l.tryAcquire("prov", id); if (r.allowed) grants.push(r.serverTimeMs); await sleep(15); }
        grants.sort((a, b) => a - b);
        for (let i = 0; i < grants.length; i++) {
            const inSpan = grants.filter((t) => t >= grants[i] && t < grants[i] + windowMs).length;
            expect(inSpan, `span starting at grant ${i}`).toBeLessThanOrEqual(limit);
        }
        expect(grants.length).toBeGreaterThan(20);
    });

    it("the retry hint is the time until the call fits, and waiting that long is enough", async () => {
        const l = limiter({ provider: [sec(100)], account: [{ name: "1500ms", windowMs: 1500, limit: 2 }] });
        const id = randomUUID();
        const first = await l.tryAcquire("prov", id);
        expect(first.allowed).toBe(true);
        await sleep(400);
        expect((await l.tryAcquire("prov", id)).allowed).toBe(true);
        const denied = await l.tryAcquire("prov", id);
        expect(denied.allowed).toBe(false);
        // exact on the Redis clock: the first permit frees one window after it was granted
        expect(denied.retryAfterMs).toBe(first.serverTimeMs + 1500 - denied.serverTimeMs);
        await sleep(denied.retryAfterMs + 20);
        expect((await l.tryAcquire("prov", id)).allowed).toBe(true);
    });

    it("strike counters cannot collide with the block key of a connection named like one", async () => {
        const l = limiter({ provider: [sec(100)], account: [sec(100)] });
        await l.penalize("prov", "strikes", { retryAfterMs: 60_000 });
        const providerBlock = await l.penalize("prov", null); // first strike of the provider: about 1 s
        expect(providerBlock.blockedMs).toBeLessThanOrEqual(1000);
        const acct = await l.tryAcquire("prov", "strikes");
        expect(acct).toMatchObject({ allowed: false, reason: "account_blocked" });
        expect(acct.retryAfterMs).toBeGreaterThan(50_000);
        expect(acct.retryAfterMs).toBeLessThanOrEqual(60_000);
    });

    it("uses a dedicated fail-fast connection: an outage queues nothing and no permit is spent on reconnect", async () => {
        const net = await import("node:net");
        const target = new URL(URL_!);
        const sockets = new Set<any>();
        // One listener for the whole test (no close and re-listen on a port another process could take): an outage is a flag that
        // refuses new connections at once and drops the open ones, like a Redis that is down.
        let down = false;
        const proxy = net.createServer((c) => {
            if (down) { c.destroy(); return; }
            const u = net.connect(Number(target.port), target.hostname);
            sockets.add(c); sockets.add(u);
            c.pipe(u); u.pipe(c);
            for (const x of [c, u]) { x.on("error", () => undefined); x.on("close", () => { c.destroy(); u.destroy(); sockets.delete(c); sockets.delete(u); }); }
        });
        await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
        const port = (proxy.address() as any).port;
        const base = new IORedisCtor({ host: "127.0.0.1", port, lazyConnect: true });
        base.on("error", () => undefined);
        const conn = createLimiterRedis(base, 300);
        expect(limiterRedisOptions(300)).toMatchObject({ enableOfflineQueue: false, maxRetriesPerRequest: 0, autoResendUnfulfilledCommands: false, commandTimeout: 300 });
        const l = new RateLimiter({ redis: conn, prefix: `${prefix}proxy`, timeoutMs: 300, unavailableRetryMs: 50, getLimits: () => ({ provider: [sec(100)], account: [{ name: "1h", windowMs: 3600_000, limit: 3 }] }) }); // an hour: nothing ages out however slow the machine
        const id = randomUUID();
        try {
            for (let i = 0; i < 50 && !(await l.tryAcquire("prov", id)).allowed; i++) await sleep(100); // first grant once the connection is up
            // outage: every open connection is dropped and new ones are refused
            down = true;
            for (const x of [...sockets]) x.destroy();
            await sleep(200);
            const t0 = Date.now();
            const during = await Promise.all(Array.from({ length: 21 }, () => l.tryAcquire("prov", id)));
            expect(Date.now() - t0).toBeLessThan(2000);
            expect(during.every((r: any) => !r.allowed && r.degraded)).toBe(true);
            // Redis comes back
            down = false;
            let granted = 0;
            for (let i = 0; i < 80 && granted === 0; i++) { if ((await l.tryAcquire("prov", id)).allowed) granted += 1; else await sleep(100); }
            expect(granted).toBe(1);
            // the window holds the first grant and this one: none of the 21 outage calls ran later
            const keys = await redis.keys(`*${prefix}proxy*:a:*`);
            expect(keys).toHaveLength(1);
            expect(await redis.zcard(keys[0])).toBe(2);
            expect((await l.tryAcquire("prov", id)).allowed).toBe(true); // 3rd of 3
            expect((await l.tryAcquire("prov", id)).allowed).toBe(false);
        } finally {
            conn.disconnect(); base.disconnect();
            const closed = new Promise<void>((r) => proxy.close(() => r())); // close() waits for open sockets, so drop them first
            for (const x of [...sockets]) x.destroy();
            await closed;
        }
    });

    it("the plugin gives the limiter its own connection and closes it with the app", async () => {
        process.env.INTEGRATIONS_HUB_ENABLED = "true";
        delete process.env.INTEGRATIONS_HEALTH_SWEEP;
        const Fastify = (await import("fastify")).default;
        const plugin = (await import("../plugins/integrations-hub.js")).default;
        const { getRateLimiter } = await import("../services/integrations/rate-limiter.js");
        const { registerAdapter, resetAdaptersForTests } = await import("../services/integrations/adapter.js");
        const { createFakeAdapter } = await import("../services/integrations/fake-adapter.js");
        const app = Fastify({ logger: false });
        app.decorate("redis", redis);
        app.decorate("authenticate", async () => undefined);
        registerAdapter(createFakeAdapter("fake"));
        try {
            await app.register(plugin);
            await app.ready();
            const l = getRateLimiter();
            expect(l).not.toBeNull();
            const id = randomUUID();
            let r = await l!.tryAcquire("fake", id);
            for (let i = 0; i < 30 && !r.allowed; i++) { await sleep(50); r = await l!.tryAcquire("fake", id); } // the dedicated connection connects asynchronously
            expect(r.allowed).toBe(true);
            expect(String(await redis.client("LIST"))).toContain("name=integrations-limiter");
        } finally {
            await app.close();
            resetAdaptersForTests();
            delete process.env.INTEGRATIONS_HUB_ENABLED;
        }
        expect(getRateLimiter()).toBeNull();
        await sleep(200);
        expect(String(await redis.client("LIST"))).not.toContain("name=integrations-limiter");
    });

    it("the sweep lock admits one holder at a time and releases only its own lock", async () => {
        let inside = 0, maxInside = 0;
        const job = async () => { inside++; maxInside = Math.max(maxInside, inside); await sleep(300); inside--; return "ran"; };
        const results = await Promise.all(Array.from({ length: 5 }, () => sweepMod.withSweepLock(redis, 5000, job)));
        expect(results.filter((r: any) => r === "ran")).toHaveLength(1);
        expect(maxInside).toBe(1);
        expect(await redis.get(sweepMod.SWEEP_LOCK_KEY())).toBeNull(); // released
        // a holder whose lock expired does not delete the next holder's lock
        let second: Promise<any> | null = null;
        await sweepMod.withSweepLock(redis, 100, async () => {
            await sleep(250);
            second = sweepMod.withSweepLock(redis, 5000, async () => { await sleep(400); return "second"; });
            await sleep(50);
        });
        expect(await redis.get(sweepMod.SWEEP_LOCK_KEY())).not.toBeNull(); // the first holder's release left the second lock alone
        expect(await second).toBe("second");
    });

    it("fails closed when the Redis connection is gone", async () => {
        const IORedis = (await import("ioredis")).default;
        const dead = new IORedis({ host: "127.0.0.1", port: 1, maxRetriesPerRequest: null, retryStrategy: () => 200, lazyConnect: true });
        dead.on("error", () => undefined);
        const l = new RateLimiter({ redis: dead, prefix, getLimits: () => ({ provider: [sec(5)], account: [sec(5)] }), timeoutMs: 150, unavailableRetryMs: 777 });
        expect(await l.tryAcquire("prov", "c1")).toMatchObject({ allowed: false, degraded: true, retryAfterMs: 777 });
        dead.disconnect();
    });
});
