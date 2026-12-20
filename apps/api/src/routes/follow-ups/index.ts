/**
 * /api/v1/follow-ups: the screens of "Pluto follow-ups" follow-ups (migration 103). Behind authenticate + verifyWorkspaceAccess.
 *
 *   GET  /api/v1/follow-ups/sop-docs                      the docs marked for the follow-ups job: what the AI will read (any role)
 *   GET  /api/v1/follow-ups/sample-leads?campaign_id&q    leads of the campaign's sheet to pick a preview from (any role)
 *   POST /api/v1/follow-ups/ai-preview                    { campaign_id, lead_id, step_index, step: { message, ai_goal?, sop_doc_ids? } }
 *        Writes ONE sample message for that lead with the same code and gates as a real send, and returns it with the facts it used.
 *        Sends nothing and stores nothing. Member role or above (a viewer gets 403), 10 a minute per person.
 *
 * 200 { success: true, data }. A campaign or lead of another workspace (or one that does not exist) is the same 404.
 */
import { requestIp } from "../../lib/geo.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { listSampleLeads, listSopDocs, previewSopFollowUp } from "../../services/follow-ups/sop-follow-up.service.js";
import { FollowUpReviewError, listReviews, pendingReviewCount, reviewItem, type ReviewAction } from "../../services/follow-ups/review.service.js";
import { AI_GOAL_MAX, SOP_DOC_IDS_MAX } from "../../lib/sop-follow-up.js";

const id = z.string().min(1).max(64);
export const previewBody = z
    .object({
        campaign_id: id,
        lead_id: id,
        step_index: z.number().int().min(0).max(50).default(0),
        channel: z.enum(["linkedin", "email"]).default("linkedin"),
        step: z
            .object({ message: z.string().max(20000).default(""), subject: z.string().max(500).optional().nullable(), ai_goal: z.string().max(AI_GOAL_MAX).optional().nullable(), sop_doc_ids: z.array(id).max(SOP_DOC_IDS_MAX).optional().nullable() })
            .passthrough(),
    })
    .strict();

const hashKey = (v: unknown) => createHash("sha256").update(String(v ?? "")).digest("hex").slice(0, 24);
const err = (reply: any, status: number, code: string, message: string) => reply.code(status).send({ success: false, error: { code, message } });

export default async function followUpRoutes(fastify: any) {
    // a campaign id of another workspace answers the same 404 as one that does not exist
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.get("/api/v1/follow-ups/sop-docs", async (request: any, reply: any) => {
        reply.header("Cache-Control", "no-store");
        return reply.send({ success: true, data: { docs: await listSopDocs(request.workspace.id) } });
    });

    fastify.get("/api/v1/follow-ups/sample-leads", async (request: any, reply: any) => {
        const campaignId = String(request.query?.campaign_id ?? "");
        if (!campaignId || campaignId.length > 64) return err(reply, 400, "invalid_request", "campaign_id is required");
        const q = String(request.query?.q ?? "").trim().slice(0, 80);
        const leads = await listSampleLeads(request.workspace.id, campaignId, q);
        if (!leads) return err(reply, 404, "not_found", "Campaign not found");
        reply.header("Cache-Control", "no-store");
        return reply.send({ success: true, data: { leads } });
    });

    fastify.post(
        "/api/v1/follow-ups/ai-preview",
        { config: { rateLimit: { max: 10, timeWindow: 60 * 1000, keyGenerator: (req: any) => `fu-preview:${hashKey(req.auth?.userId ?? req.headers.authorization ?? req.headers.cookie ?? requestIp(req))}` } } },
        async (request: any, reply: any) => {
            if (request.workspace.role === "viewer") return err(reply, 403, "forbidden", "Your role can view campaigns but not run a preview");
            const parsed = previewBody.safeParse(request.body);
            if (!parsed.success) return err(reply, 400, "invalid_request", parsed.error.issues[0]?.message ?? "Invalid request");
            const b = parsed.data;
            const out = await previewSopFollowUp({ workspaceId: request.workspace.id, campaignId: b.campaign_id, leadId: b.lead_id, stepIndex: b.step_index, step: b.step, channel: b.channel, log: request.log });
            if (!out) return err(reply, 404, "not_found", "Campaign or lead not found");
            reply.header("Cache-Control", "no-store");
            return reply.send({ success: true, data: out });
        },
    );

    const campaignParam = (request: any) => {
        const c = String(request.query?.campaign_id ?? "");
        return c && c.length <= 64 ? c : null;
    };
    const decide = (action: ReviewAction) => async (request: any, reply: any) => {
        const b = z.object({ text: z.string().max(20000).optional(), subject: z.string().max(500).optional() }).strict().safeParse(request.body ?? {});
        if (!b.success) return err(reply, 400, "invalid_request", b.error.issues[0]?.message ?? "Invalid request");
        try {
            const item = await reviewItem({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role }, String(request.params.id), action, b.data);
            reply.header("Cache-Control", "no-store");
            return reply.send({ success: true, data: item });
        } catch (e: any) {
            if (e instanceof FollowUpReviewError) return err(reply, e.status, e.code, e.message);
            throw e;
        }
    };
    const rate = { config: { rateLimit: { max: 120, timeWindow: 60 * 1000, keyGenerator: (req: any) => `fu-review:${hashKey(req.headers.authorization ?? req.headers.cookie ?? requestIp(req))}` } } };

    fastify.get("/api/v1/follow-ups/reviews", async (request: any, reply: any) => {
        const campaignId = campaignParam(request);
        if (!campaignId) return err(reply, 400, "invalid_request", "campaign_id is required");
        const out = await listReviews(request.workspace.id, campaignId);
        if (!out) return err(reply, 404, "not_found", "Campaign not found");
        reply.header("Cache-Control", "no-store");
        return reply.send({ success: true, data: { ...out, count: out.pending.length } });
    });
    fastify.get("/api/v1/follow-ups/reviews/count", async (request: any, reply: any) => {
        const campaignId = campaignParam(request);
        if (!campaignId) return err(reply, 400, "invalid_request", "campaign_id is required");
        reply.header("Cache-Control", "no-store");
        return reply.send({ success: true, data: { count: await pendingReviewCount(request.workspace.id, campaignId) } });
    });
    fastify.post("/api/v1/follow-ups/reviews/:id/approve", rate, decide("approve"));
    fastify.post("/api/v1/follow-ups/reviews/:id/fallback", rate, decide("fallback"));
    fastify.post("/api/v1/follow-ups/reviews/:id/skip", rate, decide("skip"));
}
