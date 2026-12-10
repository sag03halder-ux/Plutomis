/**
 * Entity resolvers added by the Tasks feature (see lib/entity-resolvers.ts: a type is linkable only once its resolver
 * is registered, and an unknown or foreign id is rejected the same way).
 *
 *   task      tasks that are not soft deleted
 *   post      generated_posts (the content automation drafts and published posts)
 *   proposal  agent_proposals
 *
 * A missing table (migration not applied yet) resolves to "nothing exists" so linking fails closed with the usual
 * foreign_entity error instead of a database error. Imported for its side effect by services/tasks.service.ts, which
 * server.ts loads through the tasks routes.
 */
import { query } from "@plutomis/db";
import { registerEntityResolver, type EntityResolver } from "./entity-resolvers.js";

function resolverFor(table: string, extraWhere = ""): EntityResolver {
    return async (workspaceId, ids) => {
        try {
            const rows = (await query(
                `SELECT id FROM ${table} WHERE workspace_id = ? AND id IN (${ids.map(() => "?").join(",")})${extraWhere}`,
                [workspaceId, ...ids],
            )) as { id: string }[];
            return new Set(rows.map((r) => r.id));
        } catch (err: any) {
            if (err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146) return new Set<string>();
            throw err;
        }
    };
}

let registered = false;
export function registerTaskEntityResolvers(): void {
    if (registered) return;
    registered = true;
    registerEntityResolver("task", resolverFor("tasks", " AND deleted_at IS NULL"));
    registerEntityResolver("post", resolverFor("generated_posts"));
    registerEntityResolver("proposal", resolverFor("agent_proposals"));
}

registerTaskEntityResolvers();
