import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkTemplate } from "@/lib/template-variables";
import { emptyProfileAnswer, mockBusiness, mockCuts, mockDeckAnswer, mockProfile, mockProfileInput, mockSummary, mockTargets } from "@/lib/funding-raise-mock";
import {
  ALL_STAGES, BOARD_COLUMNS, BUSINESS_MODEL_LABEL, INVESTOR_TEMPLATES, PASS_REASON_LABEL, ROUND_OPTIONS, STATUS_HINT, STATUS_LABEL, TARGET_STAGE_LABEL, TIER_LABEL, THIN_CUT_TOTAL,
  NEXT_STAGE, deckViews, fitLine, funnelBars, nextAction, raiseSteps, roundShort,
  checklist, inputOf, roundKeyOf, cleanProfile, cutRows, emptyProfile, groupByStage, parseNumber, profileIsReady, pipelineFacts, profileSummaryLine, raiseNumbers, sameProfile, usd, validateProfile, businessIsThin,
} from "@/lib/funding-raise";
import { sectorLabel } from "@/lib/fundraising";
import type { Target, TargetStage } from "@/lib/api/funding-raise-api";

const t = (stage: Target["stage"], over: Partial<Target> = {}): Target => ({ ...mockTargets()[0], id: `t-${stage}-${Math.random()}`, stage, ...over });
const snap = (score: number, tier: "strong" | "good") => ({ score, tier, reasons: [], warnings: [], signals_used: "6 of 6" });

describe("money and numbers", () => {
  it("writes dollars short", () => {
    expect(usd(2_000_000)).toBe("$2M");
    expect(usd(1_500_000)).toBe("$1.5M");
    expect(usd(750_000)).toBe("$750k");
    expect(usd(900)).toBe("$900");
    expect(usd(null)).toBe("-");
  });
  it("parses typed numbers: blank is null, junk is NaN, commas are ignored", () => {
    expect(parseNumber("")).toBeNull();
    expect(parseNumber(" 2,000,000 ")).toBe(2_000_000);
    expect(Number.isNaN(parseNumber("two"))).toBe(true);
  });
});

describe("profile", () => {
  const P = mockProfileInput;
  it("is ready with a round, a size and a sector, and not before", () => {
    expect(profileIsReady(emptyProfile())).toBe(false);
    expect(profileIsReady({ ...emptyProfile(), round_name: "Seed", target_usd: 1 })).toBe(false);
    expect(profileIsReady(P())).toBe(true);
  });
  it("validates sizes, runway and links the way the server does", () => {
    expect(validateProfile(P())).toEqual({});
    expect(validateProfile({ ...P(), target_usd: 0 }).target_usd).toBeTruthy();
    expect(validateProfile({ ...P(), target_usd: 1.5 }).target_usd).toBeTruthy();
    expect(validateProfile({ ...P(), target_usd: Number.NaN }).target_usd).toBeTruthy();
    expect(validateProfile({ ...P(), min_cheque_usd: 3_000_000 }).min_cheque_usd).toMatch(/cannot be above/);
    expect(validateProfile({ ...P(), runway_months: 200 }).runway_months).toBeTruthy();
    expect(validateProfile({ ...P(), deck_url: "deck" }).deck_url).toBeTruthy();
    expect(validateProfile({ ...P(), deck_url: "http://example.com/deck" }).deck_url).toBeTruthy();
    expect(validateProfile({ ...P(), dataroom_url: "javascript:alert(1)" }).dataroom_url).toBeTruthy();
    expect(validateProfile({ ...P(), traction: { ...P().traction, users: -1 } }).users).toBeTruthy();
    expect(validateProfile({ ...P(), traction: { ...P().traction, users: 2.5 } }).users).toBeTruthy();
    expect(validateProfile({ ...P(), traction: { ...P().traction, growth: -150 } }).growth).toBeTruthy();
    expect(validateProfile({ ...P(), sectors: Array.from({ length: 9 }, (_, i) => `s${i}`) }).sectors).toBeTruthy();
    expect(validateProfile({ ...P(), geography: { ...P().geography, open_to: Array.from({ length: 11 }, (_, i) => `p${i}`) } }).open_to).toBeTruthy();
  });
  it("leaves out the optional things that are empty (a thin profile is valid)", () => {
    expect(validateProfile(emptyProfile())).toEqual({});
  });
  it("cleans text and lists before saving, and compares profiles after cleaning", () => {
    const p = { ...P(), round_name: "  ", sectors: ["ai", " ai ", ""], geography: { company_country: " India ", operate_in: [" a ", ""], open_to: [] } };
    const c = cleanProfile(p);
    expect(c.round_name).toBeNull();
    expect(c.sectors).toEqual(["ai"]);
    expect(c.geography).toEqual({ company_country: "India", operate_in: ["a"], open_to: [] });
    expect(sameProfile(p, c)).toBe(true);
    expect(sameProfile(P(), { ...P(), target_usd: 1 })).toBe(false);
  });
  it("takes the read only fields off a profile answer before it is saved", () => {
    const sent = inputOf(mockProfile());
    expect(Object.keys(sent).sort()).toEqual(Object.keys(P()).sort());
    for (const k of ["saved", "round_stage", "revision", "updated_at"]) expect(sent).not.toHaveProperty(k);
  });
  it("finds the round select value from the free text round name", () => {
    expect(roundKeyOf({ round_name: "Seed" })).toBe("seed");
    expect(roundKeyOf({ round_name: "pre-seed" })).toBe("pre_seed");
    expect(roundKeyOf({ round_name: "Series A" })).toBe("series_a");
    expect(roundKeyOf({ round_name: "Bridge", round_stage: null })).toBe("custom");
    expect(roundKeyOf({ round_name: null })).toBeNull();
  });
  it("summarises the round in a line", () => {
    expect(profileSummaryLine(P(), sectorLabel)).toBe("Seed, $2M, B2B SaaS and AI");
    expect(profileSummaryLine(emptyProfile(), sectorLabel)).toBe("");
  });
  it("knows a Business Profile with nothing in it", () => {
    expect(businessIsThin(null)).toBe(true);
    expect(businessIsThin({ what_we_do: null, offer: null, proof_points: [], competitors: [] })).toBe(true);
    expect(businessIsThin(mockBusiness)).toBe(false);
  });
});

describe("board", () => {
  it("has the seven stages of the plan and lets a person move to any of them", () => {
    expect(BOARD_COLUMNS.map((c) => c.key)).toEqual(["added", "contacted", "replied", "intro_call", "partner_meeting", "term_sheet", "passed"]);
    expect(ALL_STAGES).toEqual(BOARD_COLUMNS.map((c) => c.key));
  });
  it("groups targets by stage, best score first", () => {
    const a = t("added", { snapshot: snap(60, "good") });
    const b = t("added", { snapshot: snap(90, "strong") });
    const c = t("passed");
    const g = groupByStage([a, b, c]);
    expect(g.added).toEqual([b, a]);
    expect(g.passed).toEqual([c]);
    expect(g.replied).toEqual([]);
  });
  it("counts like the funnel from the server's counts per stage: a later stage also counts as the earlier ones, passed only as passed", () => {
    const by = (counts: Partial<Record<TargetStage, number>>) => BOARD_COLUMNS.map((c) => ({ key: c.key, label: c.label, total: counts[c.key] ?? 0 }));
    const n = raiseNumbers({ total: 6, by_stage: by({ added: 1, contacted: 1, replied: 1, intro_call: 1, term_sheet: 1, passed: 1 }) });
    expect(n).toEqual({ targets: 6, contacted: 4, replied: 3, meetings: 2, passed: 1 });
    expect(raiseNumbers({ total: 0, by_stage: [] })).toEqual({ targets: 0, contacted: 0, replied: 0, meetings: 0, passed: 0 });
  });
  it("tells the checklist how many investors there are and whether any moved on, from the cuts", () => {
    const by = (counts: Partial<Record<TargetStage, number>>) => BOARD_COLUMNS.map((c) => ({ key: c.key, label: c.label, total: counts[c.key] ?? 0 }));
    const appr = (warm: number) => (warm ? [{ key: "warm", label: "Warm intro asked", total: warm, contacted: 0, replied: 0, meeting: 0, term_sheet: 0, passed: 0 }] : []);
    expect(pipelineFacts({ total: 0, by_stage: by({}), by_approach: [] })).toEqual({ total: 0, progressed: false });
    expect(pipelineFacts({ total: 3, by_stage: by({ added: 3 }), by_approach: appr(0) })).toEqual({ total: 3, progressed: false });
    expect(pipelineFacts({ total: 3, by_stage: by({ added: 2, contacted: 1 }), by_approach: appr(0) }).progressed).toBe(true);
    expect(pipelineFacts({ total: 3, by_stage: by({ added: 3 }), by_approach: appr(1) }).progressed).toBe(true);
  });
});

const NONE = { total: 0, progressed: false };
describe("checklist", () => {
  const ids = (items: ReturnType<typeof checklist>) => items.filter((i) => i.done).map((i) => i.id);
  it("starts with nothing done", () => {
    expect(ids(checklist({ profile: null, business: null, pipeline: NONE }))).toEqual([]);
  });
  it("ticks each step from what is saved", () => {
    expect(ids(checklist({ profile: mockProfileInput(), business: mockBusiness, pipeline: NONE }))).toEqual(["profile", "business"]);
    expect(ids(checklist({ profile: mockProfileInput(), business: mockBusiness, pipeline: { total: 1, progressed: false } }))).toEqual(["profile", "business", "matches"]);
    expect(ids(checklist({ profile: mockProfileInput(), business: mockBusiness, pipeline: { total: 1, progressed: true } }))).toContain("reach");
    expect(ids(checklist({ profile: mockProfileInput(), business: mockBusiness, pipeline: { total: 1, progressed: true } }))).toContain("reach");
    expect(ids(checklist({ profile: mockProfileInput(), business: mockBusiness, pipeline: { total: 10, progressed: false } }))).toContain("pipeline");
    expect(ids(checklist({ profile: mockProfileInput(), business: mockBusiness, pipeline: NONE, templatesAdded: true }))).toContain("templates");
  });
  it("has one link or action per step", () => {
    for (const i of checklist({ profile: null, business: null, pipeline: NONE })) expect(!!i.to !== (i.action === "templates")).toBe(true);
  });
});

describe("funnel cuts", () => {
  const c = (key: string, total: number, label = key) => ({ key, label, total });
  it("turns cuts into rows with shares, hiding empty groups, ordered", () => {
    const rows = cutRows([c("good", 1), c("strong", 3), c("stretch", 0)], 4, ["strong", "good", "stretch"]);
    expect(rows.map((r) => [r.key, r.total, r.share])).toEqual([["strong", 3, 0.75], ["good", 1, 0.25]]);
  });
  it("uses the server's label, sorts by size when no order is given, and survives a total of 0", () => {
    expect(cutRows([c("b", 1, "Bee"), c("a", 2, "Ay")], 3).map((r) => r.label)).toEqual(["Ay", "Bee"]);
    expect(cutRows([c("a", 2)], 0)[0].share).toBe(0);
  });
  it("keeps the reached counts of a cut", () => {
    const r = cutRows(mockCuts().by_tier, mockCuts().total, ["strong", "good"])[0];
    expect(r).toMatchObject({ key: "strong", total: 3, contacted: 2, replied: 1 });
  });
  it("says counts below the thin total are hints", () => {
    expect(THIN_CUT_TOTAL).toBe(20);
    expect(mockCuts().total).toBeLessThan(THIN_CUT_TOTAL);
  });
});

describe("investor messages", () => {
  it("has five, with unique names, each passing the library checks", () => {
    expect(INVESTOR_TEMPLATES).toHaveLength(5);
    expect(new Set(INVESTOR_TEMPLATES.map((x) => x.name.toLowerCase())).size).toBe(5);
    for (const x of INVESTOR_TEMPLATES) expect(checkTemplate({ message: x.message, subject: x.subject, type: x.type }), x.name).toEqual([]);
  });
  it("keeps the connection note inside the 200 character free account limit", () => {
    const note = INVESTOR_TEMPLATES.find((x) => x.type === "connection_request")!;
    expect(note.message.length).toBeLessThanOrEqual(200);
    expect(note.message).not.toMatch(/https?:/);
  });
  it("carries the pitch deck link in the follow-up after connecting, in a natural place, and not in the connection note or the other messages", () => {
    const withLink = INVESTOR_TEMPLATES.filter((x) => x.message.includes("{{deck_link}}"));
    expect(withLink.map((x) => x.name)).toEqual(["Investor: first message after connecting"]);
    expect(withLink[0]!.type).toBe("follow_up");
    expect(withLink[0]!.message).toMatch(/pitch deck is here, on a private link made for you: \{\{deck_link\}\}\n\n/);
    expect(INVESTOR_TEMPLATES.find((x) => x.type === "connection_request")!.message).not.toMatch(/deck/i);
    // with no deck the editor warns, and with one the template is clean
    expect(checkTemplate({ message: withLink[0]!.message, type: "follow_up", hasDeck: true })).toEqual([]);
    expect(checkTemplate({ message: withLink[0]!.message, type: "follow_up", hasDeck: false }).map((c) => c.id)).toEqual(["deck-missing"]);
  });
  it("covers the channels a raise uses", () => {
    expect(new Set(INVESTOR_TEMPLATES.map((x) => x.type))).toEqual(new Set(["connection_request", "follow_up", "email", "meeting"]));
    expect(INVESTOR_TEMPLATES.find((x) => x.type === "email")?.subject).toBeTruthy();
  });
});

describe("copy rules", () => {
  const strings = [
    ...INVESTOR_TEMPLATES.flatMap((x) => [x.name, x.subject ?? "", x.message]),
    ...Object.values(TIER_LABEL), ...Object.values(PASS_REASON_LABEL), ...Object.values(TARGET_STAGE_LABEL), ...Object.values(STATUS_LABEL), ...Object.values(STATUS_HINT),
    ...Object.values(BUSINESS_MODEL_LABEL), ...ROUND_OPTIONS.map((r) => r.label), ...BOARD_COLUMNS.flatMap((c) => [c.label, c.hint]),
    ...checklist({ profile: null, business: null, pipeline: NONE }).flatMap((i) => [i.label, i.detail]),
  ];
  it("has no em or en dashes", () => { for (const s of strings) expect(s, s).not.toMatch(/[–—]/); });
  it("guesses no pronouns", () => { for (const s of strings) expect(s, s).not.toMatch(/\b(he|she|his|her|hers|him)\b/i); });
});

/* ---------- the raise workflow (step bar and cockpit) ---------- */

describe("raise workflow helpers", () => {
  const EMPTY = { total: 0, by_tier: [], by_fund_type: [], by_approach: [], by_pass_reason: [], by_stage: [] };
  it("NEXT_STAGE moves one stage on and stops at the term sheet and at passed", () => {
    expect(NEXT_STAGE).toEqual({ added: "contacted", contacted: "replied", replied: "intro_call", intro_call: "partner_meeting", partner_meeting: "term_sheet" });
    expect(NEXT_STAGE.term_sheet).toBeUndefined();
    expect(NEXT_STAGE.passed).toBeUndefined();
  });
  it("raiseSteps: three steps in order, done and one fact each; nothing done and no facts without a summary", () => {
    expect(raiseSteps(undefined).map((s) => [s.id, s.done, s.detail, s.to])).toEqual([["round", false, "", "/raise/profile"], ["matches", false, "", "/raise/matches"], ["pipeline", false, "", "/raise/pipeline"]]);
    expect(raiseSteps(mockSummary()).map((s) => [s.id, s.done, s.detail])).toEqual([["round", true, "Seed, $2M"], ["matches", true, "5 good fits"], ["pipeline", true, "5 investors"]]);
    const scoring = raiseSteps(mockSummary({ matches: { state: "scoring", counts: null, progress: { done: 1, total: 9 } }, cuts: EMPTY }));
    expect(scoring.map((s) => [s.done, s.detail])).toEqual([[true, "Seed, $2M"], [false, "Ranking investors"], [false, "No investors yet"]]);
    const one = raiseSteps(mockSummary({ matches: { state: "ready", counts: { strong: 1, good: 0, stretch: 4 }, progress: { done: 5, total: 5 } }, cuts: { ...EMPTY, total: 1, by_stage: [{ key: "added", label: "Added", total: 1 }] } }));
    expect(one.map((s) => s.detail)).toEqual(["Seed, $2M", "1 good fit", "1 investor"]);
  });
  it("roundShort is the round and the size, or null", () => {
    expect(roundShort({ ...mockSummary().profile.profile })).toBe("Seed, $2M");
    expect(roundShort(emptyProfileAnswer().profile)).toBeNull();
  });
  it("nextAction goes profile, deck, matches, more, reach, work, and every action is a page link (nothing is sent)", () => {
    const ids = [
      nextAction(mockSummary({ profile: emptyProfileAnswer(), deck: mockDeckAnswer(false), cuts: EMPTY })),
      nextAction(mockSummary({ deck: mockDeckAnswer(false), cuts: EMPTY })),
      nextAction(mockSummary({ cuts: EMPTY })),
      nextAction(mockSummary({ cuts: { ...EMPTY, total: 9, by_stage: [{ key: "added", label: "Added", total: 9 }] } })),
      nextAction(mockSummary({ cuts: { ...EMPTY, total: 10, by_stage: [{ key: "added", label: "Added", total: 10 }] } })),
      nextAction(mockSummary({ cuts: { ...EMPTY, total: 10, by_stage: [{ key: "added", label: "Added", total: 8 }, { key: "contacted", label: "Contacted", total: 2 }] } })),
    ];
    expect(ids.map((a) => a.id)).toEqual(["profile", "deck", "matches", "more", "reach", "work"]);
    expect(ids.map((a) => a.to)).toEqual(["/raise/profile", "/raise/profile#deck", "/raise/matches", "/raise/matches", "/raise/pipeline", "/raise/pipeline"]);
    expect(ids[2].detail).toBe("5 investors fit your round well. Add the ones you would be glad to talk to.");
    expect(ids[3].title).toBe("Add a few more investors");
    expect(ids[5].title).toBe("2 investors are waiting on a reply");
    for (const a of ids) for (const t of [a.title, a.detail, a.cta]) expect(t).not.toMatch(/[–—]/);
  });
  it("a warm intro asked counts as moving the pipeline on", () => {
    const warm = { ...EMPTY, total: 10, by_stage: [{ key: "added" as const, label: "Added", total: 10 }], by_approach: [{ key: "warm", label: "Warm", total: 1, contacted: 0, replied: 0, meeting: 0, term_sheet: 0, passed: 0 }] };
    expect(nextAction(mockSummary({ cuts: warm })).id).toBe("work");
  });
  it("funnelBars counts cumulatively from the tiers (a pass keeps what was reached) and gives the step rate", () => {
    const bars = funnelBars(mockCuts());
    expect(bars.map((b) => [b.key, b.count, b.step])).toEqual([["total", 5, null], ["contacted", 3, 60], ["replied", 2, 67], ["meeting", 1, 50], ["term_sheet", 0, 0]]);
    expect(funnelBars(EMPTY).every((b) => b.count === 0 && b.share === 0)).toBe(true);
  });
  it("deckViews adds the views of every link and keeps the latest open", () => {
    expect(deckViews(mockDeckAnswer().links)).toEqual({ views: 15, last: "2026-11-06T09:00:00.000Z", active: 2 });
    expect(deckViews([])).toEqual({ views: 0, last: null, active: 0 });
  });
  it("fitLine is the first reason, with the second when both fit on one line", () => {
    expect(fitLine(["", " ", "Invests at Seed."])).toEqual({ text: "Invests at Seed.", used: 1 });
    expect(fitLine(["Invests at Seed", "Writes $250k to $1M cheques."])).toEqual({ text: "Invests at Seed. Writes $250k to $1M cheques.", used: 2 });
    const long = "x".repeat(90);
    expect(fitLine([long, "Writes $250k to $1M cheques."])).toEqual({ text: long, used: 1 });
    expect(fitLine([])).toBeNull();
  });
  it("the checklist has a deck step only when the deck is known", () => {
    const base = { profile: null, business: null, pipeline: { total: 0, progressed: false } };
    expect(checklist(base).map((i) => i.id)).not.toContain("deck");
    expect(checklist({ ...base, deck: true }).find((i) => i.id === "deck")).toMatchObject({ done: true, to: "/raise/profile#deck" });
  });
  it("the server counts the same investor messages the web app adds (summary.service INVESTOR_TEMPLATE_NAMES)", () => {
    const src = readFileSync(resolve(__dirname, "../../../../appwrite-functions/api-server/src/services/funding-raise/summary.service.ts"), "utf8");
    const block = src.slice(src.indexOf("INVESTOR_TEMPLATE_NAMES = ["), src.indexOf("] as const"));
    const names = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(names).toEqual(INVESTOR_TEMPLATES.map((x) => x.name));
  });
});
