import { query, queryOne, execute } from "@plutomis/db";
import { LEAD_STATUS, PROCESS_STEP } from "@plutomis/shared-constants";
import { getDailyMetric, effectiveDaily } from "../lib/daily-metrics.js";
import { fetchLinkedInProfile } from "../lib/unipile.js";
import { incrementCampaignMetric } from "./increment-campaign-metric.service.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { activeRoles, candidateCompanyHosts, extractCreatorWebsite, extractListedWebsites, extractProfileEmails, pickBestEmail, rankDomains } from "../lib/profile-contact.js";
import { getCompanyWebsite } from "./linkedin-company.service.js";

/**
 * Resolve the campaigns that should receive metric ticks for a given lead.
 *
 * Authoritative source is `lead.lead_sheet_id` — every active campaign whose
 * `lead_sheet_id` matches becomes a target. `lead.campaign_id` is checked
 * last as a fallback (it's set later by `cron-initialize-leads`, so a freshly
 * imported lead that gets viewed before initialization has `campaign_id = NULL`
 * but `lead_sheet_id` set; resolving only via `lead.campaign_id` undercounts
 * those views).
 */
async function resolveCampaignsForLead(lead) {
    const ids = new Set();
    if (lead.lead_sheet_id) {
        const rows = await query(
            "SELECT id FROM campaigns WHERE lead_sheet_id = ? AND status IN ('active', 'paused')",
            [lead.lead_sheet_id],
        );
        for (const r of rows) ids.add(r.id);
    }
    if (lead.campaign_id) ids.add(lead.campaign_id);
    return Array.from(ids);
}

import { ignoredLeadSkip, isIgnoredLead } from "../lib/lead-ignore.js";
import { recordLeadStage } from "./funnel/stage-events.js";
export async function viewProfile(_db, input, log) {
    const { lead_id, profile_id, account_id, campaign_id, post_connection_view, workspace_id } = input;
    const lead = await queryOne("SELECT * FROM leads WHERE id = ?", [lead_id]);
    if (!lead) {
        return { success: false, error: "Lead not found", lead_id };
    }
    if (isIgnoredLead(lead))
        return ignoredLeadSkip(lead_id);
    if (!post_connection_view && lead.status !== LEAD_STATUS.INITIALIZED) {
        return {
            success: false,
            skipped: true,
            skip_reason: `Lead status is '${lead.status}', expected 'initialized'`,
            lead_id,
        };
    }
    const { unipileAccountId, row: accountRow } = await resolveUnipileAccountId(account_id);
    if (accountRow?.id) {
        // The resolver returns only id, account_id and status, so this check used to read an undefined counter and never fired: the
        // re-view job could view 60 to 70 profiles a day on a 14-a-day account. Read the limit and the counters themselves.
        // First views and post-acceptance re-views each have their own counter under the same daily limit (weekly / 7).
        const limits = await queryOne("SELECT id, weekly_connection_limit, daily_metrics FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1", [accountRow.id]);
        const dailyLimit = effectiveDaily(limits ?? accountRow, "connection", log);
        const counter = post_connection_view ? "profiles_reviewed" : "profiles_viewed";
        if (getDailyMetric(limits?.daily_metrics, counter) >= dailyLimit) {
            return {
                success: false,
                skipped: true,
                skip_reason: post_connection_view ? "daily_profile_review_limit" : "daily_profile_view_limit",
                lead_id,
            };
        }
    }
    let profileData;
    try {
        profileData = await fetchLinkedInProfile(profile_id, unipileAccountId);
    }
    catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes("422") || /unreachable|locked/i.test(msg)) {
            await execute("UPDATE leads SET status = ?, updated_at = ? WHERE id = ?", ["unavailable", new Date(), lead_id]);
            return {
                success: false,
                skipped: true,
                skip_reason: "profile_unavailable",
                lead_id,
            };
        }
        throw e;
    }
    const classicProfileId = profileData.provider_id || profileData.id || profile_id;
    const isAlreadyConnected = profileData.is_relationship === true;
    const hasPendingInvitation = profileData.invitation?.type === "SENT" &&
        profileData.invitation?.status === "PENDING";
    // Unipile lists a connected person's emails in contact_info.emails (the old code read fields that do not exist, so it
    // saved an email for ~0 of 10 connected leads). Websites and the company id are kept for the email finder.
    const contactEmails = extractProfileEmails(profileData);
    const listedWebsites = extractListedWebsites(profileData);
    const creatorWebsite = extractCreatorWebsite(profileData);
    const profileEmail = pickBestEmail(contactEmails, { domains: candidateCompanyHosts([...listedWebsites, ...(creatorWebsite ? [creatorWebsite] : [])]) });
    const experience = profileData.work_experience ?? [];
    // FIXED: Added time_at_current_company calculation (matching v1 behavior)
    const timeAtCompany = calculateTimeAtCompany(experience);
    let status = lead.status;
    let processStep = lead.process_step;
    if (!post_connection_view) {
        if (isAlreadyConnected) {
            status = LEAD_STATUS.ACCEPTED;
            processStep = PROCESS_STEP.FOLLOW_UP_MESSAGE;
        }
        else if (hasPendingInvitation) {
            status = LEAD_STATUS.CONNECTION_SENT;
            processStep = PROCESS_STEP.WAIT_ACCEPTANCE;
        }
        else {
            status = "profile_viewed";
            processStep = PROCESS_STEP.CONNECTION_REQUEST;
        }
    }
    // profile_viewed_date keeps the FIRST view (the funnel's "Profile viewed" date); the post-connection re-view only moves last_viewed_at.
    const now = new Date();
    await execute(`UPDATE leads SET profile_id = ?, profile_url = ?, name = ?, headline = ?, current_company = ?,
     location = ?, profile_picture_url = ?, email = ?, status = ?, process_step = ?, connection_status = ?,
     profile_viewed_date = COALESCE(profile_viewed_date, ?), last_viewed_at = ?, experience = ?, skills = ?, industry = ?, is_open_profile = ?,
     time_at_current_company = ?, occupation = ?, updated_at = ? WHERE id = ?`, [
        classicProfileId,
        profileData.profile_url ?? lead.linkedin_url ?? null,
        lead.name || `${profileData.first_name || ""} ${profileData.last_name || ""}`.trim() || "Unknown",
        profileData.headline ?? lead.headline ?? null,
        profileData.company ?? lead.current_company ?? null,
        profileData.location ?? lead.location ?? null,
        profileData.profile_picture_url ?? lead.profile_picture_url ?? null,
        lead.email ?? profileEmail ?? null,
        status,
        processStep,
        "viewed",
        now,
        now,
        JSON.stringify(experience),
        JSON.stringify(profileData.skills ?? []),
        profileData.industry ?? null,
        profileData.is_open_profile === true ? 1 : 0,
        timeAtCompany,
        profileData.occupation ?? profileData.headline ?? null,
        now,
        lead_id,
    ]);
    // Funnel event (best effort, never throws): only the FIRST view counts, a post-connection re-view is not "profile viewed" again.
    if (!lead.profile_viewed_date) await recordLeadStage({ leadId: lead_id, stage: "profile_viewed", occurredAt: now }, log);
    // Contact details for the email finder. Best effort and separate from the update above: a failure here (an older database,
    // a slow company lookup) must never break the profile view. Empty values keep what an earlier view saved.
    //   primary_domain      the best domain we know: the site of the latest current role, else the domain of a business email,
    //                       else a website listed on the profile, else the creator website (primary_domain_source says which)
    //   secondary_websites  every other domain from those sources, one comma-separated string
    //   active_roles        every current role (some people hold more than one) with its company site
    // Companies of past jobs, text mentions, link hubs and social networks are never used.
    try {
        const roles = activeRoles(experience);
        const lookedUp = [];
        for (const role of roles.slice(0, 3)) {
            const site = role.company_id ? await getCompanyWebsite(role.company_id, unipileAccountId, log) : null;
            lookedUp.push({ ...role, website: site?.website ?? null, domain: site?.domain ?? null });
        }
        const rolesToStore = [...lookedUp, ...roles.slice(3).map((r) => ({ ...r, website: null, domain: null }))];
        const main = lookedUp.find((r) => r.company_id) ?? null;
        const ranked = rankDomains({
            roleDomains: [main?.domain ?? null, ...lookedUp.filter((r) => r !== main).map((r) => r.domain)],
            emails: contactEmails,
            listedWebsites,
            creatorWebsite,
        });
        const primary = ranked[0] ?? null;
        const secondary = ranked.slice(1, 21).map((d) => d.host).join(", ").slice(0, 1000) || null;
        const emailFromLinkedIn = !lead.email && !!profileEmail;
        const sameCompany = "(? IS NULL OR company_id <=> ?)";
        // The main site and the primary domain follow the company: a DIFFERENT company replaces the old values (even with "none
        // found", so a former employer's domain never stays), the SAME company keeps them if this lookup found nothing.
        // company_id is assigned last because MariaDB evaluates the assignments left to right.
        await execute(`UPDATE leads SET contact_emails = COALESCE(?, contact_emails),
         company_website = CASE WHEN ${sameCompany} THEN COALESCE(?, company_website) ELSE ? END,
         primary_domain = CASE WHEN ${sameCompany} THEN COALESCE(?, primary_domain) ELSE ? END,
         primary_domain_source = CASE WHEN ${sameCompany} THEN COALESCE(?, primary_domain_source) ELSE ? END,
         company_id = COALESCE(?, company_id),
         active_roles = COALESCE(?, active_roles), secondary_websites = COALESCE(?, secondary_websites),
         email_source = COALESCE(email_source, ?) WHERE id = ?`, [
            contactEmails.length ? JSON.stringify(contactEmails) : null,
            main?.company_id ?? null, main?.company_id ?? null, main?.website ?? null, main?.website ?? null,
            main?.company_id ?? null, main?.company_id ?? null, primary?.host ?? null, primary?.host ?? null,
            main?.company_id ?? null, main?.company_id ?? null, primary?.source ?? null, primary?.source ?? null,
            main?.company_id ?? null,
            rolesToStore.length ? JSON.stringify(rolesToStore) : null,
            secondary,
            emailFromLinkedIn ? "linkedin" : null,
            lead_id,
        ]);
    }
    catch (err) {
        log.warn({ err: err instanceof Error ? err.message : String(err), lead_id }, "viewProfile: could not save contact details");
    }
    // Found already connected: stamp accepted_date, which the follow-up timing is measured from (without it the
    // follow-up cron never picked these leads up).
    if (!post_connection_view && isAlreadyConnected) {
        await execute("UPDATE leads SET accepted_date = COALESCE(accepted_date, ?) WHERE id = ?", [now, lead_id]);
        if (!lead.accepted_date) await recordLeadStage({ leadId: lead_id, stage: "accepted", occurredAt: now, stepRef: "discovered" }, log);
    }
    // Account-level `profiles_viewed` counter is bumped via incrementCampaignMetric
    // (called by the action-view-profile worker wrapper), which atomically writes
    // all three: linkedin_accounts.daily_metrics, campaigns.X_count, campaign_metrics.daily_metrics[i].profile_views.
    // Direct bump here would double-count.
    //
    // Attribution key: lead.lead_sheet_id → list of campaigns targeting that sheet.
    // lead.campaign_id is *not* authoritative because the cron:initialize-leads stamps
    // it AFTER profile-views can run, so a freshly imported lead has lead_sheet_id but
    // no campaign_id yet. Resolving through lead_sheet_id catches both states.
    // A post-acceptance re-view counts on its own account counter (profiles_reviewed) and not as a campaign "profile view": it must
    // not use up the first views that connection requests need, and the funnel's "Profile viewed" counts first views only.
    if (post_connection_view) {
        const accId = lead.assigned_account_id ?? accountRow?.id;
        if (accId) {
            await incrementCampaignMetric(_db, { metric_name: "profile_reviews", account_id: accId }, log)
                .catch((err) => log.warn({ err, lead_id }, "Failed to increment profile_reviews metric"));
        }
    }
    const targetCampaigns = post_connection_view ? [] : await resolveCampaignsForLead(lead);
    if (targetCampaigns.length === 0 && !post_connection_view) {
        log.warn({ lead_id, lead_sheet_id: lead.lead_sheet_id, campaign_id }, "viewProfile: no active campaign targets this lead's sheet; profile_viewed counter will not tick");
    } else {
        for (const cid of targetCampaigns) {
            await incrementCampaignMetric(_db, {
                campaign_id: cid,
                metric_name: "profile_views",
                account_id: lead.assigned_account_id ?? accountRow?.id,
            }, log).catch((err) => log.warn({ err, campaign_id: cid }, "Failed to increment profile_views metric"));
            // Only the FIRST view discovers the connection. The post-connection view runs after the
            // acceptance was already counted (relation webhook / accept-invitation), so counting it
            // again made every accepted lead count twice (48 'accepted' for 27 leads).
            if (isAlreadyConnected && !post_connection_view) {
                await incrementCampaignMetric(_db, {
                    campaign_id: cid,
                    metric_name: "accepted",
                    account_id: lead.assigned_account_id ?? accountRow?.id,
                }, log).catch((err) => log.warn({ err, campaign_id: cid }, "Failed to increment accepted metric"));
            }
            // V1 parity: bump invites_sent ONLY if we discovered an untracked pending send
            // (e.g., manual send, race, or backfill where sent_date was null).
            // Normal flow: cron-send-connections → send-connection-request bumps it after a real send.
            if (!post_connection_view && hasPendingInvitation && !lead.sent_date) {
                await incrementCampaignMetric(_db, {
                    campaign_id: cid,
                    metric_name: "invites_sent",
                    account_id: lead.assigned_account_id ?? accountRow?.id,
                }, log).catch((err) => log.warn({ err, campaign_id: cid }, "Failed to increment invites_sent metric"));
            }
        }
    }
    // FIXED: Added calculateLeadScore trigger (matching v1 behavior)
    // Trigger ML scoring after updating the lead
    await triggerLeadScoreCalculation(lead_id, log);
    log.info({ lead_id, classicProfileId, status, processStep, isAlreadyConnected }, "viewProfile completed");
    return { success: true, lead_id, profile_id: classicProfileId };
}
/**
 * FIXED: Added ML scoring trigger (matching v1 behavior)
 * Triggers lead score calculation after profile update
 */
async function triggerLeadScoreCalculation(leadId, log) {
    try {
        // Set needs_ml_analysis flag - the ML service will pick this up
        await execute("UPDATE leads SET needs_ml_analysis = 1, ml_analysis_queued_at = NOW() WHERE id = ?", [leadId]);
        log.info({ leadId }, "Lead marked for ML analysis");
    }
    catch (err) {
        log.warn({ err, leadId }, "Failed to trigger lead score calculation");
    }
}
/**
 * FIXED: Added time at current company calculation (matching v1 behavior)
 */
function calculateTimeAtCompany(experience) {
    if (!experience || experience.length === 0) {
        return "";
    }
    const currentJob = experience.find((exp) => exp.is_current === true);
    if (!currentJob || !currentJob.start) {
        return "";
    }
    const startDate = currentJob.start;
    const endDate = currentJob.end;
    const startYear = startDate.year || new Date().getFullYear();
    const startMonth = startDate.month || 1;
    const endYear = endDate?.year || new Date().getFullYear();
    const endMonth = endDate?.month || new Date().getMonth() + 1;
    const startTotal = startYear * 12 + startMonth;
    const endTotal = endDate ? (endYear * 12 + endMonth) : (new Date().getFullYear() * 12 + new Date().getMonth() + 1);
    const monthsDiff = endTotal - startTotal;
    const years = Math.floor(monthsDiff / 12);
    const months = monthsDiff % 12;
    if (years === 0) {
        return `${months} months`;
    }
    else if (months === 0) {
        return `${years} year${years > 1 ? "s" : ""}`;
    }
    return `${years} year${years > 1 ? "s" : ""} ${months} months`;
}
