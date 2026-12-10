/**
 * The Daily ICP sources beyond hiring (services/daily-leads/member-sources.engine.ts): people who posted about the problem, and people who
 * know you and changed jobs. Pure: LinkedIn and the database are fakes. The post, company search and connections shapes are the ones Unipile
 * returned on 2026-11-19.
 *
 * Neither source views a profile (owner, 2026-11-19: "isn't that bad if it views people so much?"): the fakes have no profile call at all,
 * and every run reports profile_views 0.
 */
import { describe, expect, it, vi } from "vitest";
import { employerChanged, employerFromHeadline, findChampionLeads, findPostLeads, isHiringPost, normalizeCompany, postMatchesPhrase, type Connection, type MemberSourceDeps, type PostItem, type WatchedPerson } from "../services/daily-leads/member-sources.engine.js";
import type { CompanyProfile } from "../services/daily-leads/company-profile.service.js";
import { LinkedInRateLimited } from "../lib/linkedin-limits.js";
import { icpSources, parseIcp } from "../lib/icp.js";

const NOW = new Date("2026-11-19T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const icpOf = (over: Record<string, unknown> = {}) => parseIcp({ job_keywords: ["head of sales"], post_keywords: ["outbound not working"], sources: { posts: true, champions: true }, headcount_min: 10, headcount_max: 500, ...over })!;
const company = (name: string, over: Partial<CompanyProfile> = {}): CompanyProfile => ({ company_id: `id-${normalizeCompany(name)}`, name, website: null, domain: null, employee_count: 80, headcount_growth_12m: 10, founded_year: 2016, industry: "Software Development", ...over });
const post = (authorId: string, over: Partial<PostItem> = {}, author: Record<string, unknown> = {}): PostItem => ({
    social_id: `urn:li:activity:${authorId}`, text: "Our outbound is not working anymore, reply rates fell off a cliff", parsed_datetime: daysAgo(1), share_url: `https://www.linkedin.com/posts/${authorId}`, is_repost: false,
    author: { id: authorId, public_identifier: `pub-${authorId}`, name: `Person ${authorId}`, is_company: false, headline: `Founder & CEO at Acme ${authorId}`, profile_picture_url: undefined, ...author },
    ...over,
});

type Over = Partial<MemberSourceDeps> & { posts?: Record<string, PostItem[][]>; companies?: Record<string, Partial<CompanyProfile> | null>; known?: WatchedPerson[]; pages?: Connection[][]; before?: Record<string, string> };
function deps(over: Over = {}) {
    const d: any = {
        now: () => NOW,
        sleep: vi.fn(async () => undefined),
        searchPosts: vi.fn(async (kw: string, cursor: string | null) => {
            const pages = over.posts?.[kw] ?? [[]];
            const i = cursor ? Number(cursor) : 0;
            return { items: pages[i] ?? [], cursor: i + 1 < pages.length ? String(i + 1) : null };
        }),
        findCompanyByName: vi.fn(async (name: string) => {
            const o = over.companies?.[name];
            return { profile: o === null ? null : company(name, o ?? {}), searched: true };
        }),
        existingProfileIds: vi.fn(async () => new Set<string>()),
        recentlyDelivered: vi.fn(async () => new Set<string>()),
        suppressed: vi.fn(async () => new Set<string>()),
        connections: vi.fn(async (cursor: string | null) => {
            const pages = over.pages ?? [[]];
            const i = cursor ? Number(cursor) : 0;
            return { items: pages[i] ?? [], cursor: i + 1 < pages.length ? String(i + 1) : null };
        }),
        knownPeople: vi.fn(async () => over.known ?? []),
        lastHeadlines: vi.fn(async (ids: string[]) => new Map(ids.filter((id) => over.before && id in over.before).map((id) => [id, over.before![id]]))),
        recordHeadline: vi.fn(async () => undefined),
        ...over,
    };
    return d as MemberSourceDeps & Record<string, ReturnType<typeof vi.fn>>;
}
const fast = { pauseMs: 0 };

describe("helpers", () => {
    it("a post matches a phrase when it really says it (two thirds of the words, contractions read as 'not')", () => {
        expect(postMatchesPhrase("Honestly our outbound isn't working at all", "outbound not working")).toBe(true);
        expect(postMatchesPhrase("Outbound not working? Here is why", "outbound not working")).toBe(true);
        expect(postMatchesPhrase("We are hiring an outbound SDR", "outbound not working")).toBe(false);
        expect(postMatchesPhrase("", "outbound not working")).toBe(false);
    });
    it("hiring posts are not problems", () => {
        expect(isHiringPost("We're hiring! Outbound SDR, apply now")).toBe(true);
        expect(isHiringPost("Our outbound is not working")).toBe(false);
    });
    it("reads the employer a headline names (the real headlines of the 2026-11-19 post search included)", () => {
        expect(employerFromHeadline("Founder at Reza Business Hub")).toBe("Reza Business Hub");
        expect(employerFromHeadline("Go To Market specialist at Stott and May")).toBe("Stott and May");
        expect(employerFromHeadline("BDR Manager @ Aligned | 100 Powerful Women in Sales 2026")).toBe("Aligned");
        expect(employerFromHeadline("Founder of Shipday")).toBe("Shipday");
        expect(employerFromHeadline("VP Sales at Acme, Inc. - building the future")).toBe("Acme");
        expect(employerFromHeadline("PropTech Talent Partner | GTM & Technical Hiring | Startups")).toBeNull();
        expect(employerFromHeadline("")).toBeNull();
    });
    it("tells a new employer from the same one", () => {
        expect(normalizeCompany("Acme, Inc.")).toBe("acme");
        expect(employerChanged("Old Co", "Acme")).toBe(true);
        expect(employerChanged("Acme Inc", "Acme")).toBe(false);
        expect(employerChanged("Shipday", "Shipday Logistics")).toBe(false);
        expect(employerChanged(null, "Acme")).toBe(false);
    });
});

describe("the ICP's sources", () => {
    it("hiring is on unless switched off; the order is champions, posts, hiring", () => {
        expect(icpSources(parseIcp({ job_keywords: ["head of sales"] })!)).toEqual(["hiring"]);
        expect(icpSources(icpOf())).toEqual(["champions", "posts", "hiring"]);
        expect(icpSources(icpOf({ sources: { hiring: false, posts: true } }))).toEqual(["posts"]);
    });
    it("posts need a phrase, at least one source stays on, and job keywords are needed only while hiring is on", () => {
        expect(parseIcp({ job_keywords: ["x y"], sources: { posts: true } })).toBeNull();
        expect(parseIcp({ job_keywords: ["x y"], sources: { hiring: false } })).toBeNull();
        expect(parseIcp({ job_keywords: [], sources: { hiring: false, champions: true } })).not.toBeNull();
        expect(parseIcp({ job_keywords: [] })).toBeNull();
        expect(parseIcp({ job_keywords: ["x y"], post_keywords: ["ab"] })).toBeNull();
        expect(parseIcp({ job_keywords: ["x y"], sources: { other: true } })).toBeNull();
    });
});

describe("findPostLeads", () => {
    it("turns a fitting author's post into a lead that says why, without viewing anyone", async () => {
        const d = deps({ posts: { "outbound not working": [[post("ACoA1")]] } });
        const { leads, stats } = await findPostLeads({ icp: icpOf(), deps: d, target: 5, limits: fast });
        expect(leads).toHaveLength(1);
        expect(leads[0]).toMatchObject({
            profile_id: "ACoA1", name: "Person ACoA1", first_name: "Person", last_name: "ACoA1", profile_url: "https://www.linkedin.com/in/pub-ACoA1", source: "posts", connected: false,
            signal_job_url: "https://www.linkedin.com/posts/ACoA1", intent_level: "high", intent_signals: [{ key: "pain_post", label: 'Posted about "outbound not working"' }],
        });
        expect(leads[0].signal_summary).toMatch(/^Posted yesterday: "Our outbound is not working anymore/);
        expect(leads[0].signal_summary).toContain("Acme ACoA1 · 80 employees");
        expect(d.findCompanyByName).toHaveBeenCalledWith("Acme ACoA1");
        expect(stats).toMatchObject({ source: "posts", added: 1, company_searches: 1, profile_views: 0 });
    });

    it("drops company pages, reposts, stale, off-topic and hiring posts, job seekers and people without a decision-maker title, before any lookup", async () => {
        const items = [
            post("co", {}, { is_company: true }), post("re", { is_repost: true }), post("old", { parsed_datetime: daysAgo(10) }), post("off", { text: "Great conference today" }),
            post("hire", { text: "We're hiring because our outbound is not working" }), post("seek", {}, { headline: "Open to work | SDR" }), post("eng", {}, { headline: "Software Engineer at Acme" }),
            post("ok"),
        ];
        const d = deps({ posts: { "outbound not working": [items] } });
        const { leads, stats } = await findPostLeads({ icp: icpOf(), deps: d, target: 5, limits: fast });
        expect(leads.map((l) => l.profile_id)).toEqual(["ok"]);
        expect(stats).toMatchObject({ posts_seen: 8, skipped_not_a_person: 2, skipped_stale: 1, skipped_off_topic: 2, skipped_wrong_person: 2 });
        expect(d.findCompanyByName).toHaveBeenCalledTimes(1);
    });

    it("an author whose headline names no employer, or names one LinkedIn does not know, is skipped (never viewed to find out)", async () => {
        const d = deps({
            posts: { "outbound not working": [[post("vague", {}, { headline: "Founder | Helping teams sell" }), post("unknown", {}, { headline: "CEO at Nowhere Labs" })]] },
            companies: { "Nowhere Labs": null },
        });
        const { leads, stats } = await findPostLeads({ icp: icpOf(), deps: d, target: 5, limits: fast });
        expect(leads).toEqual([]);
        expect(stats.skipped_no_company).toBe(2);
    });

    it("never proposes someone who asked to stop, is already in the workspace, or was just given to another workspace; one lead per author", async () => {
        const d = deps({
            posts: { "outbound not working": [[post("stop"), post("have"), post("other"), post("ok"), post("ok", { social_id: "urn:li:activity:2" })]] },
            suppressed: vi.fn(async () => new Set(["stop"])), existingProfileIds: vi.fn(async () => new Set(["have"])), recentlyDelivered: vi.fn(async () => new Set(["other"])),
        });
        const { leads, stats } = await findPostLeads({ icp: icpOf(), deps: d, target: 5, limits: fast });
        expect(leads.map((l) => l.profile_id)).toEqual(["ok"]);
        expect(stats).toMatchObject({ skipped_suppressed: 1, skipped_known: 2 });
    });

    it("the company must fit the ICP, the per-company cap holds, and one company is searched once", async () => {
        const same = { headline: "Founder at Same Co" };
        const d = deps({
            posts: { "outbound not working": [[post("small", {}, { headline: "CEO at Tiny" }), post("a1", {}, same), post("a2", {}, same), post("a3", {}, same)]] },
            companies: { Tiny: { employee_count: 3 } },
        });
        const { leads, stats } = await findPostLeads({ icp: icpOf({ max_people_per_company: 2 }), deps: d, target: 5, limits: fast });
        expect(leads.map((l) => l.profile_id)).toEqual(["a1", "a2"]);
        expect(stats.skipped_company).toBe(2);
        expect(d.findCompanyByName).toHaveBeenCalledTimes(2); // Tiny and Same Co, each once
    });

    it("stops at the target, at the company search budget, and on a rate limit", async () => {
        const many = Array.from({ length: 6 }, (_, i) => post(`p${i}`));
        let r = await findPostLeads({ icp: icpOf(), deps: deps({ posts: { "outbound not working": [many] } }), target: 2, limits: fast });
        expect(r.leads).toHaveLength(2);
        expect(r.stats.stopped).toBe("target");
        r = await findPostLeads({ icp: icpOf(), deps: deps({ posts: { "outbound not working": [many] } }), target: 5, limits: { ...fast, maxCompanySearches: 3 } });
        expect(r.leads).toHaveLength(3);
        expect(r.stats.stopped).toBe("budget");
        r = await findPostLeads({ icp: icpOf(), deps: deps({ searchPosts: vi.fn(async () => { throw new LinkedInRateLimited("429"); }) as any }), target: 5, limits: fast });
        expect(r.stats.stopped).toBe("rate_limited");
    });

    it("does nothing without phrases or with no room left", async () => {
        const d = deps();
        expect((await findPostLeads({ icp: parseIcp({ job_keywords: ["head of sales"] })!, deps: d, target: 5, limits: fast })).stats.stopped).toBe("off");
        expect((await findPostLeads({ icp: icpOf(), deps: d, target: 0, limits: fast })).stats.stopped).toBe("target");
        expect(d.searchPosts).not.toHaveBeenCalled();
    });
});

describe("findChampionLeads", () => {
    const known = (id: string, over: Partial<WatchedPerson> = {}): WatchedPerson => ({ profile_id: id, name: `Champ ${id}`, known_company_id: "old-co", known_company: "Old Co", relation: "replied", ...over });
    const conn = (id: string, headline: string): Connection => ({ member_id: id, public_identifier: `pub-${id}`, first_name: "Champ", last_name: id, headline });

    it("someone who knows you whose headline now names a new, fitting employer becomes a connected lead; nobody is viewed", async () => {
        const d = deps({ known: [known("w1")], pages: [[conn("stranger", "CEO at Elsewhere"), conn("w1", "VP Sales at Acme")]], before: { w1: "Head of Growth at Old Co" } });
        const { leads, stats } = await findChampionLeads({ icp: icpOf(), deps: d, target: 3, limits: fast });
        expect(leads).toHaveLength(1);
        expect(leads[0]).toMatchObject({ profile_id: "w1", source: "champions", connected: true, profile_url: "https://www.linkedin.com/in/pub-w1", intent_signals: [{ key: "new_role", label: "New job at Acme" }] });
        expect(leads[0].signal_summary).toMatch(/^Moved from Old Co to Acme: "VP Sales at Acme"; they replied to you before/);
        expect(d.recordHeadline).toHaveBeenCalledWith("w1", "VP Sales at Acme");
        expect(stats).toMatchObject({ connections_read: 2, watched: 1, added: 1, profile_views: 0 });
    });

    it("the first time, the old lead's company is the 'before'; the same employer, no employer, or an unchanged headline gives nothing", async () => {
        const d = deps({
            known: [known("first"), known("same"), known("vague"), known("still")],
            pages: [[conn("first", "COO at Acme"), conn("same", "CEO at Old Co Inc"), conn("vague", "Helping founders grow"), conn("still", "VP at Old Co")]],
            before: { still: "VP at Old Co" },
        });
        const { leads, stats } = await findChampionLeads({ icp: icpOf(), deps: d, target: 5, limits: fast });
        expect(leads.map((l) => l.profile_id)).toEqual(["first"]);
        expect(stats.no_new_role).toBe(3);
        expect(stats.baselines).toBe(3);
        // an unchanged headline is not written again
        expect(d.recordHeadline).toHaveBeenCalledTimes(3);
        expect(d.recordHeadline).not.toHaveBeenCalledWith("still", expect.anything());
    });

    it("the new employer must fit, and someone who asked to stop is never proposed", async () => {
        const d = deps({
            known: [known("small"), known("stop"), known("ok")],
            pages: [[conn("small", "CEO at Tiny"), conn("stop", "CEO at Acme"), conn("ok", "CEO at Acme")]],
            companies: { Tiny: { employee_count: 2 } },
            suppressed: vi.fn(async () => new Set(["stop"])),
        });
        const { leads, stats } = await findChampionLeads({ icp: icpOf(), deps: d, target: 5, limits: fast });
        expect(leads.map((l) => l.profile_id)).toEqual(["ok"]);
        expect(stats).toMatchObject({ skipped_suppressed: 1, skipped_company: 1 });
    });

    it("reads at most the allowed pages of the connections list, and nothing at all when nobody knows you yet", async () => {
        const d = deps({ known: [known("w1")], pages: Array.from({ length: 9 }, () => [conn("x", "CEO at X")]) });
        await findChampionLeads({ icp: icpOf(), deps: d, target: 3, limits: { ...fast, maxConnectionPages: 3 } });
        expect(d.connections).toHaveBeenCalledTimes(3);
        const empty = deps({ known: [] });
        expect((await findChampionLeads({ icp: icpOf(), deps: empty, target: 3, limits: fast })).stats.watched).toBe(0);
        expect(empty.connections).not.toHaveBeenCalled();
    });
});
