# Entity–Relationship Diagram (ERD)

**Project:** Running for Earning
**Database:** MongoDB Atlas (Mongoose 9) — database name derived from `MONGODB_URI`
**Collections:** 16 · **Relationships:** 31 · **Verified against:** the live database (collection names, document counts and index definitions were read back from Atlas, not guessed from the models)

> **How to view.** The diagrams below are [Mermaid](https://mermaid.js.org/syntax/entityRelationshipDiagram.html).
> GitHub, GitLab, VS Code (Markdown preview), Obsidian and JetBrains IDEs render them natively.
> For a drag-and-drop canvas, import [`erd.dbml`](./erd.dbml) into <https://dbdiagram.io>.

---

## Contents

1. [How to read the diagram](#1-how-to-read-the-diagram)
2. [Figure 1 — relationship map](#2-figure-1--relationship-map)
3. [Figure 2 — full ERD (all fields)](#3-figure-2--full-erd-all-fields)
4. [Relationship reference](#4-relationship-reference)
5. [Connection tree](#5-connection-tree)
6. [Embedded documents (not collections)](#6-embedded-documents-not-collections)
7. [Enumerations](#7-enumerations)
8. [Denormalised & derived data](#8-denormalised--derived-data)
9. [Index catalogue](#9-index-catalogue)
10. [MongoDB semantics that matter for this ERD](#10-mongodb-semantics-that-matter-for-this-erd)

---

## 1. How to read the diagram

| Symbol | Meaning |
| --- | --- |
| `\|\|` | exactly one |
| `\|o` | zero or one |
| `}\|` | one or more |
| `}o` | zero or more |
| `PK` | primary key (`_id`, always an `ObjectId`) |
| `FK` | reference to another collection's `_id` |
| `UK` | unique index |

MongoDB has no foreign-key constraint, so every `FK` in this document is an
**application-level reference** — a field declared `ref: 'Model'` in Mongoose and
populated by the route handlers. The database will happily store a dangling id;
enforcement, cascades and cleanup live in `backend/routes/*.js`.

Entity names are the real **collection names** (`Organization` → `organizations`),
so the diagram can be read straight against `db.collection(...)` calls.

---

## 2. Figure 1 — relationship map

Entities and cardinality only — the shape of the schema at a glance.

```mermaid
erDiagram
    USERS ||--o{ ACTIVITIES : "publishes"
    USERS ||--o{ REACTIONS : "reacts"
    USERS ||--o{ COMMENTS : "writes"
    USERS ||--o{ USERS : "followers / following"
    USERS ||--o{ USERBADGES : "earns"
    USERS ||--o{ ORGANIZATIONS : "creates"
    USERS ||--o{ ORGANIZATIONMEMBERS : "joins"
    USERS ||--o{ EVENTS : "creates"
    USERS ||--o{ EVENTPARTICIPANTS : "registers"
    USERS ||--o{ PRODUCTS : "sells"
    USERS ||--o{ REDEMPTIONS : "redeems"
    USERS ||--o{ POINTLEDGERS : "owns"
    USERS }o--o{ CHATS : "participates"
    USERS ||--o{ MESSAGES : "sends"
    USERS }o--o{ MESSAGES : "readBy / wrappedKeys"
    USERS ||--o{ NOTIFICATIONS : "receives"

    ACTIVITIES ||--o{ REACTIONS : "collects"
    ACTIVITIES ||--o{ COMMENTS : "collects"

    BADGES ||--o{ USERBADGES : "awarded as"

    ORGANIZATIONS ||--o{ ORGANIZATIONMEMBERS : "has members"
    ORGANIZATIONS ||--o{ EVENTS : "hosts"
    ORGANIZATIONS ||--o| CHATS : "club room"

    EVENTS ||--o{ EVENTPARTICIPANTS : "has"
    EVENTS ||--o{ USERBADGES : "awarded at"

    PRODUCTS ||--o{ REDEMPTIONS : "redeemed as"

    POINTLEDGERS ||--o| POINTLEDGERS : "prevHash chain"

    CHATS ||--o{ MESSAGES : "contains"
    CHATS ||--o| MESSAGES : "lastMessage"
```

### Domain clusters

```mermaid
flowchart LR
    subgraph identity["Identity & social"]
        U[users]
    end
    subgraph running["Running & social feed"]
        A[activities]
        R[reactions]
        C[comments]
        B[badges]
        UB[userbadges]
    end
    subgraph clubs["Clubs & events"]
        O[organizations]
        OM[organizationmembers]
        E[events]
        EP[eventparticipants]
    end
    subgraph rewards["Rewards & points"]
        P[products]
        RD[redemptions]
        PL[pointledgers]
    end
    subgraph comms["Messaging & notifications"]
        CH[chats]
        MS[messages]
        N[notifications]
    end

    U --> A
    A --> R
    A --> C
    U --> B
    B --> UB
    U --> O
    O --> OM
    U --> OM
    O --> E
    E --> EP
    U --> EP
    E --> UB
    U --> P
    P --> RD
    U --> RD
    U --> PL
    U --> CH
    O --> CH
    CH --> MS
    U --> MS
    U --> N
```

---

## 3. Figure 2 — full ERD (all fields)

Every field, its type, its keys, and the constraints declared on the schema.
Array fields use `[]`; embedded objects are marked `object` and expanded in
[§6](#6-embedded-documents-not-collections).

```mermaid
erDiagram
    USERS ||--o{ ACTIVITIES : "userId"
    USERS ||--o{ REACTIONS : "userId"
    USERS ||--o{ COMMENTS : "userId"
    USERS ||--o{ USERS : "followers[] / following[]"
    USERS ||--o{ USERBADGES : "userId"
    USERS ||--o{ ORGANIZATIONS : "createdBy"
    USERS ||--o{ ORGANIZATIONMEMBERS : "userId"
    USERS ||--o{ EVENTPARTICIPANTS : "userId"
    USERS ||--o{ PRODUCTS : "createdBy"
    USERS ||--o{ REDEMPTIONS : "userId"
    USERS ||--o{ POINTLEDGERS : "userId"
    USERS }o--o{ CHATS : "participants[]"
    USERS ||--o{ CHATS : "createdBy"
    USERS ||--o{ MESSAGES : "senderId"
    USERS }o--o{ MESSAGES : "readBy[] / wrappedKeys[]"
    USERS ||--o{ NOTIFICATIONS : "recipientId"
    USERS ||--o{ EVENTS : "createdBy / photos[].uploadedBy"

    ACTIVITIES ||--o{ REACTIONS : "activityId"
    ACTIVITIES ||--o{ COMMENTS : "activityId"

    BADGES ||--o{ USERBADGES : "badgeId"

    ORGANIZATIONS ||--o{ ORGANIZATIONMEMBERS : "organizationId"
    ORGANIZATIONS ||--o{ EVENTS : "organizationId"
    ORGANIZATIONS ||--o| CHATS : "organizationId"

    EVENTS ||--o{ EVENTPARTICIPANTS : "eventId"
    EVENTS ||--o{ USERBADGES : "eventId"

    PRODUCTS ||--o{ REDEMPTIONS : "productId"

    POINTLEDGERS ||--o| POINTLEDGERS : "prevHash -> currentHash"

    CHATS ||--o{ MESSAGES : "chatId"
    CHATS ||--o| MESSAGES : "lastMessage"

    USERS {
        ObjectId id PK "_id"
        string username "required, trimmed"
        string email UK "required, unique, lowercase"
        string password "bcrypt hash, 10 rounds; stripped by toJSON()"
        string role "enum admin|runner|third_party, default runner"
        string avatarUrl "nullable, object-storage URL"
        object stats "embedded: totalRuns, totalDistanceKm, totalTimeMinutes"
        boolean isBanned "default false"
        date bannedAt "nullable"
        string chatPublicKey "X25519 public key, nullable, set once"
        string deviceToken "Expo/FCM push token, nullable"
        boolean isOnboarded "default false"
        string bio "default empty, max 280"
        ObjectId[] followers FK "ref USERS, mirrored by following"
        ObjectId[] following FK "ref USERS, mirrored by followers"
        object healthProfile "embedded, nullable: age, gender, weightKg, heightCm, weeklyGoalKm"
        ObjectId[] badges FK "denormalised mirror of USERBADGES.badgeId"
        date createdAt
        date updatedAt
    }

    ACTIVITIES {
        ObjectId id PK "_id"
        ObjectId userId FK "required, ref USERS"
        number distanceKm "required, min 0"
        number durationMinutes "required, min 0"
        string averagePace "string like 5:21, nullable"
        object routeGeoJSON "GeoJSON LineString, nullable"
        object[] splits "embedded km/pace per completed kilometre"
        string[] images "object-storage URLs"
        string visibility "enum public|private|followers, default public"
        string status "enum pending|processing|completed|rejected|failed, default completed"
        number earnedPoints "int, default 0; mirrors the run_earned ledger entry"
        date processedAt "nullable, set when the processor settles the run"
        string rejectionReason "nullable, reason for rejected|failed"
        date createdAt
        date updatedAt
    }

    REACTIONS {
        ObjectId id PK "_id"
        ObjectId activityId FK "required, ref ACTIVITIES"
        ObjectId userId FK "required, ref USERS"
        string type "enum like|clap|fire, default like"
        date createdAt
        date updatedAt
    }

    COMMENTS {
        ObjectId id PK "_id"
        ObjectId activityId FK "required, ref ACTIVITIES"
        ObjectId userId FK "required, ref USERS"
        string text "required, max 500"
        date createdAt
        date updatedAt
    }

    BADGES {
        ObjectId id PK "_id"
        string name UK "required, unique, catalogue identifier"
        string description "nullable"
        string iconUrl "nullable"
        date createdAt
        date updatedAt
    }

    USERBADGES {
        ObjectId id PK "_id"
        ObjectId userId FK "required, ref USERS"
        ObjectId badgeId FK "required, ref BADGES"
        ObjectId eventId FK "nullable, ref EVENTS, set on check-in"
        date awardedAt "default now"
        date createdAt
        date updatedAt
    }

    ORGANIZATIONS {
        ObjectId id PK "_id"
        string name "required, trimmed"
        string description "nullable"
        string logoUrl "nullable"
        ObjectId createdBy FK "required, ref USERS"
        date createdAt
        date updatedAt
    }

    ORGANIZATIONMEMBERS {
        ObjectId id PK "_id"
        ObjectId organizationId FK "required, ref ORGANIZATIONS"
        ObjectId userId FK "required, ref USERS"
        string status "enum pending|approved|rejected, default pending"
        string orgRole "enum member|manager|owner, default member"
        date joinedAt "default now"
        date createdAt
        date updatedAt
    }

    EVENTS {
        ObjectId id PK "_id"
        string title "required, trimmed"
        string description "nullable"
        date date "required, future on create"
        string location "required, display text"
        number distanceKm "required, min 0"
        ObjectId organizationId FK "nullable, ref ORGANIZATIONS"
        ObjectId createdBy FK "required, ref USERS"
        number maxParticipants "default 0, 0 means unlimited"
        object locationCoordinates "nullable GeoJSON Point [lng, lat], 2dsphere"
        string coverPhotoUrl "nullable"
        object[] photos "embedded: url, uploadedBy, createdAt"
        date createdAt
        date updatedAt
    }

    EVENTPARTICIPANTS {
        ObjectId id PK "_id"
        ObjectId eventId FK "required, ref EVENTS"
        ObjectId userId FK "required, ref USERS"
        string status "enum registered|cancelled, default registered"
        date registeredAt "default now"
        date createdAt
        date updatedAt
    }

    PRODUCTS {
        ObjectId id PK "_id"
        string name "required, trimmed"
        string description "nullable"
        string imageUrl "nullable, object-storage URL"
        number pointsCost "required, min 1"
        number stock "default 0, min 0"
        ObjectId createdBy FK "required, ref USERS"
        boolean isActive "default true"
        date createdAt
        date updatedAt
    }

    REDEMPTIONS {
        ObjectId id PK "_id"
        ObjectId userId FK "required, ref USERS"
        ObjectId productId FK "required, ref PRODUCTS"
        number pointsSpent "required, min 1"
        string idempotencyKey "client retry token"
        string voucherCode UK "required, unique, uppercase"
        date usedAt "nullable"
        string status "enum active|used|expired, default active"
        date createdAt
        date updatedAt
    }

    POINTLEDGERS {
        ObjectId id PK "_id"
        ObjectId userId FK "required, ref USERS"
        number delta "signed: positive earns, negative spends"
        string reason "required, human readable"
        string prevHash "hash of the previous entry"
        string currentHash UK "required, unique, commits to prevHash"
        number nonce "default 0, reserved"
        date createdAt
        date updatedAt
    }

    CHATS {
        ObjectId id PK "_id"
        string kind "enum direct|group|organization, default direct"
        ObjectId[] participants FK "ref USERS, direct = exactly 2"
        string name "group/club title, nullable"
        ObjectId organizationId FK "nullable, ref ORGANIZATIONS"
        ObjectId createdBy FK "nullable, ref USERS"
        string pairKey UK "unique: sorted pair, org:id, or group:id"
        ObjectId lastMessage FK "nullable, ref MESSAGES"
        date createdAt
        date updatedAt
    }

    MESSAGES {
        ObjectId id PK "_id"
        ObjectId chatId FK "required, ref CHATS"
        ObjectId senderId FK "required, ref USERS"
        string text "nullable, plain message body (max 2000)"
        string scheme "legacy, enum x25519-v1"
        string ciphertext "legacy, nullable"
        string nonce "legacy, nullable"
        string senderKey "legacy, nullable"
        string wrappedKey "legacy, nullable"
        string keyNonce "legacy, nullable"
        object[] wrappedKeys "legacy embedded: userId, key, nonce"
        ObjectId[] readBy FK "ref USERS"
        date createdAt
        date updatedAt
    }

    NOTIFICATIONS {
        ObjectId id PK "_id"
        ObjectId recipientId FK "required, ref USERS"
        string type "enum comment|badge|redemption|system"
        string title "required, max 120"
        string body "required, max 500"
        object data "Map of string to string, reused as FCM data"
        date readAt "nullable, null means unread"
        date createdAt
        date updatedAt
    }
```

---

## 4. Relationship reference

`Cascade` column = what the code does when the parent is deleted (MongoDB will
not do it for you).

| # | Parent | Child | Field | Cardinality | Required | Cascade on parent delete |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `users` | `activities` | `userId` | 1 : 0..N | yes | `admin.js` deletes the user's activities |
| 2 | `activities` | `reactions` | `activityId` | 1 : 0..N | yes | not cascaded (activity delete is not exposed) |
| 3 | `users` | `reactions` | `userId` | 1 : 0..N | yes | deleted with the user |
| 4 | `activities` | `comments` | `activityId` | 1 : 0..N | yes | not cascaded |
| 5 | `users` | `comments` | `userId` | 1 : 0..N | yes | deleted with the user |
| 6 | `users` | `users` | `followers[]` / `following[]` | M : N (self) | — | user id pulled from every other document |
| 7 | `users` | `userbadges` | `userId` | 1 : 0..N | yes | deleted with the user |
| 8 | `badges` | `userbadges` | `badgeId` | 1 : 0..N | yes | badges are seed data, never deleted |
| 9 | `events` | `userbadges` | `eventId` | 1 : 0..N | no | badge survives; it records where it was earned |
| 10 | `users` | `organizations` | `createdBy` | 1 : 0..N | yes | club kept for its members, reference left dangling by design |
| 11 | `organizations` | `organizationmembers` | `organizationId` | 1 : 0..N | yes | one membership row per user, unique together |
| 12 | `users` | `organizationmembers` | `userId` | 1 : 0..N | yes | membership rows deleted with the user |
| 13 | `organizations` | `events` | `organizationId` | 1 : 0..N | no | event kept, club link left dangling |
| 14 | `users` | `events` | `createdBy` | 1 : 0..N | yes | event kept (participants still need it) |
| 15 | `events` | `eventparticipants` | `eventId` | 1 : 0..N | yes | one registration per user, unique together |
| 16 | `users` | `eventparticipants` | `userId` | 1 : 0..N | yes | registrations deleted with the user |
| 17 | `users` | `products` | `createdBy` | 1 : 0..N | yes | product kept, vendor link left dangling |
| 18 | `products` | `redemptions` | `productId` | 1 : 0..N | yes | history kept even if the product disappears |
| 19 | `users` | `redemptions` | `userId` | 1 : 0..N | yes | deleted with the user |
| 20 | `users` | `pointledgers` | `userId` | 1 : 0..N | yes | deleted with the user |
| 21 | `pointledgers` | `pointledgers` | `prevHash` → `currentHash` | chain, 1 : 0..1 | yes | append-only; deleting a row breaks verification |
| 22 | `users` | `chats` | `participants[]` | M : N | yes | not cascaded (not exposed) |
| 23 | `organizations` | `chats` | `organizationId` | 1 : 0..1 | no | at most one club room per organisation |
| 24 | `users` | `chats` | `createdBy` | 1 : 0..N | no | informational |
| 25 | `chats` | `messages` | `chatId` | 1 : 0..N | yes | not cascaded |
| 26 | `users` | `messages` | `senderId` | 1 : 0..N | yes | messages are immutable |
| 27 | `chats` | `messages` | `lastMessage` | 1 : 0..1 | no | denormalised pointer for the inbox |
| 28 | `users` | `messages` | `readBy[]` | M : N | — | read receipts |
| 29 | `users` | `messages` | `wrappedKeys[].userId` | M : N | — | one sealed content key per participant |
| 30 | `users` | `notifications` | `recipientId` | 1 : 0..N | yes | inbox is per user |
| 31 | `users` | `events` | `photos[].uploadedBy` | 1 : 0..N | yes | embedded, so it rides on the event |

---

## 5. Connection tree

The same graph as a hierarchy — handy when tracing a cascade by hand.

```
users (root of almost everything)
├── activities ──┬── reactions        (activityId, unique per user)
│                └── comments         (activityId)
├── reactions                         (userId)
├── comments                          (userId)
├── users                             (followers[] / following[] — self, M:N)
├── userbadges ─── badges             (badgeId, unique per user)
│             └── events              (eventId, optional — where it was earned)
├── pointledgers ── pointledgers      (prevHash → currentHash, hash chain)
├── organizations ─┬── organizationmembers ── users   (M:N through the join)
│                  ├── events
│                  └── chats          (one club room per club)
├── events ────────┬── eventparticipants ── users      (M:N through the join)
│                  └── photos[].uploadedBy
├── products ──────── redemptions
├── chats (participants[] M:N)
│   ├── messages (chatId)
│   └── lastMessage → messages        (denormalised, optional)
├── messages (senderId, readBy[], wrappedKeys[].userId)
└── notifications (recipientId)
```

---

## 6. Embedded documents (not collections)

Stored inside their parent. No `_id` of their own (`_id: false`), so they cannot
be referenced from another document.

| Parent field | Shape | Constraints |
| --- | --- | --- |
| `users.stats` | `{ totalRuns, totalDistanceKm, totalTimeMinutes }` | all numbers, `min 0`, default `0` |
| `users.healthProfile` | `{ age, gender, weightKg, heightCm, weeklyGoalKm }` | `age` 10–100, `weightKg` 25–300, `heightCm` 100–250, `weeklyGoalKm` 0–500, `gender` enum; whole object nullable |
| `activities.splits[]` | `{ km, pace }` | `km` required, `min 1`; `pace` required string (`5:21`) |
| `activities.routeGeoJSON` | GeoJSON `LineString` | free-form `Object`, nullable |
| `events.locationCoordinates` | `{ type: 'Point', coordinates: [lng, lat] }` | `coordinates` required; path absent until a location is set; sparse `2dsphere` index |
| `events.photos[]` | `{ url, uploadedBy → users, createdAt }` | `url` and `uploadedBy` required; R2/local URL only |
| `messages.wrappedKeys[]` | `{ userId → users, key, nonce }` | all required; one entry per participant |
| `notifications.data` | `Map<string, string>` | flat, string-only so it can be reused as the FCM payload |

---

## 7. Enumerations

| Collection.field | Values |
| --- | --- |
| `users.role` | `admin`, `runner`, `third_party` |
| `users.healthProfile.gender` | `male`, `female`, `other`, `unspecified` |
| `activities.visibility` | `public`, `private`, `followers` |
| `reactions.type` | `like`, `clap`, `fire` |
| `organizationmembers.status` | `pending`, `approved`, `rejected` |
| `organizationmembers.orgRole` | `member`, `manager`, `owner` |
| `eventparticipants.status` | `registered`, `cancelled` |
| `redemptions.status` | `active`, `used`, `expired` |
| `chats.kind` | `direct`, `group`, `organization` |
| `messages.scheme` | `x25519-v1` |
| `notifications.type` | `comment`, `badge`, `redemption`, `system` |

---

## 8. Denormalised & derived data

Fields that duplicate a relationship on purpose. They are the most likely place
for the ERD and the real data to disagree, so they are listed explicitly.

| Field | Duplicates | Kept in sync by |
| --- | --- | --- |
| `users.followers[]` / `users.following[]` | the same edge, stored on both sides | `POST /users/:id/follow` writes both arrays; `DELETE /users/:id` `$pull`s from everyone |
| `users.badges[]` | `userbadges` rows | `POST /organizer/scan-user` pushes the badge id when awarding |
| `users.stats` | `activities` aggregates | `POST /activities` `$inc`s the three counters |
| `chats.lastMessage` | newest `messages` row for the chat | `POST /chats/:chatId/messages` sets it and bumps `updatedAt` |
| `events.coverPhotoUrl` | first (or chosen) `events.photos[].url` | confirm/delete photo routes re-point it |
| `redemptions.pointsSpent` | the matching negative `pointledgers.delta` | `POST /redemptions` writes both inside one transaction |

---

## 9. Index catalogue

Read back from Atlas (`listIndexes()`), so this is the deployed state rather than
the declaration. Every collection also has the implicit `{_id}` index.

| Collection | Indexes |
| --- | --- |
| `users` | `{email: 1}` **unique** |
| `activities` | `{userId: 1}`, `{userId: 1, createdAt: -1}`, `{visibility: 1, createdAt: -1}`, `{status: 1, createdAt: -1}` |
| `reactions` | `{activityId: 1}`, `{userId: 1}`, `{activityId: 1, userId: 1}` **unique** |
| `comments` | `{activityId: 1}`, `{userId: 1}`, `{activityId: 1, createdAt: 1}` |
| `badges` | `{name: 1}` **unique** |
| `userbadges` | `{userId: 1}`, `{badgeId: 1}`, `{userId: 1, badgeId: 1}` **unique**, `{userId: 1, awardedAt: -1}` |
| `organizations` | `{createdBy: 1}` |
| `organizationmembers` | `{organizationId: 1}`, `{userId: 1}`, `{organizationId: 1, userId: 1}` **unique** |
| `events` | `{organizationId: 1}`, `{createdBy: 1}`, `{date: 1}`, `{locationCoordinates: "2dsphere"}` **sparse** |
| `eventparticipants` | `{eventId: 1}`, `{userId: 1}`, `{eventId: 1, userId: 1}` **unique** |
| `products` | `{createdBy: 1}`, `{isActive: 1, stock: 1, pointsCost: 1}` |
| `redemptions` | `{userId: 1}`, `{userId: 1, createdAt: -1}`, `{userId: 1, idempotencyKey: 1}` **unique**, `{voucherCode: 1}` **unique** |
| `pointledgers` | `{userId: 1}`, `{userId: 1, createdAt: -1}`, `{currentHash: 1}` **unique** |
| `chats` | `{pairKey: 1}` **unique**, `{participants: 1, updatedAt: -1}`, `{kind: 1}` |
| `messages` | `{chatId: 1}`, `{senderId: 1}`, `{chatId: 1, createdAt: 1}` |
| `notifications` | `{recipientId: 1}`, `{recipientId: 1, createdAt: -1}` |

**Why some uniques exist:**

- `reactions {activityId, userId}` and `organizationmembers {organizationId, userId}`,
  `eventparticipants {eventId, userId}`, `userbadges {userId, badgeId}` — enforce
  "at most one row per pair" without a separate constraint mechanism.
- `redemptions {userId, idempotencyKey}` — a retried checkout returns the first
  redemption instead of spending points twice.
- `chats {pairKey}` — a unique multikey index on `participants` **cannot** do this
  (each user id appears in many rooms), so a derived key is stored instead:
  direct → `"<idA>:<idB>"` sorted, club → `"org:<organizationId>"`,
  group → `"group:<randomObjectId>"`.

---

## 10. MongoDB semantics that matter for this ERD

1. **No referential integrity.** Every `FK` is a convention. Nothing stops
   `activities.userId` from pointing at a deleted user; `GET /feed` therefore
   populates defensively and renders `Unknown` for a missing author.
2. **Deletes are explicit.** `DELETE /admin/users/:id` fans out over activities,
   reactions, comments, redemptions, memberships, ledger rows and badges (see
   [§4](#4-relationship-reference)). Anything not in that list — chats,
   messages, notifications — is left alone.
3. **The ledger is an append-only chain, not a tree.** `prevHash` holds the
   previous entry's `currentHash` (itself unique), so entries form one chain per
   user. Editing or removing a row invalidates `GET /ledger/verify`.
4. **Messages are plain text.** `messages.text` holds the message body so every
   participant sees it; the legacy encrypted envelope columns are kept nullable
   for rows written by older clients.
5. **Points live only in `pointledgers`.** `users.points` was removed; any balance
   is `$sum` over `delta`, and `users.stats` is a separate run-tally that never
   holds points.
6. **Transactions are used for money-like writes.** Redemption does the stock
   decrement, ledger append and redemption insert in one session, which is why
   `redemptions` and `pointledgers` must stay consistent — an invariant code has
   to uphold, not the schema.
7. **`heatmap_cells` is derived, not part of the model.** It is maintained by
   `spark/heatmap_stream.py` (incrementally, from the `heatmap-events` Kafka
   topic) and rebuilt from scratch by `spark/heatmap_job.py`, so nothing in the
   API writes it — one row per H3 hexagon:
   `{h3_index (unique), point_count, user_count, center_lat, center_lng}`.
   Every cell the jobs see is stored; `GET /api/heatmap` applies the k-anonymity
   floor (`user_count >= 3`) at read time, so a hexagon is only served once at
   least three distinct runners have passed through it. The stream's exact
   distinct-runner ledger is `heatmap_cell_users` (`{h3_index, user_id}` unique)
   and its idempotency claims live in `heatmap_processed_activities`
   (`{activityId}` unique).
