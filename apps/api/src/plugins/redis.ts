import fp from "fastify-plugin";
import Redis from "ioredis";
export default fp(async (fastify) => {
    const redisUrl = process.env.REDIS_URL;
    let redisHost = process.env.REDIS_HOST || "localhost";
    let redisPort = Number(process.env.REDIS_PORT) || 6379;
    const redisPassword = process.env.REDIS_PASSWORD;
    if (redisUrl) {
        try {
            const url = new URL(redisUrl);
            redisHost = url.hostname || redisHost;
            redisPort = Number(url.port) || redisPort;
        }
        catch (e) {
            fastify.log.warn("Invalid REDIS_URL, using host/port config");
        }
    }
    fastify.log.info("📡 Connecting to Redis...");
    const redis = new Redis({
        host: redisHost,
        port: redisPort,
        password: redisPassword || undefined,
        maxRetriesPerRequest: null,
    });
    redis.on("connect", () => {
        fastify.log.info("✅ Redis connected successfully!");
    });
    redis.on("error", (error) => {
        fastify.log.error(`❌ Redis connection error: ${error.message}`);
    });
    // Close Redis connection when Fastify closes
    fastify.addHook("onClose", async () => {
        await redis.quit();
    });
    fastify.decorate("redis", redis);
});
