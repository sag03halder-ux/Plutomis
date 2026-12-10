/**
 * Shared pieces of the CRM services: the error type routes translate to HTTP, role checks, member lookup, the
 * activity writer, and the entity resolvers that make people, companies and deals linkable (migration 39).
 */
import { queryOne } from "@plutomis/db";
import { registerEntityResolver, tableEntityResolver } from "../../lib/entity-resolvers.js";
import { listWorkspaceMembers } from "../../lib/workspace-role.js";
import { recordActivity } from "../activity.service.js";
import { randomUUID } from "node:crypto";
import type { EntityRef } from "../../lib/entity-resolvers.js";

// A person, company or deal id from another workspace (or nowhere) is rejected before anything is linked or logged.
registerEntityResolver("person", tableEntityResolver("people"));
registerEntityResolver("company", tableEntityResolver("companies"));
registerEntityResolver("deal", tableEntityResolver("deals"));

export class CrmError extends Error {
    constructor(
        public status: number,
        public code: string,
        message: string,
        public extra?: Record<string, unknown>,
    ) {
        super(message);
        this.name = "CrmError";
    }
}

/** Foreign and missing ids look identical on purpose. */
export const notFound = (what: string) => new CrmError(404, "not_found", `${what} not found`);
export const badRequest = (message: string, extra?: Record<string, unknown>) => new CrmError(400, "invalid_request", message, extra);
export const conflict = (message: string, extra?: Record<string, unknown>) => new CrmError(409, "conflict", message, extra);

export type CrmContext = { workspaceId: string; userId: string; role: string };

export const isAdmin = (ctx: CrmContext) => ctx.role === "owner" || ctx.role === "admin";

/** Viewers read; members write; owner and admin also change settings, merge and backfill. */
export function requireWrite(ctx: CrmContext): void {
    if (ctx.role === "viewer") throw new CrmError(403, "forbidden", "Your role can view the CRM but not change it");
}
export function requireAdmin(ctx: CrmContext): void {
    if (!isAdmin(ctx)) throw new CrmError(403, "forbidden", "Only a workspace owner or admin can do this");
}

/** Ids of everyone who can open the workspace. */
export async function memberIdSet(workspaceId: string): Promise<Set<string>> {
    const members = await listWorkspaceMembers(null, workspaceId);
    return new Set(members.map((m) => m.user_id));
}

/** An owner id must be a workspace member; anything else answers the same 404 as a missing record. */
export async function assertMember(workspaceId: string, userId: string | null | undefined): Promise<void> {
    if (userId === null || userId === undefined) return;
    if (!(await memberIdSet(workspaceId)).has(userId)) throw notFound("Member");
}

type Logger = { warn?: (...a: any[]) => void } | undefined;

/** Best-effort activity write: a failed timeline entry never fails the change the user made. */
export async function logCrmActivity(
    ctx: CrmContext,
    entity: EntityRef,
    action: string,
    payload: Record<string, unknown> | null,
    opts: { also?: EntityRef[]; log?: Logger } = {},
): Promise<void> {
    try {
        await recordActivity(null, {
            workspace_id: ctx.workspaceId,
            actor_type: "user",
            actor_id: ctx.userId,
            entity,
            also: opts.also,
            action,
            payload,
            source: "crm",
            source_ref: randomUUID(),
        });
    } catch (err: any) {
        opts.log?.warn?.({ err: err?.message, action }, "[CRM] activity write failed");
    }
}

export async function personInWorkspace(workspaceId: string, id: string): Promise<any> {
    const row = await queryOne(`SELECT * FROM people WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId]);
    if (!row) throw notFound("Person");
    return row;
}

export async function companyInWorkspace(workspaceId: string, id: string): Promise<any> {
    const row = await queryOne(`SELECT * FROM companies WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId]);
    if (!row) throw notFound("Company");
    return row;
}

export const iso = (v: unknown): string | null => {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(v as string);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
