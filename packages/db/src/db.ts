/**
 * Raw mysql2 pool — replaces Drizzle ORM.
 *
 * All column names are snake_case to match Appwrite's original attribute names
 * and the MariaDB schema in database/plutomis-db.sql.
 *
 * Every query is a parameterized SQL string — no schema file to drift from the DB.
 * The source of truth is the MariaDB schema (database/plutomis-db.sql).
 */

import mysql, { type Pool, type RowDataPacket, type ResultSetHeader } from "mysql2/promise";

// ---------------------------------------------------------------------------
// Pool singleton
// ---------------------------------------------------------------------------

let _pool: Pool | null = null;

export function getPool(databaseUrl?: string): Pool {
  if (_pool) return _pool;
  const url = databaseUrl ?? process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  // timezone "Z": JS Dates are written to DATETIME columns as UTC wall time and read back as UTC, whatever TZ the Node process has.
  // The default ("local") wrote the process's wall time, which loses an hour twice a year in a zone with daylight saving (the
  // repeated hour cannot be read back) and disagrees with NOW() and TIMESTAMPDIFF, which run in the database's own zone.
  _pool = mysql.createPool({ uri: url, waitForConnections: true, connectionLimit: 10, queueLimit: 0, timezone: "Z" });
  return _pool;
}

export async function closePool(): Promise<void> {
  if (_pool) { await _pool.end(); _pool = null; }
}

// ---------------------------------------------------------------------------
// Query helpers
// ---------------------------------------------------------------------------

/** SELECT rows — pass the row type. Returns row[]. */
export async function query<T>(
  sql: string,
  params?: (string | number | boolean | null | Buffer | Date)[],
): Promise<T[]> {
  const [rows] = await getPool().query(sql, params);
  return rows as T[];
}

/** SELECT single row — null if not found */
export async function queryOne<T extends RowDataPacket>(
  sql: string,
  params?: (string | number | boolean | null | Buffer | Date)[],
): Promise<T | null> {
  // Only append LIMIT 1 if the query doesn't already have a LIMIT clause
  const hasLimit = /\bLIMIT\b/i.test(sql);
  const finalSql = hasLimit ? sql : sql + " LIMIT 1";
  const [rows] = await getPool().query(finalSql, params);
  const typed = rows as T[];
  return typed[0] ?? null;
}

/** INSERT / UPDATE / DELETE — returns affected row metadata */
export async function execute(
  sql: string,
  params?: (string | number | boolean | null | Buffer | Date)[],
): Promise<ResultSetHeader> {
  const [result] = await getPool().execute<ResultSetHeader>(sql, params);
  return result;
}

/** INSERT — returns the auto-increment insertId */
export async function insert(
  sql: string,
  params?: (string | number | boolean | null | Buffer | Date)[],
): Promise<number> {
  const result = await execute(sql, params);
  return result.insertId;
}

// ---------------------------------------------------------------------------
// DB client (mysql2 Pool — replaces Drizzle client)
// ---------------------------------------------------------------------------

/**
 * Creates (or returns cached) mysql2 Pool.
 * Compatible with fastify.decorate("db", db) in plugins/db.ts.
 */
export function createDbClient(databaseUrl: string): Pool {
  return getPool(databaseUrl);
}

export type { RowDataPacket, ResultSetHeader, Pool };
