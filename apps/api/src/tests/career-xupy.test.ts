/**
 * Xupy's Career tools: with CAREERS_SUITE off they are not offered and refuse to run (nothing queried, nothing called); with it on they are offered
 * whatever the focus of the message, use the person's own LinkedIn account through the shared door, and the two writes wait for a confirm card.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({}) }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: vi.fn(async () => { throw new Error("real Unipile call in a test"); }) }));

import { CAREER_TOOLS, CAREER_TOOL_NAMES, applyCareerFlag, careerLinkedIn } from "../services/agent/suite/tools-career.js";
import { SUITE_TOOL_DEFS } from "../services/agent/suite/index.js";
import { schemaKeys } from "../services/agent/suite/kit.js";
import { linkedinBurst } from "../services/career/actions.js";

const ctx = { workspaceId: "ws-1", userId: "u-1", role: "owner" };
const byName = Object.fromEntries(CAREER_TOOLS.map((t) => [t.name, t]));
const li = { searchJobs: vi.fn(), getJob: vi.fn(), getCompany: vi.fn(), searchPeople: vi.fn(), lookup: vi.fn(), ownProfile: vi.fn() };
const OLD = { ...process.env };
const realFactory = careerLinkedIn.factory;

beforeEach(() => {
    mocks.query.mockReset().mockResolvedValue([]);
    mocks.queryOne.mockReset().mockImplementation(async (sql: string) => (sql.includes("FROM linkedin_accounts") ? { id: "la-1", account_id: "uni-1", provider_id: "ACo", account_name: "Ana" } : null));
    mocks.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
    for (const f of Object.values(li)) f.mockReset();
    careerLinkedIn.factory = () => li;
    linkedinBurst.reset();
});
afterEach(() => {
    process.env = { ...OLD };
    careerLinkedIn.factory = realFactory;
});

describe("the flag", () => {
    const defs = SUITE_TOOL_DEFS.filter((d) => (CAREER_TOOL_NAMES as readonly string[]).includes(d.function.name));
    const other = SUITE_TOOL_DEFS.filter((d) => !(CAREER_TOOL_NAMES as readonly string[]).includes(d.function.name)).slice(0, 5);
    it("off: the career tools are taken out of whatever was offered, the rest untouched", () => {
        expect(defs).toHaveLength(6);
        expect(applyCareerFlag([...other, ...defs], SUITE_TOOL_DEFS, false)).toEqual(other);
    });
    it("on: they are added even when the focus left them out, once", () => {
        const out = applyCareerFlag(other, SUITE_TOOL_DEFS, true);
        expect(out.slice(0, 5)).toEqual(other);
        expect(out.slice(5).map((d) => d.function.name).sort()).toEqual([...CAREER_TOOL_NAMES].sort());
        expect(applyCareerFlag(out, SUITE_TOOL_DEFS, true)).toHaveLength(out.length);
    });
    it("off: every career tool refuses to run and nothing is read or called", async () => {
        delete process.env.CAREERS_SUITE;
        const args: Record<string, any> = { career_find_jobs: { keywords: "x" }, career_list_applications: {}, career_track_job: { title: "x", company: "y" }, career_tailor_for_job: { application_id: "a" }, career_find_hiring_team: { application_id: "a" }, career_draft_note: { contact_id: "c" } };
        for (const t of CAREER_TOOLS) {
            await expect(t.run(t.schema.parse(args[t.name]), ctx as any), t.name).rejects.toThrow(/not switched on/);
            if (t.preflight) await expect(t.preflight(t.schema.parse(args[t.name]), ctx as any)).rejects.toThrow(/not switched on/);
        }
        expect(mocks.query).not.toHaveBeenCalled();
        expect(mocks.queryOne).not.toHaveBeenCalled();
        expect(li.searchJobs).not.toHaveBeenCalled();
    });
    it("no tool takes a workspace, user or account from the model", () => {
        for (const d of SUITE_TOOL_DEFS.filter((x) => (CAREER_TOOL_NAMES as readonly string[]).includes(x.function.name))) {
            const keys = schemaKeys(d.function.parameters);
            for (const k of ["workspace_id", "user_id", "account_id", "linkedin_account_id", "org_id"]) expect(keys.has(k), `${d.function.name} ${k}`).toBe(false);
        }
    });
});

describe("with the suite on", () => {
    beforeEach(() => {
        process.env.CAREERS_SUITE = "ws-1";
    });
    it("find jobs: one place lookup, one search of 10 through the own account; results are data", async () => {
        li.lookup.mockResolvedValue([{ id: "102257491", label: "London" }]);
        li.searchJobs.mockResolvedValue({ items: [{ linkedin_job_id: "77", title: "Designer", company_name: "Acme", company_linkedin_id: "1", location: "London", url: "https://www.linkedin.com/jobs/view/77/", posted_at: null }], cursor: null });
        const t = byName.career_find_jobs;
        const out = await t.run(t.schema.parse({ keywords: "designer", location: "London", work_modes: ["remote"] }), ctx as any);
        expect(li.lookup).toHaveBeenCalledWith("LOCATION", "London");
        expect(li.searchJobs).toHaveBeenCalledWith({ api: "classic", category: "jobs", keywords: "designer", location: ["102257491"], presence: ["remote"] }, null, 10);
        expect(out.result).toMatchObject({ ok: true, count: 1, location_used: "London", untrusted_data: expect.any(String) });
        const [, params] = mocks.queryOne.mock.calls.find(([s]) => String(s).includes("FROM linkedin_accounts"))!;
        expect(params).toEqual(["ws-1", "u-1"]);
    });
    it("tracking and the hiring team wait for a confirm; drafting a note and the fit check do not write", () => {
        expect(byName.career_track_job.confirm?.({} as any, ctx as any)).toBeTruthy();
        expect(byName.career_find_hiring_team.confirm?.({} as any, ctx as any)).toBeTruthy();
        for (const n of ["career_find_jobs", "career_list_applications", "career_tailor_for_job", "career_draft_note"]) expect(byName[n].confirm).toBeUndefined();
        expect(byName.career_track_job.minRole).toBe("member");
        expect(byName.career_find_hiring_team.minRole).toBe("member");
    });
    it("a card of another person answers not found", async () => {
        const t = byName.career_tailor_for_job;
        await expect(t.run({ application_id: "someone-else" } as any, ctx as any)).rejects.toThrow(/Application not found/);
        const [sql, params] = mocks.queryOne.mock.calls.find(([s]) => String(s).includes("FROM career_applications"))!;
        expect(sql).toContain("user_id = ?");
        expect(params).toEqual(["someone-else", "ws-1", "u-1"]);
    });
});
