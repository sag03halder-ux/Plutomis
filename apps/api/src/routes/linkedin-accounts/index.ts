import { z } from "zod";
import { query, queryOne, execute } from "@plutomis/db";
import { verifyWorkspaceAccess, userCanAccessWorkspace } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { retireLinkedInAccounts } from "../../lib/linkedin-account-lifecycle.js";
import { moveLinkedInAccount as moveLinkedInAccountToWorkspace, MoveRefused } from "../../lib/linkedin-account-move.js";
import { getUnipileConfig, unipileFetch, applyUnipileAuthDomain } from "../../lib/unipile.js";
import { formatLinkedInAccountForLegacy } from "../../lib/format-linkedin-account.js";
import { isWebhookSecretValid, withWebhookSecret } from "../../lib/webhook-secret.js";
import { checkConnectAllowed, isOverLimits, resolveWorkspaceOrgId } from "../../services/seat-assignments.service.js";
import { classifyLinkedInAccount } from "../../lib/linkedin-account-type.js";
import { captureLinkedInConnected, captureLinkedInDisconnected } from "../../lib/posthog-capture.js";
import { LINKEDIN_WEEKLY_LIMIT_KEYS } from "@plutomis/shared-constants";
import { limitInt, parseWithViolations } from "../../lib/limits-zod.js";
import { LINKEDIN_CLAIMED_CODE, LINKEDIN_CLAIMED_MESSAGE, connectRefusalOf, dismissBlocks, latestUnseenBlock, recentBlockNoticeFor } from "../../lib/linkedin-identity-claims.js";
import { logSafeRequestUrl } from "../../lib/log-safe-url.js";
import { InviteError, createInvite, listInvites, markInviteConnected, markInviteRefused, publicLookup, revokeInvite, startFromInvite } from "../../services/linkedin-connect-invites.service.js";
import { primaryAppUrl } from "../../lib/app-url.js";
import { LinkedInServiceError, plainLinkedInMessage } from "../../lib/provider-errors.js";
const connectInviteBody = z.object({
    workspace_id: z.string().min(1).max(191),
    label: z.string().trim().max(80).nullish(),
    expires_in_hours: z.union([z.literal(24), z.literal(72), z.literal(168)]).optional(),
});
const generateAuthLinkBody = z.object({
    workspace_id: z.string().uuid(),
    redirect_url: z.string().url().optional(),
});
// Weekly limits come from the shared registry (10 to 200, the range the Accounts sliders allow);
// 0 and anything below 10 is invalid, not "off". Strict: a field that is not listed is a 400, not silently dropped.
// The delay fields are stored as sent and are not enforced anywhere.
const updateAccountDataBody = z.object({
    account_id: z.string(),
    weekly_connection_limit: limitInt(LINKEDIN_WEEKLY_LIMIT_KEYS.weekly_connection_limit).optional(),
    weekly_message_limit: limitInt(LINKEDIN_WEEKLY_LIMIT_KEYS.weekly_message_limit).optional(),
    weekly_inmail_limit: limitInt(LINKEDIN_WEEKLY_LIMIT_KEYS.weekly_inmail_limit).optional(),
    connection_min_delay: z.number().int().optional(),
    connection_max_delay: z.number().int().optional(),
    message_min_delay: z.number().int().optional(),
    message_max_delay: z.number().int().optional(),
    inmail_min_delay: z.number().int().optional(),
    inmail_max_delay: z.number().int().optional(),
}).strict();
const refreshAccountDataBody = z.object({
    account_id: z.string(),
});
// Body's `account_id` is the Unipile account id (matches what the frontend
// passes after a refresh), not the internal DB UUID. Accept any string and
// look it up by the `account_id` column first, falling back to the internal
// `id` for safety — mirrors the refresh-data handler below.
const verifySalesNavBody = z.object({
    account_id: z.string(),
});
const refreshAccountDetailsQuery = z.object({ account_id: z.string().min(1).max(255) });
const moveAccountBody = z.object({
    account_id: z.string().uuid(),
    target_workspace_id: z.string().uuid(),
    // true: answer with what would move and what blocks it, and change nothing
    dry_run: z.boolean().optional(),
});
// Generates a Unipile hosted-auth link for RECONNECTING an existing LinkedIn
// account (vs. creating a new one). The body's `account_id` is our INTERNAL
// DB UUID; we look it up to obtain Unipile's account id (stored in
// `linkedin_accounts.account_id` column) and forward THAT as the
// `reconnect_account` field on the Unipile API call.
const generateReconnectLinkBody = z.object({
    account_id: z.string().uuid(),
    redirect_url: z.string().url().optional(),
});
/**
 * The account must belong to a workspace the caller can open. These handlers looked accounts up by id alone, so
 * anyone holding an account id (they appear in other responses) could read it, change its limits, refresh it,
 * disconnect it from LinkedIn, or move it with all its campaigns and leads into their own workspace.
 * Answers "not found" for both missing and foreign accounts so ids cannot be probed.
 */
async function callerOwnsAccount(request, account): Promise<boolean> {
    if (!account) return false;
    return userCanAccessWorkspace(request.auth?.userId, account.workspace_id);
}

const linkedinAccountsRoutes = async (fastify) => {
    // A foreign or missing account id in the request answers the same 404 from the guard (no existence leak).
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", async (request, reply) => {
        const cfg = request.routeOptions.config ?? {};
        if (cfg.skipAuth)
            return;
        return fastify.authenticate(request, reply);
    });
    fastify.addHook("preHandler", async (request, reply) => {
        const cfg = request.routeOptions.config ?? {};
        if (cfg.skipAuth)
            return;
        if (cfg.skipWorkspaceAccess)
            return;
        return verifyWorkspaceAccess(request, reply);
    });
    // All LinkedIn account endpoints require a fresh seat-subscription
    // verification (seats_verified_at within 24h) to prevent DB tampering.
    // The OAuth callback is the one exception — it completes a flow the
    // user already started with auth-link, so we don't want to block
    // them mid-flow. Set routeOptions.config.skipSeatsCheck = true on
    // any route that should bypass this.
    // One handler behind both paths (the app calls generate-auth-link). Any member of the workspace may start a connection: the seat rules below decide
    // whether this person may add an account. Before, generate-auth-link let only the workspace's single owner through, so a team member who held a
    // seat (for example after a workspace merge) was refused with "Workspace not found or access denied".
    const startLinkedInConnect = async (request, reply) => {
        const { workspace_id, redirect_url } = generateAuthLinkBody.parse(request.body);
        if (!(await userCanAccessWorkspace(request.auth.userId, workspace_id))) {
            return reply.code(403).send({ success: false, error: "Workspace not found or access denied" });
        }
        // Seat gate (org-subscriptions R5): a pooled organization cannot connect more accounts than it has seats. The legacy shared
        // organization and people without an organization are never newly blocked (see services/seat-pool.service.ts).
        {
            const seatCheck = await checkConnectAllowed(request.auth.userId, await resolveWorkspaceOrgId(workspace_id), "linkedin");
            if (!seatCheck.ok) {
                return reply.code(seatCheck.status).send({
                    success: false,
                    error: { code: seatCheck.code, message: seatCheck.message },
                });
            }
        }
        const { apiKey, apiUrl } = getUnipileConfig();
        const appUrl = primaryAppUrl();
        const userId = request.auth.userId;
        // Match v1: UnipileCallback expects status, user_id, workspace_id
        const successRedirect = redirect_url || `${appUrl}/UnipileCallback?status=success&user_id=${userId}&workspace_id=${workspace_id}`;
        const failureRedirect = `${appUrl}/UnipileCallback?status=failure`;
        const notifyUrl = withWebhookSecret(`${appUrl}/api/v1/linkedin-accounts/callback`);
        // Match v1: 24-hour expiry, pipe-separated name
        const expiresOn = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        const payload = {
            type: "create",
            providers: ["LINKEDIN"],
            api_url: apiUrl,
            expiresOn,
            name: `${userId}|${workspace_id}`,
            success_redirect_url: successRedirect,
            failure_redirect_url: failureRedirect,
            notify_url: notifyUrl,
            bypass_success_screen: true,
        };
        const res = await fetch(`${apiUrl}/api/v1/hosted/accounts/link`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                accept: "application/json",
                "X-API-KEY": apiKey,
            },
            body: JSON.stringify(payload),
        });
        const text = await res.text();
        let body;
        try {
            body = JSON.parse(text);
        }
        catch {
            body = text;
        }
        if (!res.ok) {
            fastify.log.error(`Unipile hosted auth error: ${res.status} ${text}`);
            if (res.status === 401) {
                return reply.code(503).send({
                    success: false,
                    error: {
                        code: "unipile_unauthorized",
                        message: "LinkedIn integration credentials are invalid or expired. Please contact support."
                    }
                });
            }
            return reply.code(res.status).send({ success: false, error: plainLinkedInMessage(res.status) });
        }
        const data = body;
        return reply.send({ success: true, url: applyUnipileAuthDomain(data.url) });
    };
    fastify.post("/api/v1/linkedin-accounts/auth-link", startLinkedInConnect);
    fastify.post("/api/v1/linkedin-accounts/generate-auth-link", startLinkedInConnect);

    // ---- connect links (migration 199): a member sends a link, the person who gets it connects their LinkedIn without a Plutomis account ----
    const inviteFail = (reply: any, err: unknown) => {
        if (err instanceof InviteError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
        throw err;
    };
    fastify.post("/api/v1/linkedin-accounts/connect-invites", async (request: any, reply: any) => {
        const body = connectInviteBody.safeParse(request.body ?? {});
        if (!body.success) return reply.code(400).send({ success: false, error: { code: "invalid", message: "Check the label and the expiry." } });
        if (!(await userCanAccessWorkspace(request.auth.userId, body.data.workspace_id))) {
            return reply.code(403).send({ success: false, error: { code: "forbidden", message: "Workspace not found or access denied" } });
        }
        try {
            const invite = await createInvite({ userId: request.auth.userId, workspaceId: body.data.workspace_id, label: body.data.label ?? null, expiresInHours: body.data.expires_in_hours });
            return reply.header("cache-control", "no-store").send({ success: true, invite });
        } catch (err) {
            return inviteFail(reply, err);
        }
    });
    fastify.get("/api/v1/linkedin-accounts/connect-invites", async (request: any, reply: any) => {
        const workspaceId = String(request.query?.workspace_id ?? "");
        if (!workspaceId || !(await userCanAccessWorkspace(request.auth.userId, workspaceId))) {
            return reply.code(403).send({ success: false, error: { code: "forbidden", message: "Workspace not found or access denied" } });
        }
        return reply.send({ success: true, invites: await listInvites(workspaceId) });
    });
    fastify.post("/api/v1/linkedin-accounts/connect-invites/:id/revoke", async (request: any, reply: any) => {
        const workspaceId = String(request.body?.workspace_id ?? "");
        if (!workspaceId || !(await userCanAccessWorkspace(request.auth.userId, workspaceId))) {
            return reply.code(403).send({ success: false, error: { code: "forbidden", message: "Workspace not found or access denied" } });
        }
        try {
            await revokeInvite({ workspaceId, inviteId: String(request.params.id), userId: request.auth.userId });
            return reply.send({ success: true });
        } catch (err) {
            return inviteFail(reply, err);
        }
    });
    // public: the token is the credential, every unknown token is the same 404; rate limited per client
    const publicInvite = { config: { skipAuth: true, skipWorkspaceAccess: true, skipSeatsCheck: true, rateLimit: { max: 30, timeWindow: 60_000 } } };
    fastify.get("/api/v1/linkedin-connect/:token", publicInvite, async (request: any, reply: any) => {
        try {
            return reply.header("cache-control", "no-store").send({ success: true, ...(await publicLookup(request.params.token)) });
        } catch (err) {
            return inviteFail(reply, err);
        }
    });
    fastify.post("/api/v1/linkedin-connect/:token/start", { config: { ...publicInvite.config, rateLimit: { max: 10, timeWindow: 60_000 } } }, async (request: any, reply: any) => {
        try {
            return reply.header("cache-control", "no-store").send({ success: true, ...(await startFromInvite(request.params.token)) });
        } catch (err) {
            return inviteFail(reply, err);
        }
    });
    fastify.post("/api/v1/linkedin-accounts/reconnect-link", async (request, reply) => {
        const { account_id, redirect_url } = generateReconnectLinkBody.parse(request.body);
        const userId = request.auth.userId;
        // `account_id` here is our INTERNAL DB UUID (the primary key of
        // `linkedin_accounts`). Join to workspaces to verify the caller
        // owns the workspace this account belongs to.
        const account = await queryOne(`SELECT la.id, la.account_id AS unipile_account_id, la.workspace_id, la.user_id, w.owner_user_id
             FROM linkedin_accounts la
             JOIN workspaces w ON w.id = la.workspace_id
             WHERE la.removed_at IS NULL AND la.id = ? LIMIT 1`, [account_id]);
        // the person who connected the account, or the workspace owner, may reconnect it (a team member could not reconnect their own account before)
        if (!account || (account.owner_user_id !== userId && account.user_id !== userId)) {
            return reply.code(404).send({ success: false, error: "Account not found or access denied" });
        }
        if (!account.unipile_account_id) {
            return reply.code(400).send({ success: false, error: "This account is not fully connected, so it cannot be reconnected from here. Remove it and connect it again." });
        }
        const { apiKey, apiUrl } = getUnipileConfig();
        const appUrl = primaryAppUrl();
        const successRedirect = redirect_url ||
            `${appUrl}/UnipileCallback?status=success&user_id=${userId}&workspace_id=${account.workspace_id}`;
        const failureRedirect = `${appUrl}/UnipileCallback?status=failure`;
        const notifyUrl = withWebhookSecret(`${appUrl}/api/v1/linkedin-accounts/callback`);
        const expiresOn = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        // CRITICAL: `reconnect_account` must be Unipile's account id (stored
        // in our `linkedin_accounts.account_id` column), NOT our DB UUID.
        const payload = {
            type: "reconnect",
            reconnect_account: account.unipile_account_id,
            api_url: apiUrl,
            expiresOn,
            name: `${userId}|${account.workspace_id}`,
            success_redirect_url: successRedirect,
            failure_redirect_url: failureRedirect,
            notify_url: notifyUrl,
            bypass_success_screen: true,
        };
        const res = await fetch(`${apiUrl}/api/v1/hosted/accounts/link`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                accept: "application/json",
                "X-API-KEY": apiKey,
            },
            body: JSON.stringify(payload),
        });
        const text = await res.text();
        let body;
        try {
            body = JSON.parse(text);
        }
        catch {
            body = text;
        }
        if (!res.ok) {
            fastify.log.error(`Unipile reconnect error: ${res.status} ${text}`);
            if (res.status === 401) {
                return reply.code(503).send({
                    success: false,
                    error: {
                        code: "unipile_unauthorized",
                        message: "LinkedIn integration credentials are invalid or expired. Please contact support.",
                    },
                });
            }
            return reply.code(res.status).send({ success: false, error: plainLinkedInMessage(res.status) });
        }
        return reply.send({ success: true, url: applyUnipileAuthDomain(body.url) });
    });
    fastify.post("/api/v1/linkedin-accounts/callback", { config: { skipAuth: true, skipSeatsCheck: true } }, async (request, reply) => {
        // Handles BOTH:
        // 1. Unipile's native webhook POST (account_id, name: "userId|workspace_id")
        // 2. Frontend UnipileCallback page POST (action: "create_from_callback", account_id, user_id, workspace_id)
        const receivedAt = new Date().toISOString();
        const body = request.body;
        // Capture EVERYTHING we can about this request for post-mortem debugging
        fastify.log.info({
            receivedAt,
            event: "unipile_callback_received",
            // the notify_url may carry ?secret=, keep it out of the logs
            path: request.url.split("?")[0],
            method: request.method,
            headers: {
                "content-type": request.headers["content-type"],
                "user-agent": request.headers["user-agent"],
                "x-api-key": request.headers["x-api-key"] ? "[REDACTED]" : undefined,
                "x-forwarded-for": request.headers["x-forwarded-for"],
            },
            query: { ...request.query, secret: undefined },
            body,
        }, "[UNIPILE_CALLBACK] Received POST /api/v1/linkedin-accounts/callback");
        const { handleUnipileWebhook } = await import("../../services/unipile-webhook.service.js");
        try {
            // Path B: Frontend invokeFunction call (matches v1)
            if (body.action === "create_from_callback") {
                // This path used to trust `user_id` / `workspace_id` from the body with no session, so anyone who knew a
                // user's and workspace's ids (both appear in the redirect URL) could attach an account in their name. The
                // landing page already sends the session cookie: require it, and require it to be the user named.
                await fastify.authenticate(request, reply);
                if (reply.sent)
                    return reply;
                if (request.auth?.userId !== body.user_id) {
                    fastify.log.warn({ claimed: body.user_id, actual: request.auth?.userId }, "[UNIPILE_CALLBACK] Refusing create_from_callback: user_id is not the signed-in user");
                    return reply.code(403).send({ success: false, error: "user_id does not match the signed-in user" });
                }
                const { account_id, user_id, workspace_id } = body;
                fastify.log.info({ account_id, user_id, workspace_id, path: "create_from_callback" }, "[UNIPILE_CALLBACK] Path B: create_from_callback action detected");
                if (account_id && user_id && workspace_id) {
                    try {
                        await handleUnipileWebhook(null, { action: "create_from_callback", account_id, user_id, workspace_id }, fastify.log);
                        await warnIfOverSeats(fastify.log, user_id, workspace_id);
                        fastify.log.info({ account_id, user_id, workspace_id }, "[UNIPILE_CALLBACK] ✅ Account created successfully from callback");
                        captureLinkedInConnected(fastify, request, { account_id });
                        return reply.send({ success: true, message: "Account created successfully from callback." });
                    }
                    catch (err) {
                        // a LinkedIn person already connected by a different Plutomis user: 409 with a code the page shows in words (nothing about the other account)
                        // (the notice from Unipile may have refused and deleted this account first, then the account is gone here: the recorded block answers)
                        // (or: the same user has it live in another workspace; connecting never moves an account, code linkedin_in_other_workspace)
                        const refusal = connectRefusalOf(err) ?? (await recentBlockNoticeFor(user_id, account_id));
                        if (refusal) {
                            fastify.log.warn({ account_id, user_id, workspace_id, code: refusal.code }, "[UNIPILE_CALLBACK] create_from_callback refused");
                            return reply.code(409).send({ success: false, error: { code: refusal.code, message: refusal.message } });
                        }
                        const errMsg = err instanceof Error ? err.message : String(err);
                        fastify.log.error({ err, account_id, user_id, workspace_id, errMsg }, "[UNIPILE_CALLBACK] ❌ create_from_callback failed");
                        return reply.code(500).send({ success: false, error: errMsg });
                    }
                }
                fastify.log.warn({ body }, "[UNIPILE_CALLBACK] create_from_callback missing required fields");
                return reply.code(400).send({ success: false, error: "Missing account_id, user_id, or workspace_id" });
            }
            // Path A: Unipile native webhook. When a webhook secret is configured the notify_url carries it (see
            // withWebhookSecret); without this check anyone could post `{account_id, name: "victim|workspace"}`.
            if (!isWebhookSecretValid(request)) {
                fastify.log.warn({ url: request.url.split("?")[0] }, "[UNIPILE_CALLBACK] Rejected native callback: missing or wrong webhook secret");
                return reply.code(401).send({ success: false, error: "Invalid webhook secret" });
            }
            const accountId = body.account_id;
            const name = body.name;
            const status = body.status ?? "(missing)";
            fastify.log.info({
                path: "native_webhook",
                accountId,
                name,
                status,
                hasPipe: name?.includes("|"),
            }, "[UNIPILE_CALLBACK] Path A: Unipile native webhook payload");
            if (accountId && name && name.includes("|")) {
                const [userId, workspaceId] = name.split("|");
                fastify.log.info({ accountId, userId, workspaceId }, "[UNIPILE_CALLBACK] Extracted userId/workspaceId from name, calling handleUnipileWebhook");
                try {
                    await handleUnipileWebhook(null, { action: "create_from_callback", account_id: accountId, user_id: userId, workspace_id: workspaceId }, fastify.log);
                    await warnIfOverSeats(fastify.log, userId, workspaceId);
                    // a connect link (migration 199): this is the path Unipile's notice takes, so the link is marked here
                    await markInviteConnected(name, accountId, fastify.log);
                    fastify.log.info({ accountId, userId, workspaceId }, "[UNIPILE_CALLBACK] ✅ Account created from Unipile native webhook");
                    captureLinkedInConnected(fastify, request, { account_id: accountId });
                }
                catch (err) {
                    const refusal = connectRefusalOf(err);
                    if (refusal) {
                        // already cleaned up (account deleted at Unipile, block recorded); the person sees it on the Accounts page
                        await markInviteRefused(name, refusal.code, fastify.log);
                        fastify.log.warn({ accountId, userId, workspaceId, code: refusal.code }, "[UNIPILE_CALLBACK] native notice refused");
                        return reply.send({ success: true });
                    }
                    const errMsg = err instanceof Error ? err.message : String(err);
                    fastify.log.error({ err, accountId, userId, workspaceId, name, errMsg }, "[UNIPILE_CALLBACK] ❌ Failed to process Unipile webhook");
                    // Still return 200 so Unipile doesn't retry on bad data
                }
            }
            else {
                fastify.log.warn({ body }, "[UNIPILE_CALLBACK] Path A: Missing account_id or name (or name has no '|') — no account created");
            }
            // Return 200 so Unipile doesn't retry
            return reply.send({ success: true });
        }
        catch (outerErr) {
            const errMsg = outerErr instanceof Error ? outerErr.message : String(outerErr);
            fastify.log.error({ err: outerErr, body, errMsg }, "[UNIPILE_CALLBACK] ❌ Unhandled exception in callback handler");
            return reply.code(500).send({ success: false, error: errMsg });
        }
    });
    // The result of a connect that was refused because the LinkedIn account already belongs to a different Plutomis account (the hosted
    // flow ends in a notice from Unipile that no page waits for, so the Accounts page asks for it). Only the signed-in user's own, and no
    // detail about the other account.
    fastify.get("/api/v1/linkedin-accounts/connect-result", { config: { skipWorkspaceAccess: true, skipSeatsCheck: true } }, async (request, reply) => {
        return reply.send({ success: true, data: { blocked: await latestUnseenBlock(request.auth.userId) } });
    });
    fastify.post("/api/v1/linkedin-accounts/connect-result/dismiss", { config: { skipWorkspaceAccess: true, skipSeatsCheck: true } }, async (request, reply) => {
        await dismissBlocks(request.auth.userId);
        return reply.send({ success: true });
    });
    // Browser redirect landing — passes through to frontend /UnipileCallback
    // (success/failure_redirect point to frontend pages, not here)
    fastify.get("/api/v1/linkedin-accounts/callback", { config: { skipAuth: true, skipSeatsCheck: true } }, async (request, reply) => {
        const query = request.query;
        const status = query.status;
        const userId = query.user_id;
        const workspaceId = query.workspace_id;
        const error = query.error;
        const appUrl = primaryAppUrl();
        fastify.log.info({
            event: "unipile_callback_get",
            // the raw query is not logged: the notify_url (this same path) carries ?secret=. The path keeps the query keys.
            path: logSafeRequestUrl(request),
            status,
            userId,
            workspaceId,
            error,
        }, "[UNIPILE_CALLBACK] GET /api/v1/linkedin-accounts/callback (browser redirect)");
        if (status === "failure" || error) {
            fastify.log.info({ userId, workspaceId, error }, "[UNIPILE_CALLBACK] Browser redirect → failure");
            return reply.redirect(`${appUrl}/linkedin/accounts?error=auth_failed`);
        }
        if (status === "success" && userId && workspaceId) {
            fastify.log.info({ userId, workspaceId }, "[UNIPILE_CALLBACK] Browser redirect → success → frontend /UnipileCallback");
            return reply.redirect(`${appUrl}/UnipileCallback?status=success&user_id=${userId}&workspace_id=${workspaceId}`);
        }
        fastify.log.warn({ query }, "[UNIPILE_CALLBACK] Browser redirect → /linkedin/accounts (no status)");
        return reply.redirect(`${appUrl}/linkedin/accounts`);
    });
    fastify.get("/api/v1/linkedin-accounts", async (request, reply) => {
        const userId = request.auth.userId;
        const queryParams = request.query;
        const filterUserId = queryParams.user_id || queryParams.userId;
        const workspaceId = queryParams.workspace_id ||
            queryParams.workspaceId ||
            request.headers["x-workspace-id"] ||
            "";
        let accounts;
        if (filterUserId) {
            if (filterUserId !== userId) {
                return reply.code(403).send({
                    success: false,
                    error: { code: "forbidden", message: "Cannot list another user's accounts" },
                });
            }
            accounts = await query("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (user_id = ?)", [userId]);
        }
        else if (workspaceId) {
            accounts = await query("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ?)", [workspaceId]);
        }
        else {
            reply.code(400).send({
                success: false,
                error: { code: "bad_request", message: "Missing workspace_id or user_id" },
            });
            return;
        }
        // Resolve workspace names for display
        let workspaceName = "Default workspace";
        if (workspaceId) {
            const ws = await queryOne("SELECT name FROM workspaces WHERE id = ? LIMIT 1", [workspaceId]);
            if (ws)
                workspaceName = ws.name;
        }
        return reply.send({
            success: true,
            data: accounts.map((a) => formatLinkedInAccountForLegacy(a, workspaceName)),
        });
    });
    // What is attached to an account, for the "Disconnect" confirmation: counts only. Registered before /:id (a fixed path wins over a parameter).
    fastify.get("/api/v1/linkedin-accounts/usage", async (request, reply) => {
        const { account_id } = refreshAccountDetailsQuery.parse(request.query);
        const account = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND ((id = ? OR account_id = ?) AND workspace_id = ?) LIMIT 1", [account_id, account_id, request.workspace.id]);
        if (!(await callerOwnsAccount(request, account))) {
            return reply.code(404).send({ success: false, error: "Account not found" });
        }
        const json = "JSON_CONTAINS(COALESCE(NULLIF(linkedin_account_ids, ''), '[]'), JSON_QUOTE(?))";
        const [campaigns, activeCampaigns, lists, leads] = await Promise.all([
            queryOne(`SELECT COUNT(*) AS n FROM campaigns WHERE workspace_id = ? AND (linkedin_account_id = ? OR ${json})`, [account.workspace_id, account.id, account.id]),
            queryOne(`SELECT COUNT(*) AS n FROM campaigns WHERE workspace_id = ? AND status = 'active' AND (linkedin_account_id = ? OR ${json})`, [account.workspace_id, account.id, account.id]),
            queryOne(`SELECT COUNT(*) AS n FROM lead_sheets WHERE workspace_id = ? AND (linkedin_account_id = ? OR ${json})`, [account.workspace_id, account.id, account.id]),
            queryOne(`SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND assigned_account_id = ?`, [account.workspace_id, account.id]),
        ]) as any[];
        return reply.send({
            success: true,
            data: { campaigns: Number(campaigns?.n ?? 0), active_campaigns: Number(activeCampaigns?.n ?? 0), lists: Number(lists?.n ?? 0), leads: Number(leads?.n ?? 0) },
        });
    });
    fastify.get("/api/v1/linkedin-accounts/:id", async (request, reply) => {
        const { id } = request.params;
        const account = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1", [id]);
        if (!(await callerOwnsAccount(request, account))) {
            return reply.code(404).send({ success: false, error: "Account not found" });
        }
        return reply.send({ success: true, data: formatLinkedInAccountForLegacy(account) });
    });
    fastify.delete("/api/v1/linkedin-accounts", async (request, reply) => {
        const { account_id } = refreshAccountDataBody.parse(request.body);
        const existing = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (account_id = ? OR id = ?) LIMIT 1", [account_id, account_id]);
        if (!(await callerOwnsAccount(request, existing))) {
            return reply.code(404).send({ success: false, error: "Account not found" });
        }
        const internalId = existing.id;
        // campaigns that name the account in the single column OR only inside the list of accounts (both paused: neither can send any more)
        const referencingCampaigns = await query("SELECT id FROM campaigns WHERE workspace_id = ? AND (linkedin_account_id = ? OR JSON_CONTAINS(COALESCE(NULLIF(linkedin_account_ids, ''), '[]'), JSON_QUOTE(?)))", [existing.workspace_id, internalId, internalId]);
        let pausedCampaignsCount = 0;
        if (referencingCampaigns.length > 0) {
            const now = new Date();
            for (const campaign of referencingCampaigns) {
                // campaigns has no end_date column; updated_at records when it was paused.
                await execute("UPDATE campaigns SET status = ?, updated_at = ? WHERE id = ?", ["paused", now, campaign.id]);
                pausedCampaignsCount++;
            }
        }
        try {
            const { apiKey, apiUrl } = getUnipileConfig();
            const unipileUrl = `${apiUrl}/api/v1/accounts/${account_id}`;
            const res = await fetch(unipileUrl, {
                method: "DELETE",
                headers: {
                    accept: "application/json",
                    "X-API-KEY": apiKey,
                },
            });
            if (!res.ok) {
                fastify.log.error(`Unipile account delete failed: ${res.status} ${await res.text()}`);
                if (res.status === 401) {
                    return reply.code(503).send({
                        success: false,
                        error: {
                            code: "unipile_unauthorized",
                            message: "LinkedIn integration credentials are invalid or expired. Please contact support."
                        }
                    });
                }
            }
        }
        catch (err) {
            fastify.log.error(`Unipile account delete error: ${err}`);
        }
        // Nothing waits to go out through it any more (queued AI replies and waiting drafts are cancelled), then the row is marked removed: it
        // stays with its id, settings and today's counters, so nothing that points at it dangles and connecting the same LinkedIn person
        // again in this workspace brings it back (lib/linkedin-account-lifecycle.ts).
        try {
            const { cancelPendingForAccount } = await import("../../services/bot/autonomy/account-switches.service.js");
            await cancelPendingForAccount(existing.workspace_id, { id: internalId, account_id: existing.account_id }, "The LinkedIn account was removed");
        }
        catch (err) {
            fastify.log.warn({ err: err instanceof Error ? err.message : String(err) }, "[LINKEDIN_ACCOUNTS] could not cancel queued replies of a removed account");
        }
        await retireLinkedInAccounts({ id: internalId }, "user_remove", fastify.log);
        captureLinkedInDisconnected(fastify, request, { account_id });
        return reply.send({ success: true, paused_campaigns_count: pausedCampaignsCount });
    });
    fastify.post("/api/v1/linkedin-accounts/update-data", async (request, reply) => {
        const body = parseWithViolations(updateAccountDataBody, request.body, reply, LINKEDIN_WEEKLY_LIMIT_KEYS);
        if (!body)
            return;
        const { account_id, ...updates } = body;
        const existing = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (account_id = ? OR id = ?) LIMIT 1", [account_id, account_id]);
        if (!(await callerOwnsAccount(request, existing))) {
            return reply.code(404).send({ success: false, error: "Account not found" });
        }
        const setClauses = ["updated_at = NOW()"];
        const setValues: (string | number | null)[] = [];
        if (updates.weekly_connection_limit !== undefined) {
            setClauses.push("weekly_connection_limit = ?");
            setValues.push(updates.weekly_connection_limit);
        }
        if (updates.weekly_message_limit !== undefined) {
            setClauses.push("weekly_message_limit = ?");
            setValues.push(updates.weekly_message_limit);
        }
        if (updates.weekly_inmail_limit !== undefined) {
            setClauses.push("weekly_inmail_limit = ?");
            setValues.push(updates.weekly_inmail_limit);
        }
        if (updates.connection_min_delay !== undefined) {
            setClauses.push("connection_min_delay = ?");
            setValues.push(updates.connection_min_delay);
        }
        if (updates.connection_max_delay !== undefined) {
            setClauses.push("connection_max_delay = ?");
            setValues.push(updates.connection_max_delay);
        }
        if (updates.message_min_delay !== undefined) {
            setClauses.push("message_min_delay = ?");
            setValues.push(updates.message_min_delay);
        }
        if (updates.message_max_delay !== undefined) {
            setClauses.push("message_max_delay = ?");
            setValues.push(updates.message_max_delay);
        }
        if (updates.inmail_min_delay !== undefined) {
            setClauses.push("inmail_min_delay = ?");
            setValues.push(updates.inmail_min_delay);
        }
        if (updates.inmail_max_delay !== undefined) {
            setClauses.push("inmail_max_delay = ?");
            setValues.push(updates.inmail_max_delay);
        }
        setValues.push(account_id);
        await execute(`UPDATE linkedin_accounts SET ${setClauses.join(", ")} WHERE account_id = ?`, setValues);
        const updated = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (account_id = ? OR id = ?) LIMIT 1", [account_id, account_id]);
        return reply.send({ success: true, data: updated });
    });
    fastify.post("/api/v1/linkedin-accounts/refresh-data", { config: { skipWorkspaceAccess: true, skipSeatsCheck: true } }, async (request, reply) => {
        const { account_id } = refreshAccountDataBody.parse(request.body);
        // Support both Unipile account_id and internal UUID
        let account = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (account_id = ? OR id = ?) LIMIT 1", [account_id, account_id]);
        if (!account) {
            account = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1", [account_id]);
        }
        if (!(await callerOwnsAccount(request, account))) {
            return reply.code(404).send({ success: false, error: "Account not found" });
        }
        try {
            const providerId = account.provider_id;
            if (!providerId) {
                return reply.code(400).send({ success: false, error: "Account has no provider_id" });
            }
            const profile = await unipileFetch(`/api/v1/users/${encodeURIComponent(providerId)}?linkedin_sections=about&linkedin_sections=experience&account_id=${encodeURIComponent(account.account_id)}`);
            const accountDetails = await unipileFetch(`/api/v1/accounts/${encodeURIComponent(account.account_id)}`);
            const { accountType, isPremium } = classifyLinkedInAccount(accountDetails);
            let occupation = null;
            let currentCompany = null;
            const workExp = profile.work_experience || [];
            if (workExp.length > 0) {
                const currentJobs = workExp.filter((job) => job.current === true);
                if (currentJobs.length > 0) {
                    occupation = currentJobs[0].position || currentJobs[0].company || null;
                    currentCompany = currentJobs[0].company || null;
                }
                else {
                    occupation = workExp[0].position || workExp[0].company || null;
                    currentCompany = workExp[0].company || null;
                }
            }
            await execute(`UPDATE linkedin_accounts SET
          first_name = ?, last_name = ?, headline = ?, occupation = ?, current_company = ?,
          location = ?, connections_count = ?, is_premium = ?, linkedin_account_type = ?,
          profile_picture_url = ?, updated_at = ?
        WHERE id = ?`, [
                profile.first_name || account.first_name,
                profile.last_name || account.last_name,
                (profile.headline || profile.occupation) || account.headline,
                occupation || account.occupation,
                currentCompany || account.current_company,
                profile.location || account.location,
                profile.connections_count || 0,
                // Use isPremium (computed from accountDetails above) so Sales Nav / Recruiter
                // accounts — which are premium subscriptions — are flagged correctly. The profile
                // endpoint often omits profile.is_premium / premiumId for these tiers, leaving
                // is_premium=0 even though linkedin_account_type is non-classic.
                isPremium ? 1 : 0,
                accountType,
                profile.profile_picture_url || account.profile_picture_url,
                new Date(),
                account.id,
            ]);
            return reply.send({ success: true, data: profile });
        }
        catch (err) {
            // The connection service failing is a gateway problem (503, with a safe message: its answer can carry account details); anything else is ours (500).
            // Both are logged, with the account and without the upstream body in the response.
            const upstream = err instanceof LinkedInServiceError;
            request.log.error({ err, account_id: account?.account_id, upstream }, "[linkedin-accounts/refresh-data] Refresh failed");
            if (upstream)
                return reply.code(503).send({ success: false, error: "LinkedIn could not be reached to refresh this account. Try again in a moment." });
            return reply.code(500).send({ success: false, error: "Could not refresh this account." });
        }
    });
    fastify.post("/api/v1/linkedin-accounts/verify-salesnav", { config: { skipWorkspaceAccess: true, skipSeatsCheck: true } }, async (request, reply) => {
        const { account_id } = verifySalesNavBody.parse(request.body);
        let account = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (account_id = ? OR id = ?) LIMIT 1", [account_id, account_id]);
        if (!account) {
            account = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1", [account_id]);
        }
        // This route skips the workspace guard (the caller sends a Unipile account id, not a
        // workspace id), so check access here. It makes a billable Unipile call and returns
        // the account's entitlement, so it must not answer for another tenant's account.
        // Same 404 as a missing account so ids can't be probed.
        if (!account || !(await userCanAccessWorkspace(request.auth.userId, account.workspace_id))) {
            return reply.code(404).send({ success: false, error: "Account not found" });
        }
        // Ask Unipile for the account's current seats; fall back to the type stored by the
        // last refresh/webhook if Unipile can't be reached.
        let accountType = account.linkedin_account_type || "classic";
        let hasSalesNavigator = accountType === "sales_navigator";
        let source = "stored";
        if (account.account_id) {
            try {
                const accountDetails = await unipileFetch(`/api/v1/accounts/${encodeURIComponent(account.account_id)}`);
                const classified = classifyLinkedInAccount(accountDetails);
                accountType = classified.accountType;
                // Seats are independent, so an account with both Recruiter and Sales Navigator
                // is stored as `recruiter` but still has Sales Navigator.
                hasSalesNavigator = classified.hasSalesNavigator;
                source = "unipile";
            }
            catch (err) {
                fastify.log.warn({ err, account_id: account.account_id }, "[VERIFY_SALESNAV] Unipile lookup failed — using stored account type");
            }
        }
        const verified = account.status === "active" && hasSalesNavigator;
        return reply.send({
            success: true,
            data: {
                verified,
                // v1 parity: verifySalesNavigatorAccess returned this key.
                has_sales_nav_access: verified,
                linkedin_account_type: accountType,
                source,
                account_id,
            },
        });
    });
    /**
     * The ONLY way an account changes workspace (connecting never moves one). Everything that belongs to the account moves with it in one
     * transaction, or nothing moves. `dry_run: true` answers with exactly what would move and what blocks it, and writes nothing.
     * Who may do it: the person who connected the account (or, for an old row with no user, the owner of its workspace), who must also own
     * the target workspace. Moving never changes whose account it is (`user_id` stays), see lib/linkedin-identity-claims.ts.
     */
    fastify.post("/api/v1/linkedin-accounts/move", async (request, reply) => {
        const { account_id, target_workspace_id, dry_run } = moveAccountBody.parse(request.body);
        const userId = request.auth.userId;
        const refuse = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => reply.code(status).send({ success: false, error: { code, message }, ...extra });
        const account = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1", [account_id]);
        if (!(await callerOwnsAccount(request, account))) {
            return reply.code(404).send({ success: false, error: "Account not found" });
        }
        if (account.workspace_id === target_workspace_id) {
            return refuse(400, "same_workspace", "The account is already in that workspace.");
        }
        const targetWorkspace = await queryOne("SELECT id FROM workspaces WHERE id = ? AND owner_user_id = ? LIMIT 1", [target_workspace_id, userId]);
        if (!targetWorkspace) {
            return refuse(403, "target_workspace_denied", "Target workspace not found or access denied. You can only move an account into a workspace you own.");
        }
        const sourceOwner = account.user_id ? null : await queryOne("SELECT id FROM workspaces WHERE id = ? AND owner_user_id = ? LIMIT 1", [account.workspace_id, userId]);
        if (account.user_id ? account.user_id !== userId : !sourceOwner) {
            return refuse(403, "not_account_owner", "Only the person who connected this LinkedIn account can move it to another workspace.");
        }
        const claim = account.provider_id ? await queryOne("SELECT first_user_id, released_at FROM linkedin_identity_claims WHERE provider_id = ? LIMIT 1", [account.provider_id]) : null;
        if (claim && !claim.released_at && claim.first_user_id !== userId) {
            return refuse(403, LINKEDIN_CLAIMED_CODE, LINKEDIN_CLAIMED_MESSAGE);
        }
        try {
            const plan = await moveLinkedInAccountToWorkspace({ accountId: account.id, fromWorkspaceId: account.workspace_id, toWorkspaceId: target_workspace_id, dryRun: Boolean(dry_run) });
            if (dry_run) {
                return reply.send({ success: true, dryRun: true, canMove: plan.canMove, blockers: plan.blockers, willMove: plan.willMove, staysBehind: plan.staysBehind, copied: plan.copied, account: plan.account, fromWorkspaceId: plan.fromWorkspaceId, toWorkspaceId: plan.toWorkspaceId });
            }
            const updatedAccount = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1", [account.id]);
            return reply.send({ success: true, account: updatedAccount, moved: plan.willMove, staysBehind: plan.staysBehind, copied: plan.copied });
        }
        catch (err) {
            if (err instanceof MoveRefused) return refuse(err.status, err.code, err.message, err.blockers.length ? { blockers: err.blockers } : {});
            request.log?.error?.({ err }, "[LINKEDIN_ACCOUNTS] move failed, nothing was moved");
            return refuse(500, "move_failed", "The move failed and nothing was changed. Try again, and contact support if it keeps failing.");
        }
    });
    fastify.post("/api/v1/linkedin/inmail-credits", async (request, reply) => {
        try {
            const { account_id } = z.object({ account_id: z.string().uuid() }).parse(request.body);
            const account = await queryOne("SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1", [account_id]);
            if (!(await callerOwnsAccount(request, account))) {
                return reply.code(404).send({ success: false, error: "Account not found" });
            }
            const unipileAccountId = account.account_id;
            if (!unipileAccountId) {
                return reply.code(400).send({ success: false, error: "This account is not fully connected. Reconnect it and try again." });
            }
            const { apiKey, apiUrl } = getUnipileConfig();
            const url = new URL(`${apiUrl}/api/v1/linkedin/inmail_balance`);
            url.searchParams.set("account_id", unipileAccountId);
            const res = await fetch(url.toString(), {
                method: "GET",
                headers: { accept: "application/json", "X-API-KEY": apiKey },
            });
            if (!res.ok) {
                const errText = await res.text();
                throw new LinkedInServiceError(res.status, errText);
            }
            const balanceData = await res.json();
            // Unipile returns premium + recruiter buckets; premium is the standard Sales Nav / Premium pool.
            const remaining = balanceData.premium ?? balanceData.recruiter ?? 0;
            const weeklyLimit = account.weekly_inmail_limit || 0;
            const used = Math.max(0, weeklyLimit - remaining);
            const now = new Date();
            await execute(
                "UPDATE linkedin_accounts SET inmail_balance = ?, last_inmail_check = ?, updated_at = ? WHERE id = ?",
                [remaining, now, now, account.id],
            );
            return reply.send({
                success: true,
                data: { credits: weeklyLimit, used, remaining },
                last_checked: now.toISOString(),
            });
        } catch (err) {
            request.log?.error?.({ err }, "getInMailCredits failed");
            return reply.code(500).send({ success: false, error: err instanceof LinkedInServiceError ? err.message : (err?.message ?? String(err)) });
        }
    });
};
/**
 * After an account was created by the callback: never delete it. The gate runs before the hosted link starts, so a callback only
 * lands over the limits when two links were started together; the extra account then shows up as over-limit in the seats view.
 */
async function warnIfOverSeats(log: any, userId: string, workspaceId: string): Promise<void> {
    try {
        const orgId = await resolveWorkspaceOrgId(workspaceId);
        if (!orgId) return;
        if (await isOverLimits(userId, orgId, "linkedin")) log.warn({ orgId, userId }, "[SEATS] A LinkedIn account was connected beyond the seat limits");
    }
    catch (err) {
        log.warn({ err }, "[SEATS] Could not check seats after the account was created");
    }
}
export default linkedinAccountsRoutes;
