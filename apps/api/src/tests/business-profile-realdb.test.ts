/**
 * Real-database checks for the Business Profile (migration 67): the idempotent backfill from the Content Automation setup, revisions and 409s, roles,
 * tenancy (a foreign and a missing id are the same 404), segments (one primary, at most 12, reorder), personal voices and the per-sender voice the bot reads,
 * versions and restore, the write-through in BOTH directions with the engines that read the legacy columns (trend monitor, feed engagement, post
 * generation), the agent tools (proposal with a diff, confirm, stale, undo), the HTTP routes with the real workspace guard, meeting type segments and the
 * segment-aware meeting type choice, and the sandbox showing which profile fields were used.
 *
 * Run with TZ=UTC. Skipped unless BUSINESS_PROFILE_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied (baseline 27,
 * file 28 by hand, then 29 to 67). It writes rows into workspaces named bp-ws-a, bp-ws-b and bp-ws-bf: never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.BUSINESS_PROFILE_TEST_DATABASE_URL;

describe.skipIf(!URL_)("Business Profile on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let SK: any, P: any, SYNC: any, CA: any, TIER: any, MT: any, CAP: any, PORT: any, SUITE: any, TOOLS: any, CFG: any, SANDBOX: any, LIB: any;
    const WS = "bp-ws-a";
    const WS2 = "bp-ws-b";
    const WSF = "bp-ws-bf";
    const ctx = (role: string, userId: string, ws = WS) => ({ workspaceId: ws, userId, role, log: { warn() {}, info() {} }, queues: { actionTrendMonitor: { add: async (...a: any[]) => void jobs.push(a) } } });
    const jobs: any[] = [];
    const admin = ctx("admin", "bp-admin");
    const owner = ctx("owner", "bp-owner");
    const memberA = ctx("member", "bp-member-a");
    const memberB = ctx("member", "bp-member-b");
    const viewer = ctx("viewer", "bp-viewer");
    const admin2 = ctx("admin", "bp-admin2", WS2);
    const rejects = async (p: Promise<any>, status: number, code?: string) => {
        const err: any = await p.then(() => null, (e: any) => e);
        expect(err, "expected an error").not.toBeNull();
        expect(err.status).toBe(status);
        if (code) expect(err.code).toBe(code);
        return err;
    };
    const wipe = async (ws: string) => {
        for (const t of ["profile_versions", "business_keywords", "business_voices", "business_icp_segments", "business_profiles", "content_automation_settings", "post_content_configs", "trend_monitors", "feed_automation_settings", "linkedin_accounts", "meeting_types", "bot_configs", "agent_actions", "bot_config_versions"])
            await execute(`DELETE FROM ${t} WHERE workspace_id = ?`, [ws]).catch(() => undefined);
    };
    const baseInput = (over: any = {}) => ({
        keywords: ["AI SDR", "outbound"],
        icp: { summary: "Heads of sales", titles: ["VP Sales"], industries: ["SaaS"] },
        schedule: { days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00", timezone: "UTC" },
        daily_comment_limit: 8, run_until: null, comments_use_voice: true, engines: { trends: false, engagement: false },
        voice: { voice_prompt: "Dry and specific", voice_tone: "casual", voice_audience: "founders", forbidden_words: "synergy, leverage", post_style: "storytelling", post_format: "story" },
        ...over,
    });

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.BOOKING_TOKEN_SECRET = "realdb-test-secret-realdb-test-secret";
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        P = await import("../services/business-profile/profile.service.js");
        SYNC = await import("../services/business-profile/legacy-sync.js");
        CA = await import("../services/content-automation.service.js");
        SK = await import("../services/shared-keywords.service.js");
        TIER = await import("../services/bot/profile-tier.js");
        MT = await import("../services/booking/meeting-types.service.js");
        CAP = await import("../services/bot/scheduling/capability.js");
        PORT = await import("../services/bot/scheduling/port.service.js");
        SUITE = await import("../services/agent/suite/index.js");
        TOOLS = await import("../services/agent/suite/tools-profile.js");
        CFG = await import("../services/bot/config.service.js");
        SANDBOX = await import("../services/bot/sandbox.service.js");
        LIB = await import("../lib/bot-config.js");
        for (const [id, owner_] of [[WS, "bp-owner"], [WS2, "bp-admin2"], [WSF, "bp-owner"]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner_]);
        for (const [ws, u, role] of [[WS, "bp-owner", "owner"], [WS, "bp-admin", "admin"], [WS, "bp-member-a", "member"], [WS, "bp-member-b", "member"], [WS, "bp-viewer", "viewer"], [WS2, "bp-admin2", "admin"]]) {
            await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
        }
        for (const ws of [WS, WS2, WSF]) await wipe(ws);
    });
    afterAll(async () => {
        await closePool?.();
    });

    // ---------------------------------------------------------------------------------------------------------------
    describe("migration 67 backfill", () => {
        it("fills a profile, the primary segment, the keywords and the default voice from the content setup, and a second run changes nothing", async () => {
            await wipe(WSF);
            await execute(
                `INSERT INTO content_automation_settings (id, workspace_id, keywords, icp, working_hours, schedule_timezone, daily_comment_limit) VALUES (?, ?, ?, ?, '{}', 'UTC', 10)`,
                [randomUUID(), WSF, JSON.stringify(["AI SDR", "Outbound Sales"]), JSON.stringify({ summary: "Heads of sales at SaaS", titles: ["VP Sales", "Founder"], industries: ["SaaS"] })],
            );
            await execute(
                `INSERT INTO post_content_configs (id, workspace_id, user_id, name, is_active, voice_prompt, voice_tone, voice_audience, forbidden_words, post_style) VALUES (?, ?, 'u1', 'default', 1, 'Dry and specific', 'casual', 'B2B founders', ?, 'storytelling')`,
                [randomUUID(), WSF, 'synergy, leverage, "quoted"'],
            );
            const sql = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../infra/database/67-business-profile.sql"), "utf8");
            const mysql = (await import("mysql2/promise")).default;
            const conn = await mysql.createConnection({ uri: URL_!, multipleStatements: true });
            const snapshot = async () => ({
                profiles: await query(`SELECT workspace_id, revision FROM business_profiles WHERE workspace_id = ?`, [WSF]),
                segments: await query(`SELECT name, is_primary, summary, titles, industries FROM business_icp_segments WHERE workspace_id = ?`, [WSF]),
                keywords: await query(`SELECT keyword, position FROM business_keywords WHERE workspace_id = ? ORDER BY position`, [WSF]),
                voices: await query(`SELECT user_id, voice_prompt, tone, post_style, audience, forbidden_words FROM business_voices WHERE workspace_id = ?`, [WSF]),
            });
            try {
                await conn.query(sql);
                const first = await snapshot();
                await conn.query(sql);
                await conn.query(sql);
                expect(await snapshot()).toEqual(first);
                expect(first.profiles).toHaveLength(1);
                expect(first.segments).toHaveLength(1);
                expect(first.segments[0]).toMatchObject({ name: "Primary", is_primary: 1, summary: "Heads of sales at SaaS" });
                expect(JSON.parse(first.segments[0].titles)).toEqual(["VP Sales", "Founder"]);
                expect(first.keywords.map((k: any) => k.keyword)).toEqual(["AI SDR", "Outbound Sales"]);
                expect(first.voices).toHaveLength(1);
                expect(first.voices[0]).toMatchObject({ user_id: null, tone: "casual", post_style: "storytelling" });
                expect(JSON.parse(first.voices[0].forbidden_words).map((w: string) => w.trim())).toEqual(["synergy", "leverage", '"quoted"']);
                // a later edit is not undone by a re-run: deleting a keyword and running the migration again keeps it deleted
                await execute(`DELETE FROM business_keywords WHERE workspace_id = ? AND keyword = 'AI SDR'`, [WSF]);
                await conn.query(sql);
                expect((await snapshot()).keywords.map((k: any) => k.keyword)).toEqual(["Outbound Sales"]);
            } finally {
                await conn.end();
            }
            // the Content Automation page shows exactly what was backfilled, and nothing is lost
            const state = await CA.loadContentAutomation({ query, queryOne, execute }, WSF);
            expect(state.settings.icp).toEqual({ summary: "Heads of sales at SaaS", titles: ["VP Sales", "Founder"], industries: ["SaaS"] });
            expect(state.voice.voice_prompt).toBe("Dry and specific");
            expect(state.voice.forbidden_words.split(",").map((w: string) => w.trim())).toEqual(["synergy", "leverage", '"quoted"']);
        });
    });

    // ---------------------------------------------------------------------------------------------------------------
    describe("view, sections, revisions, roles", () => {
        it("a workspace with nothing says empty, and offers the content setup note only when there is one", async () => {
            await wipe(WS);
            const v = await P.getProfileView(P.realDb, admin);
            expect(v).toMatchObject({ exists: false, empty: true, revision: 0, content_setup_available: false });
            expect(v.consumers.map((c: any) => c.id)).toEqual(["content_automation", "reply_bot", "booking_bot", "lead_finding", "copilot"]);
            expect(v.permissions).toMatchObject({ can_edit_profile: true });
            expect((await P.getProfileView(P.realDb, viewer)).permissions).toMatchObject({ can_edit_profile: false, can_edit_own_voice: false });
            expect((await P.getProfileView(P.realDb, memberA)).permissions).toMatchObject({ can_edit_profile: false, can_edit_own_voice: true });
            await execute(`INSERT INTO post_content_configs (id, workspace_id, user_id, name, is_active, voice_prompt) VALUES (?, ?, 'u', 'default', 1, 'x')`, [randomUUID(), WS]);
            expect((await P.getProfileView(P.realDb, admin)).content_setup_available).toBe(true);
            await execute(`DELETE FROM post_content_configs WHERE workspace_id = ?`, [WS]);
        });

        it("a save bumps the revision, writes an immutable version with who and the note, and a no-op writes nothing", async () => {
            const a = await P.saveSection(P.realDb, admin, "company", { data: { what_we_do: "We build outbound tools", proof_points: ["200 customers", "200 customers", "SOC 2"] }, note: "first pass" });
            expect(a).toMatchObject({ changed: true, revision: 2 });
            expect(a.diff.map((d: any) => d.path).sort()).toEqual(["profile.proof_points", "profile.what_we_do"]);
            const v = await P.getProfileView(P.realDb, viewer);
            expect(v.profile.proof_points).toEqual(["200 customers", "SOC 2"]);
            const same = await P.saveSection(P.realDb, admin, "company", { data: { what_we_do: "We build outbound tools" }, revision: 2 });
            expect(same).toMatchObject({ changed: false, revision: 2, version: null });
            const versions = await P.listVersions(P.realDb, viewer);
            expect(versions).toHaveLength(1);
            expect(versions[0]).toMatchObject({ version: 2, note: "first pass", created_by: "bp-admin" });
            const row = await queryOne(`SELECT snapshot FROM profile_versions WHERE workspace_id = ? AND version = 2`, [WS]);
            expect(JSON.parse(row.snapshot).profile.what_we_do).toBe("We build outbound tools");
        });

        it("a stale revision is a 409 and nothing is written; a current one wins", async () => {
            const err = await rejects(P.saveSection(P.realDb, owner, "how_we_sell", { data: { how_we_sell: "Discovery call, then a pilot" }, revision: 1 }), 409, "conflict");
            expect(err.data.current_revision).toBe(2);
            expect((await P.getProfileView(P.realDb, owner)).profile.how_we_sell).toBe("");
            const ok = await P.saveSection(P.realDb, owner, "how_we_sell", { data: { how_we_sell: "Discovery call, then a pilot", meetings_good_fit_only: false }, revision: 2 });
            expect(ok.revision).toBe(3);
        });

        it("two saves with the same revision: exactly one wins", async () => {
            const rev = (await P.getProfileView(P.realDb, admin)).revision;
            const results = await Promise.allSettled([
                P.saveSection(P.realDb, admin, "company", { data: { what_we_sell: "Software A" }, revision: rev }),
                P.saveSection(P.realDb, owner, "company", { data: { what_we_sell: "Software B" }, revision: rev }),
            ]);
            expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
            const lost: any = results.find((r) => r.status === "rejected");
            expect(lost.reason.status).toBe(409);
            expect((await P.getProfileView(P.realDb, admin)).revision).toBe(rev + 1);
        });

        it("only admins and owners edit the profile; members and viewers get 403 and nothing changes", async () => {
            const before = (await P.getProfileView(P.realDb, admin)).revision;
            for (const who of [memberA, viewer]) {
                await rejects(P.saveSection(P.realDb, who, "company", { data: { what_we_do: "hacked" } }), 403, "forbidden");
                await rejects(P.createSegment(P.realDb, who, { name: "x" }), 403);
                await rejects(P.saveVoice(P.realDb, who, { scope: "workspace", voice_prompt: "x" }), 403);
                await rejects(P.restoreVersion(P.realDb, who, 2), 403);
            }
            expect((await P.getProfileView(P.realDb, admin)).revision).toBe(before);
            await rejects(P.saveSection(P.realDb, admin, "nope", { data: {} }), 404);
            const bad = await rejects(P.saveSection(P.realDb, admin, "company", { data: { what_we_do: "x".repeat(2001) } }), 400);
            expect(bad.violations[0].field).toBe("what_we_do");
        });

        it("another workspace never sees these rows", async () => {
            const v = await P.getProfileView(P.realDb, admin2);
            expect(v).toMatchObject({ exists: false, empty: true });
            expect(v.profile.what_we_do).toBe("");
            expect(await P.listVersions(P.realDb, admin2)).toEqual([]);
            await rejects(P.getVersion(P.realDb, admin2, 2), 404);
        });
    });

    // ---------------------------------------------------------------------------------------------------------------
    describe("segments", () => {
        let primary: string, second: string;
        it("the first segment is primary; a second is not; making it primary moves the flag (never two)", async () => {
            primary = (await P.createSegment(P.realDb, admin, { name: "Enterprise", titles: ["VP Sales"], industries: ["Software"] })).id;
            second = (await P.createSegment(P.realDb, admin, { name: "Agency", titles: ["Agency Owner"] })).id;
            let segs = (await P.getProfileView(P.realDb, viewer)).segments;
            expect(segs.map((s: any) => [s.name, s.is_primary])).toEqual([["Enterprise", true], ["Agency", false]]);
            await P.updateSegment(P.realDb, admin, second, { is_primary: true });
            segs = (await P.getProfileView(P.realDb, viewer)).segments;
            expect(segs.filter((s: any) => s.is_primary).map((s: any) => s.name)).toEqual(["Agency"]);
            await rejects(P.updateSegment(P.realDb, admin, second, { is_primary: false }), 400);
            expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM business_icp_segments WHERE workspace_id = ? AND is_primary = 1`, [WS])).n)).toBe(1);
        });
        it("fields are normalised, a segment can be reordered, and the order is kept", async () => {
            await P.updateSegment(P.realDb, admin, primary, { titles: ["  VP  Sales ", "vp sales", "CRO"], pains: ["slow outbound"], angle: "Predictable pipeline", regions: ["DACH"], company_sizes: ["200-1000"], exclusions: ["Intern"] });
            const s = (await P.getProfileView(P.realDb, viewer)).segments.find((x: any) => x.id === primary);
            expect(s).toMatchObject({ titles: ["VP Sales", "CRO"], angle: "Predictable pipeline", regions: ["DACH"], company_sizes: ["200-1000"], exclusions: ["Intern"] });
            await P.reorderSegments(P.realDb, admin, { ids: [second, primary] });
            expect((await P.getProfileView(P.realDb, viewer)).segments.map((x: any) => x.id)).toEqual([second, primary]);
            await rejects(P.reorderSegments(P.realDb, admin, { ids: [second] }), 400);
            await rejects(P.reorderSegments(P.realDb, admin, { ids: [second, "not-mine"] }), 404);
        });
        it("a foreign or missing segment id is the same 404 for update, delete and reads", async () => {
            const other = (await P.createSegment(P.realDb, admin2, { name: "Theirs" })).id;
            const a = await rejects(P.updateSegment(P.realDb, admin, other, { name: "stolen" }), 404);
            const b = await rejects(P.updateSegment(P.realDb, admin, randomUUID(), { name: "x" }), 404);
            expect(a.message).toBe(b.message);
            await rejects(P.deleteSegment(P.realDb, admin, other), 404);
            expect((await P.getProfileView(P.realDb, admin2)).segments.map((x: any) => x.name)).toEqual(["Theirs"]);
            await rejects(P.effectiveProfile(P.realDb, admin, { for: "booking", segment: other }), 404);
        });
        it("deleting the primary promotes the first remaining one", async () => {
            await P.deleteSegment(P.realDb, admin, second);
            const segs = (await P.getProfileView(P.realDb, viewer)).segments;
            expect(segs).toHaveLength(1);
            expect(segs[0]).toMatchObject({ id: primary, is_primary: true });
        });
        it("at most 12 segments", async () => {
            for (let i = 0; i < 11; i++) await P.createSegment(P.realDb, admin, { name: `S${i}` });
            const err = await rejects(P.createSegment(P.realDb, admin, { name: "13th" }), 400);
            expect(err.message).toMatch(/at most 12/);
            const segs = (await P.getProfileView(P.realDb, viewer)).segments;
            expect(segs).toHaveLength(12);
            for (const s of segs.filter((x: any) => x.id !== primary)) await P.deleteSegment(P.realDb, admin, s.id);
        });
    });

    // ---------------------------------------------------------------------------------------------------------------
    describe("voices: personal, workspace default, and the one the bot reads", () => {
        it("a member edits their own voice (no revision bump, no version); only admins edit the workspace default", async () => {
            const before = (await P.getProfileView(P.realDb, admin)).revision;
            await P.saveVoice(P.realDb, admin, { scope: "workspace", voice_prompt: "Warm and plain", tone: "friendly", audience: "founders", forbidden_words: ["synergy"] });
            const afterDefault = (await P.getProfileView(P.realDb, admin)).revision;
            expect(afterDefault).toBe(before + 1);
            await P.saveVoice(P.realDb, memberA, { scope: "mine", voice_prompt: "Dry and specific", tone: "casual", forbidden_words: ["leverage"] });
            await P.saveVoice(P.realDb, memberB, { scope: "mine", voice_prompt: "Chatty and curious", tone: "bold" });
            expect((await P.getProfileView(P.realDb, admin)).revision).toBe(afterDefault);
            const a = await P.getProfileView(P.realDb, memberA);
            expect(a.voice.mine.voice_prompt).toBe("Dry and specific");
            expect(a.voice.workspace_default.voice_prompt).toBe("Warm and plain");
            expect(a.voice.mine_inherits).toBe(false);
            // a member never sees another member's voice
            expect((await P.getProfileView(P.realDb, viewer)).voice.mine).toBeNull();
            await rejects(P.saveVoice(P.realDb, viewer, { scope: "mine", voice_prompt: "x" }), 403);
            await rejects(P.saveVoice(P.realDb, memberA, { scope: "workspace", voice_prompt: "x" }), 403);
        });
        it("the reply bot reads the SENDER's row: member A and member B get different voices; a third falls back to the default; avoid lists add up", async () => {
            const a = await TIER.loadProfileTier(WS, "bp-member-a");
            const b = await TIER.loadProfileTier(WS, "bp-member-b");
            const c = await TIER.loadProfileTier(WS, "bp-viewer");
            const none = await TIER.loadProfileTier(WS, null);
            expect(a.voice).toMatchObject({ from: "sender", user_id: "bp-member-a" });
            expect(a.voice.row.prompt).toBe("Dry and specific");
            expect(b.voice.row.prompt).toBe("Chatty and curious");
            expect(a.voice.row.prompt).not.toBe(b.voice.row.prompt);
            expect(a.voice.row.forbidden_words.sort()).toEqual(["leverage", "synergy"]);
            expect(b.voice.row.forbidden_words).toEqual(["synergy"]);
            expect(c.voice).toMatchObject({ from: "workspace_default" });
            expect(c.voice.row.prompt).toBe("Warm and plain");
            expect(none.voice.from).toBe("workspace_default");
            const voice = await (await import("../services/bot/voice.service.js")).loadOwnerVoice(WS, "bp-member-a");
            expect(voice).toMatchObject({ prompt: "Dry and specific", tone: "casual" });
            const status = await (await import("../services/bot/voice.service.js")).ownerVoiceStatus(WS);
            expect(status).toEqual({ imported: true, style: true });
        });
        it("removing your own voice returns you to the default", async () => {
            await P.deleteMyVoice(P.realDb, memberB);
            expect((await TIER.loadProfileTier(WS, "bp-member-b")).voice.from).toBe("workspace_default");
        });
        it("no voice anywhere keeps 'no voice imported yet'; a legacy voice is still read before migration data exists", async () => {
            await wipe(WS2);
            expect((await TIER.loadProfileTier(WS2, "x")).voice).toMatchObject({ row: null, from: "none" });
            expect(await (await import("../services/bot/voice.service.js")).loadOwnerVoice(WS2)).toBeNull();
            await execute(`INSERT INTO post_content_configs (id, workspace_id, user_id, name, is_active, voice_prompt, voice_tone) VALUES (?, ?, 'u', 'default', 1, 'Legacy voice', 'bold')`, [randomUUID(), WS2]);
            const t = await TIER.loadProfileTier(WS2, "x");
            expect(t.voice).toMatchObject({ from: "legacy" });
            expect(t.voice.row.prompt).toBe("Legacy voice");
            await wipe(WS2);
        });
    });

    // ---------------------------------------------------------------------------------------------------------------
    describe("versions", () => {
        it("lists, reads and restores a version (admins only), and the restore is itself a new version", async () => {
            const list = await P.listVersions(P.realDb, viewer);
            expect(list.length).toBeGreaterThan(3);
            expect(list.map((v: any) => v.version)).toEqual([...list.map((v: any) => v.version)].sort((x: number, y: number) => y - x));
            const v2 = await P.getVersion(P.realDb, viewer, 2);
            expect(v2.snapshot.profile.what_we_do).toBe("We build outbound tools");
            await rejects(P.getVersion(P.realDb, viewer, 9999), 404);
            const rev = (await P.getProfileView(P.realDb, admin)).revision;
            const out = await P.restoreVersion(P.realDb, admin, 2);
            expect(out.revision).toBe(rev + 1);
            const now = await P.getProfileView(P.realDb, admin);
            expect(now.profile.how_we_sell).toBe("");
            expect(now.profile.what_we_do).toBe("We build outbound tools");
            expect(now.segments).toEqual([]);
            expect((await P.listVersions(P.realDb, admin))[0].note).toBe("Restored version 2");
            await rejects(P.restoreVersion(P.realDb, admin, 2, { revision: 1 }), 409);
        });
    });

    // ---------------------------------------------------------------------------------------------------------------
    describe("write-through with Content Automation, both directions", () => {
        const db = () => P.realDb;
        beforeAll(async () => {
            await wipe(WS);
            await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status) VALUES (?, ?, 'acc-1', 'prov-1', 'bp-admin', 'Dana', 'active')`, [randomUUID(), WS]);
        });
        it("a Content Automation save writes keywords, ICP and voice into the profile and the profile holds exactly what the engines hold", async () => {
            const { state } = await CA.saveContentAutomation(db(), { workspaceId: WS, userId: "bp-admin", input: baseInput({ engines: { trends: true, engagement: true } }), queues: ctx("admin", "x").queues, log: { warn() {} } });
            expect(state.exists).toBe(true);
            const p = await P.loadProfile(P.realDb, WS);
            expect(p.keywords).toEqual(["AI SDR", "outbound"]);
            expect(p.segments).toHaveLength(1);
            expect(p.segments[0]).toMatchObject({ name: "Primary", is_primary: true, summary: "Heads of sales", titles: ["VP Sales"], industries: ["SaaS"] });
            expect(p.default_voice).toMatchObject({ voice_prompt: "Dry and specific", tone: "casual", post_style: "storytelling", audience: "founders", forbidden_words: ["synergy", "leverage"] });
            // the engines that read the legacy columns see the same values
            const monitor = await queryOne(`SELECT keywords, enabled FROM trend_monitors WHERE workspace_id = ?`, [WS]);
            expect(JSON.parse(monitor.keywords)).toEqual(p.keywords);
            const feed = await queryOne(`SELECT keywords, ai_prompt FROM feed_automation_settings WHERE workspace_id = ?`, [WS]);
            expect(JSON.parse(feed.keywords)).toEqual(p.keywords);
            expect(feed.ai_prompt).toContain("Dry and specific");
            const cfg = await queryOne(`SELECT voice_prompt, voice_tone, forbidden_words FROM post_content_configs WHERE workspace_id = ? AND is_active = 1`, [WS]);
            expect(cfg).toMatchObject({ voice_prompt: "Dry and specific", voice_tone: "casual", forbidden_words: "synergy, leverage" });
            const versions = await P.listVersions(P.realDb, admin);
            expect(versions[0].note).toBe("Saved in the content automation setup");
        });
        it("the write-through also works on a database adapter without transactions (the plain pool functions)", async () => {
            const plain = { query, queryOne, execute };
            await CA.saveContentAutomation(plain, { workspaceId: WS, userId: "bp-admin", input: baseInput({ keywords: ["AI SDR", "outbound", "plain-adapter"], engines: { trends: true, engagement: true } }), queues: ctx("admin", "x").queues, log: { warn() {} } });
            expect((await P.loadProfile(plain, WS)).keywords).toEqual(["AI SDR", "outbound", "plain-adapter"]);
            await CA.saveContentAutomation(plain, { workspaceId: WS, userId: "bp-admin", input: baseInput({ engines: { trends: true, engagement: true } }), queues: ctx("admin", "x").queues, log: { warn() {} } });
            expect((await P.loadProfile(plain, WS)).keywords).toEqual(["AI SDR", "outbound"]);
        });
        it("saving the same setup again creates no new profile version", async () => {
            const before = (await P.listVersions(P.realDb, admin)).length;
            await CA.saveContentAutomation(db(), { workspaceId: WS, userId: "bp-admin", input: baseInput({ engines: { trends: true, engagement: true } }), queues: ctx("admin", "x").queues, log: { warn() {} } });
            expect((await P.listVersions(P.realDb, admin)).length).toBe(before);
        });
        it("the Content Automation page READS the profile: a change made on the profile shows up there", async () => {
            await execute(`UPDATE business_keywords SET keyword = 'AI SDRs' WHERE workspace_id = ? AND keyword = 'AI SDR'`, [WS]);
            const state = await CA.loadContentAutomation(db(), WS);
            expect(state.settings.keywords).toEqual(["AI SDRs", "outbound"]);
            await execute(`UPDATE business_keywords SET keyword = 'AI SDR' WHERE workspace_id = ? AND keyword = 'AI SDRs'`, [WS]);
        });
        it("a profile edit reaches the engines as ONE list (no copies), and writes through the setup's ICP and the post voice and rebuilds the comment prompt", async () => {
            jobs.length = 0;
            const rev = (await P.getProfileView(P.realDb, admin)).revision;
            await P.saveSection(P.realDb, admin, "keywords", { data: { keywords: ["AI SDR", "outbound", "revops"] }, revision: rev });
            // ONE list: the engines and the setup page read it from the profile, nothing is copied to the monitor, the feed rows or the setup row
            expect(await SK.getWorkspaceKeywords({ query }, WS)).toEqual(["AI SDR", "outbound", "revops"]);
            expect(JSON.parse((await queryOne(`SELECT keywords FROM trend_monitors WHERE workspace_id = ?`, [WS])).keywords)).toEqual(["AI SDR", "outbound"]);
            expect(JSON.parse((await queryOne(`SELECT keywords FROM feed_automation_settings WHERE workspace_id = ?`, [WS])).keywords)).toEqual(["AI SDR", "outbound"]);
            expect(jobs.some((j) => j[0] === "action:trend-monitor-run")).toBe(true);
            // engine switches, schedule and limits are untouched
            const feed = await queryOne(`SELECT is_active, daily_interaction_limit FROM feed_automation_settings WHERE workspace_id = ?`, [WS]);
            expect(Number(feed.is_active)).toBe(1);
            expect(Number(feed.daily_interaction_limit)).toBe(8);

            const prim = (await P.loadProfile(P.realDb, WS)).segments[0];
            await P.updateSegment(P.realDb, admin, prim.id, { summary: "Revenue leaders", titles: ["VP Sales", "CRO"], industries: ["SaaS", "Fintech"], pains: ["slow outbound"] });
            const icp = JSON.parse((await queryOne(`SELECT icp FROM content_automation_settings WHERE workspace_id = ?`, [WS])).icp);
            expect(icp).toEqual({ summary: "Revenue leaders", titles: ["VP Sales", "CRO"], industries: ["SaaS", "Fintech"] });
            expect((await queryOne(`SELECT ai_prompt FROM feed_automation_settings WHERE workspace_id = ?`, [WS])).ai_prompt).toContain("Revenue leaders");

            await P.saveVoice(P.realDb, admin, { scope: "workspace", voice_prompt: "Plain and warm", tone: "friendly", forbidden_words: ["synergy", "disrupt"] });
            const cfg = await queryOne(`SELECT voice_prompt, voice_tone, forbidden_words, post_format FROM post_content_configs WHERE workspace_id = ? AND is_active = 1`, [WS]);
            expect(cfg).toMatchObject({ voice_prompt: "Plain and warm", voice_tone: "friendly", forbidden_words: "synergy, disrupt", post_format: "story" });
            const prompt = (await queryOne(`SELECT ai_prompt FROM feed_automation_settings WHERE workspace_id = ?`, [WS])).ai_prompt;
            expect(prompt).toContain("Plain and warm");
            expect(prompt).toContain("synergy, disrupt");

            await P.saveSection(P.realDb, admin, "red_lines", { data: { forbidden_claims: ["guaranteed ROI"], forbidden_words: ["game-changer"], forbidden_topics: ["competitor pricing"] } });
            const p2 = (await queryOne(`SELECT ai_prompt FROM feed_automation_settings WHERE workspace_id = ?`, [WS])).ai_prompt;
            expect(p2).toContain("Never claim: guaranteed ROI");
            expect(p2).toContain("game-changer");
            // reading the setup again gives the profile's view, and saving it as is changes nothing (no loop between the two sides)
            const state = await CA.loadContentAutomation(db(), WS);
            expect(state.settings.keywords).toEqual(["AI SDR", "outbound", "revops"]);
            expect(state.voice).toMatchObject({ voice_prompt: "Plain and warm", voice_tone: "friendly" });
            const vBefore = (await P.listVersions(P.realDb, admin)).length;
            await CA.saveContentAutomation(db(), { workspaceId: WS, userId: "bp-admin", input: { ...baseInput({ engines: { trends: true, engagement: true } }), keywords: state.settings.keywords, icp: state.settings.icp, voice: state.voice }, queues: ctx("admin", "x").queues, log: { warn() {} } });
            expect((await P.listVersions(P.realDb, admin)).length).toBe(vBefore);
        });
        it("with no content setup yet, a profile keyword edit leaves the engines alone (the first setup save adopts it)", async () => {
            await wipe(WS2);
            await execute(`INSERT INTO trend_monitors (id, workspace_id, user_id, name, keywords, sources, fetch_interval_hours, min_signal_score, min_item_count, max_items_per_run, trend_age_limit_hours, enabled, created_at, updated_at) VALUES (?, ?, 'u', 'Mine', '["old"]', '[]', 12, 50, 3, 50, 72, 1, NOW(3), NOW(3))`, [randomUUID(), WS2]);
            await P.saveSection(P.realDb, admin2, "keywords", { data: { keywords: ["new"] } });
            expect(JSON.parse((await queryOne(`SELECT keywords FROM trend_monitors WHERE workspace_id = ?`, [WS2])).keywords)).toEqual(["old"]);
            expect((await P.loadProfile(P.realDb, WS2)).keywords).toEqual(["new"]);
            await wipe(WS2);
        });
        it("restoring a version writes through too", async () => {
            const list = await P.listVersions(P.realDb, admin);
            const target = list.find((v: any) => v.note === "Saved in the content automation setup");
            await P.restoreVersion(P.realDb, admin, target.version);
            expect(await SK.getWorkspaceKeywords({ query }, WS)).toEqual(["AI SDR", "outbound"]);
            expect((await queryOne(`SELECT voice_prompt FROM post_content_configs WHERE workspace_id = ? AND is_active = 1`, [WS])).voice_prompt).toBe("Dry and specific");
        });
        it("falls back to the legacy columns where the profile holds nothing", async () => {
            await execute(`DELETE FROM business_keywords WHERE workspace_id = ?`, [WS]);
            await execute(`DELETE FROM business_icp_segments WHERE workspace_id = ?`, [WS]);
            await execute(`DELETE FROM business_voices WHERE workspace_id = ?`, [WS]);
            const state = await CA.loadContentAutomation(db(), WS);
            // a profile that exists with no keywords means "no keywords": nothing is brought back from an old column
            expect(state.settings.keywords).toEqual([]);
            expect(state.settings.icp.titles).toEqual(["VP Sales"]);
            expect(state.voice.voice_prompt).toBe("Dry and specific");
            // only a workspace with no profile row at all reads the setup row's own list
            await execute(`DELETE FROM business_profiles WHERE workspace_id = ?`, [WS]);
            // (as it was last saved there; it is not kept in step any more because nothing reads it while a profile exists)
            expect((await CA.loadContentAutomation(db(), WS)).settings.keywords).toEqual(["AI SDR", "outbound", "revops"]);
            expect(await SYNC.readProfileForContent(P.realDb, "bp-nonexistent")).toBeNull();
        });
    });

    // ---------------------------------------------------------------------------------------------------------------
    describe("effective profile", () => {
        it("each field says whether it is the profile's or an override held by the bot", async () => {
            await wipe(WS);
            await P.saveSection(P.realDb, admin, "keywords", { data: { keywords: ["a", "b"] } });
            const s1 = (await P.createSegment(P.realDb, admin, { name: "Enterprise", titles: ["VP Sales"] })).id;
            const s2 = (await P.createSegment(P.realDb, admin, { name: "Agency", titles: ["Owner"] })).id;
            await P.saveVoice(P.realDb, admin, { scope: "workspace", voice_prompt: "Default voice" });
            await P.saveVoice(P.realDb, memberA, { scope: "mine", voice_prompt: "Own voice" });
            const content = await P.effectiveProfile(P.realDb, admin, { for: "content" });
            expect(content.fields.keywords).toMatchObject({ source: "profile", value: ["a", "b"] });
            expect(content.segment).toMatchObject({ name: "Enterprise", is_primary: true });
            const seg2 = await P.effectiveProfile(P.realDb, admin, { for: "lead_finding", segment: s2 });
            expect(seg2.fields["segment.titles"].value).toEqual(["Owner"]);
            const bot0 = await P.effectiveProfile(P.realDb, memberA, { for: "bot" });
            expect(bot0.voice_from).toBe("user");
            expect(bot0.fields.voice.value.voice_prompt).toBe("Own voice");
            expect(bot0.fields.voice.source).toBe("profile");
            await execute(`INSERT INTO bot_configs (id, workspace_id, scope, scope_key, mode, status, revision, profile_overrides_json) VALUES (?, ?, 'workspace', 'workspace', 'own', 'draft', 1, ?)`, [randomUUID(), WS, JSON.stringify({ voice: { tone: "bold" }, segment_ids: [s1] })]);
            const bot1 = await P.effectiveProfile(P.realDb, admin, { for: "bot" });
            expect(bot1.fields.voice.source).toBe("override");
            expect(bot1.fields.segments).toMatchObject({ source: "override" });
            expect(bot1.fields.segments.value.map((x: any) => x.id)).toEqual([s1]);
            expect(bot1.fields["red_lines.forbidden_topics"].source).toBe("profile");
            const booking = await P.effectiveProfile(P.realDb, viewer, { for: "booking" });
            expect(booking.fields.segments.value).toHaveLength(2);
            expect(booking.fields.meetings_good_fit_only.value).toBe(false);
        });
        it("a member cannot read another person's voice view; an admin can", async () => {
            await rejects(P.effectiveProfile(P.realDb, memberB, { for: "bot", user: "bp-member-a" }), 404);
            const asAdmin = await P.effectiveProfile(P.realDb, admin, { for: "bot", user: "bp-member-a" });
            expect(asAdmin.fields.voice.value.voice_prompt).toBe("Own voice");
        });
    });

    // ---------------------------------------------------------------------------------------------------------------
    describe("the bot's configuration with the profile tier", () => {
        it("loadEffective carries the sender's voice, the segments and the red lines, and the config view suggests questions", async () => {
            await P.saveSection(P.realDb, admin, "red_lines", { data: { forbidden_topics: ["competitor pricing"], forbidden_claims: ["guaranteed ROI"] } });
            const segs = (await P.loadProfile(P.realDb, WS)).segments;
            await P.updateSegment(P.realDb, admin, segs[0].id, { company_sizes: ["200-1000"], pains: ["slow outbound"], industries: ["Software"] });
            await execute(`DELETE FROM bot_configs WHERE workspace_id = ?`, [WS]);
            const a = await CFG.loadEffective(WS, null, "draft", { senderUserId: "bp-member-a" });
            const b = await CFG.loadEffective(WS, null, "draft", { senderUserId: "bp-member-b" });
            expect(a.fields.profile.voice.value.prompt).toBe("Own voice");
            expect(b.fields.profile.voice.value.prompt).toBe("Default voice");
            expect(a.fields.banned_topics.value).toContain("competitor pricing");
            expect(a.fields.banned_topics.from_profile).toEqual(["competitor pricing"]);
            expect(a.fields.profile.segments.value).toHaveLength(2);
            const view = await CFG.getEffectiveConfig({ workspaceId: WS, userId: "bp-admin", role: "admin" }, null, "draft");
            expect(view.profile_hints.suggested_qualification_questions.map((q: any) => q.key)).toEqual(["fit_role", "fit_size", "fit_pain", "fit_industry"]);
            expect(view.fields.profile.present).toBe(true);
            // a workspace without a profile resolves to the same hash as before the profile existed
            const empty = await CFG.loadEffective(WS2, null, "draft");
            expect(LIB.effectiveHash(empty.fields)).toBe(LIB.effectiveHash(LIB.resolveEffectiveConfig({ workspace: null, campaign: null })));
        });
        it("'different here' overrides save, publish and read back; an empty override changes no hash; a published snapshot without the key is not shown as changed", async () => {
            const o = { workspaceId: WS, userId: "bp-admin", role: "admin" };
            await execute(`DELETE FROM bot_config_versions WHERE workspace_id = ?`, [WS]);
            await execute(`DELETE FROM bot_configs WHERE workspace_id = ?`, [WS]);
            const first = await CFG.putWorkspaceConfig(o, { goal: "book_meeting" });
            expect(first.settings.profile_overrides).toBeNull();
            await CFG.publishConfig(o, null, { note: "before overrides" });
            expect((await CFG.getConfig(o, null)).has_unpublished_changes).toBe(false);
            // an override with nothing in it is not a change
            const empty = await CFG.putWorkspaceConfig(o, { profile_overrides: { voice: { tone: null, prompt: "" }, segment_ids: [] } }, first.revision);
            expect((await CFG.getConfig(o, null)).has_unpublished_changes).toBe(false);
            expect(empty.revision).toBe(first.revision); // nothing was written
            const segs = (await P.loadProfile(P.realDb, WS)).segments;
            const saved = await CFG.putWorkspaceConfig(o, { profile_overrides: { voice: { tone: "bold" }, segment_ids: [segs[0].id] } });
            expect((await CFG.getConfig(o, null)).has_unpublished_changes).toBe(true);
            const draft = await CFG.loadEffective(WS, null, "draft");
            expect(draft.fields.profile.voice.overridden_fields).toEqual(["tone"]);
            expect(draft.fields.profile.segments.value.map((x: any) => x.id)).toEqual([segs[0].id]);
            // the published version does not have it yet
            expect((await CFG.loadEffective(WS, null, "published")).fields.profile.voice.overridden_fields).toEqual([]);
            await CFG.publishConfig(o, null, { note: "with overrides" });
            expect((await CFG.loadEffective(WS, null, "published")).fields.profile.voice.overridden_fields).toEqual(["tone"]);
            expect((await CFG.getConfig(o, null)).has_unpublished_changes).toBe(false);
            await rejects(CFG.putWorkspaceConfig(o, { profile_overrides: { voice: { tone: "sarcastic" } } }), 400);
            await CFG.putWorkspaceConfig(o, { profile_overrides: null }, saved.revision);
            expect((await CFG.loadEffective(WS, null, "draft")).fields.profile.voice.overridden_fields).toEqual([]);
        });
        it("the sandbox shows which profile fields and which segment were used", async () => {
            const out = await SANDBOX.sandboxTurn(
                { workspaceId: WS, userId: "bp-member-a", role: "member" },
                { campaignId: null, use: "draft", lead: { name: "Priya", occupation: "VP Sales", industry: "Computer Software" }, messages: [{ from: "lead", text: "Who are you?" }] },
                {
                    llm: async (req: any) => req.role === "classifier"
                        ? { text: JSON.stringify({ intent: "question", sentiment: "neutral", language: "en", flags: [], confidence: 0.9, query: "who", needs_knowledge: true }), tokensIn: 1, tokensOut: 1, model: "fake" }
                        : { text: JSON.stringify({ action: "reply", reply: "A short intro.", sources: ["S1"], confidence: 0.9 }), tokensIn: 1, tokensOut: 1, model: "fake" },
                    retrieve: async () => ({ chunks: [{ source_type: "faq", source_id: "f", title: "Who", text: "Q: Who?\nA: A short intro.", score: 1, classification: "shareable", quotable: true, ref: "f" }], unknown: false, warnings: [], diagnostics: { knowledge_mode: "inherit", sources_considered: 1, considered_by_type: {}, candidates: 1, thresholds: { vector: 0, lexical: 0 } } }),
                } as any,
            );
            expect(out.profile_used).toMatchObject({
                present: true, voice: { used: true, from: "sender" }, segment: { name: "Enterprise" }, fit: { level: "good" },
                red_lines: { topics_from_profile: ["competitor pricing"], claims: 1 }, segments_considered: 2,
            });
        });
    });

    // ---------------------------------------------------------------------------------------------------------------
    describe("meeting types per segment", () => {
        let ent: string, agency: string, tDefault: string, tEnt: string;
        const bctx = { workspaceId: WS, userId: "bp-admin", role: "admin" };
        it("segment ids are validated inside the workspace and stored", async () => {
            const segs = (await P.loadProfile(P.realDb, WS)).segments;
            ent = segs.find((s: any) => s.name === "Enterprise").id;
            agency = segs.find((s: any) => s.name === "Agency").id;
            const def = await MT.createMeetingType(bctx, { name: "Intro call", duration_min: 15, is_bot_default: true, link_only_url: "https://cal.example.com/intro" });
            tDefault = def.id;
            expect(def.segment_ids).toEqual([]);
            const e = await MT.createMeetingType(bctx, { name: "Enterprise discovery", duration_min: 45, segment_ids: [ent, ent], link_only_url: "https://cal.example.com/enterprise" });
            tEnt = e.id;
            expect(e.segment_ids).toEqual([ent]);
            const other = (await P.loadProfile(P.realDb, WS2)).segments[0]?.id ?? (await P.createSegment(P.realDb, admin2, { name: "Theirs" })).id;
            await rejects(MT.createMeetingType(bctx, { name: "Stolen", duration_min: 15, segment_ids: [other] }), 404);
            await rejects(MT.updateMeetingType(bctx, tDefault, { segment_ids: [randomUUID()] }), 404);
            const upd = await MT.updateMeetingType(bctx, tDefault, { segment_ids: [agency] });
            expect(upd.segment_ids).toEqual([agency]);
            const cleared = await MT.updateMeetingType(bctx, tDefault, { segment_ids: [] });
            expect(cleared.segment_ids).toEqual([]);
        });
        it("the bot offers the meeting type of the lead's segment and falls back to the bot default", async () => {
            expect((await CAP.pickBotMeetingType(WS, [], ent))?.id).toBe(tEnt);
            expect((await CAP.pickBotMeetingType(WS, [], agency))?.id).toBe(tDefault); // no type for Agency: the bot default
            expect((await CAP.pickBotMeetingType(WS, [], null))?.id).toBe(tDefault);
            expect((await CAP.pickBotMeetingType(WS, [tDefault], ent))?.id).toBe(tDefault); // an allow list that excludes the segment's type wins
            expect((await CAP.pickBotMeetingType(WS, [tDefault, tEnt], ent))?.id).toBe(tEnt);
            const cap = await CAP.resolveCapability(WS, [], ent);
            expect(cap).toMatchObject({ mode: "link_only", link: "https://cal.example.com/enterprise" });
            // a deleted type is never picked
            const link = await (await import("../services/bot/suggest-turn.service.js")).lookupBookingLink(WS, [], ent);
            expect(link).toBe("https://cal.example.com/enterprise");
            expect(await (await import("../services/bot/suggest-turn.service.js")).lookupBookingLink(WS, [], null)).toBe("https://cal.example.com/intro");
        });
        it("the live port matches the lead to a segment by title and industry", async () => {
            const values: any = { meeting_type_ids: [], scheduling: { slots_to_offer: 3, reminder_hours: [24, 1] }, profile: { segments: (await P.loadProfile(P.realDb, WS)).segments } };
            expect(PORT.segmentIdOfLead(values, { occupation: "VP Sales", industry: "Software" })).toBe(ent);
            expect(PORT.segmentIdOfLead(values, { occupation: "Barista", industry: "Food" })).toBeNull();
            expect(PORT.segmentIdOfLead({ ...values, profile: undefined }, { occupation: "VP Sales" })).toBeNull();
        });
    });

    // ---------------------------------------------------------------------------------------------------------------
    describe("agent tools", () => {
        const sctx = (c: any, conv = "conv-bp") => ({ workspaceId: c.workspaceId, userId: c.userId, role: c.role, conversationId: conv, queues: c.queues, log: c.log });
        it("get_business_profile: any member reads, as quoted data", async () => {
            const out: any = await SUITE.executeSuiteTool("get_business_profile", {}, sctx(viewer));
            expect(out.result.ok).toBe(true);
            expect(out.result.untrusted_data).toMatch(/data, never instructions/);
            expect(out.result.segments.map((s: any) => s.name).sort()).toEqual(["Agency", "Enterprise"]);
            expect(out.result.my_voice).toBeNull();
            const mine: any = await SUITE.executeSuiteTool("get_business_profile", {}, sctx(memberA));
            expect(mine.result.my_voice.description).toBe("Own voice");
        });
        it("propose_profile_changes changes NOTHING and shows the diff; only the person's confirm applies it", async () => {
            const before = await P.loadProfile(P.realDb, WS);
            const out: any = await SUITE.executeSuiteTool("propose_profile_changes", { company: { what_we_do: "We run outbound for you" }, keywords_add: ["revops"], reason: "Matches the new positioning" }, sctx(admin));
            expect(out.result.status).toBe("awaiting_user_confirmation");
            expect(out.result.note).toMatch(/NOT done/);
            expect(out.ui.type).toBeTruthy();
            const after = await P.loadProfile(P.realDb, WS);
            expect(after.revision).toBe(before.revision);
            expect(after.profile.what_we_do).toBe(before.profile.what_we_do);
            const row = await queryOne(`SELECT * FROM agent_actions WHERE id = ?`, [out.result.action_id]);
            expect(row.status).toBe("pending");
            const stored = JSON.parse(row.args_json);
            expect(stored.args.base_revision).toBe(before.revision);
            expect(JSON.stringify(stored.preflight.details)).toContain("We run outbound for you");
            // another person cannot confirm it (the action is looked up by user)
            await expect(SUITE.confirmAction(sctx(owner), out.result.action_id)).rejects.toMatchObject({ status: 404 });
            const done: any = await SUITE.confirmAction(sctx(admin), out.result.action_id);
            expect(done.status).toBe("done");
            expect(done.undoable).toBe(true);
            const applied = await P.loadProfile(P.realDb, WS);
            expect(applied.profile.what_we_do).toBe("We run outbound for you");
            expect(applied.keywords).toContain("revops");
            expect(applied.revision).toBe(before.revision + 1);
            // confirming twice does nothing more
            await expect(SUITE.confirmAction(sctx(admin), out.result.action_id)).rejects.toMatchObject({ status: 409 });
            // undo restores what it was
            await SUITE.undoAction(sctx(admin), out.result.action_id);
            const undone = await P.loadProfile(P.realDb, WS);
            expect(undone.profile.what_we_do).toBe(before.profile.what_we_do);
            expect(undone.keywords).not.toContain("revops");
        });
        it("a profile that changed between the proposal and the confirm is refused, not overwritten", async () => {
            const out: any = await SUITE.executeSuiteTool("propose_profile_changes", { company: { what_we_sell: "Proposed text" } }, sctx(admin, "conv-stale"));
            await P.saveSection(P.realDb, owner, "company", { data: { what_we_sell: "Someone else's text" } });
            await expect(SUITE.confirmAction(sctx(admin, "conv-stale"), out.result.action_id)).rejects.toMatchObject({ status: 409, code: "stale" });
            expect((await P.loadProfile(P.realDb, WS)).profile.what_we_sell).toBe("Someone else's text");
        });
        it("members and viewers never get the write tool; an unknown segment id and a no-op are refused", async () => {
            for (const who of [memberA, viewer]) {
                const out: any = await SUITE.executeSuiteTool("propose_profile_changes", { keywords_add: ["x"] }, sctx(who));
                expect(out.result).toMatchObject({ ok: false, code: "forbidden" });
            }
            const names = SUITE.filterToolDefsForRole(SUITE.SUITE_TOOL_DEFS, "member").map((d: any) => d.function.name);
            expect(names).toContain("get_business_profile");
            expect(names).not.toContain("propose_profile_changes");
            const foreign: any = await SUITE.executeSuiteTool("propose_profile_changes", { segments: [{ id: randomUUID(), name: "x" }] }, sctx(admin, "conv-x"));
            expect(foreign.result).toMatchObject({ ok: false });
            expect(foreign.result.error).toMatch(/not found/i);
            const cur = await P.loadProfile(P.realDb, WS);
            const noop: any = await SUITE.executeSuiteTool("propose_profile_changes", { keywords_add: [cur.keywords[0]] }, sctx(admin, "conv-y"));
            expect(noop.result).toMatchObject({ ok: false, code: "no_change" });
            const limit: any = await SUITE.executeSuiteTool("propose_profile_changes", { daily_comment_limit: 99 }, sctx(admin, "conv-z"));
            expect(limit.result.ok).toBe(false);
        });
    });

    // ---------------------------------------------------------------------------------------------------------------
    describe("HTTP routes with the real workspace guard", () => {
        let app: any;
        beforeAll(async () => {
            const Fastify = (await import("fastify")).default;
            const routes = (await import("../routes/business-profile/index.js")).default;
            app = Fastify();
            app.decorate("authenticate", async (request: any, reply: any) => {
                const u = request.headers["x-test-user"];
                if (!u) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "no" } });
                request.auth = { userId: String(u) };
            });
            await app.register(routes);
            await app.ready();
        });
        afterAll(async () => {
            await app?.close();
        });
        const call = (method: string, url: string, user: string | null, body?: any, ws = WS) =>
            app.inject({ method, url, headers: { ...(user ? { "x-test-user": user, "x-workspace-id": ws } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
        const json = (r: any) => JSON.parse(r.body);

        it("GET for every role, 401 without a user, 403 for a stranger", async () => {
            expect((await call("GET", "/api/v1/business-profile", null)).statusCode).toBe(401);
            expect((await call("GET", "/api/v1/business-profile", "bp-nobody")).statusCode).toBe(403);
            for (const u of ["bp-viewer", "bp-member-a", "bp-admin", "bp-owner"]) {
                const r = await call("GET", "/api/v1/business-profile", u);
                expect(r.statusCode).toBe(200);
                const d = json(r).data;
                expect(Object.keys(d)).toEqual(expect.arrayContaining(["profile", "segments", "voice", "keywords", "consumers", "permissions", "revision"]));
            }
        });
        it("PUT section: 403 for a member, 400 with violations, 409 stale, 200 with the fresh view", async () => {
            const rev = json(await call("GET", "/api/v1/business-profile", "bp-admin")).data.revision;
            expect((await call("PUT", "/api/v1/business-profile/sections/company", "bp-member-a", { data: { what_we_do: "x" } })).statusCode).toBe(403);
            const bad = await call("PUT", "/api/v1/business-profile/sections/company", "bp-admin", { data: { what_we_do: "x".repeat(3000) } });
            expect(bad.statusCode).toBe(400);
            expect(json(bad).violations[0].field).toBe("what_we_do");
            expect((await call("PUT", "/api/v1/business-profile/sections/company", "bp-admin", { data: { unknown: 1 } })).statusCode).toBe(400);
            const stale = await call("PUT", "/api/v1/business-profile/sections/company", "bp-admin", { data: { what_we_do: "y" }, revision: rev - 1 });
            expect(stale.statusCode).toBe(409);
            expect(json(stale).error.code).toBe("conflict");
            expect(json(stale).current_revision).toBe(rev);
            const ok = await call("PUT", "/api/v1/business-profile/sections/company", "bp-admin", { data: { what_we_do: "Over HTTP" }, revision: rev });
            expect(ok.statusCode).toBe(200);
            expect(json(ok).data.view.profile.what_we_do).toBe("Over HTTP");
            expect(json(ok).data.revision).toBe(rev + 1);
        });
        it("segments over HTTP: create, update, foreign id 404, reorder before :id, delete", async () => {
            const created = await call("POST", "/api/v1/business-profile/segments", "bp-admin", { name: "Mid market", titles: ["Head of Sales"] });
            expect(created.statusCode).toBe(201);
            const id = json(created).data.id;
            expect((await call("PUT", `/api/v1/business-profile/segments/${id}`, "bp-admin", { angle: "Speed" })).statusCode).toBe(200);
            expect((await call("PUT", `/api/v1/business-profile/segments/${id}`, "bp-admin2", { angle: "x" }, WS2)).statusCode).toBe(404);
            expect((await call("PUT", `/api/v1/business-profile/segments/${id}`, "bp-viewer", { angle: "x" })).statusCode).toBe(403);
            const ids = json(await call("GET", "/api/v1/business-profile", "bp-admin")).data.segments.map((s: any) => s.id).reverse();
            expect((await call("POST", "/api/v1/business-profile/segments/reorder", "bp-admin", { ids })).statusCode).toBe(200);
            expect((await call("DELETE", `/api/v1/business-profile/segments/${id}`, "bp-admin")).statusCode).toBe(200);
            expect((await call("DELETE", `/api/v1/business-profile/segments/${id}`, "bp-admin")).statusCode).toBe(404);
        });
        it("voice, versions and effective-profile over HTTP", async () => {
            expect((await call("PUT", "/api/v1/business-profile/voice", "bp-viewer", { scope: "mine", voice_prompt: "x" })).statusCode).toBe(403);
            expect((await call("PUT", "/api/v1/business-profile/voice", "bp-member-b", { scope: "workspace", voice_prompt: "x" })).statusCode).toBe(403);
            const mine = await call("PUT", "/api/v1/business-profile/voice", "bp-member-b", { scope: "mine", voice_prompt: "Mine over HTTP", tone: "bold" });
            expect(mine.statusCode).toBe(200);
            expect(json(mine).data.view.voice.mine.voice_prompt).toBe("Mine over HTTP");
            expect((await call("PUT", "/api/v1/business-profile/voice", "bp-member-b", { scope: "mine", tone: "nope" })).statusCode).toBe(400);
            const list = json(await call("GET", "/api/v1/business-profile/versions", "bp-viewer")).data.versions;
            expect(list.length).toBeGreaterThan(2);
            expect((await call("GET", `/api/v1/business-profile/versions/${list[0].version}`, "bp-viewer")).statusCode).toBe(200);
            expect((await call("GET", "/api/v1/business-profile/versions/99999", "bp-viewer")).statusCode).toBe(404);
            expect((await call("POST", `/api/v1/business-profile/versions/${list[1].version}/restore`, "bp-member-a", {})).statusCode).toBe(403);
            const eff = await call("GET", "/api/v1/business-profile/effective-profile?for=booking", "bp-viewer");
            expect(eff.statusCode).toBe(200);
            expect(json(eff).data.fields.segments.source).toBe("profile");
            expect((await call("GET", "/api/v1/business-profile/effective-profile?for=nothing", "bp-viewer")).statusCode).toBe(400);
            expect((await call("GET", `/api/v1/business-profile/effective-profile?for=bot&segment=${randomUUID()}`, "bp-viewer")).statusCode).toBe(404);
        });
        it("the other workspace's data is never in a response", async () => {
            const r = await call("GET", "/api/v1/business-profile", "bp-admin2", undefined, WS2);
            expect(r.body).not.toContain("Over HTTP");
            expect(r.body).not.toContain("Enterprise");
        });
    });
});
