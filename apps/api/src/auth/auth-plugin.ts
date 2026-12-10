import fp from "fastify-plugin";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "./better-auth.js";
import { query, execute } from "@plutomis/db";
import { extractBearerToken, isBoundResourceAllowed, isMcpAllowedRequest, isMcpDeniedRequest, mcpAllowedResources, mcpRequiredScope, mcpScopeSatisfies, parseScopes } from "./mcp-oauth.js";
import { boundResourceOfAccessToken } from "./mcp-resource-binding.js";

export default fp(async (fastify) => {
    fastify.decorateRequest("auth", null);
    fastify.decorateRequest("impersonation", null);
    /**
     * Bearer path for tokens issued by the Better Auth mcp plugin. The request is for the token's user, marked source "mcp" with the granted scopes.
     * Refused (403) before anything else: the admin API, view-as-user and the impersonation header, whatever the token. A banned user's tokens are
     * deleted; a disabled OAuth client and an unknown user are 401. A token bound to a resource that is not allowed is 401. Cookie sessions never come here.
     */
    const authenticateMcp = async (request, reply, bearer: string) => {
        const unauthorized = () => {
            reply.header("WWW-Authenticate", 'Bearer error="invalid_token"');
            return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "Invalid or expired access token" } });
        };
        const token = await auth.api.getMcpSession({ headers: new Headers({ authorization: `Bearer ${bearer}` }) });
        if (!token || !token.userId) return unauthorized();
        const forbidden =
            // allow-list first: only the routes the MCP server uses. The deny-list stays on as a second layer in case an allowed entry is ever widened by mistake.
            !isMcpAllowedRequest({ method: request.method, routeUrl: request.routeOptions?.url }) ||
            isMcpDeniedRequest({ url: request.url, routeUrl: request.routeOptions?.url, method: request.method }) ||
            (typeof request.headers["x-impersonation-token"] === "string" && request.headers["x-impersonation-token"] !== "") ||
            Array.isArray(request.headers["x-impersonation-token"]);
        if (forbidden) {
            return reply.code(403).send({ success: false, error: { code: "mcp_forbidden", message: "This endpoint is not available to a connected AI assistant." } });
        }
        // RFC 8707 audience: a token bound to a resource that is not (or no longer) served here is refused. Only when an allow-list is configured;
        // a token with nothing bound, or a database without migration 203, is accepted (src/auth/mcp-resource-binding.ts).
        if (mcpAllowedResources() && !isBoundResourceAllowed(await boundResourceOfAccessToken(bearer, request.log))) return unauthorized();
        const rows: any[] = await query(
            `SELECT u.email AS email, u.banned AS banned, a.disabled AS clientDisabled
               FROM user u LEFT JOIN oauthApplication a ON a.clientId = ?
              WHERE u.id = ? LIMIT 1`,
            [token.clientId, token.userId],
        );
        const row = rows[0];
        if (!row) return unauthorized();
        if (row.banned) {
            await execute(`DELETE FROM oauthAccessToken WHERE userId = ?`, [token.userId]);
            return reply.code(403).send({
                success: false,
                error: { code: "banned", message: "Account suspended. Contact support." },
            });
        }
        if (row.clientDisabled) return unauthorized();
        // Scopes (docs/mcp-oauth.md): last, so an unknown, banned or disabled token never learns what its scopes would have allowed.
        // A token with no plutomis scope (issued before scopes existed: the OIDC scopes only) reaches nothing. RFC 6750 section 3.1.
        const scopes = parseScopes(token.scopes);
        const needed = mcpRequiredScope(request.method, request.routeOptions?.url);
        if (!needed || !mcpScopeSatisfies(scopes, needed)) {
            const message = needed === "plutomis:write"
                ? "This connection does not allow making changes. Reconnect the assistant and approve making changes."
                : "This connection does not allow reading your Plutomis data. Reconnect the assistant and approve access.";
            reply.header("WWW-Authenticate", `Bearer error="insufficient_scope", scope="${needed ?? "plutomis:read"}", error_description="${message}"`);
            return reply.code(403).send({ success: false, error: { code: "insufficient_scope", message } });
        }
        request.auth = {
            userId: token.userId,
            email: row.email,
            source: "mcp",
            scopes,
            clientId: token.clientId,
        };
    };
    const authenticate = async (request, reply) => {
        try {
            const fetchHeaders = fromNodeHeaders(request.headers);
            // Better Auth retrieves session by inspecting headers and cookies
            const session = await auth.api.getSession({
                headers: fetchHeaders,
            });
            if (!session) {
                // No cookie session. A Bearer access token issued to an AI assistant (Plutomis MCP, see auth/mcp-oauth.ts) is the only other way in.
                const bearer = extractBearerToken(request.headers.authorization);
                if (bearer) return await authenticateMcp(request, reply, bearer);
                return reply.code(401).send({
                    success: false,
                    error: { code: "unauthorized", message: "No active session found" },
                });
            }
            // Check if user is banned
            const userRows = await query(`SELECT banned FROM user WHERE id = ? LIMIT 1`, [session.user.id]);
            if (userRows.length > 0 && userRows[0].banned) {
                // Revoke the session by deleting it from the session table
                await execute(`DELETE FROM session WHERE token = ?`, [session.session.token]);
                return reply.code(403).send({
                    success: false,
                    error: { code: "banned", message: "Account suspended. Contact support." },
                });
            }
            request.auth = {
                userId: session.user.id,
                email: session.user.email,
                sessionId: session.session.id,
            };
        }
        catch (error) {
            request.log.error({ err: error }, "Authentication plugin error");
            return reply.code(401).send({
                success: false,
                error: { code: "unauthorized", message: "Invalid session or authentication failure" },
            });
        }
    };
    fastify.decorate("authenticate", authenticate);
    fastify.log.info("✅ Better Auth plugin loaded");
});
