/**
 * /api/v1/fundraising: the warm intro (feature 2 of the fundraising work).
 *
 *   GET  /api/v1/fundraising/leads/:leadId/intro-path       the routes to an investor lead (404 for a lead that is not in the workspace)
 *   GET  /api/v1/fundraising/people/:personId/intro-path    the same for a CRM person: { investor: false } when they are not an investor
 *   POST /api/v1/fundraising/leads/:leadId/intro-draft      { connector_lead_id? } -> { message_to_connector, forwardable_blurb, connector }
 *
 * Runs behind authenticate + verifyWorkspaceAccess; the workspace always comes from the verified request. Answers are
 * { success: true, data } or { success: false, error: { code, message } }. The draft is text only: stored nowhere, sent nowhere. It is charged
 * as one "content.message" AI credit action on its first model call (refunded on a 5xx) and limited to 20 per workspace per hour.
 * `opts.llm` lets tests replace the model; the default is the existing groqChatJson.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { requireFundingSuiteRoute } from "../../services/funding-raise/flag.js";
import { zodViolations, violationBody } from "../../lib/limits-zod.js";
import { CrmError, requireWrite, type CrmContext } from "../../services/crm/common.js";
import { deferCreditsForRoutes, isCreditsExhausted } from "../../services/ai-credits/meter.js";
import { groqChatJson } from "../../services/ai/groq.js";
import { introPathForLead, introPathForPerson } from "../../services/fundraising-intro/intro-path.js";
import { allowDraft, introDraft, type DraftLlm } from "../../services/fundraising-intro/intro-draft.js";

const id = z.string().min(1).max(64);
export const draftBody = z.object({ connector_lead_id: id.nullable().optional() }).strict();

export default async function fundraisingIntroRoutes(fastify: any, opts: { llm?: DraftLlm } = {}) {
    const llm: DraftLlm = opts.llm ?? ((o) => (groqChatJson as any)(o));
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    // the Funding suite only (FUNDING_SUITE, an admin grant or a Funding plan): any other workspace gets 404 as if the route did not exist
    fastify.addHook("preHandler", requireFundingSuiteRoute);
    // AI credits (off unless switched on): only the draft makes a model call
    deferCreditsForRoutes(fastify, (request) => (String(request.routeOptions?.url ?? "").endsWith("/intro-draft") ? { action: "content.message" } : null));

    const ctxOf = (request: any): CrmContext => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role });
    const idParam = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 64 ? v : "");
    const fail = (reply: any, err: any) => {
        if (err instanceof CrmError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
        throw err;
    };

    fastify.get("/api/v1/fundraising/leads/:leadId/intro-path", async (request: any, reply: any) => {
        try {
            const leadId = idParam(request.params.leadId);
            if (!leadId) return reply.code(404).send({ success: false, error: { code: "not_found", message: "Investor not found" } });
            return reply.send({ success: true, data: await introPathForLead(ctxOf(request), leadId) });
        } catch (err) {
            return fail(reply, err);
        }
    });

    fastify.get("/api/v1/fundraising/people/:personId/intro-path", async (request: any, reply: any) => {
        try {
            const personId = idParam(request.params.personId);
            if (!personId) return reply.code(404).send({ success: false, error: { code: "not_found", message: "Person not found" } });
            return reply.send({ success: true, data: await introPathForPerson(ctxOf(request), personId) });
        } catch (err) {
            return fail(reply, err);
        }
    });

    fastify.post("/api/v1/fundraising/leads/:leadId/intro-draft", async (request: any, reply: any) => {
        const parsed = draftBody.safeParse(request.body ?? {});
        if (!parsed.success) return reply.code(400).send(violationBody(zodViolations(parsed.error)));
        const leadId = idParam(request.params.leadId);
        if (!leadId) return reply.code(404).send({ success: false, error: { code: "not_found", message: "Investor not found" } });
        try {
            const ctx = ctxOf(request);
            requireWrite(ctx);
            if (!allowDraft(ctx.workspaceId)) {
                return reply.code(429).send({ success: false, error: { code: "rate_limited", message: "Too many drafts this hour, try again later" } });
            }
            return reply.send({ success: true, data: await introDraft(ctx, leadId, parsed.data.connector_lead_id ?? null, llm) });
        } catch (err: any) {
            if (isCreditsExhausted(err)) return reply.code(402).send({ success: false, error: { code: "ai_credits_exhausted", message: err.message } });
            if (err instanceof CrmError) return fail(reply, err);
            fastify.log.warn({ err: String(err?.message ?? err).slice(0, 300) }, "[INTRO_DRAFT] failed");
            return reply.code(503).send({ success: false, error: { code: "unavailable", message: err?.code === "draft_incomplete" ? err.message : "Could not write a draft right now, please try again" } });
        }
    });
}
