/**
 * Proves that entity ids belong to a workspace before the shared layer (links, activity) stores them.
 *
 * Each entity type has a resolver that answers "which of these ids exist in this workspace". A type with no
 * resolver is REJECTED (fail closed): a feature registers its resolver when it ships its table, which is also
 * the moment its type becomes linkable. A foreign or unknown id is rejected the same way, so callers cannot tell
 * "another tenant's" from "does not exist".
 */
import { query } from "@plutomis/db";
import { isEntityType, type EntityType } from "@plutomis/shared-constants";
import { isValidEntityId } from "@plutomis/shared-constants";
import { listWorkspaceMembers } from "./workspace-role.js";

export type EntityRef = { type: EntityType; id: string };

export class EntityRefError extends Error {
    code: "invalid_entity" | "unsupported_entity_type" | "foreign_entity";
    constructor(code: EntityRefError["code"], message: string) {
        super(message);
        this.name = "EntityRefError";
        this.code = code;
    }
}

/** Returns the subset of `ids` that exist in the workspace. */
export type EntityResolver = (workspaceId: string, ids: string[]) => Promise<Set<string>>;

function tableResolver(table: string): EntityResolver {
    return async (workspaceId, ids) => {
        const rows = (await query(
            `SELECT id FROM ${table} WHERE workspace_id = ? AND id IN (${ids.map(() => "?").join(",")})`,
            [workspaceId, ...ids],
        )) as { id: string }[];
        return new Set(rows.map((r) => r.id));
    };
}

const resolvers = new Map<EntityType, EntityResolver>([
    ["lead", tableResolver("leads")],
    ["lead_sheet", tableResolver("lead_sheets")],
    ["campaign", tableResolver("campaigns")],
    // docs (migration 40): a deleted doc is no longer a valid target
    [
        "doc",
        async (workspaceId, ids) => {
            const rows = (await query(
                `SELECT id FROM docs WHERE workspace_id = ? AND deleted_at IS NULL AND id IN (${ids.map(() => "?").join(",")})`,
                [workspaceId, ...ids],
            )) as { id: string }[];
            return new Set(rows.map((r) => r.id));
        },
    ],
    [
        "user",
        async (workspaceId, ids) => {
            const members = await listWorkspaceMembers(null, workspaceId);
            const set = new Set(members.map((m) => m.user_id));
            return new Set(ids.filter((id) => set.has(id)));
        },
    ],
]);

/** Called by a feature when its table exists, for example `registerEntityResolver("task", tableResolver("tasks"))`. */
export function registerEntityResolver(type: EntityType, resolver: EntityResolver): void {
    resolvers.set(type, resolver);
}

export function tableEntityResolver(table: string): EntityResolver {
    return tableResolver(table);
}

export function hasEntityResolver(type: EntityType): boolean {
    return resolvers.has(type);
}

/** Throws EntityRefError unless every ref is a well-formed id of a supported type that exists in the workspace. */
export async function assertEntitiesInWorkspace(workspaceId: string, refs: EntityRef[]): Promise<void> {
    if (!workspaceId) throw new EntityRefError("invalid_entity", "workspace_id is required");
    const byType = new Map<EntityType, Set<string>>();
    for (const ref of refs) {
        if (!ref || !isEntityType(ref.type)) throw new EntityRefError("invalid_entity", `Unknown entity type: ${String(ref?.type)}`);
        if (!isValidEntityId(ref.id)) throw new EntityRefError("invalid_entity", `Invalid ${ref.type} id`);
        if (!resolvers.has(ref.type)) throw new EntityRefError("unsupported_entity_type", `Entity type ${ref.type} cannot be linked yet`);
        if (!byType.has(ref.type)) byType.set(ref.type, new Set());
        byType.get(ref.type)!.add(ref.id);
    }
    for (const [type, ids] of byType) {
        const found = await resolvers.get(type)!(workspaceId, [...ids]);
        for (const id of ids) {
            if (!found.has(id)) throw new EntityRefError("foreign_entity", `That ${type} does not exist in this workspace`);
        }
    }
}

/**
 * The refs that are well formed, of a supported type and exist in the workspace. Never throws for a ref that does
 * not resolve (a chip in saved text can outlive its target), so callers can keep the text and link only what is real.
 */
export async function filterEntitiesInWorkspace(workspaceId: string, refs: EntityRef[]): Promise<EntityRef[]> {
    if (!workspaceId) return [];
    const byType = new Map<EntityType, Set<string>>();
    for (const ref of refs) {
        if (!ref || !isEntityType(ref.type) || !isValidEntityId(ref.id) || !resolvers.has(ref.type)) continue;
        if (!byType.has(ref.type)) byType.set(ref.type, new Set());
        byType.get(ref.type)!.add(ref.id);
    }
    const found = new Set<string>();
    for (const [type, ids] of byType) {
        for (const id of await resolvers.get(type)!(workspaceId, [...ids])) found.add(`${type}/${id}`);
    }
    return refs.filter((r) => found.has(`${r.type}/${r.id}`));
}
