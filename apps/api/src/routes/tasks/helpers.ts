/** Small helpers shared by the tasks route files. */
import { violationBody } from "../../lib/limits-zod.js";
import { TaskError, type TaskCtx } from "../../services/tasks.service.js";

export function taskCtx(request: any): TaskCtx {
    return { workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role, log: request.log };
}

export function sendTaskError(reply: any, err: TaskError) {
    if (err.status === 400 && err.violations) return reply.code(400).send(violationBody(err.violations));
    const body: any = { success: false, error: { code: err.code, message: err.message } };
    if (err.task) body.task = err.task;
    return reply.code(err.status).send(body);
}

/** Wraps a handler so TaskError becomes its HTTP answer; anything else goes to the global error handler. */
export const handle = (fn: (request: any, reply: any) => Promise<unknown>) => async (request: any, reply: any) => {
    try {
        return await fn(request, reply);
    } catch (err) {
        if (err instanceof TaskError) return sendTaskError(reply, err);
        throw err;
    }
};

