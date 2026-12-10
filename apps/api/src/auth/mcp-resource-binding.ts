/**
 * The `resource` (RFC 8707 audience) bound to an OAuth token row, stored in oauthAccessToken.resource (migration 203-mcp-oauth-followups.sql).
 *
 * Better Auth's mcp plugin ignores `resource`, so the guards in routes/auth/index.ts check it and, after the plugin has issued a token,
 * this file writes the accepted value onto the new row. Everything here fails soft: when migration 203 has not been applied yet the column is
 * missing, binding is skipped, nothing is read, and the OAuth flow works exactly as without this feature. The "missing" answer is remembered
 * for a few minutes so a deployment without the column does not run a failing query per request.
 */
import { query, execute } from "@plutomis/db";
import { isMissingColumnError } from "./mcp-oauth.js";

const RECHECK_MS = 5 * 60 * 1000;
let missingSince = 0;

type Log = { warn?: (o: unknown, m: string) => void };

const columnKnownMissing = (): boolean => missingSince > 0 && Date.now() - missingSince < RECHECK_MS;

function noteFailure(err: any, log: Log | undefined, what: string): void {
    if (isMissingColumnError(err)) {
        missingSince = Date.now();
        return;
    }
    log?.warn?.({ err: String(err?.message ?? err).slice(0, 200) }, `[MCP-OAUTH] ${what} failed`);
}

/** Test hook: forget that the column was missing. */
export function resetResourceBindingState(): void {
    missingSince = 0;
}

/** The resource bound to the token row with this access token, or null (nothing bound, no such row, or migration 203 not applied). */
export async function boundResourceOfAccessToken(accessToken: string, log?: Log): Promise<string | null> {
    if (columnKnownMissing()) return null;
    try {
        const rows: any[] = await query(`SELECT resource FROM oauthAccessToken WHERE accessToken = ? LIMIT 1`, [accessToken]);
        return typeof rows[0]?.resource === "string" && rows[0].resource ? rows[0].resource : null;
    } catch (err) {
        noteFailure(err, log, "reading the bound resource");
        return null;
    }
}

/** The resource bound to the row this refresh token belongs to (a refresh keeps the audience of the grant it renews). */
export async function boundResourceOfRefreshToken(refreshToken: string, log?: Log): Promise<string | null> {
    if (columnKnownMissing()) return null;
    try {
        const rows: any[] = await query(`SELECT resource FROM oauthAccessToken WHERE refreshToken = ? LIMIT 1`, [refreshToken]);
        return typeof rows[0]?.resource === "string" && rows[0].resource ? rows[0].resource : null;
    } catch (err) {
        noteFailure(err, log, "reading the bound resource of a refresh token");
        return null;
    }
}

/** Binds `resource` to the freshly issued token row. Returns true when written; false when skipped or failed (never throws). */
export async function bindResourceToAccessToken(accessToken: string, resource: string, log?: Log): Promise<boolean> {
    if (columnKnownMissing()) return false;
    try {
        await execute(`UPDATE oauthAccessToken SET resource = ? WHERE accessToken = ?`, [resource.slice(0, 512), accessToken]);
        return true;
    } catch (err) {
        noteFailure(err, log, "binding the resource to a token");
        return false;
    }
}
