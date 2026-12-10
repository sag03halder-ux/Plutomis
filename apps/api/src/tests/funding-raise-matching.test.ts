/**
 * Raise v1 matching (pure): every signal on both sides, unknown data never lowers a score, tier edges, the hard stage filter,
 * an oracle written by hand from the plan's table over a small seeded set, the competitor warning, reasons text, cursor, flag, profile validation.
 */
import { describe, expect, it } from "vitest";
import {
    ALGO_VERSION, NAME_KEY_LENGTH, STRONG_MIN_SIGNALS, competitorHits, decodeKeyCursor, encodeKeyCursor, hostOf, nameKey, normCountry, normName, roundStageOf, scoreFund, sortKeyOf, sortMatches, tierOf, usd,
    type MatchFund, type MatchProfile, type PortfolioStats,
} from "../services/funding-raise/matching.js";
import { fundingSuiteEnabled } from "../services/funding-raise/flag.js";
import { missingInputs, profileBody, profileOfRow, profileReady } from "../services/funding-raise/profile.js";
import { computeCuts } from "../services/funding-raise/targets.service.js";
import { scoreMarker } from "../services/funding-raise/scores.service.js";

const NOW = new Date("2026-11-06T10:00:00Z"); // this year 2026
const P: MatchProfile = { round_stage: "seed", sectors: ["fintech", "ai"], target_usd: 2_000_000, min_cheque_usd: null, company_country: "India", operate_in: [], open_to: [] };
const F = (o: Partial<MatchFund> = {}): MatchFund => ({ stages: [], sectors: [], cheque_min_usd: null, cheque_max_usd: null, country: null, cold_outreach: null, contact_method: null, investing_status: null, verified: true, ...o });
const S = (o: Partial<PortfolioStats> = {}): PortfolioStats => ({ deals: 0, labelled: 0, bySector: {}, last_year: null, ...o });
const NO_DASH = (xs: string[]) => xs.forEach((x) => expect(x).not.toMatch(/[–—]/));

describe("each signal", () => {
    it("stage: listed is full, not listed is a miss, no stages or no round stage is unknown", () => {
        expect(scoreFund(P, F({ stages: ["seed", "series_a"] }), S(), [], NOW).breakdown.stage).toBe(25);
        const miss = scoreFund(P, F({ stages: ["series_b"] }), S(), [], NOW);
        expect(miss.breakdown.stage).toBe(0);
        expect(miss.stage_miss).toBe(true);
        expect(miss.tier).toBe("stretch");
        expect(miss.warnings.join(" ")).toContain("Does not list Seed (lists Series B)");
        const none = scoreFund(P, F(), S(), [], NOW);
        expect(none.breakdown.stage).toBeNull();
        expect(none.warnings).toContain("Has not stated stage.");
        expect(scoreFund({ ...P, round_stage: null }, F({ stages: ["series_b"] }), S(), [], NOW).breakdown.stage).toBeNull();
    });
    it("sector: actual share beats stated, 20 percent is full, stated overlap, generalist and no overlap", () => {
        const sec = (f: Partial<MatchFund>, s: Partial<PortfolioStats>) => scoreFund(P, F(f), S(s), [], NOW);
        expect(sec({ sectors: ["consumer"] }, { deals: 31, labelled: 31, bySector: { fintech: 9, consumer: 22 } }).breakdown.sector).toBe(25); // actual beats a stated mismatch
        expect(sec({ sectors: ["fintech"] }, { deals: 10, labelled: 10, bySector: { fintech: 1, ai: 0, consumer: 9 } }).breakdown.sector).toBe(12.5); // 10 percent of 20 percent
        const none = sec({ sectors: ["fintech"] }, { deals: 20, labelled: 20, bySector: { consumer: 20 } }); // states fintech, backs none
        expect(none.breakdown.sector).toBe(0);
        expect(none.warnings.join(" ")).toContain("States Fintech but none of 20 labelled deals is in your sectors");
        expect(sec({ sectors: ["fintech", "b2b_saas"] }, {}).breakdown.sector).toBe(25);
        expect(sec({ sectors: ["generalist"] }, { deals: 2, labelled: 2, bySector: { consumer: 2 } }).breakdown.sector).toBe(15); // under 3 labelled deals: stated rules
        expect(sec({ sectors: ["consumer"] }, {}).breakdown.sector).toBe(0);
        expect(sec({}, {}).breakdown.sector).toBeNull();
        expect(scoreFund({ ...P, sectors: [] }, F({ sectors: ["fintech"] }), S(), [], NOW).breakdown.sector).toBeNull();
    });
    it("cheque: min at or below the target and max at or above 10 percent of it; a missing side counts as met", () => {
        const c = (lo: number | null, hi: number | null, p: Partial<MatchProfile> = {}) => scoreFund({ ...P, ...p }, F({ cheque_min_usd: lo, cheque_max_usd: hi }), S(), [], NOW);
        expect(c(250_000, 1_000_000).breakdown.cheque).toBe(15);
        expect(c(2_000_000, 10_000_000).breakdown.cheque).toBe(15); // min exactly at the target
        expect(c(2_000_001, 10_000_000).breakdown.cheque).toBe(0);
        expect(c(null, 200_000).breakdown.cheque).toBe(15); // max exactly 10 percent
        expect(c(null, 199_999).breakdown.cheque).toBe(0);
        expect(c(500_000, null).breakdown.cheque).toBe(15);
        expect(c(null, 50_000, { target_usd: null, min_cheque_usd: 100_000 }).breakdown.cheque).toBe(0); // the founder's own minimum
        expect(c(null, null).breakdown.cheque).toBeNull();
        expect(c(100_000, 500_000, { target_usd: null, min_cheque_usd: null }).breakdown.cheque).toBeNull();
        expect(c(250_000, 1_000_000).reasons).toContain("Writes $250k to $1M cheques.");
        expect(c(5_000_000, 9_000_000).warnings.join(" ")).toContain("Smallest cheque ($5M) is above your target of $2M");
    });
    it("geography: country matches (aliases), global funds, open_to Global, else a warning, unknown with no data", () => {
        const g = (country: string | null, p: Partial<MatchProfile> = {}) => scoreFund({ ...P, ...p }, F({ country }), S(), [], NOW);
        expect(g("India").breakdown.geography).toBe(10);
        expect(g("india").breakdown.geography).toBe(10);
        expect(g("USA", { company_country: "United States" }).breakdown.geography).toBe(10);
        expect(g("UK", { company_country: "India", operate_in: ["United Kingdom"] }).breakdown.geography).toBe(10);
        expect(g("Global").breakdown.geography).toBe(10);
        expect(g("Singapore", { open_to: ["Global"] }).breakdown.geography).toBe(10);
        const miss = g("Singapore");
        expect(miss.breakdown.geography).toBe(0);
        expect(miss.warnings).toContain("Not investing in your region.");
        expect(g("India", { company_country: null }).breakdown.geography).toBeNull();
        expect(normCountry("U.S.A.")).toBe("united states");
    });
    it("recent activity: this or last year full, two or three years half, older small, none unknown", () => {
        const a = (last: number | null) => scoreFund(P, F(), S({ last_year: last, deals: last ? 1 : 0 }), [], NOW).breakdown.activity;
        expect([a(2026), a(2025), a(2024), a(2023), a(2022), a(null)]).toEqual([15, 15, 7.5, 7.5, 3, null]);
        expect(scoreFund(P, F({ investing_status: "paused" }), S(), [], NOW).warnings).toContain("Marked as paused by our curators.");
    });
    it("openness: cold outreach flag and contact method", () => {
        const o = (cold: string | null, method: string | null) => scoreFund(P, F({ cold_outreach: cold, contact_method: method }), S(), [], NOW).breakdown.openness;
        expect([o("always", null), o("sometimes", "email"), o("never", "intros"), o(null, "email"), o(null, "deck"), o(null, "intros"), o("always", "intros"), o(null, null)]).toEqual([10, 7, 2, 8, 8, 3, 4, null]);
    });
});

describe("missing data is never a miss, but thin data is capped", () => {
    const known = F({ stages: ["seed"], sectors: ["fintech"], cheque_min_usd: 100_000, cheque_max_usd: 1_000_000, country: "India" });
    it("the fit on the known signals is the same with or without the unknown ones; only the cap differs", () => {
        const full = scoreFund(P, { ...known, cold_outreach: "always" }, S({ last_year: 2026, deals: 1 }), [], NOW);
        const thin = scoreFund(P, known, S(), [], NOW);
        expect(full.score).toBe(100);
        expect(thin.score).toBe(87); // 100 * sqrt(75 / 100)
        expect(thin.signals_used).toBe("4 of 6");
        expect(full.signals_used).toBe("6 of 6");
    });
    it("the most a record can reach by what is known: 50, 71, 81, 87, 95, 100", () => {
        const steps: Array<[Partial<MatchFund>, Partial<PortfolioStats>]> = [
            [{ stages: ["seed"] }, {}],
            [{ sectors: ["fintech"] }, {}],
            [{ cheque_min_usd: 100_000, cheque_max_usd: 1_000_000 }, {}],
            [{ country: "India" }, {}],
            [{}, { last_year: 2026, deals: 1 }],
            [{ cold_outreach: "always" }, {}],
        ];
        let f = F(); let st = S();
        const out: Array<[number, number, string]> = [];
        for (const [fo, so] of steps) { f = { ...f, ...fo }; st = { ...st, ...so }; const r = scoreFund(P, f, st, [], NOW); out.push([r.score, r.known, r.tier]); }
        expect(out).toEqual([[50, 1, "stretch"], [71, 2, "good"], [81, 3, "good"], [87, 4, "strong"], [95, 5, "strong"], [100, 6, "strong"]]);
    });
    it("100 is not reachable on thin data, whatever the values", () => {
        for (const extra of [{}, { cold_outreach: "always" }, { sectors: ["fintech", "ai"] }]) {
            expect(scoreFund(P, F({ stages: ["seed"], country: "India", ...extra }), S(), [], NOW).score).toBeLessThan(100);
        }
    });
    it("adding a bad known signal lowers it, an unknown one does not, a good known one raises the cap", () => {
        const base = F({ stages: ["seed"], country: "India" });
        const s0 = scoreFund(P, base, S(), [], NOW).score;
        expect(s0).toBe(59);
        expect(scoreFund(P, { ...base, cheque_min_usd: 9_000_000 }, S(), [], NOW).score).toBeLessThan(s0);
        expect(scoreFund(P, { ...base, sectors: [] }, S(), [], NOW).score).toBe(s0);
        expect(scoreFund(P, { ...base, cheque_max_usd: 1_000_000 }, S(), [], NOW).score).toBe(71);
    });
});

describe("tiers", () => {
    it("edges: 54 stretch, 55 good, 74 good, 75 strong", () => {
        expect([tierOf(54, 6), tierOf(55, 6), tierOf(74, 6), tierOf(75, 6)]).toEqual(["stretch", "good", "good", "strong"]);
    });
    it("strong needs 4 known signals (75 or more on fewer is good); a stage miss is always stretch", () => {
        expect(STRONG_MIN_SIGNALS).toBe(4);
        expect([tierOf(100, 2), tierOf(100, 3), tierOf(100, 4), tierOf(75, 4), tierOf(74, 6), tierOf(100, 6, true), tierOf(60, 2)]).toEqual(["good", "good", "strong", "strong", "good", "stretch", "good"]);
    });
});

describe("oracle over a small seeded set (hand computed from the plan table)", () => {
    // profile P: seed, fintech + ai, target $2M, India. now 2026.
    const A = scoreFund(P, F({ stages: ["seed", "series_a"], sectors: ["fintech"], cheque_min_usd: 250_000, cheque_max_usd: 1_000_000, country: "India", cold_outreach: "sometimes", contact_method: "email" }), S({ deals: 31, labelled: 31, bySector: { fintech: 9 }, last_year: 2025 }), [], NOW);
    const B = scoreFund(P, F({ stages: ["seed"], country: "India" }), S(), [], NOW);
    const C = scoreFund(P, F({ stages: ["series_b"], country: "Singapore" }), S(), [], NOW);
    const D = scoreFund(P, F({ stages: ["seed"], sectors: ["consumer"], cheque_min_usd: 5_000_000, cheque_max_usd: 10_000_000, country: "USA", cold_outreach: "never", contact_method: "intros" }), S({ deals: 10, labelled: 10, bySector: { fintech: 1, consumer: 9 }, last_year: 2022 }), [], NOW);
    const E = scoreFund(P, F({ stages: ["seed"], sectors: ["generalist"], country: "Global" }), S({ deals: 2, labelled: 2, bySector: { consumer: 2 }, last_year: 2024 }), [], NOW);
    it("A: 25+25+15+10+15+7 of 100", () => expect([A.score, A.tier, A.signals_used]).toEqual([97, "strong", "6 of 6"]));
    it("B: stage and country only is a perfect fit on 35 of 100 weight: 100 * sqrt(.35) is 59, good", () => expect([B.score, B.tier, B.signals_used]).toEqual([59, "good", "2 of 6"]));
    it("C: stage miss is stretch with score 0", () => expect([C.score, C.tier, C.stage_miss]).toEqual([0, "stretch", true]));
    it("D: (25+12.5+0+0+3+2) of 100 is 43, stretch", () => expect([D.score, D.tier]).toEqual([43, "stretch"]));
    it("E: (25+15+10+7.5) of 75 is 76.7, times sqrt(.75) is 66, good with 4 signals", () => expect([E.score, E.tier, E.signals_used]).toEqual([66, "good", "4 of 6"]));
    it("sorts by score", () => {
        const rows = [A, B, C, D, E].map((r, i) => ({ ...r, name: "ABCDE"[i] }));
        expect(sortMatches(rows).map((r) => r.name).join("")).toBe("AEBDC");
    });
    it("ties: more known signals first, then more actual-portfolio evidence, then name, then id", () => {
        const row = (name: string, score: number, known: number, evidence: number, id: string) => ({ name, score, known, evidence, id });
        const rows = [row("zeta", 80, 4, 0, "1"), row("alpha", 80, 4, 0, "2"), row("beta", 80, 5, 0, "3"), row("gamma", 80, 4, 7, "4"), row("delta", 81, 4, 0, "5"), row("Alpha", 80, 4, 0, "0")];
        expect(sortMatches(rows).map((r) => r.id).join("")).toBe("534021"); // 81; known 5; evidence 7; "alpha" id 0, "Alpha" ... names compare without case, then id
    });
    it("the evidence of a record is the labelled deals in the founder's sectors, only when the portfolio is trusted", () => {
        expect(scoreFund(P, F({ stages: ["seed"] }), S({ deals: 31, labelled: 31, bySector: { fintech: 9, ai: 2 } }), [], NOW).evidence).toBe(11);
        expect(scoreFund(P, F({ stages: ["seed"], sectors: ["fintech"] }), S({ deals: 2, labelled: 2, bySector: { fintech: 2 } }), [], NOW).evidence).toBe(0);
        expect(scoreFund(P, F({ stages: ["seed"] }), S({ deals: 10, labelled: 10, bySector: { consumer: 10 } }), [], NOW).evidence).toBe(0);
    });
    it("reasons are sentences in signal order, an unverified record says so, and there is no em dash", () => {
        expect(A.reasons).toEqual([
            "Invests at Seed.", "Backed 9 of 31 labelled deals in your sectors (Fintech and AI).", "Writes $250k to $1M cheques.", "Invests in India.", "Latest deal on file: 2025.", "Sometimes takes cold outreach.",
        ]);
        const u = scoreFund(P, F({ stages: ["seed"], verified: false }), S(), [], NOW);
        expect(u.reasons[u.reasons.length - 1]).toBe("This record has not been checked by a person yet.");
        for (const r of [A, B, C, D, E, u]) { NO_DASH(r.reasons); NO_DASH(r.warnings); }
    });
});

describe("competitor warning", () => {
    const portfolio = [
        { company: "Acme, Inc.", company_url: "https://www.acme.io/", year: 2025 },
        { company: "Stripes", company_url: null, year: 2024 },
        { company: "Other Co", company_url: "https://rival.example/home", year: 0 },
        { company: "Globex", company_url: null, year: 2023 },
    ];
    it("matches exact normalised names, legal suffixes and web addresses, never a near name", () => {
        expect(competitorHits(["ACME", "Stripe"], portfolio)).toEqual([{ company: "Acme, Inc.", year: 2025 }]);
        expect(competitorHits(["acme ltd"], portfolio).length).toBe(1);
        expect(competitorHits(["rival.example"], portfolio)).toEqual([{ company: "Other Co", year: null }]);
        expect(competitorHits(["https://www.rival.example/"], portfolio).length).toBe(1);
        expect(competitorHits(["Stripe", "Glob"], portfolio)).toEqual([]);
        expect(competitorHits([], portfolio)).toEqual([]);
        expect(normName("Acme & Sons Pvt. Ltd.")).toBe("acmeandsons");
        expect(hostOf("Acme Inc")).toBeNull();
    });
    it("is a warning, never a penalty", () => {
        const plain = scoreFund(P, F({ stages: ["seed"] }), S(), [], NOW);
        const hit = scoreFund(P, F({ stages: ["seed"] }), S(), [{ company: "Acme", year: 2025 }, { company: "Nameless", year: null }], NOW);
        expect(hit.score).toBe(plain.score);
        expect(hit.warnings).toEqual(expect.arrayContaining(["Backed a competitor you listed (Acme, 2025).", "Backed a competitor you listed (Nameless)."]));
    });
});

describe("helpers", () => {
    it("formats money", () => expect([usd(250_000), usd(1_000_000), usd(1_500_000), usd(900), usd(2_000_000_000), usd(10_000_000)]).toEqual(["$250k", "$1M", "$1.5M", "$900", "$2B", "$10M"]));
    it("reads the round stage from free text", () => expect(["Seed", "pre-seed", "Series A", "series_b", "Bridge"].map(roundStageOf)).toEqual(["seed", "pre_seed", "series_a", "series_b", null]));
    it("keyset cursor round trip and garbage (an old offset cursor is not a key)", () => {
        const key = sortKeyOf(80, 4, 3, "Acme Capital", "00000000-0000-4000-8000-000000000001");
        expect(decodeKeyCursor(encodeKeyCursor(key))).toBe(key);
        for (const bad of ["", "x", "eyJvIjo3NX0", undefined, 5, Buffer.from(JSON.stringify({ k: "short" })).toString("base64url"), Buffer.from(JSON.stringify({ k: 5 })).toString("base64url")]) expect(decodeKeyCursor(bad as any)).toBeNull();
    });
});

describe("flag", () => {
    it("off by default; on for all, or for listed workspaces only", () => {
        expect(fundingSuiteEnabled("w1", {})).toBe(false);
        for (const v of ["on", "1", "TRUE", "yes"]) expect(fundingSuiteEnabled("w1", { FUNDING_SUITE: v })).toBe(true);
        expect(fundingSuiteEnabled("w1", { FUNDING_SUITE: "off" })).toBe(false);
        expect(fundingSuiteEnabled("w1", { FUNDING_SUITE_WORKSPACES: "w0, w1" })).toBe(true);
        expect(fundingSuiteEnabled("w2", { FUNDING_SUITE_WORKSPACES: "w0, w1" })).toBe(false);
        expect(fundingSuiteEnabled(undefined, { FUNDING_SUITE_WORKSPACES: "w0" })).toBe(false);
    });
});

describe("profile", () => {
    it("an empty row is the default profile and needs every input", () => {
        const p = profileOfRow(null);
        expect(p).toMatchObject({ saved: false, status: "planning", revision: 0, sectors: [], round_stage: null });
        expect(missingInputs(p)).toEqual(["round_name", "sectors", "target_usd", "geography"]);
        expect(profileReady(p)).toBe(false);
    });
    it("reads a stored row", () => {
        const p = profileOfRow({ round_name: "Seed", target_usd: "2000000", needs_lead: 1, sectors: "fintech,ai", geography_json: '{"company_country":"India","operate_in":["India"],"open_to":[]}', traction_json: '{"revenue":1000,"summary":"hi"}', status: "live", revision: 3 });
        expect(p).toMatchObject({ saved: true, round_stage: "seed", target_usd: 2_000_000, needs_lead: true, sectors: ["fintech", "ai"], status: "live", revision: 3 });
        expect(p.geography.company_country).toBe("India");
        expect(p.traction).toEqual({ revenue: 1000, users: null, growth: null, summary: "hi" });
        expect(missingInputs(p)).toEqual([]);
    });
    it("validates the body: strict keys, vocabularies, https links, ranges", () => {
        const ok = profileBody.safeParse({ round_name: "Seed", target_usd: 1_000_000, sectors: ["fintech"], deck_url: "https://x.example/deck", status: "live", geography: { company_country: "India" }, traction: { revenue: 5 } });
        expect(ok.success).toBe(true);
        for (const bad of [{ bogus: 1 }, { sectors: ["generalist"] }, { sectors: ["x"] }, { status: "open" }, { deck_url: "http://x.example" }, { target_usd: -1 }, { runway_months: 500 }, { business_model: "x" }, { geography: { x: 1 } }, { round_name: "x".repeat(81) }]) {
            expect(profileBody.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
        }
        expect(profileBody.parse({ deck_url: "", round_name: "  " })).toMatchObject({ deck_url: null, round_name: null });
    });
});

describe("funnel cuts (pure)", () => {
    it("counts reached stages per group, and a pass keeps what was reached", () => {
        const cuts = computeCuts([
            { tier: "strong", fund_type: "vc", warm: false, pass_reason: null, reached: 2, passed: false },
            { tier: "strong", fund_type: "vc", warm: true, pass_reason: "no_lead", reached: 3, passed: true },
            { tier: null, fund_type: "angel_investor", warm: false, pass_reason: null, reached: 0, passed: false },
        ]);
        expect(cuts.total).toBe(3);
        expect(cuts.by_tier.map((c) => [c.key, c.total, c.contacted, c.replied, c.meeting, c.passed])).toEqual([["strong", 2, 2, 2, 1, 1], ["none", 1, 0, 0, 0, 0]]);
        expect(cuts.by_fund_type.map((c) => c.key)).toEqual(["vc", "angel_investor"]);
        expect(cuts.by_approach.map((c) => [c.key, c.total])).toEqual([["warm", 1], ["cold", 2]]);
        expect(cuts.by_pass_reason).toEqual([{ key: "no_lead", label: "No lead", total: 1 }]);
        expect(cuts.by_stage.find((s) => s.key === "passed")?.total).toBe(1);
        expect(cuts.by_stage.find((s) => s.key === "replied")?.total).toBe(1);
        expect(cuts.by_stage).toHaveLength(7);
    });
});

describe("sort key: the database order is the final order", () => {
    const names = ["Alpha", "alpha", "Alpha Capital", "Álpha", "Beta", "B", "", "Zeta Ventures", "100 Founders", "Ünïcode Fund", "Fund 007", "Fund 008", "x".repeat(80)];
    it("name keys are lower case, accent free, fixed width, and a prefix sorts before its extension", () => {
        expect(nameKey("Álpha  Capital!")).toBe("alpha capital".padEnd(NAME_KEY_LENGTH, " "));
        expect(nameKey("x".repeat(80))).toHaveLength(NAME_KEY_LENGTH);
        expect(nameKey("Alpha") < nameKey("Alpha Capital")).toBe(true);
        expect(nameKey("Alpha")).toBe(nameKey("alpha"));
    });
    it("plain string order of the keys equals sortMatches on random rows", () => {
        let seed = 7;
        const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
        const rows = Array.from({ length: 400 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, name: names[Math.floor(rnd() * names.length)], score: Math.floor(rnd() * 101), known: Math.floor(rnd() * 7), evidence: Math.floor(rnd() * 4) * 3 }));
        const byKey = [...rows].sort((a, b) => { const x = sortKeyOf(a.score, a.known, a.evidence, a.name, a.id), y = sortKeyOf(b.score, b.known, b.evidence, b.name, b.id); return x < y ? -1 : x > y ? 1 : 0; });
        expect(byKey.map((r) => r.id)).toEqual(sortMatches(rows).map((r) => r.id));
    });
    it("every row has a distinct key, even with the same name and numbers", () => {
        const a = sortKeyOf(80, 4, 0, "Same", "id-1"), b = sortKeyOf(80, 4, 0, "Same", "id-2");
        expect(a).not.toBe(b);
        expect(a < b).toBe(true);
    });
    it("score 100 and 0, known 0 and 6, evidence over 999 stay inside their digits", () => {
        expect(sortKeyOf(100, 6, 5000, "n", "i")).toMatch(/^0000000n /);
        expect(sortKeyOf(0, 0, 0, "n", "i")).toMatch(/^1006999/);
    });
});

describe("the marker the saved scores are made for", () => {
    const base = profileOfRow({ round_name: "Seed", target_usd: "2000000", sectors: "fintech,ai", geography_json: '{"company_country":"India"}', revision: 1 });
    const m = (p = base, comp: string[] = ["Rival"], now = NOW, dir = "d1") => scoreMarker(p, comp, now, dir).id;
    it("is the same for the same inputs and changes with each input the scorer reads", () => {
        expect(m()).toBe(m());
        expect(m(profileOfRow({ round_name: "Series A", target_usd: "2000000", sectors: "fintech,ai", geography_json: '{"company_country":"India"}' }))).not.toBe(m());
        expect(m(profileOfRow({ round_name: "Seed", target_usd: "3000000", sectors: "fintech,ai", geography_json: '{"company_country":"India"}' }))).not.toBe(m());
        expect(m(profileOfRow({ round_name: "Seed", target_usd: "2000000", sectors: "fintech", geography_json: '{"company_country":"India"}' }))).not.toBe(m());
        expect(m(profileOfRow({ round_name: "Seed", target_usd: "2000000", sectors: "fintech,ai", geography_json: '{"company_country":"UK"}' }))).not.toBe(m());
        expect(m(base, ["Other"])).not.toBe(m());
        expect(m(base, ["Rival"], new Date("2027-01-02T00:00:00Z"))).not.toBe(m());
        expect(m(base, ["Rival"], NOW, "d2")).not.toBe(m());
        expect(scoreMarker(base, ["Rival"], NOW, "d1").parts).toContain(`a${ALGO_VERSION}`);
    });
    it("does not change with what the scorer does not read (a deck link, a note, the revision) or with the day inside a year", () => {
        expect(m(profileOfRow({ round_name: "Seed", target_usd: "2000000", sectors: "fintech,ai", geography_json: '{"company_country":"India"}', deck_url: "https://x.example", use_of_funds: "hire", revision: 9 }))).toBe(m());
        expect(m(base, ["Rival"], new Date("2026-03-01T00:00:00Z"))).toBe(m());
    });
});
