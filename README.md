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
  follows you back, runners found by scanning their QR code or pasting their user
  ID (follow or message them directly), ad-hoc **group chats** with a name and
  any number of friends, or your club's room (opened by the club's owner or
  manager, with the current members in it)
- **Direct and group chat** — 1-on-1 rooms, ad-hoc groups and club rooms; messages
  are stored as text (`Message.text`, max 2000 characters) so every participant
  always sees them (legacy encrypted envelope fields are still accepted)
- Health-profile onboarding on first login (age, gender, weight, height, weekly km goal)
- Achievements screen with earned badges; personal QR code for organizer check-in
  and for other runners to scan in *New chat* to follow or message you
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
- **Anti-cheat run ingestion**: a pace faster than humanly possible for the distance is
  rejected server-side before anything is stored (distance-tiered floor: sprints may be
  faster than the 2.8 min/km sustained floor; no distance cap, so ultras are fine); the
  app surfaces the reason in a themed alert modal and keeps the entered values so it can
  be corrected
- **Sprint support**: activities under 1 km are derived as sprints and earn a flat 5
  points, capped at 5 sprint awards per runner per UTC day (`sprint_quotas`); runs of
  1 km or more keep 20 points per km with no cap
- Append-only **hash-chained point ledger** (tamper-evident, `GET /api/ledger/verify`)
- Redemptions run in a **MongoDB transaction** and are **idempotent** (client retry key)
- Direct and group messaging — messages stored as plain text so every participant
  always sees them (the legacy encrypted envelope fields are still accepted)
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

### 3. Kafka (optional — streaming pipeline)

Docker Desktop must be running. From the repository root:

```powershell
docker compose up -d          # broker + topic init + UI
docker compose ps             # rfe-kafka should be "healthy"
```

That starts a single-node **KRaft** broker (no ZooKeeper) on `localhost:9092`,
creates the pipeline topics, and serves a topic browser at
**http://localhost:8090**.

| Topic | Partitions | Purpose |
| --- | --- | --- |
| `run-events` | 3 | one message per accepted `POST /api/activities` (input to the processor) |
| `run-processed` | 3 | the processor's verdict — points and final status (input to the API) |
| `heatmap-events` | 6 | one message per accepted run — input to the streaming heatmap (`spark/heatmap_stream.py`) |
| `redemption-events` | 3 | points spent, voucher issued |
| `notification-events` | 3 | mirror of the notification fan-out |

Inspect from the host:

```powershell
docker exec rfe-kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --list
docker exec rfe-kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --describe --topic run-events
```

Verify the Spark side (the Kafka connector is **not** bundled with PySpark, so
Spark resolves it once and caches it under `~/.ivy2.5.2`):

```powershell
set PYSPARK_SUBMIT_ARGS=--packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 pyspark-shell
python scripts/kafka-smoke-test.py
```

**Two listeners, on purpose.** The broker advertises `localhost:9092` to the host
and `kafka:29092` to containers. A broker advertises one hostname per listener,
so a container told to connect to `kafka:9092` would be redirected to
`localhost:9092` — itself. Hence the internal listener; no `host.docker.internal`
workaround is needed. Express and PySpark both run natively on Windows, so they
use `localhost:9092`.

`docker compose down` keeps the topics (named volume); `docker compose down -v`
wipes them.

#### How a run is processed

`POST /api/activities` stores the run as `pending`, publishes it and answers
**202** straight away — it never waits on the ledger hash chain.

```
POST /api/activities ──► run-events ──► run-processor.js ──► run-processed ──► API
   save pending            (topic)       points + anti-cheat      (topic)     ledger,
   202 + activityId                      (no database access)                stats, push
```

Start the processor in its own terminal (the API must be running too):

```powershell
cd backend
npm start                       # API: producer + run-processed consumer
npm run processor               # in a second terminal
```

`scripts/run-processor.js` is a development stand-in for the PySpark job. Run
**one** processor at a time — this script and the Spark job both consume
`run-events`, and whichever claims a run first wins it.

Poll the result with `GET /api/activities/:id/status`.

- **No Docker?** Set `KAFKA_ENABLED=false` in `backend/.env` and runs are
  processed inline inside the request. Same 202 response, same fields.
- **Broker down?** The request gets `503 { code: 'kafka_unavailable' }` and the
  stored row is closed out as `failed`. Startup still proceeds: the producer
  connect is bounded to 8 s, after which the API listens anyway and keeps
  retrying in the background.
- **Redelivery?** Kafka is at-least-once, so the consumer claims each run with a
  conditional `pending → processing` update. A duplicate message awards nothing.
- **Sprints vs runs?** The type is derived from distance, not chosen by the client:
  `< 1 km` is a sprint (flat 5 points, 5 per UTC day via `sprint_quotas`), `>= 1 km`
  is a run (`floor(km * 20)`, uncapped). Over-cap sprints settle `completed` with 0
  points and a "daily sprint limit" notification.

#### The PySpark processor

[spark/run_processor.py](spark/run_processor.py) is the same job written as a
Structured Streaming application, and it writes the outcome **straight to
MongoDB** instead of publishing a verdict:

```
run-events ──► readStream(format("kafka")) ──► from_json ──► anti-cheat + points
                                                                    │
                                                    foreachBatch ───┴──► MongoDB
                                                       claim, ledger, stats, status
```

```powershell
# from the repository root
python -m pip install -r spark/requirements.txt

spark-submit --packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 `
    spark/run_processor.py
```

| Flag | Default | Purpose |
| --- | --- | --- |
| `--bootstrap` | `localhost:9092` | Kafka bootstrap servers |
| `--topic` | `run-events` | topic to consume |
| `--checkpoint` | `./checkpoint/run_processor` | Structured Streaming checkpoint (gitignored) |
| `--starting-offsets` | `latest` | `earliest` replays everything retained |
| `--trigger` | `5 seconds` | micro-batch interval |
| `--db` | URI database, else `test` | Mongo database (the Atlas URI carries none, and `mongoose.connect` then defaults to `test`) |
| `--once` | off | drain the available messages and exit — useful for testing |

**Package coordinates matter.** `spark-sql-kafka-0-10_2.12:3.5.0` is a Spark 3.x
artifact; this project runs Spark 4.3 on Scala 2.13, so the `_2.12` jar fails to
load. Use `_2.13:4.3.0` to match `spark.version`.

**Why pymongo instead of the Mongo Spark connector.** The ledger is a hash
chain — every entry commits to that user's previous `currentHash` — and each
activity has to be *claimed* with a conditional `pending → processing` update so
an at-least-once redelivery cannot pay a runner twice. Neither is expressible as
a DataFrame `append`. The hash recipe is reimplemented in Python to be
byte-identical to `backend/utils/hashChain.js`, so `verifyLedgerChain()` still
passes on chains written from both sides.

**Collections** are `activities`, `pointledgers` and `users` — Mongoose
pluralises the model names, so `point_ledger` does not exist.

Run **one** processor at a time: `scripts/run-processor.js` and this job both
read `run-events`.

> Spark-written runs do not raise a push notification. The Spark job finalises
> the row itself, so the API's `run-processed` consumer never sees the event; the
> client still learns the result by polling `GET /api/activities/:id/status`.

#### The GPS heatmap (streaming, with a batch rebuild)

The heatmap is driven by Kafka. Every accepted run publishes a small
`heatmap-events` message; [spark/heatmap_stream.py](spark/heatmap_stream.py)
folds that run's GPS track into H3 cells as it arrives, so the map stays current
without re-scanning every stored activity.

```
POST /api/activities ──► heatmap-events ──► heatmap_stream.py ──► heatmap_cells
   save activity              (topic)         claim -> load route     ($inc counters)
                                              -> H3 (res 10) -> upsert
activities.routeGeoJSON.coordinates (read by activityId inside foreachBatch)
```

```powershell
python -m pip install -r spark/requirements.txt   # also installs pymongo + h3

# live: consumes heatmap-events until stopped (Ctrl+C)
spark-submit --packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 `
    spark/heatmap_stream.py

# drain what is retained and exit (testing)
spark-submit --packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 `
    spark/heatmap_stream.py --once --starting-offsets earliest
```

`spark/heatmap_job.py` is the **full rebuild / backfill**: it reads all
`activities` with the MongoDB connector and overwrites `heatmap_cells`,
`heatmap_cell_users` and `heatmap_processed_activities` from history.

```powershell
spark-submit --packages org.mongodb.spark:mongo-spark-connector_2.13:11.2.0 `
    spark/heatmap_job.py
```

Run it once after deploying the stream (it seeds the per-runner ledger and the
claims from existing runs), or after changing the resolution.

Each cell is `{ h3_index, point_count, user_count, center_lat, center_lng }`,
served to the app by `GET /api/heatmap` (busiest 5000 cells, centres only).

| Flag (`heatmap_stream.py`) | Default | Purpose |
| --- | --- | --- |
| `--topic` | `heatmap-events` | Kafka topic to consume |
| `--checkpoint` | `./checkpoint/heatmap_stream` | Structured Streaming checkpoint |
| `--trigger` | `5 seconds` | micro-batch interval |
| `--max-offsets-per-trigger` | `1000` | cap on messages per micro-batch (bounds latency under a burst) |
| `--resolution` | `10` | H3 resolution (~66 m per hexagon) — same default as the batch job |
| `--starting-offsets` | `latest` | `earliest` replays retained events (claims make it safe) |
| `--once` | — | drain the retained messages and exit |
| `--db` | project DB | database to read/write |

| Flag (`heatmap_job.py`) | Default | Purpose |
| --- | --- | --- |
| `--resolution` | `10` | H3 resolution (~66 m per hexagon). This is what decides whether the map reads as smooth routes or as isolated dots — 8 is too coarse for the soft-cloud rendering |
| `--database` | project DB | database to read/write |
| `--read-uri` / `--write-uri` | derived | full `mongodb://host/db.collection` overrides |

**k-anonymity is the privacy control.** A hexagon is served only when at least
three distinct runners passed through it, so no cell can reveal one person's
route. The floor is enforced by `GET /api/heatmap` at read time
(`user_count >= 3`): both jobs store *every* cell they see, because a cell below
the floor still needs to accumulate points until another runner passes through.
`user_count` is exact — the stream keeps a unique `(h3_index, user_id)` row per
cell in `heatmap_cell_users`, so a runner counts once however many runs they add.

**Scaling.** A micro-batch only touches the runs named by the messages it reads
(O(new runs), not O(history)), the stream is keyed by `userId` across the topic's
6 partitions, and cell updates are atomic `$inc` upserts — so more concurrent
runners add throughput instead of slowing the map down. `heatmap-events` carries
ids only; the track is fetched from MongoDB in one `$in` query per micro-batch.

**Idempotency.** Kafka delivers at least once and Spark replays a micro-batch
after a crash, so each run is claimed in `heatmap_processed_activities` (unique
`activityId`) before any cell is touched: a replay finds the claim and skips,
never double-counting. The stream re-applies the anti-cheat pace rules, so a
forged message cannot put an impossible track on the map.

**`mode("overwrite")` drops a collection**, taking its indexes with it, so the
rebuild recreates them (`h3_index` unique, `point_count`, `(h3_index, user_id)`
unique, `activityId` unique) after every write; the stream ensures the same
indexes when it starts.

Only `completed` activities are counted by the rebuild — a `rejected` run is an
anti-cheat failure and would poison the map — but documents with no `status` at
all are still included, so a missing backfill does not silently produce an empty
map.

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
| `npm run processor` | Run the dev run-processor (`run-events` → points → `run-processed`) |
| `npm run seed` | Demo partner, runner and product catalogue |
| `node scripts/seed-user-data.js <email> <password>` | Fill one runner with demo runs, feed activity, club and event |
| `node scripts/seed-heatmap-data.js` | Create 12 dummy runners across 4 German cities (Berlin, Hamburg, Munich, Cologne) who follow each other and share loops, so the heatmap passes its 3-runner privacy filter (`--clean` removes the runs) |
| `node scripts/check-redemption-flow.js` | End-to-end check: idempotent replay, stock limits, concurrency, ledger chain |
| `node scripts/migrate-legacy-points.js` | One-off: legacy `User.points` → `PointLedger` |
| `node scripts/backfill-redemptions.js` | One-off: voucher codes + idempotency keys on old redemptions |
| `node scripts/backfill-ledger-chain.js` | One-off: hash existing ledger rows |
| `node scripts/backfill-org-owners.js` | One-off: make each club's creator its `owner` |
| `node scripts/backfill-activity-status.js` | One-off: write `status`/`earnedPoints` onto runs that predate async processing |
| `node scripts/run-processor.js` | Dev stand-in for the PySpark job: `run-events` → points → `run-processed` |

Streaming (from the repository root):

| Command | Purpose |
| --- | --- |
| `docker compose up -d` | Start Kafka, create topics, serve the UI on :8090 |
| `python scripts/kafka-smoke-test.py` | Read `run-events` with PySpark Structured Streaming and print aggregates (needs the `PYSPARK_SUBMIT_ARGS` line from the Kafka section) |
| `spark-submit --packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 spark/run_processor.py` | The run processor: `run-events` → anti-cheat + points → MongoDB |
| `... spark/run_processor.py --once` | Same job, drained once and exiting (testing) |
| `spark-submit --packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 spark/heatmap_stream.py` | Streaming heatmap: `heatmap-events` → H3 cells incrementally (idempotent) |
| `spark-submit --packages org.mongodb.spark:mongo-spark-connector_2.13:11.2.0 spark/heatmap_job.py` | Full rebuild: GPS history → `heatmap_cells` + `heatmap_cell_users` + processed claims |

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
| Activities | `POST /api/activities` (202, queued for processing), `GET /api/activities/:id/status` (poll a queued run), `GET /api/activities/recent`, `GET /api/activities/:id`, `GET /api/activities/:id/route`, `POST /api/activities/:id/react`, `GET|POST /api/activities/:id/comments`, `DELETE /api/comments/:id` |
| Feed | `GET /api/feed?page=1&limit=10&filter=following\|global` (default `following`: people you follow + your own runs) |
| Heatmap | `GET /api/heatmap?limit=5000` — H3 hexagons maintained by `spark/heatmap_stream.py` (and `spark/heatmap_job.py` on rebuild), busiest first, capped at 5000 cells, only cells with ≥ 3 distinct runners; returns `{ cells, limit, total, truncated }` |
| Chat | `PUT /api/users/me/chat-key`, `POST /api/chats` (direct), `POST /api/chats/group`, `POST /api/chats/organization` (owner/manager), `GET /api/chats`, `GET /api/chats/contacts` (mutual follows), `GET /api/chats/organizations`, `GET /api/chats/:chatId`, `GET\|POST /api/chats/:chatId/messages` (direct + group, plain text; legacy envelope accepted) |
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

Triggers wired today: a comment on your run, an event badge from an organizer scan, a
voucher from a successful redemption, and a new chat message (with a text preview;
tapping the push opens the chat).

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
docker-compose.yml     Kafka 4.4 (KRaft) + topic init + kafka-ui
spark/                 run_processor.py (streaming -> MongoDB),
                       heatmap_stream.py (streaming -> incremental H3 cells),
                       heatmap_job.py (batch -> full heatmap rebuild)
scripts/               kafka-smoke-test.py (PySpark <-> Kafka check)

backend/
  server.js            express app, route mounting, /health
  middleware/auth.js   requireAuth + requireRole (JWT, ban enforcement)
  models/              User, Activity, PointLedger, SprintQuota, Product, Redemption,
                       Organization, OrganizationMember, Event, EventParticipant,
                       Reaction, Comment, Badge, UserBadge, Chat, Message,
                       Notification
  routes/              auth, users, activities, products, redemptions,
                       organizations, events, feed, comments, ledger,
                       organizer, admin, chats, notifications, uploads
  socket.js            Socket.io server + userId -> sockets registry
  utils/hashChain.js   generateHash, addLedgerEntry, verifyLedgerChain + write lock
  utils/antiCheat.js   validateRun: distance-tiered pace floor + invalid-data guard
                       (no distance cap; < 1 km derives as sprint)
  utils/kafka.js       the only Kafka entry point: producer, sendRunEvent,
                       sendHeatmapEvent, publishProcessedRun, createConsumer
  utils/runProcessing.js  computeRunVerdict (pure) + applyRunVerdict (idempotent) +
                       markRunFailed
  utils/runConsumer.js in-API consumer of run-processed
  utils/weekStats.js   Monday-based current-week totals (dashboard goal ring)
  utils/ledger.js      getBalance / getBalances
  utils/badges.js      default badge catalogue helper (Event Participant)
  utils/firebase.js    lazy firebase-admin init + FCM send (no-op when unconfigured)
  utils/notifications.js  persist -> socket -> push
  utils/r2Client.js    Cloudflare R2 client + presigned PUT URLs
  utils/storage.js     upload targets + deletion (R2, or local disk fallback)
  uploads/             local-fallback images (gitignored)
  scripts/             seeds, one-off migrations, redemption/ledger check,
                       run-processor.js (dev stand-in for the Spark job)

frontend/
  src/app/             Expo Router routes (every file is a screen)
    (auth)/            login, register
    (app)/(tabs)/      dashboard, feed, chats, settings
    onboarding.tsx     health-profile step before the dashboard
    (app)/             redeem, clubs, events, activities, comments, track-run,
                       log-run, redemptions, achievements, heatmap, my-qr, scanner,
                       notifications, profile/[id], profile/edit,
                       profile/connections, chats/new (friends, groups, club
                       rooms), chats/[chatId], messages/index
                       (inbox for roles without the tab bar), admin, third-party
  src/components/      AuthShell, AlertModal, GlassCard, AppTabBar, BrandSplash,
                       RouteMap, EventMap, HeatmapMap, ChatListScreen, AddByQr,
                       QrScannerPanel, animations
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
- **Maps use `react-native-maps` (Google Maps on Android).** The route, event
  pin and heatmap components need a Google Maps API key — set
  `GOOGLE_MAPS_API_KEY` at build time (see `workspace.md`), otherwise every map
  renders blank. The browser build uses SVG previews instead.
- **Role entry points**: `runner → /(tabs)`, `third_party → /third-party-home`,
  `admin → /admin-home`, enforced by `Stack.Protected` plus guards in each layout.
- **Runs are processed asynchronously.** `POST /api/activities` answers 202 and
  the ledger write happens in the `run-processed` consumer, so a slow hash-chain
  write cannot stall the app. The pace check stays in the request because it is
  pure and drives an immediate "Anti-Cheat Triggered" modal.
- **The heatmap is maintained incrementally from Kafka.** Each accepted run lands
  on `heatmap-events`; `spark/heatmap_stream.py` claims the run (idempotent),
  loads its track from MongoDB and `$inc`s H3 cell counters, so the map costs
  O(new runs) instead of re-exploding all history. `spark/heatmap_job.py` remains
  the full rebuild. The k-anonymity floor (`user_count >= 3`) is applied by
  `GET /api/heatmap`, so sub-threshold cells can accumulate without being exposed.
- **The heatmap is a soft density cloud, not a raster heatmap.** It draws one
  translucent, radially-faded disc per cell and lets the overlaps accumulate, so
  the popular routes read as smooth glowing bands. react-native-maps' `<Heatmap>`
  was rejected: it is a Google-SDK raster whose blur radius is measured in screen
  pixels, so zooming inflates each blob into a flat block. Geographic `Circle`s
  scale in metres instead, staying smooth at any zoom. Disc size is a multiple of
  the *median gap between cells*, measured from the data — a fixed size merges an
  entire neighbourhood into one blob in a dense city. The same code path renders
  on iOS, Android and web.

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
- `POST /api/activities` now returns before the run is settled, so the awarded
  points are only visible after the processor has run. Without a processor
  running the row stays `pending`; `KAFKA_ENABLED=false` avoids that by settling
  inline.
- `scripts/run-processor.js` and the PySpark job are alternates, not a cluster;
  running both splits the partitions between them.
- Runs settled by `spark/run_processor.py` do not raise a push notification —
  the Spark job writes the final state itself, so the API's `run-processed`
  consumer never sees them. Polling `GET /api/activities/:id/status` still
  returns the result.
- The ledger's per-user write lock is in-process, so a single API instance is
  assumed; horizontal scaling would need a shared lock.
- Redemptions require a replica set (Atlas); a standalone MongoDB returns `503`.
