/**
 * A LinkedIn follow-up as a draft in the Bot review queue (kind "followup"). It never sends: a person approves it in the queue, and that path runs
 * the whole gate, the audit and the capped send again. The review queue needs a lead of a campaign with a chat, so a lead without one gets no
 * LinkedIn draft (the proposal then says so and offers email or copy).
 */
import { queryOne } from "@plutomis/db";
import { auditDraft, failedMessages } from "../../../lib/bot-audit.js";
import { isSilentState } from "../../../lib/bot-states.js";
import { evaluateBotGate } from "../../bot/bot-gate.service.js";
import { insertDraft } from "../../bot/drafts.service.js";
import { readStateRow } from "../../bot/state-machine.service.js";
import { schedulingAuditContext } from "../../bot/scheduling/turn.js";
import { MeetingNotesError } from "../errors.js";

const refuse = (code: string, message: string, status = 422) => new MeetingNotesError(status, code, message);

export async function createLinkedinFollowupDraft(workspaceId: string, input: { leadId: string; text: string; bannedTopics: string[] }): Promise<{ id: string }> {
    const lead = (await queryOne(`SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1`, [input.leadId, workspaceId])) as any;
    if (!lead) throw refuse("lead_not_found", "That lead no longer exists", 404);
    const campaign = lead.campaign_id ? ((await queryOne(`SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [lead.campaign_id, workspaceId])) as any) : null;
    const chatId: string = lead.chat_id || "";
    if (!campaign || !chatId) throw refuse("no_linkedin_chat", "There is no LinkedIn conversation with this lead to put a draft in.");
    const state = await readStateRow(workspaceId, lead.id);
    if (state.state && isSilentState(state.state)) throw refuse("conversation_silent", "This conversation is closed (stop request, hand-off or takeover), so no draft was made.", 409);
    const gate = await evaluateBotGate({ workspaceId, lead, campaign, accountId: lead.assigned_account_id ?? "", manual: true });
    if (!gate.ok) throw refuse("not_sendable", `A LinkedIn draft cannot be made for this lead right now (${gate.reason.replace(/_/g, " ")}).`, 409);
    const auditContext = schedulingAuditContext({
        port: null as any, values: {}, email: null, link: null,
        audit: { bannedTopics: input.bannedTopics, disclosure: null, requireDisclosure: false, leadTexts: [], leadUsedEmoji: true },
    });
    auditContext.allowedUrls = [];
    const audit = auditDraft({ raw: input.text, final: input.text, body: input.text, unresolved: [] }, auditContext);
    if (!audit.ok) {
        throw refuse("audit_failed", `The message did not pass the safety checks: ${failedMessages(audit, "block").slice(0, 2).join(" ") || "see the Bot rules"}`);
    }
    const inserted = await insertDraft({
        workspaceId, leadId: lead.id, campaignId: campaign.id, turnId: null, chatId, accountRef: gate.account.id, intent: "followup", draftText: input.text, rawText: input.text,
        disclosureAdded: false, clean: audit.clean, context: [], sources: [], audit, auditContext, triggerMessageId: null, configVersion: null, configHash: null, kind: "followup",
        scheduling: null, expiresAt: new Date(Date.now() + 7 * 86_400_000),
    });
    return { id: inserted.id };
}
