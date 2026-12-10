import { z } from "zod";
import { query, queryOne, execute } from "@plutomis/db";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { HIDE_FOREIGN_REFERENCES, ownedOrNotFound } from "../../lib/tenant-references.js";
import { formatLeadForLegacy } from "../../lib/format-lead.js";
import { buildLeadListQuery } from "../../lib/lead-list-query.js";
import { buildBulkStatements, bulkActionBlockedForRole } from "../../lib/lead-bulk-action.js";
import { analyzeLeadProfile } from "../../services/analyze-lead-profile.service.js";
import { viewProfile } from "../../services/view-profile.service.js";
import { sendConnectionRequest } from "../../services/send-connection-request.service.js";
import { checkConnection } from "../../services/check-connection.service.js";
import { calculateLeadScore } from "../../services/calculate-lead-score.service.js";
import { sendFollowUpMessage } from "../../services/send-follow-up-message.service.js";
import { acceptInvitation } from "../../services/accept-invitation.service.js";
import { endorseSkill } from "../../services/endorse-skill.service.js";
import { withdrawConnectionRequest } from "../../services/withdraw-connection.service.js";
import { importIncomingInvitations } from "../../services/import-invitations.service.js";
import { searchLinkedInProfiles } from "../../services/search-linkedin-profiles.service.js";
import { sendInMail } from "../../services/send-inmail.service.js";
import { captureLeadCreated, captureLeadScored } from "../../lib/posthog-capture.js";
import { campaignsFeedingList, recordImportRun } from "../../services/import-runs.service.js";
const analyzeBodySchema = z.object({
    lead_id: z.string().uuid(),
    workspace_id: z.string().uuid().optional(),
    force_refresh: z.boolean().optional(),
});
const viewProfileBodySchema = z.object({
    lead_id: z.string().uuid(),
    profile_id: z.string().min(1),
    account_id: z.string().min(1),
    campaign_id: z.string().uuid().optional(),
    post_connection_view: z.boolean().optional(),
});
const bulkDeleteBodySchema = z.object({
    lead_sheet_id: z.string().uuid(),
    lead_ids: z.array(z.string().uuid()).min(1),
});
const bulkActionBodySchema = z
    .object({
        lead_sheet_id: z.string().uuid(),
        action: z.enum(["delete", "ignore", "unignore"]),
        /** The ticked leads... */
        lead_ids: z.array(z.string().uuid()).min(1).max(5000).optional(),
        /** ...or everything the current status filter / search matches. */
        all_matching: z.object({ status: z.string().max(500).optional(), q: z.string().max(200).optional() }).optional(),
    })
    .refine((b) => Boolean(b.lead_ids) !== Boolean(b.all_matching), { message: "Send either lead_ids or all_matching" });
const selectedFiltersFields = {
    locations: z.array(z.unknown()).optional(),
    industries: z.array(z.unknown()).optional(),
    current_companies: z.array(z.unknown()).optional(),
    past_companies: z.array(z.unknown()).optional(),
    schools: z.array(z.unknown()).optional(),
    skills: z.array(z.unknown()).optional(),
    connections_of: z.array(z.unknown()).optional(),
    followers_of: z.array(z.unknown()).optional(),
    profile_languages: z.array(z.unknown()).optional(),
};
function coerceSelectedFilters(value) {
    if (value === undefined || value === null || value === "")
        return undefined;
    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value);
            return typeof parsed === "object" && parsed !== null ? parsed : undefined;
        }
        catch {
            return undefined;
        }
    }
    if (typeof value === "object")
        return value;
    return undefined;
}
const searchProfilesBodySchema = z
    .object({
    account_id: z.string().min(1),
    keywords: z.union([z.string(), z.array(z.string())]).optional(),
    excluded_keywords: z.array(z.string()).max(50).optional(),
    selectedFilters: z.preprocess(coerceSelectedFilters, z.object(selectedFiltersFields).optional()),
    selected_filters: z.preprocess(coerceSelectedFilters, z.object(selectedFiltersFields).optional()),
    cursor_id: z.string().optional(),
})
    .transform((body) => ({
    account_id: body.account_id,
    keywords: body.keywords,
    excluded_keywords: body.excluded_keywords,
    selectedFilters: body.selectedFilters ?? body.selected_filters,
    cursor_id: body.cursor_id,
}));
const leadRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.get("/api/v1/leads", async (request, reply) => {
        const queryParams = request.query;
        const workspaceId = queryParams.workspace_id || request.headers["x-workspace-id"];
        const built = buildLeadListQuery(queryParams, workspaceId);
        const totalResult = await queryOne(built.countSql, built.countParams);
        const rows = await query(built.listSql, built.listParams);
        const body = {
            success: true,
            data: rows.map((row) => ({
                ...formatLeadForLegacy(row),
                // from lead_scores; null until the lead has been scored
                total_score: row.total_score === null || row.total_score === undefined ? null : Number(row.total_score),
                score_grade: row.score_grade ?? null,
            })),
            total: Number(totalResult?.count ?? 0),
        };
        if (queryParams.include_counts === "1" || queryParams.include_counts === "true") {
            const countRows = await query(built.statusCountsSql, built.statusCountsParams);
            const statusCounts = {};
            for (const r of countRows ?? [])
                statusCounts[r.status ?? "pending"] = Number(r.n) || 0;
            body.status_counts = statusCounts;
        }
        return reply.send(body);
    });
    fastify.get("/api/v1/leads/:id", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.query.workspace_id ||
            request.headers["x-workspace-id"];
        const conditions = ["id = ?"];
        const params = [id];
        if (workspaceId) {
            conditions.push("workspace_id = ?");
            params.push(workspaceId);
        }
        const row = await queryOne(`SELECT * FROM leads WHERE ${conditions.join(" AND ")} LIMIT 1`, params);
        if (!row) {
            return reply.code(404).send({
                success: false,
                error: { code: "not_found", message: "Lead not found" },
            });
        }
        return reply.send({ success: true, data: formatLeadForLegacy(row) });
    });
    // PATCH /api/v1/leads/:id — the user's own notes on a lead (the inbox side panel). Only notes: a lead's
    // status is driven by the campaign automation, so it is deliberately not editable here.
    fastify.patch("/api/v1/leads/:id", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.headers["x-workspace-id"];
        const parsed = z.object({ notes: z.string().max(5000) }).safeParse(request.body);
        if (!workspaceId || !parsed.success) {
            return reply.code(400).send({ success: false, error: { code: "validation_error", message: "notes (max 5000 characters) and a workspace are required" } });
        }
        const result = await execute("UPDATE leads SET notes = ?, updated_at = ? WHERE id = ? AND workspace_id = ?", [parsed.data.notes, new Date(), id, workspaceId]);
        if (!result?.affectedRows) {
            return reply.code(404).send({ success: false, error: { code: "not_found", message: "Lead not found" } });
        }
        return reply.send({ success: true, data: { id, notes: parsed.data.notes } });
    });
    fastify.post("/api/v1/leads/analyze-profile", async (request, reply) => {
        const body = analyzeBodySchema.parse(request.body);
        // The lead must belong to the verified workspace: the id alone used to be enough to read another customer's analysis (and spend their AI credits).
        if (!(await ownedOrNotFound(request, reply, { leadId: body.lead_id })))
            return;
        const result = await analyzeLeadProfile(fastify.db, { ...body, request_id: request.id }, fastify.log);
        if (!result.success) {
            const status = result.reason === "not_found"
                ? 404
                : result.reason === "llm_rate_limited"
                    ? 429
                    : result.reason === "llm_request_too_large"
                        ? 413
                        : 400;
            return reply.code(status).send(result);
        }
        captureLeadCreated(fastify, request, { lead_id: body.lead_id, source: "analyze-profile" });
        return reply.send(result);
    });
    fastify.post("/api/v1/leads/view-profile", HIDE_FOREIGN_REFERENCES, async (request, reply) => {
        const body = viewProfileBodySchema.parse(request.body);
        // Lead, account and campaign must belong to the verified workspace: one 404 otherwise, before anything is sent or written.
        if (!(await ownedOrNotFound(request, reply, { leadId: body.lead_id, accountId: body.account_id, campaignId: body.campaign_id })))
            return;
        const result = await viewProfile(fastify.db, body, fastify.log);
        if (!result.success) {
            const status = result.skipped ? 200 : 400;
            return reply.code(status).send(result);
        }
        return reply.send(result);
    });
    fastify.post("/api/v1/leads/send-connection", HIDE_FOREIGN_REFERENCES, async (request, reply) => {
        const body = z
            .object({
            lead_id: z.string().uuid(),
            profile_id: z.string().min(1),
            account_id: z.string().min(1),
            message: z.string().optional(),
        })
            .parse(request.body);
        if (!(await ownedOrNotFound(request, reply, { leadId: body.lead_id, accountId: body.account_id })))
            return;
        const result = await sendConnectionRequest(fastify.db, body, fastify.log);
        const status = result.success ? 200 : result.skipped ? 200 : 400;
        return reply.code(status).send(result);
    });
    fastify.post("/api/v1/leads/check-connection", HIDE_FOREIGN_REFERENCES, async (request, reply) => {
        const body = z
            .object({
            profile_id: z.string().min(1),
            account_id: z.string().min(1),
            lead_id: z.string().uuid().optional(),
        })
            .parse(request.body);
        if (!(await ownedOrNotFound(request, reply, { leadId: body.lead_id, accountId: body.account_id })))
            return;
        return reply.send(await checkConnection(body));
    });
    fastify.post("/api/v1/leads/calculate-score", async (request, reply) => {
        const body = z
            .object({
            lead_id: z.string().uuid(),
            workspace_id: z.string().uuid().optional(),
            account_id: z.string().optional(),
        })
            .parse(request.body);
        // Same rule as analyze-profile: another workspace's lead is "not found", before any Unipile call or write.
        if (!(await ownedOrNotFound(request, reply, { leadId: body.lead_id })))
            return;
        const result = await calculateLeadScore(fastify.db, body, fastify.log);
        const score = typeof result?.score === "number" ? result.score : undefined;
        captureLeadScored(fastify, request, { lead_id: body.lead_id, score });
        return reply.send(result);
    });
    fastify.post("/api/v1/leads/send-followup", HIDE_FOREIGN_REFERENCES, async (request, reply) => {
        const body = z
            .object({
            lead_id: z.string().uuid(),
            account_id: z.string().min(1),
            message: z.string().min(1),
            message_index: z.number().int().optional(),
            campaign_id: z.string().uuid().optional(),
        })
            .parse(request.body);
        if (!(await ownedOrNotFound(request, reply, { leadId: body.lead_id, accountId: body.account_id, campaignId: body.campaign_id })))
            return;
        const result = await sendFollowUpMessage(fastify.db, body, fastify.log);
        const status = result.success ? 200 : result.skipped ? 200 : 400;
        return reply.code(status).send(result);
    });
    fastify.post("/api/v1/leads/accept-invitation", HIDE_FOREIGN_REFERENCES, async (request, reply) => {
        const body = z
            .object({
            lead_id: z.string().uuid(),
            action: z.enum(["accept", "decline"]),
            campaign_id: z.string().uuid().optional(),
        })
            .parse(request.body);
        if (!(await ownedOrNotFound(request, reply, { leadId: body.lead_id, campaignId: body.campaign_id })))
            return;
        const result = await acceptInvitation(fastify.db, body, fastify.log);
        const status = result.success ? 200 : 400;
        return reply.code(status).send(result);
    });
    fastify.post("/api/v1/leads/endorse", HIDE_FOREIGN_REFERENCES, async (request, reply) => {
        const body = z
            .object({
            lead_id: z.string().uuid().optional(),
            profile_id: z.string().optional(),
            account_id: z.string().optional(),
            skill_name: z.string().optional(),
        })
            .parse(request.body);
        if (!(await ownedOrNotFound(request, reply, { leadId: body.lead_id, accountId: body.account_id })))
            return;
        const result = await endorseSkill(fastify.db, body, fastify.log);
        const status = result.success ? 200 : 400;
        return reply.code(status).send(result);
    });
    fastify.post("/api/v1/leads/withdraw", HIDE_FOREIGN_REFERENCES, async (request, reply) => {
        const body = z
            .object({
            invitation_id: z.string().min(1),
            account_id: z.string().min(1),
            lead_id: z.string().uuid().optional(),
            appwrite_account_id: z.string().optional(),
        })
            .parse(request.body);
        if (!(await ownedOrNotFound(request, reply, { leadId: body.lead_id, accountId: body.account_id })))
            return;
        const result = await withdrawConnectionRequest(fastify.db, body, fastify.log);
        const status = result.success ? 200 : result.skipped ? 200 : 400;
        return reply.code(status).send(result);
    });
    fastify.post("/api/v1/leads/import-invitations", async (request, reply) => {
        const body = z
            .object({
            lead_sheet_id: z.string().uuid(),
            account_id: z.string().min(1),
        })
            .parse(request.body);
        const result = await importIncomingInvitations(fastify.db, body, fastify.log);
        if (request.workspace?.id) {
            const feeding = await campaignsFeedingList(request.workspace.id, body.lead_sheet_id).catch(() => []);
            await recordImportRun({
                workspaceId: request.workspace.id,
                userId: request.auth?.userId ?? null,
                leadSheetId: body.lead_sheet_id,
                source: "invitations",
                status: result.success ? "completed" : "failed",
                counts: { created_count: result.imported_count, duplicate_count: result.duplicate_count },
                error: result.success ? null : String(result.error ?? "Import failed"),
                feedsRunningCampaign: feeding.some((c) => c.status === "active"),
            }, fastify.log);
        }
        const status = result.success ? 200 : 400;
        return reply.code(status).send(result);
    });
    fastify.post("/api/v1/leads/search", async (request, reply) => {
        try {
            const body = searchProfilesBodySchema.parse(request.body);
            const result = await searchLinkedInProfiles(body, fastify.log);
            return reply.send(result);
        }
        catch (err) {
            if (err instanceof z.ZodError) {
                return reply.code(400).send({
                    status: 400,
                    message: err.errors[0]?.message || "Invalid search request",
                });
            }
            const message = err instanceof Error ? err.message : "Search failed";
            fastify.log.error({ err }, "[SEARCH] LinkedIn profile search failed");
            return reply.code(400).send({ status: 400, message });
        }
    });
    fastify.post("/api/v1/leads/send-inmail", HIDE_FOREIGN_REFERENCES, async (request, reply) => {
        const body = z
            .object({
            profile_id: z.string().min(1),
            account_id: z.string().min(1),
            message: z.string().min(1),
            subject: z.string().optional(),
            lead_id: z.string().uuid().optional(),
            campaign_id: z.string().uuid().optional(),
        })
            .parse(request.body);
        if (!(await ownedOrNotFound(request, reply, { leadId: body.lead_id, accountId: body.account_id, campaignId: body.campaign_id })))
            return;
        const result = await sendInMail(fastify.db, body, fastify.log);
        const status = result.success ? 200 : result.skipped ? 200 : 400;
        return reply.code(status).send(result);
    });
    fastify.post("/api/v1/leads/bulk-delete", async (request, reply) => {
        const { lead_sheet_id, lead_ids } = bulkDeleteBodySchema.parse(request.body);
        const userId = request.auth.userId;
        const log = fastify.log;
        log.info(`[BULK_DELETE] Starting deletion for ${lead_ids.length} leads in sheet: ${lead_sheet_id}`);
        const leadSheet = await queryOne("SELECT * FROM lead_sheets WHERE id = ? LIMIT 1", [lead_sheet_id]);
        if (!leadSheet) {
            return reply.code(404).send({ success: false, error: "Lead sheet not found" });
        }
        const workspace = await queryOne("SELECT * FROM workspaces WHERE id = ? LIMIT 1", [leadSheet.workspace_id]);
        if (!workspace || workspace.owner_user_id !== userId) {
            return reply.code(403).send({
                success: false,
                error: "Unauthorized: Cannot delete leads in workspaces you do not own",
            });
        }
        const BATCH_SIZE = 50;
        const PARALLEL_BATCHES = 5;
        const DELAY_BETWEEN_PARALLEL_SETS = 200;
        let deletedCount = 0;
        let failedCount = 0;
        for (let i = 0; i < lead_ids.length; i += BATCH_SIZE * PARALLEL_BATCHES) {
            const parallelBatchPromises = [];
            for (let j = 0; j < PARALLEL_BATCHES && i + j * BATCH_SIZE < lead_ids.length; j++) {
                const batchStart = i + j * BATCH_SIZE;
                const batch = lead_ids.slice(batchStart, batchStart + BATCH_SIZE);
                const batchNum = Math.floor(batchStart / BATCH_SIZE) + 1;
                parallelBatchPromises.push((async () => {
                    log.info(`[BULK_DELETE] Processing batch ${batchNum} (${batch.length} leads)`);
                    let batchDeleted = 0;
                    let batchFailed = 0;
                    for (const leadId of batch) {
                        try {
                            const result = await execute("DELETE FROM leads WHERE id = ? AND lead_sheet_id = ?", [leadId, lead_sheet_id]);
                            if (result.affectedRows > 0) {
                                batchDeleted++;
                            }
                            else {
                                batchFailed++;
                            }
                        }
                        catch (err) {
                            log.error(`[BULK_DELETE] Failed to delete lead ${leadId}: ${err.message}`);
                            batchFailed++;
                        }
                    }
                    log.info(`[BULK_DELETE] Batch ${batchNum} complete: ${batchDeleted} deleted, ${batchFailed} failed`);
                    return { deleted: batchDeleted, failed: batchFailed };
                })());
            }
            const results = await Promise.all(parallelBatchPromises);
            for (const result of results) {
                deletedCount += result.deleted;
                failedCount += result.failed;
            }
            log.info(`[BULK_DELETE] Progress: ${deletedCount}/${lead_ids.length} leads deleted (${failedCount} failed)`);
            if (i + BATCH_SIZE * PARALLEL_BATCHES < lead_ids.length) {
                await new Promise((resolve) => setTimeout(resolve, DELAY_BETWEEN_PARALLEL_SETS));
            }
        }
        log.info(`[BULK_DELETE] All leads processed: ${deletedCount}/${lead_ids.length} deleted (${failedCount} failed)`);
        const currentCount = leadSheet.lead_count ?? 0;
        const newCount = Math.max(0, currentCount - deletedCount);
        await execute("UPDATE lead_sheets SET lead_count = ? WHERE id = ?", [newCount, lead_sheet_id]);
        log.info(`[BULK_DELETE] Updated lead_count: ${currentCount} -> ${newCount}`);
        return reply.send({
            success: true,
            message: "Leads deleted successfully",
            lead_sheet_id,
            deleted_count: deletedCount,
            failed_count: failedCount,
        });
    });
    // Delete / ignore / stop ignoring many leads of a lead sheet: the ticked ones, or everything a filter matches.
    // The workspace guard (preHandler above) already proved the caller may use this sheet's workspace.
    fastify.post("/api/v1/leads/bulk-action", async (request, reply) => {
        const body = bulkActionBodySchema.parse(request.body);
        const userId = request.auth.userId;
        if (bulkActionBlockedForRole(request.workspace?.role)) {
            return reply.code(403).send({ success: false, error: "Your role in this workspace is read-only" });
        }
        const leadSheet = await queryOne("SELECT * FROM lead_sheets WHERE id = ? LIMIT 1", [body.lead_sheet_id]);
        if (!leadSheet) {
            return reply.code(404).send({ success: false, error: "Lead sheet not found" });
        }
        if (body.action === "delete") {
            // Same rule as bulk-delete: only the workspace owner may delete leads.
            const workspace = await queryOne("SELECT * FROM workspaces WHERE id = ? LIMIT 1", [leadSheet.workspace_id]);
            if (!workspace || workspace.owner_user_id !== userId) {
                return reply.code(403).send({
                    success: false,
                    error: "Unauthorized: Cannot delete leads in workspaces you do not own",
                });
            }
        }
        const statements = buildBulkStatements(body.action, {
            leadSheetId: body.lead_sheet_id,
            leadIds: body.lead_ids,
            allMatching: body.all_matching,
        });
        let affected = 0;
        for (const statement of statements) {
            const result = await execute(statement.sql, statement.params);
            affected += result?.affectedRows ?? 0;
        }
        if (body.action === "delete") {
            const counted = await queryOne("SELECT COUNT(*) AS n FROM leads WHERE lead_sheet_id = ?", [body.lead_sheet_id]);
            await execute("UPDATE lead_sheets SET lead_count = ? WHERE id = ?", [Number(counted?.n ?? 0), body.lead_sheet_id]);
        }
        fastify.log.info({ action: body.action, lead_sheet_id: body.lead_sheet_id, affected, mode: body.lead_ids ? "ids" : "all_matching" }, "[BULK_ACTION] done");
        return reply.send({ success: true, action: body.action, affected_count: affected });
    });
};
export default leadRoutes;
