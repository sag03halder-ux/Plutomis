/**
 * Real-database checks for the webhook intake and the channel identity service (migration 226): endpoints and encrypted secrets, the public
 * route end to end, dedupe, the drain (default processor -> activity_events, retry with back-off, dead, stale claims, disabled endpoints,
 * retention), the Redis lock, and cross-channel identity (scoped ids, merges, conflicts).
 *
 * Skipped unless HOOK_TEST_DATABASE_URL points at a throwaway MariaDB with the schema and migrations applied (incl. 226). The lock test also
 * needs HOOK_TEST_REDIS_URL. It writes rows into workspaces named ws-hook-1 and ws-hook-2: never point it at a real database.
 */
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const DB = process.env.HOOK_TEST_DATABASE_URL;
const REDIS = process.env.HOOK_TEST_REDIS_URL;
const WS1 = "ws-hook-1", WS2 = "ws-hook-2";

describe.skipIf(!DB)("webhook intake on a real database", () => {
    let execute: any, query: any, closePool: any;
    let ep: any, inbox: any, drain: any, processors: any, verifiers: any, plugin: any, ident: any, merge: any, redisClient: any, app: any;
    const sig = (b: string | Buffer, secret: string) => `sha256=${createHmac("sha256", secret).update(b).digest("hex")}`;
    const inboxRows = async (endpointId: string) => query(`SELECT * FROM webhook_intake_inbox WHERE endpoint_id = ? ORDER BY received_at, id`, [endpointId]);

    beforeAll(async () => {
        process.env.DATABASE_URL = DB;
        process.env.WEBHOOK_INTAKE_ENABLED = "true";
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        ep = await import("../services/webhook-intake/endpoints.service.js");
        inbox = await import("../services/webhook-intake/inbox.service.js");
        drain = await import("../services/webhook-intake/drain.service.js");
        processors = await import("../services/webhook-intake/processors.js");
        verifiers = await import("../services/webhook-intake/verifiers.js");
        plugin = await import("../plugins/webhook-drain.js");
        ident = await import("../services/crm/channel-identity.service.js");
        merge = await import("../services/crm/merge.service.js");
        for (const [id, owner] of [[WS1, "u-hook1"], [WS2, "u-hook2"]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        const Fastify = (await import("fastify")).default;
        app = Fastify();
        if (REDIS) {
            const IORedis = (await import("ioredis")).default;
            redisClient = new IORedis(REDIS);
            app.decorate("redis", redisClient);
        }
        await app.register((await import("../routes/webhook-intake/index.js")).default);
        await app.ready();
    });
    afterAll(async () => {
        await app?.close();
        await redisClient?.quit();
        await execute(`DELETE FROM webhook_intake_inbox WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await execute(`DELETE FROM webhook_intake_endpoints WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await execute(`DELETE FROM activity_event_entities WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await execute(`DELETE FROM activity_events WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await closePool?.();
    });

    it("stores the secret and the verify token only as ciphertext, rotates with a grace window", async () => {
        const e = await ep.createIntakeEndpoint({ workspaceId: WS1, provider: "facebook", secret: "app-secret-AAAA", verifyToken: "verify-token-1", label: "Page A" });
        expect(e.provider).toBe("meta");
        expect(e.route_key).toMatch(/^[A-Za-z0-9_-]{32}$/);
        const row = await ep.getEndpoint(WS1, e.id);
        expect(row.secret_enc.startsWith("gpsb.v1.")).toBe(true);
        expect(row.verify_token_enc.startsWith("gpsb.v1.")).toBe(true);
        expect(JSON.stringify(row)).not.toContain("app-secret-AAAA");
        expect(JSON.stringify(row)).not.toContain("verify-token-1");
        expect(await ep.getEndpoint(WS2, e.id)).toBeNull();
        expect(ep.verifyMaterialOf(row).secrets).toEqual(["app-secret-AAAA"]);

        expect(await ep.rotateEndpointSecret(WS1, e.id, "app-secret-BBBB", 3600)).toBe(true);
        const rotated = await ep.getEndpoint(WS1, e.id);
        expect(ep.verifyMaterialOf(rotated).secrets).toEqual(["app-secret-BBBB", "app-secret-AAAA"]);
        expect(ep.verifyMaterialOf(rotated, Date.now() + 2 * 3600_000).secrets).toEqual(["app-secret-BBBB"]);
        expect(await ep.rotateEndpointSecret(WS1, e.id, "app-secret-CCCC", 0)).toBe(true);
        expect(ep.verifyMaterialOf(await ep.getEndpoint(WS1, e.id)).secrets).toEqual(["app-secret-CCCC"]);
        expect(await ep.rotateEndpointSecret(WS2, e.id, "app-secret-DDDD")).toBe(false);
        await expect(ep.createIntakeEndpoint({ workspaceId: WS1, provider: "nope", secret: "app-secret-AAAA" })).rejects.toThrow(/Unknown webhook provider/);
        await expect(ep.createIntakeEndpoint({ workspaceId: WS1, provider: "meta", secret: "short" })).rejects.toThrow(/secret/);
    });

    it("route end to end: signed delivery stored once, retries dedupe, unsigned stores nothing, workspaces are isolated", async () => {
        const e1 = await ep.createIntakeEndpoint({ workspaceId: WS1, provider: "meta", secret: "route-secret-1", verifyToken: "vt-route-1" });
        const e2 = await ep.createIntakeEndpoint({ workspaceId: WS2, provider: "meta", secret: "route-secret-2" });
        const body = JSON.stringify({ object: "page", entry: [{ id: "1", messaging: [{ message: { text: "café ☃" } }] }] });
        const post = (key: string, headers: any) => app.inject({ method: "POST", url: `/api/v1/hooks/meta/${key}`, payload: body, headers: { "content-type": "application/json", ...headers } });

        expect((await post(e1.route_key, { "x-hub-signature-256": sig(body, "route-secret-1") })).statusCode).toBe(200);
        expect((await post(e1.route_key, { "x-hub-signature-256": sig(body, "route-secret-1") })).statusCode).toBe(200);
        const rows = await inboxRows(e1.id);
        expect(rows).toHaveLength(1);
        expect(rows[0].verified).toBe(1);
        expect(rows[0].status).toBe("pending");
        expect(rows[0].workspace_id).toBe(WS1);
        expect(Buffer.compare(rows[0].body, Buffer.from(body))).toBe(0);
        expect(rows[0].body_bytes).toBe(Buffer.byteLength(body));
        expect(JSON.parse(rows[0].headers_json)["x-hub-signature-256"]).toMatch(/^sha256=/);

        // the same bytes signed with workspace 2's secret reach workspace 2's endpoint only; workspace 1's key with that signature is refused
        expect((await post(e1.route_key, { "x-hub-signature-256": sig(body, "route-secret-2") })).statusCode).toBe(401);
        expect((await post(e2.route_key, { "x-hub-signature-256": sig(body, "route-secret-2") })).statusCode).toBe(200);
        expect(await inboxRows(e1.id)).toHaveLength(1);
        expect((await inboxRows(e2.id))[0].workspace_id).toBe(WS2);

        // a disabled endpoint answers 404 and stores nothing
        await ep.setEndpointEnabled(WS2, e2.id, false);
        expect((await post(e2.route_key, { "x-hub-signature-256": sig(body, "route-secret-2") })).statusCode).toBe(404);
        expect(await inboxRows(e2.id)).toHaveLength(1);

        const hs = await app.inject({ method: "GET", url: `/api/v1/hooks/meta/${e1.route_key}?hub.mode=subscribe&hub.verify_token=vt-route-1&hub.challenge=77` });
        expect([hs.statusCode, hs.body]).toEqual([200, "77"]);
    });

    it("concurrent identical deliveries produce exactly one row", async () => {
        const e = await ep.createIntakeEndpoint({ workspaceId: WS1, provider: "x", secret: "x-consumer-secret" });
        const body = JSON.stringify({ for_user_id: "42", direct_message_events: [{ id: "1" }] });
        const h = { "content-type": "application/json", "x-twitter-webhooks-signature": `sha256=${createHmac("sha256", "x-consumer-secret").update(body).digest("base64")}` };
        const res = await Promise.all(Array.from({ length: 8 }, () => app.inject({ method: "POST", url: `/api/v1/hooks/x/${e.route_key}`, payload: body, headers: h })));
        expect(res.every((r: any) => r.statusCode === 200)).toBe(true);
        expect(await inboxRows(e.id)).toHaveLength(1);
    });

    it("drain: the default processor writes webhook.received once, idempotently", async () => {
        const e = await ep.createIntakeEndpoint({ workspaceId: WS1, provider: "meta", secret: "drain-secret-1" });
        const body = JSON.stringify({ object: "instagram", entry: [{ id: "9" }, { id: "10" }] });
        await app.inject({ method: "POST", url: `/api/v1/hooks/meta/${e.route_key}`, payload: body, headers: { "content-type": "application/json", "x-hub-signature-256": sig(body, "drain-secret-1") } });
        const [stored] = await inboxRows(e.id);
        const stats = await drain.drainOnce({ batch: 500 });
        expect(stats.done).toBeGreaterThanOrEqual(1);
        const after = (await inboxRows(e.id))[0];
        expect(after.status).toBe("done");
        expect(after.attempts).toBe(1);
        expect(after.claim_token).toBeNull();
        const events = await query(`SELECT * FROM activity_events WHERE workspace_id = ? AND source_ref = ?`, [WS1, stored.id]);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ action: "webhook.received", actor_type: "system", entity_type: "intake_endpoint", entity_id: e.id, source: "webhook:meta" });
        expect(JSON.parse(events[0].payload_json)).toMatchObject({ provider: "meta", object: "instagram", entries: 2 });
        expect(events[0].payload_json).not.toContain("drain-secret-1");
        // processing the same delivery again (a crash after the processor) writes no second event
        await processors.defaultProcessor({ event: stored, endpoint: await ep.getEndpoint(WS1, e.id), body: null, rawBody: Buffer.alloc(0) });
        expect(await query(`SELECT id FROM activity_events WHERE workspace_id = ? AND source_ref = ?`, [WS1, stored.id])).toHaveLength(1);
    });

    it("drain: a failing processor retries with back-off, then dies at max attempts", async () => {
        verifiers.registerFakeProviderForTests();
        const e = await ep.createIntakeEndpoint({ workspaceId: WS1, provider: "fake", secret: "fake-secret-1" });
        await app.inject({ method: "POST", url: `/api/v1/hooks/fake/${e.route_key}`, payload: "{}", headers: { "content-type": "application/json", "x-fake-signature": "fake-secret-1" } });
        let calls = 0;
        processors.registerProcessor("fake", async () => { calls++; throw new Error("boom " + calls); });
        const t0 = new Date(Date.now() + 5 * 60_000);
        let now = new Date(t0);
        const seen: any[] = [];
        for (let i = 1; i <= 3; i++) {
            const stats = await drain.drainOnce({ now, maxAttempts: 3, batch: 500 });
            const [row] = await inboxRows(e.id);
            seen.push({ i, status: row.status, attempts: row.attempts, error: row.error, next: new Date(row.next_attempt_at).getTime() - now.getTime() });
            expect(stats.claimed).toBeGreaterThanOrEqual(1);
            // before the back-off has passed the row is not claimed again
            const early = await drain.drainOnce({ now: new Date(now.getTime() + 1000), maxAttempts: 3, batch: 500 });
            if (row.status === "pending") expect((await inboxRows(e.id))[0].attempts).toBe(i);
            void early;
            now = new Date(now.getTime() + 2 * 3600_000);
        }
        expect(seen.map((s) => [s.status, s.attempts])).toEqual([["pending", 1], ["pending", 2], ["dead", 3]]);
        expect(seen[0].next).toBeGreaterThanOrEqual(24_000);
        expect(seen[0].next).toBeLessThanOrEqual(36_000);
        expect(seen[1].next).toBeGreaterThanOrEqual(48_000);
        expect(seen[2].error).toBe("boom 3");
        // a dead row is never claimed again
        await drain.drainOnce({ now: new Date(now.getTime() + 86400_000), maxAttempts: 3, batch: 500 });
        expect((await inboxRows(e.id))[0].attempts).toBe(3);
        expect(calls).toBe(3);
        processors.unregisterProcessorForTests("fake");
    });

    it("claims: concurrent drains never share a row, a stale claim is taken over, unverified rows are never processed", async () => {
        const e = await ep.createIntakeEndpoint({ workspaceId: WS2, provider: "generic", secret: "generic-secret-1" });
        const ids: string[] = [];
        for (let i = 0; i < 12; i++) {
            const r = await inbox.storeVerifiedDelivery({ endpoint: e.endpoint ?? { id: e.id, workspace_id: WS2, provider: "generic" }, dedupeKey: `id:c${i}`, rawBody: Buffer.from(`{"i":${i}}`), headers: {}, contentType: null, sourceIp: null });
            ids.push(r.id);
        }
        expect((await inbox.storeVerifiedDelivery({ endpoint: { id: e.id, workspace_id: WS2, provider: "generic" }, dedupeKey: "id:c0", rawBody: Buffer.from("{}"), headers: {}, contentType: null, sourceIp: null })).duplicate).toBe(true);
        await execute(`UPDATE webhook_intake_inbox SET verified = 0 WHERE id = ?`, [ids[11]]);
        const far = new Date(Date.now() + 60_000);
        const [a, b] = await Promise.all([inbox.claimBatch(8, 300, far), inbox.claimBatch(8, 300, far)]);
        const mine = (rows: any[]) => rows.filter((r) => ids.includes(r.id)).map((r) => r.id);
        const sa = mine(a), sb = mine(b);
        expect(sa.filter((x) => sb.includes(x))).toEqual([]);
        expect(new Set([...sa, ...sb]).size).toBe(sa.length + sb.length);
        expect([...sa, ...sb]).not.toContain(ids[11]);
        // the crashed worker: claimed long ago, taken over by the next claim. Taking a row over is not an attempt (only starting it is)
        const stale = sa[0]!;
        await execute(`UPDATE webhook_intake_inbox SET claimed_at = ? WHERE id = ?`, [new Date(Date.now() - 3600_000), stale]);
        const re = await inbox.claimBatch(500, 300, new Date());
        expect(re.map((r: any) => r.id)).toContain(stale);
        expect(re.find((r: any) => r.id === stale).attempts).toBe(0);
        await execute(`DELETE FROM webhook_intake_inbox WHERE endpoint_id = ?`, [e.id]);
    });

    it("drain: a row reclaimed more often than allowed goes dead without calling the processor; a hung processor is cut off", async () => {
        const e = await ep.createIntakeEndpoint({ workspaceId: WS2, provider: "generic", secret: "generic-secret-5" });
        const r = await inbox.storeVerifiedDelivery({ endpoint: { id: e.id, workspace_id: WS2, provider: "generic" }, dedupeKey: "id:stall", rawBody: Buffer.from("{}"), headers: {}, contentType: null, sourceIp: null });
        let calls = 0;
        processors.registerProcessor("generic", async () => { calls++; });
        // every earlier worker died on it: claimed long ago, already at the maximum number of attempts
        await execute(`UPDATE webhook_intake_inbox SET status = 'processing', attempts = 3, claim_token = 'dead-worker', claimed_at = ? WHERE id = ?`, [new Date(Date.now() - 3600_000), r.id]);
        const stats = await drain.drainOnce({ maxAttempts: 3, batch: 500 });
        expect(stats.dead).toBeGreaterThanOrEqual(1);
        const [row] = await inboxRows(e.id);
        expect([row.status, row.attempts, calls]).toEqual(["dead", 3, 0]);
        expect(row.error).toMatch(/abandoned/);

        // a processor that never resolves does not stall the drain: it fails and goes back for a retry
        const h = await inbox.storeVerifiedDelivery({ endpoint: { id: e.id, workspace_id: WS2, provider: "generic" }, dedupeKey: "id:hang", rawBody: Buffer.from("{}"), headers: {}, contentType: null, sourceIp: null });
        processors.registerProcessor("generic", () => new Promise(() => undefined));
        const hung = await drain.drainOnce({ now: new Date(Date.now() + 60_000), processorTimeoutMs: 100, batch: 500 });
        expect(hung.retried).toBeGreaterThanOrEqual(1);
        const hungRow = (await query(`SELECT status, error FROM webhook_intake_inbox WHERE id = ?`, [h.id]))[0];
        expect(hungRow.status).toBe("pending");
        expect(hungRow.error).toMatch(/timed out/);
        processors.unregisterProcessorForTests("generic");
    });

    it("a crash on one row does not kill the rest of its claimed batch: the attempt is charged to the row that started", async () => {
        const e = await ep.createIntakeEndpoint({ workspaceId: WS2, provider: "generic", secret: "generic-secret-6" });
        const mk = async (key: string, i: number) => (await inbox.storeVerifiedDelivery({ endpoint: { id: e.id, workspace_id: WS2, provider: "generic" }, dedupeKey: key, rawBody: Buffer.from("{}"), headers: {}, contentType: null, sourceIp: null, receivedAt: new Date(Date.now() - 600_000 + i) })).id;
        const poison = await mk("id:poison", 0);
        const innocents = [await mk("id:n1", 1), await mk("id:n2", 2), await mk("id:n3", 3), await mk("id:n4", 4)];
        const MAX = 3;
        // the process dies while processing the poison row, three times in a row: claim the batch, start the poison row, never finish
        for (let cycle = 0; cycle < MAX; cycle++) {
            const future = new Date(Date.now() + 2 * 3600_000 * (cycle + 1));
            const batch = await inbox.claimBatch(5, 300, future);
            const mine = batch.filter((r: any) => [poison, ...innocents].includes(r.id));
            expect(mine).toHaveLength(5);
            expect(mine[0].id).toBe(poison);
            expect(await inbox.startAttempt(mine[0], new Date(future.getTime() + 1))).toBe(true);
            // (process gone: nothing else happens, the claims go stale)
        }
        const mid = await query(`SELECT id, attempts, status FROM webhook_intake_inbox WHERE endpoint_id = ?`, [e.id]);
        expect(mid.find((r: any) => r.id === poison).attempts).toBe(MAX);
        for (const id of innocents) expect(mid.find((r: any) => r.id === id).attempts).toBe(0);
        // the next drain: the poison row is abandoned (dead) and every innocent row is processed normally
        const ran: string[] = [];
        processors.registerProcessor("generic", async ({ event }: any) => { ran.push(event.id); });
        const stats = await drain.drainOnce({ now: new Date(Date.now() + 20 * 3600_000), maxAttempts: MAX, batch: 500 });
        expect(stats.dead).toBeGreaterThanOrEqual(1);
        const after = await query(`SELECT id, status, error FROM webhook_intake_inbox WHERE endpoint_id = ?`, [e.id]);
        expect(after.find((r: any) => r.id === poison)).toMatchObject({ status: "dead" });
        expect(after.find((r: any) => r.id === poison).error).toMatch(/abandoned/);
        for (const id of innocents) expect(after.find((r: any) => r.id === id).status).toBe("done");
        const ours = ran.filter((id) => [poison, ...innocents].includes(id));
        expect(ours.filter((id) => id === poison)).toHaveLength(0);
        expect(ours.sort()).toEqual([...innocents].sort());
        processors.unregisterProcessorForTests("generic");
    });

    it("a batch that outlives its lease never runs a row twice: the later rows' claims are lost to the second drain", async () => {
        const e = await ep.createIntakeEndpoint({ workspaceId: WS2, provider: "generic", secret: "generic-secret-7" });
        const ids: string[] = [];
        for (let i = 0; i < 10; i++) {
            ids.push((await inbox.storeVerifiedDelivery({ endpoint: { id: e.id, workspace_id: WS2, provider: "generic" }, dedupeKey: `id:slow${i}`, rawBody: Buffer.from("{}"), headers: {}, contentType: null, sourceIp: null, receivedAt: new Date(Date.now() - 300_000 + i) })).id);
        }
        const runs = new Map<string, number>();
        processors.registerProcessor("generic", async ({ event }: any) => {
            runs.set(event.id, (runs.get(event.id) ?? 0) + 1);
            await new Promise((r) => setTimeout(r, 150));
        });
        // lease 1 s, 10 rows of 150 ms: the first drain needs about 1.5 s, a second one starts at 1.2 s
        const first = drain.drainOnce({ leaseSeconds: 1, batch: 10, processorTimeoutMs: 5000 });
        await new Promise((r) => setTimeout(r, 1200));
        const second = drain.drainOnce({ leaseSeconds: 1, batch: 10, processorTimeoutMs: 5000 });
        const [a, b] = await Promise.all([first, second]);
        const mine = ids.map((id) => runs.get(id) ?? 0);
        expect(mine.every((n) => n === 1)).toBe(true);
        expect(mine.reduce((x, y) => x + y, 0)).toBe(10);
        expect(a.lost).toBeGreaterThanOrEqual(1);
        expect(a.done + b.done).toBe(10);
        const rows = await inboxRows(e.id);
        expect(rows.every((r: any) => r.status === "done" && r.attempts === 1)).toBe(true);
        processors.unregisterProcessorForTests("generic");
    }, 20_000);

    it("drain: a delivery for a disabled endpoint is skipped, not retried", async () => {
        const e = await ep.createIntakeEndpoint({ workspaceId: WS2, provider: "generic", secret: "generic-secret-2" });
        await inbox.storeVerifiedDelivery({ endpoint: { id: e.id, workspace_id: WS2, provider: "generic" }, dedupeKey: "id:s1", rawBody: Buffer.from("{}"), headers: {}, contentType: null, sourceIp: null });
        await ep.setEndpointEnabled(WS2, e.id, false);
        await drain.drainOnce({ now: new Date(Date.now() + 60_000), batch: 500 });
        const [row] = await inboxRows(e.id);
        expect([row.status, row.error]).toEqual(["skipped", "endpoint_disabled"]);
    });

    it("retention purge deletes only finished rows older than the cutoff", async () => {
        const e = await ep.createIntakeEndpoint({ workspaceId: WS2, provider: "generic", secret: "generic-secret-3" });
        const mk = async (key: string, status: string, ageDays: number) => {
            const r = await inbox.storeVerifiedDelivery({ endpoint: { id: e.id, workspace_id: WS2, provider: "generic" }, dedupeKey: key, rawBody: Buffer.from("{}"), headers: {}, contentType: null, sourceIp: null, receivedAt: new Date(Date.now() - ageDays * 86400_000) });
            const terminal = ["done", "dead", "skipped"].includes(status);
            // finished the same day it arrived, unless the test says otherwise
            await execute(`UPDATE webhook_intake_inbox SET status = ?, processed_at = ? WHERE id = ?`, [status, terminal ? new Date(Date.now() - ageDays * 86400_000) : null, r.id]);
            return r.id;
        };
        await mk("id:old-done", "done", 30); await mk("id:old-dead", "dead", 30); await mk("id:old-skipped", "skipped", 30);
        await mk("id:old-pending", "pending", 30); await mk("id:old-proc", "processing", 30); await mk("id:new-done", "done", 1);
        // a delivery that waited 30 days for its turn and finished an hour ago is NOT purged: retention counts from the final state
        const late = await mk("id:late-done", "done", 30);
        await execute(`UPDATE webhook_intake_inbox SET processed_at = ? WHERE id = ?`, [new Date(Date.now() - 3600_000), late]);
        const n = await inbox.purgeFinished(14);
        expect(n).toBeGreaterThanOrEqual(3);
        expect((await inboxRows(e.id)).map((r: any) => r.dedupe_key).sort()).toEqual(["id:late-done", "id:new-done", "id:old-pending", "id:old-proc"]);
    });

    it.skipIf(!REDIS)("drain lock: one instance holds it, the other skips, and the release is by token", async () => {
        const state = { lastPurgeAt: Date.now() };
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        processors.registerProcessor("slow", async () => { await gate; });
        const e = await ep.createIntakeEndpoint({ workspaceId: WS1, provider: "generic", secret: "generic-secret-4" });
        await execute(`UPDATE webhook_intake_endpoints SET provider = 'slow' WHERE id = ?`, [e.id]);
        await inbox.storeVerifiedDelivery({ endpoint: { id: e.id, workspace_id: WS1, provider: "slow" }, dedupeKey: "id:lock", rawBody: Buffer.from("{}"), headers: {}, contentType: null, sourceIp: null });
        const log = { info() {}, warn() {}, error() {} };
        await redisClient.del("webhook-intake:drain:lock");
        const first = plugin.drainTick(redisClient, log, state);
        await new Promise((r) => setTimeout(r, 300));
        expect(await plugin.drainTick(redisClient, log, state)).toBe(false);
        // someone else's token must not release it
        const held = await redisClient.get("webhook-intake:drain:lock");
        expect(held).toBeTruthy();
        release();
        expect(await first).toBe(true);
        expect(await redisClient.get("webhook-intake:drain:lock")).toBeNull();
        expect(await plugin.drainTick(redisClient, log, state)).toBe(true);
        processors.unregisterProcessorForTests("slow");
    });
});

describe.skipIf(!DB)("cross-channel identity on a real database", () => {
    let execute: any, query: any, closePool: any, ident: any, identity: any, merge: any;
    const admin = { workspaceId: WS1, userId: "u-hook1", role: "admin" };
    beforeAll(async () => {
        process.env.DATABASE_URL = DB;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        ident = await import("../services/crm/channel-identity.service.js");
        identity = await import("../services/crm/identity.service.js");
        merge = await import("../services/crm/merge.service.js");
        for (const [id, owner] of [[WS1, "u-hook1"], [WS2, "u-hook2"]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, 'u-hook1', 'admin', 'api')`, [WS1]);
    });
    afterAll(async () => {
        await execute(`DELETE FROM person_identifiers WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await execute(`DELETE FROM people WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await closePool?.();
    });

    it("finds or creates one person for every channel's identifier and stores each normalised", async () => {
        const a = await ident.resolveChannelPerson(WS1, [
            { kind: "facebook_psid", scope: "1001", value: "55" },
            { kind: "x_handle", value: "@Jane_Doe" },
            { kind: "reddit_username", value: "u/JaneDoe" },
            { kind: "phone", value: "14155550123", assume_e164: true },
            { kind: "email", value: "Jane@Acme.com" },
            { kind: "bogus", value: "zzz" },
        ], { profile: { full_name: "Jane" }, source: "messenger" });
        expect(a.created).toBe(true);
        expect(a.invalid_inputs).toBe(1);
        const kinds = await query(`SELECT kind, value_norm FROM person_identifiers WHERE workspace_id = ? AND person_id = ? ORDER BY kind`, [WS1, a.person_id]);
        expect(kinds.map((r: any) => `${r.kind}=${r.value_norm}`).sort()).toEqual([
            "email=jane@acme.com", "facebook_psid=1001:55", "phone=+14155550123", "reddit_username=janedoe", "x_handle=jane_doe",
        ]);
        // each channel finds her again
        for (const input of [
            { kind: "facebook_psid", scope: 1001, value: 55 }, { kind: "x_handle", value: "https://x.com/jane_doe" }, { kind: "reddit_username", value: "/u/janedoe" },
            { kind: "phone", value: "+1 (415) 555-0123" }, { kind: "email", value: "jane@ACME.com" },
        ]) expect(await ident.findPersonByChannelIdentifier(WS1, input)).toBe(a.person_id);
        const again = await ident.resolveChannelPerson(WS1, [{ kind: "x_handle", value: "jane_doe" }, { kind: "instagram_id", scope: "17841", value: "3" }]);
        expect(again).toMatchObject({ person_id: a.person_id, created: false, identifiers_attached: 1 });
        expect(await ident.resolveChannelPerson(WS1, [{ kind: "bogus" as any, value: "x" }])).toBeNull();
        // other workspaces never see her
        expect(await ident.findPersonByChannelIdentifier(WS2, { kind: "x_handle", value: "jane_doe" })).toBeNull();
    });

    it("scoped ids: the same id on two pages is two people", async () => {
        const p1 = await ident.resolveChannelPerson(WS1, [{ kind: "facebook_psid", scope: "2001", value: "777" }]);
        const p2 = await ident.resolveChannelPerson(WS1, [{ kind: "facebook_psid", scope: "2002", value: "777" }]);
        expect(p1.person_id).not.toBe(p2.person_id);
        expect(await ident.findPersonByChannelIdentifier(WS1, { kind: "facebook_psid", scope: "2001", value: "777" })).toBe(p1.person_id);
        // and the same id on an Instagram account is a third identifier kind entirely
        const p3 = await ident.resolveChannelPerson(WS1, [{ kind: "instagram_id", scope: "2001", value: "777" }]);
        expect(p3.person_id).not.toBe(p1.person_id);
    });

    it("attach: idempotent, conflict when another person owns it, never moves it", async () => {
        const a = await ident.resolveChannelPerson(WS1, [{ kind: "email", value: "attach.a@example.com" }]);
        const b = await ident.resolveChannelPerson(WS1, [{ kind: "email", value: "attach.b@example.com" }]);
        expect(await ident.attachChannelIdentifier(WS1, a.person_id, { kind: "x_user_id", value: "9001" })).toEqual({ status: "attached", person_id: a.person_id });
        expect(await ident.attachChannelIdentifier(WS1, a.person_id, { kind: "x_user_id", value: "9001" })).toEqual({ status: "already_attached", person_id: a.person_id });
        expect(await ident.attachChannelIdentifier(WS1, b.person_id, { kind: "x_user_id", value: "9001" })).toEqual({ status: "conflict", person_id: b.person_id, owner_person_id: a.person_id });
        expect(await ident.findPersonByChannelIdentifier(WS1, { kind: "x_user_id", value: "9001" })).toBe(a.person_id);
        expect((await ident.attachChannelIdentifier(WS1, a.person_id, { kind: "x_handle", value: "no spaces allowed" })).status).toBe("invalid");
        expect((await ident.attachChannelIdentifier(WS1, "00000000-0000-4000-8000-0000000000ff", { kind: "x_user_id", value: "1" })).status).toBe("person_not_found");
        // a person of another workspace is not found either
        const other = await ident.resolveChannelPerson(WS2, [{ kind: "email", value: "attach.other@example.com" }]);
        expect((await ident.attachChannelIdentifier(WS1, other.person_id, { kind: "x_user_id", value: "2" })).status).toBe("person_not_found");
    });

    it("merges: a merged person resolves to the survivor, attach lands on the survivor", async () => {
        const keep = await ident.resolveChannelPerson(WS1, [{ kind: "email", value: "merge.keep@example.com" }, { kind: "x_handle", value: "keep_me" }]);
        const gone = await ident.resolveChannelPerson(WS1, [{ kind: "email", value: "merge.gone@example.com" }, { kind: "facebook_psid", scope: "3001", value: "88" }]);
        await merge.applyMerge(admin, keep.person_id, gone.person_id);
        expect(await ident.findPersonByChannelIdentifier(WS1, { kind: "facebook_psid", scope: "3001", value: "88" })).toBe(keep.person_id);
        const viaGone = await ident.attachChannelIdentifier(WS1, gone.person_id, { kind: "reddit_username", value: "merged_user" });
        expect(viaGone).toEqual({ status: "attached", person_id: keep.person_id });
        const r = await ident.resolveChannelPerson(WS1, [{ kind: "facebook_psid", scope: "3001", value: "88" }]);
        expect(r).toMatchObject({ person_id: keep.person_id, created: false });
    });

    it("concurrent resolves of the same channel id end with one person", async () => {
        const res = await Promise.all(Array.from({ length: 6 }, () => ident.resolveChannelPerson(WS1, [{ kind: "instagram_id", scope: "4001", value: "12" }])));
        expect(new Set(res.map((r: any) => r.person_id)).size).toBe(1);
        expect(res.filter((r: any) => r.created)).toHaveLength(1);
    });
});
