/**
 * The pipeline every workspace-suite tool call goes through (see kit.ts for the rules), plus the three things a
 * person does with a card: confirm, decline and undo. Those are called from routes the model cannot reach.
 */
import { z } from "zod";
import { MemoryError, createMemory } from "./memory.service.js";
import {
    CONFIRM_TTL_MS, MAX_PENDING_PER_CHAT, actionCard, actionStates, confirmCard, countPending, insertAction, loadAction, memoryProposalCard, parseJson, recordAgentActivity, transition,
} from "./actions.service.js";
import { clip, errorResult, roleReaches, ToolNotFound, ToolRefused, toolDefinition, type SuiteCtx, type SuiteRun, type SuiteTool } from "./kit.js";
import { getWorkspaceRole } from "../../../lib/workspace-role.js";
import { TOOLS } from "./registry.js";
import { UNDO_HANDLERS } from "./undo.js";
import { memCtx } from "./tools-memory.js";
import { markAiCreated } from "../../copilot/ai-created.service.js";
import { loadSettings } from "../../copilot/settings.service.js";
import { realDb } from "../../business-profile/profile.service.js";
import { GOAL_EDIT_TOOLS } from "../setup-flow.js";
import { recruitToolAllowed } from "./tools-recruit.js";

export const SUITE_TOOL_DEFS = TOOLS.map(toolDefinition);
export const SUITE_TOOL_NAMES = new Set(TOOLS.map((t) => t.name));
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t] as const));
/** The tool to run, or undefined when it does not exist here: a recruit tool exists only with the Recruit suite on for the workspace (RECRUITER_SUITE). */
const gated = (name: string, ctx: Pick<SuiteCtx, "workspaceId">) => (recruitToolAllowed(name, ctx) ? BY_NAME.get(name) : undefined);

/** The tool list sent to the model for this person: viewers get no write tool. */
export function filterToolDefsForRole<T extends { function: { name: string } }>(defs: T[], role: string | null | undefined): T[] {
    return defs.filter((d) => {
        const tool = BY_NAME.get(d.function.name);
        return !tool || roleReaches(role, tool.minRole);
    });
}

async function resolveRole(ctx: SuiteCtx): Promise<string | null> {
    if (ctx.role) return ctx.role;
    return getWorkspaceRole(null, ctx.workspaceId, ctx.userId);
}

const problem = (e: z.ZodError) => ({ ok: false, error: e.issues.slice(0, 3).map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; ") });

function fail(err: any) {
    const mapped = errorResult(err);
    if (mapped) return { result: mapped, ui: null };
    if (err instanceof MemoryError) return { result: { ok: false, error: err.message, code: err.code }, ui: null };
    throw err;
}

/** Runs one suite tool. Returns null when `name` is not a suite tool (the caller then reports an unknown tool). */
export async function executeSuiteTool(name: string, rawArgs: unknown, ctx: SuiteCtx): Promise<{ result: any; ui: any } | null> {
    const tool = gated(name, ctx);
    if (!tool) return null;
    let args: unknown;
    try {
        args = typeof rawArgs === "string" ? (rawArgs.trim() ? JSON.parse(rawArgs) : {}) : rawArgs ?? {};
    } catch {
        return { result: { ok: false, error: "Tool arguments were not valid JSON." }, ui: null };
    }
    const role = await resolveRole(ctx);
    if (!role) return { result: { ok: false, error: "You do not have access to this workspace." }, ui: null };
    if (!roleReaches(role, tool.minRole)) {
        return { result: { ok: false, code: "forbidden", error: `Your role (${role}) cannot do this. ${tool.effect === "read" ? "" : "Ask a workspace member with edit access."}`.trim() }, ui: null };
    }
    const parsed = tool.schema.safeParse(args);
    if (!parsed.success) return { result: problem(parsed.error), ui: null };
    const c: SuiteCtx = { ...ctx, role, confirmed: false };

    try {
        const reason = tool.confirm ? await tool.confirm(parsed.data, c) : null;
        if (reason) return await stage(tool, parsed.data, c, reason);
        const out = await tool.run(parsed.data, c);
        return await finish(tool, c, out);
    } catch (err) {
        return fail(err);
    }
}

/**
 * Runs one step of a Xupy plan the person approved: role check, argument validation, then `run` (no confirm card: approving the plan was the
 * confirmation) and the ledger row with Undo. A step whose tool would need a hard confirmation (a running campaign) checks `ctx.fromPlan` itself and refuses.
 */
export async function runApprovedTool(name: string, rawArgs: unknown, ctx: SuiteCtx): Promise<{ ok: true; result: any; ui: any; actionId: string | null; entity: { type: string; id: string } | null; openUrl: string | null; summary: string; undoable: boolean } | { ok: false; error: string; code?: string }> {
    const tool = gated(name, ctx);
    if (!tool) return { ok: false, error: "That step uses a tool that does not exist.", code: "unknown_tool" };
    const role = await resolveRole(ctx);
    if (!role) return { ok: false, error: "You do not have access to this workspace.", code: "forbidden" };
    if (!roleReaches(role, tool.minRole)) return { ok: false, error: `Your role (${role}) cannot do this.`, code: "forbidden" };
    const parsed = tool.schema.safeParse(rawArgs);
    if (!parsed.success) return { ok: false, error: problem(parsed.error).error, code: "invalid" };
    const c: SuiteCtx = { ...ctx, role, confirmed: true, fromPlan: true };
    try {
        const out = await tool.run(parsed.data, c);
        const done = await finish(tool, c, out);
        const a = out.action;
        return { ok: true, result: done.result, ui: done.ui, actionId: (done.result as any)?.action_id ?? null, entity: a?.entity ? { type: a.entity.type, id: a.entity.id } : null, openUrl: a?.openUrl ?? null, summary: a?.summary ?? tool.title, undoable: !!a?.undo };
    } catch (err: any) {
        const mapped = errorResult(err);
        if (mapped) return { ok: false, error: mapped.error, code: mapped.code };
        throw err;
    }
}

/** A step that must wait for the person: store it, show a card, run nothing. */
async function stage(tool: SuiteTool, args: any, ctx: SuiteCtx, reason: string) {
    if (!tool.preflight) throw new Error(`Tool ${tool.name} needs confirmation but has no preflight`);
    if ((await countPending(ctx)) >= MAX_PENDING_PER_CHAT) {
        return { result: { ok: false, code: "too_many_pending", error: "There are already several requests waiting for the person in this chat. Ask them to answer those first." }, ui: null };
    }
    const pre = await tool.preflight(args, ctx);
    const actionId = await insertAction(ctx, {
        tool: tool.name, kind: "confirmation", status: "pending", tier: tool.tier, summary: pre.summary, confirmLabel: tool.confirmLabel ?? "Confirm", destructive: !!tool.destructive,
        entity: pre.entity ?? null, openUrl: pre.openUrl ?? null, args: { tool: tool.name, args, preflight: pre, reason }, expiresAt: new Date(Date.now() + CONFIRM_TTL_MS),
    });
    const row = {
        id: actionId, tool: tool.name, summary: pre.summary, confirm_label: tool.confirmLabel ?? "Confirm", destructive: tool.destructive ? 1 : 0, entity_type: pre.entity?.type ?? null,
        entity_id: pre.entity?.id ?? null, open_url: pre.openUrl ?? null, expires_at: new Date(Date.now() + CONFIRM_TTL_MS), args_json: JSON.stringify({ preflight: pre, reason, args }),
    };
    return {
        result: { ok: true, status: "awaiting_user_confirmation", action_id: actionId, would: pre.summary, why: reason, note: "NOT done. Nothing has changed. The person must press the button on the card; you cannot confirm it. Tell them it is waiting for them." },
        ui: confirmCard(row, tool.pendingTitle ?? `${tool.title}: waiting for you`),
    };
}

/** A run that succeeded: the ledger row (card, Undo) and the agent_applied event. */
async function finish(tool: SuiteTool, ctx: SuiteCtx, out: SuiteRun, existingId?: string) {
    if (!out.action) return { result: out.result, ui: out.ui ?? null };
    const a = out.action;
    let actionId = existingId ?? "";
    const status = "done";
    if (existingId) {
        await transition(ctx, existingId, "running", "done", { summary: a.summary, result: { details: a.details ?? [], ...out.result }, undo: a.undo ?? null, entity: a.entity ?? undefined, openUrl: a.openUrl ?? undefined });
    } else {
        actionId = await insertAction(ctx, {
            tool: tool.name, kind: "write", status, tier: tool.tier, summary: a.summary, entity: a.entity ?? null, openUrl: a.openUrl ?? null, result: { details: a.details ?? [] }, undo: a.undo ?? null,
        });
    }
    if (a.entity && !a.noActivity) await recordAgentActivity(ctx, { actionId, tool: tool.name, summary: a.summary, entity: a.entity, also: a.also });
    if (out.aiCreated?.length) {
        try {
            if ((await loadSettings(realDb, ctx.workspaceId)).ai_marking) {
                for (const e of out.aiCreated) await markAiCreated(realDb, { workspaceId: ctx.workspaceId, userId: ctx.userId, entityType: e.type, entityId: e.id, planId: ctx.planId ?? null, actionId });
            }
        } catch (err: any) {
            ctx.log?.warn?.({ err: err?.message, tool: tool.name }, "[copilot] could not mark the object AI-created");
        }
    }
    const row = { id: actionId, tool: tool.name, summary: a.summary, status, entity_type: a.entity?.type ?? null, entity_id: a.entity?.id ?? null, open_url: a.openUrl ?? null, undo_json: a.undo ? "1" : null };
    return { result: { ...out.result, action_id: actionId, undoable: !!a.undo }, ui: actionCard(row, tool.title, a.details) };
}

// ---------------------------------------------------------------------------------------------------- what a person does with a card

export class ActionError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = "ActionError";
        this.status = status;
        this.code = code;
    }
}
const notFoundAction = () => new ActionError(404, "not_found", "That request was not found");

async function loadPending(ctx: SuiteCtx, id: string, kinds: string[]) {
    const row = await loadAction(ctx, id);
    if (!row || !kinds.includes(row.kind)) throw notFoundAction();
    if (row.status !== "pending") throw new ActionError(409, "not_pending", `This request was already ${row.status}.`);
    if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
        await transition(ctx, id, "pending", "expired");
        throw new ActionError(409, "expired", "This request expired. Ask the agent again.");
    }
    return row;
}

/** The person pressed the button. Runs the stored call once, with their role, and answers with the new card. */
export async function confirmAction(ctx: SuiteCtx, actionId: string, edits: { title?: string; body?: string; scope?: "user" | "workspace"; goal?: string } = {}) {
    const row = await loadPending(ctx, actionId, ["confirmation", "memory_proposal"]);
    const role = await resolveRole(ctx);
    if (!role) throw new ActionError(403, "forbidden", "You do not have access to this workspace.");
    const c: SuiteCtx = { ...ctx, role, confirmed: true, actionId, conversationId: row.conversation_id ?? ctx.conversationId };

    // the person edited the goal of an AI-written follow-up on the card: it must pass the tool's own schema and checks BEFORE anything runs, so a bad goal leaves the card waiting
    let goalOverride: string | undefined;
    if (edits.goal !== undefined && row.kind === "confirmation") {
        const pre = parseJson<any>(row.args_json, {});
        const preTool = BY_NAME.get(pre.tool);
        if (!preTool || !GOAL_EDIT_TOOLS.has(preTool.name)) throw new ActionError(400, "not_editable", "The goal can not be changed on this card.");
        const again = preTool.schema.safeParse({ ...(pre.args ?? {}), goal: edits.goal });
        if (!again.success) throw new ActionError(400, "invalid", again.error.issues[0]?.message ?? "That goal can not be used.");
        try {
            await preTool.preflight?.(again.data, { ...c, confirmed: false });
        } catch (err: any) {
            const mapped = errorResult(err);
            if (mapped) throw new ActionError(400, mapped.code ?? "invalid", mapped.error);
            throw err;
        }
        goalOverride = (again.data as any).goal;
    }
    if (!(await transition(c, actionId, "pending", "running"))) throw new ActionError(409, "not_pending", "This request is already being handled.");

    if (row.kind === "memory_proposal") {
        const a = parseJson<any>(row.args_json, {});
        try {
            const scope = edits.scope ?? a.scope;
            const mem = await createMemory(memCtx(c), {
                scope, kind: a.kind, title: edits.title ?? a.title, body: edits.body ?? a.body, entity: a.entity ?? null, visibility: scope === "workspace" ? "team" : a.visibility,
            }, { source: "agent", sourceRef: actionId });
            await transition(c, actionId, "running", "done", { summary: mem.title, result: { memory_id: mem.id }, undo: { type: "memory_archive", memory_id: mem.id } });
            return { status: "done", summary: mem.title, memory: mem, undoable: true, open_url: `/memory?open=${mem.id}` };
        } catch (err) {
            await transition(c, actionId, "running", "pending"); // a refused memory (secret, limit, role) can be edited and retried
            throw err;
        }
    }

    const stored = parseJson<any>(row.args_json, {});
    const tool = gated(stored.tool, c);
    if (!tool) {
        await transition(c, actionId, "running", "failed", { error: "Unknown tool" });
        throw new ActionError(409, "failed", "That request can no longer be run.");
    }
    if (!roleReaches(role, tool.minRole)) {
        await transition(c, actionId, "running", "failed", { error: `Role ${role} cannot run ${tool.name}` });
        throw new ActionError(403, "forbidden", `Your role (${role}) cannot do this.`);
    }
    const parsed = tool.schema.safeParse(goalOverride !== undefined ? { ...(stored.args ?? {}), goal: goalOverride } : stored.args);
    if (!parsed.success) {
        await transition(c, actionId, "running", "failed", { error: "Stored arguments are no longer valid" });
        throw new ActionError(409, "failed", "That request can no longer be run.");
    }
    try {
        const out = await tool.run(parsed.data, c);
        if (!out.action) {
            await transition(c, actionId, "running", "done", { result: out.result });
            return { status: "done", summary: row.summary, undoable: false, open_url: row.open_url ?? null, result: out.result };
        }
        const done = await finish(tool, c, out, actionId);
        return { status: "done", summary: out.action.summary, undoable: !!out.action.undo, open_url: out.action.openUrl ?? row.open_url ?? null, entity: out.action.entity ?? null, result: out.result, ui: done.ui };
    } catch (err: any) {
        const mapped = errorResult(err);
        await transition(c, actionId, "running", "failed", { error: mapped?.error ?? "The action failed unexpectedly" });
        if (mapped) throw new ActionError(err?.status && err.status >= 400 && err.status < 500 ? err.status : 409, mapped.code ?? "failed", mapped.error);
        throw err;
    }
}

export async function declineAction(ctx: SuiteCtx, actionId: string) {
    const row = await loadPending(ctx, actionId, ["confirmation", "memory_proposal"]);
    if (!(await transition(ctx, actionId, "pending", "declined"))) throw new ActionError(409, "not_pending", "This request was already handled.");
    return { status: "declined", summary: row.summary };
}

export async function undoAction(ctx: SuiteCtx, actionId: string) {
    const row = await loadAction(ctx, actionId);
    if (!row || !["write", "confirmation", "memory_proposal"].includes(row.kind)) throw notFoundAction();
    if (row.status !== "done") throw new ActionError(409, "not_undoable", row.status === "undone" ? "This was already undone." : "There is nothing to undo here.");
    const plan = parseJson<any>(row.undo_json, null);
    const handler = plan && UNDO_HANDLERS[plan.type];
    if (!handler) throw new ActionError(409, "not_undoable", "This cannot be undone from here.");
    const role = await resolveRole(ctx);
    if (!role) throw new ActionError(403, "forbidden", "You do not have access to this workspace.");
    const c: SuiteCtx = { ...ctx, role };
    if (!(await transition(c, actionId, "done", "running"))) throw new ActionError(409, "not_undoable", "This is already being undone.");
    try {
        await handler(c, plan);
    } catch (err: any) {
        await transition(c, actionId, "running", "done");
        const mapped = errorResult(err);
        if (mapped) throw new ActionError(err?.status && err.status >= 400 && err.status < 500 ? err.status : 409, mapped.code ?? "failed", mapped.error);
        throw err;
    }
    await transition(c, actionId, "running", "undone");
    return { status: "undone", summary: row.summary };
}

export { actionStates, memoryProposalCard };
