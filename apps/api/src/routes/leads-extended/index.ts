import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { queryOne, execute } from "@plutomis/db";
import { searchSalesNavigatorProfiles } from "../../services/search-sales-navigator-profiles.service.js";
import { searchFromUrl } from "../../services/search-from-url.service.js";
import { searchLinkedInGroups } from "../../services/search-linkedin-groups.service.js";
import { searchLeadsForLeadSheet } from "../../services/search-leads-for-sheet.service.js";
import { importLeadsToCampaign } from "../../services/import-leads-to-campaign.service.js";
import { autoImportLeads } from "../../services/auto-import-leads.service.js";
import { autoImportLeadsFromUrl } from "../../services/auto-import-leads-from-url.service.js";
import { autoImportGroupMembers } from "../../services/auto-import-group-members.service.js";
import { importCsvLeads } from "../../services/import-csv-leads.service.js";
import { autoImportPostEngagers } from "../../services/auto-import-post-engagers.service.js";
import { importExistingConnections } from "../../services/import-existing-connections.service.js";
import { getUnipileFilterParameters } from "../../services/get-unipile-filter-params.service.js";
import { documentIdSchema } from "../../lib/ids.js";
import { campaignsFeedingList, createRunSettler, recordImportRun, type ImportOutcome } from "../../services/import-runs.service.js";
import { captureLeadCreated } from "../../lib/posthog-capture.js";
import { notFoundBody, ownedOrNotFound } from "../../lib/tenant-references.js";
/**
 * The most people one import run may ask for. The screens offer up to 800 for a LinkedIn search, a search link or a post's
 * engagers, and up to 2000 for Sales Navigator (importCap in tools-copilot-build.ts, SalesNavTargetingTab, linkedin-model.ts).
 * /leads/auto-import serves both, so every import route takes the larger of the two: nothing the product offers is refused,
 * and a request can no longer ask for millions (the import keeps paging LinkedIn search until it has that many).
 */
export const MAX_IMPORT_TARGET = 2000;
const importTargetCount = z.number().int().min(1).max(MAX_IMPORT_TARGET);
const searchLeadsBody = z.object({
    query: z.string().min(1).optional(),
    status: z.string().optional(),
    campaign_id: z.string().uuid().optional(),
    limit: z.number().int().min(1).max(100).optional().default(50),
    offset: z.number().int().min(0).optional().default(0),
});
const connectBody = z.object({
    lead_id: z.string().uuid(),
    profile_id: z.string().min(1),
    account_id: z.string().min(1),
    message: z.string().optional(),
});
const withdrawBody = z.object({
    profile_id: z.string().min(1),
    account_id: z.string().min(1),
    lead_id: z.string().uuid().optional(),
});
const endorseBody = z.object({
    lead_id: z.string().uuid(),
    profile_id: z.string().min(1),
    account_id: z.string().min(1),
    skill_id: z.string().min(1).optional(),
});
const autoImportBody = z.object({
    workspace_id: z.string().uuid(),
    search_params: z.record(z.any()).optional(),
});
const csvImportBody = z.object({
    workspace_id: z.string().uuid(),
    csv_data: z.string().min(1),
    campaign_id: z.string().uuid().optional(),
});
const importConnectionsBody = z.object({
    lead_sheet_id: z.string().uuid(),
    account_id: z.string().min(1),
});
const importInvitationsBody = z.object({
    lead_sheet_id: z.string().uuid(),
    account_id: z.string().min(1),
});
const searchUrlBody = z.object({
    url: z.string().url(),
    workspace_id: z.string().uuid(),
});
const searchSalesNavBody = z.object({
    query: z.string().min(1),
    account_id: z.string().uuid().optional(),
    workspace_id: z.string().uuid(),
});
const acceptInvitationBody = z.object({
    invitation_id: z.string().min(1),
    account_id: z.string().min(1),
});
const sendInMailBody = z.object({
    lead_id: z.string().uuid(),
    profile_id: z.string().min(1),
    account_id: z.string().min(1),
    subject: z.string().optional(),
    message: z.string().min(1),
});
// The CSV import routes take these optional fields on top of the rows: the id the wizard chose for the whole import (its chunks add to
// one import_runs row), the file name and the number of data rows in the file.
const csvRunFields = {
    import_run_id: z.string().uuid().optional(),
    file_name: z.string().max(255).optional(),
};
const leadsExtendedRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    // Records the import in import_runs (who, from what, when, counts) after the importer has answered. Never throws.
    const record = async (request, source, leadSheetId, result, extra = {}) => {
        if (!leadSheetId || !request.workspace?.id)
            return null;
        const feeding = await campaignsFeedingList(request.workspace.id, leadSheetId).catch(() => []);
        const ok = result?.success !== false;
        return recordImportRun({
            workspaceId: request.workspace.id,
            userId: request.auth?.userId ?? null,
            leadSheetId,
            source,
            runId: extra.runId,
            fileName: extra.fileName,
            status: extra.status ?? (ok ? "completed" : "failed"),
            counts: extra.counts,
            error: ok ? null : String(result?.error?.message ?? result?.error ?? "Import failed"),
            feedsRunningCampaign: feeding.some((c) => c.status === "active"),
        }, fastify.log);
    };
    // An importer that keeps working after it has answered (the "started" runs): the run is opened as "started", and the importer
    // closes it with the number of people added and completed / failed when it ends. `call` receives the importer's `onSettled`.
    const recordBackgroundRun = async (request: any, source: string, leadSheetId: string | undefined, call: (onSettled: (o: ImportOutcome) => void) => Promise<any>, extra: any = {}) => {
        const settler = createRunSettler(request.workspace?.id ?? "", fastify.log);
        let result;
        try {
            result = await call(settler.onSettled);
        }
        catch (err) {
            settler.bind(null);
            throw err;
        }
        let runId = null;
        try {
            runId = await record(request, source, leadSheetId, result, { status: result?.success === false ? "failed" : "started", ...extra });
        }
        finally {
            settler.bind(runId);
        }
        return result;
    };
    // Where an import may write and which LinkedIn account it may run through, checked against the workspace the guard verified.
    // The guard reads top-level ids only and checks campaign_id against campaigns, so it missed two things: an account_id nested in
    // search_params (searches would run through another customer's LinkedIn account) and a campaign_id that is really a lead sheet
    // id (the importers fall back to lead_sheets and would write into another customer's list). Anything not in this workspace is
    // the hidden 404 (a removed account of this workspace is the 409), and nothing is imported. Returns the account row (or null
    // when no account was named), or undefined when the answer has been sent.
    const ownImportRefs = async (request: any, reply: any, refs: { leadSheetId?: string | null; campaignId?: string | null; accountId?: string | null }) => {
        const workspaceId = request.workspace?.id;
        if (refs.leadSheetId) {
            const sheet = await queryOne("SELECT id FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1", [refs.leadSheetId, workspaceId]);
            if (!sheet) {
                request.log?.warn?.({ event: "reference_not_usable", what: "lead sheet", route: request.routeOptions?.url ?? request.url }, "[TENANT] import target not in this workspace");
                reply.code(404).send(notFoundBody("lead sheet"));
                return undefined;
            }
        }
        if (refs.campaignId) {
            const campaign = await queryOne("SELECT id FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [refs.campaignId, workspaceId]);
            const sheet = campaign ? null : await queryOne("SELECT id FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1", [refs.campaignId, workspaceId]);
            if (!campaign && !sheet) {
                request.log?.warn?.({ event: "reference_not_usable", what: "campaign", route: request.routeOptions?.url ?? request.url }, "[TENANT] import target not in this workspace");
                reply.code(404).send(notFoundBody("campaign"));
                return undefined;
            }
        }
        if (!refs.accountId) return null;
        const owned = await ownedOrNotFound(request, reply, { accountId: refs.accountId });
        return owned ? owned.account : undefined;
    };
    // Note: /api/v1/leads/search is declared in leads/index.ts
    // This route is intentionally commented to avoid duplicate route error
    /*
    fastify.post("/api/v1/leads/search", async (request, reply) => {
      const body = searchLeadsBody.parse(request.body);
      const workspaceId = request.headers["x-workspace-id"] as string;
  
      const conditions = [eq(leads.workspaceId, workspaceId)];
      if (body.status) conditions.push(eq(leads.status, body.status));
      if (body.campaign_id) conditions.push(eq(leads.campaignId, body.campaign_id));
  
      const results = await fastify.db
        .select()
        .from(leads)
        .where(and(...conditions))
        .limit(body.limit)
        .offset(body.offset);
  
      return reply.send({ success: true, data: results });
    });
    */
    fastify.post("/api/v1/leads/connect", async (request, reply) => {
        const body = connectBody.parse(request.body);
        // Only this workspace's leads: the id alone used to be enough to change and read another customer's lead.
        await execute("UPDATE leads SET status = ?, updated_at = ? WHERE id = ? AND workspace_id = ?", ["connection_sent", new Date(), body.lead_id, request.workspace?.id]);
        const result = await queryOne("SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1", [body.lead_id, request.workspace?.id]);
        if (!result) {
            return reply.code(404).send({ success: false, error: "Lead not found" });
        }
        captureLeadCreated(fastify, request, { lead_id: body.lead_id, source: "connect" });
        return reply.send({ success: true, data: result });
    });
    // Note: /api/v1/leads/withdraw is declared in leads/index.ts
    /*
    fastify.post("/api/v1/leads/withdraw", async (request, reply) => {
      const { profile_id, account_id, lead_id } = withdrawBody.parse(request.body);
  
      if (lead_id) {
        await fastify.db
          .update(leads)
          .set({ status: "withdrawn", updatedAt: new Date() })
          .where(eq(leads.id, lead_id));
      }
  
      return reply.send({ success: true, withdrawn: true, profile_id });
    });
    */
    // Note: /api/v1/leads/endorse is declared in leads/index.ts
    /*
    fastify.post("/api/v1/leads/endorse", async (request, reply) => {
      const { lead_id, profile_id, account_id, skill_id } = endorseBody.parse(request.body);
  
      const [lead] = await fastify.db.select().from(leads).where(eq(leads.id, lead_id)).limit(1);
      if (!lead) {
        return reply.code(404).send({ success: false, error: "Lead not found" });
      }
  
      return reply.send({
        success: true,
        endorsed: true,
        profile_id,
        skill_id: skill_id || null,
        lead_id,
      });
    });
    */
    fastify.post("/api/v1/leads/import", async (request, reply) => {
        const body = z
            .object({
            profiles: z.array(z.record(z.unknown())).min(1),
            lead_sheet_id: documentIdSchema.optional(),
            campaign_id: documentIdSchema.optional(),
        })
            .refine((value) => Boolean(value.lead_sheet_id || value.campaign_id), {
            message: "Either lead_sheet_id or campaign_id is required",
        })
            .parse(request.body);
        if ((await ownImportRefs(request, reply, { leadSheetId: body.lead_sheet_id, campaignId: body.campaign_id })) === undefined) return reply;
        const result = await importLeadsToCampaign(fastify.db, { ...body, workspace_id: request.workspace?.id }, fastify.log);
        await record(request, "profiles", body.lead_sheet_id, result, {
            counts: { rows_total: body.profiles.length, created_count: result?.imported, duplicate_count: result?.duplicates_skipped },
        });
        const status = result.success ? 200 : 400;
        return reply.code(status).send(result);
    });
    fastify.post("/api/v1/leads/auto-import", async (request, reply) => {
        const body = z.object({
            target_count: importTargetCount,
            search_params: z.record(z.any()),
            campaign_id: documentIdSchema.optional(),
            lead_sheet_id: documentIdSchema.optional(),
        }).parse(request.body);
        const nestedAccountId = typeof body.search_params?.account_id === "string" && body.search_params.account_id ? body.search_params.account_id : null;
        const account = await ownImportRefs(request, reply, { leadSheetId: body.lead_sheet_id, campaignId: body.campaign_id, accountId: nestedAccountId });
        if (account === undefined) return reply;
        // run through the account row that was checked (its own id), never the raw id from the request
        const search_params = account ? { ...body.search_params, account_id: account.id } : body.search_params;
        const result = await recordBackgroundRun(request, "linkedin_search", body.lead_sheet_id, (onSettled: (o: ImportOutcome) => void) => autoImportLeads(fastify.db, { ...body, search_params, workspace_id: request.workspace?.id, onSettled }, fastify.log));
        return reply.send(result);
    });
    const csvImport = async (request, reply) => {
        const body = z.object({
            lead_sheet_id: z.string().uuid(),
            csv_url: z.string().optional(),
            rows: z.array(z.record(z.string())).optional(),
            ...csvRunFields,
        }).parse(request.body);
        const result = await importCsvLeads(fastify.db, {
            lead_sheet_id: body.lead_sheet_id,
            csv_url: body.csv_url,
            rows: body.rows,
        }, fastify.log);
        const runId = await record(request, "csv", body.lead_sheet_id, result, {
            runId: body.import_run_id,
            fileName: body.file_name,
            counts: {
                rows_total: body.rows?.length,
                created_count: result.created_count,
                skipped_count: result.skipped_count,
                duplicate_count: result.duplicate_count,
                invalid_count: result.invalid_count,
            },
        });
        return reply.send({
            success: result.success,
            created_count: result.created_count,
            skipped_count: result.skipped_count,
            duplicate_count: result.duplicate_count,
            invalid_count: result.invalid_count,
            lead_count: result.lead_count,
            error: result.error,
            errors: result.errors,
            import_run_id: runId,
        });
    };
    fastify.post("/api/v1/leads/csv-import", csvImport);
    fastify.post("/api/v1/leads/import-csv", csvImport);
    fastify.post("/api/v1/leads/search-url", async (request, reply) => {
        const body = z.object({
            account_id: z.string().min(1),
            url: z.string().min(1),
            cursor: z.string().nullish(),
            limit: z.number().int().min(1).max(100).optional().default(50),
        }).parse(request.body);
        const result = await searchFromUrl({ ...body, workspace_id: request.workspace?.id }, fastify.log);
        return reply.send(result);
    });
    fastify.post("/api/v1/leads/import-group-members", async (request, reply) => {
        const body = z.object({
            target_count: importTargetCount,
            search_params: z.object({
                account_id: z.string().min(1),
                group_url: z.string().min(1),
            }),
            campaign_id: z.string().uuid().optional(),
            lead_sheet_id: z.string().uuid().optional(),
        }).parse(request.body);
        const account = await ownImportRefs(request, reply, { leadSheetId: body.lead_sheet_id, campaignId: body.campaign_id, accountId: body.search_params.account_id });
        if (account === undefined) return reply;
        // this importer runs to the end before it answers: the run is recorded as it ended, with the people added
        const result = await autoImportGroupMembers(fastify.db, { ...body, search_params: { ...body.search_params, account_id: account.id }, workspace_id: request.workspace?.id }, fastify.log);
        await record(request, "group_members", body.lead_sheet_id, result, { status: result?.success === false ? "failed" : "completed", counts: { created_count: result?.imported_count } });
        return reply.send(result);
    });
    fastify.post("/api/v1/leads/auto-import-url", async (request, reply) => {
        const body = z.object({
            target_count: importTargetCount,
            search_params: z.object({
                account_id: z.string().min(1),
                url: z.string().min(1),
            }),
            campaign_id: z.string().uuid().optional(),
            lead_sheet_id: z.string().uuid().optional(),
        }).parse(request.body);
        const account = await ownImportRefs(request, reply, { leadSheetId: body.lead_sheet_id, campaignId: body.campaign_id, accountId: body.search_params.account_id });
        if (account === undefined) return reply;
        const search_params = { ...body.search_params, account_id: account.id };
        const result = await recordBackgroundRun(request, "linkedin_url", body.lead_sheet_id, (onSettled: (o: ImportOutcome) => void) => autoImportLeadsFromUrl(fastify.db, { ...body, search_params, workspace_id: request.workspace?.id, onSettled }, fastify.log));
        return reply.send(result);
    });
    // Note: /api/v1/leads/import-invitations is declared in leads/index.ts
    /*
    fastify.post("/api/v1/leads/import-invitations", async (request, reply) => {
      const { lead_sheet_id, account_id } = importInvitationsBody.parse(request.body);
  
      const result = await importIncomingInvitations(fastify.db, { lead_sheet_id, account_id }, fastify.log);
      const status = result.success ? 200 : 400;
      return reply.code(status).send(result);
    });
    */
    fastify.post("/api/v1/leads/import-connections", async (request, reply) => {
        const { lead_sheet_id, account_id } = importConnectionsBody.parse(request.body);
        const result = await importExistingConnections(fastify.db, { lead_sheet_id, account_id }, fastify.log);
        // importExistingConnections finishes before it answers: recorded as it ended, with the counts
        await record(request, "connections", lead_sheet_id, result, {
            status: result?.success === false ? "failed" : "completed",
            counts: { created_count: result?.imported_count, duplicate_count: result?.duplicates_skipped },
        });
        if (!result.success) {
            // Map service-layer error codes to appropriate HTTP statuses so
            // the frontend gets a structured error, not a generic 500.
            const code = result.error_code;
            const status = code === "lead_sheet_not_found" || code === "account_not_found"
                ? 404
                : code === "unipile_error"
                    ? 503
                    : 400;
            return reply.code(status).send({
                success: false,
                error: {
                    code: code || "import_failed",
                    message: result.error || "Import failed",
                },
                ...(result.unipile_status ? { upstream_status: result.unipile_status } : {}),
                ...(result.import_status ? { import_status: result.import_status } : {}),
            });
        }
        return reply.send(result);
    });
    // Note: /api/v1/leads/accept-invitation is declared in leads/index.ts
    /*
    fastify.post("/api/v1/leads/accept-invitation", async (request, reply) => {
      const { invitation_id, account_id } = acceptInvitationBody.parse(request.body);
  
      return reply.send({
        success: true,
        accepted: true,
        invitation_id,
        account_id,
      });
    });
    */
    // Note: /api/v1/leads/send-inmail is declared in leads/index.ts
    /*
    fastify.post("/api/v1/leads/send-inmail", async (request, reply) => {
      const { lead_id, profile_id, account_id, subject, message } = sendInMailBody.parse(request.body);
  
      const [lead] = await fastify.db.select().from(leads).where(eq(leads.id, lead_id)).limit(1);
      if (!lead) {
        return reply.code(404).send({ success: false, error: "Lead not found" });
      }
  
      return reply.send({
        success: true,
        sent: true,
        lead_id,
        profile_id,
        account_id,
        subject: subject || null,
      });
    });
    */
    fastify.post("/api/v1/leads/search-sheet", async (request, reply) => {
        const body = z.object({
            lead_sheet_id: z.string().uuid(),
            search_query: z.string().optional(),
            limit: z.number().int().min(1).max(100).optional().default(100),
            offset: z.number().int().min(0).optional().default(0),
        }).parse(request.body);
        const userId = request.auth?.userId;
        const result = await searchLeadsForLeadSheet(fastify.db, { ...body, user_id: userId }, fastify.log);
        return reply.send(result);
    });
    fastify.post("/api/v1/leads/delete-selected", async (request, reply) => {
        const body = z.object({
            lead_ids: z.array(z.string().uuid()),
        }).parse(request.body);
        if (body.lead_ids.length === 0) {
            return reply.send({ success: true, deleted: 0 });
        }
        // Only this workspace's leads: the ids alone used to be enough to delete another customer's leads.
        const placeholders = body.lead_ids.map(() => "?").join(", ");
        const result = await execute(`DELETE FROM leads WHERE workspace_id = ? AND id IN (${placeholders})`, [request.workspace?.id, ...body.lead_ids]);
        return reply.send({ success: true, deleted: result?.affectedRows ?? 0 });
    });
    fastify.post("/api/v1/leads/reset-import-status", async (request, reply) => {
        const body = z.object({
            campaign_id: z.string().uuid(),
        }).parse(request.body);
        const workspaceId = request.headers["x-workspace-id"];
        const campaign = await queryOne("SELECT id, workspace_id FROM campaigns WHERE id = ? LIMIT 1", [body.campaign_id]);
        if (!campaign) {
            return reply.code(404).send({ success: false, error: "Campaign not found" });
        }
        if (campaign.workspace_id !== workspaceId) {
            return reply.code(403).send({ success: false, error: "Forbidden" });
        }
        await execute("UPDATE campaigns SET import_status = ?, import_progress = ?, import_last_error = ? WHERE id = ?", ["idle", 0, null, body.campaign_id]);
        return reply.send({ success: true, reset: true, campaign_id: body.campaign_id });
    });
    fastify.post("/api/v1/leads/search-salesnav", async (request, reply) => {
        const body = z.object({
            account_id: z.string().min(1),
            searchParams: z.record(z.any()),
            cursor: z.string().nullish(),
        }).parse(request.body);
        const result = await searchSalesNavigatorProfiles({ ...body, workspace_id: request.workspace?.id }, fastify.log);
        return reply.send(result);
    });
    fastify.post("/api/v1/leads/search-groups", async (request, reply) => {
        const body = z.object({
            keywords: z.string().min(1),
            account_id: z.string().min(1),
            cursor_id: z.string().optional(),
        }).parse(request.body);
        const result = await searchLinkedInGroups({ ...body, workspace_id: request.workspace?.id }, fastify.log);
        return reply.send(result);
    });
    fastify.post("/api/v1/leads/import-post-engagers", async (request, reply) => {
        const body = z.object({
            target_count: importTargetCount,
            account_id: z.string().min(1),
            social_id: z.string().min(1),
            campaign_id: z.string().uuid().optional(),
            lead_sheet_id: z.string().uuid().optional(),
        }).parse(request.body);
        const account = await ownImportRefs(request, reply, { leadSheetId: body.lead_sheet_id, campaignId: body.campaign_id, accountId: body.account_id });
        if (account === undefined) return reply;
        const result = await recordBackgroundRun(request, "post_engagers", body.lead_sheet_id, (onSettled: (o: ImportOutcome) => void) => autoImportPostEngagers(fastify.db, { ...body, account_id: account.id, workspace_id: request.workspace?.id, onSettled }, fastify.log), {});
        return reply.send(result);
    });
    fastify.get("/api/v1/unipile/filter-params", async (request, reply) => {
        const { account_id, type, keywords } = request.query;
        if (!account_id || !type) {
            return reply.code(400).send({
                success: false,
                error: "account_id and type are required",
            });
        }
        const parameters = await getUnipileFilterParameters(account_id, type, keywords, fastify.log, request.workspace?.id);
        return reply.send({ success: true, data: { parameters } });
    });
};
export default leadsExtendedRoutes;
