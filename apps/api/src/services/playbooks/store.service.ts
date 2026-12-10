/**
 * Playbooks and their rules: create, read, edit, switch on and off, reorder, review. Every query is scoped by the workspace of the verified request,
 * every id a caller sends (a campaign, an ICP segment, a deal stage, an owner, a document) is looked up inside that workspace, and a foreign id is
 * refused like a missing one. Admins and owners change playbooks; members and viewers read them. A playbook is born as a draft and only a person
 * switches it on; a playbook compiled from an SOP cannot be switched on while one of its rules waits for review.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import {
    PLAYBOOK_LIMITS, TRIGGER_INFO, canActAlone, compileConditions, defaultCooldown, describeAction, describeAutonomy, describeConditions, describeDelay, playbookInputSchema, ruleInputSchema,
    type Autonomy, type Conditions, type PlaybookInput, type RuleAction, type RuleInput, type Trigger,
} from "../../lib/playbooks.js";
import { zodViolations } from "../../lib/limits-zod.js";
import { listWorkspaceMembers } from "../../lib/workspace-role.js";
import { currentVersions } from "../brain-check/sources.js";
import { resetCursors } from "./cursors.js";
import { PlaybookError, conflict, invalid, iso, marks, notFound, parseJson, requireAdmin, type PbCtx } from "./common.js";

export type RuleSource = { doc_id: string; doc_title: string; doc_version: number; chunk_index: number; quote: string };
export type RuleView = ReturnType<typeof shapeRule>;

const parseOr400 = <S extends { safeParse(v: unknown): any }>(schema: S, body: unknown, prefix?: string) => {
    const r = schema.safeParse(body ?? {});
    if (r.success) return r.data;
    const violations = zodViolations(r.error).map((v: any) => ({ ...v, field: prefix ? `${prefix}.${v.field}` : v.field }));
    throw new PlaybookError(400, "invalid_request", violations.slice(0, 3).map((v: any) => `${v.field}: ${v.message}`).join("; "), { violations });
};
export const parseRule = (body: unknown, prefix = "rule"): RuleInput => parseOr400(ruleInputSchema, body, prefix);
export const parsePlaybook = (body: unknown): PlaybookInput => parseOr400(playbookInputSchema, body);

// ---------------------------------------------------------------------------------------------------------------------
// Names, so an id in a condition reads as a name
// ---------------------------------------------------------------------------------------------------------------------

export type Names = { segments: Record<string, string>; campaigns: Record<string, string>; stages: Record<string, string>; users: Record<string, string> };

export async function loadNames(ws: string, c: Conditions[], scopeId?: string | null): Promise<Names> {
    const want = (k: "segment_ids" | "campaign_ids" | "deal_stage_ids" | "owner_user_ids") => [...new Set([...c.flatMap((x) => x[k] ?? []), ...(k === "segment_ids" || k === "campaign_ids" ? (scopeId ? [scopeId] : []) : [])])];
    const out: Names = { segments: {}, campaigns: {}, stages: {}, users: {} };
    const seg = want("segment_ids");
    if (seg.length) for (const r of (await query(`SELECT id, name FROM business_icp_segments WHERE workspace_id = ? AND id IN (${marks(seg.length)})`, [ws, ...seg])) as any[]) out.segments[String(r.id)] = String(r.name);
    const camp = want("campaign_ids");
    if (camp.length) for (const r of (await query(`SELECT id, name FROM campaigns WHERE workspace_id = ? AND id IN (${marks(camp.length)})`, [ws, ...camp])) as any[]) out.campaigns[String(r.id)] = String(r.name || "Untitled campaign");
    const st = want("deal_stage_ids");
    if (st.length) for (const r of (await query(`SELECT id, name FROM pipeline_stages WHERE workspace_id = ? AND id IN (${marks(st.length)})`, [ws, ...st])) as any[]) out.stages[String(r.id)] = String(r.name);
    const us = want("owner_user_ids");
    if (us.length) for (const r of (await query(`SELECT id, first_name, last_name, email FROM users WHERE id IN (${marks(us.length)})`, us)) as any[]) out.users[String(r.id)] = [r.first_name, r.last_name].filter(Boolean).join(" ") || String(r.email);
    return out;
}

/** Every id in a rule's conditions (and an SOP suggestion's document) must exist in this workspace: foreign and missing ids are the same refusal. */
export async function checkRuleRefs(ws: string, rule: { conditions: Conditions; actions: RuleAction[] }): Promise<void> {
    const bad: { field: string; message: string }[] = [];
    const check = async (field: string, ids: string[] | undefined, sql: string, params: (string | number)[] = []) => {
        if (!ids?.length) return;
        const rows = (await query(sql.replace("%IDS%", marks(ids.length)), [...params, ...ids])) as any[];
        const have = new Set(rows.map((r) => String(r.id)));
        for (const i of ids) if (!have.has(i)) bad.push({ field, message: "That does not exist in this workspace" });
    };
    const c = rule.conditions;
    await check("conditions.segment_ids", c.segment_ids, `SELECT id FROM business_icp_segments WHERE workspace_id = ? AND id IN (%IDS%)`, [ws]);
    await check("conditions.campaign_ids", c.campaign_ids, `SELECT id FROM campaigns WHERE workspace_id = ? AND id IN (%IDS%)`, [ws]);
    await check("conditions.deal_stage_ids", c.deal_stage_ids, `SELECT id FROM pipeline_stages WHERE workspace_id = ? AND id IN (%IDS%)`, [ws]);
    if (c.owner_user_ids?.length) {
        const members = new Set((await listWorkspaceMembers(null, ws)).map((m) => m.user_id));
        for (const u of c.owner_user_ids) if (!members.has(u)) bad.push({ field: "conditions.owner_user_ids", message: "That person is not in this workspace" });
    }
    const docs = rule.actions.flatMap((a) => (a.kind === "sop_suggestion" && a.doc_id ? [a.doc_id] : []));
    await check("actions.doc_id", docs, `SELECT id FROM docs WHERE workspace_id = ? AND deleted_at IS NULL AND id IN (%IDS%)`, [ws]);
    if (bad.length) throw new PlaybookError(400, "invalid_request", bad.slice(0, 3).map((v) => `${v.field}: ${v.message}`).join("; "), { violations: bad });
}

async function checkScope(ws: string, scope: { type: string; id?: string }) {
    if (scope.type === "workspace") return;
    const sql = scope.type === "segment" ? `SELECT id FROM business_icp_segments WHERE workspace_id = ? AND id = ?` : `SELECT id FROM campaigns WHERE workspace_id = ? AND id = ?`;
    if (!(await queryOne(sql, [ws, scope.id ?? null]))) throw invalid("scope.id", `That ${scope.type} does not exist in this workspace`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------------------------------

export function shapeRule(r: any, names: Names, sopNow: Map<string, number | null>) {
    const trigger = r.trigger_event as Trigger;
    const conditions = (compileConditions(parseJson(r.conditions_json, {})) as any).conditions ?? {};
    const actions = parseJson<RuleAction[]>(r.actions_json, []);
    const autonomy = r.autonomy as Autonomy;
    const source = parseJson<RuleSource | null>(r.source_json, null);
    const now = source ? sopNow.get(source.doc_id) : undefined;
    const info = TRIGGER_INFO[trigger];
    return {
        id: String(r.id), position: Number(r.position), title: String(r.title), trigger, trigger_label: info?.label ?? trigger, when: info?.when ?? "", conditions, conditions_text: describeConditions(conditions, { segments: names.segments, campaigns: names.campaigns, stages: names.stages, users: names.users }),
        actions, actions_text: actions.map(describeAction), autonomy, autonomy_text: describeAutonomy(autonomy, actions), cooldown_hours: Number(r.cooldown_hours), max_per_lead_per_week: Number(r.max_per_lead_per_week),
        delay_minutes: Number(r.delay_minutes), delay_text: describeDelay(trigger, Number(r.delay_minutes)), enabled: Boolean(r.enabled), review_state: r.review_state as "accepted" | "needs_review" | "dismissed",
        runs_alone: actions.some((a) => canActAlone(a.kind, (a as any).op)),
        who_approves: autonomy === "off" ? "Nothing is proposed" : autonomy === "act_with_undo" && actions.every((a) => canActAlone(a.kind, (a as any).op)) ? "Nobody has to: it runs with undo" : "A member or admin, one click per step",
        source, sop_changed: !!source && (now === null || (now !== undefined && now !== source.doc_version)), sop_removed: !!source && now === null,
    };
}

async function loadRules(ws: string, playbookId: string) {
    return (await query(`SELECT * FROM playbook_rules WHERE workspace_id = ? AND playbook_id = ? ORDER BY position ASC, created_at ASC, id ASC`, [ws, playbookId])) as any[];
}

export async function shapePlaybook(ws: string, p: any, rulesRaw: any[] | null, extra?: { waiting?: number }) {
    const rules = rulesRaw ?? [];
    const conds = rules.map((r) => (compileConditions(parseJson(r.conditions_json, {})) as any).conditions ?? {});
    const names = await loadNames(ws, conds, p.scope_id);
    const sopIds = [...new Set(rules.flatMap((r) => { const s = parseJson<RuleSource | null>(r.source_json, null); return s ? [s.doc_id] : []; }))];
    const sopNow = await currentVersions(ws, sopIds);
    const views = rules.map((r) => shapeRule(r, names, sopNow));
    return {
        id: String(p.id), name: String(p.name), description: p.description ?? null, status: p.status as "draft" | "on" | "off", source: p.source as "manual" | "sop" | "template", template_key: p.template_key ?? null,
        scope: { type: p.scope_type as "workspace" | "segment" | "campaign", id: p.scope_id ?? null, name: p.scope_type === "segment" ? names.segments[p.scope_id] ?? null : p.scope_type === "campaign" ? names.campaigns[p.scope_id] ?? null : null },
        ai_created: Boolean(p.ai_created), created_by: p.created_by, revision: Number(p.revision), last_triggered_at: iso(p.last_triggered_at), created_at: iso(p.created_at), updated_at: iso(p.updated_at),
        rule_count: views.filter((v) => v.review_state !== "dismissed").length, needs_review: views.filter((v) => v.review_state === "needs_review").length, sop_changed: views.some((v) => v.sop_changed),
        waiting: extra?.waiting ?? 0, rules: rulesRaw ? views : undefined,
    };
}

export async function listPlaybooks(ctx: PbCtx) {
    const rows = (await query(`SELECT * FROM playbooks WHERE workspace_id = ? ORDER BY FIELD(status, 'on', 'draft', 'off'), updated_at DESC, id LIMIT 100`, [ctx.workspaceId])) as any[];
    const waiting = new Map<string, number>(
        ((await query(`SELECT pa.playbook_id, COUNT(*) AS n FROM playbook_actions pa WHERE pa.workspace_id = ? AND pa.status IN ('proposed','failed') AND ${await visible(ctx)} GROUP BY pa.playbook_id`, [ctx.workspaceId])) as any[]).map((r) => [String(r.playbook_id), Number(r.n)]),
    );
    const out = [];
    for (const p of rows) out.push(await shapePlaybook(ctx.workspaceId, p, await loadRules(ctx.workspaceId, p.id), { waiting: waiting.get(String(p.id)) ?? 0 }));
    return out.map(({ rules: _r, ...rest }) => rest);
}
async function visible(ctx: PbCtx) {
    const { visibleActionSql } = await import("./common.js");
    return visibleActionSql(ctx, "pa");
}

export async function loadPlaybookRow(ws: string, id: string) {
    if (typeof id !== "string" || !id || id.length > 64) throw notFound("Playbook");
    const p = (await queryOne(`SELECT * FROM playbooks WHERE workspace_id = ? AND id = ? LIMIT 1`, [ws, id])) as any;
    if (!p) throw notFound("Playbook");
    return p;
}

export async function getPlaybook(ctx: PbCtx, id: string) {
    const p = await loadPlaybookRow(ctx.workspaceId, id);
    const waiting = Number(((await queryOne(`SELECT COUNT(*) AS n FROM playbook_actions pa WHERE pa.workspace_id = ? AND pa.playbook_id = ? AND pa.status IN ('proposed','failed') AND ${await visible(ctx)}`, [ctx.workspaceId, id])) as any)?.n ?? 0);
    return shapePlaybook(ctx.workspaceId, p, await loadRules(ctx.workspaceId, id), { waiting });
}

// ---------------------------------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------------------------------

const ruleColumns = (r: RuleInput) => ({
    conditions: JSON.stringify(r.conditions), actions: JSON.stringify(r.actions), cooldown: r.cooldown_hours ?? defaultCooldown(r.trigger),
});

async function insertRule(ws: string, playbookId: string, position: number, r: RuleInput, extra: { review_state?: "accepted" | "needs_review"; source?: RuleSource | null } = {}): Promise<string> {
    const id = randomUUID();
    const c = ruleColumns(r);
    await execute(
        `INSERT INTO playbook_rules (id, workspace_id, playbook_id, position, title, trigger_event, conditions_json, actions_json, autonomy, cooldown_hours, max_per_lead_per_week, delay_minutes, enabled, review_state, source_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, ws, playbookId, position, r.title, r.trigger, c.conditions, c.actions, r.autonomy, c.cooldown, r.max_per_lead_per_week, r.delay_minutes, r.enabled ? 1 : 0, extra.review_state ?? "accepted", extra.source ? JSON.stringify(extra.source) : null],
    );
    return id;
}

export type CreateOpts = { source?: "manual" | "sop" | "template"; template_key?: string | null; ai_created?: boolean; source_doc_id?: string | null; source_doc_version?: number | null; review?: boolean; sources?: (RuleSource | null)[] };

export async function createPlaybook(ctx: PbCtx, raw: unknown, opts: CreateOpts = {}) {
    requireAdmin(ctx, "create playbooks");
    const input = parsePlaybook(raw);
    return createPlaybookFromInput(ctx, input, opts);
}

export async function createPlaybookFromInput(ctx: PbCtx, input: PlaybookInput, opts: CreateOpts = {}) {
    const count = Number(((await queryOne(`SELECT COUNT(*) AS n FROM playbooks WHERE workspace_id = ?`, [ctx.workspaceId])) as any)?.n ?? 0);
    if (count >= PLAYBOOK_LIMITS.playbooks) throw new PlaybookError(422, "limit_reached", `A workspace can have up to ${PLAYBOOK_LIMITS.playbooks} playbooks. Delete one you do not use.`);
    await checkScope(ctx.workspaceId, input.scope);
    for (const [i, r] of (input.rules ?? []).entries()) {
        try { await checkRuleRefs(ctx.workspaceId, r); } catch (e: any) { if (e instanceof PlaybookError && e.violations) throw new PlaybookError(400, "invalid_request", e.message, { violations: e.violations.map((v) => ({ ...v, field: `rules.${i}.${v.field}` })) }); throw e; }
    }
    const id = randomUUID();
    await execute(
        `INSERT INTO playbooks (id, workspace_id, name, description, scope_type, scope_id, status, source, template_key, source_doc_id, source_doc_version, ai_created, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`,
        [id, ctx.workspaceId, input.name, input.description ?? null, input.scope.type, input.scope.id ?? null, opts.source ?? "manual", opts.template_key ?? null, opts.source_doc_id ?? null, opts.source_doc_version ?? null, opts.ai_created ? 1 : 0, ctx.userId, ctx.userId],
    );
    for (const [i, r] of (input.rules ?? []).entries()) await insertRule(ctx.workspaceId, id, i, r, { review_state: opts.review ? "needs_review" : "accepted", source: opts.sources?.[i] ?? null });
    return getPlaybook(ctx, id);
}

const bump = (ws: string, id: string, userId: string) => execute(`UPDATE playbooks SET revision = revision + 1, updated_by = ? WHERE workspace_id = ? AND id = ?`, [userId, ws, id]);

function checkRevision(p: any, revision: number | undefined) {
    if (revision !== undefined && Number(p.revision) !== revision) throw conflict("stale", "Someone else changed this playbook. Reload it and try again.", { revision: Number(p.revision) });
}

export async function updatePlaybook(ctx: PbCtx, id: string, body: { name?: string; description?: string | null; scope?: { type: "workspace" | "segment" | "campaign"; id?: string }; revision?: number }) {
    requireAdmin(ctx, "edit playbooks");
    const p = await loadPlaybookRow(ctx.workspaceId, id);
    checkRevision(p, body.revision);
    const sets: string[] = [];
    const params: any[] = [];
    if (body.name !== undefined) { sets.push("name = ?"); params.push(body.name); }
    if (body.description !== undefined) { sets.push("description = ?"); params.push(body.description); }
    if (body.scope) {
        const check = playbookInputSchema.safeParse({ name: "x", scope: body.scope });
        if (!check.success) throw new PlaybookError(400, "invalid_request", check.error.issues[0]!.message, { violations: zodViolations(check.error) });
        await checkScope(ctx.workspaceId, body.scope);
        sets.push("scope_type = ?", "scope_id = ?");
        params.push(body.scope.type, body.scope.id ?? null);
    }
    if (sets.length) await execute(`UPDATE playbooks SET ${sets.join(", ")}, revision = revision + 1, updated_by = ? WHERE workspace_id = ? AND id = ?`, [...params, ctx.userId, ctx.workspaceId, id]);
    return getPlaybook(ctx, id);
}

export async function setPlaybookStatus(ctx: PbCtx, id: string, status: "on" | "off", revision?: number) {
    requireAdmin(ctx, "switch playbooks on or off");
    const p = await loadPlaybookRow(ctx.workspaceId, id);
    checkRevision(p, revision);
    if (status === "on") {
        const rules = await loadRules(ctx.workspaceId, id);
        const pending = rules.filter((r) => r.review_state === "needs_review").length;
        if (pending > 0) throw new PlaybookError(422, "needs_review", `${pending} rule${pending === 1 ? " is" : "s are"} waiting for your review. Accept or dismiss each one first.`, { data: { needs_review: pending } });
        const live = rules.filter((r) => r.review_state === "accepted" && Number(r.enabled) === 1 && r.autonomy !== "off");
        if (live.length === 0) throw new PlaybookError(422, "no_active_rules", "Add a rule that is switched on before you switch the playbook on.");
    }
    const othersOn = Number(((await queryOne(`SELECT COUNT(*) AS n FROM playbooks WHERE workspace_id = ? AND status = 'on' AND id <> ?`, [ctx.workspaceId, id])) as any)?.n ?? 0);
    await execute(`UPDATE playbooks SET status = ?, revision = revision + 1, updated_by = ? WHERE workspace_id = ? AND id = ?`, [status, ctx.userId, ctx.workspaceId, id]);
    // the first playbook that is switched on starts listening from now: it never fires for what happened before
    if (status === "on" && othersOn === 0) await resetCursors(ctx.workspaceId);
    return getPlaybook(ctx, id);
}

export async function deletePlaybook(ctx: PbCtx, id: string) {
    requireAdmin(ctx, "delete playbooks");
    const p = await loadPlaybookRow(ctx.workspaceId, id);
    if (p.status === "on") throw conflict("is_on", "Switch the playbook off before you delete it.");
    await execute(`DELETE FROM playbooks WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, id]);
    return { deleted: true };
}

export async function addRule(ctx: PbCtx, playbookId: string, raw: unknown) {
    requireAdmin(ctx, "edit playbooks");
    const p = await loadPlaybookRow(ctx.workspaceId, playbookId);
    const rule = parseRule(raw);
    await checkRuleRefs(ctx.workspaceId, rule);
    const rules = await loadRules(ctx.workspaceId, playbookId);
    if (rules.length >= PLAYBOOK_LIMITS.rules) throw new PlaybookError(422, "limit_reached", `A playbook can have up to ${PLAYBOOK_LIMITS.rules} rules.`);
    await insertRule(ctx.workspaceId, playbookId, rules.length, rule);
    await bump(ctx.workspaceId, p.id, ctx.userId);
    return getPlaybook(ctx, playbookId);
}

async function loadRule(ws: string, playbookId: string, ruleId: string) {
    const r = (await queryOne(`SELECT * FROM playbook_rules WHERE workspace_id = ? AND playbook_id = ? AND id = ? LIMIT 1`, [ws, playbookId, String(ruleId).slice(0, 64)])) as any;
    if (!r) throw notFound("Rule");
    return r;
}

export async function updateRule(ctx: PbCtx, playbookId: string, ruleId: string, raw: unknown, opts: { accept?: boolean } = {}) {
    requireAdmin(ctx, "edit playbooks");
    const p = await loadPlaybookRow(ctx.workspaceId, playbookId);
    const old = await loadRule(ctx.workspaceId, playbookId, ruleId);
    const rule = parseRule(raw);
    await checkRuleRefs(ctx.workspaceId, rule);
    const c = ruleColumns(rule);
    // an edit of a rule that waits for review is an edit of the proposal; accepting stays a separate, explicit decision unless asked for
    const state = opts.accept ? "accepted" : old.review_state;
    await execute(
        `UPDATE playbook_rules SET title = ?, trigger_event = ?, conditions_json = ?, actions_json = ?, autonomy = ?, cooldown_hours = ?, max_per_lead_per_week = ?, delay_minutes = ?, enabled = ?, review_state = ?
          WHERE workspace_id = ? AND playbook_id = ? AND id = ?`,
        [rule.title, rule.trigger, c.conditions, c.actions, rule.autonomy, c.cooldown, rule.max_per_lead_per_week, rule.delay_minutes, rule.enabled ? 1 : 0, state, ctx.workspaceId, playbookId, ruleId],
    );
    await bump(ctx.workspaceId, p.id, ctx.userId);
    return getPlaybook(ctx, playbookId);
}

export async function deleteRule(ctx: PbCtx, playbookId: string, ruleId: string) {
    requireAdmin(ctx, "edit playbooks");
    const p = await loadPlaybookRow(ctx.workspaceId, playbookId);
    await loadRule(ctx.workspaceId, playbookId, ruleId);
    await execute(`DELETE FROM playbook_rules WHERE workspace_id = ? AND playbook_id = ? AND id = ?`, [ctx.workspaceId, playbookId, ruleId]);
    const rest = await loadRules(ctx.workspaceId, playbookId);
    for (const [i, r] of rest.entries()) if (Number(r.position) !== i) await execute(`UPDATE playbook_rules SET position = ? WHERE workspace_id = ? AND id = ?`, [i, ctx.workspaceId, r.id]);
    // a playbook with no rule left that can run switches itself off instead of sitting "on" doing nothing
    if (p.status === "on" && !rest.some((r) => r.review_state === "accepted" && Number(r.enabled) === 1 && r.autonomy !== "off")) await execute(`UPDATE playbooks SET status = 'off' WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, p.id]);
    await bump(ctx.workspaceId, p.id, ctx.userId);
    return getPlaybook(ctx, playbookId);
}

export async function reorderRules(ctx: PbCtx, playbookId: string, order: string[]) {
    requireAdmin(ctx, "edit playbooks");
    const p = await loadPlaybookRow(ctx.workspaceId, playbookId);
    const rules = await loadRules(ctx.workspaceId, playbookId);
    const have = new Set(rules.map((r) => String(r.id)));
    if (order.length !== rules.length || new Set(order).size !== order.length || order.some((i) => !have.has(i))) throw invalid("order", "List every rule of this playbook once");
    for (const [i, rid] of order.entries()) await execute(`UPDATE playbook_rules SET position = ? WHERE workspace_id = ? AND playbook_id = ? AND id = ?`, [i, ctx.workspaceId, playbookId, rid]);
    await bump(ctx.workspaceId, p.id, ctx.userId);
    return getPlaybook(ctx, playbookId);
}

/** Accept (optionally with edits) or dismiss a rule that was compiled from an SOP. Nothing proposed by a rule before it is accepted. */
export async function reviewRule(ctx: PbCtx, playbookId: string, ruleId: string, decision: "accept" | "dismiss", edits?: unknown) {
    requireAdmin(ctx, "review playbook rules");
    const p = await loadPlaybookRow(ctx.workspaceId, playbookId);
    const r = await loadRule(ctx.workspaceId, playbookId, ruleId);
    if (r.review_state === "dismissed" && decision === "accept" && !edits) { /* a dismissed rule can be brought back */ }
    if (decision === "dismiss") {
        await execute(`UPDATE playbook_rules SET review_state = 'dismissed', enabled = 0 WHERE workspace_id = ? AND playbook_id = ? AND id = ?`, [ctx.workspaceId, playbookId, ruleId]);
        await bump(ctx.workspaceId, p.id, ctx.userId);
        return getPlaybook(ctx, playbookId);
    }
    if (edits !== undefined && edits !== null) return updateRule(ctx, playbookId, ruleId, edits, { accept: true });
    await execute(`UPDATE playbook_rules SET review_state = 'accepted' WHERE workspace_id = ? AND playbook_id = ? AND id = ?`, [ctx.workspaceId, playbookId, ruleId]);
    await bump(ctx.workspaceId, p.id, ctx.userId);
    return getPlaybook(ctx, playbookId);
}

export { insertRule, loadRules };
