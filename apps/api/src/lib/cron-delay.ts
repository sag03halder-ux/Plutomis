/**
 * Random startup delay helpers for cron jobs.
 *
 * Purpose: keep automation timing less predictable so it doesn't look like a
 * single tightly-aligned bot. v1 shipped these under
 * `appwrite-functions/_shared/cronDelayUtils.js`. We keep the same ranges
 * here so v2 crons look statistically identical to v1 from the platform's
 * perspective.
 */

type WriteLog = (msg: string) => void;
type LoggerLike = { info: (msg: string) => void };
type LogTarget = WriteLog | LoggerLike | null | undefined;

/**
 * Cron jobs hand us either a `(msg) => void` function or a pino/Fastify
 * logger object. Calling a logger object as a function throws
 * `writeLog is not a function` and kills the cron before it does any work,
 * so normalise both shapes here.
 */
export function toWriteLog(target: LogTarget): WriteLog {
    if (typeof target === "function") return target;
    if (target && typeof target.info === "function") {
        return (msg) => target.info(msg);
    }
    return console.log;
}

export async function applyRandomDelay(
    minSeconds = 0,
    maxSeconds = 120,
    logTarget: LogTarget = console.log,
): Promise<void> {
    const writeLog = toWriteLog(logTarget);
    const span = Math.max(0, maxSeconds - minSeconds);
    const delayMs = (Math.random() * span + minSeconds) * 1000;
    const delaySeconds = (delayMs / 1000).toFixed(1);
    writeLog(`[DELAY] ⏳ Applying random startup delay: ${delaySeconds}s`);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    writeLog(`[DELAY] ✅ Delay complete, proceeding with execution`);
}

/** Standard crons (the 10–40s window v1 used for send-connections / publish). */
export async function applyCronDelay(logTarget: LogTarget = console.log): Promise<void> {
    return applyRandomDelay(10, 40, logTarget);
}

/** High-frequency crons — every 5–15 min. */
export async function applyHighFrequencyDelay(logTarget: LogTarget = console.log): Promise<void> {
    return applyRandomDelay(0, 90, logTarget);
}

/** Hourly crons. */
export async function applyMediumFrequencyDelay(logTarget: LogTarget = console.log): Promise<void> {
    return applyRandomDelay(0, 180, logTarget);
}

/** Daily / weekly crons. */
export async function applyLowFrequencyDelay(logTarget: LogTarget = console.log): Promise<void> {
    return applyRandomDelay(0, 300, logTarget);
}
