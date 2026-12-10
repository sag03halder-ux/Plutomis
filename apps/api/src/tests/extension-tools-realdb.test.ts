/**
 * Real-database checks of the browser extension tools (migration 140, EXTENSION_LINKEDIN): the HTTP routes with the real pairing, the real
 * services and the REAL Unipile account client pointed at a local fake (tests/helpers/fake-unipile-accounts.ts). No real Unipile or LinkedIn.
 *
 * Proves: flag off = every route 404 and pairing grants nothing; the tools scope; the cookie never reaches a log line, a response, an error or
 * ANY text column of the database; reconnect keeps the SAME row and Unipile account; a new connect of an identity already in the workspace
 * updates that row (no duplicate, campaigns stay attached); another workspace's account is never moved; another member's account and
 * another workspace's account are 404; a wrong identity is refused; checkpoints; the people panel, lists, campaigns (draft only), notes,
 * tasks and page saves with their refusals.
 *
 * Skipped unless EXTENSION_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations (baseline 28, file 28 by
 * hand, then every migration up to 140). Run with TZ=UTC. It writes rows into workspaces ext-ws-a and ext-ws-b: never a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeUnipileAccounts } from "./helpers/fake-unipile-accounts.js";

const URL_ = process.env.EXTENSION_TEST_DATABASE_URL;
const LI_AT = `AQEDARtest${randomUUID().replace(/-/g, "")}LIATSECRET`;
const LI_A = `AQJ2test${randomUUID().replace(/-/g, "")}LIASECRET`;

describe.skipIf(!URL_)("Extension tools on a real database", () => {
    let execute: any, query: any, queryOne: any;
    let app: any;
    let DEV: any;
    const fake = new FakeUnipileAccounts();
    const lines: string[] = [];
    const bodies: string[] = [];
    const WS = "ext-ws-a", WS2 = "ext-ws-b";
    const OWNER = "ext-owner", MEMBER = "ext-member", MEMBER2 = "ext-member2", OTHER = "ext-other";
    let importerCalls: any[] = [];

    const call = async (method: string, url: string, token: string | null, body?: any) => {
        const res = await app.inject({ method, url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
        bodies.push(res.body);
        return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null };
    };
    async function pair(workspaceId: string, userId: string, role: string, scopes?: string[]) {
        const p = await DEV.startPairing({ workspaceId, userId, role });
        const r = await call("POST", "/api/v1/meeting-notes/pairing/exchange", null, { code: p.code, device_label: "Test Chrome", ...(scopes ? { scopes } : {}) });
        expect(r.status).toBe(200);
        return r.json as { device_token: string; device_id: string; scopes: string[] };
    }
    /** The same pairing without the HTTP route (its public rate limit is 10 a minute per address). */
    async function pairDirect(workspaceId: string, userId: string, role: string) {
        const SCOPE = await import("../services/extension/device-scope.service.js");
        const p = await DEV.startPairing({ workspaceId, userId, role });
        const ex = await DEV.exchangePairing({ code: p.code, deviceLabel: "Test Chrome" });
        const scopes = await SCOPE.grantRequestedScopes(ex.device_id, ["tools"]);
        expect(scopes).toEqual(["tools"]);
        return { device_token: ex.device_token as string, device_id: ex.device_id as string, scopes };
    }
    const liRow = async (over: any) => {
        const id = over.id ?? randomUUID();
        await execute(
            `INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, over.workspace_id ?? WS, over.account_id, over.provider_id, over.user_id ?? MEMBER, over.account_name ?? "Someone", over.status ?? "active", new Date(Date.now() - 86400_000), new Date()],
        );
        return id;
    };

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        await fake.start();
        process.env.UNIPILE_API_URL = fake.url;
        process.env.UNIPILE_API_KEY = "fake-unipile-key-for-tests";
        ({ execute, query, queryOne } = (await import("@plutomis/db")) as any);
        DEV = await import("../services/meeting-notes/devices.service.js");
        for (const t of ["linkedin_accounts", "leads", "lead_sheets", "campaigns", "people", "person_identifiers", "lead_scores", "inbox_conversation_preview", "tasks", "entity_links", "import_runs", "extension_device_scopes", "extension_linkedin_pending", "extension_page_saves", "meeting_notes_devices", "meeting_notes_pairings", "workspace_members", "booking_pages", "activity_events", "notifications", "search_index"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS, WS2]).catch(() => undefined);
        }
        await execute(`DELETE FROM linkedin_accounts WHERE workspace_id = 'pending-workspace' AND account_id LIKE 'fake-acc-%'`);
        await execute(`DELETE FROM linkedin_identity_claims WHERE provider_id LIKE 'ACoAAP-%'`);
        await execute(`DELETE FROM linkedin_connect_blocks WHERE provider_id LIKE 'ACoAAP-%'`);
        await execute(`DELETE FROM workspaces WHERE id IN (?, ?)`, [WS, WS2]);
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'Acme Sales', ?), (?, 'Other Co', ?)`, [WS, OWNER, WS2, OTHER]);
        for (const [u, r, w] of [[OWNER, "owner", WS], [MEMBER, "member", WS], [MEMBER2, "member", WS], ["ext-viewer", "viewer", WS], [OTHER, "owner", WS2]]) {
            await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [w, u, r]);
        }
        // every paired person needs a live account: device tokens of a banned or deleted user are refused (devices.service)
        await execute(`DELETE FROM \`user\` WHERE id IN (?, ?, ?, ?)`, [OWNER, MEMBER, MEMBER2, OTHER]);
        await execute(`INSERT INTO \`user\` (id, name, email) VALUES (?, 'Olivia Owner', 'olivia@acme.test'), (?, 'Max Member', 'max@acme.test'), (?, 'Mia Member', 'mia@acme.test'), (?, 'Otto Other', 'otto@other.test')`, [OWNER, MEMBER, MEMBER2, OTHER]);

        const Fastify = (await import("fastify")).default;
        const rateLimit = (await import("@fastify/rate-limit")).default;
        app = Fastify({ logger: { level: "trace", stream: { write: (m: string) => void lines.push(m) } } as any });
        await app.register(rateLimit, { global: false });
        app.decorate("authenticate", async (_r: any, reply: any) => reply.code(401).send({ success: false }));
        await app.register((await import("../routes/meeting-notes/index.js")).default);
        await app.register((await import("../routes/extension/index.js")).default, {
            connectPerMinute: 100,
            importers: () => ({
                urlSearch: async (input: any) => { importerCalls.push(["url", input]); return { success: true, message: "URL import started in background" }; },
                postEngagers: async (input: any) => { importerCalls.push(["post", input]); return { success: true, imported_count: 3 }; },
            }),
        });
        await app.ready();
    }, 180_000);
    afterAll(async () => {
        delete process.env.EXTENSION_LINKEDIN;
        await app?.close();
        await fake.stop();
    });
    beforeEach(() => {
        process.env.EXTENSION_LINKEDIN = "true";
        fake.reset();
        importerCalls = [];
    });

    describe("the flag", () => {
        it("off: every extension route answers 404, even for a valid tools device, and pairing grants nothing", async () => {
            const dev = await pair(WS, MEMBER, "member", ["tools"]);
            process.env.EXTENSION_LINKEDIN = "false";
            for (const [m, u] of [["GET", "/api/v1/extension/features"], ["GET", "/api/v1/extension/linkedin/accounts"], ["POST", "/api/v1/extension/linkedin/connect"], ["GET", "/api/v1/extension/people/lookup?url=x"], ["POST", "/api/v1/extension/tasks"], ["POST", "/api/v1/extension/pages/save"], ["POST", "/api/v1/extension/device/revoke"]]) {
                const r = await call(m!, u!, dev.device_token, m === "POST" ? { access_token: LI_AT } : undefined);
                expect(r.status, u).toBe(404);
            }
            expect(fake.requests).toHaveLength(0);
            const off = await pair(WS, MEMBER, "member", ["tools"]);
            expect(off.scopes).toEqual([]);
            expect(await queryOne(`SELECT device_id FROM extension_device_scopes WHERE device_id = ?`, [off.device_id])).toBeFalsy();
        });
        it("on: a browser paired with the tools scope gets features; one paired for meeting notes only gets 403; no token 401", async () => {
            const tools = await pair(WS, MEMBER, "member", ["tools"]);
            expect(tools.scopes).toEqual(["tools"]);
            const f = await call("GET", "/api/v1/extension/features", tools.device_token);
            expect(f.status).toBe(200);
            expect(f.json.workspace).toEqual({ id: WS, name: "Acme Sales" });
            const old = await pair(WS, MEMBER, "member");
            expect((await call("GET", "/api/v1/extension/features", old.device_token)).json.error.code).toBe("tools_not_allowed");
            expect((await call("GET", "/api/v1/extension/features", null)).status).toBe(401);
            // the old pairing still works for meeting notes exactly as before
            expect((await call("GET", "/api/v1/meeting-notes/device/me", old.device_token)).status).toBe(200);
            // and can forget itself
            expect((await call("POST", "/api/v1/extension/device/revoke", old.device_token)).status).toBe(200);
            expect((await call("GET", "/api/v1/meeting-notes/device/me", old.device_token)).status).toBe(401);
        });
        it("a viewer cannot pair at all", async () => {
            const p = await DEV.startPairing({ workspaceId: WS, userId: "ext-viewer", role: "member" }).catch((e: any) => e);
            if (p?.code) expect((await call("POST", "/api/v1/meeting-notes/pairing/exchange", null, { code: p.code, scopes: ["tools"] })).status).toBe(400);
        });
    });

    describe("LinkedIn connect and reconnect", () => {
        let member: any, owner: any, member2: any, other: any;
        beforeAll(async () => {
            process.env.EXTENSION_LINKEDIN = "true";
            member = await pairDirect(WS, MEMBER, "member");
            owner = await pairDirect(WS, OWNER, "owner");
            member2 = await pairDirect(WS, MEMBER2, "member");
            other = await pairDirect(WS2, OTHER, "owner");
        });

        it("a new connect sends the cookie to Unipile once and makes one row in the device's workspace", async () => {
            fake.identityForNextConnect = { providerId: "ACoAAP-new-1", publicIdentifier: "new-person", name: "New Person" };
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT, premium_token: LI_A, user_agent: "Mozilla/5.0 (X11) Test" });
            expect(r.status).toBe(200);
            expect(r.json.result).toBe("connected");
            expect(r.json.matched_existing).toBe(false);
            const create = fake.requests.find((q) => q.method === "POST" && q.path === "/api/v1/accounts")!;
            expect(create.body).toEqual({ provider: "LINKEDIN", access_token: LI_AT, premium_token: LI_A, user_agent: "Mozilla/5.0 (X11) Test" });
            const rows = await query(`SELECT * FROM linkedin_accounts WHERE provider_id = 'ACoAAP-new-1'`);
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({ workspace_id: WS, user_id: MEMBER, status: "active", account_name: "New Person", profile_url: "https://www.linkedin.com/in/new-person", weekly_connection_limit: 100, weekly_inmail_limit: 70 });
            expect(r.json.account.id).toBe(rows[0].id);
        });

        it("reconnect keeps the SAME row and the SAME Unipile account (no new row, campaigns stay attached)", async () => {
            fake.addAccount({ id: "acc-old-1", providerId: "ACoAAP-recon", publicIdentifier: "recon", name: "Recon Person", status: "CREDENTIALS" });
            const rowId = await liRow({ account_id: "acc-old-1", provider_id: "ACoAAP-recon", status: "active" });
            const campaignId = randomUUID();
            await execute(`INSERT INTO campaigns (id, workspace_id, name, status, linkedin_account_id) VALUES (?, ?, 'Recon campaign', 'paused', ?)`, [campaignId, WS, rowId]);
            const acc = await call("GET", "/api/v1/extension/linkedin/accounts", member.device_token);
            expect(acc.json.accounts.find((a: any) => a.id === rowId).health).toBe("needs_reconnect");
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT, user_agent: "UA", linkedin_account_id: rowId });
            expect(r.status).toBe(200);
            expect(r.json.result).toBe("reconnected");
            expect(fake.requests.some((q) => q.method === "POST" && q.path === "/api/v1/accounts")).toBe(false);
            const recon = fake.requests.find((q) => q.method === "POST" && q.path === "/api/v1/accounts/acc-old-1")!;
            expect(recon.body).toEqual({ provider: "LINKEDIN", access_token: LI_AT, user_agent: "UA" });
            const rows = await query(`SELECT id, account_id, status FROM linkedin_accounts WHERE provider_id = 'ACoAAP-recon'`);
            expect(rows).toEqual([{ id: rowId, account_id: "acc-old-1", status: "active" }]);
            expect((await queryOne(`SELECT linkedin_account_id FROM campaigns WHERE id = ?`, [campaignId])).linkedin_account_id).toBe(rowId);
        });

        it("a NEW connect of an identity this workspace already has updates that row in place (no duplicate)", async () => {
            const rowId = await liRow({ account_id: "acc-dead-2", provider_id: "ACoAAP-dup", status: "connecting", user_id: MEMBER });
            const sheetId = randomUUID();
            await execute(`INSERT INTO lead_sheets (id, workspace_id, name, linkedin_account_id) VALUES (?, ?, 'Dup list', ?)`, [sheetId, WS, rowId]);
            fake.identityForNextConnect = { providerId: "ACoAAP-dup", publicIdentifier: "dup", name: "Dup Person" };
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT });
            expect(r.json).toMatchObject({ result: "connected", matched_existing: true });
            const rows = await query(`SELECT id, account_id, status, user_id FROM linkedin_accounts WHERE provider_id = 'ACoAAP-dup'`);
            expect(rows).toHaveLength(1);
            expect(rows[0].id).toBe(rowId);
            expect(rows[0].account_id).toMatch(/^fake-acc-/);
            expect(rows[0].status).toBe("active");
            expect((await queryOne(`SELECT linkedin_account_id FROM lead_sheets WHERE id = ?`, [sheetId])).linkedin_account_id).toBe(rowId);
        });

        it("another member of the workspace connecting an identity a colleague connected is refused by the free-trial gate (row untouched, new Unipile account deleted)", async () => {
            const rowId = await liRow({ account_id: "acc-dead-3", provider_id: "ACoAAP-shared", user_id: MEMBER2 });
            fake.identityForNextConnect = { providerId: "ACoAAP-shared", publicIdentifier: "shared", name: "Shared" };
            const before = fake.accounts.size;
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT });
            expect(r.status).toBe(409);
            expect(r.json.error.code).toBe("linkedin_identity_claimed");
            expect(fake.accounts.size).toBe(before); // the account made for this attempt is gone again
            expect(fake.requests.some((q) => q.method === "DELETE")).toBe(true);
            expect(await query(`SELECT id, user_id, account_id FROM linkedin_accounts WHERE provider_id = 'ACoAAP-shared'`)).toEqual([{ id: rowId, user_id: MEMBER2, account_id: "acc-dead-3" }]);
        });

        it("claims the status webhook's placeholder row instead of adding a second row", async () => {
            const placeholder = randomUUID();
            fake.identityForNextConnect = { providerId: "ACoAAP-ph", publicIdentifier: "ph", name: "Placeholder Person" };
            // the fake numbers accounts in order: predict the next id the way the webhook would have seen it
            const nextId = fake.peekNextId();
            await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status) VALUES (?, 'pending-workspace', ?, 'pending-provider', 'pending-user', ?, 'active')`, [placeholder, nextId, `placeholder-${nextId}`]);
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT });
            expect(r.json.account.id).toBe(placeholder);
            const rows = await query(`SELECT id, workspace_id, user_id, provider_id FROM linkedin_accounts WHERE account_id = ?`, [nextId]);
            expect(rows).toEqual([{ id: placeholder, workspace_id: WS, user_id: MEMBER, provider_id: "ACoAAP-ph" }]);
        });

        it("never moves an account that belongs to another workspace (409, nothing changes there)", async () => {
            // the same person (user) owns it in the other workspace: the free trial is theirs, so the gate lets it through to the old rule
            const foreign = await liRow({ workspace_id: WS2, user_id: MEMBER, account_id: "acc-foreign", provider_id: "ACoAAP-foreign" });
            fake.identityForNextConnect = { providerId: "ACoAAP-foreign", publicIdentifier: "foreign", name: "Foreign" };
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT });
            expect(r.status).toBe(409);
            expect(r.json.error.code).toBe("linkedin_in_other_workspace");
            expect(await query(`SELECT id, workspace_id, account_id FROM linkedin_accounts WHERE provider_id = 'ACoAAP-foreign'`)).toEqual([{ id: foreign, workspace_id: WS2, account_id: "acc-foreign" }]);
        });

        const OTHER_WS_MESSAGE = "This LinkedIn account is already connected in another Plutomis workspace. Switch to that workspace, or move the account in Plutomis, Accounts.";

        it("a refused other-workspace connect leaves nothing behind: placeholder gone, only the NEW Unipile account deleted, the existing one untouched, the block recorded, same 409 code and words", async () => {
            const foreign = await liRow({ workspace_id: WS2, user_id: MEMBER, account_id: "acc-foreign-keep", provider_id: "ACoAAP-foreign-keep" });
            fake.addAccount({ id: "acc-foreign-keep", providerId: "ACoAAP-foreign-keep", publicIdentifier: "fk", name: "Foreign Keep", status: "OK" });
            fake.identityForNextConnect = { providerId: "ACoAAP-foreign-keep", publicIdentifier: "fk", name: "Foreign Keep" };
            // the status notice made our unfinished placeholder for the account Unipile is about to create
            const nextId = fake.peekNextId();
            const placeholder = randomUUID();
            await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status) VALUES (?, 'pending-workspace', ?, 'pending-provider', 'pending-user', 'placeholder', 'connecting')`, [placeholder, nextId]);
            fake.requests = [];
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT });
            expect(r.status).toBe(409);
            expect(r.json.error.code).toBe("linkedin_in_other_workspace");
            expect(r.json.error.message).toBe(OTHER_WS_MESSAGE);
            const deletes = fake.requests.filter((q) => q.method === "DELETE").map((q) => q.path.split("/").pop());
            expect(deletes).toEqual([nextId]); // only the id of THIS attempt
            expect(fake.accounts.has(nextId)).toBe(false);
            expect(fake.accounts.has("acc-foreign-keep")).toBe(true);
            expect(await query(`SELECT id FROM linkedin_accounts WHERE id = ? OR account_id = ?`, [placeholder, nextId])).toEqual([]);
            expect(await query(`SELECT id, workspace_id, account_id, removed_at FROM linkedin_accounts WHERE provider_id = 'ACoAAP-foreign-keep'`)).toEqual([{ id: foreign, workspace_id: WS2, account_id: "acc-foreign-keep", removed_at: null }]);
            const blocks = await query(`SELECT * FROM linkedin_connect_blocks WHERE provider_id = 'ACoAAP-foreign-keep'`);
            expect(blocks).toHaveLength(1);
            expect(blocks[0]).toMatchObject({ attempting_user_id: MEMBER, attempting_workspace_id: WS, unipile_account_id: nextId, unipile_deleted: 1, unipile_action: "deleted", reason: "other_workspace", source: "extension" });
        });

        it("the same refusal and cleanup when the connect finishes after a 2FA checkpoint", async () => {
            await liRow({ workspace_id: WS2, user_id: MEMBER, account_id: "acc-foreign-cp", provider_id: "ACoAAP-foreign-cp" });
            fake.addAccount({ id: "acc-foreign-cp", providerId: "ACoAAP-foreign-cp", publicIdentifier: "fcp", name: "Foreign Cp", status: "OK" });
            fake.identityForNextConnect = { providerId: "ACoAAP-foreign-cp", publicIdentifier: "fcp", name: "Foreign Cp" };
            fake.nextConnect.push({ status: 202, body: { object: "Checkpoint", checkpoint: { type: "2FA", source: "SMS" } } });
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT });
            expect(r.json.result).toBe("checkpoint");
            const p = await queryOne(`SELECT * FROM extension_linkedin_pending WHERE id = ?`, [r.json.pending_id]);
            fake.requests = [];
            const done = await call("POST", "/api/v1/extension/linkedin/checkpoint", member.device_token, { pending_id: r.json.pending_id, code: "123456" });
            expect(done.status).toBe(409);
            expect(done.json.error.code).toBe("linkedin_in_other_workspace");
            expect(done.json.error.message).toBe(OTHER_WS_MESSAGE);
            expect(fake.requests.filter((q) => q.method === "DELETE").map((q) => q.path.split("/").pop())).toEqual([p.unipile_account_id]);
            expect(fake.accounts.has(p.unipile_account_id)).toBe(false);
            expect(fake.accounts.has("acc-foreign-cp")).toBe(true);
            expect((await query(`SELECT reason, source, unipile_action FROM linkedin_connect_blocks WHERE provider_id = 'ACoAAP-foreign-cp'`))).toEqual([{ reason: "other_workspace", source: "extension", unipile_action: "deleted" }]);
            expect(await query(`SELECT id FROM linkedin_accounts WHERE account_id = ?`, [p.unipile_account_id])).toEqual([]);
        });

        it("an account of ANOTHER user in another workspace is refused by the free-trial gate, not moved", async () => {
            const foreign = await liRow({ workspace_id: WS2, user_id: OTHER, account_id: "acc-foreign-9", provider_id: "ACoAAP-foreign-9" });
            fake.identityForNextConnect = { providerId: "ACoAAP-foreign-9", publicIdentifier: "foreign9", name: "Foreign Nine" };
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT });
            expect(r.status).toBe(409);
            expect(r.json.error.code).toBe("linkedin_identity_claimed");
            expect(await query(`SELECT id, workspace_id, account_id FROM linkedin_accounts WHERE provider_id = 'ACoAAP-foreign-9'`)).toEqual([{ id: foreign, workspace_id: WS2, account_id: "acc-foreign-9" }]);
        });

        it("another workspace's account, or another member's, is the same 404 and Unipile is never called", async () => {
            const foreign = await liRow({ workspace_id: WS2, user_id: OTHER, account_id: "acc-foreign-2", provider_id: "ACoAAP-f2" });
            const theirs = await liRow({ user_id: MEMBER2, account_id: "acc-m2", provider_id: "ACoAAP-m2" });
            for (const id of [foreign, theirs, randomUUID()]) {
                const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT, linkedin_account_id: id });
                expect(r.status).toBe(404);
            }
            // not even the OWNER of this workspace may reach another workspace's account
            expect((await call("POST", "/api/v1/extension/linkedin/connect", owner.device_token, { access_token: LI_AT, linkedin_account_id: foreign })).status).toBe(404);
            expect(fake.requests).toHaveLength(0);
            // the workspace owner may reconnect a member's account (the rule of the hosted reconnect link)
            fake.addAccount({ id: "acc-m2", providerId: "ACoAAP-m2", publicIdentifier: "m2", name: "M2" });
            expect((await call("POST", "/api/v1/extension/linkedin/connect", owner.device_token, { access_token: LI_AT, linkedin_account_id: theirs })).status).toBe(200);
            // a member only sees accounts they may reconnect
            const mine = (await call("GET", "/api/v1/extension/linkedin/accounts", member2.device_token)).json.accounts;
            expect(mine.every((a: any) => a.mine)).toBe(true);
            expect((await call("GET", "/api/v1/extension/linkedin/accounts", other.device_token)).json.accounts.some((a: any) => a.id === theirs)).toBe(false);
        });

        it("refuses a reconnect when the browser is signed in as a different LinkedIn person", async () => {
            fake.addAccount({ id: "acc-wrong", providerId: "ACoAAP-somebody-else", publicIdentifier: "x", name: "X" });
            const rowId = await liRow({ account_id: "acc-wrong", provider_id: "ACoAAP-right", status: "connecting" });
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT, linkedin_account_id: rowId });
            expect(r.status).toBe(409);
            expect(r.json.error.code).toBe("wrong_linkedin_account");
            expect((await queryOne(`SELECT status FROM linkedin_accounts WHERE id = ?`, [rowId])).status).toBe("connecting");
            // Unipile's own wrong_account answer maps to the same message
            fake.nextReconnect.push({ status: 400, body: { status: 400, type: "errors/wrong_account", title: `wrong ${LI_AT}` } });
            const r2 = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT, linkedin_account_id: rowId });
            expect(r2.json.error.code).toBe("wrong_linkedin_account");
        });

        it("maps Unipile errors to plain answers that never repeat the cookie", async () => {
            fake.nextConnect.push({ status: 401, body: { status: 401, type: "errors/expired_credentials", title: `Session ${LI_AT} expired ${LI_A}` } });
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT, premium_token: LI_A });
            expect(r.status).toBe(422);
            expect(r.json.error.code).toBe("linkedin_session_invalid");
            fake.nextConnect.push({ status: 500, body: { title: `boom ${LI_AT}` } });
            const r2 = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT });
            expect(r2.status).toBe(503);
        });

        it("a 2FA checkpoint is kept as a pending row (no cookie) and finished with the code", async () => {
            fake.identityForNextConnect = { providerId: "ACoAAP-2fa", publicIdentifier: "twofa", name: "Two Fa" };
            fake.nextConnect.push({ status: 202, body: { object: "Checkpoint", checkpoint: { type: "2FA", source: "SMS" } } });
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT });
            expect(r.json).toMatchObject({ result: "checkpoint", checkpoint: "2FA", solvable: true });
            const p = await queryOne(`SELECT * FROM extension_linkedin_pending WHERE id = ?`, [r.json.pending_id]);
            expect(p.mode).toBe("connect");
            // another person's device cannot use it
            expect((await call("POST", "/api/v1/extension/linkedin/checkpoint", member2.device_token, { pending_id: r.json.pending_id, code: "123456" })).status).toBe(404);
            const done = await call("POST", "/api/v1/extension/linkedin/checkpoint", member.device_token, { pending_id: r.json.pending_id, code: "123456" });
            expect(done.json.result).toBe("connected");
            expect(fake.requests.find((q) => q.path === "/api/v1/accounts/checkpoint")!.body).toEqual({ provider: "LINKEDIN", account_id: p.unipile_account_id, code: "123456" });
            expect(await queryOne(`SELECT id FROM extension_linkedin_pending WHERE id = ?`, [r.json.pending_id])).toBeFalsy();
            expect(await query(`SELECT id FROM linkedin_accounts WHERE provider_id = 'ACoAAP-2fa'`)).toHaveLength(1);
        });

        it("an approval in the LinkedIn app is finished by checking again", async () => {
            fake.identityForNextConnect = { providerId: "ACoAAP-app", publicIdentifier: "app", name: "App Approve" };
            fake.nextConnect.push({ status: 202, body: { object: "Checkpoint", checkpoint: { type: "IN_APP_VALIDATION" } } });
            const r = await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT });
            const still = await call("POST", "/api/v1/extension/linkedin/checkpoint", member.device_token, { pending_id: r.json.pending_id, check: true });
            expect(still.json.result).toBe("checkpoint");
            const acc = (await queryOne(`SELECT unipile_account_id FROM extension_linkedin_pending WHERE id = ?`, [r.json.pending_id])).unipile_account_id;
            fake.accounts.get(acc)!.status = "OK";
            const done = await call("POST", "/api/v1/extension/linkedin/checkpoint", member.device_token, { pending_id: r.json.pending_id, check: true });
            expect(done.json.result).toBe("connected");
        });

        it("THE COOKIE NEVER LEAKS: not in a log line, a response, or any text column of the database", async () => {
            // one more connect at full log verbosity, with an internal failure on top
            fake.identityForNextConnect = { providerId: "ACoAAP-leak", publicIdentifier: "leak", name: "Leak Check" };
            await call("POST", "/api/v1/extension/linkedin/connect", member.device_token, { access_token: LI_AT, premium_token: LI_A, user_agent: "UA" });
            const logText = lines.join("\n");
            expect(logText.length).toBeGreaterThan(1000);
            expect(logText).not.toContain(LI_AT);
            expect(logText).not.toContain(LI_A);
            for (const b of bodies) {
                expect(b).not.toContain(LI_AT);
                expect(b).not.toContain(LI_A);
            }
            // Unipile (the fake) did receive it: proof the value was really in play
            expect(fake.requests.some((q) => JSON.stringify(q.body).includes(LI_AT))).toBe(true);
            const cols = await query(`SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND DATA_TYPE IN ('varchar','char','text','mediumtext','longtext','tinytext','json')`);
            const byTable = new Map<string, string[]>();
            for (const r of cols) byTable.set(r.t, [...(byTable.get(r.t) ?? []), r.c]);
            const hits: string[] = [];
            for (const [t, cs] of byTable) {
                const where = cs.map((c) => `\`${c}\` LIKE ?`).join(" OR ");
                for (const secret of [LI_AT, LI_A]) {
                    const n = await queryOne(`SELECT COUNT(*) AS n FROM \`${t}\` WHERE ${where}`, cs.map(() => `%${secret.slice(6, 40)}%`)).catch(() => ({ n: 0 }));
                    if (Number(n?.n) > 0) hits.push(t);
                }
            }
            expect(hits).toEqual([]);
            expect(byTable.size).toBeGreaterThan(200);
        });
    });

    describe("people panel, lists, campaigns, notes, tasks", () => {
        let member: any, viewerLike: any, other: any;
        const sheet = randomUUID(), activeSheet = randomUUID(), draftCamp = randomUUID(), activeCamp = randomUUID(), draftSheet = randomUUID(), lead = randomUUID(), person = randomUUID();
        beforeAll(async () => {
            process.env.EXTENSION_LINKEDIN = "true";
            member = await pairDirect(WS, MEMBER, "member");
            other = await pairDirect(WS2, OTHER, "owner");
            viewerLike = member;
            await execute(`INSERT INTO lead_sheets (id, workspace_id, name, lead_count) VALUES (?, ?, 'Founders', 1), (?, ?, 'Running list', 0), (?, ?, 'Draft list', 0)`, [sheet, WS, activeSheet, WS, draftSheet, WS]);
            await execute(`INSERT INTO campaigns (id, workspace_id, name, status, lead_sheet_id) VALUES (?, ?, 'Draft outreach', 'draft', ?), (?, ?, 'Live outreach', 'active', ?)`, [draftCamp, WS, draftSheet, activeCamp, WS, activeSheet]);
            await execute(`INSERT INTO people (id, workspace_id, full_name, owner_user_id) VALUES (?, ?, 'Priya Nair', ?)`, [person, WS, OWNER]);
            await execute(`INSERT INTO person_identifiers (id, workspace_id, person_id, kind, value_norm) VALUES (?, ?, ?, 'linkedin_slug', 'priya-nair-12ab')`, [randomUUID(), WS, person]);
            await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, profile_url, name, headline, status, notes, person_id) VALUES (?, ?, ?, 'priya-nair-12ab', 'https://www.linkedin.com/in/priya-nair-12ab', 'Priya Nair', 'Head of Sales', 'pending', 'Met at SaaStr', ?)`, [lead, WS, sheet, person]);
            await execute(`INSERT INTO lead_scores (id, workspace_id, lead_id, total_score, score_grade) VALUES (?, ?, ?, 82, 'A')`, [randomUUID(), WS, lead]);
            await execute(`INSERT INTO inbox_conversation_preview (workspace_id, conversation_key, lead_id, last_text, last_at, last_from) VALUES (?, 'li:chat-1', ?, 'Sounds good, Tuesday works', NOW(3), 'them')`, [WS, lead]);
            // the same LinkedIn person in the other workspace: never visible from WS
            await execute(`INSERT INTO lead_sheets (id, workspace_id, name) VALUES (?, ?, 'Theirs')`, ["ext-ws-b-sheet", WS2]).catch(() => undefined);
            await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, notes) VALUES (?, ?, 'ext-ws-b-sheet', 'priya-nair-12ab', 'Priya (theirs)', 'PRIVATE-B-NOTE')`, [randomUUID(), WS2]);
            await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status) VALUES (?, ?, 'acc-sender', 'ACoAAP-sender', ?, 'Max on LinkedIn', 'active')`, [randomUUID(), WS, MEMBER]);
        });

        it("finds the person by the address only, with lists, campaigns, status, score, notes, owner and the last message", async () => {
            const r = await call("GET", `/api/v1/extension/people/lookup?url=${encodeURIComponent("https://www.linkedin.com/in/Priya-Nair-12ab/?trk=x")}`, member.device_token);
            expect(r.status).toBe(200);
            expect(r.json.found).toBe(true);
            expect(r.json.person).toMatchObject({ id: person, name: "Priya Nair", owner: "Olivia Owner", path: `/crm/people/${person}` });
            expect(r.json.leads).toHaveLength(1);
            expect(r.json.leads[0]).toMatchObject({ id: lead, status: "pending", list: { id: sheet, name: "Founders" }, score: { total: 82, grade: "A" }, notes: "Met at SaaStr", last_message: { text: "Sounds good, Tuesday works", from: "them" } });
            expect(JSON.stringify(r.json)).not.toContain("PRIVATE-B-NOTE");
            const none = await call("GET", `/api/v1/extension/people/lookup?url=${encodeURIComponent("https://www.linkedin.com/in/nobody-here/")}`, member.device_token);
            expect(none.json).toMatchObject({ found: false, leads: [], person: null });
            expect((await call("GET", `/api/v1/extension/people/lookup?url=${encodeURIComponent("https://www.linkedin.com/feed/")}`, member.device_token)).json.error.code).toBe("not_a_profile");
            expect(fake.requests).toHaveLength(0);
        });
        it("a hidden person is not shown to a member", async () => {
            await execute(`UPDATE people SET hidden = 1 WHERE id = ?`, [person]);
            const r = await call("GET", `/api/v1/extension/people/lookup?url=${encodeURIComponent("https://www.linkedin.com/in/priya-nair-12ab/")}`, member.device_token);
            expect(r.json.found).toBe(false);
            await execute(`UPDATE people SET hidden = 0 WHERE id = ?`, [person]);
        });

        it("lists and campaigns for the pickers say which ones are safe", async () => {
            const lists = (await call("GET", "/api/v1/extension/lists", member.device_token)).json.lists;
            expect(lists.find((l: any) => l.id === activeSheet).feeds_active_campaign).toBe(true);
            expect(lists.find((l: any) => l.id === sheet).feeds_active_campaign).toBe(false);
            expect(lists.some((l: any) => l.name === "Theirs")).toBe(false);
            const camps = (await call("GET", "/api/v1/extension/campaigns", member.device_token)).json.campaigns;
            expect(camps.find((c: any) => c.id === draftCamp).can_add).toBe(true);
            expect(camps.find((c: any) => c.id === activeCamp).can_add).toBe(false);
        });

        it("adds a person to a new list once, refuses a list a running campaign reads and another workspace's list", async () => {
            const url = "https://www.linkedin.com/in/omar-haddad-9/";
            const r = await call("POST", "/api/v1/extension/people/add-to-list", member.device_token, { url, new_list_name: "From LinkedIn" });
            expect(r.status).toBe(200);
            expect(r.json).toMatchObject({ added: true, list: { name: "From LinkedIn", created: true } });
            const leadRow = await queryOne(`SELECT name, profile_id, status, process_step, workspace_id FROM leads WHERE lead_sheet_id = ?`, [r.json.list.id]);
            expect(leadRow).toEqual({ name: "Omar Haddad", profile_id: "omar-haddad-9", status: "pending", process_step: "profile_view", workspace_id: WS });
            const again = await call("POST", "/api/v1/extension/people/add-to-list", member.device_token, { url, lead_sheet_id: r.json.list.id });
            expect(again.json).toMatchObject({ added: false, already_in_list: true });
            const running = await call("POST", "/api/v1/extension/people/add-to-list", member.device_token, { url, lead_sheet_id: activeSheet });
            expect(running.status).toBe(409);
            expect(running.json.error.code).toBe("list_feeds_active_campaign");
            expect((await call("POST", "/api/v1/extension/people/add-to-list", member.device_token, { url, lead_sheet_id: "ext-ws-b-sheet" })).status).toBe(404);
            expect((await queryOne(`SELECT source FROM import_runs WHERE lead_sheet_id = ? LIMIT 1`, [r.json.list.id])).source).toBe("extension");
        });

        it("adds a lead to a DRAFT campaign's list and nothing starts; a running campaign is refused", async () => {
            const r = await call("POST", `/api/v1/extension/people/${lead}/campaign`, member.device_token, { campaign_id: draftCamp });
            expect(r.status).toBe(200);
            expect(r.json).toMatchObject({ added: true, campaign: { status: "draft" } });
            expect((await queryOne(`SELECT status FROM campaigns WHERE id = ?`, [draftCamp])).status).toBe("draft");
            expect(await query(`SELECT profile_id FROM leads WHERE lead_sheet_id = ?`, [draftSheet])).toEqual([{ profile_id: "priya-nair-12ab" }]);
            const live = await call("POST", `/api/v1/extension/people/${lead}/campaign`, member.device_token, { campaign_id: activeCamp });
            expect(live.status).toBe(409);
            expect(live.json.error.code).toBe("campaign_running");
            expect(await query(`SELECT id FROM leads WHERE lead_sheet_id = ?`, [activeSheet])).toEqual([]);
            expect((await call("POST", `/api/v1/extension/people/${lead}/campaign`, other.device_token, { campaign_id: draftCamp })).status).toBe(404);
        });

        it("appends a note without overwriting, only in the device's workspace", async () => {
            const r = await call("POST", `/api/v1/extension/people/${lead}/notes`, member.device_token, { text: "Wants a demo next week" });
            expect(r.status).toBe(200);
            const notes = (await queryOne(`SELECT notes FROM leads WHERE id = ?`, [lead])).notes;
            expect(notes).toMatch(/^Met at SaaStr\n\d{4}-\d{2}-\d{2}: Wants a demo next week$/);
            expect((await call("POST", `/api/v1/extension/people/${lead}/notes`, other.device_token, { text: "x" })).status).toBe(404);
            expect((await call("POST", `/api/v1/extension/people/${lead}/notes`, member.device_token, { text: "" })).status).toBe(400);
        });

        it("creates a task in the Tasks feature with the page link and the lead", async () => {
            const r = await call("POST", "/api/v1/extension/tasks", member.device_token, { title: "Send Priya the deck", due_date: "2026-11-12", url: "https://example.com/pricing?x=1", lead_id: lead });
            expect(r.status).toBe(201);
            const t = await queryOne(`SELECT title, description_md, assignee_user_id, due_at, created_by_id FROM tasks WHERE id = ?`, [r.json.task.id]);
            expect(t).toMatchObject({ title: "Send Priya the deck", assignee_user_id: MEMBER, created_by_id: MEMBER });
            expect(t.description_md).toContain("https://example.com/pricing?x=1");
            expect(new Date(t.due_at).toISOString().slice(0, 10)).toBe("2026-11-12");
            expect(await queryOne(`SELECT to_id FROM entity_links WHERE workspace_id = ? AND from_id = ? AND to_type = 'lead'`, [WS, r.json.task.id])).toEqual({ to_id: lead });
            expect((await call("POST", "/api/v1/extension/tasks", member.device_token, { title: "x", url: "javascript:alert(1)" })).status).toBe(400);
            expect((await call("POST", "/api/v1/extension/tasks", other.device_token, { title: "x", lead_id: lead })).status).toBe(404);
            void viewerLike;
        });

        it("saves a people search or a post through the existing import paths, capped, through the person's own account", async () => {
            const search = "https://www.linkedin.com/search/results/people/?keywords=cto&origin=X";
            const acc = await queryOne(`SELECT id FROM linkedin_accounts WHERE account_id = 'acc-sender'`);
            const r = await call("POST", "/api/v1/extension/pages/save", member.device_token, { url: search, new_list_name: "CTOs", target_count: 5000, linkedin_account_id: acc.id });
            expect(r.status).toBe(200);
            expect(r.json).toMatchObject({ started: true, kind: "search_people", target_count: 800, capped: true });
            const [kind, input] = importerCalls[0];
            expect(kind).toBe("url");
            expect(input.search_params.url).toBe(search);
            expect(input.target_count).toBe(800);
            expect(input.search_params.account_id).toBe(acc.id);
            expect((await queryOne(`SELECT type, search_url FROM lead_sheets WHERE id = ?`, [r.json.list.id]))).toEqual({ type: "linkedin_url_search", search_url: search });
            expect((await queryOne(`SELECT page_kind, result FROM extension_page_saves WHERE lead_sheet_id = ?`, [r.json.list.id]))).toEqual({ page_kind: "search_people", result: "started" });
            const post = await call("POST", "/api/v1/extension/pages/save", member.device_token, { url: "https://www.linkedin.com/posts/priya_x-activity-7250123456789012345-AbCd/", new_list_name: "Reactions" });
            expect(post.json.kind).toBe("post");
            expect(importerCalls[1][1].social_id).toContain("7250123456789012345");
            // without a choice it uses one of the person's OWN active accounts in this workspace
            const owned = await queryOne(`SELECT user_id, workspace_id, status FROM linkedin_accounts WHERE id = ?`, [importerCalls[1][1].account_id]);
            expect(owned).toEqual({ user_id: MEMBER, workspace_id: WS, status: "active" });
            // someone else's account cannot be chosen
            const foreignAcc = await queryOne(`SELECT id FROM linkedin_accounts WHERE workspace_id = ? LIMIT 1`, [WS2]);
            expect((await call("POST", "/api/v1/extension/pages/save", member.device_token, { url: search, new_list_name: "y", linkedin_account_id: foreignAcc.id })).status).toBe(404);
            const sn = await call("POST", "/api/v1/extension/pages/save", member.device_token, { url: "https://www.linkedin.com/sales/search/people?query=x", new_list_name: "SN" });
            expect(sn.json.error.code).toBe("page_not_supported_yet");
            const running = await call("POST", "/api/v1/extension/pages/save", member.device_token, { url: search, lead_sheet_id: activeSheet });
            expect(running.json.error.code).toBe("list_feeds_active_campaign");
            const ownerDevice = await pairDirect(WS, OWNER, "owner"); // the owner has no LinkedIn account of their own here
            const none = await call("POST", "/api/v1/extension/pages/save", ownerDevice.device_token, { url: search, new_list_name: "x" });
            expect(none.json.error.code).toBe("no_linkedin_account");
            expect(importerCalls).toHaveLength(2);
        });
    });
});
