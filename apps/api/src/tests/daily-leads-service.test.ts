import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn(), findDailyLeads: vi.fn(), unipileFetch: vi.fn(), findPostLeads: vi.fn(), findChampionLeads: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: mocks.unipileFetch }));
vi.mock("../services/daily-leads/daily-leads.engine.js", async (importOriginal) => ({ ...(await importOriginal<any>()), findDailyLeads: mocks.findDailyLeads }));
vi.mock("../services/daily-leads/member-sources.engine.js", async (importOriginal) => ({ ...(await importOriginal<any>()), findPostLeads: mocks.findPostLeads, findChampionLeads: mocks.findChampionLeads }));

import { runDailyLeadsForSheet } from "../services/daily-leads/daily-leads.service.js";
import { LinkedInBudgetExhausted } from "../lib/linkedin-limits.js";

const ICP = JSON.stringify({ job_keywords: ["head of sales"], daily_target: 14 });
const sheet = (over: Record<string, unknown> = {}) => ({ id: "s1", workspace_id: "w1", type: "icp_daily", icp_config: ICP, linkedin_account_id: "acc1", linkedin_account_ids: "[]", ...over });
const account = { id: "acc1", account_id: "uni-1", status: "active" };
const lead = (n: number) => ({
    profile_id: `p${n}`, member_urn: null, name: `Person ${n}`, first_name: "Person", last_name: `${n}`, profile_url: `https://li/p${n}`, profile_picture_url: null,
    location: "NY", headline: "CEO", shared_connections_count: 0, revenue_label: "Est. $2.5M to $20M", revenue_source: "estimate",
    signal_summary: "Hiring: Head of Sales", signal_job_title: "Head of Sales", signal_job_url: "https://jobs/1",
    technologies: n === 1 ? [{ name: "HubSpot", category: "CRM" }] : [], intent_signals: n === 1 ? [{ key: "leader_hire", label: "Hiring a leader: Head of Sales" }] : [], intent_level: n === 1 ? "medium" : "low",
    evidence: n === 1 ? [{ kind: "funding", text: "$29.2M (Tracxn)", source: "Tracxn", url: null }] : [],
    company: { company_id: "c1", name: "Acme", website: "https://acme.com", domain: "acme.com", employee_count: 60, headcount_growth_12m: 8, founded_year: 2015, industry: "Software" },
});
const stats = { target: 14, added: 2, stopped: "no_more_jobs" };
const executed = () => mocks.execute.mock.calls.map(([sql]) => String(sql));

let waiting = 0;
let addedToday = 0;
let usageCalls = 0;
beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    waiting = 0;
    addedToday = 0;
    usageCalls = 0;
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.queryOne.mockImplementation(async (sql: string) => {
        if (/FROM lead_sheets/.test(sql)) return sheet();
        if (/FROM linkedin_accounts/.test(sql)) return account;
        if (/daily_batch_date/.test(sql)) return { n: addedToday };
        if (/COUNT\(\*\)/.test(sql)) return { n: waiting };
        if (/FROM linkedin_api_usage/.test(sql)) return { calls: usageCalls };
        return null;
    });
    mocks.findDailyLeads.mockResolvedValue({ leads: [lead(1), lead(2)], stats });
});

describe("runDailyLeadsForSheet: when it does not run", () => {
    it("is not found for a missing sheet or another workspace's sheet, and touches nothing", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM lead_sheets/.test(sql) ? null : account));
        expect((await runDailyLeadsForSheet("s1", { workspaceId: "w1" })).status).toBe("not_found");
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM lead_sheets/.test(sql) ? sheet({ workspace_id: "other" }) : account));
        expect((await runDailyLeadsForSheet("s1", { workspaceId: "w1" })).status).toBe("not_found");
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(mocks.findDailyLeads).not.toHaveBeenCalled();
    });
    it("refuses a sheet of another type, an invalid ICP, and a missing or inactive LinkedIn account", async () => {
        const with_ = (s: object, a: object | null = account) => mocks.queryOne.mockImplementation(async (sql: string) => (/FROM lead_sheets/.test(sql) ? s : /FROM linkedin_accounts/.test(sql) ? a : null));
        with_(sheet({ type: "linkedin_search" })); expect((await runDailyLeadsForSheet("s1")).status).toBe("wrong_type");
        with_(sheet({ icp_config: null })); expect((await runDailyLeadsForSheet("s1")).status).toBe("invalid_icp");
        with_(sheet({ icp_config: "{bad" })); expect((await runDailyLeadsForSheet("s1")).status).toBe("invalid_icp");
        with_(sheet(), null); expect((await runDailyLeadsForSheet("s1")).status).toBe("no_account");
        with_(sheet(), { ...account, status: "disconnected" }); expect((await runDailyLeadsForSheet("s1")).status).toBe("no_account");
        with_(sheet({ linkedin_account_id: null })); expect((await runDailyLeadsForSheet("s1")).status).toBe("no_account");
        expect(mocks.findDailyLeads).not.toHaveBeenCalled();
    });
    it("uses the first of linkedin_account_ids when no single account is set", async () => {
        mocks.queryOne.mockImplementation(async (sql: string, params: unknown[]) => {
            if (/FROM lead_sheets/.test(sql)) return sheet({ linkedin_account_id: null, linkedin_account_ids: '["acc9","acc10"]' });
            if (/FROM linkedin_accounts/.test(sql)) return params[0] === "acc9" ? account : null;
            return null;
        });
        expect((await runDailyLeadsForSheet("s1")).status).toBe("ok");
    });
    it("skips for the day when earlier leads are still waiting, but only for the daily job", async () => {
        waiting = 42;                                           // 3 x the target of 14
        expect((await runDailyLeadsForSheet("s1", { respectBacklog: true })).status).toBe("backlog");
        waiting = 41;
        expect((await runDailyLeadsForSheet("s1", { respectBacklog: true })).status).toBe("ok");
        waiting = 500;
        expect((await runDailyLeadsForSheet("s1")).status).toBe("ok");   // a person pressing "run" is not held back
    });
    it("the daily job only asks for what the day is still missing, and does nothing once the day's target is met", async () => {
        addedToday = 9;
        await runDailyLeadsForSheet("s1", { respectBacklog: true });
        expect(mocks.findDailyLeads.mock.calls[0][0]).toMatchObject({ target: 5, relax: 0 });
        mocks.findDailyLeads.mockClear();
        addedToday = 14;
        expect((await runDailyLeadsForSheet("s1", { respectBacklog: true })).status).toBe("target_met");
        expect(mocks.findDailyLeads).not.toHaveBeenCalled();
        // a person pressing "Add today's leads" gets a full run, as before
        await runDailyLeadsForSheet("s1");
        expect(mocks.findDailyLeads.mock.calls[0][0]).toMatchObject({ target: 14 });
    });
    it("loosens the filters for the next run after a run that fell short because of them, and keeps the day's totals", async () => {
        mocks.findDailyLeads.mockResolvedValue({ leads: [], stats: { ...stats, added: 0, stopped: "budget", companies_looked_up: 20, companies_from_cache: 0, skipped_industry: 19, skipped_headcount: 0 } });
        await runDailyLeadsForSheet("s1", { respectBacklog: true });
        const update = mocks.execute.mock.calls.find(([s]) => /lead_count = COALESCE/.test(s))!;
        const saved = JSON.parse(update[1][2]);
        expect(saved).toMatchObject({ day_added: 0, day_target: 14, runs_today: 1, next_relax_level: 1, exhausted: false });
        expect(saved.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        // the next run of the same day uses that level
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM lead_sheets/.test(sql) ? sheet({ icp_last_run_stats: JSON.stringify(saved) }) : /FROM linkedin_accounts/.test(sql) ? account : /daily_batch_date/.test(sql) ? { n: 0 } : /FROM linkedin_api_usage/.test(sql) ? { calls: 0 } : { n: 0 }));
        mocks.findDailyLeads.mockClear();
        await runDailyLeadsForSheet("s1", { respectBacklog: true });
        expect(mocks.findDailyLeads.mock.calls[0][0]).toMatchObject({ relax: 1, target: 14 });
    });
    it("does not start a second run while one is going, and treats a lock older than 30 minutes as dead", async () => {
        mocks.execute.mockResolvedValueOnce({ affectedRows: 0 });
        const r = await runDailyLeadsForSheet("s1");
        expect(r.status).toBe("already_running");
        expect(mocks.findDailyLeads).not.toHaveBeenCalled();
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toMatch(/icp_run_state <> 'running' OR icp_run_started_at < \?/);
        expect(Date.now() - (params[2] as Date).getTime()).toBeGreaterThan(29 * 60 * 1000);
    });
});

describe("runDailyLeadsForSheet: a dry run", () => {
    it("shows the leads it would add and writes no lead and no sheet result", async () => {
        const r = await runDailyLeadsForSheet("s1", { dryRun: true });
        expect(r).toMatchObject({ status: "ok", dry_run: true, inserted: 0 });
        expect(r.leads).toHaveLength(2);
        expect(r.leads![0]).toMatchObject({ name: "Person 1", company: "Acme", headcount: 60, revenue_label: "Est. $2.5M to $20M" });
        expect(executed().some((s) => /INSERT INTO leads/.test(s))).toBe(false);
        expect(executed().some((s) => /lead_count/.test(s))).toBe(false);
    });
    it("leaves no trace of the companies it looked at, so the same ones can be checked for real afterwards", async () => {
        await runDailyLeadsForSheet("s1", { dryRun: true });
        const deps = mocks.findDailyLeads.mock.calls[0][0].deps;
        await deps.recordCompany("c1", "delivered");
        expect(executed().some((s) => /daily_lead_companies/.test(s))).toBe(false);
    });
});

describe("runDailyLeadsForSheet: a real run", () => {
    it("inserts the leads unattached to any campaign, with their company signals, and updates the sheet", async () => {
        const r = await runDailyLeadsForSheet("s1");
        expect(r).toMatchObject({ status: "ok", dry_run: false, inserted: 2 });
        const inserts = mocks.execute.mock.calls.filter(([sql]) => /INSERT INTO leads/.test(sql));
        expect(inserts).toHaveLength(2);
        const [sql, params] = inserts[0];
        expect(sql).toMatch(/VALUES \(\?, NULL, \?/);                  // campaign_id NULL: nothing is sent until the user attaches the sheet
        expect(params).toContain("p1");
        expect(params).toContain("Est. $2.5M to $20M");
        expect(params).toContain("Hiring: Head of Sales");
        expect(params).toContain(60);
        expect(params[params.length - 6]).toMatch(/^\d{4}-\d{2}-\d{2}$/);   // the batch date, before the four JSON columns and the connection status
        expect(params[params.length - 1]).toBeNull();   // not a connection: the usual profile view and connection request
        const update = mocks.execute.mock.calls.find(([s]) => /lead_count = COALESCE/.test(s))!;
        expect(update[1][0]).toBe(2);
        expect(JSON.parse(update[1][2])).toMatchObject({ added: 2 });
    });
    it("records which companies it checked", async () => {
        await runDailyLeadsForSheet("s1");
        const deps = mocks.findDailyLeads.mock.calls[0][0].deps;
        await deps.recordCompany("c1", "delivered");
        const rec = mocks.execute.mock.calls.find(([s]) => /daily_lead_companies/.test(s))!;
        expect(rec[1].slice(0, 3)).toEqual(["s1", "c1", "delivered"]);
        expect(rec[1][3]).toBeInstanceOf(Date);
    });
    it("counts only the leads that were stored when one cannot be", async () => {
        let n = 0;
        mocks.execute.mockImplementation(async (sql: string) => { if (/INSERT INTO leads/.test(sql) && ++n === 1) throw new Error("duplicate"); return { affectedRows: 1 }; });
        const r = await runDailyLeadsForSheet("s1");
        expect(r.inserted).toBe(1);
        expect(mocks.execute.mock.calls.find(([s]) => /lead_count = COALESCE/.test(s))![1][0]).toBe(1);
    });
    it("always releases the lock, even when the funnel throws", async () => {
        mocks.findDailyLeads.mockRejectedValue(new Error("boom"));
        await expect(runDailyLeadsForSheet("s1")).rejects.toThrow("boom");
        expect(executed().at(-1)).toMatch(/icp_run_state = 'idle'/);
    });
});

describe("runDailyLeadsForSheet: the account's daily call budget", () => {
    const depsOfRun = async () => { await runDailyLeadsForSheet("s1"); return mocks.findDailyLeads.mock.calls[0][0].deps; };

    it("does not start a run for an account that has used its calls today", async () => {
        usageCalls = 450;
        expect((await runDailyLeadsForSheet("s1")).status).toBe("account_budget");
        expect(mocks.findDailyLeads).not.toHaveBeenCalled();
        usageCalls = 449;
        expect((await runDailyLeadsForSheet("s1")).status).toBe("ok");
    });
    it("counts every call that reaches LinkedIn, and refuses the one past the cap", async () => {
        const deps = await depsOfRun();
        mocks.unipileFetch.mockResolvedValue({ items: [], cursor: null });
        usageCalls = 5;
        await deps.searchJobs("head of sales", null);
        const spend = mocks.execute.mock.calls.filter(([sql]) => /INSERT INTO linkedin_api_usage/.test(sql));
        expect(spend).toHaveLength(1);
        // counted under the account's internal id (lib/linkedin-usage.ts), so a new Unipile id cannot reset the budget
        expect(spend[0][1]).toEqual(["acc1", expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)]);
        usageCalls = 451;
        await expect(deps.searchPeople("c1", "CEO")).rejects.toBeInstanceOf(LinkedInBudgetExhausted);
        await expect(deps.getJob!("j1")).rejects.toBeInstanceOf(LinkedInBudgetExhausted);
        expect(mocks.unipileFetch).toHaveBeenCalledTimes(1);                 // the refused calls never reached LinkedIn
    });
    it("lets the cap be set, and falls back to 450 for a missing or nonsense value", async () => {
        const status = async () => (await runDailyLeadsForSheet("s1")).status;
        try {
            process.env.DAILY_LEADS_MAX_CALLS_PER_ACCOUNT = "10";
            usageCalls = 10; expect(await status()).toBe("account_budget");
            usageCalls = 9; expect(await status()).toBe("ok");
            for (const bad of ["0", "abc", "-5", ""]) {
                process.env.DAILY_LEADS_MAX_CALLS_PER_ACCOUNT = bad;
                usageCalls = 400; expect(await status(), bad).toBe("ok");
                usageCalls = 450; expect(await status(), bad).toBe("account_budget");
            }
        } finally { delete process.env.DAILY_LEADS_MAX_CALLS_PER_ACCOUNT; }
    });
    it("does not count a cached company, only a real LinkedIn lookup", async () => {
        const deps = await depsOfRun();
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM linkedin_companies/.test(sql) ? { profile_fetched_at: new Date(), name: "Acme", employee_count: 5 } : /FROM linkedin_api_usage/.test(sql) ? { calls: 1 } : null));
        mocks.execute.mockClear();
        await deps.getCompany("c1");
        expect(mocks.execute.mock.calls.some(([sql]) => /linkedin_api_usage/.test(sql))).toBe(false);
    });
});

describe("runDailyLeadsForSheet: job posts, cooldown and what is stored", () => {
    it("reads a job post: description, applicant count and posting time", async () => {
        await runDailyLeadsForSheet("s1");
        const deps = mocks.findDailyLeads.mock.calls[0][0].deps;
        mocks.unipileFetch.mockResolvedValue({ description: "We use HubSpot", applicants_counter: 12, published_at: 1793387125000 });
        const d = await deps.getJob("job 1");
        expect(d).toMatchObject({ description: "We use HubSpot", applicants: 12 });
        expect(d.publishedAt.getUTCFullYear()).toBe(2026);
        expect(mocks.unipileFetch.mock.calls[0][0]).toBe("/api/v1/linkedin/jobs/job%201?account_id=uni-1");
        mocks.unipileFetch.mockRejectedValue(new Error("Unipile 429: too_many_requests"));
        await expect(deps.getJob("j2")).rejects.toMatchObject({ name: "LinkedInRateLimited" });
    });
    it("asks only about other workspaces and the last two weeks when checking the cooldown", async () => {
        await runDailyLeadsForSheet("s1");
        const deps = mocks.findDailyLeads.mock.calls[0][0].deps;
        mocks.query.mockResolvedValue([{ profile_id: "p9" }]);
        const out = await deps.recentlyDelivered(["p1", "p9"]);
        expect([...out]).toEqual(["p9"]);
        const [sql, params] = mocks.query.mock.calls[0];
        expect(sql).toMatch(/workspace_id <> \?/);
        expect(sql).toMatch(/daily_batch_date >= \?/);
        expect(params[0]).toBe("w1");
        expect(Date.now() - Date.parse(params[1] as string)).toBeGreaterThan(13 * 86_400_000);
        expect(Date.now() - Date.parse(params[1] as string)).toBeLessThan(16 * 86_400_000);
    });
    it("stores technologies, signals, level and evidence as JSON, and nothing when there are none", async () => {
        await runDailyLeadsForSheet("s1");
        const inserts = mocks.execute.mock.calls.filter(([sql]) => /INSERT INTO leads/.test(sql));
        const first = inserts[0][1] as unknown[], second = inserts[1][1] as unknown[];
        const tail = (p: unknown[]) => p.slice(-5, -1);   // the four JSON columns (the last value is the connection status)
        expect(JSON.parse(tail(first)[0] as string)).toEqual([{ name: "HubSpot", category: "CRM" }]);
        expect(JSON.parse(tail(first)[1] as string)).toEqual([{ key: "leader_hire", label: "Hiring a leader: Head of Sales" }]);
        expect(tail(first)[2]).toBe("medium");
        expect(JSON.parse(tail(first)[3] as string)).toEqual([{ kind: "funding", text: "$29.2M (Tracxn)", source: "Tracxn", url: null }]);
        expect(tail(second)).toEqual([null, null, "low", null]);
    });
    it("gives hints when fewer leads than the target were found, and keeps them with the run", async () => {
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (/FROM lead_sheets/.test(sql)) return sheet({ icp_config: JSON.stringify({ job_keywords: ["head of sales"], headcount_min: 10, headcount_max: 200 }) });
            if (/FROM linkedin_accounts/.test(sql)) return account;
            if (/COUNT\(\*\)/.test(sql)) return { n: 0 };
            if (/FROM linkedin_api_usage/.test(sql)) return { calls: 0 };
            return null;
        });
        mocks.findDailyLeads.mockResolvedValue({ leads: [lead(1)], stats: { ...stats, added: 1, target: 14, companies_seen: 10, skipped_known: 0, skipped_headcount: 6, skipped_industry: 0, no_decision_maker: 0, jobs_seen: 30, jobs_stale: 0, job_pages: 3, stopped: "no_more_jobs" } });
        const r = await runDailyLeadsForSheet("s1");
        expect(r.suggestions!.join(" ")).toMatch(/6 of 10 companies were outside/);
        const update = mocks.execute.mock.calls.find(([s]) => /lead_count = COALESCE/.test(s))!;
        expect(JSON.parse(update[1][2]).suggestions).toEqual(r.suggestions);
        expect(r.leads![0]).toMatchObject({ technologies: ["HubSpot"], signals: ["Hiring a leader: Head of Sales"], evidence: ["$29.2M (Tracxn)"], intent_level: "medium" });
    });
    it("has no hints when the target was met", async () => {
        mocks.findDailyLeads.mockResolvedValue({ leads: [lead(1), lead(2)], stats: { ...stats, added: 2, target: 2, stopped: "target" } });
        expect((await runDailyLeadsForSheet("s1")).suggestions).toEqual([]);
    });
});

describe("runDailyLeadsForSheet: several sources (2026-11-19)", () => {
    const sourcesSheet = (sources: Record<string, boolean>, target = 5) => sheet({ icp_config: JSON.stringify({ job_keywords: ["head of sales"], post_keywords: ["outbound not working"], sources, daily_target: target }) });
    const withSheet = (sh: object) => mocks.queryOne.mockImplementation(async (sql: string) => {
        if (/FROM lead_sheets/.test(sql)) return sh;
        if (/FROM linkedin_accounts/.test(sql)) return account;
        if (/COUNT\(\*\)/.test(sql)) return { n: 0 };
        return null;
    });
    const memberStats = (source: string, added: number, stopped = "no_more") => ({ source, target: 5, added, stopped });

    it("fills the target warmest first (champions, posts, hiring), each source only gets what is left, and stores a connected lead as connected", async () => {
        withSheet(sourcesSheet({ champions: true, posts: true }));
        mocks.findChampionLeads.mockResolvedValue({ leads: [{ ...lead(3), source: "champions", connected: true }], stats: memberStats("champions", 1) });
        mocks.findPostLeads.mockResolvedValue({ leads: [{ ...lead(4), source: "posts", connected: false }, { ...lead(5), source: "posts" }], stats: memberStats("posts", 2) });
        mocks.findDailyLeads.mockResolvedValue({ leads: [lead(1), lead(2)], stats: { ...stats, target: 2, added: 2 } });
        const out: any = await runDailyLeadsForSheet("s1");
        expect(mocks.findChampionLeads.mock.calls[0][0].target).toBe(5);
        expect(mocks.findPostLeads.mock.calls[0][0].target).toBe(4);
        expect(mocks.findDailyLeads.mock.calls[0][0].target).toBe(2);
        expect(out.inserted).toBe(5);
        expect(Object.keys(out.stats.sources)).toEqual(["champions", "posts", "hiring"]);
        const inserts = mocks.execute.mock.calls.filter(([sql]) => /INSERT INTO leads/.test(sql)).map(([, p]) => p as unknown[]);
        expect(inserts.map((p) => p[3])).toEqual(["p3", "p4", "p5", "p1", "p2"]);
        expect(inserts.map((p) => p[p.length - 1])).toEqual(["connected", null, null, null, null]);
        // the run's record keeps each source's counters
        const update = mocks.execute.mock.calls.find(([sql]) => /UPDATE lead_sheets SET lead_count/.test(sql))!;
        expect(Object.keys(JSON.parse(update[1][2] as string).sources)).toEqual(["champions", "posts", "hiring"]);
    });

    it("hiring does not run when the other sources met the target, or when it is switched off", async () => {
        withSheet(sourcesSheet({ posts: true }, 2));
        mocks.findPostLeads.mockResolvedValue({ leads: [lead(4), lead(5)], stats: memberStats("posts", 2, "target") });
        let out: any = await runDailyLeadsForSheet("s1");
        expect(mocks.findDailyLeads).not.toHaveBeenCalled();
        expect(out.stats.stopped).toBe("target");
        mocks.findPostLeads.mockReset();
        mocks.findPostLeads.mockResolvedValue({ leads: [], stats: memberStats("posts", 0) });
        withSheet(sourcesSheet({ hiring: false, posts: true }, 2));
        out = await runDailyLeadsForSheet("s1");
        expect(mocks.findDailyLeads).not.toHaveBeenCalled();
        expect(out.status).toBe("ok");
    });

    it("a rate limit in one source ends the day's run for all", async () => {
        withSheet(sourcesSheet({ posts: true }));
        mocks.findPostLeads.mockResolvedValue({ leads: [], stats: memberStats("posts", 0, "rate_limited") });
        await runDailyLeadsForSheet("s1");
        expect(mocks.findDailyLeads).not.toHaveBeenCalled();
    });

    it("the 15-minute job runs each new source once a day; a person's run still gets a pass", async () => {
        const day = new Date().toISOString().slice(0, 10);
        const ran = { day, sources: { posts: { source: "posts", added: 0, stopped: "no_more" } } };
        withSheet({ ...sourcesSheet({ posts: true }), icp_last_run_stats: JSON.stringify(ran) });
        mocks.findPostLeads.mockResolvedValue({ leads: [], stats: memberStats("posts", 0) });
        await runDailyLeadsForSheet("s1", { respectBacklog: true });
        expect(mocks.findPostLeads).not.toHaveBeenCalled();
        expect(mocks.findDailyLeads).toHaveBeenCalled();
        await runDailyLeadsForSheet("s1");
        expect(mocks.findPostLeads).toHaveBeenCalledTimes(1);
    });

    it("an ICP with only hiring (every sheet before this change) runs exactly as before", async () => {
        await runDailyLeadsForSheet("s1");
        expect(mocks.findPostLeads).not.toHaveBeenCalled();
        expect(mocks.findChampionLeads).not.toHaveBeenCalled();
        expect(mocks.findDailyLeads.mock.calls[0][0].target).toBe(14);
    });
});

