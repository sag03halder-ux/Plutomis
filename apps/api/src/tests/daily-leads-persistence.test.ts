import { describe, expect, it, vi } from "vitest";
import { findDailyLeads, type DailyLeadsDeps, type JobItem, type PersonItem } from "../services/daily-leads/daily-leads.engine.js";
import type { CompanyProfile } from "../services/daily-leads/company-profile.service.js";
import { nextRelaxLevel, parseRunStats } from "../services/daily-leads/daily-leads.service.js";
import { isSheetDue } from "../queues/cron-daily-leads.job.js";
import { parseIcp, relaxIcp } from "../lib/icp.js";

const NOW = new Date("2026-11-05T12:00:00Z");
const icpOf = (over: Record<string, unknown> = {}) => parseIcp({ job_keywords: ["recruiter"], daily_target: 14, industries: ["Staffing and Recruiting"], headcount_min: 20, headcount_max: 200, max_people_per_company: 2, ...over })!;
const co = (id: string, over: Partial<CompanyProfile> = {}): CompanyProfile => ({ company_id: id, name: `Co ${id}`, website: null, domain: null, employee_count: 60, headcount_growth_12m: 8, founded_year: 2015, industry: "Software Development", ...over });
const job = (cid: string): JobItem => ({ id: `j-${cid}`, title: "Recruiter", url: `https://jobs/${cid}`, posted_at: "2026-11-03T00:00:00Z", company: { id: cid, name: `Co ${cid}` } });
const person = (id: string): PersonItem => ({ id, name: `Person ${id}`, headline: "CEO at X", location: "NY", profile_url: `https://li/${id}` });

function deps(over: Partial<DailyLeadsDeps> & { n?: number; known?: Map<string, string>; industry?: string; size?: number } = {}) {
    const n = over.n ?? 40;
    const items = Array.from({ length: n }, (_, i) => job(String(i + 1)));
    return {
        now: () => NOW,
        sleep: vi.fn(async () => undefined),
        searchJobs: vi.fn(async (_k: string, cursor: string | null) => (cursor ? { items: [], cursor: null } : { items, cursor: null })),
        getCompany: vi.fn(async (id: string) => ({ profile: co(id, { industry: over.industry ?? "Software Development", employee_count: over.size ?? 60 }), fetched: true })),
        searchPeople: vi.fn(async (id: string) => [person(`${id}a`), person(`${id}b`)]),
        knownCompanies: vi.fn(async () => over.known ?? new Map<string, string>()),
        recordCompany: vi.fn(async () => undefined),
        existingProfileIds: vi.fn(async () => new Set<string>()),
        ...over,
    } as unknown as DailyLeadsDeps & Record<string, ReturnType<typeof vi.fn>>;
}
const fast = { pauseMs: 0 };

describe("relaxing the filters step by step", () => {
  it("level 1 ignores the industry list, level 2 also widens the size, never the other way round", () => {
    const icp = icpOf();
    expect(relaxIcp(icp, 0)).toBe(icp);
    expect(relaxIcp(icp, 1)).toMatchObject({ industries: undefined, headcount_min: 20, headcount_max: 200 });
    expect(relaxIcp(icp, 2)).toMatchObject({ industries: undefined, headcount_min: 10, headcount_max: 400 });
  });
  it("moves one level up after a run that fell short mostly because of the filters, and stays put otherwise", () => {
    const short = { companies_looked_up: 20, companies_from_cache: 0, skipped_industry: 19, skipped_headcount: 0, stopped: "budget" };
    expect(nextRelaxLevel(short, 0, false)).toBe(1);
    expect(nextRelaxLevel(short, 1, false)).toBe(2);
    expect(nextRelaxLevel(short, 2, false)).toBe(2);
    expect(nextRelaxLevel(short, 0, true)).toBe(0); // the target was reached
    expect(nextRelaxLevel({ ...short, skipped_industry: 2 }, 0, false)).toBe(0); // the filters were not the problem
    expect(nextRelaxLevel({ ...short, stopped: "rate_limited" }, 0, false)).toBe(0);
    expect(nextRelaxLevel({ companies_looked_up: 0, companies_from_cache: 0, stopped: "budget" }, 0, false)).toBe(0);
  });
});

describe("a run that keeps going until it has the leads", () => {
  it("strict first: companies in other industries are dropped, and the run says it stopped at its own limit", async () => {
    const d = deps();
    const { leads, stats } = await findDailyLeads({ icp: icpOf(), deps: d, limits: fast });
    expect(leads).toHaveLength(0);
    expect(stats).toMatchObject({ added: 0, stopped: "budget", skipped_industry: 20, relax_level: 0 });
  });

  it("the next run, one level looser, reaches the target, marks each lead that matched only because of that, and takes no one twice", async () => {
    const d = deps();
    const strict = await findDailyLeads({ icp: icpOf(), deps: d, limits: fast });
    const level = nextRelaxLevel(strict.stats, 0, false);
    expect(level).toBe(1);
    // the companies dropped for their industry were recorded; the loosened run looks at them again
    const known = new Map(Array.from({ length: 20 }, (_, i) => [String(i + 1), "skip_industry"] as [string, string]));
    const d2 = deps({ known });
    const { leads, stats } = await findDailyLeads({ icp: icpOf(), deps: d2, limits: fast, relax: level });
    expect(leads).toHaveLength(14);
    expect(stats).toMatchObject({ added: 14, stopped: "target", relax_level: 1 });
    expect(stats.accepted_relaxed).toBeGreaterThan(0);
    expect(leads.every((l) => /outside your industries/.test(l.signal_summary))).toBe(true);
    expect(new Set(leads.map((l) => l.profile_id)).size).toBe(14); // deduplicated
  });

  it("a loosened run still skips companies it dropped for a filter that is still on", async () => {
    const known = new Map([["1", "skip_headcount"], ["2", "skip_industry"]]);
    const d = deps({ known, n: 3 });
    const { stats } = await findDailyLeads({ icp: icpOf({ daily_target: 14 }), deps: d, limits: fast, relax: 1 });
    expect(stats.skipped_known).toBe(1); // company 1 (size) stays dropped at level 1; company 2 (industry) is looked at again
  });

  it("a size that is outside the range at level 1 but inside at level 2 is accepted at level 2 and marked", async () => {
    const d = deps({ size: 300, industry: "Staffing and Recruiting", n: 10 });
    const l1 = await findDailyLeads({ icp: icpOf({ daily_target: 4 }), deps: d, limits: fast, relax: 1 });
    expect(l1.leads).toHaveLength(0);
    const l2 = await findDailyLeads({ icp: icpOf({ daily_target: 4 }), deps: deps({ size: 300, industry: "Staffing and Recruiting", n: 10 }), limits: fast, relax: 2 });
    expect(l2.leads).toHaveLength(4);
    expect(l2.leads[0]!.signal_summary).toMatch(/outside your company size/);
  });

  it("a run only has to make up what the day is still missing", async () => {
    const d = deps({ industry: "Staffing and Recruiting" });
    const { leads, stats } = await findDailyLeads({ icp: icpOf(), deps: d, limits: fast, target: 5 });
    expect(leads).toHaveLength(5);
    expect(stats).toMatchObject({ target: 5, added: 5, stopped: "target" });
  });

  it("never puts the same person in twice, nor someone who already is a lead", async () => {
    const d = deps({ industry: "Staffing and Recruiting", existingProfileIds: vi.fn(async (ids: string[]) => new Set(ids.filter((i) => i.endsWith("a")))) as any });
    const { leads } = await findDailyLeads({ icp: icpOf({ max_people_per_company: 2 }), deps: d, limits: fast });
    expect(new Set(leads.map((l) => l.profile_id)).size).toBe(leads.length);
    expect(leads.every((l) => !l.profile_id.endsWith("a"))).toBe(true);
  });
});

describe("when the daily job runs a sheet again", () => {
  const icp = JSON.stringify({ job_keywords: ["recruiter"], daily_target: 14 });
  const at = (iso: string) => new Date(iso);
  const sheet = (stats: unknown, lastIso = "2026-11-05T10:00:00Z") => ({ icp_config: icp, icp_last_run_at: at(lastIso), icp_last_run_stats: JSON.stringify(stats) });
  const short = { day: "2026-11-05", day_added: 3, stopped: "budget", runs_today: 1 };

  it("never ran: due. Ran on an earlier day: due. No valid ICP: never", () => {
    expect(isSheetDue({ icp_config: icp, icp_last_run_at: null, icp_last_run_stats: null }, NOW)).toBe(true);
    expect(isSheetDue(sheet(short, "2026-11-04T23:00:00Z"), NOW)).toBe(true);
    expect(isSheetDue({ icp_config: "{}", icp_last_run_at: null, icp_last_run_stats: null }, NOW)).toBe(false);
  });
  it("short of the target after its own per-run limit: again after 15 minutes, not before", () => {
    expect(isSheetDue(sheet(short, "2026-11-05T11:50:00Z"), NOW)).toBe(false);
    expect(isSheetDue(sheet(short, "2026-11-05T11:44:00Z"), NOW)).toBe(true);
  });
  it("after LinkedIn said slow down, or after errors: only after an hour", () => {
    expect(isSheetDue(sheet({ ...short, stopped: "rate_limited" }, "2026-11-05T11:00:01Z"), NOW)).toBe(false);
    expect(isSheetDue(sheet({ ...short, stopped: "errors" }, "2026-11-05T10:59:00Z"), NOW)).toBe(true);
  });
  it("done for the day: the target is met, the account's calls are used up, everything was tried, or it already ran 12 times", () => {
    expect(isSheetDue(sheet({ ...short, day_added: 14 }), NOW)).toBe(false);
    expect(isSheetDue(sheet({ ...short, stopped: "account_budget" }), NOW)).toBe(false);
    expect(isSheetDue(sheet({ ...short, exhausted: true }), NOW)).toBe(false);
    expect(isSheetDue(sheet({ ...short, runs_today: 12 }), NOW)).toBe(false);
  });
  it("a skipped or old-format result for today waits for tomorrow", () => {
    expect(isSheetDue(sheet({ skipped: "backlog", day: "2026-11-05" }), NOW)).toBe(false);
    expect(isSheetDue(sheet({ added: 2, target: 14, stopped: "budget" }), NOW)).toBe(false);
  });
  it("reads stored stats given as text or as an object", () => {
    expect(parseRunStats('{"a":1}')).toEqual({ a: 1 });
    expect(parseRunStats({ a: 1 })).toEqual({ a: 1 });
    expect(parseRunStats("not json")).toBeNull();
    expect(parseRunStats(null)).toBeNull();
  });
});
