import { Worker } from "bullmq";
import { execute } from "@plutomis/db";
import { getCronDefinition, CRON_PROCESS_ML_JOB } from "./cron-definitions.js";
import { runCronStubJob } from "./cron-stub.job.js";
import { runProcessMlQueueJob } from "./process-ml-queue.job.js";
import { runCronViewProfilesJob, CRON_VIEW_PROFILES_JOB, } from "./cron-view-profiles.job.js";
import { runCronSendConnectionsJob, CRON_SEND_CONNECTIONS_JOB, } from "./cron-send-connections.job.js";
import { runCronHandleAcceptedJob, CRON_HANDLE_ACCEPTED_JOB, } from "./cron-handle-accepted.job.js";
import { runCronSendInMailsJob, CRON_SEND_INMAILS_JOB, } from "./cron-send-inmails.job.js";
import { runCronPublishPostsJob, CRON_PUBLISH_POSTS_JOB, } from "./cron-publish-posts.job.js";
import { runCronViewConnectedProfilesJob, CRON_VIEW_CONNECTED_PROFILES_JOB, } from "./cron-view-connected-profiles.job.js";
import { runCronInitializeLeadsJob, CRON_INITIALIZE_LEADS_JOB, } from "./cron-initialize-leads.job.js";
import { runCronCommentPostsJob, CRON_COMMENT_POSTS_JOB, } from "./cron-comment-posts.job.js";
import { runCronAcceptInvitationsJob, CRON_ACCEPT_INVITATIONS_JOB, } from "./cron-accept-invitations.job.js";
import { runCronFeedAutomationJob, CRON_FEED_AUTOMATION_JOB, } from "./cron-feed-automation.job.js";
import { runCronHandleEmailLeadsJob, CRON_HANDLE_EMAIL_LEADS_JOB, } from "./cron-handle-email-leads.job.js";
import { runCronEndorseSkillsJob, CRON_ENDORSE_SKILLS_JOB, } from "./cron-endorse-skills.job.js";
import { runCronReactPostsJob, CRON_REACT_POSTS_JOB, } from "./cron-react-posts.job.js";
import { runCronWithdrawStaleJob, CRON_WITHDRAW_STALE_JOB, } from "./cron-withdraw-stale.job.js";
import { runCronSyncInvitationsJob, CRON_SYNC_INVITATIONS_JOB, } from "./cron-sync-invitations.job.js";
import { runCronCheckEmailRepliesJob, CRON_CHECK_EMAIL_REPLIES_JOB, } from "./cron-check-email-replies.job.js";
import { runCronRefreshAccountsJob, CRON_REFRESH_ACCOUNTS_JOB, } from "./cron-refresh-accounts.job.js";
import { runCronCleanupMetricsJob, CRON_CLEANUP_METRICS_JOB, } from "./cron-cleanup-metrics.job.js";
import { runCronCleanupCampaignsJob, CRON_CLEANUP_CAMPAIGNS_JOB, } from "./cron-cleanup-campaigns.job.js";
import { runCronRecalculateScoresJob, CRON_RECALCULATE_SCORES_JOB, } from "./cron-recalculate-scores.job.js";
import { runCronDailyLeadsJob, CRON_DAILY_LEADS_JOB } from "./cron-daily-leads.job.js";
import { runCronCareerAlertsJob, CRON_CAREER_ALERTS_JOB } from "./cron-career-alerts.job.js";
import { runCronJobTitlesJob, CRON_JOB_TITLES_JOB } from "./cron-job-titles.job.js";
import { runCronCleanupNotificationsJob, CRON_CLEANUP_NOTIFICATIONS_JOB, } from "./cron-cleanup-notifications.job.js";
import { runCronCleanupOAuthTokensJob, CRON_CLEANUP_OAUTH_TOKENS_JOB } from "./cron-cleanup-oauth-tokens.job.js";
import { runCronRepairChatIdsJob, CRON_REPAIR_CHAT_IDS_JOB } from "./cron-repair-chat-ids.job.js";
import { runCronCleanupAgentChatsJob, CRON_CLEANUP_AGENT_CHATS_JOB, } from "./cron-cleanup-agent-chats.job.js";
import { runCronCleanupAgentActionsJob, CRON_CLEANUP_AGENT_ACTIONS_JOB } from "./cron-cleanup-agent-actions.job.js";
import { runCronMonitorPostCommentsJob, CRON_MONITOR_POST_COMMENTS_JOB, } from "./cron-monitor-post-comments.job.js";
import { runCronProcessIncomingInvitationsJob, CRON_PROCESS_INCOMING_INVITATIONS_JOB, } from "./cron-process-incoming-invitations.job.js";
import { runCronTrendAggregationJob, CRON_TREND_AGGREGATION_JOB, runActionTrendMonitorRun, } from "./cron-trend-aggregation.job.js";
import { runCronCleanupTrendsJob, CRON_CLEANUP_TRENDS_JOB, } from "./cron-cleanup-trends.job.js";
import { runCronCleanupGeneratedPostsJob, CRON_CLEANUP_GENERATED_POSTS_JOB, } from "./cron-cleanup-generated-posts.job.js";
import { cronSystemScrapeFeeds, CRON_SYSTEM_SCRAPE_FEEDS_JOB, } from "./cron-system-scrape-feeds.job.js";
import { cronCleanupSystemArticles, CRON_CLEANUP_SYSTEM_ARTICLES_JOB, } from "./cron-cleanup-system-articles.job.js";
import { runCronSearchReconcileJob, CRON_SEARCH_RECONCILE_JOB } from "./cron-search-reconcile.job.js";
import { runCronSearchLeadsJob, CRON_SEARCH_LEADS_JOB } from "./cron-search-leads.job.js";
import { runCronCrmLinkLeadsJob, CRON_CRM_LINK_LEADS_JOB } from "./cron-crm-link-leads.job.js";
import { runCronFunnelReconcileJob, CRON_FUNNEL_RECONCILE_JOB } from "./cron-funnel-reconcile.job.js";
import { runMeetingNotesJob, runCronMeetingNotesSweeperJob, runCronMeetingNotesRetentionJob } from "../services/meeting-notes/jobs.js";
import { CRON_MEETING_NOTES_SWEEPER_JOB, CRON_MEETING_NOTES_RETENTION_JOB } from "../services/meeting-notes/queue.js";
import { runCronBrainCheckJob, CRON_BRAIN_CHECK_JOB } from "./cron-brain-check.job.js";
import { runCronLearningJob, CRON_LEARNING_JOB } from "./cron-learning.job.js";
import { runCronCopilotProactiveJob, CRON_COPILOT_PROACTIVE_JOB } from "./cron-copilot-proactive.job.js";
import { runPlaybooksJob, runCronPlaybooksJob, CRON_PLAYBOOKS_JOB } from "../services/playbooks/jobs.js";
import { runFileExtract } from "../services/files/extract-job.js";
import { EXTRACT_JOB } from "../services/files.service.js";
import { runCronTaskRemindersJob, CRON_TASK_REMINDERS_JOB, } from "./cron-task-reminders.job.js";
import { runCronBookingSweeperJob, CRON_BOOKING_SWEEPER_JOB, } from "./cron-booking-sweeper.job.js";
import { runCronMobilePushRemindersJob, CRON_MOBILE_PUSH_REMINDERS_JOB, } from "./cron-mobile-push.job.js";
import { runMobilePushJob } from "../services/push/push.service.js";
import { runLiveActivityJob } from "../services/live/jobs.js";
import { runCronEmailInboxJob, CRON_EMAIL_INBOX_JOB, EMAIL_INBOX_SEND_JOB } from "./cron-email-inbox.job.js";
import { dispatchOutbox } from "../services/inbox/email/send.service.js";
import { runCronCalendarSyncJob, runCronCalendarWatchRenewJob, runCronCalendarTokenHealthJob, runCronCalendarMirrorPurgeJob, runCalendarSyncJob, CRON_CALENDAR_SYNC_JOB, CRON_CALENDAR_WATCH_RENEW_JOB, CRON_CALENDAR_TOKEN_HEALTH_JOB, CRON_CALENDAR_MIRROR_PURGE_JOB, CALENDAR_SYNC_JOB, } from "./cron-calendar-sync.job.js";
import { runCrmBackfillJob, CRM_BACKFILL_JOB } from "../services/crm/backfill.service.js";
import { analyzeLeadProfile } from "../services/analyze-lead-profile.service.js";
import { viewProfile } from "../services/view-profile.service.js";
import { sendConnectionRequest } from "../services/send-connection-request.service.js";
import { calculateLeadScore } from "../services/calculate-lead-score.service.js";
import { sendFollowUpMessage } from "../services/send-follow-up-message.service.js";
import { endorseSkill } from "../services/endorse-skill.service.js";
import { withdrawConnectionRequest } from "../services/withdraw-connection.service.js";
import { reactToPost } from "../services/react-to-post.service.js";
import { sendChatMessage } from "../services/send-chat-message.service.js";
import { commentOnPost } from "../services/comment-on-post.service.js";
import { runFeedAutoAccountAction } from "../services/feed-auto-account.service.js";
import { runSendInmailAction } from "../services/send-inmail-action.service.js";
import { runMonitorCommentsAccountAction } from "../services/monitor-comments-account.service.js";
import { runRefreshAccountAction } from "../services/refresh-account.service.js";
import { runCleanupMetricsBatchAction } from "../services/cleanup-metrics-batch.service.js";
import { runCleanupCampaignBatchAction } from "../services/cleanup-campaigns-batch.service.js";
import { runEmailSendJob, EMAIL_SEND_ACTION, } from "./email-send.job.js";
import { attachJobObservers } from "./job-observers.js";
import { runCronCleanupOpsDataJob, CRON_CLEANUP_OPS_DATA_JOB } from "./cron-cleanup-ops-data.job.js";
import { ACTION_CALCULATE_LEAD_SCORE, ACTION_BATCH_SCORE_LEADS, ACTION_SEND_CONNECTION, ACTION_VIEW_PROFILE, ACTION_WITHDRAW_CONNECTION, ACTION_REACT_TO_POST, ACTION_ENDORSE_SKILL, ACTION_SEND_CHAT, ACTION_COMMENT, ACTION_SEND_FOLLOW_UP, ACTION_FEED_AUTO_ACCOUNT, ACTION_SEND_INMAIL, ACTION_MONITOR_COMMENTS_ACCOUNT, ACTION_REFRESH_ACCOUNT, ACTION_CLEANUP_METRICS, ACTION_CLEANUP_CAMPAIGN, ACTION_SYNC_INVITATIONS, ACTION_TREND_MONITOR_RUN, getActionConcurrency, } from "./action-constants.js";
export const ACTION_BATCH_ANALYZE_PROFILES = "analyze-lead-profile-batch";
export function startQueueWorkers(fastify) {
    const connection = fastify.redis;
    const workers = [];
    workers.push(new Worker("cron-orchestration", async (job) => {
        if (job.name === CRON_PROCESS_ML_JOB) {
            return runProcessMlQueueJob(fastify.db, fastify.queues.profileAnalysis, fastify.log);
        }
        if (job.name === CRON_VIEW_PROFILES_JOB) {
            return runCronViewProfilesJob(fastify.db, fastify.queues.actionViewProfile, fastify.log);
        }
        if (job.name === CRON_SEND_CONNECTIONS_JOB) {
            return runCronSendConnectionsJob(fastify.db, fastify.queues.actionSendConnection, fastify.log);
        }
        if (job.name === CRON_HANDLE_ACCEPTED_JOB) {
            return runCronHandleAcceptedJob(fastify.db, fastify.queues.actionSendChat, fastify.log);
        }
        const handlerMap = {
            [CRON_SEND_INMAILS_JOB]: () => runCronSendInMailsJob(fastify.db, fastify.queues.actionSendInmail, fastify.log, { dryRun: job.data?.dryRun === true }),
            // Publish-posts gets the feed-automation queue so the existing
            // `CRON_PUBLISH_MAX_WAITING_BACKLOG` skip gate actually has
            // something to count. We also pass `fastify` so the job can
            // read R2 config for attachment fetches.
            [CRON_PUBLISH_POSTS_JOB]: () => runCronPublishPostsJob(
                fastify.db,
                fastify.queues.actionFeedAuto,
                fastify.log,
                undefined,
                { fastify },
            ),
            [CRON_DAILY_LEADS_JOB]: () => runCronDailyLeadsJob(fastify.db, fastify.log),
            // Career suite (migration 130): new-job alerts; a no-op unless CAREERS_SUITE is on
            [CRON_CAREER_ALERTS_JOB]: () => runCronCareerAlertsJob(fastify.db, fastify.log),
            [CRON_JOB_TITLES_JOB]: () => runCronJobTitlesJob(fastify.db, fastify.log),
            [CRON_VIEW_CONNECTED_PROFILES_JOB]: () => runCronViewConnectedProfilesJob(fastify.db, null, fastify.log),
            [CRON_INITIALIZE_LEADS_JOB]: () => runCronInitializeLeadsJob(fastify.db, null, fastify.log),
            [CRON_COMMENT_POSTS_JOB]: () => runCronCommentPostsJob(fastify.db, fastify.queues.actionComment, fastify.log),
            [CRON_PROCESS_AI_REPLIES_JOB]: () => runCronProcessAIRepliesJob(fastify.db, null, fastify.log),
            [CRON_ACCEPT_INVITATIONS_JOB]: () => runCronAcceptInvitationsJob(fastify.db, null, fastify.log),
            [CRON_FEED_AUTOMATION_JOB]: () => runCronFeedAutomationJob(fastify.db, fastify.queues.actionFeedAuto, fastify.log),
            [CRON_HANDLE_EMAIL_LEADS_JOB]: () => runCronHandleEmailLeadsJob(fastify.db, null, fastify.log, fastify.queues.emailSend),
            [CRON_ENDORSE_SKILLS_JOB]: () => runCronEndorseSkillsJob(fastify.db, fastify.queues.actionEndorseSkill, fastify.log),
            [CRON_REACT_POSTS_JOB]: () => runCronReactPostsJob(fastify.db, fastify.queues.actionReactPost, fastify.log),
            [CRON_WITHDRAW_STALE_JOB]: () => runCronWithdrawStaleJob(fastify.db, fastify.queues.actionWithdrawConnection, fastify.log),
            [CRON_SYNC_INVITATIONS_JOB]: () => runCronSyncInvitationsJob(fastify.db, fastify.queues.actionSyncInvitations, fastify.log),
            [CRON_CHECK_EMAIL_REPLIES_JOB]: () => runCronCheckEmailRepliesJob(fastify.db, null, fastify.log, { r2: fastify.r2 }),
            [CRON_REFRESH_ACCOUNTS_JOB]: () => runCronRefreshAccountsJob(fastify.db, fastify.queues.actionRefreshAccount, fastify.log),
            [CRON_CLEANUP_METRICS_JOB]: () => runCronCleanupMetricsJob(fastify.db, fastify.queues.actionCleanup, fastify.log),
            [CRON_CLEANUP_CAMPAIGNS_JOB]: () => runCronCleanupCampaignsJob(fastify.db, fastify.queues.actionCleanup, fastify.log),
            [CRON_RECALCULATE_SCORES_JOB]: () => runCronRecalculateScoresJob(fastify.db, fastify.queues.actionScoreLead, fastify.log),
            [CRON_CLEANUP_NOTIFICATIONS_JOB]: () => runCronCleanupNotificationsJob(fastify.db, fastify.log),
            [CRON_CLEANUP_OAUTH_TOKENS_JOB]: () => runCronCleanupOAuthTokensJob(fastify.log),
            [CRON_REPAIR_CHAT_IDS_JOB]: () => runCronRepairChatIdsJob(fastify.log),
            [CRON_CLEANUP_AGENT_CHATS_JOB]: () => runCronCleanupAgentChatsJob(fastify.db, fastify.log),
            [CRON_CLEANUP_AGENT_ACTIONS_JOB]: () => runCronCleanupAgentActionsJob(fastify.db, fastify.log),
            [CRON_MONITOR_POST_COMMENTS_JOB]: () => runCronMonitorPostCommentsJob(fastify.db, fastify.log, { actionQueue: fastify.queues.actionFeedAuto }),
            [CRON_PROCESS_INCOMING_INVITATIONS_JOB]: () => runCronProcessIncomingInvitationsJob(fastify.db, fastify.log),
            // Phase 9.5 — Trend-based post generation
            [CRON_TREND_AGGREGATION_JOB]: () => runCronTrendAggregationJob(fastify.db, fastify.log),
            [CRON_CLEANUP_TRENDS_JOB]: () => runCronCleanupTrendsJob(fastify.db, fastify.log),
            [CRON_CLEANUP_GENERATED_POSTS_JOB]: () => runCronCleanupGeneratedPostsJob(fastify.db, fastify.log),
            // Phase 9.6 — System-level centralized feed scraper
            [CRON_SYSTEM_SCRAPE_FEEDS_JOB]: () => cronSystemScrapeFeeds(job, fastify.log),
            // Phase 9.6 — Cleanup: purge articles >72h old that are not trending
            [CRON_CLEANUP_SYSTEM_ARTICLES_JOB]: () => cronCleanupSystemArticles(job, fastify.log),
            [CRON_SEARCH_RECONCILE_JOB]: () => runCronSearchReconcileJob(fastify, fastify.log),
            [CRON_SEARCH_LEADS_JOB]: () => runCronSearchLeadsJob(fastify.log),
            [CRON_CRM_LINK_LEADS_JOB]: () => runCronCrmLinkLeadsJob(fastify.log),
            [CRON_FUNNEL_RECONCILE_JOB]: () => runCronFunnelReconcileJob(fastify.log),
            // Workspace suite W1 — task due reminders
            [CRON_TASK_REMINDERS_JOB]: () => runCronTaskRemindersJob(fastify.db, fastify.log),
            // Booking core (migration 46)
            [CRON_BOOKING_SWEEPER_JOB]: () => runCronBookingSweeperJob(fastify.db, fastify.log),
            // Mobile push (migration 92)
            [CRON_MOBILE_PUSH_REMINDERS_JOB]: () => runCronMobilePushRemindersJob(fastify.log),
            // Email inbox (migration 60)
            [CRON_EMAIL_INBOX_JOB]: () => runCronEmailInboxJob(fastify.log, { r2: fastify.r2 }),
            [EMAIL_INBOX_SEND_JOB]: () => dispatchOutbox(job.data?.outbox_id, { log: fastify.log, r2: fastify.r2 }),
            // Google two-way sync (migration 50)
            [CRON_CALENDAR_SYNC_JOB]: () => runCronCalendarSyncJob(fastify.db, fastify.log),
            [CRON_CALENDAR_WATCH_RENEW_JOB]: () => runCronCalendarWatchRenewJob(fastify.db, fastify.log),
            [CRON_CALENDAR_TOKEN_HEALTH_JOB]: () => runCronCalendarTokenHealthJob(fastify.db, fastify.log),
            [CRON_CALENDAR_MIRROR_PURGE_JOB]: () => runCronCalendarMirrorPurgeJob(fastify.db, fastify.log),
            [CALENDAR_SYNC_JOB]: () => runCalendarSyncJob(job.data, fastify.log),
            // Meeting notes (migration 64)
            [CRON_MEETING_NOTES_SWEEPER_JOB]: () => runCronMeetingNotesSweeperJob(fastify.log),
            [CRON_MEETING_NOTES_RETENTION_JOB]: () => runCronMeetingNotesRetentionJob(fastify.log),
            [CRON_BRAIN_CHECK_JOB]: () => runCronBrainCheckJob(fastify.log),
            [CRON_LEARNING_JOB]: () => runCronLearningJob(fastify.log),
            [CRON_COPILOT_PROACTIVE_JOB]: () => runCronCopilotProactiveJob(fastify.log),
            [CRON_PLAYBOOKS_JOB]: () => runCronPlaybooksJob(fastify.log),
            // CRM people backfill (migration 39): one job per requested run, workspace and run id come from the job data.
            [CRM_BACKFILL_JOB]: () => runCrmBackfillJob(job.data, fastify.log),
            [CRON_CLEANUP_OPS_DATA_JOB]: () => runCronCleanupOpsDataJob(fastify.log),
        };
        const handler = handlerMap[job.name];
        if (handler) {
            return handler();
        }
        const def = getCronDefinition(job.name);
        if (def) {
            return runCronStubJob(def, fastify.log);
        }
        fastify.log.warn({ jobName: job.name }, "Unknown cron-orchestration job");
        return { success: false, reason: "unknown_job" };
    }, { connection }));
    workers.push(new Worker("profile-analysis", async (job) => {
        if (job.name === ACTION_BATCH_ANALYZE_PROFILES) {
            const data = job.data;
            const leadIds = Array.isArray(data.lead_ids) ? data.lead_ids : [];
            if (!leadIds.length) {
                throw new Error("analyze-lead-profile-batch: lead_ids required");
            }
            const results = [];
            for (const leadId of leadIds) {
                const result = await analyzeLeadProfile(fastify.db, {
                    lead_id: leadId,
                    workspace_id: data.workspace_id,
                    force_refresh: data.force_refresh,
                    request_id: `${job.id}:${leadId}`,
                }, fastify.log);
                results.push({
                    lead_id: leadId,
                    success: result.success,
                    reason: result.success ? undefined : result.reason,
                });
            }
            return {
                success: true,
                processed: leadIds.length,
                results,
            };
        }
        if (job.name !== "analyze-lead-profile") {
            return { skipped: true };
        }
        const data = job.data;
        if (!data.lead_id) {
            throw new Error("analyze-lead-profile: lead_id required");
        }
        const result = await analyzeLeadProfile(fastify.db, {
            lead_id: data.lead_id,
            workspace_id: data.workspace_id,
            account_id: data.account_id,
            force_refresh: data.force_refresh,
            request_id: String(job.id),
        }, fastify.log);
        // After successful analysis, enqueue the score-lead job so lead_scores is populated.
        if (result?.success && data.account_id) {
            await fastify.queues.actionScoreLead.add(ACTION_CALCULATE_LEAD_SCORE, {
                lead_id: data.lead_id,
                account_id: data.account_id,
                workspace_id: data.workspace_id,
            }, {
                jobId: `score-after-analyze-${data.lead_id}-${Date.now()}`,
                removeOnComplete: true,
            });
        }
        return result;
    }, {
        connection,
        concurrency: Number(process.env.PROFILE_ANALYSIS_CONCURRENCY || 2),
    }));
    // ── Dedicated action workers (one per action type, concurrency=100) ───────
    // 1. action-send-connection
    // The metric is bumped inside services/send-connection-request.service.ts via
    // incrementCampaignMetric. The worker wrapper must NOT bump it again — that
    // would cause double-counting (one bump from the service, one from the worker).
    workers.push(new Worker("action-send-connection", async (job) => {
        if (job.name === ACTION_SEND_CONNECTION) {
            // GAP-1 FIX: hand the InMail queue to the service so the closed-profile
            // fallback can enqueue an InMail action synchronously without waiting for
            // the next cron-send-inmails tick.
            globalThis.__actionSendInmailQueue = fastify.queues.actionSendInmail;
            try {
                return await sendConnectionRequest(fastify.db, job.data, fastify.log, { fromQueue: true });
            }
            finally {
                globalThis.__actionSendInmailQueue = undefined;
            }
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // 2. action-view-profile
    // The profile_views metric is bumped inside services/view-profile.service.ts.
    // The worker only chains the score-lead enqueue (which feeds lead_scores).
    workers.push(new Worker("action-view-profile", async (job) => {
        if (job.name === ACTION_VIEW_PROFILE) {
            const result = await viewProfile(fastify.db, job.data, fastify.log);
            const data = job.data;
            if (result.success && data.lead_id && data.account_id) {
                await fastify.queues.actionScoreLead.add(ACTION_CALCULATE_LEAD_SCORE, {
                    lead_id: data.lead_id,
                    account_id: data.account_id,
                    workspace_id: data.workspace_id,
                }, { jobId: `score-${data.lead_id}-${Date.now()}`, removeOnComplete: true });
            }
            return result;
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // 3. action-react-post
    workers.push(new Worker("action-react-post", async (job) => {
        if (job.name === ACTION_REACT_TO_POST) {
            return reactToPost(fastify.db, job.data, fastify.log);
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // 4. action-endorse-skill
    workers.push(new Worker("action-endorse-skill", async (job) => {
        if (job.name === ACTION_ENDORSE_SKILL) {
            return endorseSkill(fastify.db, job.data, fastify.log);
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // 5. action-withdraw-connection
    workers.push(new Worker("action-withdraw-connection", async (job) => {
        if (job.name === ACTION_WITHDRAW_CONNECTION) {
            return withdrawConnectionRequest(fastify.db, job.data, fastify.log);
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // 6. action-send-inmail
    workers.push(new Worker("action-send-inmail", async (job) => {
        if (job.name === ACTION_SEND_INMAIL) {
            return runSendInmailAction(fastify.db, job.data, fastify.log);
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // 7. action-send-chat (handles both chat reply and follow-up)
    // messages_sent is bumped inside services/send-chat-message.service.ts and
    // services/send-follow-up-message.service.ts. Worker wrapper does NOT bump again.
    workers.push(new Worker("action-send-chat", async (job) => {
        if (job.name === ACTION_SEND_CHAT) {
            return sendChatMessage(fastify.db, job.data, fastify.log);
        }
        if (job.name === ACTION_SEND_FOLLOW_UP) {
            return sendFollowUpMessage(fastify.db, job.data, fastify.log, fastify.r2);
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // 8. action-feed-auto
    workers.push(new Worker("action-feed-auto", async (job) => {
        if (job.name === ACTION_FEED_AUTO_ACCOUNT) {
            return runFeedAutoAccountAction(fastify.db, job.data, fastify.log);
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // 9. action-comment
    workers.push(new Worker("action-comment", async (job) => {
        if (job.name === ACTION_COMMENT) {
            const data = job.data;
            if (!data.post_url || !data.account_id || !data.text) {
                throw new Error("action:comment requires post_url, account_id, and text");
            }
            const result = await commentOnPost(fastify.db, {
                post_url: data.post_url,
                account_id: data.account_id,
                text: data.text,
                lead_id: data.lead_id,
            }, fastify.log);
            if (result.success && data.lead_id) {
                await execute(`UPDATE leads SET status = 'commented', process_step = 'profile_view', updated_at = ? WHERE id = ?`, [new Date(), data.lead_id]);
            }
            return result;
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // 10. action-refresh-account
    workers.push(new Worker("action-refresh-account", async (job) => {
        if (job.name === ACTION_REFRESH_ACCOUNT) {
            return runRefreshAccountAction(fastify.db, job.data, fastify.log);
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // 11. action-monitor-comments-account (shares feed-auto queue name, separate worker)
    workers.push(new Worker("action-monitor-comments", async (job) => {
        if (job.name === ACTION_MONITOR_COMMENTS_ACCOUNT) {
            return runMonitorCommentsAccountAction(fastify.db, job.data, fastify.log);
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // 12. action-score-lead
    workers.push(new Worker("action-score-lead", async (job) => {
        if (job.name === ACTION_CALCULATE_LEAD_SCORE) {
            return calculateLeadScore(fastify.db, job.data, fastify.log);
        }
        if (job.name === ACTION_BATCH_SCORE_LEADS) {
            const data = job.data;
            const leadIds = Array.isArray(data.lead_ids) ? data.lead_ids : [];
            if (!leadIds.length)
                throw new Error("action:batch-score-leads: lead_ids required");
            const results = [];
            for (const leadId of leadIds) {
                const result = await calculateLeadScore(fastify.db, { lead_id: leadId, workspace_id: data.workspace_id, account_id: data.account_id }, fastify.log);
                results.push({ lead_id: leadId, success: Boolean(result?.success) });
            }
            return { success: true, processed: leadIds.length, results };
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // 13. action-sync-invitations
    workers.push(new Worker("action-sync-invitations", async (job) => {
        if (job.name === ACTION_SYNC_INVITATIONS) {
            return { success: true, note: "delegated to cron handler via cron-orchestration worker" };
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: 50 }));
    // 14. action-cleanup
    workers.push(new Worker("action-cleanup", async (job) => {
        if (job.name === ACTION_CLEANUP_METRICS) {
            return runCleanupMetricsBatchAction(fastify.db, job.data, fastify.log);
        }
        if (job.name === ACTION_CLEANUP_CAMPAIGN) {
            return runCleanupCampaignBatchAction(fastify.db, job.data, fastify.log);
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: 50 }));
    // 15. action-trend-monitor
    workers.push(new Worker("action-trend-monitor", async (job) => {
        if (job.name === ACTION_TREND_MONITOR_RUN) {
            return runActionTrendMonitorRun(fastify.db, fastify.log, job.data);
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: getActionConcurrency() }));
    // File text extraction: PDF parsing is heavy, so few at a time (FILE_EXTRACT_CONCURRENCY, default 2)
    workers.push(new Worker("file-extract", async (job) => {
        if (job.name === EXTRACT_JOB) {
            return runFileExtract(fastify.r2, job.data, fastify.log);
        }
        return { success: false, reason: "unknown_job" };
    }, { connection, concurrency: Math.max(1, Number(process.env.FILE_EXTRACT_CONCURRENCY) || 2) }));
    // Meeting notes: Whisper and LLM calls, a few at a time (MEETING_NOTES_CONCURRENCY, default 2)
    workers.push(new Worker("meeting-notes", async (job) => runMeetingNotesJob(job as any, fastify.log), { connection, concurrency: Math.max(1, Number(process.env.MEETING_NOTES_CONCURRENCY) || 2) }));
    // Playbooks (migration 70): trigger events and delayed runs (PLAYBOOKS_CONCURRENCY, default 3)
    workers.push(new Worker("playbooks", async (job) => runPlaybooksJob(job as any, fastify.log), { connection, concurrency: Math.max(1, Number(process.env.PLAYBOOKS_CONCURRENCY) || 3) }));
    // Mobile push (migration 92): sends to Expo, a few at a time (MOBILE_PUSH_CONCURRENCY, default 2); failures only log
    workers.push(new Worker("mobile-push", async (job) => runMobilePushJob(job as any, fastify.log), { connection, concurrency: Math.max(1, Number(process.env.MOBILE_PUSH_CONCURRENCY) || 2) }));
    // Live Activities (migration 95): APNs and FCM live updates (LIVE_ACTIVITIES_CONCURRENCY, default 2); failures only log
    workers.push(new Worker("live-activity", async (job) => runLiveActivityJob(job as any, fastify.log), { connection, concurrency: Math.max(1, Number(process.env.LIVE_ACTIVITIES_CONCURRENCY) || 2) }));
    // Email send worker — consumes jobs from the email-send queue
    workers.push(new Worker("email-send", async (job) => {
        if (job.name === EMAIL_SEND_ACTION) {
            return runEmailSendJob(fastify.db, job, fastify.log, { r2: fastify.r2 });
        }
        fastify.log.warn({ jobName: job.name }, "Unknown email-send job");
        return { success: false, reason: "unknown_job" };
    }, { connection }));
    // every cron run, and every failure of any queue, is written down for the admin overview
    attachJobObservers(workers, fastify.log);
    fastify.addHook("onClose", async () => {
        await Promise.all(workers.map((w) => w.close()));
    });
    return workers;
}
export { CRON_PROCESS_ML_JOB, CRON_VIEW_PROFILES_JOB, CRON_SEND_CONNECTIONS_JOB, CRON_HANDLE_ACCEPTED_JOB, ACTION_VIEW_PROFILE, ACTION_SEND_CONNECTION, ACTION_SEND_FOLLOW_UP, };
