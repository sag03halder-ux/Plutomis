/**
 * One-click LinkedIn connect and reconnect from the browser extension, through Unipile's cookie authentication (see unipile-accounts.ts
 * for the endpoints and their source). Only while EXTENSION_LINKEDIN is on; the hosted login page (routes/linkedin-accounts) is unchanged.
 *
 * Rules (the incident of 2026-11-07 is why the matching is strict: a remove-and-reconnect made a NEW linkedin_accounts row and left
 * campaigns and lists pointing at the dead one; campaigns and lead sheets reference linkedin_accounts.id):
 *  - Reconnect works on ONE existing row of the device's workspace and calls Unipile's reconnect for THAT row's Unipile account, so the
 *    row id and the Unipile account id both stay the same. Who may: the person who connected it, or the workspace owner (the same rule
 *    as POST /api/v1/linkedin-accounts/reconnect-link). Afterwards the LinkedIn identity must still be the row's (provider_id).
 *  - Connect is a new Unipile account. The seat rule of the hosted connect (checkConnectAllowed) runs first, unchanged. Afterwards the
 *    LinkedIn identity is read from Unipile and matched: an existing row of THIS workspace for the same identity is updated in place
 *    (new Unipile account id, same row id, same owner), never duplicated; a row in ANOTHER workspace is never moved (409); a placeholder
 *    row (workspace "pending-workspace", made by the status webhook) is claimed or cleaned up; only when nothing matches is a row inserted,
 *    with the same defaults as the hosted flow.
 *  - The session cookie is never stored, logged or returned. Checkpoints (2FA code, approval in the LinkedIn app) are kept as a pending
 *    row with the Unipile account id only.
 */
import { randomUUID } from "node:crypto";
import { REVIVE_SET_SQL, carryTodayCounters, markAliasesReplacedNow, recordAccountAlias } from "../../lib/linkedin-account-lifecycle.js";
import { repairChatIdsAfterReconnect } from "../../lib/linkedin-chat-repair.js";
import { LINKEDIN_CLAIMED_CODE, LINKEDIN_CLAIMED_MESSAGE, LinkedInIdentityClaimedError, LinkedInOtherWorkspaceError, deleteSupersededUnipileAccounts, gateLinkedInConnect, refuseConnectInOtherWorkspace } from "../../lib/linkedin-identity-claims.js";
import { execute, query, queryOne } from "@plutomis/db";
import { classifyLinkedInAccount } from "../../lib/linkedin-account-type.js";
import { checkConnectAllowed, resolveWorkspaceOrgId } from "../seat-assignments.service.js";
import type { DeviceAuth } from "../meeting-notes/devices.service.js";
import { createUnipileAccountsClient, scrubSecrets, type AccountCallResult, type CookieCredentials, type UnipileAccountsClient } from "./unipile-accounts.js";
import { ExtensionError } from "./errors.js";

const PENDING_WORKSPACE_ID = "pending-workspace";
const PENDING_TTL_MS = 15 * 60_000;
const HEALTH_TTL_MS = 10 * 60_000;
/** Checkpoints the extension can finish itself. The others (captcha, phone, QR code, Recruiter contract choice) go to the hosted page. */
export const SOLVABLE_CHECKPOINTS = ["2FA", "OTP", "IN_APP_VALIDATION"];

export type ConnectDeps = { unipile: UnipileAccountsClient; now?: () => number };
export const defaultConnectDeps = (): ConnectDeps => ({ unipile: createUnipileAccountsClient() });

export type ConnectInput = { accessToken: string; premiumToken?: string | null; userAgent?: string | null; linkedinAccountId?: string | null };

export type AccountView = {
    id: string;
    name: string;
    profile_url: string | null;
    picture_url: string | null;
    status: string;
    health: "ok" | "needs_reconnect" | "connecting" | "unknown";
    mine: boolean;
    can_reconnect: boolean;
};

// ---- health ---------------------------------------------------------------------------------------------------------------

const healthCache = new Map<string, { health: AccountView["health"]; at: number }>();
export const clearHealthCache = () => healthCache.clear();

/** Unipile's `sources[].status`: CREDENTIALS (session expired or password changed) and ERROR need a reconnect. */
export function healthFromUnipile(details: any): AccountView["health"] {
    const statuses: string[] = Array.isArray(details?.sources) ? details.sources.map((s: any) => String(s?.status ?? "").toUpperCase()) : [];
    if (statuses.some((s) => s === "CREDENTIALS" || s === "ERROR" || s === "PERMISSIONS")) return "needs_reconnect";
    if (statuses.some((s) => s === "CONNECTING")) return "connecting";
    if (statuses.length && statuses.every((s) => s === "OK" || s === "STOPPED")) return "ok";
    return "unknown";
}

async function accountHealth(row: any, deps: ConnectDeps): Promise<AccountView["health"]> {
    if (row.status && row.status !== "active") return row.status === "connecting" ? "connecting" : "needs_reconnect";
    const now = (deps.now ?? Date.now)();
    const hit = healthCache.get(row.account_id);
    if (hit && now - hit.at < HEALTH_TTL_MS) return hit.health;
    let health: AccountView["health"];
    try {
        // Unipile's own account record (no LinkedIn request); cached 10 minutes per account
        health = healthFromUnipile(await deps.unipile.getAccount(row.account_id));
    } catch (err: any) {
        health = err?.status === 404 ? "needs_reconnect" : "unknown";
    }
    healthCache.set(row.account_id, { health, at: now });
    return health;
}

async function workspaceOwner(workspaceId: string): Promise<string | null> {
    const ws = await queryOne<any>(`SELECT owner_user_id FROM workspaces WHERE id = ? LIMIT 1`, [workspaceId]);
    return ws?.owner_user_id ?? null;
}

const canReconnect = (row: any, auth: DeviceAuth, owner: string | null) => row.user_id === auth.userId || (!!owner && owner === auth.userId);

function view(row: any, auth: DeviceAuth, owner: string | null, health: AccountView["health"]): AccountView {
    const name = row.account_name && !String(row.account_name).startsWith("placeholder-") ? row.account_name : [row.first_name, row.last_name].filter(Boolean).join(" ") || "LinkedIn account";
    return { id: row.id, name, profile_url: row.profile_url ?? null, picture_url: row.profile_picture_url ?? null, status: row.status ?? "active", health, mine: row.user_id === auth.userId, can_reconnect: canReconnect(row, auth, owner) };
}

/** The LinkedIn accounts of the device's workspace that this person may reconnect (their own; the owner sees all), with their health. */
export async function listLinkedInAccounts(auth: DeviceAuth, deps: ConnectDeps = defaultConnectDeps()): Promise<AccountView[]> {
    const owner = await workspaceOwner(auth.workspaceId);
    const rows = await query<any>(
        `SELECT id, account_id, user_id, account_name, first_name, last_name, profile_url, profile_picture_url, status FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ?) ORDER BY created_at ASC LIMIT 50`,
        [auth.workspaceId],
    );
    const visible = rows.filter((r: any) => canReconnect(r, auth, owner));
    const out: AccountView[] = [];
    for (const r of visible) out.push(view(r, auth, owner, await accountHealth(r, deps)));
    return out;
}

// ---- connect and reconnect --------------------------------------------------------------------------------------------------

export function validateConnectInput(body: any): ConnectInput {
    const token = typeof body?.access_token === "string" ? body.access_token.trim() : "";
    // li_at is a long opaque string without spaces; anything else is not a LinkedIn session
    if (token.length < 20 || token.length > 4000 || /\s/.test(token)) throw new ExtensionError(400, "invalid_session", "That is not a LinkedIn session. Sign in to LinkedIn in this browser and try again.");
    const premium = typeof body?.premium_token === "string" && body.premium_token.trim() ? body.premium_token.trim() : null;
    if (premium && (premium.length > 4000 || /\s/.test(premium))) throw new ExtensionError(400, "invalid_session", "That is not a LinkedIn session. Sign in to LinkedIn in this browser and try again.");
    const ua = typeof body?.user_agent === "string" ? body.user_agent.trim().slice(0, 512) : null;
    const id = typeof body?.linkedin_account_id === "string" && body.linkedin_account_id.trim() ? body.linkedin_account_id.trim() : null;
    if (id && !/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new ExtensionError(404, "not_found", "That LinkedIn account was not found");
    return { accessToken: token, premiumToken: premium, userAgent: ua || null, linkedinAccountId: id };
}

function failure(r: Extract<AccountCallResult, { kind: "error" }>, secrets: (string | null | undefined)[]): ExtensionError {
    const type = (r.type ?? "").replace(/^errors\//, "");
    if (type === "wrong_account") return new ExtensionError(409, "wrong_linkedin_account", "The LinkedIn account signed in to this browser is not the one you are reconnecting. Sign in to LinkedIn as that person and try again.");
    if (type === "invalid_credentials" || type === "expired_credentials" || type === "disconnected_account" || type === "missing_credentials") return new ExtensionError(422, "linkedin_session_invalid", "LinkedIn did not accept this browser's session. Sign out of LinkedIn, sign in again, then try once more.");
    if (type === "invalid_checkpoint_solution") return new ExtensionError(422, "wrong_code", "That code was not accepted. Check it and try again.");
    if (type === "checkpoint_error") return new ExtensionError(422, "checkpoint_failed", "LinkedIn asked for an extra check that could not be finished here. Use Connect in Plutomis, Accounts instead.");
    if (r.status === 401 || r.status === 403) return new ExtensionError(503, "unipile_unauthorized", "The LinkedIn integration is not available right now. Please contact support.");
    if (r.status === 0) return new ExtensionError(503, "unipile_unreachable", "Plutomis could not reach its LinkedIn service. Try again in a minute.");
    return new ExtensionError(503, "linkedin_connect_failed", scrubSecrets(`LinkedIn could not be connected (${r.status}). Try again, or use Connect in Plutomis, Accounts.`, secrets));
}

type Identity = { providerId: string | null; publicIdentifier: string | null; username: string | null; name: string | null; details: any };

async function identityOf(unipile: UnipileAccountsClient, accountId: string): Promise<Identity> {
    const details = await unipile.getAccount(accountId);
    const im = details?.connection_params?.im ?? {};
    return {
        providerId: typeof im.id === "string" && im.id ? im.id : null,
        publicIdentifier: typeof im.publicIdentifier === "string" ? im.publicIdentifier : null,
        username: typeof im.username === "string" ? im.username : null,
        name: typeof details?.name === "string" ? details.name : null,
        details,
    };
}

export type ConnectOutcome =
    | { result: "connected" | "reconnected"; account: AccountView; matched_existing: boolean }
    | { result: "checkpoint"; pending_id: string; checkpoint: string; solvable: boolean };

async function savePending(auth: DeviceAuth, unipileAccountId: string, mode: "connect" | "reconnect", targetRowId: string | null, checkpointType: string, now: number) {
    const id = randomUUID();
    await execute(
        `INSERT INTO extension_linkedin_pending (id, workspace_id, user_id, device_id, unipile_account_id, mode, target_account_row_id, checkpoint_type, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, auth.workspaceId, auth.userId, auth.deviceId, unipileAccountId, mode, targetRowId, checkpointType, new Date(now + PENDING_TTL_MS)],
    );
    return { result: "checkpoint" as const, pending_id: id, checkpoint: checkpointType, solvable: SOLVABLE_CHECKPOINTS.includes(checkpointType) };
}

async function loadTargetRow(auth: DeviceAuth, rowId: string) {
    const row = await queryOne<any>(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?) LIMIT 1`, [rowId]);
    // another workspace's account is the same 404 as a missing one
    if (!row || row.workspace_id !== auth.workspaceId) throw new ExtensionError(404, "not_found", "That LinkedIn account was not found");
    const owner = await workspaceOwner(auth.workspaceId);
    if (!canReconnect(row, auth, owner)) throw new ExtensionError(404, "not_found", "That LinkedIn account was not found");
    if (!row.account_id || String(row.account_id).startsWith("pending")) throw new ExtensionError(409, "cannot_reconnect", "This account cannot be reconnected. Connect it again instead.");
    return { row, owner };
}

/** A reconnect Unipile accepted: the identity must still be the row's, then the same row becomes active again. */
async function finishReconnect(auth: DeviceAuth, rowId: string, deps: ConnectDeps): Promise<ConnectOutcome> {
    const { row, owner } = await loadTargetRow(auth, rowId);
    const who = await identityOf(deps.unipile, row.account_id).catch(() => null);
    const stored = row.provider_id && !String(row.provider_id).startsWith("pending") ? row.provider_id : null;
    if (who?.providerId && stored && who.providerId !== stored) {
        throw new ExtensionError(409, "wrong_linkedin_account", "The LinkedIn account signed in to this browser is not the one you are reconnecting. Sign in to LinkedIn as that person and try again.");
    }
    const now = new Date((deps.now ?? Date.now)());
    await execute(`UPDATE linkedin_accounts SET status = 'active', last_activity = ?, updated_at = ? WHERE id = ? AND workspace_id = ?`, [now, now, row.id, auth.workspaceId]);
    healthCache.delete(row.account_id);
    const fresh = await queryOne<any>(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)`, [row.id]);
    return { result: "reconnected", account: view(fresh, auth, owner, "ok"), matched_existing: true };
}

/** Chat-id repair for a row that just got a new Unipile id: fire-and-forget, never throws (lib/linkedin-chat-repair.ts). */
function startChatRepair(row: any, unipileAccountId: string): void {
    try {
        void Promise.resolve(repairChatIdsAfterReconnect({ id: row.id, account_id: unipileAccountId, workspace_id: row.workspace_id, provider_id: row.provider_id }, undefined)).catch(() => undefined);
    }
    catch { /* never fails the connect */ }
}

/** A new Unipile account Unipile accepted: match it to this workspace's row for the same LinkedIn identity, or make one. */
async function finishConnect(auth: DeviceAuth, unipileAccountId: string, deps: ConnectDeps): Promise<ConnectOutcome> {
    const who = await identityOf(deps.unipile, unipileAccountId).catch(() => null);
    if (!who?.providerId) throw new ExtensionError(503, "linkedin_identity_unknown", "LinkedIn was connected but Plutomis could not tell which account it is. Open Plutomis, Accounts, and refresh.");
    // Free-trial gate (lib/linkedin-identity-claims.ts): a LinkedIn person already claimed by a DIFFERENT Plutomis user is refused; the
    // Unipile account just made for this attempt (unipileAccountId) is deleted, nothing is created or revived.
    try {
        await gateLinkedInConnect({ providerId: who.providerId, userId: auth.userId, workspaceId: auth.workspaceId, unipileAccountId, source: "extension" });
    }
    catch (err) {
        if (err instanceof LinkedInIdentityClaimedError) throw new ExtensionError(409, LINKEDIN_CLAIMED_CODE, LINKEDIN_CLAIMED_MESSAGE);
        throw err;
    }
    const now = new Date((deps.now ?? Date.now)());
    const owner = await workspaceOwner(auth.workspaceId);
    // connect: sees removed rows too, to revive this person's removed row in this workspace instead of making a second one
    const rows = await query<any>(`SELECT * FROM linkedin_accounts WHERE provider_id = ? OR account_id = ?`, [who.providerId, unipileAccountId]);
    const all = rows.filter((r: any) => r.workspace_id && r.workspace_id !== PENDING_WORKSPACE_ID);
    // removed rows elsewhere are ignored (as a deleted row was before); a removed row here is revived below
    const real = all.filter((r: any) => !r.removed_at);
    const revive = all.find((r: any) => r.removed_at && r.workspace_id === auth.workspaceId && r.provider_id === who.providerId && r.removed_reason !== "merged") ?? null;
    const placeholders = rows.filter((r: any) => r.workspace_id === PENDING_WORKSPACE_ID && r.account_id === unipileAccountId);
    const here = real.filter((r: any) => r.workspace_id === auth.workspaceId);
    const elsewhere = real.filter((r: any) => r.workspace_id !== auth.workspaceId);
    const classified = classifyLinkedInAccount(who.details);
    const profileUrl = who.publicIdentifier ? `https://www.linkedin.com/in/${who.publicIdentifier}` : null;

    if (here.length > 0) {
        // the same person on LinkedIn is already an account of this workspace: keep that row (its campaigns and lists point at its id)
        const keep = here.find((r: any) => r.user_id === auth.userId) ?? here.sort((a: any, b: any) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")))[0];
        await execute(
            `UPDATE linkedin_accounts SET account_id = ?, status = 'active', is_premium = GREATEST(COALESCE(is_premium, 0), ?), profile_url = COALESCE(profile_url, ?), last_activity = ?, updated_at = ? WHERE id = ? AND workspace_id = ?`,
            [unipileAccountId, classified.isPremium ? 1 : 0, profileUrl, now, now, keep.id, auth.workspaceId],
        );
        await recordAccountAlias(keep, keep.account_id, unipileAccountId);
        await deleteSupersededUnipileAccounts(keep.id, unipileAccountId, [keep.account_id]);
        // the stored chat ids died with the old Unipile account: repair them now, in the background (never blocks or fails the connect)
        if (keep.account_id !== unipileAccountId) startChatRepair(keep, unipileAccountId);
        for (const p of placeholders) await execute(`DELETE FROM linkedin_accounts WHERE id = ? AND workspace_id = ?`, [p.id, PENDING_WORKSPACE_ID]);
        healthCache.delete(unipileAccountId);
        const fresh = await queryOne<any>(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)`, [keep.id]);
        return { result: "connected", account: view(fresh, auth, owner, "ok"), matched_existing: true };
    }
    if (elsewhere.length > 0) {
        // never moved between workspaces from here (that would carry its campaigns along); the person can move it in Accounts.
        // A refused connect leaves nothing behind: the placeholder goes, only the NEW Unipile account of this attempt is deleted (never an id a
        // row or alias uses), and the refusal is recorded. The same code runs for a connect that finished after a checkpoint.
        await refuseConnectInOtherWorkspace({ providerId: who.providerId, userId: auth.userId, workspaceId: auth.workspaceId, unipileAccountId, source: "extension" }).catch((err) => {
            if (!(err instanceof LinkedInOtherWorkspaceError)) throw err;
        });
        throw new ExtensionError(409, "linkedin_in_other_workspace", "This LinkedIn account is already connected in another Plutomis workspace. Switch to that workspace, or move the account in Plutomis, Accounts.");
    }
    const fallback = who.username || who.name || "";
    const firstName = fallback.split(" ")[0] || "";
    const lastName = fallback.split(" ").slice(1).join(" ") || "";
    const accountName = who.name || fallback || "LinkedIn account";
    let rowId: string;
    if (revive) {
        // the same LinkedIn person was removed from THIS workspace: the same row comes back (same id, the new Unipile id); campaigns stay
        // paused, limits and settings are the ones the person had. The seat check ran before (connectLinkedIn), as for any new account.
        rowId = revive.id;
        await execute(
            `UPDATE linkedin_accounts SET ${REVIVE_SET_SQL}, account_id = ?, user_id = ?, account_name = ?, profile_url = COALESCE(?, profile_url), is_premium = ?, linkedin_account_type = ?, status = 'active', last_activity = ?, updated_at = ? WHERE id = ? AND workspace_id = ?`,
            [unipileAccountId, auth.userId, accountName, profileUrl, classified.isPremium ? 1 : 0, classified.accountType, now, now, revive.id, auth.workspaceId],
        );
        // removal emptied account_id after recording it as an alias: the newest alias is the id this connect replaces (see markAliasesReplacedNow)
        await markAliasesReplacedNow(revive.id);
        await deleteSupersededUnipileAccounts(revive.id, unipileAccountId, [revive.account_id]);
        startChatRepair(revive, unipileAccountId);
        for (const p of placeholders) await execute(`DELETE FROM linkedin_accounts WHERE id = ? AND workspace_id = ?`, [p.id, PENDING_WORKSPACE_ID]);
    } else if (placeholders.length > 0) {
        rowId = placeholders[0].id;
        await execute(
            `UPDATE linkedin_accounts SET workspace_id = ?, user_id = ?, provider_id = ?, account_name = ?, first_name = ?, last_name = ?, profile_url = ?, is_premium = ?, linkedin_account_type = ?, status = 'active', weekly_connection_limit = 100, weekly_inmail_limit = 70, last_activity = ?, updated_at = ? WHERE id = ? AND workspace_id = ?`,
            [auth.workspaceId, auth.userId, who.providerId, accountName, firstName, lastName, profileUrl, classified.isPremium ? 1 : 0, classified.accountType, now, now, rowId, PENDING_WORKSPACE_ID],
        );
        for (const p of placeholders.slice(1)) await execute(`DELETE FROM linkedin_accounts WHERE id = ? AND workspace_id = ?`, [p.id, PENDING_WORKSPACE_ID]);
    } else {
        rowId = randomUUID();
        // the same defaults as the hosted flow (unipile-webhook.service createLinkedInAccountFromUnipile): 100 connections and 70 InMails a week
        await execute(
            `INSERT INTO linkedin_accounts (id, account_id, provider_id, user_id, workspace_id, account_name, first_name, last_name, profile_url, is_premium, linkedin_account_type, status, weekly_connection_limit, weekly_inmail_limit, last_activity, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 100, 70, ?, ?, ?)`,
            [rowId, unipileAccountId, who.providerId, auth.userId, auth.workspaceId, accountName, firstName, lastName, profileUrl, classified.isPremium ? 1 : 0, classified.accountType, now, now, now],
        );
    }
    // today's counters of the same person removed elsewhere today carry over: re-adding cannot reset a limit
    await carryTodayCounters(rowId, who.providerId);
    // the status webhook may have made a placeholder meanwhile: it is ours and unfinished, remove it so the account id is not doubled
    await execute(`DELETE FROM linkedin_accounts WHERE account_id = ? AND workspace_id = ? AND id <> ?`, [unipileAccountId, PENDING_WORKSPACE_ID, rowId]);
    const fresh = await queryOne<any>(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ?)`, [rowId]);
    return { result: "connected", account: view(fresh, auth, owner, "ok"), matched_existing: !!revive };
}

export async function connectLinkedIn(auth: DeviceAuth, input: ConnectInput, deps: ConnectDeps = defaultConnectDeps()): Promise<ConnectOutcome> {
    const creds: CookieCredentials = { accessToken: input.accessToken, premiumToken: input.premiumToken, userAgent: input.userAgent };
    const secrets = [input.accessToken, input.premiumToken];
    const now = (deps.now ?? Date.now)();
    if (input.linkedinAccountId) {
        const { row } = await loadTargetRow(auth, input.linkedinAccountId);
        const r = await deps.unipile.reconnectWithCookie(row.account_id, creds);
        if (r.kind === "error") throw failure(r, secrets);
        if (r.kind === "checkpoint") return savePending(auth, row.account_id, "reconnect", row.id, r.checkpointType, now);
        return finishReconnect(auth, row.id, deps);
    }
    // a new account: the seat rule of the hosted connect, unchanged
    const seat = await checkConnectAllowed(auth.userId, await resolveWorkspaceOrgId(auth.workspaceId), "linkedin");
    if (!seat.ok) throw new ExtensionError(seat.status, seat.code, seat.message);
    const r = await deps.unipile.connectWithCookie(creds);
    if (r.kind === "error") throw failure(r, secrets);
    if (r.kind === "checkpoint") return savePending(auth, r.accountId, "connect", null, r.checkpointType, now);
    return finishConnect(auth, r.accountId, deps);
}

/** Finishes a checkpoint: a 2FA or OTP code, or (check) after the person approved the sign-in in the LinkedIn app. */
export async function solveCheckpoint(auth: DeviceAuth, body: any, deps: ConnectDeps = defaultConnectDeps()): Promise<ConnectOutcome> {
    const pendingId = typeof body?.pending_id === "string" ? body.pending_id : "";
    const now = (deps.now ?? Date.now)();
    const p = pendingId
        ? await queryOne<any>(`SELECT * FROM extension_linkedin_pending WHERE id = ? AND workspace_id = ? AND user_id = ? AND device_id = ?`, [pendingId, auth.workspaceId, auth.userId, auth.deviceId])
        : null;
    if (!p || new Date(p.expires_at).getTime() < now) throw new ExtensionError(404, "checkpoint_expired", "This sign-in check has expired. Press Connect again.");
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    let accepted = false;
    if (code) {
        if (!/^[A-Za-z0-9]{4,12}$/.test(code)) throw new ExtensionError(400, "wrong_code", "Type the code LinkedIn sent you (4 to 12 letters or digits).");
        const r = await deps.unipile.solveCheckpoint(p.unipile_account_id, code);
        if (r.kind === "error") throw failure(r, [code]);
        if (r.kind === "checkpoint") {
            await execute(`UPDATE extension_linkedin_pending SET checkpoint_type = ? WHERE id = ? AND workspace_id = ?`, [r.checkpointType, p.id, auth.workspaceId]);
            return { result: "checkpoint", pending_id: p.id, checkpoint: r.checkpointType, solvable: SOLVABLE_CHECKPOINTS.includes(r.checkpointType) };
        }
        accepted = true;
    } else {
        const details = await deps.unipile.getAccount(p.unipile_account_id).catch(() => null);
        accepted = healthFromUnipile(details) === "ok";
        if (!accepted) return { result: "checkpoint", pending_id: p.id, checkpoint: p.checkpoint_type ?? "IN_APP_VALIDATION", solvable: true };
    }
    await execute(`DELETE FROM extension_linkedin_pending WHERE id = ? AND workspace_id = ?`, [p.id, auth.workspaceId]);
    return p.mode === "reconnect" ? finishReconnect(auth, p.target_account_row_id, deps) : finishConnect(auth, p.unipile_account_id, deps);
}
