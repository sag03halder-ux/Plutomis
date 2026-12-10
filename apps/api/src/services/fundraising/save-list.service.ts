/**
 * "Save these funds as a list": the decision makers of the chosen funds become the leads of a new list (source "VC funds"), ready for the
 * same outreach as any other list. The import itself is the CSV importer's (same duplicate rules, same lead rows), so a person added here is
 * a normal lead; fundraising_targets then remembers which fund and which partner each lead came from.
 *
 * Only people with a LinkedIn profile on file can become leads (a lead is identified by its profile). The rest are reported by name, never dropped silently.
 * Nothing is sent: a person starts a campaign on the list as usual.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { importCsvLeads } from "../import-csv-leads.service.js";
import { insertLeadSheet } from "../lead-sheets.service.js";
import { confirmedSql } from "./evidence.js";
import { badRequest, notFound, requireWrite, type CrmContext } from "../crm/common.js";

export const FUND_LIST_SOURCE = "vc_funds";
const MAX_FUNDS = 300;

/**
 * The logger to hand to the CSV importer. The real request logger (pino) is passed through UNTOUCHED: its methods only work when called on the logger
 * itself, so copying them onto another object (a spread) breaks the first log call with "this[writeSym] is not a function". Without one, a silent stand-in.
 */
export function usableLogger(log?: any): { info: (...a: any[]) => void; warn: (...a: any[]) => void; error: (...a: any[]) => void } {
    if (log && typeof log.info === "function" && typeof log.warn === "function" && typeof log.error === "function") return log;
    return { info() {}, warn() {}, error() {} };
}

export interface SaveListInput { name: string; fund_ids: string[]; linkedin_account_id?: string | null; decision_makers_only?: boolean }

export async function saveFundsAsList(ctx: CrmContext, input: SaveListInput, log?: any) {
    requireWrite(ctx);
    const name = String(input.name ?? "").trim().slice(0, 255);
    if (!name) throw badRequest("Give the list a name");
    const fundIds = [...new Set((Array.isArray(input.fund_ids) ? input.fund_ids : []).map(String))].slice(0, MAX_FUNDS);
    if (!fundIds.length) throw badRequest("Choose at least one fund");
    const marks = fundIds.map(() => "?").join(",");
    if (input.linkedin_account_id) {
        const acc = await queryOne<any>("SELECT id FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? AND workspace_id = ?) LIMIT 1", [input.linkedin_account_id, ctx.workspaceId]);
        if (!acc) throw notFound("LinkedIn account");
    }

    const funds = await query<any>(`SELECT id, name, hq_city FROM vc_funds WHERE id IN (${marks})`, fundIds);
    if (!funds.length) throw badRequest("None of those funds exist");
    const byFund = new Map(funds.map((f: any) => [String(f.id), f]));
    const people = await query<any>(
        `SELECT * FROM vc_fund_people WHERE fund_id IN (${marks}) AND ${confirmedSql()} ${input.decision_makers_only === false ? "" : "AND decision_maker = 1"} ORDER BY fund_id, name`,
        [...byFund.keys()],
    );
    const withProfile = people.filter((p: any) => p.profile_id && p.linkedin_url);
    const withoutProfile = people.filter((p: any) => !(p.profile_id && p.linkedin_url));
    if (!withProfile.length) {
        throw badRequest(
            people.length
                ? "None of the people at these funds has a LinkedIn profile on file yet, so there is nobody to add. They are listed on each fund's page."
                : "These funds have no people on file yet, so there is nobody to add.",
            { funds: funds.length, people_without_linkedin: withoutProfile.length },
        );
    }

    const sheet = await insertLeadSheet(ctx.workspaceId, { name, source_type: FUND_LIST_SOURCE, linkedin_account_id: input.linkedin_account_id || undefined });
    const rows = withProfile.map((p: any) => {
        const fund = byFund.get(String(p.fund_id));
        return {
            profile_url: String(p.linkedin_url),
            name: String(p.name),
            headline: `${p.title || "Investor"} at ${fund?.name ?? "a fund"}`,
            company: String(fund?.name ?? ""),
            location: String(fund?.hq_city ?? ""),
            // the CSV importer maps this column to the lead's email
            email: String(p.email ?? ""),
        };
    });
    const result: any = await importCsvLeads(null, { lead_sheet_id: sheet.id, rows }, usableLogger(log));
    if (!result?.success && !result?.created_count) {
        await execute("DELETE FROM lead_sheets WHERE id = ? AND workspace_id = ?", [sheet.id, ctx.workspaceId]); // no half-made empty list
        throw badRequest(result?.error || "Could not add these people to the list");
    }

    // remember which fund and which person each lead came from
    const leads = await query<any>("SELECT id, profile_id FROM leads WHERE lead_sheet_id = ? AND workspace_id = ?", [sheet.id, ctx.workspaceId]);
    const leadByProfile = new Map(leads.map((l: any) => [String(l.profile_id).toLowerCase(), String(l.id)]));
    let linked = 0;
    for (const p of withProfile) {
        const leadId = leadByProfile.get(String(p.profile_id).toLowerCase());
        if (!leadId) continue;
        const res: any = await execute(
            `INSERT IGNORE INTO fundraising_targets (id, workspace_id, lead_id, fund_id, fund_person_id, lead_sheet_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [randomUUID(), ctx.workspaceId, leadId, p.fund_id, p.id, sheet.id, ctx.userId],
        );
        if (!res || res.affectedRows === undefined || res.affectedRows > 0) linked++;
    }
    return {
        lead_sheet_id: sheet.id,
        name,
        funds: funds.length,
        added: Number(result.created_count ?? 0),
        // people the list already had (the same person at two of the funds): the importer keeps one lead per profile
        duplicates: Math.max(withProfile.length - Number(result.created_count ?? 0), 0),
        linked,
        without_linkedin: withoutProfile.map((p: any) => ({ name: String(p.name), fund: String(byFund.get(String(p.fund_id))?.name ?? "") })).slice(0, 50),
        without_linkedin_total: withoutProfile.length,
    };
}
