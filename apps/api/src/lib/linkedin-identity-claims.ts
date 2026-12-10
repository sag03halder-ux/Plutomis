/**
 * The ledger of LinkedIn identities (migration 189): one LinkedIn person (provider_id) is CLAIMED by the first Plutomis user who connects
 * them, so the same person cannot be used to start a free trial from a second Plutomis account.
 *
 *  - No claim: the connecting user claims it (first come, first served).
 *  - The claim is the connecting user's own (same user id): nothing changes (revive, reconnect, another workspace of theirs).
 *  - The claim is another user's (another user id, so another email, workspace owner or organization): the connect is BLOCKED. Nothing is
 *    created or revived, a placeholder row is removed, the Unipile account that was just made for this attempt is deleted, a row in
 *    linkedin_connect_blocks says what happened, and the person is told (see latestUnseenBlock, routes/linkedin-accounts).
 *  - A released claim (an admin released it) counts as no claim: the connecting user claims it again.
 *
 * Unipile makes a NEW account (new id) for every connect, and the claimant's own Unipile account keeps living. The block therefore only
 * ever deletes the id taken from THIS connect attempt. A cheap guard still refuses to delete an id that a real linkedin_accounts row or an
 * alias points at (never expected; it would be the claimant's account).
 *
 * The claimant's email is kept in the ledger for support only: nothing here returns it, and the message shown names nobody.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { deleteAccountsAtUnipile } from "./linkedin-account-lifecycle.js";

type Log = { warn?: (o: unknown, m?: string) => void; info?: (o: unknown, m?: string) => void; error?: (o: unknown, m?: string) => void } | undefined | null;

export const LINKEDIN_CLAIMED_CODE = "linkedin_identity_claimed";
export const LINKEDIN_CLAIMED_MESSAGE =
    "This LinkedIn account is already connected to a different Plutomis account, so it can't be connected here. If it is yours, sign in to the account you used first, or contact support.";

export const LINKEDIN_OTHER_WORKSPACE_CODE = "linkedin_in_other_workspace";
export const LINKEDIN_OTHER_WORKSPACE_MESSAGE =
    "This LinkedIn account is already connected in another of your workspaces. To use it here, open that workspace, go to Accounts and move it, or remove it there first.";

const PENDING_WORKSPACE_ID = "pending-workspace";

/** Thrown after a connect was refused because the same person is already live in ANOTHER workspace (everything is already cleaned up). */
export class LinkedInOtherWorkspaceError extends Error {
    code = LINKEDIN_OTHER_WORKSPACE_CODE;
    constructor() {
        super(LINKEDIN_OTHER_WORKSPACE_MESSAGE);
        this.name = "LinkedInOtherWorkspaceError";
    }
}

/** Any refused connect (different user, or another workspace of the same user): the stable code and the words for the person, else null. */
export function connectRefusalOf(err: unknown): { code: string; message: string } | null {
    if (err instanceof LinkedInIdentityClaimedError) return { code: LINKEDIN_CLAIMED_CODE, message: LINKEDIN_CLAIMED_MESSAGE };
    if (err instanceof LinkedInOtherWorkspaceError) return { code: LINKEDIN_OTHER_WORKSPACE_CODE, message: LINKEDIN_OTHER_WORKSPACE_MESSAGE };
    return null;
}

export type BlockReason = "different_user" | "other_workspace";

/** Thrown after a connect was blocked (everything is already cleaned up). */
export class LinkedInIdentityClaimedError extends Error {
    code = LINKEDIN_CLAIMED_CODE;
    constructor() {
        super(LINKEDIN_CLAIMED_MESSAGE);
        this.name = "LinkedInIdentityClaimedError";
    }
}

export type ConnectSource = "hosted" | "extension";
export type ClaimOutcome = "claimed" | "same_user" | "reclaimed" | "blocked" | "no_ledger";

const usable = (providerId: string | null | undefined): providerId is string => !!providerId && providerId !== "pending-provider" && providerId.length <= 255;

function isMissingTable(err: unknown): boolean {
    const e: any = err;
    return e?.code === "ER_NO_SUCH_TABLE" || /doesn't exist/i.test(String(e?.message ?? ""));
}

async function getClaim(providerId: string): Promise<any | null> {
    return (await queryOne(`SELECT * FROM linkedin_identity_claims WHERE provider_id = ? LIMIT 1`, [providerId])) ?? null;
}

async function emailOf(userId: string): Promise<string | null> {
    try {
        const u: any = await queryOne(`SELECT email FROM user WHERE id = ? LIMIT 1`, [userId]);
        return u?.email ? String(u.email) : null;
    }
    catch { return null; }
}

async function orgOf(workspaceId: string): Promise<string | null> {
    try {
        const w: any = await queryOne(`SELECT organization_id FROM workspaces WHERE id = ? LIMIT 1`, [workspaceId]);
        return w?.organization_id ? String(w.organization_id) : null;
    }
    catch { return null; }
}

async function insertClaim(providerId: string, userId: string, workspaceId: string | null, claimedAt?: Date | null): Promise<void> {
    const at = claimedAt ?? new Date();
    await execute(
        `INSERT IGNORE INTO linkedin_identity_claims (id, provider_id, first_user_id, first_user_email, first_workspace_id, first_org_id, first_claimed_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW(3))`,
        [randomUUID(), providerId, userId, await emailOf(userId), workspaceId, workspaceId ? await orgOf(workspaceId) : null, at],
    );
}

/**
 * Decides who owns this LinkedIn identity and records it. Never throws for a normal answer; "blocked" is an answer. If the ledger table is
 * missing (migration 189 not applied) it logs an error and lets the connect continue ("no_ledger"): migrations go before the code.
 */
export async function ensureIdentityClaim(args: { providerId: string | null | undefined; userId: string; workspaceId: string; log?: Log }): Promise<{ outcome: ClaimOutcome; claimId: string | null }> {
    const { providerId, userId, workspaceId, log } = args;
    if (!usable(providerId) || !userId) return { outcome: "no_ledger", claimId: null };
    try {
        let claim = await getClaim(providerId);
        if (!claim) {
            // A person connected before the ledger existed (or between the migration and this code): the earliest row of theirs decides.
            // lifecycle: connect gate, sees removed rows too (a removed account still proves who connected the person first)
            const first: any = await queryOne(
                `SELECT user_id, workspace_id, created_at FROM linkedin_accounts WHERE provider_id = ? AND workspace_id <> 'pending-workspace' AND user_id NOT IN ('', 'pending-user') ORDER BY COALESCE(created_at, '9999-12-31 00:00:00') ASC, id ASC LIMIT 1`,
                [providerId],
            );
            if (first?.user_id) await insertClaim(providerId, String(first.user_id), first.workspace_id ? String(first.workspace_id) : null, first.created_at ? new Date(first.created_at) : null);
            else await insertClaim(providerId, userId, workspaceId);
            claim = await getClaim(providerId);
            if (!claim) return { outcome: "claimed", claimId: null }; // could not read it back: nothing known, nothing blocked
        }
        if (claim.released_at) {
            const res: any = await execute(
                `UPDATE linkedin_identity_claims SET first_user_id = ?, first_user_email = ?, first_workspace_id = ?, first_org_id = ?, first_claimed_at = NOW(3), last_seen_at = NOW(3),
                        released_at = NULL, released_by = NULL, release_count = release_count + 1 WHERE id = ? AND released_at IS NOT NULL`,
                [userId, await emailOf(userId), workspaceId, await orgOf(workspaceId), claim.id],
            );
            if (Number(res?.affectedRows ?? 0) > 0) {
                log?.info?.({ claimId: claim.id }, "[LINKEDIN_CLAIMS] a released LinkedIn identity was claimed again");
                return { outcome: "reclaimed", claimId: String(claim.id) };
            }
            claim = await getClaim(providerId); // someone else re-claimed it first
            if (!claim) return { outcome: "claimed", claimId: null };
        }
        if (String(claim.first_user_id) === String(userId)) {
            await execute(`UPDATE linkedin_identity_claims SET last_seen_at = NOW(3) WHERE id = ?`, [claim.id]);
            // a claim made in this very call reads back as the connecting user's too
            return { outcome: "same_user", claimId: String(claim.id) };
        }
        return { outcome: "blocked", claimId: String(claim.id) };
    }
    catch (err) {
        if (isMissingTable(err)) {
            log?.error?.({ err: err instanceof Error ? err.message : String(err) }, "[LINKEDIN_CLAIMS] the identity ledger table is missing (apply migration 189): the connect is NOT checked");
            return { outcome: "no_ledger", claimId: null };
        }
        throw err;
    }
}

/**
 * True when the Unipile id is referenced by a real (not placeholder) linkedin_accounts row or by an alias. A refused attempt has a NEW
 * Unipile id that nothing references, so this is false in the normal case; if it is ever true the id may be somebody's real account and
 * is left alone.
 */
export async function unipileIdIsInUse(unipileAccountId: string): Promise<boolean> {
    // lifecycle: connect gate, any real row counts (live or removed), the guard before deleting at Unipile
    const row = await queryOne(`SELECT id FROM linkedin_accounts WHERE account_id = ? AND workspace_id <> 'pending-workspace' LIMIT 1`, [unipileAccountId]);
    if (row) return true;
    try {
        return !!(await queryOne(`SELECT unipile_account_id FROM linkedin_account_aliases WHERE unipile_account_id = ? LIMIT 1`, [unipileAccountId]));
    }
    catch { return true; } // cannot tell: do not delete
}

export type BlockInput = {
    providerId: string;
    claimId: string | null;
    userId: string;
    workspaceId: string | null;
    /** The Unipile account made for THIS connect attempt: the only id that may be deleted. */
    unipileAccountId: string | null;
    source: ConnectSource;
    /** Why it was refused (default: a different Plutomis user). */
    reason?: BlockReason;
    log?: Log;
};

/** Cleans up a refused attempt: placeholder rows removed, the new Unipile account deleted (unless something references it), the block recorded. */
export async function recordBlockedConnect(input: BlockInput): Promise<{ blockId: string; unipileAction: "deleted" | "already_gone" | "kept_in_use" | "failed" | "none" }> {
    const { providerId, claimId, userId, workspaceId, unipileAccountId, source, log } = input;
    const reason: BlockReason = input.reason ?? "different_user";
    let unipileAction: "deleted" | "already_gone" | "kept_in_use" | "failed" | "none" = "none";
    if (unipileAccountId) {
        // our own unfinished placeholder rows of this attempt (the status notice makes one); nothing references them
        await execute(`DELETE FROM linkedin_accounts WHERE account_id = ? AND workspace_id = 'pending-workspace'`, [unipileAccountId]).catch(() => undefined);
        if (await unipileIdIsInUse(unipileAccountId)) {
            unipileAction = "kept_in_use";
            log?.warn?.({ unipile_account_id: unipileAccountId }, "[LINKEDIN_CLAIMS] blocked connect: the new Unipile id is referenced by an existing account row or alias, so it was NOT deleted at Unipile");
        }
        else {
            const r = await deleteAccountsAtUnipile([unipileAccountId], log);
            unipileAction = r.deleted > 0 ? "deleted" : r.already_gone > 0 ? "already_gone" : "failed";
        }
    }
    const unipileDeleted = unipileAction === "deleted" || unipileAction === "already_gone" ? 1 : 0;
    // the hosted flow can reach us twice for one attempt (Unipile's notice and the browser): one row per attempt
    const prior: any = unipileAccountId
        ? await queryOne(`SELECT id FROM linkedin_connect_blocks WHERE attempting_user_id = ? AND unipile_account_id = ? AND blocked_at > (NOW(3) - INTERVAL 10 MINUTE) LIMIT 1`, [userId, unipileAccountId])
        : null;
    let blockId: string;
    if (prior?.id) {
        blockId = String(prior.id);
        await execute(`UPDATE linkedin_connect_blocks SET unipile_action = ?, unipile_deleted = GREATEST(unipile_deleted, ?) WHERE id = ?`, [unipileAction, unipileDeleted, blockId]);
    }
    else {
        blockId = randomUUID();
        await execute(
            `INSERT INTO linkedin_connect_blocks (id, blocked_at, attempting_user_id, attempting_workspace_id, provider_id, claim_id, unipile_account_id, unipile_deleted, unipile_action, reason, source)
             VALUES (?, NOW(3), ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [blockId, userId, workspaceId, providerId, claimId, unipileAccountId, unipileDeleted, unipileAction, reason, source],
        );
    }
    log?.warn?.({ claimId, blockId, unipileAction, source, reason }, reason === "other_workspace"
        ? "[LINKEDIN_CLAIMS] a LinkedIn account already live in another workspace of the same user was refused (connect never moves an account)"
        : "[LINKEDIN_CLAIMS] a LinkedIn account already connected to a different Plutomis account was refused");
    return { blockId, unipileAction };
}

/**
 * THE gate. Call it in every path that can create or revive a linkedin_accounts row, right after Unipile made the account and the
 * LinkedIn identity (provider_id) is known. Returns when the connect may continue; throws LinkedInIdentityClaimedError after a block.
 */
export async function gateLinkedInConnect(args: { providerId: string | null | undefined; userId: string; workspaceId: string; unipileAccountId: string | null; source: ConnectSource; log?: Log }): Promise<{ outcome: ClaimOutcome; claimId: string | null }> {
    const res = await ensureIdentityClaim(args);
    if (res.outcome !== "blocked") return res;
    await recordBlockedConnect({ providerId: String(args.providerId), claimId: res.claimId, userId: args.userId, workspaceId: args.workspaceId, unipileAccountId: args.unipileAccountId, source: args.source, log: args.log });
    throw new LinkedInIdentityClaimedError();
}

/**
 * The same user connects a LinkedIn person who is already a LIVE row of ANOTHER workspace. Connecting never moves an account between
 * workspaces (its leads, campaigns and lists stay in the workspace they belong to; the explicit Move in Accounts is the only mover), so
 * the connect is refused: a placeholder is removed, the NEW Unipile account of this attempt is deleted (never an id that a row or an
 * alias references: the existing row's account stays live), a block row is written, and LinkedInOtherWorkspaceError is thrown.
 * Call it AFTER gateLinkedInConnect (a different user is refused there first, with its own message).
 */
export async function refuseConnectInOtherWorkspace(args: { providerId: string; userId: string; workspaceId: string; unipileAccountId: string | null; source: ConnectSource; log?: Log }): Promise<never> {
    await recordBlockedConnect({ ...args, claimId: null, reason: "other_workspace" });
    throw new LinkedInOtherWorkspaceError();
}

/**
 * The same person connecting the same LinkedIn again: the row's EARLIER Unipile accounts (aliases, and the id the row had) may still be
 * alive at Unipile (accounts removed before rows were kept were only marked removed, not deleted there). Best effort: delete them so one
 * LinkedIn profile does not keep two live Unipile accounts for one user. Only ids of THIS row (same claimant) are touched, never the
 * new id and never an id a live row of any workspace currently uses. Never throws.
 */
export async function deleteSupersededUnipileAccounts(rowId: string, keepUnipileId: string, alsoOldIds: Array<string | null | undefined> = [], log?: Log): Promise<{ deleted: number; already_gone: number; failed: number }> {
    const none = { deleted: 0, already_gone: 0, failed: 0 };
    try {
        // never before the new account is in place: the row must already hold the new Unipile id and be live, otherwise nothing is deleted
        // (2026-12-03: a stale write had put the old id back, the old Unipile account was deleted, and the live account was then removed)
        const holder = await queryOne(`SELECT account_id FROM linkedin_accounts WHERE id = ? AND removed_at IS NULL LIMIT 1`, [rowId]);
        if (!holder || String(holder.account_id) !== keepUnipileId) {
            log?.warn?.({ rowId }, "[LINKEDIN_CLAIMS] the account does not hold the new Unipile id yet: earlier Unipile accounts are kept");
            return none;
        }
        const aliases: any[] = await query(`SELECT unipile_account_id FROM linkedin_account_aliases WHERE account_row_id = ?`, [rowId]);
        const candidates = new Set<string>([...aliases.map((a) => String(a.unipile_account_id)), ...alsoOldIds.map((x) => String(x ?? ""))]);
        candidates.delete(keepUnipileId);
        candidates.delete("");
        const ids: string[] = [];
        for (const id of candidates) {
            if (id.startsWith("pending")) continue;
            // lifecycle: another live row that uses this Unipile id keeps it
            const live = await queryOne(`SELECT id FROM linkedin_accounts WHERE removed_at IS NULL AND account_id = ? LIMIT 1`, [id]);
            if (!live) ids.push(id);
        }
        if (ids.length === 0) return none;
        const r = await deleteAccountsAtUnipile(ids, log);
        log?.info?.({ rowId, ...r }, "[LINKEDIN_CLAIMS] earlier Unipile accounts of the same LinkedIn person were deleted (best effort)");
        return r;
    }
    catch (err) {
        log?.warn?.({ err: err instanceof Error ? err.message : String(err), rowId }, "[LINKEDIN_CLAIMS] could not clean up earlier Unipile accounts");
        return none;
    }
}

/* ─── what the person sees ─── */

export type BlockNotice = { id: string; blocked_at: string; code: string; message: string };

/** The newest refused connect of this user that they have not dismissed (last 24 hours). Says nothing about the other account. */
export async function latestUnseenBlock(userId: string): Promise<BlockNotice | null> {
    if (!userId) return null;
    try {
        const b: any = await queryOne(
            `SELECT id, blocked_at, reason FROM linkedin_connect_blocks WHERE attempting_user_id = ? AND seen_at IS NULL AND blocked_at > (NOW(3) - INTERVAL 24 HOUR) ORDER BY blocked_at DESC LIMIT 1`,
            [userId],
        );
        if (!b) return null;
        const other = b.reason === "other_workspace";
        return {
            id: String(b.id),
            blocked_at: new Date(b.blocked_at).toISOString(),
            code: other ? LINKEDIN_OTHER_WORKSPACE_CODE : LINKEDIN_CLAIMED_CODE,
            message: other ? LINKEDIN_OTHER_WORKSPACE_MESSAGE : LINKEDIN_CLAIMED_MESSAGE,
        };
    }
    catch { return null; }
}

export async function dismissBlocks(userId: string): Promise<number> {
    const res: any = await execute(`UPDATE linkedin_connect_blocks SET seen_at = NOW(3) WHERE attempting_user_id = ? AND seen_at IS NULL`, [userId]);
    return Number(res?.affectedRows ?? 0);
}

/** The block of this user for this Unipile account, as the code and words to show (the browser callback arrives after the notice already blocked and deleted it). */
export async function recentBlockNoticeFor(userId: string, unipileAccountId: string): Promise<{ code: string; message: string } | null> {
    if (!userId || !unipileAccountId) return null;
    try {
        const b: any = await queryOne(`SELECT reason FROM linkedin_connect_blocks WHERE attempting_user_id = ? AND unipile_account_id = ? AND blocked_at > (NOW(3) - INTERVAL 30 MINUTE) ORDER BY blocked_at DESC LIMIT 1`, [userId, unipileAccountId]);
        if (!b) return null;
        return b.reason === "other_workspace"
            ? { code: LINKEDIN_OTHER_WORKSPACE_CODE, message: LINKEDIN_OTHER_WORKSPACE_MESSAGE }
            : { code: LINKEDIN_CLAIMED_CODE, message: LINKEDIN_CLAIMED_MESSAGE };
    }
    catch { return null; }
}

export async function recentBlockFor(userId: string, unipileAccountId: string): Promise<boolean> {
    return !!(await recentBlockNoticeFor(userId, unipileAccountId));
}

/** Admin release: the identity is claimed again by the next person who connects it. Returns false when there is no such active claim. */
export async function releaseClaim(claimId: string, releasedBy: string): Promise<boolean> {
    const res: any = await execute(`UPDATE linkedin_identity_claims SET released_at = NOW(3), released_by = ? WHERE id = ? AND released_at IS NULL`, [releasedBy.slice(0, 255), claimId]);
    return Number(res?.affectedRows ?? 0) > 0;
}
