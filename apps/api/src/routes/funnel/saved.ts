/**
 * /api/v1/funnels: saved funnels (phase F4). Registered by routes/funnel/index.ts inside the same plugin, so the same hooks run
 * (authenticate, verifyWorkspaceAccess, hideForeignReferencesOnRoutes).
 *
 *   GET    /api/v1/funnels?scope=all|mine|shared&archived=1       { funnels, limit, active }   own and shared funnels (never another person's private one)
 *   POST   /api/v1/funnels                                        { name, description?, definition, visibility? }   member and up creates private; owner or admin may create shared
 *   GET    /api/v1/funnels/:id                                    the funnel with its current definition and what the caller may do (can_edit, can_share)
 *   PATCH  /api/v1/funnels/:id                                    { version, name?, description?, definition?, visibility? }   a new version; stale version is 409
 *   POST   /api/v1/funnels/:id/duplicate                          a private copy owned by the caller
 *   POST   /api/v1/funnels/:id/archive | /restore
 *   GET    /api/v1/funnels/:id/versions                           the history, newest first (immutable rows)
 *   GET    /api/v1/funnels/:id/versions/:version                  { version, definition }
 *   POST   /api/v1/funnels/:id/run                                { version?, defaults?, scope?, anchor?, from?, to?, tz?, breakdown?, compare?, times? }
 *   POST   /api/v1/funnels/:id/csv                                same body as run; the result as a CSV file (one row per step, then the breakdown)
 *   POST   /api/v1/funnels/preview                                { definition, ...run fields }   run an unsaved draft, nothing stored
 *   GET    /api/v1/funnels/:id/export                             the export file (format plutomis-funnel)
 *   POST   /api/v1/funnels/import                                 the export file as the body: creates a private funnel
 *   GET    /api/v1/funnels/widget                                 { widget_funnel_id, funnel } the funnel the Dashboard widget shows (null: built-in)
 *   PUT    /api/v1/funnels/widget                                 { funnel_id | null }  owner or admin; the funnel must be shared and active
 *
 * Foreign, missing and not-visible funnel ids are the same 404. Validation answers 400 with `violations[]`.
 */
import { z } from "zod";
import { zodViolations, violationBody } from "../../lib/limits-zod.js";
import { BREAKDOWNS, COMPARES } from "../../services/funnel/funnel.service.js";
import { definitionSchema, descriptionSchema, nameSchema } from "../../services/funnel/definition.js";
import { runSavedFunnel, previewDraft } from "../../services/funnel/funnel-runs.js";
import { funnelCsv } from "../../services/funnel/funnel-csv.js";
import {
    createFunnel, duplicateFunnel, exportFunnel, getFunnel, getWidgetFunnelId, importFunnel, listFunnels, listVersions, loadDefinition, loadVisible, setArchived, setWidgetFunnel, updateFunnel,
} from "../../services/funnel/saved.service.js";
import { FUNNEL_ANCHORS } from "../../services/funnel/stages.js";
import { CrmError, notFound, type CrmContext } from "../../services/crm/common.js";

const id = z.string().min(1).max(64);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-10-31");
const runFields = {
    scope: z.object({ campaign_id: id.optional(), lead_sheet_id: id.optional() }).strict().optional(),
    anchor: z.enum(FUNNEL_ANCHORS).optional(),
    from: date.optional(),
    to: date.optional(),
    tz: z.string().min(1).max(64).optional(),
    breakdown: z.enum(BREAKDOWNS).optional(),
    compare: z.enum(COMPARES).optional(),
    times: z.boolean().optional(),
    defaults: z.boolean().optional(),
};
export const runBody = z.object({ ...runFields, version: z.number().int().min(1).optional() }).strict();
export const previewBody = z.object({ definition: definitionSchema, ...runFields }).strict();
export const createBody = z.object({ name: nameSchema, description: descriptionSchema.nullish(), definition: definitionSchema, visibility: z.enum(["private", "workspace"]).optional() }).strict();
export const updateBody = z
    .object({ version: z.number().int().min(1), name: nameSchema.optional(), description: descriptionSchema.nullish(), definition: definitionSchema.optional(), visibility: z.enum(["private", "workspace"]).optional() })
    .strict();
export const widgetBody = z.object({ funnel_id: id.nullable() }).strict();
const listQuery = z.object({ scope: z.enum(["all", "mine", "shared"]).optional(), archived: z.enum(["0", "1"]).optional() }).strict();

type Helpers = {
    run: (fn: (ctx: CrmContext, request: any) => Promise<unknown>) => (request: any, reply: any) => Promise<any>;
    validated: <T>(schema: z.ZodType<T, z.ZodTypeDef, any>, fn: (ctx: CrmContext, body: T, request: any) => Promise<unknown>) => (request: any, reply: any) => Promise<any>;
    /** Like `validated`, but the handler returns { csv, name } and the answer is a CSV file. */
    csvRoute: <T>(schema: z.ZodType<T, z.ZodTypeDef, any>, fn: (ctx: CrmContext, body: T, request: any) => Promise<{ csv: string; name: string }>) => (request: any, reply: any) => Promise<any>;
};

export function registerSavedFunnelRoutes(fastify: any, { run, validated, csvRoute }: Helpers) {
    const rate = { config: { rateLimit: { max: 120, timeWindow: 60 * 1000 } } };
    const heavy = { config: { rateLimit: { max: 60, timeWindow: 60 * 1000 } } };

    fastify.get("/api/v1/funnels", rate, async (request: any, reply: any) => {
        const parsed = listQuery.safeParse(request.query ?? {});
        if (!parsed.success) return reply.code(400).send(violationBody(zodViolations(parsed.error)));
        return run((ctx) => listFunnels(ctx, { scope: parsed.data.scope, archived: parsed.data.archived === "1" }))(request, reply);
    });
    fastify.post("/api/v1/funnels", rate, validated(createBody, (ctx, b) => createFunnel(ctx, { name: b.name, description: b.description ?? null, definition: b.definition, visibility: b.visibility })));

    // fixed paths first (the router prefers them over :id anyway)
    fastify.post("/api/v1/funnels/preview", heavy, validated(previewBody, (ctx, b) => { const { definition, ...input } = b; return previewDraft(ctx, definition, input); }));
    fastify.post("/api/v1/funnels/import", rate, run((ctx, request) => importFunnel(ctx, request.body)));
    fastify.get("/api/v1/funnels/widget", rate, run(async (ctx) => {
        const funnelId = await getWidgetFunnelId(ctx.workspaceId);
        if (!funnelId) return { widget_funnel_id: null, funnel: null };
        try {
            const row = await loadVisible(ctx, funnelId);
            // a funnel that was archived or made private again falls back to the built-in funnel
            if (row.archived_at || row.visibility !== "workspace") return { widget_funnel_id: null, funnel: null };
            return { widget_funnel_id: funnelId, funnel: { id: row.id, name: row.name, version: Number(row.version) } };
        } catch (err) {
            if (err instanceof CrmError && err.status === 404) return { widget_funnel_id: null, funnel: null };
            throw err;
        }
    }));
    fastify.put("/api/v1/funnels/widget", rate, validated(widgetBody, (ctx, b) => setWidgetFunnel(ctx, b.funnel_id)));

    fastify.get("/api/v1/funnels/:id", rate, run((ctx, request) => getFunnel(ctx, String(request.params.id))));
    fastify.patch("/api/v1/funnels/:id", rate, validated(updateBody, (ctx, b, request) => updateFunnel(ctx, String(request.params.id), {
        version: b.version, name: b.name, description: b.description, definition: b.definition, visibility: b.visibility,
    })));
    fastify.post("/api/v1/funnels/:id/duplicate", rate, run((ctx, request) => duplicateFunnel(ctx, String(request.params.id))));
    fastify.post("/api/v1/funnels/:id/archive", rate, run((ctx, request) => setArchived(ctx, String(request.params.id), true)));
    fastify.post("/api/v1/funnels/:id/restore", rate, run((ctx, request) => setArchived(ctx, String(request.params.id), false)));
    fastify.get("/api/v1/funnels/:id/versions", rate, run(async (ctx, request) => ({ versions: await listVersions(ctx, String(request.params.id)) })));
    fastify.get("/api/v1/funnels/:id/versions/:version", rate, run(async (ctx, request) => {
        const v = Number(request.params.version);
        if (!Number.isInteger(v) || v < 1) throw notFound("Funnel version");
        const { definition, version } = await loadDefinition(ctx, String(request.params.id), v);
        return { version, definition };
    }));
    fastify.get("/api/v1/funnels/:id/export", rate, run((ctx, request) => exportFunnel(ctx, String(request.params.id))));
    fastify.post("/api/v1/funnels/:id/run", heavy, validated(runBody, (ctx, b, request) => runSavedFunnel(ctx, String(request.params.id), b)));
    fastify.post("/api/v1/funnels/:id/csv", heavy, csvRoute(runBody, async (ctx, b, request) => {
        const result = await runSavedFunnel(ctx, String(request.params.id), b);
        return { csv: funnelCsv(result as any, result.meta.funnel.name), name: result.meta.funnel.name };
    }));}
