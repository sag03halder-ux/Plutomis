import Fastify from "fastify";
import * as dotenv from "dotenv";
import * as path from "path";
import crypto from "node:crypto";
import { fileURLToPath } from "url";
import rateLimit from "@fastify/rate-limit";
// Plugins
import corsPlugin from "./plugins/cors.js";
import compressionPlugin from "./plugins/compression.js";
import cookiePlugin from "@fastify/cookie";
import redisPlugin from "./plugins/redis.js";
import dbPlugin from "./plugins/db.js";
import authPlugin from "./auth/auth-plugin.js";
import tenantContextPlugin from "./plugins/tenant-context.js";
import bullmqPlugin from "./plugins/bullmq.js";
import realtimePlugin from "./plugins/realtime.js";
import metricsPlugin from "./plugins/metrics.js";
import posthogPlugin from "./plugins/posthog.js";
import multipartPlugin from "@fastify/multipart";
// Routes
import healthRoutes from "./routes/health/index.js";
import authRoutes from "./routes/auth/index.js";
import { globalRateLimitKey } from "./lib/rate-limit-key.js";
import mcpOauthRoutes from "./routes/mcp-oauth/index.js";
import connectedAssistantsRoutes from "./routes/connected-assistants/index.js";
import campaignRoutes from "./routes/campaigns/index.js";
import leadRoutes from "./routes/leads/index.js";
import leadRoutesExtended from "./routes/leads-extended/index.js";
import listRoutes from "./routes/lists/index.js";
import linkedinAccountsRoutes from "./routes/linkedin-accounts/index.js";
import postsRoutes from "./routes/posts/index.js";
import feedRoutes from "./routes/feed/index.js";
import aiRoutes from "./routes/ai/index.js";
import analyticsRoutes from "./routes/analytics/index.js";
import mlRoutes from "./routes/ml/index.js";
import automationRoutes from "./routes/automation/index.js";
import sopRoutes from "./routes/sop/index.js";
import workspacesRoutes from "./routes/workspaces/index.js";
import publicApiRoutes from "./routes/public-api/index.js";
import workspaceMembersRoutes from "./routes/workspace-members/index.js";
import docsRoutes from "./routes/docs/index.js";
import docsBrainRoutes from "./routes/docs/brain.js";
import { startDocsLive, stopDocsLive } from "./services/docs-live/index.js";
import crmRoutes from "./routes/crm/index.js";
import funnelRoutes from "./routes/funnel/index.js";
import fundraisingRoutes from "./routes/fundraising/index.js";
import fundingSuiteRoutes from "./routes/funding-suite/index.js";
import fundraisingIntroRoutes from "./routes/fundraising-intro/index.js";
import fundingRaiseRoutes from "./routes/funding-raise/index.js";
import fundingRaiseDeckRoutes from "./routes/funding-raise-deck/index.js";
import careerRoutes from "./routes/career/index.js";
import recruitRoutes from "./routes/recruit/index.js";
import recruitAgencyRoutes from "./routes/recruit/agency.js";
import messageAttachmentRoutes from "./routes/message-attachments/index.js";
import followUpRoutes from "./routes/follow-ups/index.js";
import dashboardRoutes from "./routes/dashboard/index.js";
import canvasRoutes from "./routes/canvases/index.js";
import meRoutes from "./routes/me/index.js";
import mePushRoutes from "./routes/me-push/index.js";
import liveActivitiesRoutes from "./routes/me-push/live-activities.js";
import meMobileRoutes from "./routes/me-mobile/index.js";
import meVoiceRoutes from "./routes/me-voice/index.js";
import { installLiveQueue } from "./services/live/live.service.js";
import { installMobilePushQueue } from "./services/push/push.service.js";
import webhookRoutes from "./routes/webhooks/index.js";
import webhookIntakeRoutes from "./routes/webhook-intake/index.js";
import emailRepliesRoutes from "./routes/email-replies/index.js";
import storageRoutes, { registerR2Plugin } from "./routes/storage/index.js";
import actionsRoutes from "./routes/actions/index.js";
import emailAccountsRoutes from "./routes/email-accounts/index.js";
import chatRoutes from "./routes/chats/index.js";
import messagesRoutes from "./routes/messages/index.js";
import notificationsRoutes from "./routes/notifications/index.js";
import orgMembersRoutes from "./routes/org-members/index.js";
import orgsRoutes from "./routes/orgs/index.js";
import invitationsRoutes from "./routes/invitations/index.js";
import usersRoutes from "./routes/users/index.js";
import orgBrandRoutes from "./routes/org-brand/index.js";
import leadSheetRoutes from "./routes/lead-sheets/index.js";
import feedAutomationSettingsRoutes from "./routes/feed-automation-settings/index.js";
import messageTemplateRoutes from "./routes/message-templates/index.js";
import trendsRoutes from "./routes/trends/index.js";
import postTemplatesRoutes from "./routes/posts/templates/index.js";
import postContentConfigRoutes from "./routes/post-content-config/index.js";
import contentAutomationRoutes from "./routes/content-automation/index.js";
import agentRoutes from "./routes/agent/index.js";
import filesRoutes from "./routes/files/index.js";
import searchRoutes from "./routes/search/index.js";
import tasksRoutes from "./routes/tasks/index.js";
import inboxEmailRoutes from "./routes/inbox-email/index.js";
import inboxRoutes from "./routes/inbox/index.js";
import { installEmailSendScheduler } from "./services/inbox/email/send.service.js";
import { EMAIL_INBOX_SEND_JOB } from "./queues/cron-email-inbox.job.js";
import bookingRoutes from "./routes/booking/index.js";
import bookingPageRoutes from "./routes/booking/pages.js";
import realtimeRoutes from "./routes/realtime/index.js";
import commsRoutes from "./routes/comms/index.js";
import calendarRoutes from "./routes/calendar/index.js";
import { registerCalendarProvider } from "./services/calendar/provider.js";
import { registerGoogleProviderIfEnabled } from "./services/calendar/providers/google.js";
import { installCalendarSync } from "./services/calendar/sync/hooks.js";
import { CALENDAR_SYNC_JOB } from "./services/calendar/sync/request.js";
import meetingNotesRoutes from "./routes/meeting-notes/index.js";
import extensionRoutes from "./routes/extension/index.js";
import businessProfileRoutes from "./routes/business-profile/index.js";
import copilotRoutes from "./routes/copilot/index.js";
import brainCheckRoutes from "./routes/brain-check/index.js";
import learningRoutes from "./routes/learning/index.js";
import proactiveRoutes from "./routes/proactive/index.js";
import playbooksRoutes from "./routes/playbooks/index.js";
import aiTasksRoutes from "./routes/ai-tasks/index.js";
import { failInterruptedAtBoot } from "./services/ai-tasks/ai-tasks.service.js";
import { installPlaybookQueue } from "./services/playbooks/events.js";
import { installMeetingNotesQueue } from "./services/meeting-notes/queue.js";
import jobRolesRoutes from "./routes/job-roles/index.js";
import integrationsHubPlugin from "./plugins/integrations-hub.js";
import { installErrorHandler, installGatewayStatusGuard, rateLimitErrorResponse } from "./plugins/error-handler.js";
import { installLogSafeNotFoundHandler, logSafeReqSerializer } from "./lib/log-safe-url.js";
import { registerCronRepeatableJobs } from "./queues/cron-scheduler.js";
import { startQueueWorkers } from "./queues/workers.js";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Load .env.v2 file
dotenv.config({ path: process.env.PLUTOMIS_ENV_FILE || path.resolve(__dirname, "../../../.env") });
const port = Number(process.env.PORT) || 4000;
const host = "0.0.0.0";
function buildLoggerConfig() {
    const level = process.env.NODE_ENV === "production" ? "info" : "debug";
    const lokiUrl = process.env.LOKI_URL?.trim();
    const usePretty = process.env.NODE_ENV !== "production";
    const targets = [];
    if (usePretty) {
        targets.push({
            target: "pino-pretty",
            options: {
                colorize: true,
                translateTime: "HH:MM:ss Z",
                ignore: "pid,hostname",
            },
        });
    }
    if (lokiUrl) {
        targets.push({
            target: "pino-loki",
            options: {
                host: lokiUrl,
                labels: {
                    app: "api-server",
                    service: "plutomis-api",
                    env: process.env.NODE_ENV || "development",
                },
                batching: true,
                interval: 5,
            },
        });
    }
    // secrets must never reach the log or Loki: headers that carry credentials and any field named like one
    const redact = {
        paths: [
            "req.headers.authorization", "req.headers.cookie", 'req.headers["x-api-key"]', 'req.headers["x-admin-secret"]', 'req.headers["x-impersonation-token"]',
            'res.headers["set-cookie"]', "*.password", "*.token", "*.secret", "*.access_token", "*.premium_token", "*.api_key", "*.apiKey", "*.smtp_pass", "*.smtp_pass_encrypted",
        ],
        censor: "[redacted]",
    };
    // Fastify's own "incoming request" line logs the full req.url, and URLs carry secrets in the query (?secret=, ?token=, ?code=)
    // and in some paths (/public/raise-deck/:token): this serializer logs the path with query values and secret path params redacted
    const serializers = { req: logSafeReqSerializer };
    if (targets.length === 0) {
        return { level, redact, serializers };
    }
    if (targets.length === 1) {
        return { level, redact, serializers, transport: targets[0] };
    }
    return { level, redact, serializers, transport: { targets } };
}
// Initialize Fastify with structured logger (terminal + optional Loki via LOKI_URL)
const fastify = Fastify({
    logger: buildLoggerConfig(),
    // a caller's own request id (a proxy's, or the portal's) is kept when it is sane, so one request can be followed across systems
    genReqId: (req) => {
        const incoming = String(req.headers["x-request-id"] ?? "");
        return /^[A-Za-z0-9._-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    },
    // Default body limit is 1MB — too small for SOP PDFs (10MB).
    bodyLimit: 50 * 1024 * 1024, // 50 MB
});
// Bootstrap Function
async function bootstrap() {
    try {
        fastify.log.info("🚀 Bootstrapping Fastify API server...");
        // 1. Register Core Plugins
        await fastify.register(compressionPlugin);
        await fastify.register(corsPlugin);
        await fastify.register(cookiePlugin);
        await fastify.register(redisPlugin);
        await fastify.register(dbPlugin);
        await fastify.register(authPlugin);
        await fastify.register(tenantContextPlugin);
        await fastify.register(bullmqPlugin);
        await fastify.register(realtimePlugin);
        await fastify.register(metricsPlugin);
        await fastify.register(posthogPlugin);
        await fastify.register(multipartPlugin);
        // 1b. Register R2 storage
        registerR2Plugin(fastify);
        // 1c. Custom content-type parsers for raw binary uploads (e.g. SOP PDFs)
        // Without these, Fastify's default JSON parser rejects raw bodies
        // (causing 415 Unsupported Media Type) and the request hangs because
        // @fastify/multipart intercepts binary streams meant for raw consumption.
        fastify.addContentTypeParser(
            "application/pdf",
            { parseAs: "buffer", bodyLimit: 50 * 1024 * 1024 },
            (_request, body, done) => done(null, body)
        );
        fastify.addContentTypeParser(
            "application/octet-stream",
            { parseAs: "buffer", bodyLimit: 50 * 1024 * 1024 },
            (_request, body, done) => done(null, body)
        );
        fastify.addContentTypeParser(
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            { parseAs: "buffer", bodyLimit: 50 * 1024 * 1024 },
            (_request, body, done) => done(null, body)
        );
        // 2. Register Global Redis-backed Rate Limiter
        fastify.log.info("🛡️  Initializing Redis-backed Rate Limiting...");
        await fastify.register(rateLimit, {
            global: true,
            max: 500, // max 500 requests per minute
            timeWindow: 60 * 1000,
            redis: fastify.redis,
            // one counter per visitor, not per proxy: without this every caller shares the address of the proxy in front of the API
            // (calls the Plutomis MCP server makes for its users get one bucket per access token: lib/rate-limit-key.ts, MCP_SERVER_IPS)
            keyGenerator: (request: any) => globalRateLimitKey(request),
            onExceeding: () => { },
            onExceeded: () => { },
            // an Error with statusCode 429, answered by installErrorHandler (a plain object here made every rate-limited client see a 500)
            errorResponseBuilder: rateLimitErrorResponse,
            addHeadersOnExceeding: {
                "x-ratelimit-limit": true,
                "x-ratelimit-remaining": true,
                "x-ratelimit-reset": true,
            },
            addHeaders: {
                "x-ratelimit-limit": true,
                "x-ratelimit-remaining": true,
                "x-ratelimit-reset": true,
            },
        });
        // the request id goes back to the caller, so a user can quote it and an admin can find the exact request
        fastify.addHook("onRequest", (request, reply, done) => {
            reply.header("x-request-id", request.id);
            done();
        });
        // Global error handler (see plugins/error-handler.ts): keeps 429 as 429, logs and groups 5xx errors, answers with a string error
        installErrorHandler(fastify);
        // never answer 502/504 to a client: Cloudflare replaces those with its own HTML page (see plugins/error-handler.ts)
        installGatewayStatusGuard(fastify);
        // the built-in 404 handler logs "Route GET:<full url> not found", query secrets included; this one logs the safe URL
        installLogSafeNotFoundHandler(fastify);
        // 3. Register Route Controllers
        fastify.log.info("🛣️  Registering routes...");
        await fastify.register(healthRoutes);
        await fastify.register(authRoutes);
        await fastify.register(mcpOauthRoutes);
        await fastify.register(orgBrandRoutes);
        await fastify.register(meRoutes);
        await fastify.register(connectedAssistantsRoutes);
        await fastify.register(mePushRoutes);
        await fastify.register(liveActivitiesRoutes);
        await fastify.register(meMobileRoutes);
        await fastify.register(meVoiceRoutes);
        await fastify.register(campaignRoutes);
        await fastify.register(leadRoutes);
        await fastify.register(leadRoutesExtended);
        await fastify.register(listRoutes);
        await fastify.register(linkedinAccountsRoutes);
        await fastify.register(postsRoutes);
        await fastify.register(feedRoutes);
        await fastify.register(aiRoutes);
        await fastify.register(analyticsRoutes);
        await fastify.register(mlRoutes);
        await fastify.register(automationRoutes);
        await fastify.register(sopRoutes);
        await fastify.register(workspacesRoutes);
        await fastify.register(publicApiRoutes);
        await fastify.register(workspaceMembersRoutes);
        await fastify.register(docsRoutes);
        await fastify.register(docsBrainRoutes);
        await fastify.register(crmRoutes);
        await fastify.register((await import("./routes/tracking/index.js")).default);
        await fastify.register(funnelRoutes);
        // Funding, Recruit and Career suites: off unless FUNDING_SUITE, RECRUITER_SUITE or CAREERS_SUITE turns them on (their routes answer 404 otherwise)
        await fastify.register(fundraisingRoutes);
        await fastify.register(fundingSuiteRoutes);
        await fastify.register(fundraisingIntroRoutes);
        await fastify.register(fundingRaiseRoutes);
        await fastify.register(fundingRaiseDeckRoutes);
        await fastify.register(careerRoutes);
        await fastify.register(recruitRoutes);
        await fastify.register(recruitAgencyRoutes);
        await fastify.register(messageAttachmentRoutes);
        await fastify.register(followUpRoutes);
        await fastify.register(dashboardRoutes);
        await fastify.register(canvasRoutes);
        await fastify.register(webhookRoutes);
        // Inbound provider webhooks (Meta, X, generic HMAC), behind WEBHOOK_INTAKE_ENABLED (off: every request answers 404)
        await fastify.register(webhookIntakeRoutes);
        await fastify.register(emailRepliesRoutes);
        await fastify.register(storageRoutes);
        await fastify.register(actionsRoutes);
        await fastify.register(emailAccountsRoutes);
        await fastify.register(chatRoutes);
        await fastify.register(messagesRoutes);
        await fastify.register(notificationsRoutes);
        await fastify.register(orgMembersRoutes);
        await fastify.register(orgsRoutes);
        await fastify.register(invitationsRoutes);
        await fastify.register(usersRoutes);
        await fastify.register(leadSheetRoutes);
        await fastify.register(jobRolesRoutes);
        await fastify.register(feedAutomationSettingsRoutes);
        await fastify.register(messageTemplateRoutes);
        // Phase 9 — Trend-based post generation
        await fastify.register(trendsRoutes);
        await fastify.register(postTemplatesRoutes);
        // Phase 11 — Voice + SOP + System Prompt post generation
        await fastify.register(postContentConfigRoutes);
        await fastify.register(contentAutomationRoutes);
        await fastify.register(agentRoutes);
        await fastify.register(filesRoutes);
        await fastify.register(searchRoutes);
        await fastify.register(tasksRoutes);
        await fastify.register(inboxEmailRoutes);
        await fastify.register(inboxRoutes);
        // Email inbox: a queued send gets one delayed job on the cron queue; the minute sweeper covers a lost job.
        installEmailSendScheduler((data, o) => fastify.queues?.cron?.add(EMAIL_INBOX_SEND_JOB, data, { jobId: o.jobId, delay: o.delayMs, removeOnComplete: true, attempts: 1 }));
        await fastify.register(bookingRoutes);
        await fastify.register(bookingPageRoutes);
        await fastify.register(realtimeRoutes);
        await fastify.register(commsRoutes);
        await fastify.register(calendarRoutes);
        // The Google provider exists only when CALENDAR_GOOGLE_ENABLED=true and the OAuth client is configured.
        const googleEnabled = registerGoogleProviderIfEnabled(registerCalendarProvider, fastify.log);
        fastify.log.info({ enabled: googleEnabled }, "[CALENDAR] Google provider");
        // Two-way sync: the connection hooks and the debounced queue job (a push notification enqueues one delayed job per calendar).
        if (googleEnabled) installCalendarSync((data, o) => fastify.queues?.cron?.add(CALENDAR_SYNC_JOB, data, { jobId: o.jobId, delay: o.delayMs, removeOnComplete: true, attempts: 1 }));
        await fastify.register(meetingNotesRoutes);
        // Integrations hub (token vault, refresh, rate limiter, health sweep): registers nothing unless INTEGRATIONS_HUB_ENABLED=true
        await fastify.register(integrationsHubPlugin);
        // The browser extension's LinkedIn and task tools: every route answers 404 unless EXTENSION_LINKEDIN=true
        await fastify.register(extensionRoutes);
        await fastify.register(businessProfileRoutes);
        await fastify.register(copilotRoutes);
        await fastify.register(brainCheckRoutes);
        await fastify.register(learningRoutes);
        await fastify.register(proactiveRoutes);
        await fastify.register(playbooksRoutes);
        // AI tasks that outlive the page: anything still "running" belonged to the process that just ended (migration 106; a missing table is not fatal).
        await fastify.register(aiTasksRoutes);
        await failInterruptedAtBoot().then((n) => { if (n > 0) fastify.log.warn({ interrupted: n }, "[ai-tasks] marked tasks interrupted by the restart"); }).catch(() => undefined);
        // Playbooks: a trigger instance and a delayed run are one job each on their own queue (the minute cron finds them; it processes them itself when there is no queue).
        installPlaybookQueue((name, data, o) => fastify.queues?.playbooks?.add(name, data, { jobId: o?.jobId, delay: o?.delayMs, attempts: 3, backoff: { type: "exponential", delay: 15000 }, removeOnComplete: true, removeOnFail: 100 }));
        // Mobile push: a push event is one job on its own queue (the hooks do nothing unless MOBILE_PUSH_ENABLED=true).
        installMobilePushQueue((name, data, o) => (fastify as any).queues?.mobilePush?.add(name, data, { delay: o?.delayMs, attempts: 1, removeOnComplete: true, removeOnFail: 100 }));
        // Live Activities (migration 95): one job per live event, on its own queue (the hooks do nothing unless MOBILE_PUSH_ENABLED and LIVE_ACTIVITIES_ENABLED are true).
        installLiveQueue((name, data, o) => (fastify as any).queues?.liveActivity?.add(name, data, { jobId: o?.jobId, delay: o?.delayMs, attempts: 1, removeOnComplete: true, removeOnFail: 100 }));
        // Meeting notes: a finalized recording or upload becomes one job on its own queue (Whisper, then the summary).
        installMeetingNotesQueue((name, data) => fastify.queues?.meetingNotes?.add(name, data, { attempts: 3, backoff: { type: "exponential", delay: 20000 }, removeOnComplete: true, removeOnFail: 100 }));
        // 4. BullMQ cron + workers (v2 backend — replaces Appwrite cron functions)
        if (process.env.ENABLE_BULLMQ_WORKERS !== "false") {
            startQueueWorkers(fastify);
            await registerCronRepeatableJobs(fastify);
        }
        // 5. Start listening. Fastify refuses addHook once it is listening, so the close hook is registered first.
        fastify.addHook("onClose", async () => { await stopDocsLive(); });
        await fastify.listen({ port, host });
        // Live docs: WebSocket upgrades on this same port (no-op when DOCS_LIVE_ENABLED=false). Needs the proxy to pass Upgrade headers.
        // A failure here must never take the API down: docs fall back to the autosave editor.
        try {
            startDocsLive({ httpServer: fastify.server, redis: fastify.redis ?? null, log: fastify.log });
        }
        catch (error) {
            fastify.log.error(`Live docs could not start, docs use autosave: ${error}`);
        }
        fastify.log.info(`🎯 Fastify server is running on http://${host}:${port}`);
    }
    catch (error) {
        fastify.log.error(`❌ Bootstrap error: ${error}`);
        process.exit(1);
    }
}
bootstrap();
export { fastify };
