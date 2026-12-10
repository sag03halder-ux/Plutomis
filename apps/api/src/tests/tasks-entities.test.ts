/** Resolvers and labels for task, post and proposal, and the project key rule. DB is mocked. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));

import { assertEntitiesInWorkspace, hasEntityResolver } from "../lib/entity-resolvers.js";
import "../lib/task-entity-resolvers.js";
import { describeEntities, entityHref } from "../lib/entity-labels.js";
import { deriveProjectKey } from "../services/tasks.service.js";

const WS = "ws-1";
beforeEach(() => {
    mocks.query.mockReset().mockResolvedValue([]);
});

describe("resolvers for task, post and proposal", () => {
    it("are registered", () => {
        for (const t of ["task", "post", "proposal"] as const) expect(hasEntityResolver(t)).toBe(true);
    });

    it("look ids up in their own table with the workspace id, and tasks skip soft deleted rows", async () => {
        mocks.query.mockImplementation(async (sql: string, params: any[]) => (params[0] === WS ? params.slice(1).map((id: string) => ({ id })) : []));
        await assertEntitiesInWorkspace(WS, [{ type: "task", id: "t1" }, { type: "post", id: "p1" }, { type: "proposal", id: "r1" }]);
        const sqls = mocks.query.mock.calls.map((c) => c[0] as string);
        expect(sqls.find((s) => s.includes("FROM tasks"))).toContain("deleted_at IS NULL");
        expect(sqls.some((s) => s.includes("FROM generated_posts WHERE workspace_id = ?"))).toBe(true);
        expect(sqls.some((s) => s.includes("FROM agent_proposals WHERE workspace_id = ?"))).toBe(true);
        await expect(assertEntitiesInWorkspace("ws-2", [{ type: "post", id: "p1" }])).rejects.toMatchObject({ code: "foreign_entity" });
    });

    it("fail closed, not with a database error, while the table is missing", async () => {
        mocks.query.mockRejectedValue(Object.assign(new Error("no table"), { code: "ER_NO_SUCH_TABLE", errno: 1146 }));
        await expect(assertEntitiesInWorkspace(WS, [{ type: "task", id: "t1" }])).rejects.toMatchObject({ code: "foreign_entity" });
        mocks.query.mockRejectedValue(new Error("connection lost"));
        await expect(assertEntitiesInWorkspace(WS, [{ type: "task", id: "t1" }])).rejects.toThrow("connection lost");
    });
});

describe("labels and hrefs come from the database", () => {
    it("describes found ids, and answers Unavailable for missing or foreign ones", async () => {
        mocks.query.mockImplementation(async (sql: string, params: any[]) => {
            if (sql.includes("FROM leads")) return params[0] === WS ? [{ id: "lead-1", name: "Anna Schmidt" }] : [];
            if (sql.includes("FROM tasks t")) return [{ id: "task-1", number: 12, title: "Send report", project_key: "ACM" }];
            return [];
        });
        const out = await describeEntities(WS, [
            { type: "lead", id: "lead-1" },
            { type: "lead", id: "lead-of-someone-else" },
            { type: "task", id: "task-1" },
            { type: "campaign", id: "gone" },
            { type: "user", id: "who" },
        ]);
        expect(out[0]).toEqual({ type: "lead", id: "lead-1", label: "Anna Schmidt", href: "/leads?lead=lead-1" });
        expect(out[1]).toEqual({ type: "lead", id: "lead-of-someone-else", label: "Unavailable", href: null });
        expect(out[2]).toEqual({ type: "task", id: "task-1", label: "ACM-12 Send report", href: "/tasks?task=task-1" });
        expect(out[3].label).toBe("Unavailable");
        expect(out[4].href).toBeNull();
        expect(entityHref("campaign", "c 1")).toBe("/campaigndetails?id=c%201");
    });
});

describe("project key from a name", () => {
    it.each([
        ["Acme Corp Launch", "ACL"],
        ["Onboarding", "ONB"],
        ["Q4 Plan", "QP"],
        ["a", "APR"],
        ["123", "PRJ"],
        ["Very Long Project Name Here Okay Fine", "VLPNHO"],
    ])("%s -> %s", (name, key) => {
        expect(deriveProjectKey(name)).toBe(key);
        expect(key).toMatch(/^[A-Z]{2,6}$/);
    });
});
