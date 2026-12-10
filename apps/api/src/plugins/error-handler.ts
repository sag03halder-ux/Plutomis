import { captureError } from "../services/ops-recorder.service.js";
import { logSafeUrl } from "../lib/log-safe-url.js";
import { zodViolations, violationBody, type Violation } from "../lib/limits-zod.js";

const MAX_VIOLATIONS = 25;
const MAX_NAMED = 3;

/** A ZodError, also when it was created by another copy of zod (instanceof would miss it). */
const isZodError = (error: any): boolean => error?.name === "ZodError" && Array.isArray(error.issues);

/** Fastify's own schema validation (ajv) error: `validation` is the list of problems. Its messages ("must be string") carry no submitted values. */
const isFrameworkValidationError = (error: any): boolean => Array.isArray(error?.validation) && (error.statusCode === undefined || error.statusCode === 400);

function frameworkViolations(error: any): Violation[] {
    const out: Violation[] = [];
    for (const v of error.validation as Array<{ instancePath?: string; message?: string; params?: { missingProperty?: string } }>) {
        const path = String(v.instancePath ?? "").replace(/^\//, "").replace(/\//g, ".");
        const field = [path, v.params?.missingProperty].filter(Boolean).join(".") || String(error.validationContext ?? "request");
        out.push({ field: field.slice(0, 80), message: `${field.slice(0, 80)}: ${v.message ?? "is invalid"}` });
    }
    return out;
}

/** The 400 answer. `error.message` is one short sentence naming the first few fields, so a toast never shows a wall of text. */
export function validationFailureBody(violations: Violation[]) {
    const shown = violations.slice(0, MAX_VIOLATIONS);
    const body = violationBody(shown);
    const extra = violations.length - MAX_NAMED;
    body.error.message = `${shown.slice(0, MAX_NAMED).map((v) => v.message).join("; ")}${extra > 0 ? ` (and ${extra} more)` : ""}`;
    return body;
}

/**
 * The server's one error handler.
 * - A 429 from the rate limiter stays a 429 and is actually answered. (It used to set the status and return without sending anything, so a
 *   rate-limited client got a 500 or a dropped connection with no explanation: found by exceeding the limit on the dev stack.)
 * - A 5xx is logged and grouped for the admin Errors page (never waits, never throws).
 * - A request that fails validation is the caller's mistake, not a server fault: 400, never a 5xx. About 190 handlers call `schema.parse(request.body)`
 *   directly and a failed parse throws a ZodError, which has no statusCode and used to become a 500 whose message was zod's raw JSON dump (and was
 *   logged and grouped as a server error). It now answers the same 400 body the routes that safeParse already send (`violationBody`:
 *   `error: { code: "invalid_request", message }` plus `violations: [{ field, message }]`, which the sitev2 and mobile clients already read), and is
 *   logged at warn with the route and the field paths only (never the submitted values).
 * - The answer's `error` is a STRING for every other status: the frontend toast renders `data.error` directly, and an object triggers React error #31
 *   ("Objects are not valid as a React child").
 */
export function installErrorHandler(fastify: any): void {
    fastify.setErrorHandler((error: any, request: any, reply: any) => {
        if (isZodError(error) || isFrameworkValidationError(error)) {
            const violations = isZodError(error) ? zodViolations(error) : frameworkViolations(error);
            // warn, not error: a bad request is the caller's mistake. Route and field paths only, so no submitted value reaches the logs.
            fastify.log.warn(
                { reqId: request.id, method: request.method, route: request.routeOptions?.url ?? logSafeUrl(request.url).split("?")[0], fields: violations.slice(0, MAX_VIOLATIONS).map((v) => v.field) },
                "Request validation failed",
            );
            reply.code(400).send(validationFailureBody(violations));
            return;
        }
        const statusCode = error.statusCode || 500;
        if (statusCode === 429) {
            reply.code(429).send({ success: false, error: typeof error.message === "string" && error.message ? error.message : "Too many requests. Please slow down." });
            return;
        }
        // AI credits used up: a clear 402 the app can show, with a code it can recognise
        if (error?.code === "ai_credits_exhausted") {
            reply.code(402).send({ success: false, error: error.message, code: "ai_credits_exhausted" });
            return;
        }
        if (statusCode >= 500) {
            fastify.log.error({ err: error, reqId: request.id }, "Unhandled server error");
            void captureError({
                source: "http", error, method: request.method, route: request.routeOptions?.url ?? logSafeUrl(request.url).split("?")[0], statusCode,
                userId: request.auth?.userId ?? request.admin?.id ?? null, workspaceId: request.workspace?.id ?? null, requestId: String(request.id),
            }, fastify.log);
        }
        reply.code(statusCode).send({ success: false, error: error.message || "Internal server error" });
    });
}

/**
 * What @fastify/rate-limit throws when a caller is over the limit. It must be an Error that carries statusCode 429: a plain object with only
 * { success, error } (what this used to be) has no status, so the global handler answered "Internal server error" with a 500 to every
 * rate-limited client. `error` in the final answer is a string (see installErrorHandler). The plugin adds Retry-After itself.
 */
export function rateLimitErrorResponse(_request: unknown, context: { after?: string; statusCode?: number }): Error {
    const err: any = new Error(`Too many requests, please try again in ${context.after ?? "a minute"}.`);
    err.statusCode = context.statusCode ?? 429;
    return err;
}

/**
 * Safety net: the API never answers 502 or 504 to a client.
 * The API sits behind Cloudflare. For an origin 502 or 504 Cloudflare drops the JSON body and shows its own HTML error page without CORS
 * headers, so the browser only reports "TypeError: Failed to fetch" and the friendly message never arrives. Cloudflare's docs list 500,
 * 501, 503 and 505 as codes its Error Pages do not replace, so a deliberate "upstream failed" answer is a 503 with the same JSON body.
 * Every route is changed to send 503 itself (tests/no-gateway-status.test.ts guards that); this hook catches whatever still slips through,
 * for example a status copied from an upstream answer. The error `code` in the body keeps the logical difference. Nothing is logged here.
 */
export function installGatewayStatusGuard(fastify: any): void {
    fastify.addHook("onSend", (_request: any, reply: any, payload: unknown, done: (err: Error | null, payload: unknown) => void) => {
        if (reply.statusCode === 502 || reply.statusCode === 504) reply.code(503);
        done(null, payload);
    });
}
