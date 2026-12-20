/**
 * The Goal of an AI written follow-up step ("Pluto follow-ups") is mandatory, on every writer (the Campaigns API, Pluto, imports):
 * the validator, the 400 body, and the refusal to start or resume a campaign whose AI step has no goal. A campaign that already runs with
 * a goal-less AI step keeps sending exactly as before: nothing here touches the send path.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ getById: vi.fn(), update: vi.fn(), create: vi.fn(), dbOne: vi.fn(), dbExec: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: vi.fn(), queryOne: mocks.dbOne, execute: mocks.dbExec }));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async (request) => { request.workspace = { id: "ws-1" }; } }));
vi.mock("../services/campaign.service.js", () => ({
    CampaignService: class {
        getCampaignById = mocks.getById;
        updateCampaign = mocks.update;
        createCampaign = mocks.create;
        getCampaigns = vi.fn();
        deleteCampaign = vi.fn();
    },
}));

import { assertCampaignPayload, CampaignValidationError, validateCampaignPayload } from "../lib/campaign-config.js";
import { AI_GOAL_MAX, AI_GOAL_REQUIRED_CODE, AI_GOAL_REQUIRED_MESSAGE, aiStepsMissingGoal, goalProblem, readSopStep, unchangedGoallessSteps } from "../lib/sop-follow-up.js";
const RealCampaignService = (await vi.importActual<any>("../services/campaign.service.js")).CampaignService;

const ai = (extra: any = {}) => ({ message: "Fallback text", delay: 1, mode: "ai_sop", ...extra });
const goalViolations = (payload: any) => validateCampaignPayload(payload).filter((v) => v.field.endsWith("ai_goal"));

describe("validateCampaignPayload: the goal of an AI step is required", () => {
    it.each([
        ["missing", undefined],
        ["null", null],
        ["empty", ""],
        ["spaces only", "   "],
        ["tabs and newlines", " \t\n "],
    ])("rejects a LinkedIn AI step whose goal is %s", (_n, goal) => {
        const v = goalViolations({ followUpMessages: [ai({ ai_goal: goal })] });
        expect(v).toHaveLength(1);
        expect(v[0]).toMatchObject({ field: "follow_up_messages.0.ai_goal", message: AI_GOAL_REQUIRED_MESSAGE, code: AI_GOAL_REQUIRED_CODE });
    });
    it("rejects an email AI step with no goal, and names the step", () => {
        const v = goalViolations({ emailFollowUpMessages: [{ subject: "Hi", message: "Body", mode: "ai_sop", ai_goal: "ask for a call" }, { subject: "Hi", message: "Body", mode: "ai_sop" }] });
        expect(v.map((x) => x.field)).toEqual(["email_follow_up_messages.1.ai_goal"]);
    });
    it("names every step that has no goal", () => {
        const v = goalViolations({ followUpMessages: [ai(), { message: "plain" }, ai({ ai_goal: "ok" }), ai({ ai_goal: " " })] });
        expect(v.map((x) => x.field)).toEqual(["follow_up_messages.0.ai_goal", "follow_up_messages.3.ai_goal"]);
    });
    it("accepts a trimmed, non-empty goal up to the maximum, and refuses one longer than the maximum", () => {
        expect(goalViolations({ followUpMessages: [ai({ ai_goal: "Ask if they saw my last note" })] })).toEqual([]);
        expect(goalViolations({ followUpMessages: [ai({ ai_goal: "x".repeat(AI_GOAL_MAX) })] })).toEqual([]);
        expect(goalViolations({ followUpMessages: [ai({ ai_goal: "x".repeat(AI_GOAL_MAX + 1) })] }).length).toBeGreaterThan(0);
    });
    it("does not ask for a goal on a fixed-template step (mode absent or template), with or without text", () => {
        expect(goalViolations({ followUpMessages: [{ message: "Hi {{first_name}}" }, { message: "Hi", mode: "template" }, { message: "Hi", mode: null }] })).toEqual([]);
        expect(goalViolations({ emailFollowUpMessages: [{ subject: "S", message: "B" }] })).toEqual([]);
    });
    it("a goal on a template step is ignored, not an error", () => {
        expect(goalViolations({ followUpMessages: [{ message: "Hi", ai_goal: "" }] })).toEqual([]);
    });
    it("accepts the camelCase and JSON string forms of the list too", () => {
        expect(goalViolations({ follow_up_messages: JSON.stringify([ai()]) })).toHaveLength(1);
        expect(goalViolations({ followUpMessages: [ai({ ai_goal: "g" })] })).toEqual([]);
    });
    it("a payload without follow-ups (a rename, a pause) is never checked", () => {
        expect(validateCampaignPayload({ name: "Renamed", status: "active" })).toEqual([]);
    });
    it("assertCampaignPayload throws CampaignValidationError carrying the code", () => {
        try {
            assertCampaignPayload({ followUpMessages: [ai()] });
            throw new Error("did not throw");
        } catch (e: any) {
            expect(e).toBeInstanceOf(CampaignValidationError);
            expect(e.violations[0].code).toBe(AI_GOAL_REQUIRED_CODE);
        }
    });
    it("keeps the existing fallback rule: an AI step still needs its own text", () => {
        const v = validateCampaignPayload({ followUpMessages: [ai({ message: "", ai_goal: "g" })] });
        expect(v.some((x) => x.field.endsWith(".message"))).toBe(true);
    });
});

describe("the shared helper (for Pluto's tools and any other writer)", () => {
    it("goalProblem is null for a template step and for an AI step with a goal", () => {
        expect(goalProblem({ message: "x" })).toBeNull();
        expect(goalProblem({ mode: "ai_sop", ai_goal: "  ask  " })).toBeNull();
        expect(goalProblem({ mode: "ai_sop", ai_goal: "" })).toBe(AI_GOAL_REQUIRED_MESSAGE);
        expect(goalProblem(null)).toBeNull();
        expect(goalProblem({ mode: "ai_sop", ai_goal: 42 })).toBe(AI_GOAL_REQUIRED_MESSAGE);
    });
    it("aiStepsMissingGoal lists channel and 1-based step number, from arrays or JSON strings", () => {
        expect(aiStepsMissingGoal(JSON.stringify([ai(), ai({ ai_goal: "g" })]), [ai()])).toEqual([{ channel: "linkedin", step: 1 }, { channel: "email", step: 1 }]);
        expect(aiStepsMissingGoal(null, undefined)).toEqual([]);
        expect(aiStepsMissingGoal("not json", {})).toEqual([]);
    });
});

describe("a goal-less AI step that already exists is still read as before (the send path is untouched)", () => {
    it("readSopStep keeps working with an empty goal", () => {
        const s = readSopStep({ mode: "ai_sop", message: "fallback" });
        expect(s).toMatchObject({ mode: "ai_sop", goal: "", template: "fallback" });
    });
});

const flow = (active = true) => JSON.stringify([{ id: "connection", isActive: true, settings: {} }, { id: "follow_up", isActive: active, settings: {} }]);

describe("PUT /api/v1/campaigns/:id (start or resume with an AI step that has no goal)", () => {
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
    const stored = (status: string, steps: any[], extra: any = {}) => ({ id: "c1", status, flow_settings: flow(), follow_up_messages: JSON.stringify(steps), email_follow_up_messages: null, enable_email: 0, ...extra });

    it("refuses to START a draft with an AI step and no goal, with the code and the same message", async () => {
        mocks.getById.mockResolvedValue(stored("draft", [ai()]));
        const res = await put({ status: "active" });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toMatchObject({ code: AI_GOAL_REQUIRED_CODE });
        expect(res.json().error.message).toContain(AI_GOAL_REQUIRED_MESSAGE);
        expect(res.json().steps).toEqual([{ channel: "linkedin", step: 1 }]);
        expect(mocks.update).not.toHaveBeenCalled();
    });
    it("refuses to RESUME a paused campaign in the same state", async () => {
        mocks.getById.mockResolvedValue(stored("paused", [{ message: "plain", delay: 1 }, ai({ delay: 2 })]));
        const res = await put({ status: "active" });
        expect(res.statusCode).toBe(400);
        expect(res.json().steps).toEqual([{ channel: "linkedin", step: 2 }]);
    });
    it("starts once every AI step has a goal (stored or sent in the same request)", async () => {
        mocks.getById.mockResolvedValue(stored("draft", [ai()]));
        expect((await put({ status: "active", followUpMessages: [ai({ ai_goal: "Ask if they saw my note" })] })).statusCode).toBe(200);
        mocks.getById.mockResolvedValue(stored("draft", [ai({ ai_goal: "Ask" })]));
        expect((await put({ status: "active" })).statusCode).toBe(200);
    });
    it("checks the email AI steps only when email follow-ups are on", async () => {
        mocks.getById.mockResolvedValue(stored("draft", [{ message: "plain", delay: 1 }], { email_follow_up_messages: JSON.stringify([{ subject: "S", message: "B", mode: "ai_sop" }]), enable_email: 1 }));
        const res = await put({ status: "active" });
        expect(res.statusCode).toBe(400);
        expect(res.json().steps).toEqual([{ channel: "email", step: 1 }]);
        mocks.getById.mockResolvedValue(stored("draft", [{ message: "plain", delay: 1 }], { email_follow_up_messages: JSON.stringify([{ subject: "S", message: "B", mode: "ai_sop" }]), enable_email: 0 }));
        expect((await put({ status: "active" })).statusCode).toBe(200);
    });
    it("does not block a campaign whose Follow-up step is switched off", async () => {
        mocks.getById.mockResolvedValue(stored("draft", [ai()], { flow_settings: flow(false) }));
        expect((await put({ status: "active" })).statusCode).toBe(200);
    });
    it("never touches a campaign that is already running, a pause, or an update that has no follow-ups", async () => {
        mocks.getById.mockResolvedValue(stored("active", [ai()]));
        expect((await put({ status: "active" })).statusCode).toBe(200);
        expect((await put({ name: "renamed" })).statusCode).toBe(200);
        expect((await put({ status: "paused" })).statusCode).toBe(200);
    });
});

describe("POST /api/v1/campaigns and PUT with follow-ups: the service validator is what rejects (400 with the code)", () => {
    it("the create path maps a CampaignValidationError to a 400 that carries the goal code", async () => {
        const app = Fastify();
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("authenticate", async (request) => { request.auth = { userId: "u1" }; });
        mocks.create.mockImplementation(async (_ws, payload) => { assertCampaignPayload(payload, { creating: true }); return { id: "c9" }; });
        mocks.update.mockImplementation(async (_ws, _id, payload) => { assertCampaignPayload(payload); return { id: "c1" }; });
        await app.register((await import("../routes/campaigns/index.js")).default);
        await app.ready();
        const res = await app.inject({ method: "POST", url: "/api/v1/campaigns?workspace_id=ws-1", payload: { name: "N", followUpMessages: [ai()] } });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe(AI_GOAL_REQUIRED_CODE);
        expect(res.json().violations[0]).toMatchObject({ field: "follow_up_messages.0.ai_goal", code: AI_GOAL_REQUIRED_CODE });
        const put = await app.inject({ method: "PUT", url: "/api/v1/campaigns/c1?workspace_id=ws-1", payload: { emailFollowUpMessages: [{ subject: "S", message: "B", mode: "ai_sop" }] } });
        expect(put.statusCode).toBe(400);
        expect(put.json().error.code).toBe(AI_GOAL_REQUIRED_CODE);
        await app.close();
    });
});

describe("an older campaign (an AI step stored without a goal) can still be saved for any other reason", () => {
    const old = [ai({ id: "x1" }), { message: "plain", delay: 2 }];
    it("unchangedGoallessSteps lets through a step sent back exactly as stored (key order, id and a blank goal spelled differently do not matter)", () => {
        const sent = [{ delay: 1, message: "Fallback text", mode: "ai_sop", ai_goal: "" }, { message: "plain", delay: 2 }];
        expect(unchangedGoallessSteps({ linkedin: sent }, { linkedin: JSON.stringify(old) })).toEqual({ linkedin: [0], email: [] });
    });
    it("does not let through a step that was edited, moved, or is new", () => {
        expect(unchangedGoallessSteps({ linkedin: [ai({ message: "Changed" })] }, { linkedin: old }).linkedin).toEqual([]);
        expect(unchangedGoallessSteps({ linkedin: [{ message: "plain", delay: 2 }, ai()] }, { linkedin: old }).linkedin).toEqual([]);
        expect(unchangedGoallessSteps({ linkedin: [ai(), ai({ delay: 5 })] }, { linkedin: [ai()] }).linkedin).toEqual([0]);
        expect(unchangedGoallessSteps({ linkedin: [ai()] }, { linkedin: null })).toEqual({ linkedin: [], email: [] });
    });
    it("a stored step that already has a goal is never exempt (clearing the goal is refused)", () => {
        expect(unchangedGoallessSteps({ linkedin: [ai()] }, { linkedin: [ai({ ai_goal: "Ask" })] }).linkedin).toEqual([]);
    });
    it("validateCampaignPayload skips exactly the exempt indexes", () => {
        const v = validateCampaignPayload({ followUpMessages: [ai(), ai({ delay: 2 })] }, { goalExempt: { linkedin: [0] } });
        expect(v.filter((x) => x.code === AI_GOAL_REQUIRED_CODE).map((x) => x.field)).toEqual(["follow_up_messages.1.ai_goal"]);
    });
    describe("CampaignService.updateCampaign", () => {
        const row = (steps: any[]) => ({ id: "c1", workspace_id: "ws-1", name: "Old", status: "active", follow_up_messages: JSON.stringify(steps), email_follow_up_messages: null });
        beforeEach(() => { mocks.dbOne.mockReset(); mocks.dbExec.mockReset(); mocks.dbExec.mockResolvedValue(undefined); });
        const svc = () => new RealCampaignService({});
        it("saves a running older campaign whose page sends the goal-less step back unchanged", async () => {
            mocks.dbOne.mockResolvedValue(row(old));
            await expect(svc().updateCampaign("ws-1", "c1", { name: "Renamed", followUpMessages: [ai(), { message: "plain", delay: 2 }] })).resolves.toBeTruthy();
            expect(mocks.dbExec).toHaveBeenCalled();
        });
        it("refuses the same save once the person edits that step", async () => {
            mocks.dbOne.mockResolvedValue(row(old));
            await expect(svc().updateCampaign("ws-1", "c1", { followUpMessages: [ai({ message: "Fallback, edited" })] })).rejects.toBeInstanceOf(CampaignValidationError);
            expect(mocks.dbExec).not.toHaveBeenCalled();
        });
        it("refuses a new AI step with no goal on an older campaign", async () => {
            mocks.dbOne.mockResolvedValue(row(old));
            await expect(svc().updateCampaign("ws-1", "c1", { followUpMessages: [ai(), { message: "plain", delay: 2 }, ai({ delay: 4 })] })).rejects.toMatchObject({ violations: [{ field: "follow_up_messages.2.ai_goal", code: AI_GOAL_REQUIRED_CODE }] });
        });
        it("does not read the database at all when there is nothing to check", async () => {
            mocks.dbOne.mockResolvedValue(row([]));
            await svc().updateCampaign("ws-1", "c1", { followUpMessages: [ai({ ai_goal: "ok" })] });
            expect(mocks.dbOne).toHaveBeenCalledTimes(1); // only the read that returns the saved campaign
        });
    });
});
