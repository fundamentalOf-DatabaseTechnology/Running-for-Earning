# Running & Earning

React 18 + Vite client, Express (Node 22) API, PostgreSQL 16.

## Run with Docker

You need Docker with Compose v2 (Docker Desktop on Windows or macOS).

```sh
docker compose up --build
```

Then open **http://localhost:8080**.

The first build takes a few minutes. The API creates the database schema when it starts, so no migration step is needed.

### What runs

| Service  | Image                         | Port               | Role                                                         |
|----------|-------------------------------|--------------------|--------------------------------------------------------------|
| `client` | nginx 1.27 + built SPA        | `8080` → 80 (host) | Serves the app and proxies `/api/*` to `server:4000`         |
| `server` | Node 22 (compiled Express)    | 4000 (internal)    | REST API, `NODE_ENV=production`                              |
| `db`     | `postgres:16-alpine`          | 5432 (internal)    | Data, kept in the `db-data` volume                           |

The browser only talks to nginx. The API and the page share one origin, so the `rr_session` cookie works without CORS.
Start-up order is enforced by health checks: `db` (pg_isready), then `server`, then `client`.

### Common tasks

```sh
# Run in the background, follow the logs
docker compose up --build -d
docker compose logs -f server

# Seed the reward catalog (idempotent; in production mode no demo user is created)
docker compose exec server node dist/server/seed.js

# Run the points ETL once (exit codes: 0 ok, 1 failed, 2 config error, 3 skipped)
docker compose exec server npx tsx scripts/etl.ts

# Open psql
docker compose exec db psql -U postgres -d running_rewards

# Stop (data is kept)
docker compose down

# Stop and DELETE all data
docker compose down -v
```

### Configuration

Compose reads variables from your shell or from a `.env` file next to `docker-compose.yml`. All are optional:

| Variable              | Default            | Purpose                                                  |
|-----------------------|--------------------|----------------------------------------------------------|
| `CLIENT_PORT`         | `8080`             | Host port for the app                                    |
| `POSTGRES_USER`       | `postgres`         | Database user                                            |
| `POSTGRES_PASSWORD`   | `postgres`         | Database password. **Change it for any shared host.**    |
| `POSTGRES_DB`         | `running_rewards`  | Database name                                            |
| `S3_BUCKET`, `S3_REGION`, `S3_PUBLIC_BASE_URL`, `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | empty | Reward image storage. Empty = uploads return `503 STORAGE_NOT_CONFIGURED`. See `.env.example`. |
| `ETL_GAP_SWEEP_IDS`   | `10000`            | ETL gap re-check window                                  |

Postgres applies `POSTGRES_*` only when the volume is first created. If you change them later, run `docker compose down -v`, which deletes the data.

### Notes

- **Cookies over plain HTTP.** In production the API sets `rr_session` with the `Secure` flag. Browsers accept that on `http://localhost` only. To reach the app from another machine or a LAN IP, put HTTPS in front of nginx.
- **Image uploads** are limited to 2 MiB by the API. nginx allows request bodies up to 3 MiB to leave room for multipart overhead.
- **Files:** `server.Dockerfile`, `client.Dockerfile`, `docker/nginx.conf`, `docker-compose.yml`, `.dockerignore`. The Dockerfiles sit at the repository root because Compose's bake builder on Windows rejects a Dockerfile in a subfolder (`additional privileges requested: --allow=fs.read=...`).
- `.env` is excluded from the build context, so local secrets never end up in an image.
- **Catalog photos (Sprint 4).** The seed hotlinks an Unsplash photo for each catalog item into `reward_items.image_url`. Existing rows are only filled where `image_url` and `image` are both empty, so admin uploads and stock are never touched. After deploying a new server image to Render, open the `server` service Shell and run `npm run seed -- --no-demo` once (`NODE_ENV=production` also skips the demo user). Re-running is safe. To replace a broken photo later, scope the fix to the old value: `UPDATE reward_items SET image_url = '<new>' WHERE slug = '<slug>' AND image_url = '<old>';`.

## Local development (without Docker for the app)

```sh
npm install
cp .env.example .env     # point DATABASE_URL at a PostgreSQL 16 instance
npm run dev              # API on :4000, Vite on :5173
```

Other scripts: `npm test`, `npm run test:integration` (needs PostgreSQL), `npm run typecheck`, `npm run seed`, `npm run etl`.
