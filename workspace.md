# Running-for-Earning — Workspace Notes

Distilled record of the project's decisions and current state. Raw chat exports are
ignored by git; this file is the human-readable summary.

Last verified: 2026-12-03.

---

## 1. What this is

A running tracker with gamified rewards.

- **Backend** — Express 5 + Mongoose 9 REST API (JavaScript, CommonJS).
- **Frontend** — Expo SDK 58 / React Native 0.88 app using Expo Router, TypeScript.

Runners log runs, earn points, and redeem them for products created by third-party partners.

---

## 2. Layout

```
documents/                      erd.md (Mermaid ERD) + erd.dbml (dbdiagram.io)
docker-compose.yml              Kafka 4.4 KRaft + topic init + kafka-ui
spark/run_processor.py          Structured Streaming: run-events -> points -> MongoDB
spark/heatmap_stream.py         Structured Streaming: heatmap-events -> incremental H3 cells
spark/heatmap_job.py            Batch rebuild: GPS history -> H3 cells + users + claims
scripts/kafka-smoke-test.py     PySpark <-> Kafka read check
backend/
  server.js                     express app, route mounting, /health
  middleware/auth.js            requireAuth + requireRole (JWT)
  models/                       User, Activity, SprintQuota, Product, Redemption, Organization,
                                OrganizationMember, Event, EventParticipant, Reaction, Comment,
                                PointLedger, Badge, UserBadge, Chat, Message, Notification
  routes/                       auth, users, activities, products, redemptions, organizations, events,
                                feed, comments, ledger, organizer, admin, chats, notifications, uploads
  scripts/seed-products.js      demo partner + runner + product catalogue
  scripts/seed-user-data.js     fills one account with runs, routes, splits,
                                reactions, comments, a club and an event
  scripts/migrate-legacy-points.js  one-off: legacy User.points → PointLedger
  scripts/backfill-redemptions.js   one-off: vouchers + idempotency for old rows
  scripts/backfill-ledger-chain.js  one-off: hash prevHash/currentHash onto old rows
  scripts/backfill-org-owners.js     one-off: make each club creator its owner
  scripts/backfill-activity-status.js one-off: status/earnedPoints on pre-async runs
  scripts/run-processor.js      dev stand-in for the Spark job: run-events -> points
                                -> run-processed (no database access at all)
  utils/kafka.js                the only module that talks to Kafka: producer,
                                sendRunEvent, sendHeatmapEvent, publishProcessedRun,
                                createConsumer
  utils/runProcessing.js        computeRunVerdict (pure: sprint flat 5 / run 20 per km)
                                + applyRunVerdict (DB, idempotent, sprint daily cap)
                                + markRunFailed
  utils/runConsumer.js          in-API consumer of run-processed
  scripts/check-redemption-flow.js  redemption + hash-chain E2E check (dev server)
  utils/ledger.js               getBalance / getBalances (+ re-exports addLedgerEntry)
  utils/antiCheat.js            distance-tiered pace validation; derives run/sprint
  utils/weekStats.js            startOfIsoWeek + current-week totals for the dashboard
  utils/hashChain.js            generateHash, addLedgerEntry, verifyLedgerChain,
                                per-user write lock
  utils/r2Client.js             Cloudflare R2 S3 client + presigned PUT URLs
  utils/storage.js              uploads: R2 presign + local-disk fallback, delete
  utils/firebase.js             lazy firebase-admin init + sendPushNotification (FCM)
  utils/notifications.js        sendNotification: persist -> socket -> push
  socket.js                     Socket.io server, userId -> sockets registry
  uploads/                      local-fallback images (gitignored, R2 mode unused)
  init.cors.json                CORS rule to apply to the R2 bucket
frontend/
  src/app/                      Expo Router screens (every file is a route)
    _layout.tsx                 Theme > I18n > Auth providers, Stack.Protected
    (auth)/                     login, register
    (app)/_layout.tsx           authenticated Stack + role screens
    (app)/(tabs)/               index (dashboard), feed, chats, settings
    (app)/log-run.tsx           modal form (Run/Sprint toggle; sprint uses m + s);
                                closes immediately, hands the run to
                                RunStatusProvider for background validation
    (app)/redeem.tsx            reward catalogue (stack page, linked from Settings)
    (app)/redemptions.tsx       redemption history
    (app)/clubs/                index (discovery), new (create), [id]/index (detail), [id]/requests (approve/reject)
    (app)/events/                index (discovery), new (create), my (my registrations), [id]/index (detail)
    (app)/comments/[id].tsx      feed comments (modal)
    (app)/track-run.tsx          live GPS tracking (full-screen map page)
    (app)/activities/[id].tsx    activity detail with map + splits; sprint shows
                                metres, seconds, speed and stored points
    (app)/achievements.tsx       earned badge grid (pull to refresh, empty state)
    (app)/heatmap.tsx            GPS heatmap: full-screen map, legend, refresh
    (app)/profile/[id].tsx       public/own profile: bio, follow, stats, health, badges
    (app)/profile/edit.tsx       edit bio, avatar URL and health profile
    (app)/profile/connections.tsx followers/following lists (?userId=&type=)
    (app)/my-qr.tsx              modal with the runner's QR code (encodes the user id)
    (app)/scanner.tsx            organizer QR scanner + manual id fallback
    (app)/notifications.tsx      notification inbox (unread styling, mark read / mark all)
    (app)/chats/new.tsx          start a chat: add by QR / user id (AddByQr),
                                 friends, new group, club rooms
    (app)/chats/[chatId].tsx     E2EE chat room, direct or group (optimistic send, 5s polling)
  src/context/NotificationContext.tsx
                               inbox state + Socket.io subscription + push listener
  src/lib/socket.ts            Socket.io client (JWT authenticate, reconnect, auth errors)
  src/lib/pushNotifications.ts Expo push token registration (no-op on web/simulator)
  onboarding.tsx                health-profile step shown before the dashboard
    (app)/admin-home.tsx        admin dashboard: 7-day trend, attention list, metric
                                groups, quick actions, recent streams
    (app)/admin/users.tsx        user management (search, filters, role, ban, delete)
    (app)/third-party-home.tsx  product management
  src/services/api.ts           single API surface (base URL + typed fetchers)
  components/AuthShell.tsx      gradient header, Field (with show/hide + inline error),
                               PrimaryButton, FormBanner, FooterLink — shared by auth screens
  components/BrandSplash.tsx    branded splash while the stored session is restored
  components/AlertModal.tsx     themed blocking alert (tone + icon + one dismiss button)
  components/GlassCard.tsx      frosted surface (gradient sheen + hairline, light-only shadow)
  components/AppTabBar.tsx      custom floating tab bar + built-in log-run action
  assets/                       bolt icon, light/dark splash marks, favicon, adaptive icon (app.json)
  src/lib/                      auth context, storage, theme palette, formatters,
                                validation, geo, location, e2ee (chat keys,
                                encrypt/decrypt, safety number)
  src/context/ThemeContext.tsx  dark/light mode
  src/i18n/                     provider + en.json / de.json
```

---

## 3. Running it

### Backend

```powershell
cd backend
npm install
# requires backend/.env (see section 4)
npm run seed        # optional: demo partner, runner and products
node server.js      # or: npm start  -> http://localhost:5000
```

Health check: `GET /health` → `{ "status": "ok", "db": "connected" }`.

With the server running against a dev database, `node scripts/check-redemption-flow.js`
exercises the redemption path (idempotent replay, last-unit stock, 5-way
concurrency, same-key concurrency, ledger consistency) and cleans up after
itself.

### Frontend

```powershell
cd frontend
npm install
npx expo start --web     # browser on http://localhost:8081
npx expo start           # device / emulator via Expo Go
```

Quality gates (both must pass before a task is done):

```powershell
npx tsc --noEmit
npx expo lint
```

Before any native/EAS build, also run `npx expo-doctor` — it is the only check
that catches native packages drifting from what the installed SDK expects, and a
JS/native version mismatch is the classic "fine in dev, crashes in production".

### Android native config that a web-only workflow hides

Three things only break on a device, so they never show up in `expo start --web`
or in the type checker:

| Requirement | Why it bites |
| --- | --- |
| Maps library (`react-native-maps`) + Google Maps API key | On Android `MapView` **is** the Google Maps SDK, so the build needs a real key in the manifest or every map renders blank. See *Maps: react-native-maps + Google Maps key* below. |
| Crypto polyfill (`src/lib/cryptoPolyfill.ts`) | tweetnacl resolves its PRNG **once at module load** (`var crypto = self.crypto; if (crypto && crypto.getRandomValues) … else throw 'no PRNG'`). React Native defines `self` but no `crypto`, so every `nacl.randomBytes()` throws on a device while working perfectly in a browser. The polyfill must be imported *before* `tweetnacl` — it is the first line of `lib/e2ee.ts`. |
| `expo-system-ui` | `"userInterfaceStyle": "automatic"` is silently ignored on Android without it, so the app stops following the system light/dark setting. Prebuild warns about this. |

**A stale `frontend/android/` is worse than none.** It is gitignored and generated
by prebuild, so EAS always regenerates it — but a *local* dev build compiles
whatever is on disk. A native folder created before a config change keeps the old
manifest and old native versions, and produces exactly the symptoms a config fix
is supposed to cure. After changing `app.json`, run:

```powershell
npx expo prebuild --clean -p android
```

and confirm the result rather than assuming — e.g. that the manifest contains the
`com.google.android.geo.API_KEY` meta-data with the key you expect.

### Reaching the API from a release build (Tailscale / LAN)

The app resolves its API origin in `services/api.ts`:

```
EXPO_PUBLIC_API_URL  →  ?  window.location  →  expoConfig.hostUri (dev only)  →  LAN_IP_FALLBACK
```

`hostUri` **only exists while a dev server is running**, so a release build always
lands on the hardcoded `LAN_IP_FALLBACK` (currently the Tailscale address
`100.113.198.65`). That is fine — but `EXPO_PUBLIC_*` values are **inlined at
build time**, so setting the variable in your shell after building does nothing.
For a pinned origin, set it where the build runs, e.g. `env` in the EAS profile.

The reason a release build then *still* fails to connect while the dev build
works is **cleartext HTTP**:

| Build | `android:usesCleartextTraffic` | `http://100.x.y.z:5000` |
| --- | --- | --- |
| debug | `true` (Expo's debug manifest) | allowed |
| release | absent → defaults to **false** (targetSdk ≥ 28) | **blocked** |

Android ≥ 9 rejects plain HTTP with
`CLEARTEXT communication to 100.113.198.65 not permitted by network security
policy`, which surfaces in JS as the generic "Network request failed".

Two fixes, in order of preference:

1. **Serve the API over HTTPS on the tailnet** — `tailscale serve --bg 5000`
   gives a real certificate on `https://<machine>.<tailnet>.ts.net`, then build
   with `EXPO_PUBLIC_API_URL` set to it. No cleartext exemption needed, and it
   keeps working from any network on the tailnet.
2. **Opt in to cleartext** for a private build (what is configured today):

   ```json
   ["expo-build-properties", { "android": { "usesCleartextTraffic": true } }]
   ```

Even with that, the device must have Tailscale connected, the backend must be
listening on all interfaces (Express's default), and Windows Firewall must allow
inbound TCP 5000 — including on the Tailscale adapter.

### Maps: react-native-maps + Google Maps key (Android)

The three map surfaces — `RouteMap.tsx` (routes, live tracking), `EventMap.tsx`
(event pin) and `HeatmapMap.tsx` (translucent `Circle` discs per H3 cell) — use
**`react-native-maps`**. On Android its `MapView` *is* the Google Maps SDK, so a
build needs a Google Maps API key with **Maps SDK for Android** enabled.

The key is wired through `android.config.googleMaps.apiKey`:

- `app.json` carries the placeholder `REPLACE_WITH_YOUR_ANDROID_MAPS_API_KEY`;
  `react-native-maps`' built-in Expo plugin turns that field into the manifest's
  `com.google.android.geo.API_KEY` meta-data during prebuild.
- `app.config.js` layers `GOOGLE_MAPS_API_KEY` from the environment over it, so
  the real key never has to be committed. For an EAS build, set it where the
  build runs (`eas env:create` or the profile's `env` block); locally put it in
  `frontend/.env` or set `$env:GOOGLE_MAPS_API_KEY`.

A placeholder or invalid key does **not** fail the build — it makes every map
render blank, which is the symptom to look for. Confirm the key reached the
binary:

```powershell
Select-String -Path frontend\android\app\src\main\AndroidManifest.xml -Pattern geo.API_KEY
```

**Restrict the key to the EAS signing certificate, not your debug SHA-1.** In
Google Cloud the Android key restriction wants the package
`com.prabesh.runningforearning` plus the SHA-1 of the keystore that signs the
installed build (`eas credentials` → *Android* → production keystore). A key
restricted to the local debug SHA-1 works for `expo run:android` and rejects
every production APK.

`react-native-maps` is a native module: after any map-related change the app must
be rebuilt (dev client or EAS), and a JS reload cannot pick it up. A binary built
before a native dependency change fails at import time with errors such as
`Cannot find native module 'ExpoCrypto'` or
`TurboModuleRegistry.getEnforcing(...): '…' could not be found` — that means the
**installed APK is older than the JS bundle**. Uninstall it and install the new
build; the browser build is unaffected because it uses the `*.web.tsx` SVG
previews instead of `react-native-maps`.

### `Cannot find native module 'X'` — Expo Go, or a binary older than the JS

Symptom in the Metro log:

```
ERROR  [Error: Cannot find native module 'ExpoCrypto']
        ... expo-crypto/build/ExpoCrypto.js:2
ERROR  [Error: Cannot find native module 'ExpoApplication']
        ... expo-notifications/build/getExpoPushTokenAsync.js:2
WARN   Route "./(app)/_layout.tsx" is missing the required default export.
ERROR  [TypeError: Cannot read property 'ErrorBoundary' of undefined]
        ... expo-router/build/useScreens.js:181
```

The `Route … is missing the required default export` lines and the `ErrorBoundary`
crash are only the cascade: expo-router catches the import error, gets no default
export, then trips over the missing route object. The real error is the first
`Cannot find native module` line — a native module the JS needs is not in the
running binary. Two situations produce it:

1. **Running in Expo Go.** Look a few lines up for
   `[expo-notifications] Push notifications (remote notifications) are unavailable
   in Expo Go on Android since SDK 53` / `` `expo-notifications` functionality is
   not fully supported in Expo Go ``. Those warnings are only emitted when the
   native `ExpoGo` module exists (`isRunningInExpoGo()`), so they prove the app is
   running in Expo Go, which ships a fixed set of native modules and cannot run
   everything this app needs.
2. **A binary older than the JS bundle** — a development client or APK built
   before a native package was added (e.g. `expo-crypto`, added for the tweetnacl
   polyfill).

The fix for both is the same: a fresh native build.

```powershell
cd frontend
npx eas-cli@latest build --profile development --platform android   # dev client
# install the APK on the phone (uninstall an older build first), then
npx expo start --dev-client
```

`src/lib/notifications.ts` and `src/lib/cryptoPolyfill.ts` resolve
`expo-notifications` and `expo-crypto` lazily inside `try/catch`, so a missing
module degrades the feature instead of white-screening the app: push simply
reports `unsupported` and encrypted chat is the only thing that fails (with a
"No secure random number generator" error) when randomness is actually requested.

### Release builds crash on launch: R8 vs WorkManager

Symptom: the **release** APK closes instantly (no UI, no JS error), while the dev
build runs fine. Logcat shows:

```
FATAL EXCEPTION: main
  Unable to get provider androidx.startup.InitializationProvider:
  Failed to create an instance of class androidx.work.impl.WorkDatabase
    at androidx.work.WorkManagerInitializer.b(...)
```

Cause: Expo's Android template ships `android.enableMinifyInReleaseBuilds=true`,
so R8 minifies release builds. `WorkManagerInitializer` instantiates Room's
generated `WorkDatabase_Impl` **reflectively by name**, and R8 renames/strips it —
hence "failed to create an instance". Debug is never minified, which is why the
app appears healthy in development. The `r8-map-id-…` frames in the stack are the
tell that minification was applied.

Fix, in `app.json` via `expo-build-properties` (never by editing `android/`, which
prebuild overwrites):

```json
["expo-build-properties", {
  "android": {
    "enableMinifyInReleaseBuilds": false,
    "extraProguardRules": "-keep class androidx.work.** { *; }\n-keep class * extends androidx.room.RoomDatabase { *; }"
  }
}]
```

Minification is off because that makes release behave exactly like the debug build
that is known to work; the keep rules are there so minification can be re-enabled
later without reintroducing the crash. Verified that both
`android.enableMinifyInReleaseBuilds=false` and the keep rules land in the
generated project after `prebuild`.

### Kafka (streaming pipeline)

Docker Desktop, from the repository root:

```powershell
docker compose up -d     # broker + topic init + kafka-ui
docker compose ps        # rfe-kafka "healthy", rfe-kafka-init "Exited (0)"
```

Single-node **KRaft** (no ZooKeeper), `apache/kafka:4.4.0`. Three services:

- `kafka` — broker on `localhost:9092`, data in the named volume `kafka-data`
- `kafka-init` — one-shot, creates `run-events` / `run-processed` /
  `redemption-events` / `notification-events` (3 partitions, RF 1) and
  `heatmap-events` (6 partitions — the heatmap stream does more work per message),
  with `--if-not-exists`, then exits
- `kafka-ui` — browser on **http://localhost:8090**

**Two listeners, deliberately.** `PLAINTEXT://:9092` advertises
`localhost:9092` (host: Express, PySpark) and `INTERNAL://:29092` advertises
`kafka:29092` (containers: init, UI). A broker advertises one hostname per
listener, so a container told `kafka:9092` would be redirected to
`localhost:9092` — itself. This removes the usual `host.docker.internal`
workaround.

Verifying the Spark side needs the connector, which PySpark does **not** bundle:

```powershell
set PYSPARK_SUBMIT_ARGS=--packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 pyspark-shell
python scripts/kafka-smoke-test.py
```

`--packages` caches 32 jars under `%USERPROFILE%\.ivy2.5.2` on the first run, so
later runs work offline. Without it Spark raises
`KAFKA_DATA_SOURCE_NOT_ENABLED` — the script detects that and prints the fix.
`docker compose down` keeps topics; `down -v` wipes them.

### Async run pipeline

`POST /api/activities` no longer computes points. It stores the run as
`pending`, publishes to Kafka and answers **202** immediately; the ledger write
and the hash chain happen out of band.

```
POST /api/activities
  validate + anti-cheat (sync, pure)      -> 400 if impossible
  Activity.create({ status: 'pending' })
  sendRunEvent -> run-events
  sendHeatmapEvent -> heatmap-events       (best effort: log only on failure)
  -> 202 { activityId, status: 'pending', processing: 'async' }

run-events -> scripts/run-processor.js (or the PySpark job)
  computeRunVerdict: anti-cheat again + flat 5 for sprint (< 1 km)
                     else Math.floor(distanceKm * 20)
  publishProcessedRun -> run-processed

run-processed -> utils/runConsumer.js (inside the API)
  applyRunVerdict: claim, sprint daily-cap check, addLedgerEntry, stats $inc,
                   notification, final status

heatmap-events -> spark/heatmap_stream.py       (see GPS heatmap below)
```

```powershell
docker compose up -d                 # broker + topics
cd backend
npm start                            # API: producer + run-processed consumer
npm run processor                    # separate terminal
```

**Why the anti-cheat check stays synchronous.** It is a pure function with no
I/O, and it is what lets the client show *"Anti-Cheat Triggered"* in a modal on
the spot. `computeRunVerdict` re-applies it anyway, because a message can be
injected straight onto `run-events`.

**Idempotency.** Kafka delivers at least once, and a redelivery that re-ran the
award would append a second ledger entry. `applyRunVerdict` claims the row with
`findOneAndUpdate({ _id, status: 'pending' }, { $set: { status: 'processing' } })`
— the state check lives in the *filter*, so exactly one delivery matches. Every
other delivery finds nothing, returns `duplicate: true` and logs
`already completed — skipped`. (`processing` exists only for that claim.)

**Statuses.** `pending -> processing -> completed`, or `rejected` (anti-cheat) /
`failed` (worker or broker gave up). The schema default is `completed`, which is
what keeps runs created before the change visible without a migration;
`scripts/backfill-activity-status.js` writes the fields explicitly for anything
that skipped it.

**`KAFKA_ENABLED=false`** in `backend/.env` processes runs inline inside the
request. Same 202 body, same fields, `processing: 'inline'` — the app works with
no Docker running.

**Broker down** — `sendRunEvent` throws, the row is closed out as `failed`
(it was already stored and can never be processed) and the client gets
`503 { code: 'kafka_unavailable', activityId }`.

**Startup is bound, not blocking.** `server.js` calls `initKafkaProducer()`
before `server.listen()`, but only waits up to `KAFKA_STARTUP_DEADLINE_MS` (8 s).
kafkajs retries with exponential backoff, so an absent broker otherwise costs
~64 s of backoff and `npm start` looks hung (measured: 63.8 s unbounded vs 11.6 s
bounded, of which ~3 s is the Mongo connect). Past the deadline the port opens and
the connection keeps retrying in the background; `sendRunEvent` calls
`initKafkaProducer()` again on every publish, and the `run-processed` consumer is
started whenever that background attempt finally succeeds. With
`KAFKA_ENABLED=false` the boot is ~3 s and no connection is attempted at all.

### Async run UI (log → poll → verdict)

The app never waits on the pipeline. `(app)/log-run` POSTs, then closes **at
once** — there is nothing it could usefully show while a worker decides, and the
run's row already appears in the list with a `Pending` badge.

Tracking therefore lives above both screens, in
`src/context/RunStatusContext.tsx` (mounted in `(app)/_layout`):

- `trackRun(activityId)` registers the run; the provider polls
  `GET /api/activities/:id/status` every 3 s, for at most **10 attempts (30 s)**.
  Verified: an always-pending run produces exactly 10 requests and then stops.
- On a final status it removes the run from the queue, pushes the outcome and
  bumps `revision`. The dashboard watches `revision` and refetches quietly — the
  run can settle while the user is already looking at the screen, so refetching
  on focus alone would miss it.
- Outcomes are a **queue**, not a single slot, so two runs submitted back to back
  cannot swallow each other's alert.
- The dashboard shows a `Validating run…` banner while anything is queued, then
  an `AlertModal`: success with the earned points, or the backend's
  `rejectionReason` verbatim for a rejection.
- `Activity.status` maps to a badge: `completed` → green *Approved*,
  `pending`/`processing` → amber *Pending*, `rejected`/`failed` → red *Rejected*.
  A run with no `status` (pre-async) shows no badge at all.
  Badge colours come from `success`/`warning` tokens added to `lib/theme.ts`, not
  ad-hoc hexes.

The 3 s/30 s numbers are deliberate: the processor normally settles in well under
3 s, so the first poll usually resolves it; 30 s is the ceiling that stops a run
whose broker never answered from being polled for ever.

**One processor at a time.** `run-processor.js` and the PySpark job both consume
`run-events`; run one or the other, otherwise whichever is faster wins the claim
on a given run.

### PySpark processor (direct Mongo writes)

`spark/run_processor.py` is the same job as a Structured Streaming application,
and it persists instead of publishing. It is the "real" processor the Node one
stands in for.

```
readStream.format("kafka") -> from_json -> anti-cheat + points -> foreachBatch -> MongoDB
```

```powershell
python -m pip install -r spark/requirements.txt
spark-submit --packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 `
    spark/run_processor.py            # add --once to drain and exit
```

Three things differ from the spec as written, all of them forced by this schema:

| Spec | Reality | Why |
| --- | --- | --- |
| `spark-sql-kafka-0-10_2.12:3.5.0` | `_2.13:4.3.0` | Spark 4.3 runs Scala 2.13; `_2.12` jars are Spark 3.x and fail to load |
| `point_ledger` collection | `pointledgers` | Mongoose pluralises `PointLedger`; there is no `point_ledger` |
| plain `append` of ledger rows | pymongo `insert_one` with the hash chain | `currentHash` is `unique` and `verifyLedgerChain()` recomputes every hash, so a row written without `prevHash`/`currentHash` both fails the index and reads as tampering |

**Points are paid once.** Each row is claimed with
`find_one_and_update({_id, status: 'pending'}, {$set: {status: 'processing'}})`
before anything is written — the same guard as `applyRunVerdict`. A replayed
event therefore finds nothing to claim and is logged as skipped.

**Anti-cheat runs in the engine**, as DataFrame columns, not a Python loop:
`durationMinutes / distanceKm` is compared against a **distance-tiered floor**
(same `PACE_TIERS` as `antiCheat.js`: 1.55 min/km at ≤ 200 m up to 2.8 for > 5 km)
→ `Pace is physically impossible`; a non-positive or null distance/duration →
`Invalid data`. Approved activities earn a flat `5` when `< 1 km` (sprint) and
`floor(distanceKm * 20)` otherwise (run); sprints are capped at 5 per UTC day via
the `sprint_quotas` collection, mirrored from Node's `applyRunVerdict`. The
`when(distanceKm > 0 …)` guard is load-bearing: Spark 4 enables ANSI mode by
default, so an unguarded division by zero raises `DIVIDE_BY_ZERO`.

**The hash recipe is duplicated in Python on purpose.** `hashChain.js` hashes
`{userId, delta, reason, prevHash, timestamp}` with sorted keys, no whitespace,
`timestamp` in epoch **milliseconds as an integer**. The Python side produces
byte-identical digests (checked against three Node fixtures), so a chain can mix
rows written by the API and by Spark and still verify.

**Statuses** follow the same lifecycle (`pending → processing → completed` /
`rejected` / `failed`); a row that throws is closed out as `failed` rather than
left stuck in `processing`.

**No push notification.** The Spark job finalises the row itself, so the API's
`run-processed` consumer never fires. The client still picks the result up by
polling `GET /api/activities/:id/status`. Publishing to `run-processed` from
Spark would need a Kafka client in Python and a notify-only path in the consumer.

### GPS heatmap (H3): streaming + batch rebuild

The heatmap is maintained **incrementally from Kafka**. `POST /api/activities`
publishes a small `heatmap-events` message for every accepted run;
`spark/heatmap_stream.py` consumes it and folds that run's GPS track into H3
cells. `spark/heatmap_job.py` remains the full rebuild / backfill from
`activities`.

```
POST /api/activities
  ├─ run-events        → processor (points, status)
  └─ heatmap-events    → heatmap_stream.py
                           claim activityId  (heatmap_processed_activities, unique)
                           load routeGeoJSON (activities, one $in per micro-batch)
                           explode → H3 res 10 → point_count per cell
                           upsert (h3_index, user_id) (heatmap_cell_users, unique)
                           $inc point_count / user_count on heatmap_cells
```

```powershell
python -m pip install -r spark/requirements.txt      # pymongo + h3

# live stream (Ctrl+C to stop)
spark-submit --packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 `
    spark/heatmap_stream.py

# drain what is retained and exit (verification mode)
spark-submit --packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 `
    spark/heatmap_stream.py --once --starting-offsets earliest

# full rebuild of heatmap_cells + heatmap_cell_users + heatmap_processed_activities
spark-submit --packages org.mongodb.spark:mongo-spark-connector_2.13:11.2.0 `
    spark/heatmap_job.py
```

Output document: `{ h3_index, point_count, user_count, center_lat, center_lng }`.

**Why Kafka for the heatmap.** The batch model is O(total history) per refresh:
every run re-explodes every GPS fix ever stored. The stream is O(new runs) — a
micro-batch only touches the activities its messages name — and it is keyed by
`userId` across `heatmap-events`' 6 partitions, so many concurrent runners add
throughput instead of slowing the map. The event carries ids only (a track can be
thousands of coordinates); the route is read from MongoDB.

**Idempotency.** Kafka is at-least-once and Spark replays a micro-batch after a
crash, so a run must not be counted twice. `heatmap_processed_activities` holds
one row per `activityId` (unique index) — the insert is the claim, so a replayed
message is skipped instead of re-incrementing cells. The stream re-applies the
anti-cheat rules via `run_processor.build_verdict_frame`, so a forged message
cannot put an impossible track on the map. Note the claim happens before the
cell writes: a crash in that window skips the run (under-count, never
double-count), and `heatmap_job.py` rebuilds the truth.

**Distinct runners are exact.** `heatmap_cell_users` keeps one row per
`(h3_index, user_id)`; the batch upsert reports which pairs were newly inserted,
and only those raise `user_count` (and only they $inc), so a runner counts once
per cell however many runs they add. That is why the rebuild uses
`countDistinct` — it must agree with the ledger the stream maintains.

**Resolution is a rendering decision, not a detail.** The app paints a soft cloud,
so the cell size decides whether the map reads as routes or as isolated dots.
At res 8 (~0.46 km²) one 2 km loop produced only ~7 cells and every smoothing
attempt collapsed the loop into a single blob; res 10 (~66 m) produced 140 cells
for the same 23 activities and the loop renders as a continuous glowing band.
Change the resolution without re-checking the look and the map goes dotty.

Facts that cost time to learn:

| Thing | Reality |
| --- | --- |
| `mongo-spark-connector_2.12:10.3.0` | Spark 3.x only. Spark 4.3 + Scala 2.13 needs `_2.13:11.2.0` (pulls `mongodb-driver-sync` 5.1.4) |
| `routeGeoJSON` shape | always `{type: 'LineString', coordinates: [[lng, lat], …]}` |
| `point_ledger` | does not exist; the model is `PointLedger` → `pointledgers` |
| `localhost:27017` vs `127.0.0.1:27017` | **not the same server on this machine**: a native `mongod` binds `127.0.0.1`, Docker's proxy binds `0.0.0.0`/`::`. A container's `mongosh` sees a different database than the host does. Pin `127.0.0.1` (or the Atlas URI) in scripts |
| Feature / `geometry.coordinates` | cannot be supported. The connector infers the schema from the data, so naming a field that does not exist is a `FIELD_NOT_FOUND` analysis error, not a null |
| `mode("overwrite")` | drops the collection, so indexes must be recreated after each write |
| h3 | v4 API: `latlng_to_cell` / `cell_to_latlng`. The 3.x names (`geo_to_h3`) are gone |
| Mongo connector + mixed-type coordinate arrays | schema inference coerces a `coordinates` array containing strings/`null` (a malformed track) — real routes are validated to numbers by `validateRoute`, so only corrupted documents are affected |
| `upserted_ids` with `ordered=False` | pymongo still maps each bulk op index → inserted `_id`, which is how new `(cell, user)` pairs are counted |

**Privacy.** The k-anonymity floor is enforced by `GET /api/heatmap`: a hexagon
is served only when `user_count >= 3`, so no cell can reveal one person's route.
Both jobs write *every* cell they see — including cells with fewer than three
runners — because a sub-threshold cell has to accumulate points until another
runner passes through; the batch job no longer drops them (it used to, which
would have discarded the history the stream relies on). `heatmap_job.py` writes
exact `countDistinct` user counts to match the stream's pair ledger.

**Demo data.** `node scripts/seed-heatmap-data.js` (in `backend/`) creates 12
runners spread over Berlin, Hamburg, Munich and Cologne — three runners per city,
each city's three sharing the same three loops so their cells pass k-anonymity,
plus one private loop per runner (1 distinct runner, so those cells stay below
the floor and are not served). The runners also follow each other (all 11/11
edges). The script is idempotent and `--clean` removes the seeded runs. It
writes `activities` only; run `spark/heatmap_job.py` to see them on the map (or
submit a new run through the API to see the stream fold it in).

**Serving it.** `GET /api/heatmap` reads the collection through
`models/HeatmapCell.js`, filtering `user_count: { $gte: 3 }` (the k-anonymity
floor lives in `routes/heatmap.js`); `total` is a `countDocuments` with the
same filter, so `truncated` never counts unpublished cells. That model sets
`collection: 'heatmap_cells'` explicitly, because Mongoose would otherwise
pluralise `HeatmapCell` to `heatmapcells` and the endpoint would silently return
an empty list. Nothing in the API writes the collection — the Spark jobs own it —
so the schema is read-only in practice and its declared indexes mirror the ones
the jobs ensure after each overwrite / on stream start.

**Upgrading an existing database.** After pulling the streaming pipeline run
`spark/heatmap_job.py` once: it rebuilds `heatmap_cells` (now including
sub-threshold cells), `heatmap_cell_users` and `heatmap_processed_activities` from
history so the stream starts from a consistent state and does not re-count old
runs.

**Input filtering.** The rebuild counts only `completed` activities (`rejected`
runs are anti-cheat failures), but treats a missing `status` as completed so the
map does not come out empty before `backfill-activity-status.js` has run. The
stream decides from the event's pace (via the shared verdict) instead of reading
`status`, so it never races the run processor. Fixes with null or out-of-range
lat/lng are dropped before they can land in a bogus hexagon.

**If the stream falls behind.** Kafka retention is 7 days (`docker-compose.yml`).
Raise `heatmap-events` partitions (`kafka-topics.sh --alter --add-partitions`)
to scale the reader; raise `--max-offsets-per-trigger` (default 1000) to drain
faster; the checkpoint (`./checkpoint/heatmap_stream`) remembers the offsets, so
a restart resumes where it stopped. Deleting the checkpoint and starting with
`--starting-offsets earliest` is safe — the claims make the replay a no-op.

---

## 4. Configuration

`backend/.env` — **gitignored, never commit**:

| Key           | Purpose                              |
| ------------- | ------------------------------------ |
| `MONGODB_URI` | Atlas connection string              |
| `PORT`        | API port (default 5000)              |
| `JWT_SECRET`  | signing key for auth tokens          |
| `R2_ACCOUNT_ID` | Cloudflare R2 account id (S3 endpoint host) |
| `R2_ACCESS_KEY_ID` | R2 API token access key (Object Read & Write) |
| `R2_SECRET_ACCESS_KEY` | R2 API token secret |
| `R2_BUCKET_NAME` | bucket that stores event photos |
| `R2_PUBLIC_URL` | public bucket URL (`r2.dev` or custom domain) |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | path to the FCM service-account JSON; empty = push disabled (notifications are still stored and emitted over Socket.io) |
| `KAFKA_BROKERS` | optional, default `localhost:9092`; comma-separated list |
| `KAFKA_ENABLED` | optional, default `true`; `false` processes runs inline inside the request (no Docker needed) |
| `KAFKA_CONSUMER_GROUP` | optional, default `running-for-earning-api` (the `run-processed` consumer) |
| `KAFKA_PROCESSOR_GROUP` | optional, default `running-for-earning-run-processor` (the dev processor) |

`server.js` accepts `MONGO_URI` as a fallback for `MONGODB_URI`.
`R2_ENDPOINT` is derived from `R2_ACCOUNT_ID`, so the code never reads it.

**Image storage** — `utils/storage.js` is the only module that touches files.
When all five R2 values are set (`isR2Configured()`), uploads are presigned
PUTs straight into the bucket and `deleteStoredObject()` issues
`DeleteObjectCommand`. When any R2 value is missing, the same API degrades to
**local disk**: files are written to `backend/uploads/<scope>/<owner>/…`
(gitignored), served by `express.static` at `/uploads/…`, and deleted with
`fs.unlink`. The client code is identical for both modes — it only ever
receives `uploadUrl` + `fileUrl` — so the feature works in development without
a bucket. Bucket CORS must allow `PUT` from the web origin — see
`backend/init.cors.json`.

Frontend API origin is the constant `API_BASE_URL` in `src/services/api.ts`,
currently `http://localhost:5000`.

---

## 5. Data model

> Full diagram: [`documents/erd.md`](./documents/erd.md) — 16 collections, all fields,
> 31 relationships, embedded structures, and the index catalogue read back from Atlas.
> [`documents/erd.dbml`](./documents/erd.dbml) is the same schema for dbdiagram.io.
> The section below is the prose summary of the same facts.

**User** — `username`, `email` (unique, lowercased), `password` (bcrypt, 10 rounds),
`role` (`admin` | `runner` | `third_party`, default `runner`), `avatarUrl`,
`stats { totalRuns, totalDistanceKm, totalTimeMinutes }`, `isBanned`, `bannedAt`,
`isOnboarded` (default false), `bio` (max 280), `followers[]`/`following[]` (User refs),
`healthProfile { age, gender, weightKg, heightCm, weeklyGoalKm }`
(all optional numbers, validated 10-100 / 25-300 / 100-250 / 0-500), `badges[]` → Badge.
`toJSON()` strips `password`. There is **no `points` field** — balances live in
the ledger below. `chatPublicKey` holds the device's X25519 public key (see the
encryption notes below) and is `null` until that device registers one.

**PointLedger** — append-only balance history: `userId` → User, `delta`
(signed number), `reason` (`welcome_bonus`, `run_earned`, `redemption`,
`legacy_backfill`, `seed_grant`), `prevHash`, `currentHash` (unique),
`nonce` (reserved, always 0 today), `createdAt`.
Indexes `{ userId: 1 }`, `{ userId: 1, createdAt: -1 }`, unique `{ currentHash: 1 }`.
`utils/ledger.js` exposes `getBalance(userId)` (aggregation
`$match` → `$group { $sum: '$delta' }`) and `getBalances(userIds)` for list
endpoints; `utils/hashChain.js` owns every write and the verification.

**Activity** — `userId`, `distanceKm`, `durationMinutes`, `averagePace` (string `m:ss`),
`routeGeoJSON` (GeoJSON LineString or null), `splits` (`[{ km, pace }]`, one per
kilometre, `_id: false`), `images[]`, `visibility` (`public` | `private` | `followers`,
default `public`; only `public` is honoured today). Indexes
`{ userId: 1, createdAt: -1 }` and `{ visibility: 1, createdAt: -1 }`.
Route and splits are served only by `GET /activities/:id/route` and are projected
out of `/activities/recent` and `/feed`.

**Product** — `name`, `description`, `imageUrl`, `pointsCost` (>= 1),
`stock` (>= 0), `createdBy` → User, `isActive`.
Index `{ isActive, stock, pointsCost }`.

**Redemption** — `userId`, `productId`, `pointsSpent`, `idempotencyKey`,
`voucherCode` (unique, `RDM-XXXXXXXX`), `usedAt` (default `null`),
`status` (`active` | `used` | `expired`, default `active`).
Indexes: unique `{ userId: 1, idempotencyKey: 1 }` (one redemption per retry
token), unique `{ voucherCode: 1 }`, and `{ userId: 1, createdAt: -1 }`.

**Organization** — `name`, `description`, `logoUrl`, `createdBy` → User (admin or
third_party). Created together with an approved membership for its creator.

**OrganizationMember** — `organizationId`, `userId`, `status`
(`pending` | `approved` | `rejected`, default `pending`), `orgRole`
(`member` | `manager` | `owner`, default `member`), `joinedAt`.
Unique compound index `{ organizationId: 1, userId: 1 }` — one record per
user per organization, so a rejected member re-applies by flipping the existing
record back to `pending` rather than inserting a new one. `orgRole` is separate
from the global `User.role`: the same runner can own one club and be a plain
member of another. Organizations created before roles existed are migrated by
`scripts/backfill-org-owners.js`, which promotes each creator's membership.

**Event** — `title`, `description`, `date`, `location`, `distanceKm`,
`organizationId` → Organization (optional), `createdBy` → User (admin or
third_party), `maxParticipants` (0 = unlimited), `locationCoordinates`
(GeoJSON `{ type: 'Point', coordinates: [lng, lat] }`, absent until set),
`coverPhotoUrl` (the first confirmed photo becomes the default cover),
`photos[]` (`{ url, uploadedBy, createdAt }`, `_id: false`, capped at 50).
Index `{ date: 1 }` for the upcoming list and a **sparse** `2dsphere` index
on `locationCoordinates` for "near me" queries.

**EventParticipant** — `eventId`, `userId`, `status`
(`registered` | `cancelled`), `registeredAt`. Unique compound index
`{ eventId: 1, userId: 1 }`, so cancelling soft-sets `cancelled` and signing up
again flips the same record back to `registered` instead of inserting a new one.

**Reaction** — `activityId`, `userId`, `type` (`like` | `clap` | `fire`).
Unique compound index `{ activityId: 1, userId: 1 }`: one reaction per user per
activity. Re-sending the same type toggles it off, a different type switches it.

**Comment** — `activityId`, `userId`, `text` (trimmed, max 500).
Index `{ activityId: 1, createdAt: 1 }` for the oldest-first listing.

**Badge** — `name` (unique), `description`, `iconUrl`. The catalogue holds the
default *Event Participant* badge; `utils/badges.js` upserts it on first use so a
check-in never fails on a fresh database.

**UserBadge** — `userId`, `badgeId`, `eventId` (optional, set when the badge was
earned at an event check-in), `awardedAt`. Unique `{ userId: 1, badgeId: 1 }` so a
badge can only be earned once; index `{ userId: 1, awardedAt: -1 }` for the profile
list. `User.badges` mirrors the awarded badge ids so a profile reads in one query,
while `UserBadge` stays the source of truth for award time and event.

**Chat** — `kind` (`direct` | `group` | `organization`, default `direct`,
indexed), `participants` (User refs), `name` (group label), `organizationId` (club
rooms), `createdBy`, `pairKey`, `lastMessage` → Message. `pairKey` is what carries
the **unique** index, and it is derived in a `pre('validate')` hook so the kind
decides the shape: a direct room takes exactly two participants and the sorted ids
joined with `:`, an `organization` room takes `org:<organizationId>` (one room per
club, however many members), a `group` room takes a random `group:<ObjectId>`. A
unique multikey index on `participants` cannot express this — each id appears in
many rooms, so it would allow only one chat per user. Arity is enforced per kind in
the same hook; club rooms accept a single participant because a brand-new club has
only its owner approved. Index `{ participants: 1, updatedAt: -1 }` serves the
inbox.

**Message** — `chatId` → Chat, `senderId` → User, `text` (plain message body,
max 2000 chars), `readBy`. Legacy encrypted fields (`scheme`, `ciphertext`, `nonce`,
`senderKey`, `wrappedKey`, `keyNonce`, `wrappedKeys`) remain on the schema as
nullable values so rows written by older clients still load. Index
`{ chatId: 1, createdAt: 1 }` for the oldest-first thread.

**Notification** — `recipientId` → User, `type` (`comment` | `badge` |
`redemption` | `message` | `system`), `title`, `body`, `data` (Map of strings, reused verbatim
as the FCM payload), `readAt` (null until read). Index
`{ recipientId: 1, createdAt: -1 }` for the inbox. Written by
`utils/notifications.js`, which then delivers it over Socket.io or FCM.

All schemas use `timestamps: true` and `module.exports`.

---

## 6. API surface

All routes are under `/api`. `Bearer <token>` required unless noted.

| Method + path            | Role          | Behaviour |
| ------------------------ | ------------- | --------- |
| `POST /auth/register`    | public        | 201 `{ token, user }`; 409 duplicate email |
| `POST /auth/login`       | public        | 200 `{ token, role, user }` |
| `GET /users/me/stats`    | any           | `{ user, stats: { totalRuns, totalDistanceKm, totalTimeMinutes, lastActivityAt }, week, points, balance }` — `week` is `{ startsAt, endsAt, runs, distanceKm, timeMinutes, goalKm, progress }` for the current Monday-based UTC week (`progress` is 0..1, `null` when no goal); balance is computed from the ledger |
| `GET /activities/recent` | any           | `{ activities }`, newest 5 |
| `POST /activities`       | any           | **202** `{ message: 'Run submitted for validation', activityId, activityType, status: 'pending', processing: 'async' }` (or `'inline'` when `KAFKA_ENABLED=false`, in which case `status`/`earnedPoints`/`points` are already settled); 400 `{ message, code }` for `Invalid run data.` (`code: invalid_data`) or a pace under the distance-tiered floor (`code: impossible_pace`) — this check is still synchronous; 503 `{ code: 'kafka_unavailable', activityId }` when the broker is unreachable (the row is marked `failed`); optional `routeGeoJSON` must be a LineString with ≥ 2 `[lon, lat]` positions; optional `splits` must be `[{ km ≥ 1, pace }]` |
| `GET /activities/:id/status` | owner or admin | `{ activityId, activityType, status, earnedPoints, capped, rejectionReason, processedAt, settled, points }` — cheap poll target for a queued run; `points` (balance) is `null` until it settles; `capped` is true for a completed sprint that earned 0 points at the daily cap |
| `GET /activities/:id/route` | owner or admin | `{ routeGeoJSON, splits }` only; 403 for anyone else |
| `POST /products`         | third_party   | 201 `{ product }` |
| `GET /products`          | runner        | `{ products }` — active, `stock > 0`, sorted by `pointsCost` |
| `GET /products/mine`     | third_party   | `{ products }` — caller's own, newest first, includes inactive |
| `POST /redemptions`      | runner        | body `{ productId, idempotencyKey }`; 201 `{ success, replayed: false, remainingPoints, redemption }`, 200 with the original redemption when the key was already used, 400 insufficient points / bad key, 404 inactive product, 409 out of stock |
| `GET /redemptions/my`    | runner        | `{ redemptions }`, newest first, product populated |
| `GET /ledger/verify`     | any           | `{ valid, message, entries, head, userId }` for the caller's own chain; `valid: false` + `{ brokenAt, reason }` on the first bad entry. Admins may add `?userId=<id>` to audit someone else (403 for non-admins) |
| `PUT /users/onboard`     | any           | body `{ age, gender, weightKg, heightCm, weeklyGoalKm }` → 200 `{ success, user }` with `isOnboarded: true` and the saved `healthProfile`; 400 out-of-range or missing values |
| `GET /users/me/badges`   | any           | `{ badges }` — `{ id, name, description, iconUrl, eventId, awardedAt }`, newest first |
| `GET /users/:id/public`  | any           | `{ user: { id, username, avatarUrl, role }, badges }` — what an organizer sees after scanning; no email or health data |
| `POST /organizer/scan-user` | admin, third_party | body `{ scannedUserId, eventId }`; 201 `{ success, message, user, badge, event }`; 409 `User already registered for this event` when the badge is already held; 403 when a partner scans another organizer's event (admins may scan any event) |
| `GET /users/:id/profile` | any           | `{ profile }` with public info (username, avatarUrl, bio, role, createdAt), `healthProfile`, aggregated `stats`, populated `badges`, `followersCount`, `followingCount`, `isFollowing`, `isSelf`; `points` only when the caller is that user |
| `PUT /users/me/profile`  | any           | body `{ bio?, avatarUrl?, healthProfile? }` — only provided fields change (`healthProfile` merges field by field); 400 on out-of-range values, empty body or a bio over 280 chars |
| `POST /users/:id/follow` | any           | 201 `{ success, isFollowing: true, followersCount }`; 400 self-follow, 404 unknown user, 409 already following |
| `GET /users/:id/followers` | any         | `{ users: [{ id, username, avatarUrl }] }` — who follows this user (only those three fields); 400 bad id, 404 unknown user |
| `GET /users/:id/following` | any         | `{ users: [{ id, username, avatarUrl }] }` — who this user follows; 400 bad id, 404 unknown user |
| `DELETE /users/:id/unfollow` | any       | `{ success, isFollowing: false, followersCount }`; 404 unknown user, 409 not following |
| `POST /organizations`    | admin, third_party | 201 `{ organization }`; creator auto-added as approved member |
| `GET /organizations`     | any           | `{ organizations }` with `createdBy.username` and `memberCount` (approved only) |
| `GET /organizations/:id` | any           | `{ organization, members, myStatus, myOrgRole }`; members are approved only and each carries `orgRole` |
| `PUT /organizations/:id/members/:memberId/role` | owner or admin | body `{ orgRole: "member" \| "manager" }` → `{ member }`; 400 for a bad/unknown role or when the target is the owner, 403 not the owner, 404 unknown org/member |
| `POST /organizations/:id/join` | runner   | 201 `{ member }` pending; 409 if already member or pending; a rejected member re-applies by flipping to pending |
| `GET /organizations/:id/requests` | admin or creator | `{ requests }` — pending only, user populated with username/email |
| `PUT /organizations/:id/requests/:memberId` | admin or creator | body `{ status: "approved" \| "rejected" }` → `{ member }` |
| `DELETE /organizations/:id/leave` | any member | `{ success, message }`; 404 when not a member |
| `POST /events`           | admin, third_party, club owner/manager | 201 `{ event }`; 400 non-future date, bad distance/capacity; 403 runner without an organization role, or a plain member; 404 unknown `organizationId` |
| `GET /events`            | any           | `{ events }` — `date >= today`, ascending, with `participantCount` and `isRegistered` |
| `GET /events/my`         | runner        | `{ events }` the caller is registered for, ascending by event date. **Declared before `/:id`** |
| `GET /events/:id`        | any           | `{ event, participants, participantCount, myStatus }` — `event` always carries `locationCoordinates`, `coverPhotoUrl` (null when unset) and `photos` |
| `POST /uploads/presign`  | any           | body `{ fileName, contentType, scope, eventId? }` (`scope` = `avatars` \| `products` \| `events`, `eventId` required for events) → `{ uploadUrl, fileUrl, key, mode: "r2" \| "local", expiresIn }`; 400 bad fileName/type/scope/missing eventId |
| `PUT /uploads/local?key=` | any (owner)  | dev fallback when R2 is absent: raw image body (≤ 12 MB) written to `backend/uploads/<scope>/<owner>/…` → 201 `{ success, key }`; 400 bad key/empty body/non-image, 403 key owned by someone else, 409 when R2 handles uploads |
| `GET /uploads/config`    | any           | `{ mode, maxBytes }` — lets the app explain why uploads are off |
| `DELETE /users/me/avatar` | any          | clears `avatarUrl` and deletes the stored file → `{ success, avatarUrl: null }`; external URLs are only unlinked |
| `PUT /products/:id/image` | owner, admin | body `{ imageUrl }` → `{ success, product }`; 400 not an absolute http(s) URL, 403 not the owner, 404 unknown product; the previous stored file is deleted |
| `DELETE /products/:id/image` | owner, admin | clears the photo and deletes the file → `{ success, product }` |
| `POST /events/:id/photos/presign` | any  | body `{ fileName, contentType }` → `{ uploadUrl, fileUrl, key, mode, expiresIn: 900 }`; 400 bad/missing fileName or non-image type, 404 unknown event, 409 photo cap |
| `POST /events/:id/photos/confirm` | any  | body `{ fileUrl }` → 201 `{ success, photo, coverPhotoUrl, photoCount }`; 400 URL outside the app’s own storage or containing `..`, 409 duplicate URL or photo cap; first photo becomes the cover |
| `DELETE /events/:id/photos` | creator, admin | body `{ url }` → `{ success, coverPhotoUrl, photoCount, photos }`; deletes the stored file and re-points the cover at the first remaining photo; 403 not owner, 404 photo not in the gallery |
| `PUT /events/:id/location` | creator, admin | body `{ latitude, longitude }` → `{ success, locationCoordinates }` stored as `[lng, lat]`; 400 out-of-range/non-numeric, 403 not owner |
| `POST /events/:id/register` | runner     | 201 `{ registration }`; 400 past event; 409 already registered / full |
| `DELETE /events/:id/register` | runner  | soft cancel → `{ success, message }`; 404 when not registered |
| `GET /feed`             | any           | `{ activities, page, limit, total, totalPages, filter }`; **`filter=following` by default** (activities from people you follow plus your own), `?filter=global` for the whole platform; newest first, route data projected out |
| `POST /activities/:id/react` | any       | `{ type }` → summary; same type toggles off, different type switches, none creates |
| `GET /activities/:id/comments` | any     | `{ comments }`, oldest first, commenter info |
| `POST /activities/:id/comments` | any    | `{ text }` ≤ 500 chars → 201 `{ comment }` |
| `DELETE /comments/:id`   | owner or admin | `{ success, message }`; 403 for other users |
| `PUT /users/me/chat-key` | any          | body `{ chatPublicKey, rotate? }` (base64 X25519, 44 chars); 200 on set or idempotent re-send; with `rotate: true` replaces a differing key (automatic recovery after wiped app data / a new device, older history stays unreadable); otherwise **409 when a different key is already registered**, 400 malformed |
| `POST /chats`           | any           | body `{ recipientId }` → 201 when a room is created, 200 when it already existed (same `chat` shape: `{ id, kind, name, participants, otherUser, participantCount, lastMessage, createdAt, updatedAt }`); 400 self/invalid id, 404 unknown recipient |
| `GET /chats`            | any           | `{ chats }` for the caller, **newest `updatedAt` first**, each with `kind`/`name`/`participantCount`, the populated `otherUser` (`username`, `avatarUrl`, `chatPublicKey`; `null` for group rooms) and a `lastMessage` preview |
| `GET /chats/contacts`   | any           | `{ contacts }` — users the caller **follows and who follow back**, each with `chatId` when a room already exists; the "start a conversation" list |
| `GET /chats/organizations` | owner / manager / admin | `{ organizations }` — clubs the caller can open a room for, each with `chatId` once the room exists; 403 otherwise |
| `POST /chats/group`     | any           | body `{ name, participantIds }` → 201 `{ chat }`; caller is added automatically, 400 for a missing name / no members / unknown ids |
| `POST /chats/organization` | owner / manager / admin | body `{ organizationId }` → 200 `{ chat }` with the existing club room or 201 when created; participants are synced to the **current approved members** on every call, 403 unless the caller is the club's owner/manager (or global admin) |
| `GET /chats/:chatId`    | participant   | `{ chat }` with `kind`, `name`, `participantCount` and `participants[]` (`username`, `avatarUrl`, `chatPublicKey`); 403 non-participant |
| `GET /chats/:chatId/messages` | participant | `{ messages }` oldest first with the envelope and `sender.chatPublicKey`; 403 for a non-participant, 404 unknown chat |
| `POST /chats/:chatId/messages` | participant | body `{ text }` (non-empty, ≤ 2000 chars) → 201 `{ message }` with `text`, sets `lastMessage` and bumps `updatedAt`; the legacy encrypted envelope (`ciphertext`, `nonce`, `senderKey`, `wrappedKey`/`keyNonce` or `wrappedKeys[]`) is still accepted with the old validation; 400 malformed/too long, 403 non-participant |
| `POST /users/device-token` | any        | body `{ deviceToken }` → `{ success, deviceToken }`; `null`/`""` clears it, 400 when shorter than 10 or longer than 4096 chars. Used for FCM push |
| `GET /notifications`    | any           | `{ notifications, unreadCount, limit }`, newest first (`?unread=true`, `?limit=` max 100) |
| `PUT /notifications/:id/read` | recipient | `{ notification }` with `readAt` set; 404 for someone else's notification |
| `PUT /notifications/read-all` | any      | `{ success, updated }` — clears the unread badge in one call |
| `GET /heatmap`           | any           | `{ cells, limit, total, truncated }` — the Spark-generated H3 heatmap, busiest first; each cell is exactly `{ point_count, user_count, center_lat, center_lng }` (no `_id`, no `h3_index`); `?limit` default and cap 5000, so the response is bounded for mobile; `total` is `estimatedDocumentCount` (approximate), `truncated` says whether cells were held back |
| `GET /admin/users?page&limit&role&search` | admin | `{ users, page, limit, total, totalPages }`; `limit` default 20 (max 100), `search` matches username or email |
| `PUT /admin/users/:id/role` | admin | `{ role }` → `{ user }`; 400 when changing your own role |
| `PUT /admin/users/:id/ban` | admin | `{ isBanned }` → `{ user }` with `bannedAt` maintained; 400 when banning yourself |
| `DELETE /admin/users/:id` | admin | deletes the user plus their activities, reactions, comments, redemptions and memberships; 400 for self |
| `GET /admin/stats`       | admin         | dashboard snapshot: totals (`totalUsers`, `usersByRole`, `totalActivities`, `totalDistanceKm`, `totalRedemptions`, `totalOrganizations`, `totalEvents`), moderation (`bannedUsers`, `pendingClubRequests`), growth (`newUsers7d`), inventory (`totalProducts`, `lowStockProducts`), `points: { issued, redeemed, outstanding }` from the ledger, `trend[7]` (`date`, `runs`, `distanceKm`, gaps filled) and the five newest `recentUsers` / `recentActivities` / `recentRedemptions` |

Validation outcomes: `400` bad input / insufficient points, `401` missing or
invalid token, `403` wrong role, `404` unknown or inactive product,
`409` out of stock, `503` database unavailable.

---

## 7. Business rules

**Points (ledger)** — 20 points per kilometre, `Math.floor(distanceKm * 20)`, for
runs of 1 km or more. Activities under 1 km are **sprints**: flat **5 points**,
capped at **5 sprint awards per runner per UTC day** (`sprint_quotas` collection,
`{ userId, day, count }`); an over-cap sprint still settles `completed` with 0
points and a "daily sprint limit" notification. The activity type is derived from
distance server-side, so a client cannot declare "sprint" to bypass the cap or
declare "run" for a 100 m effort. The balance is never stored: it is `sum(delta)`
over `PointLedger`. Every change is an appended row — registration writes
`+250 welcome_bonus`, activity completion writes `run_earned` alongside the stats
`$inc`, redemption writes `-pointsCost redemption`. Since the Kafka change the
`run_earned` row is written by `utils/runProcessing.js`, not inside the request.
`GET /users/me/stats`, `GET /activities/:id/status`, the redemption response and
the admin user list all report the computed balance.

**Anti-cheat** — `POST /activities` validates the submitted run with
`utils/antiCheat.js` **before** anything is written, so a rejected run stores no
activity, no ledger row and no stats change. `distanceKm`/`durationMinutes` must be
finite and positive (`Invalid run data.`); beyond that the rule is pace —
`durationMinutes / distanceKm` must be at least the distance-tiered floor
(`PACE_TIERS`: 1.55 min/km at ≤ 200 m, 1.75 ≤ 400 m, 2.0 ≤ 800 m, 2.2 ≤ 1.5 km,
2.55 ≤ 5 km, **2.8 min/km** above that), otherwise the request fails with
`Run rejected: Pace is physically impossible. Anti-cheat triggered.` This lets a
real sprint average faster than the sustained floor without allowing impossible
paces. Total distance is deliberately uncapped (an 80 km ultra is a valid run), and
both rejections return JSON
`{ message, code }` so the app can show the exact sentence. The threshold compares
with a 1e-9 tolerance because `11.62 / 4.15` is `2.7999999999999994` in floating
point. `computeRunVerdict` re-runs the same check in the processor, so a message
injected onto `run-events` cannot award points either.

**Hash chain** — every ledger row commits to the row before it, so a tampered or
deleted entry is detectable. `addLedgerEntry(userId, delta, reason)` reads the
user's newest entry, takes its `currentHash` as `prevHash` (or 64 zeros for the
first entry), and stores
`currentHash = sha256({ userId, delta, reason, prevHash, timestamp })` where the
timestamp is the entry's own `createdAt` (passed in explicitly, so the hash can be
recomputed from the stored document). `nonce` exists for a possible future
proof-of-work and is not part of the hash.

Hash input is canonicalised (sorted keys) before hashing, so verification is
deterministic. `verifyLedgerChain(userId)` walks the entries oldest-first and
checks both the `prevHash` link and the recomputed `currentHash`; the first
failure returns `{ valid: false, brokenAt, reason }`.

Writes for one user are serialised through an in-process queue
(`withUserLedgerLock`); without it two concurrent writes could read the same head
and fork the chain. The redemption transaction holds that lock around the whole
transaction and inserts via `appendLedgerEntry(..., { session })` — that is also
why the lock is re-entrant-safe by construction: only the lock holder writes
inside a session. A multi-instance deployment would need a shared lock or a
compare-and-set on a chain-head document.

Verified: 5 concurrent runs → one valid chain; editing `delta` → `brokenAt` is
that entry; editing `prevHash` → `brokenAt` is that entry; admin delete cascades
the rows; unrelated users keep independent chains.

**Redemption (transaction + idempotency)** — one Mongo transaction covers the
whole exchange: read the product, sum the balance from `PointLedger`, debit the
ledger, decrement stock with a `stock: { $gt: 0 }` guard, insert the redemption
with its voucher, commit. Either all five happen or none do, so a runner is
never charged without a voucher and stock never goes negative.

`idempotencyKey` (client-generated, 8–128 chars of `A-Za-z0-9_-`) is stored on
the redemption under a unique `{ userId, idempotencyKey }` index. A repeat
request returns the original redemption with `200` and `replayed: true`; a
parallel duplicate loses the unique-index race and replays too. Write conflicts
from concurrent redemptions are retried up to 6 times with jittered backoff.

Transactions need a replica set, so `MONGODB_URI` must point at Atlas or a local
replica set; a standalone `mongod` gets `503` with that explanation.

Verified end to end: 5 concurrent redemptions for stock 2 → exactly 2 × `201`
and 3 × `409`, stock 0, balance −20; 3 concurrent requests sharing one key →
1 × `201` + 2 × `200`, one ledger row, stock −1.

**Legacy migrations** — `node scripts/migrate-legacy-points.js` moves old
`User.points` values into the ledger; `node scripts/backfill-redemptions.js`
gives pre-voucher redemptions a `voucherCode`/`idempotencyKey` and maps their
old `completed`/`cancelled` statuses to `active`/`expired` before the unique
indexes can be built; `node scripts/backfill-ledger-chain.js` re-hashes existing
ledger rows oldest-first so the unique `currentHash` index can be created. Run
all three once per database, before starting the server.

**Seeding** — both seed scripts write through `addLedgerEntry`, in ascending
`createdAt` order, so the rebuilt ledger is a valid chain.

**Onboarding & badges** — `PUT /users/onboard` validates the health profile
ranges, stores it and flips `isOnboarded`. Organizer scans (`POST /organizer/scan-user`)
check the event belongs to the caller (admins exempt), award the *Event Participant*
badge inside `UserBadge` (unique per user+badge) and mirror the id onto
`User.badges`; a repeat scan returns 409 `User already registered for this event`,
and a parallel scan loses the unique-index race and returns the same 409.
`GET /users/:id/public` is what a scanner sees: username, avatar and badges only.

**Profiles & follows** — `GET /users/:id/profile` aggregates the running
stats from `Activity` (never the cached `stats`), sorts badges newest-first, and
only attaches the ledger balance when the caller is the profile owner. Profile
edits are per-field: `healthProfile` is merged onto the stored values and
validated before saving. Follows are stored on both documents; the write filters
on the absence/presence of the id before `$addToSet`/`$pull` (timestamps make
`modifiedCount` useless on its own), so a duplicate or parallel follow gets a
single 201 and the rest 409. Admin user deletion also `$pull`s the id out of
every other user's arrays.

**Social graph** — follower/following lists are populated from the id arrays and
trimmed to `{ id, username, avatarUrl }`. `GET /feed` is scoped by default: the
query filters `userId` to the caller's `following` array plus their own id (so a
runner always sees their own runs, even with zero follows); `?filter=global` drops
that constraint. Any other `filter` value falls back to `following`, and the scope
is echoed back in the response. Pagination, reaction/comment counts and the
`routeGeoJSON` projection are unchanged.

**Auth** — `jwt.sign({ id, role }, JWT_SECRET, { expiresIn: '7d' })`. `requireAuth` verifies the Bearer token and attaches the user;
`requireRole(...roles)` returns 403 on mismatch. The old `mockAuth`
(always returned the first user) was removed — it made role checks meaningless.
Banned users (`isBanned: true`) are rejected with 403 "Account is banned" both
at login and on every authenticated request.

**Organizations** — joining is request-based: a runner creates a `pending` record, an admin or the organization's creator approves or rejects it, and only
`approved` records appear in the member list and `memberCount`. A rejected
runner can apply again; because of the unique `{ organizationId, userId }`
index the same record is flipped back to `pending`. Creating an organization
inserts the creator's approved membership, and the organization is deleted
again if that insert fails.

**Organization roles** — the creator's membership is `owner`; owners (or a global
admin) move other members between `member` and `manager` through
`PUT /organizations/:id/members/:memberId/role`. The owner row itself can never be
reassigned, which also stops self-demotion, and this endpoint never hands out
`owner`. Global `admin` and `third_party` users may publish events for any club;
a runner may publish only for a club where their approved membership is `owner`
or `manager` (checked by `utils/organizationRoles.js`), so a plain `member` gets
403 and a runner must pass `organizationId`.

**Chats** — three kinds share one collection. A **direct** room is created the first
time either side opens it and reused after that (`POST /chats` answers 200 with the
existing room, 201 when it creates one). A **group** room is created from a name
plus the chosen friends (`POST /chats/group`), and a **club** room from
`POST /chats/organization` — one room per club, which only the club's owner or
manager (or a global admin) can open, and whose participant list is re-synced to
the current approved members on every call. Only participants can read or post, and
each message bumps the chat's `updatedAt` so the inbox sorts by recent activity.
Messages are stored as plain text (`Message.text`) and returned in every payload,
so the inbox preview and chat bubbles show the text directly.

**Notifications** — `sendNotification({ recipientId, type, title, body, data })`
always writes the row first, then delivers **exactly once**: over Socket.io when the
user has a live connection (`isUserOnline`), otherwise over FCM using the user's
`deviceToken`. Failures never reach the caller — the helper returns
`delivered: socket | push | stored | failed` and the action that triggered it still
succeeds. Triggers today: a comment on your run (not your own comment), an event
badge from an organizer scan, a voucher from a successful redemption (idempotent
replays skip it), and every new chat message to the other participants (type
`message`, body is a preview of the message text, `data` carries
`chatId`/`kind`/`senderId`/`actorUsername`). Expo tickets reporting
`DeviceNotRegistered` clear the stale `deviceToken`.

**Socket.io** — attached to the HTTP server in `socket.js` with CORS `*`. The client
connects and emits `authenticate` with `{ userId, token }`; when `JWT_SECRET` is set
the token is verified and `userId` is taken from it (the bare `userId` is only
honoured with no secret configured, so one user cannot subscribe to another's
events). Success emits `authenticated` with the resolved id, failure `auth_error`.
The registry is a `Map<userId, Set<socketId>>` so several tabs or devices all
receive `new_notification`.

**Notifications UI** — `NotificationProvider` (mounted inside the authenticated
`(app)/_layout.tsx`) owns the inbox: it fetches `GET /api/notifications` once, keeps
`notifications` + `unreadCount`, prepends socket events (deduped by id) so the
dashboard bell badge increments without a refresh, and refreshes when a push is
delivered to a foregrounded app (`addNotificationReceivedListener`, native only).
`markAsRead`/`markAllAsRead` update optimistically and roll back on failure.
`src/lib/socket.ts` re-emits `authenticate` on every `connect` (so reconnects
re-authenticate) and surfaces `auth_error` instead of silently dropping events.

**Push tokens** — the app registers an **Expo** token (`ExponentPushToken[...]`), so
`backend/utils/firebase.js` inspects the prefix: Expo tokens go to
`https://exp.host/--/api/v2/push/send`, native FCM/APNs tokens go through
firebase-admin. Registration degrades quietly to `Push not registered (web)` when
there is no `extra.eas.projectId`, no permission, a simulator, or web — none of
which can receive push. Real push also needs a development build (Expo Go SDK 53+
cannot) and, for the native-token path, `FIREBASE_SERVICE_ACCOUNT_PATH`.

**Events** — admins, third parties and the club's owners/managers publish events;
only runners register.
Registration requires a future date, a free slot (`maxParticipants === 0` means
unlimited) and no existing `registered` record. Capacity is enforced with a
deterministic resolution: after inserting, every request sorts the registered
records by `(registeredAt, _id)` and keeps the first `maxParticipants`, so a
burst of concurrent sign-ups produces exactly the allowed number of winners
rather than everyone rolling back. Cancelling is a soft status change to
`cancelled`, which frees the slot and still blocks duplicates via the unique index.

---

## 8. Frontend architecture

- **Routing** — Expo Router, routes in `src/app/`. Root layout gates on session
  load, then `Stack.Protected` switches between `(auth)` and `(app)`.
- **Onboarding gate** — `(app)/_layout.tsx` redirects a runner with
  `isOnboarded === false` to `/onboarding` (a root route inside the authenticated
  stack). Submitting calls `PUT /users/onboard`, then `updateUser()` from the auth
  context persists `isOnboarded` before navigating to the tabs, so the guard does
  not bounce the user back. Admins and third parties skip this step.
- **Role entry points** (`ROLE_HOME` in `src/lib/auth.tsx`):
  `runner` → `/(app)/(tabs)`, `third_party` → `/(app)/third-party-home`,
  `admin` → `/(app)/admin-home`.
- **Tabs** — Dashboard, Feed, Messages, Settings. Runner-only: the tabs layout
  redirects any other role to its own home, so a typed `/feed` cannot open the
  runner experience for an admin or partner. Redeem is no longer a tab: it is a stack
  page at `(app)/redeem.tsx` (route `/redeem`, own header + back), reachable from
  Settings → Explore and from the dashboard's quick actions.
- **Navigation bar** — a custom `AppTabBar` (passed as the navigator's `tabBar`)
  replaces the default bar with a floating frosted pill: 16px side margins, 10px above
  the safe area, `GlassCard` radius 26, capped at 560px and centred on tablets. Four
  tabs sit either side of a centre accent **+** that opens a bottom sheet with both
  ways to record a run — *Track run* (live GPS) and *Log run* (manual, the existing
  modal). Active tabs get an accent-soft chip, a filled icon, an accent label and the
  spring scale animation. Press handling mirrors React Navigation
  (`emitter.emit('tabPress')`, honour `defaultPrevented`, skip the focused tab); each
  tab advertises `accessibilityRole="tab"` + `aria-selected`, the latter set explicitly
  because this RN version does not map `accessibilityState.selected` onto the DOM
  attribute. The sheet card needs `zIndex: 1` so the absolutely positioned dismiss layer
  does not paint over it on web.
- **GPS heatmap** — `(app)/heatmap` draws a soft density cloud from
  `GET /api/heatmap`: one translucent, radially-faded disc per H3 cell, with the
  overlaps accumulating into glowing bands along the popular routes.
  react-native-maps' `<Heatmap>` is deliberately **not** used. It is a Google-SDK
  raster whose blur radius is in *screen pixels*, so zooming inflates each blob
  until it reads as a flat coloured block (the "rainbow with a box" symptom), and
  on iOS it only works under `provider={PROVIDER_GOOGLE}`, which needs an API key
  this project does not have. Geographic `Circle`s have a radius in metres, so they
  spread correctly with zoom and render identically on iOS, Android and web.
  Disc radius is a multiple of the **median nearest-neighbour gap between cells**,
  measured from the data (`medianNeighbourSpacing`). Fixed radii do not survive a
  change of scale: a size that looks smooth in one city merges a whole
  neighbourhood into a single blob in another — and merged an entire 2 km loop into
  one blob in this project's own test data. Colour is a continuous warm ramp
  (amber → red), not discrete buckets, because banded colours read as rings rather
  than as heat; the legend paints the same ramp so the two cannot disagree.
  `HeatmapMap.web.tsx` mirrors it with SVG radial gradients, since
  react-native-maps has no web build, and uses `preserveAspectRatio="meet"` so the
  whole extent fits the preview instead of being cropped.
  The screen keeps the map mounted while it refetches, otherwise the native view is
  re-created and the user's pan/zoom is lost.
- **Live tracking** — `(app)/track-run` is a normal pushed page (`headerShown: false`,
  not a modal). `RouteMap` is rendered with `fill` so the map *is* the background, and
  every control floats on top inside a `SafeAreaView` with `pointerEvents="box-none"`:
  a glass back button, a status pill (Ready / Recording / Paused / Finished), a glass
  stats card (timer, distance, pace, plus a *Current location* line with the live
  lat/long and a re-centre button), the start/pause/stop controls and — once finished
  — a scrollable splits card plus reset/save. The position comes from a one-shot
  `getCurrentPosition()` on mount and from every GPS sample once recording, and it is
  handed to the map: natively `showsUserLocation` draws the OS "you are here" dot and
  `centerSignal` (a counter) re-centres via `animateToRegion`. On web
  `RouteMap.web.tsx` draws the recorded track as an SVG polyline projected into the
  view, with the current fix as a dot inside the same bounding box, so the route and
  your position are visible even without `react-native-maps`.
  The timer is only allowed to run while the GPS watcher is live: `beginTracking()`
  starts both, and on a refusal it stops the clock, rewinds it and restores the
  previous status (Ready after Start, Paused after Resume) — otherwise the timer
  keeps counting behind a "Ready" pill and inflates the saved duration. Saving
  sends **fractional** minutes (`elapsed / 60`, 2 dp) because rounding 89 s up to
  "1 min" claims a sub-2.8 min/km pace and trips the server's anti-cheat on a real
  run, and it sends the whole-run pace rather than the 30 s live window. Landing
  back is `router.canGoBack() ? back() : replace('/(app)/(tabs)')`, since a deep
  link has no history and a bare `back()` leaves the button stuck on "Saving…".
- **Auth** — `AuthProvider` persists token + user via `expo-secure-store`,
  with a `localStorage` fallback on web (`src/lib/storage.ts`).
- **Theme** — `ThemeContext` follows `useColorScheme()` until the user picks a
  mode; the override is persisted. Palette in `src/lib/theme.ts`. Besides the flat
  card tokens the palette carries `glassFrom` / `glassTo` / `glassBorder`, consumed by
  `components/GlassCard.tsx` (gradient sheen + hairline border, soft shadow in light
  mode only). No `BlurView` anywhere: blur is unreliable on web and expensive on
  Android.
- **Dashboard** — `(tabs)/index` renders a frosted *This week* hero (distance,
  runs/time, an SVG goal ring from `week.progress`, goal line or a *Set a weekly goal*
  link, points chip), an *All time* 2×2 metric grid, a *Quick actions* 2×2 grid
  (Events, Clubs, Redeem, Achievements, Vouchers, QR) and the recent-runs list.
  Sections and cards fade in with `FadeIn` delays; there are no floating buttons left,
  so the list simply ends above the nav bar.
- **Admin dashboard** — `(app)/admin-home` is a single scroll with, in order: a greeting
  header (shield badge), a frosted *Last 7 days* hero (runs + km, `+N new users` chip and
  a 7-bar run chart where today's bar is solid and the rest are 45 % opacity), a
  *Needs attention* card (pending club requests and banned accounts link out; low-stock
  rewards are informational because vendors own stock), three metric groups
  (*Community* / *Activity* / *Points economy*, four tiles each with an optional hint
  line), *Quick actions* (*Manage users* primary button plus Clubs / Events / Scanner)
  and a *Recent* card with a three-way segmented control (Sign-ups / Runs / Rewards)
  that renders `recentUsers`, `recentActivities` or `recentRedemptions` — avatars fall
  back to an initial, banned users get a red badge. Everything comes from the single
  `GET /admin/stats` call; pull-to-refresh re-runs it.
- **i18n** — `expo-localization` detects the device language, `i18n-js` renders;
  `en.json` and `de.json` currently hold 633 matching keys each (14 of them for the
  notification inbox, 4 for the anti-cheat alert, 8 for the dashboard's weekly hero and
  quick actions, 12 for live tracking's status labels, location line and add-run sheet,
  55 for chats including groups and club rooms, 19 for photo upload/delete, 28 for the
  admin dashboard). Tab labels use
  the short `tabs.chats` / `tabs.settingsShort` keys so the slots fit at phone width in
  both languages.
- **Data** — all network access goes through `src/services/api.ts`
  (`request`/`getJson`/`postJson`, `ApiError` carrying `status` **and the API's
  `code`**). The base URL is `process.env.EXPO_PUBLIC_API_URL` when set, otherwise
  the dev host on port 5000 (page hostname on web, Expo `hostUri` on a device).
- **Run logging** — `log-run` validates the numbers locally, then treats a 400 from
  `POST /activities` as an anti-cheat rejection: the API's reason is shown in
  `components/AlertModal.tsx` (title *Anti-Cheat Triggered*, `code` mapped to a
  translated sentence, unknown codes fall back to the server's own message) and the
  entered distance/duration stay in the fields so the runner can fix them. The form
  has a Run/Sprint toggle; sprint mode takes metres and seconds and converts to the
  API's `distanceKm`/`durationMinutes` (the server still derives the type from
  distance). Every other failure (401, network, 5xx) still uses the inline danger
  banner. The modal is a real `Modal` because `Alert.alert` is a no-op on React Native Web.
  Feed, dashboard rows and activity detail read `activityType`/`earnedPoints` from the
  API: sprints show metres, seconds and km/h instead of km, minutes and min/km, and a
  capped sprint shows its stored `+0` with a daily-limit notice.
- **Profiles** — `profile/[id]` loads `GET /users/:id/profile` on focus (so the edit
screen's changes appear on return) and follows/unfollows optimistically, reverting
on failure and reconciling with the server's `followersCount`. The follow button is
replaced by *Edit profile* on your own profile, and points only render there.
`profile/edit` prefills from the same endpoint, sends the merged health profile
(the API validates ranges) and returns to the profile after a success banner.

Tappable names/avatars open a profile from the feed author row, club member rows,
event participant rows and the dashboard avatar. The feed card keeps the activity
link on its stats block only, so the author row is not a nested `Pressable`
(invalid nested `<button>` on web).

**Social UI** ? the follower/following counts on a profile are buttons that open
`profile/connections?userId=&type=followers|following`. That screen renders
avatar + username rows with a Follow/Unfollow button per row (optimistic, reverted
on failure) and marks your own row "You"; tapping a name opens their profile.
Which rows already read "Following" comes from the viewer's own following list.

`fetchFeed(page, limit, token, filter)` sends `filter=following|global`. The Feed
tab has a segmented control (default **Following**); switching clears the list and
refetches. An empty Following feed offers a one-tap "Browse Global feed" button.

**Event media** — `components/EventMap.tsx` renders the pin on native and
`EventMap.web.tsx` (same props) replaces it in the browser, since
`react-native-maps` has no web build; the web card shows the coordinates and
opens OpenStreetMap. `lib/media.ts` owns every image upload:
`pickImageFromLibrary()` normalises the picker asset (allowed MIME type and a
file name with the matching extension), `uploadImage(scope)` runs
presign → XHR `PUT` and returns the public URL (avatars, product photos), and
`uploadEventPhoto()` adds the confirm step that files the photo in a gallery.
`uploadToPresignedUrl` in `api.ts` sends the native file URI directly (no
base64 round-trip) and a `Blob` on web, reporting progress for the button
label. The event detail screen shows the map, a horizontal gallery with a
full-screen viewer, *Add Photo*, and — for the creator or an admin — *Delete
photo* in the viewer (the API removes the row, re-points the cover and deletes
the stored file); the create form takes latitude/longitude (plus *Use my
location*, `lib/location.ts` `getCurrentPosition`) and a cover photo. Because a
photo needs an event id, creation posts the event first, then sets the pin and
uploads the cover, and lands on the new event page (with a banner if a media
step failed).

**Photo fields with upload + delete** — *Edit profile* replaces the old
avatar-URL text input with a circular preview, *Add/Change photo* and *Remove*:
the pick uploads immediately (`scope: 'avatars'`) and the URL is saved with the
rest of the form, while *Remove* calls `DELETE /users/me/avatar` right away so
the file is never orphaned. The vendor screen does the same for a new product
(`scope: 'products'`) and every row in *Your products* shows its thumbnail plus
a trash button that clears the photo through `DELETE /products/:id/image`.

**Club roles** — the club screen renders each member with a role badge
(`clubs.roles.*`: *Member* quiet, *Manager* tinted, *Owner* solid accent) and,
for the owner or a global admin, a shield button on every other row. That opens a
themed sheet (`Modal` + translucent scrim, no nested `Pressable`) offering exactly
one action — *Promote to Manager* for a member, *Demote to Member* for a manager
— which calls `PUT /organizations/:id/members/:memberId/role`, reloads the list
and shows a banner like "prabesh is now Manager.". The owner row never gets the
button, matching the API rule. `myOrgRole` from `GET /organizations/:id` decides
who sees it.

**Creating events for a club** — `/events/new` is no longer admin-only: any
signed-in user opens it, and for runners the club picker becomes required (the
"No club" chip disappears, the label loses "optional" and a hint explains the
rule). The API rejects a club the runner does not own or manage, which surfaces as
*“You don't have permission to create events for this club.” — every form error
goes through `showError`, which scrolls the form back to the top so the banner is
never left off-screen.

**Messaging** — chat messages are plain text. `POST /chats/:chatId/messages`
accepts `{ text }` and stores it in `Message.text`; `GET` payloads (thread and
inbox preview) include `text`, so every participant sees the message with no keys
or decryption step. The old encrypted envelope (`lib/e2ee.ts`, `PUT
/users/me/chat-key` with optional `rotate`, `ciphertext`/`wrappedKey`/
`wrappedKeys`) is still accepted by the API and kept as nullable schema fields so
previously stored rows keep loading; the UI no longer uses it and shows a neutral
"Message unavailable" fallback for legacy rows without `text`. Sending no longer
depends on `chatPublicKey`, so a member without a registered key can send and
receive normally and there are no key-mismatch notices.

**Messaging (UI)** — `components/ChatListScreen.tsx` is the inbox both roles share:
the runner tab at `(tabs)/chats.tsx` (route `/chats`) and, because the tabs layout
redirects non-runners, a stack twin at `(app)/messages/index.tsx` (route
`/messages`) that the third-party home links to. It refetches on focus, so a
returning conversation updates the preview; a group row shows the member count and
its last message text. The *New chat* header action opens
`(app)/chats/new.tsx`: an *Add by QR code* card (`components/AddByQr.tsx` scans a
runner's QR with `QrScannerPanel` — shared with the organizer scanner — or takes a
pasted 24-hex user id, resolves it via `GET /api/users/:id/profile` and offers
Follow / Message / open profile), then mutually-followed friends (each row opens or
creates the direct room via `router.replace`), a *New group* form (name + member
checkboxes + Create), and the club rooms the caller may open — with a hint instead
of the list when they manage none. The room at `(app)/chats/[chatId].tsx` (route
`/chats/:chatId`) renders plain `FlatList` bubbles — accent/onAccent on the right,
cardMuted/text on the left, sender name above the first bubble of each speaker in a
group — and keeps the thread live by polling `GET /chats/:chatId/messages` every 5 s
and merging by id, so a send in flight is never clobbered. Sending is optimistic:
the bubble is appended immediately, replaced by the server message on success and
marked *Not sent — tap to retry* on failure (the API being offline leaves the text
in place for one tap). The header title comes from the `name` query param when a
profile opens the chat, otherwise from the inbox; for a group it shows the member
count. *Message* on another user's profile calls `POST /chats` and pushes the room.

**Motion** — `components/animations.tsx` holds `PageFadeIn` (screen entrance,
  used by every ScrollView screen), `FadeIn` (staggered list cards) and
  `PressableScale` (spring press). Stack transitions are `slide_from_right`,
  modals `slide_from_bottom`, tabs use `animation: 'shift'` and a bouncy active
  icon. `FadeIn` respects the OS reduce-motion setting.

Screens refetch on focus (`useFocusEffect`), so returning from the Log Run modal
or switching tabs refreshes stats, runs and the points balance automatically.

---

## 9. Demo data

`npm run seed` (idempotent) creates:

- third-party account `partner@runearn.dev` — creates products
- runner account `runner@runearn.dev` — starts with a `seed_grant` ledger entry (500 pts)
- 3 products: socks (80 pts), water bottle (150), night vest (220)

Passwords live in `backend/scripts/seed-products.js`.

To fill a single runner account with realistic demo data (11 runs with GPS
routes and splits spread over four weeks, reactions and comments from other
users, an event registration and a club membership):

```powershell
cd backend
node scripts/seed-user-data.js someone@example.com Password123
```

Routes are generated to look like a real track rather than a straight line:
a seeded walk follows straight street blocks, right-angle corners, diagonal cuts
and gradual park bends, then the polyline is rescaled to the exact distance,
sampled every ~14 m and jittered with receiver noise. Most runs are loops that
close within ~15 m of the start; the half marathon is an out-and-back and one
short run is point-to-point. Splits come from an effort curve (slower first
kilometre, mean-reverting surges, final kick) rescaled to the recorded duration,
so they vary by a few seconds per kilometre instead of being uniform. Seeding is
deterministic, so the same account always gets the same routes.

The account is created if it does not exist. Re-running replaces that user's
demo runs rather than duplicating them, and rebuilds that user's ledger from
scratch (welcome bonus + 20 pts per kilometre) so the balance always matches the
runs shown.

---

## 10. Known issues and gotchas

1. **Campus network blocks outbound TCP 27017** — this is the most common
   "database won't connect" cause. Check with
   `Test-NetConnection portquiz.net -Port 27017`; use a phone hotspot on
   mobile data (Wi-Fi *sharing* the campus connection keeps the block).
   Campus Wi-Fi may also isolate clients, so a phone on the same network can
   fail to reach the laptop even when the API is listening.
2. **`API_BASE_URL` resolves automatically** (`src/services/api.ts`): web reuses the
   page hostname, native uses Expo's `hostUri` (the dev machine's LAN IP), with
   `LAN_IP_FALLBACK` as a last resort. If the last resort is stale, update that
   constant. Android emulators may need `10.0.2.2`.
3. **Activity creation is not transactional** — the activity insert, the user
   `$inc` on `stats` and the `run_earned` ledger insert are separate writes; a
   failure between them leaves a run with no points or stats (or points without
   stats).
4. **`earnedPoints` is not persisted** on the Activity document; it exists only
   in the `POST /activities` response, so `GET /activities/recent` cannot show it.
5. **Redemptions require a replica set** — `POST /redemptions` opens a
   transaction, so a standalone `mongod` returns `503`. Atlas (and any
   `replicaSet` URI) works. Run `scripts/backfill-redemptions.js` and
   `scripts/backfill-ledger-chain.js` before starting the server on a database
   that still has pre-voucher / pre-hash rows, otherwise the unique
   `voucherCode`, `idempotencyKey` and `currentHash` indexes cannot build.
6. **Ledger chain lock is in-process** — `withUserLedgerLock` serialises writes
   per user inside one Node process. Running two API instances against the same
   database could fork a user's chain; a shared lock (or a chain-head document
   with compare-and-set) would be needed to scale horizontally.
7. **`GET /api/products` is runner-only** by design; third parties use
   `/api/products/mine`.
8. **No unit-test suite** — the only automated check is
   `scripts/check-redemption-flow.js` (redemptions + hash chain); everything else
   was verified with throwaway scripts and browser checks.
9. **Web tab behaviour** — inactive tab screens stay mounted in the DOM; in the
   browser only the active route should receive taps.
10. **Never give a GeoJSON subdocument a `default` on `type` alone.** An event
    created without a location stored `locationCoordinates: { type: 'Point' }`,
    which the sparse `2dsphere` index rejects on insert
    (`MongoServerError 16755: Point must be an array or object`), failing every
    `POST /events`. The path is now its own `coordinatesSchema` with
    `default: undefined`, so it stays absent until `PUT /events/:id/location`
    sets both values. Also note `$near` cannot be used inside `countDocuments`
    (it becomes an aggregation) — use `find(...).limit(n)`.
11. **Mongoose 9 pre hooks take no `next` callback.** `schema.pre('validate',
    function (next) { ...; next(); })` throws `TypeError: next is not a function`
    at save time; declare the hook with no parameters and let it return (or return a
    promise). `Chat.pairKey` is filled that way.
12. **Image storage is R2 when configured, local disk otherwise.** The image
    normally never passes through Express: the API signs a 15-minute `PUT` URL and
    stores only the returned `fileUrl`, so a URL is accepted only when it belongs
    to the app's own storage (R2 public prefix or `/uploads/`) and contains no
    `..`. The bucket serves public reads (r2.dev) and its CORS rule
    (`init.cors.json`, applied with `PutBucketCors`) allows `PUT` from the Expo
    web origins; the `Content-Type` is part of the signature, so the client must
    send the same one it asked to sign — **never send `Authorization` to a
    presigned URL**, R2 answers 400 ("only one auth mechanism allowed"). Without
    every R2 variable `utils/storage.js` switches to `PUT /api/uploads/local`,
    writing into `backend/uploads` served by `express.static`, so uploads, reads
    and deletes behave identically in development.
13. **Push needs a service-account JSON, but the API must not need it.**
    `utils/firebase.js` initialises `firebase-admin` lazily: with
    `FIREBASE_SERVICE_ACCOUNT_PATH` empty (or pointing at a missing file) it logs one
    warning and `sendPushNotification` returns `{ sent: false, reason: 'not-configured' }`,
    so notifications are still stored and delivered over Socket.io. FCM `data` values
    must be strings, and expired/unknown tokens surface as an error code — the client
    re-registers on next launch.
14. **Socket subscriptions are authenticated with the JWT, not the userId.** Because
    `JWT_SECRET` is set, emitting `authenticate` with only `{ userId }` is rejected
    (`auth_error`); otherwise anyone could listen to another user's notifications. The
    client sends `{ userId, token }` and the server trusts only the token's `id`.

---

## 11. Conventions

Repo instructions (applied automatically by file pattern):

- `.github/instructions/backend.instructions.md` — Mongoose schemas,
  `timestamps: true`, `module.exports`.
- `.github/instructions/frontend.instructions.md` — Expo Router, TypeScript
  function components, `StyleSheet.create`.
- `.github/instructions/design.instructions.md` — the visual contract: theme
  tokens only, the type/spacing/radius scales, required loading/error/empty
  states, themed confirmations (never `Alert.alert`), dark/light parity, en/de
  keys together.
- `frontend/AGENTS.md` — **do not trust Expo APIs from memory**; check the
  installed SDK version and read the matching docs first. Use
  `npx expo install` for dependencies. Run typecheck and lint before finishing.

Library-specific notes:

- **Mongoose 9** — `findOneAndUpdate` uses `returnDocument: 'after'`
  (`new: true` is deprecated); prefer `validate()` over `validateSync()`.
- **Express 5** — async handlers must catch and respond themselves.
- **i18n-js 4** — locale is assigned inside `t()` so the first render after a
  language switch is already correct.
- **expo-camera** — `CameraView` + `useCameraPermissions`; QR scanning only works
  on a device, so `scanner.tsx` shows a web/denied-camera fallback with a manual
  user-id field. `react-native-qrcode-svg` (with `react-native-svg`) renders the
  runner's own code on a white plate so it stays scannable in dark mode.
- **expo-secure-store** has no web implementation — always go through
  `src/lib/storage.ts`.

---

## 12. Git hygiene

Root `.gitignore` covers `node_modules`, every `*.env` file
(`backend/.env`, `backend/atlas-credentials.env`), Expo/build output
(`.expo/`, `dist/`, `web-build/`), native folders, logs, OS/editor files,
scratch files, and raw chat exports (`chat.json`, `chat-history.md`).

Never commit: connection strings, `JWT_SECRET`, seed passwords for real
accounts, or exported transcripts.
