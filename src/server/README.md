# Running & Rewards API (KAN-5 / US-02 Onboarding)

Small Node.js + Express + TypeScript API backing the onboarding flow.
Lives under `src/server/`; the React client lives under `src/client/`.
Database: **PostgreSQL** via the `pg` driver (chosen because PostgreSQL
tooling/Docker was available in the development environment; no MySQL
fallback needed).

## Endpoints

| Method | Path              | Purpose |
| ------ | ----------------- | ------- |
| POST   | `/api/onboarding` | Upsert the onboarding profile and set `is_onboarded = true`. Body: `{ id?, displayName, gender?, dateOfBirth, weightKg?, heightCm?, weeklyGoalKm? }`. Validation mirrors AC-7 only: `displayName` required, `dateOfBirth` required and a valid past date, optional numerics must be numeric when present. **No permission gating** (AC-9/EC-4: denial / "Not now" never blocks onboarding). |
| GET    | `/api/users/:id`  | Returns the user record (source of truth for the EC-1 resume gate). |
| GET    | `/api/health`     | Liveness probe. |

## Setup

All commands run from the repository root.

### 1. Database (Docker — recommended)

```bash
docker run -d --name running-rewards-pg \
  -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16-alpine
docker exec running-rewards-pg createdb -U postgres running_rewards
```

(Or install PostgreSQL locally and create the `running_rewards` database.)

### 2. Schema

Applied automatically at server startup — `ensureSchema()` (in `src/server/schema.ts`) applies the idempotent `schema.sql` through the pg pool before the API starts listening, so stale databases (e.g. missing the welcome-bonus index) self-migrate on start; failures are fatal with a clear error. To apply it manually anyway:

```bash
psql "postgres://postgres:postgres@localhost:5432/running_rewards" -f src/server/schema.sql
```

The schema creates `users` and `point_ledger`; nothing is seeded.

### 3. Environment

```bash
cp .env.example .env   # then edit DATABASE_URL / PORT if needed
```

### 4. Run

```bash
npm install
npm run dev:server     # tsx watch, listens on PORT (default 4000)
npm run dev            # Vite dev server for the React client
```

### Tests / typecheck

```bash
npm run lint           # tsc --noEmit (client + server)
npm test               # all Vitest suites (client jsdom + server node)
```

Integration tests default to
`postgres://postgres:postgres@localhost:54329/running_rewards_test`
(see `src/client/test/setup.ts`); override with `DATABASE_URL` if your
local setup differs. Create the test database and apply the schema first:

```bash
docker exec running-rewards-pg createdb -U postgres running_rewards_test
psql "postgres://postgres:postgres@localhost:54329/running_rewards_test" -f src/server/schema.sql
```

## Web mapping of FR-2.4 (decision)

HealthKit (iOS) / Google Fit (Android) do not apply to a web app. The
frontend permissions step therefore:

- prompts for **browser Notification permission** using the
  `Notification` API, with a "Not now" option always available, and
- presents the fitness-tracking prompt as a non-blocking opt-in
  ("Enable Fitness Tracking" / "Not now"); no platform health API is
  available on web in the MVP.

Permission denial / "Not now" never blocks onboarding (AC-9/EC-4), and the
API performs no permission checks.
