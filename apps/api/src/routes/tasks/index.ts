/**
 * Tasks API (feature W1). Contract: every route is behind authenticate + verifyWorkspaceAccess (workspace from the
 * x-workspace-id header), errors are `{ success:false, error:{ code, message } }`, validation errors add `violations[]`,
 * a stale write is 409 `stale` with the current task, and an id that is missing or in another workspace is the same 404.
 *
 *   GET    /api/v1/tasks                              list (status, assignee, project_id, priority, linked_type + linked_id, q, limit, cursor)
 *   POST   /api/v1/tasks                              create
 *   GET    /api/v1/tasks/:id                          task + links + comments + activity
 *   PATCH  /api/v1/tasks/:id                          update, body carries `version`
 *   DELETE /api/v1/tasks/:id                          soft delete (creator, owner or admin)
 *   POST   /api/v1/tasks/:id/comments                 add a comment
 *   PATCH  /api/v1/tasks/:id/comments/:commentId      edit (author)
 *   DELETE /api/v1/tasks/:id/comments/:commentId      delete (author, owner, admin)
 *   POST   /api/v1/tasks/:id/links                    link a lead, lead sheet, campaign, post, proposal, user or task
 *   DELETE /api/v1/tasks/:id/links                    unlink (body { type, id })
 *   GET/POST /api/v1/task-projects, PATCH /api/v1/task-projects/:id        see ./projects.ts
 */
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { parseWithViolations } from "../../lib/limits-zod.js";
import { commentBody, createTaskBody, linkRouteBody, listTasksQuery, updateTaskBody } from "../../lib/tasks-schemas.js";
import { addComment, addLink, createTask, deleteComment, deleteTask, editComment, getTaskDetail, listTasks, removeLink, updateTask } from "../../services/tasks.service.js";
import { handle, taskCtx } from "./helpers.js";
import taskProjectsRoutes from "./projects.js";

const tasksRoutes = async (fastify) => {
    // DELETE requests from fetch clients often carry `content-type: application/json` with no body: treat that as an empty body.
    fastify.removeContentTypeParser("application/json");
    fastify.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) => {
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

    fastify.get("/api/v1/tasks", handle(async (request, reply) => {
        const q = parseWithViolations(listTasksQuery, request.query ?? {}, reply);
        if (!q) return;
        const result = await listTasks(taskCtx(request), q);
        return reply.send({ success: true, ...result });
    }));

    fastify.post("/api/v1/tasks", handle(async (request, reply) => {
        const body = parseWithViolations(createTaskBody, request.body ?? {}, reply);
        if (!body) return;
        const task = await createTask(taskCtx(request), body);
        return reply.code(201).send({ success: true, task });
    }));

    fastify.get("/api/v1/tasks/:id", handle(async (request, reply) => {
        const detail = await getTaskDetail(taskCtx(request), request.params.id);
        return reply.send({ success: true, ...detail });
    }));

    fastify.patch("/api/v1/tasks/:id", handle(async (request, reply) => {
        const body = parseWithViolations(updateTaskBody, request.body ?? {}, reply);
        if (!body) return;
        const task = await updateTask(taskCtx(request), request.params.id, body);
        return reply.send({ success: true, task });
    }));

    fastify.delete("/api/v1/tasks/:id", handle(async (request, reply) => {
        await deleteTask(taskCtx(request), request.params.id);
        return reply.send({ success: true });
    }));

    fastify.post("/api/v1/tasks/:id/comments", handle(async (request, reply) => {
        const body = parseWithViolations(commentBody, request.body ?? {}, reply);
        if (!body) return;
        const comment = await addComment(taskCtx(request), request.params.id, body.body_md);
        return reply.send({ success: true, comment });
    }));

    fastify.patch("/api/v1/tasks/:id/comments/:commentId", handle(async (request, reply) => {
        const body = parseWithViolations(commentBody, request.body ?? {}, reply);
        if (!body) return;
        const comment = await editComment(taskCtx(request), request.params.id, request.params.commentId, body.body_md);
        return reply.send({ success: true, comment });
    }));

    fastify.delete("/api/v1/tasks/:id/comments/:commentId", handle(async (request, reply) => {
        await deleteComment(taskCtx(request), request.params.id, request.params.commentId);
        return reply.send({ success: true });
    }));

    fastify.post("/api/v1/tasks/:id/links", handle(async (request, reply) => {
        const body = parseWithViolations(linkRouteBody, request.body ?? {}, reply);
        if (!body) return;
        const links = await addLink(taskCtx(request), request.params.id, { type: body.type, id: body.id });
        return reply.send({ success: true, links });
    }));

    fastify.delete("/api/v1/tasks/:id/links", handle(async (request, reply) => {
        const body = parseWithViolations(linkRouteBody, request.body ?? {}, reply);
        if (!body) return;
        const links = await removeLink(taskCtx(request), request.params.id, { type: body.type, id: body.id });
        return reply.send({ success: true, links });
    }));

    await fastify.register(taskProjectsRoutes);
};

export default tasksRoutes;
