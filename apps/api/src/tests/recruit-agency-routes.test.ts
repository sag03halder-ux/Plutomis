/**
 * Recruit agency mode routes (mocked database, no LinkedIn, no AI): the suite flag off is a 404 on every route as if it did not exist, agency mode off is
 * a 409 on every route but /settings, validation answers 400 before any write, only owners and admins change the setting, the guard is asked to hide
 * foreign references, and the client's public page: no login, malformed tokens never reach the database, every inactive link is the same 404, the
 * workspace header is ignored, answers are not cached or indexed, and both public routes are rate limited.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), hide: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({}) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: "ws-1", role: request.headers["x-test-role"] ?? "owner" };
    },
}));
vi.mock("../lib/tenant-references.js", () => ({ hideForeignReferencesOnRoutes: mocks.hide, findForeignReference: async () => null, mismatchedWorkspaceIds: () => [] }));

import recruitAgencyRoutes from "../routes/recruit/agency.js";
import { hashToken, newToken } from "../services/recruit/shortlists.service.js";

const B = "/api/v1/recruit";
async function app(opts: { limit?: boolean } = {}) {
    const fastify: any = Fastify();
    if (opts.limit) await fastify.register(rateLimit, { global: true, max: 500, timeWindow: 60_000 });
    fastify.decorate("authenticate", async (request: any, reply: any) => {
        if (!request.headers.authorization) return reply.code(401).send({ success: false });
        request.auth = { userId: "u-1" };
    });
    await fastify.register(recruitAgencyRoutes);
    return fastify;
}
const auth = { authorization: "Bearer t" };

const ROUTES: Array<[string, string]> = [
    ["GET", "/clients"], ["GET", "/clients/check"], ["POST", "/clients"], ["GET", "/clients/c1"], ["PATCH", "/clients/c1"], ["DELETE", "/clients/c1"],
    ["GET", "/pool"], ["POST", "/pool/sync"], ["GET", "/pool/p1"], ["PATCH", "/pool/p1"], ["POST", "/jobs/j1/pool"],
    ["GET", "/jobs/j1/shortlists"], ["POST", "/jobs/j1/shortlists"], ["GET", "/shortlists/s1"], ["GET", "/shortlists/s1/preview"], ["PATCH", "/shortlists/s1"], ["DELETE", "/shortlists/s1"],
    ["POST", "/shortlists/s1/items"], ["PATCH", "/shortlists/s1/items/i1"], ["DELETE", "/shortlists/s1/items/i1"], ["POST", "/shortlists/s1/items/i1/draft-note"], ["POST", "/shortlists/s1/links"],
    ["PATCH", "/share-links/l1"], ["POST", "/share-links/l1/revoke"], ["GET", "/candidates/c1/agency"], ["PUT", "/candidates/c1/placement"],
    ["GET", "/placements"], ["GET", "/placements/summary"], ["PATCH", "/placements/p1"], ["DELETE", "/placements/p1"],
    ["GET", "/bd/daily-leads"], ["POST", "/bd/jobs-search"], ["POST", "/bd/hiring-managers"], ["POST", "/bd/lists"],
    ["GET", "/candidates/c1/contacts"], ["PUT", "/candidates/c1/contacts"], ["POST", "/candidates/c1/contacts/remove"], ["GET", "/pool/p1/contacts"], ["PUT", "/pool/p1/contacts"], ["POST", "/pool/p1/contacts/remove"],
];

const OLD = { ...process.env };
let agency = false;
beforeEach(() => {
    process.env.RECRUITER_SUITE = "on";
    agency = false;
    mocks.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
    mocks.query.mockReset().mockResolvedValue([]);
    mocks.queryOne.mockReset().mockImplementation(async (sql: string) => (/FROM recruit_settings/.test(sql) ? { agency_mode: agency ? 1 : 0, updated_at: null } : null));
});
afterEach(() => {
    process.env = { ...OLD };
});

describe("the agency routes", () => {
    it("the suite off: every route (settings too) is the shared 404 and nothing is queried", async () => {
        delete process.env.RECRUITER_SUITE;
        const f = await app();
        for (const [method, url] of [...ROUTES, ["GET", "/settings"], ["PATCH", "/settings"]] as Array<[string, string]>) {
            const res = await f.inject({ method, url: `${B}${url}`, headers: auth, payload: method === "GET" || method === "DELETE" ? undefined : {} });
            expect(res.statusCode, `${method} ${url}`).toBe(404);
            expect(res.json()).toEqual({ success: false, error: { code: "not_found", message: "Not found" } });
        }
        expect(mocks.queryOne).not.toHaveBeenCalled();
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("agency mode off: every route but /settings answers 409 agency_mode_off and writes nothing", async () => {
        const f = await app();
        for (const [method, url] of ROUTES) {
            const res = await f.inject({ method, url: `${B}${url}`, headers: auth, payload: method === "GET" || method === "DELETE" ? undefined : {} });
            expect(res.statusCode, `${method} ${url}`).toBe(409);
            expect(res.json().error.code).toBe("agency_mode_off");
        }
        expect(mocks.execute).not.toHaveBeenCalled();
        const s = await f.inject({ method: "GET", url: `${B}/settings`, headers: auth });
        expect(s.json()).toEqual({ success: true, data: { agency_mode: false, can_change: true, updated_at: null } });
    });

    it("settings: members and viewers cannot switch; an owner can; the body is checked first", async () => {
        const f = await app();
        for (const role of ["member", "viewer"]) {
            const res = await f.inject({ method: "PATCH", url: `${B}/settings`, headers: { ...auth, "x-test-role": role }, payload: { agency_mode: true } });
            expect(res.statusCode, role).toBe(403);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
        const bad = await f.inject({ method: "PATCH", url: `${B}/settings`, headers: auth, payload: { agency_mode: "yes" } });
        expect(bad.statusCode).toBe(400);
        const ok = await f.inject({ method: "PATCH", url: `${B}/settings`, headers: auth, payload: { agency_mode: true } });
        expect(ok.statusCode).toBe(200);
        expect(mocks.execute.mock.calls[0][0]).toMatch(/INSERT INTO recruit_settings/);
        expect(mocks.execute.mock.calls[0][1]).toEqual(["ws-1", 1, "u-1"]);
    });

    it("agency mode on: validation is a 400 with violations before any write; a viewer cannot write", async () => {
        agency = true;
        const f = await app();
        const cases: Array<[string, string, unknown]> = [
            ["POST", "/clients", { name: "" }],
            ["POST", "/clients", { name: "Acme", fee_percent: 150 }],
            ["POST", "/clients", { name: "Acme", workspace_id: "ws-2" }],
            ["POST", "/jobs/j1/shortlists", { fields: ["email"] }],
            ["POST", "/shortlists/s1/links", { expires_in_days: 365 }],
            ["PUT", "/candidates/c1/placement", { start_date: "March 2" }],
            ["POST", "/bd/jobs-search", { keywords: "", account_id: "a1" }],
            ["POST", "/bd/hiring-managers", { company_id: "acme", account_id: "a1" }],
            ["PUT", "/candidates/c1/contacts", {}],
            ["PUT", "/candidates/c1/contacts", { emails: Array.from({ length: 6 }, (_, i) => ({ value: `a${i}@b.co` })) }],
            ["PUT", "/candidates/c1/contacts", { phones: [{ value: "+1 555", label: "x" }] }],
            ["PUT", "/pool/p1/contacts", { emails: [{ value: "a@b.co" }], workspace_id: "ws-2" }],
        ];
        for (const [method, url, payload] of cases) {
            const res = await f.inject({ method, url: `${B}${url}`, headers: auth, payload: payload as any });
            expect(res.statusCode, `${method} ${url} ${JSON.stringify(payload)}`).toBe(400);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
        const v = await f.inject({ method: "POST", url: `${B}/clients`, headers: { ...auth, "x-test-role": "viewer" }, payload: { name: "Acme" } });
        expect(v.statusCode).toBe(403);
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(mocks.hide).toHaveBeenCalled();
    });
});

describe("the client's public page", () => {
    const P = "/api/v1/public/recruit-shortlist";
    it("needs no login; a malformed token never reaches the database; every inactive link is the same 404, not cached, not indexed", async () => {
        const f = await app();
        for (const t of ["short", "x".repeat(44), `${"a".repeat(42)}!`, "../../etc"]) {
            const res = await f.inject({ method: "GET", url: `${P}/${encodeURIComponent(t)}` });
            expect(res.statusCode, t).toBe(404);
            expect(res.json()).toEqual({ success: false, error: { code: "link_inactive", message: "This link is no longer active" } });
        }
        expect(mocks.queryOne).not.toHaveBeenCalled();
        // a well-formed unknown token: looked up by its hash only
        const tok = newToken();
        const res = await f.inject({ method: "GET", url: `${P}/${tok}`, headers: { "x-workspace-id": "ws-other" } });
        expect(res.statusCode).toBe(404);
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(res.headers["x-robots-tag"]).toBe("noindex, nofollow");
        expect(res.headers["referrer-policy"]).toBe("no-referrer");
        expect(mocks.queryOne).toHaveBeenCalledTimes(1);
        expect(mocks.queryOne.mock.calls[0][1]).toEqual([hashToken(tok)]);
        expect(JSON.stringify(mocks.queryOne.mock.calls)).not.toContain(tok);
        expect(JSON.stringify(mocks.queryOne.mock.calls)).not.toContain("ws-other");
    });

    it("an expired or revoked link is the same page; feedback is checked before anything is written", async () => {
        const f = await app();
        const tok = newToken();
        for (const link of [{ id: "l1", workspace_id: "ws-1", shortlist_id: "s1", revoked_at: new Date(), is_expired: 0 }, { id: "l1", workspace_id: "ws-1", shortlist_id: "s1", revoked_at: null, is_expired: 1 }]) {
            mocks.queryOne.mockReset().mockResolvedValueOnce(link);
            const res = await f.inject({ method: "GET", url: `${P}/${tok}` });
            expect(res.statusCode).toBe(404);
            expect(res.json().error.code).toBe("link_inactive");
        }
        const bad = await f.inject({ method: "POST", url: `${P}/${tok}/feedback`, payload: { item_id: "i1", verdict: "maybe" } });
        expect(bad.statusCode).toBe(400);
        const none = await f.inject({ method: "POST", url: `${P}/${tok}/feedback`, payload: { item_id: "i1" } });
        expect(none.statusCode).toBe(400);
        const extra = await f.inject({ method: "POST", url: `${P}/${tok}/feedback`, payload: { item_id: "i1", verdict: "interested", workspace_id: "ws-2" } });
        expect(extra.statusCode).toBe(400);
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("is rate limited: 60 page views and 20 answers a minute per visitor", async () => {
        const f = await app({ limit: true });
        const tok = newToken();
        let last = 0;
        for (let i = 0; i < 61; i++) last = (await f.inject({ method: "GET", url: `${P}/${tok}` })).statusCode;
        expect(last).toBe(429);
        let lastPost = 0;
        for (let i = 0; i < 21; i++) lastPost = (await f.inject({ method: "POST", url: `${P}/${tok}/feedback`, payload: { item_id: "i1", verdict: "interested" } })).statusCode;
        expect(lastPost).toBe(429);
    });
});
