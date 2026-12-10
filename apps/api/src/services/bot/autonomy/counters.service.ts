/**
 * Daily counters behind the Assist caps (migration 54, bot_counters_daily). Every claim is ONE conditional UPDATE, so 50 parallel replies
 * against a cap of N take exactly N slots; a claim that was not used is given back. Days are UTC days (the database clock).
 *
 * Kinds: `auto_send` (scopes: workspace, campaign, and for Autopilot the LinkedIn account 'a:<id>'), `new_conversation` (scopes: workspace,
 * campaign), for Autopilot `booking` (scopes: workspace, campaign), and `auto_send_lock` (scope: lead, cap 1), held only while one automatic
 * send to that person is in flight (there is no daily per-person cap).
 */
import { execute, queryOne } from "@plutomis/db";

export type CounterKind = "auto_send" | "new_conversation" | "booking" | "auto_send_lock";
export type CounterClaim = { kind: CounterKind; scopeKey: string; cap: number; label: string };

export const scopeWorkspace = "workspace";
export const scopeCampaign = (campaignId: string) => `c:${campaignId}`;
export const scopeLead = (leadId: string) => `l:${leadId}`;

/** Takes one slot of today. False when today is full. A cap below 1 never grants a slot. */
export async function claimCounter(workspaceId: string, c: Pick<CounterClaim, "kind" | "scopeKey" | "cap">): Promise<boolean> {
    if (!(c.cap >= 1)) return false;
    await execute(`INSERT IGNORE INTO bot_counters_daily (workspace_id, day, kind, scope_key, n) VALUES (?, UTC_DATE(), ?, ?, 0)`, [workspaceId, c.kind, c.scopeKey]);
    const res = await execute(
        `UPDATE bot_counters_daily SET n = n + 1 WHERE workspace_id = ? AND day = UTC_DATE() AND kind = ? AND scope_key = ? AND n < ?`,
        [workspaceId, c.kind, c.scopeKey, Math.trunc(c.cap)],
    );
    return (res?.affectedRows ?? 0) === 1;
}

export async function releaseCounter(workspaceId: string, c: Pick<CounterClaim, "kind" | "scopeKey">): Promise<void> {
    await execute(`UPDATE bot_counters_daily SET n = GREATEST(n, 1) - 1 WHERE workspace_id = ? AND day = UTC_DATE() AND kind = ? AND scope_key = ?`, [workspaceId, c.kind, c.scopeKey]);
}

export type ClaimAllResult = { ok: true; claimed: CounterClaim[] } | { ok: false; failed: CounterClaim };

/** All or nothing: when one claim fails the ones already taken are given back. */
export async function claimAll(workspaceId: string, claims: CounterClaim[]): Promise<ClaimAllResult> {
    const claimed: CounterClaim[] = [];
    for (const c of claims) {
        if (await claimCounter(workspaceId, c)) claimed.push(c);
        else {
            for (const done of claimed) await releaseCounter(workspaceId, done).catch(() => undefined);
            return { ok: false, failed: c };
        }
    }
    return { ok: true, claimed };
}

export async function releaseAll(workspaceId: string, claims: CounterClaim[]): Promise<void> {
    for (const c of claims) await releaseCounter(workspaceId, c).catch(() => undefined);
}

export async function readCounter(workspaceId: string, kind: CounterKind, scopeKey: string): Promise<number> {
    const row = (await queryOne(`SELECT n FROM bot_counters_daily WHERE workspace_id = ? AND day = UTC_DATE() AND kind = ? AND scope_key = ? LIMIT 1`, [workspaceId, kind, scopeKey])) as any;
    return Number(row?.n ?? 0);
}
