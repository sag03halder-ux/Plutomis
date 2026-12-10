/**
 * A stable identity for a server error, so that the same bug seen a thousand times is one line with a count. Built from where it happened
 * (method and route pattern), what it was (error name and message with ids, numbers and quoted values blanked) and the first stack frame in our
 * own code. Pure.
 */
import crypto from "node:crypto";

const MAX_MESSAGE = 500;
const MAX_STACK_LINES = 12;

/** The message with the parts that change from one occurrence to the next replaced, so equal bugs match. */
export function normalizeErrorMessage(message: unknown): string {
    return String(message ?? "")
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
        .replace(/\b[0-9a-f]{24,}\b/gi, "<id>")
        .replace(/'[^']{1,80}'|"[^"]{1,80}"/g, "<value>")
        .replace(/\b\d+(\.\d+)?\b/g, "<n>")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_MESSAGE);
}

/** The first stack line that is our code (not node_modules or node internals), without the line and column numbers that move with every edit. */
export function firstOwnFrame(stack: unknown): string {
    for (const line of String(stack ?? "").split("\n").slice(1)) {
        const t = line.trim();
        // a frame in our own code has a file path; "async Promise.all (index 0)" and node internals do not count
        if (!t.startsWith("at ") || t.includes("node_modules") || t.includes("node:") || !/[\\/]/.test(t)) continue;
        return t.replace(/:\d+:\d+\)?$/, "").replace(/^at /, "");
    }
    return "";
}

export interface ErrorLike {
    name?: string;
    message?: string;
    stack?: string;
}

export function errorFingerprint(error: ErrorLike, where: { source: string; method?: string | null; route?: string | null }): string {
    const parts = [where.source, where.method ?? "", where.route ?? "", error.name ?? "Error", normalizeErrorMessage(error.message), firstOwnFrame(error.stack)];
    return crypto.createHash("sha1").update(parts.join("\u0000")).digest("hex");
}

/** The first lines of a stack, for the admin to read, with secrets of the usual shapes blanked. */
export function trimStack(stack: unknown): string | null {
    if (typeof stack !== "string" || !stack) return null;
    return stack
        .split("\n")
        .slice(0, MAX_STACK_LINES)
        .join("\n")
        .replace(/(authorization|api[-_]?key|token|password|secret)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1$2[redacted]")
        .slice(0, 4000);
}
