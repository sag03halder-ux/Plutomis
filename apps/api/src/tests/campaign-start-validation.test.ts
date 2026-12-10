/** The Follow-up step switched on with no message written: detection, and refusing to start such a campaign. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ getById: vi.fn(), update: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async (request) => { request.workspace = { id: "ws-1" }; } }));
vi.mock("../services/campaign.service.js", () => ({
    CampaignService: class {
        getCampaignById = mocks.getById;
        updateCampaign = mocks.update;
        getCampaigns = vi.fn();
        createCampaign = vi.fn();
        deleteCampaign = vi.fn();
    },
}));

import { followUpStepProblem } from "../lib/campaign-validation.js";

const flow = (followUpActive, extra = []) => JSON.stringify([{ id: "connection", isActive: true, settings: {} }, { id: "follow_up", isActive: followUpActive, settings: {} }, ...extra]);

describe("followUpStepProblem", () => {
    it("flags the exact configuration that lost a customer: follow-up on, messages []", () => {
        expect(followUpStepProblem(flow(true), "[]")).toMatch(/Follow-up step is switched on but no follow-up message/);
    });
    it.each([
        ["messages null", null],
        ["messages undefined", undefined],
        ["only a blank message", JSON.stringify([{ message: "   ", delay: 1 }])],
        ["messages not JSON", "not json"],
        ["messages an object, not a list", JSON.stringify({ message: "hi" })],
    ])("flags %s", (_n, messages) => {
        expect(followUpStepProblem(flow(true), messages)).not.toBeNull();
    });
    it("is fine once a message with text exists (string or array, message or text)", () => {
        expect(followUpStepProblem(flow(true), JSON.stringify([{ message: "Thanks for connecting", delay: 1 }]))).toBeNull();
        expect(followUpStepProblem(flow(true), [{ message: "Hi" }])).toBeNull();
        expect(followUpStepProblem(flow(true), [{ text: "Hi" }])).toBeNull();
        expect(followUpStepProblem(flow(true), [{ message: "" }, { message: "second is enough" }])).toBeNull();
    });
    it("only an explicitly enabled step counts", () => {
        expect(followUpStepProblem(flow(false), "[]")).toBeNull();
        expect(followUpStepProblem(null, "[]")).toBeNull();
        expect(followUpStepProblem(undefined, undefined)).toBeNull();
        expect(followUpStepProblem("garbage", "[]")).toBeNull();
        expect(followUpStepProblem(JSON.stringify([{ id: "connection", isActive: true }]), "[]")).toBeNull();
    });
    it("takes the flow as an array too", () => {
        expect(followUpStepProblem([{ id: "follow_up", isActive: true }], [])).not.toBeNull();
    });
});

describe("PUT /api/v1/campaigns/:id (starting a campaign)", () => {
    let app;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("authenticate", async (request) => { request.auth = { userId: "u1" }; });
        await app.register((await import("../routes/campaigns/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { if (app) await app.close(); });
    beforeEach(() => {
        mocks.getById.mockReset();
        mocks.update.mockReset();
        mocks.update.mockResolvedValue({ id: "c1", status: "active" });
    });
    const put = (payload) => app.inject({ method: "PUT", url: "/api/v1/campaigns/c1?workspace_id=ws-1", payload });

    it("refuses to start a draft with follow-up on and no message, and says why", async () => {
        mocks.getById.mockResolvedValue({ id: "c1", status: "draft", flow_settings: flow(true), follow_up_messages: "[]" });
        const res = await put({ status: "active" });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ success: false, error: { code: "follow_up_empty" } });
        expect(res.json().error.message).toMatch(/Follow-up/);
        expect(mocks.update).not.toHaveBeenCalled();
    });
    it("refuses to RESUME a paused campaign in the same state", async () => {
        mocks.getById.mockResolvedValue({ id: "c1", status: "paused", flow_settings: flow(true), follow_up_messages: "[]" });
        expect((await put({ status: "active" })).statusCode).toBe(400);
    });
    it("starts it once a message is written (in the same request or already stored)", async () => {
        mocks.getById.mockResolvedValue({ id: "c1", status: "draft", flow_settings: flow(true), follow_up_messages: "[]" });
        expect((await put({ status: "active", followUpMessages: [{ message: "Hi there", delay: 1 }] })).statusCode).toBe(200);
        mocks.getById.mockResolvedValue({ id: "c1", status: "draft", flow_settings: flow(true), follow_up_messages: JSON.stringify([{ message: "Hi", delay: 1 }]) });
        expect((await put({ status: "active" })).statusCode).toBe(200);
    });
    it("starts it when the step is switched off in the same request", async () => {
        mocks.getById.mockResolvedValue({ id: "c1", status: "draft", flow_settings: flow(true), follow_up_messages: "[]" });
        expect((await put({ status: "active", flowSettings: flow(false) })).statusCode).toBe(200);
    });
    it("never touches a campaign that is already running, or any non-start update", async () => {
        mocks.getById.mockResolvedValue({ id: "c1", status: "active", flow_settings: flow(true), follow_up_messages: "[]" });
        expect((await put({ status: "active" })).statusCode).toBe(200);
        expect((await put({ name: "renamed" })).statusCode).toBe(200);
        expect((await put({ status: "paused" })).statusCode).toBe(200);
    });
    it("a campaign with no follow-up step configured starts as before", async () => {
        mocks.getById.mockResolvedValue({ id: "c1", status: "draft", flow_settings: null, follow_up_messages: null });
        expect((await put({ status: "active" })).statusCode).toBe(200);
    });
});
