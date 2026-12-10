/**
 * Engagement (feed automation) activity: the vocabulary, how a job result becomes a log entry, and how the status strip is derived.
 * Pure functions, no database. Comments post automatically; there is no approval or pending state anywhere in this module.
 */
import { effectiveDaily, effectiveFeedDailyLimit, getDailyMetric } from "./daily-metrics.js";
import { isWithinWorkingHours } from "./working-hours.js";

export const FEED_OUTCOMES = ["posted", "skipped", "failed"] as const;
export type FeedOutcome = (typeof FEED_OUTCOMES)[number];

/** Skip reasons the job already uses (feed-auto-account.service.ts, cron-feed-automation.job.ts). */
export const SKIP_REASONS = [
    "outside_working_hours",
    "daily_limit_reached",
    "account_daily_limit_reached",
    "no_posts_in_feed",
    "no_recent_posts",
    "no_matching_posts",
    "account_not_active",
] as const;
/** Failure reasons: what went wrong when the job tried to act. */
export const FAILURE_REASONS = ["feed_fetch_failed", "comment_generation_failed", "comment_failed", "settings_deactivated", "unexpected_error"] as const;

export type FeedReason = (typeof SKIP_REASONS)[number] | (typeof FAILURE_REASONS)[number];

export interface FeedActivityEntry {
    outcome: FeedOutcome;
    reason_code: string | null;
    post_urn?: string | null;
    post_url?: string | null;
    post_author?: string | null;
    post_excerpt?: string | null;
    comment_text?: string | null;
    liked?: boolean;
    error?: string | null;
}

const clip = (value: unknown, max: number): string | null => {
    if (value === undefined || value === null) return null;
    const s = String(value).replace(/\s+/g, " ").trim();
    if (!s) return null;
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/** Link to a post on LinkedIn from a typed urn (`urn:li:activity:123`), or null. */
export function linkedinPostUrl(...urns: Array<unknown>): string | null {
    for (const u of urns) {
        const m = typeof u === "string" ? u.match(/urn:li:(ugcPost|activity|groupPost):\d+/) : null;
        if (m) return `https://www.linkedin.com/feed/update/${m[0]}/`;
    }
    return null;
}

export function failureReasonFor(error: unknown): FeedReason {
    const text = String(error ?? "");
    if (/^Feed (fetch|API) error/i.test(text)) return "feed_fetch_failed";
    if (/generate AI comment/i.test(text)) return "comment_generation_failed";
    if (/Settings deactivated/i.test(text)) return "settings_deactivated";
    if (/^Comment (API|fetch) error|not posted/i.test(text)) return "comment_failed";
    return "unexpected_error";
}

/**
 * Turns what `runFeedAutoAccountAction` returned into a log entry, or null when the result is not worth a row
 * (an inactive or missing settings row). Never invents data: fields the job did not report stay null.
 */
export function entryFromActionResult(result: any): FeedActivityEntry | null {
    if (!result || typeof result !== "object") return null;
    if (result.reason === "settings_inactive" || result.reason === "no_account") return null;
    if (result.skipped) {
        return { outcome: "skipped", reason_code: String(result.reason ?? "skipped").slice(0, 64) };
    }
    if (result.success && result.comment_posted) {
        return {
            outcome: "posted",
            reason_code: null,
            post_urn: clip(result.post_id, 255),
            post_url: clip(result.post_url, 1000),
            post_author: clip(result.post_author, 255),
            post_excerpt: clip(result.post_excerpt, 500),
            comment_text: result.comment_text ? String(result.comment_text).slice(0, 5000) : null,
            liked: Boolean(result.reaction_posted),
        };
    }
    if (result.success === false) {
        return {
            outcome: "failed",
            reason_code: failureReasonFor(result.error),
            post_author: clip(result.post_author, 255),
            post_excerpt: clip(result.post_excerpt, 500),
            post_url: clip(result.post_url, 1000),
            liked: Boolean(result.reaction_posted),
            error: clip(result.error, 500),
        };
    }
    return null;
}

// ─── Status strip ───────────────────────────────────────────────────────────────────────────────────

export type FeedState = "running" | "paused" | "outside_hours" | "daily_limit" | "account_limit" | "nothing_to_engage" | "needs_attention";

export interface FeedStatus {
    state: FeedState;
    is_active: boolean;
    comments_today: number;
    daily_limit: number;
    /** What is left of the LinkedIn account's shared daily budget (messages plus comments), or null when no account row. */
    budget_remaining: number | null;
    last_checked_at: string | null;
    last_outcome: string | null;
    last_reason: string | null;
}

const iso = (value: unknown): string | null => {
    if (!value) return null;
    const d = value instanceof Date ? value : new Date(String(value));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** Comments counted today: the stored counter only counts when its last run was today (UTC), as the job itself rolls over. */
export function commentsToday(settings: any, now: Date = new Date()): number {
    const last = iso(settings?.last_run_date);
    if (!last) return 0;
    return last.slice(0, 10) === now.toISOString().slice(0, 10) ? Number(settings?.interactions_today ?? 0) : 0;
}

/**
 * Why the automation is, or is not, posting right now. Order matters: a paused row is paused whatever else is true; a missing or
 * inactive LinkedIn account needs attention before limits or hours matter.
 */
export function deriveFeedStatus(settings: any, account: any | null, now: Date = new Date()): FeedStatus {
    const isActive = Boolean(settings?.is_active);
    const dailyLimit = effectiveFeedDailyLimit(settings, { warn: () => {} });
    const today = commentsToday(settings, now);
    let budgetRemaining: number | null = null;
    let accountCapReached = false;
    if (account) {
        const cap = effectiveDaily(account, "message", { warn: () => {} });
        const used = getDailyMetric(account.daily_metrics, "messages_sent") + getDailyMetric(account.daily_metrics, "feed_comments");
        budgetRemaining = Math.max(0, cap - used);
        accountCapReached = used >= cap;
    }
    const base = {
        is_active: isActive,
        comments_today: today,
        daily_limit: dailyLimit,
        budget_remaining: budgetRemaining,
        last_checked_at: iso(settings?.last_checked_at),
        last_outcome: settings?.last_outcome ?? null,
        last_reason: settings?.last_reason ?? null,
    };
    let state: FeedState;
    if (!isActive) state = "paused";
    else if (!account || account.status !== "active") state = "needs_attention";
    else if (today >= dailyLimit) state = "daily_limit";
    else if (accountCapReached) state = "account_limit";
    else if (!isWithinWorkingHours({ working_hours: settings?.working_hours, schedule_timezone: settings?.schedule_timezone })) state = "outside_hours";
    else if (settings?.last_outcome === "skipped" && ["no_posts_in_feed", "no_recent_posts", "no_matching_posts"].includes(String(settings?.last_reason))) state = "nothing_to_engage";
    else state = "running";
    return { state, ...base };
}
