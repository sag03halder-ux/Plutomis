/**
 * Content Automation settings: one keyword set / ICP / schedule per workspace.
 * KEYWORDS are not copied anywhere: the one list lives in the Business Profile
 * (services/shared-keywords.service.ts) and the Trend monitor and the Feed
 * Automation engine read it each run. The rest is written through to the
 * engines that already exist so none of them had to change:
 *   - Trend monitor        <- enabled flag
 *   - Feed Automation rows <- working hours, timezone, daily limit,
 *                             active flag, and (optionally) the comment prompt
 *                             derived from the Brand Voice
 *   - post_content_configs <- Brand Voice (the workspace's active config)
 *
 * `db` is injected ({ query, queryOne, execute }) so the sync is unit-tested
 * with a fake database.
 */

import { randomUUID } from "node:crypto";
import {
    buildCommentPrompt,
    buildWorkingHours,
    normalizeKeywords,
    pickMonitorToManage,
    readSchedule,
} from "../lib/content-automation.js";
import { normalizeCommentLimit } from "../lib/content-automation-schema.js";
import { readProfileForContent, writeThroughFromContentAutomation } from "./business-profile/legacy-sync.js";
import { getWorkspaceKeywords } from "./shared-keywords.service.js";

// feed_automation_settings.keywords is a TEXT column (~64 KB).
const MAX_KEYWORDS_JSON = 60000;

export const VOICE_DEFAULTS = {
    voice_prompt: "",
    voice_tone: "professional",
    voice_audience: "",
    forbidden_words: "",
    post_style: "conversational",
    post_format: "story",
};

function parseJson(value, fallback) {
    if (!value)
        return fallback;
    if (typeof value === "object")
        return value;
    try {
        return JSON.parse(value);
    }
    catch {
        return fallback;
    }
}

const dateOnly = (v) => (v ? (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10) : null);
const sameSet = (a, b) => {
    const norm = (list) => JSON.stringify(list.map((k) => k.toLowerCase()).sort());
    return norm(a) === norm(b);
};

export class ContentAutomationError extends Error {
    constructor(message, code = "bad_request") {
        super(message);
        this.code = code;
    }
}

// ---------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------

export async function loadContentAutomation(db, workspaceId) {
    const { query, queryOne } = db;
    // run_until is formatted by the database: mysql2 returns a DATE as a JS Date at
    // *local* midnight, and toISOString() then shifts it a day back in any server
    // timezone east of UTC.
    const row = await queryOne(`SELECT *, DATE_FORMAT(run_until, '%Y-%m-%d') AS run_until_str
       FROM content_automation_settings WHERE workspace_id = ? LIMIT 1`, [workspaceId]);
    const monitors = await query(`SELECT id, name, keywords, enabled, last_run_at, last_error, created_at
       FROM trend_monitors WHERE workspace_id = ? ORDER BY created_at ASC`, [workspaceId]);
    const feedRows = await query(`SELECT f.id, f.linkedin_account_id, f.is_active, f.keywords, f.daily_interaction_limit,
            f.working_hours, f.schedule_timezone, a.account_name
       FROM feed_automation_settings f
       LEFT JOIN linkedin_accounts a ON (a.id = f.linkedin_account_id) AND a.removed_at IS NULL
      WHERE f.workspace_id = ? ORDER BY f.created_at ASC`, [workspaceId]);
    const accounts = await query(`SELECT id, account_name FROM linkedin_accounts
      WHERE removed_at IS NULL AND (workspace_id = ? AND status = 'active') ORDER BY created_at ASC`, [workspaceId]);
    const voiceRow = await queryOne(`SELECT * FROM post_content_configs
      WHERE workspace_id = ? AND is_active = 1 ORDER BY updated_at DESC LIMIT 1`, [workspaceId]);

    // the ONE list: the engines and this page read the same keywords
    const sharedKeywords = await getWorkspaceKeywords(db, workspaceId);
    const pick = pickMonitorToManage(monitors, row?.trend_monitor_id ?? null);
    const monitor = pick.monitor;
    const enginesNow = {
        trends: monitors.some((m) => Number(m.enabled) === 1),
        engagement: feedRows.some((f) => Number(f.is_active) === 1),
    };

    let settings;
    let imported = false;
    if (row) {
        const schedule = readSchedule(row.working_hours);
        settings = {
            keywords: sharedKeywords,
            icp: normalizeIcp(parseJson(row.icp, {})),
            schedule: { ...schedule, timezone: row.schedule_timezone || "UTC" },
            daily_comment_limit: normalizeCommentLimit(row.daily_comment_limit),
            run_until: row.run_until_str ?? dateOnly(row.run_until),
            comments_use_voice: Number(row.comments_use_voice) === 1,
            engines: enginesNow,
        };
    }
    else {
        // First visit: prefill from the shared list (the one-time merge already folded the Feed and Trends lists into it).
        imported = sharedKeywords.length > 0;
        const firstFeed = feedRows[0];
        settings = {
            keywords: sharedKeywords,
            icp: normalizeIcp({}),
            schedule: {
                ...readSchedule(firstFeed?.working_hours ?? null),
                timezone: firstFeed?.schedule_timezone || "UTC",
            },
            daily_comment_limit: normalizeCommentLimit(firstFeed?.daily_interaction_limit),
            run_until: null,
            comments_use_voice: true,
            engines: enginesNow,
        };
    }

    // PRECEDENCE: the Business Profile is the source of truth. Where it holds a value (the primary segment's ICP, the workspace default voice; the keywords are read above)
    // that value is shown; where it holds nothing the legacy column is used. Every save writes both (services/business-profile/legacy-sync.ts).
    const profile = await readProfileForContent(db, workspaceId);
    if (profile?.has.keywords) imported = false;
    if (profile?.has.icp) settings.icp = normalizeIcp(profile.icp);
    const legacyVoice = voiceRow
        ? {
            voice_prompt: voiceRow.voice_prompt ?? "",
            voice_tone: voiceRow.voice_tone ?? VOICE_DEFAULTS.voice_tone,
            voice_audience: voiceRow.voice_audience ?? "",
            forbidden_words: voiceRow.forbidden_words ?? "",
            post_style: voiceRow.post_style ?? VOICE_DEFAULTS.post_style,
            post_format: voiceRow.post_format ?? VOICE_DEFAULTS.post_format,
        }
        : { ...VOICE_DEFAULTS };
    // post_format only exists in the legacy row, so it is kept from there
    const voice = profile?.has.voice ? { ...profile.voice, post_format: legacyVoice.post_format } : legacyVoice;

    return {
        exists: !!row,
        imported,
        settings,
        voice,
        targets: {
            monitor: monitor
                ? {
                    id: monitor.id,
                    name: monitor.name,
                    enabled: Number(monitor.enabled) === 1,
                    keyword_count: sharedKeywords.length, // follows the shared list
                    last_run_at: monitor.last_run_at ? new Date(monitor.last_run_at).toISOString() : null,
                    last_error: monitor.last_error ?? null,
                    // Saving will link this monitor to the setup (it already follows the shared keywords).
                    will_adopt: pick.action === "adopt",
                }
                : null,
            feed: feedRows.map((f) => ({
                id: f.id,
                account_id: f.linkedin_account_id,
                account_name: f.account_name ?? null,
                is_active: Number(f.is_active) === 1,
                keyword_count: sharedKeywords.length, // follows the shared list
            })),
            accounts_available: accounts.map((a) => ({ id: a.id, name: a.account_name })),
        },
    };
}

function normalizeIcp(icp) {
    const list = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, 30) : []);
    return {
        summary: typeof icp?.summary === "string" ? icp.summary : "",
        titles: list(icp?.titles),
        industries: list(icp?.industries),
    };
}

// ---------------------------------------------------------------------------
// Save + write-through
// ---------------------------------------------------------------------------

export async function saveContentAutomation(db, { workspaceId, userId, input, queues, log }) {
    const { query, queryOne, execute } = db;
    const warnings = [];
    const keywords = normalizeKeywords(input.keywords);
    const engines = input.engines;

    if ((engines.trends || engines.engagement) && keywords.length === 0) {
        throw new ContentAutomationError("Add at least one keyword before turning an engine on.");
    }
    if (JSON.stringify(keywords).length > MAX_KEYWORDS_JSON) {
        throw new ContentAutomationError("The keyword list is too long. Remove some keywords.");
    }
    if (input.schedule.from >= input.schedule.to) {
        throw new ContentAutomationError("Working hours must end after they start.");
    }

    const workingHoursJson = JSON.stringify(buildWorkingHours(input.schedule));
    const timezone = input.schedule.timezone;
    // red lines (words, claims, topics never to use) come from the Business Profile when the workspace has one
    const profileNow = await readProfileForContent(db, workspaceId);
    const commentPrompt = input.comments_use_voice
        ? buildCommentPrompt({ voice: input.voice, icp: input.icp, redLines: profileNow?.red_lines ?? null })
        : null;

    // 0. THE keyword list first (with the ICP and voice, as one profile version), so a monitor run queued below already reads the new list.
    //    Nothing is copied to the monitor or the feed rows: they read the shared list themselves.
    const keywordsBefore = await getWorkspaceKeywords(db, workspaceId);
    await writeThroughFromContentAutomation(db, { workspaceId, userId, keywords, icp: normalizeIcp(input.icp), voice: input.voice, log });

    // 1. Brand Voice -> the workspace's active post_content_configs row.
    const activeVoice = await queryOne(`SELECT id FROM post_content_configs
      WHERE workspace_id = ? AND is_active = 1 ORDER BY updated_at DESC LIMIT 1`, [workspaceId]);
    const v = input.voice;
    if (activeVoice) {
        await execute(`UPDATE post_content_configs
          SET voice_prompt = ?, voice_tone = ?, voice_audience = ?, forbidden_words = ?,
              post_style = ?, post_format = ?, updated_at = NOW(3)
        WHERE id = ? AND workspace_id = ?`, [
            v.voice_prompt || null, v.voice_tone, v.voice_audience || null, v.forbidden_words || null,
            v.post_style, v.post_format, activeVoice.id, workspaceId,
        ]);
    }
    else {
        const now = new Date();
        await execute(`INSERT INTO post_content_configs
         (id, workspace_id, user_id, name, is_active, voice_prompt, voice_tone, voice_audience,
          post_format, post_style, forbidden_words, default_max_length, default_include_hashtags,
          default_include_emoji, min_training_post_likes, max_training_posts_to_read, created_at, updated_at)
       VALUES (?, ?, ?, 'default', 1, ?, ?, ?, ?, ?, ?, 3000, 1, 0, 300, 5, ?, ?)`, [
            randomUUID(), workspaceId, userId, v.voice_prompt || null, v.voice_tone, v.voice_audience || null,
            v.post_format, v.post_style, v.forbidden_words || null, now, now,
        ]);
    }

    // 2. Trend monitor: linked to the setup and switched on or off. It reads the shared keywords when it runs.
    const existing = await queryOne(`SELECT trend_monitor_id FROM content_automation_settings WHERE workspace_id = ? LIMIT 1`, [workspaceId]);
    const monitors = await query(`SELECT id, name, keywords, enabled, last_run_at, last_error, created_at
       FROM trend_monitors WHERE workspace_id = ? ORDER BY created_at ASC`, [workspaceId]);
    const report = { monitor: null, feed: { updated: 0, created: 0 }, warnings };
    let managedMonitorId = existing?.trend_monitor_id ?? null;

    if (keywords.length > 0) {
        const pick = pickMonitorToManage(monitors, managedMonitorId);
        let monitorId;
        let needsRun = false;
        if (pick.action === "create") {
            monitorId = randomUUID();
            await execute(`INSERT INTO trend_monitors
             (id, workspace_id, user_id, name, keywords, sources, custom_rss_feeds, fetch_interval_hours,
              min_signal_score, min_item_count, max_items_per_run, trend_age_limit_hours, enabled, created_at, updated_at)
           VALUES (?, ?, ?, 'Content Automation', ?, '[]', NULL, 12, 50, 3, 50, 72, ?, NOW(3), NOW(3))`, [
                monitorId, workspaceId, userId, JSON.stringify(keywords), engines.trends ? 1 : 0,
            ]);
            needsRun = engines.trends;
            report.monitor = { action: "created", id: monitorId, name: "Content Automation" };
        }
        else {
            monitorId = pick.monitor.id;
            const wasEnabled = Number(pick.monitor.enabled) === 1;
            await execute(`UPDATE trend_monitors SET enabled = ?, updated_at = NOW(3)
              WHERE id = ? AND workspace_id = ?`, [engines.trends ? 1 : 0, monitorId, workspaceId]);
            needsRun = engines.trends && (!sameSet(keywordsBefore, keywords) || !wasEnabled);
            report.monitor = {
                action: pick.action === "adopt" ? "adopted" : "updated",
                id: monitorId,
                name: pick.monitor.name,
            };
        }
        managedMonitorId = monitorId;
        if (needsRun) {
            try {
                await queues?.actionTrendMonitor?.add("action:trend-monitor-run", { monitor_id: monitorId }, { removeOnComplete: true, removeOnFail: 50, attempts: 1 });
            }
            catch (err) {
                log?.warn({ err: String(err), monitor_id: monitorId }, "[content-automation] failed to enqueue monitor run");
                warnings.push("monitor_run_not_queued");
            }
        }
    }
    else if (monitors.length > 0) {
        // No keywords: only honour "engines off" without touching anything else.
        await execute(`UPDATE trend_monitors SET enabled = 0, updated_at = NOW(3) WHERE workspace_id = ?`, [workspaceId]);
    }

    // 3. Feed Automation rows follow the same hours and limits (the keywords are read from the shared list on every run).
    const feedRows = await query(`SELECT id FROM feed_automation_settings WHERE workspace_id = ?`, [workspaceId]);
    if (feedRows.length > 0) {
        const sets = [];
        const params = [];
        sets.push("schedule_timezone = ?", "working_hours = ?", "daily_interaction_limit = ?", "is_active = ?");
        params.push(timezone, workingHoursJson, input.daily_comment_limit, engines.engagement ? 1 : 0);
        if (commentPrompt) {
            sets.push("ai_prompt = ?");
            params.push(commentPrompt);
        }
        sets.push("updated_at = NOW()");
        await execute(`UPDATE feed_automation_settings SET ${sets.join(", ")} WHERE workspace_id = ?`, [...params, workspaceId]);
        report.feed.updated = feedRows.length;
    }
    else if (engines.engagement && keywords.length > 0) {
        const account = await queryOne(`SELECT id FROM linkedin_accounts
          WHERE removed_at IS NULL AND (workspace_id = ? AND status = 'active') ORDER BY created_at ASC LIMIT 1`, [workspaceId]);
        if (!account) {
            warnings.push("no_active_linkedin_account");
        }
        else {
            await execute(`INSERT INTO feed_automation_settings
             (id, workspace_id, is_active, linkedin_account_id, keywords, min_likes, max_likes, min_comments, max_comments,
              daily_interaction_limit, interactions_today, schedule_timezone, working_hours, ai_prompt, commented_posts,
              lead_sheet_id, last_run_date, created_at, updated_at)
           VALUES (?, ?, 1, ?, ?, 0, NULL, 0, NULL, ?, 0, ?, ?, ?, NULL, '', NULL, NOW(), NOW())`, [
                randomUUID(), workspaceId, account.id, JSON.stringify(keywords), input.daily_comment_limit,
                timezone, workingHoursJson, commentPrompt,
            ]);
            report.feed.created = 1;
        }
    }

    // 4. Remember the settings. The setup row keeps its own copy of the list only as the fallback for a workspace without a profile (see getWorkspaceKeywords).
    await execute(`INSERT INTO content_automation_settings
       (id, workspace_id, keywords, icp, working_hours, schedule_timezone, daily_comment_limit, run_until, comments_use_voice, trend_monitor_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE keywords = VALUES(keywords), icp = VALUES(icp), working_hours = VALUES(working_hours),
       schedule_timezone = VALUES(schedule_timezone), daily_comment_limit = VALUES(daily_comment_limit),
       run_until = VALUES(run_until), comments_use_voice = VALUES(comments_use_voice),
       trend_monitor_id = COALESCE(VALUES(trend_monitor_id), trend_monitor_id)`, [
        randomUUID(), workspaceId, JSON.stringify(keywords), JSON.stringify(normalizeIcp(input.icp)),
        workingHoursJson, timezone, input.daily_comment_limit, input.run_until ?? null,
        input.comments_use_voice ? 1 : 0, managedMonitorId,
    ]);

    return { report, state: await loadContentAutomation(db, workspaceId) };
}
