/** Webhook signing secrets need a CONFIGURED key ring: the ephemeral dev key would lose every stored secret on restart. Only NODE_ENV=test may use it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), execute: vi.fn(), query: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute }));

const saved = { ...process.env };
beforeEach(async () => {
    vi.resetModules();
    Object.values(mocks).forEach((m) => m.mockReset());
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    delete process.env.APP_ENCRYPTION_KEYS;
    delete process.env.APP_ENCRYPTION_ACTIVE_KEY_ID;
    (await import("../lib/secret-box.js")).resetSecretBoxForTests();
});
afterEach(() => { process.env = { ...saved }; });

const input = { url: "https://hooks.example.com/in", event_types: ["deal.created"] };
const ctx = { workspaceId: "ws-A", userId: "u-1" };

describe("requireEncryption", () => {
    it.each(["development", "production", "staging"])("refuses to create or rotate without a configured key ring (NODE_ENV=%s)", async (env) => {
        process.env.NODE_ENV = env;
        const svc = await import("../services/webhooks/endpoints.service.js");
        await expect(svc.createEndpoint(ctx, input)).rejects.toMatchObject({ status: 503, code: "encryption_unavailable" });
        mocks.queryOne.mockResolvedValue({ id: "e1", workspace_id: "ws-A" });
        await expect(svc.rotateSecret("ws-A", "e1")).rejects.toMatchObject({ status: 503, code: "encryption_unavailable" });
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("a configured key ring works outside test", async () => {
        process.env.NODE_ENV = "production";
        process.env.APP_ENCRYPTION_KEYS = JSON.stringify({ k1: Buffer.alloc(32, 7).toString("base64") });
        process.env.APP_ENCRYPTION_ACTIVE_KEY_ID = "k1";
        (await import("../lib/secret-box.js")).resetSecretBoxForTests();
        const svc = await import("../services/webhooks/endpoints.service.js");
        mocks.queryOne.mockResolvedValueOnce({ n: 0 }).mockResolvedValue({ id: "x", workspace_id: "ws-A", url: input.url, event_types: "[]", active: 1, consecutive_failures: 0, secret_enc: "x" });
        const made = await svc.createEndpoint(ctx, input);
        expect(made.secret).toMatch(/^whsec_/);
    });
    it("the per-process key is allowed under NODE_ENV=test", async () => {
        process.env.NODE_ENV = "test";
        const svc = await import("../services/webhooks/endpoints.service.js");
        mocks.queryOne.mockResolvedValueOnce({ n: 0 }).mockResolvedValue({ id: "x", workspace_id: "ws-A", url: input.url, event_types: "[]", active: 1, consecutive_failures: 0, secret_enc: "x" });
        expect((await svc.createEndpoint(ctx, input)).secret).toMatch(/^whsec_/);
    });
});
