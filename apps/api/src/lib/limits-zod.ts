/**
 * zod 3 builders for the shared limit registry (packages/shared-constants/src/limits.ts).
 * sitev2 uses zod 4, so the registry itself has no zod; this file is the api-server side.
 * Every route that takes a registered limit builds its field from `limitInt(key)`, so the
 * range lives in one place and a violation always names the allowed range.
 */
import { z } from "zod";
import { LIMITS, limitMessage } from "@plutomis/shared-constants";
import type { LimitKey } from "@plutomis/shared-constants";

export interface Violation {
    field: string;
    message: string;
    key?: LimitKey;
    min?: number;
    max?: number;
    /** A machine readable reason for rules that are not a range, for example "ai_goal_required". */
    code?: string;
}

/** Whole number inside the registry range. Strings, null, floats and NaN all fail with the range message. */
export function limitInt(key: LimitKey) {
    const spec = LIMITS[key];
    const message = limitMessage(key);
    return z
        .number({ invalid_type_error: message, required_error: message })
        .int(message)
        .min(spec.min, message)
        .max(spec.max, message);
}

/** A field path can contain caller-chosen text (an unknown key, a record key): keep it short. */
const shortField = (field: string) => (field.length > 80 ? `${field.slice(0, 77)}...` : field);

/**
 * zod's own wording, except where it repeats what the caller sent: an enum issue reads "Invalid enum value. Expected 'a' | 'b', received 'x'",
 * and 'x' is submitted data that must not travel back in an error. The allowed values are fixed by the schema and are safe to name.
 */
function issueText(issue: z.ZodIssue): string {
    if (issue.code === "invalid_enum_value") {
        const options = issue.options.slice(0, 12).map((o) => String(o)).join(", ");
        return `must be one of: ${options}${issue.options.length > 12 ? ", ..." : ""}`;
    }
    return issue.message;
}

/**
 * Turn a ZodError into `violations[]`. `fieldKeys` maps a request field to its registry key, so a
 * violation on that field also carries `key`, `min` and `max`. Other issues keep zod's own message.
 */
export function zodViolations(error: z.ZodError, fieldKeys: Record<string, LimitKey> = {}): Violation[] {
    const seen = new Set<string>();
    const out: Violation[] = [];
    for (const issue of error.issues) {
        const fields = (issue.code === "unrecognized_keys" ? issue.keys.map((k) => [...issue.path, k].join(".")) : [issue.path.join(".") || "request"]).map(shortField);
        for (const field of fields) {
            const key = fieldKeys[field];
            const message = issue.code === "unrecognized_keys" ? `${field} is not a field you can set` : key ? `${field} ${limitMessage(key)}` : `${field}: ${issueText(issue)}`;
            if (seen.has(`${field}|${message}`)) continue;
            seen.add(`${field}|${message}`);
            out.push(key ? { field, message, key, min: LIMITS[key].min, max: LIMITS[key].max } : { field, message });
        }
    }
    return out;
}

/** The one code every violation carries, when they all carry the same (a client can then branch on error.code). */
const sharedCode = (violations: Violation[]) => (violations.length > 0 && violations.every((v) => v.code && v.code === violations[0]!.code) ? violations[0]!.code : undefined);

/** The 400 body. `error.message` is a string because the sitev2 clients render it directly. */
export function violationBody(violations: Violation[]) {
    return {
        success: false,
        error: { code: sharedCode(violations) ?? "invalid_request", message: violations.map((v) => v.message).join("; ") },
        violations,
    };
}

/** safeParse + a 400 with `violations[]`. Returns the parsed data, or null after replying. */
export function parseWithViolations<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: any, fieldKeys: Record<string, LimitKey> = {}): z.infer<S> | null {
    const result = schema.safeParse(data);
    if (result.success) return result.data;
    reply.code(400).send(violationBody(zodViolations(result.error, fieldKeys)));
    return null;
}
