/**
 * Attribution reads (migration 222): what one person did on the customer's site, and which sources their leads came from.
 *
 * A "lead" is a CRM person who was identified on a tracked site (identify() or a form submit); the date is when that first happened. A person merged into another is counted once, as the survivor.
 * Every statement is scoped by workspace_id. A hidden person counts as missing for members (as in the CRM); a person that was merged
 * into another is read through the survivor, together with the visitors that were linked to either id.
 */
import { query } from "@plutomis/db";
import { currentPersonId } from "../crm/identity.service.js";
import { personInWorkspace, iso, isAdmin, notFound } from "../crm/common.js";
import { earlierTouch, laterTouch, parseTouch, type Touch } from "../../lib/tracking.js";
import { TrackingError, type TrackingCtx } from "./sites.service.js";

const clamp = (v: number | undefined, def: number, max: number) => Math.min(Math.max(Math.trunc(Number.isFinite(v as number) ? (v as number) : def), 1), max);

function parseBefore(v: string | undefined): Date | null {
    if (!v) return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new TrackingError(400, "invalid_request", "before is not a valid date");
    return d;
}

export type PersonAttribution = {
    person_id: string;
    identified_at: string | null;
    identified_via: "identify" | "form" | null;
    /** true when the person was created over a site or per-IP allowance (created hidden for an admin to review) */
    spilled: boolean;
    first_touch: Touch | null;
    last_touch: Touch | null;
    visitors: { id: string; site_id: string; first_seen_at: string | null; last_seen_at: string | null; identified_at: string | null }[];
    sessions: {
        id: string; visitor_id: string; site_id: string; started_at: string | null; last_activity_at: string | null; page_count: number;
        landing_url: string | null; referrer: string | null; source: string | null; medium: string | null; campaign: string | null; term: string | null; content: string | null;
        click_ids: Record<string, string | null> | null; device: string | null; browser: string | null;
    }[];
    pages: { id: string; session_id: string; occurred_at: string | null; url: string; referrer: string | null; title: string | null }[];
};

export async function personAttribution(
    ctx: TrackingCtx, personId: string, opts: { sessions_limit?: number; pages_limit?: number; before?: string } = {},
): Promise<PersonAttribution> {
    const person = await personInWorkspace(ctx.workspaceId, personId);
    if (person.hidden && !isAdmin(ctx)) throw notFound("Person");
    const current = (await currentPersonId(ctx.workspaceId, personId)) ?? personId;
    const merged = (await query(`SELECT id FROM people WHERE workspace_id = ? AND merged_into = ? LIMIT 50`, [ctx.workspaceId, current])) as { id: string }[];
    const ids = [...new Set([personId, current, ...merged.map((m) => m.id)])];
    const marks = ids.map(() => "?").join(",");
    const before = parseBefore(opts.before);

    const attrRows = (await query(`SELECT * FROM person_attribution WHERE workspace_id = ? AND person_id IN (${marks})`, [ctx.workspaceId, ...ids])) as any[];
    let first: Touch | null = null, last: Touch | null = null, identifiedAt: Date | null = null, via: "identify" | "form" | null = null;
    for (const r of attrRows) {
        first = earlierTouch(first, parseTouch(r.first_touch_json));
        last = laterTouch(last, parseTouch(r.last_touch_json));
        const at = r.identified_at ? new Date(r.identified_at) : null;
        if (at && (!identifiedAt || at < identifiedAt)) { identifiedAt = at; via = r.identified_via; }
    }

    const visitors = (await query(
        `SELECT id, site_id, first_seen_at, last_seen_at, identified_at FROM tracking_visitors WHERE workspace_id = ? AND person_id IN (${marks}) ORDER BY first_seen_at LIMIT 50`,
        [ctx.workspaceId, ...ids],
    )) as any[];
    const visitorIds = visitors.map((v) => v.id);

    let sessions: any[] = [];
    let pages: any[] = [];
    if (visitorIds.length > 0) {
        const vm = visitorIds.map(() => "?").join(",");
        sessions = (await query(
            `SELECT id, visitor_id, site_id, started_at, last_activity_at, page_count, landing_url, referrer, utm_source, utm_medium, utm_campaign, utm_term, utm_content,
               click_ids_json, device, browser
             FROM tracking_sessions WHERE workspace_id = ? AND visitor_id IN (${vm})${before ? " AND started_at < ?" : ""}
             ORDER BY started_at DESC, id DESC LIMIT ?`,
            [ctx.workspaceId, ...visitorIds, ...(before ? [before] : []), clamp(opts.sessions_limit, 50, 200)],
        )) as any[];
        pages = (await query(
            `SELECT id, session_id, occurred_at, url, referrer, title FROM tracking_hits WHERE workspace_id = ? AND visitor_id IN (${vm})${before ? " AND occurred_at < ?" : ""}
             ORDER BY occurred_at DESC, id DESC LIMIT ?`,
            [ctx.workspaceId, ...visitorIds, ...(before ? [before] : []), clamp(opts.pages_limit, 100, 500)],
        )) as any[];
    }

    return {
        person_id: current,
        identified_at: iso(identifiedAt),
        identified_via: via,
        spilled: attrRows.some((r) => Number(r.spilled ?? 0) === 1),
        first_touch: first,
        last_touch: last ?? first,
        visitors: visitors.map((v) => ({ id: v.id, site_id: v.site_id, first_seen_at: iso(v.first_seen_at), last_seen_at: iso(v.last_seen_at), identified_at: iso(v.identified_at) })),
        sessions: sessions.map((s) => {
            let clicks: Record<string, string | null> | null = null;
            try { clicks = s.click_ids_json ? JSON.parse(s.click_ids_json) : null; } catch { clicks = null; }
            return {
                id: s.id, visitor_id: s.visitor_id, site_id: s.site_id, started_at: iso(s.started_at), last_activity_at: iso(s.last_activity_at), page_count: Number(s.page_count ?? 0),
                landing_url: s.landing_url ?? null, referrer: s.referrer ?? null, source: s.utm_source ?? null, medium: s.utm_medium ?? null, campaign: s.utm_campaign ?? null,
                term: s.utm_term ?? null, content: s.utm_content ?? null, click_ids: clicks, device: s.device ?? null, browser: s.browser ?? null,
            };
        }),
        pages: pages.map((p) => ({ id: String(p.id), session_id: p.session_id, occurred_at: iso(p.occurred_at), url: p.url, referrer: p.referrer ?? null, title: p.title ?? null })),
    };
}

export const REPORT_DIMENSIONS = ["source", "medium", "campaign"] as const;
export type ReportDimension = (typeof REPORT_DIMENSIONS)[number];
const MAX_RANGE_DAYS = 366;

export type LeadsReportInput = {
    from?: string;
    to?: string;
    /** which touch decides the row: the first ever (default) or the last campaign touch */
    model?: "first" | "last";
    group_by?: ReportDimension[];
    site_id?: string;
};

export type LeadsReport = {
    from: string;
    to: string;
    model: "first" | "last";
    group_by: ReportDimension[];
    total_leads: number;
    rows: { source?: string; medium?: string; campaign?: string; leads: number; via_form: number; via_identify: number }[];
};

const parseDay = (v: string, field: string, endOfDay: boolean): Date => {
    const m = /^(\d{4}-\d{2}-\d{2})(?:T.*)?$/.exec(v);
    const d = new Date(m && v.length === 10 ? `${m[1]}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z` : v);
    if (Number.isNaN(d.getTime())) throw new TrackingError(400, "invalid_request", `${field} is not a valid date`);
    return d;
};

/** Leads identified in [from, to], grouped by the chosen dimensions of the first (default) or last touch. Defaults to the last 30 days. */
export async function leadsReport(ctx: TrackingCtx, input: LeadsReportInput = {}, now = new Date()): Promise<LeadsReport> {
    const model = input.model ?? "first";
    if (model !== "first" && model !== "last") throw new TrackingError(400, "invalid_request", "model must be first or last");
    const groupBy = [...new Set(input.group_by && input.group_by.length > 0 ? input.group_by : REPORT_DIMENSIONS)];
    for (const g of groupBy) if (!(REPORT_DIMENSIONS as readonly string[]).includes(g)) throw new TrackingError(400, "invalid_request", `Cannot group by ${g}`);
    const to = input.to ? parseDay(input.to, "to", true) : now;
    const from = input.from ? parseDay(input.from, "from", false) : new Date(to.getTime() - 30 * 86_400_000);
    if (from > to) throw new TrackingError(400, "invalid_request", "from must not be after to");
    if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * 86_400_000) throw new TrackingError(400, "invalid_request", `The range can be at most ${MAX_RANGE_DAYS} days`);

    // A person merged into another (people.merged_into, followed up to two hops) is counted as the survivor, once: of all the attribution
    // rows that resolve to one survivor the earliest identified one is the lead. Visibility (hidden) is the survivor's. A person created hidden because a new-people cap was reached (spilled) is not a lead until an admin unhides them.
    const col = (d: ReportDimension) => `x.${model}_${d}`;
    const selectDims = groupBy.map((d) => `COALESCE(${col(d)}, '(not set)') AS \`${d}\``);
    const params: (string | Date)[] = [ctx.workspaceId, from, to];
    let extra = "";
    if (input.site_id) { extra += " AND x.site_id = ?"; params.push(input.site_id); }
    const visibility = isAdmin(ctx) ? "" : " AND s.hidden = 0";
    const rows = (await query(
        `SELECT ${selectDims.join(", ")}, COUNT(*) AS leads, SUM(x.identified_via = 'form') AS via_form, SUM(x.identified_via = 'identify') AS via_identify
         FROM (
           SELECT pa.*, s.hidden AS survivor_hidden, ROW_NUMBER() OVER (PARTITION BY COALESCE(m1.merged_into, p.merged_into, pa.person_id) ORDER BY pa.identified_at, pa.person_id) AS rn
           FROM person_attribution pa
           JOIN people p ON p.id = pa.person_id AND p.workspace_id = pa.workspace_id
           LEFT JOIN people m1 ON m1.id = p.merged_into AND m1.workspace_id = p.workspace_id
           JOIN people s ON s.id = COALESCE(m1.merged_into, p.merged_into, pa.person_id) AND s.workspace_id = pa.workspace_id AND s.merged_into IS NULL
           WHERE pa.workspace_id = ?${visibility}
         ) x
         WHERE x.rn = 1 AND NOT (x.spilled = 1 AND x.survivor_hidden = 1) AND x.identified_at >= ? AND x.identified_at <= ?${extra}
         GROUP BY ${groupBy.map((d) => `COALESCE(${col(d)}, '(not set)')`).join(", ")}
         ORDER BY leads DESC, ${groupBy.map((d) => `\`${d}\``).join(", ")} LIMIT 500`,
        params,
    )) as any[];
    const out = rows.map((r) => {
        const row: LeadsReport["rows"][number] = { leads: Number(r.leads), via_form: Number(r.via_form ?? 0), via_identify: Number(r.via_identify ?? 0) };
        for (const d of groupBy) row[d] = r[d];
        return row;
    });
    return { from: from.toISOString(), to: to.toISOString(), model, group_by: groupBy, total_leads: out.reduce((n, r) => n + r.leads, 0), rows: out };
}

export type SpilledPerson = { id: string; email: string | null; name: string; created_at: string | null; site: { id: string; name: string } };

/** Owner/admin only: the people a site created over an allowance that are still hidden, newest first. Workspace scoped; merged-away people are skipped. */
export async function spilledPeople(ctx: TrackingCtx, opts: { site_id?: string; limit?: number } = {}): Promise<{ people: SpilledPerson[] }> {
    if (ctx.role !== "owner" && ctx.role !== "admin") throw new TrackingError(403, "forbidden", "Only a workspace owner or admin can review spilled people");
    const rows = (await query(
        `SELECT p.id, p.primary_email, p.full_name, p.created_at, s.id AS site_id, s.name AS site_name
         FROM person_attribution pa
         JOIN people p ON p.id = pa.person_id AND p.workspace_id = pa.workspace_id AND p.hidden = 1 AND p.merged_into IS NULL
         JOIN tracking_sites s ON s.id = pa.site_id AND s.workspace_id = pa.workspace_id
         WHERE pa.workspace_id = ? AND pa.spilled = 1${opts.site_id ? " AND pa.site_id = ?" : ""}
         ORDER BY p.created_at DESC, p.id LIMIT ?`,
        [ctx.workspaceId, ...(opts.site_id ? [opts.site_id] : []), clamp(opts.limit, 100, 200)],
    )) as any[];
    return { people: rows.map((r) => ({ id: r.id, email: r.primary_email ?? null, name: r.full_name ?? "", created_at: iso(r.created_at), site: { id: r.site_id, name: r.site_name } })) };
}
