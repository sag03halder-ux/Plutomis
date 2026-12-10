#!/bin/sh
# Applies any new database migrations, then starts the API.
set -e
cd /app
node database/migrations/migrate.mjs
cd /app/apps/api
exec node dist/server.js
