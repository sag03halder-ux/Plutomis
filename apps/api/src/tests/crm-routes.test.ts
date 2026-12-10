/**
 * /api/v1/crm/*: every route that takes an id answers the same 404 for an id that is not in the workspace (the
 * database stand-in returns nothing for it), the role rules hold (viewer reads, member writes, owner/admin settings,
 * merge and backfill), sensitive property labels and malformed bodies are rejected with a 400 before any write.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), getConnection: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({ getConnection: mocks.getConnection }) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: "ws-1", role: request.headers["x-test-role"] ?? "owner" };
    },
}));

import crmRoutes from "../routes/crm/index.js";

const UUID = "11111111-1111-4111-8111-111111111111";

async function app() {
    const fastify: any = Fastify();
    fastify.decorate("authenticate", async (request: any) => {
        request.auth = { userId: "u-1" };
    });
    await fastify.register(crmRoutes);
    return fastify;
}

beforeEach(() => {
    mocks.query.mockReset().mockResolvedValue([]);
    mocks.queryOne.mockReset().mockImplementation(async (sql: string, params: any[]) => {
        if (sql.includes("FROM people WHERE id = ?") && params[0] === "p-1" && params[1] === "ws-1") return { id: "p-1", workspace_id: "ws-1", merged_into: null, hidden: 0, full_name: "Jane", company_id: null };
        return null;
    });
    mocks.execute.mockReset().mockResolvedValue({ affectedRows: 0 });
    const conn = { query: vi.fn().mockResolvedValue([[], []]), beginTransaction: vi.fn().mockResolvedValue(undefined), commit: vi.fn().mockResolvedValue(undefined), rollback: vi.fn().mockResolvedValue(undefined), release: vi.fn() };
    mocks.getConnection.mockReset().mockResolvedValue(conn);
});

const notFoundRoutes: [string, string, unknown?][] = [
    ["GET", `/api/v1/crm/people/${UUID}`],
    ["GET", `/api/v1/crm/people/${UUID}/timeline`],
    ["PATCH", `/api/v1/crm/people/${UUID}`, { headline: "x" }],
    ["POST", "/api/v1/crm/people/bulk-tag", { person_ids: [UUID], add_tag_ids: [UUID] }],
    ["POST", "/api/v1/crm/people/bulk-owner", { person_ids: [UUID], owner_user_id: null }],
    ["POST", "/api/v1/crm/people/list", { filters: { company_id: UUID } }],
    ["POST", "/api/v1/crm/people/list", { filters: { tag_ids: [UUID] } }],
    ["POST", "/api/v1/crm/people/list", { filters: { owner: "stranger" } }],
    ["POST", "/api/v1/crm/people/list", { filters: { properties: [{ definition_id: UUID, op: "is_empty" }] } }],
    ["POST", "/api/v1/crm/people/list", { view_id: UUID }],
    ["POST", "/api/v1/crm/people/list", { filters: { campaign_id: UUID } }],
    ["POST", "/api/v1/crm/companies/list", { view_id: UUID }],
    ["GET", `/api/v1/crm/companies/${UUID}`],
    ["PATCH", `/api/v1/crm/companies/${UUID}`, { name: "x" }],
    ["POST", "/api/v1/crm/merge/proposal", { survivor_id: UUID, merged_id: "22222222-2222-4222-8222-222222222222" }],
    ["POST", "/api/v1/crm/merge/apply", { survivor_id: UUID, merged_id: "22222222-2222-4222-8222-222222222222" }],
    ["POST", `/api/v1/crm/merge/${UUID}/undo`],
    ["PATCH", `/api/v1/crm/properties/${UUID}`, { label: "x" }],
    ["DELETE", `/api/v1/crm/properties/${UUID}`],
    ["PATCH", `/api/v1/crm/tags/${UUID}`, { name: "x" }],
    ["DELETE", `/api/v1/crm/tags/${UUID}`],
    ["PATCH", `/api/v1/crm/views/${UUID}`, { name: "x" }],
    ["DELETE", `/api/v1/crm/views/${UUID}`],
    ["PATCH", `/api/v1/crm/pipelines/${UUID}`, { name: "x" }],
    ["DELETE", `/api/v1/crm/pipelines/${UUID}`],
    ["POST", `/api/v1/crm/pipelines/${UUID}/stages`, { name: "x" }],
    ["POST", `/api/v1/crm/pipelines/${UUID}/stages/reorder`, { stage_ids: [UUID] }],
    ["PATCH", `/api/v1/crm/stages/${UUID}`, { name: "x" }],
    ["DELETE", `/api/v1/crm/stages/${UUID}`],
    ["POST", "/api/v1/crm/deals/list", { pipeline_id: UUID }],
    ["POST", "/api/v1/crm/deals/list", { person_id: UUID }],
    ["POST", "/api/v1/crm/deals/list", { company_id: UUID }],
    ["POST", "/api/v1/crm/deals", { title: "x", person_id: UUID }],
    ["POST", "/api/v1/crm/deals", { title: "x", company_id: UUID }],
    ["POST", "/api/v1/crm/deals", { title: "x", pipeline_id: UUID }],
    ["GET", `/api/v1/crm/deals/${UUID}`],
    ["PATCH", `/api/v1/crm/deals/${UUID}`, { title: "x" }],
    ["DELETE", `/api/v1/crm/deals/${UUID}`],
    ["POST", `/api/v1/crm/deals/${UUID}/move`, { stage_id: UUID }],
    // ids inside the body of a record that does exist (person p-1): another workspace's owner, company, tag, property
    ["PATCH", "/api/v1/crm/people/p-1", { owner_user_id: "stranger" }],
    ["PATCH", "/api/v1/crm/people/p-1", { company_id: UUID }],
    ["PATCH", "/api/v1/crm/people/p-1", { tag_ids: [UUID] }],
    ["PATCH", "/api/v1/crm/people/p-1", { properties: { [UUID]: "x" } }],
];

describe("foreign and missing ids", () => {
    it.each(notFoundRoutes)("%s %s answers 404 not_found", async (method, url, payload) => {
        const f = await app();
        const res = await f.inject({ method, url, payload: payload as any });
        expect(res.statusCode, res.body).toBe(404);
        expect(res.json()).toMatchObject({ success: false, error: { code: "not_found" } });
        // nothing was written for the unknown id
        const writes = mocks.execute.mock.calls.filter(([sql]) => /^\s*(UPDATE|DELETE|INSERT)/i.test(sql) && !/INTO pipelines|INTO pipeline_stages/.test(sql));
        expect(writes).toEqual([]);
    });

    it("a missing person and a person of another workspace give the identical body", async () => {
        const f = await app();
        const missing = await f.inject({ method: "GET", url: "/api/v1/crm/people/nope" });
        const foreign = await f.inject({ method: "GET", url: `/api/v1/crm/people/${UUID}` });
        expect(missing.statusCode).toBe(404);
        expect(missing.json()).toEqual(foreign.json());
    });
});

describe("roles", () => {
    it.each([
        ["viewer", "PATCH", "/api/v1/crm/people/p-1", { headline: "x" }],
        ["viewer", "POST", "/api/v1/crm/deals", { title: "x" }],
        ["viewer", "POST", "/api/v1/crm/tags", { name: "x" }],
        ["viewer", "POST", "/api/v1/crm/people/bulk-tag", { person_ids: ["p-1"] }],
        ["viewer", "POST", "/api/v1/crm/people/bulk-owner", { person_ids: ["p-1"], owner_user_id: null }],
        ["member", "POST", "/api/v1/crm/properties", { object_type: "person", label: "Score", data_type: "number" }],
        ["member", "DELETE", `/api/v1/crm/properties/${UUID}`],
        ["member", "POST", "/api/v1/crm/pipelines", { name: "x" }],
        ["member", "POST", "/api/v1/crm/merge/proposal", { survivor_id: UUID, merged_id: "2" }],
        ["member", "POST", "/api/v1/crm/merge/apply", { survivor_id: UUID, merged_id: "2" }],
        ["member", "POST", `/api/v1/crm/merge/${UUID}/undo`],
        ["member", "GET", "/api/v1/crm/merges"],
        ["member", "POST", "/api/v1/crm/backfill/start", { dry_run: true }],
        ["member", "GET", "/api/v1/crm/backfill/report"],
        ["viewer", "POST", "/api/v1/crm/backfill/start", { dry_run: true }],
    ])("%s cannot %s %s", async (role, method, url, payload) => {
        const f = await app();
        const res = await f.inject({ method: method as any, url, payload: payload as any, headers: { "x-test-role": role } });
        expect(res.statusCode, res.body).toBe(403);
        expect(res.json()).toMatchObject({ success: false, error: { code: "forbidden" } });
    });

    it("a viewer can read lists", async () => {
        const f = await app();
        const res = await f.inject({ method: "POST", url: "/api/v1/crm/people/list", payload: {}, headers: { "x-test-role": "viewer" } });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ success: true, data: { items: [], total: 0 } });
    });
});

describe("validation", () => {
    it("refuses a sensitive property label before anything is written", async () => {
        const f = await app();
        for (const label of ["Religion", "Political views", "Health condition", "Marital status"]) {
            const res = await f.inject({ method: "POST", url: "/api/v1/crm/properties", payload: { object_type: "person", label, data_type: "text" } });
            expect(res.statusCode, label).toBe(400);
            expect(res.json().error.code).toBe("sensitive_label");
        }
        const viaKey = await f.inject({ method: "POST", url: "/api/v1/crm/properties", payload: { object_type: "person", label: "Notes", key: "ethnicity", data_type: "text" } });
        expect(viaKey.json().error.code).toBe("sensitive_label");
        const viaOption = await f.inject({ method: "POST", url: "/api/v1/crm/properties", payload: { object_type: "person", label: "Segment", data_type: "select", options: [{ label: "Christian" }] } });
        expect(viaOption.json().error.code).toBe("sensitive_label");
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("rejects unknown fields and bad types with violations[]", async () => {
        const f = await app();
        const unknown = await f.inject({ method: "PATCH", url: "/api/v1/crm/people/p-1", payload: { workspace_id: "x", surprise: 1 } });
        expect(unknown.statusCode).toBe(400);
        expect(unknown.json().violations.length).toBeGreaterThan(0);
        const badType = await f.inject({ method: "POST", url: "/api/v1/crm/properties", payload: { object_type: "person", label: "x", data_type: "json" } });
        expect(badType.statusCode).toBe(400);
        const badCursor = await f.inject({ method: "POST", url: "/api/v1/crm/people/list", payload: { cursor: "%%%" } });
        expect(badCursor.statusCode).toBe(400);
    });

    it("rejects a property value of the wrong type for an existing person", async () => {
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM property_definitions WHERE workspace_id")) return [{ id: UUID, object_type: "person", key: "score", label: "Score", data_type: "number", is_multi: 0, is_system: 0, agent_writable: 0, sort: 1 }];
            return [];
        });
        const f = await app();
        const res = await f.inject({ method: "PATCH", url: "/api/v1/crm/people/p-1", payload: { properties: { [UUID]: "high" } } });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.message).toMatch(/Score: Expected a number/);
        expect(mocks.execute.mock.calls.filter(([sql]) => /property_values/.test(sql))).toEqual([]);
    });
});
