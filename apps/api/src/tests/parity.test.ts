import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Fastify from "fastify";
const getStatus = (res) => res.statusCode ?? res.status;
function buildApp() {
    const app = Fastify();
    app.decorateRequest("auth", null);
    app.decorate("authenticate", async (_request, _reply) => { });
    app.decorate("db", {});
    return app;
}
async function buildMlApp() {
    const app = buildApp();
    await app.register((await import("../routes/ml/index.js")).default);
    return app;
}
async function buildAnalyticsApp() {
    const app = buildApp();
    await app.register((await import("../routes/analytics/index.js")).default);
    return app;
}
async function buildActionsApp() {
    const app = buildApp();
    await app.register((await import("../routes/actions/index.js")).default);
    return app;
}
async function buildWebhookApp() {
    const app = Fastify();
    app.decorateRequest("auth", null);
    app.decorate("authenticate", async (_request, _reply) => { });
    app.decorate("db", {});
    await app.register((await import("../routes/webhooks/index.js")).default);
    return app;
}
describe("Health Route", () => {
    let app;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (_request, _reply) => { });
        await app.register((await import("../routes/health/index.js")).default);
        await app.listen({ port: 0 });
    });
    afterAll(async () => { await app.close(); });
    it("GET /health returns 200", async () => {
        const res = await app.inject({ method: "GET", url: "/health" });
        expect(getStatus(res)).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.success).toBe(true);
    });
});
describe("ML Analytics Routes", () => {
    let app;
    beforeAll(async () => {
        app = await buildMlApp();
        await app.listen({ port: 0 });
    });
    afterAll(async () => { await app.close(); });
    it("GET /api/v1/analytics/ml returns 200 with x-workspace-id", async () => {
        const res = await app.inject({
            method: "GET",
            url: "/api/v1/analytics/ml",
            headers: { "x-workspace-id": "00000000-0000-0000-0000-000000000001" },
        });
        expect(getStatus(res)).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.success).toBe(true);
        expect(body.data).toHaveProperty("total_leads");
    });
    it("GET /api/v1/analytics/ml returns 400 without x-workspace-id", async () => {
        const res = await app.inject({ method: "GET", url: "/api/v1/analytics/ml" });
        expect(getStatus(res)).toBe(400);
    });
    it("GET /api/v1/analytics/lead-grades returns 200", async () => {
        const res = await app.inject({
            method: "GET",
            url: "/api/v1/analytics/lead-grades",
            headers: { "x-workspace-id": "00000000-0000-0000-0000-000000000001" },
        });
        expect(getStatus(res)).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.data).toHaveProperty("elite");
        expect(body.data).toHaveProperty("hot");
    });
    it("GET /api/v1/analytics/churn returns 200", async () => {
        const res = await app.inject({
            method: "GET",
            url: "/api/v1/analytics/churn",
            headers: { "x-workspace-id": "00000000-0000-0000-0000-000000000001" },
        });
        expect(getStatus(res)).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.data).toHaveProperty("at_risk");
    });
    it("GET /api/v1/analytics/send-times returns 200", async () => {
        const res = await app.inject({ method: "GET", url: "/api/v1/analytics/send-times" });
        expect(getStatus(res)).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.data).toHaveProperty("optimal_days");
    });
    it("GET /api/v1/leads/top-scored returns 200", async () => {
        const res = await app.inject({
            method: "GET",
            url: "/api/v1/leads/top-scored",
            headers: { "x-workspace-id": "00000000-0000-0000-0000-000000000001" },
        });
        expect(getStatus(res)).toBe(200);
        expect(Array.isArray(JSON.parse(res.body).data)).toBe(true);
    });
});
describe("ML Predict Endpoints", () => {
    let app;
    beforeAll(async () => {
        app = await buildMlApp();
        await app.listen({ port: 0 });
    });
    afterAll(async () => { await app.close(); });
    it("POST /api/v1/ml/predict/reply returns 200", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/ml/predict/reply",
            payload: { lead_id: "00000000-0000-0000-0000-000000000001" },
        });
        expect(getStatus(res)).toBe(200);
    });
    it("POST /api/v1/ml/predict/conversion returns 200", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/ml/predict/conversion",
            payload: { lead_id: "00000000-0000-0000-0000-000000000001" },
        });
        expect(getStatus(res)).toBe(200);
    });
    it("POST /api/v1/ml/predict/send-time returns 200", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/ml/predict/send-time",
            payload: { lead_id: "00000000-0000-0000-0000-000000000001" },
        });
        expect(getStatus(res)).toBe(200);
    });
    it("POST /api/v1/ml/optimize/channels returns 200", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/ml/optimize/channels",
            payload: { workspace_id: "00000000-0000-0000-0000-000000000001" },
        });
        expect(getStatus(res)).toBe(200);
    });
    it("POST /api/v1/ml/suggest/message returns 200", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/ml/suggest/message",
            payload: { message_text: "Hello world" },
        });
        expect(getStatus(res)).toBe(200);
    });
    it("POST /api/v1/ml/reengage/score returns 200", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/ml/reengage/score",
            payload: { lead_ids: ["00000000-0000-0000-0000-000000000001"] },
        });
        expect(getStatus(res)).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.data.scores).toHaveLength(1);
    });
    it("POST /api/v1/ml/segment-content returns 200", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/ml/segment-content",
            payload: { segment: "enterprise" },
        });
        expect(getStatus(res)).toBe(200);
    });
});
describe("Message Generation Routes", () => {
    let app;
    beforeAll(async () => {
        app = await buildMlApp();
        await app.listen({ port: 0 });
    });
    afterAll(async () => { await app.close(); });
    it("POST /api/v1/messages/generate/full returns 200", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/messages/generate/full",
            payload: { lead_id: "00000000-0000-0000-0000-000000000001" },
        });
        expect(getStatus(res)).toBe(200);
    });
    it("POST /api/v1/messages/classify returns 200", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/messages/classify",
            payload: { message: "Hi, I'd love to connect" },
        });
        expect(getStatus(res)).toBe(200);
    });
    it("POST /api/v1/messages/variations returns 3 variations", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/messages/variations",
            payload: { message: "Hello world", count: 3 },
        });
        expect(getStatus(res)).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.data.variations).toHaveLength(3);
    });
    it("POST /api/v1/messages/score returns 200", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/messages/score",
            payload: { message: "Hi there" },
        });
        expect(getStatus(res)).toBe(200);
    });
    it("POST /api/v1/leads/analyze-batch returns queued count", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/leads/analyze-batch",
            payload: { lead_ids: ["00000000-0000-0000-0000-000000000001", "00000000-0000-0000-0000-000000000002"] },
        });
        expect(getStatus(res)).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.data).toHaveProperty("analyzed");
    });
    it("POST /api/v1/leads/score-batch returns scored count", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/leads/score-batch",
            payload: { lead_ids: ["00000000-0000-0000-0000-000000000001"] },
        });
        expect(getStatus(res)).toBe(200);
    });
});
describe("Actions Catchall", () => {
    let app;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (_request, _reply) => { });
        await app.register((await import("../routes/actions/index.js")).default);
        await app.listen({ port: 0 });
    });
    afterAll(async () => { await app.close(); });
    it("POST /api/v1/actions/:name returns 501 for unimplemented action", async () => {
        const res = await app.inject({ method: "POST", url: "/api/v1/actions/getBrandConfig" });
        expect(getStatus(res)).toBe(501);
        const body = JSON.parse(res.body);
        expect(body.error).toContain("not yet implemented");
    });
    it("GET /api/v1/actions/:name returns 501", async () => {
        const res = await app.inject({ method: "GET", url: "/api/v1/actions/getNotifications" });
        expect(getStatus(res)).toBe(501);
    });
});
describe("Analytics Routes", () => {
    let app;
    beforeAll(async () => {
        app = await buildAnalyticsApp();
        await app.listen({ port: 0 });
    });
    afterAll(async () => { await app.close(); });
    it("POST /api/v1/analytics/dashboard returns workspace stats", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/analytics/dashboard",
            payload: { workspace_id: "00000000-0000-0000-0000-000000000001" },
        });
        expect(getStatus(res)).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.data).toHaveProperty("total_leads");
    });
    it("POST /api/v1/analytics/increment-metric returns 200", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/analytics/increment-metric",
            payload: { campaign_id: "00000000-0000-0000-0000-000000000001", metric_name: "connections_sent" },
        });
        expect(getStatus(res)).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.incremented).toBe(true);
    });
    it("POST /api/v1/analytics/backfill-metrics returns 200", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/analytics/backfill-metrics",
            payload: { workspace_id: "00000000-0000-0000-0000-000000000001" },
        });
        expect(getStatus(res)).toBe(200);
    });
});
describe("Webhook Routes", () => {
    let app;
    beforeAll(async () => {
        app = await buildWebhookApp();
        await app.listen({ port: 0 });
    });
    afterAll(async () => { await app.close(); });
    it("POST /api/v1/webhooks/stripe returns 400 without stripe-signature", async () => {
        const res = await app.inject({
            method: "POST",
            url: "/api/v1/webhooks/stripe",
            payload: { type: "checkout.session.completed" },
        });
        expect(getStatus(res)).toBe(400);
        const body = JSON.parse(res.body);
        expect(body.error).toContain("signature");
    });
});
