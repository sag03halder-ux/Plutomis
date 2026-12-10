/** The Daily ICP leads endpoints on /api/v1/lead-sheets: who may call them, what they refuse, and what they pass on. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn(), run: vi.fn(), suggest: vi.fn(), keywords: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute }));
vi.mock("../middleware/workspace-guard.js", () => ({ verifyWorkspaceAccess: async (request: any) => { request.workspace = { id: String(request.headers["x-workspace-id"] ?? "") }; } }));
vi.mock("../lib/posthog-capture.js", () => ({ captureLeadSheetImported: () => undefined }));
vi.mock("../services/daily-leads/daily-leads.service.js", () => ({ ICP_DAILY_SHEET_TYPE: "icp_daily", runDailyLeadsForSheet: mocks.run }));
vi.mock("../services/daily-leads/icp-suggest.service.js", () => ({ suggestIcp: mocks.suggest }));
vi.mock("../services/job-roles.service.js", () => ({ suggestKeywords: mocks.keywords }));

const ICP = { job_keywords: ["head of sales"], daily_target: 14 };
let app: any;
let n = 0;
const sheetId = () => `sheet-${++n}`;
const headers = (ws = "ws-1") => ({ "x-workspace-id": ws });
const post = (url: string, payload: any = {}, ws = "ws-1") => app.inject({ method: "POST", url, payload, headers: headers(ws) });

beforeAll(async () => {
    app = Fastify();
    app.decorateRequest("auth", null);
    app.decorateRequest("workspace", null);
    app.decorate("authenticate", async (request: any) => { request.auth = { userId: "u1" }; });
    await app.register((await import("../routes/lead-sheets/index.js")).default);
    await app.ready();
});
afterAll(async () => { if (app) await app.close(); });
beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.queryOne.mockResolvedValue(null);
    mocks.keywords.mockResolvedValue(0);
    process.env.DAILY_LEADS_ENABLED = "true";
});
afterEach(() => { delete process.env.DAILY_LEADS_ENABLED; delete process.env.SEARXNG_URL; });

describe("GET daily-leads-status", () => {
    it("says whether the feature and the search extra are on", async () => {
        let res = await app.inject({ method: "GET", url: "/api/v1/lead-sheets/daily-leads-status", headers: headers() });
        expect(res.json().data).toEqual({ enabled: true, search_evidence: false });
        process.env.SEARXNG_URL = "http://search.test";
        delete process.env.DAILY_LEADS_ENABLED;
        res = await app.inject({ method: "GET", url: "/api/v1/lead-sheets/daily-leads-status", headers: headers() });
        expect(res.json().data).toEqual({ enabled: false, search_evidence: true });
    });
});

describe("POST icp-suggestion", () => {
    it("is refused while the feature is off, and passes the description on when it is on", async () => {
        delete process.env.DAILY_LEADS_ENABLED;
        expect((await post("/api/v1/lead-sheets/icp-suggestion", { description: "We sell CRM add-ons" })).statusCode).toBe(403);
        expect(mocks.suggest).not.toHaveBeenCalled();
        process.env.DAILY_LEADS_ENABLED = "true";
        mocks.suggest.mockResolvedValue({ job_keywords: ["head of sales"] });
        const res = await post("/api/v1/lead-sheets/icp-suggestion", { description: "We sell CRM add-ons" }, "ws-sug-a");
        expect(res.statusCode).toBe(200);
        expect(res.json().data).toEqual({ job_keywords: ["head of sales"] });
        expect(mocks.suggest).toHaveBeenCalledWith("We sell CRM add-ons");
    });
    it("shows a bad description as a 400 and any other failure as a 503 without the internal reason", async () => {
        mocks.suggest.mockRejectedValueOnce(Object.assign(new Error("Describe what you sell in a sentence or two"), { statusCode: 400 }));
        const bad = await post("/api/v1/lead-sheets/icp-suggestion", { description: "x" }, "ws-sug-b");
        expect(bad.statusCode).toBe(400);
        expect(bad.json().error.message).toMatch(/Describe what you sell/);
        mocks.suggest.mockRejectedValueOnce(new Error("GROQ_API_KEY is not set"));
        const down = await post("/api/v1/lead-sheets/icp-suggestion", { description: "We sell payroll tools" }, "ws-sug-b");
        expect(down.statusCode).toBe(503);
        expect(JSON.stringify(down.json())).not.toMatch(/GROQ/);
    });
    it("lets one workspace ask 20 times an hour, not a 21st, and does not count another workspace's questions", async () => {
        mocks.suggest.mockResolvedValue({});
        for (let i = 0; i < 20; i++) expect((await post("/api/v1/lead-sheets/icp-suggestion", { description: "We sell payroll tools" }, "ws-sug-c")).statusCode).toBe(200);
        expect((await post("/api/v1/lead-sheets/icp-suggestion", { description: "We sell payroll tools" }, "ws-sug-c")).statusCode).toBe(429);
        expect((await post("/api/v1/lead-sheets/icp-suggestion", { description: "We sell payroll tools" }, "ws-sug-d")).statusCode).toBe(200);
    });
});

describe("POST daily-leads/run", () => {
    const run = (id: string, payload: any = {}, ws = "ws-1") => post(`/api/v1/lead-sheets/${id}/daily-leads/run`, payload, ws);
    const sheetExists = () => mocks.queryOne.mockImplementation(async (sql: string) => (/FROM lead_sheets/.test(sql) ? { id: "x" } : null));

    it("is refused while the feature is off", async () => {
        delete process.env.DAILY_LEADS_ENABLED;
        expect((await run(sheetId())).statusCode).toBe(403);
        expect(mocks.run).not.toHaveBeenCalled();
    });
    it("is a dry run unless the caller says dry_run is false", async () => {
        sheetExists();
        mocks.run.mockResolvedValue({ status: "ok", dry_run: true });
        await run(sheetId());
        await run(sheetId(), { dry_run: true });
        await run(sheetId(), { dry_run: "no" });
        await run(sheetId(), { dry_run: false });
        expect(mocks.run.mock.calls.map(([, o]) => o.dryRun)).toEqual([true, true, true, false]);
    });
    it("only runs a sheet of the caller's workspace", async () => {
        const id = sheetId();
        expect((await run(id)).statusCode).toBe(404);                              // queryOne finds nothing for this workspace
        expect(mocks.run).not.toHaveBeenCalled();
        sheetExists();
        mocks.run.mockResolvedValue({ status: "ok" });
        await run(id);
        expect(mocks.run).toHaveBeenCalledWith(id, expect.objectContaining({ workspaceId: "ws-1" }));
    });
    it("makes the caller wait between runs of one sheet, but not between different sheets", async () => {
        sheetExists();
        mocks.run.mockResolvedValue({ status: "ok" });
        const id = sheetId();
        expect((await run(id)).statusCode).toBe(200);
        expect((await run(id)).statusCode).toBe(429);
        expect((await run(sheetId())).statusCode).toBe(200);
    });
    it("maps what the service answers to a status code, and lets a refused run be retried at once", async () => {
        sheetExists();
        const id = sheetId();
        for (const [status, code] of [["wrong_type", 400], ["invalid_icp", 400], ["no_account", 400], ["already_running", 409], ["not_found", 404], ["backlog", 200], ["account_budget", 200]] as const) {
            mocks.run.mockResolvedValueOnce({ status });
            const res = await run(id);
            expect(res.statusCode, status).toBe(code);
            expect(res.json().success, status).toBe(false);
            expect(res.json().data.status).toBe(status);
        }
        mocks.run.mockResolvedValueOnce({ status: "ok", inserted: 3 });
        const ok = await run(id);                                                   // none of the refused runs started the wait
        expect(ok.statusCode).toBe(200);
        expect(ok.json().success).toBe(true);
    });
});

describe("creating and updating a daily leads sheet", () => {
    const account = (ok: boolean) => mocks.queryOne.mockImplementation(async (sql: string) => {
        if (/FROM linkedin_accounts/.test(sql)) return ok ? { id: "acc-1" } : null;
        if (/SELECT \* FROM lead_sheets WHERE id = \? LIMIT 1/.test(sql)) return { id: "new", type: "icp_daily", icp_config: JSON.stringify(ICP) };
        return null;
    });
    const create = (payload: any) => post("/api/v1/lead-sheets", { name: "Daily", type: "icp_daily", linkedin_account_id: "acc-1", ...payload });

    it("refuses an invalid or missing ICP", async () => {
        account(true);
        for (const icp_config of [undefined, null, {}, { job_keywords: [] }, { job_keywords: ["x"] }, { job_keywords: ["head of sales"], daily_target: 99 }]) {
            expect((await create({ icp_config })).statusCode, JSON.stringify(icp_config)).toBe(400);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("refuses a LinkedIn account that is not the workspace's, so a sheet cannot spend someone else's account", async () => {
        account(false);
        const res = await create({ icp_config: ICP });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.message).toMatch(/LinkedIn account of this workspace/);
        const [sql, params] = mocks.queryOne.mock.calls.find(([s]) => /FROM linkedin_accounts/.test(s))!;
        expect(sql).toMatch(/workspace_id = \?/);
        expect(params).toEqual(["acc-1", "ws-1"]);
        expect(mocks.execute).not.toHaveBeenCalled();
        account(true);
        expect((await create({ linkedin_account_id: undefined, linkedin_account_ids: ["acc-1"], icp_config: ICP })).statusCode).toBe(201);
        expect((await create({ linkedin_account_id: undefined, icp_config: ICP })).statusCode).toBe(400);   // no account at all
    });
    it("stores the ICP with its defaults filled in", async () => {
        account(true);
        const res = await create({ icp_config: { job_keywords: ["head of sales"] } });
        expect(res.statusCode).toBe(201);
        const insert = mocks.execute.mock.calls.find(([sql]) => /INSERT INTO lead_sheets/.test(sql))!;
        expect(insert[0]).toContain("icp_config");
        const stored = JSON.parse(insert[1].find((v: unknown) => typeof v === "string" && v.startsWith("{")));
        expect(stored).toEqual({ job_keywords: ["head of sales"], daily_target: 14, max_people_per_company: 2 });
    });
    it("leaves other sheet types alone: no ICP, no account check", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => (/SELECT \* FROM lead_sheets WHERE id = \? LIMIT 1/.test(sql) ? { id: "new", type: "linkedin_search" } : null));
        const res = await post("/api/v1/lead-sheets", { name: "Search", type: "linkedin_search" });
        expect(res.statusCode).toBe(201);
        expect(mocks.queryOne.mock.calls.some(([s]) => /FROM linkedin_accounts/.test(s))).toBe(false);
        expect(mocks.execute.mock.calls.find(([sql]) => /INSERT INTO lead_sheets/.test(sql))![0]).not.toContain("icp_config");
    });
    it("updates the ICP only on a daily leads sheet and only with a valid one", async () => {
        const put = (type: string, payload: any) => {
            mocks.queryOne.mockImplementation(async (sql: string) => (/FROM lead_sheets WHERE id = \? AND workspace_id = \?/.test(sql) ? { id: "s", type } : /SELECT \* FROM lead_sheets/.test(sql) ? { id: "s", type, icp_config: null } : { id: "acc-1" }));
            return app.inject({ method: "PUT", url: "/api/v1/lead-sheets/s", payload, headers: headers() });
        };
        expect((await put("linkedin_search", { icp_config: ICP })).statusCode).toBe(400);
        expect((await put("icp_daily", { icp_config: { job_keywords: [] } })).statusCode).toBe(400);
        mocks.execute.mockClear();
        expect((await put("icp_daily", { icp_config: ICP })).statusCode).toBe(200);
        const update = mocks.execute.mock.calls.find(([sql]) => /UPDATE lead_sheets SET/.test(sql))!;
        expect(update[0]).toContain("icp_config = ?");
    });
    it("suggests the sheet's keywords to the job roles list on create and on update, and a failure there never blocks the save", async () => {
        account(true);
        expect((await create({ icp_config: { job_keywords: ["lead generation specialist", "head of sales"] } })).statusCode).toBe(201);
        expect(mocks.keywords).toHaveBeenCalledWith(["lead generation specialist", "head of sales"], { workspaceId: "ws-1", userId: "u1" });
        mocks.keywords.mockRejectedValueOnce(new Error("db down"));
        expect((await create({ icp_config: ICP })).statusCode).toBe(201);
        mocks.keywords.mockClear();
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM lead_sheets WHERE id = \? AND workspace_id = \?/.test(sql) ? { id: "s", type: "icp_daily" } : /SELECT \* FROM lead_sheets/.test(sql) ? { id: "s", type: "icp_daily" } : null));
        const put = (payload: any) => app.inject({ method: "PUT", url: "/api/v1/lead-sheets/s", payload, headers: headers() });
        expect((await put({ icp_config: { job_keywords: ["appointment setter"] } })).statusCode).toBe(200);
        expect(mocks.keywords).toHaveBeenCalledWith(["appointment setter"], { workspaceId: "ws-1", userId: "u1" });
        mocks.keywords.mockClear();
        expect((await put({ name: "Renamed" })).statusCode).toBe(200);
        expect(mocks.keywords).not.toHaveBeenCalled();
    });
    it("suggests nothing for other sheet types or for an invalid ICP", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => (/SELECT \* FROM lead_sheets WHERE id = \? LIMIT 1/.test(sql) ? { id: "new", type: "linkedin_search" } : null));
        await post("/api/v1/lead-sheets", { name: "Search", type: "linkedin_search" });
        account(true);
        expect((await create({ icp_config: { job_keywords: [] } })).statusCode).toBe(400);
        expect(mocks.keywords).not.toHaveBeenCalled();
    });
    it("refuses to move a daily leads sheet to another workspace's LinkedIn account", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM lead_sheets WHERE id = \? AND workspace_id = \?/.test(sql) ? { id: "s", type: "icp_daily" } : null));
        const res = await app.inject({ method: "PUT", url: "/api/v1/lead-sheets/s", payload: { linkedin_account_id: "someone-elses" }, headers: headers() });
        expect(res.statusCode).toBe(400);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});

describe("GET icp-insights", () => {
    const get = (id: string, ws = "ws-1") => app.inject({ method: "GET", url: `/api/v1/lead-sheets/${id}/icp-insights`, headers: headers(ws) });
    it("is a 404 for another workspace's sheet and for a sheet of another type", async () => {
        expect((await get("s1")).statusCode).toBe(404);
        mocks.queryOne.mockResolvedValue({ id: "s1", type: "linkedin_search" });
        expect((await get("s1")).statusCode).toBe(404);
        expect(mocks.query).not.toHaveBeenCalled();
    });
    it("reads only the daily leads of that sheet and says nothing until enough were contacted", async () => {
        mocks.queryOne.mockResolvedValue({ id: "s1", type: "icp_daily" });
        mocks.query.mockResolvedValue([{ company_headcount: 30, company_industry: "Software", status: "accepted" }]);
        const res = await get("s1");
        expect(res.statusCode).toBe(200);
        expect(res.json().data).toMatchObject({ enough: false, contacted: 1, accepted: 1 });
        const [sql, params] = mocks.query.mock.calls[0];
        expect(sql).toMatch(/lead_sheet_id = \?/);
        expect(sql).toMatch(/daily_batch_date IS NOT NULL/);
        expect(params).toEqual(["s1"]);
        const scope = mocks.queryOne.mock.calls[0];
        expect(scope[0]).toMatch(/workspace_id = \?/);
        expect(scope[1]).toEqual(["s1", "ws-1"]);
    });
});
