/**
 * The fundraising pipeline: where each investor lead is. Contacted and Replied are READ from the lead (the same definitions as the outreach funnel,
 * services/funnel/stages.ts, so the two pages agree); intro call, partner meeting, term sheet and passed are marked by a person and kept in
 * fundraising_stage_log (migration 110). Reaching a later stage counts as having reached the earlier ones (a term sheet implies a reply), reported as implied.
 * No query here joins my tables with `leads` (their collations may differ): targets, leads and marks are three plain lookups combined in code.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { isDeadEndSql, reachedSql } from "../funnel/stages.js";
import { badRequest, CrmError, isAdmin, notFound, requireWrite, type CrmContext } from "../crm/common.js";

export const PIPELINE_STAGES = [
    { key: "added", label: "In your list", hint: "An investor you saved from the fund directory" },
    { key: "contacted", label: "Contacted", hint: "A message or email went out, or they replied" },
    { key: "replied", label: "Replied", hint: "The investor answered" },
    { key: "intro_call", label: "Intro call", hint: "You marked an intro call" },
    { key: "partner_meeting", label: "Partner meeting", hint: "You marked a partner meeting" },
    { key: "term_sheet", label: "Term sheet", hint: "You marked a term sheet" },
] as const;
export type PipelineKey = (typeof PIPELINE_STAGES)[number]["key"];
export const MARKABLE = ["intro_call", "partner_meeting", "term_sheet", "passed"] as const;
export type Markable = (typeof MARKABLE)[number];
const ORDER: PipelineKey[] = PIPELINE_STAGES.map((s) => s.key);
const rank = (k: string) => ORDER.indexOf(k as PipelineKey);

const target = (ctx: CrmContext, leadId: string) =>
    queryOne<any>("SELECT * FROM fundraising_targets WHERE workspace_id = ? AND lead_id = ? LIMIT 1", [ctx.workspaceId, leadId]);

/** Keeps the lead target in step with its log: the latest mark is the current one (null once every mark was undone). */
async function recompute(workspaceId: string, leadId: string) {
    const last = await queryOne<any>("SELECT stage, occurred_at FROM fundraising_stage_log WHERE workspace_id = ? AND lead_id = ? ORDER BY occurred_at DESC, id DESC LIMIT 1", [workspaceId, leadId]);
    await execute("UPDATE fundraising_targets SET stage = ?, stage_at = ? WHERE workspace_id = ? AND lead_id = ?", [last?.stage ?? null, last?.occurred_at ?? null, workspaceId, leadId]);
}

export async function markStage(ctx: CrmContext, leadId: string, stage: string, note?: string | null, now = new Date()) {
    requireWrite(ctx);
    if (!(MARKABLE as readonly string[]).includes(stage)) throw badRequest(`Stage must be one of: ${MARKABLE.join(", ")}`);
    if (!(await target(ctx, leadId))) throw notFound("Investor");
    const text = typeof note === "string" && note.trim() ? note.trim().slice(0, 500) : null;
    await execute("INSERT INTO fundraising_stage_log (workspace_id, lead_id, stage, occurred_at, actor_id, note) VALUES (?, ?, ?, ?, ?, ?)", [ctx.workspaceId, leadId, stage, now, ctx.userId, text]);
    await recompute(ctx.workspaceId, leadId);
    return { lead_id: leadId, stage };
}

/** Removes the latest mark of a lead (a mis-click). The person who made it or an owner/admin can; the next-latest mark becomes current. The mark is deleted, not hidden. */
export async function undoLastMark(ctx: CrmContext, leadId: string) {
    requireWrite(ctx);
    if (!(await target(ctx, leadId))) throw notFound("Investor");
    const last = await queryOne<any>("SELECT id, actor_id FROM fundraising_stage_log WHERE workspace_id = ? AND lead_id = ? ORDER BY occurred_at DESC, id DESC LIMIT 1", [ctx.workspaceId, leadId]);
    if (!last) throw notFound("Mark");
    if (last.actor_id !== ctx.userId && !isAdmin(ctx)) throw new CrmError(403, "forbidden", "Only the person who made the mark, or an owner or admin, can undo it");
    await execute("DELETE FROM fundraising_stage_log WHERE id = ? AND workspace_id = ?", [last.id, ctx.workspaceId]);
    await recompute(ctx.workspaceId, leadId);
    return { lead_id: leadId };
}

export interface PipelineFilters { fund_id?: string; lead_sheet_id?: string; lead_id?: string }
export const STATES = ["reached", "moved_on", "waiting", "ended"] as const;
export type PipelineState = (typeof STATES)[number];

/** What is known about one investor lead: evidence read from the lead, and the marks a person made. */
export interface Investor {
    lead_id: string; fund_id: string; person_id: string | null; name: string; headline: string | null; company: string | null;
    contacted: boolean; replied: boolean; dead_end: boolean;
    /** every stage the person ever marked on this lead (after undo: only those still in the log) */
    marks: string[];
    /** the latest mark */
    latest: string | null;
}

/** The investor's own evidence per stage. A marked stage is evidence for itself only; earlier stages it implies are counted by `furthest`. */
export function ownFlags(i: Pick<Investor, "contacted" | "replied" | "marks">): Record<PipelineKey, boolean> {
    return {
        added: true, contacted: i.contacted, replied: i.replied,
        intro_call: i.marks.includes("intro_call"),
        partner_meeting: i.marks.includes("partner_meeting"), term_sheet: i.marks.includes("term_sheet"),
    };
}

/** The furthest stage the evidence supports, and whether an earlier stage was only implied by it (a marked intro call without a recorded reply). */
export function furthest(i: Pick<Investor, "contacted" | "replied" | "marks">): { key: PipelineKey; implied: boolean } {
    const own = ownFlags(i);
    let key: PipelineKey = "added";
    for (const k of ORDER) if (own[k]) key = k;
    const implied = ORDER.slice(0, rank(key)).some((k) => !own[k]);
    return { key, implied };
}

/** Ended = the investor passed (the latest mark), or the lead is at a dead-end status and no later stage was marked by a person (a mark overrides the status). */
export const isEnded = (i: Pick<Investor, "latest" | "marks" | "dead_end">) => i.latest === "passed" || (i.dead_end && !i.marks.some((m) => m !== "passed"));

/** Pure: the funnel numbers from the investors. */
export function computeFunnel(investors: Investor[]) {
    const at = investors.map((i) => ({ i, ...furthest(i), ended: isEnded(i) }));
    const count = (min: number) => at.filter((x) => rank(x.key) >= min).length;
    const stages = PIPELINE_STAGES.map((s, idx) => {
        const reached = count(idx);
        const next = idx + 1 < ORDER.length ? count(idx + 1) : null;
        const endedHere = at.filter((x) => x.key === s.key && x.ended).length;
        const prev = idx === 0 ? 0 : count(idx - 1);
        return {
            key: s.key, label: s.label, hint: s.hint,
            reached,
            implied: at.filter((x) => rank(x.key) >= idx && !ownFlags(x.i)[s.key]).length,
            moved_on: next,
            ended_here: endedHere,
            waiting: next === null ? null : reached - next - endedHere,
            step_rate: idx === 0 || prev === 0 ? null : Math.round((reached / prev) * 1000) / 10,
        };
    });
    return {
        investors: investors.length,
        funds: new Set(investors.map((i) => i.fund_id)).size,
        passed: investors.filter((i) => i.latest === "passed").length,
        ended: at.filter((x) => x.ended).length,
        stages,
    };
}

/** Is the investor behind a bar? `stage` + `state` use the same definitions as computeFunnel. */
export function inState(x: { key: PipelineKey; ended: boolean }, stage: PipelineKey, state: PipelineState): boolean {
    const r = rank(x.key), k = rank(stage);
    if (state === "reached") return r >= k;
    if (state === "moved_on") return r > k;
    if (state === "ended") return r === k && x.ended;
    return r === k && !x.ended;
}

const chunk = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/** One entry per investor lead of the workspace (optionally of one fund, list or lead). */
async function loadInvestors(ctx: CrmContext, f: PipelineFilters): Promise<Investor[]> {
    const w = ["workspace_id = ?"];
    const p: any[] = [ctx.workspaceId];
    if (f.fund_id) { w.push("fund_id = ?"); p.push(f.fund_id); }
    if (f.lead_sheet_id) { w.push("lead_sheet_id = ?"); p.push(f.lead_sheet_id); }
    if (f.lead_id) { w.push("lead_id = ?"); p.push(f.lead_id); }
    const targets = await query<any>(`SELECT lead_id, fund_id, stage FROM fundraising_targets WHERE ${w.join(" AND ")} ORDER BY created_at ASC, id ASC LIMIT 20000`, p);
    const out: Investor[] = [];
    for (const part of chunk(targets, 500)) {
        const ids = part.map((t: any) => String(t.lead_id));
        const marks_ = ids.map(() => "?").join(",");
        const leads = await query<any>(
            `SELECT l.id, l.name, l.headline, l.current_company, l.person_id,
                    (${reachedSql("first_message", "l")}) AS f_contacted, (${reachedSql("replied", "l")}) AS f_replied, (${isDeadEndSql("l")}) AS f_dead
               FROM leads l WHERE l.workspace_id = ? AND l.id IN (${marks_})`,
            [ctx.workspaceId, ...ids],
        );
        const marks = await query<any>(`SELECT lead_id, stage FROM fundraising_stage_log WHERE workspace_id = ? AND lead_id IN (${marks_})`, [ctx.workspaceId, ...ids]);
        const leadOf = new Map(leads.map((l: any) => [String(l.id), l]));
        const marksOf = new Map<string, string[]>();
        for (const m of marks) { const k = String(m.lead_id); marksOf.set(k, [...(marksOf.get(k) ?? []), String(m.stage)]); }
        for (const t of part) {
            const l = leadOf.get(String(t.lead_id));
            if (!l) continue; // the lead was deleted: nothing to show
            out.push({
                lead_id: String(t.lead_id), fund_id: String(t.fund_id), person_id: l.person_id ? String(l.person_id) : null, name: String(l.name ?? ""), headline: l.headline ?? null, company: l.current_company ?? null,
                contacted: !!Number(l.f_contacted), replied: !!Number(l.f_replied), dead_end: !!Number(l.f_dead), marks: marksOf.get(String(t.lead_id)) ?? [], latest: t.stage ?? null,
            });
        }
    }
    return out;
}

export async function pipelineFunnel(ctx: CrmContext, f: PipelineFilters = {}) {
    return computeFunnel(await loadInvestors(ctx, f));
}

/** The people behind a bar (a stage and a state, see inState). */
export async function pipelinePeople(ctx: CrmContext, f: PipelineFilters & { stage?: string; state?: string; limit?: number; offset?: number }) {
    const investors = await loadInvestors(ctx, f);
    const stage: PipelineKey = rank(f.stage ?? "") >= 0 ? (f.stage as PipelineKey) : "added";
    const state: PipelineState = (STATES as readonly string[]).includes(f.state ?? "") ? (f.state as PipelineState) : "reached";
    const funds = await query<any>("SELECT id, name, slug FROM vc_funds WHERE id IN (SELECT DISTINCT fund_id FROM fundraising_targets WHERE workspace_id = ?)", [ctx.workspaceId]);
    const fundOf = new Map(funds.map((x: any) => [String(x.id), x]));
    const limit = Math.min(Math.max(Math.trunc(f.limit ?? 50) || 50, 1), 500); // the route clamps to 50; the raise service folds in up to 500 itself
    const offset = Math.max(Math.trunc(f.offset ?? 0) || 0, 0);
    const rows = investors.map((i) => ({ i, ...furthest(i), ended: isEnded(i) })).filter((x) => inState(x, stage, state));
    return {
        total: rows.length,
        next_offset: offset + limit < rows.length ? offset + limit : null,
        items: rows.slice(offset, offset + limit).map((x) => {
            const fund = fundOf.get(x.i.fund_id);
            return {
                lead_id: x.i.lead_id, person_id: x.i.person_id, name: x.i.name, headline: x.i.headline, company: x.i.company,
                fund: fund ? { id: String(fund.id), name: String(fund.name), slug: String(fund.slug) } : null,
                stage: x.key, implied: x.implied, passed: x.i.latest === "passed", ended: x.ended,
            };
        }),
    };
}

/** The pipeline state of one lead (for the CRM record), or null when the lead did not come from a fund of this workspace. */
export async function leadPipeline(ctx: CrmContext, leadId: string) {
    const t = await target(ctx, leadId);
    if (!t) return null;
    const [inv] = await loadInvestors(ctx, { lead_id: leadId });
    const history = await query<any>("SELECT stage, occurred_at, actor_id, note FROM fundraising_stage_log WHERE workspace_id = ? AND lead_id = ? ORDER BY occurred_at DESC, id DESC LIMIT 50", [ctx.workspaceId, leadId]);
    const f = inv ? furthest(inv) : { key: "added" as PipelineKey, implied: false };
    return {
        lead_id: leadId, fund_id: String(t.fund_id), fund_person_id: t.fund_person_id ? String(t.fund_person_id) : null,
        stage: f.key, implied: f.implied, passed: inv?.latest === "passed", ended: inv ? isEnded(inv) : false,
        history: history.map((h: any) => ({ stage: String(h.stage), at: h.occurred_at instanceof Date ? h.occurred_at.toISOString() : String(h.occurred_at), actor_id: h.actor_id ?? null, note: h.note ?? null })),
    };
}
