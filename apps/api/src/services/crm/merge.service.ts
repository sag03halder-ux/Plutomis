/**
 * Person merge (migration 39): a proposal that previews what would happen, an apply that only an owner or admin may
 * run, and an undo inside 30 days. Apply happens in one transaction and writes a merge_log row holding everything
 * needed to put things back. The merged person row stays (merged_into = survivor), so old ids keep resolving.
 *
 * Moved: identifiers, leads, deals, property values the survivor does not have, tags, entity links, activity events.
 * Kept on the survivor when both have a value: its own field values and its own property values.
 */
import { indexPerson } from "../search-sources.service.js";
import { createHash, randomUUID } from "node:crypto";
import { getPool } from "@plutomis/db";
import type { PoolConnection } from "mysql2/promise";
import { query } from "@plutomis/db";
import { CRM_LIMITS } from "../../lib/crm-properties.js";
import { CrmError, badRequest, conflict, iso, logCrmActivity, notFound, requireAdmin, type CrmContext } from "./common.js";

const FILLABLE = ["full_name", "first_name", "last_name", "headline", "location", "avatar_url", "profile_url", "company_id", "company_name", "primary_email", "owner_user_id"] as const;

async function loadPair(workspaceId: string, survivorId: string, mergedId: string, q: (sql: string, p: any[]) => Promise<any[]>) {
    if (survivorId === mergedId) throw badRequest("Pick two different people");
    const rows = await q(`SELECT * FROM people WHERE workspace_id = ? AND id IN (?, ?)`, [workspaceId, survivorId, mergedId]);
    const survivor = rows.find((r) => r.id === survivorId);
    const merged = rows.find((r) => r.id === mergedId);
    if (!survivor || !merged) throw notFound("Person");
    if (survivor.merged_into) throw conflict("The person to keep was already merged into someone else");
    if (merged.merged_into) throw conflict("That person was already merged");
    return { survivor, merged };
}

const personView = (p: any) => ({ id: p.id, full_name: p.full_name, headline: p.headline ?? null, company_name: p.company_name ?? null, primary_email: p.primary_email ?? null, owner_user_id: p.owner_user_id ?? null, avatar_url: p.avatar_url ?? null, location: p.location ?? null });

/** What a merge would do, and a token that changes when the data it was computed from changes. */
export async function proposeMerge(ctx: CrmContext, survivorId: string, mergedId: string) {
    requireAdmin(ctx);
    const q = (sql: string, p: any[]) => query(sql, p) as Promise<any[]>;
    const { survivor, merged } = await loadPair(ctx.workspaceId, survivorId, mergedId, q);
    const ws = ctx.workspaceId;
    const [idents, leads, deals, values, survivorValues, tags, links, events] = await Promise.all([
        q(`SELECT kind, value_norm FROM person_identifiers WHERE workspace_id = ? AND person_id = ?`, [ws, mergedId]),
        q(`SELECT id, campaign_id, lead_sheet_id, status FROM leads WHERE workspace_id = ? AND person_id = ? LIMIT 500`, [ws, mergedId]),
        q(`SELECT id, title FROM deals WHERE workspace_id = ? AND person_id = ? LIMIT 200`, [ws, mergedId]),
        q(`SELECT definition_id FROM property_values WHERE workspace_id = ? AND object_type = 'person' AND object_id = ?`, [ws, mergedId]),
        q(`SELECT definition_id FROM property_values WHERE workspace_id = ? AND object_type = 'person' AND object_id = ?`, [ws, survivorId]),
        q(`SELECT tag_id FROM entity_tags WHERE workspace_id = ? AND object_type = 'person' AND object_id = ?`, [ws, mergedId]),
        q(`SELECT COUNT(*) AS n FROM entity_links WHERE workspace_id = ? AND ((from_type = 'person' AND from_id = ?) OR (to_type = 'person' AND to_id = ?))`, [ws, mergedId, mergedId]),
        q(`SELECT COUNT(*) AS n FROM activity_event_entities WHERE workspace_id = ? AND entity_type = 'person' AND entity_id = ?`, [ws, mergedId]),
    ]);
    const have = new Set(survivorValues.map((v) => v.definition_id));
    const fields = FILLABLE.map((f) => {
        const keep = survivor[f] ?? null;
        const other = merged[f] ?? null;
        const result = keep === null || keep === "" ? other : keep;
        return { field: f, survivor: keep, merged: other, result, filled_from_merged: (keep === null || keep === "") && other !== null && other !== "" };
    });
    const preview = {
        survivor: personView(survivor),
        merged: personView(merged),
        fields,
        moves: {
            identifiers: idents.map((i) => ({ kind: i.kind, value: i.value_norm })),
            leads: leads.length,
            deals: deals.length,
            property_values_moved: values.filter((v) => !have.has(v.definition_id)).length,
            property_values_dropped: values.filter((v) => have.has(v.definition_id)).length,
            tags: tags.length,
            links: Number(links[0]?.n ?? 0),
            activity_events: Number(events[0]?.n ?? 0),
        },
    };
    const token = createHash("sha256").update(JSON.stringify([survivor.updated_at, merged.updated_at, preview.moves, preview.fields])).digest("hex").slice(0, 24);
    return { ...preview, token };
}

type Snapshot = {
    merged_row: Record<string, unknown>;
    survivor_before: Record<string, unknown>;
    identifier_ids: string[];
    lead_ids: string[];
    deal_ids: string[];
    moved_value_definition_ids: string[];
    dropped_values: Record<string, unknown>[];
    merged_values: Record<string, unknown>[];
    tag_ids: string[];
    links: Record<string, unknown>[];
    event_entities: Record<string, unknown>[];
};

const dt = (v: unknown) => (v instanceof Date ? v.toISOString() : v);
const plain = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, dt(v)]));

export async function applyMerge(ctx: CrmContext, survivorId: string, mergedId: string, opts: { token?: string; log?: { warn?: (...a: any[]) => void } } = {}) {
    requireAdmin(ctx);
    if (opts.token) {
        const proposal = await proposeMerge(ctx, survivorId, mergedId);
        if (proposal.token !== opts.token) throw conflict("The records changed since the preview. Review the merge again.");
    }
    const ws = ctx.workspaceId;
    const conn: PoolConnection = await getPool().getConnection();
    const q = async (sql: string, p: any[] = []) => ((await conn.query(sql, p))[0] as any[]);
    const x = async (sql: string, p: any[] = []) => ((await conn.query(sql, p))[0] as any);
    const logId = randomUUID();
    try {
        await conn.beginTransaction();
        // lock both rows so two merges cannot cross
        await q(`SELECT id FROM people WHERE workspace_id = ? AND id IN (?, ?) ORDER BY id FOR UPDATE`, [ws, survivorId, mergedId]);
        const { survivor, merged } = await loadPair(ws, survivorId, mergedId, q);
        const snap: Snapshot = {
            merged_row: plain(merged), survivor_before: plain(Object.fromEntries(FILLABLE.map((f) => [f, survivor[f] ?? null]).concat([["first_interaction_at", survivor.first_interaction_at ?? null], ["last_interaction_at", survivor.last_interaction_at ?? null]]))),
            identifier_ids: [], lead_ids: [], deal_ids: [], moved_value_definition_ids: [], dropped_values: [], merged_values: [], tag_ids: [], links: [], event_entities: [],
        };
        snap.identifier_ids = (await q(`SELECT id FROM person_identifiers WHERE workspace_id = ? AND person_id = ?`, [ws, mergedId])).map((r) => r.id);
        snap.lead_ids = (await q(`SELECT id FROM leads WHERE workspace_id = ? AND person_id = ?`, [ws, mergedId])).map((r) => r.id);
        snap.deal_ids = (await q(`SELECT id FROM deals WHERE workspace_id = ? AND person_id = ?`, [ws, mergedId])).map((r) => r.id);
        snap.merged_values = (await q(`SELECT * FROM property_values WHERE workspace_id = ? AND object_type = 'person' AND object_id = ?`, [ws, mergedId])).map(plain);
        const have = new Set((await q(`SELECT definition_id FROM property_values WHERE workspace_id = ? AND object_type = 'person' AND object_id = ?`, [ws, survivorId])).map((r) => r.definition_id));
        snap.moved_value_definition_ids = snap.merged_values.filter((v) => !have.has(v.definition_id as string)).map((v) => v.definition_id as string);
        snap.dropped_values = snap.merged_values.filter((v) => have.has(v.definition_id as string));
        snap.tag_ids = (await q(`SELECT tag_id FROM entity_tags WHERE workspace_id = ? AND object_type = 'person' AND object_id = ?`, [ws, mergedId])).map((r) => r.tag_id);
        snap.links = (await q(`SELECT * FROM entity_links WHERE workspace_id = ? AND ((from_type = 'person' AND from_id = ?) OR (to_type = 'person' AND to_id = ?))`, [ws, mergedId, mergedId])).map(plain);
        snap.event_entities = (await q(`SELECT * FROM activity_event_entities WHERE workspace_id = ? AND entity_type = 'person' AND entity_id = ?`, [ws, mergedId])).map(plain);
        // remember which rewritten copies already existed on the survivor, so undo removes only the ones the merge created
        for (const l of snap.links as any[]) {
            const fromId = l.from_type === "person" && l.from_id === mergedId ? survivorId : l.from_id;
            const toId = l.to_type === "person" && l.to_id === mergedId ? survivorId : l.to_id;
            const hit = await q(`SELECT 1 FROM entity_links WHERE workspace_id = ? AND from_type = ? AND from_id = ? AND to_type = ? AND to_id = ? AND kind = ? LIMIT 1`, [ws, l.from_type, fromId, l.to_type, toId, l.kind]);
            l.rewritten = { from_id: fromId, to_id: toId, existed: hit.length > 0 };
        }
        for (const e of snap.event_entities as any[]) {
            const hit = await q(`SELECT 1 FROM activity_event_entities WHERE workspace_id = ? AND event_id = ? AND entity_type = 'person' AND entity_id = ? LIMIT 1`, [ws, e.event_id, survivorId]);
            e.survivor_had = hit.length > 0;
        }

        await x(`UPDATE person_identifiers SET person_id = ? WHERE workspace_id = ? AND person_id = ?`, [survivorId, ws, mergedId]);
        await x(`UPDATE leads SET person_id = ? WHERE workspace_id = ? AND person_id = ?`, [survivorId, ws, mergedId]);
        await x(`UPDATE deals SET person_id = ? WHERE workspace_id = ? AND person_id = ?`, [survivorId, ws, mergedId]);
        // property values: the survivor's own win; the merged person's remaining ones move over
        await x(`DELETE FROM property_values WHERE workspace_id = ? AND object_type = 'person' AND object_id = ? AND definition_id IN (SELECT definition_id FROM (SELECT definition_id FROM property_values WHERE workspace_id = ? AND object_type = 'person' AND object_id = ?) t)`, [ws, mergedId, ws, survivorId]);
        await x(`UPDATE property_values SET object_id = ? WHERE workspace_id = ? AND object_type = 'person' AND object_id = ?`, [survivorId, ws, mergedId]);
        await x(`INSERT IGNORE INTO entity_tags (workspace_id, tag_id, object_type, object_id) SELECT workspace_id, tag_id, object_type, ? FROM entity_tags WHERE workspace_id = ? AND object_type = 'person' AND object_id = ?`, [survivorId, ws, mergedId]);
        await x(`DELETE FROM entity_tags WHERE workspace_id = ? AND object_type = 'person' AND object_id = ?`, [ws, mergedId]);
        await x(`UPDATE IGNORE entity_links SET from_id = ? WHERE workspace_id = ? AND from_type = 'person' AND from_id = ?`, [survivorId, ws, mergedId]);
        await x(`UPDATE IGNORE entity_links SET to_id = ? WHERE workspace_id = ? AND to_type = 'person' AND to_id = ?`, [survivorId, ws, mergedId]);
        await x(`DELETE FROM entity_links WHERE workspace_id = ? AND ((from_type = 'person' AND from_id = ?) OR (to_type = 'person' AND to_id = ?) OR (from_type = 'person' AND to_type = 'person' AND from_id = to_id))`, [ws, mergedId, mergedId]);
        await x(`DELETE FROM entity_links WHERE workspace_id = ? AND from_type = to_type AND from_id = to_id`, [ws]);
        await x(`UPDATE IGNORE activity_event_entities SET entity_id = ? WHERE workspace_id = ? AND entity_type = 'person' AND entity_id = ?`, [survivorId, ws, mergedId]);
        await x(`DELETE FROM activity_event_entities WHERE workspace_id = ? AND entity_type = 'person' AND entity_id = ?`, [ws, mergedId]);
        // fields: fill what the survivor lacks, widen the interaction window
        const fill = FILLABLE.map((f) => `${f} = IF(${f} IS NULL OR ${f} = '', ?, ${f})`).join(", ");
        await x(
            `UPDATE people SET ${fill},
          first_interaction_at = LEAST(COALESCE(first_interaction_at, ?), COALESCE(?, first_interaction_at, ?)),
          last_interaction_at = GREATEST(COALESCE(last_interaction_at, ?), COALESCE(?, last_interaction_at, ?))
         WHERE id = ? AND workspace_id = ?`,
            [...FILLABLE.map((f) => merged[f] ?? null), merged.first_interaction_at ?? survivor.first_interaction_at, merged.first_interaction_at, merged.first_interaction_at ?? survivor.first_interaction_at,
                merged.last_interaction_at ?? survivor.last_interaction_at, merged.last_interaction_at, merged.last_interaction_at ?? survivor.last_interaction_at, survivorId, ws],
        );
        await x(`UPDATE people SET merged_into = ?, hidden = 0 WHERE id = ? AND workspace_id = ?`, [survivorId, mergedId, ws]);
        await x(
            `INSERT INTO merge_log (id, workspace_id, object_type, survivor_id, merged_id, performed_by, snapshot_json, expires_at) VALUES (?, ?, 'person', ?, ?, ?, ?, ?)`,
            [logId, ws, survivorId, mergedId, ctx.userId, JSON.stringify(snap), new Date(Date.now() + CRM_LIMITS.mergeUndoDays * 86_400_000)],
        );
        await conn.commit();
    } catch (err) {
        await conn.rollback().catch(() => undefined);
        throw err;
    } finally {
        conn.release();
    }
    await logCrmActivity(ctx, { type: "person", id: survivorId }, "merged", { merged_id: mergedId, merge_id: logId }, { log: opts.log });
    await indexPerson(ws, survivorId, opts.log);
    await indexPerson(ws, mergedId, opts.log); // merged: hidden from search
    return { merge_id: logId, survivor_id: survivorId, merged_id: mergedId, undo_until: new Date(Date.now() + CRM_LIMITS.mergeUndoDays * 86_400_000).toISOString() };
}

export async function listMerges(ctx: CrmContext, personId?: string) {
    requireAdmin(ctx);
    const rows = (await query(
        `SELECT id, survivor_id, merged_id, performed_by, created_at, expires_at, undone_at FROM merge_log WHERE workspace_id = ?${personId ? " AND (survivor_id = ? OR merged_id = ?)" : ""} ORDER BY created_at DESC LIMIT 100`,
        personId ? [ctx.workspaceId, personId, personId] : [ctx.workspaceId],
    )) as any[];
    return rows.map((r) => ({ id: r.id, survivor_id: r.survivor_id, merged_id: r.merged_id, performed_by: r.performed_by, created_at: iso(r.created_at), expires_at: iso(r.expires_at), undone_at: iso(r.undone_at), can_undo: !r.undone_at && new Date(r.expires_at) > new Date() }));
}

/** Puts back what the snapshot recorded. Only items still pointing at the survivor and recorded in the snapshot move back. */
export async function undoMerge(ctx: CrmContext, mergeId: string, log?: { warn?: (...a: any[]) => void }) {
    requireAdmin(ctx);
    const ws = ctx.workspaceId;
    const conn: PoolConnection = await getPool().getConnection();
    const q = async (sql: string, p: any[] = []) => ((await conn.query(sql, p))[0] as any[]);
    const x = async (sql: string, p: any[] = []) => ((await conn.query(sql, p))[0] as any);
    let survivorId = "";
    let mergedId = "";
    try {
        await conn.beginTransaction();
        const rows = await q(`SELECT * FROM merge_log WHERE id = ? AND workspace_id = ? FOR UPDATE`, [mergeId, ws]);
        if (rows.length === 0) throw notFound("Merge");
        const row = rows[0];
        if (row.undone_at) throw conflict("This merge was already undone");
        if (new Date(row.expires_at) < new Date()) throw new CrmError(410, "expired", "The undo window for this merge has passed");
        survivorId = row.survivor_id;
        mergedId = row.merged_id;
        const snap = JSON.parse(row.snapshot_json) as Snapshot;
        const inList = (n: number) => Array(n).fill("?").join(",");
        if (snap.identifier_ids.length) await x(`UPDATE person_identifiers SET person_id = ? WHERE workspace_id = ? AND person_id = ? AND id IN (${inList(snap.identifier_ids.length)})`, [mergedId, ws, survivorId, ...snap.identifier_ids]);
        if (snap.lead_ids.length) await x(`UPDATE leads SET person_id = ? WHERE workspace_id = ? AND person_id = ? AND id IN (${inList(snap.lead_ids.length)})`, [mergedId, ws, survivorId, ...snap.lead_ids]);
        if (snap.deal_ids.length) await x(`UPDATE deals SET person_id = ? WHERE workspace_id = ? AND person_id = ? AND id IN (${inList(snap.deal_ids.length)})`, [mergedId, ws, survivorId, ...snap.deal_ids]);
        if (snap.moved_value_definition_ids.length) await x(`UPDATE property_values SET object_id = ? WHERE workspace_id = ? AND object_type = 'person' AND object_id = ? AND definition_id IN (${inList(snap.moved_value_definition_ids.length)})`, [mergedId, ws, survivorId, ...snap.moved_value_definition_ids]);
        for (const v of snap.dropped_values) {
            await x(
                `INSERT IGNORE INTO property_values (workspace_id, object_type, object_id, definition_id, value_text, value_num, value_date, value_bool, value_json, updated_by_type, updated_by_id) VALUES (?, 'person', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [ws, mergedId, v.definition_id, v.value_text ?? null, v.value_num ?? null, v.value_date ? String(v.value_date).slice(0, 10) : null, v.value_bool ?? null, v.value_json ?? null, v.updated_by_type ?? "user", v.updated_by_id ?? null],
            );
        }
        // tags: the merged person gets its tags back; the survivor keeps the union (it may have had some of them itself)
        for (const t of snap.tag_ids) await x(`INSERT IGNORE INTO entity_tags (workspace_id, tag_id, object_type, object_id) VALUES (?, ?, 'person', ?)`, [ws, t, mergedId]);
        for (const l of snap.links as any[]) {
            if (l.rewritten && !l.rewritten.existed) {
                await x(`DELETE FROM entity_links WHERE workspace_id = ? AND from_type = ? AND from_id = ? AND to_type = ? AND to_id = ? AND kind = ?`, [ws, l.from_type, l.rewritten.from_id, l.to_type, l.rewritten.to_id, l.kind]);
            }
            await x(
                `INSERT IGNORE INTO entity_links (id, workspace_id, from_type, from_id, to_type, to_id, kind, source_ref, created_by_type, created_by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [l.id, ws, l.from_type, l.from_id, l.to_type, l.to_id, l.kind, l.source_ref ?? null, l.created_by_type, l.created_by_id ?? null, new Date(l.created_at)],
            );
        }
        for (const e of snap.event_entities as any[]) {
            if (!e.survivor_had) await x(`DELETE FROM activity_event_entities WHERE workspace_id = ? AND event_id = ? AND entity_type = 'person' AND entity_id = ?`, [ws, e.event_id, survivorId]);
            await x(`INSERT IGNORE INTO activity_event_entities (event_id, workspace_id, entity_type, entity_id) VALUES (?, ?, 'person', ?)`, [e.event_id, ws, mergedId]);
        }
        // survivor fields back to what they were before the merge
        const before = snap.survivor_before as Record<string, any>;
        const cols = Object.keys(before);
        await x(`UPDATE people SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ? AND workspace_id = ?`, [...cols.map((c) => (before[c] && /_at$/.test(c) ? new Date(before[c]) : before[c] ?? null)), survivorId, ws]);
        await x(`UPDATE people SET merged_into = NULL WHERE id = ? AND workspace_id = ?`, [mergedId, ws]);
        await x(`UPDATE merge_log SET undone_at = ?, undone_by = ? WHERE id = ? AND workspace_id = ?`, [new Date(), ctx.userId, mergeId, ws]);
        await conn.commit();
    } catch (err) {
        await conn.rollback().catch(() => undefined);
        throw err;
    } finally {
        conn.release();
    }
    await logCrmActivity(ctx, { type: "person", id: survivorId }, "updated", { merge_undone: mergeId, restored_id: mergedId }, { log });
    await indexPerson(ws, survivorId, log);
    await indexPerson(ws, mergedId, log);
    return { merge_id: mergeId, survivor_id: survivorId, restored_id: mergedId };
}
