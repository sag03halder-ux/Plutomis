/** PUT /api/v1/message-templates/:id: updates must reach the database (they 500'd on an ISO date string). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute }));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async () => {} }));
vi.mock("../lib/posthog-capture.js", () => ({ captureMessageTemplateCreated: vi.fn() }));

describe("PUT /api/v1/message-templates/:id", () => {
    let app: any;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: "u1" }; });
        await app.register((await import("../routes/message-templates/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { await app?.close(); });
    beforeEach(() => {
        mocks.execute.mockReset();
        mocks.queryOne.mockReset();
        mocks.queryOne.mockResolvedValue({ id: "t1", workspace_id: "ws-1", name: "T", type: "sales", message: "m", subject: "Keep me", is_default: 0 });
    });

    const put = (payload: object) =>
        app.inject({ method: "PUT", url: "/api/v1/message-templates/t1", payload: { workspace_id: "ws-1", ...payload } });

    it("binds updated_at as a Date, not an ISO string", async () => {
        await put({ is_default: true });
        const [, params] = mocks.execute.mock.calls[0];
        expect(params[0]).toBeInstanceOf(Date);
    });

    it("sets is_default", async () => {
        await put({ is_default: true });
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toContain("is_default = ?");
        expect(params).toContain(true);
    });

    it("does not null the subject when it is not part of the update", async () => {
        await put({ name: "Renamed" });
        expect(mocks.execute.mock.calls[0][0]).not.toContain("subject");
    });

    it("still lets the subject be changed or cleared on purpose", async () => {
        await put({ subject: "New subject" });
        expect(mocks.execute.mock.calls[0][0]).toContain("subject = ?");
        mocks.execute.mockClear();
        await put({ subject: null });
        expect(mocks.execute.mock.calls[0][0]).toContain("subject = ?");
    });
});
