import { describe, it, expect } from "vitest";
import Fastify from "fastify";
import { verifyWorkspaceAccess } from "../middleware/workspace-guard.js";
describe("RLS Workspace Access Guard Middleware", () => {
    it("should fail if no auth details in request", async () => {
        const app = Fastify();
        app.decorateRequest("auth", null);
        app.addHook("preHandler", verifyWorkspaceAccess);
        app.get("/", async () => { return { success: true }; });
        const res = await app.inject({
            method: "GET",
            url: "/",
            headers: {
                "x-workspace-id": "workspace-123"
            }
        });
        expect(res.statusCode).toBe(401);
        const body = JSON.parse(res.body);
        expect(body.success).toBe(false);
        expect(body.error.code).toBe("unauthorized");
    });
    it("should fail if no workspace ID is provided in headers/query", async () => {
        const app = Fastify();
        app.decorateRequest("auth", null);
        app.addHook("preHandler", async (req) => {
            req.auth = { userId: "user-123", email: "user@email.com" };
        });
        app.addHook("preHandler", verifyWorkspaceAccess);
        app.get("/", async () => { return { success: true }; });
        const res = await app.inject({
            method: "GET",
            url: "/"
        });
        expect(res.statusCode).toBe(400);
        const body = JSON.parse(res.body);
        expect(body.success).toBe(false);
        expect(body.error.code).toBe("bad_request");
    });
});
