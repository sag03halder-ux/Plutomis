import { queryOne } from "@plutomis/db";
import { accountRemovedBody, findForeignReference, inspectUnownedReferences, mismatchedWorkspaceIds, notFoundBody } from "../lib/tenant-references.js";
import { OWNED_BY_MY_INVITEE_SQL, resolveWorkspaceAccess } from "../lib/workspace-role.js";
import { logSafeRequestUrl } from "../lib/log-safe-url.js";
export { OWNED_BY_MY_INVITEE_SQL };
/**
 * Fastify preHandler hook to verify that the authenticated Clerk user
 * has access/ownership to the specified workspace ID (passed in the headers).
 * Replaces Appwrite's manual RLS logic by filtering at the tenancy boundary.
 */
export async function verifyWorkspaceAccess(request, reply) {
    // Ensure authentication middleware ran first
    if (!request.auth || !request.auth.userId) {
        reply.code(401).send({
            success: false,
            error: {
                code: "unauthorized",
                message: "Authentication is required before workspace checks",
            },
        });
        return;
    }
    // Accept workspace from header (x-workspace-id), query param, or POST body
    let workspaceId = request.headers["x-workspace-id"] ||
        request.query["workspace_id"] ||
        (request.body ?? {})["workspace_id"];
    const userId = request.auth.userId;
    // Fallback: resolve the workspace from a lead_sheet_id or campaign_id that
    // is already in the request body. These IDs already have a direct
    // workspace_id FK, so they uniquely identify a workspace and the caller
    // does not need to repeat the workspace context in a header.
    if (!workspaceId) {
        const body = request.body ?? {};
        const leadSheetId = body.lead_sheet_id;
        const campaignId = body.campaign_id;
        const resolved = await resolveWorkspaceIdFromBody({ leadSheetId, campaignId }, request.log);
        if (resolved.error) {
            reply.code(resolved.status).send({
                success: false,
                error: resolved.error,
            });
            return;
        }
        if (resolved.workspaceId) {
            workspaceId = resolved.workspaceId;
        }
    }
    if (!workspaceId) {
        reply.code(400).send({
            success: false,
            error: {
                code: "bad_request",
                message: "Missing x-workspace-id header in request",
            },
        });
        return;
    }
    try {
        // workspace_members first, then the legacy rules (owner, assigned_workspace_ids, invitee) when there is no row
        const access = await resolveWorkspaceAccess(userId, workspaceId, request.log);
        if (!access) {
            reply.code(403).send({
                success: false,
                error: {
                    code: "forbidden",
                    message: "Access Denied: You do not have permission for this workspace",
                },
            });
            return;
        }
        // The header proved access to ONE workspace. Handlers read workspace_id / account_id / lead_sheet_id /
        // campaign_id from the query and body as well, so make sure none of them points elsewhere: otherwise a
        // caller could pair their own header with another tenant's ids.
        const mismatched = mismatchedWorkspaceIds(workspaceId, request.query, request.body);
        if (mismatched.length > 0) {
            reply.code(403).send({
                success: false,
                error: {
                    code: "workspace_mismatch",
                    message: "The workspace in the request does not match the workspace you are working in",
                },
            });
            return;
        }
        // Routes that opt in (HIDE_FOREIGN_REFERENCES) answer 404 for a foreign AND for a missing id, so a foreign id looks
        // exactly like one that does not exist; every other route keeps the 403 for a foreign id and lets a missing one through.
        const hide = Boolean((request.routeOptions?.config as any)?.hideForeignReferences);
        if (hide) {
            const findings = await inspectUnownedReferences(workspaceId, request.query, request.body);
            if (findings.length > 0) {
                // The caller only ever sees the hidden 404 (or, for an account of their OWN workspace that was removed, the 409);
                // the real reason of every finding goes to the server log so it can never hide the cause again.
                request.log.warn(
                    { event: "reference_not_usable", workspaceId, userId, route: request.routeOptions?.url ?? logSafeRequestUrl(request), findings: findings.map((f) => ({ kind: f.kind, reason: f.reason, ids: f.ids })) },
                    "[TENANT] a referenced object is not usable in this workspace",
                );
                const hard = findings.find((f) => f.reason !== "removed");
                if (hard) {
                    reply.code(404).send(notFoundBody(hard.kind));
                    return;
                }
                // Only removed accounts of this workspace are left. A read route that can use the lead's current account says so with
                // `healDeadAccount` and lets the request through (its handler resolves the account, see ownedOrNotFound); everything
                // else (every route that sends or writes) is refused with a clear 409 and nothing is sent.
                if (!(request.routeOptions?.config as any)?.healDeadAccount) {
                    reply.code(409).send(accountRemovedBody(findings[0].ids[0]));
                    return;
                }
            }
        }
        else {
            const foreign = await findForeignReference(workspaceId, request.query, request.body);
            if (foreign) {
                reply.code(403).send({
                    success: false,
                    error: {
                        code: "forbidden",
                        message: `That ${foreign} belongs to a different workspace`,
                    },
                });
                return;
            }
        }
        // Attach workspace context for down-stream controller use
        request.workspace = {
            id: workspaceId,
            role: access.role,
        };
        // Inject structured telemetry identifiers into request logger for Loki/Promtail aggregation
        request.log = request.log.child({
            userId,
            workspaceId,
            traceId: request.id,
        });
    }
    catch (error) {
        request.log.error(`Workspace guard check failed: ${error.message}`);
        reply.code(500).send({
            success: false,
            error: {
                code: "internal_server_error",
                message: "An error occurred while validating tenancy access",
            },
        });
    }
}
/**
 * Same access rule as verifyWorkspaceAccess (workspace_members row, else workspace owner, the workspace is in the
 * user's assigned_workspace_ids, or it belongs to someone they invited), for handlers that resolve the workspace from a
 * record instead of a header. Both go through resolveWorkspaceAccess.
 */
export async function userCanAccessWorkspace(userId: string | undefined, workspaceId: string | undefined): Promise<boolean> {
    return Boolean(await resolveWorkspaceAccess(userId, workspaceId));
}

/**
 * Look up a workspace_id from a lead_sheet_id or campaign_id carried in the
 * request body. Returns 404 if the lead sheet / campaign does not exist —
 * the route handler can choose to return a more specific error in that case.
 */
async function resolveWorkspaceIdFromBody({ leadSheetId, campaignId }, log) {
    try {
        if (leadSheetId) {
            const row = await queryOne("SELECT workspace_id FROM lead_sheets WHERE id = ? LIMIT 1", [leadSheetId]);
            if (!row) {
                return {
                    status: 404,
                    error: {
                        code: "not_found",
                        message: `Lead sheet not found: ${leadSheetId}`,
                    },
                };
            }
            return { workspaceId: row.workspace_id };
        }
        if (campaignId) {
            const row = await queryOne("SELECT workspace_id FROM campaigns WHERE id = ? LIMIT 1", [campaignId]);
            if (!row) {
                return {
                    status: 404,
                    error: {
                        code: "not_found",
                        message: `Campaign not found: ${campaignId}`,
                    },
                };
            }
            return { workspaceId: row.workspace_id };
        }
        return { workspaceId: null };
    }
    catch (error) {
        log?.error?.(`resolveWorkspaceIdFromBody failed: ${error?.message}`);
        return {
            status: 500,
            error: {
                code: "internal_server_error",
                message: "Failed to resolve workspace from request body",
            },
        };
    }
}
