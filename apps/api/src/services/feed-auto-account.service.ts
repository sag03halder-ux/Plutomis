import crypto from "crypto";
import { query, queryOne, execute } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";
import { effectiveFeedDailyLimit, getDailyMetric, todayUtc, } from "../lib/daily-metrics.js";
import { incrementCampaignMetric } from "./increment-campaign-metric.service.js";
import { generateInsightfulComment } from "./ai/generate-insightful-comment.service.js";
import { commentAuthorOf, postFeedComment } from "../lib/comment-author-name.js";
import { saveStyleExamples } from "../lib/style-examples.js";
import { claimPost, releasePostClaim, workspaceCommentedKeys } from "../lib/feed-post-claims.js";
import { commentCapOf, reserveEngagementSlot, releaseEngagementSlot } from "../lib/linkedin-budget.js";
import { reserveCredits, surfaceExhaustedOnce, withUsageScope } from "./ai-credits/meter.js";
import { loadContentDocRules } from "./docs-brain/content-rules.js";
import { profileExistsOnLeadSheet } from "./lib/lead-dedup.js";
import { parseVoyagerFeedElement, filterPostsByAge, getMaxPostAgeMs, firstPostUrn, postIdFromUrn, } from "../lib/feed-post-parser.js";
import { parseJsonStringArray } from "../lib/db-parsers.js";
import { linkedinPostUrl } from "../lib/feed-activity.js";
import { recordActionError, recordActionResult } from "./feed-activity.service.js";
import { getWorkspaceKeywords } from "./shared-keywords.service.js";
function extractTypedUrn(id) {
    if (!id || typeof id !== "string")
        return null;
    let type = null;
    let numeric = null;
    if (id.startsWith("urn:li:fsd_socialDetail:(")) {
        const m = id.match(/urn:li:(ugcPost|activity|groupPost):(\d+)/);
        if (m) {
            type = m[1];
            numeric = m[2];
        }
    }
    else {
        const m = id.match(/^urn:li:(ugcPost|activity|groupPost):(\d+)/);
        if (m) {
            type = m[1];
            numeric = m[2];
        }
    }
    if (type && numeric)
        return { type, numeric };
    return null;
}
function typedUrnToStorageKey(typed) {
    return `${typed.type}:${typed.numeric}`;
}
function extractAllTypedUrns(id) {
    const results = [];
    const re = /urn:li:(ugcPost|activity|groupPost):(\d+)/g;
    let m;
    while ((m = re.exec(id)) !== null) {
        const t = m[1];
        const n = m[2];
        if (t && n)
            results.push({ type: t, numeric: n });
    }
    return results;
}
function parseDailyMetrics(raw) {
    if (raw && typeof raw === "object")
        return raw;
    if (typeof raw === "string") {
        try {
            return JSON.parse(raw);
        }
        catch {
            return {};
        }
    }
    return {};
}
/**
 * One feed automation run for one settings row. After the run its outcome is written to feed_activity (Engagement page),
 * best-effort: the hook below never changes the result and never throws.
 */
export async function runFeedAutoAccountAction(db, data, log) {
    let result;
    try {
        result = await runFeedAutoAccountActionInner(db, data, log);
    }
    catch (err) {
        await recordActionError({ id: data.settings_id, workspace_id: data.workspace_id ?? null }, err, log);
        throw err;
    }
    if (result && result.settings_id) {
        await recordActionResult({ id: result.settings_id, workspace_id: data.workspace_id ?? result.workspace_id ?? null, linkedin_account_id: result.account_id ?? null }, result, log);
    }
    return result;
}
async function runFeedAutoAccountActionInner(db, data, log) {
    const { settings_id, workspace_id } = data;
    // Load settings — workspace-scoped when provided (multi-tenant safety)
    const settings = await queryOne(workspace_id
        ? `SELECT * FROM feed_automation_settings WHERE id = ? AND is_active = ? AND workspace_id = ? LIMIT 1`
        : `SELECT * FROM feed_automation_settings WHERE id = ? AND is_active = ? LIMIT 1`, workspace_id ? [settings_id, true, workspace_id] : [settings_id, true]);
    if (!settings) {
        log?.info({ settings_id }, "[ACTION_FEED_AUTO] Settings not found or inactive");
        return { success: false, reason: "settings_inactive", settings_id };
    }
    const linkedInAccountId = settings.linkedin_account_id;
    if (!linkedInAccountId) {
        log?.info({ settings_id: settings.id }, "[ACTION_FEED_AUTO] No linkedin_account_id");
        return { success: false, reason: "no_account", settings_id: settings.id };
    }
    // Load account (workspace-scoped when settings has workspace_id)
    const linkedInAccount = await queryOne(settings.workspace_id
        ? `SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? AND workspace_id = ?) LIMIT 1`
        : `SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1`, settings.workspace_id ? [linkedInAccountId, settings.workspace_id] : [linkedInAccountId]);
    // Account-404 → deactivate settings (V1 parity: lines 311-339)
    if (!linkedInAccount) {
        log?.warn({ settings_id: settings.id, account_id: linkedInAccountId }, "[ACTION_FEED_AUTO] LinkedIn account not found — deactivating settings");
        try {
            await execute(`UPDATE feed_automation_settings SET is_active = 0, updated_at = ? WHERE id = ?`, [new Date(), settings.id]);
        }
        catch (deactErr) {
            log?.error({ settings_id: settings.id, err: deactErr }, "[ACTION_FEED_AUTO] Failed to deactivate settings after account-404");
        }
        return {
            success: false,
            error: "LinkedIn account not found (deleted?). Settings deactivated.",
            account_id: linkedInAccountId,
            settings_id: settings.id,
            settings_deactivated: true,
        };
    }
    if (linkedInAccount.status !== "active") {
        log?.info({ settings_id: settings.id, status: linkedInAccount.status }, "[ACTION_FEED_AUTO] Account not active");
        return {
            success: true,
            skipped: true,
            reason: "account_not_active",
            account_id: linkedInAccountId,
            settings_id: settings.id,
        };
    }
    const unipileAccountId = linkedInAccount.account_id;
    if (!unipileAccountId) {
        log?.info({ settings_id: settings.id }, "[ACTION_FEED_AUTO] LinkedIn account missing account_id (Unipile ID)");
        try {
            await execute(`UPDATE feed_automation_settings SET is_active = 0, updated_at = ? WHERE id = ?`, [new Date(), settings.id]);
        }
        catch (deactErr) {
            log?.error({ settings_id: settings.id, err: deactErr }, "[ACTION_FEED_AUTO] Failed to deactivate settings after missing unipile id");
        }
        return {
            success: false,
            error: "LinkedIn account missing account_id field. Settings deactivated.",
            account_id: linkedInAccountId,
            settings_id: settings.id,
            settings_deactivated: true,
        };
    }
    // Per-settings daily interaction limit (with UTC day rollover)
    const today = todayUtc();
    const dailyLimit = effectiveFeedDailyLimit(settings, log);
    let currentInteractions = settings.interactions_today || 0;
    const lastRunDate = settings.last_run_date;
    if (lastRunDate) {
        const lastRunDateStr = typeof lastRunDate === "string" ? lastRunDate : lastRunDate.toISOString();
        const lastRunDateOnly = lastRunDateStr.split("T")[0];
        if (lastRunDateOnly !== today) {
            currentInteractions = 0;
        }
    }
    if (currentInteractions >= dailyLimit) {
        log?.info({ settings_id: settings.id, currentInteractions, dailyLimit }, "[ACTION_FEED_AUTO] Per-settings daily limit reached");
        return {
            success: true,
            skipped: true,
            reason: "daily_limit_reached",
            account_id: linkedInAccountId,
            settings_id: settings.id,
        };
    }
    // Account-level daily engagement cap (V1 parity: lines 165-191, 349-368)
    // Comments a day per account (all feed rows of the account together): its own cap, lib/linkedin-budget.ts (14 by default), no longer the weekly message limit shared with messages
    const accountCap = commentCapOf(linkedInAccount);
    const engagementToday = getDailyMetric(linkedInAccount.daily_metrics, "feed_comments");
    if (engagementToday >= accountCap) {
        log?.info({ settings_id: settings.id, engagementToday, accountCap }, "[ACTION_FEED_AUTO] Account-level daily engagement cap reached");
        return {
            success: true,
            skipped: true,
            reason: "account_daily_limit_reached",
            account_id: linkedInAccountId,
            account_name: linkedInAccount.account_name ?? undefined,
            settings_id: settings.id,
        };
    }
    // Working hours check
    // isWithinWorkingHours reads `working_hours` and `schedule_timezone` (snake_case, as stored). It used to be
    // called with `{ workingHours, scheduleTimezone }`, which it does not read, so it always answered "inside".
    if (!isWithinWorkingHours({ working_hours: settings.working_hours, schedule_timezone: settings.schedule_timezone })) {
        log?.info({ settings_id: settings.id }, "[ACTION_FEED_AUTO] Outside working hours");
        return {
            success: true,
            skipped: true,
            reason: "outside_working_hours",
            account_id: linkedInAccountId,
            settings_id: settings.id,
        };
    }
    // Fetch feed using V1's proven approach via Unipile's /api/v1/linkedin endpoint
    const { apiKey, apiUrl } = getUnipileConfig();
    const timestamp = Date.now();
    const linkedinGraphqlUrl = `https://www.linkedin.com/voyager/api/graphql?queryId=voyagerFeedDashMainFeed.7a50ef8ba5a7865c23ad5df46f735709&t=${timestamp}`;
    let feedResponse;
    try {
        feedResponse = await fetch(`${apiUrl}/api/v1/linkedin`, {
            method: "POST",
            headers: { accept: "application/json", "content-type": "application/json", "X-API-KEY": apiKey },
            body: JSON.stringify({
                account_id: unipileAccountId,
                method: "GET",
                request_url: linkedinGraphqlUrl,
                headers: { "Cache-Control": "no-cache", Pragma: "no-cache" },
            }),
        });
    }
    catch (fetchErr) {
        log?.warn({ settings_id: settings.id, err: fetchErr }, "[ACTION_FEED_AUTO] Feed fetch threw — skipping");
        return {
            success: false,
            error: `Feed fetch error: ${fetchErr.message}`,
            account_id: linkedInAccountId,
            settings_id: settings.id,
        };
    }
    if (!feedResponse.ok) {
        log?.warn({ settings_id: settings.id, status: feedResponse.status }, "[ACTION_FEED_AUTO] Feed API non-OK — skipping");
        return {
            success: false,
            error: `Feed API error: ${feedResponse.status}`,
            account_id: linkedInAccountId,
            settings_id: settings.id,
        };
    }
    const feedData = await feedResponse.json();
    const feedMainFeed = feedData?.data?.data?.feedDashMainFeedByMainFeed;
    const feedElements = feedMainFeed?.elements || [];
    // Parse feed elements using shared parser (V1 + date-extraction logic)
    const allPosts = feedElements
        .map(parseVoyagerFeedElement)
        .filter((p) => p !== null);
    // the posts that do well become style examples for the post writer (no extra LinkedIn call: the feed is already here)
    if (settings.workspace_id) await saveStyleExamples(String(settings.workspace_id), String(linkedInAccountId), allPosts, log);
    if (allPosts.length === 0) {
        log?.info({ settings_id: settings.id }, "[ACTION_FEED_AUTO] No posts in feed");
        return {
            success: true,
            skipped: true,
            reason: "no_posts_in_feed",
            account_id: linkedInAccountId,
            account_name: linkedInAccount.account_name ?? undefined,
            settings_id: settings.id,
        };
    }
    // Drop posts older than FEED_AUTO_MAX_POST_AGE_DAYS (default 30).
    // Voyager surfaces 2-year-old "suggested" posts; we never want to comment on those.
    const ageFilter = filterPostsByAge(allPosts, getMaxPostAgeMs());
    if (ageFilter.droppedStale.length > 0 || ageFilter.droppedUnknown.length > 0 || ageFilter.droppedPromoted.length > 0) {
        log?.info({
            settings_id: settings.id,
            total: allPosts.length,
            kept: ageFilter.kept.length,
            dropped_stale: ageFilter.droppedStale.length,
            dropped_unknown_age: ageFilter.droppedUnknown.length,
            dropped_promoted: ageFilter.droppedPromoted.length,
            max_age_days: Math.round(getMaxPostAgeMs() / (24 * 60 * 60 * 1000)),
        }, "[ACTION_FEED_AUTO] Filtered stale/unknown-age/promoted posts");
    }
    const posts = ageFilter.kept;
    if (posts.length === 0) {
        log?.info({
            settings_id: settings.id,
            dropped_stale: ageFilter.droppedStale.length,
            dropped_unknown_age: ageFilter.droppedUnknown.length,
        }, "[ACTION_FEED_AUTO] All posts filtered as stale or unknown-age");
        return {
            success: true,
            skipped: true,
            reason: "no_recent_posts",
            account_id: linkedInAccountId,
            account_name: linkedInAccount.account_name ?? undefined,
            settings_id: settings.id,
            stats: {
                total_posts: allPosts.length,
                dropped_stale: ageFilter.droppedStale.length,
                dropped_unknown_age: ageFilter.droppedUnknown.length,
                dropped_promoted: ageFilter.droppedPromoted.length,
            },
        };
    }
    // Filter posts
    // The workspace's ONE keyword list, read now (not the copy this row used to keep). `settings.keywords` is a TEXT column that comes back as a
    // string, so reading it with Array.isArray always gave an empty list and every post matched.
    const keywords = await getWorkspaceKeywords({ query }, settings.workspace_id);
    const minLikes = settings.min_likes || 0;
    const maxLikes = settings.max_likes;
    const minComments = settings.min_comments || 0;
    const maxComments = settings.max_comments;
    const commentedPostsRaw = settings.commented_posts;
    const existingCommentedPosts = parseJsonStringArray(commentedPostsRaw);
    // one comment per post per WORKSPACE: a post a teammate's account already commented on is skipped too (2026-11-20)
    const teamCommented = settings.workspace_id ? await workspaceCommentedKeys(String(settings.workspace_id)) : new Set<string>();
    const filteredPosts = posts.filter((post) => {
        const postText = String(post.content || "");
        const postLikes = Number(post.likes || 0);
        const postComments = Number(post.comments || 0);
        const candidateIds = [];
        for (const raw of [post.urn, post.ugc_post_urn, post.social_id]) {
            if (raw) {
                for (const typed of extractAllTypedUrns(raw)) {
                    candidateIds.push(typedUrnToStorageKey(typed));
                }
            }
        }
        if (candidateIds.some((key) => existingCommentedPosts.includes(key) || teamCommented.has(key)))
            return false;
        const keywordMatch = keywords.length === 0 || keywords.some((kw) => postText.toLowerCase().includes(String(kw).toLowerCase()));
        const likesMatch = postLikes >= minLikes && (maxLikes ? postLikes <= maxLikes : true);
        const commentsMatch = postComments >= minComments && (maxComments ? postComments <= maxComments : true);
        return keywordMatch && likesMatch && commentsMatch;
    });
    if (filteredPosts.length === 0) {
        log?.info({ settings_id: settings.id }, "[ACTION_FEED_AUTO] No matching posts after filter");
        return {
            success: true,
            skipped: true,
            reason: "no_matching_posts",
            account_id: linkedInAccountId,
            account_name: linkedInAccount.account_name ?? undefined,
            settings_id: settings.id,
        };
    }
    // Pick the best post (highest engagement score = likes + comments + shares) that this run can claim: another account of the workspace
    // running at the same moment may have just taken it
    const scoreOf = (p: any) => Number(p.likes || 0) + Number(p.comments || 0) + Number(p.shares || 0);
    const keyOf = (p: any): string => {
        for (const raw of [p.urn, p.ugc_post_urn, p.social_id]) {
            const typed = raw ? extractAllTypedUrns(raw)[0] : null;
            if (typed) return typedUrnToStorageKey(typed);
        }
        return "";
    };
    const workspaceId = String(settings.workspace_id ?? "");
    let bestPost: any = null;
    let claimKey = "";
    for (const p of [...filteredPosts].sort((a, b) => scoreOf(b) - scoreOf(a))) {
        const key = keyOf(p);
        if (await claimPost(workspaceId, String(settings.id), key)) { bestPost = p; claimKey = key; break; }
    }
    if (!bestPost) {
        log?.info({ settings_id: settings.id }, "[ACTION_FEED_AUTO] Every matching post was just taken by another account of the workspace");
        return { success: true, skipped: true, reason: "no_matching_posts", account_id: linkedInAccountId, account_name: linkedInAccount.account_name ?? undefined, settings_id: settings.id };
    }
    const releaseClaim = () => releasePostClaim(workspaceId, String(settings.id), claimKey);
    // The account's daily budget is shared with the other feed rows of the account: the unit is RESERVED here by one conditional
    // UPDATE, so two runs that both read "room left" above cannot both comment. Every path below that does not post gives the unit back.
    const slot = await reserveEngagementSlot(String(linkedInAccount.id), accountCap);
    if (!slot) {
        await releaseClaim();
        log?.info({ settings_id: settings.id, accountCap }, "[ACTION_FEED_AUTO] Account-level daily engagement cap reached (budget taken by another run)");
        return { success: true, skipped: true, reason: "account_daily_limit_reached", account_id: linkedInAccountId, account_name: linkedInAccount.account_name ?? undefined, settings_id: settings.id };
    }
    let slotHeld = true;
    const release = async () => {
        await releaseClaim();
        if (slotHeld) { slotHeld = false; await releaseEngagementSlot(String(linkedInAccount.id)); }
    };
    const bestEngagement = Number(bestPost.likes || 0) + Number(bestPost.comments || 0) + Number(bestPost.shares || 0);
    // the post's own typed reference first (no I/O): the comment below goes to the resolved one
    const numericPostId = String(bestPost.post_id || postIdFromUrn(bestPost.social_id) || "");
    let socialId = firstPostUrn(bestPost.ugc_post_urn, bestPost.social_id, bestPost.urn) || numericPostId;
    let commentText = "";
    let reactionPosted = false;
    try {
    // Generate AI comment
    // Docs tagged for comment engagement add rules to the prompt (migration 66)
    const commentRules = settings.workspace_id ? await loadContentDocRules(String(settings.workspace_id), "comment_engagement") : { text: "" };
    const aiPrompt = `${settings.ai_prompt || "Generate a casual, friendly comment"}${commentRules.text ? `\n\n${commentRules.text}` : ""}`;
    // AI credits (off unless switched on): one comment is one charge. With none left in enforce mode the auto-commenting pauses and the owners are told once.
    const credit = await reserveCredits({ workspaceId: String(settings.workspace_id ?? ""), action: "content.comment", idempotencyKey: `feed-comment:${settings.id}:${String(bestPost.urn || bestPost.social_id || bestPost.ugc_post_urn || "")}`, entity: null }, { log });
    if (credit.blocked) {
        await release();
        await surfaceExhaustedOnce(String(settings.workspace_id), "Feed comments", log);
        return { success: true, skipped: true, reason: "ai_credits_exhausted", account_id: linkedInAccountId, account_name: linkedInAccount.account_name ?? undefined, settings_id: settings.id };
    }
    let groqResult;
    try {
        groqResult = await withUsageScope(credit, { workspaceId: String(settings.workspace_id), action: "content.comment" }, () => generateInsightfulComment({ system_prompt: aiPrompt, post_content: String(bestPost.content || ""), author: commentAuthorOf(bestPost) }, log));
    }
    catch (err) {
        await credit.refund("The comment was not written");
        await release();
        throw err;
    }
    const generatedComment = groqResult.generatedText;
    if (!generatedComment) {
        await release();
        log?.error({ settings_id: settings.id }, "[ACTION_FEED_AUTO] Groq returned empty comment");
        return {
            success: false,
            error: "Failed to generate AI comment",
            account_id: linkedInAccountId,
            account_name: linkedInAccount.account_name ?? undefined,
            settings_id: settings.id,
        };
    }
    // Resolve social_id (round-trip via Unipile when only numeric post_id is available). When the lookup fails, the post's own typed
    // reference ("urn:li:activity:123", Unipile's social_id shape) is used, never a bare number cut from a compound urn.
    try {
        const retrieveUrl = `${apiUrl}/api/v1/posts/${encodeURIComponent(numericPostId)}?account_id=${encodeURIComponent(unipileAccountId)}`;
        const retrieveResponse = await fetch(retrieveUrl, {
            headers: { accept: "application/json", "X-API-KEY": apiKey },
        });
        if (retrieveResponse.ok) {
            const postData = await retrieveResponse.json();
            socialId = String(postData.social_id || postData.id || numericPostId);
            log?.info({ original: numericPostId, socialId }, "[ACTION_FEED_AUTO] Resolved social_id");
        }
    }
    catch (retrieveErr) {
        log?.warn({ err: retrieveErr }, "[ACTION_FEED_AUTO] Could not retrieve post, using original ID");
    }
    // Post comment via /api/v1/posts/{socialId}/comments (graceful — never throws). With "Tag the post author" on (feed_automation_settings
    // .tag_author, migration 192) the comment starts with a LinkedIn mention of the author; a refused tag falls back to the plain comment.
    const commentAuthor = commentAuthorOf(bestPost);
    const sent = await postFeedComment({
        apiUrl, apiKey, socialId, accountId: unipileAccountId, text: generatedComment, author: commentAuthor,
        tagAuthor: Number(settings.tag_author ?? 0) === 1 || settings.tag_author === true, log,
    });
    const commentPosted = sent.posted;
    if (commentPosted) slotHeld = false; // the unit stays used
    const commentError = sent.error;
    // what was posted, as people read it (the mention shown as the author's name)
    commentText = sent.text;
    if (commentPosted) log?.info({ post_id: socialId, comment_preview: commentText.substring(0, 50), tagged: sent.tagged }, "[ACTION_FEED_AUTO] Comment posted");
    else {
        log?.warn({ settings_id: settings.id, post_id: socialId, status: sent.status, error: commentError }, "[ACTION_FEED_AUTO] Comment not posted");
        // another account may try this post later
        await release();
    }
    // Like the post via /api/v1/posts/reaction (best-effort — V1 parity: line 654-696)
    reactionPosted = false;
    try {
        const reactionResponse = await fetch(`${apiUrl}/api/v1/posts/reaction`, {
            method: "POST",
            headers: {
                accept: "application/json",
                "content-type": "application/json",
                "X-API-KEY": apiKey,
            },
            body: JSON.stringify({
                account_id: unipileAccountId,
                post_id: socialId,
                reaction_type: "like",
            }),
        });
        if (reactionResponse.ok) {
            reactionPosted = true;
            log?.info({ post_id: socialId }, "[ACTION_FEED_AUTO] Liked the post");
        }
        else {
            log?.warn({ settings_id: settings.id, post_id: socialId, status: reactionResponse.status }, "[ACTION_FEED_AUTO] Like API non-OK");
        }
    }
    catch (reactionErr) {
        log?.warn({ settings_id: settings.id, post_id: socialId, err: reactionErr }, "[ACTION_FEED_AUTO] Like failed — continuing");
    }
    // Comment failed → do NOT update interaction count, do NOT create lead (V1 parity: line 716)
    if (!commentPosted) {
        log?.info({ settings_id: settings.id }, "[ACTION_FEED_AUTO] Comment not posted — not counting as success");
        return {
            success: false,
            account_id: linkedInAccountId,
            account_name: linkedInAccount.account_name ?? undefined,
            error: commentError || "Comment was not posted to LinkedIn",
            post_author: String(bestPost.author_name || ""),
            post_excerpt: String(bestPost.content || "").slice(0, 300),
            post_url: linkedinPostUrl(bestPost.urn, bestPost.ugc_post_urn, socialId),
            post_engagement: bestEngagement,
            comment_posted: false,
            reaction_posted: reactionPosted,
            settings_id: settings.id,
        };
    }
    } catch (heldErr) {
        // anything unexpected before the comment is known to be posted gives the budget unit and the claim back
        if (slotHeld) await release();
        throw heldErr;
    }
    // Update interaction tracking
    const newInteractionCount = currentInteractions + 1;
    const updatedCommentedPosts = parseJsonStringArray(settings.commented_posts);
    const keysToStore = [];
    for (const raw of [socialId, bestPost.ugc_post_urn, bestPost.urn]) {
        if (raw) {
            for (const typed of extractAllTypedUrns(raw)) {
                const key = typedUrnToStorageKey(typed);
                if (!keysToStore.includes(key) && !updatedCommentedPosts.includes(key)) {
                    keysToStore.push(key);
                }
            }
        }
    }
    if (keysToStore.length > 0) {
        updatedCommentedPosts.push(...keysToStore);
        if (updatedCommentedPosts.length > 100) {
            updatedCommentedPosts.splice(0, updatedCommentedPosts.length - 100);
        }
    }
    const now = new Date();
    await execute(`UPDATE feed_automation_settings SET interactions_today = ?, last_run_date = ?, commented_posts = ?, updated_at = ? WHERE id = ?`, [newInteractionCount, now, JSON.stringify(updatedCommentedPosts), now, settings.id]);
    // Update account daily_metrics.feed_comments via the unified single-source helper.
    // feed_comments is account-only — campaign_id may be null for non-campaign feed actions.
    try {
        // the account's own counter was taken by the reservation above: only the campaign's rows are written here
        await incrementCampaignMetric(db, {
            campaign_id: settings.campaign_id ?? undefined,
            metric_name: "feed_comments",
            account_id: linkedInAccount.id,
            skip_account: true,
        }, log);
    }
    catch (metricsErr) {
        log?.warn({ settings_id: settings.id, err: metricsErr }, "[ACTION_FEED_AUTO] Failed to update account daily_metrics");
    }
    // Create lead from post author if lead_sheet configured (V1 parity: lines 767-876)
    if (settings.lead_sheet_id) {
        try {
            const authorId = String(bestPost.author_id || (String(bestPost.author_urn || "")).split(":").pop() || "");
            if (authorId && authorId !== "viewAttributedMember" && authorId !== "null") {
                const authorName = String(bestPost.author_name || "");
                const nameParts = authorName.split(" ");
                const firstName = nameParts[0] || "";
                const lastName = nameParts.slice(1).join(" ") || "";
                const profileUrl = String(bestPost.profile_url || bestPost.actionTarget || `https://www.linkedin.com/in/${authorId}`);
                const alreadyOnSheet = await profileExistsOnLeadSheet(db, "leads", settings.lead_sheet_id, authorId);
                if (!alreadyOnSheet) {
                    await execute(`INSERT INTO leads (id, workspace_id, campaign_id, lead_sheet_id, profile_id, name, first_name, last_name, profile_url, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                        crypto.randomUUID(),
                        settings.workspace_id || "",
                        settings.lead_sheet_id,
                        settings.lead_sheet_id,
                        authorId,
                        authorName,
                        firstName,
                        lastName,
                        profileUrl,
                        "pending",
                        now,
                        now,
                    ]);
                    log?.info({ settings_id: settings.id, authorName, authorId }, "[ACTION_FEED_AUTO] Created lead from post author");
                    await execute(`UPDATE lead_sheets SET lead_count = COALESCE(lead_count, 0) + 1 WHERE id = ?`, [settings.lead_sheet_id]);
                }
            }
        }
        catch (leadErr) {
            log?.warn({ settings_id: settings.id, err: leadErr }, "[ACTION_FEED_AUTO] Lead creation failed — continuing");
        }
    }
    log?.info({
        settings_id: settings.id,
        post_id: socialId,
        interactions: `${newInteractionCount}/${dailyLimit}`,
    }, "[ACTION_FEED_AUTO] Done");
    return {
        success: true,
        account_id: linkedInAccountId,
        account_name: linkedInAccount.account_name ?? undefined,
        post_id: socialId,
        post_author: String(bestPost.author_name || ""),
        post_excerpt: String(bestPost.content || "").slice(0, 300),
        post_url: linkedinPostUrl(bestPost.urn, bestPost.ugc_post_urn, socialId),
        post_engagement: bestEngagement,
        comment_text: commentText,
        comment_posted: true,
        reaction_posted: reactionPosted,
        interactions_used: `${newInteractionCount}/${dailyLimit}`,
        settings_id: settings.id,
    };
}
