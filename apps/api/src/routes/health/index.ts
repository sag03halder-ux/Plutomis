import { query } from "@plutomis/db";
export default async function healthRoutes(fastify) {
    fastify.get("/api/v1/health", {
        schema: {
            description: "Service health probe verifying neon DB and Redis links",
            response: {
                200: {
                    type: "object",
                    properties: {
                        success: { type: "boolean" },
                        status: { type: "string" },
                        timestamp: { type: "string" },
                        services: {
                            type: "object",
                            properties: {
                                database: { type: "string" },
                                redis: { type: "string" },
                            },
                        },
                    },
                },
            },
        },
        handler: async (request, reply) => {
            let dbStatus = "unhealthy";
            let redisStatus = "unhealthy";
            // 1. Verify MySQL DB link
            try {
                await query(`SELECT 1`);
                dbStatus = "healthy";
            }
            catch (err) {
                fastify.log.error(`Health Check - Database query failed: ${err.message}`);
            }
            // 2. Verify Redis link
            try {
                const ping = await fastify.redis.ping();
                if (ping === "PONG") {
                    redisStatus = "healthy";
                }
            }
            catch (err) {
                fastify.log.error(`Health Check - Redis ping failed: ${err.message}`);
            }
            const overallHealthy = dbStatus === "healthy" && redisStatus === "healthy";
            reply.code(overallHealthy ? 200 : 503).send({
                success: overallHealthy,
                status: overallHealthy ? "ok" : "partially_healthy",
                timestamp: new Date().toISOString(),
                services: {
                    database: dbStatus,
                    redis: redisStatus,
                },
            });
        },
    });

    // Readiness: can this instance do its job? Database, Redis and the queues must all answer. Used by orchestrators and the admin system page;
    // /api/v1/health stays the cheap liveness probe.
    fastify.get("/api/v1/health/ready", async (_request, reply) => {
        const checks: Record<string, { ok: boolean; ms: number; error?: string }> = {};
        const time = async (name: string, run: () => Promise<unknown>) => {
            const t = Date.now();
            try { await run(); checks[name] = { ok: true, ms: Date.now() - t }; }
            catch (err) { checks[name] = { ok: false, ms: Date.now() - t, error: err instanceof Error ? err.message.slice(0, 120) : "failed" }; }
        };
        await time("database", () => query("SELECT 1"));
        await time("redis", async () => { if ((await fastify.redis.ping()) !== "PONG") throw new Error("unexpected ping reply"); });
        await time("queues", async () => { const first = Object.values(fastify.queues ?? {})[0] as any; if (!first) throw new Error("queues not initialised"); await first.getJobCounts("waiting"); });
        const ready = Object.values(checks).every((c) => c.ok);
        reply.code(ready ? 200 : 503).send({ success: ready, status: ready ? "ready" : "not_ready", checks });
    });
}
