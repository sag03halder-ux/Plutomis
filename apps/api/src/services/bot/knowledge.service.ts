/**
 * Bot knowledge (stage B1a): which sources a bot config may use, and the editable items (FAQ, product facts, pricing,
 * objections).
 *
 * Opt-in: nothing is visible to the bot until a member attaches it here. Each source is `shareable` (may be said to a
 * lead) or `internal` (guides behaviour, never quoted); an unclassified source counts as internal.
 *
 * Hard rules, enforced here and again at retrieval time:
 *  - every id is looked up inside the workspace; a foreign and a missing id are the same 404;
 *  - a file that came from a lead (source email or linkedin_chat, or a lead_id) is never eligible (422);
 *  - private docs and docs the owner hid from AI (agent_visible = 0) are not eligible;
 *  - an item's classification lives on its source row only, so there is one truth.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { CLASSIFICATIONS, ITEM_KINDS, SOURCE_TYPES, type Classification, type EffectiveSource, type ItemKind, type SourceRow, type SourceType } from "../../lib/bot-config.js";
import { sopBucketId, workspaceOwnsStorageObject } from "../../lib/storage-objects.js";
import { BotError, invalid, notFound } from "./errors.js";
import { getConfigRow, createConfigRow, requireCampaign, type BotCtx, type ConfigRef, type ConfigRow } from "./config-store.js";
import { defaultWorkspaceSettings, emptySettings } from "../../lib/bot-config.js";
import { assertCanEdit } from "./roles.js";

export const MAX_SOURCES_PER_CONFIG = 200;
export const MAX_ITEMS_PER_SCOPE = 500;
/** Files received from leads (LinkedIn chat, email) are never bot knowledge. */
export const LEAD_FILE_SOURCES = ["email", "linkedin_chat"] as const;
/** Eligible Files rows: uploaded by a member or written by the agent. SOP-source files are attached as sop_document instead. */
export const ELIGIBLE_FILE_SOURCES = ["upload", "agent"] as const;

const isItemType = (t: string): t is ItemKind => (ITEM_KINDS as readonly string[]).includes(t);
const mark = (n: number) => Array(n).fill("?").join(",");

export async function loadConfigSources(workspaceId: string, configId: string): Promise<SourceRow[]> {
    const rows = (await query(
        `SELECT source_type, source_id, classification, enabled FROM bot_knowledge_sources WHERE workspace_id = ? AND config_id = ? LIMIT ${MAX_SOURCES_PER_CONFIG + 100}`,
        [workspaceId, configId],
    )) as any[];
    return rows.map((r) => ({ source_type: r.source_type, source_id: String(r.source_id), classification: r.classification ?? null, enabled: Boolean(r.enabled) }));
}

// ---------------------------------------------------------------------------
// Titles
// ---------------------------------------------------------------------------

export type SourceInfo = {
    title: string;
    /** false when the source no longer exists or stopped being eligible (deleted doc, hidden doc, lead file) */
    available: boolean;
    detail?: string | null;
    quote_allowed?: boolean;
};

/** Titles and availability of sources, grouped by type so each type is one query. Anything not found is `available: false`. */
export async function sourceInfo(workspaceId: string, refs: { source_type: SourceType; source_id: string }[]): Promise<Map<string, SourceInfo>> {
    const out = new Map<string, SourceInfo>();
    const ids = (type: SourceType) => [...new Set(refs.filter((r) => r.source_type === type).map((r) => r.source_id))];
    const key = (type: string, id: string) => `${type}:${id}`;

    const sop = ids("sop_document");
    if (sop.length > 0) {
        const owned = (await query(`SELECT file_id FROM storage_objects WHERE workspace_id = ? AND bucket_id = ? AND file_id IN (${mark(sop.length)})`, [workspaceId, sopBucketId(), ...sop])) as any[];
        const ownedSet = new Set(owned.map((r) => String(r.file_id)));
        const names = (await query(`SELECT storage_key, name FROM files WHERE workspace_id = ? AND source = 'sop' AND deleted_at IS NULL AND storage_key IN (${mark(sop.length)})`, [workspaceId, ...sop.map((id) => `${sopBucketId()}/${id}`)])) as any[];
        const chunkNames = (await query(`SELECT document_id, MAX(document_name) AS name, COUNT(*) AS chunks FROM sop_chunks WHERE workspace_id = ? AND document_id IN (${mark(sop.length)}) GROUP BY document_id`, [workspaceId, ...sop])) as any[];
        const nameByKey = new Map(names.map((r) => [String(r.storage_key).split("/").slice(1).join("/"), String(r.name)]));
        const chunkBy = new Map(chunkNames.map((r) => [String(r.document_id), r]));
        for (const id of sop) {
            const chunks = chunkBy.get(id);
            out.set(key("sop_document", id), {
                title: nameByKey.get(id) ?? (chunks?.name ? String(chunks.name) : id),
                available: ownedSet.has(id),
                detail: chunks ? `${Number(chunks.chunks)} chunks indexed` : "Not indexed yet",
            });
        }
    }
    const docs = ids("doc");
    if (docs.length > 0) {
        const rows = (await query(
            `SELECT id, title FROM docs WHERE workspace_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND visibility = 'workspace' AND agent_visible = 1 AND id IN (${mark(docs.length)})`,
            [workspaceId, ...docs],
        )) as any[];
        const by = new Map(rows.map((r) => [String(r.id), String(r.title || "Untitled")]));
        for (const id of docs) out.set(key("doc", id), { title: by.get(id) ?? "Unavailable doc", available: by.has(id) });
    }
    const files = ids("file");
    if (files.length > 0) {
        const rows = (await query(
            `SELECT id, name, extracted_text_status FROM files
              WHERE workspace_id = ? AND deleted_at IS NULL AND lead_id IS NULL AND source IN (${mark(ELIGIBLE_FILE_SOURCES.length)}) AND id IN (${mark(files.length)})`,
            [workspaceId, ...ELIGIBLE_FILE_SOURCES, ...files],
        )) as any[];
        const by = new Map(rows.map((r) => [String(r.id), r]));
        for (const id of files) {
            const r = by.get(id);
            out.set(key("file", id), { title: r ? String(r.name) : "Unavailable file", available: Boolean(r), detail: r && r.extracted_text_status !== "done" ? `Text ${r.extracted_text_status}` : null });
        }
    }
    const items = refs.filter((r) => isItemType(r.source_type)).map((r) => r.source_id);
    if (items.length > 0) {
        const uniq = [...new Set(items)];
        const rows = (await query(`SELECT id, kind, title, quote_allowed FROM bot_knowledge_items WHERE workspace_id = ? AND id IN (${mark(uniq.length)})`, [workspaceId, ...uniq])) as any[];
        const by = new Map(rows.map((r) => [String(r.id), r]));
        for (const ref of refs.filter((r) => isItemType(r.source_type))) {
            const r = by.get(ref.source_id);
            out.set(key(ref.source_type, ref.source_id), { title: r ? String(r.title) : "Deleted item", available: Boolean(r) && r.kind === ref.source_type, quote_allowed: r ? Boolean(r.quote_allowed) : undefined });
        }
    }
    return out;
}

export async function describeSources(workspaceId: string, sources: EffectiveSource[]) {
    const info = await sourceInfo(workspaceId, sources);
    return sources.map((s) => {
        const i = info.get(`${s.source_type}:${s.source_id}`);
        return { ...s, title: i?.title ?? s.source_id, available: i?.available ?? false, detail: i?.detail ?? null, quote_allowed: i?.quote_allowed };
    });
}

// ---------------------------------------------------------------------------
// Source rows
// ---------------------------------------------------------------------------

const refOf = (campaignId: string | null): ConfigRef => (campaignId ? { scope: "campaign", campaignId } : { scope: "workspace", campaignId: null });

/** Role and tenancy checks that come before anything is written (a refused request must not create a config row). */
async function precheck(ctx: BotCtx, campaignId: string | null): Promise<void> {
    assertCanEdit(ctx, refOf(campaignId));
    if (campaignId) await requireCampaign(ctx.workspaceId, campaignId);
}

/** The config row sources hang on; a campaign gets its row (inheriting everything) the first time something is attached. */
async function configForWrite(ctx: BotCtx, campaignId: string | null): Promise<ConfigRow> {
    await precheck(ctx, campaignId);
    const ref = refOf(campaignId);
    const existing = await getConfigRow(ctx.workspaceId, ref);
    if (existing) return existing;
    return createConfigRow(ctx, ref, campaignId ? emptySettings() : defaultWorkspaceSettings());
}

/** The existing config row, for changes to something that must already exist (no row is created). */
async function existingConfig(ctx: BotCtx, campaignId: string | null, what: string): Promise<ConfigRow> {
    await precheck(ctx, campaignId);
    const row = await getConfigRow(ctx.workspaceId, refOf(campaignId));
    if (!row) throw notFound(what);
    return row;
}

export type SourceView = {
    id: string;
    source_type: SourceType;
    source_id: string;
    classification: Classification | null;
    enabled: boolean;
    title: string;
    available: boolean;
    detail: string | null;
    quote_allowed?: boolean;
    attached_by: string | null;
    created_at: string | null;
};

export async function listSources(ctx: BotCtx, campaignId: string | null): Promise<{ config_id: string | null; sources: SourceView[] }> {
    if (campaignId) await requireCampaign(ctx.workspaceId, campaignId);
    const row = await getConfigRow(ctx.workspaceId, refOf(campaignId));
    if (!row) return { config_id: null, sources: [] };
    const rows = (await query(
        `SELECT id, source_type, source_id, classification, enabled, attached_by, created_at FROM bot_knowledge_sources
          WHERE workspace_id = ? AND config_id = ? ORDER BY created_at ASC, id ASC LIMIT ${MAX_SOURCES_PER_CONFIG + 100}`,
        [ctx.workspaceId, row.id],
    )) as any[];
    const info = await sourceInfo(ctx.workspaceId, rows.map((r) => ({ source_type: r.source_type, source_id: String(r.source_id) })));
    return {
        config_id: row.id,
        sources: rows.map((r) => {
            const i = info.get(`${r.source_type}:${r.source_id}`);
            return {
                id: r.id, source_type: r.source_type, source_id: String(r.source_id), classification: r.classification ?? null, enabled: Boolean(r.enabled),
                title: i?.title ?? String(r.source_id), available: i?.available ?? false, detail: i?.detail ?? null, quote_allowed: i?.quote_allowed,
                attached_by: r.attached_by ?? null, created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
            };
        }),
    };
}

/**
 * Proves the source exists in the workspace and may be bot knowledge. Foreign and missing are the same 404; a file that
 * came from a lead is a clear 422 because it is in the workspace but never eligible.
 */
export async function assertSourceEligible(workspaceId: string, type: SourceType, id: string, campaignId: string | null): Promise<void> {
    if (type === "sop_document") {
        if (!(await workspaceOwnsStorageObject(sopBucketId(), id, workspaceId))) throw notFound("Document");
        return;
    }
    if (type === "doc") {
        const row = await queryOne<any>("SELECT visibility, agent_visible FROM docs WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL AND archived_at IS NULL LIMIT 1", [id, workspaceId]);
        if (!row) throw notFound("Doc");
        if (row.visibility !== "workspace") throw new BotError(422, "not_eligible", "Private docs cannot be bot knowledge. Make the doc visible to the workspace first.");
        if (!row.agent_visible) throw new BotError(422, "not_eligible", "This doc is hidden from AI. Allow AI access in the doc settings first.");
        return;
    }
    if (type === "file") {
        const row = await queryOne<any>("SELECT source, lead_id FROM files WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL LIMIT 1", [id, workspaceId]);
        if (!row) throw notFound("File");
        if (row.lead_id || (LEAD_FILE_SOURCES as readonly string[]).includes(row.source))
            throw new BotError(422, "not_eligible", "Files received from leads can never be bot knowledge.");
        if (!(ELIGIBLE_FILE_SOURCES as readonly string[]).includes(row.source)) throw new BotError(422, "not_eligible", "Attach SOP documents from the SOP list, not from Files.");
        return;
    }
    const item = await queryOne<any>("SELECT kind, scope, campaign_id FROM bot_knowledge_items WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspaceId]);
    if (!item || item.kind !== type) throw notFound("Knowledge item");
    // A campaign's own item belongs to that campaign only; workspace items can be attached to any campaign (restrict mode).
    if (item.scope === "campaign" && item.campaign_id !== campaignId) throw notFound("Knowledge item");
}

export async function attachSource(
    ctx: BotCtx,
    campaignId: string | null,
    input: { source_type: SourceType; source_id: string; classification?: Classification | null; enabled?: boolean },
): Promise<SourceView> {
    if (!(SOURCE_TYPES as readonly string[]).includes(input.source_type)) throw invalid("source_type", "source_type is not a known source type");
    await precheck(ctx, campaignId);
    await assertSourceEligible(ctx.workspaceId, input.source_type, input.source_id, campaignId);
    const row = await configForWrite(ctx, campaignId);
    const count = (await queryOne<any>("SELECT COUNT(*) AS n FROM bot_knowledge_sources WHERE workspace_id = ? AND config_id = ?", [ctx.workspaceId, row.id])) as any;
    if (Number(count?.n ?? 0) >= MAX_SOURCES_PER_CONFIG) throw invalid("source_id", `A bot can have at most ${MAX_SOURCES_PER_CONFIG} knowledge sources`);
    await execute(
        `INSERT INTO bot_knowledge_sources (id, workspace_id, config_id, source_type, source_id, classification, enabled, attached_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), classification = COALESCE(VALUES(classification), classification)`,
        [randomUUID(), ctx.workspaceId, row.id, input.source_type, input.source_id, input.classification ?? null, input.enabled === false ? 0 : 1, ctx.userId],
    );
    const { sources } = await listSources(ctx, campaignId);
    return sources.find((s) => s.source_type === input.source_type && s.source_id === input.source_id)!;
}

async function sourceRow(ctx: BotCtx, campaignId: string | null, sourceRowId: string): Promise<{ cfg: ConfigRow; row: any }> {
    const cfg = await existingConfig(ctx, campaignId, "Knowledge source");
    const row = await queryOne<any>("SELECT * FROM bot_knowledge_sources WHERE id = ? AND workspace_id = ? AND config_id = ? LIMIT 1", [sourceRowId, ctx.workspaceId, cfg.id]);
    if (!row) throw notFound("Knowledge source");
    return { cfg, row };
}

export async function updateSource(ctx: BotCtx, campaignId: string | null, sourceRowId: string, patch: { classification?: Classification | null; enabled?: boolean }): Promise<SourceView> {
    const { row } = await sourceRow(ctx, campaignId, sourceRowId);
    if (patch.classification !== undefined && patch.classification !== null && !(CLASSIFICATIONS as readonly string[]).includes(patch.classification)) throw invalid("classification", "classification must be shareable or internal");
    const sets: string[] = [];
    const params: any[] = [];
    if (patch.classification !== undefined) { sets.push("classification = ?"); params.push(patch.classification); }
    if (patch.enabled !== undefined) { sets.push("enabled = ?"); params.push(patch.enabled ? 1 : 0); }
    if (sets.length > 0) await execute(`UPDATE bot_knowledge_sources SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, [...params, row.id, ctx.workspaceId]);
    const { sources } = await listSources(ctx, campaignId);
    return sources.find((s) => s.id === sourceRowId)!;
}

export async function detachSource(ctx: BotCtx, campaignId: string | null, sourceRowId: string): Promise<void> {
    const { row } = await sourceRow(ctx, campaignId, sourceRowId);
    // An item's source row goes with the item (deleteItem); detaching it here only removes it from this config.
    await execute("DELETE FROM bot_knowledge_sources WHERE id = ? AND workspace_id = ?", [row.id, ctx.workspaceId]);
}

/**
 * Sources a member can still attach to this bot: SOP documents, workspace-visible Docs and eligible Files, with a flag for
 * those already attached. `type` narrows to one kind, `q` filters by title.
 */
export async function listAttachable(ctx: BotCtx, campaignId: string | null, input: { type?: "sop_document" | "doc" | "file"; q?: string; limit?: number }) {
    if (campaignId) await requireCampaign(ctx.workspaceId, campaignId);
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
    const like = input.q ? `%${input.q.replace(/[\\%_]/g, (c) => "\\" + c)}%` : null;
    const cfg = await getConfigRow(ctx.workspaceId, refOf(campaignId));
    const attached = new Set(cfg ? (await loadConfigSources(ctx.workspaceId, cfg.id)).map((s) => `${s.source_type}:${s.source_id}`) : []);
    const out: { source_type: string; source_id: string; title: string; detail: string | null; attached: boolean }[] = [];

    if (!input.type || input.type === "sop_document") {
        const rows = (await query(
            `SELECT so.file_id, COALESCE(f.name, c.name) AS name, c.chunks
               FROM storage_objects so
               LEFT JOIN files f ON f.workspace_id = so.workspace_id AND f.source = 'sop' AND f.deleted_at IS NULL AND f.storage_key = CONCAT(so.bucket_id, '/', so.file_id)
               LEFT JOIN (SELECT document_id, MAX(document_name) AS name, COUNT(*) AS chunks FROM sop_chunks WHERE workspace_id = ? GROUP BY document_id) c ON c.document_id = so.file_id
              WHERE so.workspace_id = ? AND so.bucket_id = ? ${like ? "AND COALESCE(f.name, c.name, so.file_id) LIKE ?" : ""}
              ORDER BY so.created_at DESC LIMIT ${limit}`,
            [ctx.workspaceId, ctx.workspaceId, sopBucketId(), ...(like ? [like] : [])],
        )) as any[];
        for (const r of rows) out.push({ source_type: "sop_document", source_id: String(r.file_id), title: String(r.name ?? r.file_id), detail: r.chunks ? `${Number(r.chunks)} chunks indexed` : "Not indexed yet", attached: attached.has(`sop_document:${r.file_id}`) });
    }
    if (!input.type || input.type === "doc") {
        const rows = (await query(
            `SELECT id, title FROM docs WHERE workspace_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND visibility = 'workspace' AND agent_visible = 1 ${like ? "AND title LIKE ?" : ""}
              ORDER BY updated_at DESC LIMIT ${limit}`,
            [ctx.workspaceId, ...(like ? [like] : [])],
        )) as any[];
        for (const r of rows) out.push({ source_type: "doc", source_id: String(r.id), title: String(r.title || "Untitled"), detail: null, attached: attached.has(`doc:${r.id}`) });
    }
    if (!input.type || input.type === "file") {
        const rows = (await query(
            `SELECT id, name, extracted_text_status FROM files
              WHERE workspace_id = ? AND deleted_at IS NULL AND lead_id IS NULL AND source IN (${mark(ELIGIBLE_FILE_SOURCES.length)}) ${like ? "AND name LIKE ?" : ""}
              ORDER BY created_at DESC LIMIT ${limit}`,
            [ctx.workspaceId, ...ELIGIBLE_FILE_SOURCES, ...(like ? [like] : [])],
        )) as any[];
        for (const r of rows) out.push({ source_type: "file", source_id: String(r.id), title: String(r.name), detail: r.extracted_text_status === "done" ? null : `Text ${r.extracted_text_status}`, attached: attached.has(`file:${r.id}`) });
    }
    return { items: out };
}

// ---------------------------------------------------------------------------
// Items: FAQ, product facts, pricing, objections
// ---------------------------------------------------------------------------

export type ItemInput = {
    kind: ItemKind;
    title: string;
    body: string;
    amount_text?: string | null;
    quote_allowed?: boolean;
    language?: string | null;
    classification?: Classification | null;
};
export type ItemPatch = Partial<Omit<ItemInput, "kind">>;

export type ItemView = {
    id: string;
    scope: "workspace" | "campaign";
    campaign_id: string | null;
    kind: ItemKind;
    title: string;
    body: string;
    amount_text: string | null;
    quote_allowed: boolean;
    language: string | null;
    classification: Classification | null;
    enabled: boolean;
    updated_at: string | null;
};

function itemView(r: any, source: any | undefined): ItemView {
    return {
        id: r.id, scope: r.scope, campaign_id: r.campaign_id ?? null, kind: r.kind, title: r.title, body: r.body,
        amount_text: r.amount_text ?? null, quote_allowed: Boolean(r.quote_allowed), language: r.language ?? null,
        classification: source?.classification ?? null, enabled: source ? Boolean(source.enabled) : true,
        updated_at: r.updated_at ? new Date(r.updated_at).toISOString() : null,
    };
}

function checkItem(kind: ItemKind, v: { title?: string; body?: string; amount_text?: string | null; quote_allowed?: boolean }): void {
    if (v.title !== undefined && (!v.title.trim() || v.title.length > 500)) throw invalid("title", "title is required (at most 500 characters)");
    if (v.body !== undefined && (!v.body.trim() || v.body.length > 4000)) throw invalid("body", "body is required (at most 4000 characters)");
    if (kind !== "pricing_item") {
        if (v.amount_text) throw invalid("amount_text", "amount_text is only for pricing items");
        if (v.quote_allowed) throw invalid("quote_allowed", "quote_allowed is only for pricing items");
    }
}

export async function listItems(ctx: BotCtx, campaignId: string | null, kind?: ItemKind): Promise<{ items: ItemView[] }> {
    if (campaignId) await requireCampaign(ctx.workspaceId, campaignId);
    const cfg = await getConfigRow(ctx.workspaceId, refOf(campaignId));
    const rows = (await query(
        `SELECT * FROM bot_knowledge_items WHERE workspace_id = ? AND scope = ? AND campaign_id <=> ? ${kind ? "AND kind = ?" : ""} ORDER BY updated_at DESC LIMIT ${MAX_ITEMS_PER_SCOPE}`,
        [ctx.workspaceId, campaignId ? "campaign" : "workspace", campaignId, ...(kind ? [kind] : [])],
    )) as any[];
    const sources = cfg && rows.length > 0
        ? ((await query(`SELECT source_type, source_id, classification, enabled FROM bot_knowledge_sources WHERE workspace_id = ? AND config_id = ? AND source_id IN (${mark(rows.length)})`, [ctx.workspaceId, cfg.id, ...rows.map((r) => r.id)])) as any[])
        : [];
    const by = new Map(sources.map((s) => [String(s.source_id), s]));
    return { items: rows.map((r) => itemView(r, by.get(String(r.id)))) };
}

export async function createItem(ctx: BotCtx, campaignId: string | null, input: ItemInput): Promise<ItemView> {
    if (!isItemType(input.kind)) throw invalid("kind", "kind must be faq, product_fact, pricing_item or objection");
    await precheck(ctx, campaignId);
    checkItem(input.kind, input);
    if (input.quote_allowed && !input.amount_text) throw invalid("amount_text", "A pricing item that may be quoted needs an amount");
    const cfg = await configForWrite(ctx, campaignId);
    const count = (await queryOne<any>("SELECT COUNT(*) AS n FROM bot_knowledge_items WHERE workspace_id = ? AND scope = ? AND campaign_id <=> ?", [ctx.workspaceId, campaignId ? "campaign" : "workspace", campaignId])) as any;
    if (Number(count?.n ?? 0) >= MAX_ITEMS_PER_SCOPE) throw invalid("title", `At most ${MAX_ITEMS_PER_SCOPE} knowledge items per level`);
    const id = randomUUID();
    await execute(
        `INSERT INTO bot_knowledge_items (id, workspace_id, scope, campaign_id, kind, title, body, amount_text, quote_allowed, language, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, ctx.workspaceId, campaignId ? "campaign" : "workspace", campaignId, input.kind, input.title.trim(), input.body.trim(), input.amount_text?.trim() || null, input.quote_allowed ? 1 : 0, input.language ?? null, ctx.userId, ctx.userId],
    );
    await execute(
        `INSERT INTO bot_knowledge_sources (id, workspace_id, config_id, source_type, source_id, classification, enabled, attached_by) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
        [randomUUID(), ctx.workspaceId, cfg.id, input.kind, id, input.classification ?? null, ctx.userId],
    );
    return (await listItems(ctx, campaignId)).items.find((i) => i.id === id)!;
}

async function itemRow(ctx: BotCtx, campaignId: string | null, itemId: string): Promise<{ cfg: ConfigRow; row: any }> {
    const cfg = await existingConfig(ctx, campaignId, "Knowledge item");
    const row = await queryOne<any>("SELECT * FROM bot_knowledge_items WHERE id = ? AND workspace_id = ? AND scope = ? AND campaign_id <=> ? LIMIT 1", [itemId, ctx.workspaceId, campaignId ? "campaign" : "workspace", campaignId]);
    if (!row) throw notFound("Knowledge item");
    return { cfg, row };
}

export async function updateItem(ctx: BotCtx, campaignId: string | null, itemId: string, patch: ItemPatch): Promise<ItemView> {
    const { cfg, row } = await itemRow(ctx, campaignId, itemId);
    checkItem(row.kind, patch);
    const merged = { amount_text: patch.amount_text !== undefined ? patch.amount_text : row.amount_text, quote_allowed: patch.quote_allowed !== undefined ? patch.quote_allowed : Boolean(row.quote_allowed) };
    if (merged.quote_allowed && !merged.amount_text) throw invalid("amount_text", "A pricing item that may be quoted needs an amount");
    const sets: string[] = [];
    const params: any[] = [];
    if (patch.title !== undefined) { sets.push("title = ?"); params.push(patch.title.trim()); }
    if (patch.body !== undefined) { sets.push("body = ?"); params.push(patch.body.trim()); }
    if (patch.amount_text !== undefined) { sets.push("amount_text = ?"); params.push(patch.amount_text?.trim() || null); }
    if (patch.quote_allowed !== undefined) { sets.push("quote_allowed = ?"); params.push(patch.quote_allowed ? 1 : 0); }
    if (patch.language !== undefined) { sets.push("language = ?"); params.push(patch.language); }
    if (sets.length > 0) await execute(`UPDATE bot_knowledge_items SET ${sets.join(", ")}, updated_by = ? WHERE id = ? AND workspace_id = ?`, [...params, ctx.userId, itemId, ctx.workspaceId]);
    if (patch.classification !== undefined) {
        await execute("UPDATE bot_knowledge_sources SET classification = ? WHERE workspace_id = ? AND config_id = ? AND source_id = ?", [patch.classification, ctx.workspaceId, cfg.id, itemId]);
    }
    return (await listItems(ctx, campaignId)).items.find((i) => i.id === itemId)!;
}

export async function deleteItem(ctx: BotCtx, campaignId: string | null, itemId: string): Promise<void> {
    const { row } = await itemRow(ctx, campaignId, itemId);
    await execute("DELETE FROM bot_knowledge_items WHERE id = ? AND workspace_id = ?", [row.id, ctx.workspaceId]);
    // every source row that pointed at it, in any config of this workspace (a campaign may have attached a workspace item)
    await execute("DELETE FROM bot_knowledge_sources WHERE workspace_id = ? AND source_id = ? AND source_type = ?", [ctx.workspaceId, row.id, row.kind]);
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

export type KnowledgeHealth = {
    sources: { total: number; enabled: number; unclassified: number; unavailable: number };
    sop_documents: { attached: number; indexed: number; not_indexed: { source_id: string; title: string }[] };
    items: { total: number; unclassified: number };
    notes: string[];
};

export async function knowledgeHealth(ctx: BotCtx): Promise<KnowledgeHealth> {
    const rows = (await query(
        // the workspace bot's own sources only: rows attached to a campaign bot belong to that campaign's tab
        `SELECT s.source_type, s.source_id, s.classification, s.enabled FROM bot_knowledge_sources s
           JOIN bot_configs c ON c.id = s.config_id AND c.workspace_id = s.workspace_id AND c.scope = 'workspace'
          WHERE s.workspace_id = ? LIMIT 5000`,
        [ctx.workspaceId],
    )) as any[];
    const info = await sourceInfo(ctx.workspaceId, rows.map((r) => ({ source_type: r.source_type, source_id: String(r.source_id) })));
    const unique = new Map<string, any>();
    for (const r of rows) unique.set(`${r.source_type}:${r.source_id}`, r);
    const list = [...unique.values()];
    const sop = list.filter((r) => r.source_type === "sop_document");
    const indexed = sop.length > 0
        ? ((await query(`SELECT DISTINCT document_id FROM sop_chunks WHERE workspace_id = ? AND document_id IN (${mark(sop.length)})`, [ctx.workspaceId, ...sop.map((r) => String(r.source_id))])) as any[]).map((r) => String(r.document_id))
        : [];
    const indexedSet = new Set(indexed);
    const items = list.filter((r) => isItemType(r.source_type));
    const notes: string[] = [];
    const unclassified = list.filter((r) => !r.classification).length;
    const unavailable = list.filter((r) => !info.get(`${r.source_type}:${r.source_id}`)?.available).length;
    if (unclassified > 0) notes.push(`${unclassified} source${unclassified === 1 ? " has" : "s have"} no class yet and ${unclassified === 1 ? "is" : "are"} treated as internal`);
    if (unavailable > 0) notes.push(`${unavailable} attached source${unavailable === 1 ? " is" : "s are"} no longer available`);
    return {
        sources: { total: list.length, enabled: list.filter((r) => r.enabled).length, unclassified, unavailable },
        sop_documents: {
            attached: sop.length,
            indexed: sop.filter((r) => indexedSet.has(String(r.source_id))).length,
            not_indexed: sop.filter((r) => !indexedSet.has(String(r.source_id))).map((r) => ({ source_id: String(r.source_id), title: info.get(`sop_document:${r.source_id}`)?.title ?? String(r.source_id) })),
        },
        items: { total: items.length, unclassified: items.filter((r) => !r.classification).length },
        notes,
    };
}
