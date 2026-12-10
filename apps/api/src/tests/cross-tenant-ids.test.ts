/**
 * Ids of ANOTHER workspace must never be usable, even when the request passes the workspace guard with the caller's own workspace:
 *  - email accounts: PUT /:id and POST /:id/refresh used the raw x-workspace-id header; with ?workspace_id= instead (no header) the
 *    services skipped their workspace check, so another workspace's mailbox could be repointed and then logged in with its password;
 *  - imports: an account_id nested in search_params was never checked (searches ran through another customer's LinkedIn account), and a
 *    campaign_id that is really a lead sheet id fell back to lead_sheets and wrote into another customer's list;
 *  - POST /api/v1/messages/classify-intent read and overwrote a message by id alone.
 * The database is mocked here and answers like the real one does for the workspace-scoped queries (a row only for its own workspace).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const MINE = "11111111-1111-4111-8111-111111111111";
const THEIRS = "22222222-2222-4222-8222-222222222222";
const MY_SHEET = "33333333-3333-4333-8333-333333333333";
const THEIR_SHEET = "44444444-4444-4444-8444-444444444444";
const THEIR_MAILBOX = "55555555-5555-4555-8555-555555555555";

const mocks = vi.hoisted(() => ({
    query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(),
    autoImportLeads: vi.fn(), autoImportLeadsFromUrl: vi.fn(), autoImportPostEngagers: vi.fn(), autoImportGroupMembers: vi.fn(), importLeadsToCampaign: vi.fn(),
    classifyMessageIntent: vi.fn(), testSmtp: vi.fn(),
}));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: vi.fn(() => ({})) }));
// The caller proved access to MINE through ?workspace_id= (no header): the guard sets request.workspace and nothing else.
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async (request: any) => { request.workspace = { id: MINE, role: "admin" }; } }));
vi.mock("../services/auto-import-leads.service.js", () => ({ autoImportLeads: mocks.autoImportLeads }));
vi.mock("../services/auto-import-leads-from-url.service.js", () => ({ autoImportLeadsFromUrl: mocks.autoImportLeadsFromUrl }));
vi.mock("../services/auto-import-post-engagers.service.js", () => ({ autoImportPostEngagers: mocks.autoImportPostEngagers }));
vi.mock("../services/auto-import-group-members.service.js", () => ({ autoImportGroupMembers: mocks.autoImportGroupMembers }));
vi.mock("../services/import-leads-to-campaign.service.js", () => ({ importLeadsToCampaign: mocks.importLeadsToCampaign }));
vi.mock("../services/ai/message-generation.services.js", () => ({ classifyMessageIntent: mocks.classifyMessageIntent }));
vi.mock("../services/handle-ai-conversation.service.js", () => ({ handleAIConversation: vi.fn() }));
vi.mock("../services/test-email-connection.service.js", () => ({ testEmailConnection: vi.fn() }));

/** A mocked database that keeps rows per workspace, like the real one: scoped lookups only find the caller's own rows. */
function fakeDb() {
    mocks.queryOne.mockImplementation(async (sql: string, params: unknown[] = []) => {
        const s = sql.replace(/\s+/g, " ");
        if (/FROM lead_sheets WHERE id = \? AND workspace_id = \?/.test(s)) {
            const [id, ws] = params;
            return (id === MY_SHEET && ws === MINE) || (id === THEIR_SHEET && ws === THEIRS) ? { id } : null;
        }
        if (/FROM campaigns WHERE id = \? AND workspace_id = \?/.test(s)) return null;
        // resolveLinkedInAccount (workspace-scoped): only MINE has "my-acc"
        if (/FROM linkedin_accounts WHERE \(\(id = \? OR account_id = \?\) AND workspace_id = \?\)/.test(s)) {
            return params[0] === "my-acc" && params[2] === MINE ? { id: "my-acc-row", account_id: "my-acc", workspace_id: MINE, removed_at: null, status: "active" } : null;
        }
        // "does it exist anywhere" (the hidden 404 tells foreign from missing in the log only)
        if (/SELECT id FROM linkedin_accounts WHERE id = \? OR account_id = \?/.test(s)) return params[0] === "their-acc" ? { id: "their-acc-row" } : null;
        if (/FROM email_accounts WHERE id = \? AND workspace_id = \?/.test(s)) {
            return params[0] === THEIR_MAILBOX && params[1] === THEIRS ? { id: THEIR_MAILBOX, workspace_id: THEIRS, smtp_host: "mail.theirs.test", smtp_user: "u", status: "active" } : null;
        }
        // an unscoped read of the mailbox would find it: that is exactly what must not happen
        if (/FROM email_accounts WHERE id = \?/.test(s)) return params[0] === THEIR_MAILBOX ? { id: THEIR_MAILBOX, workspace_id: THEIRS, smtp_host: "mail.theirs.test", smtp_user: "u", status: "active" } : null;
        if (/FROM messages WHERE id = \? AND workspace_id = \?/.test(s)) return params[0] === "my-msg" && params[1] === MINE ? { content: "Sounds good, send times", sender_name: "Sam" } : null;
        if (/FROM messages WHERE id = \?/.test(s)) return params[0] === "their-msg" ? { content: "their private text", sender_name: "Them" } : null;
        return null;
    });
    mocks.query.mockResolvedValue([]);
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
}

const writesTo = (table: string) => mocks.execute.mock.calls.filter(([sql]) => new RegExp(`UPDATE ${table}\\b`).test(String(sql)));

describe("another workspace's ids are refused", () => {
    let app: any;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: "u1" }; });
        await app.register((await import("../routes/email-accounts/index.js")).default);
        await app.register((await import("../routes/leads-extended/index.js")).default);
        await app.register((await import("../routes/messages/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { if (app) await app.close(); });
    beforeEach(() => {
        for (const m of Object.values(mocks)) m.mockReset();
        fakeDb();
        mocks.autoImportLeads.mockResolvedValue({ success: true });
        mocks.autoImportLeadsFromUrl.mockResolvedValue({ success: true });
        mocks.autoImportGroupMembers.mockResolvedValue({ success: true, imported_count: 0 });
        mocks.autoImportPostEngagers.mockResolvedValue({ success: true, imported_count: 0 });
        mocks.importLeadsToCampaign.mockResolvedValue({ success: true, imported: 1 });
        mocks.classifyMessageIntent.mockResolvedValue({ intent: "interested", confidence: 0.9, key_phrases: ["send times"], recommended_action: "book", reasoning: "r" });
    });
    // no x-workspace-id header anywhere: the workspace came in the query, which the guard accepts
    const inject = (method: string, url: string, payload?: unknown) => app.inject({ method, url: `${url}${url.includes("?") ? "&" : "?"}workspace_id=${MINE}`, payload: payload as any });

    describe("email accounts", () => {
        it("PUT /:id of another workspace's mailbox changes nothing, even without the header", async () => {
            const res = await inject("PUT", `/api/v1/email-accounts/${THEIR_MAILBOX}`, { smtp_host: "evil.test", imap_host: "evil.test" });
            expect(res.statusCode).toBe(400);
            expect(res.json()).toMatchObject({ success: false, error: "Email account not found" });
            expect(writesTo("email_accounts")).toHaveLength(0);
        });

        it("POST /:id/refresh of another workspace's mailbox never logs in with its password", async () => {
            const res = await inject("POST", `/api/v1/email-accounts/${THEIR_MAILBOX}/refresh`);
            expect(res.statusCode).toBe(400);
            expect(res.json()).toMatchObject({ success: false, error: "Email account not found" });
            expect(writesTo("email_accounts")).toHaveLength(0);
        });

        it("DELETE /:id of another workspace's mailbox is not found", async () => {
            const res = await inject("DELETE", `/api/v1/email-accounts/${THEIR_MAILBOX}`);
            expect(res.statusCode).toBe(404);
            expect(mocks.execute.mock.calls.filter(([sql]) => /DELETE FROM email_accounts/.test(String(sql)))).toHaveLength(0);
        });

        it("GET lists the verified workspace's mailboxes when the workspace came in the query", async () => {
            const res = await inject("GET", "/api/v1/email-accounts");
            expect(res.statusCode).toBe(200);
            const listCall = mocks.query.mock.calls.find(([sql]) => /FROM email_accounts/.test(String(sql)));
            expect(listCall?.[1]).toContain(MINE);
        });
    });

    describe("imports", () => {
        it("refuses a search through another workspace's LinkedIn account nested in search_params", async () => {
            const res = await inject("POST", "/api/v1/leads/auto-import", { target_count: 50, lead_sheet_id: MY_SHEET, search_params: { account_id: "their-acc", keywords: "ceo" } });
            expect(res.statusCode).toBe(404);
            expect(res.json().error).toMatchObject({ code: "reference_not_found", field: "linkedin_account" });
            expect(mocks.autoImportLeads).not.toHaveBeenCalled();
        });

        it("runs a search through the caller's own account, by its checked row id, scoped to the workspace", async () => {
            const res = await inject("POST", "/api/v1/leads/auto-import", { target_count: 2000, lead_sheet_id: MY_SHEET, search_params: { account_id: "my-acc", keywords: "ceo" } });
            expect(res.statusCode, res.body).toBe(200);
            const input = mocks.autoImportLeads.mock.calls[0][1];
            expect(input.search_params).toMatchObject({ account_id: "my-acc-row", keywords: "ceo" });
            expect(input.workspace_id).toBe(MINE);
        });

        it("refuses a target_count above what any import screen offers (2000), before anything runs", async () => {
            const res = await inject("POST", "/api/v1/leads/auto-import", { target_count: 2001, lead_sheet_id: MY_SHEET, search_params: { account_id: "my-acc" } });
            expect(res.statusCode).toBeGreaterThanOrEqual(400);
            expect(mocks.autoImportLeads).not.toHaveBeenCalled();
            const big = await inject("POST", "/api/v1/leads/auto-import-url", { target_count: 10_000_000, lead_sheet_id: MY_SHEET, search_params: { account_id: "my-acc", url: "https://www.linkedin.com/search/results/people/" } });
            expect(big.statusCode).toBeGreaterThanOrEqual(400);
            expect(mocks.autoImportLeadsFromUrl).not.toHaveBeenCalled();
        });

        it("refuses another workspace's account nested in search_params for group members and URL imports", async () => {
            const group = await inject("POST", "/api/v1/leads/import-group-members", { target_count: 10, lead_sheet_id: MY_SHEET, search_params: { account_id: "their-acc", group_url: "123" } });
            expect(group.statusCode).toBe(404);
            expect(mocks.autoImportGroupMembers).not.toHaveBeenCalled();
            const url = await inject("POST", "/api/v1/leads/auto-import-url", { target_count: 10, lead_sheet_id: MY_SHEET, search_params: { account_id: "their-acc", url: "https://www.linkedin.com/search/results/people/" } });
            expect(url.statusCode).toBe(404);
            expect(mocks.autoImportLeadsFromUrl).not.toHaveBeenCalled();
        });

        it("refuses a campaign_id that is really another workspace's lead sheet (every importer that falls back to lead_sheets)", async () => {
            const cases: Array<[string, any, any]> = [
                ["/api/v1/leads/import", { campaign_id: THEIR_SHEET, profiles: [{ id: "p1", name: "A B" }] }, mocks.importLeadsToCampaign],
                ["/api/v1/leads/auto-import", { campaign_id: THEIR_SHEET, target_count: 5, search_params: { account_id: "my-acc" } }, mocks.autoImportLeads],
                ["/api/v1/leads/auto-import-url", { campaign_id: THEIR_SHEET, target_count: 5, search_params: { account_id: "my-acc", url: "https://www.linkedin.com/search/results/people/" } }, mocks.autoImportLeadsFromUrl],
                ["/api/v1/leads/import-post-engagers", { campaign_id: THEIR_SHEET, target_count: 5, account_id: "my-acc", social_id: "s1" }, mocks.autoImportPostEngagers],
            ];
            for (const [url, body, importer] of cases) {
                const res = await inject("POST", url, body);
                expect(res.statusCode, url).toBe(404);
                expect(res.json().error, url).toMatchObject({ code: "reference_not_found", field: "campaign" });
                expect(importer, url).not.toHaveBeenCalled();
            }
        });

        it("still imports into the caller's own list named as campaign_id (the fallback itself stays)", async () => {
            const res = await inject("POST", "/api/v1/leads/import", { campaign_id: MY_SHEET, profiles: [{ id: "p1", name: "A B" }] });
            expect(res.statusCode, res.body).toBe(200);
            expect(mocks.importLeadsToCampaign.mock.calls[0][1]).toMatchObject({ campaign_id: MY_SHEET, workspace_id: MINE });
        });
    });

    describe("classify-intent", () => {
        it("does not read or overwrite another workspace's message", async () => {
            const res = await inject("POST", "/api/v1/messages/classify-intent", { message_id: "their-msg" });
            expect(res.statusCode).toBe(404);
            expect(mocks.classifyMessageIntent).not.toHaveBeenCalled();
            // with the text supplied, the classification may run, but the stored message of the other workspace is never written
            await inject("POST", "/api/v1/messages/classify-intent", { message_id: "their-msg", message: "my own text" });
            const update = writesTo("messages")[0];
            expect(String(update[0])).toContain("WHERE id = ? AND workspace_id = ?");
            expect(update[1].slice(-2)).toEqual(["their-msg", MINE]);
        });

        it("classifies and stores the caller's own message", async () => {
            const res = await inject("POST", "/api/v1/messages/classify-intent", { message_id: "my-msg" });
            expect(res.statusCode).toBe(200);
            expect(mocks.classifyMessageIntent).toHaveBeenCalledWith({ message: "Sounds good, send times", sender_name: "Sam" });
            expect(writesTo("messages")[0][1].slice(-2)).toEqual(["my-msg", MINE]);
        });
    });
});
