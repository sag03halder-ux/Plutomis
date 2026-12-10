/**
 * Recruit v1, the pure parts: the flag, the stages, the candidate profile normaliser, the rules-based fit and the search builders.
 * The search bodies are checked against Unipile's own validation schema for POST /api/v1/linkedin/search (fixtures/unipile-people-search-schemas.json,
 * cut from a real 400 answer), with one rule stricter than Unipile's: a key the schema does not list fails, so a typo cannot pass.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { recruitSuiteEnabled } from "../services/recruit/flag.js";
import { checkMove, cleanTags, effectiveStage } from "../services/recruit/stages.js";
import { monthIndex, profileKey, toCandidateProfile, mergeProfiles, publicIdFromUrl } from "../services/recruit/profile.js";
import { findTerm, parseRequirement, scoreFit, yearsOfExperience, nowMonthOf, type FitJob } from "../services/recruit/fit.js";
import { buildCandidateSearch, criteriaFromJob, hasCriteria, normalizeCriteria, type SearchApi } from "../services/recruit/search.js";
import { cleanLine, fitPrompt } from "../services/recruit/fit-ai.js";
import { postingGaps, postingHtml, reqList, searchesFor } from "../services/recruit/jobs.service.js";

const here = dirname(fileURLToPath(import.meta.url));
const SCHEMAS = JSON.parse(readFileSync(resolve(here, "fixtures/unipile-people-search-schemas.json"), "utf8"));
const TITLE: Record<SearchApi, string> = { classic: "Classic - People", sales_navigator: "Sales Navigator - People", recruiter: "Recruiter - People" };

/** A small JSON schema check for the keywords these schemas use. Returns the problems (empty = valid). */
function validate(schema: any, value: any, path = "$"): string[] {
    if (schema.anyOf) {
        const results = schema.anyOf.map((s: any) => validate(s, value, path));
        return results.some((r: string[]) => r.length === 0) ? [] : [`${path}: matches none of anyOf (${results.map((r: string[]) => r[0]).join(" | ")})`];
    }
    const errs: string[] = [];
    if ("const" in schema && value !== schema.const) errs.push(`${path}: expected ${JSON.stringify(schema.const)}`);
    if (schema.enum && !schema.enum.includes(value)) errs.push(`${path}: ${JSON.stringify(value)} not in enum`);
    const t = schema.type;
    if (t === "object") {
        if (!value || typeof value !== "object" || Array.isArray(value)) return [`${path}: not an object`];
        for (const k of schema.required ?? []) if (!(k in value)) errs.push(`${path}.${k}: required`);
        for (const [k, v] of Object.entries(value)) {
            if (!schema.properties?.[k]) errs.push(`${path}.${k}: unknown key`);
            else errs.push(...validate(schema.properties[k], v, `${path}.${k}`));
        }
    } else if (t === "array") {
        if (!Array.isArray(value)) return [`${path}: not an array`];
        if (schema.minItems !== undefined && value.length < schema.minItems) errs.push(`${path}: fewer than ${schema.minItems}`);
        value.forEach((v, i) => errs.push(...validate(schema.items ?? {}, v, `${path}[${i}]`)));
    } else if (t === "string") {
        if (typeof value !== "string") return [`${path}: not a string`];
        if (schema.minLength !== undefined && value.length < schema.minLength) errs.push(`${path}: too short`);
        if (schema.maxLength !== undefined && value.length > schema.maxLength) errs.push(`${path}: too long`);
        if (schema.pattern && !new RegExp(schema.pattern).test(value)) errs.push(`${path}: does not match ${schema.pattern}`);
    } else if (t === "number" || t === "integer") {
        if (typeof value !== "number") return [`${path}: not a number`];
        if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${path}: below minimum`);
        if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${path}: above maximum`);
    } else if (t === "boolean" && typeof value !== "boolean") errs.push(`${path}: not a boolean`);
    return errs;
}

const FULL = {
    keywords: "golang OR rust",
    titles: ["Backend Engineer", "Platform Engineer"],
    skills: ["Kubernetes", "Go", "PostgreSQL"],
    required_skills: ["Go"],
    locations: [{ id: "101282230", title: "Germany" }, { id: "90009790" }],
    min_years: 4,
    max_years: 9,
    seniority: ["senior", "manager", "owner"] as any,
    open_to_work: true,
    exclude_companies: ["Acme"],
    hide_viewed_days: 30,
};

describe("flag RECRUITER_SUITE", () => {
    it("is off by default and for empty or off words; on for all words; per workspace for a list", () => {
        expect(recruitSuiteEnabled("ws-1", {})).toBe(false);
        for (const v of ["", "off", "0", "false", "no"]) expect(recruitSuiteEnabled("ws-1", { RECRUITER_SUITE: v })).toBe(false);
        for (const v of ["all", "on", "1", "true", "YES"]) expect(recruitSuiteEnabled("ws-1", { RECRUITER_SUITE: v })).toBe(true);
        expect(recruitSuiteEnabled("WS-1", { RECRUITER_SUITE: "ws-2, ws-1" })).toBe(true);
        expect(recruitSuiteEnabled("ws-3", { RECRUITER_SUITE: "ws-2, ws-1" })).toBe(false);
        expect(recruitSuiteEnabled("", { RECRUITER_SUITE: "all" })).toBe(false);
        expect(recruitSuiteEnabled(null, { RECRUITER_SUITE: "all" })).toBe(false);
        // the funding flag does not switch Recruit on
        expect(recruitSuiteEnabled("ws-1", { FUNDING_SUITE: "all" })).toBe(false);
    });
});

describe("stages", () => {
    it("outreach moves Sourced forward to Contacted and Replied, never backwards, never past Replied, never out of Rejected or Hired", () => {
        expect(effectiveStage("sourced", { contacted: true })).toEqual({ stage: "contacted", auto: true });
        expect(effectiveStage("sourced", { contacted: true, replied: true })).toEqual({ stage: "replied", auto: true });
        expect(effectiveStage("contacted", { replied: true })).toEqual({ stage: "replied", auto: true });
        expect(effectiveStage("interview", { replied: true })).toEqual({ stage: "interview", auto: false });
        expect(effectiveStage("rejected", { replied: true })).toEqual({ stage: "rejected", auto: false });
        expect(effectiveStage("hired", { contacted: true })).toEqual({ stage: "hired", auto: false });
        expect(effectiveStage("sourced", null)).toEqual({ stage: "sourced", auto: false });
        expect(effectiveStage("nonsense", { contacted: false })).toEqual({ stage: "sourced", auto: false });
    });
    it("checks moves and cleans tags", () => {
        expect(checkMove("interview", undefined)).toBeNull();
        expect(checkMove("nope", undefined)).toBe("Choose a stage");
        expect(checkMove("rejected", "salary")).toBeNull();
        expect(checkMove("rejected", "rude")).toMatch(/rejection reason/);
        expect(cleanTags([" Go ", "go", "", "  ", "x".repeat(40), ...Array.from({ length: 20 }, (_, i) => `t${i}`)])).toEqual(["Go", "x".repeat(24), ...Array.from({ length: 10 }, (_, i) => `t${i}`)]);
        expect(cleanTags("nope")).toEqual([]);
    });
});

describe("candidate profile", () => {
    it("reads a classic search item", () => {
        const p = toCandidateProfile({ id: "ACoAAB1", name: "Ada Lovelace", headline: "Senior Backend Engineer at Acme", location: "Berlin, Germany", profile_url: "https://www.linkedin.com/in/ada-l?x=1", profile_picture_url: "https://img/a.png", current_company: "Acme" })!;
        expect(p).toMatchObject({ profile_id: "ACoAAB1", public_id: "ada-l", name: "Ada Lovelace", current_company: "Acme", location: "Berlin, Germany", picture_url: "https://img/a.png" });
        expect(profileKey(p)).toBe("acoaab1");
    });
    it("reads a full profile with experience, skills and education, and an applicant wrapper", () => {
        const full = toCandidateProfile({
            provider_id: "ACoX", public_identifier: "grace", first_name: "Grace", last_name: "Hopper", headline: "Engineer", summary: "Builds compilers",
            skills: [{ name: "COBOL" }, "Go", { name: "go" }], education: [{ school: "Yale", degree: "PhD", field_of_study: "Mathematics" }],
            work_experience: [{ position: "Staff Engineer", company: "Navy", start: "2019-03", end: null, current: true }, { position: "Engineer", company: "Univac", start: "3/2014", end: "Feb 2019" }],
            is_open_to_work: true,
        })!;
        expect(full.name).toBe("Grace Hopper");
        expect(full.skills).toEqual(["COBOL", "Go"]);
        expect(full.education).toEqual(["PhD, Mathematics, Yale"]);
        expect(full.current_title).toBe("Staff Engineer");
        expect(full.positions[1]).toMatchObject({ title: "Engineer", company: "Univac", start: 2014 * 12 + 2, end: 2019 * 12 + 1, current: false });
        expect(full.open_to_work).toBe(true);
        const app = toCandidateProfile({ applicant_id: "app-9", id: "app-9", applicant: { provider_id: "ACoY", name: "Lin Wu", public_profile_url: "https://www.linkedin.com/in/linwu" } })!;
        expect(app.profile_id).toBe("ACoY");
        expect(app.public_id).toBe("linwu");
    });
    it("refuses items with no LinkedIn id, bounds every text, strips control characters", () => {
        expect(toCandidateProfile({ name: "Nobody" })).toBeNull();
        expect(toCandidateProfile(null)).toBeNull();
        const p = toCandidateProfile({ id: "x", name: "A\u0000B", headline: "h".repeat(2000) })!;
        expect(p.name).toBe("A B");
        expect(p.headline.length).toBe(500);
    });
    it("parses dates in every shape seen and merges a richer profile", () => {
        expect(monthIndex("2020-01")).toBe(2020 * 12);
        expect(monthIndex({ year: 2020, month: 12 })).toBe(2020 * 12 + 11);
        expect(monthIndex("Dec 2020")).toBe(2020 * 12 + 11);
        expect(monthIndex("2020")).toBe(2020 * 12);
        expect(monthIndex("soon")).toBeNull();
        expect(monthIndex({ year: 1200 })).toBeNull();
        expect(publicIdFromUrl("https://linkedin.com/in/a%20b/")).toBe("a b");
        const base = toCandidateProfile({ id: "x", name: "A", headline: "old" })!;
        const merged = mergeProfiles(base, toCandidateProfile({ id: "x", name: "A", headline: "new", skills: ["Go"] }));
        expect(merged).toMatchObject({ headline: "new", skills: ["Go"], profile_id: "x" });
    });
});

const NOW = new Date("2026-11-07T00:00:00Z");
const job: FitJob = { title: "Senior Backend Engineer", must_haves: ["Go", "Kubernetes", "5+ years of PostgreSQL"], nice_to_haves: ["Kafka"], min_years: 5, max_years: 10, location_text: "Berlin", workplace: "hybrid" };
const strong = toCandidateProfile({
    id: "s1", name: "Strong Fit", headline: "Senior Backend Engineer", location: "Berlin, Germany", skills: ["Golang", "k8s", "Postgres", "Kafka"],
    work_experience: [{ position: "Senior Backend Engineer", company: "A", start: "2018-01", current: true }, { position: "Engineer", company: "B", start: "2014-01", end: "2017-12" }],
})!;

describe("fit by rules", () => {
    it("matches synonyms and words, not parts of words, and says where", () => {
        expect(findTerm("Kubernetes", strong)).toBe("skills");
        expect(findTerm("go", strong)).toBe("skills");
        const java = toCandidateProfile({ id: "j", name: "J", skills: ["JavaScript"] })!;
        expect(findTerm("Java", java)).toBeNull();
        expect(findTerm("JavaScript", java)).toBe("skills");
        expect(findTerm("distributed systems", toCandidateProfile({ id: "d", name: "D", summary: "I build systems that are distributed" })!)).toBe("about");
        expect(parseRequirement("5+ years of PostgreSQL")).toEqual({ years: 5, term: "PostgreSQL" });
        expect(parseRequirement("React (3 years)")).toEqual({ years: 3, term: "React" });
        expect(parseRequirement("Go")).toEqual({ years: null, term: "Go" });
    });
    it("a strong candidate meets everything and the line says so", () => {
        const f = scoreFit(job, strong, NOW);
        expect(f.missing).toEqual([]);
        expect(f.met.map((m) => m.requirement)).toEqual(["Go", "Kubernetes", "5+ years of PostgreSQL"]);
        expect(f.tier).toBe("strong");
        expect(f.score).toBe(100);
        expect(f.years).toBeCloseTo(12.8, 1);
        expect(f.line).toBe("Meets all 3 must-haves. 13 years of experience.");
    });
    it("a weaker candidate: missing must-haves, too few years, another city, short stints", () => {
        const weak = toCandidateProfile({
            id: "w1", name: "Weak", headline: "Frontend Developer", location: "Lisbon, Portugal", skills: ["React", "Go"],
            work_experience: [
                { position: "Dev", company: "A", start: "2025-01", current: true },
                { position: "Dev", company: "B", start: "2024-03", end: "2024-11" },
                { position: "Dev", company: "C", start: "2023-06", end: "2024-01" },
                { position: "Dev", company: "D", start: "2022-09", end: "2023-04" },
            ],
        })!;
        const f = scoreFit(job, weak, NOW);
        expect(f.missing).toEqual(["Kubernetes", "5+ years of PostgreSQL"]);
        expect(f.tier).toBe("weak");
        expect(f.flags).toEqual(["About 4 years of experience, the job asks for 5+", "Based in Lisbon, Portugal, the job is in Berlin", "3 roles under a year in the last five years"]);
        expect(f.line).toBe("Meets 1 of 3 must-haves (missing Kubernetes and 5+ years of PostgreSQL). About 4 years of experience, the job asks for 5+. Based in Lisbon, Portugal, the job is in Berlin.");
        // 44 months of dated roles = 3.7 years: more than one year short of 5, so no marks for years.
        // weights: must 55*(1/3), title 15*0 (frontend developer vs senior backend engineer), years 15*0, nice 10*0, location 5*0
        expect(f.years).toBe(3.7);
        expect(f.score).toBe(Math.round(((55 / 3) / 100) * 100));
    });
    it("a thin profile is never called weak on missing data, and remote jobs ignore location", () => {
        const thin = toCandidateProfile({ id: "t", name: "Thin", headline: "Engineer" })!;
        const f = scoreFit({ ...job, workplace: "remote" }, thin, NOW);
        expect(f.missing.length).toBe(3);
        expect(f.flags[f.flags.length - 1]).toMatch(/^Thin profile/);
        expect(f.line).toBe("Not enough on the profile to judge.");
        expect(f.judged).toBe(2);
        const none = scoreFit({ ...job, must_haves: [], nice_to_haves: [], min_years: null, max_years: null, location_text: null, workplace: null, title: "" }, thin, NOW);
        expect(none.tier).toBe("unknown");
    });
    it("counts overlapping roles once and prefers a reported number", () => {
        const p = toCandidateProfile({ id: "o", name: "O", work_experience: [{ position: "A", company: "X", start: "2020-01", end: "2022-01" }, { position: "B", company: "Y", start: "2021-01", end: "2023-01" }] })!;
        expect(yearsOfExperience(p, nowMonthOf(NOW))).toBe(3);
        expect(yearsOfExperience({ ...p, years_reported: 7.25 }, nowMonthOf(NOW))).toBe(7.3);
    });
});

describe("search bodies", () => {
    it("every account type builds a body that Unipile's own schema accepts, with nothing it does not know", () => {
        for (const api of ["classic", "sales_navigator", "recruiter"] as SearchApi[]) {
            for (const c of [FULL, { titles: ["CTO"] }, { skills: ["Rust"] }, { locations: [{ id: "1" }] }, { min_years: 0 }, { max_years: 2 }, { min_years: 11 }, { keywords: "nurse" }]) {
                const { body } = buildCandidateSearch(api, c);
                expect(validate(SCHEMAS[TITLE[api]], body), `${api} ${JSON.stringify(c)}`).toEqual([]);
            }
        }
    });
    it("recruiter uses the structured filters", () => {
        const { body, unused } = buildCandidateSearch("recruiter", FULL);
        expect(unused).toEqual([]);
        expect(body).toMatchObject({
            api: "recruiter", category: "people", keywords: "golang OR rust",
            role: [{ keywords: "Backend Engineer", priority: "CAN_HAVE", scope: "CURRENT" }, { keywords: "Platform Engineer", priority: "CAN_HAVE", scope: "CURRENT" }],
            skills: [{ keywords: "Go", priority: "MUST_HAVE" }, { keywords: "Kubernetes", priority: "CAN_HAVE" }, { keywords: "PostgreSQL", priority: "CAN_HAVE" }],
            location: [{ id: "101282230", priority: "MUST_HAVE", scope: "CURRENT_OR_OPEN_TO_RELOCATE", title: "Germany" }, { id: "90009790", priority: "MUST_HAVE", scope: "CURRENT_OR_OPEN_TO_RELOCATE" }],
            tenure: { min: 4, max: 9 }, seniority: { include: ["senior", "manager", "owner", "partner"] }, spotlights: ["OPEN_TO_WORK"],
            company: [{ keywords: "Acme", priority: "DOESNT_HAVE", scope: "CURRENT" }], hide_previously_viewed: { timespan: 30 },
        });
    });
    it("sales navigator puts titles and skills in the keywords and maps years to its buckets", () => {
        const { body, unused } = buildCandidateSearch("sales_navigator", FULL);
        expect(body.keywords).toBe('(golang OR rust) AND ("Backend Engineer" OR "Platform Engineer") AND (Go OR Kubernetes OR PostgreSQL)');
        expect(body.location).toEqual({ include: ["101282230", "90009790"] });
        expect(body.seniority).toEqual({ include: ["senior", "experienced_manager", "entry_level_manager", "owner/partner"] });
        expect(body.tenure).toEqual([{ min: 3, max: 5 }, { min: 6, max: 10 }]);
        expect(unused).toEqual(["Open to work", "Exclude companies", "Hide people viewed recently"]);
        expect(buildCandidateSearch("sales_navigator", { min_years: 12 }).body.tenure).toEqual([{ min: 10 }]);
    });
    it("classic: title filter, skills as keywords, says what it cannot use", () => {
        const { body, unused } = buildCandidateSearch("classic", FULL);
        expect(body).toEqual({ api: "classic", category: "people", keywords: "(golang OR rust) AND (Go OR Kubernetes OR PostgreSQL)", advanced_keywords: { title: '"Backend Engineer" OR "Platform Engineer"' }, location: ["101282230", "90009790"] });
        expect(unused).toEqual(["Years of experience", "Seniority", "Open to work", "Exclude companies", "Hide people viewed recently"]);
    });
    it("normalises: swaps min and max, drops bad locations and seniorities, bounds lists", () => {
        const c = normalizeCriteria({ min_years: 9, max_years: 3, locations: [{ id: "abc" }, { id: "12" }, { id: "12" }], seniority: ["boss" as any, "vp"], titles: Array.from({ length: 30 }, (_, i) => `t${i}`) });
        expect([c.min_years, c.max_years]).toEqual([3, 9]);
        expect(c.locations).toEqual([{ id: "12", title: null }]);
        expect(c.seniority).toEqual(["vp"]);
        expect(c.titles.length).toBe(10);
        expect(hasCriteria(normalizeCriteria({}))).toBe(false);
        expect(hasCriteria(normalizeCriteria({ open_to_work: true }))).toBe(true);
    });
    it("a job suggests its own starting criteria", () => {
        const c = criteriaFromJob({ title: "Data Engineer", must_haves: ["5+ years of Python", "Airflow", "a very long requirement that is a sentence"], nice_to_haves: [], locations: [{ id: "5", title: "Pune" }], min_years: 3, max_years: null, seniority: "mid_senior" });
        expect(c).toMatchObject({ titles: ["Data Engineer"], skills: ["Python", "Airflow"], locations: [{ id: "5", title: "Pune" }], min_years: 3, seniority: ["senior", "manager"] });
    });
});

describe("jobs helpers", () => {
    it("account types decide the searches", () => {
        expect(searchesFor("recruiter")).toEqual({ type: "recruiter", searches: ["recruiter", "classic"], default_search: "recruiter" });
        expect(searchesFor("SALES_NAVIGATOR").default_search).toBe("sales_navigator");
        expect(searchesFor(null)).toEqual({ type: "classic", searches: ["classic"], default_search: "classic" });
    });
    it("requirement lists and the posting text", () => {
        expect(reqList([" Go ", "go", "", "Rust"])).toEqual(["Go", "Rust"]);
        expect(postingHtml({ description: "We <build>.\n\nSecond & last.", must_haves: ["Go"], nice_to_haves: [] })).toBe("<p>We &lt;build&gt;.</p><p>Second &amp; last.</p><p><strong>What you need</strong></p><ul><li>Go</li></ul>");
        const j: any = { linkedin_account_id: null, locations: [], workplace: null, description: "short" };
        expect(postingGaps(j, null)).toEqual(["a LinkedIn account", "a LinkedIn location (pick one from the list)", "on-site, hybrid or remote", "a description of at least 100 characters", "the company name"]);
    });
    it("the AI prompt carries the evidence and the answer is cleaned", () => {
        const f = scoreFit(job, strong, NOW);
        const prompt = JSON.parse(fitPrompt({ ...job }, f, strong));
        expect(prompt.rules_check.met.length).toBe(3);
        expect(prompt.candidate.skills).toContain("k8s");
        expect(cleanLine("Strong fit — they know Go\nand k8s")).toBe("Strong fit, they know Go and k8s");
        expect(cleanLine(undefined)).toBe("");
    });
});
