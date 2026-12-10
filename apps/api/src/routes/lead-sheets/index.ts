import { query, queryOne, execute } from "@plutomis/db";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { formatLeadSheetForLegacy } from "../../lib/format-lead-sheet.js";
import { mapLeadSheetPayloadToRow } from "../../lib/map-lead-sheet-payload.js";
import { captureLeadSheetImported } from "../../lib/posthog-capture.js";
import { insertLeadSheet, applyLeadSheetUpdate } from "../../services/lead-sheets.service.js";
import { withRealLeadCounts } from "../../services/lead-sheet-counts.service.js";
import { parseIcp } from "../../lib/icp.js";
import { suggestKeywords } from "../../services/job-roles.service.js";
import { ICP_DAILY_SHEET_TYPE, runDailyLeadsForSheet } from "../../services/daily-leads/daily-leads.service.js";
import { dailyLeadsEnabled } from "../../queues/cron-daily-leads.job.js";
import { icpInsights } from "../../lib/icp-insights.js";
import { suggestIcp } from "../../services/daily-leads/icp-suggest.service.js";
import { evidenceEnabled } from "../../services/daily-leads/company-evidence.service.js";

/** The suggestion calls a language model, so one workspace may ask only so often. */
const SUGGEST_LIMIT = 20;
const SUGGEST_WINDOW_MS = 60 * 60 * 1000;
const suggestHits = new Map();

/** Every run, dry or real, talks to LinkedIn, so one sheet may not start runs back to back. */
const RUN_GAP_MS = 5 * 60 * 1000;
const lastRunStart = new Map();

/** The LinkedIn account a daily leads sheet uses must belong to the same workspace, or the sheet could spend someone else's account. */
async function accountBelongsToWorkspace(accountId, workspaceId) {
    if (!accountId)
        return false;
    const account = await queryOne("SELECT id FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? AND workspace_id = ?) LIMIT 1", [accountId, workspaceId]);
    return !!account;
}
export default async function leadSheetRoutes(fastify) {
    // A foreign or missing account / sheet / campaign id in the request answers the same 404 from the guard.
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.get("/api/v1/lead-sheets", async (request, reply) => {
        const workspaceId = request.query.workspace_id || request.workspace?.id;
        if (!workspaceId) {
            reply.code(400).send({ success: false, error: { code: "bad_request", message: "Missing workspace_id" } });
            return;
        }
        const rows = await query(`SELECT * FROM lead_sheets WHERE workspace_id = ?`, [workspaceId]);
        // the people count comes from the leads table, not from the stored counter (which drifts)
        const items = await withRealLeadCounts(workspaceId, rows, request.log);
        reply.send({ success: true, data: items.map((item) => formatLeadSheetForLegacy(item)) });
    });
    fastify.get("/api/v1/lead-sheets/:id", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.query.workspace_id || request.workspace?.id;
        if (!workspaceId) {
            reply.code(400).send({ success: false, error: { code: "bad_request", message: "Missing workspace_id" } });
            return;
        }
        const item = await queryOne(`SELECT * FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId]);
        if (!item) {
            reply.code(404).send({ success: false, error: { code: "not_found", message: "Lead sheet not found" } });
            return;
        }
        const [real] = await withRealLeadCounts(workspaceId, [item], request.log);
        reply.send({ success: true, data: formatLeadSheetForLegacy(real) });
    });
    fastify.post("/api/v1/lead-sheets", async (request, reply) => {
        const workspaceId = request.workspace.id;
        const payload = request.body;
        if (!payload.name) {
            reply.code(400).send({ success: false, error: { code: "bad_request", message: "name is required" } });
            return;
        }
        const sourceType = payload.source_type || payload.type || "manual";
        let icpJson = null;
        let savedIcp = null;
        if (sourceType === ICP_DAILY_SHEET_TYPE) {
            const icp = parseIcp(payload.icp_config);
            if (!icp) {
                reply.code(400).send({ success: false, error: { code: "bad_request", message: "icp_config is missing or invalid" } });
                return;
            }
            const accountId = payload.linkedin_account_id || (Array.isArray(payload.linkedin_account_ids) ? payload.linkedin_account_ids[0] : null);
            if (!(await accountBelongsToWorkspace(accountId, workspaceId))) {
                reply.code(400).send({ success: false, error: { code: "bad_request", message: "a LinkedIn account of this workspace is required" } });
                return;
            }
            icpJson = JSON.stringify(icp);
            savedIcp = icp;
        }
        const { id, row: item } = await insertLeadSheet(workspaceId, payload, { icpJson });
        // the sheet's own keywords work as typed; any that are not on the job roles list are suggested to the admins (never blocks the sheet)
        if (savedIcp)
            await suggestKeywords(savedIcp.job_keywords, { workspaceId, userId: request.auth?.userId ?? null }).catch(() => 0);
        captureLeadSheetImported(fastify, request, {
            sheet_id: id,
            rows: Number(payload.lead_count ?? 0),
        });
        reply.code(201).send({ success: true, data: formatLeadSheetForLegacy(item) });
    });
    fastify.put("/api/v1/lead-sheets/:id", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.workspace.id;
        const payload = request.body || {};
        const existing = await queryOne(`SELECT * FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId]);
        if (!existing) {
            reply.code(404).send({
                success: false,
                error: { code: "not_found", message: "Lead sheet not found" },
            });
            return;
        }
        let savedIcp = null;
        let icpJson = null;
        if (payload.icp_config !== undefined) {
            const icp = existing.type === ICP_DAILY_SHEET_TYPE ? parseIcp(payload.icp_config) : null;
            if (!icp) {
                reply.code(400).send({ success: false, error: { code: "bad_request", message: "icp_config is invalid, or this sheet is not a daily leads sheet" } });
                return;
            }
            icpJson = JSON.stringify(icp);
            savedIcp = icp;
        }
        const nextAccountId = mapLeadSheetPayloadToRow(payload).linkedin_account_id;
        if (existing.type === ICP_DAILY_SHEET_TYPE && nextAccountId && !(await accountBelongsToWorkspace(nextAccountId, workspaceId))) {
            reply.code(400).send({ success: false, error: { code: "bad_request", message: "a LinkedIn account of this workspace is required" } });
            return;
        }
        const item = await applyLeadSheetUpdate(workspaceId, id, payload, { icpJson });
        if (savedIcp)
            await suggestKeywords(savedIcp.job_keywords, { workspaceId, userId: request.auth?.userId ?? null }).catch(() => 0);
        reply.send({ success: true, data: formatLeadSheetForLegacy(item) });
    });
    /** GET /api/v1/lead-sheets/daily-leads-status: whether the Daily ICP leads feature is switched on, so the app only offers it then. */
    fastify.get("/api/v1/lead-sheets/daily-leads-status", async (_request, reply) => {
        reply.send({ success: true, data: { enabled: dailyLeadsEnabled(), search_evidence: evidenceEnabled() } });
    });
    /**
     * POST /api/v1/lead-sheets/icp-suggestion   body: { description }
     * Suggests job titles, decision maker titles, industries and company size from a plain description of what the user sells.
     */
    fastify.post("/api/v1/lead-sheets/icp-suggestion", async (request, reply) => {
        if (!dailyLeadsEnabled()) {
            reply.code(403).send({ success: false, error: { code: "disabled", message: "Daily leads is not switched on" } });
            return;
        }
        const key = request.workspace.id;
        const now = Date.now();
        const recent = (suggestHits.get(key) ?? []).filter((t) => now - t < SUGGEST_WINDOW_MS);
        if (recent.length >= SUGGEST_LIMIT) {
            reply.code(429).send({ success: false, error: { code: "rate_limited", message: "Too many suggestions this hour, try again later" } });
            return;
        }
        recent.push(now);
        suggestHits.set(key, recent);
        try {
            const suggestion = await suggestIcp(request.body?.description);
            reply.send({ success: true, data: suggestion });
        }
        catch (err) {
            const status = err?.statusCode === 400 ? 400 : 503;
            if (status === 503)
                fastify.log.warn({ err: String(err?.message ?? err).slice(0, 300) }, "[ICP_SUGGEST] failed");
            reply.code(status).send({ success: false, error: { code: status === 400 ? "bad_request" : "unavailable", message: status === 400 ? err.message : "Could not get a suggestion right now" } });
        }
    });
    /**
     * GET /api/v1/lead-sheets/:id/icp-insights
     * Which company sizes and industries accepted more or less often than the sheet as a whole. Says nothing until enough leads were contacted.
     */
    fastify.get("/api/v1/lead-sheets/:id/icp-insights", async (request, reply) => {
        const { id } = request.params;
        const sheet = await queryOne("SELECT id, type FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1", [id, request.workspace.id]);
        if (!sheet || sheet.type !== ICP_DAILY_SHEET_TYPE) {
            reply.code(404).send({ success: false, error: { code: "not_found", message: "Lead sheet not found" } });
            return;
        }
        const rows = await query("SELECT company_headcount, company_industry, status FROM leads WHERE lead_sheet_id = ? AND daily_batch_date IS NOT NULL", [id]);
        reply.send({ success: true, data: icpInsights(rows) });
    });
    /**
     * POST /api/v1/lead-sheets/:id/daily-leads/run   body: { dry_run?: boolean }
     * Runs the daily leads funnel for one sheet now. A dry run (the default) shows the leads it would add and writes nothing.
     */
    fastify.post("/api/v1/lead-sheets/:id/daily-leads/run", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.workspace.id;
        if (!dailyLeadsEnabled()) {
            reply.code(403).send({ success: false, error: { code: "disabled", message: "Daily leads is not switched on" } });
            return;
        }
        const dryRun = request.body?.dry_run !== false;
        const previous = lastRunStart.get(id) ?? 0;
        if (Date.now() - previous < RUN_GAP_MS) {
            reply.code(429).send({ success: false, error: { code: "too_soon", message: "Wait a few minutes between runs" } });
            return;
        }
        const exists = await queryOne("SELECT id FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspaceId]);
        if (!exists) {
            reply.code(404).send({ success: false, error: { code: "not_found", message: "Lead sheet not found" } });
            return;
        }
        lastRunStart.set(id, Date.now());
        const outcome = await runDailyLeadsForSheet(id, { dryRun, workspaceId, log: fastify.log });
        const code = { not_found: 404, wrong_type: 400, invalid_icp: 400, no_account: 400, already_running: 409 }[outcome.status] ?? 200;
        if (outcome.status !== "ok")
            lastRunStart.delete(id);
        reply.code(code).send({ success: outcome.status === "ok", data: outcome });
    });
    /**
     * DELETE /api/v1/lead-sheets/:id/cascade
     * Delete lead sheet + all associated leads (used by frontend "Delete with leads" action)
     */
    fastify.delete("/api/v1/lead-sheets/:id/cascade", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.workspace.id;
        const userId = request.auth.userId;
        const leadSheet = await queryOne(`SELECT * FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId]);
        if (!leadSheet) {
            reply.code(404).send({
                success: false,
                error: { code: "not_found", message: "Lead sheet not found" },
            });
            return;
        }
        const workspace = await queryOne(`SELECT * FROM workspaces WHERE id = ? LIMIT 1`, [leadSheet.workspace_id]);
        if (!workspace || workspace.owner_user_id !== userId) {
            reply.code(403).send({
                success: false,
                error: { code: "forbidden", message: "Unauthorized: Cannot delete lead sheets in workspaces you do not own" },
            });
            return;
        }
        const estimatedLeadCount = leadSheet.lead_count || 0;
        Promise.resolve().then(async () => {
            fastify.log.info(`[DELETE_LEAD_SHEET_CASCADE] Background deletion started for lead sheet: ${id}`);
            try {
                const leadResult = await execute(`DELETE FROM leads WHERE lead_sheet_id = ?`, [id]);
                const deletedLeadCount = leadResult?.affectedRows ?? 0;
                fastify.log.info(`[DELETE_LEAD_SHEET_CASCADE] Deleted ${deletedLeadCount} leads`);
                await execute(`DELETE FROM lead_sheets WHERE id = ?`, [id]);
                fastify.log.info(`[DELETE_LEAD_SHEET_CASCADE] Lead sheet ${id} deleted successfully`);
            }
            catch (err) {
                fastify.log.error(`[DELETE_LEAD_SHEET_CASCADE] Background deletion error: ${err.message}`);
            }
        }).catch((err) => {
            fastify.log.error(`[DELETE_LEAD_SHEET_CASCADE] Background deletion error: ${err.message}`);
        });
        reply.send({
            success: true,
            message: "Lead sheet deletion started",
            lead_sheet_id: id,
            lead_count: estimatedLeadCount,
        });
    });
    /**
     * DELETE /api/v1/lead-sheets/:id
     * Delete a lead sheet only (fails if campaigns are using it)
     */
    fastify.delete("/api/v1/lead-sheets/:id", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.workspace.id;
        const userId = request.auth.userId;
        const leadSheet = await queryOne(`SELECT * FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, workspaceId]);
        if (!leadSheet) {
            reply.code(404).send({
                success: false,
                error: { code: "not_found", message: "Lead sheet not found" },
            });
            return;
        }
        const workspace = await queryOne(`SELECT * FROM workspaces WHERE id = ? LIMIT 1`, [leadSheet.workspace_id]);
        if (!workspace || workspace.owner_user_id !== userId) {
            reply.code(403).send({
                success: false,
                error: { code: "forbidden", message: "Unauthorized: Cannot delete lead sheets in workspaces you do not own" },
            });
            return;
        }
        const activeCampaigns = await query(`SELECT id, name FROM campaigns WHERE lead_sheet_id = ? LIMIT 10`, [id]);
        if (activeCampaigns.length > 0) {
            reply.code(400).send({
                success: false,
                error: {
                    code: "bad_request",
                    message: `Cannot delete this lead sheet. ${activeCampaigns.length} campaign(s) are using it. Please remove the lead sheet from those campaigns first.`,
                },
            });
            return;
        }
        await execute(`DELETE FROM leads WHERE lead_sheet_id = ?`, [id]);
        await execute(`DELETE FROM lead_sheets WHERE id = ?`, [id]);
        reply.send({ success: true, message: "Lead sheet deleted" });
    });
}
