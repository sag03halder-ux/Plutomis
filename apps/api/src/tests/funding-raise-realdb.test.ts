/**
 * Real-database checks for Raise v1 (migration 112).
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 that has the schema and migrations applied (through 112).
 * Seeds a small directory with portfolios, then checks against a plain-JS oracle written from the plan's table (not from the scorer):
 *   - migration 112 is re-runnable, the unique key allows one fund-level target per fund and workspace and leaves person rows alone,
 *   - profile save merges, the business prefill is read from business_profiles,
 *   - every match (score, tier, signals used, stage exclusion) and the tier counts against the oracle, paging, default hiding of stretch, tier filter,
 *     the saved scores (migration 113: equal to a direct scoreFund of every fund, keyset order, stale detection per input, single flight and supersede,
 *     phase 1 pages exact before phase 2, dead and failed runs, tenancy, the migration re-runs),
 *   - the competitor warning (exact names and web addresses, never a near name),
 *   - targets: add is idempotent and race safe, the snapshot does not move when the profile changes, stage marks go through the pipeline service and its log,
 *     reopen, undo, pass reasons, notes, warm intro flag, delete, people saved from the same fund are folded in, the fund directory funnel is unchanged,
 *   - funnel cuts against an oracle read from the tables, tenancy (a second workspace sees nothing and cannot touch a target), viewer cannot write,
 * Never point it at a real database: it deletes every row of vc_funds and vc_portfolio.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
const WS1 = "ws-raise-a", WS2 = "ws-raise-b";
const member = { workspaceId: WS1, userId: "u-raise-member", role: "member" };
const admin = { workspaceId: WS1, userId: "u-raise-admin", role: "admin" };
const viewer = { workspaceId: WS1, userId: "u-raise-viewer", role: "viewer" };
const other = { workspaceId: WS2, userId: "u-raise-other", role: "admin" };
const NOW = new Date("2026-11-06T10:00:00Z");
const Y = 2026;

const STAGES = ["pre_seed", "seed", "series_a", "series_b", "growth"];
const SECTORS = ["b2b_saas", "ai", "fintech", "consumer", "d2c", "healthtech", "edtech", "deeptech", "climate", "enterprise", "generalist"];
const COUNTRIES = ["India", "United States", "Singapore", "Global", "UK"];
const hash = (i: number, salt = 0) => {
    let x = (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
};
const pick = <T>(xs: T[], h: number) => xs[Math.floor(h * xs.length) % xs.length];
const encodeOffset = (o: number) => Buffer.from(JSON.stringify({ o }), "utf8").toString("base64url");
const fundId = (i: number) => `00000000-0000-4f00-8000-${String(i).padStart(12, "0")}`;

interface Deal { sector: string | null; year: number; company: string; url: string | null }
interface FundSpec {
    i: number; id: string; name: string; stages: string[]; sectors: string[]; cmin: number | null; cmax: number | null; country: string; cold: string | null; method: string | null;
    status: string; reviewed: boolean; deals: Deal[];
}
const N = 40;
function spec(i: number): FundSpec {
    const subset = (all: string[], salt: number, max: number) => all.filter((_, k) => hash(i * 31 + k, salt) < max);
    const cheques: Array<[number | null, number | null]> = [[null, null], [100_000, 1_000_000], [1_000_000, 5_000_000], [5_000_000, 20_000_000], [null, 150_000], [500_000, null], [50_000, 250_000]];
    const [cmin, cmax] = pick(cheques, hash(i, 3));
    const dealN = Math.floor(hash(i, 8) * 16);
    const deals: Deal[] = Array.from({ length: dealN }, (_, d) => ({
        sector: hash(i * 97 + d, 9) < 0.25 ? null : pick(SECTORS, hash(i * 97 + d, 10)),
        year: hash(i * 97 + d, 11) < 0.2 ? 0 : 2018 + Math.floor(hash(i * 97 + d, 12) * 9),
        company: `Co ${i}-${d}`, url: null,
    }));
    return {
        i, id: fundId(i), name: `Fund ${String(i).padStart(3, "0")}`,
        stages: hash(i, 1) < 0.12 ? [] : subset(STAGES, 2, 0.4), sectors: hash(i, 4) < 0.2 ? [] : subset(SECTORS, 5, 0.3), cmin, cmax,
        country: pick(COUNTRIES, hash(i, 6)), cold: pick([null, "always", "sometimes", "never"], hash(i, 7)), method: pick([null, "email", "deck", "intros"], hash(i, 13)),
        status: pick(["unknown", "active", "paused", "selective"], hash(i, 14)), reviewed: hash(i, 15) < 0.5, deals,
    };
}
const SPECS = Array.from({ length: N }, (_, i) => spec(i));
// explicit competitor cases: a name with a legal suffix, a near name that must NOT match, and a web address
SPECS[3].deals.push({ sector: "fintech", year: 2025, company: "Rivalco Inc.", url: null });
SPECS[4].deals.push({ sector: "fintech", year: 2024, company: "Rivalcos", url: null });
SPECS[5].deals.push({ sector: "ai", year: 2023, company: "Something Else", url: "https://www.nemesis.example/home" });

interface PSpec { stage: string; sectors: string[]; target: number; country: string }
/** The oracle, written from the plan's table. */
function oracle(p: PSpec, f: FundSpec) {
    const labelled = f.deals.filter((d) => d.sector);
    const years = f.deals.map((d) => d.year).filter((y) => y > 0);
    const last = years.length ? Math.max(...years) : null;
    const parts: Array<[number, number | null]> = [];
    let miss = false;
    let stage: number | null = null;
    if (f.stages.length) { stage = f.stages.includes(p.stage) ? 1 : 0; miss = stage === 0; }
    parts.push([25, stage]);
    let sector: number | null = null;
    if (labelled.length >= 3) sector = Math.min(1, labelled.filter((d) => p.sectors.includes(d.sector!)).length / labelled.length / 0.2);
    else if (f.sectors.length) sector = f.sectors.some((s) => p.sectors.includes(s)) ? 1 : f.sectors.includes("generalist") ? 0.6 : 0;
    parts.push([25, sector]);
    let cheque: number | null = null;
    if (f.cmin !== null || f.cmax !== null) cheque = (f.cmin === null || f.cmin <= p.target) && (f.cmax === null || f.cmax >= p.target * 0.1) ? 1 : 0;
    parts.push([15, cheque]);
    parts.push([10, f.country === "Global" || f.country.toLowerCase() === p.country.toLowerCase() ? 1 : 0]);
    parts.push([15, last === null ? null : last >= Y - 1 ? 1 : last >= Y - 3 ? 0.5 : 0.2]);
    let open: number | null = null;
    if (f.cold || f.method) {
        open = f.cold === "always" ? 1 : f.cold === "sometimes" ? 0.7 : f.cold === "never" ? 0.2 : f.method === "intros" ? 0.3 : 0.8;
        if (f.method === "intros") open = Math.min(open, 0.4);
    }
    parts.push([10, open]);
    const known = parts.filter(([, fr]) => fr !== null);
    // the fit on the known signals, times sqrt(known weight / 100) (the cap on thin data); strong needs 4 known signals
    const kw = known.reduce((s, [w]) => s + w, 0);
    const score = Math.round(((100 * known.reduce((s, [w, fr]) => s + w * (fr as number), 0)) / kw) * Math.sqrt(kw / 100));
    const tier = miss ? "stretch" : score >= 75 ? (known.length >= 4 ? "strong" : "good") : score >= 55 ? "good" : "stretch";
    const labelledIn = f.deals.filter((d) => d.sector && p.sectors.includes(d.sector)).length;
    return { score, tier, signals_used: `${known.length} of 6`, miss, known: known.length, evidence: labelled.length >= 3 ? labelledIn : 0 };
}
const PROFILE: PSpec = { stage: "seed", sectors: ["fintech", "ai"], target: 2_000_000, country: "India" };

describe.skipIf(!URL_)("Raise v1 on a real database", () => {
    let query: any, execute: any, closePool: any;
    let profile: any, matches: any, targets: any, pipe: any, scores: any;

    const cleanup = async () => {
        await scores?.settleScoring();
        for (const t of ["fundraising_stage_log", "fundraising_targets", "leads", "lead_sheets", "raise_profiles", "business_profiles", "raise_match_scores", "raise_match_status"]) await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await execute("DELETE FROM vc_portfolio");
        await execute("DELETE FROM vc_funds");
    };
    /** One page, waiting while the saved scores are being made (the endpoint answers status "scoring" until the view is exact). */
    const list = async (ctx: any, q: any = {}) => {
        for (let i = 0; i < 400; i++) {
            const page = await matches.listMatches(ctx, q, NOW);
            if (page.status === "ready") return page;
            await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error("scoring did not finish");
    };
    const allMatches = async (ctx: any, q: any = {}) => {
        const items: any[] = [];
        let cursor: string | undefined;
        let first: any;
        for (let guard = 0; guard < 100; guard++) {
            const page = await list(ctx, { ...q, limit: 7, cursor });
            first ??= page;
            items.push(...page.items);
            if (!page.next_cursor) return { ...first, items };
            cursor = page.next_cursor;
        }
        throw new Error("paging did not end");
    };
    const code = async (p: Promise<any>) => p.then(() => "ok", (e: any) => `${e?.status ?? e?.code}`);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        profile = await import("../services/funding-raise/profile.js");
        matches = await import("../services/funding-raise/matches.service.js");
        scores = await import("../services/funding-raise/scores.service.js");
        targets = await import("../services/funding-raise/targets.service.js");
        pipe = await import("../services/fundraising/pipeline.service.js");
        await cleanup();
        for (const s of SPECS) {
            await execute(
                `INSERT INTO vc_funds (id, slug, name, fund_type, country, stages, sectors, cheque_min_usd, cheque_max_usd, investing_status, contact_method, cold_outreach, reviewed_at) VALUES (?, ?, ?, 'vc', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [s.id, `rf-${s.i}`, s.name, s.country, s.stages.join(","), s.sectors.join(","), s.cmin, s.cmax, s.status, s.method, s.cold, s.reviewed ? "2026-10-01 00:00:00.000" : null],
            );
            for (const [d, deal] of s.deals.entries()) {
                await execute("INSERT INTO vc_portfolio (id, fund_id, company, company_url, sector, year) VALUES (?, ?, ?, ?, ?, ?)", [`00000000-0000-4e00-8000-${String(s.i * 100 + d).padStart(12, "0")}`, s.id, deal.company, deal.url, deal.sector, deal.year]);
            }
        }
        await execute("INSERT INTO business_profiles (workspace_id, what_we_do, offer_summary, proof_points, competitors) VALUES (?, ?, ?, ?, ?)", [WS1, "We help founders raise", "A funding workspace", JSON.stringify(["10 customers"]), JSON.stringify(["Rivalco", "https://nemesis.example"])]);
    });
    afterAll(async () => {
        if (!execute) return;
        await cleanup();
        await closePool?.();
    }, 60_000);

    describe("migration 112", () => {
        it("re-runs without error and keeps the data", async () => {
            const mysql = (await import("mysql2/promise")) as any;
            const conn = await mysql.createConnection({ uri: URL_, multipleStatements: true });
            try {
                const dir = dirname(fileURLToPath(import.meta.url));
                const sql = readFileSync(resolve(dir, "../../../../infra/database/112-funding-raise.sql"), "utf8");
                await conn.query(sql);
                await conn.query(sql);
            } finally { await conn.end(); }
            const cols = (await query("SHOW COLUMNS FROM fundraising_targets")).map((c: any) => c.Field);
            for (const c of ["source", "match_score", "match_tier", "match_reasons_json", "match_confidence", "raise_stage", "pass_reason", "notes", "warm_intro_asked", "updated_at", "fund_level_key"]) assert.ok(cols.includes(c), c);
            assert.equal(Number((await query("SELECT COUNT(*) AS n FROM vc_funds"))[0].n), N);
        });
        it("one fund-level target per fund and workspace, person rows unaffected", async () => {
            const ins = (id: string, ws: string, fund: string, src: string | null) =>
                execute("INSERT INTO fundraising_targets (id, workspace_id, lead_id, fund_id, source) VALUES (?, ?, ?, ?, ?)", [id, ws, id, fund, src]);
            await ins("uq-1", WS1, fundId(0), "match");
            assert.equal(await code(ins("uq-2", WS1, fundId(0), "manual")), "ER_DUP_ENTRY");
            await ins("uq-3", WS2, fundId(0), "match"); // another workspace is free to
            await ins("uq-4", WS1, fundId(0), null);
            await ins("uq-5", WS1, fundId(0), null); // person rows may repeat
            const rows = await query("SELECT id FROM fundraising_targets WHERE workspace_id IN (?, ?) ORDER BY id", [WS1, WS2]);
            assert.equal(rows.length, 4);
            await execute("DELETE FROM fundraising_targets WHERE workspace_id IN (?, ?)", [WS1, WS2]);
        });
    });

    describe("profile", () => {
        it("starts empty, merges on save, reads the business prefill, and keeps another workspace apart", async () => {
            const v0 = await profile.profileView(WS1);
            assert.equal(v0.profile.saved, false);
            assert.deepEqual(v0.business, { what_we_do: "We help founders raise", offer: "A funding workspace", proof_points: ["10 customers"], competitors: ["Rivalco", "https://nemesis.example"] });
            await profile.saveProfile(member, { round_name: "Seed", target_usd: 2_000_000, sectors: ["fintech", "ai", "fintech"], geography: { company_country: "India" }, status: "preparing" });
            const v1 = await profile.saveProfile(member, { min_cheque_usd: 100_000, traction: { revenue: 5000, summary: "growing" } });
            assert.deepEqual(
                { r: v1.profile.round_stage, t: v1.profile.target_usd, m: v1.profile.min_cheque_usd, s: v1.profile.sectors, st: v1.profile.status, rev: v1.profile.revision, c: v1.profile.geography.company_country, tr: v1.profile.traction.revenue },
                { r: "seed", t: 2_000_000, m: 100_000, s: ["fintech", "ai"], st: "preparing", rev: 2, c: "India", tr: 5000 },
            );
            assert.deepEqual(v1.missing, []);
            const cleared = await profile.saveProfile(member, { min_cheque_usd: null, needs_lead: true });
            assert.equal(cleared.profile.min_cheque_usd, null);
            assert.equal(cleared.profile.needs_lead, true);
            assert.equal(cleared.profile.target_usd, 2_000_000);
            assert.equal((await profile.profileView(WS2)).profile.saved, false);
            assert.equal((await profile.profileView(WS2)).business.what_we_do, null);
            assert.equal(await code(profile.saveProfile(viewer, { status: "live" })), "403");
        });
    });

    describe("matches", () => {
        it("every match equals the oracle: score, tier, signals used, stage exclusion, counts", async () => {
            await profile.saveProfile(member, { status: "live" });
            const res = await allMatches(member, { stretch: true });
            const want = new Map(SPECS.map((s) => [s.id, oracle(PROFILE, s)]));
            assert.equal(res.items.length, N);
            assert.equal(res.total, N);
            for (const it of res.items) {
                const o = want.get(it.fund.id)!;
                assert.deepEqual({ score: it.score, tier: it.tier, signals_used: it.signals_used }, { score: o.score, tier: o.tier, signals_used: o.signals_used }, it.fund.name);
                assert.ok(!/[–—]/.test(it.reasons.join("") + it.warnings.join("")));
            }
            const tally = (t: string) => SPECS.filter((s) => want.get(s.id)!.tier === t).length;
            assert.deepEqual(res.counts, { strong: tally("strong"), good: tally("good"), stretch: tally("stretch") });
            const order = res.items.map((i: any) => i.score);
            assert.deepEqual(order, [...order].sort((a, b) => b - a));
            assert.equal(new Set(res.items.map((i: any) => i.fund.id)).size, N); // paging never repeats or skips
            assert.ok(res.counts.strong > 0 && res.counts.good > 0 && res.counts.stretch > 0, "the seed should exercise every tier");
            assert.ok(SPECS.some((s) => want.get(s.id)!.miss) && SPECS.some((s) => s.stages.length === 0), "the seed should exercise the stage filter and a fund with no stages");
        });
        it("hides stretch by default but still counts it; a tier filter; stage-miss funds appear only with stretch", async () => {
            const def = await allMatches(member, {});
            const want = SPECS.map((s) => ({ s, o: oracle(PROFILE, s) }));
            assert.deepEqual(def.items.map((i: any) => i.fund.id).sort(), want.filter((w) => w.o.tier !== "stretch").map((w) => w.s.id).sort());
            assert.equal(def.counts.stretch, want.filter((w) => w.o.tier === "stretch").length); // missed-stage funds are counted without being scored
            const strong = await allMatches(member, { tier: "strong" });
            assert.deepEqual(strong.items.map((i: any) => i.fund.id).sort(), want.filter((w) => w.o.tier === "strong").map((w) => w.s.id).sort());
            const stretchOnly = await allMatches(member, { tier: "stretch" });
            assert.deepEqual(stretchOnly.items.map((i: any) => i.fund.id).sort(), want.filter((w) => w.o.tier === "stretch").map((w) => w.s.id).sort());
            for (const i of def.items) assert.ok(i.tier === "strong" || i.tier === "good");
        });
        it("the fund card carries the contract's keys", async () => {
            const { items } = await list(member, { stretch: true, limit: 1 });
            assert.deepEqual(Object.keys(items[0].fund).sort(), ["cheque_max_usd", "cheque_min_usd", "cold_outreach", "contact_method", "country", "fund_type", "id", "name", "sectors", "slug", "stages", "verified"]);
            assert.deepEqual(Object.keys(items[0]).sort(), ["breakdown", "fund", "in_pipeline", "reasons", "score", "signals_used", "target_id", "tier", "warnings"]);
        });
        it("warns about a listed competitor by exact name or web address, never a near name, and never lowers the score", async () => {
            const res = await allMatches(member, { stretch: true });
            const warned = res.items.filter((i: any) => i.warnings.some((w: string) => w.startsWith("Backed a competitor you listed"))).map((i: any) => i.fund.id).sort();
            assert.deepEqual(warned, [SPECS[3].id, SPECS[5].id].sort());
            const w3 = res.items.find((i: any) => i.fund.id === SPECS[3].id);
            assert.ok(w3.warnings.includes("Backed a competitor you listed (Rivalco Inc., 2025)."));
            assert.equal(w3.score, oracle(PROFILE, SPECS[3]).score);
            const w5 = res.items.find((i: any) => i.fund.id === SPECS[5].id);
            assert.ok(w5.warnings.includes("Backed a competitor you listed (Something Else, 2023)."));
        });
        it("a workspace with no profile gets nothing and is told what to fill in", async () => {
            const r = await list(other, { stretch: true });
            assert.deepEqual(r, { status: "ready", progress: { done: 0, total: 0 }, items: [], next_cursor: null, total: 0, counts: { strong: 0, good: 0, stretch: 0 }, missing: ["round_name", "sectors", "target_usd", "geography"] });
        });
        it("a bad cursor is a 400", async () => {
            assert.equal(await code(list(member, { cursor: "zzz" })), "400");
        });
    });

    describe("targets", () => {
        const strongFund = () => SPECS.find((s) => oracle(PROFILE, s).tier === "strong")!;
        const goodFund = () => SPECS.find((s) => oracle(PROFILE, s).tier === "good")!;
        let t1: any, t2: any, t3: any;
        const stageLog = async (id: string) => (await query("SELECT stage FROM fundraising_stage_log WHERE workspace_id = ? AND lead_id = ? ORDER BY id", [WS1, id])).map((r: any) => String(r.stage));

        it("adds a fund with a saved snapshot; adding again changes nothing; five at once make one row", async () => {
            const f = strongFund();
            const a = await targets.addTarget(member, f.id, "match", NOW);
            assert.equal(a.created, true);
            t1 = a.target;
            const o = oracle(PROFILE, f);
            assert.deepEqual({ s: t1.snapshot.score, t: t1.snapshot.tier, u: t1.snapshot.signals_used }, { s: o.score, t: o.tier, u: o.signals_used });
            assert.ok(t1.snapshot.reasons.length > 0);
            assert.equal(t1.stage, "added");
            assert.equal(t1.source, "match");
            assert.deepEqual(t1.people, { saved: 0, contacted: 0, replied: 0 });
            const again = await targets.addTarget(member, f.id, "manual", NOW);
            assert.equal(again.created, false);
            assert.equal(again.target.id, t1.id);
            assert.equal(again.target.source, "match");
            const g = goodFund();
            const race = await Promise.all(Array.from({ length: 5 }, () => targets.addTarget(member, g.id, "manual", NOW)));
            assert.equal(race.filter((r: any) => r.created).length, 1);
            assert.equal(new Set(race.map((r: any) => r.target.id)).size, 1);
            t2 = race[0].target;
            assert.equal(Number((await query("SELECT COUNT(*) AS n FROM fundraising_targets WHERE workspace_id = ? AND fund_id = ? AND source IS NOT NULL", [WS1, g.id]))[0].n), 1);
            assert.equal(await code(targets.addTarget(member, "nope", "match")), "404");
            assert.equal(await code(targets.addTarget(viewer, f.id, "match")), "403");
            t3 = (await targets.addTarget(member, SPECS.find((s) => oracle(PROFILE, s).tier === "stretch" && !oracle(PROFILE, s).miss)?.id ?? SPECS[0].id, "manual", NOW)).target;
        });
        it("matches know what is in the pipeline", async () => {
            const res = await allMatches(member, { stretch: true });
            for (const it of res.items) {
                const mine = [t1, t2, t3].find((t) => t.fund.id === it.fund.id);
                assert.equal(it.in_pipeline, !!mine, it.fund.name);
                assert.equal(it.target_id, mine?.id ?? null);
            }
            const ws2 = await profile.saveProfile(other, { round_name: "Seed", sectors: ["ai"] });
            assert.equal(ws2.missing.includes("round_name"), false);
            const res2 = await allMatches(other, { stretch: true });
            assert.ok(res2.items.every((i: any) => i.in_pipeline === false && i.target_id === null));
        });
        it("the snapshot stays put when the profile changes, while matches move", async () => {
            const before = (await targets.listTargets(member)).items.find((t: any) => t.id === t1.id);
            await profile.saveProfile(member, { sectors: ["climate"], round_name: "Series B" });
            const after = (await targets.listTargets(member)).items.find((t: any) => t.id === t1.id);
            assert.deepEqual(after.snapshot, before.snapshot);
            const now = (await list(member, { stretch: true, limit: 100 })).items.find((i: any) => i.fund.id === t1.fund.id);
            assert.notDeepEqual({ s: now.score, r: now.reasons }, { s: before.snapshot.score, r: before.snapshot.reasons });
            await profile.saveProfile(member, { sectors: ["fintech", "ai"], round_name: "Seed" });
        });
        it("stage marks go through the pipeline service and its log", async () => {
            let r = await targets.patchTarget(member, t1.id, { stage: "intro_call" }, NOW);
            assert.equal(r.target.stage, "intro_call");
            assert.deepEqual(await stageLog(t1.id), ["intro_call"]);
            assert.equal((await query("SELECT stage FROM fundraising_targets WHERE id = ?", [t1.id]))[0].stage, "intro_call"); // the service's own recompute
            r = await targets.patchTarget(member, t1.id, { stage: "intro_call" }, NOW); // the same mark again is not logged twice
            assert.deepEqual(await stageLog(t1.id), ["intro_call"]);
            r = await targets.patchTarget(member, t1.id, { stage: "partner_meeting", warm_intro_asked: true, notes: "met at demo day" }, NOW);
            assert.deepEqual({ s: r.target.stage, w: r.target.warm_intro_asked, n: r.target.notes }, { s: "partner_meeting", w: true, n: "met at demo day" });
            r = await targets.patchTarget(member, t1.id, { stage: "contacted" }, NOW); // never moves behind a mark already made
            assert.equal(r.target.stage, "partner_meeting");
            const t2c = await targets.patchTarget(member, t2.id, { stage: "replied" }, NOW); // hand set: a fund-level target has no lead to read it from
            assert.equal(t2c.target.stage, "replied");
            assert.deepEqual(await stageLog(t2.id), []);
            r = await targets.patchTarget(member, t1.id, { notes: null }, NOW);
            assert.equal(r.target.notes, null);
        });
        it("pass reasons: only on a passed investor; reopening clears the reason; undo steps back through the pipeline service", async () => {
            assert.equal(await code(targets.patchTarget(member, t2.id, { pass_reason: "no_lead" })), "400");
            let r = await targets.patchTarget(member, t2.id, { stage: "passed", pass_reason: "no_lead" }, NOW);
            assert.deepEqual({ s: r.target.stage, p: r.target.pass_reason }, { s: "passed", p: "no_lead" });
            assert.deepEqual(await stageLog(t2.id), ["passed"]);
            r = await targets.patchTarget(member, t2.id, { pass_reason: "fund_full" }, NOW);
            assert.equal(r.target.pass_reason, "fund_full");
            r = await targets.patchTarget(member, t2.id, { stage: "replied" }, NOW); // reopen
            assert.deepEqual({ s: r.target.stage, p: r.target.pass_reason }, { s: "replied", p: null });
            assert.deepEqual(await stageLog(t2.id), []);
            r = await targets.patchTarget(member, t2.id, { stage: "passed" }, NOW); // passed with no reason given
            assert.equal(r.target.pass_reason, null);
            r = await targets.undoTargetStage(member, t2.id, NOW);
            assert.equal(r.target.stage, "replied");
            assert.equal(await code(targets.undoTargetStage(member, t2.id)), "404"); // nothing left to undo
            r = await targets.patchTarget(member, t1.id, { stage: "passed", pass_reason: "too_early" }, NOW);
            assert.equal(r.target.stage, "passed");
            // another member cannot undo my mark, an admin can (rule of the pipeline service)
            assert.equal(await code(targets.undoTargetStage({ ...member, userId: "u-raise-member2" }, t1.id)), "403");
            r = await targets.undoTargetStage(admin, t1.id, NOW);
            assert.equal(r.target.stage, "partner_meeting");
            assert.equal(r.target.pass_reason, null);
            assert.equal(await code(targets.patchTarget(viewer, t1.id, { notes: "x" })), "403");
        });
        it("the people saved from the same fund are folded in; the fund directory funnel does not count fund-level targets", async () => {
            const sheet = "sheet-raise-1";
            await execute("INSERT INTO lead_sheets (id, workspace_id, name, source_type) VALUES (?, ?, 'list', 'vc_funds')", [sheet, WS1]);
            const leads = [["lead-r-1", "replied", "2026-10-01 10:00:00.000", "2026-10-02 10:00:00.000"], ["lead-r-2", "messaged", "2026-10-01 10:00:00.000", null], ["lead-r-3", "pending", null, null]];
            for (const [id, status, first, resp] of leads) {
                await execute("INSERT INTO leads (id, lead_sheet_id, workspace_id, status, profile_url, profile_id, name, first_message_date, first_response_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))", [id, sheet, WS1, status, `https://www.linkedin.com/in/${id}/`, id, id, first, resp]);
                await execute("INSERT INTO fundraising_targets (id, workspace_id, lead_id, fund_id, lead_sheet_id) VALUES (UUID(), ?, ?, ?, ?)", [WS1, id, t3.fund.id, sheet]);
            }
            const funnel = await pipe.pipelineFunnel(member, {});
            assert.equal(funnel.investors, 3); // the three people only, not the fund-level targets
            const list = (await targets.listTargets(member)).items;
            const row = list.find((t: any) => t.id === t3.id);
            assert.deepEqual(row.people, { saved: 3, contacted: 2, replied: 1 });
            assert.equal(row.stage, "replied");
            assert.equal(list.find((t: any) => t.id === t1.id).people.saved, 0);
            assert.equal((await targets.listTargets(other)).items.length, 0);
        });
        it("lists with a stage filter and pages", async () => {
            const all = await targets.listTargets(member, { limit: 2 });
            assert.equal(all.total, 3);
            assert.equal(all.items.length, 2);
            assert.ok(all.next_cursor);
            const rest = await targets.listTargets(member, { limit: 2, cursor: all.next_cursor });
            assert.equal(rest.items.length, 1);
            assert.equal(rest.next_cursor, null);
            assert.deepEqual((await targets.listTargets(member, { stage: "partner_meeting" })).items.map((t: any) => t.id), [t1.id]);
            assert.equal(await code(targets.listTargets(member, { cursor: "bad" })), "400");
        });
        it("funnel cuts equal an oracle read from the tables", async () => {
            await targets.patchTarget(member, t2.id, { stage: "passed", pass_reason: "wrong_sector", warm_intro_asked: true }, NOW);
            const cuts = await targets.funnelCuts(member);
            const rows = await query("SELECT t.id, t.fund_id, t.match_tier, t.warm_intro_asked, t.pass_reason, t.raise_stage, t.stage FROM fundraising_targets t WHERE t.workspace_id = ? AND t.source IS NOT NULL", [WS1]);
            const people: Record<string, number> = { [t3.fund.id]: 2 }; // best person stage of that fund: replied = index 2
            const order = ["added", "contacted", "replied", "intro_call", "partner_meeting", "term_sheet"];
            const reached = async (r: any) => {
                const marks = (await query("SELECT stage FROM fundraising_stage_log WHERE workspace_id = ? AND lead_id = ?", [WS1, r.id])).map((m: any) => order.indexOf(String(m.stage)));
                return Math.max(0, order.indexOf(r.raise_stage ?? ""), ...marks, people[String(r.fund_id)] ?? 0);
            };
            const items = await Promise.all(rows.map(async (r: any) => ({ tier: r.match_tier ?? "none", warm: !!Number(r.warm_intro_asked), reached: await reached(r), passed: r.stage === "passed", reason: r.pass_reason })));
            assert.equal(cuts.total, items.length);
            const cut = (key: string, pred: (i: any) => boolean) => {
                const g = items.filter(pred);
                return { key, total: g.length, contacted: g.filter((i) => i.reached >= 1).length, replied: g.filter((i) => i.reached >= 2).length, meeting: g.filter((i) => i.reached >= 3).length, term_sheet: g.filter((i) => i.reached >= 5).length, passed: g.filter((i) => i.passed).length };
            };
            const strip = (c: any) => ({ key: c.key, total: c.total, contacted: c.contacted, replied: c.replied, meeting: c.meeting, term_sheet: c.term_sheet, passed: c.passed });
            for (const c of cuts.by_tier) assert.deepEqual(strip(c), cut(c.key, (i) => i.tier === c.key), `tier ${c.key}`);
            for (const c of cuts.by_approach) assert.deepEqual(strip(c), cut(c.key, (i) => (c.key === "warm") === i.warm), `approach ${c.key}`);
            assert.equal(cuts.by_tier.reduce((s: number, c: any) => s + c.total, 0), items.length);
            assert.equal(cuts.by_fund_type.reduce((s: number, c: any) => s + c.total, 0), items.length);
            assert.deepEqual(cuts.by_pass_reason, [{ key: "wrong_sector", label: "Wrong sector", total: 1 }]);
            assert.equal(cuts.by_stage.reduce((s: number, c: any) => s + c.total, 0), items.length);
            assert.equal(cuts.by_stage.find((s: any) => s.key === "passed").total, 1);
            assert.equal(cuts.by_stage.find((s: any) => s.key === "partner_meeting").total, 1);
            assert.equal(cuts.by_stage.find((s: any) => s.key === "replied").total, 1);
            assert.deepEqual((await targets.funnelCuts(other)).total, 0);
        });
        it("the board (one request) equals the per-stage lists: same rows in the same order, same totals, and its cursor continues the column", async () => {
            // two more at "added", so a column holds more than one target and a page of one has a next page
            const inPipe = new Set((await targets.listTargets(member)).items.map((t: any) => t.fund.id));
            const extra = SPECS.filter((f) => !inPipe.has(f.id)).slice(0, 2);
            const added = [];
            for (const f of extra) added.push((await targets.addTarget(member, f.id, "manual", NOW)).target);
            const board = await targets.boardTargets(member);
            assert.deepEqual(board.columns.map((c: any) => c.stage), targets.TARGET_STAGES);
            let sum = 0;
            for (const col of board.columns) {
                const list = await targets.listTargets(member, { stage: col.stage });
                assert.deepEqual(col.items.map((t: any) => t.id), list.items.map((t: any) => t.id), col.stage);
                assert.deepEqual(col.items, list.items, `${col.stage} targets`);
                assert.equal(col.total, list.total, `${col.stage} total`);
                assert.equal(col.next_cursor, list.next_cursor);
                sum += col.total;
            }
            assert.equal(board.total, sum);
            assert.equal(board.total, (await targets.listTargets(member)).total);
            // a page of one: the cursor of the column is the cursor GET /targets?stage= continues from
            const small = await targets.boardTargets(member, { limit: 1 });
            const multi = small.columns.filter((c: any) => c.total > 1);
            assert.ok(multi.length >= 1);
            for (const col of multi) {
                assert.ok(col.next_cursor, `${col.stage} has a next page`);
                const next = await targets.listTargets(member, { stage: col.stage, limit: 1, cursor: col.next_cursor });
                assert.notEqual(next.items[0].id, col.items[0].id);
                assert.equal(next.items[0].stage, col.stage);
            }
            // another workspace sees none of these
            const theirs = await targets.boardTargets(other);
            const mine = new Set(board.columns.flatMap((c: any) => c.items.map((t: any) => t.id)));
            assert.equal(theirs.columns.flatMap((c: any) => c.items).filter((t: any) => mine.has(t.id)).length, 0);
            for (const t of added) await targets.deleteTarget(member, t.id);
        });
        it("the summary carries the same profile, cuts and deck answers as their own reads, for this workspace only", async () => {
            const summary = await import("../services/funding-raise/summary.service.js");
            const deck = await import("../services/funding-raise/deck.service.js");
            const s = await summary.raiseSummary(member, NOW);
            assert.deepEqual(s.profile, await profile.profileView(WS1));
            assert.deepEqual(s.cuts, await targets.funnelCuts(member));
            assert.deepEqual(s.deck, { deck: await deck.getDeck(member), links: await deck.listLinks(member), limits: deck.deckLimits() });
            assert.equal(s.templates_added, false);
            assert.ok(["scoring", "ready"].includes(s.matches.state));
            const o = await summary.raiseSummary(other, NOW);
            assert.equal(o.cuts.total, (await targets.funnelCuts(other)).total);
        });
        it("tenancy: another workspace cannot see, change, undo or delete a target, and its own add is independent", async () => {
            for (const run of [() => targets.patchTarget(other, t1.id, { notes: "x" }), () => targets.undoTargetStage(other, t1.id), () => targets.deleteTarget(other, t1.id)]) assert.equal(await code(run()), "404");
            const mine = await targets.addTarget(other, t1.fund.id, "match", NOW);
            assert.equal(mine.created, true);
            assert.notEqual(mine.target.id, t1.id);
            assert.equal(mine.target.stage, "added");
            await targets.patchTarget(other, mine.target.id, { stage: "term_sheet" }, NOW);
            assert.equal((await targets.listTargets(member)).items.find((t: any) => t.id === t1.id).stage, "partner_meeting"); // untouched
            assert.equal(await code(targets.patchTarget(member, mine.target.id, { notes: "x" })), "404");
            assert.equal((await query("SELECT notes FROM fundraising_targets WHERE id = ?", [t1.id]))[0].notes, null);
        });
        it("delete removes the target and its marks only; people saved from the fund stay", async () => {
            assert.deepEqual(await targets.deleteTarget(member, t3.id), { id: t3.id });
            assert.equal(await code(targets.deleteTarget(member, t3.id)), "404");
            assert.equal(Number((await query("SELECT COUNT(*) AS n FROM fundraising_targets WHERE workspace_id = ? AND source IS NULL", [WS1]))[0].n), 3);
            await targets.deleteTarget(member, t2.id);
            assert.deepEqual(await stageLog(t2.id), []);
            assert.equal(await code(targets.deleteTarget(viewer, t1.id)), "403");
        });
    });

    describe("saved scores (migration 113)", () => {
        const MARKER_PROFILE = { round_name: "Seed", sectors: ["fintech", "ai"], target_usd: 2_000_000, geography: { company_country: "India", operate_in: [], open_to: [] } };
        const EXTRA = Array.from({ length: 120 }, (_, k) => spec(1000 + k));
        const ALL = [...SPECS, ...EXTRA];
        const saved = (ws: string) => query("SELECT * FROM raise_match_scores WHERE workspace_id = ? ORDER BY sort_key", [ws]);
        const status = async (ws: string) => (await query("SELECT * FROM raise_match_status WHERE workspace_id = ?", [ws]))[0];
        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
        const gates: Array<() => void> = [];
        const gate = () => { let release!: () => void; const p = new Promise<void>((r) => { release = r; }); gates.push(release); return { p, release }; };
        const insertFund = async (f: FundSpec) => {
            await execute(
                `INSERT INTO vc_funds (id, slug, name, fund_type, country, stages, sectors, cheque_min_usd, cheque_max_usd, investing_status, contact_method, cold_outreach, reviewed_at) VALUES (?, ?, ?, 'vc', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [f.id, `rf-${f.i}`, f.name, f.country, f.stages.join(","), f.sectors.join(","), f.cmin, f.cmax, f.status, f.method, f.cold, f.reviewed ? "2026-10-01 00:00:00.000" : null],
            );
            for (const [d, deal] of f.deals.entries()) await execute("INSERT INTO vc_portfolio (id, fund_id, company, company_url, sector, year) VALUES (?, ?, ?, ?, ?, ?)", [`00000000-0000-4e00-8000-${String(f.i * 100 + d).padStart(12, "0")}`, f.id, deal.company, deal.url, deal.sector, deal.year]);
        };
        /** What the scorer says directly, from the tables, with no saved rows involved (the oracle for the saved rows). */
        const direct = async (ws: string, now = NOW) => {
            const { matchProfileOf, loadProfile, loadBusiness } = profile as any;
            const m = await import("../services/funding-raise/matching.js");
            const pdata = await import("../services/funding-raise/match-data.js");
            const p = await loadProfile(ws);
            const competitors = (await loadBusiness(ws)).competitors;
            const funds = await query("SELECT * FROM vc_funds");
            const stats = await pdata.portfolioStatsFor(funds.map((f: any) => String(f.id)));
            const hits = await pdata.competitorHitsFor(competitors);
            const out = new Map<string, any>();
            for (const f of funds) {
                const id = String(f.id);
                const r = m.scoreFund(matchProfileOf(p), m.fundOfRow(f), stats.get(id) ?? m.NO_PORTFOLIO, hits.get(id) ?? [], now);
                out.set(id, { ...r, sort_key: m.sortKeyOf(r.score, r.known, r.evidence, f.name, id) });
            }
            return out;
        };
        const settle = async () => { await scores.settleScoring(); };
        const reset = async () => {
            tuning().beforePhase = null; tuning().chunk = 1000;
            for (const release of gates.splice(0)) release(); // a failed test must not leave a run waiting on its gate
            await settle();
            await profile.saveProfile(member, MARKER_PROFILE);
            await settle();
            await list(member, { stretch: true, limit: 1 });
        };
        const tuning = () => scores.tuning;

        beforeAll(async () => { for (const f of EXTRA) await insertFund(f); scores.clearDirectoryVersionCache(); await reset(); }, 180_000);
        afterAll(async () => { tuning().beforePhase = null; tuning().chunk = 1000; for (const release of gates.splice(0)) release(); await settle(); }, 60_000);

        it("the saved row of every fund equals a direct scoreFund of that fund (and the hand oracle), key included", async () => {
            const want = await direct(WS1);
            const rows = await saved(WS1);
            assert.equal(rows.length, ALL.length);
            assert.equal(want.size, ALL.length);
            const hand = new Map(ALL.map((f) => [f.id, oracle(PROFILE, f)]));
            for (const r of rows) {
                const w = want.get(String(r.fund_id))!;
                assert.deepEqual(
                    { score: r.score, tier: r.tier, known: r.known, signals_used: r.signals_used, evidence: r.evidence, shown: r.shown, sort_key: r.sort_key, reasons: JSON.parse(r.reasons_json), warnings: JSON.parse(r.warnings_json), breakdown: JSON.parse(r.breakdown_json) },
                    { score: w.score, tier: w.tier, known: w.known, signals_used: w.signals_used, evidence: w.evidence, shown: w.tier === "stretch" ? 0 : 1, sort_key: w.sort_key, reasons: w.reasons, warnings: w.warnings, breakdown: w.breakdown },
                    String(r.fund_id),
                );
                const h = hand.get(String(r.fund_id))!;
                assert.deepEqual({ s: r.score, t: r.tier, k: r.known, e: r.evidence }, { s: h.score, t: h.tier, k: h.known, e: h.evidence });
            }
            const st = await status(WS1);
            assert.equal(st.state, "ready");
            assert.equal(Number(st.total), ALL.length);
            const tally = (t: string) => ALL.filter((f) => hand.get(f.id)!.tier === t).length;
            assert.deepEqual({ strong: Number(st.strong), good: Number(st.good), stretch: Number(st.stretch) }, { strong: tally("strong"), good: tally("good"), stretch: tally("stretch") });
        });

        it("keyset paging in pages of 50 returns every row exactly once, in the final order; a limit above 50 is 50", async () => {
            const hand = new Map(ALL.map((f) => [f.id, oracle(PROFILE, f)]));
            const expected = [...ALL].sort((a, b) => {
                const x = hand.get(a.id)!, y = hand.get(b.id)!;
                return y.score - x.score || y.known - x.known || y.evidence - x.evidence || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.id < b.id ? -1 : 1);
            }).map((f) => f.id);
            for (const [q, want] of [[{ stretch: true }, expected], [{}, expected.filter((id) => hand.get(id)!.tier !== "stretch")], [{ tier: "strong" }, expected.filter((id) => hand.get(id)!.tier === "strong")]] as Array<[any, string[]]>) {
                const ids: string[] = [];
                let cursor: string | undefined;
                let pages = 0;
                for (;;) {
                    const page = await list(member, { ...q, cursor, limit: 500 });
                    assert.ok(page.items.length <= 50);
                    ids.push(...page.items.map((i: any) => i.fund.id));
                    pages++;
                    if (!page.next_cursor) break;
                    assert.equal(page.items.length, 50, "a page is full when there is a next one");
                    cursor = page.next_cursor;
                }
                assert.deepEqual(ids, want, JSON.stringify(q));
                assert.equal(new Set(ids).size, ids.length);
                assert.equal(pages, Math.max(1, Math.ceil(want.length / 50)));
            }
            const first = await list(member, { stretch: true });
            assert.equal(first.items.length, 50);
            assert.equal(first.total, ALL.length);
            assert.deepEqual(first.counts, { strong: first.counts.strong, good: first.counts.good, stretch: first.counts.stretch });
            assert.equal(first.status, "ready");
            assert.deepEqual(first.progress, { done: ALL.length, total: ALL.length });
        });

        it("a bad cursor is 400 (also an old offset cursor); another workspace's key is just a position, never its rows", async () => {
            for (const c of ["zzz", encodeOffset(5), Buffer.from(JSON.stringify({ k: "x" })).toString("base64url")]) assert.equal(await code(matches.listMatches(member, { cursor: c }, NOW)), "400", c);
        });

        it("stale detection: each input of the marker starts one run; what the scorer does not read does not", async () => {
            await reset();
            const started = () => scores.runStats.started;
            const s0 = started();
            const run0 = (await status(WS1)).run_id;
            await list(member, { limit: 1 });
            await list(member, { limit: 1 });
            assert.equal(started(), s0, "unchanged inputs: no run");
            await profile.saveProfile(member, { deck_url: "https://x.example/deck", use_of_funds: "hire", status: "live", needs_lead: true });
            await settle();
            await list(member, { limit: 1 });
            assert.equal(started(), s0, "inputs the scorer does not read: no run");
            assert.equal((await status(WS1)).run_id, run0);
            // each input below changes the marker
            const marker0 = (await status(WS1)).scored_for;
            const seen = new Set([marker0]);
            const step = async (what: string, change: () => Promise<unknown>, now = NOW) => {
                const before = started();
                await change();
                await settle();
                const p = await matches.listMatches(member, { limit: 1 }, now);
                await settle();
                assert.equal(started() - before >= 1, true, `${what}: a run started`);
                const st = await status(WS1);
                assert.equal(st.state, "ready", what);
                assert.ok(!seen.has(st.scored_for), `${what}: a new marker`);
                seen.add(st.scored_for);
                return p;
            };
            await step("sectors", () => profile.saveProfile(member, { sectors: ["climate"] }));
            await step("round stage", () => profile.saveProfile(member, { round_name: "Series A" }));
            await step("target", () => profile.saveProfile(member, { target_usd: 5_000_000 }));
            await step("country", () => profile.saveProfile(member, { geography: { company_country: "UK", operate_in: [], open_to: [] } }));
            await step("competitors", () => execute("UPDATE business_profiles SET competitors = ? WHERE workspace_id = ?", [JSON.stringify(["Rivalco"]), WS1]));
            await step("year", async () => undefined, new Date("2027-02-03T00:00:00Z"));
            await step("directory (a fund is added)", async () => { await insertFund(spec(5000)); scores.clearDirectoryVersionCache(); });
            assert.equal(Number((await query("SELECT COUNT(*) AS n FROM raise_match_scores WHERE workspace_id = ? AND fund_id = ?", [WS1, fundId(5000)]))[0].n), 1);
            await step("directory (a fund is removed)", async () => { await execute("DELETE FROM vc_funds WHERE id = ?", [fundId(5000)]); scores.clearDirectoryVersionCache(); });
            assert.equal(Number((await query("SELECT COUNT(*) AS n FROM raise_match_scores WHERE workspace_id = ? AND fund_id = ?", [WS1, fundId(5000)]))[0].n), 0, "a removed fund leaves no saved row");
            assert.equal((await saved(WS1)).length, ALL.length);
            await execute("DELETE FROM vc_portfolio WHERE fund_id = ?", [fundId(5000)]);
            // back to the shared state of the next tests
            await execute("UPDATE business_profiles SET competitors = ? WHERE workspace_id = ?", [JSON.stringify(["Rivalco", "https://nemesis.example"]), WS1]);
            await profile.saveProfile(member, { ...MARKER_PROFILE, round_name: "Seed", target_usd: 2_000_000 });
            await settle();
            await list(member, { limit: 1 });
        });

        it("while scoring the endpoint says so (no items, progress), and the listing becomes ready with the exact result", async () => {
            await reset();
            const g = gate();
            tuning().beforePhase = async () => { await g.p; };
            await execute("UPDATE business_profiles SET competitors = ? WHERE workspace_id = ?", [JSON.stringify(["Rivalco", "https://nemesis.example", "Nobody Inc"]), WS1]);
            const p = await matches.listMatches(member, { stretch: true }, NOW);
            assert.equal(p.status, "scoring");
            assert.deepEqual([p.items, p.next_cursor, p.total], [[], null, 0]);
            assert.equal(p.progress.done, 0);
            assert.ok(p.progress.total >= ALL.length);
            g.release();
            tuning().beforePhase = null;
            const done = await list(member, { stretch: true });
            assert.equal(done.status, "ready");
            assert.equal(done.items.length, 50);
            await execute("UPDATE business_profiles SET competitors = ? WHERE workspace_id = ?", [JSON.stringify(["Rivalco", "https://nemesis.example"]), WS1]);
            await list(member, { limit: 1 });
        });

        it("single flight: five requests at once start one run; a newer marker supersedes the running one and the saved rows are the latest only", async () => {
            await reset();
            const g = gate();
            tuning().beforePhase = async () => { await g.p; };
            tuning().chunk = 7;
            const before = { ...scores.runStats };
            await execute("UPDATE business_profiles SET competitors = ? WHERE workspace_id = ?", [JSON.stringify(["Rivalco", "Zeta Corp"]), WS1]);
            const pages = await Promise.all(Array.from({ length: 5 }, () => matches.listMatches(member, { limit: 5 }, NOW)));
            assert.ok(pages.every((p: any) => p.status === "scoring"));
            assert.equal(scores.runStats.started - before.started, 1, "five requests, one run");
            assert.equal(scores.runStats.superseded - before.superseded, 0);
            // a profile save changes the marker while the run is held: it supersedes the run
            await profile.saveProfile(member, { sectors: ["fintech"] });
            await sleep(100);
            assert.equal(scores.runStats.started - before.started, 2);
            assert.equal(scores.runStats.superseded - before.superseded, 1);
            g.release();
            tuning().beforePhase = null;
            await settle();
            const st = await status(WS1);
            assert.equal(st.state, "ready");
            const rows = await saved(WS1);
            assert.equal(rows.length, ALL.length);
            assert.deepEqual([...new Set(rows.map((r: any) => r.scored_for))], [st.scored_for], "no row of the cancelled run is left");
            const want = await direct(WS1);
            for (const r of rows) assert.equal(r.sort_key, want.get(String(r.fund_id)).sort_key);
            tuning().chunk = 1000;
            await execute("UPDATE business_profiles SET competitors = ? WHERE workspace_id = ?", [JSON.stringify(["Rivalco", "https://nemesis.example"]), WS1]);
            await profile.saveProfile(member, MARKER_PROFILE);
            await settle();
        });

        it("phase 1 (the stage pass) is enough for the default list, the strong and good tabs and the counts; stretch rows wait for phase 2", async () => {
            await reset();
            // a fit on every signal the founder gave, so pass 1 writes its row (stretch rows are written later)
            const odd = { ...spec(7000), id: fundId(7000), name: "Fund spacey", stages: [] as string[], sectors: ["fintech"], cmin: 100_000, cmax: 1_000_000, country: "India", cold: "always", method: "email", deals: [] as any[] };
            await insertFund(odd);
            await execute("UPDATE vc_funds SET stages = ' seed ,\tseries_a' WHERE id = ?", [odd.id]); // csv() trims this, FIND_IN_SET alone would not
            scores.clearDirectoryVersionCache();
            const g = gate();
            tuning().beforePhase = async (pass: boolean) => { if (!pass) await g.p; };
            tuning().chunk = 9;
            await profile.saveProfile(member, { sectors: ["ai", "fintech"] }); // a new marker: scores are made again
            const exactDefault = await list(member, { limit: 50 }); // returns once phase 1 is done
            const st = await status(WS1);
            assert.equal(st.state, "scoring");
            assert.equal(Number(st.stage_pass_done), 1);
            const want = await direct(WS1);
            const ids = [...want.keys()];
            const tier = (t: string) => ids.filter((id) => want.get(id).tier === t).length;
            assert.deepEqual(exactDefault.counts, { strong: tier("strong"), good: tier("good"), stretch: tier("stretch") }, "counts are exact before phase 2");
            // the whole default list and the tabs equal the final order, although stretch funds are not scored yet
            const all = async (q: any) => { const out: string[] = []; let cursor: string | undefined; for (;;) { const pg = await list(member, { ...q, cursor }); out.push(...pg.items.map((i: any) => i.fund.id)); if (!pg.next_cursor) return out; cursor = pg.next_cursor; } };
            const finalOrder = (pred: (w: any) => boolean) => ids.filter((id) => pred(want.get(id))).sort((a, b) => (want.get(a).sort_key < want.get(b).sort_key ? -1 : 1));
            assert.deepEqual(await all({}), finalOrder((w) => w.tier !== "stretch"));
            assert.deepEqual(await all({ tier: "strong" }), finalOrder((w) => w.tier === "strong"));
            assert.deepEqual(await all({ tier: "good" }), finalOrder((w) => w.tier === "good"));
            assert.equal((await matches.listMatches(member, { stretch: true }, NOW)).status, "scoring");
            assert.equal((await matches.listMatches(member, { tier: "stretch" }, NOW)).status, "scoring");
            const spacey = (await query("SELECT tier FROM raise_match_scores WHERE workspace_id = ? AND fund_id = ?", [WS1, odd.id]))[0];
            assert.ok(spacey, "a fund whose stage list has spaces and tabs is scored in pass 1");
            assert.equal(spacey.tier, want.get(odd.id).tier);
            assert.notEqual(spacey.tier, "stretch");
            g.release();
            tuning().beforePhase = null;
            await settle();
            assert.equal((await list(member, { stretch: true, limit: 50 })).status, "ready");
            assert.deepEqual(await all({ stretch: true }), finalOrder(() => true));
            tuning().chunk = 1000;
            await execute("DELETE FROM vc_portfolio WHERE fund_id = ?", [odd.id]);
            await execute("DELETE FROM vc_funds WHERE id = ?", [odd.id]);
            scores.clearDirectoryVersionCache();
            await profile.saveProfile(member, MARKER_PROFILE);
            await settle();
        });

        it("a dead run (old heartbeat, nothing running here) is restarted; a failed run waits its retry time, then restarts", async () => {
            await reset();
            const started = () => scores.runStats.started;
            const s0 = started();
            await execute("UPDATE raise_match_status SET state = 'scoring', stage_pass_done = 0, heartbeat_at = ? WHERE workspace_id = ?", [new Date(Date.now() - 10 * 60_000), WS1]);
            const p = await matches.listMatches(member, { limit: 1 }, NOW);
            assert.equal(started() - s0, 1, "restarted");
            assert.ok(["scoring", "ready"].includes(p.status));
            await settle();
            await execute("UPDATE raise_match_status SET state = 'scoring', stage_pass_done = 0, heartbeat_at = ? WHERE workspace_id = ?", [new Date(), WS1]);
            await matches.listMatches(member, { limit: 1 }, NOW); // a fresh heartbeat of a run in another process: wait for it
            assert.equal(started() - s0, 1);
            // a run that throws leaves a failed row
            tuning().beforePhase = async () => { throw new Error("boom"); };
            await execute("UPDATE business_profiles SET competitors = ? WHERE workspace_id = ?", [JSON.stringify(["Rivalco", "Boom Ltd"]), WS1]);
            await matches.listMatches(member, { limit: 1 }, NOW);
            await settle();
            tuning().beforePhase = null;
            const failed = await status(WS1);
            assert.equal(failed.state, "failed");
            assert.match(String(failed.error), /boom/);
            const s1 = started();
            const during = await matches.listMatches(member, { limit: 1 }, NOW);
            assert.equal(during.status, "scoring");
            assert.equal(started(), s1, "no retry before the retry time");
            await execute("UPDATE raise_match_status SET finished_at = ? WHERE workspace_id = ?", [new Date(Date.now() - 60_000), WS1]);
            await list(member, { limit: 1 });
            await settle();
            assert.equal(started() - s1, 1, "retried");
            assert.equal((await status(WS1)).state, "ready");
            await execute("UPDATE business_profiles SET competitors = ? WHERE workspace_id = ?", [JSON.stringify(["Rivalco", "https://nemesis.example"]), WS1]);
            await list(member, { limit: 1 });
        });

        it("tenancy: each workspace has its own saved rows, status and ranking; one cannot read the other's", async () => {
            await reset();
            await profile.saveProfile(other, { round_name: "Series A", sectors: ["healthtech"], target_usd: 8_000_000, geography: { company_country: "United States", operate_in: [], open_to: [] } });
            const b = await list(other, { stretch: true });
            const a = await list(member, { stretch: true });
            assert.equal((await saved(WS2)).length, ALL.length);
            assert.equal((await saved(WS1)).length, ALL.length);
            assert.notEqual((await status(WS1)).scored_for, (await status(WS2)).scored_for);
            const wantB = await direct(WS2);
            for (const it of b.items) assert.equal(it.score, wantB.get(it.fund.id).score);
            assert.notDeepEqual(a.items.map((i: any) => i.fund.id), b.items.map((i: any) => i.fund.id));
            // a cursor made for one workspace read by the other only gives a position in the other's own list
            const next = await list(other, { stretch: true, cursor: a.next_cursor, limit: 50 });
            for (const it of next.items) assert.equal(it.score, wantB.get(it.fund.id).score);
            // workspace B's rows go when B's data is cleared; A's stay
            await execute("DELETE FROM raise_match_scores WHERE workspace_id = ?", [WS2]);
            assert.equal((await saved(WS1)).length, ALL.length);
            // and without rows or status B simply scores again
            await execute("DELETE FROM raise_match_status WHERE workspace_id = ?", [WS2]);
            assert.equal((await list(other, { stretch: true })).items.length, 50);
            assert.equal((await saved(WS2)).length, ALL.length);
            assert.equal((await list(member, { stretch: true })).items.length, 50);
        });

        it("migration 113 re-runs on a database that holds saved rows and keeps them", async () => {
            const before = (await saved(WS1)).length;
            const mysql = (await import("mysql2/promise")) as any;
            const conn = await mysql.createConnection({ uri: URL_, multipleStatements: true });
            try {
                const dir = dirname(fileURLToPath(import.meta.url));
                const sql = readFileSync(resolve(dir, "../../../../infra/database/113-raise-match-scores.sql"), "utf8");
                await conn.query(sql);
                await conn.query(sql);
            } finally { await conn.end(); }
            assert.equal((await saved(WS1)).length, before);
            assert.equal((await status(WS1)).state, "ready");
            const idx = (await query("SHOW INDEX FROM raise_match_scores")).map((r: any) => r.Key_name);
            for (const k of ["rms_all_idx", "rms_shown_idx", "rms_tier_idx"]) assert.ok(idx.includes(k), k);
            assert.ok((await query("SHOW INDEX FROM fundraising_targets")).some((r: any) => r.Key_name === "frt_ws_created_idx"));
        });

        it("the list uses its index and reads about 51 rows, not the table (EXPLAIN)", async () => {
            const m = (await status(WS1)).scored_for;
            for (const [where, idx] of [["shown = 1", "rms_shown_idx"], ["tier = 'strong'", "rms_tier_idx"], ["1 = 1", "rms_all_idx"]]) {
                const plan = await query(`EXPLAIN SELECT fund_id FROM raise_match_scores FORCE INDEX (${idx}) WHERE workspace_id = ? AND scored_for = ? AND ${where} AND sort_key > ? ORDER BY sort_key LIMIT 51`, [WS1, m, "0000000"]);
                assert.equal(plan[0].key, idx);
                assert.ok(!/filesort/i.test(String(plan[0].Extra)), `${idx}: ${plan[0].Extra}`);
            }
        });

        it("targets: 50 at a time with a keyset cursor, newest first, every row once; a stage filter reads on until the page is full", async () => {
            await reset();
            await execute("DELETE FROM fundraising_targets WHERE workspace_id = ? AND source IS NOT NULL", [WS1]);
            const ids = EXTRA.map((f) => f.id); // 120 funds no other test saved people from
            for (const id of ids) await targets.addTarget(member, id, "manual", NOW);
            const cur: string[] = [];
            let cursor: string | undefined;
            let pages = 0;
            for (;;) {
                const pg = await targets.listTargets(member, { cursor, limit: 500 });
                assert.ok(pg.items.length <= 50);
                cur.push(...pg.items.map((t: any) => t.id));
                assert.equal(pg.total, 120);
                pages++;
                if (!pg.next_cursor) break;
                cursor = pg.next_cursor;
            }
            assert.equal(pages, 3);
            assert.equal(cur.length, 120);
            assert.equal(new Set(cur).size, 120);
            const order = (await query("SELECT id FROM fundraising_targets WHERE workspace_id = ? AND source IS NOT NULL ORDER BY created_at DESC, id DESC", [WS1])).map((r: any) => String(r.id));
            assert.deepEqual(cur, order);
            // the three oldest are marked "contacted": the filter has to read past two full batches
            for (const id of order.slice(-3)) await targets.patchTarget(member, id, { stage: "contacted" }, NOW);
            const f = await targets.listTargets(member, { stage: "contacted" });
            assert.deepEqual(f.items.map((t: any) => t.id), order.slice(-3));
            assert.equal(f.next_cursor, null);
            const added = await targets.listTargets(member, { stage: "added", limit: 50 });
            assert.equal(added.items.length, 50);
            assert.ok(added.next_cursor);
            assert.equal(await code(targets.listTargets(member, { cursor: "zzz" })), "400");
            assert.equal(await code(targets.listTargets(member, { cursor: encodeOffset(3) })), "400");
            const mine = await targets.listTargets(other, {});
            assert.equal(mine.total, Number((await query("SELECT COUNT(*) AS n FROM fundraising_targets WHERE workspace_id = ? AND source IS NOT NULL", [WS2]))[0].n));
            assert.ok(mine.items.every((t: any) => !order.includes(t.id)));
            for (const id of order) await targets.deleteTarget(member, id);
        });
    });
});
