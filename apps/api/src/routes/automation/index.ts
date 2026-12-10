import { z } from "zod";
import { query } from "@plutomis/db";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { runCronFeedAutomationJob } from "../../queues/cron-feed-automation.job.js";
import { runProcessMlQueueJob } from "../../queues/process-ml-queue.job.js";
import { runCronCleanupMetricsJob } from "../../queues/cron-cleanup-metrics.job.js";
import { runCronViewProfilesJob } from "../../queues/cron-view-profiles.job.js";
import { runCronSendConnectionsJob } from "../../queues/cron-send-connections.job.js";
import { runCronHandleAcceptedJob } from "../../queues/cron-handle-accepted.job.js";
import { runCronWithdrawStaleJob } from "../../queues/cron-withdraw-stale.job.js";
import { runCronReactPostsJob } from "../../queues/cron-react-posts.job.js";
import { runCronEndorseSkillsJob } from "../../queues/cron-endorse-skills.job.js";
import { runCronInitializeLeadsJob } from "../../queues/cron-initialize-leads.job.js";
import { runCronPublishPostsJob } from "../../queues/cron-publish-posts.job.js";
import { captureAutomationRun } from "../../lib/posthog-capture.js";
import { isSuperAdmin } from "../../lib/org-access.js";
const automationRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    // These endpoints run the platform-wide cron jobs (send connections, publish posts, ...) for EVERY tenant; the
    // workspace in the request was only echoed back. Any logged-in customer could fire them in a loop and push other
    // customers' LinkedIn activity outside its schedule and pacing. Platform operators only. (The app does not call them.)
    fastify.addHook("preHandler", async (request, reply) => {
        if (!(await isSuperAdmin(request.auth?.userId))) {
            return reply.code(403).send({ success: false, error: { code: "forbidden", message: "Platform administrators only" } });
        }
    });
    // ── Main orchestration entry point ─────────────────────────────────────────
    fastify.post("/api/v1/automation/run", async (request, reply) => {
        const body = z.object({
            workspace_id: z.string().uuid(),
            campaign_ids: z.array(z.string().uuid()).optional(),
        }).parse(request.body);
        try {
            const result = await runCronFeedAutomationJob(fastify.db, fastify.queues.actionFeedAuto, fastify.log);
            captureAutomationRun(fastify, request, { automation_id: body.workspace_id, result: (result as any)?.success === false ? "failure" : "success" });
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/run] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── ML queue processor ──────────────────────────────────────────────────────
    fastify.post("/api/v1/automation/scheduled-processor", async (_request, reply) => {
        try {
            const result = await runProcessMlQueueJob(fastify.db, fastify.queues.profileAnalysis, fastify.log);
            return reply.send(result);
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/scheduled-processor] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Cleanup old metrics ──────────────────────────────────────────────────────
    fastify.post("/api/v1/automation/cleanup", async (request, reply) => {
        const body = z.object({
            workspace_id: z.string().uuid(),
        }).parse(request.body);
        try {
            const result = await runCronCleanupMetricsJob(fastify.db, fastify.queues.actionCleanup, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/cleanup] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Test counters — real DB queries ────────────────────────────────────────
    fastify.post("/api/v1/automation/test-counters", async (request, reply) => {
        const body = z.object({
            workspace_id: z.string().uuid(),
        }).parse(request.body);
        try {
            const [sent, accepted, pending] = await Promise.all([
                query("SELECT COUNT(*) AS cnt FROM leads WHERE workspace_id = ? AND status = 'connection_sent'", [body.workspace_id]),
                query("SELECT COUNT(*) AS cnt FROM leads WHERE workspace_id = ? AND status = 'accepted'", [body.workspace_id]),
                query("SELECT COUNT(*) AS cnt FROM leads WHERE workspace_id = ? AND status = 'pending'", [body.workspace_id]),
            ]);
            return reply.send({
                success: true,
                counters: {
                    sent: sent[0]?.cnt ?? 0,
                    accepted: accepted[0]?.cnt ?? 0,
                    pending: pending[0]?.cnt ?? 0,
                },
            });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/test-counters] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Process profile views (ML-enqueue leads needing profile view) ────────────
    fastify.post("/api/v1/automation/process-profile-views", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronViewProfilesJob(fastify.db, fastify.queues.actionViewProfile, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/process-profile-views] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Process connection requests ─────────────────────────────────────────────
    fastify.post("/api/v1/automation/process-connection-requests", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronSendConnectionsJob(fastify.db, fastify.queues.actionSendConnection, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/process-connection-requests] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Process follow-up messages ──────────────────────────────────────────────
    fastify.post("/api/v1/automation/process-followup-messages", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronHandleAcceptedJob(fastify.db, fastify.queues.actionSendChat, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/process-followup-messages] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Process post reactions ──────────────────────────────────────────────────
    fastify.post("/api/v1/automation/process-post-reactions", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronReactPostsJob(fastify.db, fastify.queues.actionReactPost, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/process-post-reactions] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Process skill endorsements ──────────────────────────────────────────────
    fastify.post("/api/v1/automation/process-skill-endorsements", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronEndorseSkillsJob(fastify.db, fastify.queues.actionEndorseSkill, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/process-skill-endorsements] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Initialize pending leads ────────────────────────────────────────────────
    fastify.post("/api/v1/automation/initialize-pending-leads", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronInitializeLeadsJob(fastify.db, null, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/initialize-pending-leads] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Cron: initialize leads ──────────────────────────────────────────────────
    fastify.post("/api/v1/automation/cron-initialize-leads", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronInitializeLeadsJob(fastify.db, null, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/cron-initialize-leads] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Cron: view profiles ─────────────────────────────────────────────────────
    fastify.post("/api/v1/automation/cron-view-profiles", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronViewProfilesJob(fastify.db, fastify.queues.actionViewProfile, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/cron-view-profiles] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Cron: send connection requests ──────────────────────────────────────────
    fastify.post("/api/v1/automation/cron-send-connection-requests", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronSendConnectionsJob(fastify.db, fastify.queues.actionSendConnection, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/cron-send-connection-requests] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Cron: handle accepted leads ──────────────────────────────────────────────
    fastify.post("/api/v1/automation/cron-handle-accepted-leads", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronHandleAcceptedJob(fastify.db, fastify.queues.actionSendChat, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/cron-handle-accepted-leads] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Cron: withdraw stale requests ───────────────────────────────────────────
    fastify.post("/api/v1/automation/cron-withdraw-stale-requests", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronWithdrawStaleJob(fastify.db, fastify.queues.actionWithdrawConnection, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/cron-withdraw-stale-requests] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Cron: react to posts ────────────────────────────────────────────────────
    fastify.post("/api/v1/automation/cron-react-to-posts", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronReactPostsJob(fastify.db, fastify.queues.actionReactPost, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/cron-react-to-posts] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Cron: endorse skills ────────────────────────────────────────────────────
    fastify.post("/api/v1/automation/cron-endorse-skills", async (request, reply) => {
        const body = z.object({ workspace_id: z.string().uuid() }).parse(request.body);
        try {
            const result = await runCronEndorseSkillsJob(fastify.db, fastify.queues.actionEndorseSkill, fastify.log);
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/cron-endorse-skills] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
    // ── Cron: publish scheduled posts to LinkedIn ───────────────────────────────
    fastify.post("/api/v1/automation/cron-publish-posts", async (request, reply) => {
        const body = z.object({
            workspace_id: z.string().uuid(),
            dry_run: z.boolean().optional(),
        }).parse(request.body);
        try {
            const result = await runCronPublishPostsJob(fastify.db, null, fastify.log, { dryRun: body.dry_run });
            return reply.send({ ...result, workspace_id: body.workspace_id });
        }
        catch (err) {
            fastify.log.error({ err }, "[automation/cron-publish-posts] Failed");
            return reply.status(500).send({ success: false, error: String(err) });
        }
    });
};
export default automationRoutes;
