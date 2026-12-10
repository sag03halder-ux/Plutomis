/**
 * The Funding suite switch: FUNDING_SUITE is off by default, can be on for everyone or for listed workspaces, and the route says only { enabled }.
 * An off workspace gets the same 404 as a route that does not exist (requireFundingSuite).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: String(request.headers["x-workspace-id"] ?? "ws-1"), role: "owner" };
    },
}));

import { FUNDING_SUITE_FLAG, fundingSuiteEnabled, parseFundingSuite, requireFundingSuite } from "../services/funding-suite/flag.js";
import fundingSuiteRoutes from "../routes/funding-suite/index.js";

const env = (v?: string) => ({ [FUNDING_SUITE_FLAG]: v });

describe("parseFundingSuite", () => {
    it("is off when unset, empty or an off word", () => {
        for (const v of [undefined, "", "  ", "off", "OFF", "0", "false", "no", "none"]) expect(parseFundingSuite(v)).toEqual({ mode: "off" });
    });
    it("is on for everyone for an on word", () => {
        for (const v of ["all", "ALL", "on", "1", "true", "Yes", " all "]) expect(parseFundingSuite(v)).toEqual({ mode: "all" });
    });
    it("reads a list of workspace ids, ignoring spaces, case and empty items", () => {
        const s = parseFundingSuite(" WS-1 , ws-2,, ");
        expect(s.mode).toBe("workspaces");
        expect([...(s as any).ids]).toEqual(["ws-1", "ws-2"]);
    });
    it("a list that holds only commas is off", () => {
        expect(parseFundingSuite(",,")).toEqual({ mode: "off" });
    });
});

describe("fundingSuiteEnabled", () => {
    it("is off by default and for a missing workspace, whatever the setting", () => {
        expect(fundingSuiteEnabled("ws-1", {})).toBe(false);
        expect(fundingSuiteEnabled("ws-1", env("off"))).toBe(false);
        expect(fundingSuiteEnabled(null, env("all"))).toBe(false);
        expect(fundingSuiteEnabled("", env("all"))).toBe(false);
        expect(fundingSuiteEnabled(undefined, env("ws-1"))).toBe(false);
    });
    it("all turns it on for every workspace", () => {
        expect(fundingSuiteEnabled("ws-9", env("all"))).toBe(true);
    });
    it("a list turns it on only for the listed workspaces", () => {
        expect(fundingSuiteEnabled("ws-1", env("ws-1,ws-2"))).toBe(true);
        expect(fundingSuiteEnabled("WS-2", env("ws-1, ws-2"))).toBe(true);
        expect(fundingSuiteEnabled("ws-3", env("ws-1,ws-2"))).toBe(false);
        // a prefix is not a match
        expect(fundingSuiteEnabled("ws-", env("ws-1"))).toBe(false);
        expect(fundingSuiteEnabled("ws-12", env("ws-1"))).toBe(false);
    });
});

describe("routes", () => {
    const saved = process.env[FUNDING_SUITE_FLAG];
    afterEach(() => {
        if (saved === undefined) delete process.env[FUNDING_SUITE_FLAG];
        else process.env[FUNDING_SUITE_FLAG] = saved;
    });

    async function app() {
        const fastify: any = Fastify();
        fastify.decorate("authenticate", async (request: any) => {
            request.auth = { userId: "u-1" };
        });
        await fastify.register(fundingSuiteRoutes);
        // a stand-in for a Raise route behind the guard
        await fastify.register(async (scope: any) => {
            scope.addHook("preHandler", async (request: any) => {
                request.workspace = { id: String(request.headers["x-workspace-id"] ?? "ws-1") };
            });
            scope.addHook("preHandler", requireFundingSuite);
            scope.get("/api/v1/funding/raise/probe", async (_req: any, reply: any) => reply.send({ success: true, data: "ok" }));
        });
        return fastify;
    }

    it("GET /api/v1/funding/suite says enabled false by default and true when the workspace is listed", async () => {
        const f = await app();
        delete process.env[FUNDING_SUITE_FLAG];
        let res = await f.inject({ method: "GET", url: "/api/v1/funding/suite" });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ success: true, data: { enabled: false } });
        process.env[FUNDING_SUITE_FLAG] = "ws-1";
        res = await f.inject({ method: "GET", url: "/api/v1/funding/suite" });
        expect(res.json()).toEqual({ success: true, data: { enabled: true } });
        res = await f.inject({ method: "GET", url: "/api/v1/funding/suite", headers: { "x-workspace-id": "ws-2" } });
        expect(res.json()).toEqual({ success: true, data: { enabled: false } });
    });

    it("requireFundingSuite answers 404 like a missing route when off, and lets the request through when on", async () => {
        const f = await app();
        delete process.env[FUNDING_SUITE_FLAG];
        let res = await f.inject({ method: "GET", url: "/api/v1/funding/raise/probe" });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({ success: false, error: { code: "not_found", message: "Not found" } });
        process.env[FUNDING_SUITE_FLAG] = "all";
        res = await f.inject({ method: "GET", url: "/api/v1/funding/raise/probe" });
        expect(res.statusCode).toBe(200);
        process.env[FUNDING_SUITE_FLAG] = "ws-9";
        res = await f.inject({ method: "GET", url: "/api/v1/funding/raise/probe" });
        expect(res.statusCode).toBe(404);
    });
});
