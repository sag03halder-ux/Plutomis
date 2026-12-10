/**
 * Public invitation endpoints + the member provisioning they trigger.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    queryOne: vi.fn(),
    execute: vi.fn(),
    signUpEmail: vi.fn(),
    signInEmail: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute }));
vi.mock("../auth/better-auth.js", () => ({
    auth: { api: { signUpEmail: mocks.signUpEmail, signInEmail: mocks.signInEmail } },
}));

import invitationsRoutes from "../routes/invitations/index.js";
import { inviteContext } from "../auth/invite-context.js";
import { attachInvitedMember } from "../services/invitation.service.js";

const FUTURE = new Date(Date.now() + 60 * 60 * 1000);
const PAST = new Date(Date.now() - 60 * 60 * 1000);

function invitation(overrides: object = {}) {
    return {
        id: "inv-1",
        organizationId: "org-1",
        email: "new@acme.test",
        name: "New Person",
        role: "member",
        status: "pending",
        expiresAt: FUTURE,
        inviterId: "user-admin",
        assigned_workspace_ids: JSON.stringify(["ws-1"]),
        ...overrides,
    };
}

/** queryOne by SQL: the invitation lookup, the org name, and the existing-user check. */
function stubDb(opts: { invitation?: any; existingUser?: any } = {}) {
    mocks.queryOne.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM invitation WHERE legacy_token")) return "invitation" in opts ? opts.invitation : invitation();
        if (sql.includes("FROM organizations")) return { app_name: "Acme Growth" };
        if (sql.includes("FROM user WHERE LOWER(email)")) return opts.existingUser ?? null;
        return null;
    });
}

function headersWithCookies(cookies: string[]) {
    return { getSetCookie: () => cookies };
}

let app: any;

beforeAll(async () => {
    app = Fastify();
    await app.register(invitationsRoutes);
    await app.listen({ port: 0 });
});

afterAll(async () => {
    if (app) await app.close();
});

beforeEach(() => {
    for (const m of Object.values(mocks)) m.mockReset();
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    // the workspaces of the invitation that really belong to the inviting org
    mocks.query.mockResolvedValue([{ id: "ws-1" }]);
    stubDb();
});

const get = (token: string) => app.inject({ method: "GET", url: `/api/v1/invitations/${token}` });
const accept = (body: object) => app.inject({ method: "POST", url: "/api/v1/invitations/accept", payload: body });

describe("GET /api/v1/invitations/:token", () => {
    it("describes a valid invitation", async () => {
        const body = JSON.parse((await get("tok")).body);
        expect(body.data).toMatchObject({
            email: "new@acme.test",
            name: "New Person",
            role: "member",
            organization_name: "Acme Growth",
            isValid: true,
            isExpired: false,
            isAccepted: false,
        });
    });

    it("flags expired and used invitations", async () => {
        stubDb({ invitation: invitation({ expiresAt: PAST }) });
        expect(JSON.parse((await get("tok")).body).data).toMatchObject({ isExpired: true, isValid: false });

        stubDb({ invitation: invitation({ status: "accepted" }) });
        expect(JSON.parse((await get("tok")).body).data).toMatchObject({ isAccepted: true, isValid: false });
    });

    it("404s an unknown token", async () => {
        stubDb({ invitation: null });
        const res = await get("nope");
        expect(res.statusCode).toBe(404);
    });
});

describe("POST /api/v1/invitations/accept", () => {
    it("creates the account inside the invite context and forwards the session cookie", async () => {
        let seen: any;
        mocks.signUpEmail.mockImplementation(async () => {
            seen = inviteContext.getStore();
            return {
                headers: headersWithCookies(["better-auth.session_token=abc; Path=/; HttpOnly"]),
                response: { token: "sess-1", user: { id: "u1", email: "new@acme.test" } },
            };
        });

        const res = await accept({ token: "tok", password: "correct-horse", name: "Pat" });

        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).data.token).toBe("sess-1");
        expect([res.headers["set-cookie"]].flat()).toEqual(["better-auth.session_token=abc; Path=/; HttpOnly"]);
        expect(mocks.signUpEmail.mock.calls[0][0].body).toEqual({ email: "new@acme.test", password: "correct-horse", name: "Pat" });
        // The sign-up hook relies on this to join the inviter's org instead of creating a new one.
        expect(seen).toEqual({
            invitationId: "inv-1",
            organizationId: "org-1",
            email: "new@acme.test",
            role: "member",
            inviterId: "user-admin",
            assignedWorkspaceIds: ["ws-1"],
            assignSeat: false,
        });
        expect(mocks.execute.mock.calls[0][0]).toContain("SET status = 'accepted'");
    });

    it("rejects short passwords before touching the invitation", async () => {
        const res = await accept({ token: "tok", password: "short" });
        expect(res.statusCode).toBe(400);
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(mocks.signUpEmail).not.toHaveBeenCalled();
    });

    it("refuses expired and already-used invitations", async () => {
        stubDb({ invitation: invitation({ expiresAt: PAST }) });
        expect((await accept({ token: "tok", password: "correct-horse" })).statusCode).toBe(410);

        stubDb({ invitation: invitation({ status: "accepted" }) });
        expect((await accept({ token: "tok", password: "correct-horse" })).statusCode).toBe(409);
        expect(mocks.signUpEmail).not.toHaveBeenCalled();
    });

    it("loses gracefully when another request claimed the invitation first", async () => {
        mocks.execute.mockResolvedValueOnce({ affectedRows: 0 });

        const res = await accept({ token: "tok", password: "correct-horse" });

        expect(res.statusCode).toBe(409);
        expect(mocks.signUpEmail).not.toHaveBeenCalled();
    });

    it("puts the invitation back when sign-up fails so the link still works", async () => {
        mocks.signUpEmail.mockRejectedValue(new Error("Password too weak"));

        const res = await accept({ token: "tok", password: "correct-horse" });

        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).error.message).toBe("Password too weak");
        const release = mocks.execute.mock.calls.find(([sql]) => sql.includes("SET status = 'pending'"));
        expect(release?.[1]).toEqual(["inv-1"]);
    });

    it("signs an existing account in with its password and joins it to the org", async () => {
        stubDb({ existingUser: { id: "u-old", email: "new@acme.test", name: "Old" } });
        mocks.signInEmail.mockResolvedValue({
            headers: headersWithCookies([]),
            response: { token: "sess-2", user: { id: "u-old" } },
        });

        const res = await accept({ token: "tok", password: "their-password" });

        expect(res.statusCode).toBe(200);
        expect(mocks.signUpEmail).not.toHaveBeenCalled();
        const memberInsert = mocks.execute.mock.calls.find(([sql]) => sql.includes("INSERT INTO member"));
        expect(memberInsert?.[1]).toEqual([expect.any(String), "org-1", "u-old", "member", "user-admin"]);
        // a member also gets a workspace_members row for each workspace the invitation named (docs/org-subscriptions.md R10)
        const wsRow = mocks.execute.mock.calls.find(([sql]) => sql.includes("INSERT INTO workspace_members"));
        expect(wsRow?.[1]).toEqual(["ws-1", "u-old", "user-admin"]);
    });

    it("rejects a wrong password for an existing account and frees the invitation", async () => {
        stubDb({ existingUser: { id: "u-old", email: "new@acme.test", name: "Old" } });
        mocks.signInEmail.mockRejectedValue(new Error("Invalid password"));

        const res = await accept({ token: "tok", password: "wrong-password" });

        expect(res.statusCode).toBe(401);
        expect(JSON.parse(res.body).error.code).toBe("account_exists");
        expect(mocks.execute.mock.calls.some(([sql]) => sql.includes("INSERT INTO member"))).toBe(false);
        expect(mocks.execute.mock.calls.some(([sql]) => sql.includes("SET status = 'pending'"))).toBe(true);
    });
});

describe("attachInvitedMember", () => {
    const ctx = {
        invitationId: "inv-1",
        organizationId: "org-1",
        email: "new@acme.test",
        role: "admin",
        inviterId: "user-admin",
        assignedWorkspaceIds: ["ws-1", "ws-2"],
    };

    it("adds the member with invitedBy and creates a profile carrying the workspaces", async () => {
        mocks.queryOne.mockResolvedValue(null);

        await attachInvitedMember({ id: "u1", email: "new@acme.test", name: "New" }, ctx);

        const member = mocks.execute.mock.calls.find(([sql]) => sql.includes("INSERT INTO member"));
        expect(member?.[1]).toEqual([expect.any(String), "org-1", "u1", "admin", "user-admin"]);
        const profile = mocks.execute.mock.calls.find(([sql]) => sql.includes("INSERT INTO user_profiles"));
        expect(profile?.[1]).toContain(JSON.stringify(["ws-1", "ws-2"]));
    });

    it("merges into an existing profile instead of dropping the workspaces it already had", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) =>
            sql.includes("FROM user_profiles") ? { id: "p1", assigned_workspace_ids: JSON.stringify(["ws-old", "ws-1"]) } : null);

        await attachInvitedMember({ id: "u1", email: "new@acme.test" }, ctx);

        const update = mocks.execute.mock.calls.find(([sql]) => sql.includes("UPDATE user_profiles"));
        expect(JSON.parse(update![1][1]).sort()).toEqual(["ws-1", "ws-2", "ws-old"]);
    });

    it("does not duplicate an existing membership", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM member") ? { id: "m1" } : null));

        await attachInvitedMember({ id: "u1", email: "new@acme.test" }, ctx);

        expect(mocks.execute.mock.calls.some(([sql]) => sql.includes("INSERT INTO member"))).toBe(false);
    });
});
