/**
 * "Save these people as a list": the contacts the person chose for a job become the leads of a new list (source "career"), so they can be reached with
 * the outreach engine every customer uses: a campaign with its connection note, follow-ups, daily caps, working hours and message checks. The import
 * itself is the CSV importer's (same duplicate rules, same lead rows), exactly like the Funding suite's "save as list". Nothing is sent: a person
 * creates and starts the campaign on the list as usual.
 */
import { execute } from "@plutomis/db";
import { importCsvLeads } from "../import-csv-leads.service.js";
import { insertLeadSheet } from "../lead-sheets.service.js";
import { usableLogger } from "../fundraising/save-list.service.js";
import { badRequest, requireWrite, type CrmContext } from "../crm/common.js";
import { appRow, listContacts, markContactsListed } from "./store.js";
import type { CareerAccount } from "./linkedin.js";

export const CAREER_LIST_SOURCE = "career";

export async function saveContactsAsList(ctx: CrmContext, appId: string, input: { contact_ids: string[]; name?: string | null }, account: CareerAccount | null, log?: any) {
    requireWrite(ctx);
    const app = await appRow(ctx, appId);
    const wanted = new Set(input.contact_ids.map(String));
    const contacts = (await listContacts(ctx, appId)).filter((c) => wanted.has(c.id));
    if (!contacts.length) throw badRequest("Choose at least one person");
    const withProfile = contacts.filter((c) => !!c.profile_url);
    if (!withProfile.length) throw badRequest("None of these people has a LinkedIn profile link, so there is nobody to add");
    const name = (input.name?.trim() || `${app.company_name || "Company"}: ${app.title}`).slice(0, 255);
    // the list is sent from the person's own LinkedIn account by default (they can change it on the list or the campaign)
    const sheet = await insertLeadSheet(ctx.workspaceId, { name, source_type: CAREER_LIST_SOURCE, linkedin_account_id: account?.id || undefined });
    const rows = withProfile.map((c) => ({ profile_url: String(c.profile_url), name: c.name, headline: c.headline ?? "", company: String(app.company_name ?? ""), location: "" }));
    const result: any = await importCsvLeads(null, { lead_sheet_id: sheet.id, rows }, usableLogger(log));
    if (!result?.success && !result?.created_count) {
        await execute("DELETE FROM lead_sheets WHERE id = ? AND workspace_id = ?", [sheet.id, ctx.workspaceId]); // no half-made empty list
        throw badRequest(result?.error || "Could not add these people to a list");
    }
    await markContactsListed(ctx, withProfile.map((c) => c.id), sheet.id);
    return { lead_sheet_id: String(sheet.id), name, added: Number(result.created_count ?? 0), without_profile: contacts.length - withProfile.length };
}
