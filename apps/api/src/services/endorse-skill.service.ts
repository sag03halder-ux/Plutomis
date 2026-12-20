import { execute, queryOne } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { ignoredLeadSkip, isIgnoredLead } from "../lib/lead-ignore.js";
import { parseJsonStringArray } from "../lib/db-parsers.js";
import { incrementCampaignMetric } from "./increment-campaign-metric.service.js";
import { plainLinkedInMessage } from "../lib/provider-errors.js";
export async function endorseSkill(_db, input, log) {
    const { lead_id, profile_id, account_id, skill_name } = input;
    if (!lead_id) {
        return { success: false, error: "lead_id is required to endorse skill (skill data needed from lead)" };
    }
    const lead = await queryOne("SELECT * FROM leads WHERE id = ?", [lead_id]);
    if (!lead) {
        return { success: false, error: "Lead not found" };
    }
    if (isIgnoredLead(lead))
        return ignoredLeadSkip(lead_id);
    if (!lead.profile_id) {
        return { success: false, error: "Profile ID not found for lead" };
    }
    let leadSheetId = lead.lead_sheet_id;
    let campaignId = lead.campaign_id;
    if (!leadSheetId && lead.campaign_id) {
        const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ?", [lead.campaign_id]);
        leadSheetId = campaign?.lead_sheet_id ?? null;
        campaignId = campaign?.id ?? null;
    }
    if (!leadSheetId && !campaignId) {
        return { success: false, error: "Campaign not found" };
    }
    let linkedinAccountIdToUse = null;
    let unipileAccountIdToUse = null;
    if (leadSheetId) {
        const leadSheet = await queryOne("SELECT * FROM lead_sheets WHERE id = ?", [leadSheetId]);
        // A sheet with no account of its own is normal when the campaign binds accounts
        // through campaigns.linkedin_account_ids, so fall through to the campaign lookup.
        if (leadSheet?.linkedin_account_id) {
            const linkedInAccount = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)", [leadSheet.linkedin_account_id]);
            if (!linkedInAccount) {
                return { success: false, error: "LinkedIn account not found" };
            }
            linkedinAccountIdToUse = linkedInAccount.id;
            unipileAccountIdToUse = linkedInAccount.account_id;
        }
    }
    // No account on the sheet: use the account the lead is assigned to. On a multi-account
    // campaign that is the one whose connection to this lead exists, so it has to win over
    // "first account on the campaign".
    if (!linkedinAccountIdToUse && lead.assigned_account_id) {
        const assignedAccount = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)", [lead.assigned_account_id]);
        if (assignedAccount) {
            linkedinAccountIdToUse = assignedAccount.id;
            unipileAccountIdToUse = assignedAccount.account_id ?? null;
        }
    }
    if (!linkedinAccountIdToUse && campaignId) {
        const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ?", [campaignId]);
        if (campaign?.linkedin_account_id) {
            linkedinAccountIdToUse = campaign.linkedin_account_id;
            const linkedInAccount = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)", [campaign.linkedin_account_id]);
            unipileAccountIdToUse = linkedInAccount?.account_id ?? null;
        }
        else {
            // linkedin_account_ids is a JSON string (or empty/malformed); parseJsonStringArray
            // returns [] instead of throwing.
            const accountIds = parseJsonStringArray(campaign?.linkedin_account_ids);
            if (accountIds.length > 0) {
                linkedinAccountIdToUse = accountIds[0];
                const linkedInAccount = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)", [accountIds[0]]);
                unipileAccountIdToUse = linkedInAccount?.account_id ?? null;
            }
        }
    }
    if (!linkedinAccountIdToUse || !unipileAccountIdToUse) {
        return { success: false, error: "No account assigned" };
    }
    const finalProfileId = lead.profile_id;
    const finalAccountId = unipileAccountIdToUse;
    let skills = [];
    if (lead.skills) {
        try {
            skills = typeof lead.skills === "string" ? JSON.parse(lead.skills) : lead.skills;
        }
        catch (e) {
            log.warn({ error: e }, "[ENDORSE] Failed to parse skills");
        }
    }
    if (skills.length === 0) {
        return { success: false, error: "No skills found for this lead" };
    }
    let skillToEndorse = skills[0];
    if (skill_name) {
        skillToEndorse =
            skills.find((s) => s.name === skill_name || s.name?.toLowerCase() === skill_name.toLowerCase()) || skills[0];
    }
    if (!skillToEndorse?.endorsement_id) {
        return { success: false, error: "No endorsement ID found for skill" };
    }
    const { apiKey, apiUrl } = getUnipileConfig();
    const endorsePayload = {
        account_id: finalAccountId,
        profile_id: finalProfileId,
        skill_endorsement_id: Number(skillToEndorse.endorsement_id),
    };
    const response = await fetch(`${apiUrl}/api/v1/linkedin/profile/endorse`, {
        method: "POST",
        headers: {
            accept: "application/json",
            "content-type": "application/json",
            "X-API-KEY": apiKey,
        },
        body: JSON.stringify(endorsePayload),
    });
    if (!response.ok) {
        const errorText = await response.text();
        log?.error?.({ status: response.status, detail: errorText.slice(0, 2000) }, "[ENDORSE] LinkedIn refused the endorsement");
        return { success: false, error: plainLinkedInMessage(response.status) };
    }
    const result = await response.json();
    const now = new Date();
    // leads tracks the owning account in assigned_account_id (there is no linkedin_account_id
    // column); an existing assignment is kept.
    await execute("UPDATE leads SET skill_endorsed = ?, assigned_account_id = COALESCE(assigned_account_id, ?), process_step = ?, automation_completed = ?, updated_at = ? WHERE id = ?", [true, linkedinAccountIdToUse, "completed", true, now, lead_id]);
    if (campaignId && linkedinAccountIdToUse) {
        await incrementCampaignMetric(_db, {
            campaign_id: campaignId,
            metric_name: "skills_endorsed",
            account_id: linkedinAccountIdToUse,
        }, log);
    }
    log.info({ lead_id, skill: skillToEndorse.name }, "[ENDORSE] Skill endorsed successfully");
    return {
        success: true,
        message: `Successfully endorsed skill: ${skillToEndorse.name}`,
        endorsed_skill: skillToEndorse.name,
        result,
    };
}
