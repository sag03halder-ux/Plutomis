/**
 * Per-account hourly cap for bot messages (`bot.messages_per_account_per_hour` in the limits registry).
 * The claim is one conditional UPDATE, so 50 parallel replies against a cap of N take exactly N slots. The bot's daily share is
 * claimed separately by sendChatMessage (the account's daily message cap).
 */
import { execute } from "@plutomis/db";
import { resolveLimit } from "@plutomis/shared-constants";

export function hourlyCap(): number {
    const env = Number(process.env.BOT_MESSAGES_PER_ACCOUNT_PER_HOUR);
    return resolveLimit("bot.messages_per_account_per_hour", Number.isFinite(env) && env > 0 ? env : null).value;
}

const HOUR_START = `DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:00:00')`;

/** Takes one slot of this hour for the account. False when the hour is full. */
export async function claimAccountHour(accountRef: string, cap: number = hourlyCap()): Promise<boolean> {
    await execute(`INSERT IGNORE INTO bot_account_hourly (account_ref, hour_start, sent) VALUES (?, ${HOUR_START}, 0)`, [accountRef]);
    const res = await execute(
        `UPDATE bot_account_hourly SET sent = sent + 1 WHERE account_ref = ? AND hour_start = ${HOUR_START} AND sent < ?`,
        [accountRef, cap],
    );
    return (res?.affectedRows ?? 0) === 1;
}

/** The send did not happen: give the slot back. */
export async function releaseAccountHour(accountRef: string): Promise<void> {
    await execute(`UPDATE bot_account_hourly SET sent = GREATEST(sent, 1) - 1 WHERE account_ref = ? AND hour_start = ${HOUR_START}`, [accountRef]);
}
