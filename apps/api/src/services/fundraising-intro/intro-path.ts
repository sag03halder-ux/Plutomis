/**
 * Warm intro: the shortest path from the founder to an investor, worked out ONLY from data Plutomis already holds for the workspace.
 *   - the lead (already a 1st degree connection? how many shared connections did LinkedIn report when the lead was added),
 *   - the fund's portfolio founders (curated, feature 3) matched by LinkedIn public id against the workspace's own CONNECTED leads,
 *   - the fund's other people (curated, feature 1) matched the same way.
 * No LinkedIn call is made and nothing is bought. LinkedIn gives us a COUNT of shared connections through the provider, never their names, so
 * the answer says the count and where LinkedIn lists them. A profile refresh would be a profile view against the account's budget, so there is none:
 * the answer says how old the numbers are instead.
 *
 * Tenancy: leads, people and connections are always read with workspace_id. The curated tables are global reference data.
 */
import { query, queryOne } from "@plutomis/db";
import { notFound, personInWorkspace, type CrmContext } from "../crm/common.js";
import { isPlainId, linkedinPublicId } from "./linkedin-id.js";
import { tableExists } from "./tables.js";
import { confirmedSql } from "../fundraising/evidence.js";

export type RouteKind = "direct" | "colleague" | "portfolio_founder" | "mutual";

export interface IntroRoute {
    kind: RouteKind;
    /** the connected lead the founder would message: absent for "mutual" (LinkedIn gives a count, not names) */
    lead_id?: string;
    person_id?: string | null;
    name?: string;
    title?: string | null;
    company?: string;
    year?: number;
    profile_url?: string | null;
    /** a short sentence the panel shows and the draft is built from */
    why: string;
}

export interface Founder { name: string; linkedin_url: string | null }
export interface FounderEntry { name: string; company: string; year: number; linkedin_url: string | null; id: string | null }
export interface ColleagueEntry { fund_person_id: string; name: string; title: string | null; decision_maker: boolean; id: string | null }
export interface ConnectedLead { id: string; name: string; person_id: string | null; profile_url: string | null }

/** Rank of each kind: lower is better. A connected partner at the fund beats a portfolio founder, who beats any other colleague. */
const KIND_RANK = { direct: 1, colleague_dm: 2, portfolio_founder: 3, colleague: 4, mutual: 5 } as const;

export function parseFounders(raw: unknown): Founder[] {
    if (raw === null || raw === undefined || raw === "") return [];
    let data: unknown = raw;
    if (typeof raw === "string") {
        try {
            data = JSON.parse(raw);
        } catch {
            return [];
        }
    }
    if (!Array.isArray(data)) return [];
    const out: Founder[] = [];
    for (const f of data) {
        const name = typeof (f as any)?.name === "string" ? (f as any).name.trim().slice(0, 255) : "";
        if (!name) continue;
        const url = typeof (f as any)?.linkedin_url === "string" && (f as any).linkedin_url.trim() ? (f as any).linkedin_url.trim().slice(0, 500) : null;
        out.push({ name, linkedin_url: url });
    }
    return out;
}

export interface RouteInput {
    lead: { id: string; name: string; connected: boolean; shared: number; profile_url?: string | null };
    fundName: string;
    founders: FounderEntry[];
    colleagues: ColleagueEntry[];
    /** connected leads of the workspace, by lower-case LinkedIn public id */
    connected: Map<string, ConnectedLead>;
    /** the investor's own fund person row and public id: never their own route */
    selfFundPersonId?: string | null;
    selfPublicId?: string | null;
}

/** Pure: the routes in order, best first. A lead is never listed twice and the investor is never their own route. */
export function buildRoutes(i: RouteInput): IntroRoute[] {
    const ranked: { rank: number; sort: [number, string]; route: IntroRoute }[] = [];
    const push = (rank: number, sortYear: number, sortName: string, route: IntroRoute) => ranked.push({ rank, sort: [sortYear, sortName.toLowerCase()], route });

    if (i.lead.connected) {
        push(KIND_RANK.direct, 0, i.lead.name, {
            kind: "direct", lead_id: i.lead.id, name: i.lead.name, profile_url: i.lead.profile_url ?? null,
            why: `You are already connected to ${i.lead.name} on LinkedIn, so you can message them directly.`,
        });
    }
    for (const f of i.founders) {
        const hit = f.id ? i.connected.get(f.id) : undefined;
        if (!hit || hit.id === i.lead.id || (i.selfPublicId && f.id === i.selfPublicId)) continue;
        push(KIND_RANK.portfolio_founder, -f.year, hit.name || f.name, {
            kind: "portfolio_founder", lead_id: hit.id, person_id: hit.person_id, name: hit.name || f.name, company: f.company, year: f.year, profile_url: hit.profile_url,
            why: `${hit.name || f.name} founded ${f.company}, which ${i.fundName} backed in ${f.year}, and you are connected on LinkedIn.`,
        });
    }
    for (const c of i.colleagues) {
        const hit = c.id ? i.connected.get(c.id) : undefined;
        if (!hit || hit.id === i.lead.id || c.fund_person_id === i.selfFundPersonId || (i.selfPublicId && c.id === i.selfPublicId)) continue;
        push(c.decision_maker ? KIND_RANK.colleague_dm : KIND_RANK.colleague, 0, c.name, {
            kind: "colleague", lead_id: hit.id, person_id: hit.person_id, name: c.name, title: c.title, profile_url: hit.profile_url,
            why: `${c.name}${c.title ? `, ${c.title},` : ""} is at ${i.fundName} and you are connected on LinkedIn.`,
        });
    }
    ranked.sort((a, b) => a.rank - b.rank || a.sort[0] - b.sort[0] || (a.sort[1] < b.sort[1] ? -1 : a.sort[1] > b.sort[1] ? 1 : 0));

    const seen = new Set<string>();
    const routes: IntroRoute[] = [];
    for (const r of ranked) {
        const key = r.route.lead_id as string;
        if (seen.has(key)) continue;
        seen.add(key);
        routes.push(r.route);
    }
    if (!i.lead.connected && i.lead.shared > 0) {
        routes.push({
            kind: "mutual", profile_url: i.lead.profile_url ?? null,
            why: `You share ${i.lead.shared} connection${i.lead.shared === 1 ? "" : "s"} with ${i.lead.name}. LinkedIn shows who they are on their profile; it does not share the names with Plutomis.`,
        });
    }
    return routes;
}

const iso = (v: unknown) => {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(v as string);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export const SHARED_STALE_DAYS = 30;

/** The workspace's CONNECTED leads whose LinkedIn public id is one of `ids` (by profile_url, or by profile_id when that holds the public id). */
export async function connectedLeadsByPublicId(workspaceId: string, ids: string[]): Promise<Map<string, ConnectedLead>> {
    const wanted = [...new Set(ids.filter(Boolean))];
    const wantedSet = new Set(wanted);
    const found = new Map<string, ConnectedLead>();
    for (let i = 0; i < wanted.length; i += 100) {
        const chunk = wanted.slice(i, i + 100);
        const plainChunk = chunk.filter(isPlainId);
        const rows = await query<any>(
            `SELECT id, name, person_id, profile_url, profile_id FROM leads
              WHERE workspace_id = ? AND connection_status = 'connected'
                AND (LOWER(profile_id) IN (${chunk.map(() => "?").join(",")})${plainChunk.length ? " OR LOWER(profile_url) REGEXP ?" : ""})
              ORDER BY created_at ASC, id ASC`,
            [workspaceId, ...chunk, ...(plainChunk.length ? [`linkedin\\.com/in/(${plainChunk.join("|")})(/|\\?|#|$)`] : [])],
        );
        for (const r of rows) {
            const key = linkedinPublicId(r.profile_url) ?? String(r.profile_id ?? "").toLowerCase();
            const alt = String(r.profile_id ?? "").toLowerCase();
            for (const k of [key, alt]) {
                if (k && wantedSet.has(k) && !found.has(k)) found.set(k, { id: String(r.id), name: String(r.name ?? ""), person_id: r.person_id ? String(r.person_id) : null, profile_url: r.profile_url ?? null });
            }
        }
    }
    return found;
}

export interface IntroPath {
    investor: true;
    lead: { id: string; person_id: string | null; name: string; profile_url: string | null; connected: boolean; connected_since: string | null };
    fund: { id: string; name: string; slug: string | null };
    investor_person: { id: string; name: string; title: string | null } | null;
    routes: IntroRoute[];
    best: IntroRoute | null;
    shared_connections: { count: number; as_of: string | null; stale: boolean } | null;
    portfolio: { available: boolean; founders_total: number; founders_connected: number; top_sector: string | null };
    portfolio_founders: { name: string; company: string; year: number; linkedin_url: string | null; connected: boolean }[];
    connections: { count: number; latest_added_at: string | null };
    needs_connections: boolean;
}
export type IntroPathAnswer = IntroPath | { investor: false };

/** The path for one lead of the workspace. `{ investor: false }` when the lead is not a fundraising target (or the funds feature is not installed yet). */
export async function introPathForLead(ctx: CrmContext, leadId: string, now = new Date()): Promise<IntroPathAnswer> {
    const lead = await queryOne<any>(
        "SELECT id, name, profile_url, profile_id, person_id, connection_status, accepted_date, shared_connections_count, created_at FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1",
        [leadId, ctx.workspaceId],
    );
    if (!lead) throw notFound("Investor");
    if (!(await tableExists("fundraising_targets")) || !(await tableExists("vc_funds"))) return { investor: false };
    const target = await queryOne<any>("SELECT fund_id, fund_person_id FROM fundraising_targets WHERE workspace_id = ? AND lead_id = ? LIMIT 1", [ctx.workspaceId, leadId]);
    if (!target) return { investor: false };
    const fund = await queryOne<any>("SELECT id, name, slug FROM vc_funds WHERE id = ? LIMIT 1", [target.fund_id]);
    if (!fund) return { investor: false };
    const person = target.fund_person_id ? await queryOne<any>(`SELECT id, name, title, linkedin_url, profile_id FROM vc_fund_people WHERE id = ? AND ${confirmedSql()} LIMIT 1`, [target.fund_person_id]) : null;

    const portfolioAvailable = await tableExists("vc_portfolio");
    const deals = portfolioAvailable ? await query<any>(`SELECT company, year, sector, founders_json FROM vc_portfolio WHERE fund_id = ? AND ${confirmedSql()} ORDER BY year DESC, company ASC LIMIT 2000`, [fund.id]) : [];
    const founders: FounderEntry[] = deals.flatMap((d: any) =>
        parseFounders(d.founders_json).map((f) => ({ name: f.name, company: String(d.company), year: Number(d.year), linkedin_url: f.linkedin_url, id: linkedinPublicId(f.linkedin_url) })),
    );
    const people = await query<any>(`SELECT id, name, title, decision_maker, linkedin_url, profile_id FROM vc_fund_people WHERE fund_id = ? AND ${confirmedSql()} ORDER BY name ASC LIMIT 500`, [fund.id]);
    const colleagues: ColleagueEntry[] = people.map((p: any) => ({
        fund_person_id: String(p.id), name: String(p.name), title: p.title ?? null, decision_maker: Number(p.decision_maker) === 1,
        id: (p.profile_id ? String(p.profile_id).toLowerCase() : null) || linkedinPublicId(p.linkedin_url),
    }));

    const selfPublicId = linkedinPublicId(lead.profile_url) ?? (person ? (person.profile_id ? String(person.profile_id).toLowerCase() : linkedinPublicId(person.linkedin_url)) : null);
    const connected = await connectedLeadsByPublicId(ctx.workspaceId, [...founders.map((f) => f.id), ...colleagues.map((c) => c.id)].filter(Boolean) as string[]);
    const stats = await queryOne<any>("SELECT COUNT(*) AS n, MAX(created_at) AS latest FROM leads WHERE workspace_id = ? AND connection_status = 'connected'", [ctx.workspaceId]);
    const connectionCount = Number(stats?.n ?? 0);

    const isConnected = lead.connection_status === "connected";
    const shared = Math.max(0, Number(lead.shared_connections_count ?? 0) || 0);
    const routes = buildRoutes({
        lead: { id: String(lead.id), name: String(lead.name), connected: isConnected, shared, profile_url: lead.profile_url ?? null },
        fundName: String(fund.name), founders, colleagues, connected, selfFundPersonId: target.fund_person_id ?? null, selfPublicId,
    });

    const sectors = new Map<string, number>();
    for (const d of deals) if (d.sector) sectors.set(String(d.sector), (sectors.get(String(d.sector)) ?? 0) + 1);
    const topSector = [...sectors.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
    const addedAt = lead.created_at instanceof Date ? lead.created_at : lead.created_at ? new Date(lead.created_at) : null;
    const staleMs = SHARED_STALE_DAYS * 86_400_000;

    return {
        investor: true,
        lead: { id: String(lead.id), person_id: lead.person_id ? String(lead.person_id) : null, name: String(lead.name), profile_url: lead.profile_url ?? null, connected: isConnected, connected_since: iso(lead.accepted_date) },
        fund: { id: String(fund.id), name: String(fund.name), slug: fund.slug ?? null },
        investor_person: person ? { id: String(person.id), name: String(person.name), title: person.title ?? null } : null,
        routes,
        best: routes[0] ?? null,
        shared_connections: shared > 0 ? { count: shared, as_of: iso(addedAt), stale: !addedAt || now.getTime() - addedAt.getTime() > staleMs } : null,
        portfolio: {
            available: portfolioAvailable,
            founders_total: founders.length,
            founders_connected: routes.filter((r) => r.kind === "portfolio_founder").length,
            top_sector: topSector,
        },
        portfolio_founders: founders.slice(0, 200).map((f) => ({ name: f.name, company: f.company, year: f.year, linkedin_url: f.linkedin_url, connected: !!(f.id && connected.has(f.id)) })),
        connections: { count: connectionCount, latest_added_at: iso(stats?.latest) },
        needs_connections: connectionCount === 0,
    };
}

/** The path for a CRM person: their investor lead, or `{ investor: false }` for anyone who is not an investor. A foreign or missing person is a 404. */
export async function introPathForPerson(ctx: CrmContext, personId: string, now = new Date()): Promise<IntroPathAnswer> {
    await personInWorkspace(ctx.workspaceId, personId);
    if (!(await tableExists("fundraising_targets"))) return { investor: false };
    const leads = await query<any>("SELECT id FROM leads WHERE workspace_id = ? AND person_id = ? ORDER BY created_at ASC LIMIT 50", [ctx.workspaceId, personId]);
    if (leads.length === 0) return { investor: false };
    const targets = await query<any>(
        `SELECT lead_id FROM fundraising_targets WHERE workspace_id = ? AND lead_id IN (${leads.map(() => "?").join(",")})`,
        [ctx.workspaceId, ...leads.map((l: any) => l.id)],
    );
    if (targets.length === 0) return { investor: false };
    const targetIds = new Set(targets.map((t: any) => String(t.lead_id)));
    // the first lead of the person that is a target (oldest first: stable)
    const pick = leads.find((l: any) => targetIds.has(String(l.id)));
    return introPathForLead(ctx, String(pick.id), now);
}

