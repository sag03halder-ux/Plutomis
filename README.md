# Plutomis Community

Plutomis is an AI tool for B2B and B2C lead generation, outreach and marketing: campaigns, a shared inbox, lead lists, a CRM with pipelines, posts, meeting notes and booking pages. This is the free Community edition, which you run on your own server.

Plutomis Community is free for your own business under the [Plutomis Community License 1.0](LICENSE). Read it before you install: it allows internal business use and personal use, one workspace per installation, and requires the "Powered by Plutomis" mark to stay in place. Running Plutomis for clients, white-label use, SSO, roles and permissions, audit logs, more than one workspace and the AI SDR are part of Plutomis Enterprise, under a separate commercial licence.

## What you need

- **A server** with Docker and Docker Compose v2. 2 CPU cores, 4 GB of memory and 20 GB of disk is a comfortable start.
- **A domain name** pointing at the server, and a reverse proxy that serves it over https (Caddy, nginx or Traefik). For a quick test on your own computer, `http://localhost:3000` works without one.
- **Your own Unipile account** ([unipile.com](https://www.unipile.com)). Plutomis connects social and email accounts through Unipile, and each installation needs its own Unipile account and API key.
- **An AI provider key.** OpenAI, or any OpenAI-compatible service, and a Groq key. AI features send requests straight from your server to the provider you choose, and you pay that provider directly.
- **An SMTP mailbox** for the email Plutomis itself sends (invitations, password resets, notifications).
- **S3-compatible storage** for uploads: AWS S3, Cloudflare R2, Backblaze B2, Wasabi or your own MinIO.

## Install

1. Get the code:

   ```
   git clone <this repository's address> plutomis
   cd plutomis
   ```

2. Create your configuration and fill in every value marked REQUIRED:

   ```
   cp .env.example .env
   ```

   Generate the secrets with:

   ```
   openssl rand -hex 32                              # BETTER_AUTH_SECRET, JWT_SECRET, UNIPILE_WEBHOOK_SECRET
   echo "{\"k1\":\"$(openssl rand -base64 32)\"}"    # APP_ENCRYPTION_KEYS
   ```

   Set `APP_URL` to the address people will open, for example `https://outreach.example.com`.

3. Build and start:

   ```
   docker compose up -d --build
   ```

   The first start creates the database, which takes a minute. Check progress with `docker compose logs -f api`.

4. Open `APP_URL` and **create the first account. It becomes the administrator.** After that, sign-up is closed: invite your team from the Members page. To let anyone sign up, set `SIGNUPS_OPEN=true`.

5. In your Unipile dashboard, add webhooks pointing at your installation, each with the header `x-webhook-secret` set to your `UNIPILE_WEBHOOK_SECRET`:

   - `https://your-domain/api/v1/webhooks/unipile`
   - `https://your-domain/api/v1/webhooks/unipile/chat`
   - `https://your-domain/api/v1/webhooks/unipile/relation`

   Unipile must be able to reach your server over the internet for these to work.

### Reverse proxy

The web container listens on `WEB_PORT` (3000 by default) and forwards `/api` to the API itself, so your proxy needs only one route. With Caddy:

```
outreach.example.com {
    reverse_proxy localhost:3000
}
```

### The browser extension

The meeting-notes browser extension is built for your `APP_URL` when the web image is built, and people download it from inside the app. If you change `APP_URL`, rebuild with `docker compose up -d --build`.

## Upgrade

```
git pull
docker compose up -d --build
```

The API applies any new database changes by itself when it starts. Take a backup first.

## Back up and restore

Your data lives in the MariaDB database, plus the files in your S3 storage.

Back up the database:

```
docker compose exec -T mariadb sh -c 'mariadb-dump -uroot -p"$MARIADB_ROOT_PASSWORD" --single-transaction --routines --triggers "$MARIADB_DATABASE"' | gzip > plutomis-$(date +%F).sql.gz
```

Restore it into a fresh installation:

```
gunzip -c plutomis-2026-01-01.sql.gz | docker compose exec -T mariadb sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"'
```

Keep `.env` safe as well. Without `APP_ENCRYPTION_KEYS`, the stored calendar, integration and SMTP passwords can't be read.

## Configuration

Everything is in `.env`, and `.env.example` explains each setting. Optional services are off until you configure them:

| Service | Setting | Without it |
| --- | --- | --- |
| File storage | `S3_*` | Uploads (images, documents, recordings) are unavailable |
| Email sending | `SMTP_*`, `EMAIL_FROM` | Invitations and password resets aren't emailed |
| Google sign-in | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | People sign in with email and password |
| Product analytics | `POSTHOG_*` | Nothing is sent |
| Logs to Grafana Loki | `LOKI_URL` | Logs stay in Docker |

## What Community includes

- Outreach campaigns, lead lists and lead capture
- The shared inbox, with 3 AI reply drafts per conversation using your own AI key
- CRM: people, companies, deals and pipelines
- Posts, templates and scheduling
- Meeting notes, calendar and public booking pages
- The public API and webhooks
- One workspace, where everyone is an owner

## Repository layout

```
apps/api           API server, background jobs (Fastify, TypeScript)
apps/web           Web app (React, Vite) and the small server that serves it
packages/          Shared constants, types and database helpers
extension/         The meeting-notes browser extension
database/          Starting schema, seed data and the migration runner
docker/            Dockerfiles
```

## Development

```
npm ci && npm run build:packages
cd apps/api && npm run dev            # API on :4000, reads ../../.env
cd apps/web && npm ci --legacy-peer-deps && npx vite   # web app on :5173
```

You need MariaDB 10.11 and Redis 7 running locally. Load `database/01-schema.sql` and `database/02-seed.sql` into an empty database first.

## License

Plutomis Community License 1.0. See [LICENSE](LICENSE). Copyright (c) 2026 Chimera Venture Private Limited.
