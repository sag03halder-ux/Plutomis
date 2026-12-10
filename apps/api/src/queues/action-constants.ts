/**
 * Action job name constants for all action queues.
 *
 * These constants are the canonical job names used when enqueuing work to
 * dedicated action queues. Each action has its own queue (see
 * `src/plugins/bullmq.ts`) and its own worker (see `src/queues/workers.ts`).
 *
 * Pattern:
 *   - Cron jobs enqueue one of these into the appropriate action queue
 *   - Action services consume these jobs from the worker
 *   - Routes can also enqueue directly (e.g. action-send-chat from chat reply)
 *
 * Action queue → job name mapping (the queue named "action-X" accepts "action:X" jobs):
 */
// ── Connection / Lead lifecycle ──────────────────────────────────────────
export const ACTION_SEND_CONNECTION = "action:send-connection";
export const ACTION_VIEW_PROFILE = "action:view-profile";
export const ACTION_WITHDRAW_CONNECTION = "action:withdraw-connection";
// ── Engagement actions ───────────────────────────────────────────────────
export const ACTION_REACT_TO_POST = "action:react-to-post";
export const ACTION_COMMENT = "action:comment";
export const ACTION_ENDORSE_SKILL = "action:endorse-skill";
// ── Messaging ────────────────────────────────────────────────────────────
export const ACTION_SEND_INMAIL = "action:send-inmail";
export const ACTION_SEND_CHAT = "action:send-chat";
export const ACTION_SEND_FOLLOW_UP = "action:send-follow-up";
// ── Feed automation ──────────────────────────────────────────────────────
export const ACTION_FEED_AUTO_ACCOUNT = "action:feed-auto-account";
// ── Account maintenance ──────────────────────────────────────────────────
export const ACTION_REFRESH_ACCOUNT = "action:refresh-account";
export const ACTION_MONITOR_COMMENTS_ACCOUNT = "action:monitor-comments-account";
// ── Scoring ──────────────────────────────────────────────────────────────
export const ACTION_CALCULATE_LEAD_SCORE = "action:calculate-lead-score";
export const ACTION_BATCH_SCORE_LEADS = "action:batch-score-leads";
// ── Cleanup / sync ───────────────────────────────────────────────────────
export const ACTION_CLEANUP_METRICS = "action:cleanup-metrics";
export const ACTION_CLEANUP_CAMPAIGN = "action:cleanup-campaign";
export const ACTION_SYNC_INVITATIONS = "action:sync-invitations";
// ── Trends ───────────────────────────────────────────────────────────────
export const ACTION_TREND_MONITOR_RUN = "action:trend-monitor-run";
/**
 * Default concurrency per action worker. Override via ACTION_CONCURRENCY env var.
 * BullMQ guidance: 100-300 per worker is standard for I/O-bound HTTP-call jobs.
 */
export const DEFAULT_ACTION_CONCURRENCY = 100;
export function getActionConcurrency() {
    const n = Number(process.env.ACTION_CONCURRENCY || DEFAULT_ACTION_CONCURRENCY);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : DEFAULT_ACTION_CONCURRENCY;
}
