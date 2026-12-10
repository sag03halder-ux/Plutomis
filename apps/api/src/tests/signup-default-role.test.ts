/**
 * Tests for the post-signup databaseHook (databaseHooks.user.create.after).
 *
 * Locks in the role assignment rule:
 *   - When SHARED_DEFAULT_ORG_ID is set + org exists: direct signup joins as
 *     'admin' (no invite token needed).
 *   - When SHARED_DEFAULT_ORG_ID is not set: signup creates a per-user org
 *     and joins as 'owner'.
 *
 * We access the hook via `auth.options.databaseHooks.user.create.after`
 * (the Better Auth config object exposes the registered hooks) and invoke
 * it with mocked @plutomis/db dependencies.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    execute: vi.fn(),
    queryOne: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({
    execute: mocks.execute,
    queryOne: mocks.queryOne,
    // shaped like a mysql2 pool so Better Auth can build its adapter without a live database
    getPool: vi.fn(() => ({ getConnection: vi.fn(), query: vi.fn(), end: vi.fn() })),
}));

// The Expo plugin is not needed to exercise the signup hook (and is not installed in every checkout).
vi.mock("@better-auth/expo", () => ({ expo: () => ({ id: "expo" }) }));

// Default: PostHog is disabled so the analytics path is a no-op.
vi.stubEnv("POSTHOG_ENABLED", "false");
vi.stubEnv("POSTHOG_PROJECT_API_KEY", "");

import { auth } from "../auth/better-auth.js";

const SHARED_ORG_ID = "shared-org-default-id-001";

async function getSignupHook(): Promise<(user: any) => Promise<void>> {
    const hooks = (auth as any).options?.databaseHooks;
    if (!hooks?.user?.create?.after) {
        throw new Error("signup hook not registered on auth.options.databaseHooks");
    }
    return hooks.user.create.after;
}

async function callSignupHook(user: any) {
    const hook = await getSignupHook();
    // The hook tries to use PostHog if enabled; stub it to no-op to keep the test focused.
    // (Stubbing POSTHOG_ENABLED above already short-circuits the analytics block.)
    await hook(user);
}

describe("post-signup hook — shared org default role", () => {
    beforeEach(() => {
        mocks.execute.mockReset();
        mocks.execute.mockResolvedValue(undefined);
        mocks.queryOne.mockReset();
    });

    it("direct signup with SHARED_DEFAULT_ORG_ID set joins shared org as 'admin'", async () => {
        vi.stubEnv("SHARED_DEFAULT_ORG_ID", SHARED_ORG_ID);
        // The shared org exists
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("SELECT id FROM organizations WHERE id = ?")) {
                return { id: SHARED_ORG_ID };
            }
            // No pre-existing user_profile
            if (sql.includes("FROM user_profiles")) {
                return null;
            }
            return null;
        });

        const newUser = {
            id: "user-new-1",
            email: "newuser@example.com",
            name: "New User",
            emailVerified: false,
        };

        await callSignupHook(newUser);

        // Find the INSERT into member for the shared org path.
        const memberInserts = mocks.execute.mock.calls
            .map(([sql, params]) => ({ sql, params }))
            .filter(({ sql }) => sql.includes("INSERT INTO member"));

        expect(memberInserts.length).toBe(1);
        const memberInsert = memberInserts[0];

        // The shared org member row must use role='admin', invitedBy=NULL.
        expect(memberInsert.sql).toContain("'admin'");
        expect(memberInsert.sql).not.toContain("'member'");
        expect(memberInsert.sql).not.toContain("'owner'");
        expect(memberInsert.sql).toContain("invitedBy");
        // Bind params: id, organizationId, userId, role, invitedBy, createdAt, updatedAt
        // role and invitedBy are inline literals, so params should be: id, orgId, userId
        expect(memberInsert.params).toEqual([
            expect.any(String), // memberId (UUID)
            SHARED_ORG_ID,       // organizationId
            newUser.id,          // userId
        ]);

        // Should NOT create a new org (legacy per-user org path is skipped).
        const orgInserts = mocks.execute.mock.calls
            .map(([sql]) => sql)
            .filter((sql) => sql.includes("INSERT INTO organizations"));
        expect(orgInserts.length).toBe(0);

        // Should still create the user_profiles row (always, regardless of path).
        const profileInserts = mocks.execute.mock.calls
            .map(([sql]) => sql)
            .filter((sql) => sql.includes("INSERT INTO user_profiles"));
        expect(profileInserts.length).toBe(1);

        // the shared-org default workspace also gets its owner row in workspace_members
        expect(mocks.execute.mock.calls.some(([sql]) => sql.includes("INSERT INTO workspace_members"))).toBe(true);
    });

    it("direct signup WITHOUT SHARED_DEFAULT_ORG_ID creates per-user org and joins as 'owner'", async () => {
        vi.stubEnv("SHARED_DEFAULT_ORG_ID", "");
        vi.unstubAllEnvs(); // ensure clean
        vi.stubEnv("SHARED_DEFAULT_ORG_ID", "");
        // No existing profile
        mocks.queryOne.mockResolvedValue(null);

        const newUser = {
            id: "user-new-2",
            email: "newuser2@example.com",
            name: "New User Two",
            emailVerified: false,
        };

        await callSignupHook(newUser);

        // Should create an org
        const orgInserts = mocks.execute.mock.calls
            .map(([sql]) => sql)
            .filter((sql) => sql.includes("INSERT INTO organizations"));
        expect(orgInserts.length).toBe(1);

        // Should create a member row with role='owner'
        const memberInserts = mocks.execute.mock.calls
            .map(([sql, params]) => ({ sql, params }))
            .filter(({ sql }) => sql.includes("INSERT INTO member"));
        expect(memberInserts.length).toBe(1);
        expect(memberInserts[0].sql).toContain("'owner'");

        // docs/org-subscriptions.md R1: a personal org, the user is its owner AND its billing owner, Plutomis branding
        const orgInsert = mocks.execute.mock.calls.find(([sql]) => sql.includes("INSERT INTO organizations"))!;
        expect(orgInsert[0]).toContain("'personal'");
        expect(orgInsert[0]).toContain("billing_owner_user_id");
        expect(orgInsert[0]).toContain("'Plutomis'");
        expect(orgInsert[1]).toEqual([expect.any(String), "New User Two's Organization", "org-user-new-2", "user-new-2", "user-new-2"]);

        // the default workspace lives in that org and its creator is recorded as the owner in workspace_members
        const wsInsert = mocks.execute.mock.calls.find(([sql]) => sql.includes("INSERT INTO workspaces"))!;
        expect(wsInsert[1][2]).toBe("user-new-2");
        const wmInsert = mocks.execute.mock.calls.find(([sql]) => sql.includes("INSERT INTO workspace_members"))!;
        expect(wmInsert[1]).toEqual([wsInsert[1][0], "user-new-2"]);
        expect(wmInsert[0]).toContain("'owner'");
    });

    it("two direct signups get two different orgs (no shared org any more)", async () => {
        vi.unstubAllEnvs();
        vi.stubEnv("SHARED_DEFAULT_ORG_ID", "");
        mocks.queryOne.mockResolvedValue(null);
        await callSignupHook({ id: "user-a", email: "a@example.com", name: "A", emailVerified: false });
        await callSignupHook({ id: "user-b", email: "b@example.com", name: "B", emailVerified: false });
        const orgs = mocks.execute.mock.calls.filter(([sql]) => sql.includes("INSERT INTO organizations"));
        expect(orgs.length).toBe(2);
        expect(orgs[0][1][0]).not.toBe(orgs[1][1][0]);
        expect(orgs[0][1][2]).not.toBe(orgs[1][1][2]);
    });

    it("an older database without migration 97 still gets its org (insert falls back to the columns it has)", async () => {
        vi.unstubAllEnvs();
        vi.stubEnv("SHARED_DEFAULT_ORG_ID", "");
        mocks.queryOne.mockResolvedValue(null);
        mocks.execute.mockImplementation(async (sql: string) => {
            if (sql.includes("INSERT INTO organizations") && sql.includes("billing_owner_user_id")) {
                throw Object.assign(new Error("Unknown column 'kind'"), { errno: 1054, code: "ER_BAD_FIELD_ERROR" });
            }
            return undefined;
        });
        await callSignupHook({ id: "user-old", email: "old@example.com", name: "Old", emailVerified: false });
        const orgInserts = mocks.execute.mock.calls.filter(([sql]) => sql.includes("INSERT INTO organizations"));
        expect(orgInserts.length).toBe(2);
        expect(orgInserts[1][0]).not.toContain("billing_owner_user_id");
        expect(mocks.execute.mock.calls.some(([sql]) => sql.includes("INSERT INTO member"))).toBe(true);
    });

    it("a missing workspace_members table (migration 34) does not break signup", async () => {
        vi.unstubAllEnvs();
        vi.stubEnv("SHARED_DEFAULT_ORG_ID", "");
        mocks.queryOne.mockResolvedValue(null);
        mocks.execute.mockImplementation(async (sql: string) => {
            if (sql.includes("INSERT INTO workspace_members")) throw Object.assign(new Error("no table"), { errno: 1146, code: "ER_NO_SUCH_TABLE" });
            return undefined;
        });
        await expect(callSignupHook({ id: "user-nt", email: "nt@example.com", name: "NT", emailVerified: false })).resolves.toBeUndefined();
        expect(mocks.execute.mock.calls.some(([sql]) => sql.includes("INSERT INTO user_profiles"))).toBe(true);
    });

    it("returning user (existing profile) gets linked but no new member row created", async () => {
        vi.stubEnv("SHARED_DEFAULT_ORG_ID", SHARED_ORG_ID);
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM user_profiles")) {
                return { id: "profile-existing", role: "member" };
            }
            return null;
        });

        const newUser = {
            id: "user-existing-1",
            email: "existing@example.com",
            name: "Existing User",
            emailVerified: false,
        };

        await callSignupHook(newUser);

        // Should UPDATE user_profiles (link auth_user_id), not INSERT a new member row.
        const updates = mocks.execute.mock.calls
            .map(([sql]) => sql)
            .filter((sql) => sql.startsWith("UPDATE user_profiles"));
        expect(updates.length).toBe(1);

        const memberInserts = mocks.execute.mock.calls
            .map(([sql]) => sql)
            .filter((sql) => sql.includes("INSERT INTO member"));
        expect(memberInserts.length).toBe(0);
    });
});