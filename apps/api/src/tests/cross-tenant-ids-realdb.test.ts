/**
 * Another workspace's ids, against a REAL MariaDB with the real workspace guard and the real routes and services:
 *  - email accounts: PUT /:id and POST /:id/refresh with the workspace in the query (no header) cannot touch another workspace's mailbox;
 *  - an EARLIER Unipile id (linkedin_account_aliases) of another workspace's account is refused by the guard and by the resolver;
 *  - an account nested in search_params, and a campaign_id that is really another workspace's lead sheet, never reach an importer;
 *  - the importers themselves only run through an account of the target list's own workspace.
 *
 * Skipped unless CROSSTEN_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and all migrations applied
 * (see CLAUDE.md "Dev stack and testing"). Never a real database. Unipile (fetch) is faked and must never be called.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const URL_ = process.env.CROSSTEN_TEST_DATABASE_URL;
const WS_A = "ws-crossten-a", WS_B = "ws-crossten-b";
const UA = "u-crossten-a", UB = "u-crossten-b";

vi.mock("../lib/unipile.js", async (orig) => ({
    ...(await orig<any>()),
    unipileFetch: vi.fn(async () => { throw new Error("Unipile must not be called"); }),
    getUnipileConfig: () => ({ apiKey: "k", apiUrl: "https://unipile.test" }),
}));
vi.mock("../services/lib/appwrite-sync.js", () => ({ syncLeadSheetToAppwrite: vi.fn(), syncCampaignToAppwrite: vi.fn(), syncLeadsToAppwrite: vi.fn() }));

describe.skipIf(!URL_)("cross-tenant ids on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let app: any;
    const realFetch = globalThis.fetch;
    const fetchSpy = vi.fn(async () => { throw new Error("no network in this test"); });
    const ROW_A = randomUUID(), ROW_B = randomUUID();
    const SHEET_A = randomUUID(), SHEET_B = randomUUID();
    const MAILBOX_B = randomUUID();

    async function wipe() {
        const ws = [WS_A, WS_B];
        const mark = ws.map(() => "?").join(",");
        for (const t of ["leads", "lead_sheets", "linkedin_accounts", "linkedin_account_aliases", "email_accounts", "import_runs", "workspace_members"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (${mark})`, ws).catch(() => undefined);
        }
        await execute(`DELETE FROM workspaces WHERE id IN (${mark})`, ws);
    }
    const as = (user: string, method: string, url: string, body?: any, headers: Record<string, string> = {}) =>
        app.inject({ method, url, headers: { "x-test-user": user, ...headers }, payload: body });

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        await wipe();
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'A', ?), (?, 'B', ?)`, [WS_A, UA, WS_B, UB]);
        const acct = `INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'Acct', 'active', NOW(3), NOW(3))`;
        await execute(acct, [ROW_A, WS_A, "uni-crossten-a", "prov-crossten-a", UA]);
        await execute(acct, [ROW_B, WS_B, "uni-crossten-b-new", "prov-crossten-b", UB]);
        // B reconnected: its previous Unipile id is now only an alias
        await execute(`INSERT INTO linkedin_account_aliases (unipile_account_id, account_row_id, workspace_id) VALUES (?, ?, ?)`, ["uni-crossten-b-old", ROW_B, WS_B]);
        const sheet = `INSERT INTO lead_sheets (id, workspace_id, name, type, source_type, lead_count, import_status) VALUES (?, ?, ?, 'linkedin_search', 'linkedin_search', 0, 'idle')`;
        await execute(sheet, [SHEET_A, WS_A, "A list"]);
        await execute(sheet, [SHEET_B, WS_B, "B list"]);
        await execute(
            `INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, smtp_host, smtp_port, smtp_user, status) VALUES (?, ?, ?, 'B mail', 'smtp', 'sales@b.test', 'mail.b.test', 587, 'sales@b.test', 'active')`,
            [MAILBOX_B, WS_B, UB],
        );
        globalThis.fetch = fetchSpy as any;

        app = Fastify({ logger: false });
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ error: "unauthenticated" });
            request.auth = { userId: String(u) };
        });
        app.decorate("db", null);
        await app.register((await import("../routes/email-accounts/index.js")).default);
        await app.register((await import("../routes/leads-extended/index.js")).default);
        await app.register((await import("../routes/posts/index.js")).default);
        await app.ready();
    });
    afterAll(async () => {
        globalThis.fetch = realFetch;
        if (app) await app.close();
        if (execute) await wipe();
        await closePool?.();
    });

    const mailboxB = () => queryOne(`SELECT smtp_host, imap_host, status, last_sync_at FROM email_accounts WHERE id = ?`, [MAILBOX_B]);

    it("PUT and refresh of another workspace's mailbox with the workspace in the query (no header) change nothing", async () => {
        const before = await mailboxB();
        const put = await as(UA, "PUT", `/api/v1/email-accounts/${MAILBOX_B}?workspace_id=${WS_A}`, { smtp_host: "evil.test", imap_host: "evil.test" });
        expect(put.statusCode).toBe(400);
        const refresh = await as(UA, "POST", `/api/v1/email-accounts/${MAILBOX_B}/refresh?workspace_id=${WS_A}`);
        expect(refresh.statusCode).toBe(400);
        expect(await mailboxB()).toEqual(before);
        expect((await mailboxB()).smtp_host).toBe("mail.b.test");
    });

    it("the owner can still change their own mailbox with the workspace in the query", async () => {
        const res = await as(UB, "PUT", `/api/v1/email-accounts/${MAILBOX_B}?workspace_id=${WS_B}`, { daily_limit: 33 });
        expect(res.statusCode, res.body).toBe(200);
        expect(Number((await queryOne(`SELECT daily_limit FROM email_accounts WHERE id = ?`, [MAILBOX_B])).daily_limit)).toBe(33);
    });

    it("the guard refuses an old Unipile id (alias) of another workspace's account; the owner's own old id still passes the guard", async () => {
        const foreign = await as(UA, "POST", "/api/v1/posts/comment", { account_id: "uni-crossten-b-old", post_url: "https://www.linkedin.com/feed/update/urn:li:activity:1", text: "hi" }, { "x-workspace-id": WS_A });
        expect(foreign.statusCode).toBe(403);
        const tenant = await import("../lib/tenant-references.js");
        expect(await tenant.findForeignReference(WS_A, {}, { account_id: "uni-crossten-b-old" })).toBe("linkedin account");
        expect(await tenant.findForeignReference(WS_B, {}, { account_id: "uni-crossten-b-old" })).toBeNull();
        expect(await tenant.findForeignReference(WS_A, {}, { account_id: "uni-crossten-never-existed" })).toBeNull();
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("the Unipile resolver finds an alias only within the workspace it is given", async () => {
        const { resolveUnipileAccountId } = await import("../services/lib/unipile-account-resolver.js");
        await expect(resolveUnipileAccountId("uni-crossten-b-old", WS_A)).rejects.toMatchObject({ status: 404 });
        await expect(resolveUnipileAccountId(ROW_B, WS_A)).rejects.toMatchObject({ status: 404 });
        expect((await resolveUnipileAccountId("uni-crossten-b-old", WS_B)).unipileAccountId).toBe("uni-crossten-b-new");
        expect((await resolveUnipileAccountId(ROW_A, WS_A)).unipileAccountId).toBe("uni-crossten-a");
    });

    it("an import through another workspace's account nested in search_params is refused before anything runs", async () => {
        for (const accountId of [ROW_B, "uni-crossten-b-new", "uni-crossten-b-old"]) {
            const res = await as(UA, "POST", "/api/v1/leads/auto-import", { target_count: 10, lead_sheet_id: SHEET_A, search_params: { account_id: accountId, keywords: "ceo" } }, { "x-workspace-id": WS_A });
            expect(res.statusCode, accountId).toBe(404);
        }
        expect((await queryOne(`SELECT import_status FROM lead_sheets WHERE id = ?`, [SHEET_A])).import_status).toBe("idle");
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("a campaign_id that is another workspace's lead sheet never receives leads (route and service)", async () => {
        const res = await as(UA, "POST", "/api/v1/leads/import", { campaign_id: SHEET_B, profiles: [{ id: "ACoCROSS1", name: "Pat Doe", profile_url: "https://www.linkedin.com/in/pat" }] }, { "x-workspace-id": WS_A });
        expect(res.statusCode).toBe(404);
        const { importLeadsToCampaign } = await import("../services/import-leads-to-campaign.service.js");
        const direct = await importLeadsToCampaign(null, { campaign_id: SHEET_B, profiles: [{ id: "ACoCROSS2", name: "Sam Doe" }], workspace_id: WS_A }, { info: vi.fn(), warn: vi.fn(), error: vi.fn() });
        expect(direct.success).toBe(false);
        expect(await query(`SELECT id FROM leads WHERE lead_sheet_id = ?`, [SHEET_B])).toEqual([]);
    });

    it("an importer only runs through an account of the target list's own workspace, whoever calls it", async () => {
        const { autoImportLeads } = await import("../services/auto-import-leads.service.js");
        await expect(autoImportLeads(null, { target_count: 5, lead_sheet_id: SHEET_A, search_params: { account_id: ROW_B, keywords: "ceo" } }, { info: vi.fn(), warn: vi.fn(), error: vi.fn() })).rejects.toMatchObject({ status: 404 });
        expect((await queryOne(`SELECT import_status FROM lead_sheets WHERE id = ?`, [SHEET_A])).import_status).toBe("idle");
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});
