import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { query, queryOne, execute } from "@plutomis/db";
import crypto from "node:crypto";
import { captureWorkspaceCreated } from "../../lib/posthog-capture.js";
import { OWNED_BY_MY_INVITEE_SQL } from "../../middleware/workspace-guard.js";
import { getPurgeJob, resumeWorkspacePurges, startWorkspacePurge } from "../../services/workspace-purge.service.js";
import { addWorkspaceOwnerRow, OrgError, workspaceCreationRule } from "../../services/org.service.js";
import { ORG_ADMIN_ACCESS_SQL, schemaMissing } from "../../lib/workspace-role.js";
const workspacesRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.post("/api/v1/workspaces", async (request, reply) => {
        const body = z.object({
            name: z.string().min(1).optional(),
        }).parse(request.body || {});
        const userId = request.auth.userId;
        let workspaceName = body.name;
        if (!workspaceName) {
            workspaceName = "My Workspace";
        }
        // Only an owner or admin of an organization creates workspaces (members are assigned to them); the workspace lands in that org.
        let orgId: string | null = null;
        try {
            orgId = (await workspaceCreationRule(userId)).orgId;
        }
        catch (err) {
            if (err instanceof OrgError) return reply.code(err.status).send(err.body());
            throw err;
        }
        const workspaceId = crypto.randomUUID();
        await execute("INSERT INTO workspaces (id, name, owner_user_id, organization_id, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NOW(), NOW())", [workspaceId, workspaceName, userId, orgId, false]);
        await addWorkspaceOwnerRow(workspaceId, userId);
        const [created] = await query("SELECT * FROM workspaces WHERE id = ? LIMIT 1", [workspaceId]);
        let migratedAccounts = 0;
        let migratedCampaigns = 0;
        const userAccounts = await query("SELECT * FROM linkedin_accounts WHERE user_id = ?", [userId]);
        for (const account of userAccounts) {
            if (account.workspace_id)
                continue;
            try {
                await execute("UPDATE linkedin_accounts SET workspace_id = ? WHERE id = ?", [workspaceId, account.id]);
                migratedAccounts++;
            }
            catch (err) {
                fastify.log.error(`Failed to migrate linkedin account ${account.id}: ${err}`);
            }
        }
        const orphanedCampaigns = await query(`SELECT c.id, c.workspace_id FROM campaigns c
       INNER JOIN linkedin_accounts la ON la.id = c.linkedin_account_id
       WHERE la.user_id = ?`, [userId]);
        for (const campaign of orphanedCampaigns) {
            if (campaign.workspace_id)
                continue;
            try {
                await execute("UPDATE campaigns SET workspace_id = ? WHERE id = ?", [workspaceId, campaign.id]);
                migratedCampaigns++;
                const campaignLeads = await query("SELECT id, workspace_id FROM leads WHERE campaign_id = ?", [campaign.id]);
                for (const lead of campaignLeads) {
                    if (!lead.workspace_id) {
                        await execute("UPDATE leads SET workspace_id = ? WHERE id = ?", [workspaceId, lead.id]);
                    }
                }
            }
            catch (err) {
                fastify.log.error(`Failed to migrate campaign ${campaign.id}: ${err}`);
            }
        }
        captureWorkspaceCreated(fastify, request, { workspace_id: workspaceId });
        return reply.code(201).send({
            success: true,
            data: created,
            migrated: {
                accounts: migratedAccounts,
                campaigns: migratedCampaigns,
            },
        });
    });
    fastify.get("/api/v1/workspaces", async (request, reply) => {
        const userId = request.auth.userId;
        const legacyList = () => query(`SELECT DISTINCT w.* FROM workspaces w
       WHERE w.owner_user_id = ?
       OR w.id IN (
         SELECT assigned_ws.value COLLATE utf8mb4_unicode_ci
         FROM JSON_TABLE(
           (SELECT COALESCE(assigned_workspace_ids, '[]') FROM user_profiles WHERE auth_user_id = ?),
           '$[*]' COLUMNS (value VARCHAR(255) PATH '$')
         ) AS assigned_ws
       )
       OR JSON_CONTAINS(COALESCE(w.member_ids, '[]'), JSON_QUOTE(?))
       OR ${OWNED_BY_MY_INVITEE_SQL}`, [userId, userId, userId, userId]);
        let userWorkspaces;
        try {
            // workspace_members (written by the org routes) and the org admin rule come first; the old rules stay as a read-only fallback
            userWorkspaces = await query(`SELECT DISTINCT w.* FROM workspaces w
       WHERE w.owner_user_id = ?
       OR w.id IN (
         SELECT assigned_ws.value COLLATE utf8mb4_unicode_ci
         FROM JSON_TABLE(
           (SELECT COALESCE(assigned_workspace_ids, '[]') FROM user_profiles WHERE auth_user_id = ?),
           '$[*]' COLUMNS (value VARCHAR(255) PATH '$')
         ) AS assigned_ws
       )
       OR JSON_CONTAINS(COALESCE(w.member_ids, '[]'), JSON_QUOTE(?))
       OR ${OWNED_BY_MY_INVITEE_SQL}
       OR w.id IN (SELECT wm.workspace_id COLLATE utf8mb4_unicode_ci FROM workspace_members wm WHERE wm.user_id = ? AND wm.source <> 'backfill')
       OR ${ORG_ADMIN_ACCESS_SQL}`, [userId, userId, userId, userId, userId, userId]);
        }
        catch (err) {
            if (!schemaMissing(err)) throw err;
            userWorkspaces = await legacyList();
        }
        return reply.send({ success: true, data: userWorkspaces });
    });
    fastify.get("/api/v1/workspaces/:id", async (request, reply) => {
        const { id } = request.params;
        const userId = request.auth.userId;
        const base = `SELECT w.* FROM workspaces w
       WHERE w.id = ?
       AND (w.owner_user_id = ?
        OR w.id IN (
          SELECT assigned_ws.value COLLATE utf8mb4_unicode_ci
          FROM JSON_TABLE(
            (SELECT COALESCE(assigned_workspace_ids, '[]') FROM user_profiles WHERE auth_user_id = ?),
            '$[*]' COLUMNS (value VARCHAR(255) PATH '$')
          ) AS assigned_ws
        )
        OR ${OWNED_BY_MY_INVITEE_SQL}`;
        let workspace;
        try {
            // same rules as the list: workspace_members rows and the org owner/admin rule first, the old rules as the fallback
            workspace = await queryOne(`${base}
        OR w.id IN (SELECT wm.workspace_id COLLATE utf8mb4_unicode_ci FROM workspace_members wm WHERE wm.user_id = ? AND wm.source <> 'backfill')
        OR ${ORG_ADMIN_ACCESS_SQL})
       LIMIT 1`, [id, userId, userId, userId, userId, userId]);
        }
        catch (err) {
            if (!schemaMissing(err)) throw err;
            workspace = await queryOne(`${base})
       LIMIT 1`, [id, userId, userId, userId]);
        }
        if (!workspace) {
            reply.code(404).send({ success: false, error: { code: "not_found", message: "Workspace not found" } });
            return;
        }
        return reply.send({ success: true, data: workspace });
    });

    fastify.post("/api/v1/workspaces/initialize-default", async (request, reply) => {
        const userId = request.auth.userId;
        // Check if workspace already exists (created by /me on first signup)
        const existingWorkspaces = await query("SELECT * FROM workspaces WHERE owner_user_id = ?", [userId]);
        if (existingWorkspaces.length === 0) {
            return reply.code(404).send({
                success: false,
                message: "No workspace found. Call /api/v1/me first to create one.",
            });
        }
        const workspace = existingWorkspaces[0];
        let migratedAccounts = 0;
        let migratedCampaigns = 0;
        // Migrate orphaned LinkedIn accounts
        const userAccounts = await query("SELECT * FROM linkedin_accounts WHERE user_id = ?", [userId]);
        for (const account of userAccounts) {
            if (account.workspace_id)
                continue;
            try {
                await execute("UPDATE linkedin_accounts SET workspace_id = ? WHERE id = ?", [workspace.id, account.id]);
                migratedAccounts++;
            }
            catch (err) {
                fastify.log.error(`Failed to migrate linkedin account ${account.id}: ${err}`);
            }
        }
        // Migrate orphaned campaigns
        const orphanedCampaigns = await query(`SELECT c.id, c.workspace_id FROM campaigns c
       INNER JOIN linkedin_accounts la ON la.id = c.linkedin_account_id
       WHERE la.user_id = ?`, [userId]);
        for (const campaign of orphanedCampaigns) {
            if (campaign.workspace_id)
                continue;
            try {
                await execute("UPDATE campaigns SET workspace_id = ? WHERE id = ?", [workspace.id, campaign.id]);
                migratedCampaigns++;
            }
            catch (err) {
                fastify.log.error(`Failed to migrate campaign ${campaign.id}: ${err}`);
            }
        }
        return reply.send({
            success: true,
            workspace,
            migrated: { accounts: migratedAccounts, campaigns: migratedCampaigns },
        });
    });
    fastify.delete("/api/v1/workspaces/:id", async (request, reply) => {
        const { id } = request.params;
        const userId = request.auth.userId;
        const workspace = await queryOne("SELECT * FROM workspaces WHERE id = ? AND owner_user_id = ? LIMIT 1", [id, userId]);
        if (!workspace) {
            return reply.code(404).send({ success: false, error: "Workspace not found" });
        }
        // Counts for the response only (the rows are removed in the background).
        const countOf = async (sql: string) => Number(((await queryOne(sql, [id])) as any)?.n ?? 0);
        const counts = {
            linkedin_accounts: await countOf("SELECT COUNT(*) AS n FROM linkedin_accounts WHERE workspace_id = ?"),
            campaigns: await countOf("SELECT COUNT(*) AS n FROM campaigns WHERE workspace_id = ?"),
            lead_sheets: await countOf("SELECT COUNT(*) AS n FROM lead_sheets WHERE workspace_id = ?"),
            scheduled_posts: await countOf("SELECT COUNT(*) AS n FROM scheduled_posts WHERE workspace_id = ?"),
        };
        // Access ends now: the workspace row and its members go first (resolveWorkspaceAccess joins workspaces). Everything else the
        // workspace owns is purged in the background, in batches, so a large workspace cannot time out this request.
        await execute("DELETE FROM workspace_members WHERE workspace_id = ?", [id]).catch((err) => {
            if (!schemaMissing(err)) throw err;
        });
        await execute("DELETE FROM workspaces WHERE id = ?", [id]);
        const { jobId } = await startWorkspacePurge({ r2: fastify.r2, log: fastify.log }, id, userId);
        return reply.code(202).send({
            success: true,
            status: "purging",
            job_id: jobId,
            deleted: { workspaces: 1, ...counts },
        });
    });
    // Progress of the background purge started by the delete above; only the person who deleted the workspace can ask.
    fastify.get("/api/v1/workspaces/purge-jobs/:jobId", async (request: FastifyRequest<{ Params: { jobId: string } }> & { auth: { userId: string } }, reply: FastifyReply) => {
        const job = await getPurgeJob(request.params.jobId);
        if (!job || job.requested_by !== request.auth.userId) {
            return reply.code(404).send({ success: false, error: { code: "not_found", message: "Purge job not found" } });
        }
        return reply.send({ success: true, data: { id: job.id, status: job.status, attempts: job.attempts, error: job.error, created_at: job.created_at, finished_at: job.finished_at, stats: job.stats_json ? JSON.parse(job.stats_json) : null } });
    });
    // Pick up purges a restart interrupted (needs migration 224; a no-op without it). Not in tests.
    if (process.env.NODE_ENV !== "test" && !process.env.VITEST) {
        fastify.addHook("onReady", async () => {
            const timer = setTimeout(() => {
                resumeWorkspacePurges({ r2: fastify.r2, log: fastify.log }).catch((err) => fastify.log.warn(`workspace purge resume skipped: ${err?.message}`));
            }, 30_000);
            timer.unref?.();
        });
    }
};
export default workspacesRoutes;
