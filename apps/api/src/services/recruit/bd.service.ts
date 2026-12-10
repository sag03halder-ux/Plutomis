/**
 * Agency mode: business development, "Find clients". Companies that are hiring right now, with their likely hiring managers, from two sources:
 *
 *   1. The workspace's own Daily ICP leads (no LinkedIn call, read only): every Daily ICP lead found through a job posting carries the role, the posting
 *      link and the day it was found (signal_job_title, signal_job_url, daily_batch_date) and is a decision maker at that company. Grouped by company.
 *      Nothing about Daily ICP leads changes: this only reads the leads already delivered to this workspace's sheets.
 *   2. A LinkedIn jobs search a person runs with the Search button: ONE call of the same shape the Daily ICP leads run sends ({ api: "classic",
 *      category: "jobs", keywords }), through the Recruit gateway, counted against the account's Recruit budget and refused when the account's shared
 *      daily row is full (gateway.ts). "Find hiring managers" for one company is one more counted call ({ api: "classic", category: "people", keywords,
 *      company: [id] }, as the daily run's people search).
 *
 * "Add as client" makes a prospect client (clients.service). "Save as list" puts the chosen people in a new list (the existing importer), so outreach
 * runs through the existing campaigns and only when a person starts it.
 */
import { query, queryOne } from "@plutomis/db";
import { CrmError, badRequest, notFound, requireWrite, type CrmContext } from "../crm/common.js";
import { insertLeadSheet } from "../lead-sheets.service.js";
import { importLeadsToCampaign } from "../import-leads-to-campaign.service.js";
import { usableLogger } from "../fundraising/save-list.service.js";
import { LinkedInBudgetExhausted, LinkedInRateLimited } from "../../lib/linkedin-limits.js";
import { parsePostedAt } from "../../lib/buying-signals.js";
import { recruitCallsLeft, recruitGateway } from "./gateway.js";
import { requireAgency } from "./clients.service.js";
import { clientNameKey, domainOf } from "./fees.js";
import { cleanText, toCandidateProfile } from "./profile.js";

export const BD_LIST_SOURCE = "recruit_bd";
const ICP_SHEET = "icp_daily";
const marks = (xs: unknown[]) => xs.map(() => "?").join(",");
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);

export interface HiringPerson { profile_id: string | null; lead_id: string | null; name: string; headline: string | null; location: string | null; profile_url: string | null; picture_url: string | null }
export interface HiringRole { title: string; url: string | null; posted_at: string | null; location: string | null }
export interface HiringCompany {
    key: string;
    name: string;
    linkedin_company_id: string | null;
    website: string | null;
    industry: string | null;
    headcount: number | null;
    roles: HiringRole[];
    people: HiringPerson[];
    client: { id: string; name: string; owner_id: string | null; status: string } | null;
    source: "daily_leads" | "linkedin";
}

/** Existing clients matching these companies (LinkedIn company id, website domain or name), for the "already a client" mark and the ownership warning. */
async function clientMatches(ctx: CrmContext, companies: Array<{ key: string; name: string; linkedin_company_id: string | null; website: string | null }>) {
    const rows = await query<any>("SELECT id, name, name_key, domain, linkedin_company_id, owner_id, status FROM recruit_clients WHERE workspace_id = ? LIMIT 2000", [ctx.workspaceId]);
    const out = new Map<string, HiringCompany["client"]>();
    for (const c of companies) {
        const key = clientNameKey(c.name);
        const dom = domainOf(c.website);
        const hit = rows.find((r: any) => (c.linkedin_company_id && r.linkedin_company_id === c.linkedin_company_id) || (dom && r.domain === dom) || (key && r.name_key === key));
        if (hit) out.set(c.key, { id: String(hit.id), name: String(hit.name), owner_id: hit.owner_id ?? null, status: String(hit.status) });
    }
    return out;
}

/** Hiring companies from the workspace's Daily ICP leads of the last `days` days (1 to 90). No LinkedIn call. */
export async function hiringFromDailyLeads(ctx: CrmContext, f: { q?: string; days?: number } = {}) {
    await requireAgency(ctx);
    const days = Math.min(Math.max(Math.floor(Number(f.days ?? 30)) || 30, 1), 90);
    const sheets = (await query<any>("SELECT id FROM lead_sheets WHERE workspace_id = ? AND source_type = ? LIMIT 200", [ctx.workspaceId, ICP_SHEET])).map((r: any) => String(r.id));
    if (!sheets.length) return { companies: [] as HiringCompany[], sheets: 0, days };
    const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const leads = await query<any>(
        `SELECT id, profile_id, name, headline, location, profile_url, profile_picture_url, current_company, company_id, company_website, company_industry, company_headcount, signal_job_title, signal_job_url, daily_batch_date
         FROM leads WHERE workspace_id = ? AND lead_sheet_id IN (${marks(sheets)}) AND signal_job_title IS NOT NULL AND daily_batch_date >= ? ORDER BY daily_batch_date DESC LIMIT 1500`,
        [ctx.workspaceId, ...sheets, since],
    );
    const q = (f.q ?? "").trim().toLowerCase();
    const byCompany = new Map<string, HiringCompany>();
    for (const l of leads) {
        const name = cleanText(l.current_company, 200);
        if (!name) continue;
        if (q && ![name, l.signal_job_title, l.company_industry].some((v) => String(v ?? "").toLowerCase().includes(q))) continue;
        const key = l.company_id ? `li:${l.company_id}` : `name:${clientNameKey(name)}`;
        const c: HiringCompany = byCompany.get(key) ?? { key, name, linkedin_company_id: l.company_id ? String(l.company_id) : null, website: l.company_website ?? null, industry: l.company_industry ?? null, headcount: l.company_headcount === null || l.company_headcount === undefined ? null : Number(l.company_headcount), roles: [], people: [], client: null, source: "daily_leads" as const };
        const title = cleanText(l.signal_job_title, 200);
        if (title && !c.roles.some((r) => r.title === title)) c.roles.push({ title, url: l.signal_job_url ?? null, posted_at: iso(l.daily_batch_date), location: null });
        if (!c.people.some((p) => p.profile_id && p.profile_id === l.profile_id)) {
            c.people.push({ profile_id: l.profile_id ?? null, lead_id: String(l.id), name: cleanText(l.name, 200) || "LinkedIn member", headline: l.headline ?? null, location: l.location ?? null, profile_url: l.profile_url ?? null, picture_url: l.profile_picture_url ?? null });
        }
        byCompany.set(key, c);
    }
    const companies = [...byCompany.values()].slice(0, 200);
    const clients = await clientMatches(ctx, companies);
    for (const c of companies) c.client = clients.get(c.key) ?? null;
    return { companies, sheets: sheets.length, days };
}

async function accountOf(ctx: CrmContext, id: string | null | undefined) {
    if (!id) throw new CrmError(409, "no_account", "Choose the LinkedIn account to search with");
    const acc = await queryOne<any>("SELECT id, account_id FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? AND workspace_id = ?) LIMIT 1", [id, ctx.workspaceId]);
    if (!acc || !acc.account_id) throw notFound("LinkedIn account");
    return acc;
}

function limitsError(err: unknown, log?: any): CrmError {
    if (err instanceof CrmError) return err;
    if (err instanceof LinkedInBudgetExhausted) return new CrmError(429, "linkedin_budget", "This LinkedIn account has used today's Recruit budget. It resets at 00:00 UTC, or use another account.");
    if (err instanceof LinkedInRateLimited) return new CrmError(429, "linkedin_rate_limited", "LinkedIn asked us to slow down for this account. Try again later.");
    usableLogger(log).warn({ err: String((err as any)?.message ?? err).slice(0, 300) }, "[RECRUIT_BD] LinkedIn call failed");
    return new CrmError(503, "linkedin_error", "LinkedIn did not accept the search. Try again, or change the keywords.");
}

/** A LinkedIn job posting as the page shows it. Pure. */
export function toHiringRole(item: any): { company_id: string | null; company: string | null; role: HiringRole } | null {
    if (!item || typeof item !== "object") return null;
    const title = cleanText(item.title ?? item.job_title, 200);
    if (!title) return null;
    const co = item.company;
    const company = typeof co === "string" ? cleanText(co, 200) : cleanText(co?.name ?? item.company_name, 200);
    const companyId = co && typeof co === "object" && co.id !== undefined && co.id !== null ? String(co.id).slice(0, 64) : null;
    const posted = parsePostedAt(item.posted_at ?? item.published_at ?? item.listed_at);
    const url = typeof item.url === "string" && /^https:\/\/([a-z0-9-]+\.)*linkedin\.com\//i.test(item.url) ? item.url.slice(0, 500) : item.id ? `https://www.linkedin.com/jobs/view/${encodeURIComponent(String(item.id))}` : null;
    return { company_id: companyId, company: company || null, role: { title, url, posted_at: posted ? posted.toISOString() : null, location: cleanText(typeof item.location === "object" ? item.location?.name : item.location, 200) || null } };
}

export interface JobsSearchInput { keywords: string; account_id: string; location_ids?: string[]; posted_within_days?: number | null; cursor?: string | null }

/** One page of a LinkedIn jobs search (one counted call), grouped by company. A person pressed Search. */
export async function searchHiringCompanies(ctx: CrmContext, input: JobsSearchInput, log?: any) {
    requireWrite(ctx);
    await requireAgency(ctx);
    const keywords = cleanText(input.keywords, 200);
    if (!keywords) throw badRequest("Type the roles to look for, for example: backend engineer");
    const acc = await accountOf(ctx, input.account_id);
    const body: Record<string, unknown> = { api: "classic", category: "jobs", keywords, sort_by: "date" };
    const locs = (input.location_ids ?? []).filter((x) => /^\d{1,20}$/.test(x)).slice(0, 5);
    if (locs.length) body.location = locs;
    if (input.posted_within_days) body.date_posted = Math.min(Math.max(Math.floor(input.posted_within_days), 1), 30);
    let res: any;
    try {
        res = await recruitGateway().search(String(acc.account_id), body, input.cursor ?? null, 25);
    } catch (err) {
        throw limitsError(err, log);
    }
    const byCompany = new Map<string, HiringCompany>();
    for (const it of Array.isArray(res?.items) ? res.items : []) {
        const j = toHiringRole(it);
        if (!j || !j.company) continue;
        const key = j.company_id ? `li:${j.company_id}` : `name:${clientNameKey(j.company)}`;
        const c: HiringCompany = byCompany.get(key) ?? { key, name: j.company, linkedin_company_id: j.company_id, website: null, industry: null, headcount: null, roles: [], people: [], client: null, source: "linkedin" as const };
        if (!c.roles.some((r) => r.title === j.role.title)) c.roles.push(j.role);
        byCompany.set(key, c);
    }
    const companies = [...byCompany.values()];
    const clients = await clientMatches(ctx, companies);
    for (const c of companies) c.client = clients.get(c.key) ?? null;
    return { companies, cursor: typeof res?.cursor === "string" && res.cursor ? res.cursor : null, calls_left: await recruitCallsLeft(String(acc.account_id)) };
}

export const DEFAULT_MANAGER_KEYWORDS = "head OR director OR VP OR manager OR founder OR talent";

/** The likely hiring managers at one company (one counted call). A person pressed the button. */
export async function findHiringManagers(ctx: CrmContext, input: { company_id: string; account_id: string; keywords?: string | null }, log?: any) {
    requireWrite(ctx);
    await requireAgency(ctx);
    if (!/^\d{1,20}$/.test(String(input.company_id))) throw badRequest("This company has no LinkedIn id, so its people cannot be searched");
    const acc = await accountOf(ctx, input.account_id);
    let res: any;
    try {
        res = await recruitGateway().search(String(acc.account_id), { api: "classic", category: "people", keywords: cleanText(input.keywords, 200) || DEFAULT_MANAGER_KEYWORDS, company: [String(input.company_id)] }, null, 10);
    } catch (err) {
        throw limitsError(err, log);
    }
    const people: HiringPerson[] = [];
    for (const it of Array.isArray(res?.items) ? res.items : []) {
        const p = toCandidateProfile(it);
        if (!p) continue;
        people.push({ profile_id: p.profile_id, lead_id: null, name: p.name, headline: p.headline || null, location: p.location || null, profile_url: p.profile_url, picture_url: p.picture_url });
    }
    return { people, calls_left: await recruitCallsLeft(String(acc.account_id)) };
}

/** Puts the chosen people in a new list for outreach. Nobody is contacted: a person starts a campaign on the list. */
export async function saveOutreachList(ctx: CrmContext, input: { name: string; people: HiringPerson[]; linkedin_account_id?: string | null }, log?: any) {
    requireWrite(ctx);
    await requireAgency(ctx);
    const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 255);
    if (!name) throw badRequest("Give the list a name");
    const people = (input.people ?? []).filter((p) => p?.profile_id && p?.name).slice(0, 200);
    if (!people.length) throw badRequest("Choose at least one person with a LinkedIn profile");
    if (input.linkedin_account_id) {
        const acc = await queryOne<any>("SELECT id FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? AND workspace_id = ?) LIMIT 1", [input.linkedin_account_id, ctx.workspaceId]);
        if (!acc) throw notFound("LinkedIn account");
    }
    const sheet = await insertLeadSheet(ctx.workspaceId, { name, source_type: BD_LIST_SOURCE, linkedin_account_id: input.linkedin_account_id || undefined });
    const result: any = await importLeadsToCampaign(null, {
        lead_sheet_id: sheet.id,
        profiles: people.map((p) => ({ id: String(p.profile_id), name: cleanText(p.name, 200), profile_url: p.profile_url, profile_picture_url: p.picture_url, headline: p.headline, location: p.location })),
    }, usableLogger(log));
    if (result && result.success === false) throw new CrmError(500, "import_failed", result.error || "Could not add these people to the list");
    const n = await queryOne<any>("SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND lead_sheet_id = ?", [ctx.workspaceId, sheet.id]);
    return { lead_sheet_id: String(sheet.id), name, added: Number(n?.n ?? 0) };
}
