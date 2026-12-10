// Migration runner logic (no CLI, no direct database driver import) so it can be unit tested with a fake connection.
// The CLI is migrate.mjs. Usage and rules are in infra/database/README.md.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const LOCK_NAME = "plutomis_schema_migrations";

export const CREATE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version      VARCHAR(190) NOT NULL,
  number       INT          NOT NULL,
  checksum     CHAR(64)     NOT NULL,
  baseline     TINYINT(1)   NOT NULL DEFAULT 0,
  execution_ms INT          DEFAULT NULL,
  applied_at   DATETIME(3)  NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (version),
  KEY schema_migrations_number_idx (number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

/**
 * "34-workspace-members.sql" -> { name, number: 34, suffix: "" }; "13b-backfill.sql" -> { number: 13, suffix: "b" }.
 * Number 0 is the full schema dump (database/01-schema.sql): it is the starting point of a new
 * database, never a migration, so it is not listed. Anything else that is not NN-name.sql is ignored.
 */
export function parseMigrationName(name) {
    const m = /^(\d{1,4})([a-z]?)-.+\.sql$/.exec(name);
    if (!m) return null;
    const number = Number(m[1]);
    if (number === 0) return null;
    return { name, number, suffix: m[2] };
}

export function compareMigrations(a, b) {
    return a.number - b.number || a.suffix.localeCompare(b.suffix) || a.name.localeCompare(b.name);
}

export function checksumOf(text) {
    return createHash("sha256").update(text).digest("hex");
}

export function listMigrationFiles(dir) {
    return readdirSync(dir)
        .map(parseMigrationName)
        .filter(Boolean)
        .sort(compareMigrations);
}

/**
 * Pure planning step.
 * @param files   sorted result of listMigrationFiles
 * @param applied Map<version, { checksum }> from schema_migrations
 * @returns { pending, applied, drift } where drift lists applied files whose content changed since
 */
export function planMigrations(files, applied, checksums) {
    const pending = [];
    const done = [];
    const drift = [];
    for (const f of files) {
        const row = applied.get(f.name);
        if (!row) {
            pending.push(f);
            continue;
        }
        done.push(f);
        if (checksums && checksums.get(f.name) && row.checksum && row.checksum !== checksums.get(f.name)) drift.push(f);
    }
    return { pending, done, drift };
}

function isMissingTable(err) {
    return err && (err.code === "ER_NO_SUCH_TABLE" || err.errno === 1146);
}

async function loadApplied(conn) {
    const applied = new Map();
    try {
        const [rows] = await conn.query("SELECT version, checksum FROM schema_migrations");
        for (const r of rows) applied.set(r.version, { checksum: r.checksum });
    } catch (err) {
        if (!isMissingTable(err)) throw err;
    }
    return applied;
}

/**
 * Run the runner. `conn` is a single mysql2/promise connection (migrations rely on session variables such as
 * SET @sql ... PREPARE, so a pool is not enough) created with multipleStatements enabled.
 *
 * Options: { dir, dryRun, status, baselineUpTo, log, readFile }
 * Returns { applied: string[], baselined: string[], pending: string[], drift: string[] }.
 *
 * Rules:
 * - Files apply in number order, each followed by its schema_migrations row. Each file runs in its own
 *   transaction, which protects DML-only files (backfills). MariaDB commits DDL implicitly, so a CREATE/ALTER
 *   that succeeded before a later statement failed stays in place; that is why every migration is written to
 *   be re-runnable (CREATE TABLE IF NOT EXISTS, guarded ALTERs, INSERT IGNORE) and a failed file is simply
 *   run again once fixed. The failing file is never recorded.
 * - baselineUpTo=N records every unrecorded file numbered 1..N as applied WITHOUT running it (for databases
 *   that already have those changes) and then stops. It never applies anything.
 * - dryRun reads only: it does not create schema_migrations, take actions or write rows.
 */
export async function runMigrations(conn, options) {
    const log = options.log ?? (() => {});
    const readFile = options.readFile ?? ((name) => readFileSync(join(options.dir, name), "utf8"));
    const files = options.listFiles ? options.listFiles() : listMigrationFiles(options.dir);
    const result = { applied: [], baselined: [], pending: [], drift: [] };

    const [lockRows] = await conn.query("SELECT GET_LOCK(?, 10) AS got", [LOCK_NAME]);
    if (!lockRows?.[0] || Number(lockRows[0].got) !== 1) {
        throw new Error("Another migration run holds the lock (GET_LOCK timed out after 10 seconds)");
    }
    try {
        const write = !options.dryRun && !options.status;
        if (write) await conn.query(CREATE_TABLE_SQL);

        const appliedMap = await loadApplied(conn);
        const contents = new Map(files.map((f) => [f.name, readFile(f.name)]));
        const checksums = new Map([...contents].map(([name, text]) => [name, checksumOf(text)]));
        const plan = planMigrations(files, appliedMap, checksums);
        result.drift = plan.drift.map((f) => f.name);
        for (const f of plan.drift) log(`WARNING ${f.name} was applied with different content than the file has now`);

        if (options.baselineUpTo != null) {
            const targets = plan.pending.filter((f) => f.number <= options.baselineUpTo);
            for (const f of targets) {
                log(`${options.dryRun ? "would baseline" : "baseline"} ${f.name} (marked applied, not run)`);
                if (!options.dryRun) {
                    await conn.query(
                        "INSERT IGNORE INTO schema_migrations (version, number, checksum, baseline) VALUES (?, ?, ?, 1)",
                        [f.name, f.number, checksums.get(f.name)],
                    );
                }
                result.baselined.push(f.name);
            }
            result.pending = plan.pending.filter((f) => f.number > options.baselineUpTo).map((f) => f.name);
            log(`${result.baselined.length} file(s) baselined up to ${options.baselineUpTo}; ${result.pending.length} still pending (run again to apply)`);
            return result;
        }

        result.pending = plan.pending.map((f) => f.name);
        if (options.status) {
            for (const f of plan.done) log(`applied  ${f.name}`);
            for (const f of plan.pending) log(`pending  ${f.name}`);
            return result;
        }

        if (plan.pending.length === 0) {
            log("Nothing to apply, database is up to date.");
            return result;
        }
        if (options.dryRun) {
            for (const f of plan.pending) log(`would apply ${f.name}`);
            return result;
        }

        for (const f of plan.pending) {
            log(`applying ${f.name} ...`);
            const started = Date.now();
            await conn.query("START TRANSACTION");
            try {
                await conn.query(contents.get(f.name));
                await conn.query(
                    "INSERT INTO schema_migrations (version, number, checksum, baseline, execution_ms) VALUES (?, ?, ?, 0, ?)",
                    [f.name, f.number, checksums.get(f.name), Date.now() - started],
                );
                await conn.query("COMMIT");
            } catch (err) {
                try {
                    await conn.query("ROLLBACK");
                } catch {
                    // the connection may already be gone; the original error is the one that matters
                }
                err.message = `${f.name} failed: ${err.message}`;
                throw err;
            }
            result.applied.push(f.name);
            result.pending = result.pending.filter((n) => n !== f.name);
            log(`applied  ${f.name} (${Date.now() - started} ms)`);
        }
        return result;
    } finally {
        try {
            await conn.query("SELECT RELEASE_LOCK(?)", [LOCK_NAME]);
        } catch {
            // lock is released when the connection closes anyway
        }
    }
}

/** CLI argument parsing, kept pure for tests. */
export function parseArgs(argv) {
    const out = { dryRun: false, status: false, baselineUpTo: null, help: false };
    for (const arg of argv) {
        if (arg === "--dry-run") out.dryRun = true;
        else if (arg === "--status") out.status = true;
        else if (arg === "--help" || arg === "-h") out.help = true;
        else if (arg.startsWith("--baseline-up-to=")) {
            const raw = arg.slice("--baseline-up-to=".length);
            if (!/^\d+$/.test(raw) || Number(raw) < 1) throw new Error(`--baseline-up-to needs a whole number of 1 or more, got "${raw}"`);
            out.baselineUpTo = Number(raw);
        } else throw new Error(`Unknown argument: ${arg}`);
    }
    return out;
}
