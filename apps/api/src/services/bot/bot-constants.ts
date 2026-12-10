/**
 * Tunables of the safe AI reply loop (phase B0). Constants, not settings: changing one is a code change.
 * The two numeric caps that users can reach (replies per hour, replies per conversation window) live in the limits registry
 * (`bot.messages_per_account_per_hour`, `bot.turns_per_conversation`).
 */
import type { StopLanguage } from "../../lib/stop-detector.js";

/** A message from the account owner (not the bot, not automation) freezes the bot for this chat for this long. */
export const HUMAN_FREEZE_DAYS = 7;
/** After this many days without a bot reply a lead starts a new conversation window (turn counter back to 0). */
export const CONVERSATION_WINDOW_DAYS = 14;
/** Scheduled delay before a reply goes out (replaces the 2 to 10 minute sleep inside the cron job). */
export const REPLY_DELAY_MIN_MINUTES = 2;
export const REPLY_DELAY_MAX_MINUTES = 10;
/** Two bot sends from one account are at least this far apart. */
export const MIN_ACCOUNT_SPACING_SECONDS = 90;
/** A claimed row that has not finished in this time is considered stuck and goes back to the queue. */
export const LEASE_SECONDS = 300;
export const LOCK_SECONDS = 240;
export const MAX_ATTEMPTS = 3;
/** A queued reply older than this is stale and is expired instead of sent. */
export const QUEUE_ROW_MAX_AGE_HOURS = 24;
/** Messages and tokens of thread history the model reads. */
export const HISTORY_MAX_MESSAGES = 20;
export const HISTORY_MAX_TOKENS = 1500;
/** An own message this old (or older) than the last bot activity is not treated as a takeover signal when reading history. */
export const OWN_MESSAGE_MATCH_MINUTES = 30;

/**
 * The one polite line the bot may send to someone who asked to stop (never for abuse or a complaint).
 * Off with BOT_STOP_CLOSING_LINE=off. One line, once per lead, sent through the same safe path as any reply.
 */
export const STOP_CLOSING_LINES: Record<StopLanguage, string> = {
    en: "Understood, I won't message you again. Sorry for the interruption.",
    de: "Verstanden, ich schreibe Ihnen nicht mehr. Entschuldigung für die Störung.",
    fr: "Bien compris, je ne vous écrirai plus. Désolé pour le dérangement.",
    es: "Entendido, no volveré a escribirte. Perdona la molestia.",
    nl: "Begrepen, ik stuur geen berichten meer. Sorry voor de storing.",
    pt: "Entendido, não volto a escrever. Desculpe o incómodo.",
    it: "Capito, non ti scriverò più. Scusa il disturbo.",
};

export function closingLineEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return String(env.BOT_STOP_CLOSING_LINE ?? "on").toLowerCase() !== "off";
}

export function randomReplyDelayMs(rand: () => number = Math.random): number {
    const minutes = REPLY_DELAY_MIN_MINUTES + rand() * (REPLY_DELAY_MAX_MINUTES - REPLY_DELAY_MIN_MINUTES);
    return Math.round(minutes * 60_000);
}
