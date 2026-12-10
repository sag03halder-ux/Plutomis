/**
 * Public, unauthenticated tracking routes (migration 222). Off unless TRACKING_INGEST_ENABLED=true: every route answers the plain 404 then.
 *
 *   GET  /api/v1/t/script.js              the tracking script (minified, cacheable, served from the API; see lib/tracking-script.generated.ts)
 *   POST /api/v1/t/:siteKey/hit           { vid, sid, url, ref?, title? }                    a page view
 *   POST /api/v1/t/:siteKey/identify      { type: "identify" | "form", vid, sid, email, traits?, url?, ref?, eid?, form? }
 *
 * The body is JSON sent as text/plain (what sendBeacon and a no-cors fetch send without a CORS preflight); application/json works too.
 * Answers 204 with no body, also for a request dropped for Do-Not-Track or a bot. Hardening lives in services/tracking/ingest.service.ts
 * (key, registered-domain check, per-site ceilings, DNT/GPC, validation, known-visitor rule); here: the body size cap, the per-IP-and-site rate
 * limit and a per-IP limit over every route of the prefix that does not depend on the site key.
 * plugins/cors.ts answers every path under /api/v1/t/ from any origin, without credentials.
 */
import { createHash } from "node:crypto";
import { requestIp } from "../../lib/geo.js";
import { TRACKING_SCRIPT } from "../../lib/tracking-script.generated.js";
import { SITE_KEY_RE, trackingIngestEnabled, trackingLimits } from "../../lib/tracking.js";
import { IngestReject, ingestHit, ingestIdentify, underIpCeiling, type IngestCtx } from "../../services/tracking/ingest.service.js";

const SCRIPT_ETAG = `"${createHash("sha1").update(TRACKING_SCRIPT).digest("hex").slice(0, 16)}"`;
const notFound = (reply: any) => reply.code(404).send({ success: false, error: { code: "not_found", message: "Not found" } });

export default async function trackingPublicRoutes(fastify: any) {
    const limits = trackingLimits();
    // one counter per visitor address AND site key: one noisy visitor cannot use up another's allowance, and one site cannot starve another
    const limit = (max: number) => ({
        rateLimit: { max, timeWindow: 60 * 1000, keyGenerator: (request: any) => `trk:${max}:${requestIp(request) ?? "unknown"}:${String(request.params?.siteKey ?? "").slice(0, 40)}` },
    });

    const ctxOf = (request: any): IngestCtx => ({
        siteKey: String(request.params.siteKey ?? ""),
        headers: request.headers,
        ip: requestIp(request),
        log: request.log,
        redis: request.server?.redis ?? null,
    });

    // A bucket per IP over the WHOLE prefix (the cacheable script excepted), whatever the site key: the per-key limits above are bypassed by rotating keys, this is not.
    // It runs before routing to a handler does any work, and also counts requests for keys that do not exist.
    fastify.addHook("onRequest", async (request: any, reply: any) => {
        if (!trackingIngestEnabled()) return;
        // the script is cacheable and loaded by every page view behind a shared NAT: it does not count against the bucket
        if (String(request.url).split("?")[0] === "/api/v1/t/script.js") return;
        if (!(await underIpCeiling(requestIp(request), request.server?.redis ?? null))) {
            return reply.code(429).header("cache-control", "no-store").send({ success: false, error: { code: "rate_limited", message: "Too many requests" } });
        }
    });

    const handle = (fn: (ctx: IngestCtx, body: unknown) => Promise<unknown>) => async (request: any, reply: any) => {
        if (!trackingIngestEnabled()) return notFound(reply);
        // a key that is not shaped like one is answered before anything else, with no database lookup
        if (!SITE_KEY_RE.test(String(request.params.siteKey ?? ""))) return notFound(reply);
        try {
            await fn(ctxOf(request), request.body);
            return reply.code(204).header("cache-control", "no-store").send();
        } catch (err: any) {
            if (err?.code === "ER_NO_SUCH_TABLE" && /tracking_|person_attribution/.test(String(err.message))) {
                return reply.code(503).header("cache-control", "no-store").send({ success: false, error: { code: "migration_missing", message: "Tracking needs database migration 222." } });
            }
            if (err instanceof IngestReject) return reply.code(err.status).header("cache-control", "no-store").send({ success: false, error: { code: err.code, message: err.message } });
            throw err;
        }
    };

    fastify.get("/api/v1/t/script.js", { config: { rateLimit: { max: 1200, timeWindow: 60 * 1000 } } }, async (request: any, reply: any) => {
        if (!trackingIngestEnabled()) return notFound(reply);
        reply
            .header("content-type", "application/javascript; charset=utf-8")
            .header("cache-control", "public, max-age=3600")
            .header("etag", SCRIPT_ETAG)
            .header("x-content-type-options", "nosniff")
            .header("cross-origin-resource-policy", "cross-origin");
        if (request.headers["if-none-match"] === SCRIPT_ETAG) return reply.code(304).send();
        return reply.send(TRACKING_SCRIPT);
    });

    fastify.post("/api/v1/t/:siteKey/hit", { bodyLimit: limits.maxBodyBytes, config: limit(limits.hitsPerMinute) }, handle(ingestHit));
    fastify.post("/api/v1/t/:siteKey/identify", { bodyLimit: limits.maxBodyBytes, config: limit(limits.identifyPerMinute) }, handle(ingestIdentify));
}
