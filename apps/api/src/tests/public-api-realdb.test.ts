/**
 * Real-database checks for workspace API keys, the public API v1 and outbound webhooks (migration 220).
 *
 * Skipped unless PUBLIC_API_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and every migration applied (node infra/database/migrate.mjs).
 * It writes rows into workspaces named ws-A and ws-B: never point it at a real database (and never at the shared dev or move databases).
 */
import assert from "node:assert/strict";
import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.PUBLIC_API_TEST_DATABASE_URL;
const LOOSE = { guard: () => true, defaultPortsOnly: false };

describe.skipIf(!URL_)("public API and webhooks on a real database", () => {
    let app: any, execute: any, query: any, closePool: any;
    let keysSvc: any, endpointsSvc: any, dispatcher: any, signing: any, activity: any;
    let keyA = "", keyB = "", keyAId = "";
    let personB = "";
    const received: { headers: http.IncomingHttpHeaders; body: string }[] = [];
    let receiverStatus = 200;
    let receiver: http.Server;
    let receiverUrl = "";

    const call = (method: string, url: string, key: string, payload?: any, headers: any = {}) =>
        app.inject({ method, url, headers: { authorization: `Bearer ${key}`, ...headers }, payload });
    const cfg = (over: any = {}) => ({ ...dispatcher.dispatcherConfig({} as any), settleSeconds: 0, policy: LOOSE, requestTimeoutMs: 3000, ...over });

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.PUBLIC_API_ENABLED = "true";
        process.env.PUBLIC_API_RATE_LIMIT_PER_MINUTE = "1000";
        process.env.PUBLIC_API_CREATOR_CACHE_SECONDS = "0";
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        keysSvc = await import("../services/public-api/keys.service.js");
        endpointsSvc = await import("../services/webhooks/endpoints.service.js");
        dispatcher = await import("../services/webhooks/dispatcher.service.js");
        signing = await import("../lib/webhook-signing.js");
        activity = await import("../services/activity.service.js");
        await import("../services/crm/common.js"); // registers the person/company/deal entity resolvers

        // re-runnable on the same throwaway database
        for (const t of ["workspace_api_keys", "webhook_endpoints", "webhook_deliveries", "activity_events", "activity_event_entities", "people", "person_identifiers", "companies", "company_identifiers", "deals", "pipeline_stages", "pipelines", "workspace_members"]) {
            try { await execute(`DELETE FROM ${t} WHERE workspace_id IN ('ws-A', 'ws-B')`); } catch { /* table without that column or not present */ }
        }
        await execute(`DELETE FROM workspaces WHERE id IN ('ws-A', 'ws-B')`);
        await execute(`DELETE FROM webhook_dispatch_state`);
        await execute(`DELETE FROM user WHERE id IN ('u-a', 'u-b')`);
        for (const u of ["u-a", "u-b"]) await execute(`INSERT INTO user (id, name, email) VALUES (?, ?, ?)`, [u, u, `${u}@example.test`]);
        for (const [id, owner] of [["ws-A", "u-a"], ["ws-B", "u-b"]]) await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        for (const [ws, u] of [["ws-A", "u-a"], ["ws-B", "u-b"]]) await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'owner', 'api')`, [ws, u]);
        const a = await keysSvc.createApiKey({ workspaceId: "ws-A", userId: "u-a" }, { name: "A", scopes: ["write"] });
        const b = await keysSvc.createApiKey({ workspaceId: "ws-B", userId: "u-b" }, { name: "B", scopes: ["write"] });
        keyA = a.secret; keyAId = a.key.id; keyB = b.secret;

        const Fastify = (await import("fastify")).default;
        app = Fastify();
        app.decorate("authenticate", async () => {});
        await app.register((await import("../routes/public-api/index.js")).default);
        await app.ready();

        receiver = http.createServer((req, res) => {
            let body = "";
            req.on("data", (c) => (body += c));
            req.on("end", () => { received.push({ headers: req.headers, body }); res.writeHead(receiverStatus); res.end("ok"); });
        });
        await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
        receiverUrl = `http://127.0.0.1:${(receiver.address() as any).port}/hook`;
    }, 90_000);
    afterAll(async () => {
        await app?.close();
        receiver?.closeAllConnections?.();
        if (receiver) await new Promise((r) => receiver.close(r));
        await closePool?.();
    }, 30_000);

    describe("keys", () => {
        it("stores only a hash and the key works on /workspace", async () => {
            const rows = await query(`SELECT key_hash, key_prefix FROM workspace_api_keys WHERE id = ?`, [keyAId]);
            assert.equal(rows[0].key_hash, (await import("../lib/public-api-keys.js")).hashApiKey(keyA));
            assert.ok(!JSON.stringify(rows).includes(keyA));
            const res = await call("GET", "/api/public/v1/workspace", keyA);
            expect(res.statusCode).toBe(200);
            expect(res.json().data.workspace.id).toBe("ws-A");
            const used = await query(`SELECT last_used_at FROM workspace_api_keys WHERE id = ?`, [keyAId]);
            await new Promise((r) => setTimeout(r, 100));
            expect(used.length).toBe(1);
        });
        it("a revoked key and an expired key stop working", async () => {
            const k = await keysSvc.createApiKey({ workspaceId: "ws-A", userId: "u-a" }, { name: "tmp" });
            expect((await call("GET", "/api/public/v1/workspace", k.secret)).statusCode).toBe(200);
            await keysSvc.revokeApiKey("ws-A", k.key.id, "u-a");
            expect((await call("GET", "/api/public/v1/workspace", k.secret)).statusCode).toBe(401);
            // revoking a key of another workspace is a 404 and changes nothing
            await expect(keysSvc.revokeApiKey("ws-B", keyAId, "u-b")).rejects.toMatchObject({ status: 404 });
            const e = await keysSvc.createApiKey({ workspaceId: "ws-A", userId: "u-a" }, { name: "exp", expires_in_days: 1 });
            await execute(`UPDATE workspace_api_keys SET expires_at = NOW(3) - INTERVAL 1 SECOND WHERE id = ?`, [e.key.id]);
            expect((await call("GET", "/api/public/v1/workspace", e.secret)).statusCode).toBe(401);
        });
        it("a key stops when its creator is banned or deleted, and follows a demotion", async () => {
            const k = await keysSvc.createApiKey({ workspaceId: "ws-A", userId: "u-a" }, { name: "creator-state", scopes: ["write"] });
            expect((await call("GET", "/api/public/v1/workspace", k.secret)).statusCode).toBe(200);
            await execute(`UPDATE user SET banned = 1 WHERE id = 'u-a'`);
            expect((await call("GET", "/api/public/v1/workspace", k.secret)).statusCode).toBe(401);
            await execute(`UPDATE user SET banned = 0 WHERE id = 'u-a'`);
            expect((await call("GET", "/api/public/v1/workspace", k.secret)).statusCode).toBe(200);
            // demoted to viewer: reading still works, writing is refused by the CRM role check behind the scope check
            await execute(`UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = 'ws-A' AND user_id = 'u-a'`);
            expect((await call("GET", "/api/public/v1/people", k.secret)).statusCode).toBe(200);
            const write = await call("POST", "/api/public/v1/deals", k.secret, { title: "viewer write" });
            expect(write.statusCode).toBe(403);
            expect(write.json().error.code).toBe("forbidden");
            await execute(`UPDATE workspace_members SET role = 'owner' WHERE workspace_id = 'ws-A' AND user_id = 'u-a'`);
            // deleted user
            await execute(`DELETE FROM user WHERE id = 'u-a'`);
            expect((await call("GET", "/api/public/v1/workspace", k.secret)).statusCode).toBe(401);
            await execute(`INSERT INTO user (id, name, email) VALUES ('u-a', 'u-a', 'u-a@example.test')`);
            expect((await call("GET", "/api/public/v1/workspace", k.secret)).statusCode).toBe(200);
        });
        it("a key stops when its creator loses the workspace", async () => {
            const k = await keysSvc.createApiKey({ workspaceId: "ws-A", userId: "u-a" }, { name: "creator" });
            await execute(`UPDATE workspaces SET owner_user_id = 'someone-else' WHERE id = 'ws-A'`);
            await execute(`UPDATE workspace_members SET source = 'api', role = 'viewer' WHERE workspace_id = 'ws-A' AND user_id = 'u-a'`);
            await execute(`DELETE FROM workspace_members WHERE workspace_id = 'ws-A' AND user_id = 'u-a'`);
            expect((await call("GET", "/api/public/v1/workspace", k.secret)).statusCode).toBe(401);
            await execute(`UPDATE workspaces SET owner_user_id = 'u-a' WHERE id = 'ws-A'`);
            await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES ('ws-A', 'u-a', 'owner', 'api')`);
            expect((await call("GET", "/api/public/v1/workspace", k.secret)).statusCode).toBe(200);
        });
    });

    describe("tenant isolation: key A cannot reach workspace B", () => {
        it("upserts people by email and LinkedIn URL, idempotently, and records one contact.created", async () => {
            const a1 = await call("POST", "/api/public/v1/people", keyA, { email: "Ann@Example.com", full_name: "Ann A", company_name: "Acme", company_domain: "acme.com" });
            expect(a1.statusCode).toBe(201);
            const a2 = await call("POST", "/api/public/v1/people", keyA, { email: "ann@example.com", headline: "CTO" });
            expect(a2.statusCode).toBe(200);
            expect(a2.json().data.id).toBe(a1.json().data.id);
            expect(a2.json().data.headline).toBe("CTO");
            const li = await call("POST", "/api/public/v1/people", keyA, { linkedin_url: "https://www.linkedin.com/in/Bob-Smith/?x=1", full_name: "Bob" });
            expect(li.statusCode).toBe(201);
            expect(li.json().data.profile_url).toBe("https://www.linkedin.com/in/bob-smith");
            expect((await call("POST", "/api/public/v1/people", keyA, { linkedin_url: "javascript:alert(1)//linkedin.com/in/x" })).statusCode).toBe(400);
            expect((await call("POST", "/api/public/v1/people", keyA, { full_name: "No identifier" })).statusCode).toBe(400);
            const events = await query(`SELECT COUNT(*) n FROM activity_events WHERE workspace_id = 'ws-A' AND action = 'contact.created' AND entity_id = ?`, [a1.json().data.id]);
            expect(Number(events[0].n)).toBe(1);

            const b1 = await call("POST", "/api/public/v1/people", keyB, { email: "ann@example.com", full_name: "Ann B" });
            expect(b1.statusCode).toBe(201); // the same email in another workspace is a different person
            expect(b1.json().data.id).not.toBe(a1.json().data.id);
            personB = b1.json().data.id;
            await call("POST", "/api/public/v1/people", keyB, { email: "only-b@example.com", full_name: "Only B" });
        });
        it("key A gets 404 on B's person and company, and A's lists never contain B's rows (even with B's workspace header)", async () => {
            const hdr = { "x-workspace-id": "ws-B" };
            const get = await call("GET", `/api/public/v1/people/${personB}`, keyA, undefined, hdr);
            expect(get.statusCode).toBe(404);
            expect(get.json().error.code).toBe("not_found");
            const list = await call("GET", "/api/public/v1/people?limit=100", keyA, undefined, hdr);
            const ids = list.json().data.map((p: any) => p.id);
            expect(ids).not.toContain(personB);
            expect(list.json().data.map((p: any) => p.full_name)).not.toContain("Only B");
            expect((await call("GET", "/api/public/v1/people?q=only-b", keyA)).json().data).toEqual([]);
            const byEmail = await call("GET", "/api/public/v1/people?email=only-b@example.com", keyA);
            expect(byEmail.json().data).toEqual([]);
            // and B sees its own
            expect((await call("GET", "/api/public/v1/people?email=only-b@example.com", keyB)).json().data.length).toBe(1);

            const bCompanies = (await call("GET", "/api/public/v1/companies", keyB)).json().data;
            const aCompanies = (await call("GET", "/api/public/v1/companies", keyA)).json().data;
            expect(aCompanies.length).toBeGreaterThan(0);
            expect(bCompanies.map((c: any) => c.id).filter((id: string) => aCompanies.some((c: any) => c.id === id))).toEqual([]);
            const cid = aCompanies[0].id;
            expect((await call("GET", `/api/public/v1/companies/${cid}`, keyB)).statusCode).toBe(404);
            expect((await call("GET", `/api/public/v1/companies/${cid}`, keyA)).statusCode).toBe(200);
        });
        it("deals: A cannot attach B's person, cannot list or read B's deals", async () => {
            const bad = await call("POST", "/api/public/v1/deals", keyA, { title: "Cross", person_id: personB });
            expect(bad.statusCode).toBe(404);
            const dealB = await call("POST", "/api/public/v1/deals", keyB, { title: "B deal", person_id: personB, value: 100 });
            expect(dealB.statusCode, JSON.stringify(dealB.json())).toBe(201);
            const dealA = await call("POST", "/api/public/v1/deals", keyA, { title: "A deal" });
            expect(dealA.statusCode).toBe(201);
            const listA = (await call("GET", "/api/public/v1/deals", keyA)).json();
            expect(listA.data.map((d: any) => d.title)).toEqual(["A deal"]);
            expect((await call("GET", `/api/public/v1/deals?person_id=${personB}`, keyA)).statusCode).toBe(404);
        });
    });

    describe("deals pagination (keyset on created_at, id)", () => {
        it("pages every deal exactly once, even when a deal is edited between pages, and never leaks another workspace", async () => {
            const ids: string[] = [];
            for (let i = 0; i < 5; i++) {
                const r = await call("POST", "/api/public/v1/deals", keyA, { title: `page deal ${i}` });
                expect(r.statusCode).toBe(201);
                ids.push(r.json().data.id);
                // distinct creation times, two deals sharing one (to exercise the id tie-break)
                await execute(`UPDATE deals SET created_at = '2026-02-0${i < 2 ? 1 : i} 10:00:00.000' WHERE id = ? AND workspace_id = 'ws-A'`, [r.json().data.id]);
            }
            await call("POST", "/api/public/v1/deals", keyB, { title: "B page deal" });
            const seen: string[] = [];
            let cursor: string | null = null;
            for (let guard = 0; guard < 10; guard++) {
                const res: any = await call("GET", `/api/public/v1/deals?limit=2${cursor ? `&cursor=${cursor}` : ""}`, keyA);
                expect(res.statusCode).toBe(200);
                const page = res.json();
                for (const d of page.data) seen.push(d.id);
                if (seen.length === 2) await execute(`UPDATE deals SET title = 'edited mid-paging', updated_at = NOW(3) WHERE id = ? AND workspace_id = 'ws-A'`, [ids[4]]);
                cursor = page.next_cursor;
                if (!cursor) break;
            }
            for (const id of ids) expect(seen.filter((x) => x === id).length, id).toBe(1);
            expect(new Set(seen).size).toBe(seen.length);
            expect((await query(`SELECT COUNT(*) n FROM deals WHERE workspace_id = 'ws-B' AND id IN (${seen.map(() => "?").join(",")})`, seen))[0].n).toBe(0);
            // newest first
            const first = (await call("GET", "/api/public/v1/deals?limit=100", keyA)).json().data;
            const stamps = first.map((d: any) => d.created_at);
            expect([...stamps].sort().reverse()).toEqual(stamps);
            // a cursor is not a way into another workspace: key B with A's cursor only ever sees B's deals
            const page1 = (await call("GET", "/api/public/v1/deals?limit=1", keyA)).json();
            const viaB = (await call("GET", `/api/public/v1/deals?limit=100&cursor=${page1.next_cursor}`, keyB)).json();
            expect(viaB.data.every((d: any) => d.title.startsWith("B ") || d.title === "B deal")).toBe(true);
            expect((await call("GET", "/api/public/v1/deals?cursor=not-a-cursor", keyA)).statusCode).toBe(400);
        });
    });

    describe("outbound webhooks", () => {
        let endpoint: any, secret = "";
        const makeEvent = async (ws: string, ref: string, action = "created") => {
            const person = (await query(`SELECT id FROM people WHERE workspace_id = ? LIMIT 1`, [ws]))[0].id;
            return activity.recordActivity(null, { workspace_id: ws, actor_type: "system", entity: { type: "person", id: person }, action, payload: { ref }, source: "realdb_test", source_ref: ref });
        };
        const deliveries = async () => query(`SELECT * FROM webhook_deliveries WHERE endpoint_id = ? ORDER BY created_at`, [endpoint.id]);

        it("creates an endpoint (secret shown once, stored encrypted) and refuses unsafe urls", async () => {
            const made = await endpointsSvc.createEndpoint({ workspaceId: "ws-A", userId: "u-a" }, { url: "https://hooks.example.com/in", event_types: ["person.*", "contact.created"] });
            secret = made.secret;
            endpoint = made.endpoint;
            expect(secret).toMatch(/^whsec_/);
            const row = (await query(`SELECT secret_enc FROM webhook_endpoints WHERE id = ?`, [endpoint.id]))[0];
            expect(row.secret_enc).not.toContain(secret);
            expect(endpointsSvc.endpointSecret({ id: endpoint.id, secret_enc: row.secret_enc })).toBe(secret);
            await expect(endpointsSvc.createEndpoint({ workspaceId: "ws-A", userId: "u-a" }, { url: "https://169.254.169.254/x", event_types: ["*"] })).rejects.toMatchObject({ status: 400 });
            await expect(endpointsSvc.createEndpoint({ workspaceId: "ws-A", userId: "u-a" }, { url: "http://hooks.example.com", event_types: ["*"] })).rejects.toMatchObject({ status: 400 });
            await expect(endpointsSvc.getEndpointRow("ws-B", endpoint.id)).rejects.toMatchObject({ status: 404 });
            // point it at the local receiver (the save-time check refuses http and private addresses by design)
            await execute(`UPDATE webhook_endpoints SET url = ? WHERE id = ?`, [receiverUrl, endpoint.id]);
        });

        it("fans out only matching events of the same workspace, signs them, and is idempotent", async () => {
            await dispatcher.fanOutOnce(cfg()); // first run: cursor starts at now, no history
            expect((await deliveries()).length).toBe(0);
            await new Promise((r) => setTimeout(r, 20));
            const hit = await makeEvent("ws-A", "evt-hit", "created");              // person.created: subscribed
            await makeEvent("ws-A", "evt-miss", "updated");                          // person.updated matches person.*
            await makeEvent("ws-B", "evt-other-ws", "created");                      // another workspace
            await execute(`UPDATE webhook_endpoints SET event_types = ? WHERE id = ?`, [JSON.stringify(["person.created"]), endpoint.id]);
            const r1 = await dispatcher.dispatchTick(cfg());
            expect(r1.events).toBeGreaterThanOrEqual(3);
            const rows = await deliveries();
            expect(rows.map((d: any) => d.event_type)).toEqual(["person.created"]);
            expect(rows[0].event_id).toBe(hit.id);
            expect(rows[0].status).toBe("delivered");
            expect(received.length).toBe(1);
            const got = received[0];
            expect(got.headers["content-type"]).toBe("application/json");
            expect(got.headers[signing.EVENT_ID_HEADER]).toBe(hit.id);
            expect(signing.verifySignature(secret, String(got.headers[signing.SIGNATURE_HEADER]), got.body)).toBe(true);
            expect(String(got.headers["user-agent"])).not.toMatch(/plutomis|plutomis/i);
            const body = JSON.parse(got.body);
            expect(body).toMatchObject({ id: hit.id, type: "person.created", workspace_id: "ws-A", data: { action: "created", source: "realdb_test", payload: { ref: "evt-hit" } } });
            expect(JSON.stringify(body)).not.toContain("ws-B");
            // replay: nothing new is sent
            await dispatcher.dispatchTick(cfg());
            await dispatcher.fanOutOnce(cfg());
            expect(received.length).toBe(1);
            expect((await deliveries()).length).toBe(1);
        });

        it("retries with exponential backoff, gives up after the last attempt, and turns the endpoint off after N failures in a row", async () => {
            receiverStatus = 500;
            const before = received.length;
            await new Promise((r) => setTimeout(r, 20));
            const ev = await makeEvent("ws-A", "evt-retry", "created");
            const c = cfg({ maxAttempts: 3, disableAfter: 2 });
            await dispatcher.dispatchTick(c);
            let d = (await query(`SELECT * FROM webhook_deliveries WHERE event_id = ?`, [ev.id]))[0];
            expect(d).toMatchObject({ status: "pending", attempt: 1, last_status_code: 500 });
            const wait = await query(`SELECT TIMESTAMPDIFF(SECOND, NOW(3), next_attempt_at) AS s FROM webhook_deliveries WHERE id = ?`, [d.id]);
            expect(Number(wait[0].s)).toBeGreaterThanOrEqual(25); // 30 seconds after the first failure
            await dispatcher.dispatchTick(c);
            expect(received.length).toBe(before + 1); // not due yet: not sent again
            await execute(`UPDATE webhook_deliveries SET next_attempt_at = NOW(3) WHERE id = ?`, [d.id]);
            await dispatcher.dispatchTick(c);
            d = (await query(`SELECT * FROM webhook_deliveries WHERE id = ?`, [d.id]))[0];
            expect(d.attempt).toBe(2);
            const ep = (await query(`SELECT * FROM webhook_endpoints WHERE id = ?`, [endpoint.id]))[0];
            expect(ep.consecutive_failures).toBe(2);
            expect(ep.active).toBe(0);
            expect(ep.disabled_reason).toMatch(/after 2 failed deliveries/);
            // a turned-off endpoint gets nothing new; its pending row is parked as failed on its next claim
            await execute(`UPDATE webhook_deliveries SET next_attempt_at = NOW(3) WHERE id = ?`, [d.id]);
            await dispatcher.dispatchTick(c);
            expect((await query(`SELECT status FROM webhook_deliveries WHERE id = ?`, [d.id]))[0].status).toBe("failed");
            // turning it back on clears the count
            await endpointsSvc.updateEndpoint("ws-A", endpoint.id, { active: true });
            const re = (await query(`SELECT active, consecutive_failures, disabled_reason FROM webhook_endpoints WHERE id = ?`, [endpoint.id]))[0];
            expect(re).toMatchObject({ active: 1, consecutive_failures: 0, disabled_reason: null });
            receiverStatus = 200;
        });

        it("gives up after the last attempt", async () => {
            receiverStatus = 500;
            await new Promise((r) => setTimeout(r, 20));
            const ev = await makeEvent("ws-A", "evt-giveup", "created");
            const c = cfg({ maxAttempts: 2, disableAfter: 1000 });
            await dispatcher.dispatchTick(c);
            const id = (await query(`SELECT id FROM webhook_deliveries WHERE event_id = ?`, [ev.id]))[0].id;
            await execute(`UPDATE webhook_deliveries SET next_attempt_at = NOW(3) WHERE id = ?`, [id]);
            await dispatcher.dispatchTick(c);
            expect((await query(`SELECT status, attempt FROM webhook_deliveries WHERE id = ?`, [id]))[0]).toMatchObject({ status: "failed", attempt: 2 });
            receiverStatus = 200;
        });

        it("the default (strict) address guard refuses a private receiver, and the test ping is signed", async () => {
            const row = (await query(`SELECT * FROM webhook_endpoints WHERE id = ?`, [endpoint.id]))[0];
            const strict = await dispatcher.sendTestPing(row, { ...cfg(), policy: undefined });
            expect(strict).toMatchObject({ ok: false, status: null, error: "address not allowed" });
            const before = received.length;
            const ping = await dispatcher.sendTestPing(row, cfg());
            expect(ping.ok).toBe(true);
            expect(received.length).toBe(before + 1);
            const last = received[received.length - 1];
            expect(last.headers[signing.EVENT_TYPE_HEADER]).toBe("webhook.test");
            expect(signing.verifySignature(secret, String(last.headers[signing.SIGNATURE_HEADER]), last.body)).toBe(true);
        });

        it("catch-up delivers an event that commits after the cursor has passed it (the forward scan alone never would)", async () => {
            await execute(`UPDATE webhook_endpoints SET created_at = NOW(3) - INTERVAL 1 HOUR, event_types = ?, active = 1 WHERE id = ?`, [JSON.stringify(["person.created"]), endpoint.id]);
            const c = cfg({ settleSeconds: 1, catchUpOverlapSeconds: 60 });
            await makeEvent("ws-A", "evt-cursor-mover", "created");
            await new Promise((r) => setTimeout(r, 1300));
            await dispatcher.fanOutOnce(c); // the cursor now passes the event above
            const person = (await query(`SELECT id FROM people WHERE workspace_id = 'ws-A' LIMIT 1`))[0].id;
            const lateId = "99999999-9999-4999-8999-999999999999";
            // a row that was created 6 seconds ago but only committed now
            await execute(
                `INSERT INTO activity_events (id, workspace_id, actor_type, entity_type, entity_id, action, payload_json, occurred_at, source, source_ref, created_at)
               VALUES (?, 'ws-A', 'system', 'person', ?, 'created', NULL, NOW(3), 'realdb_test', 'evt-late', NOW(3) - INTERVAL 6 SECOND)`,
                [lateId, person],
            );
            const count = async () => Number((await query(`SELECT COUNT(*) n FROM webhook_deliveries WHERE endpoint_id = ? AND event_id = ?`, [endpoint.id, lateId]))[0].n);
            await dispatcher.fanOutOnce(c);
            expect(await count()).toBe(0);                                                 // skipped for good by the forward scan
            expect(await dispatcher.catchUpOnce({ ...c, catchUpOverlapSeconds: 0 })).toBe(0); // switched off: nothing
            expect(await count()).toBe(0);
            expect(await dispatcher.catchUpOnce(c)).toBeGreaterThanOrEqual(1);
            expect(await count()).toBe(1);
            await dispatcher.catchUpOnce(c);                                               // a second scan adds nothing
            expect(await count()).toBe(1);
            await dispatcher.deliverDue(c);
            expect((await query(`SELECT status FROM webhook_deliveries WHERE endpoint_id = ? AND event_id = ?`, [endpoint.id, lateId]))[0].status).toBe("delivered");
            expect(received.some((r) => JSON.parse(r.body).id === lateId)).toBe(true);
        });

        it("a dead endpoint cannot hold up the others: rows are capped per endpoint and stop at its first failure", async () => {
            const hits = { dead: 0, ok: 0 };
            const serve = (kind: "dead" | "ok", status: number) => http.createServer((req, res) => { req.resume(); req.on("end", () => { hits[kind]++; res.writeHead(status); res.end(); }); });
            const dead = serve("dead", 500), ok = serve("ok", 200);
            for (const srv of [dead, ok]) await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
            const mkEndpoint = async (srv: http.Server) => {
                const made = await endpointsSvc.createEndpoint({ workspaceId: "ws-A", userId: "u-a" }, { url: "https://hooks.example.com/x", event_types: ["person.created"] });
                await execute(`UPDATE webhook_endpoints SET url = ?, created_at = NOW(3) - INTERVAL 1 HOUR WHERE id = ?`, [`http://127.0.0.1:${(srv.address() as any).port}/h`, made.endpoint.id]);
                return made.endpoint;
            };
            const epDead = await mkEndpoint(dead);
            const epOk = await mkEndpoint(ok);
            const c = cfg({ perEndpointBatch: 5, deliveryBatch: 50, concurrency: 5, tickBudgetMs: 0 }); // one batch per call: this test is about the cap
            for (let i = 0; i < 8; i++) await makeEvent("ws-A", `evt-hol-${i}`, "created");
            await dispatcher.fanOutOnce(c);
            const pendingOf = async (id: string) => Number((await query(`SELECT COUNT(*) n FROM webhook_deliveries WHERE endpoint_id = ? AND status = 'pending'`, [id]))[0].n);
            expect(await pendingOf(epDead.id)).toBe(8);
            expect(await pendingOf(epOk.id)).toBe(8);
            await dispatcher.deliverDue(c);
            expect(hits.dead).toBe(1); // one timeout-worth of work, not eight
            expect(hits.ok).toBe(5);   // capped at 5 for the pass, not starved by the dead endpoint
            await dispatcher.deliverDue(c);
            expect(hits.ok).toBe(8);
            expect(hits.dead).toBe(2);
            for (const srv of [dead, ok]) { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); }
        });

        it("a healthy endpoint drains 100 due rows in one call while a hanging endpoint alongside gets exactly one attempt", async () => {
            const hits = { ok: 0, hang: 0 };
            const okSrv = http.createServer((req, res) => { req.resume(); req.on("end", () => { hits.ok++; res.writeHead(200); res.end(); }); });
            const hangSrv = http.createServer((req) => { req.resume(); hits.hang++; /* never answers */ });
            for (const srv of [okSrv, hangSrv]) await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
            const mk = async (srv: http.Server) => {
                const made = await endpointsSvc.createEndpoint({ workspaceId: "ws-A", userId: "u-a" }, { url: "https://hooks.example.com/x", event_types: ["drain.test"] });
                await execute(`UPDATE webhook_endpoints SET url = ? WHERE id = ?`, [`http://127.0.0.1:${(srv.address() as any).port}/h`, made.endpoint.id]);
                return made.endpoint;
            };
            const epOk = await mk(okSrv);
            const epHang = await mk(hangSrv);
            const person = (await query(`SELECT id FROM people WHERE workspace_id = 'ws-A' LIMIT 1`))[0].id;
            for (let i = 0; i < 100; i++) {
                const evId = `00000000-0000-4000-8000-${String(900000 + i).padStart(12, "0")}`;
                await execute(
                    `INSERT INTO activity_events (id, workspace_id, actor_type, entity_type, entity_id, action, payload_json, occurred_at, source, source_ref)
                   VALUES (?, 'ws-A', 'system', 'person', ?, 'drain.test', NULL, NOW(3), 'realdb_test', ?)`,
                    [evId, person, `drain-${i}`],
                );
                const targets = i < 30 ? [epOk.id, epHang.id] : [epOk.id];
                for (const t of targets) {
                    await execute(`INSERT INTO webhook_deliveries (id, workspace_id, endpoint_id, event_id, event_type, next_attempt_at) VALUES (UUID(), 'ws-A', ?, ?, 'drain.test', NOW(3))`, [t, evId]);
                }
            }
            const pending = async (id: string) => Number((await query(`SELECT COUNT(*) n FROM webhook_deliveries WHERE endpoint_id = ? AND status = 'pending'`, [id]))[0].n);
            expect(await pending(epOk.id)).toBe(100);
            const c = cfg({ perEndpointBatch: 25, deliveryBatch: 200, concurrency: 5, tickBudgetMs: 120_000, tickMaxPasses: 40, requestTimeoutMs: 1500 });
            await dispatcher.deliverDue(c);
            expect(hits.ok).toBe(100);                       // all four batches of 25 in one call
            expect(await pending(epOk.id)).toBe(0);
            expect(hits.hang).toBe(1);                       // one timeout-worth of work: its lane stopped at the first failure
            expect(await pending(epHang.id)).toBe(30);       // nothing lost: the first row is waiting for its retry, the rest are still due
            for (const srv of [okSrv, hangSrv]) { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); }
        }, 120_000);

        it("a slow healthy receiver cannot hold the tick: the budget is checked before every row, the rest stays pending and is delivered later", async () => {
            let latency = 700;
            const seen: string[] = [];
            const srv = http.createServer((req, res) => {
                let body = "";
                req.on("data", (c) => (body += c));
                req.on("end", () => setTimeout(() => { seen.push(JSON.parse(body).id); res.writeHead(200); res.end(); }, latency));
            });
            await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
            const made = await endpointsSvc.createEndpoint({ workspaceId: "ws-A", userId: "u-a" }, { url: "https://hooks.example.com/x", event_types: ["slow.test"] });
            await execute(`UPDATE webhook_endpoints SET url = ? WHERE id = ?`, [`http://127.0.0.1:${(srv.address() as any).port}/h`, made.endpoint.id]);
            const person = (await query(`SELECT id FROM people WHERE workspace_id = 'ws-A' LIMIT 1`))[0].id;
            for (let i = 0; i < 60; i++) {
                const evId = `00000000-0000-4000-8000-${String(700000 + i).padStart(12, "0")}`;
                await execute(
                    `INSERT INTO activity_events (id, workspace_id, actor_type, entity_type, entity_id, action, payload_json, occurred_at, source, source_ref)
                   VALUES (?, 'ws-A', 'system', 'person', ?, 'slow.test', NULL, NOW(3), 'realdb_test', ?)`,
                    [evId, person, `slow-${i}`],
                );
                await execute(`INSERT INTO webhook_deliveries (id, workspace_id, endpoint_id, event_id, event_type, next_attempt_at) VALUES (UUID(), 'ws-A', ?, ?, 'slow.test', NOW(3))`, [made.endpoint.id, evId]);
            }
            const pending = async () => Number((await query(`SELECT COUNT(*) n FROM webhook_deliveries WHERE endpoint_id = ? AND status = 'pending'`, [made.endpoint.id]))[0].n);
            const claimed = async () => Number((await query(`SELECT COUNT(*) n FROM webhook_deliveries WHERE endpoint_id = ? AND status = 'pending' AND locked_until IS NOT NULL`, [made.endpoint.id]))[0].n);
            const c = cfg({ perEndpointBatch: 25, deliveryBatch: 200, concurrency: 5, tickBudgetMs: 2000, tickMaxPasses: 40, requestTimeoutMs: 1500 });
            const started = Date.now();
            await dispatcher.deliverDue(c);
            const took = Date.now() - started;
            expect(took).toBeLessThan(2000 + 1500 + 3000);          // budget + one request timeout + slack for load
            expect(seen.length).toBeGreaterThanOrEqual(1);
            expect(seen.length).toBeLessThanOrEqual(6);             // about budget / latency, nowhere near the 25 of the batch
            expect(await pending()).toBe(60 - seen.length);         // the rest is untouched ...
            expect(await claimed()).toBe(0);                        // ... and unclaimed
            // later ticks deliver the rest, each row once
            latency = 0;
            await dispatcher.deliverDue(cfg({ perEndpointBatch: 25, deliveryBatch: 200, tickBudgetMs: 20_000, requestTimeoutMs: 3000 }));
            expect(await pending()).toBe(0);
            expect(seen.length).toBe(60);
            expect(new Set(seen).size).toBe(60);
            srv.closeAllConnections?.();
            await new Promise((r) => srv.close(r));
        }, 120_000);

        it("catch-up does not insert pairs that already have a delivery, and a window longer than one run is finished by resuming", async () => {
            const c = cfg({ catchUpOverlapSeconds: 120 });
            const comInsert = async () => Number((await query(`SHOW GLOBAL STATUS LIKE 'Com_insert'`))[0].Value);
            await dispatcher.catchUpOnce(c);                  // fills whatever is missing
            const before = await comInsert();
            const looked = await dispatcher.catchUpOnce(c);   // every pair exists now
            expect(looked).toBeGreaterThan(0);
            expect(await comInsert()).toBe(before);           // no INSERT at all: reads only

            // ten rows that committed late, in a window read three events a page and two pages a run
            await execute(`UPDATE webhook_dispatch_state SET cursor_created_at = NOW(3), cursor_event_id = '' WHERE id = 1`); // the cursor is ahead of the rows below, however long the earlier tests took
            const person = (await query(`SELECT id FROM people WHERE workspace_id = 'ws-A' LIMIT 1`))[0].id;
            const lateIds: string[] = [];
            for (let i = 0; i < 10; i++) {
                const id = `00000000-0000-4000-8000-${String(800000 + i).padStart(12, "0")}`;
                lateIds.push(id);
                await execute(
                    `INSERT INTO activity_events (id, workspace_id, actor_type, entity_type, entity_id, action, payload_json, occurred_at, source, source_ref, created_at)
                   VALUES (?, 'ws-A', 'system', 'person', ?, 'created', NULL, NOW(3), 'realdb_test', ?, NOW(3) - INTERVAL ? SECOND)`,
                    [id, person, `tail-${i}`, 31 + i],
                );
            }
            const small = cfg({ catchUpOverlapSeconds: 120, eventBatch: 3, catchUpMaxPasses: 2 });
            const progress = dispatcher.newCatchUpProgress();
            const covered = async () => Number((await query(`SELECT COUNT(*) n FROM webhook_deliveries WHERE endpoint_id = ? AND event_id IN (${lateIds.map(() => "?").join(",")})`, [endpoint.id, ...lateIds]))[0].n);
            const first = await dispatcher.catchUpOnce(small, progress);
            expect(first).toBe(6);                            // two pages of three, then it stops for this run
            expect(progress.afterAt).not.toBeNull();          // and remembers where
            let runs = 1;
            while (progress.afterAt && runs < 100) { await dispatcher.catchUpOnce(small, progress); runs++; }
            expect(runs).toBeGreaterThan(1);
            expect(progress.afterAt).toBeNull();              // reached the tail of the window
            expect(await covered()).toBe(10);                 // including the rows at the end of it
        });

        it("purges delivered and failed rows past the retention and never touches pending ones", async () => {
            const pick = async (status: string) => (await query(`SELECT id FROM webhook_deliveries WHERE workspace_id = 'ws-A' AND status = ? ORDER BY created_at DESC`, [status])) as { id: string }[];
            const delivered = await pick("delivered"), failed = await pick("failed"), pending = await pick("pending");
            expect(delivered.length).toBeGreaterThanOrEqual(2);
            expect(failed.length).toBeGreaterThanOrEqual(1);
            expect(pending.length).toBeGreaterThanOrEqual(1);
            const oldOnes = [delivered[0].id, failed[0].id, pending[0].id];
            await execute(`UPDATE webhook_deliveries SET updated_at = NOW(3) - INTERVAL 40 DAY WHERE id IN (${oldOnes.map(() => "?").join(",")})`, oldOnes);
            const purged = await dispatcher.purgeOldDeliveries(cfg({ retentionDays: 30 }));
            expect(purged).toBeGreaterThanOrEqual(2);
            const exists = async (id: string) => (await query(`SELECT 1 FROM webhook_deliveries WHERE id = ?`, [id])).length === 1;
            expect(await exists(delivered[0].id)).toBe(false);
            expect(await exists(failed[0].id)).toBe(false);
            expect(await exists(pending[0].id)).toBe(true);     // pending is never purged, however old
            expect(await exists(delivered[1].id)).toBe(true);   // recent rows stay
            expect(dispatcher.dispatcherConfig({ WEBHOOK_DELIVERY_RETENTION_DAYS: "7" } as any).retentionDays).toBe(7);
            expect(dispatcher.dispatcherConfig({} as any).retentionDays).toBe(30);
            const defaults = dispatcher.dispatcherConfig({} as any);
            expect(defaults).toMatchObject({ perEndpointBatch: 25, deliveryBatch: 200, tickBudgetMs: 4000, tickMaxPasses: 40, catchUpMaxPasses: 50 });
            expect(dispatcher.dispatcherConfig({ WEBHOOK_TICK_BUDGET_MS: "0", WEBHOOK_PER_ENDPOINT_BATCH: "7" } as any)).toMatchObject({ tickBudgetMs: 0, perEndpointBatch: 7 });
        });

        it("deleting an endpoint removes its deliveries; another workspace cannot see or change it", async () => {
            await expect(endpointsSvc.deleteEndpoint("ws-B", endpoint.id)).rejects.toMatchObject({ status: 404 });
            await expect(endpointsSvc.listDeliveries("ws-B", endpoint.id)).rejects.toMatchObject({ status: 404 });
            await endpointsSvc.deleteEndpoint("ws-A", endpoint.id);
            expect((await query(`SELECT COUNT(*) n FROM webhook_deliveries WHERE endpoint_id = ?`, [endpoint.id]))[0].n).toBe(0);
        });
    });
});
