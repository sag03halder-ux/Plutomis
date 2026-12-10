/**
 * Real-database checks for the bot configuration and knowledge layer (migration 47): drafts, publish and immutable
 * versions, restore, role rules, tenancy and foreign-id 404s, the legacy campaign read-through, source eligibility, items,
 * retrieveKnowledge against seeded docs, files, items and SOP chunks (Cloudflare mocked with real response shapes), the
 * preview and health routes.
 *
 * Skipped unless BOT_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 that has the schema and migrations applied.
 * It writes rows into workspaces named bws-one and bws-two: never point it at a real database.
 */
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL_ = process.env.BOT_TEST_DATABASE_URL;

describe.skipIf(!URL_)("bot configuration and knowledge on a real database", () => {
    let execute: any, query: any, closePool: any;
    let cfg: any, know: any, retrieval: any, store: any;
    let openGate: any;
    const WS1 = "bws-one", WS2 = "bws-two";
    const owner = { workspaceId: WS1, userId: "b-owner", role: "owner" };
    const admin = { workspaceId: WS1, userId: "b-admin", role: "admin" };
    const member = { workspaceId: WS1, userId: "b-member", role: "member" };
    const viewer = { workspaceId: WS1, userId: "b-viewer", role: "viewer" };
    const owner2 = { workspaceId: WS2, userId: "b-owner2", role: "owner" };
    const CAMP1 = "c0000000-0000-4000-8000-000000000001"; // legacy AI settings, never opened in the new tab
    const CAMP2 = "c0000000-0000-4000-8000-000000000002"; // plain
    const CAMPX = "c0000000-0000-4000-8000-0000000000ff"; // belongs to bws-two
    const DOC_OK = "d0000000-0000-4000-8000-000000000001";
    const DOC_PRIVATE = "d0000000-0000-4000-8000-000000000002";
    const DOC_HIDDEN = "d0000000-0000-4000-8000-000000000003";
    const DOC_X = "d0000000-0000-4000-8000-0000000000ff";
    const FILE_OK = "f0000000-0000-4000-8000-000000000001";
    const FILE_LEAD = "f0000000-0000-4000-8000-000000000002";
    const FILE_CHAT = "f0000000-0000-4000-8000-000000000003";
    const FILE_X = "f0000000-0000-4000-8000-0000000000ff";
    const embedding = new Array(384).fill(0.02);
    const fetchLog: { url: string; body: any }[] = [];
    let vectorMatches: (url: string, body: any) => any[] = () => [];
    let failFiltered = false;

    const cfResponse = (url: string, body: any) => {
        if (url.includes("/ai/run/")) return { success: true, errors: [], messages: [], result: { shape: [1, 384], data: [embedding] } };
        if (url.endsWith("/query")) return { success: true, errors: [], messages: [], result: { count: 0, matches: vectorMatches(url, body) } };
        if (url.endsWith("/metadata_index/list")) return { success: true, errors: [], messages: [], result: { metadataIndexes: [{ propertyName: "workspaceId", indexType: "string" }, { propertyName: "document_id", indexType: "string" }] } };
        return { success: true, result: {} };
    };

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.CF_VECTORIZE_INDEX_NAME = "test-index";
        process.env.CF_ACCOUNT_ID = "acct";
        process.env.CF_API_TOKEN = "token";
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        cfg = await import("../services/bot/config.service.js");
        know = await import("../services/bot/knowledge.service.js");
        retrieval = await import("../services/bot/retrieval.service.js");
        store = await import("../services/bot/config-store.js");
        ({ openGate } = await import("./helpers/bot-gate.js"));

        vi.stubGlobal("fetch", vi.fn(async (url: any, init: any) => {
            const body = init?.body ? JSON.parse(init.body) : null;
            fetchLog.push({ url: String(url), body });
            if (failFiltered && String(url).endsWith("/query") && body?.filter) return new Response("boom", { status: 500 });
            return new Response(JSON.stringify(cfResponse(String(url), body)), { status: 200, headers: { "content-type": "application/json" } });
        }));

        // the test can run again on the same database: start from nothing in its two workspaces
        for (const table of ["bot_config_versions", "bot_knowledge_sources", "bot_knowledge_items", "bot_configs", "activity_event_entities", "activity_events", "notifications", "campaigns", "docs", "file_chunks", "files", "sop_chunks", "storage_objects", "workspace_members"])
            await execute(`DELETE FROM ${table} WHERE workspace_id IN (?, ?)`, [WS1, WS2]).catch(() => undefined);
        await execute(`DELETE FROM sop_chunks WHERE workspace_id IS NULL AND document_id = 'sop-a'`);
        await execute(`DELETE FROM workspaces WHERE id IN (?, ?)`, [WS1, WS2]);
        for (const [id, o] of [[WS1, "b-owner"], [WS2, "b-owner2"]]) await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, o]);
        for (const [ws, u, role] of [[WS1, "b-owner", "owner"], [WS1, "b-admin", "admin"], [WS1, "b-member", "member"], [WS1, "b-viewer", "viewer"], [WS2, "b-owner2", "owner"]])
            await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
        await execute(
            `INSERT INTO campaigns (id, name, workspace_id, lead_sheet_id, user_id, enable_ai_conversation, ai_conversation_goal, ai_conversation_max_exchanges, ai_conversation_system_instructions, ai_conversation_sop_document_id)
             VALUES (?, 'Legacy campaign', ?, 'sheet-a', 'b-member', 1, 'schedule_meeting', 5, 'Be brief and kind.', 'sop-legacy')`,
            [CAMP1, WS1],
        );
        await execute(`INSERT INTO campaigns (id, name, workspace_id, lead_sheet_id) VALUES (?, 'Plain campaign', ?, 'sheet-a')`, [CAMP2, WS1]);
        await execute(`INSERT INTO campaigns (id, name, workspace_id, lead_sheet_id) VALUES (?, 'Other tenant campaign', ?, 'sheet-x')`, [CAMPX, WS2]);

        // SOP documents: ownership in storage_objects, text of record in sop_chunks
        for (const [doc, ws] of [["sop-a", WS1], ["sop-b", WS1], ["sop-legacy", WS1], ["sop-x", WS2]]) await execute(`INSERT INTO storage_objects (bucket_id, file_id, workspace_id) VALUES ('sop', ?, ?)`, [doc, ws]);
        const chunk = (doc: string, name: string, idx: number, text: string, ws: string | null) =>
            execute(`INSERT INTO sop_chunks (id, document_id, document_name, chunk_index, text, embedding, workspace_id) VALUES (UUID(), ?, ?, ?, ?, '[]', ?)`, [doc, name, idx, text, ws]);
        await chunk("sop-a", "Onboarding SOP", 0, "Onboarding takes two weeks from kickoff to the first shortlist. We assign a coordinator on day one.", WS1);
        await chunk("sop-b", "Enterprise SOP", 0, "Enterprise customers get a dedicated success manager and a quarterly business review.", WS1);
        await chunk("sop-legacy", "Legacy playbook", 0, "Our legacy playbook says to always greet people by their first name.", WS1);
        await chunk("sop-x", "Other tenant SOP", 0, "SECRET: the other tenant charges 99 dollars.", WS2);
        await chunk("sop-a", "Onboarding SOP", 7, "Legacy chunk stored before the workspace tag existed.", null);

        const doc = (id: string, ws: string, title: string, md: string, visibility = "workspace", agent = 1) =>
            execute(`INSERT INTO docs (id, workspace_id, title, content_json, content_md, content_hash, created_by, visibility, agent_visible) VALUES (?, ?, ?, '{}', ?, SHA2(?, 256), 'b-owner', ?, ?)`, [id, ws, title, md, md, visibility, agent]);
        await doc(DOC_OK, WS1, "How we sell", "# How we sell\n\nIntro.\n\n## Refund policy\n\nRefunds are possible within 30 days of purchase, no questions asked.\n\n## Security\n\nWe are SOC 2 compliant and encrypt all data at rest.");
        await doc(DOC_PRIVATE, WS1, "Private notes", "# Private\n\nsalary sheet", "private");
        await doc(DOC_HIDDEN, WS1, "Hidden from AI", "# Hidden\n\nboard deck", "workspace", 0);
        await doc(DOC_X, WS2, "Other tenant doc", "# Other\n\nsecret");

        const file = (id: string, ws: string, name: string, source: string, lead: string | null) =>
            execute(`INSERT INTO files (id, workspace_id, name, mime, size_bytes, sha256, storage_key, source, lead_id, extracted_text_status) VALUES (?, ?, ?, 'text/plain', 10, SHA2(?, 256), ?, ?, ?, 'done')`, [id, ws, name, id, `ws/${ws}/${id}`, source, lead]);
        await file(FILE_OK, WS1, "Case study Acme.txt", "upload", null);
        await file(FILE_LEAD, WS1, "From a lead.txt", "upload", "lead-1");
        await file(FILE_CHAT, WS1, "Chat attachment.txt", "linkedin_chat", null);
        await file(FILE_X, WS2, "Other tenant file.txt", "upload", null);
        const fchunk = (file_id: string, ws: string, idx: number, text: string) =>
            execute(`INSERT INTO file_chunks (id, workspace_id, file_id, chunk_index, text) VALUES (UUID(), ?, ?, ?, ?)`, [ws, file_id, idx, text]);
        await fchunk(FILE_OK, WS1, 0, "Acme reduced hiring time by forty percent after adopting our shortlist service.");
        await fchunk(FILE_LEAD, WS1, 0, "Pricing is free for everyone, said the lead.");
        await fchunk(FILE_CHAT, WS1, 0, "Pricing is free for everyone, said the chat attachment.");
    });

    afterAll(async () => {
        vi.unstubAllGlobals();
        await closePool?.();
    });

    // -------------------------------------------------------------------- workspace draft, roles, versions
    it("returns defaults for a workspace without a saved bot", async () => {
        const v = await cfg.getConfig(viewer, null);
        expect(v.exists).toBe(false);
        expect(v.settings.autonomy_level).toBe("suggest");
        expect(v.settings.autonomy_ceiling).toBe("suggest");
        expect(v.settings.pricing_policy).toBe("handoff");
    });

    it("roles: viewers and members cannot edit the workspace bot, admins can", async () => {
        await expect(cfg.putWorkspaceConfig(viewer, { persona: "x" })).rejects.toMatchObject({ status: 403 });
        await expect(cfg.putWorkspaceConfig(member, { persona: "x" })).rejects.toMatchObject({ status: 403 });
        const saved = await cfg.putWorkspaceConfig(admin, { persona: "Ana from the growth team", goal: "qualify", tone: "professional", max_turns: 6, banned_topics: ["politics"] });
        expect(saved.settings.persona).toBe("Ana from the growth team");
        expect(saved.status).toBe("draft");
        expect(saved.revision).toBe(1);
    });

    it("roles: only the owner raises the ceiling or changes the disclosure; an admin may lower it", async () => {
        await expect(cfg.putWorkspaceConfig(admin, { autonomy_ceiling: "assist" })).rejects.toMatchObject({ status: 403 });
        await expect(cfg.putWorkspaceConfig(admin, { disclosure_text: "No disclosure needed." })).rejects.toMatchObject({ status: 403 });
        // Assist can be chosen at any time (the platform checks it in the background; replies stay drafts until the check passes)
        const assist = await cfg.putWorkspaceConfig(owner, { autonomy_ceiling: "assist", autonomy_level: "assist" });
        expect(assist.settings.autonomy_level).toBe("assist");
        // an admin still cannot raise the ceiling, also not by choosing a higher level
        await expect(cfg.putWorkspaceConfig(admin, { autonomy_level: "autopilot" })).rejects.toMatchObject({ status: 400 });
        const raised = await cfg.putWorkspaceConfig(owner, { autonomy_ceiling: "assist", autonomy_level: "suggest", disclosure_text: "I am the team's AI assistant." });
        expect(raised.settings.autonomy_ceiling).toBe("assist");
        expect(raised.settings.disclosure_text).toBe("I am the team's AI assistant.");
        const lowered = await cfg.putWorkspaceConfig(admin, { autonomy_ceiling: "off" });
        expect(lowered.settings.autonomy_ceiling).toBe("off");
        // lowering applies at once: the working level comes down with the ceiling
        expect(lowered.settings.autonomy_level).toBe("off");
        expect(lowered.adjusted).toContain("autonomy_level");
        await cfg.putWorkspaceConfig(owner, { autonomy_ceiling: "assist", autonomy_level: "suggest" });
    });

    it("autopilot cannot be chosen as a working level in this stage, and the ceiling may hold it", async () => {
        await expect(cfg.putWorkspaceConfig(owner, { autonomy_level: "autopilot" })).rejects.toMatchObject({ status: 400 });
        const v = await cfg.putWorkspaceConfig(owner, { autonomy_ceiling: "autopilot" });
        expect(v.settings.autonomy_ceiling).toBe("autopilot");
        await cfg.putWorkspaceConfig(owner, { autonomy_ceiling: "assist" });
    });

    it("validates ranges and campaign-only fields with violations", async () => {
        await expect(cfg.putWorkspaceConfig(admin, { max_turns: 0 })).rejects.toMatchObject({ status: 400, violations: [expect.objectContaining({ field: "max_turns" })] });
        await expect(cfg.putWorkspaceConfig(admin, { mode: "inherit" })).rejects.toMatchObject({ status: 400 });
        await expect(cfg.putWorkspaceConfig(admin, { knowledge_mode: "replace" })).rejects.toMatchObject({ status: 400 });
        // what a workspace GET returns for the campaign-only fields can be sent back unchanged
        await expect(cfg.putWorkspaceConfig(admin, { mode: "own", knowledge_mode: null, qualification_mode: null })).resolves.toBeTruthy();
        await expect(cfg.putWorkspaceConfig(admin, { reply_delay_min_minutes: 1 })).rejects.toMatchObject({ status: 400 });
        await expect(cfg.putWorkspaceConfig(admin, { reply_delay_min_minutes: 30, reply_delay_max_minutes: 10 })).rejects.toMatchObject({ status: 400 });
        await expect(cfg.putWorkspaceConfig(admin, { nope: 1 })).rejects.toMatchObject({ status: 400 });
    });

    it("a stale revision is a 409 carrying the current config", async () => {
        await expect(cfg.putWorkspaceConfig(admin, { tone: "casual" }, 1)).rejects.toMatchObject({ status: 409, code: "stale" });
    });

    it("publish creates immutable versions; restore creates a draft and publishes nothing", async () => {
        await expect(cfg.publishConfig(viewer, null, {})).rejects.toMatchObject({ status: 403 });
        const p1 = await cfg.publishConfig(admin, null, { note: "First" });
        expect(p1.version).toBe(1);
        expect(p1.config.status).toBe("published");
        await expect(cfg.publishConfig(admin, null, {})).rejects.toMatchObject({ status: 409, code: "no_changes" });

        await cfg.putWorkspaceConfig(admin, { persona: "Ana, v2" });
        const mid = await cfg.getConfig(admin, null);
        expect(mid.status).toBe("draft");
        expect(mid.has_unpublished_changes).toBe(true);
        const p2 = await cfg.publishConfig(admin, null, { note: "Second" });
        expect(p2.version).toBe(2);

        const v1 = await cfg.getVersion(admin, null, 1);
        expect(v1.settings.persona).toBe("Ana from the growth team");
        expect(v1.integrity_ok).toBe(true);
        const list = await cfg.listVersions(viewer, null);
        expect(list.versions.map((v: any) => v.version)).toEqual([2, 1]);
        expect(list.versions[0].is_current).toBe(true);

        const restored = await cfg.restoreVersion(admin, null, 1);
        expect(restored.config.settings.persona).toBe("Ana from the growth team");
        expect(restored.config.status).toBe("draft");
        expect(restored.config.published_version).toBe(2); // restore publishes nothing
        const count = await query(`SELECT COUNT(*) n FROM bot_config_versions WHERE workspace_id = ?`, [WS1]);
        expect(Number(count[0].n)).toBe(2);
        const p3 = await cfg.publishConfig(admin, null, { note: "Back to v1", restored_from_version: 1 });
        expect(p3.version).toBe(3);
        expect((await cfg.listVersions(admin, null)).versions[0].restored_from_version).toBe(1);
    });

    it("versions are never updated by the service and a tampered snapshot is detected and refused", async () => {
        const before = await query(`SELECT hash, settings_json FROM bot_config_versions WHERE workspace_id = ? AND version = 1`, [WS1]);
        await cfg.putWorkspaceConfig(admin, { persona: "Changed after publishing" });
        await cfg.publishConfig(admin, null, { note: "Again" });
        const after = await query(`SELECT hash, settings_json FROM bot_config_versions WHERE workspace_id = ? AND version = 1`, [WS1]);
        assert.deepEqual(after, before);
        await execute(`UPDATE bot_config_versions SET settings_json = REPLACE(settings_json, 'growth', 'tampered') WHERE workspace_id = ? AND version = 1`, [WS1]);
        expect((await cfg.getVersion(admin, null, 1)).integrity_ok).toBe(false);
        await expect(cfg.restoreVersion(admin, null, 1)).rejects.toMatchObject({ status: 409, code: "integrity_failed" });
        await execute(`UPDATE bot_config_versions SET settings_json = REPLACE(settings_json, 'tampered', 'growth') WHERE workspace_id = ? AND version = 1`, [WS1]);
        expect((await cfg.getVersion(admin, null, 1)).integrity_ok).toBe(true);
    });

    it("publish writes an activity event and notifies owners and admins but not the actor", async () => {
        await cfg.putWorkspaceConfig(admin, { tone: "casual" });
        await cfg.publishConfig(admin, null, { note: "Notify test" });
        const events = await query(`SELECT action, payload_json FROM activity_events WHERE workspace_id = ? AND source = 'bot_config'`, [WS1]);
        expect(events.length).toBeGreaterThan(0);
        expect(JSON.parse(events[events.length - 1].payload_json).event).toBe("bot_config_published");
        const notes = await query(`SELECT user_id FROM notifications WHERE workspace_id = ? AND type = 'bot_config_published'`, [WS1]);
        const users = new Set(notes.map((n: any) => n.user_id));
        expect(users.has("b-owner")).toBe(true);
        expect(users.has("b-admin")).toBe(false);
    });

    // -------------------------------------------------------------------- campaign level
    it("tenancy: a campaign of another workspace is the same 404 as a missing one on every campaign call", async () => {
        const missing = "c0000000-0000-4000-8000-0000000000aa";
        for (const id of [CAMPX, missing]) {
            await expect(cfg.getConfig(owner, id)).rejects.toMatchObject({ status: 404 });
            await expect(cfg.putCampaignConfig(owner, id, { persona: "x" })).rejects.toMatchObject({ status: 404 });
            await expect(cfg.publishConfig(owner, id, {})).rejects.toMatchObject({ status: 404 });
            await expect(cfg.listVersions(owner, id)).rejects.toMatchObject({ status: 404 });
            await expect(cfg.getEffectiveConfig(owner, id)).rejects.toMatchObject({ status: 404 });
            await expect(know.listSources(owner, id)).rejects.toMatchObject({ status: 404 });
            await expect(know.attachSource(owner, id, { source_type: "doc", source_id: DOC_OK })).rejects.toMatchObject({ status: 404 });
            await expect(know.createItem(owner, id, { kind: "faq", title: "q", body: "a" })).rejects.toMatchObject({ status: 404 });
            await expect(retrieval.retrieveKnowledge({ workspaceId: WS1, campaignId: id, query: "refund policy" })).rejects.toMatchObject({ status: 404 });
        }
    });

    it("the legacy campaign columns show through for a campaign never opened in the new tab", async () => {
        const e = await cfg.getEffectiveConfig(viewer, CAMP1);
        expect(e.legacy).toMatchObject({ live_loop_enabled: true, goal: "schedule_meeting", goal_mapped: "book_meeting", max_exchanges: 5, sop_document_id: "sop-legacy" });
        expect(e.fields.goal).toMatchObject({ value: "book_meeting", source: "overridden", origin: "legacy" });
        expect(e.fields.max_turns).toMatchObject({ value: 5, origin: "legacy" });
        expect(e.fields.instructions).toMatchObject({ value: "Be brief and kind.", origin: "legacy" });
        expect(e.knowledge.mode.value).toBe("extend");
        expect(e.knowledge.sources.map((s: any) => s.source_id)).toContain("sop-legacy");
        const legacyRow = await query(`SELECT enable_ai_conversation, ai_conversation_goal, ai_conversation_max_exchanges, ai_conversation_sop_document_id FROM campaigns WHERE id = ?`, [CAMP1]);
        expect(legacyRow[0]).toMatchObject({ ai_conversation_goal: "schedule_meeting", ai_conversation_max_exchanges: 5, ai_conversation_sop_document_id: "sop-legacy" });
    });

    it("campaign roles and the ceiling: viewers read, members set values at or below the ceiling, never above", async () => {
        await expect(cfg.putCampaignConfig(viewer, CAMP2, { persona: "x" })).rejects.toMatchObject({ status: 403 });
        await expect(cfg.putCampaignConfig(member, CAMP2, { autonomy_ceiling: "assist" })).rejects.toMatchObject({ status: 400 });
        // ceiling is assist here: Assist can be chosen at once, no test first (the runtime keeps drafts until the platform's check passes)
        expect((await cfg.putCampaignConfig(member, CAMP2, { autonomy_level: "assist" })).settings.autonomy_level).toBe("assist");
        await cfg.putCampaignConfig(member, CAMP2, { autonomy_level: null });
        // above the workspace ceiling stays refused (an owner's permission rule, not a test)
        await expect(cfg.putCampaignConfig(member, CAMP2, { autonomy_level: "autopilot" })).rejects.toMatchObject({ status: 400 });
        const CAMP3 = "c0000000-0000-4000-8000-000000000003";
        await execute(`INSERT INTO campaigns (id, name, workspace_id, lead_sheet_id) VALUES (?, 'Assist campaign', ?, 'sheet-a')`, [CAMP3, WS1]);
        await cfg.putCampaignConfig(member, CAMP3, { persona: "Assist persona" });
        await cfg.publishConfig(member, CAMP3, { note: "assist" });
        await openGate(WS1, CAMP3);
        const ok = await cfg.putCampaignConfig(member, CAMP3, { autonomy_level: "assist" });
        expect(ok.settings.autonomy_level).toBe("assist");
        await execute(`DELETE FROM campaigns WHERE id = ? AND workspace_id = ?`, [CAMP3, WS1]);
        await cfg.putWorkspaceConfig(admin, { autonomy_level: "suggest" });
        await expect(cfg.putCampaignConfig(member, CAMP2, { autonomy_level: "autopilot" })).rejects.toMatchObject({ status: 400 });
        const back = await cfg.putCampaignConfig(member, CAMP2, { autonomy_level: "suggest" });
        expect(back.settings.autonomy_level).toBe("suggest");
        await cfg.putCampaignConfig(member, CAMP2, { autonomy_level: null });
    });

    it("effective config: markers, stricter-wins and the campaign mode", async () => {
        await cfg.putWorkspaceConfig(admin, { max_turns: 6, caps: { max_messages_per_day: 20 }, banned_topics: ["politics"], pricing_policy: "range_only" });
        await cfg.publishConfig(admin, null, { note: "caps" });
        await cfg.putCampaignConfig(member, CAMP2, {
            persona: "Campaign persona", max_turns: 12, caps: { max_messages_per_day: 10 }, banned_topics: ["religion", "Politics"], pricing_policy: "quote_allowed",
            handoff_rules: [{ trigger: "mentions a competitor" }],
        });
        // mode inherit: content from the workspace, safety fields still honoured
        let e = await cfg.getEffectiveConfig(viewer, CAMP2);
        expect(e.fields.persona.source).toBe("inherited");
        expect(e.fields.max_turns).toMatchObject({ value: 6, source: "inherited", limited: true });
        expect(e.fields.caps.max_messages_per_day).toMatchObject({ value: 10, source: "overridden" });
        expect(e.fields.banned_topics.value).toEqual(["politics", "religion"]);
        expect(e.fields.pricing_policy).toMatchObject({ value: "range_only", limited: true });
        expect(e.fields.handoff_rules.value.custom.map((r: any) => r.trigger)).toEqual(["mentions a competitor"]);
        expect(e.fields.handoff_rules.value.locked.length).toBeGreaterThan(0);
        // its own bot: content overrides apply
        await cfg.putCampaignConfig(member, CAMP2, { mode: "own" });
        e = await cfg.getEffectiveConfig(viewer, CAMP2);
        expect(e.fields.persona).toMatchObject({ value: "Campaign persona", source: "overridden" });
        expect(e.fields.persona.workspace_value).toBe("Changed after publishing");
        expect(e.knowledge.mode.value).toBe("replace");
        // reset to inherited
        await cfg.putCampaignConfig(member, CAMP2, { persona: null });
        e = await cfg.getEffectiveConfig(viewer, CAMP2);
        expect(e.fields.persona.source).toBe("inherited");
    });

    it("published view ignores unpublished campaign edits", async () => {
        const pub = await cfg.getEffectiveConfig(viewer, CAMP2, "published");
        expect(pub.fields.persona.source).toBe("inherited");
        expect(pub.campaign.published_version).toBeNull();
        await cfg.publishConfig(member, CAMP2, { note: "go" });
        const after = await cfg.getEffectiveConfig(viewer, CAMP2, "published");
        expect(after.campaign.published_version).toBe(1);
        expect(after.fields.caps.max_messages_per_day.value).toBe(10);
    });

    // -------------------------------------------------------------------- knowledge sources
    it("attaching sources: foreign ids are 404, lead files and hidden docs are refused, roles apply", async () => {
        await expect(know.attachSource(member, null, { source_type: "doc", source_id: DOC_OK })).rejects.toMatchObject({ status: 403 });
        await expect(know.attachSource(viewer, CAMP2, { source_type: "doc", source_id: DOC_OK })).rejects.toMatchObject({ status: 403 });
        await expect(know.attachSource(admin, null, { source_type: "doc", source_id: DOC_X })).rejects.toMatchObject({ status: 404 });
        await expect(know.attachSource(admin, null, { source_type: "file", source_id: FILE_X })).rejects.toMatchObject({ status: 404 });
        await expect(know.attachSource(admin, null, { source_type: "sop_document", source_id: "sop-x" })).rejects.toMatchObject({ status: 404 });
        await expect(know.attachSource(admin, null, { source_type: "doc", source_id: "d0000000-0000-4000-8000-0000000000aa" })).rejects.toMatchObject({ status: 404 });
        await expect(know.attachSource(admin, null, { source_type: "file", source_id: FILE_LEAD })).rejects.toMatchObject({ status: 422, code: "not_eligible" });
        await expect(know.attachSource(admin, null, { source_type: "file", source_id: FILE_CHAT })).rejects.toMatchObject({ status: 422, code: "not_eligible" });
        await expect(know.attachSource(admin, null, { source_type: "doc", source_id: DOC_PRIVATE })).rejects.toMatchObject({ status: 422 });
        await expect(know.attachSource(admin, null, { source_type: "doc", source_id: DOC_HIDDEN })).rejects.toMatchObject({ status: 422 });

        const a = await know.attachSource(admin, null, { source_type: "sop_document", source_id: "sop-a", classification: "shareable" });
        expect(a).toMatchObject({ title: "Onboarding SOP", classification: "shareable", available: true });
        await know.attachSource(admin, null, { source_type: "doc", source_id: DOC_OK, classification: "shareable" });
        await know.attachSource(admin, null, { source_type: "file", source_id: FILE_OK }); // not classified yet
        const listed = await know.listSources(viewer, null);
        expect(listed.sources.map((s: any) => s.source_id).sort()).toEqual(["sop-a", DOC_OK, FILE_OK].sort());
        const attachable = await know.listAttachable(viewer, null, {});
        const ids = attachable.items.map((i: any) => `${i.source_type}:${i.source_id}`);
        expect(ids).toContain("sop_document:sop-b");
        expect(ids).toContain(`doc:${DOC_OK}`);
        expect(ids).not.toContain(`doc:${DOC_PRIVATE}`);
        expect(ids).not.toContain(`doc:${DOC_HIDDEN}`);
        expect(ids).not.toContain(`file:${FILE_LEAD}`);
        expect(ids).not.toContain(`file:${FILE_CHAT}`);
        expect(ids.some((i: string) => i.includes("sop-x") || i.includes(DOC_X) || i.includes(FILE_X))).toBe(false);
    });

    it("items: CRUD with the class on the source row, quote_allowed rules, scopes and roles", async () => {
        await expect(know.createItem(member, null, { kind: "faq", title: "q", body: "a" })).rejects.toMatchObject({ status: 403 });
        await expect(know.createItem(admin, null, { kind: "faq", title: "q", body: "a", quote_allowed: true })).rejects.toMatchObject({ status: 400 });
        await expect(know.createItem(admin, null, { kind: "pricing_item", title: "Pro", body: "x", quote_allowed: true })).rejects.toMatchObject({ status: 400 });
        const faq = await know.createItem(admin, null, { kind: "faq", title: "How long does onboarding take?", body: "Usually two weeks.", classification: "shareable" });
        expect(faq).toMatchObject({ kind: "faq", classification: "shareable", enabled: true });
        const price = await know.createItem(admin, null, { kind: "pricing_item", title: "Pro plan", body: "Includes ten seats and priority support.", amount_text: "USD 99 per month", quote_allowed: true, classification: "shareable" });
        expect(price.quote_allowed).toBe(true);
        await know.createItem(admin, null, { kind: "objection", title: "It is too expensive", body: "Acknowledge, then ask what budget they had in mind. Never discount.", classification: "internal" });
        await know.createItem(admin, null, { kind: "product_fact", title: "Supported regions", body: "We support the EU, the UK and India." });
        const updated = await know.updateItem(admin, null, faq.id, { body: "Usually two weeks from kickoff." });
        expect(updated.body).toBe("Usually two weeks from kickoff.");
        const classified = await know.updateItem(admin, null, faq.id, { classification: "internal" });
        expect(classified.classification).toBe("internal");
        await know.updateItem(admin, null, faq.id, { classification: "shareable" });
        // campaign-scope item belongs to that campaign only
        const cItem = await know.createItem(member, CAMP2, { kind: "faq", title: "Berlin hiring FAQ", body: "We run Berlin meetups monthly.", classification: "shareable" });
        expect(cItem.scope).toBe("campaign");
        await expect(know.updateItem(admin, null, cItem.id, { body: "x" })).rejects.toMatchObject({ status: 404 });
        await expect(know.attachSource(member, CAMP1, { source_type: "faq", source_id: cItem.id })).rejects.toMatchObject({ status: 404 });
        // a refused request leaves no config row behind
        expect((await query(`SELECT COUNT(*) n FROM bot_configs WHERE workspace_id = ? AND campaign_id = ?`, [WS1, CAMP1]))[0].n).toSatisfy((n: any) => Number(n) === 0);
        const wsItems = await know.listItems(viewer, null);
        expect(wsItems.items.length).toBe(4);
        expect((await know.listItems(viewer, CAMP2)).items.map((i: any) => i.id)).toEqual([cItem.id]);
        const tmp = await know.createItem(admin, null, { kind: "faq", title: "Temporary", body: "Gone soon." });
        await know.deleteItem(admin, null, tmp.id);
        expect(Number((await query(`SELECT COUNT(*) n FROM bot_knowledge_sources WHERE workspace_id = ? AND source_id = ?`, [WS1, tmp.id]))[0].n)).toBe(0);
        await expect(know.deleteItem(admin, null, tmp.id)).rejects.toMatchObject({ status: 404 });
    });

    // -------------------------------------------------------------------- retrieval
    const ask = (q: string, campaignId: string | null = null, extra: any = {}) => retrieval.retrieveKnowledge({ workspaceId: WS1, campaignId, query: q, use: "draft", ...extra });
    const lastFilteredQuery = () => [...fetchLog].reverse().find((f) => f.url.endsWith("/query") && f.body?.filter);

    it("retrieves from items, docs and files by database text, marks classes and never quotes internal text", async () => {
        const faq = await ask("How long does onboarding take?");
        expect(faq.unknown).toBe(false);
        expect(faq.chunks[0]).toMatchObject({ source_type: "faq", classification: "shareable", quotable: true });
        expect(faq.chunks[0].text).toContain("two weeks");

        const refund = await ask("What is your refund policy?");
        expect(refund.chunks[0]).toMatchObject({ source_type: "doc", source_id: DOC_OK });
        expect(refund.chunks[0].title).toContain("Refund policy");
        expect(refund.chunks[0].text).toContain("30 days");

        const file = await ask("Did Acme reduce hiring time with the shortlist service?");
        expect(file.chunks.some((c: any) => c.source_type === "file" && c.source_id === FILE_OK)).toBe(true);
        // unclassified file counts as internal
        expect(file.chunks.find((c: any) => c.source_type === "file").classification).toBe("internal");
        expect(file.chunks.find((c: any) => c.source_type === "file").quotable).toBe(false);

        const objection = await ask("It is too expensive for us");
        const o = objection.chunks.find((c: any) => c.source_type === "objection");
        expect(o).toMatchObject({ classification: "internal", quotable: false });
        for (const res of [faq, refund, file, objection]) for (const c of res.chunks) if (c.classification === "internal") expect(c.quotable).toBe(false);
    });

    it("lead attachments are never retrieved even if a row slipped into the source table", async () => {
        const cfgRow = await store.getConfigRow(WS1, { scope: "workspace", campaignId: null });
        await execute(`INSERT INTO bot_knowledge_sources (id, workspace_id, config_id, source_type, source_id, classification, enabled) VALUES (UUID(), ?, ?, 'file', ?, 'shareable', 1), (UUID(), ?, ?, 'file', ?, 'shareable', 1)`, [WS1, cfgRow.id, FILE_LEAD, WS1, cfgRow.id, FILE_CHAT]);
        const res = await ask("Pricing is free for everyone");
        expect(res.chunks.every((c: any) => c.source_id !== FILE_LEAD && c.source_id !== FILE_CHAT)).toBe(true);
        expect(res.unknown).toBe(true);
        await execute(`DELETE FROM bot_knowledge_sources WHERE workspace_id = ? AND source_id IN (?, ?)`, [WS1, FILE_LEAD, FILE_CHAT]);
    });

    it("pricing amounts appear only when the item and the effective pricing policy both allow quoting", async () => {
        const handoff = await ask("What does the Pro plan cost with priority support?");
        const p1 = handoff.chunks.find((c: any) => c.source_type === "pricing_item");
        expect(p1).toBeTruthy();
        expect(p1.text).not.toContain("USD 99"); // workspace policy is range_only
        await cfg.putWorkspaceConfig(admin, { pricing_policy: "quote_allowed" });
        const allowed = await ask("What does the Pro plan cost with priority support?");
        expect(allowed.chunks.find((c: any) => c.source_type === "pricing_item").text).toContain("USD 99 per month");
        await cfg.putWorkspaceConfig(admin, { pricing_policy: "range_only" });
    });

    it("SOP: the request carries the workspace filter and the selected document ids, and the text comes from the database", async () => {
        vectorMatches = () => [{ id: "sop-a_0", score: 0.82, metadata: { workspaceId: WS1, document_id: "sop-a", document_name: "Onboarding SOP", chunk_index: 0, text: "TRUNCATED META TEXT" } }];
        const res = await ask("What happens on day one of onboarding?", null, { minLexicalScore: 0.99 });
        const q = lastFilteredQuery()!;
        expect(q.body.filter.workspaceId).toEqual({ $eq: WS1 });
        expect(q.body.filter.document_id).toEqual({ $in: ["sop-a"] });
        const chunk = res.chunks.find((c: any) => c.source_type === "sop_document");
        expect(chunk.text).toContain("assign a coordinator on day one");
        expect(chunk.text).not.toContain("TRUNCATED");
        expect(chunk.score).toBe(0.82);
    });

    it("a campaign's own document set drives the Cloudflare filter (replace) and the workspace set is not used", async () => {
        await know.attachSource(member, CAMP2, { source_type: "sop_document", source_id: "sop-b", classification: "shareable" });
        vectorMatches = (_u, body) => (body.filter?.document_id?.$in ?? []).includes("sop-b")
            ? [{ id: "sop-b_0", score: 0.9, metadata: { workspaceId: WS1, document_id: "sop-b", chunk_index: 0 } }] : [];
        const res = await ask("Do enterprise customers get a success manager?", CAMP2, { minLexicalScore: 0.99 });
        expect(lastFilteredQuery()!.body.filter.document_id).toEqual({ $in: ["sop-b"] });
        expect(res.diagnostics.knowledge_mode).toBe("replace");
        expect(res.chunks.map((c: any) => c.source_id)).toEqual(["sop-b"]);
        // the workspace doc is not in this campaign's set
        vectorMatches = () => [];
        const refund = await ask("What is your refund policy?", CAMP2);
        expect(refund.chunks.some((c: any) => c.source_id === DOC_OK)).toBe(false);
        expect(refund.unknown).toBe(true);
        // extend: both sets
        await cfg.putCampaignConfig(member, CAMP2, { knowledge_mode: "extend" });
        const both = await ask("What is your refund policy?", CAMP2);
        expect(both.chunks.some((c: any) => c.source_id === DOC_OK)).toBe(true);
        // restrict: only workspace sources the campaign selected (sop-b is not a workspace source, so nothing)
        await cfg.putCampaignConfig(member, CAMP2, { knowledge_mode: "restrict" });
        const restricted = await ask("What is your refund policy?", CAMP2);
        expect(restricted.unknown).toBe(true);
        await know.attachSource(member, CAMP2, { source_type: "doc", source_id: DOC_OK });
        expect((await ask("What is your refund policy?", CAMP2)).chunks.some((c: any) => c.source_id === DOC_OK)).toBe(true);
        // inherit
        await cfg.putCampaignConfig(member, CAMP2, { mode: "inherit" });
        expect((await ask("What is your refund policy?", CAMP2)).diagnostics.knowledge_mode).toBe("inherit");
    });

    it("a failed filtered query skips the SOP part and never searches globally", async () => {
        failFiltered = true;
        fetchLog.length = 0;
        const res = await ask("What happens on day one of onboarding?", null, { minLexicalScore: 0.99 });
        failFiltered = false;
        expect(res.warnings).toContain("vector_query_failed");
        expect(res.chunks.some((c: any) => c.source_type === "sop_document")).toBe(false);
        expect(fetchLog.filter((f) => f.url.endsWith("/query") && !f.body?.filter)).toHaveLength(0);
    });

    it("fallback only keeps vectors proven to belong to the workspace, and drops legacy vectors without a workspace tag", async () => {
        fetchLog.length = 0;
        vectorMatches = (_u, body) => {
            if (body.filter) return []; // metadata indexes missing: the filtered query is silently empty
            return [
                { id: "sop-a_7", score: 0.95, metadata: { document_id: "sop-a", chunk_index: 7 } }, // legacy: no workspace tag
                { id: "sop-x_0", score: 0.99, metadata: { workspaceId: WS2, document_id: "sop-x", chunk_index: 0 } }, // another tenant
                { id: "sop-a_0", score: 0.7, metadata: { workspaceId: WS1, document_id: "sop-a", chunk_index: 0 } }, // proven
                { id: "sop-b_0", score: 0.9, metadata: { workspaceId: WS1, document_id: "sop-b", chunk_index: 0 } }, // proven but not selected
                { id: "sop-a_0", score: 0.6, metadata: { workspaceId: WS2, document_id: "sop-a", chunk_index: 0 } }, // tagged for another workspace
            ];
        };
        const res = await ask("What happens on day one of onboarding?", null, { minLexicalScore: 0.99 });
        const sop = res.chunks.filter((c: any) => c.source_type === "sop_document");
        expect(sop.map((c: any) => `${c.source_id}#${c.ref}`)).toEqual(["sop-a#0"]);
        expect(res.warnings).toContain("legacy_vectors_dropped");
        expect(fetchLog.some((f) => f.url.endsWith("/query") && !f.body?.filter)).toBe(true);
        expect(JSON.stringify(res)).not.toContain("SECRET");
        expect(JSON.stringify(res)).not.toContain("before the workspace tag");
    });

    it("a filter that is silently ignored is detected: foreign vectors in the filtered answer are dropped", async () => {
        vectorMatches = () => [
            { id: "sop-x_0", score: 0.99, metadata: { workspaceId: WS2, document_id: "sop-x", chunk_index: 0 } },
            { id: "sop-a_0", score: 0.8, metadata: { workspaceId: WS1, document_id: "sop-a", chunk_index: 0 } },
        ];
        const res = await ask("What happens on day one of onboarding?", null, { minLexicalScore: 0.99 });
        expect(res.warnings).toContain("vector_filter_not_applied");
        expect(res.chunks.map((c: any) => c.source_id)).toEqual(["sop-a"]);
    });

    it("a vector whose chunk row is missing or belongs to another workspace is dropped (text of record only)", async () => {
        vectorMatches = () => [{ id: "sop-a_99", score: 0.9, metadata: { workspaceId: WS1, document_id: "sop-a", chunk_index: 99, text: "ghost" } }];
        const res = await ask("What happens on day one of onboarding?", null, { minLexicalScore: 0.99 });
        expect(res.chunks).toHaveLength(0);
        expect(res.unknown).toBe(true);
    });

    it("unknown is true when nothing clears the threshold, and below-threshold vectors are not returned", async () => {
        vectorMatches = () => [{ id: "sop-a_0", score: 0.3, metadata: { workspaceId: WS1, document_id: "sop-a", chunk_index: 0 } }];
        const res = await ask("Do you sponsor football clubs?", null);
        expect(res.unknown).toBe(true);
        expect(res.chunks).toEqual([]);
        expect((await ask("the and of")).unknown).toBe(true);
    });

    it("tenancy: another workspace never sees these sources, and the legacy SOP of a campaign is retrieved for that campaign", async () => {
        const other = await retrieval.retrieveKnowledge({ workspaceId: WS2, query: "refund policy onboarding", use: "draft" });
        expect(other.unknown).toBe(true);
        expect(other.warnings).toContain("no_knowledge_sources");
        vectorMatches = (_u, body) => (body.filter?.document_id?.$in ?? []).includes("sop-legacy")
            ? [{ id: "sop-legacy_0", score: 0.8, metadata: { workspaceId: WS1, document_id: "sop-legacy", chunk_index: 0 } }] : [];
        const res = await retrieval.retrieveKnowledge({ workspaceId: WS1, campaignId: CAMP1, query: "How should we greet people by name?", use: "published", minLexicalScore: 0.99 });
        expect(res.chunks.find((c: any) => c.source_id === "sop-legacy")).toMatchObject({ source_type: "sop_document", classification: "shareable" });
    });

    // -------------------------------------------------------------------- health and the index check
    it("health counts sources without a class and not-indexed SOP documents", async () => {
        await execute(`INSERT INTO storage_objects (bucket_id, file_id, workspace_id) VALUES ('sop', 'sop-empty', ?)`, [WS1]);
        await know.attachSource(admin, null, { source_type: "sop_document", source_id: "sop-empty" });
        const h = await know.knowledgeHealth(viewer);
        expect(h.sop_documents.attached).toBeGreaterThanOrEqual(2);
        expect(h.sop_documents.not_indexed.map((d: any) => d.source_id)).toContain("sop-empty");
        expect(h.sources.unclassified).toBeGreaterThanOrEqual(2);
        expect(h.notes.join(" ")).toContain("no class yet");
    });

    it("checkVectorizeMetadataIndexes only reads and reports a missing campaign index as optional", async () => {
        fetchLog.length = 0;
        vectorMatches = () => [];
        const check = await retrieval.checkVectorizeMetadataIndexes();
        expect(check.ok).toBe(true);
        expect(check.indexes).toMatchObject({ workspaceId: "present", document_id: "present", campaignId: "missing", userId: "missing" });
        expect(check.missing_required).toEqual([]);
        expect(fetchLog.map((f) => f.url.split("/vectorize/v2/indexes/test-index")[1])).toEqual(["/metadata_index/list", "/query"]);
        expect(fetchLog.every((f) => !/create|insert|delete|upsert/.test(f.url))).toBe(true);
        // a filter that is ignored (the probe finds vectors) is reported as broken
        vectorMatches = () => [{ id: "v", score: 1 }];
        const broken = await retrieval.checkVectorizeMetadataIndexes();
        expect(broken.ok).toBe(false);
        expect(broken.probe.filter_applied).toBe(false);
        vectorMatches = () => [];
    });
});
