/**
 * Request URLs carry secrets: the Unipile webhook `?secret=` (lib/webhook-secret.ts), booking `?token=`, Google OAuth
 * `?code=&state=`, and public share links carry a token in the path (`/public/raise-deck/:token`). Logs go to Loki,
 * so every log line that names a request URL goes through here.
 *
 * What is kept: the method, the path and the query KEYS (they say what was sent, which is what a debug session needs).
 * What is dropped: every query VALUE becomes `[redacted]`, a bare query word (`?abc123`, which could be the secret
 * itself) becomes `[redacted]`, an odd-looking key becomes `[redacted]`, and a path segment matched by a route param
 * named like a secret (`:token`, `:secret`, `:code`, `:key`, ...) becomes `[redacted]`.
 */

export const REDACTED = "[redacted]";

/**
 * The inbound webhook intake (`/api/v1/hooks/:provider/:endpointKey`) puts its endpoint key in the path. When a route matches, the `:endpointKey`
 * param is redacted above; when none does (a 404 for a disabled flag or an unknown provider, an error before routing) there is no pattern to
 * go by, so this explicit rule redacts the segment after the provider. Every other URL is unchanged.
 */
const INTAKE_PATH = /^(\/api\/v1\/hooks\/[^/]*\/)[^/]+/;
const redactIntakeKey = (path: string): string => path.replace(INTAKE_PATH, `$1${REDACTED}`);

const SECRET_PARAM = /token|secret|code|key|sig|hash|pass|otp/i;
const PLAIN_KEY = /^[A-Za-z0-9_.%\[\]-]{1,64}$/;

function redactSecretPathParams(path: string, routePattern: unknown): string {
    if (typeof routePattern !== "string" || !routePattern.includes(":")) return path;
    const pattern = routePattern.split("?")[0].split("/");
    const isSecret = (seg: string) => seg.includes(":") && SECRET_PARAM.test(seg);
    if (!pattern.some(isSecret)) return path;
    const segments = path.split("/");
    // when the path and the pattern cannot be lined up segment by segment, the pattern itself is the safe thing to log
    if (segments.length !== pattern.length || pattern.some((seg) => seg.includes("*"))) return routePattern;
    return segments.map((seg, i) => (isSecret(pattern[i]) ? REDACTED : seg)).join("/");
}

/**
 * The URL as it may be logged: path kept, query values redacted, secret-named route params redacted.
 * `routePattern` is the matched route (`request.routeOptions?.url`), used only to find secret path params.
 */
export function logSafeUrl(url: unknown, routePattern?: unknown): string {
    const raw = typeof url === "string" ? url : url == null ? "" : String(url);
    const hashAt = raw.indexOf("#");
    const noHash = hashAt >= 0 ? raw.slice(0, hashAt) : raw;
    const queryAt = noHash.indexOf("?");
    const path = redactIntakeKey(redactSecretPathParams(queryAt >= 0 ? noHash.slice(0, queryAt) : noHash, routePattern));
    if (queryAt < 0) return path;
    const parts = noHash.slice(queryAt + 1).split("&").filter((p) => p.length > 0).map((p) => {
        const eq = p.indexOf("=");
        if (eq < 0) return REDACTED;
        const key = p.slice(0, eq);
        return `${PLAIN_KEY.test(key) ? key : REDACTED}=${REDACTED}`;
    });
    return parts.length > 0 ? `${path}?${parts.join("&")}` : path;
}

/** The URL of a Fastify request as it may be logged (uses the matched route to find secret path params). */
export function logSafeRequestUrl(request: any): string {
    let routePattern: unknown;
    try { routePattern = request?.routeOptions?.url; } catch { routePattern = undefined; }
    return logSafeUrl(request?.url, routePattern);
}

/**
 * Replaces Fastify's default `req` serializer (lib/logger.js), which logs the full `req.url` on every
 * "incoming request" line. Same fields, safe URL. Works for a Fastify request and for a raw IncomingMessage.
 */
export function logSafeReqSerializer(req: any) {
    return {
        method: req?.method,
        url: logSafeRequestUrl(req),
        version: req?.headers?.["accept-version"],
        hostname: req?.hostname,
        remoteAddress: req?.ip,
        remotePort: req?.socket ? req.socket.remotePort : undefined,
    };
}

/**
 * Fastify's built-in 404 handler logs `Route GET:<full url> not found` as a plain message, which no serializer sees.
 * This one logs the safe URL and answers exactly as the built-in one does.
 */
export function installLogSafeNotFoundHandler(fastify: any): void {
    fastify.setNotFoundHandler((request: any, reply: any) => {
        request.log.info(`Route ${request.method}:${logSafeUrl(request.url)} not found`);
        reply.code(404).send({ message: `Route ${request.method}:${request.url} not found`, error: "Not Found", statusCode: 404 });
    });
}
