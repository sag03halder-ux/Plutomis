/**
 * Raise v1 matching at the size of the dev directory (33,595 funds), on generated data. HEAVY: skipped unless CRM_TEST_DATABASE_URL points at a throwaway
 * MariaDB 10.11 (schema + migrations through 113) AND RAISE_SCALE=1. Deletes every row of vc_funds and vc_portfolio: never point it at a real database.
 *
 * Two directories are generated, both with the funds thin like the dev data (most records state a country and a stage list, few state cheques or how they
 * take approaches):
 *   A) 33,595 funds + 1,830 portfolio rows (the dev numbers),
 *   B) the same funds + 50,000 portfolio rows (a directory with portfolios).
 * For each it measures (printed as RAISE_SCALE lines, no thresholds except the ones that matter to the owner): the cold first page (from the first request
 * until a page is returned), the whole run, later pages, the stretch view, the memory the process held, and the size of each tier for the seed profile; and checks
 * that paging in pages of 50 returns every row exactly once in the final order.
 */
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
const ON = !!URL_ && process.env.RAISE_SCALE === "1";
const FUNDS = Number(process.env.RAISE_SCALE_FUNDS ?? 33_595);
const WS = "ws-scale";
const member = { workspaceId: WS, userId: "u-scale", role: "member" };
const NOW = new Date("2026-11-06T10:00:00Z");
const STAGES = ["pre_seed", "seed", "series_a", "series_b", "growth"];
const SECTORS = ["b2b_saas", "ai", "fintech", "consumer", "d2c", "healthtech", "edtech", "deeptech", "climate", "enterprise", "logistics", "agritech", "web3", "gaming", "mobility", "generalist"];
const COUNTRIES = ["India", "India", "India", "United States", "United States", "United States", "United States", "United Kingdom", "Singapore", "Germany", "France", "Canada", "Israel", "Global", "UAE"];
const hash = (i: number, salt = 0) => {
    let x = (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
};
const pick = <T>(xs: T[], h: number) => xs[Math.floor(h * xs.length) % xs.length];
const fundId = (i: number) => `00000000-0000-4a00-8000-${String(i).padStart(12, "0")}`;
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];

describe.skipIf(!ON)("Raise v1 matching at the size of the dev directory (generated)", () => {
    let query: any, execute: any, closePool: any, profile: any, matches: any, scores: any;

    const seedFunds = async () => {
        await execute("DELETE FROM vc_portfolio");
        await execute("DELETE FROM vc_funds");
        const batch = 500;
        for (let b = 0; b < FUNDS; b += batch) {
            const rows: string[] = [];
            const params: any[] = [];
            for (let i = b; i < Math.min(b + batch, FUNDS); i++) {
                const stages = hash(i, 1) < 0.45 ? "" : STAGES.filter((_, k) => hash(i * 7 + k, 2) < 0.4).join(",");
                const sectors = hash(i, 3) < 0.55 ? "" : SECTORS.filter((_, k) => hash(i * 11 + k, 4) < 0.18).join(",");
                const cheque = hash(i, 5) < 0.78;
                const cmin = cheque ? null : pick([25_000, 100_000, 500_000, 1_000_000, 5_000_000], hash(i, 6));
                const cmax = cheque ? null : (cmin ?? 0) + pick([250_000, 1_000_000, 5_000_000, 20_000_000], hash(i, 7));
                const approach = hash(i, 8) < 0.88;
                rows.push("(?, ?, ?, 'vc', ?, ?, ?, ?, ?, ?, ?, ?, ?)");
                params.push(
                    fundId(i), `sc-${i}`, `Scale Fund ${i}`, pick(COUNTRIES, hash(i, 9)), stages, sectors, cmin, cmax, pick(["unknown", "unknown", "active", "paused", "selective"], hash(i, 10)),
                    approach ? null : pick(["email", "deck", "intros"], hash(i, 11)), approach ? null : pick(["always", "sometimes", "never"], hash(i, 12)), hash(i, 13) < 0.08 ? "2026-10-01 00:00:00.000" : null,
                );
            }
            await execute(`INSERT INTO vc_funds (id, slug, name, fund_type, country, stages, sectors, cheque_min_usd, cheque_max_usd, investing_status, contact_method, cold_outreach, reviewed_at) VALUES ${rows.join(",")}`, params);
        }
    };
    /** Portfolio rows spread over `funds` funds (n rows in total, ids from `from`). */
    const seedPortfolio = async (n: number, funds: number, from = 0) => {
        const batch = 1000;
        for (let b = 0; b < n; b += batch) {
            const rows: string[] = [];
            const params: any[] = [];
            for (let k = b; k < Math.min(b + batch, n); k++) {
                const f = Math.floor(hash(from + k, 30) * funds) * Math.max(1, Math.floor(FUNDS / funds));
                rows.push("(?, ?, ?, ?, ?, ?)");
                params.push(`00000000-0000-4b00-8000-${String(from + k).padStart(12, "0")}`, fundId(f % FUNDS), `Company ${from + k}`, hash(from + k, 31) < 0.25 ? null : pick(SECTORS, hash(from + k, 32)), hash(from + k, 33) < 0.2 ? 0 : 2016 + Math.floor(hash(from + k, 34) * 11), "x");
            }
            await execute(`INSERT INTO vc_portfolio (id, fund_id, company, sector, year, source_url) VALUES ${rows.join(",")} ON DUPLICATE KEY UPDATE company = company`, params);
        }
    };

    const measure = async (label: string) => {
        for (const k of Object.keys(scores.runStats.ms)) scores.runStats.ms[k] = 0;
        const mem = { peak: 0 };
        const sampler = setInterval(() => { mem.peak = Math.max(mem.peak, process.memoryUsage().rss); }, 50);
        const t0 = Date.now();
        let firstReady = -1;
        let first: any;
        for (;;) {
            const page = await matches.listMatches(member, {}, NOW);
            if (page.status === "ready") { firstReady = Date.now() - t0; first = page; break; }
            await new Promise((r) => setTimeout(r, 10));
        }
        await scores.settleScoring(WS);
        const wholeRun = Date.now() - t0;
        clearInterval(sampler);
        const st = (await query("SELECT * FROM raise_match_status WHERE workspace_id = ?", [WS]))[0];
        assert.equal(st.state, "ready");
        // later pages: walk the whole default list in pages of 50 and time each
        const times: number[] = [];
        const ids: string[] = [];
        let cursor: string | undefined;
        let lastScore = 101;
        for (;;) {
            const t = Date.now();
            const pg = await matches.listMatches(member, { cursor }, NOW);
            times.push(Date.now() - t);
            assert.equal(pg.status, "ready");
            assert.ok(pg.items.length <= 50);
            for (const it of pg.items) { assert.ok(it.score <= lastScore); lastScore = it.score; ids.push(it.fund.id); }
            if (!pg.next_cursor) break;
            assert.equal(pg.items.length, 50);
            cursor = pg.next_cursor;
        }
        assert.equal(new Set(ids).size, ids.length, "every row once");
        const counts = first.counts;
        assert.equal(ids.length, counts.strong + counts.good, "the pages add up to the counts");
        const keys = (await query("SELECT fund_id FROM raise_match_scores WHERE workspace_id = ? AND shown = 1 ORDER BY sort_key", [WS])).map((r: any) => String(r.fund_id));
        assert.deepEqual(ids, keys, "pages are the final order");
        const ts = Date.now();
        const withStretch = await matches.listMatches(member, { stretch: true }, NOW);
        const stretchMs = Date.now() - ts;
        assert.equal(withStretch.status, "ready");
        assert.equal(withStretch.total, FUNDS);
        const top = first.items.slice(0, 5).map((i: any) => `${i.score}/${i.signals_used}`).join(" ");
        console.log(
            `RAISE_SCALE ${label}: funds ${FUNDS}; cold first page ready after ${firstReady} ms; whole run (both phases) ${wholeRun} ms; peak rss ${(mem.peak / 1048576).toFixed(0)} MB; ` +
            `pages walked ${times.length} (p50 ${pct(times, 50)} ms, p95 ${pct(times, 95)} ms, max ${Math.max(...times)} ms); stretch view first page ${stretchMs} ms; ` +
            `tiers strong ${counts.strong} good ${counts.good} stretch ${counts.stretch}; top scores ${top}; saved rows ${(await query("SELECT COUNT(*) AS n FROM raise_match_scores WHERE workspace_id = ?", [WS]))[0].n}`,
        );
        console.log(`RAISE_SCALE ${label}: run time by step (ms): ${JSON.stringify(scores.runStats.ms)}`);
        const dist = await query("SELECT score, COUNT(*) AS n FROM raise_match_scores WHERE workspace_id = ? AND score >= 90 GROUP BY score ORDER BY score DESC", [WS]);
        console.log(`RAISE_SCALE ${label}: scores 90 and over: ${dist.map((r: any) => `${r.score}x${r.n}`).join(" ") || "none"}`);
        const size = (await query("SELECT ROUND((data_length + index_length) / 1048576, 1) AS mb FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'raise_match_scores'"))[0];
        console.log(`RAISE_SCALE ${label}: raise_match_scores table size ${size.mb} MB (data + indexes)`);
        return { firstReady, wholeRun, counts, pageP50: pct(times, 50), pageMax: Math.max(...times) };
    };

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        profile = await import("../services/funding-raise/profile.js");
        matches = await import("../services/funding-raise/matches.service.js");
        scores = await import("../services/funding-raise/scores.service.js");
        await execute("DELETE FROM raise_match_scores WHERE workspace_id = ?", [WS]);
        await execute("DELETE FROM raise_match_status WHERE workspace_id = ?", [WS]);
        await execute("DELETE FROM raise_profiles WHERE workspace_id = ?", [WS]);
        await execute("DELETE FROM business_profiles WHERE workspace_id = ?", [WS]);
    });
    afterAll(async () => {
        if (!execute) return;
        await scores.settleScoring();
        if (process.env.RAISE_SCALE_KEEP === "1") return closePool?.(); // leave the generated directory for a look at the query plans
        await execute("DELETE FROM raise_match_scores WHERE workspace_id = ?", [WS]);
        await execute("DELETE FROM raise_match_status WHERE workspace_id = ?", [WS]);
        await execute("DELETE FROM raise_profiles WHERE workspace_id = ?", [WS]);
        await execute("DELETE FROM vc_portfolio");
        await execute("DELETE FROM vc_funds");
        await closePool?.();
    });

    it("A: the dev numbers (33,595 funds, 1,830 portfolio rows)", async () => {
        await seedFunds();
        await seedPortfolio(1830, 150);
        scores.clearDirectoryVersionCache();
        // the save of the profile starts the run in the background, as in production; the first request below finds it running
        await profile.saveProfile(member, { round_name: "Seed", sectors: ["fintech", "ai"], target_usd: 2_000_000, geography: { company_country: "India", operate_in: [], open_to: [] } });
        const r = await measure("A (thin, dev-like)");
        assert.ok(r.counts.strong < 1000, `strong tier of a useful size, got ${r.counts.strong}`);
    }, 600_000);

    it("A2: the same directory, a request finds no saved scores (a cold start with no profile save before it)", async () => {
        await execute("DELETE FROM raise_match_scores WHERE workspace_id = ?", [WS]);
        await execute("DELETE FROM raise_match_status WHERE workspace_id = ?", [WS]);
        await measure("A2 (cold request, no save)");
    }, 600_000);

    it("B: the same funds with 50,000 portfolio rows", async () => {
        await seedPortfolio(50_000 - 1830, 10_000, 1830);
        scores.clearDirectoryVersionCache(); // the directory changed: the saved scores are stale and the next request starts a run
        const r = await measure("B (portfolios, 50,000 rows)");
        assert.ok(r.counts.strong < 2000, `strong tier of a useful size, got ${r.counts.strong}`);
    }, 600_000);
});
