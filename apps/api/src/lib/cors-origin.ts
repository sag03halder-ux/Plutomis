/**
 * Which browser origins may call the API with the user's cookies.
 *
 * It used to reflect every origin (`origin: true`) together with `credentials: true`, so any website a
 * logged-in customer visited could read and change their data. Now an origin is allowed only if it is
 *   - one of our own apps (CORS_ORIGIN / APP_URL / CORS_EXTRA_ORIGINS), or
 *   - a white-label customer domain that is verified and active, or
 *   - localhost, outside production.
 * Requests with no Origin header (webhooks, server-to-server, curl) are not browser cross-site requests
 * and are unaffected.
 *
 * "Own" origins (isOwnOrigin) are the first and last of those only: pages we build and serve ourselves. A white-label domain is
 * NOT own: its DNS belongs to the customer, who can point it at any server at any time, so it must never reach the admin routes or
 * view-as-user (see plugins/admin-origin-guard.ts and plugins/cors.ts).
 *
 * In production a localhost origin is never allowed, even when it is listed in CORS_ORIGIN (the compose file lists the local dev
 * servers for convenience): any page on a visitor's own machine (a dev server, a local tool, a malicious npm package) would
 * otherwise be able to act with their session.
 */
import { queryOne } from "@plutomis/db";

const CACHE_TTL_MS = 60_000;
const customDomainCache = new Map<string, { ok: boolean; expires: number }>();

function splitList(value: string | undefined): string[] {
    return (value ?? "")
        .split(",")
        .map((s) => s.trim().replace(/\/$/, "").toLowerCase())
        .filter(Boolean);
}

/** localhost, 127.x.x.x, [::1], 0.0.0.0 and *.localhost, any port. */
export function isLocalhost(origin: string): boolean {
    return /^https?:\/\/(localhost|[a-z0-9.-]+\.localhost|127(\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)(:\d+)?$/i.test(origin.trim().replace(/\/$/, ""));
}

export function staticAllowedOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
    const production = env.NODE_ENV === "production";
    return new Set(
        [...splitList(env.CORS_ORIGIN), ...splitList(env.CORS_EXTRA_ORIGINS), ...splitList(env.APP_URL)]
            // a listed localhost entry is ignored in production (see the header)
            .filter((o) => !(production && isLocalhost(o))),
    );
}

function normalizeOrigin(origin: string): string {
    return origin.trim().replace(/\/$/, "").toLowerCase();
}

/** One of the pages we build and serve ourselves (CORS_ORIGIN / CORS_EXTRA_ORIGINS / APP_URL, or localhost outside production). Never a white-label domain. */
export function isOwnOrigin(origin: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
    if (!origin) return false;
    const normalized = normalizeOrigin(origin);
    if (staticAllowedOrigins(env).has(normalized)) return true;
    return env.NODE_ENV !== "production" && isLocalhost(normalized);
}

async function isVerifiedCustomDomain(host: string): Promise<boolean> {
    const now = Date.now();
    const hit = customDomainCache.get(host);
    if (hit && hit.expires > now) return hit.ok;
    let ok = false;
    try {
        const row = await queryOne(
            "SELECT id FROM organizations WHERE custom_domain = ? AND domain_ssl_status = 'active' LIMIT 1",
            [host],
        );
        ok = !!row;
    } catch {
        // A database hiccup must not turn into "allow everyone"; it also must not be cached for long.
        return false;
    }
    customDomainCache.set(host, { ok, expires: now + CACHE_TTL_MS });
    return ok;
}

export function clearCorsCache(): void {
    customDomainCache.clear();
}

export async function isOriginAllowed(origin: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
    if (!origin) return true;
    if (isOwnOrigin(origin, env)) return true;
    const normalized = normalizeOrigin(origin);
    // localhost is either own (outside production) or never allowed; it is not looked up as a customer domain
    if (isLocalhost(normalized)) return false;
    let url: URL;
    try {
        url = new URL(normalized);
    } catch {
        return false;
    }
    if (url.protocol !== "https:") return false;
    return isVerifiedCustomDomain(url.hostname);
}

/** Paths only our own pages may call from a browser: the admin API and the customer app's side of view-as-user. */
const OWN_ORIGIN_ONLY_PREFIXES = ["/api/v1/admin", "/api/v1/impersonation"];
const IMPERSONATION_HEADER = "x-impersonation-token";

function normalizePath(raw: unknown): string | null {
    if (typeof raw !== "string" || !raw) return null;
    let path = raw.split("?")[0];
    try {
        // the router decodes %xx, so "/api/v1/%61dmin/users" reaches the admin routes: compare the decoded form
        path = decodeURIComponent(path);
    } catch {
        // a malformed escape is compared as it is
    }
    return path.toLowerCase().replace(/\/{2,}/g, "/");
}

/**
 * True when a browser request must come from one of our own origins (isOwnOrigin), never from a white-label domain:
 *   - anything under /api/v1/admin (platform admin data, ban/delete, starting view-as-user and its one-time token), and
 *   - view-as-user itself: /api/v1/impersonation/* and any request carrying x-impersonation-token (or a preflight asking to send it).
 * `routeUrl` is the matched route pattern (request.routeOptions.url); both it and the raw url are checked.
 */
export function requiresOwnOrigin(req: { url?: string; routeUrl?: string; headers?: Record<string, unknown> }): boolean {
    for (const p of [normalizePath(req.url), normalizePath(req.routeUrl)]) {
        if (p && OWN_ORIGIN_ONLY_PREFIXES.some((prefix) => p.startsWith(prefix))) return true;
    }
    const headers = req.headers ?? {};
    const token = headers[IMPERSONATION_HEADER];
    if (typeof token === "string" ? token.length > 0 : Array.isArray(token) && token.length > 0) return true;
    const asked = headers["access-control-request-headers"];
    if (typeof asked === "string" && asked.toLowerCase().split(",").some((h) => h.trim() === IMPERSONATION_HEADER)) return true;
    return false;
}
