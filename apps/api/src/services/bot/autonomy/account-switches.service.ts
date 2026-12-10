/**
 * The bot switches of one LinkedIn account (migration 171, bot_account_switches):
 *
 *   paused        the account kill switch. The bot sends nothing through this account at any level (the gate skips with `account_paused`); pausing
 *                 cancels the queued replies and the waiting drafts of the account and reports how many.
 *   suggest_only  set automatically on a LinkedIn restriction signal (an account status such as CREDENTIALS or a restriction, or a send refused with
 *                 a restriction answer). No automatic send goes through the account, at any level, until a person clears it; drafts for a
 *                 person still work. The owners are told once.
 *
 * Only a person clears either (owner or admin). Every query carries the workspace id; a foreign or missing account is a 404.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { resolveLinkedInAccount } from "../../../lib/linkedin-account-lifecycle.js";
import { notifyOwners } from "../bot-notify.js";
import { expirePendingDraftsForAccount } from "../draft-expiry.js";
import { forbidden, notFound } from "../errors.js";
import type { BotCtx } from "../config-store.js";
import { isAdmin } from "../roles.js";
import { recordAutonomyEvent } from "./events.service.js";

export type AccountSwitch = {
    account_ref: string;
    account_name: string | null;
    paused: boolean;
    paused_at: string | null;
    paused_by: string | null;
    suggest_only: boolean;
    suggest_reason: string | null;
    suggest_at: string | null;
};

const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);

/** Account statuses and send errors that are LinkedIn restriction signals (04: stop signals, not retry signals). */
export const RESTRICTION_RE = /restrict|credential|checkpoint|captcha|action_required|action required|permission|suspend|blocked|banned|disconnect|reconnect|too many requests|\b429\b|rate.?limit|unauthori[sz]ed|\b401\b|\b403\b/i;

export function isRestrictionSignal(text: unknown): boolean {
    return RESTRICTION_RE.test(String(text ?? ""));
}

export async function getAccountSwitch(workspaceId: string, accountRef: string): Promise<{ paused: boolean; suggest_only: boolean; suggest_reason: string | null }> {
    if (!accountRef) return { paused: false, suggest_only: false, suggest_reason: null };
    const r = (await queryOne(`SELECT paused, suggest_only, suggest_reason FROM bot_account_switches WHERE workspace_id = ? AND account_ref = ? LIMIT 1`, [workspaceId, accountRef])) as any;
    return { paused: !!Number(r?.paused ?? 0), suggest_only: !!Number(r?.suggest_only ?? 0), suggest_reason: r?.suggest_reason ?? null };
}

async function ownedAccount(workspaceId: string, accountRef: string): Promise<{ id: string; account_id: string | null; account_name: string | null } | null> {
    const found = await resolveLinkedInAccount(workspaceId, accountRef);
    return found && found.state !== "removed" ? found.row : null;
}

/** Cancels what waits to go out through the account: queued replies (new rows store the internal id; rows queued before stored the Unipile id, so both are matched) and waiting drafts. */
export async function cancelPendingForAccount(workspaceId: string, account: { id: string; account_id: string | null }, reason: string): Promise<number> {
    const ids = [account.id, account.account_id].filter((v): v is string => !!v);
    const res = await execute(
        `UPDATE pending_ai_replies SET status = 'cancelled', error = ?, updated_at = NOW(3) WHERE workspace_id = ? AND status = 'pending' AND account_id IN (${ids.map(() => "?").join(",")})`,
        [reason.slice(0, 500), workspaceId, ...ids],
    );
    const drafts = await expirePendingDraftsForAccount(workspaceId, account.id, reason);
    return (res?.affectedRows ?? 0) + drafts;
}

/** Owner or admin pauses or resumes the bot on one account. Pausing cancels what was waiting and reports the count. */
export async function setAccountPause(ctx: BotCtx, accountRef: string, paused: boolean): Promise<{ paused: boolean; cancelled: number }> {
    if (!isAdmin(ctx)) throw forbidden("Only workspace owners and admins can pause the bot on an account");
    const acc = await ownedAccount(ctx.workspaceId, accountRef);
    if (!acc) throw notFound("LinkedIn account");
    await execute(
        `INSERT INTO bot_account_switches (workspace_id, account_ref, paused, paused_at, paused_by) VALUES (?, ?, ?, ${paused ? "NOW(3)" : "NULL"}, ?)
         ON DUPLICATE KEY UPDATE paused = VALUES(paused), paused_at = VALUES(paused_at), paused_by = VALUES(paused_by)`,
        [ctx.workspaceId, acc.id, paused ? 1 : 0, paused ? ctx.userId : null],
    );
    const cancelled = paused ? await cancelPendingForAccount(ctx.workspaceId, acc, "AI replies paused for this LinkedIn account") : 0;
    await recordAutonomyEvent({ workspaceId: ctx.workspaceId, kind: paused ? "account_paused" : "account_resumed", detail: { account_ref: acc.id, by: ctx.userId, cancelled } });
    return { paused, cancelled };
}

/**
 * A LinkedIn restriction signal: the account goes to Suggest only (no automatic sends at any level) until a person clears it. Idempotent: returns
 * true only for the call that set it, which also notifies the owners. Never throws.
 */
export async function downgradeAccount(workspaceId: string, accountRef: string, reason: string, log?: any): Promise<boolean> {
    try {
        const acc = await ownedAccount(workspaceId, accountRef);
        if (!acc) return false;
        await execute(`INSERT IGNORE INTO bot_account_switches (workspace_id, account_ref) VALUES (?, ?)`, [workspaceId, acc.id]);
        const res = await execute(
            `UPDATE bot_account_switches SET suggest_only = 1, suggest_reason = ?, suggest_at = NOW(3), cleared_by = NULL, cleared_at = NULL WHERE workspace_id = ? AND account_ref = ? AND suggest_only = 0`,
            [reason.slice(0, 120), workspaceId, acc.id],
        );
        if ((res?.affectedRows ?? 0) !== 1) return false;
        await recordAutonomyEvent({ workspaceId, kind: "account_downgraded", detail: { account_ref: acc.id, reason: reason.slice(0, 120) } });
        await notifyOwners(
            workspaceId,
            {
                type: "bot_account_downgraded",
                title: `The bot stopped sending by itself on ${acc.account_name ?? "a LinkedIn account"}`,
                body: "LinkedIn showed a restriction signal for this account, so the bot now only drafts replies for you to approve. Check the account, then switch automatic sending back on in the Bot page.",
                actionUrl: "/bot",
            },
            log,
        );
        return true;
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[BOT] account downgrade not stored");
        return false;
    }
}

/** Owner or admin clears the restriction downgrade after checking the account. */
export async function clearAccountDowngrade(ctx: BotCtx, accountRef: string): Promise<boolean> {
    if (!isAdmin(ctx)) throw forbidden("Only workspace owners and admins can switch automatic sending back on");
    const acc = await ownedAccount(ctx.workspaceId, accountRef);
    if (!acc) throw notFound("LinkedIn account");
    const res = await execute(
        `UPDATE bot_account_switches SET suggest_only = 0, cleared_by = ?, cleared_at = NOW(3) WHERE workspace_id = ? AND account_ref = ? AND suggest_only = 1`,
        [ctx.userId, ctx.workspaceId, acc.id],
    );
    const cleared = (res?.affectedRows ?? 0) > 0;
    if (cleared) await recordAutonomyEvent({ workspaceId: ctx.workspaceId, kind: "account_restored", detail: { account_ref: acc.id, by: ctx.userId } });
    return cleared;
}

/** Every LinkedIn account of the workspace with its switches (accounts with no row are listed as running). */
export async function listAccountSwitches(workspaceId: string): Promise<AccountSwitch[]> {
    const accounts = (await query(`SELECT id, account_name FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ?) ORDER BY account_name ASC LIMIT 100`, [workspaceId])) as any[];
    const rows = (await query(`SELECT * FROM bot_account_switches WHERE workspace_id = ?`, [workspaceId])) as any[];
    const byRef = new Map(rows.map((r) => [r.account_ref, r]));
    return accounts.map((a) => {
        const r = byRef.get(a.id);
        return {
            account_ref: a.id, account_name: a.account_name ?? null, paused: !!Number(r?.paused ?? 0), paused_at: iso(r?.paused_at), paused_by: r?.paused_by ?? null,
            suggest_only: !!Number(r?.suggest_only ?? 0), suggest_reason: r?.suggest_reason ?? null, suggest_at: iso(r?.suggest_at),
        };
    });
}
