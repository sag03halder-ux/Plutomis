/**
 * LinkedIn connect links (migration 199).
 *
 * A workspace member makes a link and sends it to someone. That person opens /connect-linkedin/<token> without a Plutomis account, presses
 * Connect and signs in to LinkedIn on Unipile's hosted page. Unipile's CREATION_SUCCESS webhook then connects the account into the member's
 * workspace through the normal path (createLinkedInAccountFromUnipile): the member owns it, the seat rules are the same as when the member connects
 * an account themselves, and they are checked twice (when the link is made, and again when the person presses Connect).
 *
 * The token is the credential: 24 random bytes, only its SHA-256 is stored, every unknown token answers the same 404. A link works once.
 * The invite's id travels in the Unipile link name as a third segment ("<userId>|<workspaceId>|invite:<id>"); the webhook reads the first two as
 * before and marks the invite connected or refused from the third.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { getUnipileConfig, applyUnipileAuthDomain } from "../lib/unipile.js";
import { withWebhookSecret } from "../lib/webhook-secret.js";
import { LINKEDIN_CLAIMED_CODE, LINKEDIN_CLAIMED_MESSAGE, LINKEDIN_OTHER_WORKSPACE_CODE, LINKEDIN_OTHER_WORKSPACE_MESSAGE } from "../lib/linkedin-identity-claims.js";
import { userCanAccessWorkspace } from "../middleware/workspace-guard.js";
import { checkConnectAllowed, resolveWorkspaceOrgId } from "./seat-assignments.service.js";
import { resolveLinkedInAccount } from "../lib/linkedin-account-lifecycle.js";
import { primaryAppUrl } from "../lib/app-url.js";

export const INVITE_EXPIRY_HOURS = [24, 72, 168] as const;
export const INVITE_DEFAULT_EXPIRY_HOURS = 72;
/** How long the Unipile hosted page itself stays valid after the person presses Connect. */
const HOSTED_LINK_MINUTES = 60;
const INVITE_SEGMENT = "invite:";

export type InviteStatus = "pending" | "opened" | "connected" | "refused" | "revoked" | "expired";

export class InviteError extends Error {
    constructor(public status: number, public code: string, message: string) {
        super(message);
    }
}

const NOT_FOUND = () => new InviteError(404, "not_found", "This link is not valid");
const UNAVAILABLE = () => new InviteError(409, "unavailable", "This link can't be used right now. Ask the person who sent it.");

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(24).toString("base64url");
/** Tokens are base64url of 24 bytes: anything else is answered as not found without a database read. */
export const isTokenShape = (token: unknown): token is string => typeof token === "string" && /^[A-Za-z0-9_-]{32}$/.test(token);

const appUrl = () => primaryAppUrl();
export const inviteUrl = (token: string) => `${appUrl()}/connect-linkedin/${token}`;

const iso = (v: any) => (v ? new Date(v).toISOString() : null);

/** The status a person or a member sees: pending/opened links past their expiry read as expired. */
export function effectiveStatus(row: { status: string; expires_at: any }, now = Date.now()): InviteStatus {
    if ((row.status === "pending" || row.status === "opened") && new Date(row.expires_at).getTime() <= now) return "expired";
    return row.status as InviteStatus;
}

export function refusalMessage(code: string | null | undefined): string | null {
    if (!code) return null;
    if (code === LINKEDIN_CLAIMED_CODE) return LINKEDIN_CLAIMED_MESSAGE;
    if (code === LINKEDIN_OTHER_WORKSPACE_CODE) return LINKEDIN_OTHER_WORKSPACE_MESSAGE;
    return "The LinkedIn account could not be connected.";
}

/** "<userId>|<workspaceId>|invite:<id>": the invite id from a Unipile link name, or null for a normal connect. */
export function inviteIdFromLinkName(name: unknown): string | null {
    if (typeof name !== "string") return null;
    const part = name.split("|")[2];
    if (!part || !part.startsWith(INVITE_SEGMENT)) return null;
    const id = part.slice(INVITE_SEGMENT.length);
    return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

async function seatAllows(userId: string, workspaceId: string) {
    return checkConnectAllowed(userId, await resolveWorkspaceOrgId(workspaceId), "linkedin");
}

/**
 * The name of the account a link connected, through THE resolver: Unipile can give an account a new id during the connect (the old one is kept
 * as an alias), so a plain account_id lookup missed it. A removed account shows no name.
 */
async function connectedAccountName(workspaceId: string, ref: string): Promise<string | null> {
    const found = await resolveLinkedInAccount(workspaceId, ref);
    if (!found || found.state === "removed") return null;
    return found.row?.account_name ? String(found.row.account_name) : null;
}

// ---------------------------------------------------------------------------------------------------------------- member side

export async function createInvite(a: { userId: string; workspaceId: string; label?: string | null; expiresInHours?: number }) {
    const seat = await seatAllows(a.userId, a.workspaceId);
    if (!seat.ok) throw new InviteError(seat.status, seat.code, seat.message);
    const hours = (INVITE_EXPIRY_HOURS as readonly number[]).includes(Number(a.expiresInHours)) ? Number(a.expiresInHours) : INVITE_DEFAULT_EXPIRY_HOURS;
    const id = randomUUID();
    const token = newToken();
    const label = a.label?.trim().slice(0, 80) || null;
    const expiresAt = new Date(Date.now() + hours * 3600_000);
    await execute(
        `INSERT INTO linkedin_connect_invites (id, workspace_id, created_by, token_hash, label, status, expires_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
        [id, a.workspaceId, a.userId, hashToken(token), label, expiresAt],
    );
    return { id, url: inviteUrl(token), label, status: "pending" as InviteStatus, expires_at: expiresAt.toISOString(), created_at: new Date().toISOString() };
}

export async function listInvites(workspaceId: string) {
    const rows = (await query(
        `SELECT id, created_by, label, status, expires_at, created_at, account_id, refusal_code FROM linkedin_connect_invites WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100`,
        [workspaceId],
    )) as any[];
    // two plain lookups instead of JOINs: the auth and account tables do not share this table's collation everywhere
    const creators = [...new Set(rows.map((r) => String(r.created_by)))];
    const names = new Map<string, string>();
    if (creators.length) {
        const users = (await query(`SELECT id, name FROM \`user\` WHERE id IN (${creators.map(() => "?").join(",")})`, creators)) as any[];
        for (const u of users) names.set(String(u.id), String(u.name ?? ""));
    }
    const accountIds = [...new Set(rows.map((r) => r.account_id).filter(Boolean).map(String))];
    const accounts = new Map<string, string>();
    for (const ref of accountIds) {
        const name = await connectedAccountName(workspaceId, ref);
        if (name) accounts.set(ref, name);
    }
    return rows.map((r) => ({
        id: String(r.id),
        label: r.label ?? null,
        status: effectiveStatus(r),
        expires_at: iso(r.expires_at),
        created_at: iso(r.created_at),
        created_by_name: names.get(String(r.created_by)) || null,
        account_name: r.account_id ? accounts.get(String(r.account_id)) || null : null,
        refusal_message: r.status === "refused" ? refusalMessage(r.refusal_code) : null,
    }));
}

export async function revokeInvite(a: { workspaceId: string; inviteId: string; userId: string }) {
    const res = await execute(
        `UPDATE linkedin_connect_invites SET status = 'revoked', revoked_at = NOW(3), revoked_by = ? WHERE id = ? AND workspace_id = ? AND status IN ('pending','opened')`,
        [a.userId, a.inviteId, a.workspaceId],
    );
    if ((res?.affectedRows ?? 0) === 0) {
        const row = await queryOne(`SELECT status FROM linkedin_connect_invites WHERE id = ? AND workspace_id = ?`, [a.inviteId, a.workspaceId]);
        if (!row) throw NOT_FOUND();
        throw new InviteError(409, "not_revocable", "This link can no longer be revoked.");
    }
}

// ---------------------------------------------------------------------------------------------------------------- public side

async function byToken(token: unknown) {
    if (!isTokenShape(token)) throw NOT_FOUND();
    const row = await queryOne(`SELECT * FROM linkedin_connect_invites WHERE token_hash = ? LIMIT 1`, [hashToken(token)]);
    if (!row) throw NOT_FOUND();
    return row as any;
}

/** What the person who received the link sees. Only for a valid token; no ids, no emails. */
export async function publicLookup(token: unknown) {
    const row = await byToken(token);
    const ws = await queryOne(`SELECT name FROM workspaces WHERE id = ? LIMIT 1`, [row.workspace_id]);
    const user = await queryOne(`SELECT name FROM \`user\` WHERE id = ? LIMIT 1`, [row.created_by]);
    const accountName = row.status === "connected" && row.account_id ? await connectedAccountName(String(row.workspace_id), String(row.account_id)) : null;
    return {
        status: effectiveStatus(row),
        workspace_name: ws?.name ? String(ws.name) : "a Plutomis workspace",
        invited_by: String(user?.name ?? "").trim().split(/\s+/)[0] || "Someone",
        label: row.label ?? null,
        expires_at: iso(row.expires_at),
        account_name: accountName,
    };
}

export type HostedLinkFn = (payload: Record<string, unknown>) => Promise<string>;

/** Unipile's hosted page, the same request as the member's own connect (routes/linkedin-accounts: startLinkedInConnect). */
export const createHostedLink: HostedLinkFn = async (payload) => {
    const { apiKey, apiUrl } = getUnipileConfig();
    const res = await fetch(`${apiUrl}/api/v1/hosted/accounts/link`, {
        method: "POST",
        headers: { "Content-Type": "application/json", accept: "application/json", "X-API-KEY": apiKey },
        body: JSON.stringify({ ...payload, api_url: apiUrl }),
        signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { /* not JSON */ }
    if (!res.ok || !body?.url) throw new InviteError(503, "unavailable", "LinkedIn sign-in is not available right now. Try again in a few minutes.");
    return applyUnipileAuthDomain(body.url);
};

/** The person pressed Connect: check the link and the member's seats again, then hand back Unipile's hosted page. */
export async function startFromInvite(token: unknown, deps: { hostedLink?: HostedLinkFn; now?: number } = {}) {
    const row = await byToken(token);
    const status = effectiveStatus(row, deps.now);
    if (status === "expired") throw new InviteError(410, "expired", "This link has expired. Ask the person who sent it for a new one.");
    if (status === "connected" || status === "refused") throw new InviteError(410, "used", "This link has already been used. Ask the person who sent it for a new one.");
    if (status === "revoked") throw new InviteError(410, "revoked", "This link was cancelled. Ask the person who sent it for a new one.");
    // the member may have left the workspace or run out of seats since making the link: a neutral answer, nothing about their plan
    if (!(await userCanAccessWorkspace(row.created_by, row.workspace_id))) throw UNAVAILABLE();
    if (!(await seatAllows(row.created_by, row.workspace_id)).ok) throw UNAVAILABLE();
    const back = inviteUrl(String(token));
    const url = await (deps.hostedLink ?? createHostedLink)({
        type: "create",
        providers: ["LINKEDIN"],
        expiresOn: new Date((deps.now ?? Date.now()) + HOSTED_LINK_MINUTES * 60_000).toISOString(),
        name: `${row.created_by}|${row.workspace_id}|${INVITE_SEGMENT}${row.id}`,
        success_redirect_url: `${back}?step=done`,
        failure_redirect_url: `${back}?step=failed`,
        notify_url: withWebhookSecret(`${appUrl()}/api/v1/linkedin-accounts/callback`),
        bypass_success_screen: true,
    });
    await execute(
        `UPDATE linkedin_connect_invites SET status = IF(status = 'pending', 'opened', status), opened_at = COALESCE(opened_at, NOW(3)) WHERE id = ?`,
        [row.id],
    );
    return { url };
}

// ---------------------------------------------------------------------------------------------------------------- webhook side

/** After createLinkedInAccountFromUnipile succeeded for a link name with an invite segment. Never throws: the account is connected either way. */
export async function markInviteConnected(linkName: unknown, accountId: string, log?: any) {
    const id = inviteIdFromLinkName(linkName);
    if (!id) return;
    try {
        await execute(
            `UPDATE linkedin_connect_invites SET status = 'connected', account_id = ?, connected_at = NOW(3) WHERE id = ? AND status IN ('pending','opened')`,
            [accountId, id],
        );
    } catch (err: any) {
        log?.warn?.({ err: err?.message, invite_id: id }, "[CONNECT_INVITE] could not mark the invite connected");
    }
}

/** The connection was refused (the LinkedIn account belongs to another Plutomis account or workspace). Never throws. */
export async function markInviteRefused(linkName: unknown, code: string, log?: any) {
    const id = inviteIdFromLinkName(linkName);
    if (!id) return;
    try {
        await execute(
            `UPDATE linkedin_connect_invites SET status = 'refused', refusal_code = ? WHERE id = ? AND status IN ('pending','opened')`,
            [code.slice(0, 64), id],
        );
    } catch (err: any) {
        log?.warn?.({ err: err?.message, invite_id: id }, "[CONNECT_INVITE] could not mark the invite refused");
    }
}
