/**
 * @plutomis/db — Raw mysql2 pool for MariaDB.
 *
 * All DB access is via raw parameterized SQL strings.
 * The source of truth is the MariaDB schema (database/plutomis-db.sql).
 *
 * Column names are snake_case — matching the actual DB schema.
 */

import type { Pool, RowDataPacket, ResultSetHeader } from "mysql2/promise";

// Re-export all mysql2 helpers
export { query, queryOne, execute, insert, getPool, closePool, createDbClient } from "./db.js";
export type { RowDataPacket, ResultSetHeader, Pool };

// Re-export schema as plain TypeScript interfaces (no Drizzle runtime needed)
export * from "./schema.js";

// Aliases — used throughout the codebase as type annotations
export type DbClient = Pool;
export type DbType = Pool;
