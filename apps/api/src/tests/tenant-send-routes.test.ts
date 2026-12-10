/**
 * Phase 0B: every id a send / read route takes from the body is looked up with the workspace of the verified request.
 * A foreign id answers 404 (the same as a missing one, so ids cannot be probed) and nothing happens: no Unipile call, no
 * message, no write. These tests run the REAL workspace guard against a small fake database that holds two workspaces.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const WS_A = "aaaaaaaa-0000-4000-8000-00000000000a"; // the caller's workspace
const WS_B = "bbbbbbbb-0000-4000-8000-00000000000b"; // somebody else's

const ACCOUNTS = [
    { id: "acc-a-id", account_id: "uni-a", workspace_id: WS_A, status: "active" },
    { id: "acc-b-id", account_id: "uni-b", workspace_id: WS_B, status: "active" },
];
const LEADS = [
    { id: "11111111-0000-4000-8000-00000000000a", workspace_id: WS_A, profile_id: "p-a", chat_id: "chat-a", campaign_id: null },
    { id: "11111111-0000-4000-8000-00000000000b", workspace_id: WS_B, profile_id: "p-b", chat_id: "chat-b", campaign_id: null },
];
const CAMPAIGNS = [
    { id: "22222222-0000-4000-8000-00000000000a", workspace_id: WS_A },
    { id: "22222222-0000-4000-8000-00000000000b", workspace_id: WS_B },
];
const REPLIES = [
    { id: "r-a", workspace_id: WS_A, lead_id: LEADS[0].id, received_at: new Date() },
    { id: "r-b", workspace_id: WS_B, lead_id: LEADS[1].id, received_at: new Date() },
];
const EMAIL_ACCOUNTS = [
    { id: "ea-a", workspace_id: WS_A },
    { id: "ea-b", workspace_id: WS_B },
];

const mocks = vi.hoisted(() => ({
    execute: vi.fn(),
    unipileFetch: vi.fn(),
    fetchLinkedInProfile: vi.fn(),
    sendLinkedInChatMessage: vi.fn(),
    handleAIConversation: vi.fn(),
    sendConnectionRequest: vi.fn(),
    sendFollowUpMessage: vi.fn(),
    sendInMail: vi.fn(),
    viewProfile: vi.fn(),
    withdrawConnectionRequest: vi.fn(),
    checkConnection: vi.fn(),
    acceptInvitation: vi.fn(),
    endorseSkill: vi.fn(),
}));

const byId = (rows: any[], id: unknown, ws: unknown) => rows.find((r) => r.id === id && r.workspace_id === ws) ?? null;

vi.mock("@plutomis/db", () => ({
    getPool: vi.fn(() => ({})),
    execute: mocks.execute,
    queryOne: vi.fn(async (sql: string, params: any[]) => {
        if (sql.includes("FROM workspaces w")) return params[0] === WS_A ? { id: WS_A } : null;
        if (sql.includes("FROM linkedin_accounts")) {
            if (sql.includes("(id = ? OR account_id = ?) AND workspace_id = ?")) {
                return ACCOUNTS.find((a) => (a.id === params[0] || a.account_id === params[1]) && a.workspace_id === params[2]) ?? null;
            }
            if (sql.includes("account_id = ? AND workspace_id = ?")) return ACCOUNTS.find((a) => a.account_id === params[0] && a.workspace_id === params[1]) ?? null;
            return null;
        }
        if (sql.includes("FROM leads")) return byId(LEADS, params[0], params[1]);
        if (sql.includes("FROM campaigns")) return byId(CAMPAIGNS, params[0], params[1]);
        if (sql.includes("FROM email_replies")) return byId(REPLIES, params[0], params[1]);
        if (sql.includes("FROM email_accounts")) return byId(EMAIL_ACCOUNTS, params[0], params[1]);
        return null;
    }),
    query: vi.fn(async (sql: string, params: any[]) => {
        // the guard's reference lookups
        if (sql.includes("FROM linkedin_accounts WHERE id IN")) return ACCOUNTS.filter((a) => params.includes(a.id) || params.includes(a.account_id));
        if (sql.includes("FROM campaigns WHERE workspace_id = ? AND id IN")) return CAMPAIGNS.filter((c) => c.workspace_id === params[0] && params.slice(1).includes(c.id));
        if (sql.includes("FROM lead_sheets")) return [];
        return [];
    }),
}));
vi.mock("../lib/unipile.js", () => ({
    unipileFetch: mocks.unipileFetch,
    fetchLinkedInProfile: mocks.fetchLinkedInProfile,
    sendLinkedInChatMessage: mocks.sendLinkedInChatMessage,
}));
vi.mock("../services/handle-ai-conversation.service.js", () => ({ handleAIConversation: mocks.handleAIConversation }));
vi.mock("../services/ai/message-generation.services.js", () => ({ classifyMessageIntent: vi.fn() }));
vi.mock("../services/send-connection-request.service.js", () => ({ sendConnectionRequest: mocks.sendConnectionRequest }));
vi.mock("../services/send-follow-up-message.service.js", () => ({ sendFollowUpMessage: mocks.sendFollowUpMessage }));
vi.mock("../services/send-inmail.service.js", () => ({ sendInMail: mocks.sendInMail }));
vi.mock("../services/view-profile.service.js", () => ({ viewProfile: mocks.viewProfile }));
vi.mock("../services/withdraw-connection.service.js", () => ({ withdrawConnectionRequest: mocks.withdrawConnectionRequest }));
vi.mock("../services/check-connection.service.js", () => ({ checkConnection: mocks.checkConnection }));
vi.mock("../services/accept-invitation.service.js", () => ({ acceptInvitation: mocks.acceptInvitation }));
vi.mock("../services/endorse-skill.service.js", () => ({ endorseSkill: mocks.endorseSkill }));
vi.mock("../services/analyze-lead-profile.service.js", () => ({ analyzeLeadProfile: vi.fn() }));
vi.mock("../services/calculate-lead-score.service.js", () => ({ calculateLeadScore: vi.fn() }));
vi.mock("../services/import-invitations.service.js", () => ({ importIncomingInvitations: vi.fn() }));
vi.mock("../services/search-linkedin-profiles.service.js", () => ({ searchLinkedInProfiles: vi.fn() }));
vi.mock("../lib/posthog-capture.js", () => ({
    captureLeadCreated: vi.fn(),
    captureLeadScored: vi.fn(),
    captureEmailReplySent: vi.fn(),
}));

const MY_ACC = "acc-a-id";
const THEIR_ACC = "acc-b-id";
const MY_LEAD = LEADS[0].id;
const THEIR_LEAD = LEADS[1].id;
const MY_CAMP = CAMPAIGNS[0].id;
const THEIR_CAMP = CAMPAIGNS[1].id;

describe("tenant ownership on send and read routes", () => {
    let app: any;

    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("db", {});
        app.decorate("authenticate", async (request: any, reply: any) => {
            if (!request.headers["x-test-user"]) return reply.code(401).send({ success: false, error: { code: "unauthorized" } });
            request.auth = { userId: "user-1" };
        });
        await app.register((await import("../routes/chats/index.js")).default);
        await app.register((await import("../routes/messages/index.js")).default);
        await app.register((await import("../routes/leads/index.js")).default);
        await app.register((await import("../routes/email-replies/index.js")).default);
        await app.ready();
    });
    afterAll(async () => {
        if (app) await app.close();
    });

    beforeEach(() => {
        for (const m of Object.values(mocks)) m.mockReset();
        mocks.unipileFetch.mockResolvedValue({ items: [] });
        mocks.sendLinkedInChatMessage.mockResolvedValue({ ok: true, data: { id: "m1" } });
        mocks.handleAIConversation.mockResolvedValue({ skipped: true, reason: "test", exchangeCount: 0 });
        for (const m of [mocks.sendConnectionRequest, mocks.sendFollowUpMessage, mocks.sendInMail, mocks.viewProfile, mocks.withdrawConnectionRequest, mocks.acceptInvitation, mocks.endorseSkill]) {
            m.mockResolvedValue({ success: true });
        }
        mocks.checkConnection.mockResolvedValue({ success: true });
    });

    const post = (url: string, payload: object, user = true) =>
        app.inject({ method: "POST", url, payload, headers: { "x-workspace-id": WS_A, ...(user ? { "x-test-user": "1" } : {}) } });

    /** Nothing may leave the building and nothing may be written. */
    function expectNoSideEffects() {
        expect(mocks.unipileFetch).not.toHaveBeenCalled();
        expect(mocks.fetchLinkedInProfile).not.toHaveBeenCalled();
        expect(mocks.sendLinkedInChatMessage).not.toHaveBeenCalled();
        expect(mocks.handleAIConversation).not.toHaveBeenCalled();
        expect(mocks.sendConnectionRequest).not.toHaveBeenCalled();
        expect(mocks.sendFollowUpMessage).not.toHaveBeenCalled();
        expect(mocks.sendInMail).not.toHaveBeenCalled();
        expect(mocks.viewProfile).not.toHaveBeenCalled();
        expect(mocks.withdrawConnectionRequest).not.toHaveBeenCalled();
        expect(mocks.checkConnection).not.toHaveBeenCalled();
        expect(mocks.acceptInvitation).not.toHaveBeenCalled();
        expect(mocks.endorseSkill).not.toHaveBeenCalled();
        expect(mocks.execute).not.toHaveBeenCalled();
    }

    describe("/chats/*", () => {
        const cases: Array<[string, (acc: string) => object]> = [
            ["/api/v1/chats/list", (acc) => ({ account_id: acc })],
            ["/api/v1/chats/messages", (acc) => ({ chat_id: "c1", account_id: acc })],
            ["/api/v1/chats/details", (acc) => ({ chat_id: "c1", account_id: acc })],
            ["/api/v1/chats/message", (acc) => ({ chat_id: "c1", account_id: acc, text: "hi" })],
            ["/api/v1/chats/refresh-ids", (acc) => ({ account_id: acc })],
            ["/api/v1/chats/lead-chats", (acc) => ({ workspace_id: WS_A, account_id: acc })],
        ];

        it.each(cases)("%s works for the workspace's own account (database id or Unipile id)", async (url, body) => {
            expect((await post(url, body(MY_ACC))).statusCode).toBe(200);
            expect((await post(url, body("uni-a"))).statusCode).toBe(200);
        });

        it.each(cases)("%s answers 404 for another workspace's account and does nothing", async (url, body) => {
            for (const acc of [THEIR_ACC, "uni-b"]) {
                const res = await post(url, body(acc));
                expect(res.statusCode).toBe(404);
                expect(res.json().error.code).toBe("reference_not_found");
            }
            expectNoSideEffects();
        });

        it.each(cases)("%s answers 404 for an account that does not exist (same answer as a foreign one)", async (url, body) => {
            expect((await post(url, body("nobody"))).statusCode).toBe(404);
            expectNoSideEffects();
        });

        it("sends through Unipile with the owned account's Unipile id", async () => {
            await post("/api/v1/chats/message", { chat_id: "c1", account_id: MY_ACC, text: "hi", lead_id: MY_LEAD });
            expect(mocks.sendLinkedInChatMessage).toHaveBeenCalledWith({ chat_id: "c1", account_id: "uni-a", text: "hi" });
        });

        it("answers 404 for another workspace's lead next to the caller's own account", async () => {
            expect((await post("/api/v1/chats/message", { chat_id: "c1", account_id: MY_ACC, text: "hi", lead_id: THEIR_LEAD })).statusCode).toBe(404);
            expect((await post("/api/v1/chats/messages", { chat_id: "c1", account_id: MY_ACC, lead_id: THEIR_LEAD })).statusCode).toBe(404);
            expect((await post("/api/v1/chats/lead-chats", { lead_id: THEIR_LEAD })).statusCode).toBe(404);
            expectNoSideEffects();
        });

        it("lead-chats works for the workspace's own lead", async () => {
            const res = await post("/api/v1/chats/lead-chats", { lead_id: MY_LEAD });
            expect(res.statusCode).toBe(200);
            expect(res.json().data[0].chat_id).toBe("chat-a");
        });
    });

    describe("/messages/ai-conversation", () => {
        const body = (over: object = {}) => ({ lead_id: MY_LEAD, campaign_id: MY_CAMP, chat_id: "chat-a", account_id: MY_ACC, ...over });

        it("works when lead, campaign and account are all the workspace's own", async () => {
            const res = await post("/api/v1/messages/ai-conversation", body());
            expect(res.statusCode).toBe(200);
            expect(mocks.handleAIConversation).toHaveBeenCalledTimes(1);
            expect(mocks.handleAIConversation.mock.calls[0][1]).toMatchObject({ workspaceId: WS_A, accountId: "uni-a" });
        });

        it("answers 404 for a chat id that is not the lead's chat and sends no AI reply", async () => {
            expect((await post("/api/v1/messages/ai-conversation", body({ chat_id: "chat-b" }))).statusCode).toBe(404);
            expect((await post("/api/v1/messages/ai-conversation", body({ chat_id: "invented" }))).statusCode).toBe(404);
            expectNoSideEffects();
        });

        it.each([
            ["lead", { lead_id: THEIR_LEAD }],
            ["campaign", { campaign_id: THEIR_CAMP }],
            ["account", { account_id: THEIR_ACC }],
        ])("answers 404 for another workspace's %s and sends no AI reply", async (_label, over) => {
            expect((await post("/api/v1/messages/ai-conversation", body(over))).statusCode).toBe(404);
            expectNoSideEffects();
        });
    });

    describe("/leads send routes", () => {
        const routes: Array<[string, (over?: object) => object]> = [
            ["/api/v1/leads/send-connection", (o = {}) => ({ lead_id: MY_LEAD, profile_id: "p-a", account_id: MY_ACC, ...o })],
            ["/api/v1/leads/send-followup", (o = {}) => ({ lead_id: MY_LEAD, account_id: MY_ACC, message: "hi", campaign_id: MY_CAMP, ...o })],
            ["/api/v1/leads/send-inmail", (o = {}) => ({ profile_id: "p-a", account_id: MY_ACC, message: "hi", lead_id: MY_LEAD, campaign_id: MY_CAMP, ...o })],
            ["/api/v1/leads/view-profile", (o = {}) => ({ lead_id: MY_LEAD, profile_id: "p-a", account_id: MY_ACC, campaign_id: MY_CAMP, ...o })],
            ["/api/v1/leads/withdraw", (o = {}) => ({ invitation_id: "inv-1", account_id: MY_ACC, lead_id: MY_LEAD, ...o })],
            ["/api/v1/leads/check-connection", (o = {}) => ({ profile_id: "p-a", account_id: MY_ACC, lead_id: MY_LEAD, ...o })],
        ];

        it.each(routes)("%s works with the workspace's own ids", async (url, body) => {
            const res = await post(url, body());
            expect(res.statusCode).toBe(200);
        });

        it.each(routes)("%s answers 404 for a foreign lead, account or campaign and calls nothing", async (url, body) => {
            const foreign = [{ lead_id: THEIR_LEAD }, { account_id: THEIR_ACC }, { account_id: "uni-b" }, { campaign_id: THEIR_CAMP }];
            for (const over of foreign) {
                const sent = body(over) as Record<string, unknown>;
                // not every route takes every id
                if (!Object.keys(over).every((k) => k in sent)) continue;
                const res = await post(url, sent);
                expect(res.statusCode).toBe(404);
                expect(res.json().success).toBe(false);
            }
            expectNoSideEffects();
        });

        it("the foreign-lead 404 does not reveal whether the lead exists", async () => {
            const foreign = await post("/api/v1/leads/send-followup", { lead_id: THEIR_LEAD, account_id: MY_ACC, message: "hi" });
            const missing = await post("/api/v1/leads/send-followup", { lead_id: "99999999-0000-4000-8000-000000000000", account_id: MY_ACC, message: "hi" });
            expect(foreign.statusCode).toBe(404);
            expect(foreign.json()).toEqual(missing.json());
        });
    });

    describe("/email-replies/*", () => {
        it("rejects an unauthenticated call (they used to be open) and writes nothing", async () => {
            for (const [url, body] of [
                ["/api/v1/email-replies/process", { reply_id: "r-a" }],
                ["/api/v1/email-replies/handle", { reply_id: "r-a" }],
                ["/api/v1/email-replies/track", { event_type: "opened", workspace_id: WS_B }],
            ] as const) {
                const res = await post(url, body, false);
                expect(res.statusCode).toBe(401);
            }
            expect(mocks.execute).not.toHaveBeenCalled();
        });

        it("process and handle work for the workspace's own reply, scoped by workspace", async () => {
            expect((await post("/api/v1/email-replies/process", { reply_id: "r-a" })).statusCode).toBe(200);
            expect((await post("/api/v1/email-replies/handle", { reply_id: "r-a" })).statusCode).toBe(200);
            const writes = mocks.execute.mock.calls;
            expect(writes.length).toBeGreaterThan(0);
            for (const [sql, params] of writes) {
                expect(sql).toContain("workspace_id = ?");
                expect(params).toContain(WS_A);
            }
        });

        it("process and handle answer 404 for another workspace's reply and write nothing", async () => {
            expect((await post("/api/v1/email-replies/process", { reply_id: "r-b" })).statusCode).toBe(404);
            expect((await post("/api/v1/email-replies/handle", { email_reply_id: "r-b" })).statusCode).toBe(404);
            expect(mocks.execute).not.toHaveBeenCalled();
        });

        it("track records the event under the verified workspace, never the body's", async () => {
            const res = await post("/api/v1/email-replies/track", { event_type: "opened", email_account_id: "ea-a", lead_id: MY_LEAD });
            expect(res.statusCode).toBe(201);
            const insert = mocks.execute.mock.calls.find(([sql]) => sql.includes("INSERT INTO email_events"));
            expect(insert![1][1]).toBe(WS_A);
        });

        it("track refuses a body workspace that is not the verified one", async () => {
            const res = await post("/api/v1/email-replies/track", { event_type: "opened", workspace_id: WS_B });
            expect(res.statusCode).toBe(403);
            expect(mocks.execute).not.toHaveBeenCalled();
        });

        it("track answers 404 for a foreign lead or email account and writes nothing", async () => {
            expect((await post("/api/v1/email-replies/track", { event_type: "opened", lead_id: THEIR_LEAD })).statusCode).toBe(404);
            expect((await post("/api/v1/email-replies/track", { event_type: "opened", email_account_id: "ea-b" })).statusCode).toBe(404);
            expect(mocks.execute).not.toHaveBeenCalled();
        });
    });
});
