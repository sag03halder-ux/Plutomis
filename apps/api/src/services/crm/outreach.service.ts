/**
 * The Outreach view of CRM People: what the Lead Tracker showed, one row per PERSON.
 *
 *   listOutreach     POST /crm/people/list with mode "outreach": people that have leads, plus the leads that have no person
 *   outreachSummary  POST /crm/people/outreach-summary: the counters and the status chips
 *   exportOutreach   POST /crm/people/outreach-export: CSV, one row per lead, same filters
 *
 * The unit is a GROUP of leads: a linked lead belongs to its person's group, a lead with no person (no LinkedIn id or
 * email to identify it by, or not linked yet) is a group of its own and is returned as a "lead row without a profile".
 * Nothing is dropped, so the counters equal what the old tracker counted.
 *
 * Counts are LEAD counts (identical to the tracker's); `people` counts are alongside. The lead scope (campaign,
 * lists, campaign status) is defined in lead-scope.ts and applies to the lead rows: a campaign with a lead sheet means the
 * leads in that sheet (sheet imports leave leads.campaign_id empty), otherwise the leads with that campaign_id; lists and
 * campaign status narrow the same rows, so the counters, the rows' own lead lists and the CSV only count matching leads. The status filter matches people with ANY lead in the status (see outreach-summary.ts for
 * the headline rule). Hidden people stay hidden from members, as everywhere in the CRM; owners and admins see all.
 *
 * Every statement is scoped by workspace_id. One query picks the page, one loads its people, one loads its leads.
 */
import { Readable } from "node:stream";
import { query } from "@plutomis/db";
import { isAdmin, iso, badRequest, notFound, type CrmContext } from "./common.js";
import { buildWhere, cleanStatuses, personRow, type ListFilters, type ListInput } from "./people.service.js";
import { HEADLINE_RANK_SQL, campaignFor, leadMessagesSent, loadCampaigns, loadOutreach, statusLabel } from "./outreach-summary.js";
import { resolveLeadScope } from "./lead-scope.js";
import { loadNoteIndicators } from "../meeting-notes/indicators.js";
import { loadValues } from "./properties.service.js";
import { getView, loadTags } from "./tags-views.service.js";

export const OUTREACH_SORTS = ["recent", "progression", "score", "name"] as const;
export const EXPORT_MAX = 50_000;
const EXPORT_CHUNK = 2000;
const MAX_SEARCH = 100;

type P = (string | number | Date)[];

export const FROM = `FROM leads l LEFT JOIN people p ON p.id = l.person_id AND p.workspace_id = l.workspace_id AND p.merged_into IS NULL`;
export const GROUP_KEY = `COALESCE(p.id, l.id)`;

const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

export type Scope = { where: string[]; params: P; campaignSql: string | null; campaignParams: P };

/** The conditions every outreach query shares. `withStatus` false is what the counters use (they ignore the status filter). */
export async function buildScope(ctx: CrmContext, filters: ListFilters, withStatus: boolean): Promise<Scope> {
    const where: string[] = ["l.workspace_id = ?"];
    const params: P = [ctx.workspaceId];
    // campaign, lists and campaign status: one lead-level scope shared with the counters, the CSV and the people list
    const lead = await resolveLeadScope(ctx, filters);
    const campaignSql = lead.conditions.length ? lead.conditions.join(" AND ") : null;
    const campaignParams: P = lead.params;
    if (campaignSql) {
        where.push(...lead.conditions);
        params.push(...campaignParams);
    }
    if (!isAdmin(ctx)) where.push("(p.id IS NULL OR p.hidden = 0)");
    const q = filters.q?.trim().slice(0, MAX_SEARCH);
    if (q) {
        const like = `%${likeEscape(q)}%`;
        where.push("(l.name LIKE ? OR l.headline LIKE ? OR l.current_company LIKE ? OR p.full_name LIKE ? OR p.headline LIKE ? OR p.company_name LIKE ? OR p.primary_email LIKE ?)");
        params.push(like, like, like, like, like, like, like);
    }
    const peopleOnly = !!(filters.company_id || filters.owner || filters.has_email !== undefined || filters.tag_ids?.length || filters.properties?.length);
    if (peopleOnly) {
        // these are facts about a person: a lead without one cannot match
        const pw = await buildWhere(ctx, "person", filters, { outreach: true });
        where.push("p.id IS NOT NULL", ...pw.where);
        params.push(...pw.params);
    }
    if (withStatus && filters.has_notes) {
        // two EXISTS, each on its own index (workspace_id, person_id) and (workspace_id, lead_id) of meeting_recordings: fast at 12,000 leads
        where.push(`(EXISTS (SELECT 1 FROM meeting_recordings mr WHERE mr.workspace_id = l.workspace_id AND mr.person_id = l.person_id AND mr.state <> 'recording')
          OR EXISTS (SELECT 1 FROM meeting_recordings mr2 WHERE mr2.workspace_id = l.workspace_id AND mr2.lead_id = l.id AND mr2.state <> 'recording'))`);
    }
    if (withStatus && filters.outreach_status && filters.outreach_status.length > 0) {
        const statuses = cleanStatuses(filters.outreach_status);
        if (statuses.length > 0) {
            where.push(`COALESCE(l.status, 'pending') IN (${statuses.map(() => "?").join(",")})`);
            params.push(...statuses);
        }
    }
    return { where, params, campaignSql, campaignParams };
}

function sortSql(field: string, dir: "asc" | "desc" | undefined): { select: string; nulls: string; order: string; join: string } {
    const asc = dir === "asc";
    switch (field) {
        case "recent":
            return { select: "MAX(COALESCE(l.updated_at, l.created_at))", nulls: "0", order: `sn, sk ${asc ? "ASC" : "DESC"}`, join: "" };
        case "progression":
            // rank first, then the most recent change; both in one number so a single ORDER BY key is enough
            return { select: `MAX(${HEADLINE_RANK_SQL}) * 1000000000000 + UNIX_TIMESTAMP(MAX(COALESCE(l.updated_at, l.created_at)))`, nulls: "0", order: `sn, sk ${asc ? "ASC" : "DESC"}`, join: "" };
        case "score":
            // unscored people last, then best score first
            return { select: "MAX(ls.total_score)", nulls: "(MAX(ls.total_score) IS NULL)", order: `sn, sk ${asc ? "ASC" : "DESC"}`, join: "LEFT JOIN lead_scores ls ON ls.lead_id = l.id" };
        case "name":
            return { select: "MAX(COALESCE(p.full_name, l.name))", nulls: "0", order: `sn, sk ${dir === "desc" ? "DESC" : "ASC"}`, join: "" };
        default:
            throw badRequest(`Cannot sort the outreach view by ${field}`);
    }
}

function decodeOffset(cursor: string | null | undefined): number {
    if (!cursor) return 0;
    try {
        const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
        if (v && typeof v.o === "number" && v.o >= 0 && Number.isInteger(v.o)) return v.o;
    } catch { /* fall through */ }
    throw badRequest("The cursor is not valid");
}
const encodeOffset = (o: number) => Buffer.from(JSON.stringify({ o })).toString("base64url");

/** A saved view's filters sit under the explicit ones, as for the plain list. */
async function withView(ctx: CrmContext, input: ListInput): Promise<{ filters: ListFilters; sort?: { field: string; dir?: "asc" | "desc" } }> {
    let filters: ListFilters = {};
    let sort = input.sort;
    if (input.view_id) {
        const view = await getView(ctx, input.view_id);
        if (view.object_type !== "person") throw notFound("View");
        filters = (view.filters && typeof view.filters === "object" ? (view.filters as ListFilters) : {}) ?? {};
        if (!sort && view.sort && typeof view.sort === "object" && OUTREACH_SORTS.includes((view.sort as any).field)) sort = view.sort as any;
    }
    return { filters: { ...filters, ...(input.filters ?? {}) }, sort };
}

export async function listOutreach(ctx: CrmContext, input: ListInput) {
    const { filters, sort } = await withView(ctx, input);
    const field = sort?.field ?? "recent";
    const s = sortSql(field, sort?.dir);
    const scope = await buildScope(ctx, filters, true);
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200);
    const offset = decodeOffset(input.cursor);
    const base = `${FROM} ${s.join} WHERE ${scope.where.join(" AND ")}`;

    // The total (first page only) and the page are independent: ask for both at once.
    const [countRows, groups] = (await Promise.all([
        input.cursor ? Promise.resolve(null) : query(`SELECT COUNT(DISTINCT ${GROUP_KEY}) AS n ${FROM} WHERE ${scope.where.join(" AND ")}`, scope.params),
        query(
            `SELECT ${GROUP_KEY} AS gid, MAX(p.id) AS person_id, MIN(l.id) AS lead_id, ${s.select} AS sk, ${s.nulls} AS sn ${base}
              GROUP BY gid ORDER BY ${s.order}, gid LIMIT ? OFFSET ?`,
            [...scope.params, limit + 1, offset],
        ),
    ])) as [any[] | null, { gid: string; person_id: string | null; lead_id: string }[]];
    const total: number | null = countRows ? Number(countRows[0]?.n ?? 0) : null;
    const hasMore = groups.length > limit;
    const page = groups.slice(0, limit);
    const personIds = page.filter((g) => g.person_id).map((g) => g.person_id!);
    const leadIds = page.filter((g) => !g.person_id).map((g) => g.lead_id);

    const campaignScope = scope.campaignSql ? { sql: scope.campaignSql, params: scope.campaignParams } : undefined;
    const [people, tags, props, summaries] = await Promise.all([
        personIds.length === 0
            ? Promise.resolve([] as any[])
            : (query(
                `SELECT p.*, c.name AS company_label FROM people p LEFT JOIN companies c ON c.id = p.company_id AND c.workspace_id = p.workspace_id
                  WHERE p.workspace_id = ? AND p.id IN (${personIds.map(() => "?").join(",")})`,
                [ctx.workspaceId, ...personIds],
            ) as Promise<any[]>),
        loadTags(ctx.workspaceId, "person", personIds),
        loadValues(ctx.workspaceId, "person", personIds),
        loadOutreach(ctx.workspaceId, { personIds, leadIds }, campaignScope),
    ]);
    const byId = new Map(people.map((r) => [r.id, r]));
    // the meeting notes indicator of every row, from one query
    const leadsOf = new Map<string, string[]>();
    for (const [key, o] of summaries) if (!key.startsWith("lead:")) leadsOf.set(key, (o.leads ?? []).map((l: any) => l.id));
    const notes = await loadNoteIndicators(ctx, page.map((g) => ({ personId: g.person_id, leadId: g.person_id ? null : g.lead_id })), leadsOf).catch(() => new Map());
    const items = page.map((g) => {
        if (g.person_id) {
            const r = byId.get(g.person_id);
            const o = summaries.get(g.person_id) ?? null;
            if (r) return { ...personRow(r, tags.get(r.id) ?? [], props.get(r.id) ?? {}, o?.lead_count ?? 0), unlinked: false, outreach: o, meeting_notes: notes.get(r.id) ?? null };
        }
        // a lead row without a profile: built from the lead itself
        const o = summaries.get(`lead:${g.lead_id}`) ?? null;
        const l: any = o?.leads[0] ?? {};
        return {
            id: `lead:${g.lead_id}`,
            unlinked: true,
            lead_id: g.lead_id,
            lead_sheet_id: l.lead_sheet_id ?? null,
            full_name: l.name ?? "",
            headline: l.headline ?? l.occupation ?? null,
            location: l.location ?? null,
            avatar_url: l.profile_picture_url ?? null,
            profile_url: l.profile_url ?? null,
            company: null,
            company_name: l.current_company ?? null,
            primary_email: l.email ?? null,
            owner_user_id: null,
            hidden: false,
            last_interaction_at: o?.last_activity_at ?? null,
            created_at: l.created_at ?? null,
            lead_count: 1,
            tags: [],
            properties: {},
            outreach: o,
            meeting_notes: notes.get(`lead:${g.lead_id}`) ?? null,
        };
    });
    return { items, next_cursor: hasMore ? encodeOffset(offset + limit) : null, total };
}

/**
 * The counters and chips. Lead counts match the old tracker; people counts say how many humans those leads are.
 * Like the tracker's own counts they ignore the status filter AND the search box (typing in the search narrows the list,
 * not the numbers); they follow the campaign and the People-only filters (tags, owner, company, properties).
 */
export async function outreachSummary(ctx: CrmContext, input: { filters?: ListFilters; view_id?: string }) {
    const { filters: all } = await withView(ctx, { filters: input.filters, view_id: input.view_id });
    const { q: _search, ...filters } = all;
    const scope = await buildScope(ctx, filters, false);
    const where = scope.where.join(" AND ");
    const [byStatus, totals] = await Promise.all([
        query(`SELECT COALESCE(l.status, 'pending') AS status, COUNT(*) AS leads, COUNT(DISTINCT ${GROUP_KEY}) AS people ${FROM} WHERE ${where} GROUP BY 1`, scope.params) as Promise<any[]>,
        query(`SELECT COUNT(*) AS leads, COUNT(DISTINCT ${GROUP_KEY}) AS people, COALESCE(SUM(p.id IS NULL), 0) AS unlinked ${FROM} WHERE ${where}`, scope.params) as Promise<any[]>,
    ]);
    const lead_status_counts: Record<string, number> = {};
    const person_status_counts: Record<string, number> = {};
    for (const r of byStatus) {
        lead_status_counts[r.status] = Number(r.leads) || 0;
        person_status_counts[r.status] = Number(r.people) || 0;
    }
    const t = totals[0] ?? {};
    return {
        lead_status_counts,
        person_status_counts,
        totals: { leads: Number(t.leads) || 0, people: Number(t.people) || 0, unlinked_leads: Number(t.unlinked) || 0 },
    };
}

// ------------------------------------------------------------------------------------------------------ CSV

/** One CSV cell; a value starting with = + - @ is prefixed so a spreadsheet never runs it as a formula. */
export function csvCell(value: unknown): string {
    let s = value === null || value === undefined ? "" : String(value);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvLine = (cells: unknown[]) => cells.map(csvCell).join(",");

export const EXPORT_HEADER = [
    "Name", "Headline", "Company", "Location", "Status", "Campaign", "LinkedIn URL", "Email", "Score",
    "Added", "Profile viewed", "Request sent", "Connected", "Last follow-up", "Replied", "Notes", "Messages sent",
];
const day = (v: unknown) => iso(v)?.slice(0, 10) ?? "";

/**
 * CSV of the leads behind the current filters (the Outreach view's filtered set), one row per lead like the old export,
 * newest activity first, capped at EXPORT_MAX. Validation happens here, before any byte is sent; rows are then read in
 * chunks of 2000 and streamed.
 */
export async function exportOutreach(ctx: CrmContext, input: { filters?: ListFilters; view_id?: string }) {
    const { filters } = await withView(ctx, { filters: input.filters, view_id: input.view_id });
    const scope = await buildScope(ctx, filters, true);
    const where = scope.where.join(" AND ");
    const c = (await query(`SELECT COUNT(*) AS n ${FROM} WHERE ${where}`, scope.params)) as any[];
    const matching = Number(c[0]?.n ?? 0);
    const campaigns = await loadCampaigns(ctx.workspaceId);
    async function* lines(): AsyncGenerator<string> {
        yield "﻿" + csvLine(EXPORT_HEADER) + "\r\n";
        for (let offset = 0; offset < Math.min(matching, EXPORT_MAX); offset += EXPORT_CHUNK) {
            const rows = (await query(
                `SELECT l.name, l.headline, l.current_company, l.location, l.status, l.campaign_id, l.lead_sheet_id, l.profile_url, l.email, ls.total_score,
                        l.created_at, l.profile_viewed_date, l.sent_date, l.accepted_date, l.last_follow_up_date, l.response_date, l.notes,
                        l.sent_follow_up_indexes, l.has_connection_note, l.inmail_sent_date
                   ${FROM} LEFT JOIN lead_scores ls ON ls.lead_id = l.id WHERE ${where}
                  ORDER BY l.updated_at DESC, l.id ASC LIMIT ? OFFSET ?`,
                [...scope.params, Math.min(EXPORT_CHUNK, EXPORT_MAX - offset), offset],
            )) as any[];
            if (rows.length === 0) break;
            yield rows
                .map((l) =>
                    csvLine([
                        l.name, l.headline, l.current_company, l.location, statusLabel(l.status), campaignFor(l, campaigns)?.name ?? "",
                        l.profile_url, l.email, l.total_score ?? "", day(l.created_at), day(l.profile_viewed_date), day(l.sent_date),
                        day(l.accepted_date), day(l.last_follow_up_date), day(l.response_date), l.notes, leadMessagesSent(l),
                    ]),
                )
                .join("\r\n") + "\r\n";
            if (rows.length < EXPORT_CHUNK) break;
        }
    }
    return { stream: Readable.from(lines()), matching, truncated: matching > EXPORT_MAX };
}
