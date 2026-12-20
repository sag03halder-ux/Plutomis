/**
 * Pluto's ICP finder (read only, migration 69). It works from data Plutomis already has (stored leads, replies, bookings, won deals,
 * the Business Profile and the SOP docs) and never queries LinkedIn:
 *   analyze_best_customers   which titles, seniorities, industries, company sizes and sources the leads that replied, booked or were won have, against all leads
 *   suggest_keywords         phrases from the profile, the best customers and the SOPs, minus what the keyword list already has
 *   count_matching_leads     how many stored leads match a segment (the same fit rule the bot and the profile use)
 * Members see what the rest of the workspace sees: people marked hidden are left out for everyone except admins and owners.
 * Text taken from records and docs is only counted and grouped; it comes back inside an untrusted_data block.
 */
import { z } from "zod";
import { loadProfile, realDb } from "../../business-profile/profile.service.js";
import { matchLeadToSegment, type FitSegment } from "../../../lib/business-profile.js";
import { clip, dbOf, ToolNotFound, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";

const MAX_LEADS = 20000;
const MIN_GROUP = 5;
const MIN_WINNERS = 2;
const isAdmin = (ctx: SuiteCtx) => ctx.role === "owner" || ctx.role === "admin";
const hiddenClause = (ctx: SuiteCtx, alias = "l") => (isAdmin(ctx) ? "" : ` AND NOT EXISTS (SELECT 1 FROM people hp WHERE hp.workspace_id = ${alias}.workspace_id AND hp.id = ${alias}.person_id AND hp.hidden = 1)`);

export const SENIORITY: [string, RegExp][] = [
    ["founder or CEO", /\b(founder|co-?founder|ceo|owner|managing director|president)\b/i],
    ["C-level", /\b(cto|cfo|coo|cmo|cro|chief|cxo)\b/i],
    ["VP", /\b(vp|vice president|svp|evp)\b/i],
    ["Head of", /\bhead of\b/i],
    ["Director", /\bdirector\b/i],
    ["Manager", /\b(manager|lead)\b/i],
];
export const seniorityOf = (title: string) => SENIORITY.find(([, re]) => re.test(title))?.[0] ?? "Other";

/** A short comparable title: the part before " at ", "@", "|" or ",", lower case, no punctuation. */
export function titleKey(raw: unknown): string {
    const t = String(raw ?? "").split(/\s+(?:at|@)\s+|\s*\|\s*|,/i)[0] ?? "";
    return t.toLowerCase().replace(/[^\p{L}\p{N} &/-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 50);
}

type Row = { occupation: string | null; headline: string | null; industry: string | null; size: string | null; source: string | null; replied: number; booked: number; won: number };

async function loadLeadFacts(ctx: SuiteCtx): Promise<Row[]> {
    return (await dbOf(ctx).query(
        `SELECT l.occupation, l.headline, COALESCE(NULLIF(l.industry, ''), c.industry) AS industry, c.size AS size, s.source_type AS source,
            (CASE WHEN l.first_response_date IS NOT NULL OR COALESCE(l.reply_count, 0) > 0 THEN 1 ELSE 0 END) AS replied,
            (CASE WHEN EXISTS (SELECT 1 FROM bookings b WHERE b.workspace_id = l.workspace_id AND b.lead_id = l.id AND b.status IN ('confirmed','completed','rescheduled')) THEN 1 ELSE 0 END) AS booked,
            (CASE WHEN l.person_id IS NOT NULL AND EXISTS (SELECT 1 FROM deals d WHERE d.workspace_id = l.workspace_id AND d.person_id = l.person_id AND d.status = 'won') THEN 1 ELSE 0 END) AS won
         FROM leads l
         LEFT JOIN companies c ON c.workspace_id = l.workspace_id AND c.id = l.company_id
         LEFT JOIN lead_sheets s ON s.workspace_id = l.workspace_id AND s.id = l.lead_sheet_id
         WHERE l.workspace_id = ?${hiddenClause(ctx)} ORDER BY l.created_at DESC LIMIT ${MAX_LEADS}`,
        [ctx.workspaceId],
    )) as Row[];
}

type Group = { value: string; leads: number; best: number; best_rate_pct: number; all_rate_pct: number; lift: number };

/** Groups the rows by `key` and ranks the groups whose best-customer share is above the overall share. Pure. */
export function rankGroups(rows: Row[], isBest: (r: Row) => boolean, key: (r: Row) => string | null, minGroup = MIN_GROUP, minBest = MIN_WINNERS): Group[] {
    const total = rows.length;
    const bestTotal = rows.filter(isBest).length;
    if (total === 0 || bestTotal === 0) return [];
    const m = new Map<string, { n: number; b: number }>();
    for (const r of rows) {
        const k = key(r);
        if (!k) continue;
        const g = m.get(k) ?? { n: 0, b: 0 };
        g.n++;
        if (isBest(r)) g.b++;
        m.set(k, g);
    }
    const base = bestTotal / total;
    return [...m.entries()]
        .filter(([, g]) => g.n >= minGroup && g.b >= minBest)
        .map(([value, g]) => ({ value, leads: g.n, best: g.b, best_rate_pct: Math.round((g.b / g.n) * 1000) / 10, all_rate_pct: Math.round(base * 1000) / 10, lift: Math.round((g.b / g.n / base) * 100) / 100 }))
        .filter((g) => g.lift > 1)
        .sort((a, b) => b.lift - a.lift || b.best - a.best)
        .slice(0, 6);
}

const ANALYZE = z.object({ goal: z.enum(["replied", "booked", "won", "any"]).default("any").describe("What counts as a best customer: leads that replied, booked a meeting, were won as a deal, or any of those") }).strict();

export const analyzeBestCustomersTool: SuiteTool<z.infer<typeof ANALYZE>> = {
    name: "analyze_best_customers", title: "Best customers", tier: "T0", effect: "read", minRole: "member",
    description: "Find the ICP from your own data: compares the leads that replied, booked a meeting or were won with ALL stored leads and ranks titles, seniority, industries, company sizes and lead sources by how much more often they produce a best customer, with the numbers behind each. Reads stored leads only (never LinkedIn). Returns evidence-backed segment proposals; to save one, call propose_profile_changes with the profile_segment it gives you.",
    schema: ANALYZE,
    async run(a, ctx) {
        const rows = await loadLeadFacts(ctx);
        const isBest = (r: Row) => (a.goal === "replied" ? !!Number(r.replied) : a.goal === "booked" ? !!Number(r.booked) : a.goal === "won" ? !!Number(r.won) : !!(Number(r.replied) || Number(r.booked) || Number(r.won)));
        const best = rows.filter(isBest);
        const counts = { leads: rows.length, replied: rows.filter((r) => Number(r.replied)).length, booked: rows.filter((r) => Number(r.booked)).length, won: rows.filter((r) => Number(r.won)).length, best: best.length };
        if (best.length < 5 || rows.length < 30) {
            return { result: { ok: true, enough_data: false, counts, note: `There are not enough leads that ${a.goal === "any" ? "replied, booked or were won" : a.goal} yet (${best.length} of ${rows.length}) to say anything reliable. A pattern needs at least 5 best customers among 30 leads. Say this plainly and do not guess an ICP from it.` } };
        }
        const text = (r: Row) => [r.occupation, r.headline].filter(Boolean).join(" ");
        const titles = rankGroups(rows, isBest, (r) => titleKey(r.occupation || r.headline) || null);
        const seniority = rankGroups(rows, isBest, (r) => (text(r) ? seniorityOf(text(r)) : null));
        const industries = rankGroups(rows, isBest, (r) => (r.industry ? String(r.industry).trim() : null));
        const sizes = rankGroups(rows, isBest, (r) => (r.size ? String(r.size).trim() : null));
        const sources = rankGroups(rows, isBest, (r) => (r.source ? String(r.source) : null), 3, 1);
        // segment proposals: the strongest seniority and title with the strongest industry and size, each with its evidence
        const proposals: any[] = [];
        const topIndustries = industries.slice(0, 3);
        const topTitles = titles.slice(0, 4);
        if (topTitles.length > 0 || topIndustries.length > 0) {
            proposals.push({
                profile_segment: {
                    name: clip([seniority[0]?.value && seniority[0].value !== "Other" ? seniority[0].value : "Best fit", topIndustries[0]?.value ? `in ${topIndustries[0].value}` : ""].filter(Boolean).join(" "), 60),
                    summary: clip(`Leads like the ones that ${a.goal === "any" ? "replied, booked or were won" : a.goal} most often in your own data.`, 300),
                    titles: topTitles.map((t) => t.value), industries: topIndustries.map((i) => i.value), company_sizes: sizes.slice(0, 3).map((s) => s.value),
                },
                evidence: { titles: topTitles, industries: topIndustries, company_sizes: sizes.slice(0, 3), seniority: seniority.slice(0, 2) },
            });
        }
        return {
            result: {
                ok: true, enough_data: true, goal: a.goal, counts, note: "lift is how many times more often this group produced a best customer than all leads (1 is average). Quote the counts, not just the lift.",
                ...untrusted({ titles, seniority, industries, company_sizes: sizes, sources, segment_proposals: proposals }),
                next_step: proposals.length ? "To save a proposal as an ICP segment call propose_profile_changes with its profile_segment in segments. The person approves it on a card." : null,
            },
        };
    },
};

// ---------------------------------------------------------------------------------------------------- keywords

const STOP = new Set("the a an and or of for to in on at by with from as is are be this that it its our your we you they their can will not more most all any into about how what who why when where which than then over under out up down off per via vs not no yes new best top get got make made help helps using use used based need needs want wants one two three also very just".split(" "));

/** Two and three word phrases in a text, lower case, without stop words at the edges. Pure. */
export function phrases(text: string, max = 400): Map<string, number> {
    const out = new Map<string, number>();
    const tokens = text.toLowerCase().replace(/[^\p{L}\p{N}\s-]+/gu, " ").split(/\s+/).filter((t) => t.length > 1);
    for (let n = 2; n <= 3; n++) {
        for (let i = 0; i + n <= tokens.length; i++) {
            const slice = tokens.slice(i, i + n);
            if (STOP.has(slice[0]!) || STOP.has(slice[n - 1]!) || slice.some((t) => /^\d+$/.test(t))) continue;
            const p = slice.join(" ");
            out.set(p, (out.get(p) ?? 0) + 1);
        }
    }
    return new Map([...out.entries()].sort((a, b) => b[1] - a[1]).slice(0, max));
}

const KEYWORDS = z.object({ focus: z.string().trim().max(200).optional().describe("What the keywords are for, for example a segment or a campaign theme; used only to order the results") }).strict();

export const suggestKeywordsTool: SuiteTool<z.infer<typeof KEYWORDS>> = {
    name: "suggest_keywords", title: "Keyword ideas", tier: "T0", effect: "read", minRole: "member",
    description: "Collect keyword and search phrase candidates from what Plutomis already has: the Business Profile (what you sell, segment pains and titles), the titles and industries of your best customers, and your SOP docs. Every candidate says where it came from. Existing keywords are left out. Use them for a lead sheet's keywords or to propose profile keywords; choose a handful, do not paste the list.",
    schema: KEYWORDS,
    async run(a, ctx) {
        const profile = await loadProfile(realDb, ctx.workspaceId);
        const have = new Set(profile.keywords.map((k) => k.toLowerCase()));
        const found = new Map<string, { score: number; from: Set<string> }>();
        const add = (phrase: string, from: string, w = 1) => {
            const p = phrase.trim().toLowerCase();
            if (p.length < 4 || p.length > 60 || have.has(p)) return;
            const e = found.get(p) ?? { score: 0, from: new Set<string>() };
            e.score += w;
            e.from.add(from);
            found.set(p, e);
        };
        const p = profile.profile;
        for (const [ph, n] of phrases([p.what_we_sell, p.what_we_do, p.offer_summary].filter(Boolean).join(". "))) add(ph, "your business profile", n * 2);
        for (const g of profile.segments) {
            for (const t of g.titles) add(t, `segment ${g.name} (title)`, 3);
            for (const i of g.industries) add(i, `segment ${g.name} (industry)`, 2);
            for (const [ph, n] of phrases(g.pains.join(". "))) add(ph, `segment ${g.name} (pains)`, n * 2);
        }
        try {
            const rows = await loadLeadFacts(ctx);
            const best = (r: Row) => !!(Number(r.replied) || Number(r.booked) || Number(r.won));
            if (rows.filter(best).length >= 5) {
                for (const t of rankGroups(rows, best, (r) => titleKey(r.occupation || r.headline) || null).slice(0, 4)) add(t.value, "titles of your best customers", 3 + t.best);
                for (const i of rankGroups(rows, best, (r) => (r.industry ? String(r.industry).trim() : null)).slice(0, 4)) add(i.value, "industries of your best customers", 2 + i.best);
            }
        } catch (err: any) {
            if (err?.code !== "ER_NO_SUCH_TABLE") throw err;
        }
        // SOP docs Pluto may read: workspace visible, agent visible, a SOP, instruction, playbook, ICP or pricing role
        const docs = (await dbOf(ctx).query(
            `SELECT id, title, content_md FROM docs WHERE workspace_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND agent_visible = 1 AND (visibility = 'workspace' OR created_by = ?)
              AND doc_role IN ('sop','ai_instructions','playbook','icp','pricing') ORDER BY updated_at DESC LIMIT 6`,
            [ctx.workspaceId, ctx.userId],
        ).catch((err: any) => {
            if (err?.code === "ER_BAD_FIELD_ERROR") return [];
            throw err;
        })) as any[];
        for (const d of docs) for (const [ph, n] of phrases(String(d.content_md ?? "").slice(0, 30000), 60)) if (n >= 2) add(ph, `SOP: ${clip(d.title, 40)}`, n);
        const focus = (a.focus ?? "").toLowerCase().split(/\s+/).filter((w) => w.length > 2);
        const ranked = [...found.entries()]
            .map(([phrase, e]) => ({ phrase, score: e.score + focus.filter((w) => phrase.includes(w)).length * 5, from: [...e.from].slice(0, 3) }))
            .sort((x, y) => y.score - x.score).slice(0, 30);
        return {
            result: {
                ok: true, existing_keywords: profile.keywords, candidates_count: ranked.length,
                note: ranked.length === 0 ? "Nothing to suggest from: the profile, the leads and the SOPs have too little text. Ask the person what they sell and to whom." : "Search phrases people actually write work best; job titles belong in the segment, not in feed keywords.",
                ...untrusted({ candidates: ranked.map(({ phrase, from }) => ({ phrase, from })) }),
            },
        };
    },
};

// ---------------------------------------------------------------------------------------------------- how many leads match

const MATCH = z.object({
    segment_id: z.string().min(1).max(64).optional().describe("A Business Profile segment id (from get_business_profile)"),
    titles: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    industries: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    exclusions: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
}).strict();

export const countMatchingLeadsTool: SuiteTool<z.infer<typeof MATCH>> = {
    name: "count_matching_leads", title: "Matching leads", tier: "T0", effect: "read", minRole: "member",
    description: "Count how many of your EXISTING stored leads match a segment (a profile segment id, or titles, industries and exclusions you give). It reads the leads Plutomis already has, with the same fit rule the reply bot uses; it never queries LinkedIn and costs nothing. Use it before creating a lead sheet to say how much of the audience you already have.",
    schema: MATCH,
    async run(a, ctx) {
        let seg: FitSegment;
        if (a.segment_id) {
            const p = await loadProfile(realDb, ctx.workspaceId);
            const g = p.segments.find((x) => x.id === a.segment_id);
            if (!g) throw new ToolNotFound("Segment");
            seg = g;
        } else {
            if (!a.titles?.length && !a.industries?.length) return { result: { ok: false, error: "Give a segment_id, or at least one title or industry." } };
            seg = { id: "adhoc", name: "Your criteria", is_primary: true, summary: "", titles: a.titles ?? [], industries: a.industries ?? [], company_sizes: [], regions: [], pains: [], exclusions: a.exclusions ?? [], angle: "", position: 0 } as FitSegment;
        }
        const rows = (await dbOf(ctx).query(
            `SELECT l.occupation, l.headline, COALESCE(NULLIF(l.industry, ''), c.industry) AS industry, l.current_company AS company, l.location FROM leads l
             LEFT JOIN companies c ON c.workspace_id = l.workspace_id AND c.id = l.company_id WHERE l.workspace_id = ?${hiddenClause(ctx)} LIMIT ${MAX_LEADS}`,
            [ctx.workspaceId],
        )) as any[];
        let good = 0, unknown = 0;
        for (const r of rows) {
            const m = matchLeadToSegment({ occupation: r.occupation, headline: r.headline, industry: r.industry, company: r.company, location: r.location } as any, [seg]);
            if (m.level === "good") good++;
            else if (m.level === "unknown") unknown++;
        }
        return { result: { ok: true, checked: rows.length, matching: good, not_judgeable: unknown, source: "stored leads only", note: rows.length >= MAX_LEADS ? `Counted the newest ${MAX_LEADS} leads.` : null } };
    },
};

export const COPILOT_ICP_TOOLS: SuiteTool<any>[] = [analyzeBestCustomersTool, suggestKeywordsTool, countMatchingLeadsTool];
