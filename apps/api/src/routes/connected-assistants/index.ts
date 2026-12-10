/**
 * Settings > Account > "Connected AI assistants": list and revoke the OAuth clients (Claude, ChatGPT, ...) a person has connected to their
 * account through the Plutomis MCP (docs/mcp-oauth.md).
 *
 *   GET  /api/v1/me/connected-assistants                       one row per client the user authorised
 *   POST /api/v1/me/connected-assistants/:clientId/revoke      delete that client's tokens and consents for this user (404: never authorised)
 *   POST /api/v1/me/connected-assistants/revoke-all            the same for every client
 *
 * Cookie sessions only. These routes are under /api/v1/me, which an MCP token can never reach (not on MCP_ALLOWED_ROUTES, denied by
 * isMcpDeniedRequest), and the handlers also refuse request.auth.source === "mcp" and view-as-user sessions, so an assistant cannot revoke
 * itself or its neighbours and an admin viewing as a user cannot disconnect the user's assistants. Only the caller's own rows are touched.
 * No foreign keys exist on the OAuth tables, so every delete here is explicit. Revocation is audited with a structured log line (the
 * admin audit table is for admin actions).
 */
import { query, queryOne, execute } from "@plutomis/db";
import { parseScopes, redirectHost } from "../../auth/mcp-oauth.js";

const CLIENT_ID = /^[A-Za-z0-9._~-]{1,255}$/;

const fail = (code: string, message: string) => ({ success: false, error: { code, message } });
const iso = (value: unknown): string | null => {
    if (!value) return null;
    const d = value instanceof Date ? value : new Date(String(value));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const earliest = (a: string | null, b: string | null) => (a && b ? (a < b ? a : b) : a ?? b);
const latest = (a: string | null, b: string | null) => (a && b ? (a > b ? a : b) : a ?? b);

export interface ConnectedAssistant {
    clientId: string;
    clientName: string;
    redirectHost: string | null;
    scopes: string[];
    firstConnectedAt: string | null;
    /** Newest token pair issued to this client (a refresh issues a new pair, so this is also the last time the assistant renewed its access). */
    lastTokenIssuedAt: string | null;
    /** True while at least one refresh token of this client for this user has not expired. */
    refreshTokenActive: boolean;
    clientDisabled: boolean;
}

/** One row per client the user has a token or an approved consent for, newest activity first. */
export async function listConnectedAssistants(userId: string, now: Date = new Date()): Promise<ConnectedAssistant[]> {
    const tokens: any[] = await query(
        `SELECT clientId, MIN(createdAt) AS firstAt, MAX(createdAt) AS lastAt, MAX(refreshTokenExpiresAt) AS refreshUntil
           FROM oauthAccessToken WHERE userId = ? GROUP BY clientId`,
        [userId],
    );
    const consents: any[] = await query(
        `SELECT clientId, MIN(createdAt) AS firstAt, MAX(createdAt) AS lastAt FROM oauthConsent WHERE userId = ? AND consentGiven = 1 GROUP BY clientId`,
        [userId],
    );
    const scopeRows: any[] = await query(`SELECT clientId, scopes FROM oauthAccessToken WHERE userId = ? ORDER BY createdAt DESC LIMIT 100`, [userId]);

    const byClient = new Map<string, { first: string | null; last: string | null; refreshUntil: string | null; scopes: string[] }>();
    const entry = (clientId: string) => {
        let e = byClient.get(clientId);
        if (!e) byClient.set(clientId, (e = { first: null, last: null, refreshUntil: null, scopes: [] }));
        return e;
    };
    for (const c of consents) {
        const e = entry(String(c.clientId));
        e.first = earliest(e.first, iso(c.firstAt));
    }
    for (const t of tokens) {
        const e = entry(String(t.clientId));
        e.first = earliest(e.first, iso(t.firstAt));
        e.last = latest(e.last, iso(t.lastAt));
        e.refreshUntil = latest(e.refreshUntil, iso(t.refreshUntil));
    }
    for (const r of scopeRows) {
        const e = byClient.get(String(r.clientId));
        if (e && e.scopes.length === 0) e.scopes = parseScopes(r.scopes);
    }
    if (byClient.size === 0) return [];

    const ids = [...byClient.keys()];
    const apps: any[] = await query(
        `SELECT clientId, name, redirectUrls, disabled FROM oauthApplication WHERE clientId IN (${ids.map(() => "?").join(",")})`,
        ids,
    );
    const appById = new Map(apps.map((a) => [String(a.clientId), a]));
    const out: ConnectedAssistant[] = ids.map((clientId) => {
        const e = byClient.get(clientId)!;
        const app = appById.get(clientId);
        return {
            clientId,
            // free text from an anonymous registrant: bounded, shown as plain text by the UI
            clientName: String(app?.name ?? "Unknown assistant").slice(0, 100),
            redirectHost: redirectHost(app?.redirectUrls),
            scopes: e.scopes,
            firstConnectedAt: e.first,
            lastTokenIssuedAt: e.last,
            refreshTokenActive: !!e.refreshUntil && new Date(e.refreshUntil).getTime() > now.getTime(),
            clientDisabled: !!app?.disabled,
        };
    });
    return out.sort((a, b) => String(b.lastTokenIssuedAt ?? b.firstConnectedAt ?? "").localeCompare(String(a.lastTokenIssuedAt ?? a.firstConnectedAt ?? "")));
}

const connectedAssistantsRoutes = async (fastify: any) => {
    fastify.addHook("preHandler", fastify.authenticate);
    // after authenticate: a Bearer token and a view-as-user session never manage connected assistants
    fastify.addHook("preHandler", async (request: any, reply: any) => {
        if (request.auth?.source === "mcp") return reply.code(403).send(fail("mcp_forbidden", "Not available to a connected AI assistant."));
        if (request.impersonation) return reply.code(403).send(fail("impersonation_blocked", "Not available while viewing as another user."));
    });

    fastify.get("/api/v1/me/connected-assistants", async (request: any, reply: any) => {
        const data = await listConnectedAssistants(request.auth.userId);
        return reply.header("Cache-Control", "no-store").send({ success: true, data });
    });

    fastify.post("/api/v1/me/connected-assistants/revoke-all", async (request: any, reply: any) => {
        const userId = request.auth.userId;
        const tokens = await execute(`DELETE FROM oauthAccessToken WHERE userId = ?`, [userId]);
        const consents = await execute(`DELETE FROM oauthConsent WHERE userId = ?`, [userId]);
        request.log.info(
            { event: "mcp_oauth.revoke_all", userId, deletedTokens: tokens?.affectedRows ?? 0, deletedConsents: consents?.affectedRows ?? 0 },
            "[MCP-OAUTH] all connected assistants revoked by the user",
        );
        return reply.send({ success: true, data: { deletedTokens: tokens?.affectedRows ?? 0, deletedConsents: consents?.affectedRows ?? 0 } });
    });

    fastify.post("/api/v1/me/connected-assistants/:clientId/revoke", async (request: any, reply: any) => {
        const userId = request.auth.userId;
        const clientId = String(request.params?.clientId ?? "");
        const notFound = () => reply.code(404).send(fail("not_found", "This assistant is not connected to your account."));
        if (!CLIENT_ID.test(clientId)) return notFound();
        // "never authorised" = no token and no consent row of this user for this client
        const known = await queryOne(
            `SELECT (SELECT COUNT(*) FROM oauthAccessToken WHERE userId = ? AND clientId = ?) + (SELECT COUNT(*) FROM oauthConsent WHERE userId = ? AND clientId = ?) AS n`,
            [userId, clientId, userId, clientId],
        );
        if (!known || Number(known.n) === 0) return notFound();
        const tokens = await execute(`DELETE FROM oauthAccessToken WHERE userId = ? AND clientId = ?`, [userId, clientId]);
        const consents = await execute(`DELETE FROM oauthConsent WHERE userId = ? AND clientId = ?`, [userId, clientId]);
        request.log.info(
            { event: "mcp_oauth.revoke", userId, clientId, deletedTokens: tokens?.affectedRows ?? 0, deletedConsents: consents?.affectedRows ?? 0 },
            "[MCP-OAUTH] connected assistant revoked by the user",
        );
        return reply.send({ success: true, data: { clientId, deletedTokens: tokens?.affectedRows ?? 0, deletedConsents: consents?.affectedRows ?? 0 } });
    });
};

export default connectedAssistantsRoutes;
export { connectedAssistantsRoutes };
