import { z } from "zod";
import { queryOne } from "@plutomis/db";
import { checkConnectAllowed, resolveWorkspaceOrgId } from "../../services/seat-assignments.service.js";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { listEmailAccounts } from "../../services/list-email-accounts.service.js";
import { connectSmtpAccount } from "../../services/connect-smtp-account.service.js";
import { deleteEmailAccount } from "../../services/delete-email-account.service.js";
import { updateEmailAccountSettings } from "../../services/update-email-account-settings.service.js";
import { testEmailConnection } from "../../services/test-email-connection.service.js";
import { captureEmailAccountConnected } from "../../lib/posthog-capture.js";
import emailComplianceRoutes from "../email-compliance/index.js";
const connectSmtpBody = z.object({
    workspace_id: z.string().uuid(),
    email: z.string().email(),
    smtp_host: z.string().min(1),
    smtp_port: z.number().int().min(1).max(65535).default(587),
    smtp_secure: z.boolean().default(false),
    smtp_user: z.string().min(1),
    smtp_pass: z.string().min(1),
    from_name: z.string().optional(),
    from_email: z.string().email().optional(),
    // IMAP — optional. When omitted, we auto-derive from email domain
    // (gmail.com → imap.gmail.com, outlook.com → outlook.office365.com, etc).
    // Custom IMAP servers (e.g. cPanel/WorkMail) must supply these explicitly.
    imap_host: z.string().min(1).optional(),
    imap_port: z.number().int().min(1).max(65535).optional(),
    imap_secure: z.boolean().optional(),
    // Warmup — when enabled, daily send limit scales from 2 to 50 over 14 days
    // per EMAIL_WARMUP_SCHEDULE. Defaults to false.
    warmup_enabled: z.boolean().default(false),
});
const updateSettingsBody = z.object({
    id: z.string().uuid(),
    email: z.string().email().optional(),
    smtp_host: z.string().min(1).optional(),
    smtp_port: z.number().int().min(1).max(65535).optional(),
    smtp_secure: z.boolean().optional(),
    smtp_user: z.string().min(1).optional(),
    smtp_pass: z.string().min(1).optional(),
    from_name: z.string().optional(),
    from_email: z.string().email().optional(),
    daily_limit: z.number().int().min(1).optional(),
    status: z.enum(["active", "paused"]).optional(),
    imap_host: z.string().min(1).optional(),
    imap_port: z.number().int().min(1).max(65535).optional(),
    imap_secure: z.boolean().optional(),
    warmup_enabled: z.boolean().optional(),
});
const testConnectionBody = z.object({
    workspace_id: z.string().uuid(),
    smtp_host: z.string().min(1),
    smtp_port: z.number().int().min(1).max(65535).default(587),
    smtp_secure: z.boolean().default(false),
    smtp_user: z.string().min(1),
    smtp_pass: z.string().min(1),
    from_email: z.string().email().optional(),
});
const emailAccountsRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    fastify.get("/api/v1/email-accounts", async (request, reply) => {
        // Always the workspace the guard verified (header, query or body), never a raw header: see the PUT below.
        const workspaceId = request.workspace?.id || "";
        if (!workspaceId) {
            return reply.code(401).send({ success: false, error: "Missing workspace ID" });
        }
        const result = await listEmailAccounts(fastify.db, { workspace_id: workspaceId }, fastify.log);
        return reply.send(result);
    });
    fastify.post("/api/v1/email-accounts", async (request, reply) => {
        const body = connectSmtpBody.parse(request.body);
        // Seat gate (org-subscriptions Amendment A): connecting a NEW email account needs a seat with room for it. Saving an address
        // that is already connected in this workspace is an update, not a new account.
        const existing = await queryOne(`SELECT id FROM email_accounts WHERE workspace_id = ? AND email_address = ? LIMIT 1`, [body.workspace_id, body.email]);
        if (!existing) {
            const seatCheck = await checkConnectAllowed(request.auth.userId, await resolveWorkspaceOrgId(body.workspace_id), "email");
            if (!seatCheck.ok) {
                return reply.code(seatCheck.status).send({ success: false, error: { code: seatCheck.code, message: seatCheck.message } });
            }
        }
        const result = await connectSmtpAccount(fastify.db, { ...body, user_id: request.auth.userId ?? body.user_id }, fastify.log);
        if (result.success) {
            const accountId = (result as any)?.data?.id ?? (result as any)?.id ?? body.email;
            captureEmailAccountConnected(fastify, request, { account_id: accountId, provider: "smtp" });
        }
        const status = result.success ? 201 : 400;
        return reply.code(status).send(result);
    });
    fastify.put("/api/v1/email-accounts/:id", async (request, reply) => {
        const { id } = request.params;
        const body = updateSettingsBody.parse({
            ...(typeof request.body === "object" && request.body !== null ? request.body : {}),
            id,
        });
        // The workspace the guard verified. It used to be the raw header (undefined when the caller sent ?workspace_id= instead), and
        // the service skipped its workspace check without one, so another workspace's mailbox could be repointed by id.
        const workspaceId = request.workspace?.id;
        const result = await updateEmailAccountSettings(fastify.db, { ...body, workspace_id: workspaceId }, fastify.log);
        const status = result.success ? 200 : 400;
        return reply.code(status).send(result);
    });
    fastify.delete("/api/v1/email-accounts/:id", async (request, reply) => {
        const { id } = request.params;
        const workspaceId = request.workspace?.id || "";
        const result = await deleteEmailAccount(fastify.db, { id, workspace_id: workspaceId }, fastify.log);
        const status = result.success ? 200 : 404;
        return reply.code(status).send(result);
    });
    fastify.post("/api/v1/email-accounts/:id/refresh", async (request, reply) => {
        const { id } = request.params;
        // Same as the PUT: the verified workspace, so a refresh can never log in with another workspace's stored password.
        const workspaceId = request.workspace?.id;
        const result = await connectSmtpAccount(fastify.db, { id, is_refresh: true, workspace_id: workspaceId, user_id: request.auth.userId }, fastify.log);
        const status = result.success ? 200 : 400;
        return reply.code(status).send(result);
    });
    fastify.post("/api/v1/email-accounts/test", async (request, reply) => {
        const body = testConnectionBody.parse(request.body);
        const result = await testEmailConnection(body, fastify.log);
        return reply.send(result);
    });
    // DNS check, deliverability and suppression list (consent ledger, migration 221): registered after the hooks above, so they inherit them.
    await fastify.register(emailComplianceRoutes);
};
export default emailAccountsRoutes;
