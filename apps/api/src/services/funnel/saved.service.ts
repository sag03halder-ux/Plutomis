/**
 * Saved funnels (phase F4): create, read, update with versions, duplicate, archive, import and export, and the funnel the
 * Dashboard widget shows.
 *
 * Visibility and roles (decision D-F6):
 *   - A funnel is PRIVATE (only its owner sees it) or shared with the WORKSPACE (everyone in it sees it). A funnel that is not
 *     visible to the caller, one of another workspace and one that does not exist all answer the same 404.
 *   - Viewers read. Members create private funnels and edit their own. Owners and admins also share a funnel with the workspace
 *     and edit shared ones. Nobody sees another person's private funnel, not even an admin.
 *   - Every save is a new immutable version: `funnels` holds the current one, `funnel_versions` keeps all of them (never updated,
 *     never deleted here). Updates carry the version the editor started from; a stale one is a 409 with the current version.
 *   - Funnels are archived, not deleted. At most MAX_SAVED_FUNNELS active funnels per workspace.
 *
 * Every statement filters by workspace_id first. Definitions are validated by definition.ts and every id a rule or the scope
 * names is looked up in the workspace (a foreign or missing one is the shared 404).
 */
import { randomUUID } from "node:crypto";
import { execute, getPool, query, queryOne } from "@plutomis/db";
import type { PoolConnection } from "mysql2/promise";
import { badRequest, conflict, isAdmin, iso, notFound, requireAdmin, requireWrite, CrmError, type CrmContext } from "../crm/common.js";
import { allRules } from "./custom-chain.js";
import {
    EXPORT_FORMAT, MAX_DEFINITION_CHARS, MAX_SAVED_FUNNELS, definitionSchema, exportSchema, nameSchema, descriptionSchema, normalizeDefinition,
    type Definition, type FunnelExport,
} from "./definition.js";
import { resolveRefs, type Rule } from "./rules.js";

export type Visibility = "private" | "workspace";

export type SavedFunnel = {
    id: string;
    name: string;
    description: string | null;
    visibility: Visibility;
    owner_user_id: string;
    version: number;
    archived: boolean;
    definition: Definition;
    created_by: string;
    updated_by: string | null;
    created_at: string | null;
    updated_at: string | null;
    /** What the caller may do with it (the UI hides the rest; the routes enforce it). */
    can_edit: boolean;
    can_share: boolean;
};

export type VersionRow = { version: number; name: string; description: string | null; change_note: string | null; created_by: string; created_at: string | null };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Decides what a caller may do with a funnel row. */
function abilities(ctx: CrmContext, row: { visibility: Visibility; owner_user_id: string; archived_at?: unknown }): { can_edit: boolean; can_share: boolean } {
    if (ctx.role === "viewer") return { can_edit: false, can_share: false };
    const can_edit = row.visibility === "workspace" ? isAdmin(ctx) : row.owner_user_id === ctx.userId;
    return { can_edit, can_share: isAdmin(ctx) && can_edit };
}

function parseStored(raw: unknown): Definition {
    try {
        const json = typeof raw === "string" ? JSON.parse(raw) : raw;
        return definitionSchema.parse(json);
    } catch {
        throw new CrmError(500, "funnel_definition_invalid", "This funnel's stored definition could not be read");
    }
}

function toSaved(ctx: CrmContext, row: any, definition?: Definition): SavedFunnel {
    return {
        id: row.id,
        name: row.name,
        description: row.description ?? null,
        visibility: row.visibility,
        owner_user_id: row.owner_user_id,
        version: Number(row.version),
        archived: !!row.archived_at,
        definition: definition ?? parseStored(row.definition_json),
        created_by: row.created_by,
        updated_by: row.updated_by ?? null,
        created_at: iso(row.created_at),
        updated_at: iso(row.updated_at),
        ...abilities(ctx, row),
    };
}

/** The visibility predicate every read uses: the caller's own funnels and the ones shared with the workspace. Fixed text. */
const VISIBLE = `(visibility = 'workspace' OR owner_user_id = ?)`;

/** A funnel the caller can see, or the shared 404. Archived funnels are readable (they can be restored or looked at). */
export async function loadVisible(ctx: CrmContext, id: string): Promise<any> {
    if (!ID_RE.test(id)) throw notFound("Funnel");
    const row = await queryOne(`SELECT * FROM funnels WHERE workspace_id = ? AND id = ? AND ${VISIBLE} LIMIT 1`, [ctx.workspaceId, id, ctx.userId]);
    if (!row) throw notFound("Funnel");
    return row;
}

export async function getFunnel(ctx: CrmContext, id: string): Promise<SavedFunnel> {
    return toSaved(ctx, await loadVisible(ctx, id));
}

/** The definition of one saved version of a funnel the caller can see (the current one when `version` is omitted). */
export async function loadDefinition(ctx: CrmContext, id: string, version?: number): Promise<{ funnel: SavedFunnel; definition: Definition; version: number }> {
    const row = await loadVisible(ctx, id);
    const funnel = toSaved(ctx, row);
    if (version === undefined || version === funnel.version) return { funnel, definition: funnel.definition, version: funnel.version };
    const v = (await queryOne(`SELECT definition_json FROM funnel_versions WHERE workspace_id = ? AND funnel_id = ? AND version = ? LIMIT 1`, [ctx.workspaceId, id, version])) as any;
    if (!v) throw notFound("Funnel version");
    return { funnel, definition: parseStored(v.definition_json), version };
}

export type ListScope = "all" | "mine" | "shared";

export async function listFunnels(ctx: CrmContext, opts: { scope?: ListScope; archived?: boolean } = {}): Promise<{ funnels: SavedFunnel[]; limit: number; active: number }> {
    const scope = opts.scope ?? "all";
    const where = ["workspace_id = ?", VISIBLE, opts.archived ? "archived_at IS NOT NULL" : "archived_at IS NULL"];
    const params: any[] = [ctx.workspaceId, ctx.userId];
    if (scope === "mine") { where.push("owner_user_id = ?"); params.push(ctx.userId); }
    if (scope === "shared") where.push("visibility = 'workspace'");
    const rows = (await query(`SELECT * FROM funnels WHERE ${where.join(" AND ")} ORDER BY updated_at DESC, id LIMIT 200`, params)) as any[];
    const active = (await queryOne(`SELECT COUNT(*) AS c FROM funnels WHERE workspace_id = ? AND archived_at IS NULL`, [ctx.workspaceId])) as any;
    const funnels: SavedFunnel[] = [];
    for (const r of rows) {
        // one unreadable stored definition must not hide the others
        try { funnels.push(toSaved(ctx, r)); } catch { /* skipped */ }
    }
    return { funnels, limit: MAX_SAVED_FUNNELS, active: Number(active?.c ?? 0) };
}

export async function assertRefs(ctx: CrmContext, def: Definition): Promise<void> {
    await resolveRefs(ctx.workspaceId, allRules(def) as Rule[]);
    const { campaign_id, lead_sheet_id } = def.scope;
    if (campaign_id) {
        const c = (await queryOne(`SELECT id FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [campaign_id, ctx.workspaceId])) as any;
        if (!c) throw notFound("Campaign");
    }
    if (lead_sheet_id) {
        const s = (await queryOne(`SELECT id FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [lead_sheet_id, ctx.workspaceId])) as any;
        if (!s) throw notFound("Lead sheet");
    }
}

const stringify = (def: Definition): string => {
    const text = JSON.stringify(normalizeDefinition(def));
    if (text.length > MAX_DEFINITION_CHARS) throw badRequest("This funnel definition is too large");
    return text;
};

async function inTransaction<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
    const conn: PoolConnection = await getPool().getConnection();
    try {
        await conn.beginTransaction();
        const out = await fn(conn);
        await conn.commit();
        return out;
    } catch (err) {
        await conn.rollback().catch(() => undefined);
        throw err;
    } finally {
        conn.release();
    }
}

async function insertVersion(conn: PoolConnection, ctx: CrmContext, funnelId: string, version: number, name: string, description: string | null, json: string, note: string): Promise<void> {
    await conn.execute(
        `INSERT INTO funnel_versions (id, workspace_id, funnel_id, version, name, description, definition_json, change_note, created_by) VALUES (?,?,?,?,?,?,?,?,?)`,
        [randomUUID(), ctx.workspaceId, funnelId, version, name, description, json, note.slice(0, 200), ctx.userId],
    );
}

async function assertRoom(ctx: CrmContext): Promise<void> {
    const r = (await queryOne(`SELECT COUNT(*) AS c FROM funnels WHERE workspace_id = ? AND archived_at IS NULL`, [ctx.workspaceId])) as any;
    if (Number(r?.c ?? 0) >= MAX_SAVED_FUNNELS) {
        throw badRequest(`A workspace can keep ${MAX_SAVED_FUNNELS} funnels. Archive one first.`, { violations: [{ field: "funnels", message: `At most ${MAX_SAVED_FUNNELS} active funnels`, max: MAX_SAVED_FUNNELS }] });
    }
}

export type CreateInput = { name: string; description?: string | null; definition: Definition; visibility?: Visibility };

export async function createFunnel(ctx: CrmContext, input: CreateInput, note = "Created"): Promise<SavedFunnel> {
    requireWrite(ctx);
    const visibility = input.visibility ?? "private";
    if (visibility === "workspace") requireAdmin(ctx);
    const name = nameSchema.parse(input.name);
    const description = input.description ? descriptionSchema.parse(input.description) : null;
    const definition = normalizeDefinition(input.definition);
    await assertRefs(ctx, definition);
    await assertRoom(ctx);
    const json = stringify(definition);
    const id = randomUUID();
    await inTransaction(async (conn) => {
        await conn.execute(
            `INSERT INTO funnels (id, workspace_id, name, description, definition_json, visibility, owner_user_id, version, created_by, updated_by) VALUES (?,?,?,?,?,?,?,1,?,?)`,
            [id, ctx.workspaceId, name, description, json, visibility, ctx.userId, ctx.userId, ctx.userId],
        );
        await insertVersion(conn, ctx, id, 1, name, description, json, note);
    });
    return getFunnel(ctx, id);
}

export type UpdateInput = { version: number; name?: string; description?: string | null; definition?: Definition; visibility?: Visibility };

/** Saves a change as the next version. `version` is the one the editor started from; a stale one is a 409. */
export async function updateFunnel(ctx: CrmContext, id: string, input: UpdateInput): Promise<SavedFunnel> {
    requireWrite(ctx);
    const row = await loadVisible(ctx, id);
    const can = abilities(ctx, row);
    if (!can.can_edit) throw new CrmError(403, "forbidden", row.visibility === "workspace" ? "Only a workspace owner or admin can edit a shared funnel" : "Only the owner can edit this funnel");
    if (input.visibility && input.visibility !== row.visibility) {
        if (!isAdmin(ctx)) throw new CrmError(403, "forbidden", "Only a workspace owner or admin can share a funnel with the workspace or make it private again");
    }
    if (row.archived_at) throw conflict("This funnel is archived. Restore it first.");
    if (Number(row.version) !== input.version) throw conflict("This funnel was changed by someone else", { current_version: Number(row.version) });

    const name = input.name !== undefined ? nameSchema.parse(input.name) : row.name;
    const description = input.description !== undefined ? (input.description ? descriptionSchema.parse(input.description) : null) : row.description ?? null;
    const definition = input.definition ? normalizeDefinition(input.definition) : parseStored(row.definition_json);
    if (input.definition) await assertRefs(ctx, definition);
    const visibility = input.visibility ?? row.visibility;
    const json = stringify(definition);

    const notes: string[] = [];
    if (input.definition && json !== JSON.stringify(parseStored(row.definition_json))) notes.push("Definition edited");
    if (name !== row.name) notes.push("Renamed");
    if ((description ?? null) !== (row.description ?? null)) notes.push("Description edited");
    if (visibility !== row.visibility) notes.push(visibility === "workspace" ? "Shared with the workspace" : "Made private");
    if (notes.length === 0) return toSaved(ctx, row);
    const next = Number(row.version) + 1;
    await inTransaction(async (conn) => {
        const [res]: any = await conn.execute(
            `UPDATE funnels SET name = ?, description = ?, definition_json = ?, visibility = ?, version = ?, updated_by = ? WHERE workspace_id = ? AND id = ? AND version = ?`,
            [name, description, json, visibility, next, ctx.userId, ctx.workspaceId, id, input.version],
        );
        if (!res.affectedRows) throw conflict("This funnel was changed by someone else", { current_version: Number(row.version) });
        await insertVersion(conn, ctx, id, next, name, description, json, notes.join(", "));
    });
    return getFunnel(ctx, id);
}

/** Archives or restores a funnel the caller may edit. Both are versions in the history. */
export async function setArchived(ctx: CrmContext, id: string, archived: boolean): Promise<SavedFunnel> {
    requireWrite(ctx);
    const row = await loadVisible(ctx, id);
    if (!abilities(ctx, row).can_edit) throw new CrmError(403, "forbidden", row.visibility === "workspace" ? "Only a workspace owner or admin can archive a shared funnel" : "Only the owner can archive this funnel");
    if (!!row.archived_at === archived) return toSaved(ctx, row);
    if (!archived) await assertRoom(ctx);
    const next = Number(row.version) + 1;
    await inTransaction(async (conn) => {
        const [res]: any = await conn.execute(
            `UPDATE funnels SET archived_at = ${archived ? "current_timestamp(3)" : "NULL"}, version = ?, updated_by = ? WHERE workspace_id = ? AND id = ? AND version = ?`,
            [next, ctx.userId, ctx.workspaceId, id, row.version],
        );
        if (!res.affectedRows) throw conflict("This funnel was changed by someone else", { current_version: Number(row.version) });
        await insertVersion(conn, ctx, id, next, row.name, row.description ?? null, JSON.stringify(parseStored(row.definition_json)), archived ? "Archived" : "Restored");
    });
    // a funnel the widget shows must not stay chosen once it is archived
    if (archived) await execute(`UPDATE funnel_settings SET widget_funnel_id = NULL, updated_by = ? WHERE workspace_id = ? AND widget_funnel_id = ?`, [ctx.userId, ctx.workspaceId, id]);
    return getFunnel(ctx, id);
}

/** A private copy owned by the caller (any funnel they can see). */
export async function duplicateFunnel(ctx: CrmContext, id: string): Promise<SavedFunnel> {
    requireWrite(ctx);
    const row = await loadVisible(ctx, id);
    const base = String(row.name);
    const name = `${base.length > 72 ? base.slice(0, 72) : base} copy`;
    return createFunnel(ctx, { name, description: row.description ?? null, definition: parseStored(row.definition_json), visibility: "private" }, `Duplicated from ${base.slice(0, 60)}`);
}

export async function listVersions(ctx: CrmContext, id: string): Promise<VersionRow[]> {
    await loadVisible(ctx, id);
    const rows = (await query(
        `SELECT version, name, description, change_note, created_by, created_at FROM funnel_versions WHERE workspace_id = ? AND funnel_id = ? ORDER BY version DESC LIMIT 200`,
        [ctx.workspaceId, id],
    )) as any[];
    return rows.map((r) => ({ version: Number(r.version), name: r.name, description: r.description ?? null, change_note: r.change_note ?? null, created_by: r.created_by, created_at: iso(r.created_at) }));
}

// ---------------------------------------------------------------------------------------------- export and import

export async function exportFunnel(ctx: CrmContext, id: string): Promise<FunnelExport> {
    const f = await getFunnel(ctx, id);
    return { format: EXPORT_FORMAT, version: 1, name: f.name, description: f.description, definition: f.definition };
}

/** Creates a private funnel from an export file. Ids inside it must exist in this workspace; otherwise a plain 400 says so. */
export async function importFunnel(ctx: CrmContext, doc: unknown): Promise<SavedFunnel> {
    requireWrite(ctx);
    const parsed = exportSchema.safeParse(doc);
    if (!parsed.success) throw badRequest("This is not a funnel export", { issues: parsed.error.issues.slice(0, 10).map((i) => ({ path: i.path.join("."), message: i.message })) });
    try {
        return await createFunnel(ctx, { name: parsed.data.name, description: parsed.data.description ?? null, definition: parsed.data.definition, visibility: "private" }, "Imported from a file");
    } catch (err: any) {
        if (err instanceof CrmError && err.status === 404) {
            throw badRequest("This funnel refers to campaigns, lead sheets, tags or deal stages that are not in this workspace. Remove those rules or the scope in the file and import it again.", { code: "import_references_missing" });
        }
        throw err;
    }
}

// ---------------------------------------------------------------------------------------------- the Dashboard widget's funnel

/** The saved funnel the Dashboard widget shows, or null for the built-in outreach funnel. Only a shared, active funnel can be chosen. */
export async function getWidgetFunnelId(workspaceId: string): Promise<string | null> {
    const row = (await queryOne(`SELECT widget_funnel_id FROM funnel_settings WHERE workspace_id = ? LIMIT 1`, [workspaceId])) as any;
    return row?.widget_funnel_id ?? null;
}

export async function setWidgetFunnel(ctx: CrmContext, funnelId: string | null): Promise<{ widget_funnel_id: string | null }> {
    requireAdmin(ctx);
    if (funnelId !== null) {
        const row = await loadVisible(ctx, funnelId);
        if (row.visibility !== "workspace") throw badRequest("Share the funnel with the workspace first, so everyone who opens the Dashboard can see it");
        if (row.archived_at) throw badRequest("This funnel is archived");
    }
    await execute(
        `INSERT INTO funnel_settings (workspace_id, widget_funnel_id, updated_by) VALUES (?,?,?) ON DUPLICATE KEY UPDATE widget_funnel_id = VALUES(widget_funnel_id), updated_by = VALUES(updated_by)`,
        [ctx.workspaceId, funnelId, ctx.userId],
    );
    return { widget_funnel_id: funnelId };
}
