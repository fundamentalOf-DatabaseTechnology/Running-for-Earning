# Running for Earning

A running tracker with gamified rewards. Runners log or GPS-track runs, earn
points per kilometre, and spend them on gear from third-party partners — with
clubs, events, a social feed, and an admin back office.

- **Backend** — Express 5 + Mongoose 9 REST API (JavaScript, CommonJS) on MongoDB Atlas
- **Frontend** — Expo SDK 58 / React Native app with Expo Router and TypeScript

---

## Features

**Runner**
- Log a run manually or track it live with GPS (`expo-location`), with distance,
  pace, a route polyline and per-kilometre splits
- Dashboard with totals, recent runs, and activity detail with map + splits
- Earn 20 points per kilometre; redeem rewards with voucher codes
- Discover clubs (request to join), browse and register for events, view "my events"
- Health-profile onboarding on first login (age, gender, weight, height, weekly km goal)
- Achievements screen with earned badges; personal QR code for organizer check-in
- Public runner profiles (bio, avatar, stats, health profile, badges) with a follow/unfollow graph,
  tappable follower/following lists, and editable bio/health data
- Feed with a Following / Global toggle (Following by default)
- Social feed: reactions (👍 / 👏 / 🔥) and comments, with optimistic updates

**Third party (partner)**
- Product management (create rewards, stock, points cost)
- Host clubs and events

**Admin**
- Platform statistics dashboard
- User management: search, role filter, change role, ban/unban, delete (cascades)
- Audit any user's point ledger chain

**Organizer**
- Scan a runner's QR at an event to check them in and award the *Event Participant* badge
  (manual id entry stands in when there is no camera)

**Cross-cutting**
- JWT auth with roles (`admin` / `runner` / `third_party`) and ban enforcement
- Append-only **hash-chained point ledger** (tamper-evident, `GET /api/ledger/verify`)
- Redemptions run in a **MongoDB transaction** and are **idempotent** (client retry key)
- Dark/light theme and English/German localisation

---

## Requirements

- Node.js 20+
- A MongoDB connection string that supports transactions — Atlas or any replica
  set (a standalone `mongod` will reject redemptions with `503`)

---

## Quick start

### 1. Backend

```powershell
cd backend
npm install
```

Create `backend/.env` (gitignored — never commit it):

```env
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>/<db>?retryWrites=true&w=majority
JWT_SECRET=replace-with-a-long-random-string
PORT=5000
```

```powershell
npm run seed        # optional: demo partner, runner and 3 products
npm start           # http://localhost:5000  (health: GET /health)
```

### 2. Frontend

```powershell
cd frontend
npm install
npx expo start          # Expo Go / device
npx expo start --web    # browser on http://localhost:8081
```

The API origin resolves automatically (`frontend/src/services/api.ts`): the page
hostname on web, Expo's `hostUri` on a device, with `LAN_IP_FALLBACK` as a last
resort. Running on a physical phone means the laptop's firewall must allow
inbound TCP **5000** (and 8081), and both devices need the same network.

---

## Demo accounts

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@runearn.dev` | `Admin123!` |
| Runner | `runner@runearn.dev` | `Runner123!` |
| Third party | `partner@runearn.dev` | `Partner123!` |

Fill a runner account with realistic demo data (11 runs over four weeks with
street-like GPS routes, splits, reactions, comments, a club membership and an
event registration):

```powershell
cd backend
node scripts/seed-user-data.js someone@example.com Password123
```

Seeding is deterministic and re-runnable: it replaces that user's demo runs and
rebuilds their ledger, so the balance always matches the runs shown.

---

## Scripts

| Command (in `backend/`) | Purpose |
| --- | --- |
| `npm start` | Run the API |
| `npm run seed` | Demo partner, runner and product catalogue |
| `node scripts/seed-user-data.js <email> <password>` | Fill one runner with demo runs, feed activity, club and event |
| `node scripts/check-redemption-flow.js` | End-to-end check: idempotent replay, stock limits, concurrency, ledger chain |
| `node scripts/migrate-legacy-points.js` | One-off: legacy `User.points` → `PointLedger` |
| `node scripts/backfill-redemptions.js` | One-off: voucher codes + idempotency keys on old redemptions |
| `node scripts/backfill-ledger-chain.js` | One-off: hash existing ledger rows |

Quality gates (frontend):

```powershell
cd frontend
npx tsc --noEmit
npx expo lint
```

---

## API overview

Base URL `http://localhost:5000`. All routes below require
`Authorization: Bearer <token>` unless marked public.

| Area | Endpoints |
| --- | --- |
| Auth | `POST /api/auth/register` (public), `POST /api/auth/login` (public) |
| Profile | `GET /api/users/me/stats`, `PUT /api/users/onboard`, `PUT /api/users/me/profile`, `GET /api/users/:id/profile`, `GET /api/users/me/badges`, `GET /api/users/:id/public` |
| Social | `POST /api/users/:id/follow`, `DELETE /api/users/:id/unfollow`, `GET /api/users/:id/followers`, `GET /api/users/:id/following` |
| Organizer | `POST /api/organizer/scan-user` (event check-in + badge) |
| Activities | `POST /api/activities`, `GET /api/activities/recent`, `GET /api/activities/:id`, `GET /api/activities/:id/route`, `POST /api/activities/:id/react`, `GET|POST /api/activities/:id/comments`, `DELETE /api/comments/:id` |
| Feed | `GET /api/feed?page=1&limit=10&filter=following\|global` (default `following`: people you follow + your own runs) |
| Rewards | `GET /api/products`, `POST /api/products`, `GET /api/products/mine`, `POST /api/redemptions`, `GET /api/redemptions/my` |
| Ledger | `GET /api/ledger/verify` (admins may add `?userId=`) |
| Clubs | `GET|POST /api/organizations`, `GET /api/organizations/:id`, `POST /api/organizations/:id/join`, `GET /api/organizations/:id/requests`, `PUT /api/organizations/:id/requests/:memberId`, `DELETE /api/organizations/:id/leave` |
| Events | `GET|POST /api/events`, `GET /api/events/my`, `GET /api/events/:id`, `POST|DELETE /api/events/:id/register` |
| Admin | `GET /api/admin/users`, `PUT /api/admin/users/:id/role`, `PUT /api/admin/users/:id/ban`, `DELETE /api/admin/users/:id`, `GET /api/admin/stats` |

---

## Layout

```
backend/
  server.js            express app, route mounting, /health
  middleware/auth.js   requireAuth + requireRole (JWT, ban enforcement)
  models/              User, Activity, PointLedger, Product, Redemption,
                       Organization, OrganizationMember, Event, EventParticipant,
                       Reaction, Comment, Badge, UserBadge
  routes/              auth, users, activities, products, redemptions,
                       organizations, events, feed, comments, ledger,
                       organizer, admin
  utils/hashChain.js   generateHash, addLedgerEntry, verifyLedgerChain + write lock
  utils/ledger.js      getBalance / getBalances
  utils/badges.js      default badge catalogue helper (Event Participant)
  scripts/             seeds, one-off migrations, redemption/ledger check

frontend/
  src/app/             Expo Router routes (every file is a screen)
    (auth)/            login, register
    (app)/(tabs)/      dashboard, feed, redeem, settings
    onboarding.tsx     health-profile step before the dashboard
    (app)/             clubs, events, activities, comments, track-run, log-run,
                       redemptions, achievements, my-qr, scanner, profile/[id],
                       profile/edit, profile/connections, admin, third-party
  src/components/      AuthShell, BrandSplash, RouteMap, animations
  src/services/api.ts  the only network layer (typed fetchers, ApiError)
  src/lib/             auth context, storage, theme, formatters, validation, geo
  src/i18n/            provider + en.json / de.json
  assets/              bolt icon, light/dark splash marks, favicon
```

---

## Design decisions worth knowing

- **Balances are never stored.** `sum(delta)` over `PointLedger` is the source of
  truth; every write goes through `addLedgerEntry()`, which chains a SHA-256 hash
  onto the user's previous entry, so editing or deleting history is detectable.
- **Redemptions** hold one MongoDB transaction (ledger debit + stock decrement +
  voucher insert) and are idempotent per client-generated `idempotencyKey`;
  concurrent attempts retry on write conflicts.
- **Route data stays out of lists** — feed and recent-run payloads omit
  `routeGeoJSON`; the map fetches `/api/activities/:id/route` on demand.
- **Role entry points**: `runner → /(tabs)`, `third_party → /third-party-home`,
  `admin → /admin-home`, enforced by `Stack.Protected` plus guards in each layout.

---

## Documentation

| File | Contents |
| --- | --- |
| [workspace.md](workspace.md) | Living project notes: data model, API behaviour, business rules, gotchas |
| [.github/instructions/backend.instructions.md](.github/instructions/backend.instructions.md) | Backend conventions (routes, auth, ledger writes) |
| [.github/instructions/database.instructions.md](.github/instructions/database.instructions.md) | Schema/index/migration rules |
| [.github/instructions/frontend.instructions.md](.github/instructions/frontend.instructions.md) | Expo Router, TypeScript, i18n, quality gates |
| [.github/instructions/design.instructions.md](.github/instructions/design.instructions.md) | Visual contract: tokens, type/spacing scales, states, motion |
| [frontend/AGENTS.md](frontend/AGENTS.md) | Expo SDK guidance and commands |

---

## Known limitations

- No HTTP-level test suite; verification is the `scripts/check-redemption-flow.js`
  harness plus manual browser checks.
- Activity creation is not transactional (activity insert, stats `$inc` and the
  ledger entry are separate writes).
- The ledger's per-user write lock is in-process, so a single API instance is
  assumed; horizontal scaling would need a shared lock.
- Redemptions require a replica set (Atlas); a standalone MongoDB returns `503`.
