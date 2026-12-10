/**
 * linkedin-accounts routes.
 *
 * POST /api/v1/linkedin-accounts/verify-salesnav
 *   Used to return `verified: account.status === "active"` for any account. It now
 *   asks Unipile which seats the account holds, falls back to the stored
 *   `linkedin_account_type` when Unipile can't be reached, and refuses accounts in
 *   workspaces the caller can't access.
 *
 * DELETE /api/v1/linkedin-accounts
 *   Paused referencing campaigns with `end_date`, a column campaigns doesn't have,
 *   so any account used by a campaign returned 500 and could not be disconnected.
 *
 * Routes registered on a bare Fastify instance; DB, Unipile and the guard are mocked.
 */
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(),
    query: vi.fn(),
    execute: vi.fn(),
    unipileFetch: vi.fn(),
    userCanAccessWorkspace: vi.fn(),
    checkConnectAllowed: vi.fn(),
    resolveWorkspaceOrgId: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({
    queryOne: mocks.queryOne,
    query: mocks.query,
    execute: mocks.execute,
    getPool: vi.fn(() => ({})),
}));

vi.mock("../lib/unipile.js", () => ({
    unipileFetch: mocks.unipileFetch,
    getUnipileConfig: () => ({ apiKey: "test-key", apiUrl: "https://unipile.test" }),
    applyUnipileAuthDomain: (url: string) => url,
}));

vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: vi.fn(),
    userCanAccessWorkspace: mocks.userCanAccessWorkspace,
}));

vi.mock("../services/seat-assignments.service.js", async (importOriginal) => ({
    ...((await importOriginal()) as any),
    checkConnectAllowed: mocks.checkConnectAllowed,
    resolveWorkspaceOrgId: mocks.resolveWorkspaceOrgId,
}));

vi.mock("../lib/posthog-capture.js", () => ({
    captureLinkedInConnected: vi.fn(),
    captureLinkedInDisconnected: vi.fn(),
}));

import linkedinAccountsRoutes from "../routes/linkedin-accounts/index.js";

const UNIPILE_ACCOUNT_ID = "unipile-acc-1";
const WORKSPACE_ID = "aaaaaaaa-0000-4000-8000-000000000001";

function storedAccount(overrides: Record<string, unknown> = {}) {
    return {
        id: "6fbf2d19-0000-4000-8000-000000000001",
        workspace_id: WORKSPACE_ID,
        account_id: UNIPILE_ACCOUNT_ID,
        status: "active",
        linkedin_account_type: "classic",
        ...overrides,
    };
}

function unipileAccount(premiumFeatures: string[]) {
    return {
        object: "Account",
        type: "LINKEDIN",
        id: UNIPILE_ACCOUNT_ID,
        connection_params: {
            im: { id: "ACoAATest", premiumId: premiumFeatures.length ? "ACwAATestPremium" : null, premiumFeatures },
        },
    };
}

let app: ReturnType<typeof Fastify>;

async function verify() {
    const res = await app.inject({
        method: "POST",
        url: "/api/v1/linkedin-accounts/verify-salesnav",
        payload: { account_id: UNIPILE_ACCOUNT_ID },
    });
    return { status: res.statusCode, body: res.json() };
}

beforeEach(async () => {
    vi.clearAllMocks();
    mocks.userCanAccessWorkspace.mockResolvedValue(true);
    mocks.checkConnectAllowed.mockResolvedValue({ ok: true });
    mocks.resolveWorkspaceOrgId.mockResolvedValue("org-1");
    app = Fastify({ logger: false });
    app.decorate("authenticate", async (request: any) => {
        request.auth = { userId: "user-1" };
    });
    await app.register(linkedinAccountsRoutes as any);
    await app.ready();
});

afterEach(async () => {
    await app.close();
    vi.unstubAllGlobals();
});

describe("POST /api/v1/linkedin-accounts/verify-salesnav", () => {
    it("verifies an active account whose Unipile payload lists sales_navigator", async () => {
        mocks.queryOne.mockResolvedValue(storedAccount());
        mocks.unipileFetch.mockResolvedValue(unipileAccount(["sales_navigator"]));

        const { status, body } = await verify();

        expect(status).toBe(200);
        expect(mocks.unipileFetch).toHaveBeenCalledWith(`/api/v1/accounts/${UNIPILE_ACCOUNT_ID}`);
        expect(mocks.userCanAccessWorkspace).toHaveBeenCalledWith("user-1", WORKSPACE_ID);
        expect(body).toEqual({
            success: true,
            data: {
                verified: true,
                has_sales_nav_access: true,
                linkedin_account_type: "sales_navigator",
                source: "unipile",
                account_id: UNIPILE_ACCOUNT_ID,
            },
        });
    });

    it("verifies an account that holds both Recruiter and Sales Navigator", async () => {
        mocks.queryOne.mockResolvedValue(storedAccount());
        mocks.unipileFetch.mockResolvedValue(unipileAccount(["sales_navigator", "recruiter"]));

        const { body } = await verify();

        // Stored type is recruiter (it wins), but the Sales Navigator seat is real.
        expect(body.data).toMatchObject({ verified: true, linkedin_account_type: "recruiter", source: "unipile" });
    });

    it("does not verify an active account with no Sales Navigator seat", async () => {
        mocks.queryOne.mockResolvedValue(storedAccount());
        mocks.unipileFetch.mockResolvedValue(unipileAccount([]));

        const { body } = await verify();

        expect(body.data).toMatchObject({ verified: false, linkedin_account_type: "classic", source: "unipile" });
    });

    it("does not verify a Sales Navigator account that is not active", async () => {
        mocks.queryOne.mockResolvedValue(storedAccount({ status: "disconnected" }));
        mocks.unipileFetch.mockResolvedValue(unipileAccount(["sales_navigator"]));

        const { body } = await verify();

        expect(body.data).toMatchObject({ verified: false, linkedin_account_type: "sales_navigator" });
    });

    it("falls back to the stored account type when Unipile is unreachable", async () => {
        mocks.queryOne.mockResolvedValue(storedAccount({ linkedin_account_type: "sales_navigator" }));
        mocks.unipileFetch.mockRejectedValue(new Error("Unipile 503"));

        const { status, body } = await verify();

        expect(status).toBe(200);
        expect(body.data).toMatchObject({ verified: true, linkedin_account_type: "sales_navigator", source: "stored" });
    });

    it("returns 404 for an unknown account", async () => {
        mocks.queryOne.mockResolvedValue(null);

        const { status, body } = await verify();

        expect(status).toBe(404);
        expect(body).toEqual({ success: false, error: "Account not found" });
        expect(mocks.unipileFetch).not.toHaveBeenCalled();
    });

    it("returns the same 404 and makes no Unipile call for another tenant's account", async () => {
        mocks.queryOne.mockResolvedValue(storedAccount());
        mocks.userCanAccessWorkspace.mockResolvedValue(false);

        const { status, body } = await verify();

        expect(status).toBe(404);
        expect(body).toEqual({ success: false, error: "Account not found" });
        expect(mocks.unipileFetch).not.toHaveBeenCalled();
    });
});

describe("DELETE /api/v1/linkedin-accounts", () => {
    it("pauses referencing campaigns without writing the non-existent end_date column", async () => {
        const internalId = "6fbf2d19-0000-4000-8000-000000000001";
        mocks.queryOne.mockResolvedValue(storedAccount({ id: internalId }));
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM campaigns")) return [{ id: "campaign-1" }, { id: "campaign-2" }];
            if (sql.includes("FROM linkedin_accounts")) return [{ id: internalId, workspace_id: "ws-1", account_id: UNIPILE_ACCOUNT_ID }];
            return [];
        });
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => "" }));

        const res = await app.inject({
            method: "DELETE",
            url: "/api/v1/linkedin-accounts",
            payload: { account_id: UNIPILE_ACCOUNT_ID },
        });

        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ success: true, paused_campaigns_count: 2 });
        const pauseSql = mocks.execute.mock.calls.map(([sql]) => String(sql)).filter((sql) => sql.startsWith("UPDATE campaigns"));
        expect(pauseSql).toHaveLength(2);
        for (const sql of pauseSql) {
            expect(sql).toContain("status = ?");
            expect(sql).not.toContain("end_date");
        }
        // the row is never deleted: it is marked removed and keeps its id
        const removeSql = mocks.execute.mock.calls.find(([sql]) => String(sql).includes("UPDATE linkedin_accounts SET status = 'removed'"));
        expect(removeSql).toBeTruthy();
        expect(removeSql![1]).toEqual(["user_remove", internalId]);
        expect(mocks.execute.mock.calls.some(([sql]) => /DELETE FROM linkedin_accounts WHERE id = \?$/.test(String(sql)))).toBe(false);
    });
});

describe("connecting a LinkedIn account as a team member", () => {
    const hosted = (extra: Record<string, unknown> = {}) => {
        const fetchMock = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ url: "https://link.example/auth", ...extra }) }));
        vi.stubGlobal("fetch", fetchMock);
        return fetchMock;
    };
    const start = (path = "generate-auth-link") => app.inject({ method: "POST", url: `/api/v1/linkedin-accounts/${path}`, payload: { workspace_id: WORKSPACE_ID } });

    it("lets a member who is not the workspace owner start a connection (the app calls generate-auth-link), naming the person and the workspace", async () => {
        const fetchMock = hosted();
        const res = await start();
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ success: true, url: "https://link.example/auth" });
        expect(mocks.userCanAccessWorkspace).toHaveBeenCalledWith("user-1", WORKSPACE_ID);
        // the owner check is gone: no query asks who owns the workspace
        expect(mocks.queryOne).not.toHaveBeenCalled();
        const payload = JSON.parse((fetchMock.mock.calls[0] as any)[1].body);
        expect(payload.name).toBe(`user-1|${WORKSPACE_ID}`);
    });

    it("refuses someone who has no access to the workspace, and never calls the provider", async () => {
        const fetchMock = hosted();
        mocks.userCanAccessWorkspace.mockResolvedValue(false);
        const res = await start();
        expect(res.statusCode).toBe(403);
        expect(res.json().error).toBe("Workspace not found or access denied");
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("applies the seat rules: a person without a seat, or past the seat's limit, is refused with the seat message", async () => {
        const fetchMock = hosted();
        mocks.checkConnectAllowed.mockResolvedValue({ ok: false, status: 403, code: "seat_required", message: "You need a seat to connect an account." });
        const res = await start();
        expect(res.statusCode).toBe(403);
        expect(res.json().error).toEqual({ code: "seat_required", message: "You need a seat to connect an account." });
        expect(mocks.checkConnectAllowed).toHaveBeenCalledWith("user-1", "org-1", "linkedin");
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("auth-link and generate-auth-link are the same handler", async () => {
        hosted();
        expect((await start("auth-link")).statusCode).toBe(200);
        mocks.userCanAccessWorkspace.mockResolvedValue(false);
        expect((await start("auth-link")).statusCode).toBe(403);
    });
});

describe("POST /api/v1/linkedin-accounts/reconnect-link", () => {
    const reconnect = () => app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/reconnect-link", payload: { account_id: "6fbf2d19-0000-4000-8000-000000000001" } });
    const stored = (over: Record<string, unknown>) => ({ id: "6fbf2d19-0000-4000-8000-000000000001", unipile_account_id: UNIPILE_ACCOUNT_ID, workspace_id: WORKSPACE_ID, owner_user_id: "owner-1", user_id: "user-1", ...over });

    it("lets the person who connected the account reconnect it even though they do not own the workspace", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ url: "https://link.example/re" }) })));
        mocks.queryOne.mockResolvedValue(stored({}));
        const res = await reconnect();
        expect(res.statusCode).toBe(200);
        expect(res.json().url).toBe("https://link.example/re");
    });

    it("lets the workspace owner reconnect a teammate's account", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ url: "https://link.example/re" }) })));
        mocks.queryOne.mockResolvedValue(stored({ owner_user_id: "user-1", user_id: "someone-else" }));
        expect((await reconnect()).statusCode).toBe(200);
    });

    it("answers 404 for a teammate's account when the caller is neither its owner nor the workspace owner", async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        mocks.queryOne.mockResolvedValue(stored({ user_id: "someone-else" }));
        expect((await reconnect()).statusCode).toBe(404);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
