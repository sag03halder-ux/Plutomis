import fp from "fastify-plugin";
import { createDbClient } from "@plutomis/db";
export default fp(async (fastify) => {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) {
        fastify.log.error("❌ DATABASE_URL is not defined in environment variables!");
        throw new Error("DATABASE_URL is required for database plugin initialization");
    }
    fastify.log.info("📡 Connecting to MariaDB with mysql2...");
    const db = createDbClient(dbUrl);
    fastify.decorate("db", db);
    fastify.log.info("✅ Database client decorated successfully!");
});
