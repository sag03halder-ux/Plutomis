/**
 * People and companies: filtered lists (custom properties, tags, company, owner, campaign, saved view), keyset
 * paging, the record read, edits, bulk tagging, and a person's timeline (migration 39).
 *
 * Hidden people and companies are excluded for members and shown to owners and admins. Every statement is scoped by
 * workspace_id; every id from the client is looked up in the workspace and answers the shared 404 when it is not there.
 */
import { indexCompany, indexPerson } from "../search-sources.service.js";
import { execute, query } from "@plutomis/db";
import { CRM_LIMITS, type PropertyObjectType } from "../../lib/crm-properties.js";
import { listBacklinks } from "../entity-links.service.js";
import { listActivityForEntity, type ActivityEvent } from "../activity.service.js";
import {
    CrmError, assertMember, badRequest, companyInWorkspace, iso, isAdmin, logCrmActivity, notFound, personInWorkspace, requireAdmin, requireWrite, type CrmContext,
} from "./common.js";
import { currentPersonId } from "./identity.service.js";
import { resolveLeadScope } from "./lead-scope.js";
import { loadOutreach } from "./outreach-summary.js";
import { loadValues, propertyFilterSql, setValues, type PropertyFilter, type ValueMap } from "./properties.service.js";
import { applyTags, assertTagsInWorkspace, getView, loadTags, replaceTags, type Tag } from "./tags-views.service.js";

export type ListFilters = {
    q?: string;
    company_id?: string;
    owner?: string; // a user id or "unassigned"
    tag_ids?: string[];
    tag_mode?: "any" | "all";
    campaign_id?: string;
    /** Lead sheets ("lists") and campaign status: set by the Outreach view; see lead-scope.ts for the rules. */
    lead_sheet_ids?: string[];
    campaign_state?: "active" | "not_active" | "no_campaign";
    /** The leads behind a funnel bar (stage, state) and/or a funnel cohort (anchor, from, to, tz); see lead-scope.ts. */
    funnel?: { stage?: string; state?: string; anchor?: string; from?: string; to?: string; tz?: string; funnel_id?: string; step?: number; version?: number };
    properties?: PropertyFilter[];
    has_email?: boolean;
    /** Outreach view: only rows whose person or lead has at least one meeting note (recorded or uploaded call). */
    has_notes?: boolean;
    /** People with ANY lead in one of these statuses (the raw lead status values). */
    outreach_status?: string[];
};

export type ListInput = {
    filters?: ListFilters;
    sort?: { field: string; dir?: "asc" | "desc" };
    cursor?: string | null;
    limit?: number;
    view_id?: string;
    /** Adds `outreach` (headline status, campaigns, messages, last activity) to every person, computed in one query. */
    include_outreach?: boolean;
    /** "outreach" lists one row per person with leads plus the unlinked leads (see outreach.service.ts). */
    mode?: "people" | "outreach";
};

const PERSON_SORTS: Record<string, string> = {
    name: "LOWER(p.full_name)",
    company: "LOWER(COALESCE(p.company_name, ''))",
    last_interaction: "COALESCE(p.last_interaction_at, '1970-01-01 00:00:00.000')",
    created: "p.created_at",
    updated: "p.updated_at",
};
const COMPANY_SORTS: Record<string, string> = {
    name: "LOWER(p.name)",
    created: "p.created_at",
    updated: "p.updated_at",
};

function encodeCursor(sortKey: string, id: string): string {
    return Buffer.from(JSON.stringify([sortKey, id])).toString("base64url");
}
function decodeCursor(cursor: string): [string, string] {
    try {
        const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
        if (Array.isArray(v) && typeof v[0] === "string" && typeof v[1] === "string") return [v[0], v[1]];
    } catch {
        /* fall through */
    }
    throw badRequest("The cursor is not valid");
}

/** Lead status values from a request: lowercase words and underscores only, at most 25. */
export function cleanStatuses(list: string[]): string[] {
    return [...new Set(list.map((s) => String(s).trim().toLowerCase()).filter((s) => /^[a-z_]{1,50}$/.test(s)))].slice(0, 25);
}

const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

type Kind = "person" | "company";

/** Merges a saved view's filters under the explicit ones. */
async function effectiveInput(ctx: CrmContext, kind: Kind, input: ListInput): Promise<{ filters: ListFilters; sort: { field: string; dir: "asc" | "desc" } }> {
    let filters: ListFilters = {};
    let sort = input.sort;
    if (input.view_id) {
        const view = await getView(ctx, input.view_id);
        if (view.object_type !== kind) throw notFound("View");
        filters = (view.filters && typeof view.filters === "object" ? (view.filters as ListFilters) : {}) ?? {};
        if (!sort && view.sort && typeof view.sort === "object") sort = view.sort as any;
    }
    filters = { ...filters, ...(input.filters ?? {}) };
    return { filters, sort: { field: sort?.field ?? (kind === "person" ? "last_interaction" : "name"), dir: sort?.dir ?? (sort?.field && sort.field !== "name" ? "desc" : "asc") } };
}

/**
 * The people filters as SQL on alias `p`. In `outreach` mode the caller joins people to leads with a LEFT JOIN (an
 * unlinked lead has no person) and owns the workspace, merged, hidden, search, campaign and status conditions, so those
 * are skipped here and only the filters that are about the person itself are returned.
 */
export async function buildWhere(ctx: CrmContext, kind: Kind, filters: ListFilters, opts: { outreach?: boolean } = {}): Promise<{ where: string[]; params: (string | number | Date)[] }> {
    const outreach = !!opts.outreach && kind === "person";
    const where: string[] = outreach ? [] : ["p.workspace_id = ?"];
    const params: (string | number | Date)[] = outreach ? [] : [ctx.workspaceId];
    if (kind === "person" && !outreach) where.push("p.merged_into IS NULL");
    if (!isAdmin(ctx) && !outreach) where.push("p.hidden = 0");
    const q = outreach ? undefined : filters.q?.trim();
    if (q) {
        const like = `%${likeEscape(q)}%`;
        if (kind === "person") {
            where.push("(p.full_name LIKE ? OR p.headline LIKE ? OR p.company_name LIKE ? OR p.primary_email LIKE ?)");
            params.push(like, like, like, like);
        } else {
            where.push("(p.name LIKE ? OR p.domain LIKE ?)");
            params.push(like, like);
        }
    }
    if (filters.company_id) {
        if (kind !== "person") throw badRequest("company_id only applies to people");
        await companyInWorkspace(ctx.workspaceId, filters.company_id);
        where.push("p.company_id = ?");
        params.push(filters.company_id);
    }
    if (filters.owner) {
        if (filters.owner === "unassigned") where.push("p.owner_user_id IS NULL");
        else {
            await assertMember(ctx.workspaceId, filters.owner);
            where.push("p.owner_user_id = ?");
            params.push(filters.owner);
        }
    }
    if (filters.has_email !== undefined && kind === "person") where.push(filters.has_email ? "p.primary_email IS NOT NULL" : "p.primary_email IS NULL");
    if (filters.tag_ids && filters.tag_ids.length > 0) {
        const tags = [...new Set(filters.tag_ids)];
        await assertTagsInWorkspace(ctx.workspaceId, tags);
        const one = `EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = p.workspace_id AND et.object_type = ? AND et.object_id = p.id AND et.tag_id`;
        if (filters.tag_mode === "all") for (const t of tags) { where.push(`${one} = ?)`); params.push(kind, t); }
        else { where.push(`${one} IN (${tags.map(() => "?").join(",")}))`); params.push(kind, ...tags); }
    }
    if (filters.outreach_status && filters.outreach_status.length > 0 && !outreach) {
        if (kind !== "person") throw badRequest("outreach_status only applies to people");
        const statuses = cleanStatuses(filters.outreach_status);
        if (statuses.length > 0) {
            where.push(`EXISTS (SELECT 1 FROM leads l WHERE l.workspace_id = p.workspace_id AND l.person_id = p.id AND COALESCE(l.status, 'pending') IN (${statuses.map(() => "?").join(",")}))`);
            params.push(...statuses);
        }
    }
    if (!outreach && (filters.campaign_id || filters.lead_sheet_ids?.length || filters.campaign_state || filters.funnel)) {
        // The campaign, the lead sheets and the campaign status are the Outreach view's filters, shared with the All people view:
        // the rule is lead-scope.ts's (a campaign with a lead sheet means the leads in that sheet). They describe ONE lead: a
        // person matches when any of their leads is in the lists AND in the campaign (and status). A foreign or missing campaign
        // or sheet is the shared 404.
        if (kind !== "person") throw badRequest("campaign_id, lead_sheet_ids, campaign_state and funnel only apply to people");
        const scope = await resolveLeadScope(ctx, { campaign_id: filters.campaign_id, lead_sheet_ids: filters.lead_sheet_ids, campaign_state: filters.campaign_state, funnel: filters.funnel });
        if (scope.conditions.length > 0) {
            where.push(`EXISTS (SELECT 1 FROM leads l WHERE l.workspace_id = p.workspace_id AND l.person_id = p.id AND ${scope.conditions.join(" AND ")})`);
            params.push(...scope.params);
        }
    }
    const props = await propertyFilterSql(ctx.workspaceId, kind, "p", filters.properties ?? []);
    where.push(...props.conditions);
    params.push(...props.params);
    return { where, params };
}

async function page(ctx: CrmContext, kind: Kind, input: ListInput) {
    const { filters, sort } = await effectiveInput(ctx, kind, input);
    const sorts = kind === "person" ? PERSON_SORTS : COMPANY_SORTS;
    const expr = sorts[sort.field];
    if (!expr) throw badRequest(`Cannot sort by ${sort.field}`);
    const dir = sort.dir === "desc" ? "DESC" : "ASC";
    const { where, params } = await buildWhere(ctx, kind, filters);
    const table = kind === "person" ? "people" : "companies";
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200);

    let total: number | null = null;
    const pageWhere = [...where];
    const pageParams = [...params];
    if (input.cursor) {
        const [key, id] = decodeCursor(input.cursor);
        pageWhere.push(`(CAST(${expr} AS CHAR), p.id) ${dir === "ASC" ? ">" : "<"} (?, ?)`);
        pageParams.push(key, id);
    } else {
        const c = (await query(`SELECT COUNT(*) AS n FROM ${table} p WHERE ${where.join(" AND ")}`, params)) as any[];
        total = Number(c[0]?.n ?? 0);
    }
    const select = kind === "person"
        ? `p.*, c.name AS company_label`
        : `p.*`;
    const join = kind === "person" ? `LEFT JOIN companies c ON c.id = p.company_id AND c.workspace_id = p.workspace_id` : "";
    const rows = (await query(
        `SELECT ${select}, CAST(${expr} AS CHAR) AS sort_key FROM ${table} p ${join}
       WHERE ${pageWhere.join(" AND ")} ORDER BY sort_key ${dir}, p.id ${dir} LIMIT ?`,
        [...pageParams, limit + 1],
    )) as any[];
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit);
    const next = hasMore ? encodeCursor(items[items.length - 1].sort_key, items[items.length - 1].id) : null;
    return { items, next, total };
}

export function personRow(r: any, tags: Tag[], props: ValueMap, leadCount: number) {
    return {
        id: r.id,
        full_name: r.full_name,
        headline: r.headline ?? null,
        location: r.location ?? null,
        avatar_url: r.avatar_url ?? null,
        profile_url: r.profile_url ?? null,
        company: r.company_id ? { id: r.company_id, name: r.company_label ?? r.company_name ?? "" } : null,
        company_name: r.company_name ?? null,
        primary_email: r.primary_email ?? null,
        owner_user_id: r.owner_user_id ?? null,
        hidden: !!r.hidden,
        last_interaction_at: iso(r.last_interaction_at),
        created_at: iso(r.created_at),
        lead_count: leadCount,
        tags,
        properties: props,
    };
}

export async function listPeople(ctx: CrmContext, input: ListInput) {
    const { items, next, total } = await page(ctx, "person", input);
    const ids = items.map((r) => r.id);
    const [tags, props, counts] = await Promise.all([
        loadTags(ctx.workspaceId, "person", ids),
        loadValues(ctx.workspaceId, "person", ids),
        ids.length === 0
            ? Promise.resolve([] as any[])
            : (query(`SELECT person_id, COUNT(*) AS n FROM leads WHERE workspace_id = ? AND person_id IN (${ids.map(() => "?").join(",")}) GROUP BY person_id`, [ctx.workspaceId, ...ids]) as Promise<any[]>),
    ]);
    const countBy = new Map(counts.map((c) => [c.person_id, Number(c.n)]));
    const outreach = input.include_outreach ? await loadOutreach(ctx.workspaceId, { personIds: ids }) : null;
    return {
        items: items.map((r) => ({
            ...personRow(r, tags.get(r.id) ?? [], props.get(r.id) ?? {}, countBy.get(r.id) ?? 0),
            ...(outreach ? { outreach: outreach.get(r.id) ?? null } : {}),
        })),
        next_cursor: next,
        total,
    };
}

export async function listCompanies(ctx: CrmContext, input: ListInput) {
    const { items, next, total } = await page(ctx, "company", input);
    const ids = items.map((r) => r.id);
    const mark = ids.map(() => "?").join(",");
    const [tags, props, people, deals] = await Promise.all([
        loadTags(ctx.workspaceId, "company", ids),
        loadValues(ctx.workspaceId, "company", ids),
        ids.length === 0 ? [] : (query(`SELECT company_id, COUNT(*) AS n FROM people WHERE workspace_id = ? AND merged_into IS NULL AND company_id IN (${mark}) GROUP BY company_id`, [ctx.workspaceId, ...ids]) as Promise<any[]>),
        ids.length === 0 ? [] : (query(`SELECT company_id, COUNT(*) AS n FROM deals WHERE workspace_id = ? AND status = 'open' AND company_id IN (${mark}) GROUP BY company_id`, [ctx.workspaceId, ...ids]) as Promise<any[]>),
    ]);
    const pc = new Map((people as any[]).map((c) => [c.company_id, Number(c.n)]));
    const dc = new Map((deals as any[]).map((c) => [c.company_id, Number(c.n)]));
    return {
        items: items.map((r) => ({
            id: r.id, name: r.name, domain: r.domain ?? null, website: r.website ?? null, logo_url: r.logo_url ?? null, industry: r.industry ?? null, size: r.size ?? null,
            linkedin_company_id: r.linkedin_company_id ?? null, owner_user_id: r.owner_user_id ?? null, hidden: !!r.hidden, created_at: iso(r.created_at),
            people_count: pc.get(r.id) ?? 0, open_deals: dc.get(r.id) ?? 0, tags: tags.get(r.id) ?? [], properties: props.get(r.id) ?? {},
        })),
        next_cursor: next,
        total,
    };
}

// -------------------------------------------------------------------------------------------------- one person

async function visiblePerson(ctx: CrmContext, id: string): Promise<{ row: any; redirectedFrom: string | null }> {
    const current = await currentPersonId(ctx.workspaceId, id);
    if (!current) throw notFound("Person");
    const row = await personInWorkspace(ctx.workspaceId, current);
    if (row.hidden && !isAdmin(ctx)) throw notFound("Person");
    return { row, redirectedFrom: current !== id ? id : null };
}

export async function getPerson(ctx: CrmContext, id: string) {
    const { row, redirectedFrom } = await visiblePerson(ctx, id);
    const [identifiers, leads, deals, tags, props, backlinks, company, outreachMap] = await Promise.all([
        query(`SELECT kind, value_norm FROM person_identifiers WHERE workspace_id = ? AND person_id = ? ORDER BY kind, value_norm`, [ctx.workspaceId, row.id]) as Promise<any[]>,
        query(
            `SELECT l.id, l.campaign_id, c.name AS campaign_name, l.lead_sheet_id, s.name AS sheet_name, l.status, l.process_step, l.sent_date, l.accepted_date, l.response_date, l.created_at
         FROM leads l LEFT JOIN campaigns c ON c.id = l.campaign_id AND c.workspace_id = l.workspace_id
         LEFT JOIN lead_sheets s ON s.id = l.lead_sheet_id AND s.workspace_id = l.workspace_id
         WHERE l.workspace_id = ? AND l.person_id = ? ORDER BY l.created_at DESC LIMIT 100`,
            [ctx.workspaceId, row.id],
        ) as Promise<any[]>,
        query(`SELECT d.id, d.title, d.value, d.currency, d.status, d.stage_id, s.name AS stage_name FROM deals d LEFT JOIN pipeline_stages s ON s.id = d.stage_id AND s.workspace_id = d.workspace_id WHERE d.workspace_id = ? AND d.person_id = ? ORDER BY d.updated_at DESC LIMIT 50`, [ctx.workspaceId, row.id]) as Promise<any[]>,
        loadTags(ctx.workspaceId, "person", [row.id]),
        loadValues(ctx.workspaceId, "person", [row.id]),
        listBacklinks(null, { workspace_id: ctx.workspaceId, to: { type: "person", id: row.id }, limit: 100 }),
        row.company_id ? (query(`SELECT id, name, domain, logo_url FROM companies WHERE id = ? AND workspace_id = ? LIMIT 1`, [row.company_id, ctx.workspaceId]) as Promise<any[]>) : Promise.resolve([] as any[]),
        // The same per-lead summary the People list (Outreach view) sends, so the full record shows what the drawer shows: every
        // lead of the person with its dates, score, campaign and sheet, in the shape the lead drawer reads. A failure fails the
        // request (the page shows its error and Retry) rather than quietly dropping the outreach.
        loadOutreach(ctx.workspaceId, { personIds: [row.id] }),
    ]);
    return {
        ...personRow({ ...row, company_label: company[0]?.name }, tags.get(row.id) ?? [], props.get(row.id) ?? {}, leads.length),
        first_name: row.first_name ?? null,
        last_name: row.last_name ?? null,
        source: row.source,
        first_interaction_at: iso(row.first_interaction_at),
        redirected_from: redirectedFrom,
        company_detail: company[0] ? { id: company[0].id, name: company[0].name, domain: company[0].domain ?? null, logo_url: company[0].logo_url ?? null } : null,
        identifiers: identifiers.map((i) => ({ kind: i.kind, value: i.value_norm })),
        leads: leads.map((l) => ({
            id: l.id, campaign_id: l.campaign_id ?? null, campaign_name: l.campaign_name ?? null, lead_sheet_id: l.lead_sheet_id, sheet_name: l.sheet_name ?? null, status: l.status,
            process_step: l.process_step ?? null, sent_date: iso(l.sent_date), accepted_date: iso(l.accepted_date), response_date: iso(l.response_date), created_at: iso(l.created_at),
        })),
        deals: deals.map((d) => ({ id: d.id, title: d.title, value: d.value === null ? null : Number(d.value), currency: d.currency, status: d.status, stage_id: d.stage_id, stage_name: d.stage_name ?? null })),
        linked: backlinks.map((b) => ({ type: b.from_type, id: b.from_id, kind: b.kind })),
        outreach: outreachMap.get(row.id) ?? null,
    };
}

export type PersonUpdate = {
    owner_user_id?: string | null;
    hidden?: boolean;
    company_id?: string | null;
    full_name?: string;
    headline?: string | null;
    location?: string | null;
    primary_email?: string | null;
    properties?: ValueMap;
    tag_ids?: string[];
};

export async function updatePerson(ctx: CrmContext, id: string, input: PersonUpdate, log?: { warn?: (...a: any[]) => void }) {
    requireWrite(ctx);
    const { row } = await visiblePerson(ctx, id);
    if (row.id !== id) throw notFound("Person"); // a merged id is read-only: edit the survivor
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    const changes: Record<string, { before: unknown; after: unknown }> = {};
    const set = (col: string, val: string | number | null, label = col) => {
        if ((row[col] ?? null) === val) return;
        sets.push(`${col} = ?`);
        params.push(val);
        changes[label] = { before: row[col] ?? null, after: val };
    };
    if (input.owner_user_id !== undefined) {
        await assertMember(ctx.workspaceId, input.owner_user_id);
        set("owner_user_id", input.owner_user_id);
    }
    if (input.hidden !== undefined) {
        requireAdmin(ctx);
        set("hidden", input.hidden ? 1 : 0);
    }
    if (input.company_id !== undefined) {
        if (input.company_id) {
            const c = await companyInWorkspace(ctx.workspaceId, input.company_id);
            set("company_name", c.name);
        }
        set("company_id", input.company_id);
    }
    if (input.full_name !== undefined) {
        if (!input.full_name.trim()) throw badRequest("A person needs a name");
        set("full_name", input.full_name.trim().slice(0, 255));
    }
    if (input.headline !== undefined) set("headline", input.headline?.trim().slice(0, 500) || null);
    if (input.location !== undefined) set("location", input.location?.trim().slice(0, 255) || null);
    if (input.primary_email !== undefined) set("primary_email", input.primary_email?.trim().toLowerCase().slice(0, 255) || null);
    if (input.properties) {
        // validate before anything is written
        await setValues(ctx, "person", row.id, input.properties, log);
    }
    if (sets.length > 0) {
        await execute(`UPDATE people SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, [...params, row.id, ctx.workspaceId]);
        await logCrmActivity(ctx, { type: "person", id: row.id }, "updated", { changes }, { log });
        await indexPerson(ctx.workspaceId, row.id, log);
    }
    if (input.tag_ids) {
        const before = (await loadTags(ctx.workspaceId, "person", [row.id])).get(row.id) ?? [];
        await replaceTags(ctx.workspaceId, "person", row.id, input.tag_ids);
        const after = new Set(input.tag_ids);
        if (before.length !== after.size || before.some((t) => !after.has(t.id))) {
            await logCrmActivity(ctx, { type: "person", id: row.id }, "updated", { tags: { before: before.map((t) => t.name), after_ids: input.tag_ids } }, { log });
        }
    }
    return getPerson(ctx, row.id);
}

/** Tags many people at once. Every person is verified in the workspace first; a hidden one counts as missing for members. */
export async function bulkTagPeople(ctx: CrmContext, input: { person_ids: string[]; add_tag_ids?: string[]; remove_tag_ids?: string[] }) {
    requireWrite(ctx);
    const ids = [...new Set(input.person_ids)];
    if (ids.length === 0) throw badRequest("Pick at least one person");
    if (ids.length > CRM_LIMITS.maxBulk) throw badRequest(`At most ${CRM_LIMITS.maxBulk} people at a time`);
    const found = (await query(
        `SELECT id FROM people WHERE workspace_id = ? AND merged_into IS NULL${isAdmin(ctx) ? "" : " AND hidden = 0"} AND id IN (${ids.map(() => "?").join(",")})`,
        [ctx.workspaceId, ...ids],
    )) as any[];
    if (found.length !== ids.length) throw notFound("Person");
    await applyTags(ctx.workspaceId, "person", ids, input.add_tag_ids ?? [], input.remove_tag_ids ?? []);
    return { updated: ids.length };
}

/**
 * Sets (or clears, with null) the owner of many people at once: the same rule and the same activity entry as editing one person.
 * Every person is verified in the workspace first; a hidden one counts as missing for members. Only people whose owner changes are written.
 */
export async function bulkAssignOwner(ctx: CrmContext, input: { person_ids: string[]; owner_user_id: string | null }, log?: { warn?: (...a: any[]) => void }) {
    requireWrite(ctx);
    const ids = [...new Set(input.person_ids)];
    if (ids.length === 0) throw badRequest("Pick at least one person");
    if (ids.length > CRM_LIMITS.maxBulk) throw badRequest(`At most ${CRM_LIMITS.maxBulk} people at a time`);
    await assertMember(ctx.workspaceId, input.owner_user_id);
    const found = (await query(
        `SELECT id, owner_user_id FROM people WHERE workspace_id = ? AND merged_into IS NULL${isAdmin(ctx) ? "" : " AND hidden = 0"} AND id IN (${ids.map(() => "?").join(",")})`,
        [ctx.workspaceId, ...ids],
    )) as any[];
    if (found.length !== ids.length) throw notFound("Person");
    const changing = found.filter((r) => (r.owner_user_id ?? null) !== input.owner_user_id);
    if (changing.length > 0) {
        await execute(
            `UPDATE people SET owner_user_id = ? WHERE workspace_id = ? AND id IN (${changing.map(() => "?").join(",")})`,
            [input.owner_user_id, ctx.workspaceId, ...changing.map((r) => r.id)],
        );
        for (const r of changing) {
            await logCrmActivity(ctx, { type: "person", id: r.id }, "updated", { changes: { owner_user_id: { before: r.owner_user_id ?? null, after: input.owner_user_id } } }, { log });
        }
    }
    return { updated: ids.length, changed: changing.length };
}

// ------------------------------------------------------------------------------------------------- companies

export async function getCompany(ctx: CrmContext, id: string) {
    const row = await companyInWorkspace(ctx.workspaceId, id);
    if (row.hidden && !isAdmin(ctx)) throw notFound("Company");
    const [tags, props, people, deals] = await Promise.all([
        loadTags(ctx.workspaceId, "company", [row.id]),
        loadValues(ctx.workspaceId, "company", [row.id]),
        query(
            `SELECT id, full_name, headline, avatar_url, primary_email, last_interaction_at FROM people
         WHERE workspace_id = ? AND company_id = ? AND merged_into IS NULL${isAdmin(ctx) ? "" : " AND hidden = 0"} ORDER BY full_name LIMIT 200`,
            [ctx.workspaceId, row.id],
        ) as Promise<any[]>,
        query(`SELECT d.id, d.title, d.value, d.currency, d.status, s.name AS stage_name FROM deals d LEFT JOIN pipeline_stages s ON s.id = d.stage_id AND s.workspace_id = d.workspace_id WHERE d.workspace_id = ? AND d.company_id = ? ORDER BY d.updated_at DESC LIMIT 50`, [ctx.workspaceId, row.id]) as Promise<any[]>,
    ]);
    const identifiers = (await query(`SELECT kind, value_norm FROM company_identifiers WHERE workspace_id = ? AND company_id = ? ORDER BY kind`, [ctx.workspaceId, row.id])) as any[];
    return {
        id: row.id, name: row.name, domain: row.domain ?? null, website: row.website ?? null, logo_url: row.logo_url ?? null, industry: row.industry ?? null, size: row.size ?? null,
        linkedin_company_id: row.linkedin_company_id ?? null, owner_user_id: row.owner_user_id ?? null, hidden: !!row.hidden, created_at: iso(row.created_at),
        tags: tags.get(row.id) ?? [], properties: props.get(row.id) ?? {},
        identifiers: identifiers.map((i) => ({ kind: i.kind, value: i.value_norm })),
        people: people.map((p) => ({ id: p.id, full_name: p.full_name, headline: p.headline ?? null, avatar_url: p.avatar_url ?? null, primary_email: p.primary_email ?? null, last_interaction_at: iso(p.last_interaction_at) })),
        deals: deals.map((d) => ({ id: d.id, title: d.title, value: d.value === null ? null : Number(d.value), currency: d.currency, status: d.status, stage_name: d.stage_name ?? null })),
    };
}

export type CompanyUpdate = { owner_user_id?: string | null; hidden?: boolean; name?: string; industry?: string | null; size?: string | null; website?: string | null; properties?: ValueMap; tag_ids?: string[] };

export async function updateCompany(ctx: CrmContext, id: string, input: CompanyUpdate, log?: { warn?: (...a: any[]) => void }) {
    requireWrite(ctx);
    const row = await companyInWorkspace(ctx.workspaceId, id);
    if (row.hidden && !isAdmin(ctx)) throw notFound("Company");
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    const changes: Record<string, { before: unknown; after: unknown }> = {};
    const set = (col: string, val: string | number | null) => {
        if ((row[col] ?? null) === val) return;
        sets.push(`${col} = ?`);
        params.push(val);
        changes[col] = { before: row[col] ?? null, after: val };
    };
    if (input.owner_user_id !== undefined) {
        await assertMember(ctx.workspaceId, input.owner_user_id);
        set("owner_user_id", input.owner_user_id);
    }
    if (input.hidden !== undefined) {
        requireAdmin(ctx);
        set("hidden", input.hidden ? 1 : 0);
    }
    if (input.name !== undefined) {
        if (!input.name.trim()) throw badRequest("A company needs a name");
        set("name", input.name.trim().slice(0, 255));
    }
    if (input.industry !== undefined) set("industry", input.industry?.trim().slice(0, 255) || null);
    if (input.size !== undefined) set("size", input.size?.trim().slice(0, 64) || null);
    if (input.website !== undefined) set("website", input.website?.trim().slice(0, 500) || null);
    if (input.properties) await setValues(ctx, "company", id, input.properties, log);
    if (sets.length > 0) {
        await execute(`UPDATE companies SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, [...params, id, ctx.workspaceId]);
        await logCrmActivity(ctx, { type: "company", id }, "updated", { changes }, { log });
        await indexCompany(ctx.workspaceId, id, log);
    }
    if (input.tag_ids) await replaceTags(ctx.workspaceId, "company", id, input.tag_ids);
    return getCompany(ctx, id);
}

// -------------------------------------------------------------------------------------------------- timeline

export type TimelineEvent = {
    id: string;
    derived: boolean;
    actor_type: string;
    actor_id: string | null;
    action: string;
    occurred_at: string;
    payload: Record<string, unknown> | null;
    source: string;
};

/** Campaign steps that already live in the leads columns, shown as timeline events without touching the cron paths. */
const DERIVED: { column: string; action: string }[] = [
    { column: "created_at", action: "lead_added_to_campaign" },
    { column: "sent_date", action: "linkedin_connection_sent" },
    { column: "accepted_date", action: "linkedin_connection_accepted" },
    { column: "last_follow_up_date", action: "linkedin_message_sent" },
    { column: "inmail_sent_date", action: "inmail_sent" },
    { column: "response_date", action: "lead_replied" },
];

export function deriveLeadEvents(leads: any[]): TimelineEvent[] {
    const out: TimelineEvent[] = [];
    for (const l of leads) {
        for (const d of DERIVED) {
            if (d.column === "created_at" && !l.campaign_id) continue; // a lead only sitting in a sheet is not "added to a campaign"
            const at = iso(l[d.column]);
            if (!at) continue;
            out.push({
                id: `derived:${l.id}:${d.action}`,
                derived: true,
                actor_type: d.action === "lead_replied" || d.action === "linkedin_connection_accepted" ? "contact" : "system",
                actor_id: null,
                action: d.action,
                occurred_at: at,
                payload: { lead_id: l.id, campaign_id: l.campaign_id ?? null, campaign_name: l.campaign_name ?? null, sheet_name: l.sheet_name ?? null },
                source: "lead",
            });
        }
    }
    return out;
}

export async function personTimeline(ctx: CrmContext, id: string, opts: { before?: string; limit?: number; actions?: string[] } = {}) {
    const { row } = await visiblePerson(ctx, id);
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200);
    const before = opts.before ? new Date(opts.before) : null;
    if (before && Number.isNaN(before.getTime())) throw badRequest("before is not a valid date");
    const [events, leads] = await Promise.all([
        listActivityForEntity(null, { workspace_id: ctx.workspaceId, entity: { type: "person", id: row.id }, limit, before: before ?? undefined, actions: opts.actions }),
        query(
            `SELECT l.id, l.campaign_id, c.name AS campaign_name, s.name AS sheet_name, l.created_at, l.sent_date, l.accepted_date, l.last_follow_up_date, l.inmail_sent_date, l.response_date
         FROM leads l LEFT JOIN campaigns c ON c.id = l.campaign_id AND c.workspace_id = l.workspace_id
         LEFT JOIN lead_sheets s ON s.id = l.lead_sheet_id AND s.workspace_id = l.workspace_id
         WHERE l.workspace_id = ? AND l.person_id = ? LIMIT 200`,
            [ctx.workspaceId, row.id],
        ) as Promise<any[]>,
    ]);
    const real: TimelineEvent[] = events.map((e: ActivityEvent) => ({
        id: e.id, derived: false, actor_type: e.actor_type, actor_id: e.actor_id, action: e.action, occurred_at: iso(e.occurred_at)!, payload: (e.payload as any) ?? null, source: e.source,
    }));
    let derived = deriveLeadEvents(leads);
    if (opts.actions?.length) derived = derived.filter((e) => opts.actions!.includes(e.action));
    if (before) derived = derived.filter((e) => new Date(e.occurred_at) < before);
    const all = [...real, ...derived].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.id.localeCompare(a.id));
    const items = all.slice(0, limit);
    return { items, next_before: all.length > limit ? items[items.length - 1]!.occurred_at : null };
}
