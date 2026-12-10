/**
 * Unified workspace search (F5), on MariaDB only: one `search_index` table (migration 37) that every feature feeds.
 *
 *   upsertSearchDocument / removeSearchDocument   called by the owner of an object when it changes
 *   searchWorkspace                               auto mode  = (default) name prefix and word-start hits first, then FULLTEXT hits, merged and ranked
 *                                                 name mode  = prefix and word-start match on the normalised title
 *                                                 text mode  = FULLTEXT in BOOLEAN MODE over title and body
 *   searchWorkspaceGrouped                        auto mode, one set of queries for every type, each type capped (the HTTP route)
 *   reconcileSearchIndex                          nightly: fills in and prunes leads, campaigns, lead sheets, docs, tasks, people, companies, files
 *   (search-leads.service.ts)                     incremental lead indexer (every few minutes) and indexLead
 *
 * People and leads: the CRM backfill gives every lead a person, so a human would appear twice. A lead whose person_id
 * points at an existing person is left out of results at query time (see linkedLeadIds); the person is shown instead,
 * with how many campaigns the person is in. The lead rows stay in the index, so reconcile and the incremental indexer
 * never have to know about links, and a lead with no person (or a dangling person_id) keeps showing as a lead.
 *
 * Tenancy: every query starts from `workspace_id = ?`. A 'private' row is returned only to its owner. A hidden row is
 * never returned. The caller's text is never put into SQL: it becomes parameters, and FULLTEXT operators are removed
 * (see buildFulltextQuery), so a search box cannot inject boolean operators.
 */
import { execute, query } from "@plutomis/db";
import { ENTITY_TYPES, isEntityType, type EntityType } from "@plutomis/shared-constants";
import { LEAD_JOINS, LEAD_LIVE, LEAD_SELECT, PROFILE_SLUG_SQL } from "../lib/search-lead-sql.js";
import { parseProfileUrl } from "../lib/crm-identifiers.js";

export const MAX_BODY_CHARS = 200_000;
const MAX_TITLE = 500;
const MAX_TAGS = 500;
export const MAX_QUERY_CHARS = 100;
export const MAX_RESULTS = 50;
export type SearchMode = "auto" | "name" | "text";

/** InnoDB's default stopword list. A stopword with "+" in boolean mode matches nothing, so those terms are dropped. */
const STOPWORDS = new Set([
    "a", "about", "an", "are", "as", "at", "be", "by", "com", "de", "en", "for", "from", "how", "i", "in", "is", "it", "la", "of", "on", "or",
    "that", "the", "this", "to", "was", "what", "when", "where", "who", "will", "with", "und", "www",
]);
/** innodb_ft_min_token_size default. Shorter terms cannot match a FULLTEXT index. */
const MIN_TOKEN = 3;
const MAX_TERMS = 8;

export const SEARCH_TYPE_LABELS: Partial<Record<EntityType, string>> = {
    lead: "Leads",
    campaign: "Campaigns",
    lead_sheet: "Lead sheets",
    file: "Files",
    person: "People",
    company: "Companies",
    task: "Tasks",
    doc: "Docs",
    canvas: "Canvases",
    post: "Posts",
    email_thread: "Email",
    meeting_note: "Meeting notes",
};

/** The types the built-in producers index. Other features register theirs by calling upsertSearchDocument. */
export const BUILT_IN_SEARCH_TYPES: EntityType[] = ["lead", "person", "company", "campaign", "lead_sheet", "doc", "task", "file", "email_thread", "meeting_note"];

export function defaultHref(type: string, id: string): string {
    switch (type) {
        case "campaign":
            return `/campaigndetails?id=${encodeURIComponent(id)}`;
        case "lead_sheet":
            return `/lead-sheets/${encodeURIComponent(id)}`;
        case "file":
            return `/files?file=${encodeURIComponent(id)}`;
        case "doc":
            return `/docs/${encodeURIComponent(id)}`;
        case "task":
            return `/tasks?task=${encodeURIComponent(id)}`;
        case "email_thread":
            return `/inbox?channel=email&thread=${encodeURIComponent(id)}`;
        case "meeting_note":
            return `/meeting-notes/${encodeURIComponent(id)}`;
        case "person":
            return `/crm/people/${encodeURIComponent(id)}`;
        case "company":
            return `/crm/companies/${encodeURIComponent(id)}`;
        case "lead":
            return "/leads";
        default:
            return "/";
    }
}

// ---------------------------------------------------------------------------
// Text helpers (pure)
// ---------------------------------------------------------------------------

/** Lower case, accents folded, spaces collapsed. Stored as title_norm and applied to the query. */
export function normalizeTitle(s: string): string {
    return String(s ?? "")
        .normalize("NFD")
        .replace(/\p{M}+/gu, "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 255);
}

export function escapeLike(s: string): string {
    return s.replace(/[\\%_]/g, (c) => "\\" + c);
}

/** Words of a query: letters, digits and underscore only. Every FULLTEXT operator character is gone after this. */
export function tokenize(q: string): string[] {
    return (String(q ?? "").normalize("NFC").match(/[\p{L}\p{N}_]+/gu) ?? []).map((t) => t.toLowerCase());
}

/**
 * Boolean-mode expression, or null when nothing searchable is left. Each usable word becomes a required prefix term
 * (`+word*`); stopwords and words below the index's minimum length are dropped because they would either match nothing
 * or be ignored. Callers fall back to name mode on null.
 */
export function buildFulltextQuery(q: string): { expression: string; terms: string[] } | null {
    const seen = new Set<string>();
    const terms: string[] = [];
    for (const t of tokenize(q)) {
        if (t.length < MIN_TOKEN || t.length > 60 || STOPWORDS.has(t) || seen.has(t)) continue;
        seen.add(t);
        terms.push(t);
        if (terms.length >= MAX_TERMS) break;
    }
    if (terms.length === 0) return null;
    return { expression: terms.map((t) => `+${t}*`).join(" "), terms };
}

/**
 * Subtitle of a lead or person result: the first two parts of its body (headline, company), and, when the query matched
 * further on (email, LinkedIn slug, location...), that part too, so the result explains itself. Bodies of leads and
 * people are parts joined by " | " (see lib/search-lead-sql.ts).
 */
export function personSnippet(body: string | null | undefined, terms: string[], max = 140): string | null {
    const parts = String(body ?? "").split(" | ").map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
    if (parts.length === 0) return null;
    const line = [parts[0]!];
    if (parts[1] && !parts[0]!.toLowerCase().includes(parts[1].toLowerCase())) line.push(parts[1]);
    const has = (text: string) => terms.some((t) => text.toLowerCase().includes(t));
    if (terms.length > 0 && !line.some(has)) {
        const hit = parts.slice(2).find(has);
        if (hit) line.push(hit);
    }
    const out = line.join(" · ");
    return out.length > max ? out.slice(0, max - 1).trimEnd() + "…" : out;
}

/** A short plain-text excerpt around the first hit, or the start of the text when no term is found in it. */
export function makeSnippet(body: string | null | undefined, terms: string[], max = 160): string | null {
    const text = String(body ?? "").replace(/\s+/g, " ").trim();
    if (!text) return null;
    const lower = text.toLowerCase();
    let at = -1;
    for (const t of terms) {
        const i = lower.indexOf(t);
        if (i >= 0 && (at < 0 || i < at)) at = i;
    }
    if (at < 0) return text.length > max ? text.slice(0, max).trimEnd() + "…" : text;
    const start = Math.max(0, at - Math.floor(max * 0.3));
    const end = Math.min(text.length, start + max);
    return (start > 0 ? "…" : "") + text.slice(start, end).trim() + (end < text.length ? "…" : "");
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export type SearchDocument = {
    workspaceId: string;
    entityType: string;
    entityId: string;
    title: string;
    body?: string | null;
    tags?: string | null;
    visibility?: "workspace" | "private";
    /** required for a 'private' document */
    ownerUserId?: string | null;
    hidden?: boolean;
    /** app path to open; omit to use the default for the type */
    href?: string | null;
};

function assertKey(workspaceId: string, entityType: string, entityId: string) {
    if (!workspaceId) throw new Error("workspaceId is required");
    if (!isEntityType(entityType)) throw new Error(`Unknown entity type: ${entityType}`);
    if (!entityId || entityId.length > 128) throw new Error("Invalid entity id");
}

export async function upsertSearchDocument(doc: SearchDocument): Promise<void> {
    assertKey(doc.workspaceId, doc.entityType, doc.entityId);
    const visibility = doc.visibility ?? "workspace";
    if (visibility === "private" && !doc.ownerUserId) throw new Error("A private search document needs ownerUserId");
    const title = String(doc.title ?? "").trim().slice(0, MAX_TITLE) || "Untitled";
    await execute(
        `INSERT INTO search_index (workspace_id, entity_type, entity_id, title, title_norm, body, tags, visibility, owner_user_id, hidden, href, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))
         ON DUPLICATE KEY UPDATE title = VALUES(title), title_norm = VALUES(title_norm), body = VALUES(body), tags = VALUES(tags),
           visibility = VALUES(visibility), owner_user_id = VALUES(owner_user_id), hidden = VALUES(hidden), href = VALUES(href), updated_at = NOW(3)`,
        [
            doc.workspaceId,
            doc.entityType,
            doc.entityId,
            title,
            normalizeTitle(title),
            doc.body ? String(doc.body).slice(0, MAX_BODY_CHARS) : null,
            doc.tags ? String(doc.tags).slice(0, MAX_TAGS) : null,
            visibility,
            visibility === "private" ? doc.ownerUserId! : null,
            doc.hidden ? 1 : 0,
            doc.href ?? null,
        ],
    );
}

export async function removeSearchDocument(ref: { workspaceId: string; entityType: string; entityId: string }): Promise<void> {
    assertKey(ref.workspaceId, ref.entityType, ref.entityId);
    await execute("DELETE FROM search_index WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?", [ref.workspaceId, ref.entityType, ref.entityId]);
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export type SearchHit = {
    type: string;
    id: string;
    title: string;
    snippet: string | null;
    tags: string | null;
    href: string;
    updated_at: string | null;
    score: number;
    /** people only: how many campaigns and lead records of the CRM person are in the tracker */
    meta?: { campaigns: number; leads: number };
};

export type SearchParams = {
    workspaceId: string;
    /** The caller; lets them see their own 'private' documents. */
    userId?: string | null;
    q: string;
    types?: string[];
    mode: SearchMode;
    limit?: number;
    /**
     * Leave out leads that have a CRM person (the person is shown instead). Default: true when the search covers people
     * (no type filter, or "person" in it), false for a leads-only search, which must show every lead.
     */
    hideLinkedLeads?: boolean;
};

export type SearchResult = { hits: SearchHit[]; total: number; mode: SearchMode };

function cleanTypes(types?: string[]): string[] {
    const out = [...new Set((types ?? []).filter((t) => isEntityType(t)))];
    return out.slice(0, ENTITY_TYPES.length);
}

const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);

/**
 * A pasted LinkedIn profile address is searched as its slug ("https://www.linkedin.com/in/ada-lovelace-1a2b3c/" becomes
 * "ada-lovelace-1a2b3c"), because that is what is in the index; the scheme and host would match every lead.
 */
export function queryFromInput(raw: string): string {
    const q = String(raw ?? "").trim();
    if (/linkedin\.com\/(?:in|pub)\//i.test(q)) {
        const ref = parseProfileUrl(/^https?:\/\//i.test(q) ? q : `https://${q}`);
        if (ref?.kind === "linkedin_slug") return ref.value;
    }
    return q;
}

/** Of these ids, the leads of the workspace that have an existing CRM person. Applied to the few rows a search is about to return. */
export async function linkedLeadIds(workspaceId: string, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = (await query(
        `SELECT l.id FROM leads l JOIN people p ON p.id = l.person_id AND p.workspace_id = l.workspace_id
          WHERE l.workspace_id = ? AND l.id IN (${ids.map(() => "?").join(",")})`,
        [workspaceId, ...ids],
    )) as { id: string }[];
    return new Set(rows.map((r) => String(r.id)));
}

type Base = { where: string[]; params: (string | number)[] };

function baseConditions(params: SearchParams, types: string[]): Base {
    const where: string[] = ["workspace_id = ?", "hidden = 0", "(visibility = 'workspace' OR owner_user_id = ?)"];
    const vals: (string | number)[] = [params.workspaceId, params.userId ?? ""];
    if (types.length > 0) {
        where.push(`entity_type IN (${types.map(() => "?").join(",")})`);
        vals.push(...types);
    }
    return { where, params: vals };
}

/** Lead rows that have a person are left out when the search can return leads and covers people. */
function shouldHideLinked(params: SearchParams, types: string[]): boolean {
    const canReturnLeads = types.length === 0 || types.includes("lead");
    return canReturnLeads && (params.hideLinkedLeads ?? (types.length === 0 || types.includes("person")));
}

/** Search for a lead's duplicate is done on the rows about to be returned: fetch this many times the cap, then 4x, then 16x. */
const OVERFETCH = [1, 4, 16];
/** FULLTEXT on a very common word in a very large workspace can be slow: past this the text part is dropped and name hits are returned. */
const FULLTEXT_SECONDS = 2;

const timedOut = (err: any) => err?.errno === 1969 || /max_statement_time|execution was interrupted/i.test(String(err?.message ?? ""));
async function textPart<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    try {
        return await fn();
    } catch (err: any) {
        if (timedOut(err)) return fallback;
        throw err;
    }
}
const guardedSql = (sql: string) => `SET STATEMENT max_statement_time=${FULLTEXT_SECONDS} FOR ${sql}`;

/** people hits get "in N campaigns": one grouped read over leads_workspace_person_idx for the people on the page. */
async function addPersonMeta(workspaceId: string, hits: SearchHit[]): Promise<void> {
    const people = hits.filter((h) => h.type === "person");
    if (people.length === 0) return;
    try {
        const rows = (await query(
            `SELECT person_id, COUNT(DISTINCT campaign_id) AS campaigns, COUNT(*) AS leads FROM leads
              WHERE workspace_id = ? AND person_id IN (${people.map(() => "?").join(",")}) GROUP BY person_id`,
            [workspaceId, ...people.map((h) => h.id)],
        )) as any[];
        const by = new Map(rows.map((r) => [String(r.person_id), { campaigns: Number(r.campaigns) || 0, leads: Number(r.leads) || 0 }]));
        for (const h of people) h.meta = by.get(h.id) ?? { campaigns: 0, leads: 0 };
    } catch {
        // The note is a nicety; a failure must not fail the search.
    }
}

/**
 * Rank of a title against the query: 0 exact, 1 starts with it, 2 a word of the title starts with it (or every query
 * word starts a word of the title), 3 only the text matched. SQL expression and its parameters, for the title_norm column.
 */
function rankSql(norm: string, terms: string[]): { sql: string; params: string[] } {
    const like = escapeLike(norm);
    const allWords = terms.map(() => "(title_norm LIKE ? OR title_norm LIKE ?)").join(" AND ");
    const wordParams = terms.flatMap((t) => [`${escapeLike(t)}%`, `% ${escapeLike(t)}%`]);
    return {
        sql: `CASE WHEN title_norm = ? THEN 0 WHEN title_norm LIKE ? THEN 1 WHEN title_norm LIKE ?${allWords ? ` OR (${allWords})` : ""} THEN 2 ELSE 3 END`,
        params: [norm, `${like}%`, `% ${like}%`, ...wordParams],
    };
}

type Cand = { row: any; nameRank: number; score: number };
type Caps = { perType?: { lead: number; other: number }; limit?: number };

/**
 * One SELECT of a mode=auto search. The inner query picks keys, rank and score (and, with per type caps, numbers the rows
 * per type so each type is capped in the same pass); the outer one reads the display columns of the chosen rows only.
 */
async function autoRows(
    base: Base,
    extra: { where: string; params: (string | number)[] },
    rank: { sql: string; params: string[] },
    score: { sql: string; params: string[] },
    order: string,
    caps: Caps,
    guarded = false,
): Promise<Cand[]> {
    const w = [...base.where, extra.where].join(" AND ");
    // name_rank and ft_score are computed one level down so the window can order by them
    const ranked = `SELECT entity_type, entity_id, title_norm, updated_at, ${rank.sql} AS name_rank, ${score.sql} AS ft_score FROM search_index WHERE ${w}`;
    const inner = caps.perType
        ? `SELECT r.*, ROW_NUMBER() OVER (PARTITION BY r.entity_type ORDER BY ${order.replace(/\b(name_rank|ft_score|title_norm|updated_at)\b/g, "r.$1")}) AS rn FROM (${ranked}) r`
        : `${ranked} ORDER BY ${order} LIMIT ${caps.limit}`;
    const outer = caps.perType ? `WHERE x.rn <= IF(x.entity_type = 'lead', ${caps.perType.lead}, ${caps.perType.other})` : "";
    const sql = `SELECT s.entity_type, s.entity_id, s.title, s.tags, s.href, s.updated_at, SUBSTRING(s.body, 1, 4000) AS body_head, s.title_norm, x.name_rank, x.ft_score
           FROM (${inner}) x JOIN search_index s ON s.workspace_id = ? AND s.entity_type = x.entity_type AND s.entity_id = x.entity_id ${outer}`;
    const rows = (await query(guarded ? guardedSql(sql) : sql, [...rank.params, ...score.params, ...base.params, ...extra.params, base.params[0]!])) as any[];
    return rows.map((r) => ({ row: r, nameRank: Number(r.name_rank), score: Number(r.ft_score) || 0 }));
}

function sortCands(list: Cand[]): Cand[] {
    return list.sort((a, b) => {
        if (a.nameRank !== b.nameRank) return a.nameRank - b.nameRank;
        if (a.nameRank < 3) {
            const t = String(a.row.title_norm).localeCompare(String(b.row.title_norm));
            if (t !== 0) return t;
        } else if (a.score !== b.score) return b.score - a.score;
        return String(b.row.updated_at ?? "").localeCompare(String(a.row.updated_at ?? ""));
    });
}

/** Rows matching `where`, per type. */
async function countBy(base: Base, extraWhere: string, extraParams: (string | number)[], guarded = false): Promise<Map<string, number>> {
    const sql = `SELECT entity_type, COUNT(*) AS n FROM search_index WHERE ${[...base.where, extraWhere].join(" AND ")} GROUP BY entity_type`;
    const rows = (await query(guarded ? guardedSql(sql) : sql, [...base.params, ...extraParams])) as any[];
    return new Map(rows.map((r) => [String(r.entity_type), Number(r.n)]));
}

type AutoOut = { byType: Map<string, { hits: SearchHit[]; total: number }> };

/**
 * mode=auto. Name prefix hits (index range, fast) and FULLTEXT hits over title and body (headline, company, email,
 * LinkedIn slug, campaign...) are fetched separately, merged by object, and ranked: exact name, name prefix, a word of the
 * name starts with it, then text matches by relevance. When the query has nothing FULLTEXT can use (short words only),
 * it is a plain name search.
 *
 * Leads that have a CRM person are removed from the fetched rows (linkedLeadIds), not inside the big query: checking
 * thousands of matching leads costs more than the search itself. If that leaves a type short of its cap while more rows
 * existed, the fetch is repeated with a larger window.
 */
async function autoSearch(params: SearchParams, q: string, types: string[], cap: { perType?: number; limit: number }): Promise<AutoOut> {
    const base = baseConditions(params, types);
    const hide = shouldHideLinked(params, types);
    const out: AutoOut = { byType: new Map() };
    const norm = normalizeTitle(q);
    if (!norm) return out;
    const like = escapeLike(norm);
    const ft = buildFulltextQuery(q);
    const terms = ft?.terms ?? [];
    const rank = rankSql(norm, terms);
    const nameOrder = "name_rank, title_norm, updated_at DESC";
    const noScore = { sql: "0", params: [] as string[] };
    const ftWhere = "MATCH(title, body) AGAINST (? IN BOOLEAN MODE)";
    const ftScore = { sql: ftWhere, params: ft ? [ft.expression] : [] };
    const nameWhere = ft ? { where: "title_norm LIKE ?", params: [`${like}%`] } : { where: "(title_norm LIKE ? OR title_norm LIKE ?)", params: [`${like}%`, `% ${like}%`] };

    // Raw counts do not depend on the window: they run alongside the first fetch.
    const counts = Promise.all(
        ft
            ? [countBy(base, nameWhere.where, nameWhere.params), textPart(() => countBy(base, ftWhere, [ft.expression], true), new Map<string, number>())]
            : [countBy(base, nameWhere.where, nameWhere.params)],
    );

    let list: Cand[] = [];
    let exhausted = true;
    let leadExhausted = true;
    for (let step = 0; step < (hide ? OVERFETCH.length : 1); step++) {
        const f = hide ? OVERFETCH[step]! : 1;
        const caps: Caps = cap.perType ? { perType: { lead: cap.perType * f, other: cap.perType } } : { limit: cap.limit * f };
        const runs = await Promise.all([
            autoRows(base, nameWhere, rank, noScore, nameOrder, caps),
            ...(ft ? [textPart(() => autoRows(base, { where: ftWhere, params: [ft.expression] }, rank, ftScore, "name_rank, ft_score DESC, updated_at DESC", caps, true), [] as Cand[])] : []),
        ]);
        // Exhausted = no query filled its window, so there is nothing more to fetch.
        const filled = (rows: Cand[], type?: string) => {
            if (cap.perType) return rows.filter((c) => c.row.entity_type === type).length >= (type === "lead" ? cap.perType * f : cap.perType);
            return rows.length >= cap.limit * f;
        };
        leadExhausted = !runs.some((r) => filled(r, "lead"));
        exhausted = !runs.some((r) => filled(r));
        const merged = new Map<string, Cand>();
        for (const c of runs.flat()) {
            const key = `${c.row.entity_type}\u0000${c.row.entity_id}`;
            const have = merged.get(key);
            if (!have || c.nameRank < have.nameRank || (c.nameRank === have.nameRank && c.score > have.score)) merged.set(key, c);
        }
        list = sortCands([...merged.values()]);
        if (hide) {
            const linked = await linkedLeadIds(params.workspaceId, list.filter((c) => c.row.entity_type === "lead").map((c) => String(c.row.entity_id)));
            if (linked.size > 0) list = list.filter((c) => c.row.entity_type !== "lead" || !linked.has(String(c.row.entity_id)));
        }
        const leadCount = list.filter((c) => c.row.entity_type === "lead").length;
        const enough = cap.perType ? leadCount >= cap.perType || leadExhausted : list.length >= cap.limit || exhausted;
        if (enough) break;
    }

    const rawCounts = await counts;
    const perType = new Map<string, Cand[]>();
    for (const c of list) {
        const arr = perType.get(c.row.entity_type) ?? [];
        arr.push(c);
        perType.set(c.row.entity_type, arr);
    }
    const snippetTerms = terms.length > 0 ? terms : tokenize(q);
    for (const [type, all] of perType) {
        const take = all.slice(0, cap.perType ?? cap.limit);
        let total = Math.max(all.length, ...rawCounts.map((m) => m.get(type) ?? 0));
        // Leads that are shown as their person are still in the raw count: for leads the total is an upper bound, unless the
        // fetch reached the end of the matches, in which case it is exact.
        if (type === "lead" && hide && (cap.perType ? leadExhausted : exhausted)) total = all.length;
        out.byType.set(type, {
            hits: take.map((c) => ({
                type: c.row.entity_type,
                id: c.row.entity_id,
                title: c.row.title,
                snippet: c.row.entity_type === "lead" || c.row.entity_type === "person" ? personSnippet(c.row.body_head, snippetTerms) : makeSnippet(c.row.body_head, snippetTerms, 160),
                tags: c.row.tags ?? null,
                href: c.row.href || defaultHref(c.row.entity_type, c.row.entity_id),
                updated_at: iso(c.row.updated_at),
                score: 4 - c.nameRank + Math.min(0.99, c.score / (c.score + 1)),
            })),
            total,
        });
    }
    return out;
}

export async function searchWorkspace(params: SearchParams): Promise<SearchResult> {
    if (!params.workspaceId) throw new Error("workspaceId is required");
    const q = queryFromInput(params.q).slice(0, MAX_QUERY_CHARS);
    const limit = Math.min(MAX_RESULTS, Math.max(1, Math.trunc(params.limit ?? 10)));
    const types = cleanTypes(params.types);
    const empty: SearchResult = { hits: [], total: 0, mode: params.mode };
    if (!q) return empty;

    if (params.mode === "auto") {
        // Flat list ranked across types: the best `limit` rows overall.
        const res = await autoSearch(params, q, types, { limit });
        const hits = [...res.byType.values()].flatMap((g) => g.hits).sort((a, b) => b.score - a.score).slice(0, limit);
        await addPersonMeta(params.workspaceId, hits);
        return { hits, total: [...res.byType.values()].reduce((n, g) => n + g.total, 0), mode: "auto" };
    }

    const base = baseConditions(params, types);
    const hide = shouldHideLinked(params, types);
    const toHit = (r: any, terms: string[], score: number): SearchHit => ({
        type: r.entity_type,
        id: r.entity_id,
        title: r.title,
        snippet: r.entity_type === "lead" || r.entity_type === "person" ? personSnippet(r.body_head, terms) : makeSnippet(r.body_head, terms),
        tags: r.tags ?? null,
        href: r.href || defaultHref(r.entity_type, r.entity_id),
        updated_at: iso(r.updated_at),
        score,
    });
    /** run `fetch(rowLimit)`, drop leads that have a person, and widen the window while the page is short and more rows exist */
    const fetchPage = async (fetch: (rowLimit: number) => Promise<any[]>): Promise<any[]> => {
        let rows: any[] = [];
        for (let step = 0; step < (hide ? OVERFETCH.length : 1); step++) {
            const rowLimit = Math.min(MAX_RESULTS * 16, limit * (hide ? OVERFETCH[step]! : 1));
            rows = await fetch(rowLimit);
            if (!hide) return rows;
            const linked = await linkedLeadIds(params.workspaceId, rows.filter((r) => r.entity_type === "lead").map((r) => String(r.entity_id)));
            const kept = linked.size > 0 ? rows.filter((r) => r.entity_type !== "lead" || !linked.has(String(r.entity_id))) : rows;
            if (kept.length >= limit || rows.length < rowLimit) return kept;
            rows = kept;
        }
        return rows;
    };
    const countTotal = async (whereSql: string, whereParams: (string | number)[]): Promise<number> =>
        Number(((await query(`SELECT COUNT(*) AS n FROM search_index WHERE ${whereSql}`, whereParams)) as any[])[0]?.n ?? 0);

    const ft = params.mode === "text" ? buildFulltextQuery(q) : null;
    if (ft) {
        // The expression is built only from [letters digits _] terms; it still goes in as a parameter.
        const where = [...base.where, "MATCH(title, body) AGAINST (? IN BOOLEAN MODE)"].join(" AND ");
        const whereParams = [...base.params, ft.expression];
        const rows = await fetchPage(
            async (rowLimit) =>
                (await query(
                    `SELECT entity_type, entity_id, title, tags, href, updated_at, SUBSTRING(body, 1, 4000) AS body_head,
                            MATCH(title, body) AGAINST (? IN BOOLEAN MODE) AS score
                       FROM search_index WHERE ${where} ORDER BY score DESC, updated_at DESC LIMIT ${rowLimit}`,
                    [ft.expression, ...whereParams],
                )) as any[],
        );
        const total = await countTotal(where, whereParams);
        const hits = rows.slice(0, limit).map((r) => toHit(r, ft.terms, Number(r.score) || 0));
        await addPersonMeta(params.workspaceId, hits);
        return { hits, total: Math.max(total, hits.length), mode: "text" };
    }

    // Name mode, and the fallback for a text query with nothing indexable in it (only short words or stopwords).
    const norm = normalizeTitle(q);
    if (!norm) return empty;
    const like = escapeLike(norm);
    const contains = params.mode === "text" ? `%${like}%` : `% ${like}%`;
    const where = [...base.where, "(title_norm LIKE ? OR title_norm LIKE ?)"].join(" AND ");
    const whereParams = [...base.params, `${like}%`, contains];
    const rows = await fetchPage(
        async (rowLimit) =>
            (await query(
                `SELECT entity_type, entity_id, title, tags, href, updated_at, SUBSTRING(body, 1, 300) AS body_head,
                        CASE WHEN title_norm = ? THEN 0 WHEN title_norm LIKE ? THEN 1 ELSE 2 END AS name_rank
                   FROM search_index WHERE ${where} ORDER BY name_rank, title_norm, updated_at DESC LIMIT ${rowLimit}`,
                [norm, `${like}%`, ...whereParams],
            )) as any[],
    );
    const total = await countTotal(where, whereParams);
    const hits = rows.slice(0, limit).map((r) => toHit(r, tokenize(q), 3 - Number(r.name_rank)));
    await addPersonMeta(params.workspaceId, hits);
    return { hits, total: Math.max(total, hits.length), mode: params.mode };
}

export type SearchGroupResult = { type: string; total: number; hits: SearchHit[] };

/**
 * mode=auto for the HTTP route: every requested type in one pass, each capped at perTypeLimit, person and lead groups
 * with the dedupe applied when people are part of the search. Groups come back in the order of `types`.
 */
export async function searchWorkspaceGrouped(params: Omit<SearchParams, "mode" | "limit" | "types"> & { types: string[]; perTypeLimit: number }): Promise<SearchGroupResult[]> {
    if (!params.workspaceId) throw new Error("workspaceId is required");
    const q = queryFromInput(params.q).slice(0, MAX_QUERY_CHARS);
    const types = cleanTypes(params.types);
    const perType = Math.min(MAX_RESULTS, Math.max(1, Math.trunc(params.perTypeLimit)));
    if (!q || types.length === 0) return [];
    const res = await autoSearch({ ...params, mode: "auto", types }, q, types, { perType, limit: perType * types.length });
    const groups = types.filter((t) => res.byType.has(t)).map((t) => ({ type: t, total: res.byType.get(t)!.total, hits: res.byType.get(t)!.hits }));
    await addPersonMeta(params.workspaceId, groups.flatMap((g) => g.hits));
    return groups;
}

// ---------------------------------------------------------------------------
// Reconcile: keeps leads, campaigns, lead sheets, docs, tasks, CRM people and companies, and files in step with their tables
// ---------------------------------------------------------------------------

const BATCH = 5000;

type Source = {
    type: EntityType;
    table: string;
    /** SELECT list (columns of alias t) producing: workspace_id, entity_type, entity_id, title, title_norm, body, tags, href */
    select: string;
    /** JOINs after `FROM table t`; their aliases may be used in `select` */
    joins?: string;
    /** extra row filter on alias t; rows that fail it are not indexed and are pruned */
    live?: string;
    /** SQL for the hidden flag, the visibility and the owner of a private row (defaults: 0, 'workspace', NULL) */
    hidden?: string;
    visibility?: string;
    owner?: string;
};

const NAMED = "t.workspace_id IS NOT NULL AND t.name IS NOT NULL AND t.name <> ''";

const SOURCES: Source[] = [
    {
        // Leads: the same SELECT the incremental indexer runs (lib/search-lead-sql.ts)
        type: "lead",
        table: "leads",
        select: LEAD_SELECT,
        joins: LEAD_JOINS,
        live: LEAD_LIVE,
    },
    {
        type: "campaign",
        table: "campaigns",
        select: `t.workspace_id, 'campaign', t.id, LEFT(t.name, ${MAX_TITLE}), LOWER(TRIM(LEFT(t.name, 255))), NULL, LEFT(t.status, ${MAX_TAGS}),
                 CONCAT('/campaigndetails?id=', t.id)`,
        live: NAMED,
    },
    {
        type: "lead_sheet",
        table: "lead_sheets",
        select: `t.workspace_id, 'lead_sheet', t.id, LEFT(t.name, ${MAX_TITLE}), LOWER(TRIM(LEFT(t.name, 255))), NULL, LEFT(COALESCE(t.type, t.source_type), ${MAX_TAGS}),
                 CONCAT('/lead-sheets/', t.id)`,
        live: NAMED,
    },
    {
        // Docs (migration 40): a private doc is visible to its creator only; an archived doc is kept but hidden.
        type: "doc",
        table: "docs",
        select: `t.workspace_id, 'doc', t.id, LEFT(COALESCE(NULLIF(t.title, ''), 'Untitled'), ${MAX_TITLE}), LOWER(TRIM(LEFT(COALESCE(NULLIF(t.title, ''), 'Untitled'), 255))),
                 LEFT(t.content_md, ${MAX_BODY_CHARS}), IF(t.archived_at IS NULL, NULL, 'archived'), CONCAT('/docs/', t.id)`,
        live: "t.workspace_id IS NOT NULL AND t.deleted_at IS NULL",
        hidden: "IF(t.archived_at IS NULL, 0, 1)",
        visibility: "t.visibility",
        owner: "IF(t.visibility = 'private', t.created_by, NULL)",
    },
    {
        // Tasks (migration 36)
        type: "task",
        table: "tasks",
        select: `t.workspace_id, 'task', t.id, LEFT(t.title, ${MAX_TITLE}), LOWER(TRIM(LEFT(t.title, 255))),
                 NULLIF(LEFT(t.description_md, ${MAX_BODY_CHARS}), ''), LEFT(t.status, ${MAX_TAGS}), CONCAT('/tasks?task=', t.id)`,
        live: "t.workspace_id IS NOT NULL AND t.deleted_at IS NULL AND t.title <> ''",
    },
    {
        // CRM people (migration 39): hidden and merged people are kept out of search
        type: "person",
        table: "people",
        select: `t.workspace_id, 'person', t.id, LEFT(t.full_name, ${MAX_TITLE}), LOWER(TRIM(LEFT(t.full_name, 255))),
                 NULLIF(TRIM(CONCAT_WS(' | ', t.headline, t.company_name, t.location, t.primary_email, ${PROFILE_SLUG_SQL})), ''), NULL, CONCAT('/crm/people/', t.id)`,
        live: "t.workspace_id IS NOT NULL AND t.full_name <> ''",
        hidden: "IF(t.hidden = 1 OR t.merged_into IS NOT NULL, 1, 0)",
    },
    {
        type: "company",
        table: "companies",
        select: `t.workspace_id, 'company', t.id, LEFT(t.name, ${MAX_TITLE}), LOWER(TRIM(LEFT(t.name, 255))),
                 NULLIF(TRIM(CONCAT_WS(' ', t.domain, t.website, t.industry)), ''), NULL, CONCAT('/crm/companies/', t.id)`,
        live: NAMED,
        hidden: "IF(t.hidden = 1, 1, 0)",
    },
];

const tableMissing = (err: any) => err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146;

/** INSERT ... SELECT of the rows of a source that pass `rowFilter` (SQL on alias t) into search_index. Returns the rows written. */
async function upsertSourceRows(src: Source, rowFilter: string, rowParams: (string | number)[]): Promise<number> {
    const res = (await execute(
        `INSERT INTO search_index (workspace_id, entity_type, entity_id, title, title_norm, body, tags, href, visibility, owner_user_id, hidden, updated_at)
         SELECT ${src.select}, ${src.visibility ?? "'workspace'"}, ${src.owner ?? "NULL"}, ${src.hidden ?? "0"}, NOW(3)
           FROM ${src.table} t ${src.joins ?? ""} WHERE ${src.live ? src.live + " AND " : ""}${rowFilter}
         ON DUPLICATE KEY UPDATE title = VALUES(title), title_norm = VALUES(title_norm), body = VALUES(body), tags = VALUES(tags), href = VALUES(href),
           visibility = VALUES(visibility), owner_user_id = VALUES(owner_user_id), hidden = VALUES(hidden)`,
        rowParams,
    )) as any;
    return Number(res?.affectedRows ?? 0);
}

/**
 * Index (or refresh) specific rows of a built-in source by id, using the same SQL as the nightly reconcile. The ids are
 * looked up in `table`, and each row is written under its OWN workspace_id, so a wrong id can never land in another
 * workspace's index. Pass `workspaceId` to also require the rows to belong to it.
 */
export async function indexSourceRowsById(type: EntityType, ids: string[], workspaceId?: string): Promise<number> {
    const src = SOURCES.find((s) => s.type === type);
    if (!src) throw new Error(`No search source for ${type}`);
    if (ids.length === 0) return 0;
    return upsertSourceRows(src, `t.id IN (${ids.map(() => "?").join(",")})${workspaceId ? " AND t.workspace_id = ?" : ""}`, workspaceId ? [...ids, workspaceId] : ids);
}

/** Delete index rows of `type` among `ids` whose source row is gone or no longer indexable (name emptied). */
export async function pruneSourceRowsById(type: EntityType, ids: string[]): Promise<number> {
    const src = SOURCES.find((s) => s.type === type);
    if (!src) throw new Error(`No search source for ${type}`);
    if (ids.length === 0) return 0;
    const res = (await execute(
        `DELETE FROM search_index WHERE entity_type = ? AND entity_id IN (${ids.map(() => "?").join(",")})
           AND NOT EXISTS (SELECT 1 FROM ${src.table} t WHERE t.id = search_index.entity_id AND t.workspace_id = search_index.workspace_id${src.live ? " AND " + src.live : ""})`,
        [type, ...ids],
    )) as any;
    return Number(res?.affectedRows ?? 0);
}

/** Delete up to one chunk of index rows of `type` (after the cursor, in key order) whose source row is gone. Returns the next cursor, or null when the pass wrapped around. */
export async function pruneSourceChunk(type: EntityType, cursor: { ws: string; id: string }, chunk: number): Promise<{ deleted: number; next: { ws: string; id: string } | null }> {
    const src = SOURCES.find((s) => s.type === type);
    if (!src) throw new Error(`No search source for ${type}`);
    const after = "(workspace_id > ? OR (workspace_id = ? AND entity_id > ?))";
    const edge = (await query(
        `SELECT workspace_id, entity_id FROM search_index WHERE entity_type = ? AND ${after} ORDER BY workspace_id, entity_id LIMIT 1 OFFSET ${Math.max(0, chunk - 1)}`,
        [type, cursor.ws, cursor.ws, cursor.id],
    )) as { workspace_id: string; entity_id: string }[];
    const upper = edge[0] ?? null;
    const res = (await execute(
        `DELETE FROM search_index WHERE entity_type = ? AND ${after}
           ${upper ? "AND (workspace_id < ? OR (workspace_id = ? AND entity_id <= ?))" : ""}
           AND NOT EXISTS (SELECT 1 FROM ${src.table} t WHERE t.id = search_index.entity_id AND t.workspace_id = search_index.workspace_id${src.live ? " AND " + src.live : ""})`,
        upper ? [type, cursor.ws, cursor.ws, cursor.id, upper.workspace_id, upper.workspace_id, upper.entity_id] : [type, cursor.ws, cursor.ws, cursor.id],
    )) as any;
    return { deleted: Number(res?.affectedRows ?? 0), next: upper ? { ws: upper.workspace_id, id: upper.entity_id } : null };
}

async function upsertBatch(src: Source, afterId: string): Promise<string | null> {
    // The id that closes this batch (null = this is the last one).
    const edge = (await query(`SELECT id FROM ${src.table} WHERE id > ? ORDER BY id LIMIT 1 OFFSET ${BATCH - 1}`, [afterId])) as { id: string }[];
    const upper = edge[0]?.id ?? null;
    await upsertSourceRows(src, `t.id > ? ${upper ? "AND t.id <= ?" : ""}`, upper ? [afterId, upper] : [afterId]);
    return upper;
}

export type ReconcileStats = Record<string, { upserted: boolean; pruned: number }> & { files?: { indexed: number; pruned: number } };

/**
 * Upserts every row of the built-in sources into search_index and deletes index rows whose object is gone. Safe to run
 * any time and to run twice. Files are reconciled separately (their text lives in the index only after extraction).
 */
export async function reconcileSearchIndex(log?: { info?: (...a: any[]) => void; warn?: (...a: any[]) => void }): Promise<ReconcileStats> {
    const stats: ReconcileStats = {};
    for (const src of SOURCES) {
        try {
            let after = "";
            for (let guard = 0; guard < 100_000; guard++) {
                const next = await upsertBatch(src, after);
                if (!next) break;
                after = next;
            }
            const pruned = (await execute(
                `DELETE FROM search_index WHERE entity_type = ?
                   AND NOT EXISTS (SELECT 1 FROM ${src.table} t WHERE t.id = search_index.entity_id AND t.workspace_id = search_index.workspace_id${src.live ? " AND " + src.live : ""})`,
                [src.type],
            )) as any;
            stats[src.type] = { upserted: true, pruned: Number(pruned?.affectedRows ?? 0) };
            log?.info?.({ type: src.type, pruned: stats[src.type]!.pruned }, "[SEARCH] reconciled");
        } catch (err: any) {
            // A feature whose migration is not applied yet has no table: skip it, reconcile the rest.
            if (!tableMissing(err)) throw err;
            log?.warn?.({ type: src.type }, "[SEARCH] table missing, skipped");
        }
    }

    // Files: a live file always has an index row (title at least); a deleted or missing file has none.
    // A done file whose row is missing lost its text index too: have the extractor redo it.
    await execute(
        `UPDATE files f SET f.extracted_text_status = 'pending', f.updated_at = NOW(3) - INTERVAL 1 HOUR
          WHERE f.deleted_at IS NULL AND f.extracted_text_status = 'done'
            AND NOT EXISTS (SELECT 1 FROM search_index s WHERE s.workspace_id = f.workspace_id AND s.entity_type = 'file' AND s.entity_id = f.id)`,
    );
    const added = (await execute(
        `INSERT INTO search_index (workspace_id, entity_type, entity_id, title, title_norm, body, tags, href, hidden, updated_at)
         SELECT f.workspace_id, 'file', f.id, LEFT(f.name, ${MAX_TITLE}), LOWER(TRIM(LEFT(f.name, 255))), NULL, f.source, CONCAT('/files?file=', f.id), 0, NOW(3)
           FROM files f WHERE f.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM search_index s WHERE s.workspace_id = f.workspace_id AND s.entity_type = 'file' AND s.entity_id = f.id)
          LIMIT ${BATCH}`,
    )) as any;
    const prunedFiles = (await execute(
        `DELETE FROM search_index WHERE entity_type = 'file'
           AND NOT EXISTS (SELECT 1 FROM files f WHERE f.id = search_index.entity_id AND f.workspace_id = search_index.workspace_id AND f.deleted_at IS NULL)`,
    )) as any;
    stats.files = { indexed: Number(added?.affectedRows ?? 0), pruned: Number(prunedFiles?.affectedRows ?? 0) };
    log?.info?.(stats.files, "[SEARCH] files reconciled");
    return stats;
}
