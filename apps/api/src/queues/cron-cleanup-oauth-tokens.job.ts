import { execute } from "@plutomis/db";

export const CRON_CLEANUP_OAUTH_TOKENS_JOB = "cron:cleanup-oauth-tokens";

const BATCH = 1000;
const MAX_BATCHES = 50;

/** MCP_ABANDONED_CLIENT_DAYS (default 7): how old a never-used, anonymously registered client must be before it is deleted. */
export function abandonedClientDays(env: NodeJS.ProcessEnv = process.env): number {
    const n = Number(env.MCP_ABANDONED_CLIENT_DAYS);
    return Number.isInteger(n) && n > 0 ? n : 7;
}

/** Deletes in batches until a batch comes back short (or the cap is hit, the next run continues). Returns the number of rows deleted. */
async function deleteInBatches(sql: string, params: Array<string | number | Date>): Promise<number> {
    let total = 0;
    for (let i = 0; i < MAX_BATCHES; i++) {
        const result = await execute(`${sql} LIMIT ${BATCH}`, params);
        const n = Number(result?.affectedRows ?? 0);
        total += n;
        if (n < BATCH) break;
    }
    return total;
}

/**
 * Plutomis MCP OAuth (docs/mcp-oauth.md): the Better Auth mcp plugin never deletes anything and writes a new row on every refresh.
 * Removes token rows whose access AND refresh token have expired (an expired refresh token cannot renew anything), and rows (tokens and
 * consents) of users that no longer exist: the OAuth tables have no foreign key to `user`, so nothing else removes them. Also removes
 * abandoned anonymous client registrations (see below), which Claude creates on every fresh connection.
 * Safe when migration 202 is not applied (the tables are missing): logs and returns.
 */
export async function runCronCleanupOAuthTokensJob(log: any) {
    log.info("Running cron:cleanup-oauth-tokens");
    const now = new Date();
    const result = { success: true, expiredTokens: 0, orphanTokens: 0, orphanConsents: 0, abandonedClients: 0 };
    try {
        result.expiredTokens = await deleteInBatches(`DELETE FROM oauthAccessToken WHERE accessTokenExpiresAt < ? AND refreshTokenExpiresAt < ?`, [now, now]);
        result.orphanTokens = await deleteInBatches(
            `DELETE FROM oauthAccessToken WHERE userId IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user u WHERE u.id = oauthAccessToken.userId)`, [],
        );
        result.orphanConsents = await deleteInBatches(
            `DELETE FROM oauthConsent WHERE NOT EXISTS (SELECT 1 FROM user u WHERE u.id = oauthConsent.userId)`, [],
        );
        // Claude registers a brand-new client on every fresh connection; most are never used to sign in. An anonymously registered client (userId NULL)
        // with no token and no consent, older than the cutoff, can never have been approved by anyone. Done last so the token rows removed above count.
        const cutoff = new Date(now.getTime() - abandonedClientDays() * 24 * 3600 * 1000);
        result.abandonedClients = await deleteInBatches(
            `DELETE FROM oauthApplication WHERE userId IS NULL AND createdAt < ?
               AND NOT EXISTS (SELECT 1 FROM oauthAccessToken t WHERE t.clientId = oauthApplication.clientId)
               AND NOT EXISTS (SELECT 1 FROM oauthConsent c WHERE c.clientId = oauthApplication.clientId)`, [cutoff],
        );
    } catch (err: any) {
        if (err?.errno === 1146 || err?.code === "ER_NO_SUCH_TABLE") {
            log.info("[CLEANUP_OAUTH_TOKENS] the OAuth tables do not exist yet (migration 202 not applied), nothing to do");
            return { ...result, skipped: true };
        }
        log.error({ err: String(err?.message ?? err).slice(0, 300), ...result }, "[CLEANUP_OAUTH_TOKENS] failed");
        return { ...result, success: false };
    }
    log.info(result, "[CLEANUP_OAUTH_TOKENS] Completed");
    return result;
}
