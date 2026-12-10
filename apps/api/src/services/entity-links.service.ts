/**
 * entity_links: one table for "this object points at that object" (migration 35).
 *
 * Every function takes the verified workspace_id, rejects ids that are not in that workspace (see
 * lib/entity-resolvers.ts) and scopes every statement by workspace_id. Nothing here notifies or contacts anyone:
 * a link is a pointer, never a grant and never an outbound action.
 */
import { execute, query } from "@plutomis/db";
import { ENTITY_LINK_KINDS, isEntityType, type EntityLinkKind } from "@plutomis/shared-constants";
import { assertEntitiesInWorkspace, EntityRefError, type EntityRef } from "../lib/entity-resolvers.js";
import { randomUUID } from "node:crypto";

export type LinkActor = { type: "user" | "agent" | "system"; id?: string | null };
export type LinkInput = {
    workspace_id: string;
    from: EntityRef;
    to: EntityRef;
    kind: EntityLinkKind;
    source_ref?: string | null;
    actor?: LinkActor;
};

const MAX_MENTIONS = 200;

function checkKind(kind: unknown): asserts kind is EntityLinkKind {
    if (!(ENTITY_LINK_KINDS as readonly string[]).includes(kind as string)) {
        throw new EntityRefError("invalid_entity", `Unknown link kind: ${String(kind)}`);
    }
}

function actorOf(actor?: LinkActor): [string, string | null] {
    return [actor?.type ?? "system", actor?.id ?? null];
}

const same = (a: EntityRef, b: EntityRef) => a.type === b.type && a.id === b.id;

/** Create a link. Idempotent: linking twice keeps one row. Returns whether a row was created. */
export async function linkEntities(_db: unknown, input: LinkInput, _log?: unknown): Promise<{ created: boolean }> {
    checkKind(input.kind);
    if (same(input.from, input.to)) throw new EntityRefError("invalid_entity", "An object cannot link to itself");
    await assertEntitiesInWorkspace(input.workspace_id, [input.from, input.to]);
    const [actorType, actorId] = actorOf(input.actor);
    const result = await execute(
        `INSERT IGNORE INTO entity_links
       (id, workspace_id, from_type, from_id, to_type, to_id, kind, source_ref, created_by_type, created_by_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [randomUUID(), input.workspace_id, input.from.type, input.from.id, input.to.type, input.to.id, input.kind, input.source_ref ?? null, actorType, actorId],
    );
    return { created: (result.affectedRows ?? 0) > 0 };
}

/** Remove one link. Returns how many rows were removed (0 or 1). Needs no existence check: it only deletes in the workspace. */
export async function unlinkEntities(
    _db: unknown,
    input: { workspace_id: string; from: EntityRef; to: EntityRef; kind: EntityLinkKind },
    _log?: unknown,
): Promise<{ removed: number }> {
    checkKind(input.kind);
    if (!input.workspace_id) throw new EntityRefError("invalid_entity", "workspace_id is required");
    if (!isEntityType(input.from?.type) || !isEntityType(input.to?.type)) throw new EntityRefError("invalid_entity", "Unknown entity type");
    const result = await execute(
        `DELETE FROM entity_links
       WHERE workspace_id = ? AND from_type = ? AND from_id = ? AND to_type = ? AND to_id = ? AND kind = ?`,
        [input.workspace_id, input.from.type, input.from.id, input.to.type, input.to.id, input.kind],
    );
    return { removed: result.affectedRows ?? 0 };
}

/**
 * Make the set of mention links out of `from` equal to `refs` (the references found in its saved text; see
 * uniqueRefs in @plutomis/shared-constants). New ones are added first, then stale ones removed, so the set is
 * never momentarily empty. Other kinds of links from the same object are untouched. Self references are ignored.
 * Every ref is verified before anything is written.
 */
export async function replaceMentions(
    _db: unknown,
    input: { workspace_id: string; from: EntityRef; refs: EntityRef[]; actor?: LinkActor; source_ref?: string | null },
    _log?: unknown,
): Promise<{ added: number; removed: number; total: number }> {
    const wanted = new Map<string, EntityRef>();
    for (const ref of input.refs ?? []) {
        if (same(ref, input.from)) continue;
        wanted.set(`${ref.type}/${ref.id}`, { type: ref.type, id: ref.id });
    }
    if (wanted.size > MAX_MENTIONS) throw new EntityRefError("invalid_entity", `Too many references (limit ${MAX_MENTIONS})`);
    await assertEntitiesInWorkspace(input.workspace_id, [input.from, ...wanted.values()]);

    const existing = (await query(
        `SELECT to_type, to_id FROM entity_links WHERE workspace_id = ? AND from_type = ? AND from_id = ? AND kind = 'mention'`,
        [input.workspace_id, input.from.type, input.from.id],
    )) as { to_type: string; to_id: string }[];
    const have = new Set(existing.map((r) => `${r.to_type}/${r.to_id}`));

    const [actorType, actorId] = actorOf(input.actor);
    let added = 0;
    for (const [key, ref] of wanted) {
        if (have.has(key)) continue;
        const result = await execute(
            `INSERT IGNORE INTO entity_links
         (id, workspace_id, from_type, from_id, to_type, to_id, kind, source_ref, created_by_type, created_by_id)
         VALUES (?, ?, ?, ?, ?, ?, 'mention', ?, ?, ?)`,
            [randomUUID(), input.workspace_id, input.from.type, input.from.id, ref.type, ref.id, input.source_ref ?? null, actorType, actorId],
        );
        added += result.affectedRows ?? 0;
    }
    let removed = 0;
    for (const row of existing) {
        if (wanted.has(`${row.to_type}/${row.to_id}`)) continue;
        const result = await execute(
            `DELETE FROM entity_links
         WHERE workspace_id = ? AND from_type = ? AND from_id = ? AND to_type = ? AND to_id = ? AND kind = 'mention'`,
            [input.workspace_id, input.from.type, input.from.id, row.to_type, row.to_id],
        );
        removed += result.affectedRows ?? 0;
    }
    return { added, removed, total: wanted.size };
}

export type Backlink = { from_type: string; from_id: string; kind: EntityLinkKind; source_ref: string | null; created_at: string };

/** Objects that link to `to`, newest first. Ids only: callers resolve labels in the viewer's workspace. */
export async function listBacklinks(
    _db: unknown,
    input: { workspace_id: string; to: EntityRef; kind?: EntityLinkKind; limit?: number },
    _log?: unknown,
): Promise<Backlink[]> {
    if (!input.workspace_id) throw new EntityRefError("invalid_entity", "workspace_id is required");
    if (!isEntityType(input.to?.type)) throw new EntityRefError("invalid_entity", "Unknown entity type");
    const params: (string | number)[] = [input.workspace_id, input.to.type, input.to.id];
    let kindSql = "";
    if (input.kind !== undefined) {
        checkKind(input.kind);
        kindSql = " AND kind = ?";
        params.push(input.kind);
    }
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200);
    params.push(limit);
    return (await query(
        `SELECT from_type, from_id, kind, source_ref, created_at FROM entity_links
       WHERE workspace_id = ? AND to_type = ? AND to_id = ?${kindSql}
       ORDER BY created_at DESC, id DESC LIMIT ?`,
        params,
    )) as Backlink[];
}
