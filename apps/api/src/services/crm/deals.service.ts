/**
 * Pipelines, stages and deals (migration 39, phase C5). A workspace gets a default "Sales" pipeline the first time
 * pipelines are read. A deal belongs to one pipeline and stage and to a person and/or a company; moving it to a
 * won or lost stage closes it. Every id is looked up in the workspace; foreign and missing ids answer the same 404.
 */
import { randomUUID } from "node:crypto";
import { execute, query } from "@plutomis/db";
import { CRM_LIMITS } from "../../lib/crm-properties.js";
import { CrmError, assertMember, badRequest, companyInWorkspace, conflict, iso, isAdmin, logCrmActivity, notFound, personInWorkspace, requireAdmin, requireWrite, type CrmContext } from "./common.js";
import { loadValues, setValues, type ValueMap } from "./properties.service.js";
import { loadTags, replaceTags } from "./tags-views.service.js";

export type StageKind = "open" | "won" | "lost";
export type Stage = { id: string; pipeline_id: string; name: string; sort: number; probability: number; kind: StageKind };
export type Pipeline = { id: string; name: string; is_default: boolean; sort: number; stages: Stage[] };

const DEFAULT_STAGES: { name: string; probability: number; kind: StageKind }[] = [
    { name: "Lead", probability: 10, kind: "open" },
    { name: "Qualified", probability: 25, kind: "open" },
    { name: "Proposal", probability: 50, kind: "open" },
    { name: "Negotiation", probability: 75, kind: "open" },
    { name: "Won", probability: 100, kind: "won" },
    { name: "Lost", probability: 0, kind: "lost" },
];

const mapStage = (s: any): Stage => ({ id: s.id, pipeline_id: s.pipeline_id, name: s.name, sort: Number(s.sort), probability: Number(s.probability), kind: s.kind });

export async function listPipelines(ctx: CrmContext): Promise<Pipeline[]> {
    let pipelines = (await query(`SELECT * FROM pipelines WHERE workspace_id = ? ORDER BY is_default DESC, sort, name LIMIT 50`, [ctx.workspaceId])) as any[];
    if (pipelines.length === 0 && ctx.role !== "viewer") {
        const id = randomUUID();
        await execute(`INSERT INTO pipelines (id, workspace_id, name, is_default, sort) VALUES (?, ?, 'Sales', 1, 1)`, [id, ctx.workspaceId]);
        let sort = 0;
        for (const s of DEFAULT_STAGES) {
            sort++;
            await execute(`INSERT INTO pipeline_stages (id, workspace_id, pipeline_id, name, sort, probability, kind) VALUES (?, ?, ?, ?, ?, ?, ?)`, [randomUUID(), ctx.workspaceId, id, s.name, sort, s.probability, s.kind]);
        }
        pipelines = (await query(`SELECT * FROM pipelines WHERE workspace_id = ? ORDER BY is_default DESC, sort, name LIMIT 50`, [ctx.workspaceId])) as any[];
    }
    if (pipelines.length === 0) return [];
    const stages = (await query(
        `SELECT * FROM pipeline_stages WHERE workspace_id = ? AND pipeline_id IN (${pipelines.map(() => "?").join(",")}) ORDER BY sort`,
        [ctx.workspaceId, ...pipelines.map((p) => p.id)],
    )) as any[];
    return pipelines.map((p) => ({ id: p.id, name: p.name, is_default: !!p.is_default, sort: Number(p.sort), stages: stages.filter((s) => s.pipeline_id === p.id).map(mapStage) }));
}

async function pipelineFor(ctx: CrmContext, id: string): Promise<Pipeline> {
    const found = (await listPipelines(ctx)).find((p) => p.id === id);
    if (!found) throw notFound("Pipeline");
    return found;
}

export async function createPipeline(ctx: CrmContext, input: { name: string }): Promise<Pipeline> {
    requireAdmin(ctx);
    const name = input.name.trim();
    if (!name) throw badRequest("A pipeline needs a name");
    const existing = await listPipelines(ctx);
    if (existing.length >= CRM_LIMITS.maxPipelines) throw new CrmError(409, "limit_reached", `At most ${CRM_LIMITS.maxPipelines} pipelines`);
    const id = randomUUID();
    await execute(`INSERT INTO pipelines (id, workspace_id, name, is_default, sort) VALUES (?, ?, ?, 0, ?)`, [id, ctx.workspaceId, name, existing.length + 1]);
    const base: [string, number, StageKind][] = [["Open", 10, "open"], ["Won", 100, "won"], ["Lost", 0, "lost"]];
    let sort = 0;
    for (const [n, p, k] of base) {
        sort++;
        await execute(`INSERT INTO pipeline_stages (id, workspace_id, pipeline_id, name, sort, probability, kind) VALUES (?, ?, ?, ?, ?, ?, ?)`, [randomUUID(), ctx.workspaceId, id, n, sort, p, k]);
    }
    return pipelineFor(ctx, id);
}

export async function updatePipeline(ctx: CrmContext, id: string, input: { name?: string; is_default?: boolean }): Promise<Pipeline> {
    requireAdmin(ctx);
    const p = await pipelineFor(ctx, id);
    if (input.name !== undefined) {
        if (!input.name.trim()) throw badRequest("A pipeline needs a name");
        await execute(`UPDATE pipelines SET name = ? WHERE id = ? AND workspace_id = ?`, [input.name.trim(), id, ctx.workspaceId]);
    }
    if (input.is_default === true && !p.is_default) {
        await execute(`UPDATE pipelines SET is_default = 0 WHERE workspace_id = ?`, [ctx.workspaceId]);
        await execute(`UPDATE pipelines SET is_default = 1 WHERE id = ? AND workspace_id = ?`, [id, ctx.workspaceId]);
    }
    return pipelineFor(ctx, id);
}

export async function deletePipeline(ctx: CrmContext, id: string): Promise<void> {
    requireAdmin(ctx);
    const p = await pipelineFor(ctx, id);
    if (p.is_default) throw conflict("The default pipeline cannot be deleted. Make another pipeline the default first.");
    const n = (await query(`SELECT COUNT(*) AS n FROM deals WHERE workspace_id = ? AND pipeline_id = ?`, [ctx.workspaceId, id])) as any[];
    if (Number(n[0]?.n ?? 0) > 0) throw conflict("This pipeline still has deals. Move or delete them first.");
    await execute(`DELETE FROM pipeline_stages WHERE workspace_id = ? AND pipeline_id = ?`, [ctx.workspaceId, id]);
    await execute(`DELETE FROM pipelines WHERE id = ? AND workspace_id = ?`, [id, ctx.workspaceId]);
}

export type StageInput = { name: string; probability?: number; kind?: StageKind };

export async function createStage(ctx: CrmContext, pipelineId: string, input: StageInput): Promise<Stage> {
    requireAdmin(ctx);
    const p = await pipelineFor(ctx, pipelineId);
    if (p.stages.length >= CRM_LIMITS.maxStagesPerPipeline) throw new CrmError(409, "limit_reached", `At most ${CRM_LIMITS.maxStagesPerPipeline} stages per pipeline`);
    const name = input.name.trim();
    if (!name) throw badRequest("A stage needs a name");
    const id = randomUUID();
    // new open stages go before the first closed stage so Won and Lost stay last
    const firstClosed = p.stages.find((s) => s.kind !== "open");
    const kind = input.kind ?? "open";
    const sort = kind === "open" && firstClosed ? firstClosed.sort : (p.stages[p.stages.length - 1]?.sort ?? 0) + 1;
    if (kind === "open" && firstClosed) await execute(`UPDATE pipeline_stages SET sort = sort + 1 WHERE workspace_id = ? AND pipeline_id = ? AND sort >= ?`, [ctx.workspaceId, pipelineId, sort]);
    await execute(`INSERT INTO pipeline_stages (id, workspace_id, pipeline_id, name, sort, probability, kind) VALUES (?, ?, ?, ?, ?, ?, ?)`, [id, ctx.workspaceId, pipelineId, name, sort, Math.min(Math.max(input.probability ?? 0, 0), 100), kind]);
    return (await pipelineFor(ctx, pipelineId)).stages.find((s) => s.id === id)!;
}

async function stageFor(ctx: CrmContext, id: string): Promise<Stage> {
    const rows = (await query(`SELECT * FROM pipeline_stages WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId])) as any[];
    if (rows.length === 0) throw notFound("Stage");
    return mapStage(rows[0]);
}

export async function updateStage(ctx: CrmContext, id: string, input: { name?: string; probability?: number; kind?: StageKind }): Promise<Stage> {
    requireAdmin(ctx);
    const s = await stageFor(ctx, id);
    const name = input.name !== undefined ? input.name.trim() : s.name;
    if (!name) throw badRequest("A stage needs a name");
    const kind = input.kind ?? s.kind;
    if (kind !== s.kind) {
        const n = (await query(`SELECT COUNT(*) AS n FROM deals WHERE workspace_id = ? AND stage_id = ?`, [ctx.workspaceId, id])) as any[];
        if (Number(n[0]?.n ?? 0) > 0) throw conflict("Move this stage's deals before changing whether it is won or lost.");
    }
    await execute(`UPDATE pipeline_stages SET name = ?, probability = ?, kind = ? WHERE id = ? AND workspace_id = ?`, [name, Math.min(Math.max(input.probability ?? s.probability, 0), 100), kind, id, ctx.workspaceId]);
    return stageFor(ctx, id);
}

export async function deleteStage(ctx: CrmContext, id: string): Promise<void> {
    requireAdmin(ctx);
    const s = await stageFor(ctx, id);
    const n = (await query(`SELECT COUNT(*) AS n FROM deals WHERE workspace_id = ? AND stage_id = ?`, [ctx.workspaceId, id])) as any[];
    if (Number(n[0]?.n ?? 0) > 0) throw conflict("This stage still has deals. Move them first.");
    await execute(`DELETE FROM pipeline_stages WHERE id = ? AND workspace_id = ?`, [id, ctx.workspaceId]);
    void s;
}

export async function reorderStages(ctx: CrmContext, pipelineId: string, orderedIds: string[]): Promise<Pipeline> {
    requireAdmin(ctx);
    const p = await pipelineFor(ctx, pipelineId);
    const have = new Set(p.stages.map((s) => s.id));
    if (orderedIds.length !== have.size || orderedIds.some((i) => !have.has(i)) || new Set(orderedIds).size !== orderedIds.length) throw notFound("Stage");
    let sort = 0;
    for (const sid of orderedIds) {
        sort++;
        await execute(`UPDATE pipeline_stages SET sort = ? WHERE id = ? AND workspace_id = ? AND pipeline_id = ?`, [sort, sid, ctx.workspaceId, pipelineId]);
    }
    return pipelineFor(ctx, pipelineId);
}

// ---------------------------------------------------------------------------------------------------- deals

const CURRENCY_RE = /^[A-Z]{3}$/;

function mapDeal(r: any, tags: any[] = [], props: ValueMap = {}) {
    return {
        id: r.id, pipeline_id: r.pipeline_id, stage_id: r.stage_id, title: r.title, person_id: r.person_id ?? null, company_id: r.company_id ?? null,
        person_name: r.person_name ?? null, company_name: r.company_name ?? null,
        value: r.value === null || r.value === undefined ? null : Number(r.value), currency: r.currency,
        expected_close: r.expected_close ? (r.expected_close instanceof Date ? r.expected_close.toISOString().slice(0, 10) : String(r.expected_close).slice(0, 10)) : null,
        owner_user_id: r.owner_user_id ?? null, status: r.status, lost_reason: r.lost_reason ?? null, closed_at: iso(r.closed_at), created_at: iso(r.created_at), updated_at: iso(r.updated_at),
        tags, properties: props,
    };
}

const DEAL_SELECT = `SELECT d.*, p.full_name AS person_name, c.name AS company_name FROM deals d
  LEFT JOIN people p ON p.id = d.person_id AND p.workspace_id = d.workspace_id
  LEFT JOIN companies c ON c.id = d.company_id AND c.workspace_id = d.workspace_id`;

export type DealFilters = { pipeline_id?: string; status?: "open" | "won" | "lost"; owner?: string; person_id?: string; company_id?: string; q?: string };

/** The WHERE of a deal list: always the workspace first; every id filter is looked up in the workspace (foreign and missing ids are the same 404). */
async function dealWhere(ctx: CrmContext, filters: DealFilters): Promise<{ where: string[]; params: (string | number)[] }> {
    const where = ["d.workspace_id = ?"];
    const params: (string | number)[] = [ctx.workspaceId];
    if (filters.pipeline_id) { await pipelineFor(ctx, filters.pipeline_id); where.push("d.pipeline_id = ?"); params.push(filters.pipeline_id); }
    if (filters.status) { where.push("d.status = ?"); params.push(filters.status); }
    if (filters.owner) {
        if (filters.owner === "unassigned") where.push("d.owner_user_id IS NULL");
        else { await assertMember(ctx.workspaceId, filters.owner); where.push("d.owner_user_id = ?"); params.push(filters.owner); }
    }
    if (filters.person_id) { await personInWorkspace(ctx.workspaceId, filters.person_id); where.push("d.person_id = ?"); params.push(filters.person_id); }
    if (filters.company_id) { await companyInWorkspace(ctx.workspaceId, filters.company_id); where.push("d.company_id = ?"); params.push(filters.company_id); }
    if (filters.q?.trim()) { where.push("d.title LIKE ?"); params.push(`%${filters.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`); }
    return { where, params };
}

export async function listDeals(ctx: CrmContext, filters: DealFilters) {
    const { where, params } = await dealWhere(ctx, filters);
    const rows = (await query(`${DEAL_SELECT} WHERE ${where.join(" AND ")} ORDER BY d.updated_at DESC, d.id LIMIT 1000`, params)) as any[];
    const ids = rows.map((r) => r.id);
    const [tags, props] = await Promise.all([loadTags(ctx.workspaceId, "deal", ids), loadValues(ctx.workspaceId, "deal", ids)]);
    return { items: rows.map((r) => mapDeal(r, tags.get(r.id) ?? [], props.get(r.id) ?? {})), truncated: rows.length >= 1000 };
}

function decodeDealCursor(cursor: string): [string, string] {
    try {
        const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
        if (Array.isArray(v) && typeof v[0] === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/.test(v[0]) && typeof v[1] === "string") return [v[0], v[1]];
    } catch { /* fall through */ }
    throw badRequest("The cursor is not valid");
}

/**
 * One page of deals by keyset on (created_at, id), newest first, scoped by workspace in SQL. created_at never changes, so a deal that is edited
 * between two pages cannot be skipped or repeated (an updated_at order would). Same filters, tags, properties and row shape as listDeals.
 */
export async function listDealsPage(ctx: CrmContext, filters: DealFilters, page: { cursor?: string | null; limit?: number } = {}) {
    const { where, params } = await dealWhere(ctx, filters);
    const limit = Math.min(Math.max(Math.trunc(page.limit ?? 50), 1), 200);
    if (page.cursor) {
        const [at, id] = decodeDealCursor(page.cursor);
        where.push("(d.created_at < ? OR (d.created_at = ? AND d.id < ?))");
        params.push(at, at, id);
    }
    const rows = (await query(
        `SELECT d.*, p.full_name AS person_name, c.name AS company_name, CAST(d.created_at AS CHAR) AS sort_key FROM deals d
       LEFT JOIN people p ON p.id = d.person_id AND p.workspace_id = d.workspace_id
       LEFT JOIN companies c ON c.id = d.company_id AND c.workspace_id = d.workspace_id
       WHERE ${where.join(" AND ")} ORDER BY d.created_at DESC, d.id DESC LIMIT ?`,
        [...params, limit + 1],
    )) as any[];
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit);
    const ids = items.map((r) => r.id);
    const [tags, props] = await Promise.all([loadTags(ctx.workspaceId, "deal", ids), loadValues(ctx.workspaceId, "deal", ids)]);
    const last = items[items.length - 1];
    return {
        items: items.map((r) => mapDeal(r, tags.get(r.id) ?? [], props.get(r.id) ?? {})),
        next_cursor: hasMore && last ? Buffer.from(JSON.stringify([last.sort_key, last.id])).toString("base64url") : null,
    };
}

export async function getDeal(ctx: CrmContext, id: string) {
    const rows = (await query(`${DEAL_SELECT} WHERE d.id = ? AND d.workspace_id = ? LIMIT 1`, [id, ctx.workspaceId])) as any[];
    if (rows.length === 0) throw notFound("Deal");
    const [tags, props] = await Promise.all([loadTags(ctx.workspaceId, "deal", [id]), loadValues(ctx.workspaceId, "deal", [id])]);
    return mapDeal(rows[0], tags.get(id) ?? [], props.get(id) ?? {});
}

export type DealInput = {
    title: string; pipeline_id?: string; stage_id?: string; person_id?: string | null; company_id?: string | null; value?: number | null; currency?: string;
    expected_close?: string | null; owner_user_id?: string | null; properties?: ValueMap; tag_ids?: string[];
};

function checkDealFields(input: Partial<DealInput>) {
    if (input.value !== undefined && input.value !== null && (!Number.isFinite(input.value) || Math.abs(input.value) > 1e11)) throw badRequest("The value is out of range");
    if (input.currency !== undefined && !CURRENCY_RE.test(input.currency)) throw badRequest("The currency must be a three letter code such as USD");
    if (input.expected_close) {
        const d = new Date(`${input.expected_close}T00:00:00Z`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expected_close) || Number.isNaN(d.getTime())) throw badRequest("The expected close must be a date as YYYY-MM-DD");
    }
}

async function checkDealRefs(ctx: CrmContext, input: Partial<DealInput>) {
    if (input.person_id) await personInWorkspace(ctx.workspaceId, input.person_id);
    if (input.company_id) await companyInWorkspace(ctx.workspaceId, input.company_id);
    if (input.owner_user_id) await assertMember(ctx.workspaceId, input.owner_user_id);
}

export async function createDeal(ctx: CrmContext, input: DealInput, log?: { warn?: (...a: any[]) => void }) {
    requireWrite(ctx);
    const title = input.title.trim();
    if (!title) throw badRequest("A deal needs a title");
    checkDealFields(input);
    await checkDealRefs(ctx, input);
    const pipelines = await listPipelines(ctx);
    const pipeline = input.pipeline_id ? pipelines.find((p) => p.id === input.pipeline_id) : (pipelines.find((p) => p.is_default) ?? pipelines[0]);
    if (!pipeline) throw notFound("Pipeline");
    const stage = input.stage_id ? pipeline.stages.find((s) => s.id === input.stage_id) : pipeline.stages.find((s) => s.kind === "open") ?? pipeline.stages[0];
    if (!stage) throw notFound("Stage");
    const id = randomUUID();
    const closed = stage.kind !== "open";
    await execute(
        `INSERT INTO deals (id, workspace_id, pipeline_id, stage_id, title, person_id, company_id, value, currency, expected_close, owner_user_id, status, closed_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, ctx.workspaceId, pipeline.id, stage.id, title.slice(0, 255), input.person_id ?? null, input.company_id ?? null, input.value ?? null, input.currency ?? "USD", input.expected_close ?? null, input.owner_user_id ?? null, stage.kind, closed ? new Date() : null, ctx.userId],
    );
    if (input.properties) await setValues(ctx, "deal", id, input.properties, log);
    if (input.tag_ids) await replaceTags(ctx.workspaceId, "deal", id, input.tag_ids);
    await logCrmActivity(ctx, { type: "deal", id }, "created", { title, stage: stage.name }, { also: [...(input.person_id ? [{ type: "person" as const, id: input.person_id }] : []), ...(input.company_id ? [{ type: "company" as const, id: input.company_id }] : [])], log });
    return getDeal(ctx, id);
}

export async function updateDeal(ctx: CrmContext, id: string, input: Partial<DealInput>, log?: { warn?: (...a: any[]) => void }) {
    requireWrite(ctx);
    const row = (await query(`SELECT * FROM deals WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId])) as any[];
    if (row.length === 0) throw notFound("Deal");
    const d = row[0];
    checkDealFields(input);
    await checkDealRefs(ctx, input);
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    const set = (col: string, val: string | number | null) => { sets.push(`${col} = ?`); params.push(val); };
    if (input.title !== undefined) { if (!input.title.trim()) throw badRequest("A deal needs a title"); set("title", input.title.trim().slice(0, 255)); }
    if (input.person_id !== undefined) set("person_id", input.person_id);
    if (input.company_id !== undefined) set("company_id", input.company_id);
    if (input.value !== undefined) set("value", input.value);
    if (input.currency !== undefined) set("currency", input.currency);
    if (input.expected_close !== undefined) set("expected_close", input.expected_close);
    if (input.owner_user_id !== undefined) set("owner_user_id", input.owner_user_id);
    if (sets.length > 0) {
        await execute(`UPDATE deals SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, [...params, id, ctx.workspaceId]);
        await logCrmActivity(ctx, { type: "deal", id }, "updated", { fields: sets.map((s) => s.split(" ")[0]) }, { log });
    }
    if (input.properties) await setValues(ctx, "deal", id, input.properties, log);
    if (input.tag_ids) await replaceTags(ctx.workspaceId, "deal", id, input.tag_ids);
    void d;
    return getDeal(ctx, id);
}

/** Moves a deal to a stage of its own pipeline. A won or lost stage closes it; an open stage reopens it. */
export async function moveDeal(ctx: CrmContext, id: string, input: { stage_id: string; lost_reason?: string | null }, log?: { warn?: (...a: any[]) => void }) {
    requireWrite(ctx);
    const rows = (await query(`SELECT * FROM deals WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId])) as any[];
    if (rows.length === 0) throw notFound("Deal");
    const deal = rows[0];
    const stage = await stageFor(ctx, input.stage_id);
    if (stage.pipeline_id !== deal.pipeline_id) throw notFound("Stage");
    if (stage.id === deal.stage_id) return getDeal(ctx, id);
    const from = await stageFor(ctx, deal.stage_id).catch(() => null);
    await execute(
        `UPDATE deals SET stage_id = ?, status = ?, closed_at = ?, lost_reason = ? WHERE id = ? AND workspace_id = ?`,
        [stage.id, stage.kind, stage.kind === "open" ? null : new Date(), stage.kind === "lost" ? (input.lost_reason?.trim().slice(0, 500) || null) : null, id, ctx.workspaceId],
    );
    const also = [...(deal.person_id ? [{ type: "person" as const, id: deal.person_id }] : []), ...(deal.company_id ? [{ type: "company" as const, id: deal.company_id }] : [])];
    await logCrmActivity(ctx, { type: "deal", id }, "status_changed", { from: from?.name ?? null, to: stage.name, status: stage.kind }, { also, log });
    return getDeal(ctx, id);
}

export async function deleteDeal(ctx: CrmContext, id: string): Promise<void> {
    requireWrite(ctx);
    const rows = (await query(`SELECT id, owner_user_id, created_by FROM deals WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId])) as any[];
    if (rows.length === 0) throw notFound("Deal");
    if (!isAdmin(ctx) && rows[0].created_by !== ctx.userId && rows[0].owner_user_id !== ctx.userId) throw new CrmError(403, "forbidden", "Only the creator, the owner or an admin can delete a deal");
    await execute(`DELETE FROM property_values WHERE workspace_id = ? AND object_type = 'deal' AND object_id = ?`, [ctx.workspaceId, id]);
    await execute(`DELETE FROM entity_tags WHERE workspace_id = ? AND object_type = 'deal' AND object_id = ?`, [ctx.workspaceId, id]);
    await execute(`DELETE FROM deals WHERE id = ? AND workspace_id = ?`, [id, ctx.workspaceId]);
}
