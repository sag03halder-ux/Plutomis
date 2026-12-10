/**
 * Refresh-token rotation for the Plutomis MCP OAuth server (docs/mcp-oauth.md).
 *
 * OAuth 2.1 (and Claude's connector review) require a public client's refresh token to be single use: the response that hands out the new refresh
 * token must be the moment the old one stops working. Better Auth's mcp plugin does not do that: on a refresh_token grant it inserts a NEW
 * oauthAccessToken row (new access + refresh token, same client, user and scopes) and leaves the old row, with its still valid refresh token, in place.
 * A stolen refresh token would then keep working next to the genuine one for the full 30 days.
 *
 * So after the plugin has answered a refresh successfully, routes/auth/index.ts calls retireRotatedRefreshToken for the token that was presented:
 * its refreshTokenExpiresAt is set to now. The plugin then refuses it itself ("refresh token expired", invalid_grant, HTTP 400 after our status
 * mapping). The old ACCESS token is left alone until its own (1 hour) expiry so requests already in flight are not cut off, and the daily cleanup
 * job deletes the row once both tokens have expired. No schema change.
 */
import { execute } from "@plutomis/db";

type Log = { error?: (o: unknown, m: string) => void };

/**
 * Ends the validity of a refresh token that has just been exchanged. Returns true when a live token was retired. A database failure is logged and
 * swallowed: the client already holds its new pair, and failing the response now would strand it, so rotation is best effort per request.
 */
export async function retireRotatedRefreshToken(oldRefreshToken: string, newRefreshToken: string, log?: Log): Promise<boolean> {
    if (!oldRefreshToken || oldRefreshToken === newRefreshToken) return false;
    const now = new Date();
    try {
        const result: any = await execute(
            `UPDATE oauthAccessToken SET refreshTokenExpiresAt = ?, updatedAt = ? WHERE refreshToken = ? AND refreshTokenExpiresAt > ?`,
            [now, now, oldRefreshToken, now],
        );
        return Number(result?.affectedRows ?? 0) > 0;
    } catch (err: any) {
        log?.error?.({ err: String(err?.message ?? err).slice(0, 200) }, "[MCP-OAUTH] could not retire a rotated refresh token");
        return false;
    }
}
