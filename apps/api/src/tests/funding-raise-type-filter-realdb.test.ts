/**
 * Raise matches, the investor type filter, on a real database.
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 that has the schema and migrations applied (through 113).
 * Never point it at a real database: it deletes every row of vc_funds, vc_portfolio and the raise tables of its own workspaces.
 *
 * The oracle is the unfiltered ranking (read with no type), cut in plain JS by the fund_type each card shows. The filtered keyset listing must give the same
 * rows, in the same order, page by page, with counts and totals of the cut, and a cursor must mean the same position with or without the filter.
 */
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
const WS1 = "ws-type-a", WS2 = "ws-type-b";
const member = { workspaceId: WS1, userId: "u-type-member", role: "member" };
const NOW = new Date("2026-11-06T10:00:00Z");
const TYPES = ["vc", "accelerator", "incubator", "angel_network", "corporate_vc", "family_office", "growth_equity", "government", "angel_investor", "other"];
const N = 260;
const fundId = (i: number) => `00000000-0000-4f10-8000-${String(i).padStart(12, "0")}`;
/** 130 venture capital funds (more than two pages), a thin tail of every other type, one type (government) with no fund at all. */
const typeOf = (i: number) => (i % 2 === 0 ? "vc" : ["accelerator", "angel_investor", "angel_investor", "angel_network", "family_office", "other", "incubator", "corporate_vc", "growth_equity"][Math.floor(i / 2) % 9]);

describe.skipIf(!URL_)("Raise matches type filter on a real database", () => {
    let query: any, execute: any, closePool: any;
    let profile: any, matches: any, scores: any;

    const cleanup = async () => {
        await scores?.settleScoring();
        for (const t of ["raise_profiles", "business_profiles", "raise_match_scores", "raise_match_status"]) await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await execute("DELETE FROM vc_portfolio");
        await execute("DELETE FROM vc_funds");
    };
    const list = async (ctx: any, q: any = {}) => {
        for (let i = 0; i < 800; i++) {
            const page = await matches.listMatches(ctx, q, NOW);
            if (page.status === "ready") return page;
            await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error("scoring did not finish");
    };
    const all = async (q: any = {}) => {
        const items: any[] = [];
        const pages: any[] = [];
        let cursor: string | undefined;
        for (let guard = 0; guard < 100; guard++) {
            const page = await list(member, { ...q, cursor });
            pages.push(page);
            items.push(...page.items);
            if (!page.next_cursor) return { first: pages[0], pages, items };
            cursor = page.next_cursor;
        }
        throw new Error("paging did not end");
    };
    const ids = (xs: any[]) => xs.map((m) => m.fund.id);
    const tally = (xs: any[]) => { const c = { strong: 0, good: 0, stretch: 0 } as Record<string, number>; for (const m of xs) c[m.tier]++; return c; };

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        profile = await import("../services/funding-raise/profile.js");
        matches = await import("../services/funding-raise/matches.service.js");
        scores = await import("../services/funding-raise/scores.service.js");
        await cleanup();
        for (let i = 0; i < N; i++) {
            const stages = i % 11 === 0 ? "series_b" : "seed,series_a"; // a few stage misses, so there are stretch rows
            const sectors = ["fintech", "ai", "consumer", "generalist", ""][i % 5];
            const cheque: Array<[number | null, number | null]> = [[null, null], [100_000, 1_000_000], [1_000_000, 5_000_000], [5_000_000, 20_000_000], [50_000, 250_000]];
            const [cmin, cmax] = cheque[(i * 7) % 5];
            await execute(
                `INSERT INTO vc_funds (id, slug, name, fund_type, country, stages, sectors, cheque_min_usd, cheque_max_usd, investing_status, contact_method, cold_outreach, reviewed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [fundId(i), `rt-${i}`, `Fund ${String(i).padStart(3, "0")}`, typeOf(i), ["India", "Global", "United States", "UK"][i % 4], stages, sectors, cmin, cmax, ["unknown", "active", "paused", "selective"][i % 4], [null, "email", "deck", "intros"][i % 4], [null, "always", "sometimes", "never"][(i + 1) % 4], i % 3 === 0 ? "2026-10-01 00:00:00.000" : null],
            );
        }
        await profile.saveProfile(member, { round_name: "Seed", target_usd: 2_000_000, sectors: ["fintech", "ai"], geography: { company_country: "India" }, status: "preparing" });
    }, 120_000);
    afterAll(async () => {
        if (!execute) return;
        await cleanup();
        await closePool?.();
    }, 60_000);

    it("the unfiltered ranking has what the test needs: stretch rows, more than 50 vc rows, a type with nothing", async () => {
        const { items } = await all({ stretch: true });
        assert.equal(items.length, N);
        assert.ok(items.some((m) => m.tier === "stretch"));
        assert.ok(items.some((m) => m.tier === "strong") && items.some((m) => m.tier === "good"));
        assert.ok(items.filter((m) => m.fund.fund_type === "vc" && m.tier !== "stretch").length > 50, "need a type with more than one page");
        assert.equal(items.filter((m) => m.fund.fund_type === "government").length, 0);
    });

    for (const view of [{ name: "default", q: {} }, { name: "with stretch", q: { stretch: true } }, { name: "strong only", q: { tier: "strong" } }, { name: "good only", q: { tier: "good" } }, { name: "stretch only", q: { tier: "stretch" } }]) {
        it(`every type gives exactly the unfiltered ${view.name} ranking cut to that type: same rows, same order, paged by cursor`, async () => {
            const base = await all(view.q);
            for (const t of TYPES) {
                const want = base.items.filter((m) => m.fund.fund_type === t);
                const got = await all({ ...view.q, type: [t] });
                assert.deepEqual(ids(got.items), ids(want), `${view.name} ${t}`);
                assert.deepEqual(got.items.map((m) => m.score), want.map((m) => m.score), `${view.name} ${t} scores`);
                assert.ok(got.items.every((m) => m.fund.fund_type === t));
                assert.equal(got.first.total, want.length, `${view.name} ${t} total`);
                if (want.length === 0) assert.equal(got.first.next_cursor, null);
            }
        }, 120_000);
    }

    it("pages are 50 and the cursor carries on: a type with more than 50 rows gives 50, then the rest", async () => {
        const got = await all({ type: ["vc"] });
        assert.equal(got.pages[0].items.length, 50);
        assert.ok(got.pages[0].next_cursor);
        assert.ok(got.pages.length >= 2);
        assert.equal(new Set(ids(got.items)).size, got.items.length, "no row twice");
        const big = await list(member, { type: ["vc"], limit: 100 });
        assert.equal(big.items.length, 50, "a bigger limit is still 50");
    });

    it("counts and total follow the filter and equal a tally of the filtered rows", async () => {
        const base = await all({ stretch: true });
        for (const t of TYPES) {
            const cut = base.items.filter((m) => m.fund.fund_type === t);
            const page = await list(member, { type: [t], stretch: true, limit: 1 });
            assert.deepEqual(page.counts, tally(cut), t);
            assert.equal(page.total, cut.length, t);
            const dflt = await list(member, { type: [t], limit: 1 });
            assert.deepEqual(dflt.counts, tally(cut), `${t} default counts`);
            assert.equal(dflt.total, tally(cut).strong + tally(cut).good, `${t} default total`);
        }
        // without a filter the counts are the saved ones for the whole directory, as before
        const whole = await list(member, { limit: 1 });
        assert.deepEqual(whole.counts, tally(base.items));
    });

    it("several types are the union, in the same order as the unfiltered ranking", async () => {
        const base = await all({ stretch: true });
        const want = base.items.filter((m) => m.fund.fund_type === "accelerator" || m.fund.fund_type === "angel_investor");
        const got = await all({ stretch: true, type: ["accelerator", "angel_investor"] });
        assert.deepEqual(ids(got.items), ids(want));
        assert.equal(got.first.total, want.length);
        const reversed = await all({ stretch: true, type: ["angel_investor", "accelerator"] });
        assert.deepEqual(ids(reversed.items), ids(want), "the order of the values does not matter");
    });

    it("a cursor means the same position with and without the filter", async () => {
        const base = await all();
        const first = await list(member, { limit: 50 });
        assert.ok(first.next_cursor);
        // made without a filter, used with one: continues after that row
        const lastSeen = first.items[first.items.length - 1].fund.id;
        const pos = base.items.findIndex((m) => m.fund.id === lastSeen);
        const after = base.items.slice(pos + 1).filter((m) => m.fund.fund_type === "angel_investor");
        const got = await list(member, { type: ["angel_investor"], cursor: first.next_cursor });
        assert.deepEqual(ids(got.items), ids(after.slice(0, 50)));
        // made with a filter, used without: continues after the row, over every type
        const typed = await list(member, { type: ["vc"], limit: 50 });
        const lastTyped = typed.items[typed.items.length - 1].fund.id;
        const pos2 = base.items.findIndex((m) => m.fund.id === lastTyped);
        const plain = await list(member, { cursor: typed.next_cursor });
        assert.deepEqual(ids(plain.items), ids(base.items.slice(pos2 + 1, pos2 + 51)));
        // made with one filter, used with another
        const other = await list(member, { type: ["accelerator"], cursor: typed.next_cursor });
        assert.deepEqual(ids(other.items), ids(base.items.slice(pos2 + 1).filter((m) => m.fund.fund_type === "accelerator").slice(0, 50)));
    });

    it("a garbage cursor is still refused with a filter, and a type outside the vocabulary is refused", async () => {
        for (const c of ["zzz", Buffer.from(JSON.stringify({ o: 5 })).toString("base64url")]) {
            await assert.rejects(matches.listMatches(member, { type: ["vc"], cursor: c }, NOW), (e: any) => e.status === 400);
        }
        await assert.rejects(matches.listMatches(member, { type: ["nope"] }, NOW), (e: any) => e.status === 400);
    });

    it("tenancy: another workspace with no profile sees nothing, whatever the filter", async () => {
        const page = await matches.listMatches({ workspaceId: WS2, userId: "u", role: "admin" }, { type: ["vc"] }, NOW);
        assert.equal(page.items.length, 0);
        assert.equal(page.total, 0);
    });

    it("the filtered keyset query does not sort: it walks the sort_key index (EXPLAIN has no filesort)", async () => {
        const marker = (await query("SELECT scored_for FROM raise_match_status WHERE workspace_id = ?", [WS1]))[0].scored_for;
        for (const index of ["rms_shown_idx", "rms_all_idx", "rms_tier_idx"]) {
            const extra = index === "rms_tier_idx" ? "AND tier = 'strong'" : index === "rms_shown_idx" ? "AND shown = 1" : "";
            const plan = await query(
                `EXPLAIN SELECT fund_id, sort_key FROM raise_match_scores FORCE INDEX (${index}) WHERE workspace_id = ? AND scored_for = ? ${extra} AND fund_id IN (SELECT id FROM vc_funds WHERE fund_type IN ('vc')) AND sort_key > ? ORDER BY sort_key LIMIT 51`,
                [WS1, marker, "0000000"],
            );
            assert.ok(!plan.some((r: any) => String(r.Extra ?? "").includes("filesort")), `${index}: ${JSON.stringify(plan.map((r: any) => [r.table, r.type, r.key, r.Extra]))}`);
        }
    });
});
