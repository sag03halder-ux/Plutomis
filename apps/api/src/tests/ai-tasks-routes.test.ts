import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ start: vi.fn(), latest: vi.fn(), get: vi.fn(), dismiss: vi.fn(), compile: vi.fn(), fill: vi.fn() }));
vi.mock("@plutomis/db", () => ({ execute: vi.fn(), queryOne: vi.fn(), query: vi.fn() }));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async (req: any) => { req.workspace = { id: "w1", role: String(req.headers["x-role"] ?? "owner") }; } }));
vi.mock("../services/ai-tasks/ai-tasks.service.js", () => ({ startTask: mocks.start, latestTask: mocks.latest, getTask: mocks.get, dismissTask: mocks.dismiss }));
vi.mock("../services/playbooks/compile.service.js", () => ({ compileFromSops: mocks.compile }));
vi.mock("../services/brain-check/fill.service.js", () => ({ runFill: mocks.fill }));
vi.mock("../services/brain-check/sweep.js", () => ({ getBrainLlm: () => async () => "" }));

let app: any;
beforeAll(async () => {
    app = Fastify();
    app.decorateRequest("auth", null);
    app.decorate("authenticate", async (req: any, reply: any) => { if (!req.headers["x-user"]) return reply.code(401).send({ success: false }); req.auth = { userId: "u1" }; });
    await app.register((await import("../routes/ai-tasks/index.js")).default);
    await app.ready();
});
afterAll(async () => { await app?.close(); });
beforeEach(() => Object.values(mocks).forEach((m) => m.mockReset()));
const call = (method: string, url: string, payload?: any, role = "owner") => app.inject({ method, url, payload, headers: { "x-user": "u1", "x-role": role } });
const task = { id: "t1", kind: "playbooks.compile", status: "running" };

describe("ai-tasks routes", () => {
    it("every route needs a login", async () => {
        for (const [m, u] of [["POST", "/api/v1/ai-tasks"], ["GET", "/api/v1/ai-tasks/latest?kind=brain.fill"], ["GET", "/api/v1/ai-tasks/t1"], ["POST", "/api/v1/ai-tasks/t1/dismiss"]]) {
            expect((await app.inject({ method: m as any, url: u })).statusCode, `${m} ${u}`).toBe(401);
        }
        expect(mocks.start).not.toHaveBeenCalled();
    });
    it("starts a task with 202 and returns whether it was new", async () => {
        mocks.start.mockResolvedValue({ task, started: true });
        const res = await call("POST", "/api/v1/ai-tasks", { kind: "playbooks.compile" });
        expect(res.statusCode).toBe(202);
        expect(res.json().data).toEqual({ task, started: true });
        expect(mocks.start).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "w1", userId: "u1" }), "playbooks.compile", { force: undefined }, expect.any(Function));
    });
    it("a person who may not compile gets 403 and no task is created", async () => {
        const res = await call("POST", "/api/v1/ai-tasks", { kind: "playbooks.compile" }, "viewer");
        expect(res.statusCode).toBe(403);
        expect(mocks.start).not.toHaveBeenCalled();
    });
    it("a viewer cannot start the Brain fill either", async () => {
        const res = await call("POST", "/api/v1/ai-tasks", { kind: "brain.fill", params: { force: true } }, "viewer");
        expect(res.statusCode).toBe(403);
        expect(mocks.start).not.toHaveBeenCalled();
    });
    it("rejects an unknown kind and unknown params", async () => {
        expect((await call("POST", "/api/v1/ai-tasks", { kind: "drop.table" })).statusCode).toBe(400);
        expect((await call("POST", "/api/v1/ai-tasks", { kind: "brain.fill", params: { evil: 1 } })).statusCode).toBe(400);
        expect((await call("GET", "/api/v1/ai-tasks/latest?kind=nope")).statusCode).toBe(400);
        expect(mocks.start).not.toHaveBeenCalled();
    });
    it("the runner calls the real service with the stage reporter", async () => {
        mocks.compile.mockResolvedValue({ created: 2, playbook: { id: "p1", name: "Compiled", rules: [1, 2, 3] }, docs: [] });
        mocks.start.mockImplementation(async (_ctx: any, _kind: string, _p: any, runner: any) => { const out = await runner(async () => undefined); return { task: { ...task, out }, started: true }; });
        const res = await call("POST", "/api/v1/ai-tasks", { kind: "playbooks.compile" });
        expect(mocks.compile).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "w1" }), expect.objectContaining({ onStage: expect.any(Function) }));
        expect(res.json().data.task.out.playbook).toEqual({ id: "p1", name: "Compiled" });
    });
    it("reads the latest task of a kind (or null), one task by id (404 when missing), and dismisses", async () => {
        mocks.latest.mockResolvedValueOnce(task).mockResolvedValueOnce(null);
        expect((await call("GET", "/api/v1/ai-tasks/latest?kind=brain.fill")).json().data.task).toEqual(task);
        expect((await call("GET", "/api/v1/ai-tasks/latest?kind=brain.fill")).json().data.task).toBeNull();
        mocks.get.mockResolvedValueOnce(task).mockResolvedValueOnce(null);
        expect((await call("GET", "/api/v1/ai-tasks/t1")).statusCode).toBe(200);
        expect((await call("GET", "/api/v1/ai-tasks/nope")).statusCode).toBe(404);
        expect((await call("POST", "/api/v1/ai-tasks/t1/dismiss")).json().data.dismissed).toBe(true);
        expect(mocks.dismiss).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "w1" }), "t1");
    });
    it("a missing table says which migration is needed", async () => {
        mocks.latest.mockRejectedValue(Object.assign(new Error("x"), { code: "ER_NO_SUCH_TABLE", errno: 1146 }));
        const res = await call("GET", "/api/v1/ai-tasks/latest?kind=brain.fill");
        expect(res.statusCode).toBe(503); expect(res.json().error.code).toBe("migration_missing");
    });
});
