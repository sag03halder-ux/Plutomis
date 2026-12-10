# Database migrations

A new installation starts from `database/01-schema.sql` and `database/02-seed.sql`, which MariaDB loads by itself the first time it starts with an empty data folder.

Changes after that ship as numbered SQL files in this folder, named like `0001-add-something.sql`. Each file is applied once, in number order, and recorded in the `schema_migrations` table. The API container runs the runner every time it starts, so upgrading Plutomis applies any new files automatically.

Run it by hand:

```
DATABASE_URL=mysql://plutomis:PASSWORD@localhost:3306/plutomis node database/migrations/migrate.mjs --status
DATABASE_URL=mysql://plutomis:PASSWORD@localhost:3306/plutomis node database/migrations/migrate.mjs
```

Rules for a new file: it must be safe to run on a database that already has it (use `IF NOT EXISTS` / `IF EXISTS`), and it must never be edited after release, because the runner checks each applied file's checksum.
