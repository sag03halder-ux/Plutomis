/**
 * Raise targets: the funds a founder is going after (fund-level rows of fundraising_targets, migration 112: source set, lead_id = the row's own id).
 * Stage marks (intro call, partner meeting, term sheet, passed) go through the pipeline service of the fund directory (markStage / undoLastMark), which
 * keeps its own log; nothing about stages is repeated here. "Contacted" and "replied" are read from a lead in that service, so a fund-level target
 * (no lead) keeps them in raise_stage when the founder sets them by hand, and the people saved from the same fund (save as list) are folded in on read.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { FUND_TYPE_LABELS, FUND_TYPES } from "../fundraising/funds.service.js";
import { MARKABLE, PIPELINE_STAGES, markStage, pipelinePeople, undoLastMark } from "../fundraising/pipeline.service.js";
import { badRequest, notFound, requireWrite, type CrmContext } from "../crm/common.js";
import { FUND_COLUMNS, fundCardOf, snapshotFor, type FundCard } from "./matches.service.js";

export const PASS_REASONS = ["too_early", "wrong_sector", "no_lead", "fund_full", "no_reply", "other"] as const;
export type PassReason = (typeof PASS_REASONS)[number];
export const PASS_LABELS: Record<string, string> = { too_early: "Too early", wrong_sector: "Wrong sector", no_lead: "No lead", fund_full: "Fund full", no_reply: "No reply", other: "Other", none: "No reason given" };
export const TARGET_STAGES = ["added", "contacted", "replied", "intro_call", "partner_meeting", "term_sheet", "passed"] as const;
export type TargetStage = (typeof TARGET_STAGES)[number];
const STAGE_LABELS: Record<string, string> = { ...Object.fromEntries(PIPELINE_STAGES.map((s) => [s.key, s.label])), passed: "Passed" };
const ORDER = PIPELINE_STAGES.map((s) => s.key as string);
const rank = (k: string | null | undefined) => (k ? ORDER.indexOf(k) : -1);
const MAX_TARGETS = 5000;

export interface Snapshot { score: number | null; tier: string | null; signals_used: string | null; reasons: string[]; warnings: string[] }
export interface Target {
    id: string; fund: FundCard; stage: TargetStage; pass_reason: PassReason | null; notes: string | null; warm_intro_asked: boolean; source: "match" | "manual";
    snapshot: Snapshot | null; people: { saved: number; contacted: number; replied: number }; created_at: string; updated_at: string; stage_at: string | null;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);
const chunk = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const marksOf = (m: Array<{ stage: string }>) => m.map((x) => x.stage);

function snapshotOfRow(r: any): Snapshot | null {
    if (r.match_score === null || r.match_score === undefined) return null;
    let body: any = {};
    try { body = JSON.parse(String(r.match_reasons_json ?? "{}")); } catch { /* an unreadable snapshot keeps its numbers */ }
    return {
        score: Number(r.match_score), tier: r.match_tier ?? null, signals_used: r.match_confidence ?? null,
        reasons: Array.isArray(body.reasons) ? body.reasons.map(String) : [], warnings: Array.isArray(body.warnings) ? body.warnings.map(String) : [],
    };
}

/** What a target has reached: the furthest of the founder's marks, the hand-set contacted / replied, and the people saved from the fund. */
interface State { reached: number; passed: boolean; people: { saved: number; contacted: number; replied: number } }

async function peopleByFund(ctx: CrmContext): Promise<Map<string, { saved: number; contacted: number; replied: number; reached: number }>> {
    const out = new Map<string, { saved: number; contacted: number; replied: number; reached: number }>();
    const has = await queryOne<any>("SELECT 1 AS x FROM fundraising_targets WHERE workspace_id = ? AND source IS NULL LIMIT 1", [ctx.workspaceId]);
    if (!has) return out;
    // the people behind the funnel of the fund directory (capped at 500 by the service): contacted and replied come from the leads themselves
    const { items } = await pipelinePeople(ctx, { stage: "added", state: "reached", limit: 500 });
    for (const p of items) {
        if (!p.fund) continue;
        const s = out.get(p.fund.id) ?? { saved: 0, contacted: 0, replied: 0, reached: 0 };
        const r = rank(p.stage);
        s.saved++;
        if (r >= rank("contacted")) s.contacted++;
        if (r >= rank("replied")) s.replied++;
        s.reached = Math.max(s.reached, r);
        out.set(p.fund.id, s);
    }
    return out;
}

type PeopleByFund = Awaited<ReturnType<typeof peopleByFund>>;

/**
 * The stage state of the rows. `people` (the people saved from each fund, read through the pipeline service) is the expensive part: a caller that reads
 * several batches of rows in one request reads it once and passes it in (peopleOnce), instead of reading every saved lead again per batch.
 */
async function statesOf(ctx: CrmContext, rows: any[], peopleIn?: PeopleByFund | (() => Promise<PeopleByFund>)): Promise<Map<string, State>> {
    const marks = new Map<string, string[]>();
    for (const part of chunk(rows.map((r) => String(r.id)), 500)) {
        const m = await query<any>(`SELECT lead_id, stage FROM fundraising_stage_log WHERE workspace_id = ? AND lead_id IN (${part.map(() => "?").join(",")})`, [ctx.workspaceId, ...part]);
        for (const x of m) marks.set(String(x.lead_id), [...(marks.get(String(x.lead_id)) ?? []), String(x.stage)]);
    }
    const people = typeof peopleIn === "function" ? await peopleIn() : peopleIn ?? (await peopleByFund(ctx));
    const out = new Map<string, State>();
    for (const r of rows) {
        const own = marksOf((marks.get(String(r.id)) ?? []).map((stage) => ({ stage })));
        const p = people.get(String(r.fund_id));
        const reached = Math.max(0, rank(r.raise_stage), ...own.map((s) => rank(s)), p?.reached ?? 0);
        out.set(String(r.id), { reached, passed: r.stage === "passed", people: { saved: p?.saved ?? 0, contacted: p?.contacted ?? 0, replied: p?.replied ?? 0 } });
    }
    return out;
}

const stageOf = (s: State): TargetStage => (s.passed ? "passed" : (ORDER[s.reached] as TargetStage));

function targetOf(r: any, fund: FundCard, s: State): Target {
    return {
        id: String(r.id), fund, stage: stageOf(s),
        pass_reason: s.passed && (PASS_REASONS as readonly string[]).includes(r.pass_reason) ? r.pass_reason : null,
        notes: r.notes ?? null, warm_intro_asked: !!Number(r.warm_intro_asked ?? 0), source: r.source === "manual" ? "manual" : "match",
        snapshot: snapshotOfRow(r), people: s.people,
        created_at: iso(r.created_at) ?? "", updated_at: iso(r.updated_at ?? r.created_at) ?? "", stage_at: iso(r.stage_at),
    };
}

async function fundsById(ids: string[]): Promise<Map<string, any>> {
    const out = new Map<string, any>();
    for (const part of chunk([...new Set(ids)], 1000)) {
        for (const f of await query<any>(`SELECT ${FUND_COLUMNS} FROM vc_funds WHERE id IN (${part.map(() => "?").join(",")})`, part)) out.set(String(f.id), f);
    }
    return out;
}

const fundLevelRow = (ctx: CrmContext, id: string) =>
    queryOne<any>("SELECT * FROM fundraising_targets WHERE id = ? AND workspace_id = ? AND source IS NOT NULL LIMIT 1", [id, ctx.workspaceId]);

async function viewOne(ctx: CrmContext, id: string): Promise<Target> {
    const r = await fundLevelRow(ctx, id);
    if (!r) throw notFound("Target");
    const fund = await queryOne<any>(`SELECT ${FUND_COLUMNS} FROM vc_funds WHERE id = ? LIMIT 1`, [r.fund_id]);
    if (!fund) throw notFound("Target");
    const st = (await statesOf(ctx, [r])).get(String(r.id))!;
    return targetOf(r, fundCardOf(fund), st);
}

export async function addTarget(ctx: CrmContext, fundId: string, source: "match" | "manual" = "match", now = new Date()) {
    requireWrite(ctx);
    const fund = await queryOne<any>(`SELECT ${FUND_COLUMNS} FROM vc_funds WHERE id = ? LIMIT 1`, [fundId]);
    if (!fund) throw notFound("Fund");
    const existing = await queryOne<any>("SELECT id FROM fundraising_targets WHERE workspace_id = ? AND fund_id = ? AND source IS NOT NULL LIMIT 1", [ctx.workspaceId, fundId]);
    if (existing) return { created: false, target: await viewOne(ctx, String(existing.id)) };
    const snap = await snapshotFor(ctx.workspaceId, fund, undefined, now);
    const id = randomUUID();
    try {
        await execute(
            `INSERT INTO fundraising_targets (id, workspace_id, lead_id, fund_id, source, match_score, match_tier, match_reasons_json, match_confidence, created_by, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, ctx.workspaceId, id, fundId, source, snap?.score ?? null, snap?.tier ?? null, snap ? JSON.stringify({ reasons: snap.reasons, warnings: snap.warnings }) : null, snap?.signals_used ?? null, ctx.userId, now],
        );
    } catch (err: any) {
        // two requests at once: the unique key (workspace, fund) kept one row; answer with it
        if (err?.code !== "ER_DUP_ENTRY" && err?.errno !== 1062) throw err;
        const again = await queryOne<any>("SELECT id FROM fundraising_targets WHERE workspace_id = ? AND fund_id = ? AND source IS NOT NULL LIMIT 1", [ctx.workspaceId, fundId]);
        if (!again) throw err;
        return { created: false, target: await viewOne(ctx, String(again.id)) };
    }
    return { created: true, target: await viewOne(ctx, id) };
}

/** The people saved from each fund, read at most once per request (several batches of one request share it). */
const peopleOnce = (ctx: CrmContext) => {
    let p: Promise<PeopleByFund> | null = null;
    return () => (p ??= peopleByFund(ctx));
};

async function loadAll(ctx: CrmContext) {
    const rows = await query<any>(
        "SELECT *, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s.%f') AS ck FROM fundraising_targets WHERE workspace_id = ? AND source IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT ?",
        [ctx.workspaceId, MAX_TARGETS],
    );
    const funds = await fundsById(rows.map((r: any) => String(r.fund_id)));
    const live = rows.filter((r: any) => funds.has(String(r.fund_id))); // a fund removed from the directory leaves nothing to show
    return { rows: live, funds, states: await statesOf(ctx, live) };
}

/** Targets are listed 50 at a time (never more), newest first; the cursor is the (created_at, id) of the last row served. */
export const TARGETS_PAGE = 50;
const encodeTargetCursor = (ck: string, id: string) => Buffer.from(JSON.stringify({ c: ck, i: id }), "utf8").toString("base64url");
function decodeTargetCursor(raw: unknown): { ck: string; id: string } | null {
    if (typeof raw !== "string" || !raw || raw.length > 300) return null;
    try {
        const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
        return typeof v?.c === "string" && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{1,6}$/.test(v.c) && typeof v?.i === "string" && v.i.length > 0 && v.i.length <= 64 ? { ck: v.c, id: v.i } : null;
    } catch { return null; }
}

/**
 * One page of fund-level targets, keyset on (created_at DESC, id DESC). Stage state (marks, people) is computed for the rows read, never for the whole
 * list; with a stage filter rows are read in batches of 100 after the cursor until a page is full. `total` is every target of the workspace (not filtered).
 */
export async function listTargets(ctx: CrmContext, q: { stage?: string; limit?: number; cursor?: string } = {}) {
    const limit = Math.min(Math.max(Math.trunc(q.limit ?? TARGETS_PAGE) || TARGETS_PAGE, 1), TARGETS_PAGE);
    const after = q.cursor === undefined ? null : decodeTargetCursor(q.cursor);
    if (q.cursor !== undefined && !after) throw badRequest("The cursor is not valid");
    const batch = q.stage ? 100 : limit + 1;
    const people = peopleOnce(ctx);
    const out: Array<{ t: Target; ck: string }> = [];
    let cur = after;
    for (let exhausted = false; out.length <= limit && !exhausted; ) {
        const rows = await query<any>(
            `SELECT *, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s.%f') AS ck FROM fundraising_targets WHERE workspace_id = ? AND source IS NOT NULL${cur ? " AND (created_at < ? OR (created_at = ? AND id < ?))" : ""}
             ORDER BY created_at DESC, id DESC LIMIT ${batch}`,
            cur ? [ctx.workspaceId, cur.ck, cur.ck, cur.id] : [ctx.workspaceId],
        );
        exhausted = rows.length < batch;
        if (!rows.length) break;
        cur = { ck: String(rows[rows.length - 1].ck), id: String(rows[rows.length - 1].id) };
        const funds = await fundsById(rows.map((r: any) => String(r.fund_id)));
        const live = rows.filter((r: any) => funds.has(String(r.fund_id))); // a fund removed from the directory leaves nothing to show
        const states = await statesOf(ctx, live, people);
        for (const r of live) {
            const t = targetOf(r, fundCardOf(funds.get(String(r.fund_id))), states.get(String(r.id))!);
            if (!q.stage || t.stage === q.stage) out.push({ t, ck: String(r.ck) });
        }
    }
    const page = out.slice(0, limit);
    // `total` follows the stage filter (a board column shows its own count). A stage is computed from the target's marks and people, so a filtered count
    // reads the founder's own targets in batches of 500 (a founder's list, hundreds at most, never the directory); unfiltered it is one COUNT.
    let total = 0;
    if (!q.stage) total = Number((await queryOne<any>("SELECT COUNT(*) AS n FROM fundraising_targets WHERE workspace_id = ? AND source IS NOT NULL", [ctx.workspaceId]))?.n ?? 0);
    else {
        let last: { ck: string; id: string } | null = null;
        for (;;) {
            const rows: any[] = await query<any>(
                `SELECT *, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s.%f') AS ck FROM fundraising_targets WHERE workspace_id = ? AND source IS NOT NULL${last ? " AND (created_at < ? OR (created_at = ? AND id < ?))" : ""} ORDER BY created_at DESC, id DESC LIMIT 500`,
                last ? [ctx.workspaceId, last.ck, last.ck, last.id] : [ctx.workspaceId],
            );
            if (!rows.length) break;
            const funds = await fundsById(rows.map((r: any) => String(r.fund_id)));
            const live = rows.filter((r: any) => funds.has(String(r.fund_id)));
            const states = await statesOf(ctx, live, people);
            for (const r of live) if (targetOf(r, fundCardOf(funds.get(String(r.fund_id))), states.get(String(r.id))!).stage === q.stage) total++;
            if (rows.length < 500) break;
            last = { ck: String(rows[rows.length - 1].ck), id: String(rows[rows.length - 1].id) };
        }
    }
    return { items: page.map((x) => x.t), next_cursor: out.length > limit ? encodeTargetCursor(page[page.length - 1].ck, page[page.length - 1].t.id) : null, total };
}

const stageRank = (s: string) => (TARGET_STAGES as readonly string[]).indexOf(s);

export interface BoardColumn { stage: TargetStage; items: Target[]; total: number; next_cursor: string | null }

/**
 * The whole board in one answer: every stage with its first `limit` targets (at most 50), its total and the cursor of its next page. The founder's targets
 * are read once (capped like the funnel cuts) and their state is computed once, instead of one request per column that each read every target again.
 * Each column keeps the order of GET /targets (newest first), so its `next_cursor` continues with GET /targets?stage=<stage>&cursor=<next_cursor>.
 */
export async function boardTargets(ctx: CrmContext, q: { limit?: number } = {}): Promise<{ columns: BoardColumn[]; total: number }> {
    const limit = Math.min(Math.max(Math.trunc(q.limit ?? TARGETS_PAGE) || TARGETS_PAGE, 1), TARGETS_PAGE);
    const { rows, funds, states } = await loadAll(ctx);
    const by = new Map<TargetStage, Array<{ t: Target; ck: string }>>(TARGET_STAGES.map((s) => [s, []]));
    for (const r of rows) {
        const t = targetOf(r, fundCardOf(funds.get(String(r.fund_id))), states.get(String(r.id))!);
        by.get(t.stage)!.push({ t, ck: String(r.ck) });
    }
    const columns = TARGET_STAGES.map((stage) => {
        const all = by.get(stage)!;
        const page = all.slice(0, limit);
        const last = page[page.length - 1];
        return { stage, items: page.map((x) => x.t), total: all.length, next_cursor: all.length > limit && last ? encodeTargetCursor(last.ck, last.t.id) : null };
    });
    return { columns, total: rows.length };
}

/** One target by id (a link to an investor that is not on the pages loaded so far). A foreign id answers like a missing one. */
export async function getTarget(ctx: CrmContext, id: string) {
    return { target: await viewOne(ctx, id) };
}

export interface TargetPatch { stage?: TargetStage; pass_reason?: PassReason | null; notes?: string | null; warm_intro_asked?: boolean }

export async function patchTarget(ctx: CrmContext, id: string, patch: TargetPatch, now = new Date()) {
    requireWrite(ctx);
    const t = await fundLevelRow(ctx, id);
    if (!t) throw notFound("Target");
    const wasPassed = t.stage === "passed";
    const willBePassed = patch.stage ? patch.stage === "passed" : wasPassed;
    if (patch.pass_reason && !willBePassed) throw badRequest("A reason to pass can only be set on an investor who passed", { violations: [{ field: "pass_reason", message: "Mark the investor as passed first" }] });

    let raiseStage: string | null = t.raise_stage ?? null;
    if (patch.stage) {
        if ((MARKABLE as readonly string[]).includes(patch.stage)) {
            if (t.stage !== patch.stage) await markStage(ctx, id, patch.stage, null, now); // the pipeline service owns these marks
        } else {
            if (wasPassed) await undoLastMark(ctx, id); // reopening an investor who passed
            raiseStage = patch.stage === "added" ? null : patch.stage;
        }
    }
    const after = await queryOne<any>("SELECT stage FROM fundraising_targets WHERE id = ? AND workspace_id = ? LIMIT 1", [id, ctx.workspaceId]);
    const passedNow = after?.stage === "passed";
    let passReason: string | null = passedNow ? (t.pass_reason ?? null) : null;
    if (patch.pass_reason !== undefined && passedNow) passReason = patch.pass_reason;
    await execute(
        "UPDATE fundraising_targets SET raise_stage = ?, pass_reason = ?, notes = ?, warm_intro_asked = ?, updated_at = ? WHERE id = ? AND workspace_id = ?",
        [
            raiseStage, passReason, patch.notes === undefined ? (t.notes ?? null) : patch.notes,
            patch.warm_intro_asked === undefined ? Number(t.warm_intro_asked ?? 0) : patch.warm_intro_asked ? 1 : 0, now, id, ctx.workspaceId,
        ],
    );
    return { target: await viewOne(ctx, id) };
}

export async function undoTargetStage(ctx: CrmContext, id: string, now = new Date()) {
    requireWrite(ctx);
    if (!(await fundLevelRow(ctx, id))) throw notFound("Target");
    await undoLastMark(ctx, id);
    const after = await queryOne<any>("SELECT stage FROM fundraising_targets WHERE id = ? AND workspace_id = ? LIMIT 1", [id, ctx.workspaceId]);
    await execute("UPDATE fundraising_targets SET pass_reason = IF(? = 'passed', pass_reason, NULL), updated_at = ? WHERE id = ? AND workspace_id = ?", [after?.stage ?? null, now, id, ctx.workspaceId]);
    return { target: await viewOne(ctx, id) };
}

export async function deleteTarget(ctx: CrmContext, id: string) {
    requireWrite(ctx);
    if (!(await fundLevelRow(ctx, id))) throw notFound("Target");
    await execute("DELETE FROM fundraising_stage_log WHERE workspace_id = ? AND lead_id = ?", [ctx.workspaceId, id]);
    await execute("DELETE FROM fundraising_targets WHERE id = ? AND workspace_id = ? AND source IS NOT NULL", [id, ctx.workspaceId]);
    return { id };
}

// ---- funnel cuts -------------------------------------------------------------------------------------------------------------------------------------

export interface Cut { key: string; label: string; total: number; contacted: number; replied: number; meeting: number; term_sheet: number; passed: number }
const newCut = (key: string, label: string): Cut => ({ key, label, total: 0, contacted: 0, replied: 0, meeting: 0, term_sheet: 0, passed: 0 });

/** Pure: the cuts from targets and their states. "Reached" counts hold even when the investor later passed (a pass does not erase the meeting that happened). */
export function computeCuts(items: Array<{ tier: string | null; fund_type: string; warm: boolean; pass_reason: string | null; reached: number; passed: boolean }>) {
    const group = new Map<string, Map<string, Cut>>();
    const add = (g: string, key: string, label: string, it: (typeof items)[number]) => {
        const m = group.get(g) ?? new Map<string, Cut>();
        const c = m.get(key) ?? newCut(key, label);
        c.total++;
        if (it.reached >= rank("contacted")) c.contacted++;
        if (it.reached >= rank("replied")) c.replied++;
        if (it.reached >= rank("intro_call")) c.meeting++;
        if (it.reached >= rank("term_sheet")) c.term_sheet++;
        if (it.passed) c.passed++;
        m.set(key, c);
        group.set(g, m);
    };
    const TIER_LABELS: Record<string, string> = { strong: "Strong", good: "Good", stretch: "Stretch", none: "Not scored" };
    for (const it of items) {
        add("tier", it.tier ?? "none", TIER_LABELS[it.tier ?? "none"] ?? it.tier ?? "none", it);
        add("type", it.fund_type, (FUND_TYPE_LABELS as Record<string, string>)[it.fund_type] ?? it.fund_type, it);
        add("approach", it.warm ? "warm" : "cold", it.warm ? "Warm intro asked" : "Cold", it);
    }
    const ordered = (g: string, keys: string[]) => keys.map((k) => group.get(g)?.get(k)).filter((c): c is Cut => !!c);
    const typeOrder = (FUND_TYPES as readonly string[]).filter((k) => group.get("type")?.has(k));
    const reasons = new Map<string, number>();
    for (const it of items) if (it.passed) reasons.set(it.pass_reason ?? "none", (reasons.get(it.pass_reason ?? "none") ?? 0) + 1);
    const stageCount = new Map<string, number>();
    for (const it of items) { const k = it.passed ? "passed" : ORDER[it.reached]; stageCount.set(k, (stageCount.get(k) ?? 0) + 1); }
    return {
        total: items.length,
        by_tier: ordered("tier", ["strong", "good", "stretch", "none"]),
        by_fund_type: ordered("type", typeOrder),
        by_approach: ordered("approach", ["warm", "cold"]),
        by_pass_reason: [...PASS_REASONS, "none"].filter((k) => reasons.has(k)).map((k) => ({ key: k, label: PASS_LABELS[k], total: reasons.get(k)! })),
        by_stage: TARGET_STAGES.map((k) => ({ key: k, label: STAGE_LABELS[k], total: stageCount.get(k) ?? 0 })),
    };
}

export async function funnelCuts(ctx: CrmContext) {
    const { rows, funds, states } = await loadAll(ctx);
    return computeCuts(rows.map((r: any) => {
        const s = states.get(String(r.id))!;
        return { tier: r.match_tier ?? null, fund_type: fundCardOf(funds.get(String(r.fund_id))).fund_type, warm: !!Number(r.warm_intro_asked ?? 0), pass_reason: r.pass_reason ?? null, reached: s.reached, passed: s.passed };
    }));
}
