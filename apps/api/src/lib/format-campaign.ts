function toIso(value) {
    if (!value)
        return value ?? null;
    return value instanceof Date ? value.toISOString() : String(value);
}
/**
 * linkedin_account_ids is a longtext column holding a JSON array. Return a real array: clients
 * spread it when toggling an account, and spreading the raw string produced a list of single
 * characters that was then saved back (the campaign ended up with no valid account).
 */
export function parseAccountIds(value) {
    if (Array.isArray(value))
        return value;
    if (typeof value !== "string" || !value.trim())
        return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    }
    catch {
        return [];
    }
}
/** Appwrite-era snake_case shape expected by v2 agency-site pages. */
export function formatCampaignForLegacy(campaign) {
    const createdAt = toIso(campaign.created_at);
    const updatedAt = toIso(campaign.updated_at);
    const leadSheetId = campaign.lead_sheet_id ?? null;
    // Parse stored JSON strings to objects so Fastify serializes them cleanly
    let workingHours = null;
    if (campaign.working_hours !== undefined && campaign.working_hours !== null) {
        try {
            workingHours =
                typeof campaign.working_hours === "string"
                    ? JSON.parse(campaign.working_hours)
                    : campaign.working_hours;
        }
        catch {
            workingHours = null;
        }
    }
    let flowSettings = null;
    if (campaign.flow_settings !== undefined && campaign.flow_settings !== null) {
        try {
            flowSettings =
                typeof campaign.flow_settings === "string"
                    ? JSON.parse(campaign.flow_settings)
                    : campaign.flow_settings;
        }
        catch {
            flowSettings = null;
        }
    }
    return {
        id: campaign.id,
        $id: campaign.id,
        workspace_id: campaign.workspace_id,
        lead_sheet_id: leadSheetId,
        linkedin_account_id: campaign.linkedin_account_id,
        name: campaign.name,
        status: campaign.status,
        follow_up_messages: (() => {
            if (campaign.follow_up_messages === undefined || campaign.follow_up_messages === null)
                return null;
            try {
                return typeof campaign.follow_up_messages === "string"
                    ? JSON.parse(campaign.follow_up_messages)
                    : campaign.follow_up_messages;
            }
            catch {
                return null;
            }
        })(),
        message_template: campaign.message_template,
        working_hours: workingHours,
        schedule_timezone: campaign.schedule_timezone,
        enable_ai_conversation: Boolean(campaign.enable_ai_conversation),
        created_at: createdAt,
        updated_at: updatedAt,
        $createdAt: createdAt,
        $updatedAt: updatedAt,
        total_leads: campaign.total_leads ?? 0,
        linkedin_account_ids: parseAccountIds(campaign.linkedin_account_ids),
        source_type: campaign.source_type,
        import_status: campaign.import_status,
        import_progress: campaign.import_progress,
        import_last_error: campaign.import_last_error,
        user_id: campaign.user_id,
        created_by: campaign.created_by,
        start_date: toIso(campaign.start_date),
        keywords: campaign.keywords,
        selected_filters: campaign.selected_filters,
        flow_settings: flowSettings,
        post_url: campaign.post_url,
        sales_nav_url: campaign.sales_nav_url,
        sales_nav_filters: campaign.sales_nav_filters,
        urls: campaign.urls,
        enable_react_to_post: Boolean(campaign.enable_react_to_post),
        react_delay_days: campaign.react_delay_days,
        react_delay_hours: campaign.react_delay_hours,
        enable_endorse_skill: Boolean(campaign.enable_endorse_skill),
        endorse_delay_days: campaign.endorse_delay_days,
        endorse_delay_hours: campaign.endorse_delay_hours,
        enable_withdraw_request: Boolean(campaign.enable_withdraw_request),
        withdraw_delay_days: campaign.withdraw_delay_days,
        daily_limit: campaign.daily_limit,
        sent_count: campaign.sent_count ?? 0,
        accepted_count: campaign.accepted_count ?? 0,
        messages_sent_count: campaign.messages_sent_count ?? 0,
        profile_views_count: campaign.profile_views_count ?? 0,
        replies_received_count: campaign.replies_received_count ?? 0,
        inmails_sent_count: campaign.inmails_sent_count ?? 0,
        lead_sheet_type: campaign.lead_sheet_type,
        ai_conversation_goal: campaign.ai_conversation_goal,
        ai_conversation_max_exchanges: campaign.ai_conversation_max_exchanges,
        ai_conversation_system_instructions: campaign.ai_conversation_system_instructions,
        ai_conversation_sop_document_id: campaign.ai_conversation_sop_document_id,
        automation_json: campaign.automation_json,
        search_config_json: campaign.search_config_json,
        import_status_json: campaign.import_status_json,
        auto_reply_text: campaign.auto_reply_text,
        second_reply_text: campaign.second_reply_text,
        second_reply_delay_days: campaign.second_reply_delay_days,
        enable_ai_comment_reply: Boolean(campaign.enable_ai_comment_reply),
        ai_comment_prompt: campaign.ai_comment_prompt,
        ai_comment_sop_document_id: campaign.ai_comment_sop_document_id,
        accept_incoming_requests: Boolean(campaign.accept_incoming_requests),
        enable_connection_request: Boolean(campaign.enable_connection_request),
        check_connection_first: Boolean(campaign.check_connection_first),
        enable_inmail: Boolean(campaign.enable_inmail),
        inmail_subject: campaign.inmail_subject,
        inmail_body: campaign.inmail_body,
        inmail_message: campaign.inmail_message,
        enable_email: Boolean(campaign.enable_email),
        email_account_id: campaign.email_account_id,
        emails_sent_count: campaign.emails_sent_count ?? 0,
        email_replies_count: campaign.email_replies_count ?? 0,
        connection_note_attachments: campaign.connection_note_attachments,
        email_follow_up_messages: (() => {
            if (campaign.email_follow_up_messages === undefined || campaign.email_follow_up_messages === null)
                return null;
            try {
                return typeof campaign.email_follow_up_messages === "string"
                    ? JSON.parse(campaign.email_follow_up_messages)
                    : campaign.email_follow_up_messages;
            }
            catch {
                return null;
            }
        })(),
        import_target_count: campaign.import_target_count,
        leads_at_start_of_import_job: campaign.leads_at_start_of_import_job,
    };
}
