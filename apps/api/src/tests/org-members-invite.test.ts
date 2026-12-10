/**
 * POST /api/v1/org-members/invite — invitation row, workspace vetting, email delivery.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    queryOne: vi.fn(),
    execute: vi.fn(),
    resolveActiveOrgId: vi.fn(),
    canInviteMembers: vi.fn(),
    sendEmail: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute }));
vi.mock("../lib/org-access.js", () => ({
    resolveActiveOrgId: mocks.resolveActiveOrgId,
    getMemberRole: vi.fn(),
    isSuperAdmin: vi.fn(),
    canManageOrg: vi.fn(),
    canInviteMembers: mocks.canInviteMembers,
}));
vi.mock("../lib/email.js", () => ({ sendEmail: mocks.sendEmail }));

import orgMembersRoutes from "../routes/org-members/index.js";

const ORG_ID = "org-1";
const CALLER = "user-admin";

let app: any;

beforeAll(async () => {
    app = Fastify();
    app.decorateRequest("auth", null);
    app.decorate("authenticate", async () => { });
    app.addHook("preHandler", async (request: any) => {
        request.auth = { userId: CALLER };
    });
    await app.register(orgMembersRoutes);
    await app.listen({ port: 0 });
});

afterAll(async () => {
    if (app) await app.close();
});

/** Routes each queryOne by the SQL it receives. */
function stubQueryOne(overrides: { member?: any; pending?: any; org?: any } = {}) {
    mocks.queryOne.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM member m JOIN user u")) return overrides.member ?? null;
        if (sql.includes("FROM invitation")) return overrides.pending ?? null;
        if (sql.includes("FROM organizations")) {
            return overrides.org ?? { app_name: "Acme Growth", primary_color: "#112233", custom_domain: null };
        }
        if (sql.includes("FROM user WHERE id")) return { name: "Ada Admin" };
        return null;
    });
}

function invite(body: object) {
    return app.inject({ method: "POST", url: "/api/v1/org-members/invite", payload: body });
}

beforeEach(() => {
    for (const m of Object.values(mocks)) m.mockReset();
    mocks.resolveActiveOrgId.mockResolvedValue(ORG_ID);
    mocks.canInviteMembers.mockResolvedValue(true);
    // the workspaces the inviter may open (filterWorkspacesUserCanAccess)
    mocks.query.mockResolvedValue([{ id: "ws-1" }]);
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.sendEmail.mockResolvedValue({ success: true, messageId: "m1" });
    stubQueryOne();
});

describe("org-members invite", () => {
    it("stores name and workspaces on the invitation and emails the invite link", async () => {
        mocks.query.mockResolvedValueOnce([{ id: "ws-1" }, { id: "ws-2" }]);

        const res = await invite({ email: "New.Person@Example.com", role: "member", name: "New Person", workspace_ids: ["ws-1", "ws-2"] });

        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.data).toMatchObject({ email: "new.person@example.com", role: "member", email_sent: true, email_error: null });

        const insert = mocks.execute.mock.calls.find(([sql]) => sql.includes("INSERT INTO invitation"));
        expect(insert).toBeTruthy();
        const params = insert![1];
        expect(params).toContain("new.person@example.com");
        expect(params).toContain("New Person");
        expect(params).toContain(JSON.stringify(["ws-1", "ws-2"]));

        expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
        const mail = mocks.sendEmail.mock.calls[0][0];
        expect(mail.to).toBe("new.person@example.com");
        expect(mail.subject).toBe("Ada Admin invited you to join Acme Growth");
        expect(mail.html).toContain(body.data.invite_url);
        expect(body.data.invite_url).toMatch(/\/invite\?token=[0-9a-f]{32}$/);
    });

    it("sends through the org's own SMTP and links to its verified domain", async () => {
        stubQueryOne({
            org: {
                app_name: "Acme Growth",
                custom_domain: "app.acme.test",
                domain_verified_at: new Date(),
                from_email: "team@acme.test",
                from_name: "Acme Team",
                smtp_host: "smtp.acme.test",
                smtp_port: 465,
                smtp_secure: 1,
                smtp_user: "mailer",
                smtp_pass: "secret",
            },
        });

        const res = await invite({ email: "a@b.co", workspace_ids: ["ws-1"] });

        const body = JSON.parse(res.body);
        expect(body.data.invite_url.startsWith("https://app.acme.test/invite?token=")).toBe(true);
        const mail = mocks.sendEmail.mock.calls[0][0];
        expect(mail.smtpSettings).toMatchObject({
            host: "smtp.acme.test",
            port: 465,
            secure: true,
            user: "mailer",
            pass: "secret",
            fromEmail: "team@acme.test",
            fromName: "Acme Team",
        });
    });

    it("falls back to the platform sender when the org has no SMTP", async () => {
        await invite({ email: "a@b.co", workspace_ids: ["ws-1"] });
        expect(mocks.sendEmail.mock.calls[0][0].smtpSettings).toBeUndefined();
    });

    it("keeps the invitation and returns the link when the email fails", async () => {
        mocks.sendEmail.mockResolvedValue({ success: false, error: "SMTP down" });

        const res = await invite({ email: "a@b.co", workspace_ids: ["ws-1"] });

        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.data).toMatchObject({ email_sent: false, email_error: "SMTP down" });
        expect(body.data.invite_url).toContain("/invite?token=");
    });

    it("refuses a member invitation without a workspace (docs/org-subscriptions.md R7), but an admin invitation needs none", async () => {
        const res = await invite({ email: "a@b.co", role: "member", workspace_ids: [] });
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).error.code).toBe("workspace_required");
        expect(mocks.execute.mock.calls.some(([sql]) => sql.includes("INSERT INTO invitation"))).toBe(false);

        const admin = await invite({ email: "a@b.co", role: "admin", workspace_ids: [] });
        expect(admin.statusCode).toBe(200);
    });

    it("refuses workspaces the inviter cannot open", async () => {
        mocks.query.mockResolvedValueOnce([{ id: "ws-1" }]);

        const res = await invite({ email: "a@b.co", workspace_ids: ["ws-1", "ws-secret"] });

        expect(res.statusCode).toBe(403);
        expect(JSON.parse(res.body).error.code).toBe("workspace_forbidden");
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(mocks.sendEmail).not.toHaveBeenCalled();
    });

    it("rejects someone who is already a member", async () => {
        stubQueryOne({ member: { id: "m1" } });

        const res = await invite({ email: "a@b.co", workspace_ids: ["ws-1"] });

        expect(res.statusCode).toBe(409);
        expect(JSON.parse(res.body).error.code).toBe("already_member");
        expect(mocks.sendEmail).not.toHaveBeenCalled();
    });

    it("cancels the earlier pending invitation when re-inviting", async () => {
        stubQueryOne({ pending: { id: "old-inv" } });

        await invite({ email: "a@b.co", workspace_ids: ["ws-1"] });

        const cancel = mocks.execute.mock.calls.find(([sql]) => sql.includes("status = 'canceled'"));
        expect(cancel?.[1]).toEqual(["old-inv"]);
    });

    it("blocks callers who cannot invite", async () => {
        mocks.canInviteMembers.mockResolvedValue(false);

        const res = await invite({ email: "a@b.co", workspace_ids: ["ws-1"] });

        expect(res.statusCode).toBe(403);
        expect(JSON.parse(res.body).error.message).toMatch(/owner or admin/);
    });
});
