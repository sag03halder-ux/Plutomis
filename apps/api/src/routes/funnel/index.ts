/**
 * /api/v1/funnel: the outreach funnel from lead rows (phase F1, migration 48 adds the dates it reads).
 *
 *   POST /api/v1/funnel   { scope?: { campaign_id?, lead_sheet_id? }, anchor?: "contacted_in_period" | "added_in_period",
 *                           from?, to? (YYYY-MM-DD in `tz`, both inclusive, together), tz? (IANA, default UTC),
 *                           breakdown?: "campaign" | "lead_sheet" | "account" | "none" }
 *
 * Runs behind authenticate + verifyWorkspaceAccess; the workspace comes from the verified request, never from the body.
 * A campaign or lead sheet of another workspace (or one that does not exist) answers the same 404. Responses are
 * { success: true, data } or { success: false, error: { code, message } } with `violations[]` on validation errors.
 * The drill-down is the Outreach list (POST /crm/people/list with filters.funnel), see services/funnel/stages.ts.
 *
 * Additive fields of the body (phase F2): trend ("day" | "week" | "month": cohort buckets in `tz`), compare ("previous_period"),
 * times (false skips the time between stages), and breakdown "actor" (bot-assisted versus human only).
 *
 *   POST /api/v1/funnel/qualified       { lead_id, note? }   a person marks a reply as qualified (member and up); the note is kept with the first mark
 *   POST /api/v1/funnel/csv             the built-in funnel as a CSV file (same body as POST /api/v1/funnel)
 *   GET  /api/v1/funnel/qualified/:leadId   { marks: [...] }   the history of qualified marks of a lead (append-only, never undone)
 *
 * Saved funnels (phase F4) live under /api/v1/funnels, see ./saved.ts.
 *   GET  /api/v1/funnel/events/health                 how complete the event log is, and hook drift (owner or admin)
 *   POST /api/v1/funnel/events/backfill { cursor?, batches? }   derive the workspace's events from its lead dates, in steps
 *                                                     (owner or admin); pass the returned cursor back until done is true
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { zodViolations, violationBody } from "../../lib/limits-zod.js";
import { CrmError, requireAdmin, type CrmContext } from "../../services/crm/common.js";
import { eventHealth } from "../../services/funnel/health.service.js";
import { markQualified, qualifiedHistory } from "../../services/funnel/qualify.service.js";
import { backfillWorkspace } from "../../services/funnel/reconcile.service.js";
import { BREAKDOWNS, COMPARES, runFunnel } from "../../services/funnel/funnel.service.js";
import { BUCKETS } from "../../services/funnel/period.js";
import { FUNNEL_ANCHORS } from "../../services/funnel/stages.js";
import { funnelCsv } from "../../services/funnel/funnel-csv.js";
import { registerSavedFunnelRoutes } from "./saved.js";

const id = z.string().min(1).max(64);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-10-31");
export const funnelBody = z
    .object({
        scope: z.object({ campaign_id: id.optional(), lead_sheet_id: id.optional() }).strict().optional(),
        anchor: z.enum(FUNNEL_ANCHORS).optional(),
        from: date.optional(),
        to: date.optional(),
        tz: z.string().min(1).max(64).optional(),
        breakdown: z.enum(BREAKDOWNS).optional(),
        trend: z.enum(BUCKETS).optional(),
        compare: z.enum(COMPARES).optional(),
        times: z.boolean().optional(),
    })
    .strict();

export const qualifiedBody = z.object({ lead_id: id, note: z.string().trim().max(500).optional() }).strict();
export const backfillBody = z.object({ cursor: z.string().max(64).nullable().optional(), batches: z.number().int().min(1).max(50).optional() }).strict();

export default async function funnelRoutes(fastify: any) {
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    const heavy = { config: { rateLimit: { max: 60, timeWindow: 60 * 1000 } } };
    const ctxOf = (request: any): CrmContext => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role });
    /** Runs a handler, answering CrmError as { success: false, error: { code, message } } with its HTTP status. */
    const run = (fn: (ctx: CrmContext, request: any) => Promise<unknown>) => async (request: any, reply: any) => {
        try {
            return reply.send({ success: true, data: await fn(ctxOf(request), request) });
        } catch (err: any) {
            if (err instanceof CrmError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
            throw err;
        }
    };
    const validated = <T>(schema: z.ZodType<T, z.ZodTypeDef, any>, fn: (ctx: CrmContext, body: T, request: any) => Promise<unknown>) => async (request: any, reply: any) => {
        const parsed = schema.safeParse(request.body ?? {});
        if (!parsed.success) return reply.code(400).send(violationBody(zodViolations(parsed.error)));
        return run((ctx, req) => fn(ctx, parsed.data, req))(request, reply);
    };

    /** A CSV answer: the handler returns the text and a name; the file name is a fixed pattern plus a slug of the name. */
    const csvRoute = <T>(schema: z.ZodType<T, z.ZodTypeDef, any>, fn: (ctx: CrmContext, body: T, request: any) => Promise<{ csv: string; name: string }>) => async (request: any, reply: any) => {
        const parsed = schema.safeParse(request.body ?? {});
        if (!parsed.success) return reply.code(400).send(violationBody(zodViolations(parsed.error)));
        try {
            const { csv, name } = await fn(ctxOf(request), parsed.data, request);
            const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "funnel";
            return reply
                .header("content-type", "text/csv; charset=utf-8")
                .header("content-disposition", `attachment; filename="${slug}-${new Date().toISOString().slice(0, 10)}.csv"`)
                .header("cache-control", "no-store")
                .send(csv);
        } catch (err: any) {
            if (err instanceof CrmError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
            throw err;
        }
    };

    fastify.post("/api/v1/funnel", validated(funnelBody, (ctx, body) => runFunnel(ctx, body)));
    fastify.post("/api/v1/funnel/csv", heavy, csvRoute(funnelBody, async (ctx, body) => ({ csv: funnelCsv(await runFunnel(ctx, body) as any, "Outreach funnel"), name: "outreach-funnel" })));
    fastify.post("/api/v1/funnel/qualified", validated(qualifiedBody, (ctx, body) => markQualified(ctx, body.lead_id, body.note)));
    fastify.get("/api/v1/funnel/qualified/:leadId", run((ctx, request) => qualifiedHistory(ctx, String(request.params.leadId))));
    registerSavedFunnelRoutes(fastify, { run, validated, csvRoute });
    fastify.get("/api/v1/funnel/events/health", run(async (ctx) => (requireAdmin(ctx), eventHealth(ctx.workspaceId))));
    fastify.post(
        "/api/v1/funnel/events/backfill",
        validated(backfillBody, async (ctx, body) => (requireAdmin(ctx), backfillWorkspace(ctx.workspaceId, { cursor: body.cursor ?? null, maxBatches: body.batches ?? 10 }))),
    );
}
