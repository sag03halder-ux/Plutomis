/**
 * Validation for Content Automation settings. Shared by the Setup route and the
 * agent's proposals, so a change the agent proposes must pass exactly the rules
 * the Setup page enforces.
 */
import { z } from "zod";
import { LIMITS } from "@plutomis/shared-constants";
import { workspaceIdSchema } from "./ids.js";

/**
 * Comments per day, per account. The same range as the Feed Automation slider
 * (sitev2 FeedAutomation.tsx: 1 to 14), because Setup writes it into that feed
 * setting. Default 10.
 */
export const COMMENT_LIMIT = {
    min: LIMITS["content.daily_comment_limit"].min,
    max: LIMITS["content.daily_comment_limit"].max,
    default: LIMITS["content.daily_comment_limit"].default,
};
/** A stored value outside the range (an old row, a direct write) is shown clamped, never trusted. */
export function normalizeCommentLimit(value) {
    const n = Math.floor(Number(value));
    if (!Number.isFinite(n) || n < COMMENT_LIMIT.min) return COMMENT_LIMIT.default;
    return Math.min(COMMENT_LIMIT.max, n);
}

export const VOICE_TONES = ["professional", "casual", "authoritative", "friendly", "humorous", "bold"];
export const POST_FORMATS = ["story", "listicle", "howto", "opinion", "news_reaction", "question", "hook_then_content"];
export const POST_STYLES = ["conversational", "storytelling", "data_driven", "educational", "provocative"];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const isValidTimezone = (tz) => {
    if (/^UTC[+-]\d{2}:\d{2}$/.test(tz))
        return true; // legacy "UTC+05:30" values the engines already accept
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
        return true;
    }
    catch {
        return false;
    }
};

export const SAVE_BODY = z.object({
    workspace_id: workspaceIdSchema,
    keywords: z.array(z.string()).max(1000),
    icp: z.object({
        summary: z.string().max(2000).default(""),
        titles: z.array(z.string().max(120)).max(30).default([]),
        industries: z.array(z.string().max(120)).max(30).default([]),
    }).default({}),
    schedule: z.object({
        days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
        from: z.string().regex(HHMM),
        to: z.string().regex(HHMM),
        // feed_automation_settings.schedule_timezone is varchar(50)
        timezone: z.string().min(1).max(50).refine(isValidTimezone, "Unknown timezone"),
    }).refine((s) => s.from < s.to, { message: "Working hours must end after they start", path: ["to"] }),
    daily_comment_limit: z.number().int().min(COMMENT_LIMIT.min).max(COMMENT_LIMIT.max),
    run_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    comments_use_voice: z.boolean(),
    engines: z.object({ trends: z.boolean(), engagement: z.boolean() }),
    voice: z.object({
        voice_prompt: z.string().max(5000).default(""),
        voice_tone: z.enum(VOICE_TONES).default("professional"),
        voice_audience: z.string().max(500).default(""),
        forbidden_words: z.string().max(1000).default(""),
        post_style: z.enum(POST_STYLES).default("conversational"),
        post_format: z.enum(POST_FORMATS).default("story"),
    }),
});

/** The settings without the workspace id: what saveContentAutomation takes as `input`. */
export const SETTINGS_INPUT = SAVE_BODY.omit({ workspace_id: true });
