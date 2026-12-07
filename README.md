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
  pace, a live "current location" readout + re-centre button, a route polyline and
  per-kilometre splits
- Dashboard with totals, recent runs, and activity detail with map + splits
- Earn 20 points per kilometre; redeem rewards with voucher codes
- Discover clubs (request to join), browse and register for events, view "my events"
- Direct-message other runners and organisers 1-on-1 from their profile, in a
  Messages tab that polls every few seconds and sends optimistically
- Start a conversation from one *New chat* screen: anyone you follow and who
  follows you back, ad-hoc **group chats** with a name and any number of friends,
  or your club's room (opened by the club's owner or manager, with the current
  members in it)
- **End-to-end encrypted chat** — 1-on-1 and groups: keys are generated on the
  device, group messages ship a content key wrapped once per participant, the
  server only ever stores ciphertext, and a 60-digit safety number lets two people
  verify a 1-on-1 channel out of band
- Health-profile onboarding on first login (age, gender, weight, height, weekly km goal)
- Achievements screen with earned badges; personal QR code for organizer check-in
- Public runner profiles (bio, avatar, stats, health profile, badges) with a follow/unfollow graph,
  tappable follower/following lists, and editable bio/health data
- Real photo upload with delete everywhere a picture appears: profile avatar,
  product photos and event galleries (direct-to-storage presigned PUTs, files
  removed when the photo is removed)
- Feed with a Following / Global toggle (Following by default)
- Social feed: reactions (👍 / 👏 / 🔥) and comments, with optimistic updates

**Third party (partner)**
- Product management (create rewards, stock, points cost, upload/replace/remove the product photo)
- Host clubs and events — club owners and managers can publish events for their
  club; the club page badges every member Owner / Manager / Member and lets the
  owner promote or demote them

**Admin**
- Dashboard with a 7-day activity chart, growth/moderation/inventory signals
  (*needs attention*), community/activity/points-economy metric groups, quick
  actions and switchable *Sign-ups / Runs / Rewards* recent streams
- User management: search, role filter, change role, ban/unban, delete (cascades)
- Audit any user's point ledger chain

**Organizer**
- Scan a runner's QR at an event to check them in and award the *Event Participant* badge
  (manual id entry stands in when there is no camera)

**Cross-cutting**
- JWT auth with roles (`admin` / `runner` / `third_party`) and ban enforcement
- **Anti-cheat run ingestion**: a pace under 2.8 min/km is rejected server-side before
  anything is stored (no distance cap, so ultras are fine); the app surfaces the reason
  in a themed alert modal and keeps the entered values so it can be corrected
- Append-only **hash-chained point ledger** (tamper-evident, `GET /api/ledger/verify`)
- Redemptions run in a **MongoDB transaction** and are **idempotent** (client retry key)
- End-to-end encrypted messaging — direct rooms (X25519 + XSalsa20-Poly1305) and
  groups/club rooms (per-message content key wrapped for each participant), keys on device
- Notifications persisted per user and delivered over **Socket.io** when the user is
  online, falling back to **FCM** push when they are not
- Dark/light theme and English/German localisation
- Runner dashboard with a frosted **this-week** goal ring, all-time metrics, quick
  actions and recent runs
- Floating frosted **tab bar** with a centre **+** that opens Track run (live GPS) or
  Log run (manual), so a run can be recorded from any tab
- **Track run** is a full-screen map page: the route is the background and the timer,
  stats and controls float on top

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

# optional: event photo uploads (see "Event photos" below)
R2_ACCOUNT_ID=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_BUCKET_NAME=
R2_PUBLIC_URL=

# optional: FCM push for offline users (see "Notifications" below)
FIREBASE_SERVICE_ACCOUNT_PATH=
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

Set `EXPO_PUBLIC_API_URL` in `frontend/.env` to pin the API origin (staging,
tunnel, production); see `frontend/.env.example`. Leave it unset and the app
derives the host automatically.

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
| `node scripts/backfill-org-owners.js` | One-off: make each club's creator its `owner` |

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
| Chat | `PUT /api/users/me/chat-key`, `POST /api/chats` (direct), `POST /api/chats/group`, `POST /api/chats/organization` (owner/manager), `GET /api/chats`, `GET /api/chats/contacts` (mutual follows), `GET /api/chats/organizations`, `GET /api/chats/:chatId`, `GET\|POST /api/chats/:chatId/messages` (direct + group, ciphertext only) |
| Notifications | `POST /api/users/device-token`, `GET /api/notifications`, `PUT /api/notifications/:id/read`, `PUT /api/notifications/read-all` |
| Rewards | `GET /api/products`, `POST /api/products`, `GET /api/products/mine`, `POST /api/redemptions`, `GET /api/redemptions/my` |
| Ledger | `GET /api/ledger/verify` (admins may add `?userId=`) |
| Clubs | `GET|POST /api/organizations`, `GET /api/organizations/:id`, `POST /api/organizations/:id/join`, `GET /api/organizations/:id/requests`, `PUT /api/organizations/:id/requests/:memberId`, `PUT /api/organizations/:id/members/:memberId/role`, `DELETE /api/organizations/:id/leave` |
| Events | `GET|POST /api/events`, `GET /api/events/my`, `GET /api/events/:id`, `POST|DELETE /api/events/:id/register` |
| Event media | `POST /api/uploads/presign`, `POST /api/events/:id/photos/presign`, `POST /api/events/:id/photos/confirm`, `DELETE /api/events/:id/photos`, `PUT /api/events/:id/location` |
| Uploads | `POST /api/uploads/presign`, `PUT /api/uploads/local`, `GET /api/uploads/config` |
| Admin | `GET /api/admin/users`, `PUT /api/admin/users/:id/role`, `PUT /api/admin/users/:id/ban`, `DELETE /api/admin/users/:id`, `GET /api/admin/stats` |

---

## Photos and uploads (Cloudflare R2 or local disk)

Every image in the app — profile avatars, product photos and event galleries —
is uploaded the same way: **the API only signs a short-lived `PUT` URL**, so no
image ever passes through Express.

1. `POST /api/uploads/presign` `{ fileName, contentType, scope, eventId? }`
   (`scope` = `avatars` | `products` | `events`) →
   `{ uploadUrl, fileUrl, key, mode, expiresIn: 900 }` (image types only)
2. the client `PUT`s the file to `uploadUrl` with the same `Content-Type`
3. the returned `fileUrl` is saved — on the profile (`PUT /api/users/me/profile`),
   on a product (`PUT /api/products/:id/image`) or, for event photos, through
   `POST /api/events/:id/photos/confirm`, where the first photo also becomes the
   cover

Deleting is real, not just a database unlink: `DELETE /api/users/me/avatar`,
`DELETE /api/products/:id/image` and `DELETE /api/events/:id/photos` remove the
row **and** the stored object (event delete re-points the cover at the first
remaining photo).

**No bucket? It still works.** With any R2 variable missing, `utils/storage.js`
falls back to local disk: `presign` returns `mode: "local"` and points at
`PUT /api/uploads/local`, files land in `backend/uploads/<scope>/<owner>/…`
(gitignored) and are served at `/uploads/…`, so upload, read and delete behave
identically in development.

To use R2, set all five variables:

| Variable | Where to get it |
| --- | --- |
| `R2_ACCOUNT_ID` | R2 overview page ? the S3 endpoint is `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` |
| `R2_ACCESS_KEY_ID` | R2 ? *Manage API tokens* ? create a token with **Object Read & Write**, scoped to the bucket |
| `R2_SECRET_ACCESS_KEY` | same token (shown once) |
| `R2_BUCKET_NAME` | the bucket name |
| `R2_PUBLIC_URL` | public access URL: the `r2.dev` subdomain or a custom domain (**public access must be enabled**) |

The bucket also needs a CORS rule allowing `PUT` (plus `GET`/`HEAD`) from the
Expo web origin ? `init.cors.json` in the backend is a ready-to-upload example.

Event coordinates are stored as GeoJSON (`[longitude, latitude]`) behind a
sparse `2dsphere` index, so `PUT /api/events/:id/location` (creator or admin)
enables "events near me" queries.

In the app, `src/lib/media.ts` owns the flow: *Edit profile* shows a circular
preview with *Add/Change photo* and *Remove*, the vendor screen attaches a
photo to a new product and offers a trash button on every row of *Your
products*, and the event detail screen has *Add Photo*, a tap-to-enlarge
gallery and — for the creator or an admin — *Delete photo* in the viewer. The
upload is a plain `XMLHttpRequest`, so the native file URI is streamed without
a base64 round-trip and progress can be shown. The detail screen renders the pin
with `EventMap` (native map; coordinate card + OpenStreetMap link on web).

---

## Notifications (Socket.io + FCM)

Every notification is written to Mongo first, then delivered **once**:

| User state | Channel |
| --- | --- |
| Connected socket | `new_notification` event over Socket.io (no push, so no duplicate) |
| Offline with a device token | FCM push via `firebase-admin` |
| Offline with no token / FCM off | stored only, readable from `GET /api/notifications` |

Socket contract: connect, then emit `authenticate` with `{ userId, token }`; the server
verifies the JWT and answers `authenticated` (or `auth_error`). `POST
/api/users/device-token` registers the FCM token for the current device (`null` clears
it on logout).

To enable real push, download a service account key (Firebase console ? Project
settings ? Service accounts ? *Generate new private key*), keep it out of git
(`*service-account*.json` is already ignored) and set
`FIREBASE_SERVICE_ACCOUNT_PATH` in `backend/.env`. With it empty the API still works:
push is skipped with a single warning and realtime + the stored inbox keep working.

Triggers wired today: a comment on your run, an event badge from an organizer scan, and
a voucher from a successful redemption.

On the app side `NotificationProvider` fetches the inbox once, prepends
`new_notification` events (bell badge updates without a refresh) and calls
mark-read/mark-all with optimistic updates; `src/lib/pushNotifications.ts` registers an
**Expo** push token after login. Because the client holds an `ExponentPushToken[...]`,
the backend routes Expo tokens to Expo's push service and native FCM/APNs tokens to
firebase-admin, so Expo push does not need the service account. Registration is a
silent no-op on web, simulators, denied permission, or a missing
`extra.eas.projectId` (`eas init`), and push needs a development build — Expo Go on
SDK 53+ cannot receive it.

---

## Layout

```
documents/             erd.md (Mermaid ERD) + erd.dbml (dbdiagram.io)

backend/
  server.js            express app, route mounting, /health
  middleware/auth.js   requireAuth + requireRole (JWT, ban enforcement)
  models/              User, Activity, PointLedger, Product, Redemption,
                       Organization, OrganizationMember, Event, EventParticipant,
                       Reaction, Comment, Badge, UserBadge, Chat, Message,
                       Notification
  routes/              auth, users, activities, products, redemptions,
                       organizations, events, feed, comments, ledger,
                       organizer, admin, chats, notifications, uploads
  socket.js            Socket.io server + userId -> sockets registry
  utils/hashChain.js   generateHash, addLedgerEntry, verifyLedgerChain + write lock
  utils/antiCheat.js   validateRun: pace floor + invalid-data guard (no distance cap)
  utils/weekStats.js   Monday-based current-week totals (dashboard goal ring)
  utils/ledger.js      getBalance / getBalances
  utils/badges.js      default badge catalogue helper (Event Participant)
  utils/firebase.js    lazy firebase-admin init + FCM send (no-op when unconfigured)
  utils/notifications.js  persist -> socket -> push
  utils/r2Client.js    Cloudflare R2 client + presigned PUT URLs
  utils/storage.js     upload targets + deletion (R2, or local disk fallback)
  uploads/             local-fallback images (gitignored)
  scripts/             seeds, one-off migrations, redemption/ledger check

frontend/
  src/app/             Expo Router routes (every file is a screen)
    (auth)/            login, register
    (app)/(tabs)/      dashboard, feed, chats, settings
    onboarding.tsx     health-profile step before the dashboard
    (app)/             redeem, clubs, events, activities, comments, track-run,
                       log-run, redemptions, achievements, my-qr, scanner,
                       notifications, profile/[id], profile/edit,
                       profile/connections, chats/new (friends, groups, club
                       rooms), chats/[chatId], messages/index
                       (inbox for roles without the tab bar), admin, third-party
  src/components/      AuthShell, AlertModal, GlassCard, AppTabBar, BrandSplash,
                       RouteMap, EventMap, ChatListScreen, animations
  src/context/         ThemeContext, NotificationContext (inbox + socket + push)
  src/services/api.ts  the only network layer (typed fetchers, ApiError w/ status + code)
  src/lib/             auth context, storage, theme, formatters, validation, geo,
                       media (pick + upload images), e2ee (chat keys, encrypt/decrypt,
                       safety number), socket (Socket.io client),
                       pushNotifications (Expo token)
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
| [documents/erd.md](documents/erd.md) | **Entity–relationship diagram** — 16 collections, every field, 31 relationships, embedded structures, index catalogue |
| [documents/erd.dbml](documents/erd.dbml) | The same schema as DBML, for importing into [dbdiagram.io](https://dbdiagram.io) |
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
