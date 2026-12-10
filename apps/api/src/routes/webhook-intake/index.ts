/**
 * Public inbound webhook intake: POST|GET /api/v1/hooks/:provider/:endpointKey  (migration 226, docs: v2/docs/webhook-intake-identity.md).
 *
 * POST, in this order and nothing else before it:
 *   1. WEBHOOK_INTAKE_ENABLED off, unknown provider, malformed key: 404 (the same bytes for all three, and before the body is read).
 *   2. per-IP cap (every request, signed or not): 429.
 *   3. the raw body is captured as bytes (no JSON parsing before the signature is checked) up to the body cap: 413 over it.
 *   4. endpoint lookup by its random route key: unknown, disabled or another provider's: 404.
 *   5. the provider's signature check over the raw bytes: 401, nothing stored.
 *   6. per-endpoint cap (verified deliveries only, so unsigned noise cannot lock the real sender out): 429, the provider retries.
 *   7. ONE durable insert (UNIQUE endpoint + dedupe key: a retry is a no-op), then 200. The work happens later, in the drain.
 * GET is the provider's handshake (Meta hub.challenge, X CRC): same 404 rules, answers only for a known, enabled endpoint.
 *
 * The plugin is NOT wrapped in fastify-plugin: its raw-body parser applies to these routes only, every other route keeps its parsers.
 * Existing webhook routes (Stripe, Razorpay, Unipile, Mailgun, routes/webhooks/*) are untouched.
 */
import { requestIp } from "../../lib/geo.js";
import webhookDrainPlugin from "../../plugins/webhook-drain.js";
import { endpointLimitPerMinute, intakeEnabled, ipLimitPerMinute, maxBodyBytes } from "../../services/webhook-intake/config.js";
import { findEndpointByRouteKey, ROUTE_KEY_RE, verifyMaterialOf, type EndpointRow } from "../../services/webhook-intake/endpoints.service.js";
import { auditHeaders, storeVerifiedDelivery } from "../../services/webhook-intake/inbox.service.js";
import { allowHit } from "../../services/webhook-intake/rate-limit.js";
import { dedupeKeyFor, getProvider, type ProviderDef } from "../../services/webhook-intake/verifiers.js";

type Params = { provider: string; endpointKey: string };

const webhookIntakeRoutes = async (fastify: any) => {
    const bodyLimit = maxBodyBytes();
    // every body is bytes: the signature is over exactly what was sent, and a JSON parse error must not answer before the signature check
    fastify.removeAllContentTypeParsers();
    fastify.addContentTypeParser("*", { parseAs: "buffer", bodyLimit }, (request: any, body: Buffer, done: any) => {
        request.rawBody = body;
        done(null, body);
    });

    // the drain (a no-op unless WEBHOOK_INTAKE_DRAIN=true)
    await fastify.register(webhookDrainPlugin);

    /** Cheap checks that run before the body is read. A reply here ends the request. */
    const gate = async (request: any, reply: any) => {
        const { provider, endpointKey } = (request.params ?? {}) as Params;
        if (!intakeEnabled() || !getProvider(String(provider)) || !ROUTE_KEY_RE.test(String(endpointKey))) {
            reply.callNotFound();
            return reply;
        }
        const ip = requestIp(request) ?? "unknown";
        if (!(await allowHit(fastify.redis, "ip", ip, ipLimitPerMinute()))) {
            reply.header("retry-after", "60").code(429).send({ error: "rate_limited" });
            return reply;
        }
    };

    /** The endpoint for this request, or null (the caller answers 404). */
    const endpointFor = async (request: any, def: ProviderDef): Promise<EndpointRow | null> => {
        const row = await findEndpointByRouteKey(String(request.params.endpointKey));
        return row && row.enabled && row.provider === def.name ? row : null;
    };

    // `rateLimit: false`: the global limiter keys on one IP and a provider's egress IPs are shared; this route has its own caps above and below
    const routeOpts = { bodyLimit, onRequest: gate, config: { rateLimit: false } };

    fastify.post("/api/v1/hooks/:provider/:endpointKey", routeOpts, async (request: any, reply: any) => {
        const def = getProvider(String(request.params.provider))!;
        const endpoint = await endpointFor(request, def);
        if (!endpoint) return reply.callNotFound();

        const rawBody: Buffer = Buffer.isBuffer(request.rawBody) ? request.rawBody : Buffer.alloc(0);
        let material;
        try {
            material = verifyMaterialOf(endpoint);
        } catch (err) {
            // a missing or rotated-away encryption key: our fault, so a 5xx and the provider retries once it is fixed
            request.log.error({ endpoint_id: endpoint.id, err: String((err as Error)?.message ?? err) }, "[webhook-intake] cannot read endpoint secret");
            return reply.code(500).send({ error: "unavailable" });
        }

        const input = { rawBody, headers: request.headers };
        const verdict = def.verify(material, input);
        if (!verdict.ok) {
            request.log.warn({ endpoint_id: endpoint.id, provider: def.name, reason: verdict.reason }, "[webhook-intake] rejected");
            return reply.code(401).send({ error: "invalid_signature" });
        }

        if (!(await allowHit(fastify.redis, "ep", endpoint.id, endpointLimitPerMinute()))) {
            return reply.header("retry-after", "60").code(429).send({ error: "rate_limited" });
        }

        const stored = await storeVerifiedDelivery({
            endpoint,
            dedupeKey: dedupeKeyFor(def, material, input),
            rawBody,
            headers: auditHeaders(request.headers, def.auditHeaders(material.config)),
            contentType: typeof request.headers["content-type"] === "string" ? request.headers["content-type"] : null,
            sourceIp: requestIp(request) ?? null,
        });
        // a duplicate (stored.duplicate) answers exactly like a first delivery: the provider must not retry it
        return reply.header("cache-control", "no-store").code(200).send({ ok: true });
    });

    fastify.get("/api/v1/hooks/:provider/:endpointKey", { onRequest: gate, config: { rateLimit: false } }, async (request: any, reply: any) => {
        const def = getProvider(String(request.params.provider))!;
        if (!def.handshake) return reply.callNotFound();
        const endpoint = await endpointFor(request, def);
        if (!endpoint) return reply.callNotFound();
        let material;
        try {
            material = verifyMaterialOf(endpoint);
        } catch (err) {
            request.log.error({ endpoint_id: endpoint.id, err: String((err as Error)?.message ?? err) }, "[webhook-intake] cannot read endpoint secret");
            return reply.code(500).send({ error: "unavailable" });
        }
        const res = def.handshake(material, (request.query ?? {}) as Record<string, unknown>);
        if (!res) return reply.callNotFound();
        return reply.code(res.status).header("content-type", res.contentType).header("x-content-type-options", "nosniff").header("cache-control", "no-store").send(res.body);
    });
};

export default webhookIntakeRoutes;
