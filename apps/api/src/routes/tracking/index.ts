/**
 * /api/v1/tracking/*: tracking sites, the install snippet and the attribution reads (migration 222). Behind authenticate +
 * verifyWorkspaceAccess; the workspace and the role come from the verified request, never from the body. Responses are
 * { success: true, data } or { success: false, error: { code, message } } with `violations[]` on validation errors.
 *
 *   Sites        GET/POST sites, GET/PATCH/DELETE sites/:id, POST sites/:id/rotate-key   (writes owner/admin; reads any member)
 *   Snippet      GET sites/:id/snippet
 *   Attribution  GET people/:personId/attribution?sessions_limit&pages_limit&before
 *                GET spilled?site_id&limit   (owner/admin: people created over an allowance, still hidden)
 *                GET reports/leads?from&to&model=first|last&group_by=source,medium,campaign&site_id
 *
 * The public ingest routes (script and collect) are in ./public.ts and are registered by this plugin too.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { violationBody, zodViolations } from "../../lib/limits-zod.js";
import { CrmError } from "../../services/crm/common.js";
import * as sites from "../../services/tracking/sites.service.js";
import { REPORT_DIMENSIONS, leadsReport, personAttribution, spilledPeople } from "../../services/tracking/attribution.service.js";
import trackingPublicRoutes from "./public.js";
import trackingRetentionPlugin from "../../plugins/tracking-retention.js";

const siteBody = z.object({
    name: z.string().min(1).max(120),
    allowed_domains: z.array(z.string().min(1).max(255)).min(1).max(sites.MAX_DOMAINS_PER_SITE),
    is_enabled: z.boolean().optional(),
    auto_capture_forms: z.boolean().optional(),
    respect_dnt: z.boolean().optional(),
    emit_page_events: z.boolean().optional(),
}).strict();
const sitePatch = siteBody.partial().strict();
const num = (v: unknown): number | undefined => (typeof v === "string" && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

async function authedRoutes(fastify: any) {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    const ctxOf = (request: any): sites.TrackingCtx => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role, log: request.log });

    const h = (schema: z.ZodTypeAny | null, fn: (ctx: sites.TrackingCtx, request: any, body: any, reply: any) => Promise<unknown>) => async (request: any, reply: any) => {
        try {
            let body: unknown;
            if (schema) {
                const parsed = schema.safeParse(request.body ?? {});
                if (!parsed.success) return reply.code(400).send(violationBody(zodViolations(parsed.error)));
                body = parsed.data;
            }
            const data = await fn(ctxOf(request), request, body, reply);
            if (reply.sent) return;
            return reply.header("cache-control", "no-store").send({ success: true, data });
        } catch (err: any) {
            if (err instanceof sites.TrackingError || err instanceof CrmError) {
                return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message }, ...(err.extra ?? {}) });
            }
            if (err?.code === "ER_NO_SUCH_TABLE" && /tracking_|person_attribution/.test(String(err.message))) {
                return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "Tracking needs database migration 222." } });
            }
            throw err;
        }
    };

    fastify.get("/api/v1/tracking/sites", h(null, (ctx) => sites.listSites(ctx)));
    fastify.post("/api/v1/tracking/sites", h(siteBody, async (ctx, _r, body, reply) => {
        const site = await sites.createSite(ctx, body);
        reply.code(201);
        return site;
    }));
    fastify.get("/api/v1/tracking/sites/:id", h(null, (ctx, r) => sites.getSite(ctx, r.params.id)));
    fastify.patch("/api/v1/tracking/sites/:id", h(sitePatch, (ctx, r, body) => sites.updateSite(ctx, r.params.id, body)));
    fastify.delete("/api/v1/tracking/sites/:id", h(null, (ctx, r) => sites.deleteSite(ctx, r.params.id)));
    fastify.post("/api/v1/tracking/sites/:id/rotate-key", h(null, (ctx, r) => sites.rotateSiteKey(ctx, r.params.id)));
    fastify.get("/api/v1/tracking/sites/:id/snippet", h(null, (ctx, r) => {
        const proto = String(r.headers["x-forwarded-proto"] ?? r.protocol ?? "https").split(",")[0]!.trim();
        const host = r.headers["x-forwarded-host"] ?? r.headers.host;
        return sites.snippetFor(ctx, r.params.id, typeof host === "string" && host ? `${proto === "http" ? "http" : "https"}://${host.split(",")[0]!.trim()}` : null);
    }));

    fastify.get("/api/v1/tracking/people/:personId/attribution", h(null, (ctx, r) =>
        personAttribution(ctx, r.params.personId, { sessions_limit: num(r.query?.sessions_limit), pages_limit: num(r.query?.pages_limit), before: str(r.query?.before) })));

    fastify.get("/api/v1/tracking/spilled", h(null, (ctx, r) => spilledPeople(ctx, { site_id: str(r.query?.site_id), limit: num(r.query?.limit) })));

    fastify.get("/api/v1/tracking/reports/leads", h(null, (ctx, r) => {
        const groupBy = str(r.query?.group_by)?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
        const bad = groupBy.find((g) => !(REPORT_DIMENSIONS as readonly string[]).includes(g));
        if (bad) throw new sites.TrackingError(400, "invalid_request", `Cannot group by ${bad.slice(0, 40)}`);
        const model = str(r.query?.model);
        if (model !== undefined && model !== "first" && model !== "last") throw new sites.TrackingError(400, "invalid_request", "model must be first or last");
        return leadsReport(ctx, { from: str(r.query?.from), to: str(r.query?.to), model: model as any, group_by: groupBy as any, site_id: str(r.query?.site_id) });
    }));
}

export default async function trackingRoutes(fastify: any) {
    await fastify.register(trackingPublicRoutes);
    await fastify.register(trackingRetentionPlugin); // daily prune of old page hits, only when TRACKING_INGEST_ENABLED=true
    await fastify.register(authedRoutes);
}
