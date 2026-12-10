/**
 * Task projects. Registered by ./index.ts inside the tasks plugin, so the authenticate and workspace hooks and the
 * empty-body tolerance of that plugin apply.
 *
 *   GET   /api/v1/task-projects        { projects: [{ id, name, key, color, archived, open_count }] }, archived ones only with ?include_archived=true
 *   POST  /api/v1/task-projects        { name, key?, color? }  key is 2 to 6 uppercase letters, unique per workspace, derived from the name when omitted
 *   PATCH /api/v1/task-projects/:id    { name?, color?, archived? }
 */
import { z } from "zod";
import { parseWithViolations } from "../../lib/limits-zod.js";
import { createProjectBody, updateProjectBody } from "../../lib/tasks-schemas.js";
import { createProject, listProjects, updateProject } from "../../services/tasks.service.js";
import { handle, taskCtx } from "./helpers.js";

const listQuery = z.object({ include_archived: z.enum(["true", "false"]).optional(), workspace_id: z.string().optional() }).strict();

const taskProjectsRoutes = async (fastify) => {
    fastify.get("/api/v1/task-projects", handle(async (request, reply) => {
        const q = parseWithViolations(listQuery, request.query ?? {}, reply);
        if (!q) return;
        const projects = await listProjects(taskCtx(request), q.include_archived === "true");
        return reply.send({ success: true, projects });
    }));

    fastify.post("/api/v1/task-projects", handle(async (request, reply) => {
        const body = parseWithViolations(createProjectBody, request.body ?? {}, reply);
        if (!body) return;
        const project = await createProject(taskCtx(request), body);
        return reply.send({ success: true, project });
    }));

    fastify.patch("/api/v1/task-projects/:id", handle(async (request, reply) => {
        const body = parseWithViolations(updateProjectBody, request.body ?? {}, reply);
        if (!body) return;
        const project = await updateProject(taskCtx(request), request.params.id, body);
        return reply.send({ success: true, project });
    }));
};

export default taskProjectsRoutes;
