/**
 * Raise v1 matches. A listing never scores the directory: it reads SAVED scores (raise_match_scores, migration 113) with a keyset, 50 at a time, and
 * answers { status: "scoring", progress } while a background run (scores.service.ts) is making them. The pure scorer is matching.ts; the plan is
 * docs/funding-suite/matching-paging-plan.md. Plain lookups, no JOIN between tables (collations may differ); all values are bound parameters.
 */
import { query } from "@plutomis/db";
import { badRequest, type CrmContext } from "../crm/common.js";
import { NO_PORTFOLIO, decodeKeyCursor, encodeKeyCursor, fundOfRow, scoreFund, type MatchProfile, type MatchResult, type Tier } from "./matching.js";
import { FUND_COLUMNS, competitorHitsFor, fundCardOf, portfolioStatsFor, type FundCard } from "./match-data.js";
import { currentScores } from "./scores.service.js";
import { FUND_TYPES, type FundType } from "../fundraising/funds.service.js";
import { loadBusiness, loadProfile, matchProfileOf, missingInputs, profileReady, type RaiseProfile } from "./profile.js";

export { FUND_COLUMNS, competitorHitsFor, fundCardOf, portfolioStatsFor, type FundCard };

export const PAGE_SIZE = 50;

export interface MatchItem {
    fund: FundCard; score: number; tier: Tier; signals_used: string; reasons: string[]; warnings: string[]; in_pipeline: boolean; target_id: string | null; breakdown: MatchResult["breakdown"];
}

/** `type`: only investors of these fund types (the fund_type vocabulary). The rows are cut in SQL, so the cursor, the page size, the total and the tier counts all follow it. */
export interface MatchQuery { tier?: Tier; stretch?: boolean; type?: readonly FundType[]; limit?: number; cursor?: string }

/** The accepted types of a request, in vocabulary order and without repeats; anything outside the vocabulary is a 400 (the route validates first, this guards direct callers). */
export function normalizeTypes(type: readonly string[] | undefined): FundType[] | null {
    if (!type || type.length === 0) return null;
    const bad = type.find((t) => !(FUND_TYPES as readonly string[]).includes(t));
    if (bad !== undefined) throw badRequest("Unknown investor type");
    return FUND_TYPES.filter((t) => type.includes(t));
}

/** Rows of this workspace that are scored for the marker, restricted to the funds of these types: a plain subquery on vc_funds (primary key lookups), no JOIN. */
const typeClause = (types: readonly string[]) => `fund_id IN (SELECT id FROM vc_funds WHERE fund_type IN (${types.map(() => "?").join(",")}))`;

/** Fund id to the fund-level target id of this workspace (null when the workspace only saved people from that fund), for the funds given. */
export async function pipelineFunds(workspaceId: string, fundIds: string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    if (!fundIds.length) return out;
    const rows = await query<any>(`SELECT id, fund_id, source FROM fundraising_targets WHERE workspace_id = ? AND fund_id IN (${fundIds.map(() => "?").join(",")})`, [workspaceId, ...fundIds]);
    for (const r of rows) {
        const fund = String(r.fund_id);
        if (r.source) out.set(fund, String(r.id));
        else if (!out.has(fund)) out.set(fund, null);
    }
    return out;
}

const json = <T>(raw: unknown, fallback: T): T => {
    try { return typeof raw === "string" && raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
};

export interface MatchPage {
    status: "scoring" | "ready";
    progress: { done: number; total: number };
    items: MatchItem[];
    next_cursor: string | null;
    total: number;
    counts: { strong: number; good: number; stretch: number };
    missing: string[];
}

/**
 * One page of the saved ranking. `status: "scoring"` (no items) while the scores for the current profile are being made, or when the view needs stretch
 * rows that are not all scored yet; a page whose order could still change is never returned. `limit` defaults to 50 and is at most 50.
 */
export async function listMatches(ctx: CrmContext, q: MatchQuery, now = new Date()): Promise<MatchPage> {
    const profile = await loadProfile(ctx.workspaceId);
    const missing = missingInputs(profile);
    const zero = { strong: 0, good: 0, stretch: 0 };
    if (!profileReady(profile)) return { status: "ready", progress: { done: 0, total: 0 }, items: [], next_cursor: null, total: 0, counts: zero, missing };

    const limit = Math.min(Math.max(Math.trunc(q.limit ?? PAGE_SIZE) || PAGE_SIZE, 1), PAGE_SIZE);
    const after = q.cursor === undefined ? null : decodeKeyCursor(q.cursor);
    if (q.cursor !== undefined && after === null) throw badRequest("The cursor is not valid");
    const includeStretch = !!q.stretch || q.tier === "stretch";

    const { marker, status } = await currentScores(ctx.workspaceId, profile, now);
    const current = status.scored_for === marker.id;
    const progress = { done: current ? status.done : 0, total: current ? status.total : 0 };
    // exact: every row of this view is scored. Strong, good and the default list hold only funds of the stage pass; stretch rows need the whole directory.
    const exact = current && (status.state === "ready" || (status.state === "scoring" && status.stage_pass_done && !includeStretch));
    if (!exact) return { status: "scoring", progress, items: [], next_cursor: null, total: 0, counts: current && status.stage_pass_done ? status.counts : zero, missing };

    const types = normalizeTypes(q.type);
    // With a type filter the tier counts are counted from the saved rows of those funds (the status counts are for the whole directory). Strong and good rows are all
    // written once the stage pass is done; stretch rows are complete only when the run is ready, and a view that shows stretch waits for that.
    let counts = status.counts;
    if (types) {
        counts = { strong: 0, good: 0, stretch: 0 };
        const grouped = await query<any>(`SELECT tier, COUNT(*) AS n FROM raise_match_scores WHERE workspace_id = ? AND scored_for = ? AND ${typeClause(types)} GROUP BY tier`, [ctx.workspaceId, marker.id, ...types]);
        for (const g of grouped) if (g.tier in counts) counts[g.tier as Tier] = Number(g.n);
    }
    const total = q.tier ? counts[q.tier] : includeStretch ? counts.strong + counts.good + counts.stretch : counts.strong + counts.good;
    const where = ["workspace_id = ?", "scored_for = ?"];
    const params: Array<string | number> = [ctx.workspaceId, marker.id];
    if (q.tier) { where.push("tier = ?"); params.push(q.tier); }
    else if (!includeStretch) where.push("shown = 1");
    if (types) { where.push(typeClause(types)); params.push(...types); }
    if (after !== null) { where.push("sort_key > ?"); params.push(after); }
    const index = q.tier ? "rms_tier_idx" : includeStretch ? "rms_all_idx" : "rms_shown_idx";
    const rows = await query<any>(
        `SELECT fund_id, score, tier, signals_used, sort_key, reasons_json, warnings_json, breakdown_json FROM raise_match_scores FORCE INDEX (${index}) WHERE ${where.join(" AND ")} ORDER BY sort_key LIMIT ${limit + 1}`,
        params,
    );
    const page = rows.slice(0, limit);
    const ids = page.map((r: any) => String(r.fund_id));
    const funds = new Map<string, any>();
    if (ids.length) for (const f of await query<any>(`SELECT ${FUND_COLUMNS} FROM vc_funds WHERE id IN (${ids.map(() => "?").join(",")})`, ids)) funds.set(String(f.id), f);
    const inPipe = await pipelineFunds(ctx.workspaceId, ids);
    const items: MatchItem[] = [];
    for (const r of page) {
        const id = String(r.fund_id);
        const fund = funds.get(id);
        if (!fund) continue; // removed from the directory since it was scored: the next listing starts a run
        items.push({
            fund: fundCardOf(fund), score: Number(r.score), tier: r.tier as Tier, signals_used: String(r.signals_used), reasons: json<string[]>(r.reasons_json, []), warnings: json<string[]>(r.warnings_json, []),
            in_pipeline: inPipe.has(id), target_id: inPipe.get(id) ?? null, breakdown: json(r.breakdown_json, {}) as MatchResult["breakdown"],
        });
    }
    return { status: "ready", progress, items, next_cursor: rows.length > limit ? encodeKeyCursor(String(page[page.length - 1].sort_key)) : null, total, counts, missing };
}

/** The score, tier and sentences for one fund (the snapshot saved on a target). Null score when the workspace has no usable profile. */
export async function snapshotFor(workspaceId: string, fundRow: any, profile?: RaiseProfile, now = new Date()) {
    const p = profile ?? (await loadProfile(workspaceId));
    if (!profileReady(p)) return null;
    const id = String(fundRow.id);
    const mp: MatchProfile = matchProfileOf(p);
    const competitors = (await loadBusiness(workspaceId)).competitors;
    const [stats, hits] = await Promise.all([portfolioStatsFor([id]), competitorHitsFor(competitors, new Set([id]))]);
    return scoreFund(mp, fundOfRow(fundRow), stats.get(id) ?? NO_PORTFOLIO, hits.get(id) ?? [], now);
}
