/**
 * Connecting a LinkedIn account through the hosted flow NEVER moves an existing account row between workspaces.
 *
 * Skipped unless NOMOVE_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and all migrations applied
 * (see CLAUDE.md "Dev stack and testing"). Real database, real webhook service and routes; Unipile is a local fake HTTP server where every
 * connect makes a NEW account id and the older account of the same LinkedIn person keeps living. No real Unipile, no LinkedIn, no real names.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FakeUnipileAccounts } from "./helpers/fake-unipile-accounts.js";

const URL_ = process.env.NOMOVE_TEST_DATABASE_URL;
const TAG = randomUUID().slice(0, 8);
const UA = `nm-ua-${TAG}`, UB = `nm-ub-${TAG}`;
const WA = `nm-wa-${TAG}`, WA2 = `nm-wa2-${TAG}`, WB = `nm-wb-${TAG}`;
const OTHER_MESSAGE = "This LinkedIn account is already connected in another of your workspaces. To use it here, open that workspace, go to Accounts and move it, or remove it there first.";

describe.skipIf(!URL_)("hosted connect never moves an account between workspaces", () => {
    let execute: any, query: any, queryOne: any;
    let svc: typeof import("../services/unipile-webhook.service.js");
    let claims: typeof import("../lib/linkedin-identity-claims.js");
    let life: typeof import("../lib/linkedin-account-lifecycle.js");
    let app: any;
    const fake = new FakeUnipileAccounts();
    const log: any = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    let n = 0;
    const prov = () => `ACoAANM-${TAG}-${++n}`;

    function unipileAccount(providerId: string) {
        const id = `nm-acc-${TAG}-${++n}`;
        fake.addAccount({ id, providerId, publicIdentifier: `pub-${providerId}`, name: "Person Qux", status: "OK" });
        return id;
    }
    const connect = (user: string, ws: string, accountId: string) =>
        svc.handleUnipileWebhook(null, { action: "create_from_callback", account_id: accountId, user_id: user, workspace_id: ws }, log);
    const rowsOf = (providerId: string) => query(`SELECT * FROM linkedin_accounts WHERE provider_id = ? ORDER BY created_at, id`, [providerId]);
    const blocksOf = (providerId: string) => query(`SELECT * FROM linkedin_connect_blocks WHERE provider_id = ? ORDER BY blocked_at`, [providerId]);
    const deletes = () => fake.requests.filter((r) => r.method === "DELETE").map((r) => r.path.split("/").pop());
    const placeholder = async (accountId: string) => {
        const id = randomUUID();
        await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status) VALUES (?, 'pending-workspace', ?, 'pending-provider', 'pending-user', ?, 'connecting')`, [id, accountId, `placeholder-${accountId}`]);
        return id;
    };
    async function expectOtherWorkspace(p: Promise<unknown>) {
        const err: any = await p.then(() => null, (e) => e);
        expect(err?.code).toBe("linkedin_in_other_workspace");
        expect(err?.message).toBe(OTHER_MESSAGE);
    }
    /** a person live in WA with a campaign, a lead sheet and a lead that all point at the row */
    async function liveInA(p: string) {
        const accA = unipileAccount(p);
        await connect(UA, WA, accA);
        const row = (await rowsOf(p))[0];
        const camp = randomUUID(), sheet = randomUUID(), lead = randomUUID();
        await execute(`INSERT INTO campaigns (id, workspace_id, name, status, linkedin_account_id) VALUES (?, ?, 'C', 'paused', ?)`, [camp, WA, row.id]);
        await execute(`INSERT INTO lead_sheets (id, workspace_id, name, linkedin_account_id) VALUES (?, ?, 'S', ?)`, [sheet, WA, row.id]);
        await execute(`INSERT INTO leads (id, workspace_id, assigned_account_id) VALUES (?, ?, ?)`, [lead, WA, row.id]).catch(() => undefined);
        return { accA, row, camp, sheet, lead };
    }
    async function expectUntouched(p: string, ref: { accA: string; row: any; camp: string; sheet: string }) {
        const rows = await rowsOf(p);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: ref.row.id, workspace_id: WA, user_id: UA, account_id: ref.accA, status: "active", removed_at: null });
        expect((await queryOne(`SELECT linkedin_account_id, workspace_id FROM campaigns WHERE id = ?`, [ref.camp]))).toEqual({ linkedin_account_id: ref.row.id, workspace_id: WA });
        expect((await queryOne(`SELECT linkedin_account_id, workspace_id FROM lead_sheets WHERE id = ?`, [ref.sheet]))).toEqual({ linkedin_account_id: ref.row.id, workspace_id: WA });
        expect(fake.accounts.has(ref.accA)).toBe(true); // the existing row's Unipile account is live and untouched
    }

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        await fake.start();
        process.env.UNIPILE_API_URL = fake.url;
        process.env.UNIPILE_API_KEY = "fake-unipile-key-for-tests";
        process.env.UNIPILE_WEBHOOK_LOG_FILE = join(process.env.TMPDIR ?? "/tmp", `nm-webhook-${TAG}.log`);
        delete process.env.UNIPILE_WEBHOOK_SECRET;
        ({ execute, query, queryOne } = (await import("@plutomis/db")) as any);
        svc = await import("../services/unipile-webhook.service.js");
        claims = await import("../lib/linkedin-identity-claims.js");
        life = await import("../lib/linkedin-account-lifecycle.js");
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'A', ?), (?, 'A2', ?), (?, 'B', ?)`, [WA, UA, WA2, UA, WB, UB]);
        for (const [w, u] of [[WA, UA], [WA2, UA], [WB, UB]]) {
            await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'owner', 'api')`, [w, u]);
        }
        await execute(`INSERT INTO \`user\` (id, name, email) VALUES (?, 'Aye Tester', ?), (?, 'Bee Tester', ?)`, [UA, `a-${TAG}@nomove.test`, UB, `b-${TAG}@nomove.test`]);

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
            await execute(`DELETE FROM campaigns WHERE workspace_id IN (?, ?, ?)`, [WA, WA2, WB]).catch(() => undefined);
            await execute(`DELETE FROM lead_sheets WHERE workspace_id IN (?, ?, ?)`, [WA, WA2, WB]).catch(() => undefined);
            await execute(`DELETE FROM leads WHERE workspace_id IN (?, ?, ?)`, [WA, WA2, WB]).catch(() => undefined);
            await execute(`DELETE FROM linkedin_accounts WHERE user_id IN (?, ?)`, [UA, UB]).catch(() => undefined);
            await execute(`DELETE FROM linkedin_accounts WHERE workspace_id = 'pending-workspace' AND account_id LIKE ?`, [`nm-acc-${TAG}%`]).catch(() => undefined);
            await execute(`DELETE FROM linkedin_identity_claims WHERE provider_id LIKE ?`, [`ACoAANM-${TAG}%`]).catch(() => undefined);
            await execute(`DELETE FROM linkedin_connect_blocks WHERE provider_id LIKE ?`, [`ACoAANM-${TAG}%`]).catch(() => undefined);
            await execute(`DELETE FROM linkedin_account_aliases WHERE unipile_account_id LIKE ?`, [`nm-acc-${TAG}%`]).catch(() => undefined);
            await execute(`DELETE FROM workspace_members WHERE workspace_id IN (?, ?, ?)`, [WA, WA2, WB]).catch(() => undefined);
            await execute(`DELETE FROM workspaces WHERE id IN (?, ?, ?)`, [WA, WA2, WB]).catch(() => undefined);
            await execute(`DELETE FROM \`user\` WHERE id IN (?, ?)`, [UA, UB]).catch(() => undefined);
        }
        await app?.close();
        await fake.stop();
    });

    it("the same user connects from workspace B while the person is live in A: refused, nothing moves, only the new Unipile account is deleted", async () => {
        const p = prov();
        const ref = await liveInA(p);
        const accB = unipileAccount(p);
        const ph = await placeholder(accB);
        fake.requests = [];

        await expectOtherWorkspace(connect(UA, WA2, accB));

        await expectUntouched(p, ref);
        expect(await query(`SELECT id FROM linkedin_accounts WHERE id = ? OR account_id = ?`, [ph, accB])).toEqual([]); // placeholder gone
        expect(deletes()).toEqual([accB]); // only the id of THIS attempt
        expect(fake.accounts.has(accB)).toBe(false);
        const blocks = await blocksOf(p);
        expect(blocks).toHaveLength(1);
        expect(blocks[0]).toMatchObject({ attempting_user_id: UA, attempting_workspace_id: WA2, unipile_account_id: accB, unipile_deleted: 1, unipile_action: "deleted", reason: "other_workspace", source: "hosted", seen_at: null });
        // no new row anywhere for the target workspace
        expect(await query(`SELECT id FROM linkedin_accounts WHERE workspace_id = ?`, [WA2])).toEqual([]);
        // what the person is told: the words, nothing about the other workspace
        const notice = await claims.latestUnseenBlock(UA);
        expect(notice).toMatchObject({ code: "linkedin_in_other_workspace", message: OTHER_MESSAGE });
        for (const secret of [WA, ref.row.id, p, ref.accA]) expect(JSON.stringify(notice)).not.toContain(secret);
    });

    it("the existing row's older Unipile accounts (an alias) are never deleted either", async () => {
        const p = prov();
        const ref = await liveInA(p);
        const oldAlias = unipileAccount(p); // an earlier Unipile account of the same row that still lives at Unipile
        await execute(`INSERT INTO linkedin_account_aliases (unipile_account_id, account_row_id, workspace_id) VALUES (?, ?, ?)`, [oldAlias, ref.row.id, WA]);
        const accB = unipileAccount(p);
        fake.requests = [];
        await expectOtherWorkspace(connect(UA, WA2, accB));
        expect(deletes()).toEqual([accB]);
        expect(fake.accounts.has(oldAlias)).toBe(true);
        await expectUntouched(p, ref);
    });

    it("if Unipile hands back the very Unipile id the existing row uses, it is refused and that id is NOT deleted", async () => {
        const p = prov();
        const ref = await liveInA(p);
        fake.requests = [];
        await expectOtherWorkspace(connect(UA, WA2, ref.accA));
        expect(deletes()).toEqual([]);
        await expectUntouched(p, ref);
        expect((await blocksOf(p))[0]).toMatchObject({ reason: "other_workspace", unipile_action: "kept_in_use", unipile_deleted: 0 });
    });

    it("the browser callback answers 409 linkedin_in_other_workspace, again when it arrives after the notice already refused it, and the Accounts page can read and dismiss it", async () => {
        const p = prov();
        const ref = await liveInA(p);
        const accB = unipileAccount(p);
        const post = (user: string, ws: string, account_id: string) => app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/callback", headers: { "x-test-user": user }, payload: { action: "create_from_callback", account_id, user_id: user, workspace_id: ws } });
        const first = await post(UA, WA2, accB);
        expect(first.statusCode).toBe(409);
        expect(first.json().error).toEqual({ code: "linkedin_in_other_workspace", message: OTHER_MESSAGE });
        // the account is gone at Unipile now: the second arrival is answered from the recorded block
        const second = await post(UA, WA2, accB);
        expect(second.statusCode).toBe(409);
        expect(second.json().error.code).toBe("linkedin_in_other_workspace");
        expect(await blocksOf(p)).toHaveLength(1);
        await expectUntouched(p, ref);

        const get = (user?: string) => app.inject({ method: "GET", url: "/api/v1/linkedin-accounts/connect-result", headers: user ? { "x-test-user": user } : {} });
        expect((await get(UA)).json().data.blocked).toMatchObject({ code: "linkedin_in_other_workspace", message: OTHER_MESSAGE });
        expect((await get(UB)).json().data.blocked).toBeNull();
        const dismiss = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/connect-result/dismiss", headers: { "x-test-user": UA }, payload: {} });
        expect(dismiss.statusCode).toBe(200);
        expect((await get(UA)).json().data.blocked).toBeNull();
    });

    it("entry point: Unipile's native notice (name = user|workspace) refuses the same way and answers 200 so Unipile does not retry", async () => {
        const p = prov();
        const ref = await liveInA(p);
        const accB = unipileAccount(p);
        fake.requests = [];
        const res = await app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/callback", payload: { account_id: accB, name: `${UA}|${WA2}`, status: "CREATION_SUCCESS" } });
        expect(res.statusCode).toBe(200);
        expect(deletes()).toEqual([accB]);
        expect((await blocksOf(p))[0]).toMatchObject({ reason: "other_workspace" });
        await expectUntouched(p, ref);
    });

    it("entry point: the legacy CREATION_SUCCESS webhook (status + name) refuses the same way and does not throw", async () => {
        const p = prov();
        const ref = await liveInA(p);
        const accB = unipileAccount(p);
        fake.requests = [];
        const out = await svc.handleUnipileWebhook(null, { status: "CREATION_SUCCESS", account_id: accB, name: `${UA}|${WA2}` }, log);
        expect(JSON.stringify(out)).toContain("another workspace");
        expect(deletes()).toEqual([accB]);
        expect((await blocksOf(p))[0]).toMatchObject({ reason: "other_workspace" });
        await expectUntouched(p, ref);
    });

    it("a different user is still blocked by the identity gate first, with its own message and reason", async () => {
        const p = prov();
        const ref = await liveInA(p);
        const accB = unipileAccount(p);
        fake.requests = [];
        const err: any = await connect(UB, WB, accB).then(() => null, (e) => e);
        expect(err?.code).toBe("linkedin_identity_claimed");
        expect(err?.message).toBe(claims.LINKEDIN_CLAIMED_MESSAGE);
        expect((await blocksOf(p))[0]).toMatchObject({ reason: "different_user", attempting_user_id: UB });
        expect(deletes()).toEqual([accB]);
        await expectUntouched(p, ref);
    });

    it("the same user reconnects in the SAME workspace (a new Unipile id): updated in place, workspace and references unchanged", async () => {
        const p = prov();
        const ref = await liveInA(p);
        const acc2 = unipileAccount(p);
        await connect(UA, WA, acc2);
        const rows = await rowsOf(p);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: ref.row.id, workspace_id: WA, user_id: UA, account_id: acc2, status: "active", removed_at: null });
        expect((await queryOne(`SELECT linkedin_account_id FROM campaigns WHERE id = ?`, [ref.camp]))!.linkedin_account_id).toBe(ref.row.id);
        expect(await blocksOf(p)).toEqual([]);
    });

    it("a reconnect with the same Unipile id (the reconnect link) in the same workspace is updated in place and nothing is deleted", async () => {
        const p = prov();
        const ref = await liveInA(p);
        fake.requests = [];
        await connect(UA, WA, ref.accA);
        await expectUntouched(p, ref);
        expect(deletes()).toEqual([]);
        expect(await blocksOf(p)).toEqual([]);
    });

    it("a removed row of the person in THIS workspace is revived with the same id (as before)", async () => {
        const p = prov();
        const ref = await liveInA(p);
        await life.retireLinkedInAccounts({ id: ref.row.id }, "user_remove");
        const acc2 = unipileAccount(p);
        await connect(UA, WA, acc2);
        const rows = await rowsOf(p);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: ref.row.id, workspace_id: WA, account_id: acc2, status: "active", removed_at: null });
        expect(await blocksOf(p)).toEqual([]);
    });

    it("a removed row of the person only in ANOTHER workspace is ignored: it neither blocks the connect nor is moved here", async () => {
        const p = prov();
        const ref = await liveInA(p);
        await life.retireLinkedInAccounts({ id: ref.row.id }, "user_remove");
        const acc2 = unipileAccount(p);
        await connect(UA, WA2, acc2);
        const rows = await rowsOf(p);
        expect(rows).toHaveLength(2);
        const old = rows.find((r: any) => r.id === ref.row.id);
        const fresh = rows.find((r: any) => r.id !== ref.row.id);
        expect(old).toMatchObject({ workspace_id: WA }); // the removed row stays where it was
        expect(old.removed_at).not.toBeNull();
        expect(fresh).toMatchObject({ workspace_id: WA2, account_id: acc2, status: "active", removed_at: null });
        expect(await blocksOf(p)).toEqual([]);
    });

    it("a removed row here does not let the connect bypass a LIVE row of the person in another workspace: refused", async () => {
        const p = prov();
        const accA = unipileAccount(p);
        await connect(UA, WA, accA);
        const rowA = (await rowsOf(p))[0];
        // a second row of the same person in WA2 (older data), removed; the live one is in WA
        const removedHere = randomUUID();
        await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, removed_at, removed_reason) VALUES (?, ?, ?, ?, ?, 'x', 'active', NOW(), 'user_remove')`, [removedHere, WA2, `nm-acc-${TAG}-gone-${++n}`, p, UA]);
        const accB = unipileAccount(p);
        await expectOtherWorkspace(connect(UA, WA2, accB));
        const rows = await rowsOf(p);
        expect(rows.find((r: any) => r.id === removedHere).removed_at).not.toBeNull(); // not revived
        expect(rows.find((r: any) => r.id === rowA.id)).toMatchObject({ workspace_id: WA, removed_at: null });
    });

    it("a live row in this workspace wins even if the person is also live in another (older data): updated here, no refusal", async () => {
        const p = prov();
        const accA = unipileAccount(p);
        await connect(UA, WA, accA);
        const rowIdHere = randomUUID();
        await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status) VALUES (?, ?, ?, ?, ?, 'x', 'active')`, [rowIdHere, WA2, `nm-acc-${TAG}-dup-${++n}`, p, UA]);
        const acc3 = unipileAccount(p);
        await connect(UA, WA2, acc3);
        const rows = await rowsOf(p);
        expect(rows.find((r: any) => r.id === rowIdHere)).toMatchObject({ workspace_id: WA2, account_id: acc3 });
        expect(rows.find((r: any) => r.workspace_id === WA)).toMatchObject({ account_id: accA });
        expect(await blocksOf(p)).toEqual([]);
    });

    it("the first-ever connect is unchanged: a new row, the claim, no block", async () => {
        const p = prov();
        const acc = unipileAccount(p);
        fake.requests = [];
        await connect(UA, WA, acc);
        const rows = await rowsOf(p);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ workspace_id: WA, user_id: UA, account_id: acc, status: "active", weekly_connection_limit: 100, weekly_inmail_limit: 70 });
        expect(await blocksOf(p)).toEqual([]);
        expect(deletes()).toEqual([]);
    });

    it("our own placeholder (made by the status notice) is claimed by the connecting workspace: same row, workspace set, no refusal", async () => {
        const p = prov();
        const acc = unipileAccount(p);
        const ph = await placeholder(acc);
        await connect(UA, WA2, acc);
        const rows = await rowsOf(p);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: ph, workspace_id: WA2, user_id: UA, account_id: acc, status: "active" });
        expect(await blocksOf(p)).toEqual([]);
    });

    it("no code path of the connect writes workspace_id of a real row (source check)", async () => {
        const { readFileSync } = await import("node:fs");
        const src = readFileSync(join(__dirname, "../services/unipile-webhook.service.ts"), "utf8");
        const update = src.slice(src.indexOf("UPDATE linkedin_accounts SET\n         ${REVIVE_SET_SQL}"), src.indexOf("WHERE id = ?`", src.indexOf("${REVIVE_SET_SQL}")));
        // the only place the workspace is set is the placeholder claim
        expect(update.match(/workspace_id = \?/g)).toHaveLength(1);
        expect(update).toContain('existingIsPlaceholder ? "workspace_id = ?,"');
    });
});
