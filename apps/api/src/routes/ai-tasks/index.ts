/**
 * AI tasks that keep running when the page is refreshed (migration 106; services/ai-tasks).
 *
 * POST /api/v1/ai-tasks                { kind, params? }   start a task, or get the one already running  -> 202 { task, started }
 * GET  /api/v1/ai-tasks/latest?kind=   the latest task of a kind that was not dismissed                  -> { task | null }
 * GET  /api/v1/ai-tasks/:id            one task
 * POST /api/v1/ai-tasks/:id/dismiss    hide a finished task
 *
 * Kinds: "playbooks.compile" (admins and owners), "brain.fill" (people who may run the Brain). The kind's own service decides who may run it; the
 * check happens before anything starts, so a person who may not run it gets 403 at once and no task is created.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { violationBody, zodViolations } from "../../lib/limits-zod.js";
import { dismissTask, getTask, latestTask, startTask, type TaskCtx, type TaskRunner } from "../../services/ai-tasks/ai-tasks.service.js";
import { compileFromSops } from "../../services/playbooks/compile.service.js";
import { PlaybookError, requireAdmin as requirePlaybookAdmin } from "../../services/playbooks/common.js";
import { runFill } from "../../services/brain-check/fill.service.js";
import { BrainError, requireRunner } from "../../services/brain-check/common.js";
import { getBrainLlm } from "../../services/brain-check/sweep.js";

export const TASK_KINDS = ["playbooks.compile", "brain.fill"] as const;
type Kind = (typeof TASK_KINDS)[number];

const startBody = z.object({ kind: z.enum(TASK_KINDS), params: z.object({ force: z.boolean().optional() }).strict().optional() }).strict();
const latestQuery = z.object({ kind: z.enum(TASK_KINDS) }).strict();
const idParam = z.object({ id: z.string().min(1).max(64) });

/** For each kind: who may start it (throws a 403 at once) and what it runs. */
const KINDS: Record<Kind, { check: (ctx: TaskCtx) => void; run: (ctx: TaskCtx, params: { force?: boolean }) => TaskRunner }> = {
    "playbooks.compile": {
        check: (ctx) => requirePlaybookAdmin(ctx as any, "compile playbooks from the SOPs"),
        run: (ctx) => async (report) => {
            const res = await compileFromSops(ctx as any, { llm: getBrainLlm(), onStage: report });
            return { ...res, playbook: res.playbook ? { id: (res.playbook as any).id, name: (res.playbook as any).name } : null };
        },
    },
    "brain.fill": {
        check: (ctx) => requireRunner(ctx as any),
        run: (ctx, params) => async (report) => {
            const r = await runFill(ctx as any, { llm: getBrainLlm(), onStage: report }, { force: params.force });
            return { reused: r.reused, model_state: r.model_state, dropped: r.dropped, omitted_passages: r.omitted_passages, calls: r.calls, tokens: r.tokens };
        },
    },
};

const missingTable = (err: any) => err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146;

const aiTasksRoutes = async (fastify: any) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    const ctxOf = (request: any): TaskCtx => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role, log: request.log });
    const handle = (fn: (request: any, reply: any, ctx: TaskCtx) => Promise<unknown>) => async (request: any, reply: any) => {
        try {
            return await fn(request, reply, ctxOf(request));
        } catch (err: any) {
            if (err instanceof PlaybookError || err instanceof BrainError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
            if (missingTable(err)) return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "Background tasks need database migration 106." } });
            throw err;
        }
    };
    const parse = <S extends z.ZodTypeAny>(schema: S, data: unknown, reply: any): z.infer<S> | null => {
        const r = schema.safeParse(data ?? {});
        if (r.success) return r.data;
        reply.code(400).send(violationBody(zodViolations(r.error)));
        return null;
    };
    const P = "/api/v1/ai-tasks";

    fastify.post(P, handle(async (request, reply, ctx) => {
        const body = parse(startBody, request.body, reply);
        if (!body) return;
        const kind = KINDS[body.kind];
        kind.check(ctx);
        const params = { force: body.params?.force };
        const { task, started } = await startTask(ctx, body.kind, params, kind.run(ctx, params));
        return reply.code(202).send({ success: true, data: { task, started } });
    }));
    fastify.get(`${P}/latest`, handle(async (request, reply, ctx) => {
        const q = parse(latestQuery, request.query, reply);
        if (!q) return;
        return { success: true, data: { task: await latestTask(ctx, q.kind) } };
    }));
    fastify.get(`${P}/:id`, handle(async (request, reply, ctx) => {
        const p = parse(idParam, request.params, reply);
        if (!p) return;
        const task = await getTask(ctx, p.id);
        return task ? { success: true, data: { task } } : reply.code(404).send({ success: false, error: { code: "not_found", message: "That task was not found." } });
    }));
    fastify.post(`${P}/:id/dismiss`, handle(async (request, reply, ctx) => {
        const p = parse(idParam, request.params, reply);
        if (!p) return;
        await dismissTask(ctx, p.id);
        return { success: true, data: { dismissed: true } };
    }));
};

export default aiTasksRoutes;
