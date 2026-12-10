/**
 * /api/v1/funnels and the qualified routes: validation answers 400 with violations before any service runs, the routes call the
 * service with the verified workspace and user (never ids from the body), CrmError becomes { success: false, error: { code, message } }
 * with its status, and the fixed paths (preview, import, widget) are not taken for a funnel id.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const svc = vi.hoisted(() => ({
    listFunnels: vi.fn(), createFunnel: vi.fn(), getFunnel: vi.fn(), updateFunnel: vi.fn(), duplicateFunnel: vi.fn(), setArchived: vi.fn(), listVersions: vi.fn(),
    loadDefinition: vi.fn(), loadVisible: vi.fn(), exportFunnel: vi.fn(), importFunnel: vi.fn(), getWidgetFunnelId: vi.fn(), setWidgetFunnel: vi.fn(),
    runSavedFunnel: vi.fn(), previewDraft: vi.fn(), markQualified: vi.fn(), qualifiedHistory: vi.fn(),
}));
vi.mock("@plutomis/db", () => ({ query: vi.fn(async () => []), queryOne: vi.fn(async () => null), execute: vi.fn(), getPool: () => ({}) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => { request.workspace = { id: "ws-1", role: request.headers["x-test-role"] ?? "member" }; },
}));
vi.mock("../services/funnel/saved.service.js", () => svc);
vi.mock("../services/funnel/funnel-runs.js", () => ({ runSavedFunnel: svc.runSavedFunnel, previewDraft: svc.previewDraft }));
vi.mock("../services/funnel/qualify.service.js", () => ({ markQualified: svc.markQualified, qualifiedHistory: svc.qualifiedHistory }));

import funnelRoutes from "../routes/funnel/index.js";
import { CrmError } from "../services/crm/common.js";

async function app() {
    const fastify: any = Fastify();
    fastify.decorate("authenticate", async (request: any) => { request.auth = { userId: "u-1" }; });
    await fastify.register(funnelRoutes);
    return fastify;
}
const def = { steps: [{ stage: "request_sent" }, { stage: "replied" }] };

beforeEach(() => { for (const f of Object.values(svc)) (f as any).mockReset().mockResolvedValue({ ok: true }); });

describe("saved funnel routes", () => {
    it("create validates the body: name, steps, rules, unknown keys", async () => {
        const f = await app();
        const bad: any[] = [
            { definition: def },
            { name: "x", definition: def },
            { name: "Fine name", definition: { steps: [{ stage: "replied" }] } },
            { name: "Fine name", definition: { steps: [{ stage: "replied" }, { stage: "nope" }] } },
            { name: "Fine name", definition: { steps: [{ stage: "added" }, { stage: "replied", rules: [{ type: "sql", sql: "1=1" }] }] } },
            { name: "Fine name", definition: def, extra: 1 },
            { name: "Fine name", definition: def, visibility: "public" },
            { name: "Fine name", definition: { ...def, scope: { campaign_id: "a", lead_sheet_id: "b" } } },
        ];
        for (const payload of bad) {
            const res = await f.inject({ method: "POST", url: "/api/v1/funnels", payload });
            expect(res.statusCode, JSON.stringify(payload)).toBe(400);
            expect(res.json().violations?.length).toBeGreaterThan(0);
        }
        expect(svc.createFunnel).not.toHaveBeenCalled();
    });

    it("create passes the parsed definition (defaults filled) and the verified context to the service", async () => {
        const f = await app();
        const res = await f.inject({ method: "POST", url: "/api/v1/funnels", headers: { "x-test-role": "admin" }, payload: { name: "Reply rate", definition: def, visibility: "workspace" } });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ success: true, data: { ok: true } });
        const [ctx, input] = svc.createFunnel.mock.calls[0]!;
        expect(ctx).toEqual({ workspaceId: "ws-1", userId: "u-1", role: "admin" });
        expect(input.visibility).toBe("workspace");
        expect(input.definition).toMatchObject({ schema: 1, anchor: "contacted_in_period", period: { kind: "all" }, scope: {}, steps: [{ stage: "request_sent", match: "all", rules: [] }, { stage: "replied" }] });
    });

    it("service errors keep their status and code; 404 and 403 and 409 are plain JSON", async () => {
        const f = await app();
        svc.getFunnel.mockRejectedValue(new CrmError(404, "not_found", "Funnel not found"));
        let res = await f.inject({ method: "GET", url: "/api/v1/funnels/abc" });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ success: false, error: { code: "not_found", message: "Funnel not found" } });
        svc.updateFunnel.mockRejectedValue(new CrmError(409, "conflict", "This funnel was changed by someone else", { current_version: 3 }));
        res = await f.inject({ method: "PATCH", url: "/api/v1/funnels/abc", payload: { version: 1, name: "New name" } });
        expect(res.statusCode).toBe(409);
        svc.createFunnel.mockRejectedValue(new CrmError(403, "forbidden", "Only a workspace owner or admin can do this"));
        res = await f.inject({ method: "POST", url: "/api/v1/funnels", payload: { name: "Shared one", definition: def, visibility: "workspace" } });
        expect(res.statusCode).toBe(403);
    });

    it("update needs the version it started from", async () => {
        const f = await app();
        for (const payload of [{ name: "No version" }, { version: 0, name: "Zero" }, { version: 1, name: "Fine name", extra: true }]) {
            expect((await f.inject({ method: "PATCH", url: "/api/v1/funnels/abc", payload })).statusCode).toBe(400);
        }
        expect(svc.updateFunnel).not.toHaveBeenCalled();
    });

    it("run and preview validate their fields; fixed paths are not funnel ids", async () => {
        const f = await app();
        for (const payload of [{ from: "yesterday" }, { breakdown: "owner" }, { compare: "last_year" }, { scope: { sql: "1" } }, { version: 0 }]) {
            expect((await f.inject({ method: "POST", url: "/api/v1/funnels/abc/run", payload })).statusCode, JSON.stringify(payload)).toBe(400);
        }
        expect((await f.inject({ method: "POST", url: "/api/v1/funnels/preview", payload: { from: "2026-10-01", to: "2026-10-31" } })).statusCode).toBe(400);
        expect((await f.inject({ method: "POST", url: "/api/v1/funnels/abc/run", payload: { from: "2026-10-01", to: "2026-10-31", tz: "UTC", compare: "previous_period", version: 2 } })).statusCode).toBe(200);
        expect(svc.runSavedFunnel.mock.calls[0]![1]).toBe("abc");
        expect(svc.runSavedFunnel.mock.calls[0]![2]).toMatchObject({ version: 2, compare: "previous_period" });
        expect((await f.inject({ method: "POST", url: "/api/v1/funnels/preview", payload: { definition: def, times: false } })).statusCode).toBe(200);
        expect(svc.previewDraft).toHaveBeenCalledTimes(1);
        expect(svc.getFunnel).not.toHaveBeenCalled();
        expect((await f.inject({ method: "POST", url: "/api/v1/funnels/import", payload: { format: "plutomis-funnel" } })).statusCode).toBe(200);
        expect(svc.importFunnel.mock.calls[0]![1]).toEqual({ format: "plutomis-funnel" });
    });

    it("the widget route: PUT takes a funnel id or null, GET falls back to the built-in funnel", async () => {
        const f = await app();
        svc.getWidgetFunnelId.mockResolvedValue(null);
        const res = await f.inject({ method: "GET", url: "/api/v1/funnels/widget" });
        expect(res.json().data).toEqual({ widget_funnel_id: null, funnel: null });
        expect((await f.inject({ method: "PUT", url: "/api/v1/funnels/widget", payload: { funnel_id: null } })).statusCode).toBe(200);
        expect((await f.inject({ method: "PUT", url: "/api/v1/funnels/widget", payload: { funnel_id: "f-1" } })).statusCode).toBe(200);
        expect((await f.inject({ method: "PUT", url: "/api/v1/funnels/widget", payload: {} })).statusCode).toBe(400);
        svc.getWidgetFunnelId.mockResolvedValue("f-1");
        svc.loadVisible.mockResolvedValue({ id: "f-1", name: "Mine", version: 2, visibility: "private", archived_at: null });
        expect((await f.inject({ method: "GET", url: "/api/v1/funnels/widget" })).json().data.widget_funnel_id).toBeNull();
        svc.loadVisible.mockResolvedValue({ id: "f-1", name: "Mine", version: 2, visibility: "workspace", archived_at: null });
        expect((await f.inject({ method: "GET", url: "/api/v1/funnels/widget" })).json().data).toEqual({ widget_funnel_id: "f-1", funnel: { id: "f-1", name: "Mine", version: 2 } });
    });

    it("the list takes a scope and the archived flag only", async () => {
        const f = await app();
        expect((await f.inject({ method: "GET", url: "/api/v1/funnels?scope=mine&archived=1" })).statusCode).toBe(200);
        expect(svc.listFunnels.mock.calls[0]![1]).toEqual({ scope: "mine", archived: true });
        expect((await f.inject({ method: "GET", url: "/api/v1/funnels?scope=everyone" })).statusCode).toBe(400);
        expect((await f.inject({ method: "GET", url: "/api/v1/funnels?x=1" })).statusCode).toBe(400);
    });

    it("qualified: the note is optional and bounded, and the history route reads one lead", async () => {
        const f = await app();
        expect((await f.inject({ method: "POST", url: "/api/v1/funnel/qualified", payload: { lead_id: "l-1", note: "Asked for pricing" } })).statusCode).toBe(200);
        expect(svc.markQualified.mock.calls[0]).toEqual([{ workspaceId: "ws-1", userId: "u-1", role: "member" }, "l-1", "Asked for pricing"]);
        expect((await f.inject({ method: "POST", url: "/api/v1/funnel/qualified", payload: { lead_id: "l-1", note: "x".repeat(501) } })).statusCode).toBe(400);
        expect((await f.inject({ method: "POST", url: "/api/v1/funnel/qualified", payload: { lead_id: "l-1", unqualify: true } })).statusCode).toBe(400);
        expect((await f.inject({ method: "GET", url: "/api/v1/funnel/qualified/l-1" })).statusCode).toBe(200);
        expect(svc.qualifiedHistory.mock.calls[0]![1]).toBe("l-1");
    });
});
