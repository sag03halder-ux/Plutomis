import fp from "fastify-plugin";
import { closeRealtime, initRealtime } from "../services/realtime.service.js";

/** Hands the shared ioredis connection to the realtime service (it duplicates it for its one subscriber). */
export default fp(async (fastify: any) => {
    initRealtime(fastify.redis ?? null, fastify.log);
    fastify.addHook("onClose", async () => {
        await closeRealtime();
    });
});
