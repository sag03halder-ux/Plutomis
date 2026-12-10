/**
 * agent_actions: the ledger and the cards. One row per tool call that wrote something, per step waiting for the
 * person's confirmation, and per memory the agent proposed. Also writes the `agent_applied` activity event that
 * shows on the changed object ("the agent did this on behalf of <person>").
 */
import { GOAL_EDIT_TOOLS } from "../setup-flow.js";
import { randomUUID } from "node:crypto";
import { recordActivity } from "../../activity.service.js";
import { AGENT_NAME, dbOf, iso, type EntityRef, type SuiteCtx } from "./kit.js";

export type ActionRow = Record<string, any>;
export const CONFIRM_TTL_MS = 24 * 60 * 60 * 1000;
export const MEMORY_PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_PENDING_PER_CHAT = 10;

const parse = <T>(v: unknown, fallback: T): T => {
    if (v === null || v === undefined || v === "") return fallback;
    if (typeof v !== "string") return v as T;
    try {
        return JSON.parse(v) as T;
    } catch {
        return fallback;
    }
};

export type NewAction = {
    tool: string;
    kind: "write" | "confirmation" | "memory_proposal";
    status: "done" | "pending";
    tier: string;
    summary: string;
    confirmLabel?: string | null;
    destructive?: boolean;
    entity?: EntityRef | null;
    openUrl?: string | null;
    args?: unknown;
    result?: unknown;
    undo?: unknown;
    expiresAt?: Date | null;
};

export async function insertAction(ctx: SuiteCtx, a: NewAction): Promise<string> {
    const id = randomUUID();
    await dbOf(ctx).execute(
        `INSERT INTO agent_actions (id, workspace_id, user_id, conversation_id, tool, kind, status, risk_tier, summary, confirm_label, destructive, entity_type, entity_id, open_url, args_json, result_json, undo_json, expires_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            id, ctx.workspaceId, ctx.userId, ctx.conversationId ?? null, a.tool, a.kind, a.status, a.tier, String(a.summary).slice(0, 500), a.confirmLabel ?? null, a.destructive ? 1 : 0,
            a.entity?.type ?? null, a.entity?.id ?? null, a.openUrl ? String(a.openUrl).slice(0, 255) : null,
            a.args === undefined ? null : JSON.stringify(a.args), a.result === undefined ? null : JSON.stringify(a.result), a.undo ? JSON.stringify(a.undo) : null,
            a.expiresAt ?? null, a.status === "done" ? new Date() : null,
        ],
    );
    return id;
}

export async function loadAction(ctx: SuiteCtx, id: string): Promise<ActionRow | null> {
    if (typeof id !== "string" || !id || id.length > 64) return null;
    return (await dbOf(ctx).queryOne(`SELECT * FROM agent_actions WHERE id = ? AND workspace_id = ? AND user_id = ? LIMIT 1`, [id, ctx.workspaceId, ctx.userId])) ?? null;
}

export async function countPending(ctx: SuiteCtx): Promise<number> {
    const row = await dbOf(ctx).queryOne(
        `SELECT COUNT(*) AS n FROM agent_actions WHERE workspace_id = ? AND user_id = ? AND conversation_id <=> ? AND status = 'pending'`,
        [ctx.workspaceId, ctx.userId, ctx.conversationId ?? null],
    );
    return Number(row?.n ?? 0);
}

/** Atomic move between statuses; false when someone else got there first. */
export async function transition(ctx: SuiteCtx, id: string, from: string, to: string, extra: { summary?: string; result?: unknown; undo?: unknown; error?: string | null; entity?: EntityRef | null; openUrl?: string | null } = {}): Promise<boolean> {
    const sets = ["status = ?"];
    const params: any[] = [to];
    if (to === "done" || to === "declined" || to === "failed" || to === "expired") sets.push("decided_at = NOW(3)");
    if (to === "undone") sets.push("undone_at = NOW(3)");
    if (to === "done" || to === "declined" || to === "failed" || to === "expired" || to === "undone") sets.push("args_json = CASE WHEN kind = 'write' THEN args_json ELSE NULL END");
    if (extra.summary !== undefined) sets.push("summary = ?"), params.push(String(extra.summary).slice(0, 500));
    if (extra.result !== undefined) sets.push("result_json = ?"), params.push(JSON.stringify(extra.result));
    if (extra.undo !== undefined) sets.push("undo_json = ?"), params.push(extra.undo ? JSON.stringify(extra.undo) : null);
    if (extra.error !== undefined) sets.push("error = ?"), params.push(extra.error ? String(extra.error).slice(0, 500) : null);
    if (extra.entity !== undefined) sets.push("entity_type = ?", "entity_id = ?"), params.push(extra.entity?.type ?? null, extra.entity?.id ?? null);
    if (extra.openUrl !== undefined) sets.push("open_url = ?"), params.push(extra.openUrl ? String(extra.openUrl).slice(0, 255) : null);
    const res = await dbOf(ctx).execute(`UPDATE agent_actions SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ? AND user_id = ? AND status = ?`, [...params, id, ctx.workspaceId, ctx.userId, from]);
    return (res.affectedRows ?? 0) === 1;
}

/** The agent_applied event on the object the agent changed. Never fails the write it describes. */
export async function recordAgentActivity(ctx: SuiteCtx, args: { actionId: string; tool: string; summary: string; entity: EntityRef; also?: EntityRef[] }) {
    try {
        await recordActivity(null, {
            workspace_id: ctx.workspaceId,
            actor_type: "agent",
            actor_id: AGENT_NAME,
            on_behalf_of_user_id: ctx.userId,
            entity: { type: args.entity.type as any, id: args.entity.id },
            also: (args.also ?? []).map((e) => ({ type: e.type as any, id: e.id })),
            action: "agent_applied",
            payload: { tool: args.tool, summary: args.summary.slice(0, 300), action_id: args.actionId },
            source: "agent_tool",
            source_ref: args.actionId,
        });
        return true;
    } catch (err: any) {
        ctx.log?.warn?.({ err: err?.message, tool: args.tool }, "[agent] could not record the agent_applied event");
        return false;
    }
}

// ---------------------------------------------------------------------------------------------------- cards

export type CardData = {
    action_id: string;
    tool: string;
    title: string;
    summary: string;
    status: string;
    entity: EntityRef | null;
    open_url: string | null;
    undoable: boolean;
    details: { label: string; value: string }[];
};

export function actionCard(row: ActionRow, title: string, details: { label: string; value: string }[] = []): { type: "action_card"; data: CardData } {
    return {
        type: "action_card",
        data: {
            action_id: row.id, tool: row.tool, title, summary: row.summary, status: row.status,
            entity: row.entity_type ? { type: row.entity_type, id: row.entity_id } : null,
            open_url: row.open_url ?? null, undoable: !!row.undo_json && row.status === "done", details,
        },
    };
}

export function confirmCard(row: ActionRow, title: string) {
    const args = parse<any>(row.args_json, {});
    return {
        type: "confirm_card" as const,
        data: {
            action_id: row.id as string, tool: row.tool as string, title, summary: row.summary as string,
            details: (args.preflight?.details ?? []) as { label: string; value: string }[],
            draft_text: (args.preflight?.draftText ?? null) as string | null,
            confirm_label: (row.confirm_label ?? "Confirm") as string,
            destructive: !!Number(row.destructive), reason: (args.reason ?? null) as string | null,
            // the goal of an AI-written follow-up can be edited on the card before the person confirms (the server validates it again)
            editable_goal: GOAL_EDIT_TOOLS.has(String(row.tool)) && typeof args.args?.goal === "string" ? (args.args.goal as string) : null,
            entity: row.entity_type ? { type: row.entity_type as string, id: row.entity_id as string } : null,
            open_url: (row.open_url ?? null) as string | null,
            expires_at: iso(row.expires_at),
        },
    };
}

export function memoryProposalCard(row: ActionRow) {
    const a = parse<any>(row.args_json, {});
    return {
        type: "memory_proposal" as const,
        data: {
            action_id: row.id as string, title: (a.title ?? "") as string, body: (a.body ?? "") as string, kind: (a.kind ?? "fact") as string,
            scope: (a.scope ?? "user") as string, visibility: (a.visibility ?? "private") as string,
            entity: (a.entity ?? null) as EntityRef | null, can_share: !!a.can_share, note: (a.note ?? null) as string | null, expires_at: iso(row.expires_at),
        },
    };
}

/** Current state of the cards of one chat, so a reopened conversation shows Confirm buttons only while they still work. */
export async function actionStates(ctx: SuiteCtx, ids: string[]): Promise<Record<string, { status: string; undoable: boolean; summary: string; open_url: string | null; entity: EntityRef | null }>> {
    if (ids.length === 0) return {};
    const rows = (await dbOf(ctx).query(
        `SELECT id, status, undo_json, summary, open_url, entity_type, entity_id, expires_at, kind FROM agent_actions WHERE workspace_id = ? AND user_id = ? AND id IN (${ids.map(() => "?").join(",")})`,
        [ctx.workspaceId, ctx.userId, ...ids.slice(0, 200)],
    )) as ActionRow[];
    const now = Date.now();
    return Object.fromEntries(rows.map((r) => [r.id, {
        status: r.status === "pending" && r.expires_at && new Date(r.expires_at).getTime() < now ? "expired" : r.status,
        undoable: !!r.undo_json && r.status === "done",
        summary: r.summary, open_url: r.open_url ?? null, entity: r.entity_type ? { type: r.entity_type, id: r.entity_id } : null,
    }]));
}

export { parse as parseJson };
