import { randomUUID } from "node:crypto";
import { HttpError } from "../lib/errors.js";
import { query, queryOne, execute } from "@plutomis/db";
import { mapCampaignPayloadToRow } from "../lib/map-campaign-payload.js";
import { formatCampaignForLegacy } from "../lib/format-campaign.js";
import { assertCampaignPayload, CampaignValidationError, validateCampaignPayload } from "../lib/campaign-config.js";
import { AI_GOAL_REQUIRED_CODE, unchangedGoallessSteps } from "../lib/sop-follow-up.js";
import { normalizeCampaignAttachments } from "./campaign-attachments.js";
/**
 * The email account a campaign sends from must be one of THIS workspace's. The workspace guard checks LinkedIn accounts, lead sheets and
 * campaigns named in a request, but not email accounts, so a campaign could be pointed at another customer's mailbox (the cron then sends from it).
 * A missing account is refused the same way as a foreign one. On an update, the account the campaign already holds is let through unchanged
 * (the page saves every field it has, so a campaign whose old account was deleted can still be saved for any other reason).
 */
export async function assertOwnEmailAccount(workspaceId: string, payload: any, campaignId?: string): Promise<void> {
    if (!payload || typeof payload !== "object") return;
    const ids = new Set<string>();
    for (const key of ["emailAccountId", "email_account_id"]) {
        const v = payload[key];
        if (typeof v === "string" && v.length > 0) ids.add(v);
    }
    for (const id of ids) {
        const own = await queryOne("SELECT id FROM email_accounts WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspaceId]);
        if (own) continue;
        if (campaignId) {
            const stored = await queryOne("SELECT email_account_id FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [campaignId, workspaceId]);
            if (stored && stored.email_account_id === id) continue;
        }
        throw new CampaignValidationError([{ field: "emailAccountId", code: "email_account_not_found", message: "That email account was not found in this workspace." }]);
    }
}
// NOTE: mysql2 returns snake_case column names from the DB.
// CampaignRowDB must use snake_case property names to match what mysql2 actually returns.
// Do NOT use camelCase here — that was the bug.
export class CampaignService {
    _db;
    constructor(_db) {
        this._db = _db;
    }
    async createCampaign(workspaceId, payload) {
        // the same rules for every writer (the Campaigns API and Pluto): daily limit range, follow-up delays, working hours, name length
        assertCampaignPayload(payload, { creating: true });
        await assertOwnEmailAccount(workspaceId, payload);
        // attached files: live files of this workspace, allowed types, count and size (no file on a connection note)
        await normalizeCampaignAttachments(workspaceId, payload);
        const legacy = payload;
        const mapped = mapCampaignPayloadToRow(legacy);
        const messages = payload.followUpMessages?.map((msg, index) => ({
            id: randomUUID(),
            subject: msg.subject,
            body: msg.body,
            delayDays: msg.delayDays,
            stepNumber: index + 1,
            isEnabled: msg.isEnabled ?? true,
        })) || [];
        const id = randomUUID();
        const insertColumns = [
            "id",
            "workspace_id",
            "name",
            "status",
            "follow_up_messages",
            "lead_sheet_id",
            "linkedin_account_id",
            "linkedin_account_ids",
            "total_leads",
            "sent_count",
            "accepted_count",
            "source_type",
            "lead_sheet_type",
            "user_id",
            "start_date",
            "keywords",
            "selected_filters",
            "post_url",
            "sales_nav_url",
            "sales_nav_filters",
            "working_hours",
            "message_template",
            "schedule_timezone",
            "enable_ai_conversation",
            "enable_react_to_post",
            "react_delay_days",
            "react_delay_hours",
            "enable_endorse_skill",
            "endorse_delay_days",
            "endorse_delay_hours",
            "enable_withdraw_request",
            "withdraw_delay_days",
            "daily_limit",
            "ai_conversation_goal",
            "ai_conversation_max_exchanges",
            "ai_conversation_system_instructions",
            "ai_conversation_sop_document_id",
            "auto_reply_text",
            "second_reply_text",
            "second_reply_delay_days",
            "enable_ai_comment_reply",
            "ai_comment_prompt",
            "ai_comment_sop_document_id",
            "accept_incoming_requests",
            "enable_connection_request",
            "check_connection_first",
            "enable_inmail",
            "inmail_subject",
            "inmail_body",
            "inmail_message",
            "enable_email",
            "email_account_id",
            "created_by",
            "flow_settings",
            "urls",
            "import_status",
            "import_progress",
            "import_target_count",
            "import_last_error",
            "leads_at_start_of_import_job",
            "messages_sent_count",
            "profile_views_count",
            "replies_received_count",
            "automation_json",
            "search_config_json",
            "import_status_json",
            "emails_sent_count",
            "email_replies_count",
            "connection_note_attachments",
            "email_follow_up_messages",
            "created_at",
            "updated_at",
        ];
        const insertValues = [
            id,
            workspaceId,
            payload.name,
            mapped.status || "draft",
            JSON.stringify(messages),
            mapped.leadSheetId ?? null,
            mapped.linkedinAccountId ?? null,
            mapped.linkedinAccountIds ?? "[]",
            mapped.totalLeads ?? 0,
            mapped.sentCount ?? 0,
            mapped.acceptedCount ?? 0,
            mapped.sourceType ?? null,
            mapped.leadSheetType ?? null,
            mapped.userId ?? payload.userId ?? null,
            payload.startDate ? new Date(payload.startDate) : null,
            mapped.keywords ?? null,
            mapped.selectedFilters ? JSON.stringify(mapped.selectedFilters) : null,
            payload.postUrl ?? null,
            payload.salesNavUrl ?? null,
            payload.salesNavFilters ? JSON.stringify(payload.salesNavFilters) : null,
            mapped.workingHours ? JSON.stringify(mapped.workingHours) : null,
            (mapped.messageTemplate ?? payload.messageTemplate) ?? null,
            mapped.scheduleTimezone ?? payload.scheduleTimezone ?? "UTC",
            payload.enableAiConversation ? 1 : 0,
            payload.enableReactToPost ? 1 : 0,
            payload.reactDelayDays ?? null,
            payload.reactDelayHours ?? null,
            payload.enableEndorseSkill ? 1 : 0,
            payload.endorseDelayDays ?? null,
            payload.endorseDelayHours ?? null,
            payload.enableWithdrawRequest ? 1 : 0,
            payload.withdrawDelayDays ?? null,
            payload.dailyLimit ?? null,
            payload.aiConversationGoal ?? null,
            payload.aiConversationMaxExchanges ?? null,
            payload.aiConversationSystemInstructions ?? null,
            payload.aiConversationSopDocumentId ?? null,
            payload.autoReplyText ?? null,
            payload.secondReplyText ?? null,
            payload.secondReplyDelayDays ?? 2,
            payload.enableAiCommentReply ? 1 : 0,
            payload.aiCommentPrompt ?? null,
            payload.aiCommentSopDocumentId ?? null,
            payload.acceptIncomingRequests ? 1 : 0,
            payload.enableConnectionRequest ? 1 : 0,
            payload.checkConnectionFirst ? 1 : 0,
            payload.enableInmail ? 1 : 0,
            payload.inmailSubject ?? null,
            payload.inmailBody ?? null,
            payload.inmailMessage ?? null,
            payload.enableEmail ? 1 : 0,
            payload.emailAccountId ?? null,
            payload.createdBy ?? null,
            payload.flowSettings ? JSON.stringify(payload.flowSettings) : null,
            payload.urls ?? null,
            payload.importStatus ?? null,
            payload.importProgress ?? null,
            payload.importTargetCount ?? null,
            payload.importLastError ?? null,
            payload.leadsAtStartOfImportJob ?? null,
            payload.messagesSentCount ?? null,
            payload.profileViewsCount ?? null,
            payload.repliesReceivedCount ?? null,
            payload.automationJson ?? null,
            payload.searchConfigJson ?? null,
            payload.importStatusJson ?? null,
            payload.emailsSentCount ?? null,
            payload.emailRepliesCount ?? null,
            payload.connectionNoteAttachments ?? null,
            payload.emailFollowUpMessages ?? null,
            new Date(),
            new Date(),
        ];
        if (insertColumns.length !== insertValues.length) {
            throw new Error(`[campaigns] insertColumns (${insertColumns.length}) and insertValues (${insertValues.length}) length mismatch`);
        }
        const placeholders = insertColumns.map(() => "?").join(", ");
        await execute(`INSERT INTO campaigns (${insertColumns.join(", ")}) VALUES (${placeholders})`, insertValues);
        const created = await this.getCampaignById(workspaceId, id);
        if (!created) {
            throw new Error("Failed to create campaign");
        }
        return formatCampaignForLegacy(created);
    }
    async getCampaigns(workspaceId) {
        const list = await query("SELECT * FROM campaigns WHERE workspace_id = ? ORDER BY created_at", [workspaceId]);
        return list;
    }
    async getCampaignById(workspaceId, id) {
        const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspaceId]);
        return campaign ?? null;
    }
    async updateCampaign(workspaceId, id, payload) {
        // A follow-up written by AI needs a Goal. A step that was already stored without one and is sent back unchanged is let through (the page saves
        // every follow-up it holds), so an older campaign can still be saved for any other reason; changing such a step needs a goal.
        let goalExempt;
        if (validateCampaignPayload(payload).some((v) => v.code === AI_GOAL_REQUIRED_CODE)) {
            const stored = await this.getCampaignById(workspaceId, id);
            if (stored) {
                goalExempt = unchangedGoallessSteps({ linkedin: payload.followUpMessages ?? payload.follow_up_messages, email: payload.emailFollowUpMessages ?? payload.email_follow_up_messages }, { linkedin: stored.follow_up_messages, email: stored.email_follow_up_messages });
            }
        }
        assertCampaignPayload(payload, { goalExempt });
        await assertOwnEmailAccount(workspaceId, payload, id);
        await normalizeCampaignAttachments(workspaceId, payload);
        const mapped = mapCampaignPayloadToRow(payload);
        const updateData = { ...mapped };
        const p = payload;
        if (p.enable_connection_request !== undefined)
            updateData.enableConnectionRequest = p.enable_connection_request;
        if (p.enable_connectionRequest !== undefined)
            updateData.enableConnectionRequest = p.enable_connectionRequest;
        if (p.check_connection_first !== undefined)
            updateData.checkConnectionFirst = p.check_connection_first;
        if (p.checkConnectionFirst !== undefined)
            updateData.checkConnectionFirst = p.checkConnectionFirst;
        if (p.enable_inmail !== undefined)
            updateData.enableInmail = p.enable_inmail;
        if (p.enableInmail !== undefined)
            updateData.enableInmail = p.enableInmail;
        if (p.inmail_subject !== undefined)
            updateData.inmailSubject = p.inmail_subject;
        if (p.inmailSubject !== undefined)
            updateData.inmailSubject = p.inmailSubject;
        if (p.inmail_body !== undefined)
            updateData.inmailBody = p.inmail_body;
        if (p.inmailBody !== undefined)
            updateData.inmailBody = p.inmailBody;
        if (p.inmail_message !== undefined)
            updateData.inmailMessage = p.inmail_message;
        if (p.inmailMessage !== undefined)
            updateData.inmailMessage = p.inmailMessage;
        if (p.accept_incoming_requests !== undefined)
            updateData.acceptIncomingRequests = p.accept_incoming_requests;
        if (p.acceptIncomingRequests !== undefined)
            updateData.acceptIncomingRequests = p.acceptIncomingRequests;
        if (p.enable_react_to_post !== undefined)
            updateData.enableReactToPost = p.enable_react_to_post;
        if (p.enableReactToPost !== undefined)
            updateData.enableReactToPost = p.enableReactToPost;
        if (p.react_delay_days !== undefined)
            updateData.reactDelayDays = p.react_delay_days;
        if (p.reactDelayDays !== undefined)
            updateData.reactDelayDays = p.reactDelayDays;
        if (p.react_delay_hours !== undefined)
            updateData.reactDelayHours = p.react_delay_hours;
        if (p.reactDelayHours !== undefined)
            updateData.reactDelayHours = p.reactDelayHours;
        if (p.enable_endorse_skill !== undefined)
            updateData.enableEndorseSkill = p.enable_endorse_skill;
        if (p.enableEndorseSkill !== undefined)
            updateData.enableEndorseSkill = p.enableEndorseSkill;
        if (p.endorse_delay_days !== undefined)
            updateData.endorseDelayDays = p.endorse_delay_days;
        if (p.endorseDelayDays !== undefined)
            updateData.endorseDelayDays = p.endorseDelayDays;
        if (p.endorse_delay_hours !== undefined)
            updateData.endorseDelayHours = p.endorse_delay_hours;
        if (p.endorseDelayHours !== undefined)
            updateData.endorseDelayHours = p.endorseDelayHours;
        if (p.enable_withdraw_request !== undefined)
            updateData.enableWithdrawRequest = p.enable_withdraw_request;
        if (p.enableWithdrawRequest !== undefined)
            updateData.enableWithdrawRequest = p.enableWithdrawRequest;
        if (p.withdraw_delay_days !== undefined)
            updateData.withdrawDelayDays = p.withdraw_delay_days;
        if (p.withdrawDelayDays !== undefined)
            updateData.withdrawDelayDays = p.withdrawDelayDays;
        if (p.enable_email !== undefined)
            updateData.enableEmail = p.enable_email;
        if (p.enableEmail !== undefined)
            updateData.enableEmail = p.enableEmail;
        if (p.email_account_id !== undefined)
            updateData.emailAccountId = p.email_account_id;
        if (p.emailAccountId !== undefined)
            updateData.emailAccountId = p.emailAccountId;
        if (p.flow_settings !== undefined)
            updateData.flowSettings = p.flow_settings;
        if (p.flowSettings !== undefined)
            updateData.flowSettings = p.flowSettings;
        if (payload.name !== undefined)
            updateData.name = payload.name;
        if (payload.userId !== undefined)
            updateData.userId = payload.userId;
        if (payload.startDate !== undefined) {
            updateData.startDate = payload.startDate ? new Date(payload.startDate) : null;
        }
        if (payload.flowSettings !== undefined)
            updateData.flowSettings = payload.flowSettings;
        if (payload.postUrl !== undefined)
            updateData.postUrl = payload.postUrl;
        if (payload.salesNavUrl !== undefined)
            updateData.salesNavUrl = payload.salesNavUrl;
        if (payload.salesNavFilters !== undefined)
            updateData.salesNavFilters = payload.salesNavFilters;
        if (payload.urls !== undefined)
            updateData.urls = payload.urls;
        if (payload.enableAiConversation !== undefined) {
            updateData.enableAiConversation = payload.enableAiConversation;
        }
        if (payload.enableReactToPost !== undefined)
            updateData.enableReactToPost = payload.enableReactToPost;
        if (payload.reactDelayDays !== undefined)
            updateData.reactDelayDays = payload.reactDelayDays;
        if (payload.reactDelayHours !== undefined)
            updateData.reactDelayHours = payload.reactDelayHours;
        if (payload.enableEndorseSkill !== undefined)
            updateData.enableEndorseSkill = payload.enableEndorseSkill;
        if (payload.endorseDelayDays !== undefined)
            updateData.endorseDelayDays = payload.endorseDelayDays;
        if (payload.endorseDelayHours !== undefined)
            updateData.endorseDelayHours = payload.endorseDelayHours;
        if (payload.enableWithdrawRequest !== undefined) {
            updateData.enableWithdrawRequest = payload.enableWithdrawRequest;
        }
        if (payload.withdrawDelayDays !== undefined)
            updateData.withdrawDelayDays = payload.withdrawDelayDays;
        if (payload.dailyLimit !== undefined)
            updateData.dailyLimit = payload.dailyLimit;
        if (payload.followUpMessages !== undefined)
            updateData.followUpMessages = JSON.stringify(payload.followUpMessages);
        if (payload.messagesSentCount !== undefined)
            updateData.messagesSentCount = payload.messagesSentCount;
        if (payload.profileViewsCount !== undefined)
            updateData.profileViewsCount = payload.profileViewsCount;
        if (payload.repliesReceivedCount !== undefined) {
            updateData.repliesReceivedCount = payload.repliesReceivedCount;
        }
        if (payload.leadSheetType !== undefined)
            updateData.leadSheetType = payload.leadSheetType;
        if (payload.aiConversationGoal !== undefined)
            updateData.aiConversationGoal = payload.aiConversationGoal;
        if (payload.aiConversationMaxExchanges !== undefined) {
            updateData.aiConversationMaxExchanges = payload.aiConversationMaxExchanges;
        }
        if (payload.aiConversationSystemInstructions !== undefined) {
            updateData.aiConversationSystemInstructions = payload.aiConversationSystemInstructions;
        }
        if (payload.aiConversationSopDocumentId !== undefined) {
            updateData.aiConversationSopDocumentId = payload.aiConversationSopDocumentId;
        }
        if (payload.importStatus !== undefined)
            updateData.importStatus = payload.importStatus;
        if (payload.importProgress !== undefined)
            updateData.importProgress = payload.importProgress;
        if (payload.importTargetCount !== undefined)
            updateData.importTargetCount = payload.importTargetCount;
        if (payload.importLastError !== undefined)
            updateData.importLastError = payload.importLastError;
        if (payload.leadsAtStartOfImportJob !== undefined) {
            updateData.leadsAtStartOfImportJob = payload.leadsAtStartOfImportJob;
        }
        if (payload.automationJson !== undefined)
            updateData.automationJson = payload.automationJson;
        if (payload.searchConfigJson !== undefined)
            updateData.searchConfigJson = payload.searchConfigJson;
        if (payload.importStatusJson !== undefined)
            updateData.importStatusJson = payload.importStatusJson;
        if (payload.autoReplyText !== undefined)
            updateData.autoReplyText = payload.autoReplyText;
        if (payload.secondReplyText !== undefined)
            updateData.secondReplyText = payload.secondReplyText;
        if (payload.secondReplyDelayDays !== undefined) {
            updateData.secondReplyDelayDays = payload.secondReplyDelayDays;
        }
        if (payload.enableAiCommentReply !== undefined)
            updateData.enableAiCommentReply = payload.enableAiCommentReply;
        if (payload.aiCommentPrompt !== undefined)
            updateData.aiCommentPrompt = payload.aiCommentPrompt;
        if (payload.aiCommentSopDocumentId !== undefined) {
            updateData.aiCommentSopDocumentId = payload.aiCommentSopDocumentId;
        }
        if (payload.acceptIncomingRequests !== undefined) {
            updateData.acceptIncomingRequests = payload.acceptIncomingRequests;
        }
        if (payload.enableConnectionRequest !== undefined) {
            updateData.enableConnectionRequest = payload.enableConnectionRequest;
        }
        if (payload.checkConnectionFirst !== undefined)
            updateData.checkConnectionFirst = payload.checkConnectionFirst;
        if (payload.enableInmail !== undefined)
            updateData.enableInmail = payload.enableInmail;
        if (payload.inmailSubject !== undefined)
            updateData.inmailSubject = payload.inmailSubject;
        if (payload.inmailBody !== undefined)
            updateData.inmailBody = payload.inmailBody;
        if (payload.inmailMessage !== undefined)
            updateData.inmailMessage = payload.inmailMessage;
        if (payload.enableEmail !== undefined)
            updateData.enableEmail = payload.enableEmail;
        if (payload.emailAccountId !== undefined)
            updateData.emailAccountId = payload.emailAccountId;
        if (payload.emailsSentCount !== undefined)
            updateData.emailsSentCount = payload.emailsSentCount;
        if (payload.emailRepliesCount !== undefined)
            updateData.emailRepliesCount = payload.emailRepliesCount;
        if (payload.connectionNoteAttachments !== undefined) {
            updateData.connectionNoteAttachments = payload.connectionNoteAttachments;
        }
        if (payload.emailFollowUpMessages !== undefined) {
            updateData.emailFollowUpMessages = JSON.stringify(payload.emailFollowUpMessages);
        }
        if (payload.isActive !== undefined) {
            updateData.status = payload.isActive ? "active" : "paused";
        }
        if (payload.status !== undefined)
            updateData.status = payload.status;
        updateData.updated_at = new Date();
        const sets = [];
        const values = [];
        for (const [key, value] of Object.entries(updateData)) {
            // mysql2 rejects undefined bind params; null is how a column gets cleared.
            if (value === undefined)
                continue;
            const snakeKey = key.replace(/([A-Z])/g, "_$1").toLowerCase();
            sets.push(`${snakeKey} = ?`);
            values.push(value);
        }
        values.push(id, workspaceId);
        await execute(`UPDATE campaigns SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, values);
        const updated = await this.getCampaignById(workspaceId, id);
        if (!updated) {
            throw new HttpError(404, `Campaign not found or workspace access denied for ID: ${id}`);
        }
        return formatCampaignForLegacy(updated);
    }
    async deleteCampaign(workspaceId, id) {
        const existing = await this.getCampaignById(workspaceId, id);
        if (!existing)
            return false;
        await execute("DELETE FROM campaigns WHERE id = ? AND workspace_id = ?", [id, workspaceId]);
        return true;
    }
}
