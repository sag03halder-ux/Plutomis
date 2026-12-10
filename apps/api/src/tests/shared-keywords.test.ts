/**
 * ONE keyword list per workspace: the merge helper, the read order, the engines that read the list (Feed Automation and Trends), the
 * recreation of a missing monitor. Fake databases and mocked engines only; the real-database proofs are in shared-keywords-realdb.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(), query: vi.fn(), execute: vi.fn(), fetch: vi.fn(), generate: vi.fn(), fetcher: vi.fn(), analyze: vi.fn(),
}));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));
vi.mock("../lib/unipile.js", () => ({ getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../services/ai/generate-insightful-comment.service.js", () => ({ generateInsightfulComment: mocks.generate }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: vi.fn() }));
vi.mock("../services/docs-brain/content-rules.js", () => ({ loadContentDocRules: async () => ({ text: "" }) }));
vi.mock("../services/ai-credits/meter.js", () => ({
    reserveCredits: async () => ({ blocked: false, refund: async () => {} }),
    surfaceExhaustedOnce: async () => {},
    withUsageScope: async (_c: any, _s: any, fn: any) => fn(),
}));
// the feed parser: each "element" of the mocked Voyager response already is a parsed post, and nothing is stale
vi.mock("../lib/feed-post-parser.js", async (importOriginal) => ({
    ...(await importOriginal<any>()),
    parseVoyagerFeedElement: (e: any) => e,
    filterPostsByAge: (posts: any[]) => ({ kept: posts, droppedStale: [], droppedUnknown: [], droppedPromoted: [] }),
    getMaxPostAgeMs: () => 30 * 86_400_000,
}));
vi.mock("../services/trends/fetchers/index.js", () => ({ runFetcherForSource: mocks.fetcher }));
vi.mock("../services/trends/ai-trend-analyzer.service.js", () => ({ analyzeBatch: mocks.analyze, AI_BATCH_SIZE: 5 }));

import { mergeKeywordSources } from "../lib/shared-keywords.js";
import { MAX_KEYWORDS, normalizeKeywords } from "../lib/content-automation.js";
import { getWorkspaceKeywords } from "../services/shared-keywords.service.js";
import { reconcileManagedMonitor } from "../services/shared-keywords-write.service.js";
import { runFeedAutoAccountAction } from "../services/feed-auto-account.service.js";
import { runAggregationForMonitor } from "../services/trends/aggregation.service.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const tableMissing = () => Object.assign(new Error("Table 'k3.business_keywords' doesn't exist"), { code: "ER_NO_SUCH_TABLE", errno: 1146 });

// ---------------------------------------------------------------------------
// the merge (pure)
// ---------------------------------------------------------------------------

describe("mergeKeywordSources", () => {
    it("keeps the shared list first and in order, then adds feed keywords, then monitor keywords, de-duplicated case-insensitively", () => {
        const r = mergeKeywordSources(["AI SDR", "outbound"], [
            { label: "Feed automation", keywords: ["ai sdr", "Cold Email", " pricing  page "] },
            { label: "Trends", keywords: ["COLD EMAIL", "revops", "pricing page"] },
        ]);
        expect(r.merged).toEqual(["AI SDR", "outbound", "Cold Email", "pricing page", "revops"]);
        expect(r.added).toEqual(["Cold Email", "pricing page", "revops"]);
        expect(r.overflow).toEqual([]);
        expect(r.fromSource).toEqual({ "Feed automation": 2, Trends: 1 });
    });

    it("is idempotent: merging the result again with the same sources adds nothing", () => {
        const sources = [{ label: "Feed automation", keywords: ["a", "b", "c"] }, { label: "Trends", keywords: ["c", "d"] }];
        const once = mergeKeywordSources(["x"], sources);
        const twice = mergeKeywordSources(once.merged, sources);
        expect(twice.merged).toEqual(once.merged);
        expect(twice.added).toEqual([]);
    });

    it("stops at the maximum, keeps the shared list intact, and REPORTS what did not fit instead of dropping it", () => {
        const shared = Array.from({ length: MAX_KEYWORDS - 2 }, (_, i) => `shared ${i}`);
        const r = mergeKeywordSources(shared, [
            { label: "Feed automation", keywords: ["f1", "f2", "f3"] },
            { label: "Trends", keywords: ["t1"] },
        ]);
        expect(r.merged).toHaveLength(MAX_KEYWORDS);
        expect(r.merged.slice(0, shared.length)).toEqual(shared);
        expect(r.added).toEqual(["f1", "f2"]);
        expect(r.overflow).toEqual([{ keyword: "f3", source: "Feed automation" }, { keyword: "t1", source: "Trends" }]);
    });

    it("loses nothing: every normalised keyword of every source is in the list or in the overflow (random data)", () => {
        let seed = 7;
        const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
        for (let round = 0; round < 40; round++) {
            const word = () => `kw ${Math.floor(rnd() * 400)}${rnd() < 0.3 ? " " : ""}`.replace(/kw/, rnd() < 0.5 ? "KW" : "kw");
            const pick = (n: number) => Array.from({ length: n }, word);
            const shared = pick(Math.floor(rnd() * 300));
            const sources = [
                { label: "Feed automation", keywords: pick(Math.floor(rnd() * 200)) },
                { label: "Trends", keywords: pick(Math.floor(rnd() * 200)) },
            ];
            const r = mergeKeywordSources(shared, sources);
            const have = new Set([...r.merged, ...r.overflow.map((o) => o.keyword)].map((k) => k.toLowerCase()));
            for (const k of [...normalizeKeywords(shared), ...sources.flatMap((s) => normalizeKeywords(s.keywords))]) expect(have.has(k.toLowerCase())).toBe(true);
            expect(r.merged.length).toBeLessThanOrEqual(MAX_KEYWORDS);
            expect(new Set(r.merged.map((k) => k.toLowerCase())).size).toBe(r.merged.length);
            // the shared list is a prefix of the result
            expect(r.merged.slice(0, normalizeKeywords(shared).length)).toEqual(normalizeKeywords(shared));
        }
    });
});

// ---------------------------------------------------------------------------
// the read order
// ---------------------------------------------------------------------------

describe("getWorkspaceKeywords", () => {
    const fake = (tables: { keywords?: string[]; profile?: boolean; setup?: string | null; missing?: boolean }) => ({
        query: async (sql: string) => {
            if (/FROM business_/.test(sql) && tables.missing) throw tableMissing();
            if (sql.includes("FROM business_keywords")) return (tables.keywords ?? []).map((keyword) => ({ keyword }));
            if (sql.includes("FROM business_profiles")) return tables.profile ? [{ workspace_id: "ws" }] : [];
            if (sql.includes("FROM content_automation_settings")) return tables.setup === undefined || tables.setup === null ? [] : [{ keywords: tables.setup }];
            throw new Error("unexpected " + sql);
        },
    });

    it("reads the profile keywords in the person's order", async () => {
        expect(await getWorkspaceKeywords(fake({ keywords: ["b", "a", "B"], profile: true, setup: '["old"]' }), "ws")).toEqual(["b", "a"]);
    });
    it("a profile with no keywords means no keywords: nothing comes back from the old setup column", async () => {
        expect(await getWorkspaceKeywords(fake({ keywords: [], profile: true, setup: '["old"]' }), "ws")).toEqual([]);
    });
    it("a workspace with no profile row reads the setup row's own list", async () => {
        expect(await getWorkspaceKeywords(fake({ profile: false, setup: '["x","y"]' }), "ws")).toEqual(["x", "y"]);
    });
    it("a database without the profile tables (migration 67) falls back the same way, and without any table gives an empty list", async () => {
        expect(await getWorkspaceKeywords(fake({ missing: true, setup: '["x"]' }), "ws")).toEqual(["x"]);
        const none = { query: async () => { throw tableMissing(); } };
        expect(await getWorkspaceKeywords(none, "ws")).toEqual([]);
    });
    it("a real database error is not swallowed (the engine must fail, not run on an empty list)", async () => {
        const broken = { query: async () => { throw Object.assign(new Error("connection lost"), { code: "ECONNRESET" }); } };
        await expect(getWorkspaceKeywords(broken, "ws")).rejects.toThrow("connection lost");
    });
});

// ---------------------------------------------------------------------------
// the engines read the shared list, not their own column
// ---------------------------------------------------------------------------

const WEEK = Object.fromEntries(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map((d) => [d, { active: true, from: "00:00", to: "23:59" }]));

describe("Feed Automation reads the shared keywords on every run", () => {
    const posts = [
        { urn: "urn:li:activity:1", post_id: "1", content: "Our pricing page changed today", likes: 3, comments: 1, shares: 0 },
        { urn: "urn:li:activity:2", post_id: "2", content: "A completely unrelated holiday photo", likes: 90, comments: 40, shares: 5 },
    ];
    let shared: string[];
    beforeEach(() => {
        vi.clearAllMocks();
        shared = ["pricing"];
        mocks.queryOne.mockImplementation(async (sql: string) =>
            sql.includes("FROM feed_automation_settings")
                // the row's OWN column holds a different, stale list on purpose: it must be ignored
                ? { id: "s1", workspace_id: "ws1", linkedin_account_id: "acc1", is_active: 1, keywords: '["holiday"]', daily_interaction_limit: 10, interactions_today: 0, last_run_date: null, working_hours: JSON.stringify(WEEK), schedule_timezone: "UTC", ai_prompt: "p" }
                : sql.includes("FROM linkedin_accounts") ? { id: "acc1", workspace_id: "ws1", status: "active", account_id: "uni-1", account_name: "Me", weekly_message_limit: 100, daily_metrics: null } : null);
        mocks.query.mockImplementation(async (sql: string) => (sql.includes("FROM business_keywords") ? shared.map((keyword) => ({ keyword })) : []));
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
        mocks.generate.mockResolvedValue({ generatedText: "Nice point on pricing" });
        mocks.fetch.mockImplementation(async (url: string) =>
            String(url).includes("/api/v1/linkedin") && !String(url).includes("/posts")
                ? new Response(JSON.stringify({ data: { data: { feedDashMainFeedByMainFeed: { elements: posts } } } }), { status: 200 })
                : new Response("{}", { status: 200 }));
        vi.stubGlobal("fetch", mocks.fetch);
    });

    const run = () => runFeedAutoAccountAction({}, { settings_id: "s1", workspace_id: "ws1" }, log);

    it("comments only on a post that matches the shared list, and ignores the keywords stored on its own row", async () => {
        const res: any = await run();
        expect(res.success).toBe(true);
        expect(mocks.generate).toHaveBeenCalledTimes(1);
        expect(mocks.generate.mock.calls[0][0].post_content).toContain("pricing page");
    });

    it("an edit of the shared list changes what the next run picks (no copy to update)", async () => {
        shared = ["holiday"];
        await run();
        expect(mocks.generate.mock.calls[0][0].post_content).toContain("holiday photo");
        mocks.generate.mockClear();
        shared = ["nothing matches this"];
        const res: any = await run();
        expect(res).toMatchObject({ skipped: true, reason: "no_matching_posts" });
        expect(mocks.generate).not.toHaveBeenCalled();
    });

    it("a failing read of the list stops the run instead of commenting on every post", async () => {
        mocks.query.mockRejectedValue(Object.assign(new Error("connection lost"), { code: "ECONNRESET" }));
        await expect(run()).rejects.toThrow("connection lost");
        expect(mocks.generate).not.toHaveBeenCalled();
    });
});

describe("Trends aggregation reads the shared keywords on every run", () => {
    const monitor = (over: any = {}) => ({
        id: "m1", workspace_id: "ws1", keywords: '["stale own copy"]', sources: '["reddit"]', custom_rss_feeds: null,
        trend_age_limit_hours: 72, max_items_per_run: 50, min_item_count: 99, min_signal_score: 50, ...over,
    });
    let shared: string[];
    beforeEach(() => {
        vi.clearAllMocks();
        shared = ["pricing", "cold email"];
        mocks.query.mockImplementation(async (sql: string) => (sql.includes("FROM business_keywords") ? shared.map((keyword) => ({ keyword })) : []));
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
        mocks.fetcher.mockResolvedValue({
            items: [
                { source_type: "reddit", external_id: "1", title: "Pricing pages that convert", summary: "", url: "u1", raw_score: 5 },
                { source_type: "reddit", external_id: "2", title: "Cold email in 2026", summary: "", url: "u2", raw_score: 4 },
                { source_type: "reddit", external_id: "3", title: "stale own copy discussion", summary: "", url: "u3", raw_score: 3 },
            ],
        });
    });

    it("matches items against the shared list; the monitor's own column is not read", async () => {
        const res: any = await runAggregationForMonitor({}, log, monitor());
        expect(res.matched).toBe(2); // pricing + cold email, NOT the item that only matches the stale own copy
    });
    it("an edit of the shared list changes the next run", async () => {
        shared = ["stale own copy"];
        expect(((await runAggregationForMonitor({}, log, monitor())) as any).matched).toBe(1);
        shared = [];
        expect(await runAggregationForMonitor({}, log, monitor())).toMatchObject({ error: "no keywords configured" });
    });
});

// ---------------------------------------------------------------------------
// a missing monitor
// ---------------------------------------------------------------------------

describe("reconcileManagedMonitor", () => {
    type Mon = { id: string; name: string; enabled: number; created_at: string; keywords: string };
    function fake(opts: { ca: any; monitors: Mon[]; shared: string[] }) {
        const executed: { sql: string; params: any[] }[] = [];
        const state = { ca: opts.ca, monitors: [...opts.monitors] };
        return {
            executed, state,
            query: async (sql: string) => {
                if (sql.includes("FROM trend_monitors")) return state.monitors;
                if (sql.includes("FROM business_keywords")) return opts.shared.map((keyword) => ({ keyword }));
                if (sql.includes("FROM business_profiles")) return [{ workspace_id: "ws1" }];
                throw new Error("unexpected query " + sql.slice(0, 60));
            },
            queryOne: async (sql: string) => {
                if (sql.includes("FROM content_automation_settings")) return state.ca;
                throw new Error("unexpected queryOne " + sql.slice(0, 60));
            },
            execute: async (sql: string, params: any[]) => {
                executed.push({ sql, params });
                if (sql.includes("INSERT INTO trend_monitors")) {
                    if (state.monitors.length > 0) return { affectedRows: 0 };
                    state.monitors.push({ id: params[0], name: "Content Automation", enabled: 0, created_at: "now", keywords: params[3] });
                }
                if (sql.includes("SET trend_monitor_id = NULL")) state.ca = { ...state.ca, trend_monitor_id: null };
                else if (sql.includes("SET trend_monitor_id = ?")) state.ca = { ...state.ca, trend_monitor_id: params[0] };
                return { affectedRows: 1 };
            },
        };
    }
    const find = (db: any, needle: string) => db.executed.filter((e: any) => e.sql.includes(needle));

    it("a pointer to a monitor that no longer exists, in a workspace with none: recreates it with the shared list, OFF, and repairs the pointer", async () => {
        const db = fake({ ca: { trend_monitor_id: "gone" }, monitors: [], shared: ["a", "b"] });
        const r = await reconcileManagedMonitor(db as any, { workspaceId: "ws1", userId: "u1" });
        expect(r.action).toBe("created");
        const ins = find(db, "INSERT INTO trend_monitors")[0];
        expect(ins.sql).toContain("NOT EXISTS"); // never a second one
        expect(ins.sql).toMatch(/12, 50, 3, 50, 72, 0,/); // enabled = 0
        expect(JSON.parse(ins.params[3])).toEqual(["a", "b"]);
        expect(db.state.ca.trend_monitor_id).toBe(r.monitor_id);
        // a second page load finds the repaired pointer and does nothing
        expect((await reconcileManagedMonitor(db as any, { workspaceId: "ws1", userId: "u1" })).action).toBe("none");
        expect(find(db, "INSERT INTO trend_monitors")).toHaveLength(1);
    });
    it("adopts an existing monitor (the pickMonitorToManage rule: an enabled one first) instead of creating a second", async () => {
        const db = fake({
            ca: { trend_monitor_id: "gone" },
            monitors: [{ id: "m1", name: "x", enabled: 0, created_at: "1", keywords: "[]" }, { id: "m2", name: "y", enabled: 1, created_at: "2", keywords: "[]" }],
            shared: ["a"],
        });
        expect(await reconcileManagedMonitor(db as any, { workspaceId: "ws1", userId: "u1" })).toEqual({ action: "adopted", monitor_id: "m2" });
        expect(find(db, "INSERT INTO trend_monitors")).toHaveLength(0);
    });
    it("leaves alone a setup with no pointer (a deliberate delete) and a workspace with no setup", async () => {
        expect((await reconcileManagedMonitor(fake({ ca: { trend_monitor_id: null }, monitors: [], shared: ["a"] }) as any, { workspaceId: "ws1", userId: "u1" })).action).toBe("none");
        expect((await reconcileManagedMonitor(fake({ ca: null, monitors: [], shared: ["a"] }) as any, { workspaceId: "ws1", userId: "u1" })).action).toBe("none");
    });
    it("with nothing to follow it does not create an empty monitor; it clears the dangling pointer", async () => {
        const db = fake({ ca: { trend_monitor_id: "gone" }, monitors: [], shared: [] });
        expect((await reconcileManagedMonitor(db as any, { workspaceId: "ws1", userId: "u1" })).action).toBe("relinked");
        expect(find(db, "INSERT INTO trend_monitors")).toHaveLength(0);
        expect(db.state.ca.trend_monitor_id).toBeNull();
    });
    it("two page loads at once cannot create two (the insert only happens while there is none)", async () => {
        const db = fake({ ca: { trend_monitor_id: "gone" }, monitors: [{ id: "someone", name: "x", enabled: 0, created_at: "1", keywords: "[]" }], shared: ["a"] });
        // simulate the monitor appearing between the read and the insert
        const realQuery = db.query;
        let first = true;
        db.query = async (sql: string) => {
            if (sql.includes("FROM trend_monitors") && first) { first = false; return []; }
            return realQuery(sql);
        };
        const r = await reconcileManagedMonitor(db as any, { workspaceId: "ws1", userId: "u1" });
        expect(r).toEqual({ action: "adopted", monitor_id: "someone" });
        expect(db.state.monitors).toHaveLength(1);
    });
});
