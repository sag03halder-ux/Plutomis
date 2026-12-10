/**
 * /api/v1/recruit (mocked database, no LinkedIn): the flag (off is a 404 as if the routes did not exist and nothing is queried; status is never gated),
 * the envelope, validation answers 400 with violations before any query or write, a viewer cannot write, a job that is not in the workspace is the
 * shared 404, and the guard is asked to hide foreign references on every route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), hide: vi.fn(), search: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({}) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: "ws-1", role: request.headers["x-test-role"] ?? "owner" };
    },
}));
vi.mock("../lib/tenant-references.js", () => ({ hideForeignReferencesOnRoutes: mocks.hide, findForeignReference: async () => null, mismatchedWorkspaceIds: () => [] }));

import recruitRoutes from "../routes/recruit/index.js";
import { setRecruitGateway } from "../services/recruit/gateway.js";

const B = "/api/v1/recruit";
async function app() {
    const fastify: any = Fastify();
    fastify.decorate("authenticate", async (request: any) => {
        request.auth = { userId: "u-1" };
    });
    await fastify.register(recruitRoutes);
    return fastify;
}

const ROUTES: Array<[string, string]> = [
    ["GET", "/accounts"], ["GET", "/jobs"], ["POST", "/jobs"], ["GET", "/jobs/j1"], ["PATCH", "/jobs/j1"], ["DELETE", "/jobs/j1"], ["POST", "/jobs/j1/search"],
    ["GET", "/jobs/j1/candidates"], ["POST", "/jobs/j1/candidates"], ["POST", "/jobs/j1/candidates/bulk"], ["POST", "/jobs/j1/rescore"], ["POST", "/jobs/j1/linkedin/prepare"],
    ["POST", "/jobs/j1/linkedin/publish"], ["POST", "/jobs/j1/linkedin/close"], ["POST", "/jobs/j1/applicants/import"], ["GET", "/candidates/c1"], ["PATCH", "/candidates/c1"],
    ["POST", "/candidates/c1/refresh"], ["POST", "/candidates/c1/explain"], ["POST", "/candidates/c1/notes"], ["DELETE", "/candidates/c1/notes/n1"],
];

const OLD = { ...process.env };
beforeEach(() => {
    process.env.RECRUITER_SUITE = "on";
    mocks.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
    mocks.queryOne.mockReset().mockResolvedValue(null);
    mocks.query.mockReset().mockResolvedValue([]);
    mocks.search.mockReset();
    setRecruitGateway({ search: mocks.search } as any);
});
afterEach(() => {
    process.env = { ...OLD };
    setRecruitGateway(null);
});

describe("flag", () => {
    it("off (the default): every route is a 404 not_found and nothing is queried; status answers enabled false", async () => {
        delete process.env.RECRUITER_SUITE;
        const f = await app();
        for (const [method, url] of ROUTES) {
            const res = await f.inject({ method, url: `${B}${url}`, payload: method === "GET" || method === "DELETE" ? undefined : {} });
            expect(res.statusCode, `${method} ${url}`).toBe(404);
            expect(res.json()).toEqual({ success: false, error: { code: "not_found", message: "Not found" } });
        }
        expect(mocks.query).not.toHaveBeenCalled();
        expect(mocks.queryOne).not.toHaveBeenCalled();
        expect(mocks.execute).not.toHaveBeenCalled();
        expect((await f.inject({ method: "GET", url: `${B}/status` })).json()).toEqual({ success: true, data: { enabled: false } });
        expect(mocks.hide).toHaveBeenCalled();
    });
    it("on for listed workspaces only", async () => {
        process.env.RECRUITER_SUITE = "ws-9, ws-1";
        const f = await app();
        expect((await f.inject({ method: "GET", url: `${B}/status` })).json().data.enabled).toBe(true);
        expect((await f.inject({ method: "GET", url: `${B}/jobs` })).statusCode).toBe(200);
        process.env.RECRUITER_SUITE = "ws-9";
        expect((await f.inject({ method: "GET", url: `${B}/jobs` })).statusCode).toBe(404);
    });
});

describe("validation and roles", () => {
    it("rejects bad bodies with 400 and violations before any write", async () => {
        const f = await app();
        const bad: Array<[string, string, unknown]> = [
            ["POST", "/jobs", {}],
            ["POST", "/jobs", { title: "x", bogus: 1 }],
            ["POST", "/jobs", { title: "x", workplace: "moon" }],
            ["POST", "/jobs", { title: "x", min_years: 99 }],
            ["POST", "/jobs", { title: "x", locations: [{ id: "berlin" }] }],
            ["POST", "/jobs", { title: "x", salary_currency: "euro" }],
            ["POST", "/jobs", { title: "x", must_haves: Array.from({ length: 16 }, (_, i) => `m${i}`) }],
            ["PATCH", "/jobs/j1", {}],
            ["POST", "/jobs/j1/search", { criteria: { titles: ["x"], hack: 1 } }],
            ["POST", "/jobs/j1/search", { criteria: {}, api: "premium" }],
            ["POST", "/jobs/j1/candidates", { people: [] }],
            ["POST", "/jobs/j1/candidates", { people: Array.from({ length: 101 }, () => ({ id: "x" })) }],
            ["POST", "/jobs/j1/candidates/bulk", { ids: ["a"] }],
            ["POST", "/jobs/j1/candidates/bulk", { ids: [], stage: "hired" }],
            ["PATCH", "/candidates/c1", { stage: "fired" }],
            ["PATCH", "/candidates/c1", { stage: "rejected", rejection_reason: "rude" }],
            ["POST", "/candidates/c1/notes", { body: "  " }],
            ["POST", "/jobs/j1/linkedin/prepare", {}],
        ];
        for (const [method, url, payload] of bad) {
            const res = await f.inject({ method, url: `${B}${url}`, payload: payload as any });
            expect(res.statusCode, `${method} ${url} ${JSON.stringify(payload).slice(0, 80)}`).toBe(400);
            expect(res.json().success).toBe(false);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(mocks.search).not.toHaveBeenCalled();
        const q = await f.inject({ method: "GET", url: `${B}/jobs/j1/candidates?stage=nope` });
        expect(q.statusCode).toBe(400);
    });
    it("a viewer cannot write; a job of another workspace (or none) is the shared 404", async () => {
        const f = await app();
        const v = await f.inject({ method: "POST", url: `${B}/jobs`, payload: { title: "Engineer" }, headers: { "x-test-role": "viewer" } });
        expect(v.statusCode).toBe(403);
        expect(v.json().error.code).toBe("forbidden");
        expect(mocks.execute).not.toHaveBeenCalled();
        const missing = await f.inject({ method: "GET", url: `${B}/jobs/j1` });
        expect(missing.statusCode).toBe(404);
        expect(missing.json()).toEqual({ success: false, error: { code: "not_found", message: "Job not found" } });
        // every job lookup is scoped by the workspace from the verified request
        expect(mocks.queryOne.mock.calls.some(([sql, params]: any[]) => /FROM recruit_jobs WHERE id = \? AND workspace_id = \?/.test(sql) && params[1] === "ws-1")).toBe(true);
        const s = await f.inject({ method: "POST", url: `${B}/jobs/j1/search`, payload: { criteria: { titles: ["x"] } } });
        expect(s.statusCode).toBe(404);
        expect(mocks.search).not.toHaveBeenCalled();
    });
    it("lists jobs in the envelope", async () => {
        const f = await app();
        const res = await f.inject({ method: "GET", url: `${B}/jobs` });
        expect(res.json()).toEqual({ success: true, data: [] });
    });
});
