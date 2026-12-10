export const CRON_JOB_DEFINITIONS = [
    { jobName: "cron:cleanup-ops-data", legacyFunction: "cronCleanupOpsData", pattern: "10 4 * * *", portStatus: "done" },
    { jobName: "cron:send-connections", legacyFunction: "cronSendConnectionRequests", pattern: "*/5 * * * *", portStatus: "partial" },
    { jobName: "cron:send-inmails", legacyFunction: "cronSendInMails", pattern: "*/5 * * * *", portStatus: "partial" },
    { jobName: "cron:publish-posts", legacyFunction: "cronPublishScheduledPosts", pattern: "*/5 * * * *", portStatus: "done" },
    { jobName: "cron:process-ml", legacyFunction: "cronProcessMLQueue", pattern: "*/5 * * * *", portStatus: "partial" },
    { jobName: "cron:view-profiles", legacyFunction: "cronViewProfiles", pattern: "*/7 * * * *", portStatus: "partial" },
    { jobName: "cron:view-connected-profiles", legacyFunction: "cronViewConnectedProfiles", pattern: "*/8 * * * *", portStatus: "partial" },
    { jobName: "cron:initialize-leads", legacyFunction: "cronInitializeLeads", pattern: "*/10 * * * *", portStatus: "partial" },
    { jobName: "cron:comment-posts", legacyFunction: "cronExecuteCommentPost", pattern: "*/12 * * * *", portStatus: "partial" },
    { jobName: "cron:handle-accepted", legacyFunction: "cronHandleAcceptedLeads", pattern: "*/15 * * * *", portStatus: "partial" },
    { jobName: "cron:accept-invitations", legacyFunction: "cronAcceptInvitations", pattern: "*/15 * * * *", portStatus: "partial" },
    { jobName: "cron:feed-automation", legacyFunction: "runFeedAutomationNew", pattern: "*/15 * * * *", portStatus: "partial" },
    { jobName: "cron:handle-email-leads", legacyFunction: "cronHandleAcceptedEmailLeads", pattern: "*/15 * * * *", portStatus: "partial" },
    { jobName: "cron:endorse-skills", legacyFunction: "cronExecuteEndorseSkill", pattern: "*/20 * * * *", portStatus: "partial" },
    { jobName: "cron:react-posts", legacyFunction: "cronReactToPosts", pattern: "0 * * * *", portStatus: "partial" },
    { jobName: "cron:withdraw-stale", legacyFunction: "cronWithdrawStaleRequests", pattern: "*/3 * * * *", portStatus: "partial" },
    { jobName: "cron:sync-invitations", legacyFunction: "cronSyncIncomingInvitations", pattern: "0 */6 * * *", portStatus: "partial" },
    { jobName: "cron:check-email-replies", legacyFunction: "checkEmailReplies", pattern: "*/10 * * * *", portStatus: "partial" },
    { jobName: "cron:refresh-accounts", legacyFunction: "cronRefreshLinkedInAccounts", pattern: "0 2 * * *", portStatus: "partial" },
    { jobName: "cron:cleanup-metrics", legacyFunction: "cleanupOldMetrics", pattern: "0 1 * * *", portStatus: "partial" },
    { jobName: "cron:cleanup-campaigns", legacyFunction: "cleanupOrphanedCampaigns", pattern: "0 2 * * *", portStatus: "partial" },
    { jobName: "cron:daily-leads", legacyFunction: "cronDailyLeads", pattern: "*/15 * * * *", portStatus: "done" },
    { jobName: "cron:job-titles", legacyFunction: "cronJobTitles", pattern: "30 3 * * 1", portStatus: "done" },
    { jobName: "cron:recalculate-scores", legacyFunction: "scheduleScoreRecalculation", pattern: "0 0 * * *", portStatus: "partial" },
    { jobName: "cron:cleanup-agent-chats", legacyFunction: "cleanupAgentChats", pattern: "30 3 * * *", portStatus: "done" },
    { jobName: "cron:cleanup-agent-actions", legacyFunction: "cleanupAgentActions", pattern: "45 3 * * *", portStatus: "done" },
    // Plutomis MCP OAuth (docs/mcp-oauth.md): expired access+refresh token rows, and OAuth rows of deleted users (no foreign keys)
    { jobName: "cron:cleanup-oauth-tokens", legacyFunction: "", pattern: "25 4 * * *", portStatus: "done" },
    { jobName: "cron:cleanup-notifications", legacyFunction: "cronCleanupOldNotifications", pattern: "0 3 * * *", portStatus: "partial" },
    // Grace period after a subscription ended (migration 188): warning email 3 days before, then the LinkedIn accounts are removed
    // After an account is removed at Unipile and connected again, its stored chat ids are dead: point them at the new account's chats (lib/linkedin-chat-repair.ts)
    { jobName: "cron:repair-chat-ids", legacyFunction: "", pattern: "50 * * * *", portStatus: "done" },
    { jobName: "cron:monitor-post-comments", legacyFunction: "cronMonitorPostComments", pattern: "*/10 * * * *", portStatus: "partial" },
    { jobName: "cron:process-incoming-invitations", legacyFunction: "cronProcessIncomingInvitations", pattern: "*/15 * * * *", portStatus: "partial" },
    // Phase 9.5 — Trend-based post generation
    { jobName: "cron:trend-aggregation", legacyFunction: "cronTrendAggregation", pattern: "0 */12 * * *", portStatus: "partial" },
    { jobName: "cron:cleanup-trends", legacyFunction: "cronCleanupTrends", pattern: "0 3 * * *", portStatus: "partial" },
    { jobName: "cron:cleanup-generated-posts", legacyFunction: "cronCleanupGeneratedPosts", pattern: "0 4 * * *", portStatus: "partial" },
    // Phase 9.6 — System-level centralized feed scraper (scrapes all 90 feeds, shared across all monitors)
    { jobName: "cron:system-scrape-feeds", legacyFunction: "cronSystemScrapeFeeds", pattern: "0 */12 * * *", portStatus: "done" },
    // Phase 9.6 — Cleanup: purge articles older than 72h that are not trending
    { jobName: "cron:cleanup-system-articles", legacyFunction: "cronCleanupSystemArticles", pattern: "0 3 * * *", portStatus: "done" },
    // Search index and Files: reconcile, requeue stuck extractions, purge old deleted files
    { jobName: "cron:search-reconcile", legacyFunction: "cronSearchReconcile", pattern: "30 2 * * *", portStatus: "done" },
    // Search: index leads created or changed in the last minutes (the nightly reconcile covers the rest)
    { jobName: "cron:search-leads", legacyFunction: "cronSearchLeads", pattern: "*/2 * * * *", portStatus: "done" },
    // CRM: link leads that have no person yet (the Outreach view and People stay complete between backfills)
    { jobName: "cron:crm-link-leads", legacyFunction: "cronCrmLinkLeads", pattern: "*/3 * * * *", portStatus: "done" },
    // Workspace suite W1 — hourly reminder for tasks that just came due
    { jobName: "cron:task-reminders", legacyFunction: "cronTaskReminders", pattern: "0 * * * *", portStatus: "done" },
    // Funnel events (migration 51) — derive missing lead_stage_events from lead dates, bookings, deals and the bot; report hook drift
    { jobName: "cron:funnel-reconcile", legacyFunction: "cronFunnelReconcile", pattern: "*/10 * * * *", portStatus: "done" },
    // Bot guard rails (migration 54) — refresh daily metrics, sweep campaigns through the anomaly rules, purge old counters
    // Bot safety check (migration 183) — the platform's own check of every live Assist or Autopilot bot: run what is queued, and hourly refresh passes
    // older than 6 days. A system job, never charged to the customer.
    // Booking core — expire slot holds, reconcile bookings stuck in pending, retry undelivered calendar writes
    { jobName: "cron:booking-sweeper", legacyFunction: "cronBookingSweeper", pattern: "* * * * *", portStatus: "done" },
    // Scheduling by the bot (migration 53) — due meeting reminders become drafts in the review queue
    // Google two-way sync (migration 50): retry and poll, renew push channels, daily token health (run hourly, one hour-slice of connections each), purge the mirror
    { jobName: "cron:calendar-sync", legacyFunction: "cronCalendarSync", pattern: "* * * * *", portStatus: "done" },
    { jobName: "cron:calendar-watch-renew", legacyFunction: "cronCalendarWatchRenew", pattern: "*/30 * * * *", portStatus: "done" },
    { jobName: "cron:calendar-token-health", legacyFunction: "cronCalendarTokenHealth", pattern: "7 * * * *", portStatus: "done" },
    { jobName: "cron:calendar-mirror-purge", legacyFunction: "cronCalendarMirrorPurge", pattern: "40 3 * * *", portStatus: "done" },
    // Email inbox (migration 60) — send queued messages after their undo window, fail stuck sends, pull Unipile mail
    { jobName: "cron:email-inbox", legacyFunction: "cronEmailInbox", pattern: "* * * * *", portStatus: "done" },
    // Meeting notes (migration 64) — finish abandoned recordings, delete audio that outlived its purpose (failed after 24 hours, orphans), then the daily transcript retention
    { jobName: "cron:meeting-notes-sweeper", legacyFunction: "cronMeetingNotesSweeper", pattern: "*/10 * * * *", portStatus: "done" },
    { jobName: "cron:meeting-notes-retention", legacyFunction: "cronMeetingNotesRetention", pattern: "20 3 * * *", portStatus: "done" },
    // Company Brain (migration 68) — debounced Brain Check after an SOP or profile change, and the weekly check
    { jobName: "cron:brain-check", legacyFunction: "cronBrainCheck", pattern: "*/5 * * * *", portStatus: "done" },
    // Proactive Xupy (migration 71) — daily and weekly briefings that are due, and the alert sweep (a few workspaces per run)
    { jobName: "cron:copilot-proactive", legacyFunction: "cronCopilotProactive", pattern: "*/10 * * * *", portStatus: "done" },
    // Playbooks (migration 70) — find new trigger instances, release delayed runs, expire old proposals
    { jobName: "cron:playbooks", legacyFunction: "cronPlaybooks", pattern: "* * * * *", portStatus: "done" },
    // Learning loop (migration 72) — the weekly scan: signals from conversations and meetings, then improvement proposals (never applied by themselves)
    { jobName: "cron:learning", legacyFunction: "cronLearning", pattern: "23 * * * *", portStatus: "done" },
    // Mobile push (migration 92) — "your meeting starts in 15 minutes"; a no-op until MOBILE_PUSH_ENABLED=true
    { jobName: "cron:mobile-push-reminders", legacyFunction: "cronMobilePushReminders", pattern: "* * * * *", portStatus: "done" },
    // Career suite (migration 130) — new-job alerts for saved searches; a no-op unless CAREERS_SUITE is on and a person turned an alert on
    { jobName: "cron:career-alerts", legacyFunction: "cronCareerAlerts", pattern: "17 * * * *", portStatus: "done" },
    // Community Radar (migration 180, admin only) — read-only scan of public threads every 2 hours and the daily digest at 08:30 India time;
    // both do nothing unless COMMUNITY_RADAR_ENABLED=true (and the digest needs COMMUNITY_RADAR_RECIPIENTS)
    // Referral commissions (migration 204) — a Stripe commission is held 30 days, then this daily job moves the due ones to approved
    // Stripe reconciliation (re-reads Stripe seat subscriptions not verified in 24 hours; ends due white label cancels): switched OFF, as Razorpay
    // has no such job. Stripe stays correct through its webhooks (stored, retried by the sweeper, resent by Stripe for 3 days) and the Billing
    // page's refresh; a cancelled white label line ends with the seat subscription's period-end webhook. Uncomment to turn it back on.
];
export const CRON_PROCESS_ML_JOB = "cron:process-ml";
export function getCronDefinition(jobName) {
    return CRON_JOB_DEFINITIONS.find((d) => d.jobName === jobName);
}
