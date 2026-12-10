/**
 * Tags and saved views (migration 39). Tags are workspace-wide labels on people, companies and deals; a saved view is a
 * named set of filters, columns and sort for one object type, shared with the workspace or private to its owner.
 * Every id is looked up in the workspace; foreign and missing ids answer the same 404.
 */
import { randomUUID } from "node:crypto";
import { execute, query } from "@plutomis/db";
import { CRM_LIMITS, type PropertyObjectType } from "../../lib/crm-properties.js";
import { CrmError, badRequest, conflict, isAdmin, notFound, requireAdmin, requireWrite, type CrmContext } from "./common.js";

export type Tag = { id: string; name: string; color: string | null; usage?: number };

export async function listTags(workspaceId: string): Promise<Tag[]> {
    const rows = (await query(
        `SELECT t.id, t.name, t.color, (SELECT COUNT(*) FROM entity_tags et WHERE et.workspace_id = t.workspace_id AND et.tag_id = t.id) AS usage_count
       FROM tags t WHERE t.workspace_id = ? ORDER BY t.name LIMIT 500`,
        [workspaceId],
    )) as any[];
    return rows.map((r) => ({ id: r.id, name: r.name, color: r.color ?? null, usage: Number(r.usage_count) }));
}

export async function createTag(ctx: CrmContext, input: { name: string; color?: string | null }): Promise<Tag> {
    requireWrite(ctx);
    const name = input.name.trim();
    if (!name) throw badRequest("A tag needs a name");
    const count = (await query(`SELECT COUNT(*) AS n FROM tags WHERE workspace_id = ?`, [ctx.workspaceId])) as any[];
    if (Number(count[0]?.n ?? 0) >= CRM_LIMITS.maxTags) throw new CrmError(409, "limit_reached", `A workspace can have at most ${CRM_LIMITS.maxTags} tags`);
    const id = randomUUID();
    try {
        await execute(`INSERT INTO tags (id, workspace_id, name, color, created_by) VALUES (?, ?, ?, ?, ?)`, [id, ctx.workspaceId, name, input.color ?? null, ctx.userId]);
    } catch (err: any) {
        if (err?.code === "ER_DUP_ENTRY") throw conflict(`A tag named "${name}" already exists`);
        throw err;
    }
    return { id, name, color: input.color ?? null, usage: 0 };
}

export async function updateTag(ctx: CrmContext, id: string, input: { name?: string; color?: string | null }): Promise<Tag> {
    requireWrite(ctx);
    const rows = (await query(`SELECT id, name, color FROM tags WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId])) as any[];
    if (rows.length === 0) throw notFound("Tag");
    const name = input.name !== undefined ? input.name.trim() : rows[0].name;
    if (!name) throw badRequest("A tag needs a name");
    const color = input.color !== undefined ? input.color : rows[0].color;
    try {
        await execute(`UPDATE tags SET name = ?, color = ? WHERE id = ? AND workspace_id = ?`, [name, color ?? null, id, ctx.workspaceId]);
    } catch (err: any) {
        if (err?.code === "ER_DUP_ENTRY") throw conflict(`A tag named "${name}" already exists`);
        throw err;
    }
    return { id, name, color: color ?? null };
}

export async function deleteTag(ctx: CrmContext, id: string): Promise<void> {
    requireAdmin(ctx);
    const rows = (await query(`SELECT id FROM tags WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId])) as any[];
    if (rows.length === 0) throw notFound("Tag");
    await execute(`DELETE FROM entity_tags WHERE workspace_id = ? AND tag_id = ?`, [ctx.workspaceId, id]);
    await execute(`DELETE FROM tags WHERE id = ? AND workspace_id = ?`, [id, ctx.workspaceId]);
}

/** Throws the shared 404 unless every tag id exists in the workspace. */
export async function assertTagsInWorkspace(workspaceId: string, tagIds: string[]): Promise<void> {
    const unique = [...new Set(tagIds)];
    if (unique.length === 0) return;
    const rows = (await query(`SELECT id FROM tags WHERE workspace_id = ? AND id IN (${unique.map(() => "?").join(",")})`, [workspaceId, ...unique])) as any[];
    if (rows.length !== unique.length) throw notFound("Tag");
}

export async function loadTags(workspaceId: string, objectType: PropertyObjectType, objectIds: string[]): Promise<Map<string, Tag[]>> {
    const out = new Map<string, Tag[]>();
    if (objectIds.length === 0) return out;
    const rows = (await query(
        `SELECT et.object_id, t.id, t.name, t.color FROM entity_tags et
       JOIN tags t ON t.id = et.tag_id AND t.workspace_id = et.workspace_id
       WHERE et.workspace_id = ? AND et.object_type = ? AND et.object_id IN (${objectIds.map(() => "?").join(",")}) ORDER BY t.name`,
        [workspaceId, objectType, ...objectIds],
    )) as any[];
    for (const r of rows) {
        const list = out.get(r.object_id) ?? [];
        list.push({ id: r.id, name: r.name, color: r.color ?? null });
        out.set(r.object_id, list);
    }
    return out;
}

/** Adds and removes tags on objects the caller has already verified belong to the workspace. */
export async function applyTags(workspaceId: string, objectType: PropertyObjectType, objectIds: string[], add: string[], remove: string[]): Promise<void> {
    await assertTagsInWorkspace(workspaceId, [...add, ...remove]);
    for (const objectId of objectIds) {
        for (const tagId of add) {
            await execute(`INSERT IGNORE INTO entity_tags (workspace_id, tag_id, object_type, object_id) VALUES (?, ?, ?, ?)`, [workspaceId, tagId, objectType, objectId]);
        }
        for (const tagId of remove) {
            await execute(`DELETE FROM entity_tags WHERE workspace_id = ? AND tag_id = ? AND object_type = ? AND object_id = ?`, [workspaceId, tagId, objectType, objectId]);
        }
    }
}

/** Makes the object's tag set exactly `tagIds`. */
export async function replaceTags(workspaceId: string, objectType: PropertyObjectType, objectId: string, tagIds: string[]): Promise<void> {
    await assertTagsInWorkspace(workspaceId, tagIds);
    const have = (await loadTags(workspaceId, objectType, [objectId])).get(objectId) ?? [];
    const want = new Set(tagIds);
    await applyTags(workspaceId, objectType, [objectId], tagIds.filter((t) => !have.some((h) => h.id === t)), have.filter((h) => !want.has(h.id)).map((h) => h.id));
}

// ----------------------------------------------------------------------------------------------- saved views

export type SavedView = {
    id: string;
    object_type: PropertyObjectType;
    name: string;
    visibility: "workspace" | "private";
    owner_user_id: string;
    filters: unknown;
    columns: unknown;
    sort: unknown;
    editable: boolean;
};

const parse = (s: string | null) => {
    if (!s) return null;
    try {
        return JSON.parse(s);
    } catch {
        return null;
    }
};

function mapView(r: any, ctx: CrmContext): SavedView {
    return {
        id: r.id,
        object_type: r.object_type,
        name: r.name,
        visibility: r.visibility,
        owner_user_id: r.owner_user_id,
        filters: parse(r.filters_json),
        columns: parse(r.columns_json),
        sort: parse(r.sort_json),
        editable: r.owner_user_id === ctx.userId || isAdmin(ctx),
    };
}

/** A private view of someone else is a missing view. */
async function viewFor(ctx: CrmContext, id: string): Promise<any> {
    const rows = (await query(`SELECT * FROM saved_views WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId])) as any[];
    const row = rows[0];
    if (!row || (row.visibility === "private" && row.owner_user_id !== ctx.userId)) throw notFound("View");
    return row;
}

export async function getView(ctx: CrmContext, id: string): Promise<SavedView> {
    return mapView(await viewFor(ctx, id), ctx);
}

export async function listViews(ctx: CrmContext, objectType: PropertyObjectType): Promise<SavedView[]> {
    const rows = (await query(
        `SELECT * FROM saved_views WHERE workspace_id = ? AND object_type = ? AND (visibility = 'workspace' OR owner_user_id = ?) ORDER BY name LIMIT 200`,
        [ctx.workspaceId, objectType, ctx.userId],
    )) as any[];
    return rows.map((r) => mapView(r, ctx));
}

const json = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));
const MAX_VIEW_JSON = 20_000;

function checkJson(...parts: unknown[]) {
    for (const p of parts) if (p !== undefined && p !== null && JSON.stringify(p).length > MAX_VIEW_JSON) throw badRequest("The view is too large");
}

export async function createView(ctx: CrmContext, input: { object_type: PropertyObjectType; name: string; visibility?: "workspace" | "private"; filters?: unknown; columns?: unknown; sort?: unknown }): Promise<SavedView> {
    requireWrite(ctx);
    const name = input.name.trim();
    if (!name) throw badRequest("A view needs a name");
    checkJson(input.filters, input.columns, input.sort);
    const count = (await query(`SELECT COUNT(*) AS n FROM saved_views WHERE workspace_id = ? AND object_type = ?`, [ctx.workspaceId, input.object_type])) as any[];
    if (Number(count[0]?.n ?? 0) >= CRM_LIMITS.maxViewsPerType) throw new CrmError(409, "limit_reached", `At most ${CRM_LIMITS.maxViewsPerType} saved views per list`);
    const id = randomUUID();
    await execute(
        `INSERT INTO saved_views (id, workspace_id, object_type, name, visibility, owner_user_id, filters_json, columns_json, sort_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, ctx.workspaceId, input.object_type, name, input.visibility ?? "workspace", ctx.userId, json(input.filters), json(input.columns), json(input.sort)],
    );
    return getView(ctx, id);
}

export async function updateView(ctx: CrmContext, id: string, input: { name?: string; visibility?: "workspace" | "private"; filters?: unknown; columns?: unknown; sort?: unknown }): Promise<SavedView> {
    requireWrite(ctx);
    const row = await viewFor(ctx, id);
    if (row.owner_user_id !== ctx.userId && !isAdmin(ctx)) throw new CrmError(403, "forbidden", "Only the owner of a view or an admin can change it");
    checkJson(input.filters, input.columns, input.sort);
    const name = input.name !== undefined ? input.name.trim() : row.name;
    if (!name) throw badRequest("A view needs a name");
    await execute(
        `UPDATE saved_views SET name = ?, visibility = ?, filters_json = ?, columns_json = ?, sort_json = ? WHERE id = ? AND workspace_id = ?`,
        [
            name, input.visibility ?? row.visibility,
            input.filters !== undefined ? json(input.filters) : row.filters_json,
            input.columns !== undefined ? json(input.columns) : row.columns_json,
            input.sort !== undefined ? json(input.sort) : row.sort_json,
            id, ctx.workspaceId,
        ],
    );
    return getView(ctx, id);
}

export async function deleteView(ctx: CrmContext, id: string): Promise<void> {
    requireWrite(ctx);
    const row = await viewFor(ctx, id);
    if (row.owner_user_id !== ctx.userId && !isAdmin(ctx)) throw new CrmError(403, "forbidden", "Only the owner of a view or an admin can delete it");
    await execute(`DELETE FROM saved_views WHERE id = ? AND workspace_id = ?`, [id, ctx.workspaceId]);
}
