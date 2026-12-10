/**
 * Tracking sites (migration 222): the websites a workspace installs the first-party script on.
 *
 * Reads are open to every workspace member; create, update, rotate-key and delete need owner or admin. Every statement is scoped by
 * workspace_id, and a foreign or missing id answers the same 404. The public key is NOT a secret (it sits in the page source): what it
 * authorises is only "send page views and identifies for this site from one of its registered domains", and the ingest enforces the rest.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { SITE_KEY_RE, newSiteKey, normaliseDomainEntry, trackingIngestEnabled, trackingPublicUrl } from "../../lib/tracking.js";

export class TrackingError extends Error {
    constructor(
        public status: number,
        public code: string,
        message: string,
        public extra?: Record<string, unknown>,
    ) {
        super(message);
        this.name = "TrackingError";
    }
}

export type TrackingCtx = { workspaceId: string; userId: string; role: string; log?: { warn?: (...a: any[]) => void } };

export const MAX_SITES_PER_WORKSPACE = 10;
export const MAX_DOMAINS_PER_SITE = 20;

const notFound = () => new TrackingError(404, "not_found", "Site not found");
const bad = (message: string) => new TrackingError(400, "invalid_request", message);

export function requireAdminRole(ctx: TrackingCtx): void {
    if (ctx.role !== "owner" && ctx.role !== "admin") throw new TrackingError(403, "forbidden", "Only a workspace owner or admin can change tracking sites");
}

export type TrackingSite = {
    id: string;
    workspace_id: string;
    name: string;
    public_key: string;
    allowed_domains: string[];
    is_enabled: boolean;
    auto_capture_forms: boolean;
    respect_dnt: boolean;
    emit_page_events: boolean;
    created_at: string | null;
    updated_at: string | null;
};

const iso = (v: unknown): string | null => {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(v as string);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export function mapSite(r: any): TrackingSite {
    let domains: string[] = [];
    try {
        const parsed = JSON.parse(r.allowed_domains_json ?? "[]");
        if (Array.isArray(parsed)) domains = parsed.filter((d) => typeof d === "string");
    } catch {
        domains = [];
    }
    return {
        id: r.id,
        workspace_id: r.workspace_id,
        name: r.name,
        public_key: r.public_key,
        allowed_domains: domains,
        is_enabled: !!r.is_enabled,
        auto_capture_forms: !!r.auto_capture_forms,
        respect_dnt: !!r.respect_dnt,
        emit_page_events: !!r.emit_page_events,
        created_at: iso(r.created_at),
        updated_at: iso(r.updated_at),
    };
}

/** Normalises and de-duplicates the registered domains; throws a 400 naming the bad entry. */
export function cleanDomains(raw: unknown): string[] {
    if (!Array.isArray(raw) || raw.length === 0) throw bad("Add at least one domain");
    if (raw.length > MAX_DOMAINS_PER_SITE) throw bad(`A site can have at most ${MAX_DOMAINS_PER_SITE} domains`);
    const out = new Set<string>();
    for (const r of raw) {
        const d = normaliseDomainEntry(r);
        if (!d) throw bad(`"${String(r).slice(0, 80)}" is not a valid domain (use example.com or *.example.com)`);
        out.add(d);
    }
    return [...out];
}

export type SiteInput = {
    name?: string;
    allowed_domains?: string[];
    is_enabled?: boolean;
    auto_capture_forms?: boolean;
    respect_dnt?: boolean;
    emit_page_events?: boolean;
};

const cleanName = (v: unknown): string => {
    const n = typeof v === "string" ? v.trim() : "";
    if (!n || n.length > 120) throw bad("A name of 1 to 120 characters is required");
    return n;
};

export type TrackingSiteWithSpill = TrackingSite & {
    /** people this site created over an allowance in the last 24 hours (hidden for review) */
    spilled_today: number;
    /** spilled people that are still hidden, i.e. waiting for an admin */
    spilled_hidden_total: number;
};

export async function listSites(ctx: TrackingCtx, now = new Date()): Promise<TrackingSiteWithSpill[]> {
    const rows = (await query(`SELECT * FROM tracking_sites WHERE workspace_id = ? ORDER BY created_at, id LIMIT 100`, [ctx.workspaceId])) as any[];
    const counts = (await query(
        `SELECT pa.site_id, COALESCE(SUM(pa.identified_at >= ?), 0) AS today, COALESCE(SUM(p.hidden = 1 AND p.merged_into IS NULL), 0) AS hidden_total
         FROM person_attribution pa JOIN people p ON p.id = pa.person_id AND p.workspace_id = pa.workspace_id
         WHERE pa.workspace_id = ? AND pa.spilled = 1 GROUP BY pa.site_id`,
        [new Date(now.getTime() - 86_400_000), ctx.workspaceId],
    )) as any[];
    const bySite = new Map<string, { today: number; hidden_total: number }>(counts.map((c) => [String(c.site_id), { today: Number(c.today ?? 0), hidden_total: Number(c.hidden_total ?? 0) }]));
    return rows.map((r) => ({ ...mapSite(r), spilled_today: bySite.get(String(r.id))?.today ?? 0, spilled_hidden_total: bySite.get(String(r.id))?.hidden_total ?? 0 }));
}

export async function getSite(ctx: TrackingCtx, id: string): Promise<TrackingSite> {
    const row = await queryOne(`SELECT * FROM tracking_sites WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId]);
    if (!row) throw notFound();
    return mapSite(row);
}

export async function createSite(ctx: TrackingCtx, input: SiteInput): Promise<TrackingSite> {
    requireAdminRole(ctx);
    const name = cleanName(input.name);
    const domains = cleanDomains(input.allowed_domains);
    const count = (await query(`SELECT COUNT(*) AS n FROM tracking_sites WHERE workspace_id = ?`, [ctx.workspaceId])) as any[];
    if (Number(count[0]?.n ?? 0) >= MAX_SITES_PER_WORKSPACE) throw new TrackingError(409, "limit_reached", `A workspace can have at most ${MAX_SITES_PER_WORKSPACE} tracking sites`);
    const id = randomUUID();
    await execute(
        `INSERT INTO tracking_sites (id, workspace_id, name, public_key, allowed_domains_json, is_enabled, auto_capture_forms, respect_dnt, emit_page_events, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            id, ctx.workspaceId, name, newSiteKey(), JSON.stringify(domains), input.is_enabled === false ? 0 : 1,
            input.auto_capture_forms === false ? 0 : 1, input.respect_dnt === false ? 0 : 1, input.emit_page_events === false ? 0 : 1, ctx.userId,
        ],
    );
    return getSite(ctx, id);
}

export async function updateSite(ctx: TrackingCtx, id: string, input: SiteInput): Promise<TrackingSite> {
    requireAdminRole(ctx);
    const existing = await getSite(ctx, id);
    const sets: string[] = [];
    const params: (string | number)[] = [];
    if (input.name !== undefined) { sets.push("name = ?"); params.push(cleanName(input.name)); }
    if (input.allowed_domains !== undefined) { sets.push("allowed_domains_json = ?"); params.push(JSON.stringify(cleanDomains(input.allowed_domains))); }
    for (const k of ["is_enabled", "auto_capture_forms", "respect_dnt", "emit_page_events"] as const) {
        if (input[k] !== undefined) { sets.push(`${k} = ?`); params.push(input[k] ? 1 : 0); }
    }
    if (sets.length > 0) {
        await execute(`UPDATE tracking_sites SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, [...params, id, ctx.workspaceId]);
        forgetSiteKey(existing.public_key);
    }
    return getSite(ctx, id);
}

/** A new public key; the old one stops working at once (use it when a key is being abused). The snippet must be pasted again. */
export async function rotateSiteKey(ctx: TrackingCtx, id: string): Promise<TrackingSite> {
    requireAdminRole(ctx);
    const existing = await getSite(ctx, id);
    await execute(`UPDATE tracking_sites SET public_key = ? WHERE id = ? AND workspace_id = ?`, [newSiteKey(), id, ctx.workspaceId]);
    forgetSiteKey(existing.public_key);
    return getSite(ctx, id);
}

const DELETE_BATCH = 5000;
const DELETE_MAX_BATCHES = 200;

/** Deletes the site and everything collected for it (visitors, sessions, hits). People and their attribution stay in the CRM. */
export async function deleteSite(ctx: TrackingCtx, id: string): Promise<{ deleted: true }> {
    requireAdminRole(ctx);
    const existing = await getSite(ctx, id);
    await execute(`DELETE FROM tracking_sites WHERE id = ? AND workspace_id = ?`, [id, ctx.workspaceId]);
    forgetSiteKey(existing.public_key);
    for (const table of ["tracking_hits", "tracking_sessions", "tracking_visitors"]) {
        for (let i = 0; i < DELETE_MAX_BATCHES; i++) {
            const res = await execute(`DELETE FROM ${table} WHERE workspace_id = ? AND site_id = ? LIMIT ${DELETE_BATCH}`, [ctx.workspaceId, id]);
            if ((res.affectedRows ?? 0) < DELETE_BATCH) break;
        }
    }
    return { deleted: true };
}

/** Deletes raw page hits older than the retention window (TRACKING_HIT_RETENTION_DAYS). Not scheduled here: call it from a cron job. */
export async function pruneTrackingHits(olderThanDays: number, now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - olderThanDays * 86_400_000);
    let total = 0;
    for (let i = 0; i < DELETE_MAX_BATCHES; i++) {
        const res = await execute(`DELETE FROM tracking_hits WHERE occurred_at < ? LIMIT ${DELETE_BATCH}`, [cutoff]);
        const n = res.affectedRows ?? 0;
        total += n;
        if (n < DELETE_BATCH) break;
    }
    return total;
}

// ------------------------------------------------------------------------------------------------ snippet

export function buildSnippet(site: Pick<TrackingSite, "public_key" | "auto_capture_forms" | "respect_dnt">, baseUrl: string): { snippet: string; script_url: string } {
    const scriptUrl = `${baseUrl.replace(/\/+$/, "")}/api/v1/t/script.js`;
    const attrs = [`data-site-key="${site.public_key}"`];
    if (!site.auto_capture_forms) attrs.push(`data-forms="off"`);
    if (!site.respect_dnt) attrs.push(`data-ignore-dnt`);
    return { script_url: scriptUrl, snippet: `<script async src="${scriptUrl}" ${attrs.join(" ")}></script>` };
}

/** The snippet for one site. `requestBase` is the scheme and host the request arrived on, used only when TRACKING_PUBLIC_URL is not set. */
export async function snippetFor(ctx: TrackingCtx, id: string, requestBase: string | null): Promise<{ snippet: string; script_url: string; public_key: string; ingest_enabled: boolean; base_url_from_env: boolean }> {
    const site = await getSite(ctx, id);
    const fromEnv = trackingPublicUrl();
    const base = fromEnv ?? requestBase;
    if (!base) throw new TrackingError(409, "public_url_missing", "Set TRACKING_PUBLIC_URL to the address visitors reach the API on");
    return { ...buildSnippet(site, base), public_key: site.public_key, ingest_enabled: trackingIngestEnabled(), base_url_from_env: !!fromEnv };
}

// ------------------------------------------------------------------------------------------------ ingest lookup (cached)

type CacheEntry = { site: TrackingSite | null; expires: number };
const SITE_CACHE_MS = 30_000;
const SITE_CACHE_MAX = 5000;
// Real sites and "no such key" answers live in separate maps, each least-recently-used (a Map keeps insertion order, a read re-inserts):
// an attacker rotating random keys can only evict other random keys, never the sites that are really installed.
const siteCache = new Map<string, CacheEntry>();
const missCache = new Map<string, CacheEntry>();
const MISS_CACHE_MAX = 2000;

function cacheGet(map: Map<string, CacheEntry>, key: string, now: number): CacheEntry | null {
    const hit = map.get(key);
    if (!hit) return null;
    map.delete(key);
    if (hit.expires <= now) return null;
    map.set(key, hit); // most recently used
    return hit;
}
function cacheSet(map: Map<string, CacheEntry>, max: number, key: string, entry: CacheEntry): void {
    map.delete(key);
    while (map.size >= max) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
    }
    map.set(key, entry);
}

export function forgetSiteKey(key: string): void {
    siteCache.delete(key);
    missCache.delete(key);
}
export function clearSiteCache(): void {
    siteCache.clear();
    missCache.clear();
}

/**
 * The site for a public key, cached for 30 seconds (a miss too, so a flood of random keys costs one query per key and half minute).
 * A key that is not shaped like a key never reaches the database. Settings changes made through this process are visible at once;
 * on other processes within 30 seconds.
 */
export async function findSiteByKey(key: string): Promise<TrackingSite | null> {
    if (!SITE_KEY_RE.test(key)) return null;
    const now = Date.now();
    const cached = cacheGet(siteCache, key, now) ?? cacheGet(missCache, key, now);
    if (cached) return cached.site;
    const row = await queryOne(`SELECT * FROM tracking_sites WHERE public_key = ? LIMIT 1`, [key]);
    const site = row ? mapSite(row) : null;
    cacheSet(site ? siteCache : missCache, site ? SITE_CACHE_MAX : MISS_CACHE_MAX, key, { site, expires: now + SITE_CACHE_MS });
    return site;
}
