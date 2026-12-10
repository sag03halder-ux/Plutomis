/**
 * Canvas: a 2D planning board with notes, shapes, frames, connectors and cards that point at real records.
 *
 *   GET    /api/v1/canvases?archived=1            -> { canvases: [{ id, title, ..., node_count, record_count, preview }] }
 *   POST   /api/v1/canvases                       body { title?, description?, visibility? } -> 201 { canvas }
 *   GET    /api/v1/canvases/:id                   -> { canvas, nodes, edges, cards, proposals }
 *   PATCH  /api/v1/canvases/:id                   body { title?, description?, visibility? } -> { canvas }
 *   POST   /api/v1/canvases/:id/save              body { base_version, nodes: { upsert, delete }, edges: { upsert, delete } }
 *                                                  -> { version, saved_at, cards } | 409 { error.code: "stale", current_version }
 *   POST   /api/v1/canvases/:id/duplicate         -> 201 { canvas }
 *   POST   /api/v1/canvases/:id/archive           body { archived: boolean } -> { canvas }
 *   DELETE /api/v1/canvases/:id                   -> { deleted: true }
 *   GET    /api/v1/canvases/:id/proposals         -> { proposals }   (the agent's pending suggestions)
 *   POST   /api/v1/canvases/:id/proposals/:pid/accept | /reject
 *
 * The workspace comes from the verified x-workspace-id header. A canvas, node or record id that is missing, in another
 * workspace, or on a private board of someone else answers the same 404. Cards are resolved on the server on every read.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { parseWithViolations } from "../../lib/limits-zod.js";
import { CREATE_BODY, RENAME_BODY, SAVE_BODY } from "../../lib/canvas-schema.js";
import {
    CanvasError,
    createCanvas,
    deleteCanvas,
    duplicateCanvas,
    getCanvas,
    listCanvases,
    saveCanvasBatch,
    setCanvasArchived,
    updateCanvas,
    type CanvasCtx,
} from "../../services/canvas/canvas.service.js";
import { acceptCanvasProposal, listCanvasProposals, rejectCanvasProposal } from "../../services/canvas/canvas-proposals.service.js";

const ARCHIVE_BODY = z.object({ workspace_id: z.string().optional(), archived: z.boolean() }).strict();
const EMPTY_BODY = z.object({ workspace_id: z.string().optional() }).strict();

const ctxOf = (request: any): CanvasCtx => ({
    workspaceId: request.workspace.id,
    userId: request.auth.userId,
    role: request.workspace.role,
    log: request.log,
});

function sendError(reply: any, err: unknown) {
    if (err instanceof CanvasError) {
        return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message }, ...err.extra });
    }
    if ((err as any)?.code === "ER_NO_SUCH_TABLE" && /canvas/.test(String((err as any).message))) {
        return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "Canvas needs database migration 41 (canvases)." } });
    }
    throw err;
}

const canvasRoutes = async (fastify: any) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    hideForeignReferencesOnRoutes(fastify);

    fastify.get("/api/v1/canvases", async (request: any, reply: any) => {
        try {
            const q = request.query ?? {};
            const canvases = await listCanvases(ctxOf(request), { archived: q.archived === "1" || q.archived === "true", limit: Number(q.limit) || undefined });
            return reply.send({ success: true, canvases });
        } catch (err) {
            return sendError(reply, err);
        }
    });

    fastify.post("/api/v1/canvases", async (request: any, reply: any) => {
        const body = parseWithViolations(CREATE_BODY, request.body ?? {}, reply);
        if (!body) return reply;
        try {
            const canvas = await createCanvas(ctxOf(request), body);
            return reply.code(201).send({ success: true, canvas });
        } catch (err) {
            return sendError(reply, err);
        }
    });

    fastify.get("/api/v1/canvases/:id", async (request: any, reply: any) => {
        try {
            return reply.send({ success: true, ...(await getCanvas(ctxOf(request), request.params.id)) });
        } catch (err) {
            return sendError(reply, err);
        }
    });

    fastify.patch("/api/v1/canvases/:id", async (request: any, reply: any) => {
        const body = parseWithViolations(RENAME_BODY, request.body ?? {}, reply);
        if (!body) return reply;
        try {
            const { workspace_id: _ws, ...patch } = body;
            return reply.send({ success: true, canvas: await updateCanvas(ctxOf(request), request.params.id, patch) });
        } catch (err) {
            return sendError(reply, err);
        }
    });

    fastify.post("/api/v1/canvases/:id/save", async (request: any, reply: any) => {
        const body = parseWithViolations(SAVE_BODY, request.body ?? {}, reply);
        if (!body) return reply;
        try {
            const result = await saveCanvasBatch(ctxOf(request), request.params.id, {
                base_version: body.base_version,
                nodes: body.nodes as any,
                edges: body.edges as any,
            });
            return reply.send({ success: true, ...result });
        } catch (err) {
            return sendError(reply, err);
        }
    });

    fastify.post("/api/v1/canvases/:id/duplicate", async (request: any, reply: any) => {
        if (!parseWithViolations(EMPTY_BODY, request.body ?? {}, reply)) return reply;
        try {
            return reply.code(201).send({ success: true, canvas: await duplicateCanvas(ctxOf(request), request.params.id) });
        } catch (err) {
            return sendError(reply, err);
        }
    });

    fastify.post("/api/v1/canvases/:id/archive", async (request: any, reply: any) => {
        const body = parseWithViolations(ARCHIVE_BODY, request.body ?? {}, reply);
        if (!body) return reply;
        try {
            return reply.send({ success: true, canvas: await setCanvasArchived(ctxOf(request), request.params.id, body.archived) });
        } catch (err) {
            return sendError(reply, err);
        }
    });

    fastify.delete("/api/v1/canvases/:id", async (request: any, reply: any) => {
        try {
            return reply.send({ success: true, ...(await deleteCanvas(ctxOf(request), request.params.id)) });
        } catch (err) {
            return sendError(reply, err);
        }
    });

    fastify.get("/api/v1/canvases/:id/proposals", async (request: any, reply: any) => {
        try {
            return reply.send({ success: true, proposals: await listCanvasProposals(ctxOf(request), request.params.id) });
        } catch (err) {
            return sendError(reply, err);
        }
    });

    fastify.post("/api/v1/canvases/:id/proposals/:pid/accept", async (request: any, reply: any) => {
        try {
            return reply.send({ success: true, ...(await acceptCanvasProposal(ctxOf(request), request.params.id, request.params.pid)) });
        } catch (err) {
            return sendError(reply, err);
        }
    });

    fastify.post("/api/v1/canvases/:id/proposals/:pid/reject", async (request: any, reply: any) => {
        try {
            return reply.send({ success: true, ...(await rejectCanvasProposal(ctxOf(request), request.params.id, request.params.pid)) });
        } catch (err) {
            return sendError(reply, err);
        }
    });
};

export default canvasRoutes;
