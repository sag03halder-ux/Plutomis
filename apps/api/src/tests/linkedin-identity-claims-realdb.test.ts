/**
 * Free-trial gate: one LinkedIn person belongs to the first Plutomis user who connects them (migration 189).
 *
 * Skipped unless IDCLAIMS_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and all migrations applied
 * (see CLAUDE.md "Dev stack and testing"). Real database, real webhook service and routes; Unipile is a local fake HTTP server that behaves
 * the way the owner described: every connect makes a NEW account id and the older account of the same LinkedIn person keeps living.
 * No real Unipile, no LinkedIn, no real person's name or email.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FakeUnipileAccounts } from "./helpers/fake-unipile-accounts.js";

const URL_ = process.env.IDCLAIMS_TEST_DATABASE_URL;
const TAG = randomUUID().slice(0, 8);
const UA = `idc-ua-${TAG}`, UB = `idc-ub-${TAG}`, UC = `idc-uc-${TAG}`;
const WA = `idc-wa-${TAG}`, WA2 = `idc-wa2-${TAG}`, WB = `idc-wb-${TAG}`, WC = `idc-wc-${TAG}`;
const EMAIL_A = `claimant-${TAG}@claims.test`;
const NAME_A = "Claimant Zed Quux";
const MIGRATION = join(__dirname, "../../../../infra/database/189-linkedin-identity-claims.sql");

describe.skipIf(!URL_)("LinkedIn identity claims on a real database", () => {
    let execute: any, query: any, queryOne: any;
    let svc: typeof import("../services/unipile-webhook.service.js");
    let claims: typeof import("../lib/linkedin-identity-claims.js");
    let life: typeof import("../lib/linkedin-account-lifecycle.js");
    let app: any;
    const fake = new FakeUnipileAccounts();
    const log: any = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    let n = 0;
    const prov = () => `ACoAAIDC-${TAG}-${++n}`;

    /** A LinkedIn login at Unipile: a NEW account id for the person; any earlier account of theirs stays. */
    function unipileAccount(providerId: string, status = "OK") {
        const id = `idc-acc-${TAG}-${++n}`;
        fake.addAccount({ id, providerId, publicIdentifier: `pub-${providerId}`, name: NAME_A, status });
        return id;
    }
    const connect = (user: string, ws: string, accountId: string) =>
        svc.handleUnipileWebhook(null, { action: "create_from_callback", account_id: accountId, user_id: user, workspace_id: ws }, log);
    const rowsOf = (providerId: string) => query(`SELECT * FROM linkedin_accounts WHERE provider_id = ?`, [providerId]);
    const claimOf = (providerId: string) => queryOne(`SELECT * FROM linkedin_identity_claims WHERE provider_id = ?`, [providerId]);
    const blocksOf = (providerId: string) => query(`SELECT * FROM linkedin_connect_blocks WHERE provider_id = ? ORDER BY blocked_at`, [providerId]);
    const deletes = () => fake.requests.filter((r) => r.method === "DELETE").map((r) => r.path.split("/").pop());
    async function expectBlocked(p: Promise<unknown>) {
        const err: any = await p.then(() => null, (e) => e);
        expect(err?.code).toBe("linkedin_identity_claimed");
        expect(err?.message).toBe(claims.LINKEDIN_CLAIMED_MESSAGE);
    }

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        await fake.start();
        process.env.UNIPILE_API_URL = fake.url;
        process.env.UNIPILE_API_KEY = "fake-unipile-key-for-tests";
        process.env.UNIPILE_WEBHOOK_LOG_FILE = join(process.env.TMPDIR ?? "/tmp", `idc-webhook-${TAG}.log`);
        ({ execute, query, queryOne } = (await import("@plutomis/db")) as any);
        svc = await import("../services/unipile-webhook.service.js");
        claims = await import("../lib/linkedin-identity-claims.js");
        life = await import("../lib/linkedin-account-lifecycle.js");
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'A', ?), (?, 'A2', ?), (?, 'B', ?), (?, 'C', ?)`, [WA, UA, WA2, UA, WB, UB, WC, UC]);
        for (const [w, u] of [[WA, UA], [WA2, UA], [WB, UB], [WC, UC]]) {
            await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'owner', 'api')`, [w, u]);
        }
        await execute(`INSERT INTO \`user\` (id, name, email) VALUES (?, ?, ?), (?, 'Bee Tester', ?), (?, 'Cee Tester', ?)`, [UA, NAME_A, EMAIL_A, UB, `b-${TAG}@claims.test`, UC, `c-${TAG}@claims.test`]);

        const Fastify = (await import("fastify")).default;
        app = Fastify({ logger: false });
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ success: false });
            request.auth = { userId: String(u) };
        });
        app.decorate("db", null);
        await app.register((await import("../routes/linkedin-accounts/index.js")).default);
        await app.ready();
    }, 180_000);

    afterAll(async () => {
        if (execute) {
            await execute(`DELETE FROM linkedin_accounts WHERE user_id IN (?, ?, ?)`, [UA, UB, UC]).catch(() => undefined);
            await execute(`DELETE FROM linkedin_accounts WHERE workspace_id = 'pending-workspace' AND account_id LIKE ?`, [`idc-acc-${TAG}%`]).catch(() => undefined);
            await execute(`DELETE FROM linkedin_identity_claims WHERE provider_id LIKE ?`, [`ACoAAIDC-${TAG}%`]).catch(() => undefined);
            await execute(`DELETE FROM linkedin_connect_blocks WHERE provider_id LIKE ?`, [`ACoAAIDC-${TAG}%`]).catch(() => undefined);
            await execute(`DELETE FROM linkedin_account_aliases WHERE unipile_account_id LIKE ?`, [`idc-acc-${TAG}%`]).catch(() => undefined);
            await execute(`DELETE FROM workspace_members WHERE workspace_id IN (?, ?, ?, ?)`, [WA, WA2, WB, WC]).catch(() => undefined);
            await execute(`DELETE FROM workspaces WHERE id IN (?, ?, ?, ?)`, [WA, WA2, WB, WC]).catch(() => undefined);
            await execute(`DELETE FROM \`user\` WHERE id IN (?, ?, ?)`, [UA, UB, UC]).catch(() => undefined);
        }
        await app?.close();
        await fake.stop();
    });

    it("the first connect creates the claim for the connecting user and the account as before", async () => {
        const p = prov();
        const acc = unipileAccount(p);
        await connect(UA, WA, acc);
        const rows = await rowsOf(p);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ workspace_id: WA, user_id: UA, account_id: acc, status: "active" });
        const c = await claimOf(p);
        expect(c).toMatchObject({ first_user_id: UA, first_user_email: EMAIL_A, first_workspace_id: WA, released_at: null, release_count: 0 });
        expect(await blocksOf(p)).toHaveLength(0);
        expect(deletes()).toEqual([]);
    });

    it("the same user connecting again (after removing the account) revives the same row, keeps the claim, and the earlier Unipile account is cleaned up", async () => {
        const p = prov();
        const acc1 = unipileAccount(p);
        await connect(UA, WA, acc1);
        const rowId = (await rowsOf(p))[0].id;
        const claimBefore = await claimOf(p);
        // removed before rows were kept: our row is marked removed but the Unipile account still lives
        await life.retireLinkedInAccounts({ id: rowId }, "user_remove");
        expect(fake.accounts.has(acc1)).toBe(true);
        fake.requests = [];
        const acc2 = unipileAccount(p);
        await connect(UA, WA, acc2);
        const rows = await rowsOf(p);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: rowId, account_id: acc2, status: "active", removed_at: null });
        expect((await claimOf(p)).id).toBe(claimBefore.id);
        expect(await blocksOf(p)).toHaveLength(0);
        // one LinkedIn profile, one Unipile account for one user
        expect(deletes()).toEqual([acc1]);
        expect(fake.accounts.has(acc1)).toBe(false);
        expect(fake.accounts.has(acc2)).toBe(true);
    });

    it("a different user is BLOCKED: no row, placeholder gone, only the NEW Unipile account is deleted, the claimant's stays live, the block is recorded", async () => {
        const p = prov();
        const accA = unipileAccount(p);
        await connect(UA, WA, accA);
        const claimantRow = (await rowsOf(p))[0];
        fake.requests = [];
        // Unipile makes a NEW account for the second login and keeps the first one
        const accB = unipileAccount(p);
        const placeholder = randomUUID();
        await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status) VALUES (?, 'pending-workspace', ?, 'pending-provider', 'pending-user', ?, 'connecting')`, [placeholder, accB, `placeholder-${accB}`]);

        await expectBlocked(connect(UB, WB, accB));

        const rows = await rowsOf(p);
        expect(rows).toHaveLength(1); // nothing created for UB
        expect(rows[0]).toMatchObject({ id: claimantRow.id, user_id: UA, workspace_id: WA, account_id: accA, status: "active", removed_at: null });
        expect(await query(`SELECT id FROM linkedin_accounts WHERE id = ? OR account_id = ?`, [placeholder, accB])).toEqual([]);
        expect(deletes()).toEqual([accB]); // only the id of THIS attempt
        expect(fake.accounts.has(accB)).toBe(false);
        expect(fake.accounts.has(accA)).toBe(true); // the claimant's Unipile account is untouched and still live
        const blocks = await blocksOf(p);
        expect(blocks).toHaveLength(1);
        expect(blocks[0]).toMatchObject({ attempting_user_id: UB, attempting_workspace_id: WB, unipile_account_id: accB, unipile_deleted: 1, unipile_action: "deleted", reason: "different_user", source: "hosted", seen_at: null });
        expect(blocks[0].claim_id).toBe((await claimOf(p)).id);
        // the claim still belongs to the first user
        expect((await claimOf(p)).first_user_id).toBe(UA);
        // what UB is told: the message, nothing about the claimant
        const notice = await claims.latestUnseenBlock(UB);
        expect(notice?.message).toBe(claims.LINKEDIN_CLAIMED_MESSAGE);
        const wire = JSON.stringify(notice) + claims.LINKEDIN_CLAIMED_MESSAGE;
        for (const secret of [EMAIL_A, NAME_A, UA, WA, p]) expect(wire).not.toContain(secret);
        expect(await claims.latestUnseenBlock(UC)).toBeNull();
    });

    it("the hosted callback answers 409 with the code, and a second arrival after the notice already refused it answers the same", async () => {
        const p = prov();
        await connect(UA, WA, unipileAccount(p));
        const accB = unipileAccount(p);
        const post = (user: string, ws: string, account_id: string) => app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/callback", headers: { "x-test-user": user }, payload: { action: "create_from_callback", account_id, user_id: user, workspace_id: ws } });
        const first = await post(UB, WB, accB);
        expect(first.statusCode).toBe(409);
        expect(first.json().error).toEqual({ code: "linkedin_identity_claimed", message: claims.LINKEDIN_CLAIMED_MESSAGE });
        // the browser's own call arrives after the account is gone at Unipile (Unipile's notice came first): same answer
        const second = await post(UB, WB, accB);
        expect(second.statusCode).toBe(409);
        expect(second.json().error.code).toBe("linkedin_identity_claimed");
        expect(await blocksOf(p)).toHaveLength(1);
        for (const body of [first.body, second.body]) for (const secret of [EMAIL_A, NAME_A, UA, WA]) expect(body).not.toContain(secret);
    });

    it("the Accounts page reads and dismisses the result through the API, only for the signed-in user", async () => {
        const p = prov();
        await connect(UA, WA, unipileAccount(p));
        await expectBlocked(connect(UB, WB, unipileAccount(p)));
        const get = (user?: string) => app.inject({ method: "GET", url: "/api/v1/linkedin-accounts/connect-result", headers: user ? { "x-test-user": user } : {} });
        expect((await get()).statusCode).toBe(401);
        const mine = (await get(UB)).json();
        expect(mine.data.blocked).toMatchObject({ code: "linkedin_identity_claimed", message: claims.LINKEDIN_CLAIMED_MESSAGE });
        for (const secret of [EMAIL_A, NAME_A, UA, WA, p]) expect(JSON.stringify(mine)).not.toContain(secret);
        expect((await get(UC)).json().data.blocked).toBeNull();
        expect((await get(UA)).json().data.blocked).toBeNull();
        const dismiss = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/connect-result/dismiss", headers: { "x-test-user": UB }, payload: {} });
        expect(dismiss.statusCode).toBe(200);
        expect((await get(UB)).json().data.blocked).toBeNull();
    });

    it("still blocked after the first user removed their account (removing never releases the claim)", async () => {
        const p = prov();
        const accA = unipileAccount(p);
        await connect(UA, WA, accA);
        await life.retireLinkedInAccounts({ id: (await rowsOf(p))[0].id }, "user_remove");
        expect((await rowsOf(p))[0].removed_at).not.toBeNull();
        await expectBlocked(connect(UB, WB, unipileAccount(p)));
        expect((await rowsOf(p)).filter((r: any) => r.user_id === UB)).toEqual([]);
        expect((await claimOf(p)).first_user_id).toBe(UA);
    });

    it("still blocked after the first user's rows and workspace were deleted", async () => {
        const p = prov();
        const WTMP = `idc-wtmp-${TAG}-${n}`;
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'Tmp', ?)`, [WTMP, UA]);
        await connect(UA, WTMP, unipileAccount(p));
        await execute(`DELETE FROM linkedin_accounts WHERE workspace_id = ?`, [WTMP]);
        await execute(`DELETE FROM workspaces WHERE id = ?`, [WTMP]);
        expect(await rowsOf(p)).toEqual([]);
        await expectBlocked(connect(UB, WB, unipileAccount(p)));
        expect(await rowsOf(p)).toEqual([]);
        expect((await claimOf(p)).first_user_id).toBe(UA);
    });

    it("an organization colleague who can open the same workspace is blocked too (different user id)", async () => {
        const p = prov();
        await connect(UA, WA, unipileAccount(p));
        await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'member', 'api')`, [WA, UC]);
        await expectBlocked(connect(UC, WA, unipileAccount(p)));
        expect(await rowsOf(p)).toHaveLength(1);
        await execute(`DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?`, [WA, UC]);
    });

    it("a reconnect of an existing account (same Unipile id) by its owner, or the workspace owner, is not gated", async () => {
        const p = prov();
        const WM = `idc-wm-${TAG}`;
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'M', ?)`, [WM, UC]);
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'owner', 'api'), (?, ?, 'member', 'api')`, [WM, UC, WM, UB]);
        const acc = unipileAccount(p, "CREDENTIALS");
        await connect(UB, WM, acc); // UB (a member) connected it first
        fake.requests = [];
        await connect(UB, WM, acc); // UB reconnects: same id
        await connect(UC, WM, acc); // the workspace owner reconnects it: same id, allowed by the reconnect rule
        expect(await blocksOf(p)).toEqual([]);
        expect(deletes()).toEqual([]);
        expect(fake.accounts.has(acc)).toBe(true);
        expect((await claimOf(p)).first_user_id).toBe(UB);
        await execute(`DELETE FROM linkedin_accounts WHERE workspace_id = ?`, [WM]);
        await execute(`DELETE FROM workspace_members WHERE workspace_id = ?`, [WM]);
        await execute(`DELETE FROM workspaces WHERE id = ?`, [WM]);
    });

    it("defensive guard: if Unipile ever handed back the claimant's own id it is NOT deleted, and the connect is still refused", async () => {
        const p = prov();
        const accA = unipileAccount(p);
        await connect(UA, WA, accA);
        fake.requests = [];
        await expectBlocked(connect(UB, WB, accA)); // same id, another user, another workspace
        expect(deletes()).toEqual([]);
        expect(fake.accounts.has(accA)).toBe(true);
        const rows = await rowsOf(p);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ user_id: UA, workspace_id: WA, account_id: accA, status: "active" });
        const b = await blocksOf(p);
        expect(b).toHaveLength(1);
        expect(b[0]).toMatchObject({ unipile_deleted: 0, unipile_action: "kept_in_use" });
        expect(log.warn).toHaveBeenCalled();
        // an alias of the claimant's row is guarded the same way
        expect(await claims.unipileIdIsInUse(accA)).toBe(true);
        expect(await claims.unipileIdIsInUse(`never-seen-${TAG}`)).toBe(false);
    });

    it("a released claim lets the next person connect and claims it for them; the first user is then the one blocked", async () => {
        const p = prov();
        await connect(UA, WA, unipileAccount(p));
        const c = await claimOf(p);
        await expectBlocked(connect(UB, WB, unipileAccount(p)));
        expect(await claims.releaseClaim(c.id, "test-admin")).toBe(true);
        expect(await claims.releaseClaim(c.id, "test-admin")).toBe(false); // already released
        expect(await claimOf(p)).toMatchObject({ released_by: "test-admin" });
        // the first user's old row is theirs and stays; UB can now connect in their workspace
        const accB = unipileAccount(p);
        // the old row is still live in WA for UA: UB cannot open WA, so the existing refusal for foreign rows applies, not the claim
        await life.retireLinkedInAccounts({ userId: UA }, "user_remove");
        await connect(UB, WB, accB);
        const after = await claimOf(p);
        expect(after).toMatchObject({ first_user_id: UB, released_at: null, released_by: null, release_count: 1 });
        expect((await rowsOf(p)).filter((r: any) => r.workspace_id === WB && !r.removed_at)).toHaveLength(1);
        await expectBlocked(connect(UA, WA, unipileAccount(p)));
    });

    it("a concurrent pair of first connects by two users ends with exactly one claimant", async () => {
        const p = prov();
        const results = await Promise.allSettled([connect(UA, WA, unipileAccount(p)), connect(UB, WB, unipileAccount(p))]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        const live = (await rowsOf(p)).filter((r: any) => !r.removed_at);
        expect(live).toHaveLength(1);
        expect((await claimOf(p)).first_user_id).toBe(live[0].user_id);
    });

    it("a connect before the ledger knew the person is decided by the earliest existing row (lazy backfill)", async () => {
        const p = prov();
        await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'Old', 'active', '2024-01-01 00:00:00', NOW())`, [randomUUID(), WA, `idc-acc-${TAG}-legacy-${n}`, p, UA]);
        expect(await claimOf(p)).toBeNull();
        await expectBlocked(connect(UB, WB, unipileAccount(p)));
        expect((await claimOf(p)).first_user_id).toBe(UA);
    });

    describe("migration 189", () => {
        async function runMigration() {
            const mysql = await import("mysql2/promise");
            const conn = await mysql.createConnection({ uri: URL_, multipleStatements: true });
            try { await conn.query(readFileSync(MIGRATION, "utf8")); } finally { await conn.end(); }
        }

        it("backfills one claim per person from the earliest row (removed rows too), skips placeholders, and is re-runnable", async () => {
            const pOld = prov(), pRemoved = prov(), pPlaceholder = prov();
            const ins = (ws: string, user: string, provider: string, created: string, extra = "") =>
                execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, created_at, updated_at${extra ? ", removed_at, removed_reason" : ""}) VALUES (?, ?, ?, ?, ?, 'X', 'active', ?, NOW()${extra ? ", NOW(), 'user_remove'" : ""})`, [randomUUID(), ws, extra ? "" : `idc-acc-${TAG}-bf-${++n}`, provider, user, created]);
            // two users have rows of the same person: the earlier one is the claimant
            await ins(WB, UB, pOld, "2025-06-01 00:00:00");
            await ins(WA, UA, pOld, "2025-03-01 00:00:00");
            // a removed row still counts
            await ins(WA, UA, pRemoved, "2025-02-01 00:00:00", "removed");
            // an unfinished placeholder does not
            await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status) VALUES (?, 'pending-workspace', ?, ?, 'pending-user', 'p', 'connecting')`, [randomUUID(), `idc-acc-${TAG}-ph`, pPlaceholder]);
            await execute(`DELETE FROM linkedin_identity_claims WHERE provider_id IN (?, ?, ?)`, [pOld, pRemoved, pPlaceholder]);
            await runMigration();
            const old = await claimOf(pOld);
            expect(old).toMatchObject({ first_user_id: UA, first_user_email: EMAIL_A, first_workspace_id: WA });
            expect(await claimOf(pRemoved)).toMatchObject({ first_user_id: UA });
            expect(await claimOf(pPlaceholder)).toBeNull();
            const total = await queryOne(`SELECT COUNT(*) AS n FROM linkedin_identity_claims`);
            await runMigration();
            await runMigration();
            expect((await claimOf(pOld)).id).toBe(old.id); // INSERT IGNORE: nothing changes on a re-run
            expect((await queryOne(`SELECT COUNT(*) AS n FROM linkedin_identity_claims`)).n).toBe(total.n);
            expect(await query(`SELECT provider_id FROM linkedin_identity_claims GROUP BY provider_id HAVING COUNT(*) > 1`)).toEqual([]);
        });
    });

    // ---- 2026-12-03: a reconnect never drops the account from the Accounts page before the new one is in place -------------------------
    const statusNotice = (accountId: string, message: string) => svc.handleUnipileWebhook(null, { AccountStatus: { account_id: accountId, message } }, log);
    async function liveAccountWithNewLogin() {
        const p = prov();
        const acc1 = unipileAccount(p);
        await connect(UA, WA, acc1);
        const rowId = (await rowsOf(p))[0].id;
        fake.requests = [];
        const acc2 = unipileAccount(p);
        return { p, acc1, acc2, rowId };
    }
    async function expectSwitchedAndKept(p: string, rowId: string, acc1: string, acc2: string) {
        const rows = await rowsOf(p);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: rowId, account_id: acc2, status: "active", removed_at: null });
        // the old Unipile account goes only once the new one is in place; its DELETED notice then leaves the account alone
        await statusNotice(acc1, "DELETED");
        expect((await rowsOf(p))[0]).toMatchObject({ id: rowId, account_id: acc2, removed_at: null });
    }

    it("reconnecting a live account: the status notice for the new id first, then the connect: one row, new id, nothing removed", async () => {
        const { p, acc1, acc2, rowId } = await liveAccountWithNewLogin();
        await statusNotice(acc2, "OK");
        expect((await rowsOf(p))[0]).toMatchObject({ id: rowId, account_id: acc1 }); // the notice alone does not touch the row
        await connect(UA, WA, acc2);
        expect(deletes()).toEqual([acc1]);
        await expectSwitchedAndKept(p, rowId, acc1, acc2);
    });

    it("reconnecting a live account: the connect first, then a late status notice for the new id: the old id is never written back", async () => {
        const { p, acc1, acc2, rowId } = await liveAccountWithNewLogin();
        await connect(UA, WA, acc2);
        await statusNotice(acc2, "OK");
        await expectSwitchedAndKept(p, rowId, acc1, acc2);
    });

    it("the exact 2026-12-03 order: a status notice for the new id is mid-way when the reconnect saves the new id", async () => {
        const { p, acc1, acc2, rowId } = await liveAccountWithNewLogin();
        // the old code's status handler found the row by LinkedIn profile, fetched the row's OLD account (still alive then), and was waiting
        // on the profile fetch when the reconnect switched the row; it then wrote the old id back
        const release = fake.hold("GET", /^\/api\/v1\/users\//);
        const notice = statusNotice(acc2, "OK");
        await new Promise((r) => setTimeout(r, 400));
        await connect(UA, WA, acc2);
        release();
        await notice;
        await expectSwitchedAndKept(p, rowId, acc1, acc2);
    });

    it("reconnecting a live account: the connect and the status notice at the same moment (the 2026-12-03 race)", async () => {
        for (let i = 0; i < 3; i++) {
            const { p, acc1, acc2, rowId } = await liveAccountWithNewLogin();
            await Promise.all([connect(UA, WA, acc2), statusNotice(acc2, "OK"), statusNotice(acc2, "CONNECTING")]);
            await expectSwitchedAndKept(p, rowId, acc1, acc2);
        }
    });

    it("an account left holding an id it already replaced is not removed by that id's DELETED notice", async () => {
        const { p, acc1, acc2, rowId } = await liveAccountWithNewLogin();
        await connect(UA, WA, acc2);
        // the state the old bug produced: the row back on the replaced id
        await execute(`UPDATE linkedin_accounts SET account_id = ? WHERE id = ?`, [acc1, rowId]);
        await statusNotice(acc1, "DELETED");
        expect((await rowsOf(p))[0]).toMatchObject({ id: rowId, removed_at: null });
    });

    it("the earlier Unipile accounts are not deleted while the account does not hold the new id", async () => {
        const { p, acc1, acc2, rowId } = await liveAccountWithNewLogin();
        const r = await claims.deleteSupersededUnipileAccounts(rowId, acc2, [acc1], log);
        expect(r).toEqual({ deleted: 0, already_gone: 0, failed: 0 });
        expect(deletes()).toEqual([]);
        expect(fake.accounts.has(acc1)).toBe(true);
        expect((await rowsOf(p))[0]).toMatchObject({ account_id: acc1, removed_at: null });
    });
});
