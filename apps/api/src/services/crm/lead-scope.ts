/**
 * Which LEADS a CRM People request is about: the campaign filter, the lead sheet ("list") filter and the campaign
 * status filter. One module builds the SQL, so the People list, the Outreach list, the Outreach counters, the CSV export
 * and the picker counts cannot drift apart.
 *
 * THE RULES (the same everywhere; the conditions are on the lead alias, `l` by default):
 *
 *   campaign_id       The tracker's scope: a campaign with a lead sheet means the leads IN THAT SHEET (sheet imports
 *                     leave leads.campaign_id empty), a campaign without a sheet means leads.campaign_id = it.
 *   lead_sheet_ids    Leads whose lead_sheet_id is one of these (1 to 20, OR-ed). Every id must be a sheet of the
 *                     workspace; a foreign or missing one is the shared 404.
 *   campaign_state    One of three states, decided per lead from the campaigns it is in:
 *
 *       A lead is "in a campaign" when a campaign is attached to its sheet (campaigns.lead_sheet_id = l.lead_sheet_id)
 *       or when leads.campaign_id points at a campaign of the workspace. A campaign is ACTIVE when campaigns.status is
 *       'active'. Any other status (draft, paused, completed, stopped, empty) is not active.
 *
 *       active        the lead is in at least one active campaign.
 *       not_active    the lead is in at least one campaign and none of them is active.
 *       no_campaign   the lead sits in a lead sheet (lead_sheet_id not empty) and is in no campaign at all.
 *
 *       The three are disjoint. A lead with no sheet and no campaign belongs to none of them.
 *
 * The three filters are AND-ed on the SAME lead row: "list X AND in an active campaign" means leads of list X that are in
 * an active campaign, not a person with one lead in X and another lead somewhere active. A person matches when ANY of their
 * leads matches; in the Outreach view only the matching leads are counted and shown for that person.
 *
 * Every id is looked up WITH the workspace; the state conditions read campaigns of the lead's own workspace only.
 */
import { query } from "@plutomis/db";
import { badRequest, notFound, type CrmContext } from "./common.js";
import { funnelConditions } from "../funnel/stages.js";
import { periodBounds } from "../funnel/period.js";
import { getAvailability } from "../funnel/availability.js";
import { allRules, compileSteps, stepStateSql } from "../funnel/custom-chain.js";
import { resolveRefs } from "../funnel/rules.js";
import { loadDefinition } from "../funnel/saved.service.js";
import type { FunnelState } from "../funnel/stages.js";

export const CAMPAIGN_STATES = ["active", "not_active", "no_campaign"] as const;
export type CampaignState = (typeof CAMPAIGN_STATES)[number];
export const MAX_LEAD_SHEET_FILTER = 20;

type P = (string | number | Date)[];
export type LeadScope = { conditions: string[]; params: P };
/**
 * `funnel` narrows the leads to a funnel cohort and/or to the leads behind one funnel bar (services/funnel/stages.ts owns
 * the SQL, so the funnel counts and this list are the same conditions):
 *   stage    reached stage key (added, profile_viewed, request_sent, accepted, first_message, replied, and where the workspace
 *            tracks them qualified, meeting_booked, meeting_held, deal_won)
 *   state    reached (default), moved_on, waiting or ended
 *   anchor   contacted_in_period (default) or added_in_period
 *   from, to local dates YYYY-MM-DD (both inclusive) in `tz` (an IANA zone, default UTC)
 */
export type FunnelScope = {
    stage?: string; state?: string; anchor?: string; from?: string; to?: string; tz?: string;
    /** A saved funnel (phase F4): its id, the 0-based step in the definition and, optionally, a saved version (default: the current one). Replaces `stage`. */
    funnel_id?: string; step?: number; version?: number;
};
export type LeadScopeFilters = { campaign_id?: string; lead_sheet_ids?: string[]; campaign_state?: string; funnel?: FunnelScope };

export const hasLeadScope = (f: LeadScopeFilters) => !!(f.campaign_id || f.lead_sheet_ids?.length || f.campaign_state || f.funnel?.stage || f.funnel?.funnel_id || f.funnel?.from || f.funnel?.to);

/** The campaigns attached to the lead's sheet. `extra` narrows them (status). */
const viaSheet = (a: string, extra = "") =>
    `(${a}.lead_sheet_id <> '' AND EXISTS (SELECT 1 FROM campaigns cs WHERE cs.workspace_id = ${a}.workspace_id AND cs.lead_sheet_id = ${a}.lead_sheet_id${extra}))`;
/** The campaign the lead points at with leads.campaign_id. */
const viaId = (a: string, extra = "") =>
    `(${a}.campaign_id IS NOT NULL AND EXISTS (SELECT 1 FROM campaigns cs WHERE cs.workspace_id = ${a}.workspace_id AND cs.id = ${a}.campaign_id${extra}))`;
const ACTIVE = ` AND cs.status = 'active'`;

/** SQL for one campaign state on a lead alias. Fixed text only: nothing from a request is interpolated. */
export function campaignStateSql(state: CampaignState, a = "l"): string {
    const active = `(${viaSheet(a, ACTIVE)} OR ${viaId(a, ACTIVE)})`;
    const any = `(${viaSheet(a)} OR ${viaId(a)})`;
    switch (state) {
        case "active":
            return active;
        case "not_active":
            return `(${any} AND NOT ${active})`;
        case "no_campaign":
            return `(${a}.lead_sheet_id <> '' AND NOT ${any})`;
    }
}

/** A CASE expression that names the state of each lead (NULL when none), for the per-state counters. */
export function campaignStateCaseSql(a = "l"): string {
    return `CASE WHEN ${campaignStateSql("active", a)} THEN 'active' WHEN ${campaignStateSql("not_active", a)} THEN 'not_active' WHEN ${campaignStateSql("no_campaign", a)} THEN 'no_campaign' END`;
}

export function cleanSheetIds(list: unknown): string[] {
    if (!Array.isArray(list)) return [];
    return [...new Set(list.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean))];
}

/**
 * Validates the three filters against the workspace and returns the lead conditions. Throws 404 for a campaign or a
 * lead sheet that is not in the workspace and 400 for a bad state or too many sheets.
 */
export async function resolveLeadScope(ctx: CrmContext, filters: LeadScopeFilters, a = "l"): Promise<LeadScope> {
    const conditions: string[] = [];
    const params: P = [];
    if (filters.campaign_id) {
        const rows = (await query(`SELECT id, lead_sheet_id FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [filters.campaign_id, ctx.workspaceId])) as any[];
        if (rows.length === 0) throw notFound("Campaign");
        if (rows[0].lead_sheet_id) { conditions.push(`${a}.lead_sheet_id = ?`); params.push(rows[0].lead_sheet_id); }
        else { conditions.push(`${a}.campaign_id = ?`); params.push(rows[0].id); }
    }
    const sheets = cleanSheetIds(filters.lead_sheet_ids);
    if (sheets.length > MAX_LEAD_SHEET_FILTER) throw badRequest(`Pick at most ${MAX_LEAD_SHEET_FILTER} lists`);
    if (sheets.length > 0) {
        const found = (await query(`SELECT id FROM lead_sheets WHERE workspace_id = ? AND id IN (${sheets.map(() => "?").join(",")})`, [ctx.workspaceId, ...sheets])) as any[];
        if (new Set(found.map((r) => r.id)).size < sheets.length) throw notFound("Lead sheet");
        conditions.push(`${a}.lead_sheet_id IN (${sheets.map(() => "?").join(",")})`);
        params.push(...sheets);
    }
    if (filters.campaign_state !== undefined && filters.campaign_state !== null) {
        if (!(CAMPAIGN_STATES as readonly string[]).includes(filters.campaign_state)) throw badRequest("campaign_state must be active, not_active or no_campaign");
        conditions.push(campaignStateSql(filters.campaign_state as CampaignState, a));
    }
    const fn = filters.funnel;
    if (fn && (fn.stage || fn.funnel_id || fn.from || fn.to)) {
        if ((fn.from && !fn.to) || (!fn.from && fn.to)) throw badRequest("from and to go together");
        if (fn.funnel_id && fn.stage) throw badRequest("Name a built-in stage or a saved funnel step, not both");
        if (fn.funnel_id) {
            // one step of a saved funnel (foreign, missing and not shared with the caller all answer the shared 404)
            if (fn.step === undefined) throw badRequest("Name the step of the saved funnel");
            const { definition } = await loadDefinition(ctx, fn.funnel_id, fn.version);
            const ext = (await getAvailability(ctx.workspaceId)).tracked;
            const refs = await resolveRefs(ctx.workspaceId, allRules(definition));
            const steps = compileSteps(definition, refs, ext, a);
            const bounds = fn.from && fn.to ? periodBounds(fn.from, fn.to, fn.tz || "UTC") : null;
            const cohort = funnelConditions({ anchor: fn.anchor, from: bounds?.from, to: bounds?.to }, a, ext);
            const step = stepStateSql(steps, ext, fn.step, (fn.state ?? "reached") as FunnelState, a);
            conditions.push(...cohort.conditions, step.sql);
            params.push(...cohort.params, ...step.params);
            return { conditions, params };
        }
        const bounds = fn.from && fn.to ? periodBounds(fn.from, fn.to, fn.tz || "UTC") : null;
        // the bot and booking stages (qualified, meeting booked or held, deal won) are valid where the workspace tracks them
        const ext = fn.stage ? (await getAvailability(ctx.workspaceId)).tracked : [];
        const f = funnelConditions({ stage: fn.stage, state: fn.state, anchor: fn.anchor, from: bounds?.from, to: bounds?.to }, a, ext);
        conditions.push(...f.conditions);
        params.push(...f.params);
    }
    return { conditions, params };
}
