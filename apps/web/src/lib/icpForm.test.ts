import { describe, expect, it } from "vitest";
import { applySuggestion, buildIcpConfig, EMPTY_ICP_FORM, icpToForm, type IcpFormValues } from "./icpForm";

const form = (over: Partial<IcpFormValues> = {}): IcpFormValues => ({ ...EMPTY_ICP_FORM, jobKeywords: "head of sales", ...over });
const ok = (f: IcpFormValues) => { const r = buildIcpConfig(f); if ("error" in r) throw new Error(r.error); return r.config; };
const err = (f: IcpFormValues) => { const r = buildIcpConfig(f); return "error" in r ? r.error : null; };

describe("buildIcpConfig", () => {
  it("builds the smallest valid ICP and defaults to 14 leads a day", () => {
    expect(ok(form())).toEqual({ job_keywords: ["head of sales"], daily_target: 14 });
  });
  it("splits lists on commas and new lines and drops empties", () => {
    const c = ok(form({ jobKeywords: " head of sales ,sales director\n, ", titles: "CEO, founder", industries: "software,\nmarketing" }));
    expect(c.job_keywords).toEqual(["head of sales", "sales director"]);
    expect(c.decision_maker_titles).toEqual(["CEO", "founder"]);
    expect(c.industries).toEqual(["software", "marketing"]);
  });
  it("omits what was left empty instead of sending empty lists or zeros", () => {
    const c = ok(form());
    for (const key of ["decision_maker_titles", "industries", "headcount_min", "headcount_max"]) expect(key in c).toBe(false);
  });
  it("reads the size range and the daily target", () => {
    expect(ok(form({ headcountMin: "10", headcountMax: "200", dailyTarget: "25" }))).toMatchObject({ headcount_min: 10, headcount_max: 200, daily_target: 25 });
    expect(ok(form({ headcountMin: "10" }))).toMatchObject({ headcount_min: 10 });
    expect(ok(form({ dailyTarget: "" })).daily_target).toBe(14);
  });
  it("says what is wrong instead of sending something the server would refuse", () => {
    expect(err(form({ jobKeywords: "" }))).toMatch(/at least one job title/);
    expect(err(form({ jobKeywords: "  , ," }))).toMatch(/at least one job title/);
    expect(err(form({ jobKeywords: "a, b, c, d, e, f" }))).toMatch(/up to 5/);
    expect(err(form({ jobKeywords: "x" }))).toMatch(/2 to 80/);
    expect(err(form({ headcountMin: "50", headcountMax: "10" }))).toMatch(/not be above/);
    for (const bad of ["0", "-3", "2.5", "abc", "1000001"]) expect(err(form({ headcountMin: bad })), bad).toMatch(/Minimum employees/);
    for (const bad of ["0", "51", "1.5", "x"]) expect(err(form({ dailyTarget: bad })), bad).toMatch(/Leads per day/);
    expect(err(form({ titles: Array.from({ length: 13 }, (_, i) => `Title${i}`).join(",") }))).toMatch(/up to 12/);
    expect(err(form({ industries: Array.from({ length: 11 }, (_, i) => `Ind${i}`).join(",") }))).toMatch(/up to 10/);
  });
  it("accepts the limits themselves", () => {
    expect(err(form({ jobKeywords: "a1, b2, c3, d4, e5", dailyTarget: "50", headcountMin: "1", headcountMax: "1000000" }))).toBeNull();
    expect(err(form({ dailyTarget: "1" }))).toBeNull();
    expect(err(form({ headcountMin: "7", headcountMax: "7" }))).toBeNull();
  });
});

describe("icpToForm", () => {
  it("shows a saved ICP in the form and turns back into the same ICP", () => {
    const saved = { job_keywords: ["head of sales", "sales director"], decision_maker_titles: ["CEO"], industries: ["software"], headcount_min: 10, headcount_max: 200, daily_target: 20 };
    const values = icpToForm(saved);
    expect(values).toEqual({ jobKeywords: "head of sales, sales director", titles: "CEO", industries: "software", headcountMin: "10", headcountMax: "200", dailyTarget: "20", useHiring: true, usePosts: false, postPhrases: "", useChampions: false });
    expect(ok(values)).toEqual(saved);
  });
  it("gives an empty form for a missing ICP and leaves optional parts empty", () => {
    expect(icpToForm(null)).toEqual(EMPTY_ICP_FORM);
    expect(icpToForm(undefined)).toEqual(EMPTY_ICP_FORM);
    expect(icpToForm({ job_keywords: ["x1"], daily_target: 14 })).toMatchObject({ titles: "", industries: "", headcountMin: "", headcountMax: "" });
  });
});

describe("applySuggestion", () => {
  it("fills in what the suggestion has and keeps what it does not", () => {
    const typed = form({ jobKeywords: "my own job", industries: "retail", dailyTarget: "20" });
    const r = applySuggestion(typed, { job_keywords: ["head of sales", "sales director"], headcount_min: 10, headcount_max: 200 });
    expect(r).toMatchObject({ jobKeywords: "head of sales, sales director", industries: "retail", headcountMin: "10", headcountMax: "200", dailyTarget: "20" });
    expect(ok(r)).toMatchObject({ job_keywords: ["head of sales", "sales director"], headcount_min: 10, daily_target: 20 });
  });
  it("changes nothing for an empty or missing suggestion, and never edits the form it was given", () => {
    const typed = form();
    expect(applySuggestion(typed, null)).toBe(typed);
    expect(applySuggestion(typed, undefined)).toBe(typed);
    expect(applySuggestion(typed, {})).toEqual(typed);
    expect(applySuggestion(typed, { job_keywords: [], industries: [] })).toEqual(typed);
    applySuggestion(typed, { job_keywords: ["x1"] });
    expect(typed.jobKeywords).toBe("head of sales");
  });
});

describe("where the leads come from (2026-11-19)", () => {
  it("keeps the default (hiring only) saved exactly as before", () => {
    const c = ok(form());
    expect(c.sources).toBeUndefined();
    expect(c.post_keywords).toBeUndefined();
  });
  it("saves the sources that are on and the phrases, and reads them back", () => {
    const c = ok(form({ usePosts: true, postPhrases: "outbound is not working, need more leads", useChampions: true }));
    expect(c.sources).toEqual({ posts: true, champions: true });
    expect(c.post_keywords).toEqual(["outbound is not working", "need more leads"]);
    const back = icpToForm(c);
    expect(back).toMatchObject({ useHiring: true, usePosts: true, useChampions: true, postPhrases: "outbound is not working, need more leads" });
  });
  it("hiring can be switched off, and then needs no job titles", () => {
    const c = ok(form({ jobKeywords: "", useHiring: false, useChampions: true }));
    expect(c.sources).toEqual({ hiring: false, champions: true });
    expect(c.job_keywords).toEqual([]);
  });
  it("says what is missing", () => {
    expect(err(form({ useHiring: false }))).toBe("Choose at least one place to find leads");
    expect(err(form({ usePosts: true }))).toMatch(/^Add at least one phrase/);
    expect(err(form({ usePosts: true, postPhrases: "ab" }))).toBe("Each phrase must be 3 to 80 characters");
    expect(err(form({ usePosts: true, postPhrases: "a1 x, b2 x, c3 x, d4 x, e5 x, f6 x" }))).toBe("Use up to 5 phrases");
    expect(err(form({ jobKeywords: "" }))).toMatch(/^Add at least one job title/);
  });
});

