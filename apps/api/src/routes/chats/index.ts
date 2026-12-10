import { z } from "zod";
import { query, queryOne, execute } from "@plutomis/db";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { unipileFetch } from "../../lib/unipile.js";
import { fetchAllChats, newestChatByPerson } from "../../lib/linkedin-chat-repair.js";
import { fetchLinkedInProfile } from "../../lib/unipile.js";
import { sendLinkedInChatMessage } from "../../lib/unipile.js";
import { hideForeignReferencesOnRoutes, ownedOrNotFound } from "../../lib/tenant-references.js";
import { freezeForHuman } from "../../services/bot/conversation-state.service.js";
import { cancelPendingForLeads } from "../../services/bot/bot-queue.service.js";
import { recordInboxPreview } from "../../services/inbox/inbox-preview.service.js";
import { AttachmentError, describeSendProblem } from "../../lib/message-attachments.js";
import { loadAttachmentsForSend, validateAttachmentsForSave } from "../../services/message-attachments.service.js";

// Every id in the body is looked up with the workspace from the verified request (ownedOrNotFound). The inbox lists
// leads with `assigned_account_id` (the internal linkedin_accounts.id UUID) but Unipile only knows its own account id,
// so the account may arrive as either; the owned row's `account_id` is what Unipile gets. An id that is missing or
// belongs to another workspace answers 404 and nothing is sent to Unipile or written.
const listChatsBody = z.object({
    account_id: z.string().min(1),
    cursor: z.string().optional(),
    limit: z.number().int().min(1).max(100).optional().default(50),
});
const getMessagesBody = z.object({
    chat_id: z.string().min(1),
    account_id: z.string().min(1),
    cursor: z.string().optional(),
    limit: z.number().int().min(1).max(100).optional().default(50),
    lead_id: z.string().uuid().optional(),
});
const sendMessageBody = z.object({
    chat_id: z.string().min(1),
    account_id: z.string().min(1),
    text: z.string().min(1),
    lead_id: z.string().uuid().optional(),
    // references to Files-service files ({ kind: "file", file_id } or { kind: "pitch_deck" }): checked against the workspace here and read from storage at send time
    attachments: z.array(z.any()).max(10).optional(),
});
const getChatDetailsBody = z.object({
    chat_id: z.string().min(1),
    account_id: z.string().min(1),
});
const getLeadChatsBody = z.object({
    lead_id: z.string().uuid().optional(),
    account_id: z.string().min(1).optional(),
    workspace_id: z.string().uuid().optional(),
});
const refreshChatIdsBody = z.object({
    account_id: z.string().min(1),
});
function createRefreshChatIdForLead(fastify) {
    return async function refreshChatIdForLead(leadId, accountId, workspaceId) {
        const lead = await queryOne(`SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1`, [leadId, workspaceId]);
        if (!lead?.workspace_id)
            return null;
        const account = await queryOne(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (account_id = ? AND workspace_id = ?) LIMIT 1`, [accountId, workspaceId]);
        if (!account)
            return null;
        // The WHOLE chat list, paged (this used to read only the newest 50, so after a reconnect any lead whose conversation is older than that could never be
        // found again: "This conversation could not be found."). A list that cannot be read changes nothing.
        const list = await fetchAllChats(accountId, fastify.log);
        const refreshedChatId = lead.profile_id ? newestChatByPerson(list.chats).get(lead.profile_id) : undefined;
        if (refreshedChatId && refreshedChatId !== lead.chat_id) {
            await execute(`UPDATE leads SET chat_id = ? WHERE id = ? AND workspace_id = ?`, [refreshedChatId, leadId, workspaceId]);
            return refreshedChatId;
        }
        return lead.chat_id;
    };
}
const chatRoutes = async function chatRoutes(fastify) {
    const refreshChatIdForLead = createRefreshChatIdForLead(fastify);
    // A foreign account or campaign id in the body answers 404 from the guard, same as a missing one.
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.post("/api/v1/chats/inbox", async (request, reply) => {
        const workspaceId = request.workspace?.id;
        if (!workspaceId) {
            return reply.code(400).send({ success: false, error: "Missing workspace context" });
        }
        // v1-style: list conversations from the leads table for leads that have an active chat.
        // Paged: this used to be a hard LIMIT 100 with no way to reach older chats.
        const paging = z.object({
            limit: z.number().int().min(1).max(200).optional().default(100),
            offset: z.number().int().min(0).optional().default(0),
        }).parse(request.body && typeof request.body === "object" ? request.body : {});
        const totalRow = await queryOne(`SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND chat_id IS NOT NULL`, [workspaceId]);
        const leads = await query(`SELECT id, name, first_name, last_name, chat_id, profile_id, headline,
              current_company, assigned_account_id, profile_url, profile_picture_url,
              email, location, occupation, industry, time_at_current_company,
              shared_connections_count, status, connection_status, priority_tier, is_open_profile,
              profile_viewed_date, sent_date, response_date, accepted_date,
              last_follow_up_date, last_email_at, last_engagement_at, notes,
              email_reply_count, engagement_count, open_count, reply_count,
              created_at, updated_at
         FROM leads
        WHERE workspace_id = ? AND chat_id IS NOT NULL
        ORDER BY updated_at DESC, id ASC
        LIMIT ${paging.limit} OFFSET ${paging.offset}`, [workspaceId]);
        // A lead whose account row is gone keeps its (dead) assigned id; flag it so the app can ask for an account before sending.
        // The id is NOT replaced here: a sender is only ever chosen by a person.
        const assigned = [...new Set(leads.map((l) => l.assigned_account_id).filter((v) => typeof v === "string" && v.length > 0))];
        const liveAccounts = new Set<string>();
        if (assigned.length > 0) {
            const rows = await query(`SELECT id FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND id IN (${assigned.map(() => "?").join(",")}))`, [workspaceId, ...assigned]);
            for (const r of rows) liveAccounts.add(r.id);
        }
        return reply.send({
            success: true,
            data: leads.map((l) => ({
                id: l.id,
                account_removed: !!l.assigned_account_id && !liveAccounts.has(l.assigned_account_id),
                name: l.name || `${l.first_name ?? ""} ${l.last_name ?? ""}`.trim() || "Unknown",
                first_name: l.first_name ?? null,
                last_name: l.last_name ?? null,
                chat_id: l.chat_id,
                profile_id: l.profile_id,
                headline: l.headline ?? null,
                current_company: l.current_company ?? null,
                account_id: l.assigned_account_id,
                profile_url: l.profile_url ?? null,
                profile_picture_url: l.profile_picture_url ?? null,
                email: l.email ?? null,
                location: l.location ?? null,
                occupation: l.occupation ?? null,
                industry: l.industry ?? null,
                time_at_current_company: l.time_at_current_company ?? null,
                shared_connections_count: l.shared_connections_count ?? 0,
                status: l.status ?? null,
                connection_status: l.connection_status ?? null,
                priority_tier: l.priority_tier ?? null,
                is_open_profile: !!l.is_open_profile,
                profile_viewed_date: l.profile_viewed_date ?? null,
                sent_date: l.sent_date ?? null,
                response_date: l.response_date ?? null,
                accepted_date: l.accepted_date ?? null,
                last_follow_up_date: l.last_follow_up_date ?? null,
                last_email_at: l.last_email_at ?? null,
                last_engagement_at: l.last_engagement_at ?? null,
                notes: l.notes ?? null,
                email_reply_count: l.email_reply_count ?? 0,
                engagement_count: l.engagement_count ?? 0,
                open_count: l.open_count ?? 0,
                reply_count: l.reply_count ?? 0,
                lastMessageDate: l.response_date || l.last_follow_up_date || l.updated_at,
                inbox_type: "linkedin",
                $createdAt: l.created_at,
                $updatedAt: l.updated_at,
            })),
            total_count: Number(totalRow?.n ?? leads.length),
        });
    });
    fastify.post("/api/v1/chats/list", async (request, reply) => {
        const { account_id, cursor, limit } = listChatsBody.parse(request.body);
        const owned = await ownedOrNotFound(request, reply, { accountId: account_id });
        if (!owned)
            return;
        const params = new URLSearchParams({ account_id: owned.account.account_id });
        if (cursor)
            params.set("cursor", cursor);
        params.set("limit", String(limit));
        const data = await unipileFetch(`/api/v1/chats?${params.toString()}`);
        const items = data.items || [];
        // Collect attendee provider IDs (Unipile returns them in various shapes).
        const providerIds = new Set();
        for (const item of items) {
            const pid = item.attendee_provider_id ?? item.attendee?.provider_id ?? item.provider_id;
            if (pid)
                providerIds.add(pid);
        }
        // Look up names from the leads table (scoped to current workspace).
        const nameMap = new Map();
        const workspaceId = request.workspace?.id;
        if (workspaceId && providerIds.size > 0) {
            const placeholders = Array.from(providerIds, () => "?").join(",");
            const rows = await query(`SELECT profile_id, name FROM leads WHERE workspace_id = ? AND profile_id IN (${placeholders})`, [workspaceId, ...providerIds]);
            for (const row of rows) {
                if (row.profile_id && row.name) {
                    nameMap.set(row.profile_id, row.name);
                }
            }
        }
        // Enrich each chat item with attendee_name (and nested attendee.name if present).
        const enriched = items.map((item) => {
            const pid = item.attendee_provider_id ?? item.attendee?.provider_id ?? item.provider_id;
            const name = pid ? nameMap.get(pid) : undefined;
            if (name) {
                item.attendee_name = name;
                if (item.attendee && typeof item.attendee === "object") {
                    item.attendee = { ...item.attendee, name };
                }
            }
            return item;
        });
        // Pass 2: for items still missing a name (not in leads), parallel-lookup via Unipile.
        const stillMissing = enriched.filter((item) => !item.attendee_name);
        if (stillMissing.length > 0 && account_id) {
            await Promise.all(stillMissing.map(async (item) => {
                const pid = item.attendee_provider_id ?? item.attendee?.provider_id ?? item.provider_id;
                if (!pid)
                    return;
                try {
                    const profile = await Promise.race([
                        fetchLinkedInProfile(pid, owned.account.account_id),
                        new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 3000)),
                    ]);
                    const name = profile?.name ||
                        (profile?.first_name && profile?.last_name
                            ? `${profile.first_name} ${profile.last_name}`
                            : null) ||
                        profile?.public_identifier;
                    if (name) {
                        item.attendee_name = name;
                        if (item.attendee && typeof item.attendee === "object") {
                            item.attendee = { ...item.attendee, name };
                        }
                    }
                }
                catch {
                    // Silent — keep ID as fallback.
                }
            }));
        }
        return reply.send({
            success: true,
            data: {
                items: enriched,
                cursor: data.cursor || null,
                has_more: !!data.cursor,
            },
            account_id,
        });
    });
    // A READ: when the account the app names was removed from this workspace, the lead's current account (or the workspace's only
    // one) is used instead and the answer says so (`resolved_account_id`). Sending never does this (see /chats/message).
    fastify.post("/api/v1/chats/messages", { config: { healDeadAccount: true } }, async (request, reply) => {
        const parsedBody = getMessagesBody.parse(request.body);
        const { chat_id, cursor, limit, lead_id } = parsedBody;
        const owned = await ownedOrNotFound(request, reply, { accountId: parsedBody.account_id, leadId: lead_id }, { healDeadAccountFromLead: true });
        if (!owned)
            return;
        const account_id = owned.account.account_id;
        const resolvedFields = owned.resolution
            ? { account_resolved: true, requested_account_id: owned.resolution.requested_account_id, resolved_account_id: owned.resolution.resolved_account_id }
            : {};
        const fetchMessages = async (chatId) => {
            const params = new URLSearchParams({ account_id });
            if (cursor)
                params.set("cursor", cursor);
            params.set("limit", String(limit));
            return unipileFetch(`/api/v1/chats/${encodeURIComponent(chatId)}/messages?${params.toString()}`);
        };
        let data;
        let newChatIdUsed = null;
        // A Unipile failure is a gateway problem (503, never 502: Cloudflare replaces an origin 502 with its own HTML page) with a safe message (the upstream text can carry account details, it goes to the log).
        // 404 stays for "that chat is gone", which Unipile says with its own 404.
        const failMessages = (err: any, extra: Record<string, unknown>) => {
            const text = err instanceof Error ? err.message : String(err);
            request.log.error({ err, account_id, chat_id, lead_id: lead_id ?? null, ...extra }, "[chats/messages] Could not load messages from Unipile");
            const gone = /^Unipile 404\b/.test(text);
            return reply.code(gone ? 404 : 503).send({
                success: false,
                error: gone ? "This conversation could not be found." : "Messages could not be loaded from LinkedIn right now. Try again in a moment.",
                ...extra,
                original_chat_id: chat_id,
            });
        };
        try {
            data = await fetchMessages(chat_id);
        }
        catch (err) {
            if (lead_id) {
                try {
                    const refreshedChatId = await refreshChatIdForLead(lead_id, account_id, request.workspace.id);
                    if (refreshedChatId && refreshedChatId !== chat_id) {
                        newChatIdUsed = refreshedChatId;
                        data = await fetchMessages(refreshedChatId);
                    }
                    else {
                        return failMessages(err, { chat_id_refreshed: false });
                    }
                }
                catch (refreshErr) {
                    return failMessages(refreshErr ?? err, { chat_id_refreshed: true, new_chat_id: newChatIdUsed });
                }
            }
            else {
                return failMessages(err, { chat_id_refreshed: false });
            }
        }
        const sortedMessages = [...(data.items || [])].reverse();
        return reply.send({
            success: true,
            messages: sortedMessages,
            total_count: data.items?.length || 0,
            chat_id_refreshed: newChatIdUsed !== null,
            new_chat_id: newChatIdUsed,
            data: {
                items: data.items || [],
                cursor: data.cursor || null,
                has_more: !!data.cursor,
            },
            chat_id,
            ...resolvedFields,
        });
    });
    fastify.post("/api/v1/chats/details", async (request, reply) => {
        const { chat_id, account_id } = getChatDetailsBody.parse(request.body);
        const owned = await ownedOrNotFound(request, reply, { accountId: account_id });
        if (!owned)
            return;
        const chatDetails = await unipileFetch(`/api/v1/chats/${encodeURIComponent(chat_id)}?account_id=${encodeURIComponent(owned.account.account_id)}`);
        return reply.send({
            success: true,
            data: chatDetails,
        });
    });
    // With a lead_id the account in the body is not used at all, so a removed one must not stop it (healDeadAccount); with
    // workspace_id + account_id the account is needed and a removed one answers the 409.
    fastify.post("/api/v1/chats/lead-chats", { config: { healDeadAccount: true } }, async (request, reply) => {
        const { lead_id, account_id, workspace_id } = getLeadChatsBody.parse(request.body);
        if (lead_id) {
            const owned = await ownedOrNotFound(request, reply, { leadId: lead_id });
            if (!owned)
                return;
            const lead = owned.lead;
            const chatId = lead?.chat_id || null;
            return reply.send({
                success: true,
                data: chatId ? [{ chat_id: chatId, lead_id, profile_id: lead.profile_id }] : [],
                total_chats: chatId ? 1 : 0,
                matched_chats: chatId ? 1 : 0,
            });
        }
        if (workspace_id && account_id) {
            const owned = await ownedOrNotFound(request, reply, { accountId: account_id });
            if (!owned)
                return;
            const chatsData = await unipileFetch(`/api/v1/chats?account_id=${encodeURIComponent(owned.account.account_id)}&limit=100`);
            const chats = chatsData.items || [];
            // The guard already made sure `workspace_id` is the authorised workspace.
            // only the leads that match one of these chats (at most 100), and only the columns used below: this used to load every lead of the workspace
            const attendeeIds = [...new Set(chats.map((c) => c.attendee_provider_id).filter((v) => typeof v === "string" && v.length > 0))];
            const allLeads = attendeeIds.length === 0
                ? []
                : await query(`SELECT id, profile_id, name, chat_id FROM leads WHERE workspace_id = ? AND profile_id IN (${attendeeIds.map(() => "?").join(",")})`, [request.workspace.id, ...attendeeIds]);
            const matchedChats = [];
            for (const chat of chats) {
                const matchingLead = allLeads.find((l) => l.profile_id === chat.attendee_provider_id);
                if (matchingLead) {
                    if (matchingLead.chat_id !== chat.id) {
                        await execute(`UPDATE leads SET chat_id = ? WHERE id = ? AND workspace_id = ?`, [chat.id, matchingLead.id, request.workspace.id]);
                    }
                    matchedChats.push({ ...chat, lead: { id: matchingLead.id, profile_id: matchingLead.profile_id, name: matchingLead.name } });
                }
            }
            return reply.send({
                success: true,
                data: matchedChats.map((c) => ({ chat_id: c.id, lead_id: c.lead.id, profile_id: c.lead.profile_id, name: c.lead.name })),
                total_chats: chats.length,
                matched_chats: matchedChats.length,
            });
        }
        return reply.code(400).send({ success: false, error: "lead_id or (workspace_id + account_id) required" });
    });
    fastify.post("/api/v1/chats/refresh-ids", async (request, reply) => {
        const parsed = refreshChatIdsBody.parse(request.body);
        const owned = await ownedOrNotFound(request, reply, { accountId: parsed.account_id });
        if (!owned)
            return;
        const account = owned.account;
        const account_id = account.account_id;
        const workspaceId = request.workspace.id;
        // Only leads of THIS account that already have a conversation: with the whole chat list read, matching every lead that merely has a LinkedIn id would
        // hand the account owner's unrelated, older conversations to campaign leads (and to the reply bot), the rule lib/linkedin-chat-repair.ts keeps.
        const allLeads = await query(`SELECT id, profile_id, chat_id FROM leads WHERE workspace_id = ? AND assigned_account_id IN (?, ?) AND chat_id IS NOT NULL AND chat_id <> '' AND profile_id IS NOT NULL`, [workspaceId, account.id, account_id]);
        if (allLeads.length === 0) {
            return reply.send({
                success: true,
                message: "No leads found to refresh chat IDs for",
                refreshed: 0,
                total_leads_checked: 0,
                chats_found: 0,
            });
        }
        // The whole chat list, paged (it used to be the newest 50 only).
        const list = await fetchAllChats(account_id, request.log);
        if (!list.ok && list.chats.length === 0) {
            return reply.code(503).send({ success: false, error: "Chats could not be loaded from LinkedIn right now. Try again in a moment." });
        }
        const chats = list.chats;
        const newestByPerson = newestChatByPerson(chats);
        let refreshedCount = 0;
        for (const lead of allLeads) {
            const matchingChatId = lead.profile_id ? newestByPerson.get(lead.profile_id) : undefined;
            if (matchingChatId && matchingChatId !== lead.chat_id) {
                await execute(`UPDATE leads SET chat_id = ? WHERE id = ? AND workspace_id = ?`, [matchingChatId, lead.id, workspaceId]);
                refreshedCount++;
            }
        }
        return reply.send({
            success: true,
            message: `Refreshed chat IDs for ${refreshedCount} leads`,
            refreshed: refreshedCount,
            total_leads_checked: allLeads.length,
            chats_found: chats.length,
        });
    });
    fastify.post("/api/v1/chats/message", async (request, reply) => {
        const parsedBody = sendMessageBody.parse(request.body);
        const { chat_id, text, lead_id } = parsedBody;
        const owned = await ownedOrNotFound(request, reply, { accountId: parsedBody.account_id, leadId: lead_id });
        if (!owned)
            return;
        const account_id = owned.account.account_id;
        // Files for a reply a person writes in the inbox (the bot's own replies never carry files). Own-workspace files only, allowed types, at most 3, 15 MB in
        // total; read from storage now. When they cannot be used the message is NOT sent and the person is told why.
        let files: any[] = [];
        if (parsedBody.attachments && parsedBody.attachments.length > 0) {
            try {
                await validateAttachmentsForSave(request.workspace.id, parsedBody.attachments, "linkedin");
            }
            catch (err) {
                if (err instanceof AttachmentError)
                    return reply.code(400).send({ success: false, error: { code: err.code, message: err.message } });
                throw err;
            }
            const loaded = await loadAttachmentsForSend(fastify.r2, request.workspace.id, parsedBody.attachments, "linkedin");
            if (!loaded.ok)
                return reply.code(422).send({ success: false, error: { code: loaded.code, message: loaded.message } });
            files = loaded.files;
        }
        const result = await sendLinkedInChatMessage({ chat_id, account_id, text, ...(files.length ? { files } : {}) });
        // Unipile refused the media (415) or the message (422/413) while files were attached: not sent, and the reason names the files.
        if (files.length > 0 && !result.ok && "status" in result && [413, 415, 422].includes(Number(result.status))) {
            return reply.code(422).send({ success: false, error: { code: "attachment_provider_rejected", message: describeSendProblem("attachment_provider_rejected") } });
        }
        if (!result.ok && !("skipped" in result)) {
            return reply.code(503).send({ success: false, error: result });
        }
        if ("skipped" in result && result.skipped) {
            return reply.code(422).send({ success: false, error: result.error });
        }
        await recordInboxPreview({ workspaceId: request.workspace.id, chatId: chat_id, leadId: lead_id ?? null, text: files.length ? `${text} (${files.length} ${files.length === 1 ? "file" : "files"} attached)` : text, from: "us", messageId: (result.data as any)?.id ?? null, log: request.log });
        // A person answered from the inbox: the bot stays out of this chat for 7 days and drops whatever it had queued
        // (the chat webhook would see the same message, but this is immediate).
        if (lead_id) {
            try {
                await freezeForHuman(request.workspace.id, lead_id, chat_id);
                await cancelPendingForLeads(request.workspace.id, [lead_id], "a person replied in the chat");
            }
            catch (err) {
                request.log.warn({ err }, "[CHATS] could not freeze the bot after a human reply");
            }
        }
        return reply.send({
            success: true,
            sent: true,
            chat_id,
            account_id,
            message_id: result.data?.id || null,
        });
    });
    fastify.post("/api/v1/chats/simulate-message", async (request, reply) => {
        const body = z.object({
            chat_id: z.string().min(1),
            text: z.string().min(1),
            is_from_me: z.boolean().optional().default(false),
        }).parse(request.body);
        return reply.send({
            success: true,
            simulated: true,
            chat_id: body.chat_id,
            text: body.text,
        });
    });
};
export default chatRoutes;
