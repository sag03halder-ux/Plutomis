/**
 * Per-organization workspace limit (docs/nov-security-gaps.md, D1). Off by default. Mocked database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn() }));

import { WORKSPACE_LIMIT_FALLBACKS, workspaceLimitEnforced, workspaceLimitFor } from "../lib/workspace-limit.js";
import { OrgError, workspaceCreationRule } from "../services/org.service.js";

describe("workspace-limit env parsing", () => {
    it("is off unless WORKSPACE_LIMIT_ENFORCED is exactly true", () => {
        expect(workspaceLimitEnforced({})).toBe(false);
        expect(workspaceLimitEnforced({ WORKSPACE_LIMIT_ENFORCED: "false" })).toBe(false);
        expect(workspaceLimitEnforced({ WORKSPACE_LIMIT_ENFORCED: "1" })).toBe(false);
        expect(workspaceLimitEnforced({ WORKSPACE_LIMIT_ENFORCED: "true" })).toBe(true);
        expect(workspaceLimitEnforced({ WORKSPACE_LIMIT_ENFORCED: " TRUE " })).toBe(true);
    });
    it("uses per-plan defaults, reads overrides, and falls back on nonsense", () => {
        expect(workspaceLimitFor(false, {})).toBe(WORKSPACE_LIMIT_FALLBACKS.default);
        expect(workspaceLimitFor(true, {})).toBe(WORKSPACE_LIMIT_FALLBACKS.whitelabel);
        expect(workspaceLimitFor(false, { WORKSPACE_LIMIT_DEFAULT: "7" })).toBe(7);
        expect(workspaceLimitFor(true, { WORKSPACE_LIMIT_WHITELABEL: "100" })).toBe(100);
        for (const bad of ["abc", "0", "-2", "1.5", ""]) expect(workspaceLimitFor(false, { WORKSPACE_LIMIT_DEFAULT: bad })).toBe(WORKSPACE_LIMIT_FALLBACKS.default);
    });
});

/** A user who is the owner of org-1 (plan and kind given), with `count` workspaces already in it. */
function world(opts: { plan?: string; kind?: string; role?: string; count: number }) {
    mocks.queryOne.mockImplementation(async (raw: string, p: any[] = []) => {
        const sql = raw.replace(/\s+/g, " ");
        if (/SELECT organizationId FROM member WHERE userId/.test(sql)) return { organizationId: "org-1" };
        if (/FROM member WHERE organizationId = \? AND userId = \?/.test(sql)) return { role: opts.role ?? "owner", organizationId: "org-1" };
        if (/JOIN member m ON m.organizationId = o.id/.test(sql)) {
            return { id: "org-1", name: "Acme", slug: opts.kind === "shared" ? "shared" : "acme", kind: opts.kind ?? "dedicated", plan: opts.plan ?? "free", owner_user_id: "u-owner", billing_owner_user_id: "u-owner", role: opts.role ?? "owner" };
        }
        if (/COUNT\(\*\) AS n FROM workspaces/.test(sql)) {
            world.lastCount = { sql, params: p };
            return { n: opts.count };
        }
        return null;
    });
}
world.lastCount = null as null | { sql: string; params: any[] };

describe("workspaceCreationRule with the limit", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        delete process.env.WORKSPACE_LIMIT_ENFORCED;
        delete process.env.WORKSPACE_LIMIT_DEFAULT;
        delete process.env.WORKSPACE_LIMIT_WHITELABEL;
    });
    afterEach(() => {
        delete process.env.WORKSPACE_LIMIT_ENFORCED;
    });

    it("default OFF: nobody is blocked, however many workspaces, and no count query is made", async () => {
        world({ count: 500 });
        await expect(workspaceCreationRule("u-owner")).resolves.toEqual({ orgId: "org-1" });
        expect(world.lastCount).toBeNull();
    });

    it("enforced: below the limit passes, at the limit gives 409 workspace_limit with the limit and count in the body", async () => {
        process.env.WORKSPACE_LIMIT_ENFORCED = "true";
        process.env.WORKSPACE_LIMIT_DEFAULT = "3";
        world({ count: 2 });
        await expect(workspaceCreationRule("u-owner")).resolves.toEqual({ orgId: "org-1" });
        world({ count: 3 });
        const err: any = await workspaceCreationRule("u-owner").catch((e) => e);
        expect(err).toBeInstanceOf(OrgError);
        expect(err.status).toBe(409);
        expect(err.body()).toEqual({ success: false, error: { code: "workspace_limit", message: expect.stringContaining("limit of 3"), limit: 3, current: 3 } });
    });

    it("a white label organization uses the white label limit", async () => {
        process.env.WORKSPACE_LIMIT_ENFORCED = "true";
        process.env.WORKSPACE_LIMIT_DEFAULT = "3";
        process.env.WORKSPACE_LIMIT_WHITELABEL = "10";
        world({ plan: "whitelabel", count: 9 });
        await expect(workspaceCreationRule("u-owner")).resolves.toEqual({ orgId: "org-1" });
        world({ plan: "whitelabel", count: 10 });
        expect(((await workspaceCreationRule("u-owner").catch((e) => e)) as any).body().error.limit).toBe(10);
    });

    it("the shared legacy org counts the person's own workspaces, never the whole org of unrelated customers", async () => {
        process.env.WORKSPACE_LIMIT_ENFORCED = "true";
        world({ kind: "shared", role: "admin", count: 1 });
        await workspaceCreationRule("u-owner");
        expect(world.lastCount!.sql).toMatch(/owner_user_id = \?/);
        expect(world.lastCount!.params).toEqual(["org-1", "u-owner"]);
    });

    it("a member still gets the 403 role error first, not the limit", async () => {
        process.env.WORKSPACE_LIMIT_ENFORCED = "true";
        world({ role: "member", count: 99 });
        const err: any = await workspaceCreationRule("u-owner").catch((e) => e);
        expect(err.status).toBe(403);
        expect(err.code).toBe("workspace_create_forbidden");
    });
});
