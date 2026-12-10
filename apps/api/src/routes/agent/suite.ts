/**
 * Agent routes added with migration 59 (registered inside routes/agent/index.ts, so they run behind the same
 * authenticate + verifyWorkspaceAccess hooks). Every body carries workspace_id; the workspace and role used are the
 * verified ones from the request.
 *
 *   POST /api/v1/agent/actions/confirm  { action_id, edits? }   run a step the agent staged (delete, send, book) or save a proposed memory
 *   POST /api/v1/agent/actions/decline  { action_id }
 *   POST /api/v1/agent/actions/undo     { action_id }           take back an agent write, when it can still be done safely
 *   POST /api/v1/agent/memory/list      { q?, kind?, scope?, include_archived?, pinned?, entity?, limit?, offset? } { items, total, settings, can_add_shared, role }
 *   POST /api/v1/agent/memory/create    { scope, kind?, title, body, visibility?, entity?, pinned? }               { memory }
 *   POST /api/v1/agent/memory/update    { id, version, title?, body?, kind?, visibility?, entity? }                  { memory }
 *   POST /api/v1/agent/memory/archive   { id, archived }                                                             { memory }
 *   POST /api/v1/agent/memory/pin       { id, pinned }                                                               { memory }
 *   POST /api/v1/agent/memory/settings  { members_can_add_shared }   owner or admin                                  { settings }
 *   POST /api/v1/agent/memory/export    { mode: mine | workspace | entity, entity? }                                  { exported_at, count, memories }
 *   POST /api/v1/agent/memory/erase     { mode: mine | entity | workspace, entity?, confirm? }                        { removed, proposals_removed }
 *
 * Errors: { success: false, error: { code, message } } with the HTTP status of the cause; foreign and missing ids are the same 404.
 * The model has no tool that reaches the confirm, decline or undo routes: they take the person's session.
 */
import { z } from "zod";
import { query, queryOne, execute } from "@plutomis/db";
import { workspaceIdSchema } from "../../lib/ids.js";
import { zodViolations, violationBody } from "../../lib/limits-zod.js";
import { ActionError, confirmAction, declineAction, undoAction } from "../../services/agent/suite/pipeline.js";
import {
    MEMORY_KINDS, MemoryError, archiveMemory, canAddShared, createMemory, eraseMemories, exportMemories, getSettings, listMemories, pinMemory, setSettings, updateMemory,
} from "../../services/agent/suite/memory.service.js";

const db = { query, queryOne, execute };
const id = z.string().min(1).max(64);
const ws = { workspace_id: workspaceIdSchema };
const entity = z.object({ type: z.string().min(1).max(32), id: z.string().min(1).max(128) }).strict();

const bodies = {
    action: z.object({ ...ws, action_id: id }).strict(),
    confirm: z.object({
        ...ws, action_id: id,
        edits: z.object({ title: z.string().max(200).optional(), body: z.string().max(4000).optional(), scope: z.enum(["user", "workspace"]).optional(), goal: z.string().max(300).optional() }).strict().optional(),
    }).strict(),
    list: z.object({
        ...ws, q: z.string().max(100).optional(), kind: z.enum(MEMORY_KINDS).optional(), scope: z.enum(["workspace", "user", "team"]).optional(), include_archived: z.boolean().optional(),
        pinned: z.boolean().optional(), entity: entity.optional(), limit: z.number().int().min(1).max(200).optional(), offset: z.number().int().min(0).max(100000).optional(),
    }).strict(),
    create: z.object({
        ...ws, scope: z.enum(["workspace", "user"]), kind: z.enum(MEMORY_KINDS).optional(), title: z.string().max(300), body: z.string().max(10000),
        visibility: z.enum(["private", "team"]).optional(), entity: entity.nullish(), pinned: z.boolean().optional(),
    }).strict(),
    update: z.object({
        ...ws, id, version: z.number().int().min(1), title: z.string().max(300).optional(), body: z.string().max(10000).optional(), kind: z.enum(MEMORY_KINDS).optional(),
        visibility: z.enum(["private", "team"]).optional(), entity: entity.nullable().optional(),
    }).strict(),
    archive: z.object({ ...ws, id, archived: z.boolean() }).strict(),
    pin: z.object({ ...ws, id, pinned: z.boolean() }).strict(),
    settings: z.object({ ...ws, members_can_add_shared: z.boolean() }).strict(),
    export: z.object({ ...ws, mode: z.enum(["mine", "workspace", "entity"]), entity: entity.optional() }).strict(),
    erase: z.object({ ...ws, mode: z.enum(["mine", "entity", "workspace"]), entity: entity.optional(), confirm: z.string().max(100).optional() }).strict(),
};

export default async function agentSuiteRoutes(fastify: any) {
    const ctxOf = (request: any) => ({ db, workspaceId: request.workspace?.id ?? request.body.workspace_id, userId: request.auth.userId, role: request.workspace?.role ?? null, log: request.log, queues: fastify.queues });

    const h = <S extends z.ZodTypeAny>(schema: S, fn: (ctx: ReturnType<typeof ctxOf>, body: z.infer<S>) => Promise<unknown>) => async (request: any, reply: any) => {
        const parsed = schema.safeParse(request.body ?? {});
        if (!parsed.success) return reply.code(400).send(violationBody(zodViolations(parsed.error)));
        try {
            return reply.send({ success: true, data: await fn(ctxOf(request), parsed.data) });
        } catch (err: any) {
            if (err instanceof ActionError || err instanceof MemoryError) {
                return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
            }
            if (err?.code === "ER_NO_SUCH_TABLE" && /agent_(actions|memor)/.test(String(err.message))) {
                return reply.code(503).send({ success: false, error: { code: "migration_missing", message: "The agent needs database migration 59 (agent_actions, agent_memories)." } });
            }
            throw err;
        }
    };

    fastify.post("/api/v1/agent/actions/confirm", h(bodies.confirm, (c, b) => confirmAction(c, b.action_id, b.edits)));
    fastify.post("/api/v1/agent/actions/decline", h(bodies.action, (c, b) => declineAction(c, b.action_id)));
    fastify.post("/api/v1/agent/actions/undo", h(bodies.action, (c, b) => undoAction(c, b.action_id)));

    fastify.post("/api/v1/agent/memory/list", h(bodies.list, async (c, b) => {
        const { workspace_id: _w, ...input } = b;
        const [out, settings, shared] = await Promise.all([listMemories(c, input as any), getSettings(c), canAddShared(c)]);
        return { ...out, settings, can_add_shared: shared, role: c.role };
    }));
    fastify.post("/api/v1/agent/memory/create", h(bodies.create, async (c, b) => {
        const { workspace_id: _w, ...input } = b;
        return { memory: await createMemory(c, input as any, { source: "user" }) };
    }));
    fastify.post("/api/v1/agent/memory/update", h(bodies.update, async (c, b) => {
        const { workspace_id: _w, id: memoryId, version, ...patch } = b;
        return { memory: await updateMemory(c, memoryId, patch as any, version) };
    }));
    fastify.post("/api/v1/agent/memory/archive", h(bodies.archive, async (c, b) => ({ memory: await archiveMemory(c, b.id, b.archived) })));
    fastify.post("/api/v1/agent/memory/pin", h(bodies.pin, async (c, b) => ({ memory: await pinMemory(c, b.id, b.pinned) })));
    fastify.post("/api/v1/agent/memory/settings", h(bodies.settings, async (c, b) => ({ settings: await setSettings(c, { members_can_add_shared: b.members_can_add_shared }) })));
    fastify.post("/api/v1/agent/memory/export", h(bodies.export, (c, b) => exportMemories(c, b.mode, b.entity ?? null)));
    fastify.post("/api/v1/agent/memory/erase", h(bodies.erase, (c, b) => eraseMemories(c, { mode: b.mode, entity: b.entity ?? null, confirm: b.confirm })));
}
