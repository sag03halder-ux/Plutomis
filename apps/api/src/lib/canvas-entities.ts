/**
 * Entity resolvers for the types Canvas introduces or needs (see lib/entity-resolvers.ts). Importing this module
 * registers them. Foreign and missing ids stay indistinguishable: both are simply not in the returned set.
 */
import { query } from "@plutomis/db";
import { hasEntityResolver, registerEntityResolver } from "./entity-resolvers.js";

const marks = (ids: string[]) => ids.map(() => "?").join(",");

registerEntityResolver("canvas", async (workspaceId, ids) => {
    const rows = (await query(`SELECT id FROM canvases WHERE workspace_id = ? AND deleted_at IS NULL AND id IN (${marks(ids)})`, [workspaceId, ...ids])) as { id: string }[];
    return new Set(rows.map((r) => r.id));
});

// Posts live in two tables (AI drafts and manual posts). Another feature may register a richer resolver first.
if (!hasEntityResolver("post")) {
    registerEntityResolver("post", async (workspaceId, ids) => {
        const found = new Set<string>();
        for (const table of ["generated_posts", "scheduled_posts"]) {
            const rows = (await query(`SELECT id FROM ${table} WHERE workspace_id = ? AND id IN (${marks(ids)})`, [workspaceId, ...ids])) as { id: string }[];
            for (const r of rows) found.add(r.id);
        }
        return found;
    });
}
