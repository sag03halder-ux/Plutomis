import fp from "fastify-plugin";
import integrationsRoutes from "../routes/integrations/index.js";
import { getAdapter, registerAdapter } from "../services/integrations/adapter.js";
import { hubEnabled, sweepEnabled, sweepFirstDelayMs, sweepIntervalMs } from "../services/integrations/config.js";
import { startSweepScheduler, type Scheduler } from "../services/integrations/health-sweep.js";
import { createOAuth2Adapter, oauth2ProviderNamesFromEnv } from "../services/integrations/oauth2-adapter.js";
import { createLimiterRedis, RateLimiter, setRateLimiter } from "../services/integrations/rate-limiter.js";

/**
 * Integrations hub wiring. Does nothing at all unless INTEGRATIONS_HUB_ENABLED=true (no routes, no limiter, no timers).
 * When enabled: registers the generic OAuth2 adapters named in INTEGRATIONS_OAUTH2_PROVIDERS (a module's own adapter for the
 * same name wins), wires the rate limiter to the app's Redis, registers the routes, and, with INTEGRATIONS_HEALTH_SWEEP=true and a
 * Redis connection, starts the periodic sweep (first run delayed, one process at a time through a Redis lock).
 */
export default fp(async (fastify: any) => {
    if (!hubEnabled()) return;
    for (const name of oauth2ProviderNamesFromEnv()) {
        if (!getAdapter(name)) registerAdapter(createOAuth2Adapter({ provider: name, log: fastify.log }));
    }
    const redis = fastify.redis ?? null;
    // The limiter gets its own fail-fast connection (no offline queue, no retries): the shared client queues commands forever during an
    // outage, and those queued permits would be spent when Redis comes back. plugins/redis.ts is not touched.
    const limiterRedis = redis ? createLimiterRedis(redis) : null;
    if (limiterRedis) setRateLimiter(new RateLimiter({ redis: limiterRedis, getLimits: (p) => getAdapter(p)?.rateLimits ?? null }));
    else fastify.log.warn("[integrations] no Redis connection: provider calls are denied by the rate limiter (fail closed) and the sweep is off");

    await fastify.register(integrationsRoutes);

    let scheduler: Scheduler | null = null;
    if (sweepEnabled() && redis) {
        scheduler = startSweepScheduler(redis, { log: fastify.log, intervalMs: sweepIntervalMs(), firstDelayMs: sweepFirstDelayMs() });
        fastify.log.info({ intervalMs: sweepIntervalMs(), firstDelayMs: sweepFirstDelayMs() }, "[integrations] health sweep scheduled");
    }
    fastify.addHook("onClose", async () => {
        scheduler?.stop();
        setRateLimiter(null);
        limiterRedis?.disconnect();
    });
});
