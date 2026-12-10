import { monitorLimitForWorkspace } from "../../services/seat-assignments.service.js";
import { z } from "zod";
import { query, queryOne, execute } from "@plutomis/db";
import { randomUUID } from "node:crypto";
import { documentIdSchema, workspaceIdSchema } from "../../lib/ids.js";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { checkDraftQuota, generatePostFromTrend } from "../../services/trends/generate-post.service.js";
import { reviseText } from "../../services/ai/post-draft.js";
import { reserveCredits, withUsageScope } from "../../services/ai-credits/meter.js";
import { approveGeneratedPost } from "../../services/trends/approve-to-scheduled.service.js";
import { editScheduledAiPost, unscheduleAiPost } from "../../services/trends/scheduled-ai-post.service.js";
import { getWorkspaceKeywords, keywordsJson } from "../../services/shared-keywords.service.js";
import { reconcileManagedMonitor, setWorkspaceKeywords } from "../../services/shared-keywords-write.service.js";
import { realDb } from "../../services/business-profile/profile.service.js";
// ---------------------------------------------------------------------------
// Zod schemas
// ---------------------------------------------------------------------------
const GENERATE_BODY = z.object({
    workspace_id: workspaceIdSchema,
    template_id: documentIdSchema.optional(),
    post_content_config_id: z.string().min(1).optional(), // Phase 11: use specific config
});
const APPROVE_BODY = z.object({
    workspace_id: workspaceIdSchema,
    linkedin_account_id: documentIdSchema,
    scheduled_for: z.string().datetime(),
    timezone: z.string().default("UTC"),
    external_link: z.string().url().max(1000).optional().nullable(),
});
const TOPICS_LIST_BODY = z.object({
    workspace_id: workspaceIdSchema,
    status: z.enum(["active", "used", "expired", "dismissed"]).default("active"),
    min_score: z.number().int().min(0).max(100).optional(),
    limit: z.number().int().min(1).max(100).default(50),
});
const GENERATED_LIST_BODY = z.object({
    workspace_id: workspaceIdSchema,
    status: z.enum(["draft", "review", "scheduled", "published", "rejected"]).optional(),
    limit: z.number().int().min(1).max(100).default(50),
});
const GENERATED_UPDATE_BODY = z.object({
    id: documentIdSchema,
    workspace_id: workspaceIdSchema,
    content: z.string().min(1).max(10000).optional(),
    template_id: documentIdSchema.optional(),
});
/** Refine: an instruction applied to the post as it is ("shorter", "make the hook a number"). Returns the revised text; nothing is saved. */
const GENERATED_REVISE_BODY = z.object({
    workspace_id: workspaceIdSchema,
    instruction: z.string().trim().min(2).max(600),
    /** the text in the editor, when the person changed it since the draft was saved */
    content: z.string().min(1).max(10000).optional(),
});
/** Edit an approved AI post before it goes out: any of its text, time, time zone, account and link. */
const GENERATED_RESCHEDULE_BODY = z.object({
    workspace_id: workspaceIdSchema,
    content: z.string().min(1).max(10000).optional(),
    scheduled_for: z.string().datetime().optional(),
    timezone: z.string().min(1).max(64).optional(),
    linkedin_account_id: documentIdSchema.optional(),
    external_link: z.string().url().max(1000).optional().nullable(),
});
/** Why an edit or cancel of a scheduled AI post was refused, in words, and the status code it gets. */
const SCHEDULED_AI_POST_ERRORS = {
    not_found: [404, "Post not found"],
    not_scheduled: [409, "This post is not scheduled."],
    too_late: [409, "This post is already being published (or is due within a minute), so it can no longer be changed."],
    time_in_past: [400, "Pick a time at least a minute from now."],
    empty_content: [400, "The post is empty."],
    linkedin_account_not_found: [400, "That LinkedIn account was not found."],
    linkedin_account_workspace_mismatch: [400, "That LinkedIn account belongs to another workspace."],
    linkedin_account_not_active: [400, "That LinkedIn account is not active. Reconnect it first."],
};
const CALENDAR_BODY = z.object({
    workspace_id: workspaceIdSchema,
    from: z.string().datetime(),
    to: z.string().datetime(),
});
// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
const trendsRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    // All trend monitor endpoints (create, update, delete, run, dismiss,
    // approve, generate) require a fresh seat-subscription verification
    // (seats_verified_at within 24h). This blocks a DB attacker from
    // creating monitors after a tampered active_seats=100.
    // Read-only endpoints (list, get, calendar) are also gated so that
    // stale-state users see a clear "refresh from /billing" message
    // rather than a confusing partial view.
    // -- Topics ---------------------------------------------------------------
    fastify.post("/api/v1/trends/topics/list", async (req, reply) => {
        const body = TOPICS_LIST_BODY.parse(req.body);
        const conds = ["workspace_id = ?", "status = ?"];
        const params = [body.workspace_id, body.status];
        if (body.min_score !== undefined) {
            conds.push("trending_score >= ?");
            params.push(body.min_score);
        }
        params.push(body.limit);
        const rows = await query(`SELECT * FROM trending_topics WHERE ${conds.join(" AND ")}
       ORDER BY trending_score DESC, first_seen_at DESC LIMIT ?`, params);
        return reply.send({ success: true, data: rows });
    });
    fastify.post("/api/v1/trends/topics/:id/dismiss", async (req, reply) => {
        const { id } = req.params;
        const body = z.object({ workspace_id: workspaceIdSchema }).parse(req.body);
        await execute(`UPDATE trending_topics SET status = 'dismissed' WHERE id = ? AND workspace_id = ?`, [id, body.workspace_id]);
        return reply.send({ success: true, dismissed: true });
    });
    // -- Single topic detail (rich AI analysis) ---------------------------------
    // Returns one trending_topic with all AI-analyzed fields, plus related info
    // (monitor name, source info, generated posts that came from this topic).
    fastify.post("/api/v1/trends/topics/:id/get", async (req, reply) => {
        const { id } = req.params;
        const body = z.object({ workspace_id: workspaceIdSchema }).parse(req.body);
        const topic = await queryOne(`SELECT * FROM trending_topics WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, body.workspace_id]);
        if (!topic) {
            return reply.code(404).send({ success: false, error: { code: "not_found", message: "Topic not found" } });
        }
        // Get monitor name (if any)
        let monitor = null;
        if (topic.monitor_id) {
            const row = await queryOne(`SELECT name FROM trend_monitors WHERE id = ? LIMIT 1`, [topic.monitor_id]);
            monitor = row ? { name: row.name } : null;
        }
        // Note: trending_topics.source_id is the monitor_id (set by aggregation.service
        // as monitor.id). There is no separate `trend_sources` table — that was removed
        // during the Phase 9 migration. The monitor block above already returns the
        // monitor info, so source_name/source_type are sourced from the monitor here.
        const source_name = monitor?.name ?? null;
        const source_type = "monitor";
        // Posts generated from this trend. generate-post writes the trend_id column; this used to look for
        // it inside payload_json (never written) among the workspace's 10 newest posts, so the list was
        // always empty.
        const linkedPosts = await query(`SELECT id, content, status, created_at
       FROM generated_posts
       WHERE workspace_id = ? AND trend_id = ?
       ORDER BY created_at DESC LIMIT 20`, [body.workspace_id, id]);
        return reply.send({
            success: true,
            data: {
                topic,
                monitor_name: monitor?.name ?? null,
                source_name,
                source_type,
                generated_posts: linkedPosts,
            },
        });
    });
    // -- Generate ------------------------------------------------------------
    fastify.post("/api/v1/trends/topics/:id/generate", async (req, reply) => {
        const { id } = req.params;
        const body = GENERATE_BODY.parse(req.body);
        const result = await generatePostFromTrend(fastify.db, req.log, {
            trend_id: id,
            template_id: body.template_id ?? null,
            post_content_config_id: body.post_content_config_id ?? null, // Phase 11
            user_id: req.auth.userId,
            workspace_id: body.workspace_id,
        });
        if (!result.ok) {
            if (result.reason === "credits_exhausted")
                return reply.code(402).send({ success: false, reason: result.reason, error: "Your workspace has used all of its AI credits. An owner or admin can add credits in Settings > Usage and credits.", code: "ai_credits_exhausted" });
            if (result.reason === "quota_exceeded")
                return reply.code(429).send({ success: false, reason: result.reason, code: "post_draft_daily_limit", error: (result as { error?: string }).error });
            return reply.code(400).send({ success: false, reason: result.reason });
        }
        return reply.send({ success: true, data: result });
    });
    // -- Generated posts -----------------------------------------------------
    fastify.post("/api/v1/trends/generated/list", async (req, reply) => {
        const body = GENERATED_LIST_BODY.parse(req.body);
        const conds = ["workspace_id = ?"];
        const params = [body.workspace_id];
        if (body.status) {
            conds.push("status = ?");
            params.push(body.status);
        }
        params.push(body.limit);
        const rows = await query(`SELECT * FROM generated_posts WHERE ${conds.join(" AND ")}
       ORDER BY created_at DESC LIMIT ?`, params);
        return reply.send({ success: true, data: rows });
    });
    fastify.post("/api/v1/trends/generated/update", async (req, reply) => {
        const body = GENERATED_UPDATE_BODY.parse(req.body);
        const set = ["updated_at = NOW(3)"];
        const params = [];
        if (body.content !== undefined) {
            set.push("content = ?");
            params.push(body.content);
        }
        if (body.template_id !== undefined) {
            set.push("template_id = ?");
            params.push(body.template_id);
        }
        params.push(body.id, body.workspace_id);
        await execute(`UPDATE generated_posts SET ${set.join(", ")}
       WHERE id = ? AND workspace_id = ? AND status IN ('draft','review')`, params);
        await execute(`INSERT INTO post_generation_history
         (id, workspace_id, generated_post_id, action, new_status, created_at)
       VALUES (?, ?, ?, 'edited', 'review', NOW(3))`, [randomUUID(), body.workspace_id, body.id]);
        return reply.send({ success: true, updated: true });
    });
    // Refine (2026-11-20): the dialog used to write a brand new post from the trend and paste the instruction under it as "--- Refinement
    // notes: ...", so the instruction was never applied and ended up in the post. Now the instruction is applied to the post itself.
    fastify.post("/api/v1/trends/generated/:id/revise", async (req: any, reply) => {
        const id = documentIdSchema.parse(req.params.id);
        const body = GENERATED_REVISE_BODY.parse(req.body);
        const post = await queryOne(`SELECT id, content FROM generated_posts WHERE id = ? AND workspace_id = ? AND status IN ('draft','review') LIMIT 1`, [id, body.workspace_id]);
        if (!post) return reply.code(404).send({ success: false, error: "Post not found" });
        const quota = await checkDraftQuota(fastify.db, body.workspace_id, req.log);
        if (!quota.ok) return reply.code(429).send({ success: false, reason: "quota_exceeded", code: "post_draft_daily_limit", error: quota.message });
        try {
            const credit = await reserveCredits({ workspaceId: body.workspace_id, userId: req.auth?.userId ?? null, action: "content.post_draft", idempotencyKey: `post-revise:${randomUUID()}`, entity: { type: "generated_post", id } }, { log: req.log });
            if (credit.blocked) return reply.code(402).send({ success: false, error: "AI credits used up" });
            const revised = await withUsageScope(credit, { workspaceId: body.workspace_id, action: "content.post_draft" }, () => reviseText({ content: body.content ?? post.content, instruction: body.instruction }, { log: req.log }));
            if (!revised.ok) {
                await credit.refund("The post was not revised");
                return reply.code(503).send({ success: false, error: "The writing model failed. Try again in a moment." });
            }
            await quota.spend();
            return reply.send({ success: true, data: { content: revised.content } });
        }
        finally {
            await quota.release(); // gives the slot back unless the revision came out
        }
    });
    fastify.post("/api/v1/trends/generated/:id/approve", async (req, reply) => {
        const { id } = req.params;
        const body = APPROVE_BODY.parse(req.body);
        const result = await approveGeneratedPost(fastify.db, req.log, {
            workspace_id: body.workspace_id,
            user_id: req.auth.userId,
            input: {
                generated_post_id: id,
                linkedin_account_id: body.linkedin_account_id,
                scheduled_for: new Date(body.scheduled_for),
                timezone: body.timezone,
                external_link: body.external_link,
            },
        });
        if (!result.ok)
            return reply.code(400).send({ success: false, reason: result.reason });
        return reply.send({ success: true, data: { scheduled_post_id: result.scheduled_post_id } });
    });
    // Edit and cancel an approved AI post before it goes out (see services/trends/scheduled-ai-post.service.ts for the guards).
    fastify.post("/api/v1/trends/generated/:id/reschedule", async (req: any, reply: any) => {
        const id = documentIdSchema.parse(req.params.id);
        const body = GENERATED_RESCHEDULE_BODY.parse(req.body);
        const result = await editScheduledAiPost(body.workspace_id, id, {
            content: body.content,
            scheduled_for: body.scheduled_for ? new Date(body.scheduled_for) : undefined,
            timezone: body.timezone,
            linkedin_account_id: body.linkedin_account_id,
            external_link: body.external_link,
        });
        if (!result.ok) {
            const [code, error] = SCHEDULED_AI_POST_ERRORS[result.reason];
            return reply.code(code).send({ success: false, reason: result.reason, error });
        }
        return reply.send({ success: true, updated: true });
    });
    fastify.post("/api/v1/trends/generated/:id/unschedule", async (req: any, reply: any) => {
        const id = documentIdSchema.parse(req.params.id);
        const body = z.object({ workspace_id: workspaceIdSchema }).parse(req.body);
        const result = await unscheduleAiPost(body.workspace_id, id);
        if (!result.ok) {
            const [code, error] = SCHEDULED_AI_POST_ERRORS[result.reason];
            return reply.code(code).send({ success: false, reason: result.reason, error });
        }
        return reply.send({ success: true, status: "draft" });
    });
    fastify.post("/api/v1/trends/generated/:id/reject", async (req, reply) => {
        const { id } = req.params;
        const body = z.object({
            workspace_id: workspaceIdSchema,
            reason: z.string().max(500).optional(),
        }).parse(req.body);
        const prev = await queryOne(`SELECT status FROM generated_posts WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, body.workspace_id]);
        if (!prev)
            return reply.code(404).send({ success: false, error: "Not found" });
        await execute(`UPDATE generated_posts SET status = 'rejected', rejection_reason = ?, updated_at = NOW(3)
       WHERE id = ? AND workspace_id = ?`, [body.reason ?? null, id, body.workspace_id]);
        await execute(`INSERT INTO post_generation_history
         (id, workspace_id, generated_post_id, action, previous_status, new_status, metadata, created_at)
       VALUES (?, ?, ?, 'rejected', ?, 'rejected', ?, NOW(3))`, [
            randomUUID(),
            body.workspace_id,
            id,
            prev.status,
            JSON.stringify({ reason: body.reason ?? null }),
        ]);
        return reply.send({ success: true, rejected: true });
    });
    // -- Calendar -------------------------------------------------------------
    fastify.post("/api/v1/trends/calendar", async (req, reply) => {
        const body = CALENDAR_BODY.parse(req.body);
        const rows = await query(`SELECT id, content, scheduled_for, linkedin_account_id, status
       FROM generated_posts
       WHERE workspace_id = ?
         AND scheduled_for BETWEEN ? AND ?
         AND status IN ('review','scheduled','published')
       ORDER BY scheduled_for ASC`, [body.workspace_id, new Date(body.from), new Date(body.to)]);
        return reply.send({ success: true, data: rows });
    });
    // -- Trend Monitors (Phase 9.5 — AI-aggregated) ---------------------------
    const RssFeedInput = z.object({
        url: z.string().url().max(1000),
        name: z.string().max(255).optional(),
    });
    const MONITOR_CREATE_BODY = z.object({
        workspace_id: workspaceIdSchema,
        name: z.string().min(1).max(255),
        /**
         * Optional and shared: the workspace has ONE keyword list (the Business Profile keywords) that every monitor follows. Keywords sent here
         * replace that list (the same as editing them anywhere else); leave them out to use the list as it is.
         */
        keywords: z.array(z.string().min(1).max(200)).max(300).optional(),
        /**
         * Source filters. Empty array (`[]`) means "monitor ALL built-in feeds"
         * — the aggregation service expands it to every key in FEED_CATALOG.
         * The UI exposes "monitor everything" as the default, so we accept [].
         */
        sources: z.array(z.enum([
            "hacker_news",
            "reddit",
            "github_trending",
            "rss_feed",
            "google_trends",
            "industry_topic",
            "keyword_monitor",
        ])).max(7).default([]),
        /** Phase 9.5.2: custom RSS feeds with optional display names */
        custom_rss_feeds: z.array(RssFeedInput).max(20).default([]),
        fetch_interval_hours: z.number().int().min(1).max(168).default(12),
        min_signal_score: z.number().int().min(0).max(100).default(50),
        min_item_count: z.number().int().min(1).max(50).default(3),
        max_items_per_run: z.number().int().min(5).max(200).default(50),
        trend_age_limit_hours: z.number().int().min(1).max(720).default(72),
        enabled: z.boolean().default(true),
    });
    // List all monitors for a workspace
    fastify.post("/api/v1/trends/monitors/list", async (req, reply) => {
        const body = z.object({ workspace_id: workspaceIdSchema }).parse(req.body);
        // a setup that points at a monitor that no longer exists is repaired here (adopt another one, or recreate it switched off)
        try {
            await reconcileManagedMonitor(realDb, { workspaceId: body.workspace_id, userId: req.auth.userId, log: req.log });
        }
        catch (err) {
            req.log.warn({ err: String(err), workspace_id: body.workspace_id }, "[trends] could not reconcile the managed monitor");
        }
        const rows = await query(`SELECT * FROM trend_monitors WHERE workspace_id = ? ORDER BY created_at DESC`, [body.workspace_id]);
        // every monitor follows the workspace's ONE keyword list; the column on the row is no longer read
        const shared = keywordsJson(await getWorkspaceKeywords({ query }, body.workspace_id));
        return reply.send({ success: true, data: rows.map((r: any) => ({ ...r, keywords: shared })) });
    });
    // Get one monitor
    fastify.post("/api/v1/trends/monitors/get", async (req, reply) => {
        const body = z.object({
            id: documentIdSchema,
            workspace_id: workspaceIdSchema,
        }).parse(req.body);
        const row = await queryOne(`SELECT * FROM trend_monitors WHERE id = ? AND workspace_id = ? LIMIT 1`, [body.id, body.workspace_id]);
        if (!row)
            return reply.code(404).send({ success: false, error: "Monitor not found" });
        return reply.send({ success: true, data: { ...row, keywords: keywordsJson(await getWorkspaceKeywords({ query }, body.workspace_id)) } });
    });
    // Create a monitor
    fastify.post("/api/v1/trends/monitors", async (req, reply) => {
        const body = MONITOR_CREATE_BODY.parse(req.body);
        const wsRow = await queryOne(`SELECT owner_user_id, member_ids FROM workspaces WHERE id = ? LIMIT 1`, [body.workspace_id]);
        if (!wsRow)
            return reply.code(404).send({ success: false, error: "Workspace not found" });
        // One definition of a seat: a pooled organization allows as many monitors per workspace as it has seats (at least 1).
        // The legacy shared organization keeps its old formula (owner + members of the workspace).
        const memberArr = wsRow.member_ids ? JSON.parse(wsRow.member_ids) : [];
        const pooledLimit = await monitorLimitForWorkspace(body.workspace_id);
        const seatCount = pooledLimit ?? 1 + memberArr.length;
        const countRow = await queryOne(`SELECT COUNT(*) as cnt FROM trend_monitors WHERE workspace_id = ?`, [body.workspace_id]);
        if (countRow && countRow.cnt >= seatCount) {
            return reply.code(400).send({
                success: false,
                error: {
                    code: "seat_limit_reached",
                    message: `Monitor limit reached: ${seatCount} seat${seatCount === 1 ? "" : "s"} available. Add more seats to create more monitors.`,
                },
            });
        }
        if (body.keywords !== undefined) {
            await setWorkspaceKeywords(realDb, { workspaceId: body.workspace_id, userId: req.auth.userId, log: req.log }, body.keywords, { note: "Edited on the Trends page" });
        }
        const sharedKeywords = await getWorkspaceKeywords({ query }, body.workspace_id);
        if (sharedKeywords.length === 0) {
            return reply.code(400).send({
                success: false,
                error: { code: "no_keywords", message: "Add at least one keyword first. Trends, posts and Engagement all use the same keyword list." },
            });
        }
        const id = randomUUID();
        await execute(`INSERT INTO trend_monitors
         (id, workspace_id, user_id, name, keywords, sources, custom_rss_feeds,
          fetch_interval_hours, min_signal_score, min_item_count, max_items_per_run,
          trend_age_limit_hours, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))`, [
            id,
            body.workspace_id,
            req.auth.userId,
            body.name,
            JSON.stringify(sharedKeywords), // a snapshot for the NOT NULL column; the monitor reads the shared list when it runs
            JSON.stringify(body.sources),
            body.custom_rss_feeds.length > 0 ? JSON.stringify(body.custom_rss_feeds) : null,
            body.fetch_interval_hours,
            body.min_signal_score,
            body.min_item_count,
            body.max_items_per_run,
            body.trend_age_limit_hours,
            body.enabled ? 1 : 0,
        ]);
        // Auto-enqueue a run if the monitor is enabled and has keywords.
        // New keywords should produce AI trends immediately, not wait for next cron.
        if (body.enabled) {
            try {
                await fastify.queues.actionTrendMonitor.add("action:trend-monitor-run", { monitor_id: id }, { removeOnComplete: true, removeOnFail: 50, attempts: 1 });
            }
            catch (err) {
                // Don't fail the create if queueing fails — log and continue
                req.log.warn({ err: String(err), monitor_id: id }, "[trends] failed to enqueue initial run");
            }
        }
        return reply.code(201).send({ success: true, data: { id } });
    });
    // Update a monitor
    fastify.post("/api/v1/trends/monitors/update", async (req, reply) => {
        const RssFeedInput = z.object({
            url: z.string().url().max(1000),
            name: z.string().max(255).optional(),
        });
        const body = z.object({
            id: documentIdSchema,
            workspace_id: workspaceIdSchema,
            name: z.string().min(1).max(255).optional(),
            // shared: replaces the workspace's ONE keyword list (the same as editing them anywhere else)
            keywords: z.array(z.string().min(1).max(200)).min(1).max(300).optional(),
            sources: z.array(z.enum([
                "hacker_news",
                "reddit",
                "github_trending",
                "rss_feed",
                "google_trends",
                "industry_topic",
                "keyword_monitor",
            ])).max(7).optional(),
            custom_rss_feeds: z.array(RssFeedInput).max(20).optional(),
            fetch_interval_hours: z.number().int().min(1).max(168).optional(),
            min_signal_score: z.number().int().min(0).max(100).optional(),
            min_item_count: z.number().int().min(1).max(50).optional(),
            max_items_per_run: z.number().int().min(5).max(200).optional(),
            trend_age_limit_hours: z.number().int().min(1).max(720).optional(),
            enabled: z.boolean().optional(),
        }).parse(req.body);
        const set = ["updated_at = NOW(3)"];
        const params = [];
        if (body.name !== undefined) {
            set.push("name = ?");
            params.push(body.name);
        }
        if (body.keywords !== undefined) {
            // no queues here: this route queues its own re-run for this monitor below
            await setWorkspaceKeywords(realDb, { workspaceId: body.workspace_id, userId: req.auth.userId, log: req.log }, body.keywords, { note: "Edited on the Trends page" });
        }
        if (body.sources !== undefined) {
            set.push("sources = ?");
            params.push(JSON.stringify(body.sources));
        }
        if (body.custom_rss_feeds !== undefined) {
            set.push("custom_rss_feeds = ?");
            params.push(body.custom_rss_feeds.length > 0 ? JSON.stringify(body.custom_rss_feeds) : null);
        }
        if (body.fetch_interval_hours !== undefined) {
            set.push("fetch_interval_hours = ?");
            params.push(body.fetch_interval_hours);
        }
        if (body.min_signal_score !== undefined) {
            set.push("min_signal_score = ?");
            params.push(body.min_signal_score);
        }
        if (body.min_item_count !== undefined) {
            set.push("min_item_count = ?");
            params.push(body.min_item_count);
        }
        if (body.max_items_per_run !== undefined) {
            set.push("max_items_per_run = ?");
            params.push(body.max_items_per_run);
        }
        if (body.trend_age_limit_hours !== undefined) {
            set.push("trend_age_limit_hours = ?");
            params.push(body.trend_age_limit_hours);
        }
        if (body.enabled !== undefined) {
            set.push("enabled = ?");
            params.push(body.enabled ? 1 : 0);
        }
        params.push(body.id, body.workspace_id);
        await execute(`UPDATE trend_monitors SET ${set.join(", ")} WHERE id = ? AND workspace_id = ?`, params);
        // Auto-enqueue a re-run when keywords/sources change.
        // Without this, the new keywords wait until the next 12h cron tick.
        const triggersReRun = body.keywords !== undefined ||
            body.sources !== undefined ||
            body.custom_rss_feeds !== undefined ||
            body.min_signal_score !== undefined ||
            body.min_item_count !== undefined;
        if (triggersReRun && body.enabled !== false) {
            try {
                await fastify.queues.actionTrendMonitor.add("action:trend-monitor-run", { monitor_id: body.id }, { removeOnComplete: true, removeOnFail: 50, attempts: 1, delay: 2000 });
            }
            catch (err) {
                req.log.warn({ err: String(err), monitor_id: body.id }, "[trends] failed to enqueue re-run");
            }
        }
        return reply.send({ success: true, updated: true });
    });
    // Delete a monitor
    fastify.post("/api/v1/trends/monitors/delete", async (req, reply) => {
        const body = z.object({ id: documentIdSchema, workspace_id: workspaceIdSchema }).parse(req.body);
        // Deleting the monitor the setup points at clears the pointer, so it is a deliberate delete and the monitor is not brought back
        await execute(`UPDATE content_automation_settings SET trend_monitor_id = NULL WHERE workspace_id = ? AND trend_monitor_id = ?`, [body.workspace_id, body.id]).catch(() => undefined);
        // Soft-disable first to gracefully stop in-flight jobs
        await execute(`UPDATE trend_monitors SET enabled = 0, updated_at = NOW(3) WHERE id = ? AND workspace_id = ?`, [body.id, body.workspace_id]);
        await execute(`DELETE FROM trend_monitors WHERE id = ? AND workspace_id = ?`, [body.id, body.workspace_id]);
        return reply.send({ success: true, deleted: true });
    });
    // Run a monitor immediately (triggers aggregation pipeline via action job)
    fastify.post("/api/v1/trends/monitors/run", async (req, reply) => {
        const body = z.object({
            id: documentIdSchema,
            workspace_id: workspaceIdSchema,
        }).parse(req.body);
        const monitor = await queryOne(`SELECT id FROM trend_monitors WHERE id = ? AND workspace_id = ? AND enabled = 1 LIMIT 1`, [body.id, body.workspace_id]);
        if (!monitor)
            return reply.code(404).send({ success: false, error: "Monitor not found or disabled" });
        await fastify.queues.actionTrendMonitor.add("action:trend-monitor-run", { monitor_id: body.id }, { removeOnComplete: true, attempts: 1 });
        return reply.send({ success: true, data: { queued: true } });
    });
    // Get latest AI-analyzed trends for a workspace
    fastify.post("/api/v1/trends/monitors/topics", async (req, reply) => {
        const body = z.object({
            workspace_id: workspaceIdSchema,
            monitor_id: documentIdSchema.optional(),
            status: z.enum(["active", "used", "expired", "dismissed"]).default("active"),
            min_signal_score: z.number().int().min(0).max(100).optional(),
            limit: z.number().int().min(1).max(100).default(50),
        }).parse(req.body);
        const conds = ["workspace_id = ?", "status = ?", "ai_signal_score IS NOT NULL"];
        const params = [body.workspace_id, body.status];
        if (body.monitor_id) {
            conds.push("monitor_id = ?");
            params.push(body.monitor_id);
        }
        if (body.min_signal_score !== undefined) {
            conds.push("ai_signal_score >= ?");
            params.push(body.min_signal_score);
        }
        params.push(body.limit);
        const rows = await query(`SELECT * FROM trending_topics
       WHERE ${conds.join(" AND ")}
       ORDER BY ai_signal_score DESC, ai_analyzed_at DESC
       LIMIT ?`, params);
        return reply.send({ success: true, data: rows });
    });
};
export default trendsRoutes;
