#!/usr/bin/env node
// Applies numbered SQL files in this folder that schema_migrations does not record yet.
// Usage and rules: database/migrations/README.md. Connection: DATABASE_URL in the environment (mysql://user:pass@host:port/db).

import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { parseArgs, runMigrations } from "./migrate-lib.mjs";

const USAGE = `Usage: DATABASE_URL=mysql://user:pass@host:3306/db node database/migrations/migrate.mjs [options]

  (no option)            apply every pending file in number order
  --dry-run              list what would be applied or baselined; writes nothing
  --status               list applied and pending files; writes nothing
  --baseline-up-to=N     record pending files numbered 1..N as applied WITHOUT running them, then stop
  -h, --help             this text`;

let args;
try {
    args = parseArgs(process.argv.slice(2));
} catch (err) {
    console.error(err.message);
    console.error(USAGE);
    process.exit(2);
}
if (args.help) {
    console.log(USAGE);
    process.exit(0);
}
if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is required");
    process.exit(2);
}

const dir = dirname(fileURLToPath(import.meta.url));
const conn = await mysql.createConnection({ uri: process.env.DATABASE_URL, multipleStatements: true });
let code = 0;
try {
    await runMigrations(conn, { dir, ...args, log: (line) => console.log(line) });
} catch (err) {
    console.error(err.message);
    code = 1;
} finally {
    await conn.end();
}
process.exit(code);
