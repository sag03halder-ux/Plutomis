import fp from "fastify-plugin";
import { Queue } from "bullmq";
export default fp(async (fastify) => {
    if (!fastify.redis) {
        fastify.log.error("❌ Redis must be initialized before BullMQ!");
        throw new Error("Redis plugin dependency missing");
    }
    fastify.log.info("🐂 Initializing BullMQ queues (system + 14 action queues)...");
    const queueOptions = {
        connection: fastify.redis,
        defaultJobOptions: {
            attempts: 3,
            backoff: {
                type: "exponential",
                delay: 5000,
            },
            removeOnComplete: true,
            removeOnFail: 100, // Keep last 100 failures for debugging
        },
    };
    // ── System queues ────────────────────────────────────────────────────────
    const leadImport = new Queue("lead-import", queueOptions);
    const profileAnalysis = new Queue("profile-analysis", queueOptions);
    const emailSend = new Queue("email-send", queueOptions);
    const metricUpdate = new Queue("metric-update", queueOptions);
    const cron = new Queue("cron-orchestration", queueOptions);
    // Text extraction for uploaded files (worker concurrency is low on purpose)
    const fileExtract = new Queue("file-extract", queueOptions);
    // Meeting notes: transcription and summaries (long network calls, own queue so cron is never blocked)
    const meetingNotes = new Queue("meeting-notes", queueOptions);
    // Playbooks (migration 70): trigger events and delayed runs, one job each, retried safely
    const playbooks = new Queue("playbooks", queueOptions);
    // Mobile push (migration 92): one job per push event, sent by the worker so the request that triggered it never waits for Expo
    const mobilePush = new Queue("mobile-push", queueOptions);
    // Live Activities (migration 95): APNs and FCM live updates, one job per event
    const liveActivity = new Queue("live-activity", queueOptions);
    // ── Action queues (14) ───────────────────────────────────────────────────
    const actionSendConnection = new Queue("action-send-connection", queueOptions);
    const actionViewProfile = new Queue("action-view-profile", queueOptions);
    const actionReactPost = new Queue("action-react-post", queueOptions);
    const actionEndorseSkill = new Queue("action-endorse-skill", queueOptions);
    const actionWithdrawConnection = new Queue("action-withdraw-connection", queueOptions);
    const actionSendInmail = new Queue("action-send-inmail", queueOptions);
    const actionSendChat = new Queue("action-send-chat", queueOptions);
    const actionFeedAuto = new Queue("action-feed-auto", queueOptions);
    const actionComment = new Queue("action-comment", queueOptions);
    const actionRefreshAccount = new Queue("action-refresh-account", queueOptions);
    const actionScoreLead = new Queue("action-score-lead", queueOptions);
    const actionSyncInvitations = new Queue("action-sync-invitations", queueOptions);
    const actionCleanup = new Queue("action-cleanup", queueOptions);
    const actionTrendMonitor = new Queue("action-trend-monitor", queueOptions);
    const queues = {
        leadImport,
        profileAnalysis,
        emailSend,
        metricUpdate,
        cron,
        fileExtract,
        meetingNotes,
        playbooks,
        mobilePush,
        liveActivity,
        actionSendConnection,
        actionViewProfile,
        actionReactPost,
        actionEndorseSkill,
        actionWithdrawConnection,
        actionSendInmail,
        actionSendChat,
        actionFeedAuto,
        actionComment,
        actionRefreshAccount,
        actionScoreLead,
        actionSyncInvitations,
        actionCleanup,
        actionTrendMonitor,
    };
    // Close queues when Fastify closes
    fastify.addHook("onClose", async () => {
        fastify.log.info("💤 Closing BullMQ queues...");
        await Promise.all([
            leadImport.close(),
            profileAnalysis.close(),
            emailSend.close(),
            metricUpdate.close(),
            cron.close(),
            fileExtract.close(),
            meetingNotes.close(),
            playbooks.close(),
            mobilePush.close(),
            liveActivity.close(),
            actionSendConnection.close(),
            actionViewProfile.close(),
            actionReactPost.close(),
            actionEndorseSkill.close(),
            actionWithdrawConnection.close(),
            actionSendInmail.close(),
            actionSendChat.close(),
            actionFeedAuto.close(),
            actionComment.close(),
            actionRefreshAccount.close(),
            actionScoreLead.close(),
            actionSyncInvitations.close(),
            actionCleanup.close(),
            actionTrendMonitor.close(),
        ]);
    });
    fastify.decorate("queues", queues);
    fastify.log.info("✅ BullMQ queues decorated successfully (5 system + 14 action)!");
});
