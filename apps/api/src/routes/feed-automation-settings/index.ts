import { query, queryOne, execute } from "@plutomis/db";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { formatFeedAutomationSettingsForLegacy } from "../../lib/format-feed-automation-settings.js";
import { captureFeedAutomationUpdated } from "../../lib/posthog-capture.js";
import { z } from "zod";
import { limitInt, parseWithViolations } from "../../lib/limits-zod.js";
import { isValidTimezone } from "../../lib/content-automation-schema.js";
import { MAX_KEYWORDS, MAX_KEYWORD_LENGTH, WEEKDAYS } from "../../lib/content-automation.js";
import { FEED_OUTCOMES } from "../../lib/feed-activity.js";
import { listFeedActivity, listFeedStatus, settingsInWorkspace } from "../../services/feed-activity.service.js";
import { getWorkspaceKeywords, keywordsJson } from "../../services/shared-keywords.service.js";
import { setWorkspaceKeywords } from "../../services/shared-keywords-write.service.js";
import { realDb } from "../../services/business-profile/profile.service.js";
const FIELD_LIMIT_KEYS = { daily_interaction_limit: "feed.daily_interaction_limit" } as const;
const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
/** Accept the value or the JSON string the legacy clients used (also the double-encoded form the engines tolerate). */
function fromJson(value) {
    let v = value;
    for (let i = 0; i < 2 && typeof v === "string"; i++) {
        try {
            v = JSON.parse(v);
        }
        catch {
            return v;
        }
    }
    return v;
}
const workingDay = z.object({ active: z.boolean(), from: z.string().regex(HHMM, "must be HH:MM"), to: z.string().regex(HHMM, "must be HH:MM") }).strict();
// The shape isWithinWorkingHours reads: lowercase weekday names, each { active, from, to }. A missing day counts as off.
const workingHoursSchema = z.preprocess(fromJson, z.object(Object.fromEntries(WEEKDAYS.map((d) => [d, workingDay.optional()]))).strict());
const nonNegativeCount = z.number().int().min(0).max(1_000_000);
/**
 * Body of POST and PUT. The daily limit is the registry's 1 to 14 (the slider's range; 0 is invalid, not "use 10").
 * Strict: server-owned fields (`interactions_today`, `commented_posts`, `last_run_date`) are not accepted from the
 * client, so a request cannot reset the daily counter or the commented-posts memory.
 */
const settingsBody = z.object({
    workspace_id: z.string().max(64).optional(),
    is_active: z.boolean().optional(),
    linkedin_account_id: z.string().min(1).max(64).optional(),
    keywords: z.preprocess(fromJson, z.array(z.string().max(MAX_KEYWORD_LENGTH)).max(MAX_KEYWORDS)).optional(),
    min_likes: nonNegativeCount.nullable().optional(),
    max_likes: nonNegativeCount.nullable().optional(),
    min_comments: nonNegativeCount.nullable().optional(),
    max_comments: nonNegativeCount.nullable().optional(),
    daily_interaction_limit: limitInt(FIELD_LIMIT_KEYS.daily_interaction_limit).optional(),
    schedule_timezone: z.string().min(1).max(50).refine(isValidTimezone, "Unknown timezone").optional(),
    working_hours: workingHoursSchema.nullable().optional(),
    ai_prompt: z.string().max(5000).nullable().optional(),
    /** start each comment with a LinkedIn mention of the post's author (migration 192) */
    tag_author: z.boolean().optional(),
    lead_sheet_id: z.string().max(64).nullable().optional(),
}).strict();
function parseJsonField(value) {
    if (value === undefined || value === null || value === "")
        return undefined;
    if (typeof value === "string") {
        try {
            return JSON.parse(value);
        }
        catch {
            return value;
        }
    }
    return value;
}
function mapPayloadToRow(payload, workspaceId) {
    const row = { workspaceId };
    if (payload.is_active !== undefined)
        row.isActive = Boolean(payload.is_active);
    if (payload.linkedin_account_id !== undefined) {
        row.linkedinAccountId = String(payload.linkedin_account_id);
    }
    if (payload.keywords !== undefined)
        row.keywords = parseJsonField(payload.keywords);
    if (payload.min_likes !== undefined)
        row.minLikes = Number(payload.min_likes) || 0;
    if (payload.max_likes !== undefined) {
        row.maxLikes = payload.max_likes === null ? null : Number(payload.max_likes);
    }
    if (payload.min_comments !== undefined)
        row.minComments = Number(payload.min_comments) || 0;
    if (payload.max_comments !== undefined) {
        row.maxComments = payload.max_comments === null ? null : Number(payload.max_comments);
    }
    if (payload.daily_interaction_limit !== undefined) {
        row.dailyInteractionLimit = Number(payload.daily_interaction_limit);
    }
    if (payload.schedule_timezone !== undefined) {
        row.scheduleTimezone = String(payload.schedule_timezone);
    }
    if (payload.working_hours !== undefined) {
        const parsed = parseJsonField(payload.working_hours);
        row.workingHours = typeof parsed === "string" ? parsed : JSON.stringify(parsed);
    }
    if (payload.ai_prompt !== undefined)
        row.aiPrompt = payload.ai_prompt;
    if (payload.tag_author !== undefined)
        row.tagAuthor = payload.tag_author ? 1 : 0;
    if (payload.lead_sheet_id !== undefined)
        row.leadSheetId = String(payload.lead_sheet_id ?? "");
    return row;
}
export default async function feedAutomationSettingsRoutes(fastify) {
    // A foreign or missing account / sheet / campaign id in the request answers the same 404 from the guard.
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.get("/api/v1/feed-automation-settings", async (request, reply) => {
        const workspaceId = request.query.workspace_id ||
            request.headers["x-workspace-id"];
        if (!workspaceId) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "Missing workspace_id" },
            });
            return;
        }
        const items = await query(`SELECT * FROM feed_automation_settings WHERE workspace_id = ?`, [workspaceId]);
        // every account follows the workspace's ONE keyword list; the column on the row is no longer read
        const shared = keywordsJson(await getWorkspaceKeywords({ query }, workspaceId));
        reply.send({ success: true, data: items.map((item) => ({ ...formatFeedAutomationSettingsForLegacy(item), keywords: shared })) });
    });
    /**
     * GET /api/v1/feed-automation-status
     * One status per settings row of the workspace: running or why not, comments today of the limit, the account's remaining
     * daily budget, the last check, and the last 7 days of the log. Derived live; nothing here is a stored "active" flag.
     */
    fastify.get("/api/v1/feed-automation-status", async (request, reply) => {
        const workspaceId = request.workspace?.id || request.headers["x-workspace-id"];
        if (!workspaceId) {
            reply.code(400).send({ success: false, error: { code: "bad_request", message: "Missing workspace_id" } });
            return;
        }
        reply.send({ success: true, data: await listFeedStatus(workspaceId) });
    });
    /**
     * GET /api/v1/feed-automation-activity?settings_id&outcome&days&q&limit&cursor
     * What the automation did, newest first, 25 per page by default (max 100), cursor paginated. Repeated skips with the same
     * reason are one row with repeat_count. A settings id of another workspace is a 404 like a missing one.
     */
    fastify.get("/api/v1/feed-automation-activity", async (request, reply) => {
        const workspaceId = request.workspace?.id || request.headers["x-workspace-id"];
        if (!workspaceId) {
            reply.code(400).send({ success: false, error: { code: "bad_request", message: "Missing workspace_id" } });
            return;
        }
        const q = request.query || {};
        const bad = (message) => reply.code(400).send({ success: false, error: { code: "bad_request", message } });
        if (q.outcome && !FEED_OUTCOMES.includes(q.outcome))
            return bad(`outcome must be one of ${FEED_OUTCOMES.join(", ")}`);
        const days = q.days === undefined || q.days === "" ? null : Number(q.days);
        if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365))
            return bad("days must be a whole number from 1 to 365");
        const limit = q.limit === undefined || q.limit === "" ? 25 : Number(q.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100)
            return bad("limit must be a whole number from 1 to 100");
        if (q.settings_id && !(await settingsInWorkspace(workspaceId, String(q.settings_id)))) {
            reply.code(404).send({ success: false, error: { code: "not_found", message: "Feed automation settings not found" } });
            return;
        }
        const data = await listFeedActivity(workspaceId, {
            settingsId: q.settings_id ? String(q.settings_id) : null,
            outcome: q.outcome ? String(q.outcome) : null,
            sinceDays: days,
            search: q.q ? String(q.q).slice(0, 100) : null,
            limit,
            cursor: q.cursor ? String(q.cursor).slice(0, 200) : null,
        });
        reply.send({ success: true, data });
    });
    fastify.get("/api/v1/feed-automation-settings/:id", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.query.workspace_id ||
            request.headers["x-workspace-id"];
        if (!workspaceId) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "Missing workspace_id" },
            });
            return;
        }
        const item = await queryOne(`SELECT * FROM feed_automation_settings WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId]);
        if (!item) {
            reply.code(404).send({
                success: false,
                error: { code: "not_found", message: "Feed automation settings not found" },
            });
            return;
        }
        reply.send({ success: true, data: { ...formatFeedAutomationSettingsForLegacy(item), keywords: keywordsJson(await getWorkspaceKeywords({ query }, workspaceId)) } });
    });
    fastify.post("/api/v1/feed-automation-settings", async (request, reply) => {
        const payload = parseWithViolations(settingsBody, request.body, reply, FIELD_LIMIT_KEYS);
        if (!payload)
            return;
        const workspaceId = payload.workspace_id ||
            request.headers["x-workspace-id"];
        if (!workspaceId) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "workspace_id is required" },
            });
            return;
        }
        if (!payload.linkedin_account_id) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "linkedin_account_id is required" },
            });
            return;
        }
        const id = crypto.randomUUID();
        const row = mapPayloadToRow(payload, workspaceId);
        // keywords sent here replace the workspace's ONE list (the same as editing them anywhere else)
        if (row.keywords !== undefined) {
            await setWorkspaceKeywords(realDb, { workspaceId, userId: request.auth.userId, queues: fastify.queues, log: request.log }, row.keywords, { note: "Edited on the Engagement page" });
        }
        const sharedKeywords = await getWorkspaceKeywords({ query }, workspaceId);
        await execute(`INSERT INTO feed_automation_settings
        (id, workspace_id, is_active, linkedin_account_id, keywords, min_likes, max_likes,
         min_comments, max_comments, daily_interaction_limit, interactions_today,
         schedule_timezone, working_hours, ai_prompt, commented_posts, lead_sheet_id, last_run_date, tag_author, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`, [
            id,
            workspaceId,
            !!row.isActive,
            row.linkedinAccountId != null ? String(row.linkedinAccountId) : null,
            JSON.stringify(sharedKeywords), // a snapshot; the engine reads the shared list on every run
            row.minLikes != null ? Number(row.minLikes) : null,
            row.maxLikes != null ? Number(row.maxLikes) : null,
            row.minComments != null ? Number(row.minComments) : null,
            row.maxComments != null ? Number(row.maxComments) : null,
            row.dailyInteractionLimit != null ? Number(row.dailyInteractionLimit) : null,
            row.interactionsToday != null ? Number(row.interactionsToday) : null,
            row.scheduleTimezone != null ? String(row.scheduleTimezone) : null,
            row.workingHours != null ? String(row.workingHours) : null,
            row.aiPrompt != null ? String(row.aiPrompt) : null,
            row.commentedPosts != null ? String(row.commentedPosts) : null,
            row.leadSheetId != null ? String(row.leadSheetId) : null,
            row.lastRunDate != null ? String(row.lastRunDate) : null,
            row.tagAuthor ? 1 : 0,
        ]);
        const item = await queryOne(`SELECT * FROM feed_automation_settings WHERE id = ? LIMIT 1`, [id]);
        captureFeedAutomationUpdated(fastify, request, { setting_id: id });
        reply.code(201).send({ success: true, data: { ...formatFeedAutomationSettingsForLegacy(item), keywords: keywordsJson(sharedKeywords) } });
    });
    fastify.put("/api/v1/feed-automation-settings/:id", async (request, reply) => {
        const { id } = request.params;
        const payload = parseWithViolations(settingsBody, request.body, reply, FIELD_LIMIT_KEYS);
        if (!payload)
            return;
        const workspaceId = payload.workspace_id ||
            request.query.workspace_id ||
            request.headers["x-workspace-id"];
        if (!workspaceId) {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "Missing workspace_id" },
            });
            return;
        }
        const existing = await queryOne(`SELECT * FROM feed_automation_settings WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId]);
        if (!existing) {
            reply.code(404).send({
                success: false,
                error: { code: "not_found", message: "Feed automation settings not found" },
            });
            return;
        }
        const row = mapPayloadToRow(payload, workspaceId);
        delete row.workspaceId;
        const setClauses = ["updated_at = NOW()"];
        const setValues = [];
        if (row.isActive !== undefined) {
            setClauses.push("is_active = ?");
            setValues.push(row.isActive);
        }
        if (row.linkedinAccountId !== undefined) {
            setClauses.push("linkedin_account_id = ?");
            setValues.push(row.linkedinAccountId);
        }
        if (row.keywords !== undefined) {
            // the list is shared by every account, Trends and Pluto: this edits THE list, not a copy on this row
            await setWorkspaceKeywords(realDb, { workspaceId, userId: request.auth.userId, queues: fastify.queues, log: request.log }, row.keywords, { note: "Edited on the Engagement page" });
        }
        if (row.minLikes !== undefined) {
            setClauses.push("min_likes = ?");
            setValues.push(row.minLikes);
        }
        if (row.maxLikes !== undefined) {
            setClauses.push("max_likes = ?");
            setValues.push(row.maxLikes);
        }
        if (row.minComments !== undefined) {
            setClauses.push("min_comments = ?");
            setValues.push(row.minComments);
        }
        if (row.maxComments !== undefined) {
            setClauses.push("max_comments = ?");
            setValues.push(row.maxComments);
        }
        if (row.dailyInteractionLimit !== undefined) {
            setClauses.push("daily_interaction_limit = ?");
            setValues.push(row.dailyInteractionLimit);
        }
        if (row.scheduleTimezone !== undefined) {
            setClauses.push("schedule_timezone = ?");
            setValues.push(row.scheduleTimezone);
        }
        if (row.workingHours !== undefined) {
            setClauses.push("working_hours = ?");
            setValues.push(row.workingHours);
        }
        if (row.aiPrompt !== undefined) {
            setClauses.push("ai_prompt = ?");
            setValues.push(row.aiPrompt);
        }
        if (row.tagAuthor !== undefined) {
            setClauses.push("tag_author = ?");
            setValues.push(row.tagAuthor);
        }
        if (row.leadSheetId !== undefined) {
            setClauses.push("lead_sheet_id = ?");
            setValues.push(row.leadSheetId);
        }
        setValues.push(id);
        await execute(`UPDATE feed_automation_settings SET ${setClauses.join(", ")} WHERE id = ?`, setValues);
        const item = await queryOne(`SELECT * FROM feed_automation_settings WHERE id = ? LIMIT 1`, [id]);
        reply.send({ success: true, data: { ...formatFeedAutomationSettingsForLegacy(item), keywords: keywordsJson(await getWorkspaceKeywords({ query }, workspaceId)) } });
    });
}
