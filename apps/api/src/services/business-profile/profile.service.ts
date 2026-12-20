/**
 * The Business Profile service (migration 67): one profile per workspace, read by the Content Automation setup, the reply bot, the booking bot
 * and Pluto.
 *
 * Rules
 *   - every statement carries workspace_id; segment ids from a client are looked up inside the workspace (a foreign and a missing id are the same 404)
 *   - viewers read; a member edits their OWN voice; an admin or owner edits everything else (the workspace default voice included)
 *   - every save of the workspace level profile bumps `revision` and writes an immutable `profile_versions` snapshot (who, note); a request that
 *     carries a stale `revision` is a 409 with the current profile, so two people cannot overwrite each other
 *   - a save that changes nothing writes nothing (no revision bump, no version)
 *   - nothing here is written by an AI by itself: the agent only stores a proposal that a person confirms (services/agent/suite/tools-profile.ts)
 *
 * `db` is injected ({ query, queryOne, execute, transaction? }) so the service runs on the real pool (default) and on fakes.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { withTransaction } from "../booking/common.js";
import {
    CONSUMERS, PROFILE_LIMITS, ProposalProblem, applyChangesToSnapshot, SECTION_SCHEMAS, diffProfile, emptyCore, emptyRedLines, emptySegment, emptyVoice, matchLeadToSegment, normalizeList, normalizeRedLines,
    type DiffLine, type FitSegment, type ProfileCore, type ProposedChanges, type ProfileSection, type ProfileSnapshot, type RedLines, type SegmentRow, type VoiceRow,
} from "../../lib/business-profile.js";
import type { Violation } from "../../lib/limits-zod.js";
import { markBrainDirty } from "../brain-check/dirty.js";

export type Db = {
    query: (sql: string, params?: any[]) => Promise<any[]>;
    queryOne: (sql: string, params?: any[]) => Promise<any | null>;
    execute: (sql: string, params?: any[]) => Promise<any>;
    /** run `fn` in one database transaction; absent on fakes (then `fn` runs directly) */
    transaction?: <T>(fn: (db: Db) => Promise<T>) => Promise<T>;
};

export const realDb: Db = {
    query: (sql, params) => query(sql, params) as Promise<any[]>,
    queryOne: (sql, params) => queryOne(sql, params) as Promise<any | null>,
    execute: (sql, params) => execute(sql, params) as Promise<any>,
    transaction: (fn) =>
        withTransaction((tx) =>
            fn({
                query: async (sql, params = []) => tx.query(sql, params) as any,
                queryOne: async (sql, params = []) => ((await tx.query(sql, params)) as any[])[0] ?? null,
                execute: async (sql, params = []) => (await tx.query(sql, params)) as any,
            }),
        ),
};

export type ProfileCtx = { workspaceId: string; userId: string; role: string; log?: any; queues?: any };

export class ProfileError extends Error {
    status: number;
    code: string;
    violations?: Violation[];
    data?: Record<string, unknown>;
    constructor(status: number, code: string, message: string, extra: { violations?: Violation[]; data?: Record<string, unknown> } = {}) {
        super(message);
        this.name = "ProfileError";
        this.status = status;
        this.code = code;
        this.violations = extra.violations;
        this.data = extra.data;
    }
}
export const notFound = (what: string) => new ProfileError(404, "not_found", `${what} not found`);
const forbidden = (message: string) => new ProfileError(403, "forbidden", message);
const invalid = (field: string, message: string) => new ProfileError(400, "invalid_request", message, { violations: [{ field, message }] });

export const isAdmin = (ctx: Pick<ProfileCtx, "role">) => ctx.role === "owner" || ctx.role === "admin";
export const canEditOwnVoice = (ctx: Pick<ProfileCtx, "role">) => ctx.role === "owner" || ctx.role === "admin" || ctx.role === "member";
export const permissionsOf = (ctx: Pick<ProfileCtx, "role">) => ({
    role: ctx.role,
    can_edit_profile: isAdmin(ctx),
    can_edit_own_voice: canEditOwnVoice(ctx),
    can_edit_workspace_voice: isAdmin(ctx),
});
const requireAdmin = (ctx: ProfileCtx) => {
    if (!isAdmin(ctx)) throw forbidden("Only workspace admins and owners can change the business profile");
};

/** True when the error means one of the migration 67 tables is missing (the migration has not been applied yet). */
export const profileTablesMissing = (err: any) => (err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146) && /business_|profile_versions/.test(String(err?.message ?? ""));

// ---------------------------------------------------------------------------
// Row mapping
// ---------------------------------------------------------------------------

function parseList(v: unknown, max: number = PROFILE_LIMITS.list_items, len: number = PROFILE_LIMITS.list_item_length): string[] {
    if (Array.isArray(v)) return normalizeList(v, max, len);
    if (typeof v !== "string" || !v) return [];
    try {
        return normalizeList(JSON.parse(v), max, len);
    } catch {
        return [];
    }
}
function parseRedLines(v: unknown): RedLines {
    let obj: any = v;
    if (typeof v === "string") {
        try {
            obj = JSON.parse(v);
        } catch {
            obj = null;
        }
    }
    return normalizeRedLines(obj && typeof obj === "object" ? obj : emptyRedLines());
}
const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);
const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));

function rowToCore(row: any | null): ProfileCore {
    if (!row) return emptyCore();
    return {
        what_we_do: s(row.what_we_do), what_we_sell: s(row.what_we_sell), offer_summary: s(row.offer_summary),
        proof_points: parseList(row.proof_points, PROFILE_LIMITS.proof_points), competitors: parseList(row.competitors, PROFILE_LIMITS.competitors, 120),
        how_we_sell: s(row.how_we_sell), red_lines: parseRedLines(row.red_lines), meetings_good_fit_only: Number(row.meetings_good_fit_only) === 1,
    };
}
export function rowToSegment(r: any): SegmentRow {
    return {
        id: r.id, name: s(r.name), is_primary: Number(r.is_primary) === 1, summary: s(r.summary),
        titles: parseList(r.titles), industries: parseList(r.industries), company_sizes: parseList(r.company_sizes, PROFILE_LIMITS.list_items, 60),
        regions: parseList(r.regions, PROFILE_LIMITS.list_items, 80), pains: parseList(r.pains, PROFILE_LIMITS.list_items, 300), exclusions: parseList(r.exclusions),
        angle: s(r.angle), position: Number(r.position ?? 0),
    };
}
export function rowToVoice(r: any): VoiceRow {
    return {
        user_id: r.user_id ?? null, voice_prompt: s(r.voice_prompt), tone: s(r.tone) || "professional", post_style: s(r.post_style) || "conversational", audience: s(r.audience),
        forbidden_words: parseList(r.forbidden_words, PROFILE_LIMITS.voice_forbidden_words, PROFILE_LIMITS.red_line_item_length),
        example_post_ids: parseList(r.example_post_ids, PROFILE_LIMITS.example_posts, 64),
    };
}

// ---------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------

export type LoadedProfile = {
    exists: boolean;
    revision: number;
    updated_at: string | null;
    updated_by: string | null;
    profile: ProfileCore;
    segments: SegmentRow[];
    keywords: string[];
    /** the workspace default voice (user_id NULL), null when none has been saved */
    default_voice: VoiceRow | null;
};

export async function loadProfile(db: Db, workspaceId: string): Promise<LoadedProfile> {
    const row = await db.queryOne(`SELECT * FROM business_profiles WHERE workspace_id = ? LIMIT 1`, [workspaceId]);
    const segments = (await db.query(`SELECT * FROM business_icp_segments WHERE workspace_id = ? ORDER BY position ASC, created_at ASC, id ASC`, [workspaceId])).map(rowToSegment);
    const keywords = (await db.query(`SELECT keyword FROM business_keywords WHERE workspace_id = ? ORDER BY position ASC, created_at ASC`, [workspaceId])).map((r: any) => String(r.keyword));
    const dv = await db.queryOne(`SELECT * FROM business_voices WHERE workspace_id = ? AND user_id IS NULL LIMIT 1`, [workspaceId]);
    return {
        exists: !!row,
        revision: row ? Number(row.revision) : 0,
        updated_at: row ? iso(row.updated_at) : null,
        updated_by: row?.updated_by ?? null,
        profile: rowToCore(row),
        segments,
        keywords,
        default_voice: dv ? rowToVoice(dv) : null,
    };
}

export async function loadUserVoice(db: Db, workspaceId: string, userId: string): Promise<VoiceRow | null> {
    const r = await db.queryOne(`SELECT * FROM business_voices WHERE workspace_id = ? AND user_id = ? LIMIT 1`, [workspaceId, userId]);
    return r ? rowToVoice(r) : null;
}

export function snapshotOf(p: LoadedProfile): ProfileSnapshot {
    return {
        profile: p.profile,
        segments: p.segments.map(({ position: _p, ...rest }) => rest),
        keywords: p.keywords,
        voice: p.default_voice ?? emptyVoice(null),
    };
}

/** Does the workspace already have a Content Automation setup the profile could start from? (the empty state note) */
async function hasContentSetup(db: Db, workspaceId: string): Promise<boolean> {
    try {
        const r = await db.queryOne(`SELECT 1 AS x FROM content_automation_settings WHERE workspace_id = ? LIMIT 1`, [workspaceId]);
        if (r) return true;
        const v = await db.queryOne(`SELECT 1 AS x FROM post_content_configs WHERE workspace_id = ? AND is_active = 1 LIMIT 1`, [workspaceId]);
        return !!v;
    } catch {
        return false;
    }
}

export async function getProfileView(db: Db, ctx: ProfileCtx) {
    const p = await loadProfile(db, ctx.workspaceId);
    const mine = await loadUserVoice(db, ctx.workspaceId, ctx.userId);
    const empty =
        !p.exists ||
        (!p.profile.what_we_do && !p.profile.what_we_sell && !p.profile.offer_summary && !p.profile.how_we_sell && p.segments.length === 0 && p.keywords.length === 0 && !p.default_voice);
    return {
        exists: p.exists,
        empty,
        revision: p.revision,
        updated_at: p.updated_at,
        updated_by: p.updated_by,
        profile: p.profile,
        segments: p.segments,
        keywords: p.keywords,
        voice: { mine: mine ?? null, workspace_default: p.default_voice, mine_inherits: !mine },
        permissions: permissionsOf(ctx),
        limits: PROFILE_LIMITS,
        consumers: CONSUMERS,
        content_setup_available: empty ? await hasContentSetup(db, ctx.workspaceId) : false,
    };
}

// ---------------------------------------------------------------------------
// Commit: the one place every workspace level change goes through
// ---------------------------------------------------------------------------

async function inTx<T>(db: Db, fn: (d: Db) => Promise<T>): Promise<T> {
    return db.transaction ? db.transaction(fn) : fn(db);
}

export type CommitResult = { changed: boolean; revision: number; diff: DiffLine[]; version: number | null };

/**
 * Applies `mutate` to the workspace level profile inside one transaction, then (when something changed) bumps the revision and writes the version.
 * `expectedRevision` is the revision the client saw; a different current revision is a 409 and nothing is written.
 */
export async function commitChange(
    db: Db,
    ctx: Pick<ProfileCtx, "workspaceId" | "userId">,
    opts: { expectedRevision?: number; note?: string | null },
    mutate: (tx: Db) => Promise<void>,
): Promise<CommitResult> {
    const ws = ctx.workspaceId;
    await db.execute(
        `INSERT IGNORE INTO business_profiles (workspace_id, proof_points, competitors, red_lines, revision, updated_by) VALUES (?, '[]', '[]', ?, 1, ?)`,
        [ws, JSON.stringify(emptyRedLines()), ctx.userId],
    );
    const result = await inTx(db, async (tx) => {
        // tx.query, not queryOne: the shared queryOne appends LIMIT 1 after FOR UPDATE, which is a syntax error
        const locked = (await tx.query(`SELECT revision FROM business_profiles WHERE workspace_id = ? FOR UPDATE`, [ws]))[0];
        const current = Number(locked?.revision ?? 1);
        if (opts.expectedRevision !== undefined && opts.expectedRevision !== current) {
            throw new ProfileError(409, "conflict", "Someone else changed the business profile since you opened it. Reload to see their changes.", { data: { current_revision: current } });
        }
        const before = snapshotOf(await loadProfile(tx, ws));
        await mutate(tx);
        const afterLoaded = await loadProfile(tx, ws);
        const after = snapshotOf(afterLoaded);
        if (JSON.stringify(before) === JSON.stringify(after)) return { changed: false, revision: current, diff: [], version: null };
        const next = current + 1;
        await tx.execute(`UPDATE business_profiles SET revision = ?, updated_by = ?, updated_at = NOW(3) WHERE workspace_id = ?`, [next, ctx.userId, ws]);
        await tx.execute(`INSERT INTO profile_versions (workspace_id, version, snapshot, note, created_by) VALUES (?, ?, ?, ?, ?)`, [ws, next, JSON.stringify(after), opts.note?.slice(0, PROFILE_LIMITS.note) ?? null, ctx.userId]);
        return { changed: true, revision: next, diff: diffProfile(before, after), version: next };
    });
    // the Brain Check runs a debounced check after the profile changed
    if (result.changed) void markBrainDirty(ws);
    return result;
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

export async function writeKeywords(tx: Db, ws: string, keywords: string[]) {
    const next = normalizeList(keywords, PROFILE_LIMITS.keywords, PROFILE_LIMITS.keyword_length);
    await tx.execute(`DELETE FROM business_keywords WHERE workspace_id = ?`, [ws]);
    for (let i = 0; i < next.length; i++) {
        await tx.execute(`INSERT IGNORE INTO business_keywords (workspace_id, keyword, position) VALUES (?, ?, ?)`, [ws, next[i], i]);
    }
}

export function parseSection(section: string, data: unknown) {
    if (!(section in SECTION_SCHEMAS)) throw notFound("Section");
    const schema = SECTION_SCHEMAS[section as ProfileSection];
    const parsed = schema.safeParse(data);
    if (!parsed.success) {
        const violations = parsed.error.issues.map((i) => ({ field: i.path.join(".") || section, message: `${i.path.join(".") || section}: ${i.message}` }));
        throw new ProfileError(400, "invalid_request", violations.map((v) => v.message).join("; "), { violations });
    }
    return parsed.data as Record<string, any>;
}

export async function saveSection(db: Db, ctx: ProfileCtx, section: string, body: { revision?: number; note?: string | null; data: unknown }) {
    requireAdmin(ctx);
    const data = parseSection(section, body.data);
    const result = await commitChange(db, ctx, { expectedRevision: body.revision, note: body.note }, (tx) => applySection(tx, ctx.workspaceId, section as ProfileSection, data));
    if (result.changed) await propagateToLegacy(db, ctx, section === "keywords" ? { keywords: true } : section === "red_lines" ? { red_lines: true } : {});
    return result;
}

/** Applies a validated section patch (partial fields keep the others as they are). */
export async function applySection(tx: Db, ws: string, section: ProfileSection, data: Record<string, any>): Promise<void> {
    const row = rowToCore(await tx.queryOne(`SELECT * FROM business_profiles WHERE workspace_id = ? LIMIT 1`, [ws]));
    if (section === "keywords") {
        await writeKeywords(tx, ws, data.keywords ?? []);
        return;
    }
    if (section === "company") {
        const next = {
            what_we_do: data.what_we_do ?? row.what_we_do, what_we_sell: data.what_we_sell ?? row.what_we_sell, offer_summary: data.offer_summary ?? row.offer_summary,
            proof_points: data.proof_points !== undefined ? normalizeList(data.proof_points, PROFILE_LIMITS.proof_points) : row.proof_points,
            competitors: data.competitors !== undefined ? normalizeList(data.competitors, PROFILE_LIMITS.competitors, 120) : row.competitors,
        };
        await tx.execute(`UPDATE business_profiles SET what_we_do = ?, what_we_sell = ?, offer_summary = ?, proof_points = ?, competitors = ? WHERE workspace_id = ?`, [
            next.what_we_do || null, next.what_we_sell || null, next.offer_summary || null, JSON.stringify(next.proof_points), JSON.stringify(next.competitors), ws,
        ]);
        return;
    }
    if (section === "how_we_sell") {
        await tx.execute(`UPDATE business_profiles SET how_we_sell = ?, meetings_good_fit_only = ? WHERE workspace_id = ?`, [
            (data.how_we_sell ?? row.how_we_sell) || null, (data.meetings_good_fit_only ?? row.meetings_good_fit_only) ? 1 : 0, ws,
        ]);
        return;
    }
    if (section === "red_lines") {
        const next = normalizeRedLines({
            forbidden_words: data.forbidden_words ?? row.red_lines.forbidden_words,
            forbidden_claims: data.forbidden_claims ?? row.red_lines.forbidden_claims,
            forbidden_topics: data.forbidden_topics ?? row.red_lines.forbidden_topics,
        });
        await tx.execute(`UPDATE business_profiles SET red_lines = ? WHERE workspace_id = ?`, [JSON.stringify(next), ws]);
    }
}

// ---------------------------------------------------------------------------
// Segments
// ---------------------------------------------------------------------------

const J = (v: string[]) => JSON.stringify(v);

async function requireSegment(tx: Db, ws: string, id: string): Promise<SegmentRow> {
    const r = await tx.queryOne(`SELECT * FROM business_icp_segments WHERE workspace_id = ? AND id = ? LIMIT 1`, [ws, id]);
    if (!r) throw notFound("Segment");
    return rowToSegment(r);
}

export async function createSegment(db: Db, ctx: ProfileCtx, body: Partial<SegmentRow> & { name: string; revision?: number; note?: string | null }) {
    requireAdmin(ctx);
    const id = randomUUID();
    const result = await commitChange(db, ctx, { expectedRevision: body.revision, note: body.note ?? `Added segment ${body.name}` }, async (tx) => {
        const rows = await tx.query(`SELECT id, is_primary, position FROM business_icp_segments WHERE workspace_id = ? FOR UPDATE`, [ctx.workspaceId]);
        if (rows.length >= PROFILE_LIMITS.segments) throw invalid("name", `A workspace can have at most ${PROFILE_LIMITS.segments} segments`);
        const makePrimary = rows.length === 0 || body.is_primary === true;
        if (makePrimary) await tx.execute(`UPDATE business_icp_segments SET is_primary = 0 WHERE workspace_id = ?`, [ctx.workspaceId]);
        const position = rows.reduce((m: number, r: any) => Math.max(m, Number(r.position)), -1) + 1;
        await tx.execute(
            `INSERT INTO business_icp_segments (workspace_id, id, name, is_primary, summary, titles, industries, company_sizes, regions, pains, exclusions, angle, position, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                ctx.workspaceId, id, body.name, makePrimary ? 1 : 0, body.summary || null, J(normalizeList(body.titles)), J(normalizeList(body.industries)), J(normalizeList(body.company_sizes, 30, 60)),
                J(normalizeList(body.regions, 30, 80)), J(normalizeList(body.pains, 30, 300)), J(normalizeList(body.exclusions)), body.angle || null, position, ctx.userId,
            ],
        );
    });
    if (result.changed) await propagateToLegacy(db, ctx, { icp: true });
    return { ...result, id };
}

export async function updateSegment(db: Db, ctx: ProfileCtx, id: string, body: Partial<SegmentRow> & { revision?: number; note?: string | null }) {
    requireAdmin(ctx);
    await requireSegment(db, ctx.workspaceId, id);
    const result = await commitChange(db, ctx, { expectedRevision: body.revision, note: body.note }, async (tx) => {
        const cur = await requireSegment(tx, ctx.workspaceId, id);
        if (body.is_primary === false && cur.is_primary) throw invalid("is_primary", "Mark another segment as primary instead, there is always one primary segment");
        if (body.is_primary === true && !cur.is_primary) {
            await tx.execute(`UPDATE business_icp_segments SET is_primary = 0 WHERE workspace_id = ?`, [ctx.workspaceId]);
        }
        const next = {
            name: body.name ?? cur.name, summary: body.summary ?? cur.summary, titles: body.titles !== undefined ? normalizeList(body.titles) : cur.titles,
            industries: body.industries !== undefined ? normalizeList(body.industries) : cur.industries,
            company_sizes: body.company_sizes !== undefined ? normalizeList(body.company_sizes, 30, 60) : cur.company_sizes,
            regions: body.regions !== undefined ? normalizeList(body.regions, 30, 80) : cur.regions,
            pains: body.pains !== undefined ? normalizeList(body.pains, 30, 300) : cur.pains,
            exclusions: body.exclusions !== undefined ? normalizeList(body.exclusions) : cur.exclusions, angle: body.angle ?? cur.angle,
        };
        await tx.execute(
            `UPDATE business_icp_segments SET name = ?, is_primary = ?, summary = ?, titles = ?, industries = ?, company_sizes = ?, regions = ?, pains = ?, exclusions = ?, angle = ?
              WHERE workspace_id = ? AND id = ?`,
            [
                next.name, body.is_primary === true || cur.is_primary ? 1 : 0, next.summary || null, J(next.titles), J(next.industries), J(next.company_sizes), J(next.regions), J(next.pains),
                J(next.exclusions), next.angle || null, ctx.workspaceId, id,
            ],
        );
    });
    if (result.changed) await propagateToLegacy(db, ctx, { icp: true });
    return result;
}

export async function deleteSegment(db: Db, ctx: ProfileCtx, id: string, body: { revision?: number; note?: string | null } = {}) {
    requireAdmin(ctx);
    await requireSegment(db, ctx.workspaceId, id);
    const result = await commitChange(db, ctx, { expectedRevision: body.revision, note: body.note }, async (tx) => {
        const cur = await requireSegment(tx, ctx.workspaceId, id);
        await tx.execute(`DELETE FROM business_icp_segments WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, id]);
        if (cur.is_primary) {
            const first = await tx.queryOne(`SELECT id FROM business_icp_segments WHERE workspace_id = ? ORDER BY position ASC, created_at ASC LIMIT 1`, [ctx.workspaceId]);
            if (first) await tx.execute(`UPDATE business_icp_segments SET is_primary = 1 WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, first.id]);
        }
    });
    if (result.changed) await propagateToLegacy(db, ctx, { icp: true });
    return result;
}

export async function reorderSegments(db: Db, ctx: ProfileCtx, body: { ids: string[]; revision?: number; note?: string | null }) {
    requireAdmin(ctx);
    const result = await commitChange(db, ctx, { expectedRevision: body.revision, note: body.note ?? "Reordered segments" }, async (tx) => {
        const rows = await tx.query(`SELECT id FROM business_icp_segments WHERE workspace_id = ?`, [ctx.workspaceId]);
        const have = new Set(rows.map((r: any) => String(r.id)));
        if (new Set(body.ids).size !== body.ids.length || body.ids.length !== have.size || body.ids.some((i) => !have.has(i))) {
            // an unknown id is the same 404 as a foreign one
            if (body.ids.some((i) => !have.has(i))) throw notFound("Segment");
            throw invalid("ids", "List every segment exactly once");
        }
        for (let i = 0; i < body.ids.length; i++) await tx.execute(`UPDATE business_icp_segments SET position = ? WHERE workspace_id = ? AND id = ?`, [i, ctx.workspaceId, body.ids[i]]);
    });
    if (result.changed) await propagateToLegacy(db, ctx, { icp: true });
    return result;
}

// ---------------------------------------------------------------------------
// Voice
// ---------------------------------------------------------------------------

export async function saveVoice(
    db: Db,
    ctx: ProfileCtx,
    body: { scope: "mine" | "workspace"; revision?: number; note?: string | null } & Partial<Omit<VoiceRow, "user_id">>,
) {
    const fields = (cur: VoiceRow): VoiceRow => ({
        user_id: cur.user_id,
        voice_prompt: body.voice_prompt ?? cur.voice_prompt,
        tone: body.tone ?? cur.tone,
        post_style: body.post_style ?? cur.post_style,
        audience: body.audience ?? cur.audience,
        forbidden_words: body.forbidden_words !== undefined ? normalizeList(body.forbidden_words, PROFILE_LIMITS.voice_forbidden_words, PROFILE_LIMITS.red_line_item_length) : cur.forbidden_words,
        example_post_ids: body.example_post_ids !== undefined ? normalizeList(body.example_post_ids, PROFILE_LIMITS.example_posts, 64) : cur.example_post_ids,
    });
    if (body.scope === "workspace") {
        requireAdmin(ctx);
        const result = await commitChange(db, ctx, { expectedRevision: body.revision, note: body.note ?? "Edited the workspace voice" }, async (tx) => {
            const cur = (await loadProfile(tx, ctx.workspaceId)).default_voice ?? emptyVoice(null);
            await upsertVoice(tx, ctx.workspaceId, null, fields(cur), ctx.userId);
        });
        if (result.changed) await propagateToLegacy(db, ctx, { voice: true });
        return { ...result, scope: "workspace" as const };
    }
    if (!canEditOwnVoice(ctx)) throw forbidden("Viewers cannot edit a voice");
    // a personal voice is not part of the workspace profile: no revision bump, no version, never shared in a snapshot
    const cur = (await loadUserVoice(db, ctx.workspaceId, ctx.userId)) ?? emptyVoice(ctx.userId);
    const wsDefault = (await loadProfile(db, ctx.workspaceId)).default_voice;
    // a first personal voice starts from the workspace default, so "yours" is never blank because one field was typed
    const base = cur.voice_prompt || cur.audience || cur.forbidden_words.length ? cur : { ...(wsDefault ?? cur), user_id: ctx.userId };
    await upsertVoice(db, ctx.workspaceId, ctx.userId, fields(base), ctx.userId);
    return { changed: true, revision: (await loadProfile(db, ctx.workspaceId)).revision, diff: [], version: null, scope: "mine" as const };
}

export async function upsertVoice(tx: Db, ws: string, userId: string | null, v: VoiceRow, by: string | null) {
    await tx.execute(
        `INSERT INTO business_voices (workspace_id, id, user_id, voice_prompt, tone, post_style, audience, forbidden_words, example_post_ids, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE voice_prompt = VALUES(voice_prompt), tone = VALUES(tone), post_style = VALUES(post_style), audience = VALUES(audience),
           forbidden_words = VALUES(forbidden_words), example_post_ids = VALUES(example_post_ids), updated_by = VALUES(updated_by)`,
        [ws, randomUUID(), userId, v.voice_prompt || null, v.tone || null, v.post_style || null, v.audience || null, J(v.forbidden_words), J(v.example_post_ids), by],
    );
}

export async function deleteMyVoice(db: Db, ctx: ProfileCtx) {
    if (!canEditOwnVoice(ctx)) throw forbidden("Viewers cannot edit a voice");
    await db.execute(`DELETE FROM business_voices WHERE workspace_id = ? AND user_id = ?`, [ctx.workspaceId, ctx.userId]);
    return { ok: true };
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export async function listVersions(db: Db, ctx: ProfileCtx, limit = 50) {
    const rows = await db.query(`SELECT version, note, created_by, created_at FROM profile_versions WHERE workspace_id = ? ORDER BY version DESC LIMIT ?`, [ctx.workspaceId, Math.min(100, Math.max(1, limit))]);
    return rows.map((r: any) => ({ version: Number(r.version), note: r.note ?? null, created_by: r.created_by ?? null, created_at: iso(r.created_at) }));
}

export async function getVersion(db: Db, ctx: ProfileCtx, version: number) {
    const r = await db.queryOne(`SELECT version, snapshot, note, created_by, created_at FROM profile_versions WHERE workspace_id = ? AND version = ? LIMIT 1`, [ctx.workspaceId, version]);
    if (!r) throw notFound("Version");
    let snapshot: ProfileSnapshot | null = null;
    try {
        snapshot = typeof r.snapshot === "string" ? JSON.parse(r.snapshot) : r.snapshot;
    } catch {
        snapshot = null;
    }
    return { version: Number(r.version), note: r.note ?? null, created_by: r.created_by ?? null, created_at: iso(r.created_at), snapshot };
}

/** Makes the database equal `snap`: the profile fields, the keywords, the segments (ids kept, new ones get an id) and the workspace default voice. */
export async function writeSnapshot(tx: Db, ctx: Pick<ProfileCtx, "workspaceId" | "userId">, snap: ProfileSnapshot): Promise<void> {
    const ws = ctx.workspaceId;
    const core = { ...emptyCore(), ...snap.profile, red_lines: normalizeRedLines(snap.profile.red_lines) };
    await tx.execute(
        `UPDATE business_profiles SET what_we_do = ?, what_we_sell = ?, offer_summary = ?, proof_points = ?, competitors = ?, how_we_sell = ?, red_lines = ?, meetings_good_fit_only = ? WHERE workspace_id = ?`,
        [core.what_we_do || null, core.what_we_sell || null, core.offer_summary || null, J(normalizeList(core.proof_points, 20)), J(normalizeList(core.competitors, 20, 120)), core.how_we_sell || null, JSON.stringify(core.red_lines), core.meetings_good_fit_only ? 1 : 0, ws],
    );
    await writeKeywords(tx, ws, snap.keywords ?? []);
    await tx.execute(`DELETE FROM business_icp_segments WHERE workspace_id = ?`, [ws]);
    const segs = (snap.segments ?? []).slice(0, PROFILE_LIMITS.segments);
    let primarySeen: boolean = false;
    for (let i = 0; i < segs.length; i++) {
        const g: any = segs[i];
        const isPrimaryNow: boolean = !!g.is_primary && !primarySeen;
        primarySeen = primarySeen || isPrimaryNow;
        const id = g.id && !String(g.id).startsWith("new-") ? g.id : randomUUID();
        await tx.execute(
            `INSERT INTO business_icp_segments (workspace_id, id, name, is_primary, summary, titles, industries, company_sizes, regions, pains, exclusions, angle, position, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [ws, id, s(g.name).slice(0, 120) || "Segment", isPrimaryNow ? 1 : 0, g.summary || null, J(normalizeList(g.titles)), J(normalizeList(g.industries)), J(normalizeList(g.company_sizes, 30, 60)), J(normalizeList(g.regions, 30, 80)), J(normalizeList(g.pains, 30, 300)), J(normalizeList(g.exclusions)), g.angle || null, i, ctx.userId],
        );
    }
    if (segs.length > 0 && !primarySeen) await tx.execute(`UPDATE business_icp_segments SET is_primary = 1 WHERE workspace_id = ? AND position = 0`, [ws]);
    if (snap.voice) await upsertVoice(tx, ws, null, { ...emptyVoice(null), ...snap.voice, user_id: null }, ctx.userId);
}

export async function restoreVersion(db: Db, ctx: ProfileCtx, version: number, body: { revision?: number } = {}) {
    requireAdmin(ctx);
    const v = await getVersion(db, ctx, version);
    const snap = v.snapshot;
    if (!snap || !snap.profile) throw new ProfileError(409, "unreadable_version", "That version cannot be read, so it cannot be restored");
    const result = await commitChange(db, ctx, { expectedRevision: body.revision, note: `Restored version ${version}` }, (tx) => writeSnapshot(tx, ctx, snap));
    if (result.changed) await propagateToLegacy(db, ctx, { keywords: keywordsChanged(result), icp: true, voice: true });
    return result;
}

// ---------------------------------------------------------------------------
// Effective profile: each field a consumer reads, with where it came from
// ---------------------------------------------------------------------------

export type EffectiveField<T = unknown> = { value: T; source: "profile" | "override"; label: string };

/**
 * What a consumer reads. `source` says whether the value is the profile's or a "different here" override held by the consumer. Overrides live in the
 * bot's configuration (bot_configs.profile_overrides_json); the content automation, booking and lead finding read the profile as it is.
 */
export async function effectiveProfile(db: Db, ctx: ProfileCtx, q: { for: "content" | "bot" | "booking" | "lead_finding"; segment?: string; user?: string }) {
    const p = await loadProfile(db, ctx.workspaceId);
    let segment: SegmentRow | null = null;
    if (q.segment) {
        segment = p.segments.find((g) => g.id === q.segment) ?? null;
        if (!segment) throw notFound("Segment");
    } else segment = p.segments.find((g) => g.is_primary) ?? p.segments[0] ?? null;
    // another person's voice is not readable by a member: only their own, or an admin's view of any
    const userId = q.user && q.user !== ctx.userId ? (isAdmin(ctx) ? q.user : null) : ctx.userId;
    if (q.user && q.user !== ctx.userId && !isAdmin(ctx)) throw notFound("User");
    const userVoice = userId ? await loadUserVoice(db, ctx.workspaceId, userId) : null;
    const voice = userVoice ?? p.default_voice ?? null;
    const voiceFrom = userVoice ? "user" : p.default_voice ? "workspace_default" : "none";

    let overrides: any = null;
    if (q.for === "bot") {
        try {
            const row = await db.queryOne(`SELECT profile_overrides_json FROM bot_configs WHERE workspace_id = ? AND scope_key = 'workspace' LIMIT 1`, [ctx.workspaceId]);
            overrides = row?.profile_overrides_json ? JSON.parse(row.profile_overrides_json) : null;
        } catch {
            overrides = null;
        }
    }
    const f = <T>(label: string, value: T, overridden = false): EffectiveField<T> => ({ label, value, source: overridden ? "override" : "profile" });
    const seg = segment;
    const fields: Record<string, EffectiveField> = {};
    if (q.for === "content") {
        fields["keywords"] = f("Keywords", p.keywords);
        fields["icp.summary"] = f("Who you want to reach", seg?.summary ?? "");
        fields["icp.titles"] = f("Job titles", seg?.titles ?? []);
        fields["icp.industries"] = f("Industries", seg?.industries ?? []);
        fields["voice"] = f("Workspace voice", p.default_voice);
    } else if (q.for === "bot") {
        const ov = overrides?.voice;
        const ovSet = !!ov && Object.values(ov).some((x) => x !== null && x !== undefined && String(x).trim() !== "");
        fields["voice"] = f(`Voice (${voiceFrom === "user" ? "the sender's own" : "workspace default"})`, voice, ovSet);
        const segIds: string[] | null = overrides?.segment_ids?.length ? overrides.segment_ids : null;
        fields["segments"] = f("Audience segments", segIds ? p.segments.filter((g) => segIds.includes(g.id)) : p.segments, !!segIds);
        fields["red_lines.forbidden_topics"] = f("Topics never to discuss", p.profile.red_lines.forbidden_topics);
        fields["red_lines.forbidden_claims"] = f("Claims never to make", p.profile.red_lines.forbidden_claims);
        fields["red_lines.forbidden_words"] = f("Words never to use", p.profile.red_lines.forbidden_words);
        fields["company.what_we_do"] = f("What we do", p.profile.what_we_do);
    } else if (q.for === "booking") {
        fields["segments"] = f("Audience segments", p.segments);
        fields["meetings_good_fit_only"] = f("Offer meetings only to good fits", p.profile.meetings_good_fit_only);
    } else {
        fields["segment.titles"] = f("Job titles", seg?.titles ?? []);
        fields["segment.industries"] = f("Industries", seg?.industries ?? []);
        fields["segment.company_sizes"] = f("Company sizes", seg?.company_sizes ?? []);
        fields["segment.regions"] = f("Regions", seg?.regions ?? []);
        fields["segment.exclusions"] = f("Exclusions", seg?.exclusions ?? []);
        fields["keywords"] = f("Keywords", p.keywords);
    }
    return {
        for: q.for,
        revision: p.revision,
        exists: p.exists,
        segment: seg ? { id: seg.id, name: seg.name, is_primary: seg.is_primary } : null,
        user_id: userId,
        voice_from: voiceFrom,
        fields,
    };
}

// ---------------------------------------------------------------------------
// For other services
// ---------------------------------------------------------------------------

/** Fit of one lead against the workspace's segments (or the subset `segmentIds`). Used by the booking bot and the reply bot. */
export function fitForLead(segments: FitSegment[], segmentIds: string[] | null | undefined, lead: Parameters<typeof matchLeadToSegment>[0]) {
    const pool = segmentIds && segmentIds.length > 0 ? segments.filter((g) => segmentIds.includes(g.id)) : segments;
    return matchLeadToSegment(lead, pool);
}

export { emptySegment };

/** Did this commit change the keyword list? (the Trend monitor only needs a nudge then) */
const keywordsChanged = (r: { diff: DiffLine[] }) => r.diff.some((d) => d.path === "keywords");

// legacy-sync is imported lazily to avoid a cycle (it needs the loaders above)
export async function propagateToLegacy(db: Db, ctx: ProfileCtx, which: { keywords?: boolean; icp?: boolean; voice?: boolean; red_lines?: boolean }) {
    const { syncLegacyFromProfile } = await import("./legacy-sync.js");
    await syncLegacyFromProfile(db, ctx, which);
}


/**
 * Applies changes the agent proposed AFTER a person confirmed them. `base_revision` (stored when the proposal was made) must still be the current
 * revision, otherwise nothing is written (409): the person confirmed a diff against a profile that has since changed.
 */
export async function applyProposedChanges(db: Db, ctx: ProfileCtx, changes: ProposedChanges, opts: { note?: string } = {}) {
    requireAdmin(ctx);
    const result = await commitChange(db, ctx, { expectedRevision: changes.base_revision, note: opts.note ? opts.note.slice(0, PROFILE_LIMITS.note) : changes.reason ? `Agent proposal: ${changes.reason}`.slice(0, PROFILE_LIMITS.note) : "Agent proposal" }, async (tx) => {
        const before = snapshotOf(await loadProfile(tx, ctx.workspaceId));
        let after: ProfileSnapshot;
        try {
            after = applyChangesToSnapshot(before, changes);
        } catch (err) {
            if (err instanceof ProposalProblem) throw err.code === "not_found" ? notFound("Segment") : new ProfileError(400, "invalid_request", err.message, { violations: [{ field: "segments", message: err.message }] });
            throw err;
        }
        await writeSnapshot(tx, ctx, after);
    });
    if (result.changed) await propagateToLegacy(db, ctx, { keywords: keywordsChanged(result), icp: true, voice: true, red_lines: true });
    return result;
}


/**
 * "Start from the content setup you already have": copies the Content Automation keywords, ICP and voice into an EMPTY profile (the migration does the same
 * for workspaces that existed when it ran). Refuses when the profile already has content, so it can never overwrite anything.
 */
export async function startFromContentSetup(db: Db, ctx: ProfileCtx) {
    requireAdmin(ctx);
    const view = await getProfileView(db, ctx);
    if (!view.empty) throw new ProfileError(409, "not_empty", "The business profile already has content, so nothing was copied.");
    const { loadContentAutomation } = await import("../content-automation.service.js");
    const { writeThroughFromContentAutomation } = await import("./legacy-sync.js");
    const state: any = await loadContentAutomation(db, ctx.workspaceId);
    await writeThroughFromContentAutomation(db, { workspaceId: ctx.workspaceId, userId: ctx.userId, keywords: state.settings.keywords, icp: state.settings.icp, voice: state.voice, log: ctx.log });
    const after = await getProfileView(db, ctx);
    return { changed: after.exists, revision: after.revision, diff: [], version: after.exists ? after.revision : null };
}
