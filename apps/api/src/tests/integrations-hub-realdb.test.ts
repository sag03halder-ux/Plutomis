/**
 * Integrations hub on a real database (migration 225): encrypted columns hold no plaintext and cannot be moved between rows or
 * columns, everything is workspace scoped, revoke/disconnect wipe every credential, refresh is leased and fenced (parallel callers
 * send one request, a disconnect or reconnect in flight discards the stale result, a rotated refresh token is stored), failures
 * back off and degrade, invalid_grant lands in needs_reauth, events are idempotent, the sweep refreshes and health-checks, and the
 * routes enforce roles and tenancy.
 *
 * Skipped unless HUB_TEST_DATABASE_URL points at a THROWAWAY MariaDB that has the schema and migration 225 applied. The sweep test
 * empties integration_connections: never point this at a real database.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL_ = process.env.HUB_TEST_DATABASE_URL;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
vi.setConfig({ hookTimeout: 60_000 }); // beforeAll imports the services and talks to the database: 10 s is fragile when the machine is busy

describe.skipIf(!URL_)("integrations hub on a real database", () => {
    let db: any, box: any, svc: any, refresh: any, sweep: any, adapters: any, fakes: any, act: any;
    const WS1 = "ws-hub-one";
    const WS2 = "ws-hub-two";
    const KEY = randomBytes(32).toString("base64");

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.APP_ENCRYPTION_KEYS = JSON.stringify({ k1: KEY });
        process.env.APP_ENCRYPTION_ACTIVE_KEY_ID = "k1";
        db = await import("@plutomis/db");
        box = await import("../lib/secret-box.js");
        box.resetSecretBoxForTests();
        svc = await import("../services/integrations/connections.service.js");
        refresh = await import("../services/integrations/refresh.service.js");
        sweep = await import("../services/integrations/health-sweep.js");
        adapters = await import("../services/integrations/adapter.js");
        fakes = await import("../services/integrations/fake-adapter.js");
        act = await import("../services/integrations/activity.js");
        for (const ws of [WS1, WS2]) await db.execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [ws, ws, ws === WS1 ? "u-owner" : "u-owner2"]);
        await db.execute(`DELETE FROM integration_connections`);
        await db.execute(`DELETE FROM activity_events WHERE source = 'integrations_hub'`);
    });
    afterAll(async () => {
        adapters.resetAdaptersForTests();
        await db?.closePool?.();
    });

    const soon = () => new Date(Date.now() + 30_000);
    const connect = (ws: string, acct: string, over: Record<string, unknown> = {}) =>
        svc.upsertConnection({ workspaceId: ws, provider: "fake", externalAccountId: acct, displayName: acct, connectedByUserId: "u-owner", scopes: ["s1", "s2"], accessToken: `ACCESS-SECRET-${acct}`, refreshToken: `REFRESH-SECRET-${acct}`, accessTokenExpiresAt: soon(), metadata: { page_token: `PAGE-SECRET-${acct}` }, ...over });
    const raw = (id: string) => db.queryOne(`SELECT * FROM integration_connections WHERE id = ?`, [id]);
    const events = async (id: string, action?: string) =>
        (await db.query(`SELECT action FROM activity_events WHERE workspace_id IN (?, ?) AND entity_id = ? ${action ? "AND action = ?" : ""}`, action ? [WS1, WS2, id, action] : [WS1, WS2, id])) as any[];
    const ctx = (ws: string, role: string, userId = "u-x") => ({ workspaceId: ws, userId, role });

    it("stores ciphertext only and reads it back", async () => {
        const c = await connect(WS1, "a-store");
        const row = await raw(c.id);
        for (const col of ["access_token_enc", "refresh_token_enc", "metadata_enc"]) {
            expect(row[col]).toMatch(/^gpsb\.v1\./);
            expect(row[col]).not.toContain("SECRET");
        }
        expect(c.hasAccessToken && c.hasRefreshToken).toBe(true);
        expect(JSON.stringify(c)).not.toContain("SECRET");
        const t = await svc.readTokens(WS1, c.id);
        expect(t).toMatchObject({ accessToken: "ACCESS-SECRET-a-store", refreshToken: "REFRESH-SECRET-a-store", status: "active", metadata: { page_token: "PAGE-SECRET-a-store" } });
    });

    it("a ciphertext cannot be moved to another row or another column", async () => {
        const a = await connect(WS1, "a-move-1");
        const b = await connect(WS1, "a-move-2");
        await db.execute(`UPDATE integration_connections SET access_token_enc = (SELECT access_token_enc FROM (SELECT access_token_enc FROM integration_connections WHERE id = ?) x) WHERE id = ?`, [a.id, b.id]);
        await expect(svc.readTokens(WS1, b.id)).rejects.toMatchObject({ code: "tamper" });
        await db.execute(`UPDATE integration_connections SET access_token_enc = refresh_token_enc WHERE id = ?`, [a.id]);
        await expect(svc.readTokens(WS1, a.id)).rejects.toMatchObject({ code: "tamper" });
    });

    it("is workspace scoped and converges a reconnect on one row", async () => {
        const a = await connect(WS1, "a-scope");
        expect(await svc.getConnection(WS2, a.id)).toBeNull();
        expect(await svc.readTokens(WS2, a.id)).toBeNull();
        expect((await svc.listConnections(WS2)).some((c: any) => c.id === a.id)).toBe(false);
        await expect(svc.disconnectConnection(ctx(WS2, "owner"), a.id)).rejects.toMatchObject({ status: 404 });
        const same = await connect(WS2, "a-scope"); // same provider and account id in another workspace is a different connection
        expect(same.id).not.toBe(a.id);
        await db.execute(`UPDATE integration_connections SET status = 'needs_reauth', refresh_error_count = 4 WHERE id = ?`, [a.id]);
        await sleep(5);
        const again = await connect(WS1, "a-scope", { accessToken: "NEW-ACCESS" });
        expect(again.id).toBe(a.id);
        expect(again).toMatchObject({ status: "active", refreshErrorCount: 0 });
        expect((await svc.readTokens(WS1, a.id)).accessToken).toBe("NEW-ACCESS");
        expect((await events(a.id, "integration.connected")).length).toBe(2); // one per connect epoch
        // the same event written twice is one row
        await act.emitIntegrationEvent(again, "integration.connected");
        await act.emitIntegrationEvent(again, "integration.connected");
        expect((await events(a.id, "integration.connected")).length).toBe(2);
    });

    it("a reconnect that brings no refresh token keeps the stored refresh token and metadata", async () => {
        const a = await connect(WS1, "a-keep");
        const again = await connect(WS1, "a-keep", { accessToken: "ACCESS-2", refreshToken: undefined, metadata: undefined, accessTokenExpiresAt: new Date(Date.now() + 3600_000) });
        expect(again.id).toBe(a.id);
        expect(await svc.readTokens(WS1, a.id)).toMatchObject({ accessToken: "ACCESS-2", refreshToken: "REFRESH-SECRET-a-keep", metadata: { page_token: "PAGE-SECRET-a-keep" } });
        const replaced = await connect(WS1, "a-keep", { refreshToken: "REFRESH-NEW", metadata: { page_token: "PAGE-NEW" } });
        expect(await svc.readTokens(WS1, replaced.id)).toMatchObject({ refreshToken: "REFRESH-NEW", metadata: { page_token: "PAGE-NEW" } });
    });

    it("validates input and needs encryption", async () => {
        await expect(connect(WS1, "x", { provider: "Bad Provider" })).rejects.toMatchObject({ status: 400 });
        await expect(connect(WS1, "", {})).rejects.toMatchObject({ status: 400 });
        await expect(connect(WS1, "x", { accessToken: "" })).rejects.toMatchObject({ status: 400 });
    });

    it("disconnect and revoke delete every credential, are idempotent and check the role", async () => {
        const fake = fakes.createFakeAdapter("fake");
        adapters.registerAdapter(fake);
        const c = await connect(WS1, "a-disc");
        await expect(svc.disconnectConnection(ctx(WS1, "member"), c.id)).rejects.toMatchObject({ status: 403 });
        await expect(svc.disconnectConnection(ctx(WS1, "viewer"), c.id)).rejects.toMatchObject({ status: 403 });
        expect((await raw(c.id)).status).toBe("active");
        const res = await svc.disconnectConnection(ctx(WS1, "admin", "u-admin"), c.id);
        expect(res).toEqual({ id: c.id, status: "disconnected", provider_revoked: true });
        expect(fake.revokeCalls).toBe(1);
        const row = await raw(c.id);
        expect([row.access_token_enc, row.refresh_token_enc, row.metadata_enc, row.access_token_expires_at]).toEqual([null, null, null, null]);
        expect((await svc.disconnectConnection(ctx(WS1, "owner"), c.id)).provider_revoked).toBe(false);
        expect((await events(c.id, "integration.disconnected")).length).toBe(1);
        const ev = await db.queryOne(`SELECT actor_type, actor_id FROM activity_events WHERE entity_id = ? AND action = 'integration.disconnected'`, [c.id]);
        expect(ev).toMatchObject({ actor_type: "user", actor_id: "u-admin" });

        const d = await connect(WS1, "a-rev");
        expect(await svc.revokeConnection(WS1, d.id, "provider_revoked")).toBe(true);
        expect(await svc.revokeConnection(WS1, d.id, "provider_revoked")).toBe(false);
        expect((await raw(d.id)).refresh_token_enc).toBeNull();
        expect((await events(d.id, "integration.revoked")).length).toBe(1);
        adapters.resetAdaptersForTests();
    });

    describe("refresh", () => {
        it("refreshes inside the lead window, stores the rotated refresh token and leaves nothing leased", async () => {
            const fake = fakes.createFakeAdapter("fake");
            fake.script = ["rotate"];
            adapters.registerAdapter(fake);
            const c = await connect(WS1, "r-ok");
            const out = await refresh.refreshConnection(WS1, c.id);
            expect(out).toMatchObject({ outcome: "refreshed", rotated: true });
            const t = await svc.readTokens(WS1, c.id);
            expect(t).toMatchObject({ accessToken: "fake-access-1", refreshToken: "fake-refresh-1" });
            expect(fake.refreshCalls[0].refreshToken).toBe("REFRESH-SECRET-r-ok");
            const row = await raw(c.id);
            expect(row.lock_owner).toBeNull();
            expect(row.last_refresh_at).not.toBeNull();
            expect(row.access_token_expires_at.getTime()).toBeGreaterThan(Date.now() + 3000_000);
            // far from expiry: nothing is sent
            expect((await refresh.refreshConnection(WS1, c.id)).outcome).toBe("fresh");
            expect(fake.refreshCalls).toHaveLength(1);
            // force ignores the lead window
            expect((await refresh.refreshConnection(WS1, c.id, { force: true })).outcome).toBe("refreshed");
            expect(fake.refreshCalls).toHaveLength(2);
            expect(fake.refreshCalls[1].refreshToken).toBe("fake-refresh-1"); // the rotated token was used
            adapters.resetAdaptersForTests();
        });

        it("parallel callers send exactly one provider request", async () => {
            const fake = fakes.createFakeAdapter("fake");
            fake.script = [async () => { await sleep(250); return { accessToken: "SLOW-ACCESS", expiresInSeconds: 3600, refreshToken: "SLOW-REFRESH" }; }];
            adapters.registerAdapter(fake);
            const c = await connect(WS1, "r-par");
            const outs = await Promise.all(Array.from({ length: 10 }, () => refresh.refreshConnection(WS1, c.id)));
            expect(fake.refreshCalls).toHaveLength(1);
            expect(outs.filter((o: any) => o.outcome === "refreshed")).toHaveLength(1);
            expect(outs.every((o: any) => ["refreshed", "busy", "fresh"].includes(o.outcome))).toBe(true);
            expect((await svc.readTokens(WS1, c.id)).refreshToken).toBe("SLOW-REFRESH");
            adapters.resetAdaptersForTests();
        });

        it("a request that decided to refresh but lost the race rechecks under the lease and sends nothing", async () => {
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const c = await connect(WS1, "r-recheck");
            // B has decided to refresh (it saw the expiring token); before it takes the lease, another process refreshes.
            const b = await refresh.refreshConnection(WS1, c.id, { beforeLease: async () => { expect((await refresh.refreshConnection(WS1, c.id)).outcome).toBe("refreshed"); } });
            expect(b.outcome).toBe("fresh");
            expect(fake.refreshCalls).toHaveLength(1);
            adapters.resetAdaptersForTests();
        });

        it("a disconnect while the request is in flight wins: the result is discarded and no credential comes back", async () => {
            const fake = fakes.createFakeAdapter("fake");
            const c = await connect(WS1, "r-fence-disc");
            fake.script = [async () => { await svc.disconnectConnection(ctx(WS1, "owner"), c.id); return { accessToken: "ZOMBIE-ACCESS", expiresInSeconds: 3600, refreshToken: "ZOMBIE-REFRESH" }; }];
            adapters.registerAdapter(fake);
            const out = await refresh.refreshConnection(WS1, c.id);
            expect(out).toMatchObject({ outcome: "skipped" });
            const row = await raw(c.id);
            expect(row.status).toBe("disconnected");
            expect([row.access_token_enc, row.refresh_token_enc]).toEqual([null, null]);
            adapters.resetAdaptersForTests();
        });

        it("a reconnect while the request is in flight keeps the fresh tokens, not the stale refresh result", async () => {
            const fake = fakes.createFakeAdapter("fake");
            const c = await connect(WS1, "r-fence-re");
            fake.script = [async () => { await connect(WS1, "r-fence-re", { accessToken: "RECONNECT-ACCESS", refreshToken: "RECONNECT-REFRESH", accessTokenExpiresAt: new Date(Date.now() + 3600_000) }); return { accessToken: "STALE-ACCESS", expiresInSeconds: 3600, refreshToken: "STALE-REFRESH" }; }];
            adapters.registerAdapter(fake);
            await refresh.refreshConnection(WS1, c.id);
            expect(await svc.readTokens(WS1, c.id)).toMatchObject({ accessToken: "RECONNECT-ACCESS", refreshToken: "RECONNECT-REFRESH" });
            adapters.resetAdaptersForTests();
        });

        it("a lease held by someone else makes the call busy; an expired lease can be taken over", async () => {
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const c = await connect(WS1, "r-lease");
            await db.execute(`UPDATE integration_connections SET lock_owner = ?, lock_until = ? WHERE id = ?`, [randomUUID(), new Date(Date.now() + 60_000), c.id]);
            expect((await refresh.refreshConnection(WS1, c.id)).outcome).toBe("busy");
            expect(fake.refreshCalls).toHaveLength(0);
            await db.execute(`UPDATE integration_connections SET lock_until = ? WHERE id = ?`, [new Date(Date.now() - 1000), c.id]);
            expect((await refresh.refreshConnection(WS1, c.id)).outcome).toBe("refreshed");
            adapters.resetAdaptersForTests();
        });

        it("invalid_grant ends in needs_reauth: credentials deleted, one event, no further attempts", async () => {
            const fake = fakes.createFakeAdapter("fake");
            fake.script = ["invalid_grant"];
            adapters.registerAdapter(fake);
            const c = await connect(WS1, "r-grant");
            expect((await refresh.refreshConnection(WS1, c.id)).outcome).toBe("needs_reauth");
            const row = await raw(c.id);
            expect(row).toMatchObject({ status: "needs_reauth", last_error: "invalid_grant", access_token_enc: null, refresh_token_enc: null, lock_owner: null });
            expect((await refresh.refreshConnection(WS1, c.id)).outcome).toBe("skipped");
            expect(fake.refreshCalls).toHaveLength(1);
            expect((await events(c.id, "integration.needs_reauth")).length).toBe(1);
            await expect(refresh.ensureFreshAccessToken(WS1, c.id)).rejects.toMatchObject({ status: 409, code: "needs_reauth" });
            // reconnecting makes it usable again
            const back = await connect(WS1, "r-grant");
            expect(back.status).toBe("active");
            adapters.resetAdaptersForTests();
        });

        it("transient failures back off, show error after repeated failures and recover on success", async () => {
            const fake = fakes.createFakeAdapter("fake");
            fake.script = ["transient"];
            adapters.registerAdapter(fake);
            const c = await connect(WS1, "r-trans");
            const first = await refresh.refreshConnection(WS1, c.id);
            expect(first).toMatchObject({ outcome: "failed" });
            let row = await raw(c.id);
            expect(row).toMatchObject({ status: "active", refresh_error_count: 1, lock_owner: null });
            expect(row.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 20_000);
            expect((await refresh.refreshConnection(WS1, c.id)).outcome).toBe("skipped"); // backing off
            expect(fake.refreshCalls).toHaveLength(1);
            const t = new Date(Date.now() + 10 * 3600_000);
            for (let i = 0; i < 4; i++) await refresh.refreshConnection(WS1, c.id, { now: () => new Date(t.getTime() + i * 7 * 3600_000), force: true });
            row = await raw(c.id);
            expect(row).toMatchObject({ status: "error", refresh_error_count: 5 });
            expect((await events(c.id, "integration.degraded")).length).toBe(1);
            expect(row.refresh_token_enc).not.toBeNull(); // a transient problem never deletes the grant
            fake.script = ["ok"];
            fake.refreshCalls.length = 0;
            expect((await refresh.refreshConnection(WS1, c.id, { force: true })).outcome).toBe("refreshed");
            expect(await raw(c.id)).toMatchObject({ status: "active", refresh_error_count: 0, last_error: null });
            adapters.resetAdaptersForTests();
        });

        it("an adapter with no configuration leaves the grant alone", async () => {
            const { createOAuth2Adapter } = await import("../services/integrations/oauth2-adapter.js");
            adapters.registerAdapter(createOAuth2Adapter({ provider: "fake", config: () => null }));
            const c = await connect(WS1, "r-cfg");
            expect((await refresh.refreshConnection(WS1, c.id)).outcome).toBe("skipped");
            const row = await raw(c.id);
            expect(row).toMatchObject({ status: "active", last_error: "adapter_config", lock_owner: null, refresh_error_count: 0 });
            expect(row.refresh_token_enc).not.toBeNull();
            adapters.resetAdaptersForTests();
        });

        it("no refresh token: expired means needs_reauth, still valid means nothing to do", async () => {
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const ok = await connect(WS1, "r-nort-ok", { refreshToken: null, accessTokenExpiresAt: new Date(Date.now() + 30 * 60_000) });
            expect((await refresh.refreshConnection(WS1, ok.id, { force: true })).outcome).toBe("skipped");
            const dead = await connect(WS1, "r-nort-dead", { refreshToken: null, accessTokenExpiresAt: new Date(Date.now() - 1000) });
            expect((await refresh.refreshConnection(WS1, dead.id)).outcome).toBe("needs_reauth");
            expect(fake.refreshCalls).toHaveLength(0);
            adapters.resetAdaptersForTests();
        });

        it("ensureFreshAccessToken returns a valid token, refreshing first when needed", async () => {
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const c = await connect(WS1, "r-ensure");
            expect(await refresh.ensureFreshAccessToken(WS1, c.id)).toBe("fake-access-1");
            expect(await refresh.ensureFreshAccessToken(WS1, c.id)).toBe("fake-access-1");
            expect(fake.refreshCalls).toHaveLength(1);
            await expect(refresh.ensureFreshAccessToken(WS2, c.id)).rejects.toMatchObject({ status: 404 });
            adapters.resetAdaptersForTests();
        });
    });

    describe("health sweep", () => {
        const allow = { tryAcquire: async () => ({ allowed: true, retryAfterMs: 0 }) };
        it("refreshes soon-to-expire tokens, checks health when due, skips backoff and ended rows", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const a = await connect(WS1, "s-expiring");
            const b = await connect(WS1, "s-healthy", { accessTokenExpiresAt: new Date(Date.now() + 6 * 3600_000) });
            const c = await connect(WS1, "s-backoff");
            await db.execute(`UPDATE integration_connections SET next_attempt_at = ?, last_health_check_at = ? WHERE id = ?`, [new Date(Date.now() + 3600_000), new Date(), c.id]);
            const d = await connect(WS1, "s-ended");
            await svc.disconnectConnection(ctx(WS1, "owner"), d.id);
            const res = await sweep.runHealthSweep({ limiter: allow });
            expect(res.refreshed).toBe(1);
            expect(res.healthChecked).toBe(2); // a and b; c is backing off, d has ended
            expect(fake.refreshCalls.map((x: any) => x.connection.id)).toEqual([a.id]);
            expect(await raw(a.id)).toMatchObject({ last_health_status: "healthy" });
            expect((await raw(b.id)).last_health_check_at).not.toBeNull();
            expect((await raw(c.id)).last_health_status).toBeNull();
            // not due again right away
            const again = await sweep.runHealthSweep({ limiter: allow });
            expect(again.healthChecked).toBe(0);
            adapters.resetAdaptersForTests();
        });

        it("rows of providers without an adapter never occupy the batch", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            for (let i = 0; i < 5; i++) await connect(WS1, `orphan-${i}`, { provider: "no-adapter", accessTokenExpiresAt: new Date(Date.now() + 5_000) });
            const real = await connect(WS1, "real-one", { accessTokenExpiresAt: new Date(Date.now() + 60_000) });
            const res = await sweep.runHealthSweep({ limiter: allow, batch: 1 });
            expect(res).toMatchObject({ candidates: 1, refreshed: 1, healthChecked: 1 });
            expect(fake.refreshCalls[0].connection.id).toBe(real.id);
            adapters.resetAdaptersForTests();
            expect(await sweep.runHealthSweep({ limiter: allow })).toMatchObject({ candidates: 0 }); // no adapter at all: nothing to do
        });

        it("rows refused a health permit wait their turn instead of starving the rest", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const far = new Date(Date.now() + 6 * 3600_000);
            const ids: string[] = [];
            for (let i = 0; i < 3; i++) ids.push((await connect(WS1, `wait-${i}`, { accessTokenExpiresAt: new Date(far.getTime() + i * 1000) })).id);
            const deny = { tryAcquire: async () => ({ allowed: false, retryAfterMs: 1000 }) };
            const seen = new Set<string>();
            for (let i = 0; i < 3; i++) {
                const before = new Set((await db.query(`SELECT id FROM integration_connections WHERE next_health_at IS NOT NULL`)).map((r: any) => r.id));
                await sweep.runHealthSweep({ limiter: deny, batch: 1 });
                const after = (await db.query(`SELECT id FROM integration_connections WHERE next_health_at IS NOT NULL`)).map((r: any) => r.id);
                const fresh = after.filter((id: string) => !before.has(id));
                expect(fresh).toHaveLength(1); // a different row each sweep
                seen.add(fresh[0]);
            }
            expect(seen.size).toBe(3);
            expect(fake.healthCalls).toBe(0);
            adapters.resetAdaptersForTests();
        });


        it("integration.degraded repeats once per day from the third bad check, and a row ended meanwhile raises nothing", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const c = await connect(WS1, "s-daily");
            const bad = { status: "unhealthy", message: "provider answered 500" };
            const at = (day: number, hour: number) => new Date(Date.UTC(2031, 2, day, hour, 0));
            const rec = async (when: Date) => sweep.recordHealth((await svc.getConnection(WS1, c.id))!, bad, when);
            await rec(at(10, 1)); await rec(at(10, 2));
            expect((await events(c.id, "integration.degraded")).length).toBe(0); // two bad checks are not yet an incident
            await rec(at(10, 3));
            expect((await events(c.id, "integration.degraded")).length).toBe(1);
            await rec(at(10, 4));
            expect((await events(c.id, "integration.degraded")).length).toBe(1); // same day: dropped
            await rec(at(11, 4));
            expect((await events(c.id, "integration.degraded")).length).toBe(2); // next day: raised again
            // a healthy check resets the count
            await sweep.recordHealth((await svc.getConnection(WS1, c.id))!, { status: "healthy" }, at(12, 1));
            expect((await raw(c.id)).health_error_count).toBe(0);

            // disconnected while the check was running: the late result is dropped
            const stale = (await svc.getConnection(WS1, c.id))!;
            await svc.disconnectConnection(ctx(WS1, "owner"), c.id);
            for (let i = 0; i < 4; i++) await sweep.recordHealth(stale, bad, at(20 + i, 1));
            const row = await raw(c.id);
            expect(row.status).toBe("disconnected");
            expect(row.last_health_status).toBe("healthy"); // untouched by the late results
            expect((await events(c.id, "integration.degraded")).length).toBe(2);
        });

        it("undecryptable rows back off and never starve healthy ones out of the batch", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const badIds: string[] = [];
            for (let i = 0; i < 6; i++) {
                const b = await connect(WS1, `bad-${i}`, { accessTokenExpiresAt: new Date(Date.now() + 5_000 + i) }); // expire first: they sort ahead of the healthy row
                await db.execute(`UPDATE integration_connections SET refresh_token_enc = 'gpsb.v1.garbage' WHERE id = ?`, [b.id]);
                badIds.push(b.id);
            }
            const good = await connect(WS1, "good-one", { accessTokenExpiresAt: new Date(Date.now() + 120_000) });
            let goodRefreshed = false;
            let sweeps = 0;
            while (!goodRefreshed && sweeps < 4) {
                const res = await sweep.runHealthSweep({ limiter: allow, batch: 3 });
                sweeps += 1;
                goodRefreshed = fake.refreshCalls.some((x: any) => x.connection.id === good.id);
                expect(res.candidates).toBeLessThanOrEqual(3);
            }
            expect(goodRefreshed).toBe(true);
            expect(sweeps).toBeLessThanOrEqual(3); // 6 bad rows with batch 3: two sweeps of bad rows, then the healthy one
            for (const id of badIds) {
                const row = await raw(id);
                expect(row).toMatchObject({ status: "error", last_error: "credentials_unreadable", refresh_error_count: 1, lock_owner: null });
                expect(row.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 20_000);
                expect(row.refresh_token_enc).toBe("gpsb.v1.garbage"); // nothing is deleted: a lost key must not destroy good grants
                expect((await events(id, "integration.degraded")).length).toBe(1);
            }
            expect(fake.refreshCalls.some((x: any) => badIds.includes(x.connection.id))).toBe(false); // the provider was never called for them
            // they stay out of the way on the next sweeps too
            const again = await sweep.runHealthSweep({ limiter: allow, batch: 3 });
            expect(again.candidates).toBe(0);
            adapters.resetAdaptersForTests();
        });

        it("a lost key behaves the same way, and restoring it recovers the row on the next attempt", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const c = await connect(WS1, "key-lost");
            const goodRing = process.env.APP_ENCRYPTION_KEYS;
            process.env.APP_ENCRYPTION_KEYS = JSON.stringify({ k1: randomBytes(32).toString("base64") }); // same id, other key material
            box.resetSecretBoxForTests();
            const out = await refresh.refreshConnection(WS1, c.id);
            expect(out).toMatchObject({ outcome: "failed", reason: "credentials_unreadable" });
            expect((await raw(c.id)).status).toBe("error");
            await expect(refresh.ensureFreshAccessToken(WS1, c.id)).rejects.toMatchObject({ status: 503, code: "credentials_unreadable" });
            process.env.APP_ENCRYPTION_KEYS = goodRing;
            box.resetSecretBoxForTests();
            const back = await refresh.refreshConnection(WS1, c.id, { force: true });
            expect(back.outcome).toBe("refreshed");
            expect(await raw(c.id)).toMatchObject({ status: "active", refresh_error_count: 0, last_error: null });
            adapters.resetAdaptersForTests();
        });

        it("a restored key clears a fresh row's unreadable mark on the request path, without waiting for a refresh", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const c = await connect(WS1, "fresh-key-lost", { accessTokenExpiresAt: new Date(Date.now() + 6 * 3600_000) });
            const goodRing = process.env.APP_ENCRYPTION_KEYS;
            process.env.APP_ENCRYPTION_KEYS = JSON.stringify({ k1: randomBytes(32).toString("base64") });
            box.resetSecretBoxForTests();
            try {
                await expect(refresh.ensureFreshAccessToken(WS1, c.id)).rejects.toMatchObject({ status: 503, code: "credentials_unreadable" });
                expect(await raw(c.id)).toMatchObject({ status: "error", last_error: "credentials_unreadable", refresh_error_count: 1 });
                expect((await raw(c.id)).next_attempt_at).not.toBeNull();
            } finally {
                process.env.APP_ENCRYPTION_KEYS = goodRing;
                box.resetSecretBoxForTests();
            }
            expect(await refresh.ensureFreshAccessToken(WS1, c.id)).toBe("ACCESS-SECRET-fresh-key-lost");
            expect(await raw(c.id)).toMatchObject({ status: "active", last_error: null, last_error_at: null, refresh_error_count: 0, next_attempt_at: null, next_health_at: null });
            expect(fake.refreshCalls).toHaveLength(0); // no refresh was needed to recover
            // an ordinary read leaves other marks alone: only credentials_unreadable is cleared
            await refresh.recordRowFailure(WS1, c.id, "refresh_step_failed", {});
            expect(await refresh.ensureFreshAccessToken(WS1, c.id)).toBe("ACCESS-SECRET-fresh-key-lost");
            expect(await raw(c.id)).toMatchObject({ last_error: "refresh_step_failed", refresh_error_count: 1 });
            adapters.resetAdaptersForTests();
        });

        it("a restored key also clears the mark in the sweep's health step, and the row is checked again", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const c = await connect(WS1, "sweep-key-lost", { accessTokenExpiresAt: new Date(Date.now() + 6 * 3600_000) });
            const goodRing = process.env.APP_ENCRYPTION_KEYS;
            process.env.APP_ENCRYPTION_KEYS = JSON.stringify({ k1: randomBytes(32).toString("base64") });
            box.resetSecretBoxForTests();
            try {
                await sweep.runHealthSweep({ limiter: allow });
                expect(await raw(c.id)).toMatchObject({ status: "error", last_error: "credentials_unreadable" });
                expect(fake.healthCalls).toBe(0);
            } finally {
                process.env.APP_ENCRYPTION_KEYS = goodRing;
                box.resetSecretBoxForTests();
            }
            const later = () => new Date(Date.now() + 2 * 3600_000); // past the back-off and the health deferral
            const res = await sweep.runHealthSweep({ limiter: allow, now: later });
            expect(res.healthChecked).toBe(1);
            expect(fake.healthCalls).toBe(1);
            expect(await raw(c.id)).toMatchObject({ status: "active", last_error: null, refresh_error_count: 0, next_attempt_at: null, next_health_at: null, last_health_status: "healthy" });
            adapters.resetAdaptersForTests();
        });

        it("a successful refresh clears next_health_at, so a stale health status is not kept waiting", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const c = await connect(WS1, "health-deferred");
            await refresh.recordRowFailure(WS1, c.id, "refresh_step_failed", {}); // pushes the health check out by at least an interval
            expect((await raw(c.id)).next_health_at.getTime()).toBeGreaterThan(Date.now() + 1800_000);
            expect((await refresh.refreshConnection(WS1, c.id, { force: true })).outcome).toBe("refreshed");
            expect(await raw(c.id)).toMatchObject({ next_health_at: null, status: "active", refresh_error_count: 0 });
            adapters.resetAdaptersForTests();
        });

        it("recordRowFailure backs a row off, shows error on request and raises degraded once a day", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const c = await connect(WS1, "row-fail");
            const t = () => new Date(Date.UTC(2031, 2, 10, 12, 0));
            expect(await refresh.recordRowFailure(WS1, c.id, "boom", { now: t })).not.toBeNull();
            expect(await raw(c.id)).toMatchObject({ status: "active", refresh_error_count: 1, last_error: "boom" });
            await refresh.recordRowFailure(WS1, c.id, "boom", { toError: true, now: t });
            await refresh.recordRowFailure(WS1, c.id, "boom", { toError: true, now: t });
            expect(await raw(c.id)).toMatchObject({ status: "error", refresh_error_count: 3 });
            expect((await events(c.id, "integration.degraded")).length).toBe(1);
            const nextDay = () => new Date(Date.UTC(2031, 2, 11, 12, 0));
            await refresh.recordRowFailure(WS1, c.id, "boom", { toError: true, now: nextDay });
            expect((await events(c.id, "integration.degraded")).length).toBe(2); // still in error the next day: raised again
            await refresh.recordRowFailure(WS1, c.id, "boom", { toError: true, now: nextDay });
            expect((await events(c.id, "integration.degraded")).length).toBe(2); // same day: dropped
            await svc.disconnectConnection(ctx(WS1, "owner"), c.id);
            expect(await refresh.recordRowFailure(WS1, c.id, "boom", { now: t })).toBeNull(); // ended rows are left alone
        });


        it("a FRESH but unreadable row is marked by ensureFreshAccessToken (once), and the sweep neither spends a permit nor records health for it", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const c = await connect(WS1, "fresh-bad", { accessTokenExpiresAt: new Date(Date.now() + 6 * 3600_000) });
            await db.execute(`UPDATE integration_connections SET access_token_enc = 'gpsb.v1.garbage' WHERE id = ?`, [c.id]);
            await expect(refresh.ensureFreshAccessToken(WS1, c.id)).rejects.toMatchObject({ status: 503, code: "credentials_unreadable" });
            expect(await raw(c.id)).toMatchObject({ status: "error", last_error: "credentials_unreadable", refresh_error_count: 1 });
            await expect(refresh.ensureFreshAccessToken(WS1, c.id)).rejects.toMatchObject({ status: 503 });
            expect((await raw(c.id)).refresh_error_count).toBe(1); // marked the first time, not on every request
            expect((await events(c.id, "integration.degraded")).length).toBe(1);

            // the sweep path: a second fresh bad row, a limiter that records its calls
            const d = await connect(WS1, "fresh-bad-2", { accessTokenExpiresAt: new Date(Date.now() + 6 * 3600_000) });
            await db.execute(`UPDATE integration_connections SET access_token_enc = 'gpsb.v1.garbage' WHERE id = ?`, [d.id]);
            let permits = 0;
            const res = await sweep.runHealthSweep({ limiter: { tryAcquire: async () => { permits += 1; return { allowed: true, retryAfterMs: 0 }; } } });
            expect(permits).toBe(0);
            expect(res.healthChecked).toBe(0);
            expect(fake.healthCalls).toBe(0);
            expect(await raw(d.id)).toMatchObject({ status: "error", last_error: "credentials_unreadable", last_health_check_at: null });
            expect((await events(d.id, "integration.degraded")).length).toBe(1);
            adapters.resetAdaptersForTests();
        });

        it("a repeated once-mark does nothing while the back-off runs, then extends it on the capped schedule and raises the daily event", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const c = await connect(WS1, "once-mark");
            const t0 = new Date(Date.UTC(2031, 5, 1, 8, 0));
            const mark = (at: Date) => refresh.recordRowFailure(WS1, c.id, "credentials_unreadable", { toError: true, once: true, now: () => at });
            await mark(t0);
            const first = await raw(c.id);
            expect(first).toMatchObject({ status: "error", refresh_error_count: 1 });
            await mark(new Date(t0.getTime() + 5_000)); // inside the back-off: nothing is written
            expect((await raw(c.id)).refresh_error_count).toBe(1);
            expect((await raw(c.id)).next_attempt_at.getTime()).toBe(first.next_attempt_at.getTime());
            const later = new Date(t0.getTime() + 3600_000); // back-off over: counted, extended, still one event for the day
            await mark(later);
            const second = await raw(c.id);
            expect(second.refresh_error_count).toBe(2);
            expect(second.next_attempt_at.getTime()).toBe(later.getTime() + 60_000); // 30 s * 2^(2-1)
            expect((await events(c.id, "integration.degraded")).length).toBe(1);
            await mark(new Date(t0.getTime() + 25 * 3600_000)); // next day
            expect((await events(c.id, "integration.degraded")).length).toBe(2);
        });

        it("fresh unreadable rows that are due again rotate behind a healthy row instead of starving it, and raise one degraded event a day", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const far = () => new Date(Date.now() + 6 * 3600_000);
            const badIds: string[] = [];
            for (let i = 0; i < 6; i++) {
                const b = await connect(WS1, `starve-bad-${i}`, { accessTokenExpiresAt: far() });
                // ids sort ahead of the healthy row's, which is the order the health branch breaks ties in
                await db.execute(`UPDATE integration_connections SET id = ? WHERE id = ?`, [`0000-starve-bad-${i}`, b.id]);
                // marked bad earlier (by a request), never refreshed, never health-checked, back-off long over
                await db.execute(
                    `UPDATE integration_connections SET access_token_enc = 'gpsb.v1.garbage', status = 'error', last_error = 'credentials_unreadable', refresh_error_count = 1, next_attempt_at = ? WHERE id = ?`,
                    [new Date(Date.now() - 3600_000), `0000-starve-bad-${i}`],
                );
                badIds.push(`0000-starve-bad-${i}`);
            }
            const good = await connect(WS1, "starve-good", { accessTokenExpiresAt: far() });
            await db.execute(`UPDATE integration_connections SET id = 'zzzz-starve-good' WHERE id = ?`, [good.id]);
            let clock = Date.now();
            const start = clock;
            const now = () => new Date(clock);
            const SWEEP_EVERY = 5 * 60_000; // the production cadence: a back-off of a minute or two is over by the next sweep
            const sweepOnce = async () => { const res = await sweep.runHealthSweep({ limiter: allow, batch: 3, now }); clock += SWEEP_EVERY; return res; };
            // 6 bad rows with batch 3: bad rows rotate behind the healthy one, which is checked in the very first sweep
            const first = await sweepOnce();
            expect(first.candidates).toBe(3);
            expect(fake.healthCalls).toBe(1);
            expect((await raw("zzzz-starve-good")).last_health_status).toBe("healthy");
            await sweepOnce(); // the next three bad rows, none of the first two come back
            await sweepOnce(); // the last one
            expect(await sweepOnce()).toMatchObject({ candidates: 0 }); // all six are out of the way now
            expect(fake.healthCalls).toBe(1);
            for (const id of badIds) {
                const row = await raw(id);
                expect(row).toMatchObject({ status: "error", last_error: "credentials_unreadable", refresh_error_count: 2, last_health_check_at: null });
                expect(row.next_attempt_at.getTime()).toBeGreaterThan(start + 30_000); // back-off moved on
                expect(row.next_health_at.getTime()).toBeGreaterThanOrEqual(row.next_attempt_at.getTime()); // and not health-due before it is over
                expect((await events(id, "integration.degraded")).length).toBe(1);
            }
            // a day later the same rows are due again: one more event each, and the healthy row is still reachable
            clock += 25 * 3600_000;
            await db.execute(`UPDATE integration_connections SET access_token_expires_at = ?`, [new Date(clock + 48 * 3600_000)]); // still fresh at the new time: only the health tier is in play
            const checksBefore = fake.healthCalls;
            for (let i = 0; i < 4; i++) await sweepOnce();
            expect(fake.healthCalls).toBeGreaterThan(checksBefore);
            for (const id of badIds) expect((await events(id, "integration.degraded")).length).toBe(2);
            adapters.resetAdaptersForTests();
        });

        it("only exceptions of the refresh step count against a row; any other sweep error backs it off for a minute without a failure", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            // not the row's fault: the limiter throws in the health step of a healthy row
            const a = await connect(WS1, "blip", { accessTokenExpiresAt: new Date(Date.now() + 6 * 3600_000) });
            await sweep.runHealthSweep({ limiter: { tryAcquire: async () => { throw new Error("redis blip"); } } });
            const rowA = await raw(a.id);
            expect(rowA).toMatchObject({ status: "active", refresh_error_count: 0, last_error: null });
            expect(rowA.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 30_000);
            expect(rowA.next_attempt_at.getTime()).toBeLessThan(Date.now() + 120_000);

            // the refresh step itself throws (no encryption key in production): that counts
            const b = await connect(WS1, "refresh-throws", { accessTokenExpiresAt: new Date(Date.now() + 30_000) });
            const keys = process.env.APP_ENCRYPTION_KEYS, nodeEnv = process.env.NODE_ENV;
            try {
                process.env.NODE_ENV = "production";
                delete process.env.APP_ENCRYPTION_KEYS;
                box.resetSecretBoxForTests();
                await sweep.runHealthSweep({ limiter: allow });
            } finally {
                process.env.NODE_ENV = nodeEnv;
                process.env.APP_ENCRYPTION_KEYS = keys;
                box.resetSecretBoxForTests();
            }
            expect(await raw(b.id)).toMatchObject({ status: "active", refresh_error_count: 1, last_error: "refresh_step_failed" });
            adapters.resetAdaptersForTests();
        });

        it("every sweep branch uses its index and sorts nothing (EXPLAIN on 20000 rows)", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            await db.execute(
                `INSERT INTO integration_connections (id, workspace_id, provider, external_account_id, status, refresh_token_enc, access_token_enc, access_token_expires_at, last_health_check_at)
                 SELECT UUID(), CONCAT('w', seq % 50), IF(seq % 3 = 0, 'fake', 'other'), CONCAT('a', seq), IF(seq % 50 = 0, 'error', 'active'), 'x', 'y',
                        DATE_ADD(NOW(3), INTERVAL (seq % 20000) SECOND), IF(seq % 20 = 0, NULL, DATE_SUB(NOW(3), INTERVAL (seq % 7200) SECOND))
                   FROM seq_1_to_20000`,
            );
            await db.query(`ANALYZE TABLE integration_connections`);
            try {
                const branches = sweep.buildSweepBranches([{ provider: "fake" }], new Date(), 50);
                expect(branches).toHaveLength(4);
                for (const b of branches) {
                    const plan = (await db.query(`EXPLAIN ${b.select}`, b.params))[0];
                    expect(plan.key, b.kind).toBe(b.kind === "refresh" ? "integration_connections_sweep_idx" : "integration_connections_health_idx");
                    expect(String(plan.Extra)).not.toMatch(/filesort|temporary/i);
                }
                // the whole statement runs and honours the batch (no wall-clock assertion: EXPLAIN above is the check)
                const res = await sweep.runHealthSweep({ limiter: null, batch: 5, budgetMs: 1 });
                expect(res.candidates).toBeLessThanOrEqual(5);
            } finally {
                await db.execute(`DELETE FROM integration_connections`);
            }
        });

        it("several registered providers: no branch filesorts and each reads at most its batch among 20000 due rows", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            await db.execute(
                `INSERT INTO integration_connections (id, workspace_id, provider, external_account_id, status, refresh_token_enc, access_token_enc, access_token_expires_at, last_health_check_at)
                 SELECT UUID(), CONCAT('w', seq % 50), ELT(1 + seq % 5, 'p1', 'p2', 'p3', 'p4', 'other'), CONCAT('a', seq), IF(seq % 2 = 0, 'error', 'active'), 'x', 'y',
                        DATE_SUB(NOW(3), INTERVAL seq SECOND), NULL
                   FROM seq_1_to_20000`,
            );
            await db.query(`ANALYZE TABLE integration_connections`);
            try {
                const batch = 50;
                const branches = sweep.buildSweepBranches([{ provider: "p1" }, { provider: "p2" }, { provider: "p3", refreshLeadSeconds: 3600 }, { provider: "p4" }], new Date(), batch);
                expect(branches).toHaveLength(16); // 2 statuses x 4 providers x (refresh, health)
                for (const b of branches) {
                    const plan = (await db.query(`EXPLAIN ${b.select}`, b.params))[0];
                    expect(plan.key, b.kind).toBe(b.kind === "refresh" ? "integration_connections_sweep_idx" : "integration_connections_health_idx");
                    expect(String(plan.Extra), `${b.kind}: ${plan.Extra}`).not.toMatch(/filesort|temporary/i);
                    // the index order is the ORDER BY, so the scan stops at the LIMIT instead of reading every due row first
                    const ran = (await db.query(`ANALYZE ${b.select}`, b.params))[0];
                    expect(Number(ran.r_rows), `${b.kind}: read ${ran.r_rows} rows`).toBeLessThanOrEqual(batch);
                }
                for (const p of ["p1", "p2", "p3", "p4"]) adapters.registerAdapter(fakes.createFakeAdapter(p));
                const res = await sweep.runHealthSweep({ limiter: null, batch: 5, budgetMs: 1 });
                expect(res.candidates).toBeLessThanOrEqual(5);
            } finally {
                adapters.resetAdaptersForTests();
                await db.execute(`DELETE FROM integration_connections`);
            }
        });

        it("a registered provider with no rows reads none of the many due rows of other providers", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            await db.execute(
                `INSERT INTO integration_connections (id, workspace_id, provider, external_account_id, status, refresh_token_enc, access_token_enc, access_token_expires_at, last_health_check_at)
                 SELECT UUID(), CONCAT('w', seq % 50), 'other', CONCAT('a', seq), IF(seq % 2 = 0, 'error', 'active'), 'x', 'y', DATE_SUB(NOW(3), INTERVAL seq SECOND), NULL
                   FROM seq_1_to_20000`,
            );
            await db.query(`ANALYZE TABLE integration_connections`);
            try {
                for (const b of sweep.buildSweepBranches([{ provider: "fake" }], new Date(), 50)) {
                    // ANALYZE runs the statement and reports the rows it really read (r_rows), which does not depend on optimizer statistics
                    const plan = (await db.query(`ANALYZE ${b.select}`, b.params))[0];
                    expect(Number(plan.r_rows), `${b.kind}: read ${plan.r_rows} rows with ${plan.key}`).toBe(0);
                }
                const fake = fakes.createFakeAdapter("fake");
                adapters.registerAdapter(fake);
                const res = await sweep.runHealthSweep({ limiter: null, batch: 50 });
                expect(res.candidates).toBe(0);
            } finally {
                adapters.resetAdaptersForTests();
                await db.execute(`DELETE FROM integration_connections`);
            }
        });

        it("has an index for each branch of the sweep query", async () => {
            const idx = (await db.query(`SHOW INDEX FROM integration_connections`)).map((r: any) => `${r.Key_name}:${r.Column_name}`);
            expect(idx).toContain("integration_connections_sweep_idx:access_token_expires_at");
            expect(idx).toContain("integration_connections_health_idx:last_health_check_at");
            // both lead with (status, provider): rows of providers without an adapter are never read
            const cols = (name: string) => idx.filter((x: string) => x.startsWith(`${name}:`)).map((x: string) => x.split(":")[1]);
            expect(cols("integration_connections_sweep_idx")).toEqual(["status", "provider", "access_token_expires_at"]);
            expect(cols("integration_connections_health_idx")).toEqual(["status", "provider", "last_health_check_at"]);
        });

        it("does not check health without a rate limiter permit (fail closed)", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const a = await connect(WS1, "s-nolimit", { accessTokenExpiresAt: new Date(Date.now() + 6 * 3600_000) });
            const denied = await sweep.runHealthSweep({ limiter: { tryAcquire: async () => ({ allowed: false, retryAfterMs: 1000 }) } });
            expect(denied).toMatchObject({ healthChecked: 0, healthSkipped: 1 });
            expect((await sweep.runHealthSweep({ limiter: null })).candidates).toBe(0); // deferred: it waits for its turn
            const none = await sweep.runHealthSweep({ limiter: null, now: () => new Date(Date.now() + 120_000) });
            expect(none).toMatchObject({ healthChecked: 0, healthSkipped: 1 });
            expect(fake.healthCalls).toBe(0);
            expect((await raw(a.id)).last_health_check_at).toBeNull();
            adapters.resetAdaptersForTests();
        });

        it("three bad checks raise one degraded event; an auth failure forces a refresh and invalid_grant needs reauth", async () => {
            await db.execute(`DELETE FROM integration_connections`);
            const fake = fakes.createFakeAdapter("fake");
            fake.health = { status: "unhealthy", message: "provider answered 500" };
            adapters.registerAdapter(fake);
            const a = await connect(WS1, "s-degrade", { accessTokenExpiresAt: new Date(Date.now() + 6 * 3600_000) });
            const day = Date.UTC(2031, 2, 10, 12, 0); // fixed, mid-day UTC: four checks two hours apart stay on one day
            for (let i = 1; i <= 4; i++) await sweep.runHealthSweep({ limiter: allow, now: () => new Date(day + i * 2 * 3600_000) });
            expect(await raw(a.id)).toMatchObject({ last_health_status: "unhealthy", health_error_count: 4, status: "active" });
            expect((await events(a.id, "integration.degraded")).length).toBe(1);

            await db.execute(`DELETE FROM integration_connections`);
            const bad = fakes.createFakeAdapter("fake");
            bad.health = { status: "unhealthy", authFailed: true };
            bad.script = ["invalid_grant"];
            adapters.registerAdapter(bad);
            const b = await connect(WS1, "s-auth", { accessTokenExpiresAt: new Date(Date.now() + 6 * 3600_000) });
            const res = await sweep.runHealthSweep({ limiter: allow });
            expect(res.needsReauth).toBe(1);
            expect((await raw(b.id)).status).toBe("needs_reauth");
            expect((await events(b.id, "integration.needs_reauth")).length).toBe(1);
            adapters.resetAdaptersForTests();
        });
    });

    describe("routes", () => {
        let app: any;
        const WS = "ws-hub-routes";
        const hdr = (user: string, ws = WS) => ({ "x-test-user": user, "x-workspace-id": ws });
        beforeAll(async () => {
            process.env.INTEGRATIONS_HUB_ENABLED = "true";
            const Fastify = (await import("fastify")).default;
            const routes = (await import("../routes/integrations/index.js")).default;
            await db.execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [WS, WS, "u-rowner"]);
            await db.execute(`DELETE FROM workspace_members WHERE workspace_id = ?`, [WS]);
            for (const [u, role] of [["u-admin", "admin"], ["u-member", "member"], ["u-viewer", "viewer"]]) {
                await db.execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [WS, u, role]);
            }
            app = Fastify({ logger: false });
            app.decorate("authenticate", async (req: any, reply: any) => {
                const u = req.headers["x-test-user"];
                if (!u) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "no" } });
                req.auth = { userId: String(u) };
            });
            await app.register(routes);
            await app.ready();
        });
        afterAll(async () => { delete process.env.INTEGRATIONS_HUB_ENABLED; await app?.close(); });

        it("lists connections with health and no secrets, for every role; refuses without auth or workspace", async () => {
            const fake = fakes.createFakeAdapter("fake");
            adapters.registerAdapter(fake);
            const c = await connect(WS, "route-a");
            await db.execute(`UPDATE integration_connections SET last_health_status = 'healthy', last_health_check_at = NOW(3) WHERE id = ?`, [c.id]);
            for (const user of ["u-rowner", "u-admin", "u-member", "u-viewer"]) {
                const res = await app.inject({ method: "GET", url: "/api/v1/integrations/connections", headers: hdr(user) });
                expect(res.statusCode, user).toBe(200);
                const body = res.json();
                expect(body.data.connections.find((x: any) => x.id === c.id)).toMatchObject({ provider: "fake", status: "active", health: { status: "healthy" } });
                expect(res.body).not.toMatch(/SECRET|_enc|lock_owner|gpsb/);
            }
            const filtered = await app.inject({ method: "GET", url: "/api/v1/integrations/connections?provider=nope", headers: hdr("u-admin") });
            expect(filtered.json().data.connections).toHaveLength(0);
            expect((await app.inject({ method: "GET", url: "/api/v1/integrations/connections?bogus=1", headers: hdr("u-admin") })).statusCode).toBe(400);
            expect((await app.inject({ method: "GET", url: "/api/v1/integrations/connections" })).statusCode).toBe(401);
            expect((await app.inject({ method: "GET", url: "/api/v1/integrations/connections", headers: { "x-test-user": "u-admin" } })).statusCode).toBe(400);
            expect((await app.inject({ method: "GET", url: "/api/v1/integrations/connections", headers: hdr("u-stranger") })).statusCode).toBeGreaterThanOrEqual(403);
            const one = await app.inject({ method: "GET", url: `/api/v1/integrations/connections/${c.id}`, headers: hdr("u-viewer") });
            expect(one.statusCode).toBe(200);
            adapters.resetAdaptersForTests();
        });

        it("only owners and admins disconnect; another workspace's id is a 404; an unknown or malformed id is a 404", async () => {
            const c = await connect(WS, "route-b");
            for (const user of ["u-member", "u-viewer"]) {
                const res = await app.inject({ method: "POST", url: `/api/v1/integrations/connections/${c.id}/disconnect`, headers: hdr(user) });
                expect(res.statusCode, user).toBe(403);
            }
            expect((await raw(c.id)).status).toBe("active");
            // a user of another workspace names this workspace's connection id with their own workspace header
            const foreign = await app.inject({ method: "POST", url: `/api/v1/integrations/connections/${c.id}/disconnect`, headers: hdr("u-owner", WS1) });
            expect(foreign.statusCode).toBe(404);
            expect((await app.inject({ method: "GET", url: `/api/v1/integrations/connections/${c.id}`, headers: hdr("u-owner", WS1) })).statusCode).toBe(404);
            expect((await raw(c.id)).status).toBe("active");
            for (const id of ["nope", randomUUID()]) {
                expect((await app.inject({ method: "POST", url: `/api/v1/integrations/connections/${id}/disconnect`, headers: hdr("u-admin") })).statusCode).toBe(404);
            }
            const ok = await app.inject({ method: "POST", url: `/api/v1/integrations/connections/${c.id}/disconnect`, headers: hdr("u-admin") });
            expect(ok.statusCode).toBe(200);
            expect(ok.json().data).toMatchObject({ id: c.id, status: "disconnected" });
            expect((await raw(c.id)).refresh_token_enc).toBeNull();
        });

        it("answers 503 while the flag is off", async () => {
            process.env.INTEGRATIONS_HUB_ENABLED = "false";
            const res = await app.inject({ method: "GET", url: "/api/v1/integrations/connections", headers: hdr("u-admin") });
            process.env.INTEGRATIONS_HUB_ENABLED = "true";
            expect(res.statusCode).toBe(503);
            expect(res.json().error.code).toBe("integrations_disabled");
        });
    });
});
