import { z } from "zod";
import { unipileFetch } from "../../lib/unipile.js";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { query } from "@plutomis/db";
import { getWorkspaceKeywords, keywordsJson } from "../../services/shared-keywords.service.js";
import { runCronFeedAutomationJob } from "../../queues/cron-feed-automation.job.js";
import { searchLinkedInGroups } from "../../services/search-linkedin-groups.service.js";
import { autoImportGroupMembers } from "../../services/auto-import-group-members.service.js";
import { resolveUnipileAccountId } from "../../services/lib/unipile-account-resolver.js";
import { parseVoyagerFeedElement, filterPostsByAge, getMaxPostAgeMs, } from "../../lib/feed-post-parser.js";
import { plainUpstreamMessage } from "../../lib/provider-errors.js";
const TRAINING_POST_MIN_LIKES = 300;
const TRAINING_POST_MIN_COMMENTS = 30;
const feedRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.get("/api/v1/feed/linkedin", async (request, reply) => {
        const accountId = request.query["account_id"];
        if (!accountId) {
            return reply.code(400).send({ success: false, error: "account_id is required as query param" });
        }
        // Resolve the caller's account_id (DB UUID or Unipile id string) so Unipile returns
        // data for the right LinkedIn session.
        const { unipileAccountId } = await resolveUnipileAccountId(accountId, request.workspace?.id);
        const bodySchema = z.object({
            account_id: z.string().min(1),
            debug: z.boolean().optional().default(false),
        });
        const { debug } = bodySchema.parse({ account_id: unipileAccountId });
        const timestamp = Date.now();
        const requestUrl = `https://www.linkedin.com/voyager/api/graphql?queryId=voyagerFeedDashMainFeed.7a50ef8ba5a7865c23ad5df46f735709&t=${timestamp}`;
        let feedData;
        try {
            feedData = await unipileFetch("/api/v1/linkedin", {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    "Cache-Control": "no-cache, no-store, must-revalidate",
                    Pragma: "no-cache",
                },
                body: JSON.stringify({
                    account_id: unipileAccountId,
                    method: "GET",
                    request_url: requestUrl,
                    headers: {
                        "Cache-Control": "no-cache",
                        Pragma: "no-cache",
                    },
                }),
            });
        }
        catch (err) {
            request.log.error({ err }, "[feed] LinkedIn feed request failed");
            return reply.status(503).send({
                success: false,
                error: { code: "unipile_error", message: plainUpstreamMessage(err) },
            });
        }
        let feedElements = [];
        const data = feedData?.data;
        if (data?.feedDashMainFeedByMainFeed && typeof data.feedDashMainFeedByMainFeed === "object") {
            const feed = data.feedDashMainFeedByMainFeed;
            if (Array.isArray(feed.elements)) {
                feedElements = feed.elements;
            }
        }
        else if (data?.posts && Array.isArray(data.posts)) {
            feedElements = data.posts;
        }
        else if (data?.elements && Array.isArray(data.elements)) {
            feedElements = data.elements;
        }
        if (!feedElements.length) {
            return reply.send({
                posts: [],
                summary: {
                    total_received: 0,
                    successfully_parsed: 0,
                    parsing_success_rate: "0.0%",
                    posts_with_content: 0,
                    posts_with_social_counts: 0,
                    posts_with_authors: 0,
                    total_engagement: { likes: 0, comments: 0, shares: 0, total: 0 },
                    averages: {
                        likes_per_post: 0,
                        comments_per_post: 0,
                        shares_per_post: 0,
                        engagement_per_post: 0,
                    },
                },
                training_posts: {
                    threshold: { min_likes: TRAINING_POST_MIN_LIKES, min_comments: TRAINING_POST_MIN_COMMENTS },
                    matched: 0,
                    saved: 0,
                },
                debug: debug ? { request_url: requestUrl, raw_elements_count: 0 } : undefined,
            });
        }
        let postsWithContent = 0;
        let postsWithSocialCounts = 0;
        let postsWithAuthors = 0;
        const parsedPosts = feedElements
            .map(parseVoyagerFeedElement)
            .filter((p) => p !== null);
        // Drop posts older than FEED_AUTO_MAX_POST_AGE_DAYS (default 30) so the UI
        // doesn't show the 2-year-old "suggested" posts Voyager surfaces.
        const ageFilter = filterPostsByAge(parsedPosts, getMaxPostAgeMs());
        const posts = ageFilter.kept.map((p) => {
            if (p.content)
                postsWithContent++;
            if (p.likes > 0 || p.comments > 0 || p.shares > 0)
                postsWithSocialCounts++;
            if (p.author)
                postsWithAuthors++;
            return {
                urn: p.urn,
                post_id: p.post_id,
                social_id: p.social_id,
                author: p.author,
                author_name: p.author_name,
                content: p.content,
                likes: p.likes,
                comments: p.comments,
                shares: p.shares,
                timestamp: "",
                author_description: "",
                total_engagement: p.total_engagement,
                author_urn: p.author_urn,
                author_id: p.author_id,
                profile_url: p.profile_url,
            };
        });
        const totalLikes = posts.reduce((s, p) => s + p.likes, 0);
        const totalComments = posts.reduce((s, p) => s + p.comments, 0);
        const totalShares = posts.reduce((s, p) => s + p.shares, 0);
        const totalEngagementSum = totalLikes + totalComments + totalShares;
        const summary = {
            total_received: feedElements.length,
            successfully_parsed: parsedPosts.length,
            parsing_success_rate: `${feedElements.length > 0 ? ((parsedPosts.length / feedElements.length) * 100).toFixed(1) : 0}%`,
            posts_with_content: postsWithContent,
            posts_with_social_counts: postsWithSocialCounts,
            posts_with_authors: postsWithAuthors,
            posts_kept_after_age_filter: ageFilter.kept.length,
            posts_dropped_stale: ageFilter.droppedStale.length,
            posts_dropped_unknown_age: ageFilter.droppedUnknown.length,
            posts_dropped_promoted: ageFilter.droppedPromoted.length,
            max_age_days: Math.round(getMaxPostAgeMs() / (24 * 60 * 60 * 1000)),
            total_engagement: { likes: totalLikes, comments: totalComments, shares: totalShares, total: totalEngagementSum },
            averages: {
                likes_per_post: posts.length > 0 ? Number((totalLikes / posts.length).toFixed(1)) : 0,
                comments_per_post: posts.length > 0 ? Number((totalComments / posts.length).toFixed(1)) : 0,
                shares_per_post: posts.length > 0 ? Number((totalShares / posts.length).toFixed(1)) : 0,
                engagement_per_post: posts.length > 0 ? Number((totalEngagementSum / posts.length).toFixed(1)) : 0,
            },
        };
        const trainingCandidatePosts = posts.filter((p) => p.likes >= TRAINING_POST_MIN_LIKES && p.comments >= TRAINING_POST_MIN_COMMENTS);
        let trainingPostsSaved = 0;
        const db = request.server.db;
        const log = request.log;
        if (db && trainingCandidatePosts.length > 0) {
            log.info(`getLinkedInFeed → ${trainingCandidatePosts.length} training candidates found (DB available, table may not exist)`);
        }
        const topPosts = [...posts].sort((a, b) => b.total_engagement - a.total_engagement).slice(0, 3);
        const debugPayload = debug ? {
            request_url: requestUrl,
            raw_elements_count: feedElements.length,
            parsed_posts_count: posts.length,
            top_posts: topPosts.map((p) => ({ author: p.author, engagement: p.total_engagement, content: p.content?.slice(0, 100) })),
        } : undefined;
        return reply.send({
            posts,
            summary,
            training_posts: {
                threshold: { min_likes: TRAINING_POST_MIN_LIKES, min_comments: TRAINING_POST_MIN_COMMENTS },
                matched: trainingCandidatePosts.length,
                saved: trainingPostsSaved,
            },
            debug: debugPayload,
        });
    });
    fastify.post("/api/v1/feed/list", async (request, reply) => {
        const body = z.object({
            workspace_id: z.string().uuid(),
            cursor: z.string().optional(),
            limit: z.number().int().min(1).max(50).optional().default(20),
        }).parse(request.body);
        try {
            const rows = await query("SELECT id, workspace_id, keywords, is_active, daily_interaction_limit, interactions_today, last_run_date, schedule_timezone, lead_sheet_id, ai_prompt FROM feed_automation_settings WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?", [body.workspace_id, body.limit, 0]);
            // the row's own keywords are no longer read: every account follows the workspace's ONE keyword list
            const shared = keywordsJson(await getWorkspaceKeywords({ query }, body.workspace_id));
            const settings = rows.map((r: any) => ({ ...r, keywords: shared }));
            const hasMore = settings.length === body.limit;
            const nextCursor = hasMore && settings.length > 0
                ? String(settings[settings.length - 1].id)
                : null;
            return reply.send({
                success: true,
                data: {
                    items: settings,
                    cursor: nextCursor,
                    has_more: hasMore,
                },
            });
        }
        catch (err) {
            fastify.log.error({ err }, "[feed/list] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    fastify.post("/api/v1/feed/run-automation", async (request, reply) => {
        const body = z.object({
            workspace_id: z.string().uuid(),
            account_id: z.string().min(1),
        }).parse(request.body);
        try {
            // Inline mode: run synchronously per settings so the route returns
            // V1-shape results (matches the V1 `runFeedAutomationNew` response).
            // The cron tick itself uses dispatcher mode (queue + workers).
            const result = await runCronFeedAutomationJob(fastify.db, fastify.queues.actionFeedAuto, fastify.log, { inline: true, workspace_id: body.workspace_id });
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[feed/run-automation] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    fastify.post("/api/v1/linkedin/filter-parameters", async (request, reply) => {
        const bodySchema = z.object({
            account_id: z.string().min(1),
            type: z.string().optional().default("filter"),
            limit: z.number().int().min(1).max(100).optional().default(50),
            keywords: z.string().optional(),
        });
        const { account_id, type, limit, keywords } = bodySchema.parse(request.body);
        // Resolve the caller's account_id (DB UUID or Unipile id).
        const { unipileAccountId } = await resolveUnipileAccountId(account_id, request.workspace?.id);
        try {
            const params = new URLSearchParams({
                account_id: unipileAccountId,
                type,
                limit: String(limit),
            });
            if (keywords?.trim()) {
                params.set("keywords", keywords.trim());
            }
            const data = await unipileFetch(`/api/v1/linkedin/search/parameters?${params.toString()}`);
            const items = (data.items || data.parameters || []);
            const parameters = items.map((item) => ({
                id: item.id || item.urn,
                name: item.name || item.title,
                urn: item.urn || item.id,
            }));
            return reply.send({ parameters });
        }
        catch (err) {
            request.log.error({ err }, "[feed] LinkedIn request failed");
            return reply.status(503).send({ success: false, error: { code: "unipile_error", message: plainUpstreamMessage(err) } });
        }
    });
    fastify.get("/api/v1/linkedin/filter-parameters", async (request, reply) => {
        const query = request.query;
        const accountId = query["account_id"];
        if (!accountId) {
            return reply.code(400).send({ success: false, error: "account_id is required" });
        }
        const { unipileAccountId } = await resolveUnipileAccountId(accountId, request.workspace?.id);
        const type = query["type"] || "filter";
        const limit = parseInt(query["limit"] || "50", 10);
        try {
            const params = new URLSearchParams({ account_id: unipileAccountId, type, limit: String(limit) });
            if (query["keywords"]?.trim()) {
                params.set("keywords", query["keywords"].trim());
            }
            const data = await unipileFetch(`/api/v1/linkedin/search/parameters?${params.toString()}`);
            const items = (data.items || data.parameters || []);
            const parameters = items.map((item) => ({
                id: item.id || item.urn,
                name: item.name || item.title,
                urn: item.urn || item.id,
            }));
            return reply.send({ parameters });
        }
        catch (err) {
            request.log.error({ err }, "[feed] LinkedIn request failed");
            return reply.status(503).send({ success: false, error: { code: "unipile_error", message: plainUpstreamMessage(err) } });
        }
    });
    fastify.post("/api/v1/linkedin/salesnav-filters", async (request, reply) => {
        const bodySchema = z.object({
            account_id: z.string().min(1),
            type: z.string().optional().default("filter"),
            limit: z.number().int().min(1).max(100).optional().default(50),
        });
        const { account_id, type, limit } = bodySchema.parse(request.body);
        const { unipileAccountId } = await resolveUnipileAccountId(account_id, request.workspace?.id);
        try {
            const params = new URLSearchParams({
                account_id: unipileAccountId,
                type,
                limit: String(limit),
            });
            const data = await unipileFetch(`/api/v1/linkedin/search/parameters?${params.toString()}`);
            return reply.send({
                success: true,
                data: { filters: data.data || [] },
            });
        }
        catch (err) {
            request.log.error({ err }, "[feed] LinkedIn request failed");
            return reply.status(503).send({ success: false, error: { code: "unipile_error", message: plainUpstreamMessage(err) } });
        }
    });
    fastify.post("/api/v1/linkedin/group-members", async (request, reply) => {
        const bodySchema = z.object({
            group_id: z.string().min(1),
            account_id: z.string().min(1),
            limit: z.number().int().min(1).max(100).optional().default(50),
            cursor_id: z.string().optional(),
        });
        const { group_id, account_id, limit, cursor_id } = bodySchema.parse(request.body);
        const { unipileAccountId } = await resolveUnipileAccountId(account_id, request.workspace?.id);
        try {
            const params = new URLSearchParams({
                account_id: unipileAccountId,
                limit: String(limit),
            });
            if (cursor_id)
                params.set("cursor_id", cursor_id);
            const data = await unipileFetch(`/api/v1/linkedin/groups/${encodeURIComponent(group_id)}/members?${params.toString()}`);
            const respData = data.data;
            const items = (respData && typeof respData === "object" && !Array.isArray(respData))
                ? Object.keys(respData).length > 0
                    ? (respData.members ?? respData.items ?? respData)
                    : []
                : [];
            return reply.send({
                success: true,
                data: {
                    items: Array.isArray(items) ? items : [],
                    total: respData?.total || (Array.isArray(items) ? items.length : 0),
                    cursor: respData?.next_cursor || null,
                },
            });
        }
        catch (err) {
            request.log.error({ err }, "[feed] LinkedIn request failed");
            return reply.status(503).send({ success: false, error: { code: "unipile_error", message: plainUpstreamMessage(err) } });
        }
    });
    fastify.post("/api/v1/linkedin/sent-requests", async (request, reply) => {
        const bodySchema = z.object({
            account_id: z.string().min(1),
            cursor: z.string().optional(),
            limit: z.number().int().min(1).max(100).optional().default(50),
            lead_sheet_id: z.string().uuid().optional(),
        });
        const { account_id, cursor, limit, lead_sheet_id } = bodySchema.parse(request.body);
        const db = request.server.db;
        const { listSentConnectionRequests } = await import("../../services/list-sent-connection-requests.service.js");
        const result = await listSentConnectionRequests(db, { account_id, cursor, limit, lead_sheet_id, workspace_id: request.workspace?.id }, request.log);
        return reply.send(result);
    });
    fastify.post("/api/v1/linkedin/search-groups", async (request, reply) => {
        const body = z.object({
            query: z.string().min(1),
            account_id: z.string().min(1),
            cursor_id: z.string().optional(),
            limit: z.number().int().min(1).max(50).optional().default(20),
        }).parse(request.body);
        try {
            const result = await searchLinkedInGroups({ keywords: body.query, account_id: body.account_id, cursor_id: body.cursor_id, workspace_id: request.workspace?.id }, fastify.log);
            return reply.send({
                success: true,
                data: { items: result.groups, total: result.groups.length },
                query: body.query,
            });
        }
        catch (err) {
            fastify.log.error({ err }, "[feed/search-groups] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    fastify.post("/api/v1/linkedin/import-group-members", async (request, reply) => {
        const body = z.object({
            group_id: z.string().min(1),
            workspace_id: z.string().uuid(),
            account_id: z.string().min(1),
            target_count: z.number().int().min(1).optional().default(50),
            campaign_id: z.string().uuid().optional(),
            lead_sheet_id: z.string().uuid().optional(),
        }).parse(request.body);
        try {
            const result = await autoImportGroupMembers(fastify.db, {
                target_count: body.target_count,
                search_params: {
                    account_id: body.account_id,
                    group_url: body.group_id,
                },
                campaign_id: body.campaign_id,
                lead_sheet_id: body.lead_sheet_id,
                // only a campaign or list of this workspace, and only through one of its accounts
                workspace_id: request.workspace?.id,
            }, fastify.log);
            return reply.send({ imported: result.success ? 1 : 0, group_id: body.group_id, ...result });
        }
        catch (err) {
            fastify.log.error({ err }, "[feed/import-group-members] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
};
export default feedRoutes;
