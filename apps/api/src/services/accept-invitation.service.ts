import { queryOne, execute } from "@plutomis/db";
import { getUnipileConfig } from "../lib/unipile.js";
import { incrementCampaignMetric } from "./increment-campaign-metric.service.js";
import { recordLeadStage } from "./funnel/stage-events.js";
import { LinkedInServiceError } from "../lib/provider-errors.js";
export async function acceptInvitation(_db, input, log) {
    const { lead_id, action, campaign_id: passedCampaignId } = input;
    const lead = await queryOne("SELECT * FROM leads WHERE id = ?", [lead_id]);
    if (!lead) {
        return { success: false, error: `Lead not found: ${lead_id}` };
    }
    if (lead.status === "accepted" || lead.status === "declined") {
        return {
            success: false,
            error: `Invitation already processed. Current status: ${lead.status}`,
        };
    }
    if (!lead.invitation_id) {
        return { success: false, error: "Lead does not have an invitation_id" };
    }
    if (!lead.invitation_shared_secret) {
        return { success: false, error: "Lead does not have invitation_shared_secret" };
    }
    let leadSheetId = lead.lead_sheet_id;
    if (!leadSheetId && lead.campaign_id) {
        const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ?", [lead.campaign_id]);
        leadSheetId = campaign?.lead_sheet_id ?? null;
    }
    if (!leadSheetId) {
        return { success: false, error: "No lead_sheet_id found" };
    }
    const leadSheet = await queryOne("SELECT * FROM lead_sheets WHERE id = ?", [leadSheetId]);
    if (!leadSheet) {
        return { success: false, error: `Lead sheet not found: ${leadSheetId}` };
    }
    if (!leadSheet.linkedin_account_id) {
        return { success: false, error: "Lead sheet does not have a linked LinkedIn account" };
    }
    // Fallback: incoming-invitation leads are imported with campaign_id=null.
    // Resolve campaign from lead_sheet so metric/accepted_count increments fire.
    if (!lead.campaign_id && !passedCampaignId) {
        const matchedCampaign = await queryOne("SELECT id FROM campaigns WHERE lead_sheet_id = ? AND status = 'active' LIMIT 1", [leadSheetId]);
        if (matchedCampaign) {
            lead.campaign_id = matchedCampaign.id;
        }
    }
    const linkedInAccount = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)", [leadSheet.linkedin_account_id]);
    if (!linkedInAccount) {
        return { success: false, error: `LinkedIn account not found: ${leadSheet.linkedin_account_id}` };
    }
    // Prefer the Unipile-hosted account_id over the DB UUID — passing the UUID
    // would 404 on Unipile. If the row has no Unipile id, fail loudly instead
    // of silently sending the DB UUID.
    const accountId = linkedInAccount.account_id;
    if (!accountId) {
        return { success: false, error: "This LinkedIn account is not fully connected. Reconnect it and try again." };
    }
    const { apiUrl, apiKey } = getUnipileConfig();
    log.info({ lead_id, action, invitation_id: lead.invitation_id }, `[ACCEPT_INVITATION] ${action === "accept" ? "Accepting" : "Declining"} invitation`);
    const resolvedCampaignId = passedCampaignId || lead.campaign_id;
    if (lead.profile_id) {
        try {
            const profileUrl = `${apiUrl}/api/v1/users/${lead.profile_id}?linkedin_sections=experience&linkedin_sections=education&linkedin_sections=skills&linkedin_sections=about&account_id=${accountId}`;
            const profileResponse = await fetch(profileUrl, {
                method: "GET",
                headers: { accept: "application/json", "X-API-KEY": apiKey },
            });
            if (profileResponse.ok) {
                const profileData = await profileResponse.json();
                log.info({ name: `${profileData.first_name} ${profileData.last_name}` }, "[ACCEPT_INVITATION] Profile viewed");
                let current_company = null;
                let occupation = null;
                let skills = [];
                const workExp = profileData.work_experience;
                if (workExp && Array.isArray(workExp) && workExp.length > 0) {
                    const currentPosition = workExp.find((exp) => !exp.end) || workExp[0];
                    if (currentPosition) {
                        current_company = currentPosition.company;
                        occupation = currentPosition.position;
                    }
                }
                const skillsData = profileData.skills;
                if (skillsData && Array.isArray(skillsData)) {
                    skills = skillsData.map((s) => ({
                        name: s.name,
                        endorsement_count: s.endorsement_count || 0,
                        endorsement_id: s.endorsement_id,
                        endorsed: s.endorsed || false,
                    }));
                }
                const enrichmentFields = ["profile_viewed_date = COALESCE(profile_viewed_date, ?)"];
                const enrichmentValues: any[] = [new Date()]; // a Date, not an ISO string: strict MariaDB refuses "...T...Z" in a DATETIME
                if (profileData.headline || lead.headline) {
                    enrichmentFields.push("headline = ?");
                    enrichmentValues.push((profileData.headline || lead.headline));
                }
                if (profileData.location || lead.location) {
                    enrichmentFields.push("location = ?");
                    enrichmentValues.push((profileData.location || lead.location));
                }
                if (current_company) {
                    enrichmentFields.push("current_company = ?");
                    enrichmentValues.push(current_company);
                }
                if (occupation) {
                    enrichmentFields.push("occupation = ?");
                    enrichmentValues.push(occupation);
                }
                if (skills.length > 0) {
                    enrichmentFields.push("skills = ?");
                    enrichmentValues.push(JSON.stringify(skills));
                }
                if (profileData.profile_picture_url && !lead.profile_picture_url) {
                    enrichmentFields.push("profile_picture_url = ?");
                    enrichmentValues.push(profileData.profile_picture_url);
                }
                enrichmentValues.push(lead_id);
                await execute(`UPDATE leads SET ${enrichmentFields.join(", ")} WHERE id = ?`, enrichmentValues);
                log.info("[ACCEPT_INVITATION] Lead enriched with profile data");
                if (resolvedCampaignId) {
                    try {
                        await incrementCampaignMetric(_db, {
                            campaign_id: resolvedCampaignId,
                            metric_name: "profile_views",
                            increment_by: 1,
                        });
                        log.info({ campaign_id: resolvedCampaignId }, "[ACCEPT_INVITATION] Incremented profile_views metric");
                    }
                    catch (metricError) {
                        log.warn({ error: metricError.message }, "[ACCEPT_INVITATION] Failed to increment profile_views metric");
                    }
                }
            }
        }
        catch (viewError) {
            log.warn({ error: viewError.message }, "[ACCEPT_INVITATION] Profile view failed - continuing");
        }
    }
    const unipileUrl = `${apiUrl}/api/v1/users/invite/received/${lead.invitation_id}`;
    const response = await fetch(unipileUrl, {
        method: "POST",
        headers: {
            accept: "application/json",
            "content-type": "application/json",
            "X-API-KEY": apiKey,
        },
        body: JSON.stringify({
            provider: "LINKEDIN",
            account_id: accountId,
            shared_secret: lead.invitation_shared_secret,
            action: action,
        }),
    });
    if (!response.ok) {
        const errorText = await response.text();
        log.error({ status: response.status, error: errorText }, "[ACCEPT_INVITATION] Unipile API error");
        throw new LinkedInServiceError(response.status, errorText);
    }
    const result = await response.json();
    log.info({ result }, "[ACCEPT_INVITATION] Success");
    const now = new Date();
    const newStatus = action === "accept" ? "accepted" : "declined";
    if (action === "accept") {
        const updateFields = ["status = ?", "accepted_date = ?", "connection_status = ?", "process_step = ?", "scheduled_for = ?"];
        const updateValues = [
            newStatus,
            // Dates, not ISO strings: strict MariaDB refused "2026-11-16T19:36:52.884Z" here, so the invitation was accepted on LinkedIn and the lead
            // never moved on (no incoming invitation had ever been recorded as accepted)
            now,
            "connected",
            "follow_up_message",
            now,
            lead_id,
        ];
        await execute(`UPDATE leads SET ${updateFields.join(", ")} WHERE id = ?`, updateValues);
        log.info({ lead_id }, "[ACCEPT_INVITATION] Lead updated to accepted");
        await recordLeadStage({ leadId: lead_id, stage: "accepted", occurredAt: now, stepRef: "incoming" }, log);
        if (resolvedCampaignId) {
            try {
                await incrementCampaignMetric(_db, {
                    campaign_id: resolvedCampaignId,
                    metric_name: "accepted",
                    increment_by: 1,
                });
                log.info({ campaign_id: resolvedCampaignId }, "[ACCEPT_INVITATION] Incremented accepted metric");
                // NOT a second `accepted_count + 1` here: incrementCampaignMetric already bumps
                // campaigns.accepted_count, so a direct update counted every acceptance twice.
            }
            catch (metricError) {
                log.warn({ error: metricError.message }, "[ACCEPT_INVITATION] Failed to increment accepted metric");
            }
        }
    }
    else {
        const updateFields = ["status = ?"];
        const updateValues = [
            newStatus,
            lead_id,
        ];
        await execute(`UPDATE leads SET ${updateFields.join(", ")} WHERE id = ?`, updateValues);
        log.info({ lead_id }, "[ACCEPT_INVITATION] Lead updated to declined");
    }
    return {
        success: true,
        action,
        invitation_id: lead.invitation_id,
        lead_id,
        lead_status: newStatus,
        unipile_response: result,
    };
}
