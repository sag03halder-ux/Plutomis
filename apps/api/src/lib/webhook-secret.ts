import { timingSafeEqual } from "node:crypto";
import { logSafeRequestUrl } from "./log-safe-url.js";

/**
 * Optional shared secret for the Unipile webhooks (`/webhooks/unipile`, `/chat`, `/relation`).
 *
 * Those endpoints used to accept anything: anyone who could reach the URL could forge "account deleted", "new
 * connection" or "message received" events for any customer. When UNIPILE_WEBHOOK_SECRET is set, a request must carry it
 * as the `x-webhook-secret` header (configure the same header on the webhooks in the Unipile dashboard/API) or, where
 * custom headers are not possible, as `?secret=` on the webhook URL. When it is NOT set the webhooks stay open, as
 * before, so deploying this cannot cut off live delivery: set the secret in Unipile first, then in the env.
 *
 * Going strict is a separate switch: with UNIPILE_WEBHOOK_SECRET_REQUIRED=true an unset (or too short) secret makes
 * every Unipile webhook answer 401 instead of staying open. While the secret is unset in production the API logs a
 * loud warning once at boot (warnIfWebhookSecretMissing).
 */
function safeEqual(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export function webhookSecretConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
    return !!env.UNIPILE_WEBHOOK_SECRET && env.UNIPILE_WEBHOOK_SECRET.length >= 8;
}

export function webhookSecretRequired(env: NodeJS.ProcessEnv = process.env): boolean {
    return String(env.UNIPILE_WEBHOOK_SECRET_REQUIRED ?? "").trim().toLowerCase() === "true";
}

/** Logs once at boot when the webhooks are (or would be) unprotected. Returns what it logged, for tests. */
export function warnIfWebhookSecretMissing(log: { warn: (...args: any[]) => void }, env: NodeJS.ProcessEnv = process.env): "required" | "open" | null {
    if (webhookSecretConfigured(env)) return null;
    if (webhookSecretRequired(env)) {
        log.warn("[WEBHOOK] UNIPILE_WEBHOOK_SECRET is not set (or shorter than 8 characters) and UNIPILE_WEBHOOK_SECRET_REQUIRED=true: every Unipile webhook will be rejected with 401");
        return "required";
    }
    if (env.NODE_ENV === "production") {
        log.warn("[WEBHOOK] SECURITY: UNIPILE_WEBHOOK_SECRET is not set, so /webhooks/unipile, /chat and /relation accept requests from anyone. Set the secret in Unipile and in the env, then set UNIPILE_WEBHOOK_SECRET_REQUIRED=true");
        return "open";
    }
    return null;
}

export function isWebhookSecretValid(
    request: { headers: Record<string, unknown>; query?: unknown },
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    if (!webhookSecretConfigured(env)) return !webhookSecretRequired(env);
    const expected = String(env.UNIPILE_WEBHOOK_SECRET);
    const headerValue = request.headers["x-webhook-secret"] ?? request.headers["x-unipile-secret"];
    const queryValue = (request.query as Record<string, unknown> | undefined)?.secret;
    const given = typeof headerValue === "string" ? headerValue : typeof queryValue === "string" ? queryValue : "";
    return given.length > 0 && safeEqual(given, expected);
}

/**
 * The hosted-link `notify_url` cannot carry custom headers, so when the secret is configured it rides on the URL as
 * `?secret=` (the same form isWebhookSecretValid accepts). Without a secret the URL is returned unchanged.
 */
export function withWebhookSecret(url: string, env: NodeJS.ProcessEnv = process.env): string {
    if (!webhookSecretConfigured(env)) return url;
    return `${url}${url.includes("?") ? "&" : "?"}secret=${encodeURIComponent(String(env.UNIPILE_WEBHOOK_SECRET))}`;
}

/** Fastify preHandler for the Unipile webhook routes. */
export async function verifyUnipileWebhookSecret(request, reply) {
    if (isWebhookSecretValid(request)) return;
    request.log?.warn?.({ url: logSafeRequestUrl(request) }, "[WEBHOOK] Rejected: missing or wrong webhook secret (or no secret configured while it is required)");
    reply.code(401).send({ error: "Invalid webhook secret" });
}
