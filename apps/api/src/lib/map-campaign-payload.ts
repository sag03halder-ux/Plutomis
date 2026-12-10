function stringifyJsonField(value) {
    // null means "clear the column"; returning undefined here would reach mysql2 as a bind param.
    if (value === undefined)
        return undefined;
    if (value === null)
        return null;
    if (typeof value === "string")
        return value;
    return JSON.stringify(value);
}
/** Maps Appwrite-era snake_case create/update body to Drizzle campaign row fields. */
export function mapCampaignPayloadToRow(payload) {
    const row = {};
    if (payload.name !== undefined)
        row.name = String(payload.name);
    if (payload.status !== undefined)
        row.status = String(payload.status);
    const leadSheetId = payload.lead_sheet_id ?? payload.leadSheetId;
    if (leadSheetId !== undefined)
        row.leadSheetId = leadSheetId || null;
    const linkedinAccountId = payload.linkedin_account_id ?? payload.linkedinAccountId;
    if (linkedinAccountId !== undefined)
        row.linkedinAccountId = linkedinAccountId || null;
    const linkedinAccountIds = payload.linkedin_account_ids ?? payload.linkedinAccountIds;
    if (linkedinAccountIds !== undefined) {
        row.linkedinAccountIds = stringifyJsonField(linkedinAccountIds) ?? "[]";
    }
    if (payload.total_leads !== undefined || payload.totalLeads !== undefined) {
        row.totalLeads = Number(payload.total_leads ?? payload.totalLeads) || 0;
    }
    if (payload.sent_count !== undefined || payload.sentCount !== undefined) {
        row.sentCount = Number(payload.sent_count ?? payload.sentCount) || 0;
    }
    if (payload.accepted_count !== undefined || payload.acceptedCount !== undefined) {
        row.acceptedCount = Number(payload.accepted_count ?? payload.acceptedCount) || 0;
    }
    if (payload.source_type !== undefined || payload.sourceType !== undefined) {
        row.sourceType = (payload.source_type ?? payload.sourceType) || null;
    }
    if (payload.lead_sheet_type !== undefined || payload.leadSheetType !== undefined) {
        row.leadSheetType = (payload.lead_sheet_type ?? payload.leadSheetType) || null;
    }
    if (payload.user_id !== undefined || payload.userId !== undefined) {
        row.userId = (payload.user_id ?? payload.userId) || null;
    }
    if (payload.keywords !== undefined)
        row.keywords = stringifyJsonField(payload.keywords);
    if (payload.selected_filters !== undefined || payload.selectedFilters !== undefined) {
        row.selectedFilters = stringifyJsonField(payload.selected_filters ?? payload.selectedFilters);
    }
    if (payload.working_hours !== undefined || payload.workingHours !== undefined) {
        row.workingHours = stringifyJsonField(payload.working_hours ?? payload.workingHours);
    }
    if (payload.message_template !== undefined || payload.messageTemplate !== undefined) {
        row.messageTemplate = (payload.message_template ?? payload.messageTemplate) ?? null;
    }
    // The column defaults to UTC on create, so a null from the UI leaves it untouched.
    const scheduleTimezone = payload.schedule_timezone ?? payload.scheduleTimezone;
    if (scheduleTimezone !== undefined && scheduleTimezone !== null) {
        row.scheduleTimezone = scheduleTimezone;
    }
    // AI Conversation Manager — goal / max exchanges / system instructions /
    // SOP document. The SOP id is what the RAG retrieval pulls vectors for,
    // so it must persist on the campaign row immediately on upload.
    if (payload.enable_ai_conversation !== undefined || payload.enableAiConversation !== undefined) {
        row.enableAiConversation =
            (payload.enable_ai_conversation ?? payload.enableAiConversation) ? 1 : 0;
    }
    if (payload.ai_conversation_goal !== undefined || payload.aiConversationGoal !== undefined) {
        row.aiConversationGoal =
            (payload.ai_conversation_goal ?? payload.aiConversationGoal) || null;
    }
    if (payload.ai_conversation_max_exchanges !== undefined ||
        payload.aiConversationMaxExchanges !== undefined) {
        const raw = payload.ai_conversation_max_exchanges ?? payload.aiConversationMaxExchanges;
        row.aiConversationMaxExchanges = raw === null || raw === undefined ? null : Number(raw);
    }
    if (payload.ai_conversation_system_instructions !== undefined ||
        payload.aiConversationSystemInstructions !== undefined) {
        row.aiConversationSystemInstructions =
            (payload.ai_conversation_system_instructions ??
                payload.aiConversationSystemInstructions) || null;
    }
    // Accept both undefined (skip) and null (clear) for the SOP id so the
    // frontend can clear it by sending `{ aiConversationSopDocumentId: null }`.
    const sopId =
        payload.ai_conversation_sop_document_id ?? payload.aiConversationSopDocumentId;
    if (sopId !== undefined) {
        row.aiConversationSopDocumentId = sopId || null;
    }
    return row;
}
