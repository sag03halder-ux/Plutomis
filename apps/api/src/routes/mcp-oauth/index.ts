/**
 * Plutomis MCP OAuth: discovery documents and the consent page's data. Flow and caveats: docs/mcp-oauth.md.
 *
 *   GET /.well-known/oauth-authorization-server[/*]     RFC 8414 (public, CORS from any origin, see plugins/cors.ts)
 *   GET /.well-known/openid-configuration[/*]           the same document, for clients that probe the OIDC name
 *   GET /.well-known/oauth-protected-resource[/*]       RFC 9728
 *   GET /api/auth/.well-known/{oauth-authorization-server,openid-configuration,oauth-protected-resource}   the same three under the Better Auth base path
 *   GET /api/mcp-oauth/consent-info?consent_code=       who is asking and for what (scopes in plain language), for the signed-in user the code was issued to
 *
 * The documents are built by auth/mcp-oauth.ts, not by the plugin, so they only advertise what is served.
 */
import { queryOne } from "@plutomis/db";
import { buildAuthorizationServerMetadata, buildProtectedResourceMetadata, describeScopes, parseScopes, redirectHost } from "../../auth/mcp-oauth.js";

const CONSENT_CODE = /^[A-Za-z0-9]{16,128}$/;

const mcpOauthRoutes = async (fastify: any) => {
    const serve = (build: () => unknown) => async (_request: any, reply: any) => {
        reply.header("Cache-Control", "public, max-age=300");
        return reply.type("application/json").send(build());
    };
    const authServer = serve(() => buildAuthorizationServerMetadata());
    const resource = serve(() => buildProtectedResourceMetadata());
    for (const path of [
        "/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/*",
        "/.well-known/openid-configuration", "/.well-known/openid-configuration/*",
        "/api/auth/.well-known/oauth-authorization-server", "/api/auth/.well-known/openid-configuration",
    ]) fastify.get(path, authServer);
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/*", "/api/auth/.well-known/oauth-protected-resource"]) {
        fastify.get(path, resource);
    }

    fastify.get("/api/mcp-oauth/consent-info", { preHandler: fastify.authenticate }, async (request: any, reply: any) => {
        const notFound = () => reply.code(404).send({ success: false, error: { code: "not_found", message: "This request is no longer valid." } });
        // a consent page is for a person in a browser, never for an access token
        if (request.auth?.source === "mcp") {
            return reply.code(403).send({ success: false, error: { code: "mcp_forbidden", message: "Not available to a connected AI assistant." } });
        }
        const code = request.query?.consent_code;
        if (typeof code !== "string" || !CONSENT_CODE.test(code)) return notFound();
        const row = await queryOne(`SELECT value, expiresAt FROM verification WHERE identifier = ? LIMIT 1`, [code]);
        if (!row || new Date(row.expiresAt).getTime() < Date.now()) return notFound();
        let value: any = null;
        try {
            value = JSON.parse(String(row.value));
        } catch {
            return notFound();
        }
        if (!value || value.userId !== request.auth.userId || value.requireConsent !== true) return notFound();
        const client = await queryOne(`SELECT name, redirectUrls FROM oauthApplication WHERE clientId = ? LIMIT 1`, [value.clientId]);
        if (!client) return notFound();
        const scopes = Array.isArray(value.scope) ? value.scope.map(String) : parseScopes(value.scope);
        return reply.header("Cache-Control", "no-store").send({
            success: true,
            // scopes: as requested. access / canChange / permissions: what the consent page shows, in plain language (auth/mcp-oauth.ts describeScopes)
            data: { clientName: String(client.name ?? "").slice(0, 100), redirectHost: redirectHost(value.redirectURI ?? client.redirectUrls), scopes, ...describeScopes(scopes) },
        });
    });
};

export default mcpOauthRoutes;
export { mcpOauthRoutes };
