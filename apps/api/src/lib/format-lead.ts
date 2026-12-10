function parseJsonList(value) {
    if (!value || typeof value !== "string")
        return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    }
    catch {
        return [];
    }
}
function toIso(value) {
    if (!value)
        return null;
    return value instanceof Date ? value.toISOString() : String(value);
}
function parseJsonField(value) {
    if (value === undefined || value === null || value === "")
        return null;
    if (typeof value === "string") {
        try {
            return JSON.parse(value);
        }
        catch {
            return value;
        }
    }
    return value;
}
/** Appwrite-era snake_case shape expected by v2 agency-site pages. */
export function formatLeadForLegacy(lead) {
    const createdAt = toIso(lead.created_at);
    const updatedAt = toIso(lead.updated_at);
    return {
        id: lead.id,
        $id: lead.id,
        workspace_id: lead.workspace_id,
        campaign_id: lead.campaign_id,
        lead_sheet_id: lead.lead_sheet_id,
        profile_id: lead.profile_id,
        invitation_id: lead.invitation_id,
        invitation_shared_secret: lead.invitation_shared_secret,
        name: lead.name,
        first_name: lead.first_name,
        last_name: lead.last_name,
        member_urn: lead.member_urn,
        profile_url: lead.profile_url,
        profile_picture_url: lead.profile_picture_url,
        location: lead.location,
        headline: lead.headline,
        occupation: lead.occupation,
        current_company: lead.current_company,
        time_at_current_company: lead.time_at_current_company,
        shared_connections_count: lead.shared_connections_count ?? 0,
        email: lead.email,
        // what LinkedIn gave us besides the single `email` above (see view-profile and lib/profile-contact.ts)
        email_source: lead.email_source ?? null,
        contact_emails: parseJsonField(lead.contact_emails) ?? [],
        active_roles: parseJsonField(lead.active_roles) ?? [],
        secondary_websites: lead.secondary_websites ?? null,
        company_id: lead.company_id ?? null,
        company_website: lead.company_website ?? null,
        primary_domain: lead.primary_domain ?? null,
        primary_domain_source: lead.primary_domain_source ?? null,
        company_headcount: lead.company_headcount ?? null,
        company_industry: lead.company_industry ?? null,
        company_revenue_label: lead.company_revenue_label ?? null,
        company_revenue_source: lead.company_revenue_source ?? null,
        signal_summary: lead.signal_summary ?? null,
        signal_job_title: lead.signal_job_title ?? null,
        signal_job_url: lead.signal_job_url ?? null,
        daily_batch_date: lead.daily_batch_date ?? null,
        company_technologies: parseJsonList(lead.company_technologies),
        intent_signals: parseJsonList(lead.intent_signals),
        intent_level: lead.intent_level ?? null,
        company_evidence: parseJsonList(lead.company_evidence),
        industry: lead.industry,
        experience: parseJsonField(lead.experience),
        skills: parseJsonField(lead.skills),
        education: parseJsonField(lead.education),
        status: lead.status ?? "pending",
        profile_viewed_date: toIso(lead.profile_viewed_date),
        is_open_profile: Boolean(lead.is_open_profile),
        sent_date: toIso(lead.sent_date),
        response_date: toIso(lead.response_date),
        accepted_date: toIso(lead.accepted_date),
        last_follow_up_date: toIso(lead.last_follow_up_date),
        sent_follow_up_indexes: parseJsonField(lead.sent_follow_up_indexes) ?? [],
        email_follow_up_indexes: lead.email_follow_up_indexes,
        follow_up_log: lead.follow_up_log,
        withdraw_after_days: lead.withdraw_after_days,
        chat_id: lead.chat_id,
        has_connection_note: Boolean(lead.has_connection_note),
        skill_endorsed: Boolean(lead.skill_endorsed),
        post_reacted: Boolean(lead.post_reacted),
        process_step: lead.process_step,
        automation_completed: Boolean(lead.automation_completed),
        flow_execution_state: parseJsonField(lead.flow_execution_state),
        conversation_state: lead.conversation_state,
        notes: lead.notes,
        connection_status: lead.connection_status,
        scheduled_for: toIso(lead.scheduled_for),
        error_message: lead.error_message,
        comment_id: lead.comment_id,
        second_reply_sent: Boolean(lead.second_reply_sent),
        workflow_id: lead.workflow_id,
        workflow_run_id: lead.workflow_run_id,
        last_node_executed: lead.last_node_executed,
        current_node_id: lead.current_node_id,
        node_delay_until: toIso(lead.node_delay_until),
        assigned_account_id: lead.assigned_account_id,
        assigned_at: toIso(lead.assigned_at),
        reassigned_at: toIso(lead.reassigned_at),
        reassigned_from_account_id: lead.reassigned_from_account_id,
        inbox_type: lead.inbox_type,
        inmail_sent_date: toIso(lead.inmail_sent_date),
        inmail_message_id: lead.inmail_message_id,
        email_account_id: lead.email_account_id,
        email_thread_id: lead.email_thread_id,
        last_email_at: toIso(lead.last_email_at),
        email_reply_count: lead.email_reply_count ?? 0,
        priority_tier: lead.priority_tier,
        last_engagement_at: toIso(lead.last_engagement_at),
        engagement_count: lead.engagement_count ?? 0,
        open_count: lead.open_count ?? 0,
        reply_count: lead.reply_count ?? 0,
        needs_ml_analysis: Boolean(lead.needs_ml_analysis),
        ml_analysis_queued_at: toIso(lead.ml_analysis_queued_at),
        last_analysis_at: toIso(lead.last_analysis_at),
        analysis_status: lead.analysis_status,
        analysis_error: lead.analysis_error,
        win_probability: lead.win_probability,
        ml_analysis_version: lead.ml_analysis_version,
        created_at: createdAt,
        updated_at: updatedAt,
        $createdAt: createdAt,
        $updatedAt: updatedAt,
    };
}
