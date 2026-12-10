/**
 * /api/v1/business-profile: the shared Business Profile (migration 67). The workspace comes from x-workspace-id (verified by the guard).
 * Errors are `{ success:false, error:{ code, message } }`; validation errors add `violations[]`; a stale `revision` is a 409 with the current revision.
 * Viewers read, members edit their own voice, admins and owners edit everything else. Segment ids in the URL are looked up inside the workspace
 * (a foreign and a missing id are the same 404).
 *
 *   GET    /api/v1/business-profile                         profile, segments, voices (yours + workspace default), keywords, consumers, permissions
 *   PUT    /api/v1/business-profile/sections/:section       { revision?, note?, data } section = company | how_we_sell | red_lines | keywords
 *   POST   /api/v1/business-profile/segments                { name, ...fields, revision? }
 *   PUT    /api/v1/business-profile/segments/:id            { ...fields, revision? }
 *   DELETE /api/v1/business-profile/segments/:id            ?revision=
 *   POST   /api/v1/business-profile/segments/reorder        { ids[], revision? }
 *   PUT    /api/v1/business-profile/voice                   { scope: "mine" | "workspace", ...fields, revision? }
 *   DELETE /api/v1/business-profile/voice                   remove your own voice (you then use the workspace default)
 *   POST   /api/v1/business-profile/start-from-content-setup   copy the content setup into an EMPTY profile (409 when it has content)
 *   GET    /api/v1/business-profile/versions                history
 *   GET    /api/v1/business-profile/versions/:version       one snapshot
 *   POST   /api/v1/business-profile/versions/:version/restore   { revision? }
 *   GET    /api/v1/business-profile/effective-profile?for=content|bot|booking|lead_finding&segment=&user=
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { violationBody, zodViolations } from "../../lib/limits-zod.js";
import { effectiveQuerySchema, sectionBodySchema, segmentCreateSchema, segmentReorderSchema, segmentUpdateSchema, voiceBodySchema } from "../../lib/business-profile.js";
import {
    ProfileError, createSegment, deleteMyVoice, deleteSegment, effectiveProfile, getProfileView, getVersion, listVersions, realDb, reorderSegments, restoreVersion, saveSection, saveVoice, startFromContentSetup, updateSegment,
    type ProfileCtx,
} from "../../services/business-profile/profile.service.js";

const idParam = z.object({ id: z.string().min(1).max(64) });
const versionParam = z.object({ version: z.coerce.number().int().min(1) });
const revisionQuery = z.object({ revision: z.coerce.number().int().min(0).optional() }).passthrough();
const restoreBody = z.object({ revision: z.number().int().min(0).optional() }).strict();

const businessProfileRoutes = async (fastify: any) => {
    // DELETE requests from fetch clients often carry `content-type: application/json` with no body: treat that as an empty body.
    fastify.removeContentTypeParser("application/json");
    fastify.addContentTypeParser("application/json", { parseAs: "string" }, (_request: any, body: any, done: any) => {
        if (body === "" || body === undefined) return done(null, undefined);
        try {
            done(null, JSON.parse(body as string));
        } catch (err: any) {
            err.statusCode = 400;
            done(err, undefined);
        }
    });
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    const ctxOf = (request: any): ProfileCtx => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role, log: request.log, queues: fastify.queues });
    const db = realDb;

    const handle = (fn: (request: any, reply: any, ctx: ProfileCtx) => Promise<unknown>) => async (request: any, reply: any) => {
        try {
            return await fn(request, reply, ctxOf(request));
        } catch (err: any) {
            if (err instanceof ProfileError) {
                if (err.status === 400 && err.violations) return reply.code(400).send(violationBody(err.violations));
                return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message }, ...(err.data ?? {}) });
            }
            if ((err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146) && /business_|profile_versions/.test(String(err?.message))) {
                return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "The business profile needs database migration 67." } });
            }
            throw err;
        }
    };
    const parse = <S extends z.ZodTypeAny>(schema: S, data: unknown, reply: any): z.infer<S> | null => {
        const r = schema.safeParse(data ?? {});
        if (r.success) return r.data;
        reply.code(400).send(violationBody(zodViolations(r.error)));
        return null;
    };
    const ok = (data: unknown) => ({ success: true, data });
    /** After a write the client needs the fresh profile (revision, diff of what changed). */
    const withView = async (ctx: ProfileCtx, result: any) => ok({ ...result, view: await getProfileView(db, ctx) });

    fastify.get("/api/v1/business-profile", handle(async (_req, _reply, ctx) => ok(await getProfileView(db, ctx))));

    fastify.put("/api/v1/business-profile/sections/:section", handle(async (req, reply, ctx) => {
        const body = parse(sectionBodySchema, req.body, reply);
        if (!body) return;
        const section = String(req.params.section);
        return withView(ctx, await saveSection(db, ctx, section, body));
    }));

    fastify.post("/api/v1/business-profile/segments", handle(async (req, reply, ctx) => {
        const body = parse(segmentCreateSchema, req.body, reply);
        if (!body) return;
        const out = await createSegment(db, ctx, body as any);
        return reply.code(201).send(await withView(ctx, out));
    }));

    // registered before the :id routes so "reorder" is never read as an id
    fastify.post("/api/v1/business-profile/segments/reorder", handle(async (req, reply, ctx) => {
        const body = parse(segmentReorderSchema, req.body, reply);
        if (!body) return;
        return withView(ctx, await reorderSegments(db, ctx, body));
    }));

    fastify.put("/api/v1/business-profile/segments/:id", handle(async (req, reply, ctx) => {
        const { id } = idParam.parse(req.params);
        const body = parse(segmentUpdateSchema, req.body, reply);
        if (!body) return;
        return withView(ctx, await updateSegment(db, ctx, id, body as any));
    }));

    fastify.delete("/api/v1/business-profile/segments/:id", handle(async (req, reply, ctx) => {
        const { id } = idParam.parse(req.params);
        const q = parse(revisionQuery, req.query, reply);
        if (!q) return;
        return withView(ctx, await deleteSegment(db, ctx, id, { revision: q.revision }));
    }));

    fastify.put("/api/v1/business-profile/voice", handle(async (req, reply, ctx) => {
        const body = parse(voiceBodySchema, req.body, reply);
        if (!body) return;
        return withView(ctx, await saveVoice(db, ctx, body as any));
    }));

    fastify.delete("/api/v1/business-profile/voice", handle(async (_req, _reply, ctx) => {
        await deleteMyVoice(db, ctx);
        return ok({ view: await getProfileView(db, ctx) });
    }));

    fastify.post("/api/v1/business-profile/start-from-content-setup", handle(async (_req, _reply, ctx) => withView(ctx, await startFromContentSetup(db, ctx))));

    fastify.get("/api/v1/business-profile/versions", handle(async (_req, _reply, ctx) => ok({ versions: await listVersions(db, ctx) })));

    fastify.get("/api/v1/business-profile/versions/:version", handle(async (req, _reply, ctx) => {
        const { version } = versionParam.parse(req.params);
        return ok(await getVersion(db, ctx, version));
    }));

    fastify.post("/api/v1/business-profile/versions/:version/restore", handle(async (req, reply, ctx) => {
        const { version } = versionParam.parse(req.params);
        const body = parse(restoreBody, req.body, reply);
        if (!body) return;
        return withView(ctx, await restoreVersion(db, ctx, version, body));
    }));

    fastify.get("/api/v1/business-profile/effective-profile", handle(async (req, reply, ctx) => {
        const q = parse(effectiveQuerySchema, req.query, reply);
        if (!q) return;
        return ok(await effectiveProfile(db, ctx, q));
    }));
};

export default businessProfileRoutes;
