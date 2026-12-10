/**
 * /api/v1/career (mocked database, mocked LinkedIn, mocked model): the flag (off is a 404 as if the routes did not exist, nothing is queried; status is
 * never gated), validation answers 400 before any write or LinkedIn call, a viewer cannot write, no own LinkedIn account is a 409 and NO call is made,
 * the shared daily cap answers 429, a LinkedIn 429 answers 429, AI credits used up answer 402, an incomplete model answer 503, and the burst guards.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({}) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: "ws-1", role: request.headers["x-test-role"] ?? "owner" };
    },
}));
vi.mock("../lib/tenant-references.js", () => ({ hideForeignReferencesOnRoutes: () => {}, findForeignReference: async () => null, mismatchedWorkspaceIds: () => [] }));
// the real Unipile client must never be reached from these tests
vi.mock("../lib/unipile.js", () => ({ unipileFetch: vi.fn(async () => { throw new Error("real Unipile call in a test"); }) }));

import careerRoutes, { aiBurst, linkedinBurst } from "../routes/career/index.js";
import { LinkedInBudgetExhausted, LinkedInRateLimited } from "../lib/linkedin-limits.js";
import { AiCreditsExhaustedError } from "../services/ai-credits/meter.js";

const B = "/api/v1/career";
const li = {
    searchJobs: vi.fn(), getJob: vi.fn(), getCompany: vi.fn(), searchPeople: vi.fn(), lookup: vi.fn(), ownProfile: vi.fn(),
};
const llm = vi.fn();
async function app() {
    const fastify: any = Fastify();
    fastify.decorate("authenticate", async (request: any) => {
        request.auth = { userId: "u-1" };
    });
    await fastify.register(careerRoutes, { llm, linkedin: () => li });
    return fastify;
}

const ACCOUNT = { id: "la-1", account_id: "uni-1", provider_id: "ACo-self", account_name: "Ana Diaz" };
/** queryOne answers by SQL: the own LinkedIn account, today's usage, a card, a profile. */
function db(over: { account?: any; calls?: number; app?: any; profile?: any; contact?: any } = {}) {
    mocks.queryOne.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM linkedin_accounts")) return over.account === undefined ? ACCOUNT : over.account;
        if (sql.includes("FROM linkedin_api_usage")) return { calls: over.calls ?? 0 };
        if (sql.includes("FROM career_applications WHERE id")) return over.app ?? null;
        if (sql.includes("FROM career_profiles")) return over.profile ?? null;
        if (sql.includes("FROM career_contacts WHERE id")) return over.contact ?? null;
        if (sql.includes("COUNT(*)")) return { n: 0 };
        return null;
    });
}

const OLD = { ...process.env };
beforeEach(() => {
    process.env.CAREERS_SUITE = "on";
    delete process.env.AI_CREDITS_MODE;
    mocks.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
    mocks.queryOne.mockReset().mockResolvedValue(null);
    mocks.query.mockReset().mockResolvedValue([]);
    for (const f of Object.values(li)) f.mockReset();
    llm.mockReset();
    linkedinBurst.reset();
    aiBurst.reset();
    db();
});
afterEach(() => {
    process.env = { ...OLD };
});

const RESUME = "Senior Product Designer at Acme for six years. Figma, user research, design systems, B2B SaaS. Led a team of four designers and shipped a new onboarding flow used by every customer. Ran weekly usability tests and wrote the research playbook.";
const APP = { id: "app-1", workspace_id: "ws-1", user_id: "u-1", job_id: null, title: "Product Designer", company_name: "Acme", description: "We need a product designer. Requirements: Figma, user research, design systems and SQL. You will work with product managers.", stage: "saved" };

describe("flag", () => {
    it("off: every route but status is a 404 not_found and nothing is queried or called", async () => {
        delete process.env.CAREERS_SUITE;
        const f = await app();
        const routes: [string, string][] = [
            ["GET", "/home"], ["GET", "/profile"], ["PUT", "/profile"], ["POST", "/profile/linkedin"], ["GET", "/profile/tips"], ["POST", "/profile/tips"], ["GET", "/lookup?type=location&q=lo"],
            ["POST", "/jobs/search"], ["GET", "/jobs/alerts"], ["GET", "/jobs/123"], ["PATCH", "/jobs/x"], ["GET", "/searches"], ["POST", "/searches"], ["PATCH", "/searches/x"], ["DELETE", "/searches/x"],
            ["GET", "/applications"], ["POST", "/applications"], ["GET", "/applications/x"], ["PATCH", "/applications/x"], ["DELETE", "/applications/x"], ["POST", "/applications/x/notes"],
            ["POST", "/applications/x/match"], ["POST", "/applications/x/ai/fit"], ["POST", "/applications/x/docs/fit"], ["POST", "/applications/x/people"], ["POST", "/applications/x/list"], ["PATCH", "/contacts/x"], ["DELETE", "/contacts/x"], ["POST", "/contacts/x/note"],
        ];
        for (const [method, url] of routes) {
            const res = await f.inject({ method: method as any, url: `${B}${url}`, payload: method === "GET" || method === "DELETE" ? undefined : {} });
            expect(res.statusCode, `${method} ${url}`).toBe(404);
            expect(res.json()).toEqual({ success: false, error: { code: "not_found", message: "Not found" } });
        }
        expect(mocks.query).not.toHaveBeenCalled();
        expect(mocks.queryOne).not.toHaveBeenCalled();
        expect(mocks.execute).not.toHaveBeenCalled();
        for (const fn of Object.values(li)) expect(fn).not.toHaveBeenCalled();
        expect(llm).not.toHaveBeenCalled();
        expect((await f.inject({ method: "GET", url: `${B}/status` })).json()).toEqual({ success: true, data: { enabled: false } });
    });
    it("on for listed workspaces only", async () => {
        process.env.CAREERS_SUITE = "ws-9,ws-1";
        const f = await app();
        expect((await f.inject({ method: "GET", url: `${B}/status` })).json().data.enabled).toBe(true);
        expect((await f.inject({ method: "GET", url: `${B}/searches` })).statusCode).toBe(200);
        process.env.CAREERS_SUITE = "ws-9";
        expect((await f.inject({ method: "GET", url: `${B}/searches` })).statusCode).toBe(404);
    });
});

describe("validation and roles", () => {
    it("bad bodies are a 400 with violations, before any write or LinkedIn call", async () => {
        const f = await app();
        const cases: [string, string, any][] = [
            ["PUT", "/profile", {}], ["PUT", "/profile", { workspace_id: "ws-evil" }], ["PUT", "/profile", { target_titles: Array(11).fill("x") }], ["PUT", "/profile", { salary_currency: "euro" }],
            ["POST", "/jobs/search", { filters: { keywords: "" } }], ["POST", "/jobs/search", { filters: { keywords: "x", min_salary: { currency: "USD", value: 41 } } }],
            ["POST", "/searches", { filters: { keywords: "x" }, user_id: "u-2" }], ["POST", "/applications", { title: "x" }], ["POST", "/applications", { title: "x", company_name: "y", url: "http://insecure.example" }],
            ["POST", "/applications", { linkedin_job_id: "abc" }], ["PATCH", "/applications/a", { stage: "hired" }], ["PATCH", "/applications/a", { applied_at: "07/11/2026" }], ["PATCH", "/applications/a", {}],
            ["POST", "/applications/a/notes", { body: "" }], ["PATCH", "/contacts/c", { status: "ghosted" }], ["POST", "/applications/a/list", { contact_ids: [] }], ["PATCH", "/jobs/j", {}],
        ];
        for (const [method, url, payload] of cases) {
            const res = await f.inject({ method: method as any, url: `${B}${url}`, payload });
            expect(res.statusCode, `${method} ${url} ${JSON.stringify(payload)}`).toBe(400);
            expect(res.json().success).toBe(false);
        }
        expect((await f.inject({ method: "GET", url: `${B}/lookup?type=school&q=ab` })).statusCode).toBe(400);
        expect((await f.inject({ method: "GET", url: `${B}/lookup?type=location&q=a` })).statusCode).toBe(400);
        expect((await f.inject({ method: "GET", url: `${B}/applications?stage=hired` })).statusCode).toBe(400);
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(li.searchJobs).not.toHaveBeenCalled();
        expect(li.lookup).not.toHaveBeenCalled();
    });
    it("a viewer can read but not write, and nothing is written or called", async () => {
        db({ app: APP, profile: { resume_text: RESUME } });
        const f = await app();
        const h = { "x-test-role": "viewer" };
        expect((await f.inject({ method: "GET", url: `${B}/profile`, headers: h })).statusCode).toBe(200);
        for (const [method, url, payload] of [
            ["PUT", "/profile", { resume_text: "x" }], ["POST", "/searches", { filters: { keywords: "x" } }], ["POST", "/applications", { title: "x", company_name: "y" }],
            ["PATCH", "/applications/app-1", { stage: "applied" }], ["POST", "/applications/app-1/ai/fit", undefined], ["POST", "/applications/app-1/people", undefined], ["POST", "/profile/linkedin", undefined],
        ] as const) {
            const res = await f.inject({ method, url: `${B}${url}`, headers: h, payload: payload as any });
            expect(res.statusCode, `${method} ${url}`).toBe(403);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(llm).not.toHaveBeenCalled();
        for (const fn of Object.values(li)) expect(fn).not.toHaveBeenCalled();
    });
    it("an unknown AI kind is a 404", async () => {
        const f = await app();
        expect((await f.inject({ method: "POST", url: `${B}/applications/app-1/ai/resignation_letter` })).statusCode).toBe(404);
    });
});

describe("LinkedIn safety", () => {
    it("no own LinkedIn account: 409 and no call", async () => {
        db({ account: null });
        const f = await app();
        const res = await f.inject({ method: "POST", url: `${B}/jobs/search`, payload: { filters: { keywords: "designer" } } });
        expect(res.statusCode).toBe(409);
        expect(res.json().error.code).toBe("no_linkedin_account");
        expect(li.searchJobs).not.toHaveBeenCalled();
        // only the person's OWN account is looked for: workspace AND user
        const [sql, params] = mocks.queryOne.mock.calls.find(([s]) => String(s).includes("FROM linkedin_accounts"))!;
        expect(sql).toContain("user_id = ?");
        expect(params).toEqual(["ws-1", "u-1"]);
    });
    it("the shared daily cap used up (spendCall refuses) is a 429 linkedin_budget; a LinkedIn 429 is a 429 linkedin_rate_limited", async () => {
        const f = await app();
        li.searchJobs.mockRejectedValueOnce(new LinkedInBudgetExhausted());
        const a = await f.inject({ method: "POST", url: `${B}/jobs/search`, payload: { filters: { keywords: "designer" } } });
        expect(a.statusCode).toBe(429);
        expect(a.json().error.code).toBe("linkedin_budget");
        li.searchJobs.mockRejectedValueOnce(new LinkedInRateLimited());
        const b = await f.inject({ method: "POST", url: `${B}/jobs/search`, payload: { filters: { keywords: "designer" } } });
        expect(b.json().error.code).toBe("linkedin_rate_limited");
        li.searchJobs.mockRejectedValueOnce(new Error("Unipile 500: secret internal detail"));
        const c = await f.inject({ method: "POST", url: `${B}/jobs/search`, payload: { filters: { keywords: "designer" } } });
        expect(c.statusCode).toBe(503);
        expect(c.body).not.toContain("secret internal detail");
    });
    it("the people finder does not start when the account has fewer calls left than it needs", async () => {
        db({ app: { ...APP, company_linkedin_id: "1441" }, calls: 449 });
        const f = await app();
        const res = await f.inject({ method: "POST", url: `${B}/applications/app-1/people` });
        expect(res.statusCode).toBe(429);
        expect(res.json().error.code).toBe("linkedin_budget");
        expect(li.searchPeople).not.toHaveBeenCalled();
    });
    it("the search sends the validated filters as the Unipile body, and keeps the cards", async () => {
        li.searchJobs.mockResolvedValue({ items: [{ linkedin_job_id: "77", title: "Designer", company_name: "Acme", company_linkedin_id: "1", location: "Remote", url: "https://www.linkedin.com/jobs/view/77/", posted_at: null }], cursor: "c2" });
        const f = await app();
        const res = await f.inject({ method: "POST", url: `${B}/jobs/search`, payload: { filters: { keywords: "designer", work_modes: ["remote"] } } });
        expect(res.statusCode).toBe(200);
        expect(li.searchJobs).toHaveBeenCalledWith({ api: "classic", category: "jobs", keywords: "designer", presence: ["remote"] }, null, 25);
        expect(res.json().data).toMatchObject({ next_cursor: "c2", items: [{ linkedin_job_id: "77", application_id: null }] });
        expect(mocks.execute.mock.calls.some(([sql]) => String(sql).includes("INSERT IGNORE INTO career_jobs"))).toBe(true);
    });
    it("a burst of LinkedIn lookups is slowed down before LinkedIn sees it", async () => {
        li.lookup.mockResolvedValue([]);
        const f = await app();
        let last = 0;
        for (let i = 0; i < 21; i++) last = (await f.inject({ method: "GET", url: `${B}/lookup?type=location&q=lon` })).statusCode;
        expect(last).toBe(429);
        expect(li.lookup).toHaveBeenCalledTimes(20);
    });
});

describe("AI", () => {
    it("needs resume text first: 400 and no model call", async () => {
        db({ app: APP, profile: { resume_text: "short" } });
        const f = await app();
        const res = await f.inject({ method: "POST", url: `${B}/applications/app-1/ai/fit` });
        expect(res.statusCode).toBe(400);
        expect(llm).not.toHaveBeenCalled();
    });
    it("writes, keeps the document and the keyword score", async () => {
        db({ app: APP, profile: { resume_text: RESUME } });
        llm.mockResolvedValue({ score: 72, verdict: "Good fit", strengths: ["Figma"], gaps: ["SQL"], advice: ["Reach the hiring manager"] });
        const f = await app();
        const res = await f.inject({ method: "POST", url: `${B}/applications/app-1/ai/fit` });
        expect(res.statusCode).toBe(200);
        expect(res.json().data).toMatchObject({ kind: "fit", body: { score: 72, verdict: "Good fit" } });
        expect(llm.mock.calls[0][0].prompt).toContain("Never invent");
        expect(mocks.execute.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO career_documents"))).toBe(true);
        expect(mocks.execute.mock.calls.some(([sql]) => String(sql).includes("SET fit_score"))).toBe(true);
    });
    it("credits used up: 402; an incomplete answer: 503 and nothing kept", async () => {
        db({ app: APP, profile: { resume_text: RESUME } });
        const f = await app();
        llm.mockRejectedValueOnce(new AiCreditsExhaustedError());
        const a = await f.inject({ method: "POST", url: `${B}/applications/app-1/ai/tailor` });
        expect(a.statusCode).toBe(402);
        expect(a.json().error.code).toBe("ai_credits_exhausted");
        llm.mockResolvedValueOnce({ summary: "", bullets: [] });
        const b = await f.inject({ method: "POST", url: `${B}/applications/app-1/ai/tailor` });
        expect(b.statusCode).toBe(503);
        expect(mocks.execute.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO career_documents"))).toBe(false);
    });
    it("profile tips need the LinkedIn profile read first", async () => {
        const f = await app();
        expect((await f.inject({ method: "POST", url: `${B}/profile/tips` })).statusCode).toBe(400);
        expect(llm).not.toHaveBeenCalled();
    });
});
