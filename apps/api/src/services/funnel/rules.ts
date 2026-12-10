/**
 * The SAFE rule language of custom funnel steps (phase F4).
 *
 * A custom step is never SQL. It is a list of typed rules from the closed set below. Every rule is validated by a strict zod
 * schema (unknown keys and values outside the whitelists are rejected), then compiled to a SQL boolean expression on a lead
 * alias by `compileRule`. Rules for the compiler's safety:
 *   - every table and column name in the generated text is a fixed literal of this file; nothing from a request is ever
 *     concatenated into SQL. Names, ids, statuses and numbers reach the database only as bound parameters (`?`), including the
 *     text of a "contains" match (LIKE wildcards are escaped and the pattern is bound);
 *   - every table that is not `leads` is joined by `workspace_id = <lead alias>.workspace_id` first, so a rule can only see rows
 *     of the lead's own workspace; ids a rule names (campaigns, sheets, tags, deal stages) are looked up WITH the workspace and a
 *     foreign or missing one is the shared 404 (resolveRefs);
 *   - a rule never reads another lead's row: it uses the lead, its person, and rows that point at the lead or person;
 *   - no rule needs the `people` alias of the Outreach FROM: rules use correlated EXISTS subqueries on `<alias>.person_id`, so the
 *     same expression works in the funnel counts (a derived table over `leads l LEFT JOIN people p`), in the drill-down list and
 *     in the People list's lead scope;
 *   - NULL never leaks: a rule is true or false for every lead (`is not` on an unknown value is true).
 *
 * Limits: MAX_RULES_PER_STEP rules per step, MAX_VALUES values and MAX_IDS ids per rule. The step limit is in definition.ts.
 */
import { z } from "zod";
import { query } from "@plutomis/db";
import { LEAD_STATUS_PROGRESSION } from "@plutomis/shared-constants";
import { LEAD_IGNORED } from "../../lib/lead-ignore.js";
import { notFound } from "../crm/common.js";
import { reachedSql, type AnyStageKey } from "./stages.js";

export const MAX_RULES_PER_STEP = 6;
export const MAX_VALUES = 15;
export const MAX_IDS = 20;
export const MAX_TEXT = 80;

export type Param = string | number | Date;
export type Sql = { sql: string; params: Param[] };

// ---------------------------------------------------------------------------------------------- whitelists

/** Lead statuses a rule can name: the Outreach ranking plus the ad-hoc ones the services set. */
export const LEAD_STATUS_VALUES: readonly string[] = [...new Set([...Object.keys(LEAD_STATUS_PROGRESSION), "profile_viewed", LEAD_IGNORED])];
export const CONNECTION_STATES = ["not_requested", "request_pending", "connected"] as const;
export const BOT_STATES = [
    "new_reply", "answering", "qualifying", "objection", "scheduling", "booked", "handed_off", "human_active", "closed_lost", "closed_won", "do_not_contact", "paused",
] as const;
export const BOOKING_STATUSES = ["pending", "confirmed", "rescheduled", "cancelled", "completed", "no_show", "needs_attention"] as const;
export const BOOKING_OUTCOMES = ["none", "held", "no_show", "rescheduled"] as const;
export const DEAL_STATUSES = ["open", "won", "lost"] as const;
/** LinkedIn headcount buckets, as the companies table stores them (matched after dropping " employees" and commas). */
export const COMPANY_SIZES = ["1-10", "11-50", "51-200", "201-500", "501-1000", "1001-5000", "5001-10000", "10001+"] as const;

export const RULE_TYPES = [
    "lead_status", "connection_state", "replied", "email_present", "company_size", "industry", "campaign", "lead_sheet", "tag",
    "deal_stage", "deal_status", "booking_status", "booking_outcome", "bot_state", "within_days_of_previous",
] as const;
export type RuleType = (typeof RULE_TYPES)[number];

// ---------------------------------------------------------------------------------------------- schemas

const id = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, "Not a valid id");
const ids = z.array(id).min(1).max(MAX_IDS);
const oneOf = <T extends readonly [string, ...string[]]>(values: T) => z.array(z.enum(values)).min(1).max(Math.min(MAX_VALUES, values.length));
const negate = z.boolean().optional();

export const ruleSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("lead_status"), values: z.array(z.enum(LEAD_STATUS_VALUES as [string, ...string[]])).min(1).max(MAX_VALUES), negate }).strict(),
    z.object({ type: z.literal("connection_state"), value: z.enum(CONNECTION_STATES), negate }).strict(),
    z.object({ type: z.literal("replied"), value: z.boolean(), negate }).strict(),
    z.object({ type: z.literal("email_present"), value: z.boolean(), negate }).strict(),
    z.object({ type: z.literal("company_size"), values: oneOf(COMPANY_SIZES), negate }).strict(),
    z.object({ type: z.literal("industry"), op: z.enum(["is_one_of", "contains"]), values: z.array(z.string().trim().min(1).max(MAX_TEXT)).min(1).max(MAX_VALUES), negate }).strict(),
    z.object({ type: z.literal("campaign"), ids, negate }).strict(),
    z.object({ type: z.literal("lead_sheet"), ids, negate }).strict(),
    z.object({ type: z.literal("tag"), ids, negate }).strict(),
    z.object({ type: z.literal("deal_stage"), ids, negate }).strict(),
    z.object({ type: z.literal("deal_status"), values: oneOf(DEAL_STATUSES), negate }).strict(),
    z.object({ type: z.literal("booking_status"), values: oneOf(BOOKING_STATUSES), negate }).strict(),
    z.object({ type: z.literal("booking_outcome"), values: oneOf(BOOKING_OUTCOMES), negate }).strict(),
    z.object({ type: z.literal("bot_state"), values: oneOf(BOT_STATES), negate }).strict(),
    z.object({ type: z.literal("within_days_of_previous"), op: z.enum(["within", "after"]), days: z.number().int().min(1).max(365), negate }).strict(),
]);
export type Rule = z.infer<typeof ruleSchema>;

// ---------------------------------------------------------------------------------------------- reference lookup

export type Refs = { campaigns: Map<string, { lead_sheet_id: string | null }> };
const EMPTY_REFS: Refs = { campaigns: new Map() };

const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

/**
 * Checks every id the rules name against the workspace (campaigns, lead sheets, tags, deal stages). A foreign or missing id is the
 * shared 404, the same answer for both. Returns what compileRule needs (a campaign with a lead sheet means that sheet's leads).
 */
export async function resolveRefs(workspaceId: string, rules: Rule[]): Promise<Refs> {
    const want = (type: RuleType) => [...new Set(rules.flatMap((r) => (r.type === type ? (r as { ids: string[] }).ids : [])))];
    const campaigns = want("campaign");
    const sheets = want("lead_sheet");
    const tags = want("tag");
    const stages = want("deal_stage");
    const refs: Refs = { campaigns: new Map() };
    const [campaignRows, sheetRows, tagRows, stageRows] = await Promise.all([
        campaigns.length ? (query(`SELECT id, lead_sheet_id FROM campaigns WHERE workspace_id = ? AND id IN (${marks(campaigns.length)})`, [workspaceId, ...campaigns]) as Promise<any[]>) : [],
        sheets.length ? (query(`SELECT id FROM lead_sheets WHERE workspace_id = ? AND id IN (${marks(sheets.length)})`, [workspaceId, ...sheets]) as Promise<any[]>) : [],
        tags.length ? (query(`SELECT id FROM tags WHERE workspace_id = ? AND id IN (${marks(tags.length)})`, [workspaceId, ...tags]) as Promise<any[]>) : [],
        stages.length ? (query(`SELECT id FROM pipeline_stages WHERE workspace_id = ? AND id IN (${marks(stages.length)})`, [workspaceId, ...stages]) as Promise<any[]>) : [],
    ]);
    if (new Set(campaignRows.map((r) => r.id)).size < campaigns.length) throw notFound("Campaign");
    if (new Set(sheetRows.map((r) => r.id)).size < sheets.length) throw notFound("Lead sheet");
    if (new Set(tagRows.map((r) => r.id)).size < tags.length) throw notFound("Tag");
    if (new Set(stageRows.map((r) => r.id)).size < stages.length) throw notFound("Deal stage");
    for (const c of campaignRows) refs.campaigns.set(c.id, { lead_sheet_id: c.lead_sheet_id || null });
    return refs;
}

// ---------------------------------------------------------------------------------------------- step times

/** The recorded date a built-in stage was reached, as an SQL expression on a lead alias (NULL when there is none). */
export function stageTimeSql(stage: AnyStageKey, a: string): string {
    switch (stage) {
        case "added":
            return `COALESCE(${a}.created_at, ${a}.assigned_at)`;
        case "profile_viewed":
            return `${a}.profile_viewed_date`;
        case "request_sent":
            return `${a}.sent_date`;
        case "accepted":
            return `${a}.accepted_date`;
        case "first_message":
            return `COALESCE(${a}.first_message_date, ${a}.inmail_sent_date)`;
        case "replied":
            return `${a}.first_response_date`;
        default:
            // an event stage: the first EXACT event (stage is one of the four fixed keys, never request text)
            return `(SELECT MIN(x.occurred_at) FROM lead_stage_events x WHERE x.workspace_id = ${a}.workspace_id AND x.lead_id = ${a}.id AND x.stage = '${stage}' AND x.quality = 'exact')`;
    }
}

// ---------------------------------------------------------------------------------------------- compiler

const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

export type CompileContext = {
    /** The lead alias the expression is written on. */
    alias: string;
    refs: Refs;
    /** The stage of this step and of the step before it (the "within days of previous step" rule needs both). */
    stage?: AnyStageKey;
    previousStage?: AnyStageKey;
};

/** One rule as a boolean SQL expression plus its bound parameters, in textual order. */
export function compileRule(rule: Rule, cx: CompileContext): Sql {
    const a = cx.alias;
    const raw = ((): Sql => {
        switch (rule.type) {
            case "lead_status":
                return { sql: `COALESCE(${a}.status, 'pending') IN (${marks(rule.values.length)})`, params: [...rule.values] };
            case "connection_state": {
                const requested = reachedSql("request_sent", a, []);
                const connected = reachedSql("accepted", a, []);
                const sql = rule.value === "connected" ? connected : rule.value === "request_pending" ? `(${requested} AND NOT ${connected})` : `(NOT ${requested})`;
                return { sql, params: [] };
            }
            case "replied":
                return { sql: rule.value ? reachedSql("replied", a, []) : `NOT ${reachedSql("replied", a, [])}`, params: [] };
            case "email_present": {
                const has = `(NULLIF(TRIM(${a}.email), '') IS NOT NULL OR EXISTS (SELECT 1 FROM people pe WHERE pe.workspace_id = ${a}.workspace_id AND pe.id = ${a}.person_id AND NULLIF(TRIM(pe.primary_email), '') IS NOT NULL))`;
                return { sql: rule.value ? has : `NOT ${has}`, params: [] };
            }
            case "company_size":
                return {
                    sql: `EXISTS (SELECT 1 FROM people pe JOIN companies c ON c.workspace_id = pe.workspace_id AND c.id = pe.company_id
                           WHERE pe.workspace_id = ${a}.workspace_id AND pe.id = ${a}.person_id
                             AND REPLACE(REPLACE(REPLACE(LOWER(TRIM(c.size)), ' employees', ''), ',', ''), '–', '-') IN (${marks(rule.values.length)}))`,
                    params: [...rule.values],
                };
            case "industry": {
                const parts: string[] = [];
                const params: Param[] = [];
                for (const v of rule.values) {
                    if (rule.op === "contains") {
                        parts.push(`(${a}.industry LIKE ? ESCAPE '\\\\' OR EXISTS (SELECT 1 FROM people pe JOIN companies c ON c.workspace_id = pe.workspace_id AND c.id = pe.company_id WHERE pe.workspace_id = ${a}.workspace_id AND pe.id = ${a}.person_id AND c.industry LIKE ? ESCAPE '\\\\'))`);
                        params.push(`%${likeEscape(v)}%`, `%${likeEscape(v)}%`);
                    } else {
                        parts.push(`(${a}.industry = ? OR EXISTS (SELECT 1 FROM people pe JOIN companies c ON c.workspace_id = pe.workspace_id AND c.id = pe.company_id WHERE pe.workspace_id = ${a}.workspace_id AND pe.id = ${a}.person_id AND c.industry = ?))`);
                        params.push(v, v);
                    }
                }
                return { sql: `(${parts.join(" OR ")})`, params };
            }
            case "campaign": {
                // a campaign with a lead sheet means the leads IN that sheet (lead-scope.ts), otherwise leads.campaign_id
                const parts: string[] = [];
                const params: Param[] = [];
                for (const cid of rule.ids) {
                    const ref = cx.refs.campaigns.get(cid);
                    if (!ref) throw notFound("Campaign");
                    if (ref.lead_sheet_id) { parts.push(`${a}.lead_sheet_id = ?`); params.push(ref.lead_sheet_id); }
                    else { parts.push(`${a}.campaign_id = ?`); params.push(cid); }
                }
                return { sql: `(${parts.join(" OR ")})`, params };
            }
            case "lead_sheet":
                return { sql: `${a}.lead_sheet_id IN (${marks(rule.ids.length)})`, params: [...rule.ids] };
            case "tag":
                return {
                    sql: `EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ${a}.workspace_id AND et.object_type = 'person' AND et.object_id = ${a}.person_id AND et.tag_id IN (${marks(rule.ids.length)}))`,
                    params: [...rule.ids],
                };
            case "deal_stage":
                return {
                    sql: `EXISTS (SELECT 1 FROM deals d WHERE d.workspace_id = ${a}.workspace_id AND d.person_id = ${a}.person_id AND d.stage_id IN (${marks(rule.ids.length)}))`,
                    params: [...rule.ids],
                };
            case "deal_status":
                return {
                    sql: `EXISTS (SELECT 1 FROM deals d WHERE d.workspace_id = ${a}.workspace_id AND d.person_id = ${a}.person_id AND d.status IN (${marks(rule.values.length)}))`,
                    params: [...rule.values],
                };
            case "booking_status":
                return {
                    sql: `EXISTS (SELECT 1 FROM bookings b WHERE b.workspace_id = ${a}.workspace_id AND b.lead_id = ${a}.id AND b.status IN (${marks(rule.values.length)}))`,
                    params: [...rule.values],
                };
            case "booking_outcome":
                return {
                    sql: `EXISTS (SELECT 1 FROM bookings b WHERE b.workspace_id = ${a}.workspace_id AND b.lead_id = ${a}.id AND b.outcome IN (${marks(rule.values.length)}))`,
                    params: [...rule.values],
                };
            case "bot_state":
                return {
                    sql: `EXISTS (SELECT 1 FROM bot_conversation_state bs WHERE bs.workspace_id = ${a}.workspace_id AND bs.lead_id = ${a}.id AND bs.state IN (${marks(rule.values.length)}))`,
                    params: [...rule.values],
                };
            case "within_days_of_previous": {
                if (!cx.stage || !cx.previousStage) throw new Error("within_days_of_previous needs a built-in step after a built-in step");
                const diff = `TIMESTAMPDIFF(SECOND, ${stageTimeSql(cx.previousStage, a)}, ${stageTimeSql(cx.stage, a)})`;
                return { sql: rule.op === "within" ? `(${diff} BETWEEN 0 AND ?)` : `(${diff} > ?)`, params: [rule.days * 86_400] };
            }
        }
    })();
    // true or false for every lead, never NULL, so "is not" is simply the opposite
    return { sql: `(COALESCE((${raw.sql}), 0) = ${rule.negate ? 0 : 1})`, params: raw.params };
}

/** A step's rules joined by all (AND) or any (OR). No rules is always true. */
export function compileRules(rules: Rule[], match: "all" | "any", cx: CompileContext): Sql | null {
    if (rules.length === 0) return null;
    const parts = rules.map((r) => compileRule(r, cx));
    return { sql: `(${parts.map((p) => p.sql).join(match === "any" ? " OR " : " AND ")})`, params: parts.flatMap((p) => p.params) };
}

export { EMPTY_REFS };
