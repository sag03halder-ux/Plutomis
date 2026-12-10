import { describe, expect, it, vi } from "vitest";
import { findDailyLeads, signalSummary, type DailyLeadsDeps, type JobItem, type PersonItem } from "../services/daily-leads/daily-leads.engine.js";
import type { CompanyProfile } from "../services/daily-leads/company-profile.service.js";
import { LinkedInBudgetExhausted, LinkedInRateLimited } from "../lib/linkedin-limits.js";
import { parseIcp } from "../lib/icp.js";

const NOW = new Date("2026-11-01T12:00:00Z");
const icpOf = (over: Record<string, unknown> = {}) => parseIcp({ job_keywords: ["head of sales"], daily_target: 14, ...over })!;
const company = (id: string, over: Partial<CompanyProfile> = {}): CompanyProfile => ({
    company_id: id, name: `Co ${id}`, website: null, domain: null, employee_count: 60, headcount_growth_12m: 8, founded_year: 2015, industry: "Software Development", ...over,
});
const job = (cid: string, title = "Head of Sales", over: Partial<JobItem> = {}): JobItem => ({ id: `j-${cid}`, title, url: `https://jobs/${cid}`, posted_at: "2026-10-30T00:00:00Z", company: { id: cid, name: `Co ${cid}` }, ...over });
const person = (id: string, headline = "CEO at X"): PersonItem => ({ id, name: `Person ${id}`, headline, location: "NY", profile_url: `https://li/${id}` });

type Over = Partial<DailyLeadsDeps> & { pages?: Record<string, JobItem[][]>; companies?: Record<string, Partial<CompanyProfile>>; people?: Record<string, PersonItem[]> };
function makeDeps(over: Over = {}) {
    const pages = over.pages ?? { "head of sales": [[job("1"), job("2"), job("3")]] };
    const cursorIndex = new Map<string, number>();
    const deps = {
        now: () => NOW,
        sleep: vi.fn(async () => undefined),
        searchJobs: vi.fn(async (kw: string, cursor: string | null) => {
            const list = pages[kw] ?? [];
            const i = cursor ? Number(cursor) : 0;
            cursorIndex.set(kw, i);
            return { items: list[i] ?? [], cursor: i + 1 < list.length ? String(i + 1) : null };
        }),
        getCompany: vi.fn(async (id: string) => ({ profile: company(id, over.companies?.[id]), fetched: true })),
        searchPeople: vi.fn(async (id: string) => over.people?.[id] ?? [person(`${id}a`), person(`${id}b`, "Founder")]),
        knownCompanies: vi.fn(async () => new Map<string, string>()),
        recordCompany: vi.fn(async () => undefined),
        existingProfileIds: vi.fn(async () => new Set<string>()),
        ...over,
    } as unknown as DailyLeadsDeps & Record<string, ReturnType<typeof vi.fn>>;
    return deps;
}
const fast = { pauseMs: 0 };

describe("findDailyLeads: reaching the target", () => {
    it("stops as soon as the daily target is met and does not take more people than the target leaves room for", async () => {
        const deps = makeDeps({ pages: { "head of sales": [[job("1"), job("2"), job("3"), job("4")]] } });
        const { leads, stats } = await findDailyLeads({ icp: icpOf({ daily_target: 3 }), deps, limits: fast });
        expect(leads).toHaveLength(3);                       // 2 from company 1, then only 1 more is needed
        expect(stats).toMatchObject({ added: 3, target: 3, stopped: "target" });
        expect(deps.getCompany).toHaveBeenCalledTimes(2);   // company 3 and 4 were never looked up
    });

    it("keeps pulling jobs until it has enough, across pages and keywords", async () => {
        const deps = makeDeps({
            pages: { "head of sales": [[job("1")], [job("2")]], "sales director": [[job("3")], [job("4")]] },
        });
        const { leads, stats } = await findDailyLeads({ icp: icpOf({ job_keywords: ["head of sales", "sales director"], daily_target: 6, max_people_per_company: 2 }), deps, limits: fast });
        expect(leads).toHaveLength(6);
        expect(new Set(leads.map((l) => l.company.company_id))).toEqual(new Set(["1", "2", "3"]));
        expect(stats.job_pages).toBe(4);                     // every keyword's page is read before the best companies are picked
        expect(deps.searchJobs).toHaveBeenCalledWith("head of sales", null);
        expect(deps.searchJobs).toHaveBeenCalledWith("head of sales", "1");
    });

    it("reports 'no_more_jobs' when the jobs run out before the target", async () => {
        const deps = makeDeps({ pages: { "head of sales": [[job("1")]] } });
        const { leads, stats } = await findDailyLeads({ icp: icpOf(), deps, limits: fast });
        expect(leads).toHaveLength(2);
        expect(stats.stopped).toBe("no_more_jobs");
    });
});

describe("findDailyLeads: who drops out", () => {
    it("skips companies outside the headcount or industry without searching for people, and remembers why", async () => {
        const deps = makeDeps({ companies: { "1": { employee_count: 5 }, "2": { industry: "Construction" }, "3": { employee_count: null } } });
        const icp = icpOf({ headcount_min: 10, headcount_max: 200, industries: ["software"] });
        const { leads, stats } = await findDailyLeads({ icp, deps, limits: fast });
        expect(leads).toHaveLength(0);
        expect(deps.searchPeople).not.toHaveBeenCalled();
        expect(stats).toMatchObject({ skipped_headcount: 2, skipped_industry: 1 });
        expect(deps.recordCompany.mock.calls).toEqual([["1", "skip_headcount"], ["2", "skip_industry"], ["3", "skip_headcount"]]);
    });

    it("skips companies the sheet already looked at, without spending a LinkedIn call", async () => {
        const deps = makeDeps({ knownCompanies: vi.fn(async () => new Map([["1", "delivered"], ["2", "no_decision_maker"]])) });
        const { leads, stats } = await findDailyLeads({ icp: icpOf(), deps, limits: fast });
        expect(stats.skipped_known).toBe(2);
        expect(deps.getCompany).toHaveBeenCalledTimes(1);
        expect(new Set(leads.map((l) => l.company.company_id))).toEqual(new Set(["3"]));
    });

    it("moves on from a company with no decision maker and remembers it", async () => {
        const deps = makeDeps({ people: { "1": [person("1a", "Software Engineer")], "2": [], "3": [person("3a", "CEO")] } });
        const { leads, stats } = await findDailyLeads({ icp: icpOf(), deps, limits: fast });
        expect(leads.map((l) => l.profile_id)).toEqual(["3a"]);
        expect(stats.no_decision_maker).toBe(2);
        expect(deps.recordCompany).toHaveBeenCalledWith("1", "no_decision_maker");
        expect(deps.recordCompany).toHaveBeenCalledWith("3", "delivered");
    });

    it("takes the most senior people first when a company has several, and none of the roles that only carry a title word", async () => {
        const deps = makeDeps({ pages: { "head of sales": [[job("1")]] }, people: { "1": [person("a", "Strategy Director at Co"), person("b", "Chief of Staff"), person("c", "Director of Sales"), person("d", "VP of Marketing"), person("e", "Founder & CEO")] } });
        const { leads } = await findDailyLeads({ icp: icpOf({ max_people_per_company: 2 }), deps, limits: fast });
        expect(leads.map((l) => l.profile_id)).toEqual(["e", "c"]);         // CEO, then the sales director: not the strategy director, the VP of Marketing or the chief of staff
        const ties = makeDeps({ pages: { "head of sales": [[job("1")]] }, people: { "1": [person("x", "Director of A"), person("y", "Director of B")] } });
        expect((await findDailyLeads({ icp: icpOf(), deps: ties, limits: fast })).leads.map((l) => l.profile_id)).toEqual(["x", "y"]);   // same rank keeps LinkedIn's order
    });

    it("never adds someone who is already a lead in the workspace, or the same person twice", async () => {
        const deps = makeDeps({
            people: { "1": [person("p1"), person("p2")], "2": [person("p1"), person("p3")], "3": [] },
            existingProfileIds: vi.fn(async (ids: string[]) => new Set(ids.filter((i) => i === "p2"))),
        });
        const { leads } = await findDailyLeads({ icp: icpOf({ max_people_per_company: 3 }), deps, limits: fast });
        expect(leads.map((l) => l.profile_id)).toEqual(["p1", "p3"]);
    });

    it("ignores stale jobs, jobs with no company, and a company that appears in several jobs", async () => {
        const deps = makeDeps({ pages: { "head of sales": [[
            job("1", "Head of Sales", { posted_at: "2026-09-01T00:00:00Z" }), job("2", "Head of Sales", { company: null }),
            job("3"), job("3", "VP Sales"), job("4", "x", { posted_at: "not a date" }),
        ]] } });
        const { stats } = await findDailyLeads({ icp: icpOf({ daily_target: 50 }), deps, limits: fast });
        expect(stats.jobs_stale).toBe(1);
        expect(deps.getCompany.mock.calls.map((c) => c[0])).toEqual(["3", "4"]);   // an undated job is kept; company 3 once
    });
});

describe("findDailyLeads: limits and failures", () => {
    it("stops on a LinkedIn 429 and keeps the leads it already found", async () => {
        const deps = makeDeps({ getCompany: vi.fn(async (id: string) => { if (id === "2") throw new LinkedInRateLimited(); return { profile: company(id), fetched: true }; }) });
        const { leads, stats } = await findDailyLeads({ icp: icpOf(), deps, limits: fast });
        expect(stats.stopped).toBe("rate_limited");
        expect(leads.map((l) => l.company.company_id)).toEqual(["1", "1"]);
        expect(deps.getCompany).toHaveBeenCalledTimes(2);
    });

    it("says 'errors', not 'no more jobs', when every job search failed, and reports each failure", async () => {
        const seen: string[] = [];
        const deps = makeDeps({
            searchJobs: vi.fn(async () => { throw new Error("Unipile 503: down"); }),
            onError: (err: unknown, step: string) => { seen.push(`${step}:${(err as Error).message}`); },
        });
        const { leads, stats } = await findDailyLeads({ icp: icpOf({ job_keywords: ["head of sales", "sales director"] }), deps, limits: fast });
        expect(leads).toEqual([]);
        expect(stats).toMatchObject({ stopped: "errors", errors: 2, job_pages: 0 });
        expect(seen).toEqual(["search_jobs:Unipile 503: down", "search_jobs:Unipile 503: down"]);
    });

    it("stops on a 429 during the job search too", async () => {
        const deps = makeDeps({ searchJobs: vi.fn(async () => { throw new LinkedInRateLimited(); }) });
        const { leads, stats } = await findDailyLeads({ icp: icpOf(), deps, limits: fast });
        expect(leads).toEqual([]);
        expect(stats.stopped).toBe("rate_limited");
    });

    it("gives up after three errors in a row, but one error in the middle does not stop the run", async () => {
        const failing = makeDeps({ getCompany: vi.fn(async () => { throw new Error("boom"); }), pages: { "head of sales": [[job("1"), job("2"), job("3"), job("4")]] } });
        const a = await findDailyLeads({ icp: icpOf(), deps: failing, limits: fast });
        expect(a.stats).toMatchObject({ stopped: "errors", errors: 3 });
        expect(failing.getCompany).toHaveBeenCalledTimes(3);

        let n = 0;
        const flaky = makeDeps({ getCompany: vi.fn(async (id: string) => { if (++n === 1) throw new Error("once"); return { profile: company(id), fetched: true }; }) });
        const b = await findDailyLeads({ icp: icpOf(), deps: flaky, limits: fast });
        expect(b.stats.errors).toBe(1);
        expect(b.leads.length).toBeGreaterThan(0);
    });

    it("stops at the lookup budget, and cache hits do not use it up", async () => {
        const budget = makeDeps({ pages: { "head of sales": [[job("1"), job("2"), job("3"), job("4")]] }, people: { "1": [], "2": [], "3": [], "4": [] } });
        const a = await findDailyLeads({ icp: icpOf({ daily_target: 50 }), deps: budget, limits: { ...fast, maxCompanyLookups: 2 } });
        expect(a.stats).toMatchObject({ companies_looked_up: 2, stopped: "budget" });

        const cached = makeDeps({ getCompany: vi.fn(async (id: string) => ({ profile: company(id), fetched: false })), people: { "1": [], "2": [], "3": [] } });
        const b = await findDailyLeads({ icp: icpOf({ daily_target: 50 }), deps: cached, limits: { ...fast, maxCompanyLookups: 1 } });
        expect(b.stats).toMatchObject({ companies_looked_up: 0, companies_from_cache: 3 });
        expect(b.stats.stopped).not.toBe("budget");
    });

    it("stops at the people-search budget", async () => {
        const deps = makeDeps({ people: { "1": [], "2": [], "3": [] } });
        const { stats } = await findDailyLeads({ icp: icpOf({ daily_target: 50 }), deps, limits: { ...fast, maxPeopleSearches: 2 } });
        expect(stats).toMatchObject({ people_searches: 2, stopped: "budget" });
    });

    it("pauses after calls that reached LinkedIn, not after cache hits", async () => {
        const deps = makeDeps({ getCompany: vi.fn(async (id: string) => ({ profile: company(id), fetched: false })), pages: { "head of sales": [[job("1")]] } });
        await findDailyLeads({ icp: icpOf(), deps, limits: { pauseMs: 777 } });
        // one job search + one people search, no company lookup
        expect(deps.sleep.mock.calls.filter((c) => c[0] === 777)).toHaveLength(2);
    });
});

describe("findDailyLeads: what a lead carries", () => {
    it("puts the company, the job and the revenue in the lead, as an estimate when it has a basis", async () => {
        const deps = makeDeps({ pages: { "head of sales": [[job("1", "Head of Sales")]] }, people: { "1": [{ ...person("1a", "CEO at Co 1"), name: "Jane Q Doe", shared_connections_count: 4 }] } });
        const { leads } = await findDailyLeads({ icp: icpOf(), deps, limits: fast });
        expect(leads[0]).toMatchObject({
            profile_id: "1a", name: "Jane Q Doe", first_name: "Jane", last_name: "Q Doe", shared_connections_count: 4,
            revenue_label: "Est. $2.5M to $20M", revenue_source: "estimate", signal_job_title: "Head of Sales", signal_job_url: "https://jobs/1",
        });
        expect(leads[0].signal_summary).toBe("Hiring: Head of Sales · 60 employees · Est. $2.5M to $20M · headcount +8% in 12 months");
    });

    it("says N/A for revenue when there is no basis, never a guess", async () => {
        const deps = makeDeps({ pages: { "head of sales": [[job("1")]] }, companies: { "1": { employee_count: 3, headcount_growth_12m: null } } });
        const { leads } = await findDailyLeads({ icp: icpOf(), deps, limits: fast });
        expect(leads[0].revenue_label).toBe("N/A");
        expect(leads[0].revenue_source).toBeNull();
        expect(leads[0].signal_summary).toBe("Hiring: Head of Sales · 3 employees · Revenue N/A");
    });

    it("writes a summary with no long dashes", () => {
        expect(signalSummary("VP Sales", company("1"), "Est. $1M to $5M")).not.toMatch(/[–—]/);
        expect(signalSummary(null, company("1", { employee_count: null, headcount_growth_12m: -4 }), "N/A")).toBe("Revenue N/A · headcount -4% in 12 months");
    });
});

describe("findDailyLeads: what the job post and the search add", () => {
    const post = (description: string, publishedAt: Date | null = null) => vi.fn(async () => ({ description, applicants: 12, publishedAt }));

    it("names the technologies the job post mentions and turns what it says into buying signals", async () => {
        const deps = makeDeps({
            pages: { "head of sales": [[job("1", "Head of Sales", { posted_at: "2026-10-30T00:00:00Z" })]] },
            getJob: post("You will own HubSpot and Salesforce. We recently raised a Series A and will build the sales team from scratch."),
            companies: { "1": { headcount_growth_12m: 40 } },
        });
        const { leads, stats } = await findDailyLeads({ icp: icpOf(), deps, limits: fast });
        expect(leads[0].technologies.map((t) => t.name)).toEqual(["HubSpot", "Salesforce"]);
        expect(leads[0].intent_signals.map((x) => x.key).sort()).toEqual(["building_language", "fast_growing", "fresh_posting", "funding_mention", "leader_hire"]);
        expect(leads[0].intent_level).toBe("high");
        expect(stats.job_details).toBe(1);
        expect(deps.getJob).toHaveBeenCalledWith("j-1");
    });

    it("opens the job post only for companies that get leads, and only up to the limit", async () => {
        const deps = makeDeps({ pages: { "head of sales": [[job("1"), job("2"), job("3"), job("4")]] }, getJob: post("x"), companies: { "2": { employee_count: 3 } } });
        const { stats } = await findDailyLeads({ icp: icpOf({ daily_target: 50, headcount_min: 10 }), deps, limits: { ...fast, maxJobDetails: 2 } });
        expect(stats.job_details).toBe(2);                                       // company 2 was skipped for size, so it never cost a lookup
        expect(deps.getJob).toHaveBeenCalledTimes(2);
        const without = makeDeps({ pages: { "head of sales": [[job("1")]] } });
        const r = await findDailyLeads({ icp: icpOf(), deps: without, limits: fast });
        expect(r.leads[0].technologies).toEqual([]);                             // no getJob: no technologies, signals still from title and growth
        expect(r.leads[0].intent_signals.map((x) => x.key)).toContain("leader_hire");
    });

    it("counts a company's matching jobs as open roles", async () => {
        const deps = makeDeps({ pages: { "head of sales": [[job("1", "Sales Rep", { id: "a" }), job("1", "Sales Rep", { id: "b" }), job("1", "Head of Sales", { id: "c" }), job("1", "Sales Rep", { id: "a" })]] } });
        const { leads } = await findDailyLeads({ icp: icpOf(), deps, limits: fast });
        const many = leads[0].intent_signals.find((x) => x.key === "many_open_roles");
        expect(many?.label).toBe("3 open roles in this area");                   // the repeated job "a" counts once
    });

    it("keeps the lead when the job post cannot be read, and says why", async () => {
        const seen: string[] = [];
        const deps = makeDeps({ getJob: vi.fn(async () => { throw new Error("Unipile 500"); }), onError: (_e: unknown, step: string) => { seen.push(step); } });
        const { leads, stats } = await findDailyLeads({ icp: icpOf({ daily_target: 2 }), deps, limits: fast });
        expect(leads).toHaveLength(2);
        expect(seen).toEqual(["job"]);
        expect(stats.job_details).toBe(0);
    });

    it("stops on a 429 or an exhausted account budget from any step, keeping what it has", async () => {
        const cases: Array<[string, Over, string]> = [
            ["job post 429", { getJob: vi.fn(async () => { throw new LinkedInRateLimited(); }) }, "rate_limited"],
            ["job post budget", { getJob: vi.fn(async () => { throw new LinkedInBudgetExhausted(); }) }, "account_budget"],
            ["company budget", { getCompany: vi.fn(async () => { throw new LinkedInBudgetExhausted(); }) }, "account_budget"],
            ["job search budget", { searchJobs: vi.fn(async () => { throw new LinkedInBudgetExhausted(); }) }, "account_budget"],
        ];
        for (const [label, over, expected] of cases) {
            const { stats } = await findDailyLeads({ icp: icpOf(), deps: makeDeps(over), limits: fast });
            expect(stats.stopped, label).toBe(expected);
        }
    });

    it("skips people another workspace was given recently, and counts them", async () => {
        const deps = makeDeps({
            pages: { "head of sales": [[job("1")]] }, people: { "1": [person("x", "CEO"), person("y", "Founder"), person("z", "Owner")] },
            recentlyDelivered: vi.fn(async (ids: string[]) => new Set(ids.filter((i) => i === "x"))),
            existingProfileIds: vi.fn(async (ids: string[]) => new Set(ids.filter((i) => i === "y"))),
        });
        const { leads, stats } = await findDailyLeads({ icp: icpOf({ max_people_per_company: 3 }), deps, limits: fast });
        expect(leads.map((l) => l.profile_id)).toEqual(["z"]);
        expect(stats.skipped_cooldown).toBe(1);                                  // "y" is already this workspace's own lead, not a cooldown skip
    });

    it("adds search evidence, and funding found by search becomes a signal", async () => {
        const evidence = [{ kind: "funding" as const, text: "$29.2M (Tracxn)", source: "Tracxn", url: "https://tracxn.com/x" }, { kind: "revenue" as const, text: "Reported $4.2M revenue (Kona Equity)", source: "Kona Equity", url: null }];
        const deps = makeDeps({ pages: { "head of sales": [[job("1")]] }, getEvidence: vi.fn(async () => evidence) });
        const { leads } = await findDailyLeads({ icp: icpOf(), deps, limits: fast });
        expect(leads[0].evidence).toEqual(evidence);
        expect(leads[0].intent_signals.find((x) => x.key === "funding_found")?.label).toBe("Funding found: $29.2M (Tracxn)");
        expect(leads[0].revenue_label).toMatch(/^Est\./);                        // the estimate stays our own, the search is only extra evidence
    });

    it("keeps the lead when the search fails", async () => {
        const seen: string[] = [];
        const deps = makeDeps({ getEvidence: vi.fn(async () => { throw new Error("search down"); }), onError: (_e: unknown, step: string) => { seen.push(step); } });
        const { leads } = await findDailyLeads({ icp: icpOf({ daily_target: 2 }), deps, limits: fast });
        expect(leads).toHaveLength(2);
        expect(leads[0].evidence).toEqual([]);
        expect(seen).toEqual(["evidence"]);
    });
});

describe("findDailyLeads: the right person, and the likeliest buyers first", () => {
    it("drops a director of another function and counts who was dropped and why", async () => {
        const deps = makeDeps({
            pages: { "head of sales": [[job("1", "Sales Director")]] },
            people: { "1": [person("a", "Director of Engineering"), { ...person("b", "Director of Sales"), name: "LinkedIn Member" }, person("c", "Aspiring Director of Sales | open to work"), person("d", "Director of Sales at Co")] },
        });
        const { leads, stats } = await findDailyLeads({ icp: icpOf({ max_people_per_company: 3 }), deps, limits: fast });
        expect(leads.map((l) => l.profile_id)).toEqual(["d"]);
        expect(stats.skipped_wrong_person).toBe(3);
    });

    it("looks up the companies with the strongest signals first, not in the order LinkedIn listed them", async () => {
        const jobs = [
            job("old", "Sales Rep", { id: "j1", posted_at: "2026-10-20T00:00:00Z" }),
            job("lead", "Head of Sales", { id: "j2", posted_at: "2026-10-31T00:00:00Z" }),
            job("many", "Sales Rep", { id: "j3", posted_at: "2026-10-28T00:00:00Z" }),
            job("many", "Sales Rep", { id: "j4", posted_at: "2026-10-28T00:00:00Z" }),
            job("many", "Sales Rep", { id: "j5", posted_at: "2026-10-28T00:00:00Z" }),
        ];
        const deps = makeDeps({ pages: { "head of sales": [jobs] } });
        await findDailyLeads({ icp: icpOf({ daily_target: 14 }), deps, limits: fast });
        const order = (deps.getCompany as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
        expect(order).toEqual(["lead", "many", "old"]);      // leader hire + fresh (3), then three open roles (2), then none (0)
    });

    it("pools the keywords of a page, so a strong company under the second keyword is not behind a weak one under the first", async () => {
        const deps = makeDeps({ pages: { "head of sales": [[job("weak", "Sales Rep", { id: "w", posted_at: "2026-10-01T00:00:00Z" })]], "sales director": [[job("strong", "VP of Sales", { id: "s" })]] } });
        await findDailyLeads({ icp: icpOf({ job_keywords: ["head of sales", "sales director"] }), deps, limits: fast });
        expect((deps.getCompany as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])[0]).toBe("strong");
    });
});

describe("findDailyLeads: technologies from the website", () => {
    const site = (names: string[]) => ({ technologies: names.map((name) => ({ name, category: "x", via: "website" as const })), fetched: true });

    it("adds what the company's website loads to what its job post mentions, each tool once, and says where each was seen", async () => {
        const deps = makeDeps({
            companies: { "1": { website: "https://co1.example" } },
            getJob: vi.fn(async () => ({ description: "You will use HubSpot and Salesforce daily.", applicants: null, publishedAt: null })),
            getSiteTechnologies: vi.fn(async () => site(["HubSpot", "Intercom"])),
        });
        const { leads, stats } = await findDailyLeads({ icp: icpOf({ daily_target: 1 }), deps, limits: fast });
        expect(leads[0].technologies).toEqual([
            { name: "HubSpot", category: "CRM", via: "job" },
            { name: "Salesforce", category: "CRM", via: "job" },
            { name: "Intercom", category: "x", via: "website" },
        ]);
        expect(stats.site_fetches).toBe(1);
    });

    it("does not read a website for a company without one, and stops at the per-run limit", async () => {
        const getSiteTechnologies = vi.fn(async () => site([]));
        const deps = makeDeps({
            pages: { "head of sales": [[job("1"), job("2"), job("3")]] },
            companies: { "1": { website: "https://a.example" }, "2": { website: null }, "3": { website: "https://c.example" } },
            getSiteTechnologies,
        });
        const { stats } = await findDailyLeads({ icp: icpOf({ daily_target: 6 }), deps, limits: { ...fast, maxSiteFetches: 1 } });
        expect(getSiteTechnologies).toHaveBeenCalledTimes(1);
        expect(stats.site_fetches).toBe(1);
    });

    it("keeps the lead when the website lookup fails", async () => {
        const onError = vi.fn();
        const deps = makeDeps({ companies: { "1": { website: "https://a.example" } }, getSiteTechnologies: vi.fn(async () => { throw new Error("boom"); }), onError });
        const { leads } = await findDailyLeads({ icp: icpOf({ daily_target: 1 }), deps, limits: fast });
        expect(leads).toHaveLength(1);
        expect(onError).toHaveBeenCalledWith(expect.any(Error), "site");
    });
});

describe("findDailyLeads: LinkedIn's own revenue bracket", () => {
    it("uses the bracket when the account has Sales Navigator, and counts the lookups", async () => {
        const getRevenueBracket = vi.fn(async () => ({ bracket: { min: 2.5, max: 5 }, fetched: true }));
        const deps = makeDeps({ getRevenueBracket });
        const { leads, stats } = await findDailyLeads({ icp: icpOf({ daily_target: 2 }), deps, limits: fast });
        expect(leads[0]).toMatchObject({ revenue_label: "$2.5M to $5M", revenue_source: "linkedin" });
        expect(stats).toMatchObject({ bracket_lookups: 1, bracket_hits: 1 });
    });
    it("falls back to the estimate when LinkedIn has no bracket, and to N/A when there is no estimate either", async () => {
        const deps = makeDeps({ getRevenueBracket: vi.fn(async () => ({ bracket: null, fetched: true })) });
        const { leads, stats } = await findDailyLeads({ icp: icpOf({ daily_target: 1 }), deps, limits: fast });
        expect(leads[0].revenue_source).toBe("estimate");
        expect(stats.bracket_hits).toBe(0);
        const tiny = makeDeps({ companies: { "1": { employee_count: 3 } }, getRevenueBracket: vi.fn(async () => ({ bracket: null, fetched: true })) });
        expect((await findDailyLeads({ icp: icpOf({ daily_target: 1 }), deps: tiny, limits: fast })).leads[0].revenue_label).toBe("N/A");
    });
    it("does not count a cached answer as a LinkedIn call, and stops at the per-run limit", async () => {
        const cached = makeDeps({ getRevenueBracket: vi.fn(async () => ({ bracket: { min: 1, max: 2.5 }, fetched: false })) });
        expect((await findDailyLeads({ icp: icpOf({ daily_target: 2 }), deps: cached, limits: fast })).stats).toMatchObject({ bracket_lookups: 0, bracket_hits: 1 });
        const getRevenueBracket = vi.fn(async () => ({ bracket: null, fetched: true }));
        const deps = makeDeps({ pages: { "head of sales": [[job("1"), job("2"), job("3")]] }, getRevenueBracket });
        await findDailyLeads({ icp: icpOf({ daily_target: 6 }), deps, limits: { ...fast, maxBracketLookups: 2 } });
        expect(getRevenueBracket).toHaveBeenCalledTimes(2);
    });
    it("gives up after two failures in a row (an account without Sales Navigator) and still delivers leads", async () => {
        const onError = vi.fn();
        const getRevenueBracket = vi.fn(async () => { throw new Error("not allowed"); });
        const deps = makeDeps({ pages: { "head of sales": [[job("1"), job("2"), job("3"), job("4")]] }, getRevenueBracket, onError });
        const { leads } = await findDailyLeads({ icp: icpOf({ daily_target: 8 }), deps, limits: fast });
        expect(leads).toHaveLength(8);
        expect(getRevenueBracket).toHaveBeenCalledTimes(2);
        expect(onError).toHaveBeenCalledWith(expect.any(Error), "revenue");
    });
    it("stops the run when LinkedIn asks to slow down during a bracket lookup", async () => {
        const deps = makeDeps({ getRevenueBracket: vi.fn(async () => { throw new LinkedInRateLimited(); }) });
        expect((await findDailyLeads({ icp: icpOf(), deps, limits: fast })).stats.stopped).toBe("rate_limited");
    });
});

