/**
 * ONE keyword list per workspace, on a real database: an edit on the Trends page changes what Feed Automation uses and the reverse, a setup
 * save does not undo an edit, a missing Trend monitor is recreated, the one-time merge loses nothing and is idempotent, and workspaces are isolated.
 *
 * Run with TZ=UTC. Skipped unless SHARED_KEYWORDS_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied
 * (baseline 27, then migrate.mjs, then 28-lead-ignore.sql by hand; migration 166 included). It creates workspaces with random ids: never point
 * it at a real database. Set SHARED_KEYWORDS_REPORT to a file path to get the merge report written there.
 */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseKeywordsColumn } from "../lib/content-automation.js";

const URL_ = process.env.SHARED_KEYWORDS_TEST_DATABASE_URL;

// the engines call Unipile and a language model: both are mocked, the database is real
const mocks = vi.hoisted(() => ({ generate: vi.fn(), fetcher: vi.fn(), fetch: vi.fn(), revise: vi.fn() }));
vi.mock("../services/ai/post-draft.js", async (importOriginal) => ({ ...(await importOriginal<any>()), reviseText: mocks.revise }));
vi.mock("../lib/unipile.js", () => ({ getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../services/ai/generate-insightful-comment.service.js", () => ({ generateInsightfulComment: mocks.generate }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: vi.fn() }));
vi.mock("../services/docs-brain/content-rules.js", () => ({ loadContentDocRules: async () => ({ text: "" }) }));
vi.mock("../services/ai-credits/meter.js", () => ({
    reserveCredits: async () => ({ blocked: false, refund: async () => {} }),
    surfaceExhaustedOnce: async () => {},
    withUsageScope: async (_c: any, _s: any, fn: any) => fn(),
}));
vi.mock("../lib/feed-post-parser.js", async (importOriginal) => ({
    ...(await importOriginal<any>()),
    parseVoyagerFeedElement: (e: any) => e,
    filterPostsByAge: (posts: any[]) => ({ kept: posts, droppedStale: [], droppedUnknown: [], droppedPromoted: [] }),
    getMaxPostAgeMs: () => 30 * 86_400_000,
}));
vi.mock("../services/trends/fetchers/index.js", () => ({ runFetcherForSource: mocks.fetcher }));

const WEEK = JSON.stringify(Object.fromEntries(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map((d) => [d, { active: true, from: "00:00", to: "23:59" }])));
// a realistic list: the user's workspace has 28 keywords
const KEYWORDS_28 = [
    "AI SDR", "outbound sales", "sales automation", "cold email", "LinkedIn outreach", "lead generation", "B2B sales", "revops",
    "pipeline", "sales engagement", "account based marketing", "ICP", "demand generation", "sales enablement", "founder led sales",
    "SaaS growth", "customer acquisition", "appointment setting", "sales prospecting", "buyer intent", "sales playbook",
    "go to market", "product led growth", "inbound leads", "sales tech stack", "CRM hygiene", "sales coaching", "pricing strategy",
];

describe.skipIf(!URL_)("One shared keyword list on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any, app: any;
    let SK: any, SKW: any, MERGE: any, CA: any, P: any, FEED: any, AGG: any;
    const jobs: any[] = [];
    const wsIds: string[] = [];
    const USER = "kw-admin";
    const json = (r: any) => JSON.parse(r.body);
    const call = (ws: string, method: string, url: string, body?: any) =>
        app.inject({ method, url, headers: { "x-test-user": USER, "x-workspace-id": ws }, ...(body ? { payload: body } : {}) });

    async function workspace(): Promise<string> {
        const id = randomUUID();
        wsIds.push(id);
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, "kw-" + id.slice(0, 6), USER]);
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'admin', 'api')`, [id, USER]);
        return id;
    }
    async function account(ws: string) {
        const id = randomUUID();
        await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, weekly_connection_limit, weekly_message_limit) VALUES (?, ?, ?, ?, ?, 'Dana', 'active', 70, 70)`, [id, ws, `u-${id}`, `p-${id}`, USER]);
        return id;
    }
    async function feedRow(ws: string, acc: string, keywords: string[] | null, active = 1) {
        const id = randomUUID();
        await execute(
            `INSERT INTO feed_automation_settings (id, workspace_id, is_active, linkedin_account_id, keywords, daily_interaction_limit, interactions_today, schedule_timezone, working_hours, ai_prompt, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 10, 0, 'UTC', ?, 'p', NOW(), NOW())`,
            [id, ws, active, acc, keywords === null ? null : JSON.stringify(keywords), WEEK],
        );
        return id;
    }
    async function monitorRow(ws: string, keywords: string[], over: any = {}) {
        const id = randomUUID();
        await execute(
            `INSERT INTO trend_monitors (id, workspace_id, user_id, name, keywords, sources, fetch_interval_hours, min_signal_score, min_item_count, max_items_per_run, trend_age_limit_hours, enabled, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, '["reddit"]', 12, 50, ?, 50, 72, ?, ?, NOW(3))`,
            [id, ws, USER, over.name ?? "Monitor", JSON.stringify(keywords), over.minItems ?? 1, over.enabled ?? 1, over.createdAt ?? new Date()],
        );
        return id;
    }
    const setupRow = (ws: string, keywords: string[], monitorId: string | null) =>
        execute(`INSERT INTO content_automation_settings (id, workspace_id, keywords, icp, working_hours, schedule_timezone, daily_comment_limit, trend_monitor_id) VALUES (?, ?, ?, '{}', ?, 'UTC', 10, ?)`, [randomUUID(), ws, JSON.stringify(keywords), WEEK, monitorId]);
    const profileKeywords = async (ws: string) => (await query(`SELECT keyword FROM business_keywords WHERE workspace_id = ? ORDER BY position`, [ws])).map((r: any) => r.keyword);
    async function setProfileKeywords(ws: string, list: string[]) {
        await P.commitChange(P.realDb, { workspaceId: ws, userId: USER }, { note: "test seed" }, (tx: any) => P.writeKeywords(tx, ws, list));
    }
    const shared = (ws: string) => SK.getWorkspaceKeywords({ query }, ws);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.BOOKING_TOKEN_SECRET = "realdb-test-secret-realdb-test-secret";
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        SK = await import("../services/shared-keywords.service.js");
        SKW = await import("../services/shared-keywords-write.service.js");
        MERGE = await import("../services/shared-keywords-merge.service.js");
        CA = await import("../services/content-automation.service.js");
        P = await import("../services/business-profile/profile.service.js");
        FEED = await import("../services/feed-auto-account.service.js");
        AGG = await import("../services/trends/aggregation.service.js");
        const Fastify = (await import("fastify")).default;
        app = Fastify();
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "no" } });
            request.auth = { userId: String(u) };
        });
        app.decorate("db", {});
        app.decorate("queues", { actionTrendMonitor: { add: async (...a: any[]) => { jobs.push(a); } } });
        await app.register((await import("../routes/trends/index.js")).default);
        await app.register((await import("../routes/feed-automation-settings/index.js")).default);
        await app.register((await import("../routes/content-automation/index.js")).default);
        await app.ready();
    }, 120_000);
    afterAll(async () => {
        for (const ws of wsIds)
            for (const t of ["generated_posts", "feed_activity", "feed_post_claims", "feed_automation_settings", "trend_monitors", "content_automation_settings", "post_content_configs", "profile_versions", "business_keywords", "business_voices", "business_icp_segments", "business_profiles", "shared_keyword_merge", "linkedin_accounts", "workspace_members", "workspaces"])
                await execute(`DELETE FROM ${t} WHERE ${t === "workspaces" ? "id" : "workspace_id"} = ?`, [ws]).catch(() => {});
        await app?.close();
        await closePool?.();
    });

    // -----------------------------------------------------------------------
    describe("an edit anywhere is the same list", () => {
        it("an edit on the Trends page changes what Feed Automation uses (page and engine), and nothing else", async () => {
            const ws = await workspace();
            const acc = await account(ws);
            const fid = await feedRow(ws, acc, ["stale feed copy"]);
            const mid = await monitorRow(ws, ["stale trends copy"]);
            await setProfileKeywords(ws, ["alpha", "beta"]);

            // the Engagement page shows the shared list (and not the row's own column)
            const before = json(await call(ws, "GET", "/api/v1/feed-automation-settings"));
            expect(JSON.parse(before.data[0].keywords)).toEqual(["alpha", "beta"]);

            jobs.length = 0;
            const res = await call(ws, "POST", "/api/v1/trends/monitors/update", { id: mid, workspace_id: ws, keywords: ["alpha", "beta", "gamma"] });
            expect(res.statusCode).toBe(200);

            expect(await shared(ws)).toEqual(["alpha", "beta", "gamma"]);
            const after = json(await call(ws, "GET", "/api/v1/feed-automation-settings"));
            expect(JSON.parse(after.data[0].keywords)).toEqual(["alpha", "beta", "gamma"]);
            // the engine's read: the same function every run uses
            expect(await shared(ws)).toContain("gamma");
            // no copy was written to the feed row; its other settings are untouched
            const row = await queryOne(`SELECT keywords, daily_interaction_limit, is_active FROM feed_automation_settings WHERE id = ?`, [fid]);
            expect(JSON.parse(row.keywords)).toEqual(["stale feed copy"]);
            expect([Number(row.daily_interaction_limit), Number(row.is_active)]).toEqual([10, 1]);
            // the profile shows who changed it and where
            const v = await query(`SELECT note FROM profile_versions WHERE workspace_id = ? ORDER BY version DESC LIMIT 1`, [ws]);
            expect(v[0].note).toBe("Edited on the Trends page");
        });

        it("an edit on the Engagement page changes what Trends uses (page and engine) and the reverse direction queues a monitor run", async () => {
            const ws = await workspace();
            const acc = await account(ws);
            const fid = await feedRow(ws, acc, ["stale"]);
            const mid = await monitorRow(ws, ["stale trends copy"], { minItems: 99 });
            await setProfileKeywords(ws, ["alpha", "beta"]);
            await setupRow(ws, ["alpha", "beta"], mid);

            jobs.length = 0;
            const res = await call(ws, "PUT", `/api/v1/feed-automation-settings/${fid}`, { keywords: ["alpha", "delta"], workspace_id: ws });
            expect(res.statusCode).toBe(200);
            expect(JSON.parse(json(res).data.keywords)).toEqual(["alpha", "delta"]);

            const list = json(await call(ws, "POST", "/api/v1/trends/monitors/list", { workspace_id: ws }));
            expect(JSON.parse(list.data[0].keywords)).toEqual(["alpha", "delta"]);
            expect(jobs.some((j) => j[0] === "action:trend-monitor-run" && j[1].monitor_id === mid)).toBe(true);

            // the Trends engine uses it: the monitor matches what the shared list says, not its own old column
            mocks.fetcher.mockResolvedValue({
                items: [
                    { source_type: "reddit", external_id: "1", title: "delta launch notes", summary: "", url: "u1", raw_score: 5 },
                    { source_type: "reddit", external_id: "2", title: "stale trends copy again", summary: "", url: "u2", raw_score: 4 },
                ],
            });
            const monitor = await queryOne(`SELECT * FROM trend_monitors WHERE id = ?`, [mid]);
            const run: any = await AGG.runAggregationForMonitor({}, { info() {}, warn() {}, error() {} }, monitor);
            expect(run.matched).toBe(1);
        });

        it("the Feed engine matches a post against the list edited on the Trends page (full run, real database, mocked LinkedIn)", async () => {
            const ws = await workspace();
            const acc = await account(ws);
            const fid = await feedRow(ws, acc, ["unrelated old copy"]);
            const mid = await monitorRow(ws, ["x"]);
            await setProfileKeywords(ws, ["pricing"]);
            const posts = [
                { urn: "urn:li:activity:11", post_id: "11", content: "How we changed our pricing page", likes: 2, comments: 0, shares: 0 },
                { urn: "urn:li:activity:12", post_id: "12", content: "Team offsite photos", likes: 99, comments: 40, shares: 9 },
            ];
            mocks.generate.mockResolvedValue({ generatedText: "Good point" });
            mocks.fetch.mockImplementation(async (url: string) =>
                String(url).includes("/api/v1/linkedin") && !String(url).includes("/posts")
                    ? new Response(JSON.stringify({ data: { data: { feedDashMainFeedByMainFeed: { elements: posts } } } }), { status: 200 })
                    : new Response("{}", { status: 200 }));
            vi.stubGlobal("fetch", mocks.fetch);
            try {
                mocks.generate.mockClear();
                await FEED.runFeedAutoAccountAction({}, { settings_id: fid, workspace_id: ws }, { info() {}, warn() {}, error() {} });
                expect(mocks.generate.mock.calls[0][0].post_content).toContain("pricing page");
                // edit on the Trends page, next run follows
                await call(ws, "POST", "/api/v1/trends/monitors/update", { id: mid, workspace_id: ws, keywords: ["offsite"] });
                await execute(`UPDATE feed_automation_settings SET interactions_today = 0, last_run_date = NULL, commented_posts = NULL WHERE id = ?`, [fid]);
                mocks.generate.mockClear();
                await FEED.runFeedAutoAccountAction({}, { settings_id: fid, workspace_id: ws }, { info() {}, warn() {}, error() {} });
                expect(mocks.generate.mock.calls[0][0].post_content).toContain("Team offsite");
            } finally {
                vi.unstubAllGlobals();
            }
        });

        it("Tag the post author: off by default, saved and returned by the settings API, and a run then posts the comment with a LinkedIn mention", async () => {
            const ws = await workspace();
            const acc = await account(ws);
            const fid = await feedRow(ws, acc, ["x"]);
            await setProfileKeywords(ws, ["pricing"]);
            const get = async () => json(await call(ws, "GET", "/api/v1/feed-automation-settings")).data.find((r: any) => r.id === fid);
            expect((await get()).tag_author).toBe(false);
            expect((await call(ws, "PUT", `/api/v1/feed-automation-settings/${fid}`, { tag_author: true, workspace_id: ws })).statusCode).toBe(200);
            expect((await get()).tag_author).toBe(true);
            expect((await call(ws, "PUT", `/api/v1/feed-automation-settings/${fid}`, { tag_author: "yes", workspace_id: ws })).statusCode).toBe(400);

            const posts = [{ urn: "urn:li:activity:21", post_id: "21", social_id: "urn:li:activity:21", content: "How we changed our pricing page", likes: 2, comments: 0, shares: 0,
                author_name: "DESMOND CLARK", author_urn: "urn:li:fsd_profile:ACoAABcdEfGh1234", profile_url: "https://www.linkedin.com/in/desmond" }];
            mocks.generate.mockResolvedValue({ generatedText: "You highlight how pricing pages lose people." });
            const commentBodies: any[] = [];
            mocks.fetch.mockImplementation(async (url: string, init: any) => {
                const u = String(url);
                if (u.includes("/comments") && init?.method === "POST") { commentBodies.push(JSON.parse(init.body)); return new Response(JSON.stringify({ object: "CommentSent" }), { status: 201 }); }
                return u.includes("/api/v1/linkedin") && !u.includes("/posts")
                    ? new Response(JSON.stringify({ data: { data: { feedDashMainFeedByMainFeed: { elements: posts } } } }), { status: 200 })
                    : new Response("{}", { status: 200 });
            });
            vi.stubGlobal("fetch", mocks.fetch);
            try {
                const out: any = await FEED.runFeedAutoAccountAction({}, { settings_id: fid, workspace_id: ws }, { info() {}, warn() {}, error() {} });
                expect(out.comment_posted).toBe(true);
                expect(commentBodies).toHaveLength(1);
                expect(commentBodies[0]).toMatchObject({ text: "{{0}}, you highlight how pricing pages lose people.", mentions: [{ name: "DESMOND CLARK", profile_id: "ACoAABcdEfGh1234" }] });
                // the activity log shows the comment as people read it
                expect(out.comment_text).toBe("DESMOND CLARK, you highlight how pricing pages lose people.");
            } finally {
                vi.unstubAllGlobals();
            }
        });

        it("one comment per post per workspace: a teammate's post is skipped, two accounts racing get one comment, a failed comment frees the post", async () => {
            const ws = await workspace();
            const accA = await account(ws), accB = await account(ws);
            const fa = await feedRow(ws, accA, ["x"]), fb = await feedRow(ws, accB, ["x"]);
            await setProfileKeywords(ws, ["freight"]);
            const P = { urn: "urn:li:activity:7528835626687778816", post_id: "7528835626687778816", content: "A 1099 freight agent vs a W-2 broker", likes: 22, comments: 20, shares: 0, author_name: "Bob Ripple" };
            const Q = { urn: "urn:li:activity:7528835626687778999", post_id: "7528835626687778999", content: "Freight rates this week", likes: 3, comments: 1, shares: 0, author_name: "Other Person" };
            let feed: any[] = [P];
            let commentStatus = 201;
            const commented: string[] = [];
            mocks.generate.mockResolvedValue({ generatedText: "You highlight the trade-off between salary and freedom." });
            mocks.fetch.mockImplementation(async (url: string, init: any) => {
                const u = String(url);
                if (u.includes("/comments") && init?.method === "POST") {
                    commented.push(u);
                    return new Response(JSON.stringify({ object: "CommentSent" }), { status: commentStatus });
                }
                return u.includes("/api/v1/linkedin") && !u.includes("/posts")
                    ? new Response(JSON.stringify({ data: { data: { feedDashMainFeedByMainFeed: { elements: feed } } } }), { status: 200 })
                    : new Response("{}", { status: 200 });
            });
            vi.stubGlobal("fetch", mocks.fetch);
            const quiet = { info() {}, warn() {}, error() {} };
            const run = (settingsId: string) => FEED.runFeedAutoAccountAction({}, { settings_id: settingsId, workspace_id: ws }, quiet);
            try {
                // 1. two accounts at the same moment, one post: exactly one comment
                const [ra, rb] = await Promise.all([run(fa), run(fb)]);
                expect(commented).toHaveLength(1);
                expect([ra.comment_posted, rb.comment_posted].filter(Boolean)).toHaveLength(1);
                expect([ra, rb].some((r: any) => r.skipped && r.reason === "no_matching_posts")).toBe(true);
                // 2. later, the teammate's run skips the post the other account commented on, and takes another one
                commented.length = 0;
                feed = [P, Q];
                const loser = ra.comment_posted ? fb : fa;
                await execute(`UPDATE feed_automation_settings SET interactions_today = 0, last_run_date = NULL WHERE id = ?`, [loser]);
                const r2: any = await run(loser);
                expect(r2.comment_posted).toBe(true);
                expect(r2.post_author).toBe("Other Person");
                // 3. a comment that is not posted frees the post: nothing is left claimed for it
                const ws2 = await workspace();
                const acc2 = await account(ws2);
                const f2 = await feedRow(ws2, acc2, ["x"]);
                await setProfileKeywords(ws2, ["freight"]);
                feed = [P];
                commentStatus = 500;
                const r3: any = await FEED.runFeedAutoAccountAction({}, { settings_id: f2, workspace_id: ws2 }, quiet);
                expect(r3.comment_posted).toBe(false);
                expect(await query(`SELECT post_key FROM feed_post_claims WHERE workspace_id = ?`, [ws2])).toEqual([]);
                expect((await query(`SELECT post_key FROM feed_post_claims WHERE workspace_id = ?`, [ws])).map((r: any) => r.post_key).sort()).toEqual(["activity:7528835626687778816", "activity:7528835626687778999"]);
            } finally {
                vi.unstubAllGlobals();
            }
        });

        it("Refine applies the instruction to the post itself and saves nothing until the person applies it (2026-11-20)", async () => {
            const ws = await workspace();
            const other = await workspace();
            const post = randomUUID(), scheduled = randomUUID();
            for (const [id, status] of [[post, "review"], [scheduled, "scheduled"]]) {
                await execute(`INSERT INTO generated_posts (id, workspace_id, user_id, content, status, created_at, updated_at) VALUES (?, ?, ?, 'The original post text.', ?, NOW(3), NOW(3))`, [id, ws, USER, status]);
            }
            mocks.revise.mockReset();
            mocks.revise.mockResolvedValue({ ok: true, content: "The shorter post." });
            const res = await call(ws, "POST", `/api/v1/trends/generated/${post}/revise`, { workspace_id: ws, instruction: "Make it shorter" });
            expect(res.statusCode).toBe(200);
            expect(json(res).data.content).toBe("The shorter post.");
            expect(mocks.revise.mock.calls[0][0]).toEqual({ content: "The original post text.", instruction: "Make it shorter" });
            // nothing saved yet, and no "Refinement notes" anywhere
            expect((await query(`SELECT content FROM generated_posts WHERE id = ?`, [post]))[0].content).toBe("The original post text.");
            // the text in the editor wins over the saved one
            await call(ws, "POST", `/api/v1/trends/generated/${post}/revise`, { workspace_id: ws, instruction: "Stronger hook", content: "Edited in the dialog." });
            expect(mocks.revise.mock.calls[1][0].content).toBe("Edited in the dialog.");
            // a scheduled post, another workspace's post, an empty instruction and a model failure are refused
            expect((await call(ws, "POST", `/api/v1/trends/generated/${scheduled}/revise`, { workspace_id: ws, instruction: "Shorter" })).statusCode).toBe(404);
            expect((await call(other, "POST", `/api/v1/trends/generated/${post}/revise`, { workspace_id: other, instruction: "Shorter" })).statusCode).toBe(404);
            expect((await call(ws, "POST", `/api/v1/trends/generated/${post}/revise`, { workspace_id: ws, instruction: "" })).statusCode).toBeGreaterThanOrEqual(400);
            mocks.revise.mockResolvedValueOnce({ ok: false, reason: "model_failed" });
            expect((await call(ws, "POST", `/api/v1/trends/generated/${post}/revise`, { workspace_id: ws, instruction: "Shorter" })).statusCode).toBe(503);
        });

        it("a setup save does not undo an edit made on Trends, and saving the page as loaded keeps it", async () => {
            const ws = await workspace();
            const acc = await account(ws);
            await feedRow(ws, acc, ["x"]);
            const mid = await monitorRow(ws, ["x"]);
            const input = (keywords: string[], over: any = {}) => ({
                keywords, icp: { summary: "", titles: [], industries: [] },
                schedule: { days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00", timezone: "UTC" }, daily_comment_limit: 8, run_until: null, comments_use_voice: true,
                engines: { trends: true, engagement: true },
                voice: { voice_prompt: "plain", voice_tone: "casual", voice_audience: "", forbidden_words: "", post_style: "conversational", post_format: "story" }, ...over,
            });
            const save = (i: any) => CA.saveContentAutomation(P.realDb, { workspaceId: ws, userId: USER, input: i, queues: { actionTrendMonitor: { add: async () => {} } }, log: { warn() {} } });
            await save(input(["alpha", "beta"]));
            expect(await shared(ws)).toEqual(["alpha", "beta"]);

            await call(ws, "POST", "/api/v1/trends/monitors/update", { id: mid, workspace_id: ws, keywords: ["alpha", "beta", "from trends"] });
            // the setup page reloads and shows the edit
            const loaded = await CA.loadContentAutomation(P.realDb, ws);
            expect(loaded.settings.keywords).toEqual(["alpha", "beta", "from trends"]);
            // saving only a schedule change from that loaded state keeps the keywords, on every reader
            await save(input(loaded.settings.keywords, { schedule: { days: [1, 2], from: "08:00", to: "12:00", timezone: "UTC" } }));
            expect(await shared(ws)).toEqual(["alpha", "beta", "from trends"]);
            const feed = json(await call(ws, "GET", "/api/v1/feed-automation-settings"));
            expect(JSON.parse(feed.data[0].keywords)).toEqual(["alpha", "beta", "from trends"]);
            const mons = json(await call(ws, "POST", "/api/v1/trends/monitors/list", { workspace_id: ws }));
            expect(JSON.parse(mons.data[0].keywords)).toEqual(["alpha", "beta", "from trends"]);
            // and the schedule change did reach the feed row (everything else still works)
            const row = await queryOne(`SELECT daily_interaction_limit, schedule_timezone FROM feed_automation_settings WHERE workspace_id = ?`, [ws]);
            expect(Number(row.daily_interaction_limit)).toBe(8);
        });

        it("a Business Profile edit is the same list too (one source), and an empty list stays empty", async () => {
            const ws = await workspace();
            await setProfileKeywords(ws, ["one", "two"]);
            await P.saveSection(P.realDb, { workspaceId: ws, userId: USER, role: "admin" }, "keywords", { data: { keywords: ["one", "three"] } });
            expect(await shared(ws)).toEqual(["one", "three"]);
            await call(ws, "POST", "/api/v1/content-automation/keywords", { workspace_id: ws, keywords: [], source: "engagement" });
            expect(await shared(ws)).toEqual([]);
        });

        it("workspaces are isolated: an edit in one never touches another", async () => {
            const a = await workspace();
            const b = await workspace();
            await setProfileKeywords(a, ["a1"]);
            await setProfileKeywords(b, ["b1", "b2"]);
            const mb = await monitorRow(b, ["b-own"]);
            const r = await call(a, "POST", "/api/v1/content-automation/keywords", { workspace_id: a, keywords: ["a1", "a2"], source: "trends" });
            expect(r.statusCode).toBe(200);
            expect(await shared(a)).toEqual(["a1", "a2"]);
            expect(await shared(b)).toEqual(["b1", "b2"]);
            // a monitor id of another workspace cannot be used to reach the other workspace's list
            const cross = await call(a, "POST", "/api/v1/trends/monitors/update", { id: mb, workspace_id: a, keywords: ["hijack"] });
            expect(await shared(b)).toEqual(["b1", "b2"]);
            expect(cross.statusCode).toBeLessThan(500);
            const own = await queryOne(`SELECT enabled FROM trend_monitors WHERE id = ?`, [mb]);
            expect(Number(own.enabled)).toBe(1);
            // asking for the keywords of a workspace you do not belong to is refused
            const foreign = await app.inject({ method: "POST", url: "/api/v1/content-automation/keywords/get", headers: { "x-test-user": "stranger", "x-workspace-id": b }, payload: { workspace_id: b } });
            expect([401, 403, 404]).toContain(foreign.statusCode);
        });

        it("the keyword endpoint returns the list and who follows it, and enforces the limits", async () => {
            const ws = await workspace();
            const acc = await account(ws);
            await feedRow(ws, acc, null, 0);
            await monitorRow(ws, ["x"], { enabled: 1 });
            await setProfileKeywords(ws, ["k1"]);
            const v = json(await call(ws, "POST", "/api/v1/content-automation/keywords/get", { workspace_id: ws })).data;
            expect(v).toMatchObject({ keywords: ["k1"], max: 300, used_by: { trends: { monitors: 1, running: 1 }, engagement: { accounts: 1, running: 0 } } });
            const tooMany = await call(ws, "POST", "/api/v1/content-automation/keywords", { workspace_id: ws, keywords: Array.from({ length: 301 }, (_, i) => `k${i}`) });
            expect(tooMany.statusCode).toBeGreaterThanOrEqual(400);
            expect(await shared(ws)).toEqual(["k1"]);
        });
    });

    // -----------------------------------------------------------------------
    describe("a missing Trend monitor", () => {
        it("the user's state: setup points at a monitor that is gone and there is none. Loading Trends recreates it (switched OFF, with the shared list) and repairs the pointer", async () => {
            const ws = await workspace();
            const acc = await account(ws);
            await feedRow(ws, acc, KEYWORDS_28);
            await setProfileKeywords(ws, KEYWORDS_28);
            await setupRow(ws, KEYWORDS_28, randomUUID()); // dangling pointer
            const list = json(await call(ws, "POST", "/api/v1/trends/monitors/list", { workspace_id: ws }));
            expect(list.data).toHaveLength(1);
            expect(Number(list.data[0].enabled)).toBe(0);
            expect(JSON.parse(list.data[0].keywords)).toEqual(KEYWORDS_28);
            const ca = await queryOne(`SELECT trend_monitor_id FROM content_automation_settings WHERE workspace_id = ?`, [ws]);
            expect(ca.trend_monitor_id).toBe(list.data[0].id);
            // loading again creates no second one
            const again = json(await call(ws, "POST", "/api/v1/trends/monitors/list", { workspace_id: ws }));
            expect(again.data).toHaveLength(1);
            // the setup page reports it as the managed monitor and the Trends engine is off until a person turns it on
            const state = await CA.loadContentAutomation(P.realDb, ws);
            expect(state.targets.monitor).toMatchObject({ id: list.data[0].id, enabled: false });
            expect(state.settings.engines.trends).toBe(false);
        });

        it("a monitor the person deletes stays deleted (the pointer is cleared with it)", async () => {
            const ws = await workspace();
            await setProfileKeywords(ws, ["a"]);
            const mid = await monitorRow(ws, ["a"]);
            await setupRow(ws, ["a"], mid);
            const del = await call(ws, "POST", "/api/v1/trends/monitors/delete", { id: mid, workspace_id: ws });
            expect(del.statusCode).toBe(200);
            const list = json(await call(ws, "POST", "/api/v1/trends/monitors/list", { workspace_id: ws }));
            expect(list.data).toHaveLength(0);
        });

        it("adopts the workspace's other monitor instead of creating a second one (pickMonitorToManage)", async () => {
            const ws = await workspace();
            await setProfileKeywords(ws, ["a"]);
            const m1 = await monitorRow(ws, ["x"], { enabled: 0, createdAt: new Date(Date.now() - 5000) });
            const m2 = await monitorRow(ws, ["y"], { enabled: 1, createdAt: new Date(Date.now() - 1000) });
            await setupRow(ws, ["a"], randomUUID());
            const list = json(await call(ws, "POST", "/api/v1/trends/monitors/list", { workspace_id: ws }));
            expect(list.data).toHaveLength(2);
            const ca = await queryOne(`SELECT trend_monitor_id FROM content_automation_settings WHERE workspace_id = ?`, [ws]);
            expect(ca.trend_monitor_id).toBe(m2);
            expect([m1, m2]).toContain(ca.trend_monitor_id);
        });

        it("creating a monitor from the Trends page with no keywords anywhere is refused with a clear message, and with keywords it fills the shared list", async () => {
            const ws = await workspace();
            const body = { workspace_id: ws, name: "Mine", sources: [], enabled: false };
            const refused = await call(ws, "POST", "/api/v1/trends/monitors", body);
            expect(refused.statusCode).toBe(400);
            expect(json(refused).error.code).toBe("no_keywords");
            const ok = await call(ws, "POST", "/api/v1/trends/monitors", { ...body, keywords: ["first", "list"] });
            expect(ok.statusCode).toBe(201);
            expect(await shared(ws)).toEqual(["first", "list"]);
        });
    });

    // -----------------------------------------------------------------------
    describe("the one-time merge", () => {
        const lines: string[] = [];
        const say = (s: string) => lines.push(s);
        afterAll(() => {
            if (process.env.SHARED_KEYWORDS_REPORT) writeFileSync(process.env.SHARED_KEYWORDS_REPORT, lines.join("\n") + "\n");
        });
        const snapshotOfColumns = async (ws: string) => ({
            feed: (await query(`SELECT id, keywords FROM feed_automation_settings WHERE workspace_id = ? ORDER BY id`, [ws])).map((r: any) => [r.id, r.keywords]),
            mon: (await query(`SELECT id, keywords FROM trend_monitors WHERE workspace_id = ? ORDER BY id`, [ws])).map((r: any) => [r.id, r.keywords]),
            setup: (await query(`SELECT keywords FROM content_automation_settings WHERE workspace_id = ?`, [ws])).map((r: any) => r.keywords),
        });

        it("on realistic data: nobody loses a keyword, the old columns are untouched, the second run changes nothing", async () => {
            // W1: the user's workspace today: setup 28, active feed row 28, an old inactive feed row 0, NO monitor
            const w1 = await workspace();
            const a1 = await account(w1);
            await feedRow(w1, a1, KEYWORDS_28, 1);
            await feedRow(w1, a1, [], 0);
            await setProfileKeywords(w1, KEYWORDS_28);
            await setupRow(w1, KEYWORDS_28, randomUUID());
            // W2: lists drifted apart: profile 3, feed row 5 (2 new, one with other casing), monitor 4 (2 new)
            const w2 = await workspace();
            const a2 = await account(w2);
            await setProfileKeywords(w2, ["AI SDR", "outbound", "revops"]);
            await feedRow(w2, a2, ["ai sdr", "Cold Email", "  pricing   page ", "revops", "outbound"]);
            await monitorRow(w2, ["REVOPS", "market maps", "cold email", "G2 reviews"]);
            // W3: nothing in the profile, the setup row holds the list, the monitor adds one
            const w3 = await workspace();
            await setupRow(w3, ["from setup 1", "from setup 2"], null);
            await monitorRow(w3, ["from monitor"]);
            // W4: overflow: the shared list is 298 long, a feed row and a monitor add 5 distinct ones
            const w4 = await workspace();
            const a4 = await account(w4);
            const big = Array.from({ length: 298 }, (_, i) => `shared ${i}`);
            await setProfileKeywords(w4, big);
            await feedRow(w4, a4, ["shared 5", "feed new 1", "feed new 2", "feed new 3"]);
            await monitorRow(w4, ["monitor new 1", "feed new 3", "monitor new 2"]);
            // W5: already consistent, nothing to add
            const w5 = await workspace();
            const a5 = await account(w5);
            await setProfileKeywords(w5, ["same 1", "same 2"]);
            await feedRow(w5, a5, ["same 2", "same 1"]);
            // W6: has a monitor with keywords but belongs to the foreign test run: must stay untouched when limited to others
            const w6 = await workspace();
            await setProfileKeywords(w6, ["w6 keep"]);
            const m6 = await monitorRow(w6, ["w6 extra"]);

            const mine = [w1, w2, w3, w4, w5];
            const colsBefore = Object.fromEntries(await Promise.all(mine.map(async (w) => [w, await snapshotOfColumns(w)])));
            const versionsBefore = Object.fromEntries(await Promise.all(mine.map(async (w) => [w, (await query(`SELECT COUNT(*) AS n FROM profile_versions WHERE workspace_id = ?`, [w]))[0].n])));

            const planOf = async () => {
                const out: any[] = [];
                for (const w of mine) out.push(...(await MERGE.planKeywordMerge(P.realDb, { workspaceId: w })));
                return out;
            };
            // dry run writes nothing
            const plans = await planOf();
            expect(await profileKeywords(w2)).toEqual(["AI SDR", "outbound", "revops"]);
            expect((await query(`SELECT COUNT(*) AS n FROM shared_keyword_merge WHERE workspace_id IN (?)`, [mine]))[0].n).toBe(0);

            say("workspace | shared before | from | added | overflow | result");
            for (const p of plans) say(`${p.workspace_id.slice(0, 8)} | ${p.before.length} | ${p.base_from} | ${p.added.length} ${JSON.stringify(p.from_source)} | ${p.overflow.length} | ${p.after.length}`);

            const first = await MERGE.applyKeywordMerge(P.realDb, plans);
            say(`first apply: ${JSON.stringify(first)}`);
            expect(first).toEqual({ merged: 3, recorded: 2, skipped: 0 });

            // W1: nothing to add, so nothing changed (the user's workspace keeps its 28)
            expect(await profileKeywords(w1)).toEqual(KEYWORDS_28);
            // W2: shared list first, then feed extras in order, then monitor extras
            expect(await profileKeywords(w2)).toEqual(["AI SDR", "outbound", "revops", "Cold Email", "pricing page", "market maps", "G2 reviews"]);
            // W3: the setup row's list moves into the profile, plus the monitor's
            expect(await profileKeywords(w3)).toEqual(["from setup 1", "from setup 2", "from monitor"]);
            // W4: capped at 300, the rest is reported (and stored), never dropped silently
            const w4List = await profileKeywords(w4);
            expect(w4List).toHaveLength(300);
            expect(w4List.slice(0, 298)).toEqual(big);
            expect(w4List.slice(298)).toEqual(["feed new 1", "feed new 2"]);
            const rep4 = await queryOne(`SELECT * FROM shared_keyword_merge WHERE workspace_id = ?`, [w4]);
            expect(JSON.parse(rep4.overflow)).toEqual([{ keyword: "feed new 3", source: "Feed automation" }, { keyword: "monitor new 1", source: "Trends" }, { keyword: "monitor new 2", source: "Trends" }]);
            expect([rep4.before_count, rep4.added_count, rep4.overflow_count]).toEqual([298, 2, 3]);
            say(`W4 overflow stored: ${rep4.overflow}`);
            // W5 recorded as looked at, with nothing added
            expect(await profileKeywords(w5)).toEqual(["same 1", "same 2"]);
            expect((await queryOne(`SELECT added_count FROM shared_keyword_merge WHERE workspace_id = ?`, [w5])).added_count).toBe(0);
            // W6 was not in this run
            expect(await profileKeywords(w6)).toEqual(["w6 keep"]);
            expect((await queryOne(`SELECT keywords FROM trend_monitors WHERE id = ?`, [m6])).keywords).toBe('["w6 extra"]');

            // NOTHING LOST: every normalised keyword that was on any source is in the shared list or in the stored overflow
            for (const w of mine) {
                const have = new Set([...(await profileKeywords(w)), ...JSON.parse((await queryOne(`SELECT overflow FROM shared_keyword_merge WHERE workspace_id = ?`, [w])).overflow).map((o: any) => o.keyword)].map((k: string) => k.toLowerCase()));
                const cols = colsBefore[w];
                const sources = [...cols.feed.map((f: any) => f[1]), ...cols.mon.map((m: any) => m[1]), ...cols.setup];
                for (const raw of sources) for (const k of parseKeywordsColumn(raw)) expect(have.has(k.toLowerCase())).toBe(true);
            }
            // the old columns are exactly as they were (kept, not dropped)
            for (const w of mine) expect(await snapshotOfColumns(w)).toEqual(colsBefore[w]);
            // the profile history says what happened and who did it
            const note = await queryOne(`SELECT note, created_by FROM profile_versions WHERE workspace_id = ? ORDER BY version DESC LIMIT 1`, [w2]);
            expect(note).toMatchObject({ note: MERGE.MERGE_NOTE, created_by: MERGE.SYSTEM_USER });

            // IDEMPOTENT: a second run skips every merged workspace and changes nothing (also not the versions)
            const versionsMid = Object.fromEntries(await Promise.all(mine.map(async (w) => [w, (await query(`SELECT COUNT(*) AS n FROM profile_versions WHERE workspace_id = ?`, [w]))[0].n])));
            const again = await planOf();
            expect(again.every((p: any) => p.already_merged)).toBe(true);
            expect(await MERGE.applyKeywordMerge(P.realDb, again)).toEqual({ merged: 0, recorded: 0, skipped: 5 });
            for (const w of mine) expect((await query(`SELECT COUNT(*) AS n FROM profile_versions WHERE workspace_id = ?`, [w]))[0].n).toBe(versionsMid[w]);
            expect(await profileKeywords(w2)).toHaveLength(7);
            say(`second apply: skipped 5, versions unchanged (${JSON.stringify(versionsBefore)} -> ${JSON.stringify(versionsMid)})`);

            // a keyword the person removes afterwards is NOT brought back by a re-run (the old column still holds it)
            await SKW.setWorkspaceKeywords(P.realDb, { workspaceId: w2, userId: USER }, ["AI SDR", "outbound", "revops"], { note: "removed" });
            await MERGE.applyKeywordMerge(P.realDb, await planOf());
            expect(await profileKeywords(w2)).toEqual(["AI SDR", "outbound", "revops"]);

            // after the merge every reader sees the merged list: Feed page, Trends page, setup page
            const feedList = json(await call(w3, "GET", "/api/v1/feed-automation-settings"));
            expect(feedList.data).toEqual([]);
            const mons = json(await call(w3, "POST", "/api/v1/trends/monitors/list", { workspace_id: w3 }));
            expect(JSON.parse(mons.data[0].keywords)).toEqual(["from setup 1", "from setup 2", "from monitor"]);
            expect((await CA.loadContentAutomation(P.realDb, w3)).settings.keywords).toEqual(["from setup 1", "from setup 2", "from monitor"]);
        });

        it("the merge is a no-op outside the lists: a workspace without any per-engine keywords is not listed at all", async () => {
            const ws = await workspace();
            await setProfileKeywords(ws, ["only profile"]);
            const plans = await MERGE.planKeywordMerge(P.realDb);
            expect(plans.some((p: any) => p.workspace_id === ws)).toBe(false);
        });
    });
});
