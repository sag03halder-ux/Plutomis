/**
 * Agency mode: clients (migration 121). A client is a company the agency recruits for: website, contacts, fee terms (a percentage of the first year's
 * salary or a fixed fee), guarantee period, notes, an owner. Jobs point at their client (recruit_jobs.client_id).
 *
 * Workspace-scoped through the verified request; a client of another workspace answers the same 404 as a missing one. Viewers read; members and up
 * write; only the owner of a client or an owner/admin of the workspace can give it to someone else or delete it. Adding a client that looks like one a
 * colleague already has (same name key, website domain or LinkedIn company) is allowed: the answer carries a warning naming the owner and the last touch.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { CrmError, assertMember, badRequest, isAdmin, notFound, requireWrite, type CrmContext } from "../crm/common.js";
import { modeOf } from "./agency-mode.js";
import { FEE_TYPES, clientNameKey, domainOf, type FeeType } from "./fees.js";
import { touchClient } from "./pool-core.js";

export const CLIENT_STATUSES = ["prospect", "active", "paused", "inactive"] as const;
export type ClientStatus = (typeof CLIENT_STATUSES)[number];
const MAX_CLIENTS = 2000;
const MAX_CONTACTS = 10;

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
const marks = (xs: unknown[]) => xs.map(() => "?").join(",");
const parse = <T>(raw: unknown, fallback: T): T => {
    if (!raw) return fallback;
    try {
        return (typeof raw === "string" ? JSON.parse(raw) : raw) ?? fallback;
    } catch {
        return fallback;
    }
};

/** Every agency route and tool goes through this: outside agency mode the agency data does not exist. */
export async function requireAgency(ctx: Pick<CrmContext, "workspaceId">): Promise<void> {
    if ((await modeOf(ctx)) !== "agency") throw new CrmError(409, "agency_mode_off", "This is part of agency mode. An owner or admin can turn it on in Recruit settings.");
}

export interface Contact { name: string; title: string | null; email: string | null; phone: string | null }

export interface ClientInput {
    name?: string;
    website?: string | null;
    linkedin_company_id?: string | null;
    status?: ClientStatus;
    contacts?: Array<Partial<Contact>>;
    fee_type?: FeeType | null;
    fee_percent?: number | null;
    fee_fixed?: number | null;
    fee_currency?: string | null;
    guarantee_days?: number | null;
    notes?: string | null;
    owner_id?: string | null;
}

export interface ClientView {
    id: string;
    name: string;
    website: string | null;
    domain: string | null;
    linkedin_company_id: string | null;
    status: ClientStatus;
    contacts: Contact[];
    fee: { type: FeeType | null; percent: number | null; fixed: number | null; currency: string | null };
    guarantee_days: number | null;
    notes: string | null;
    owner_id: string | null;
    last_touched_at: string | null;
    last_touched_by: string | null;
    jobs: { total: number; open: number };
    placements: number;
    created_at: string | null;
    updated_at: string | null;
}

const clean = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export function cleanContacts(xs: unknown): Contact[] {
    const out: Contact[] = [];
    for (const raw of Array.isArray(xs) ? xs : []) {
        const c = raw as Partial<Contact>;
        const name = clean(c?.name, 120);
        if (!name) continue;
        out.push({ name, title: clean(c?.title, 120) || null, email: clean(c?.email, 200).toLowerCase() || null, phone: clean(c?.phone, 40) || null });
        if (out.length >= MAX_CONTACTS) break;
    }
    return out;
}

function clientView(r: any, counts?: { total: number; open: number; placements: number }): ClientView {
    return {
        id: String(r.id),
        name: String(r.name),
        website: r.website ?? null,
        domain: r.domain ?? null,
        linkedin_company_id: r.linkedin_company_id ?? null,
        status: (CLIENT_STATUSES as readonly string[]).includes(r.status) ? r.status : "active",
        contacts: cleanContacts(parse(r.contacts_json, [])),
        fee: { type: (FEE_TYPES as readonly string[]).includes(r.fee_type) ? r.fee_type : null, percent: num(r.fee_percent), fixed: num(r.fee_fixed), currency: r.fee_currency ?? null },
        guarantee_days: num(r.guarantee_days),
        notes: r.notes ?? null,
        owner_id: r.owner_id ?? null,
        last_touched_at: iso(r.last_touched_at),
        last_touched_by: r.last_touched_by ?? null,
        jobs: { total: counts?.total ?? 0, open: counts?.open ?? 0 },
        placements: counts?.placements ?? 0,
        created_at: iso(r.created_at),
        updated_at: iso(r.updated_at),
    };
}

function columnsOf(input: ClientInput): Record<string, any> {
    const out: Record<string, any> = {};
    const set = (k: string, v: unknown) => { if (v !== undefined) out[k] = v; };
    if (input.name !== undefined) {
        const name = clean(input.name, 200);
        if (!name) throw badRequest("Give the client a name");
        set("name", name);
        set("name_key", clientNameKey(name) || name.toLowerCase());
    }
    if (input.website !== undefined) {
        const w = clean(input.website, 500);
        if (w && !domainOf(w)) throw badRequest("The website does not look like a web address");
        set("website", w || null);
        set("domain", w ? domainOf(w) : null);
    }
    set("linkedin_company_id", input.linkedin_company_id === undefined ? undefined : clean(input.linkedin_company_id, 64) || null);
    set("status", input.status);
    set("contacts_json", input.contacts === undefined ? undefined : JSON.stringify(cleanContacts(input.contacts)));
    set("fee_type", input.fee_type);
    set("fee_percent", input.fee_percent);
    set("fee_fixed", input.fee_fixed);
    set("fee_currency", input.fee_currency === undefined ? undefined : input.fee_currency ? String(input.fee_currency).toUpperCase().slice(0, 3) : null);
    set("guarantee_days", input.guarantee_days);
    set("notes", input.notes === undefined ? undefined : input.notes ? String(input.notes).slice(0, 10000) : null);
    return out;
}

/** A percentage fee needs its percentage, a fixed fee its amount; the other one is cleared so the terms never say two things. */
function checkFee(cols: Record<string, any>, before: any = {}) {
    const type = cols.fee_type !== undefined ? cols.fee_type : before.fee_type ?? null;
    if (type === "percent") {
        const pct = cols.fee_percent !== undefined ? cols.fee_percent : num(before.fee_percent);
        if (pct === null || pct === undefined) throw badRequest("Add the fee percentage");
        if (Number(pct) <= 0 || Number(pct) > 100) throw badRequest("The fee percentage must be between 0 and 100");
        if (cols.fee_type !== undefined) cols.fee_fixed = null;
    } else if (type === "fixed") {
        const fx = cols.fee_fixed !== undefined ? cols.fee_fixed : num(before.fee_fixed);
        if (fx === null || fx === undefined) throw badRequest("Add the fixed fee");
        if (cols.fee_type !== undefined) cols.fee_percent = null;
    } else if (cols.fee_type === null) {
        cols.fee_percent = null;
        cols.fee_fixed = null;
    }
}

export interface DuplicateWarning { id: string; name: string; owner_id: string | null; last_touched_at: string | null; match: "name" | "website" | "linkedin" }

/** Clients of the workspace that look like this one (same name key, website domain or LinkedIn company), except `excludeId`. */
export async function findSimilarClients(ctx: Pick<CrmContext, "workspaceId">, input: { name?: string | null; website?: string | null; linkedin_company_id?: string | null }, excludeId?: string): Promise<DuplicateWarning[]> {
    const key = input.name ? clientNameKey(input.name) : "";
    const domain = domainOf(input.website ?? null);
    const li = clean(input.linkedin_company_id, 64);
    const w: string[] = [];
    const p: any[] = [ctx.workspaceId];
    if (key) { w.push("name_key = ?"); p.push(key); }
    if (domain) { w.push("domain = ?"); p.push(domain); }
    if (li) { w.push("linkedin_company_id = ?"); p.push(li); }
    if (!w.length) return [];
    const rows = await query<any>(`SELECT id, name, name_key, domain, linkedin_company_id, owner_id, last_touched_at FROM recruit_clients WHERE workspace_id = ? AND (${w.join(" OR ")}) LIMIT 10`, p);
    return rows
        .filter((r: any) => String(r.id) !== excludeId)
        .map((r: any) => ({
            id: String(r.id), name: String(r.name), owner_id: r.owner_id ?? null, last_touched_at: iso(r.last_touched_at),
            match: li && r.linkedin_company_id === li ? "linkedin" : domain && r.domain === domain ? "website" : "name",
        }));
}

async function counts(ctx: CrmContext, ids: string[]) {
    const out = new Map<string, { total: number; open: number; placements: number }>(ids.map((id) => [id, { total: 0, open: 0, placements: 0 }]));
    if (!ids.length) return out;
    for (const r of await query<any>(`SELECT client_id, status, COUNT(*) AS n FROM recruit_jobs WHERE workspace_id = ? AND client_id IN (${marks(ids)}) GROUP BY client_id, status`, [ctx.workspaceId, ...ids])) {
        const c = out.get(String(r.client_id));
        if (!c) continue;
        c.total += Number(r.n);
        if (r.status === "open") c.open += Number(r.n);
    }
    for (const r of await query<any>(`SELECT client_id, COUNT(*) AS n FROM recruit_placements WHERE workspace_id = ? AND client_id IN (${marks(ids)}) GROUP BY client_id`, [ctx.workspaceId, ...ids])) {
        const c = out.get(String(r.client_id));
        if (c) c.placements = Number(r.n);
    }
    return out;
}

async function loadClientRow(ctx: CrmContext, id: string) {
    const row = await queryOne<any>("SELECT * FROM recruit_clients WHERE id = ? AND workspace_id = ? LIMIT 1", [id, ctx.workspaceId]);
    if (!row) throw notFound("Client");
    return row;
}

export interface ClientFilters { q?: string; status?: ClientStatus; owner_id?: string }

export async function listClients(ctx: CrmContext, f: ClientFilters = {}): Promise<ClientView[]> {
    await requireAgency(ctx);
    const w = ["workspace_id = ?"];
    const p: any[] = [ctx.workspaceId];
    if (f.status) { w.push("status = ?"); p.push(f.status); }
    if (f.owner_id) { w.push("owner_id = ?"); p.push(f.owner_id); }
    if (f.q) { w.push("(name LIKE ? OR domain LIKE ?)"); const like = `%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`; p.push(like, like); }
    const rows = await query<any>(`SELECT * FROM recruit_clients WHERE ${w.join(" AND ")} ORDER BY FIELD(status, 'active', 'prospect', 'paused', 'inactive'), name ASC LIMIT ${MAX_CLIENTS}`, p);
    const c = await counts(ctx, rows.map((r: any) => String(r.id)));
    return rows.map((r: any) => clientView(r, c.get(String(r.id))));
}

export async function getClient(ctx: CrmContext, id: string): Promise<ClientView> {
    await requireAgency(ctx);
    const row = await loadClientRow(ctx, id);
    return clientView(row, (await counts(ctx, [id])).get(id));
}

/** Creates a client owned by the person (or by `owner_id`, a member). Similar clients are a warning in the answer, never a refusal. */
export async function createClient(ctx: CrmContext, input: ClientInput): Promise<{ client: ClientView; similar: DuplicateWarning[] }> {
    requireWrite(ctx);
    await requireAgency(ctx);
    if (!clean(input.name, 200)) throw badRequest("Give the client a name");
    const n = await queryOne<any>("SELECT COUNT(*) AS n FROM recruit_clients WHERE workspace_id = ?", [ctx.workspaceId]);
    if (Number(n?.n ?? 0) >= MAX_CLIENTS) throw badRequest(`A workspace can have ${MAX_CLIENTS} clients. Mark old ones inactive and delete some to add more.`);
    if (input.owner_id) await assertMember(ctx.workspaceId, input.owner_id);
    const cols = columnsOf({ status: "active", ...input });
    checkFee(cols);
    const similar = await findSimilarClients(ctx, input);
    const id = randomUUID();
    const all: Record<string, any> = { id, workspace_id: ctx.workspaceId, ...cols, owner_id: input.owner_id || ctx.userId, created_by: ctx.userId, last_touched_by: ctx.userId };
    const keys = Object.keys(all);
    await execute(`INSERT INTO recruit_clients (${keys.join(", ")}, last_touched_at) VALUES (${marks(keys)}, NOW(3))`, Object.values(all));
    return { client: await getClient(ctx, id), similar: similar.filter((s) => s.owner_id !== ctx.userId) };
}

/** Owner changes: the client's owner or a workspace owner/admin, to a workspace member. */
function canReassign(ctx: CrmContext, row: any) {
    return isAdmin(ctx) || (row.owner_id ?? null) === ctx.userId || !row.owner_id;
}

export async function updateClient(ctx: CrmContext, id: string, input: ClientInput): Promise<{ client: ClientView; similar: DuplicateWarning[] }> {
    requireWrite(ctx);
    await requireAgency(ctx);
    const row = await loadClientRow(ctx, id);
    const cols = columnsOf(input);
    if (input.owner_id !== undefined && (input.owner_id ?? null) !== (row.owner_id ?? null)) {
        if (!canReassign(ctx, row)) throw new CrmError(403, "forbidden", "Only the client's owner or a workspace admin can give this client to someone else");
        if (input.owner_id) await assertMember(ctx.workspaceId, input.owner_id);
        cols.owner_id = input.owner_id || null;
    }
    checkFee(cols, row);
    if (Object.keys(cols).length) await execute(`UPDATE recruit_clients SET ${Object.keys(cols).map((k) => `${k} = ?`).join(", ")}, last_touched_at = NOW(3), last_touched_by = ? WHERE id = ? AND workspace_id = ?`, [...Object.values(cols), ctx.userId, id, ctx.workspaceId]);
    const similar = input.name !== undefined || input.website !== undefined || input.linkedin_company_id !== undefined ? await findSimilarClients(ctx, { name: input.name ?? row.name, website: input.website ?? row.website, linkedin_company_id: input.linkedin_company_id ?? row.linkedin_company_id }, id) : [];
    return { client: await getClient(ctx, id), similar };
}

/** Deletes a client (its owner or an admin). Its jobs stay, without a client; its placements keep the name for the revenue view. */
export async function deleteClient(ctx: CrmContext, id: string): Promise<{ deleted: true; jobs_unlinked: number }> {
    requireWrite(ctx);
    await requireAgency(ctx);
    const row = await loadClientRow(ctx, id);
    if (!canReassign(ctx, row)) throw new CrmError(403, "forbidden", "Only the client's owner or a workspace admin can delete this client");
    const res: any = await execute("UPDATE recruit_jobs SET client_id = NULL WHERE workspace_id = ? AND client_id = ?", [ctx.workspaceId, id]);
    await execute("UPDATE recruit_shortlists SET client_id = NULL WHERE workspace_id = ? AND client_id = ?", [ctx.workspaceId, id]);
    await execute("DELETE FROM recruit_clients WHERE id = ? AND workspace_id = ?", [id, ctx.workspaceId]);
    return { deleted: true, jobs_unlinked: Number(res?.affectedRows ?? 0) };
}

export { touchClient };
