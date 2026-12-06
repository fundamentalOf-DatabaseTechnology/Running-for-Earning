# Sprint 1 — Auth, Onboarding, Profile/Ledger, Atomic Redemption, My Rewards Wallet

| Field | Value |
|---|---|
| Ticket | S1 (Sprint 1, five epics: E1 Auth, E2 Onboarding, E3 Profile/Ledger, E4 Atomic Redemption, E5 Wallet) |
| Status | **SPRINT 1 COMPLETE** (2026-12-06). QA passed (54/54 integration tests on real PostgreSQL 16) and the PO signed off. The gaps listed under [QA results → Not covered](#qa-not-covered) carry over to the Sprint 2 backlog. |
| Owner (current) | PO |
| Next role | **None**: Sprint 1 is closed. The BA picks up Sprint 2 (carry-over: the QA not-covered list; open Q-16, Q-17, Q-18, Q-28; the npm audit findings on build/test tooling). |
| Date | 2026-12-06 |
| Stack | React 18 + Vite, Express + Node 22 (TypeScript per Doc §2), PostgreSQL 16, `pg` driver, no ORM, parameterized SQL only |
| Sources | **BRD** = `project-docs/running_rewards_app_brd_v1_0.html` (content v1.2). **ER** = `project-docs/WhatsApp Image 2026-12-06 at 01.09.11.jpeg` (Physical ER, as built). **Doc** = `project-docs/running_earning_documentation.html`. **Mock** = `project-docs/running_rewards_web_application_mvp.html`. **Deck** = `project-docs/Running for Earning — Midterm Architecture Review.pdf` |
| PO decisions (2026-12-06) | Q-1 rebuild from scratch; Q-4 **no pagination** (D6 stands); Q-8 lock `users` then `reward_items`; Q-9 **FIFO expiry, deduct unspent only**; Q-22 wallet in scope (E5); Q-31 voucher expiry computed live from the join (no snapshot column in Sprint 1); Q-32 repeat mark-as-used returns 409 `ALREADY_USED`; Q-33 `created_at`; Q-34 both fulfillment types can be marked used. See [Open Questions](#open-questions--assumptions). |
| Precedence | BRD and ER are authoritative. Each conflict is logged in [Open Questions](#open-questions--assumptions). Every item marked **[A-n]** is a BA assumption, explained there. |

---

## 0. Cross-cutting conventions (all epics)

- **Base URL**: `/api` (Doc §5). The API runs on `:4000` and the Vite client on `:5173`. Every client `fetch` uses `credentials: 'include'`. CORS reflects the allowed origin `http://localhost:5173` with `credentials: true` (Doc §7, §8).
- **Error envelope** (every non-2xx response; Doc §5 says errors are always JSON objects with `error`):
  ```json
  { "error": "Human-readable message", "code": "MACHINE_CODE", "fields": { "email": "Invalid email" } }
  ```
  `fields` appears only on validation errors. A global error handler converts malformed JSON into `400 MALFORMED_JSON`, and any unhandled error into `500 INTERNAL_ERROR`. Responses never carry stack traces or HTML (Doc §8; Deck p.3 "JSON error handler"). The `code` field is **[A-1]**.
- **Identity** always comes from the session and never from a request body or query (Doc §6.1, §8). No endpoint may accept a `user_id` parameter.
- **Guarded endpoints**: a missing, invalid or expired session returns `401 UNAUTHENTICATED`.
- **Serialization**: `date_of_birth` is a `"YYYY-MM-DD"` string with no timezone shift (Doc §9 dob-serialization test). Configure `pg` type parser 1082 to return the raw string. `NUMERIC` columns are emitted as JSON numbers, not strings. Timestamps are ISO-8601 UTC.
- **Schema bootstrap**: `src/server/schema.sql` is idempotent (`CREATE … IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION`, `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER`) and runs at server startup through `ensureSchema()` (Doc §1, §3; ADR-0010). The project is greenfield, so the backfill `UPDATE point_ledger …` in Doc §4.3 is **forbidden** (see Q-20).
- **Ledger write rule (global invariant)**: every transaction that INSERTs into `point_ledger` must first run `SELECT id FROM users WHERE id = $1 FOR UPDATE`. This serializes all balance-changing work per user. The lock order is always **users → reward_items** to avoid deadlocks **[A-2]** (Q-8, decided).

---

## Epic E1 — Authentication and sessions

### User stories
- **US-01** (BRD §3): As a runner, I want to log in with my email and password so that I can securely access my account.
- **E1-S2** (BRD §4.1 note "Registration (Create Account) … delivered"; Doc §5): As a new runner, I want to create an account with my email, password and display name so that I can start onboarding.
- **E1-S3** (BRD FR-1.4): As a runner, I want my session to persist until I log out or stay inactive for 24 h, so that I don't have to log in on every visit.
- **E1-S4** (BRD FR-1.2): As a runner, I want my account protected against password guessing.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R1.1 | Password must have ≥ 8 characters, ≥ 1 uppercase letter `[A-Z]`, ≥ 1 digit `[0-9]`, and at most 128 characters **[A-3]**. Validated live on the client and re-validated on the server. | BRD FR-1.2, §4.1 note |
| R1.2 | Email is normalized with `trim()` and then lowercased. Uniqueness is case-insensitive. Maximum 254 characters with a basic `local@domain.tld` format **[A-3]**. | Doc §4.3, §6.1 |
| R1.3 | Passwords are hashed with scrypt N=16384, r=8, p=1, a 64-byte key and a random 16-byte salt. The stored format is `scrypt$16384$8$1$<saltHex>$<hashHex>`. Verification uses `crypto.timingSafeEqual`. | Doc §8; ADR-0005 |
| R1.4 | Session token: 32 random bytes (`crypto.randomBytes(32)`), base64url-encoded in the cookie. The DB stores only `sha256(token)` as 64 lowercase hex characters. | Doc §6.1, §8; ADR-0004; ER `sessions.token_hash CHAR(64)` |
| R1.5 | Cookie: `rr_session=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`, plus `Secure` when `NODE_ENV=production` **[A-4]**. No JWT anywhere. | CLAUDE.md; Doc §6.1, §8, §13; BRD FR-1.4 |
| R1.6 | Sliding expiry: every authenticated request runs `UPDATE sessions SET expires_at = now() + interval '24 hours'` and re-sends the cookie with `Max-Age=86400` **[A-5]**. | Doc §4.2, §6.1 |
| R1.7 | Lockout: 5 consecutive failures for one `email_norm` lock that email for 15 minutes. A success resets the counter. Unknown emails are tracked the same way, so the lock reveals nothing. While locked, even a correct password is rejected. After `locked_until` passes, the next failure starts again at count 1. | BRD FR-1.2, §4.1 note; Doc §4.2, §8; ADR-0006 |
| R1.8 | Login failures are enumeration-safe: a wrong password and an unknown email return the same status, body and approximate timing. For an unknown email the server still runs a scrypt verify against a dummy hash. | BRD §4.1 note; Doc §8 |
| R1.9 | Registration creates the user with `is_onboarded = false`, starts a session immediately, and the client routes into onboarding. | Doc §5, §6.2 |

### API contract

**POST `/api/auth/register`** (no auth)
```json
// request
{ "email": "alex@example.com", "password": "Runner123", "display_name": "Alex Rivera" }
// 201 Created  + Set-Cookie: rr_session=…
{ "user": { "id": 1, "email": "alex@example.com", "display_name": "Alex Rivera", "gender": null,
            "date_of_birth": null, "weight_kg": null, "height_cm": null, "weekly_goal_km": null,
            "is_onboarded": false, "created_at": "2026-12-06T10:00:00.000Z" },
  "balance": 0 }
```
| Status | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` (with `fields`) | Email missing or malformed, password breaks R1.1, display_name empty or longer than 50 characters after trim **[A-3]** |
| 409 | `EMAIL_TAKEN` | `lower(email)` already exists. The `users_email_uq` violation (SQLSTATE 23505) is mapped to this code, including under a race. |

**POST `/api/auth/login`** (no auth)
```json
// request
{ "email": "alex@example.com", "password": "Runner123" }
// 200 OK + Set-Cookie: rr_session=…
{ "user": { …same shape… }, "balance": 250 }
```
| Status | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Email or password missing, or not a string |
| 401 | `INVALID_CREDENTIALS` | Wrong password or unknown email. Message: "Invalid email or password." |
| 423 | `ACCOUNT_LOCKED` | `locked_until > now()`. Body adds `"retry_after_seconds": <int>`. Doc §5 calls this "423-style" **[A-6]**. |

The algorithm runs in this order:
1. Normalize the email.
2. Read `login_attempts`. If `locked_until > now()`, return 423 without incrementing.
3. Look up the user.
4. Verify the password with scrypt (using the dummy hash for an unknown email).
5. On failure, run one atomic UPSERT on `login_attempts` that increments `failed_count`, resets it to 1 if a previous lock has expired, and sets `locked_until = now() + interval '15 minutes'` when the new count reaches 5. Then return 401. The 5th failure itself returns 401, and later attempts return 423.
6. On success, `DELETE FROM login_attempts WHERE email_norm = $1`.
7. If the request carried a valid `rr_session`, delete that old session row (session rotation **[A-7]**).
8. Insert a new session and set the cookie.

**POST `/api/auth/logout`** (cookie optional)
- `204 No Content`. Deletes the session row matching the cookie's hash and clears the cookie (`Max-Age=0`). This call is idempotent: with no cookie or an invalid one it still returns 204 and clears the cookie **[A-8]**.

**GET `/api/auth/me`** (cookie)
```json
// 200 OK (sliding expiry renewed, cookie re-issued)
{ "user": { …same shape… }, "balance": 250 }
```
- `401 UNAUTHENTICATED`: no cookie, unknown hash, or `expires_at <= now()`. On an expired or unknown token the server also deletes any matching row and clears the cookie.
- `balance` = `COALESCE(SUM(delta),0)`, computed after the expiry-adjustment pass (E3 R3.4) (Doc §5 "Current user (+ balance)").

**Auth middleware** (`requireSession`): hash the cookie, then run `SELECT s.id, s.user_id FROM sessions s WHERE s.token_hash = $1 AND s.expires_at > now()`, then slide the expiry, then set `req.userId`.

### DB tables touched (PostgreSQL 16 DDL spec; ER "users", "sessions", "login_attempts")
```sql
CREATE TABLE IF NOT EXISTS users (
  id              SERIAL       PRIMARY KEY,
  email           TEXT         NOT NULL,                       -- stored normalized (trim+lower)
  password_hash   TEXT         NOT NULL,                       -- scrypt$N$r$p$salt$hash
  display_name    VARCHAR(50)  NOT NULL,
  gender          VARCHAR(20)  NULL
    CONSTRAINT users_gender_chk CHECK (gender IN ('female','male','non_binary','prefer_not_to_say')),
  date_of_birth   DATE         NULL,                           -- NULL until onboarding (ER "DATE NULL")
  weight_kg       NUMERIC(5,1) NULL CONSTRAINT users_weight_chk CHECK (weight_kg BETWEEN 20 AND 300),
  height_cm       NUMERIC(5,1) NULL CONSTRAINT users_height_chk CHECK (height_cm BETWEEN 50 AND 272),
  weekly_goal_km  NUMERIC(5,1) NULL CONSTRAINT users_goal_chk   CHECK (weekly_goal_km BETWEEN 1 AND 200),
  is_onboarded    BOOLEAN      NOT NULL DEFAULT false,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT users_onboarded_profile_chk CHECK (
    NOT is_onboarded OR (date_of_birth IS NOT NULL AND weight_kg IS NOT NULL
                         AND height_cm IS NOT NULL AND weekly_goal_km IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_uq ON users (lower(email));

CREATE TABLE IF NOT EXISTS sessions (
  id          SERIAL      PRIMARY KEY,
  user_id     INT         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  CHAR(64)    NOT NULL CONSTRAINT sessions_token_hash_chk CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sessions_token_hash_idx ON sessions (token_hash);
CREATE INDEX        IF NOT EXISTS sessions_user_idx       ON sessions (user_id);

CREATE TABLE IF NOT EXISTS login_attempts (            -- keyed by email, deliberately no FK (ER)
  email_norm    TEXT        PRIMARY KEY,
  failed_count  INT         NOT NULL DEFAULT 0 CONSTRAINT login_attempts_count_chk CHECK (failed_count >= 0),
  locked_until  TIMESTAMPTZ NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
```
The ER defines the column names and types. The doc defines the unique `lower(email)` index, sessions `ON DELETE CASCADE`, and `token_hash` unique. CHECK ranges, VARCHAR lengths, and gender values are **[A-3]**. The gender values come from the Mock's select options.

### Acceptance criteria
- **AC-1.1** Given no account exists for `alex@example.com`, when I POST `/auth/register` with a valid password, then I get 201, a `rr_session` cookie with `HttpOnly`, `SameSite=Lax`, `Path=/` and `Max-Age=86400`, `is_onboarded=false`, and `balance=0`. A `sessions` row exists whose `token_hash` equals sha256 of the cookie value, and the raw token appears nowhere in the DB.
- **AC-1.2** Given `Alex@Example.com ` is already registered as `alex@example.com`, when I register `ALEX@example.com`, then I get 409 `EMAIL_TAKEN`.
- **AC-1.3** Given a password `runner12` (no uppercase), when I register, then I get 400 `VALIDATION_ERROR` with `fields.password`, and no user row is created.
- **AC-1.4** Given valid credentials, when I log in, then I get 200, a new session cookie, and `login_attempts` for that email is cleared.
- **AC-1.5** Given a registered email and a wrong password, or an unknown email, when I log in, then both responses are 401 `INVALID_CREDENTIALS` with identical bodies.
- **AC-1.6** Given 4 consecutive failures, when the 5th failure occurs, then I get 401 and `locked_until ≈ now()+15 min`. When I then try again with the **correct** password within 15 minutes, I get 423 `ACCOUNT_LOCKED` with `retry_after_seconds` between 1 and 900.
- **AC-1.7** Given a lock that has expired, when I log in correctly, then I get 200 and the counter is reset.
- **AC-1.8** Given a valid session, when I call GET `/auth/me`, then I get 200 with the user and balance, `sessions.expires_at` moves forward to about now()+24 h, and the cookie is re-issued.
- **AC-1.9** Given a session whose `expires_at` is in the past, when I call `/auth/me`, then I get 401 `UNAUTHENTICATED` and the cookie is cleared.
- **AC-1.10** Given a logged-in user, when I POST `/auth/logout`, then I get 204, the session row is deleted, the cookie is cleared, and a later `/auth/me` with the old cookie returns 401.
- **AC-1.11** Given any guarded endpoint, when it is called without a cookie, then it returns 401 `UNAUTHENTICATED` as a JSON envelope.

### Edge cases
- Two registrations race for the same email: exactly one gets 201 and the other gets 409, because the unique index is the arbiter.
- Parallel failed logins: the counter must use an atomic UPSERT and never read-modify-write in JS. The 5th concurrent failure locks the email.
- A body with extra fields such as `user_id` or `is_onboarded` on register: those fields are ignored and never trusted.
- A password with Unicode characters or longer than 128 characters: 400, with no scrypt call on oversized input.
- A cookie that is present but malformed (not base64url, wrong length): 401 with no DB error.
- An expired session row: it is invalidated on read. No cleanup job runs in Sprint 1 (Doc §13).
- The user has multiple devices: each login creates a separate session row, and logout deletes only the current one.

---

## Epic E2 — Onboarding

### User stories
- **US-02** (BRD §3): As a new user, I want a brief guided setup to enter my basic running profile so that the app personalizes my experience.
- **E2-S2** (BRD §5 "Incomplete Onboarding"): As a new user who abandons setup, I want to resume where I left off at my next login.
- **E2-S3** (BRD §4.2 note; ADR-0007): As a new user, I want a one-time +250 Welcome Bonus when I finish onboarding.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R2.1 | Onboarding is shown only while `is_onboarded = false`, and it appears immediately after the first account creation. Onboarded users bypass it. | BRD FR-2.1, §5 flowchart |
| R2.2 | Step 1 is a 3-slide carousel: "Track Runs", "Earn Points", "Claim Rewards". It uses one panel with dots and Back/Next buttons. **Skip** skips the carousel only and goes to the profile form, never out of onboarding. | BRD FR-2.2 + note |
| R2.3 | Step 2 is the profile form. **Required**: display_name (pre-filled from registration), date_of_birth, weight_kg, height_cm, weekly_goal_km. **Optional**: gender (default `prefer_not_to_say`). | BRD FR-2.3 (prevails over Doc §5, see Q-5) |
| R2.4 | date_of_birth must be a valid `YYYY-MM-DD` date strictly in the past, and ≥ 1900-01-01 **[A-3]**. | Doc §5, §6.2 |
| R2.5 | Step 3 has two permission toggles, "Fitness Tracking (HealthKit / Google Fit)" and "Push Notifications". Both default to ON and neither blocks progress. Turning one off shows "Skipped — you can enable later in Settings". The choices are **client-only and not persisted** (the ER has no column for them) **[A-9]**. | BRD FR-2.4 + note; ER |
| R2.6 | Submitting sets `is_onboarded = true`, grants a one-time +250 `welcome_bonus` ledger row with `expires_at = now() + 12 months`, and routes the user to the Home/Profile dashboard. The balance is then 250. | BRD FR-2.5 + note; Doc §6.2 |
| R2.7 | The welcome bonus is granted at most once per user, even under racing submissions. The partial unique index enforces this. | BRD §4.2 note; Doc §4.3; ADR-0007 |
| R2.8 | Resume: the client keeps a draft in `localStorage` keyed by user id (current step plus form values). On the next login, `/auth/me` returns `is_onboarded=false`, the client routes back to onboarding, and the draft is restored. The client clears the draft when onboarding succeeds. | BRD §5; Doc §7 |

### API contract

**POST `/api/onboarding`** (cookie)
```json
// request
{ "display_name": "Alex Rivera", "gender": "prefer_not_to_say", "date_of_birth": "1995-04-12",
  "weight_kg": 68, "height_cm": 175, "weekly_goal_km": 15 }
// 200 OK
{ "user": { …is_onboarded: true… }, "balance": 250,
  "welcome_bonus": { "ledger_id": 1, "delta": 250, "expires_at": "2027-12-06T10:00:00.000Z" } }
```
| Status | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` (with `fields`) | A required field is missing or empty, the date is invalid, not past, or before 1900, a number is outside its range, or gender is not in the enum |
| 401 | `UNAUTHENTICATED` | No valid session |
| 409 | `ALREADY_ONBOARDED` | The user is already onboarded. Doc §6.2 says "repeats … rejected before reaching the insert". |

Transaction (one transaction):
1. `BEGIN`.
2. `SELECT is_onboarded FROM users WHERE id=$1 FOR UPDATE`. If the user is already onboarded, `ROLLBACK` and return 409.
3. `UPDATE users SET display_name=…, gender=…, date_of_birth=…, weight_kg=…, height_cm=…, weekly_goal_km=…, is_onboarded=true WHERE id=$1`.
4. `INSERT INTO point_ledger (user_id, delta, reason, expires_at) VALUES ($1, 250, 'welcome_bonus', now() + interval '12 months') ON CONFLICT (user_id) WHERE reason = 'welcome_bonus' DO NOTHING RETURNING id`.
5. `COMMIT`.

### DB tables touched
- `users`: UPDATE of the profile columns and `is_onboarded` (DDL in E1).
- `point_ledger`: INSERT of the welcome bonus (DDL in E3), including the index `point_ledger_welcome_bonus_uq`.

### Acceptance criteria
- **AC-2.1** Given I have just registered, when the app loads, then I land on the onboarding carousel at slide 1 of 3.
- **AC-2.2** Given I am on the carousel, when I click Skip, then I land on the profile form (step 2) and I am still in onboarding.
- **AC-2.3** Given a valid profile, when I submit, then I get 200, `is_onboarded=true`, exactly one `point_ledger` row `(delta=250, reason='welcome_bonus', expires_at≈created_at+12 months)`, `balance=250`, and the client routes to the dashboard.
- **AC-2.4** Given `date_of_birth` is today or in the future, or `weight_kg` is missing, when I submit, then I get 400 with the matching `fields` key and the DB is unchanged.
- **AC-2.5** Given I turned both permission toggles off, when I finish onboarding, then completion succeeds and I see the "Skipped — you can enable later in Settings" feedback.
- **AC-2.6** Given I filled half the form and closed the tab, when I log in again, then I land in onboarding at the profile step with my values restored.
- **AC-2.7** Given I have already onboarded, when I POST `/onboarding` again, then I get 409 `ALREADY_ONBOARDED` and still have exactly one welcome_bonus row.
- **AC-2.8** Given 5 parallel valid onboarding submissions, when they complete, then exactly one returns 200, the others return 409, and the ledger holds exactly one welcome_bonus row.
- **AC-2.9** Given an onboarded user, when they log in, then they bypass onboarding and land on the dashboard.

### Edge cases
- `date_of_birth` such as `"1995-02-30"` or `"1995-4-1"` returns 400. A date in the user's local "tomorrow" but UTC "today" is compared against the server's `CURRENT_DATE` **[A-10]**.
- Numbers sent as strings (`"68"`) are rejected with 400. Strict typing **[A-3]**.
- The submitted display_name differs from the registration value: the onboarding value wins.
- The session expires mid-form: submit returns 401, the client keeps the draft, and the user resumes after logging in.
- The `localStorage` draft must be keyed by user id so another user on the same browser never sees it.

---

## Epic E3 — Profile and points ledger

### User stories
- **US-03** (BRD §3): As a runner, I want to view my profile details and current running point balance so that I know how close I am to a reward.
- **E3-S2** (BRD FR-3.3): As a runner, I want a chronological history of my earnings and redemptions.
- **E3-S3** (BRD FR-3.1 "Edit Profile button"; Mock "Edit Runner Profile"): As a runner, I want to edit my running profile.
- **E3-S4** (BRD NFR Auditability): As a System Admin, I need every point change to be an immutable audit record.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R3.1 | **Append-only**: `point_ledger` rows are only ever INSERTed. No UPDATE, DELETE or TRUNCATE is allowed, and the DB enforces this with triggers. | CLAUDE.md; BRD NFR; Doc §4.1; ADR-0003; Deck p.6 |
| R3.2 | **Balance** = `SELECT COALESCE(SUM(delta),0) FROM point_ledger WHERE user_id=$1`. It is never cached or stored. | CLAUDE.md; BRD FR-3.2; Deck p.6 |
| R3.3 | Earning rows (`delta > 0`) get `expires_at = created_at + interval '12 months'` at insert. Non-earning rows have `expires_at IS NULL`. | BRD FR-3.4; ER note; Doc §4.2 |
| R3.4 | **Expiry pass, FIFO** (`applyExpiryAdjustments(userId)`; Q-9, decided). It runs before every balance, ledger or expiring-soon read (`/auth/me`, `/profile`) and inside redemption, in a transaction that first locks the `users` row (§0). **Consumption rule:** points are spent oldest-first, in FIFO order `(expires_at, id)` over earning rows; expiry removes only the **unspent** part of an earning, so expiry can never make the balance negative. **Algorithm:** (1) `D` = total debits so far = `-SUM(delta) WHERE user_id=$1 AND delta < 0`. (2) Select all earning rows (`delta > 0`) with `cum = SUM(delta) OVER (ORDER BY expires_at, id)`. (3) For each earning `E` in FIFO order with `expires_at <= now()` and no existing adjustment: `unspent = LEAST(E.delta, GREATEST(0, E.cum - D))`. If `unspent > 0`, INSERT `(delta = -unspent, reason='expiry_adjustment', source_ledger_id = E.id) ON CONFLICT DO NOTHING` and add `unspent` to `D`. If `unspent = 0`, insert nothing (the earning was fully spent; re-evaluating it later always yields 0 again). | BRD FR-3.4; Doc §6.3; ADR-0007; PO decision Q-9 |
| R3.5 | **Expiring soon** (FIFO): after the expiry pass, compute `unspent` for each earning row with `now() < expires_at <= now()+30 days` using the R3.4 formula. `total` = the sum of those `unspent` values; `earliest_expires_at` = the earliest `expires_at` among rows with `unspent > 0`. Returns `null` when `total = 0`, and the UI then hides the widget. | BRD FR-3.4; Doc §6.3 |
| R3.6 | Ledger history is the **complete** history, newest-first (`ORDER BY id DESC`), scoped to the session user, returned in full inside `GET /api/profile`. **No pagination** (BRD D6; Q-4, decided). | BRD FR-3.3; Doc §13; PO decision Q-4 |
| R3.7 | Profile shows an avatar (an initial-letter placeholder), display name, email, Weekly Goal progress (a **0% placeholder**, because run tracking is out of scope), and an Edit Profile button. If the balance is unavailable the UI shows "—" and never fake numbers. | BRD FR-3.1, FR-3.2 |
| R3.8 | Editable fields: `display_name`, `weight_kg`, `height_cm`, `weekly_goal_km`. They use the same validation as onboarding. Email, password, `is_onboarded`, gender and DOB are not editable in Sprint 1. | Mock "Edit Runner Profile"; Doc §5 PATCH; **[A-11]** |
| R3.9 | Ledger `reason` values: `welcome_bonus`, `run_credit`, `redemption`, `expiry_adjustment`. Display labels: "Welcome Bonus", "Run credit", the reward item title (looked up via `redemptions.ledger_id`), and "Points expired". | Doc §4.3, §6.3; Deck p.5 arrow "run_credit"; BRD FR-3.3 example "-500 PTS - Water Bottle"; **[A-12]** |

### API contract

**GET `/api/profile`** (cookie). The dashboard payload, with the complete ledger history embedded (no pagination, R3.6).
```json
// 200 OK
{ "user": { "id": 1, "email": "alex@example.com", "display_name": "Alex Rivera", "gender": "prefer_not_to_say",
            "date_of_birth": "1995-04-12", "weight_kg": 68, "height_cm": 175, "weekly_goal_km": 15,
            "is_onboarded": true, "created_at": "…" },
  "balance": 1250,
  "weekly_goal_progress_pct": 0,
  "expiring_soon": { "total": 200, "earliest_expires_at": "2026-12-30T00:00:00.000Z" },   // or null
  "ledger": {
    "items": [
      { "id": 42, "delta": -600, "reason": "redemption", "label": "Running Socks",
        "created_at": "…", "expires_at": null, "source_ledger_id": null,
        "redemption": { "redemption_code": "RDM-48291", "item_id": 3 } },
      { "id": 1, "delta": 250, "reason": "welcome_bonus", "label": "Welcome Bonus",
        "created_at": "…", "expires_at": "…", "source_ledger_id": null, "redemption": null }
    ]                            // every row for the user, newest first
  } }
```
- `401 UNAUTHENTICATED`.

- Ledger query: `SELECT … FROM point_ledger pl LEFT JOIN redemptions r ON r.ledger_id = pl.id LEFT JOIN reward_items ri ON ri.id = r.item_id WHERE pl.user_id = $1 ORDER BY pl.id DESC` (no LIMIT).
- There is **no** separate `/api/profile/ledger` endpoint and no `limit`/`cursor` parameters (Q-4).

**PATCH `/api/profile`** (cookie)
```json
// request: at least one of the four fields
{ "display_name": "Alex R.", "weekly_goal_km": 30 }
// 200 OK
{ "user": { …updated… } }
```
| Status | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | No editable field was sent, a value is invalid, or an unknown or non-editable field was sent (e.g. `email`, `is_onboarded`, `balance`) |
| 401 | `UNAUTHENTICATED` | |
| 409 | `ONBOARDING_INCOMPLETE` | `is_onboarded = false`. The profile is first set through onboarding **[A-11]**. |

**Not built**: `GET /api/users/:id`. The legacy endpoint is unauthenticated (BRD §4.3 note, Doc §5), so this sprint must not create it (Q-21).

### DB tables touched (ER "point_ledger")
```sql
CREATE TABLE IF NOT EXISTS point_ledger (
  id                SERIAL      PRIMARY KEY,
  user_id           INT         NOT NULL REFERENCES users(id) ON DELETE RESTRICT,   -- see Q-19
  delta             INT         NOT NULL CONSTRAINT point_ledger_delta_nonzero_chk CHECK (delta <> 0),
  reason            VARCHAR(32) NOT NULL CONSTRAINT point_ledger_reason_chk
                      CHECK (reason IN ('welcome_bonus','run_credit','redemption','expiry_adjustment')),
  expires_at        TIMESTAMPTZ NULL,
  source_ledger_id  INT         NULL REFERENCES point_ledger(id) ON DELETE RESTRICT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT point_ledger_earning_expiry_chk  CHECK ((delta > 0) = (expires_at IS NOT NULL)),
  CONSTRAINT point_ledger_adjustment_src_chk  CHECK ((reason = 'expiry_adjustment') = (source_ledger_id IS NOT NULL)),
  CONSTRAINT point_ledger_sign_chk CHECK (
       (reason IN ('welcome_bonus','run_credit') AND delta > 0)
    OR (reason IN ('redemption','expiry_adjustment') AND delta < 0)),
  CONSTRAINT point_ledger_welcome_amount_chk CHECK (reason <> 'welcome_bonus' OR delta = 250)
);
-- ER "INDEXES · point_ledger" + Doc §4.3
CREATE UNIQUE INDEX IF NOT EXISTS idx_point_ledger_welcome_bonus
  ON point_ledger (user_id) WHERE reason = 'welcome_bonus';
CREATE UNIQUE INDEX IF NOT EXISTS idx_point_ledger_expiry_adjustment
  ON point_ledger (source_ledger_id) WHERE source_ledger_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_point_ledger_user_expires ON point_ledger (user_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_point_ledger_user_id_desc ON point_ledger (user_id, id DESC) INCLUDE (delta); -- newest-first history + SUM(delta)

-- Append-only enforcement (R3.1)
CREATE OR REPLACE FUNCTION point_ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'LEDGER_APPEND_ONLY: % on point_ledger is not allowed', TG_OP
    USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS point_ledger_no_update_delete ON point_ledger;
CREATE TRIGGER point_ledger_no_update_delete BEFORE UPDATE OR DELETE ON point_ledger
  FOR EACH ROW EXECUTE FUNCTION point_ledger_append_only();
DROP TRIGGER IF EXISTS point_ledger_no_truncate ON point_ledger;
CREATE TRIGGER point_ledger_no_truncate BEFORE TRUNCATE ON point_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION point_ledger_append_only();
```
- The CHECK constraints, the `reason` enum and the triggers are **[A-12]**/**[A-14]**. They implement the documented rules (ADR-0003, Doc §4.2). If the app uses a dedicated DB role, also run `REVOKE UPDATE, DELETE, TRUNCATE ON point_ledger FROM <app_role>`.
- Test DB reset: a TRUNCATE or DELETE on the ledger would fail, so test suites must recreate the schema (`DROP SCHEMA public CASCADE; CREATE SCHEMA public;` followed by `ensureSchema`) instead **[A-14]**.

### Acceptance criteria
- **AC-3.1** Given a newly onboarded user, when they GET `/profile`, then `balance=250`, the ledger has 1 item labelled "Welcome Bonus", and `expiring_soon=null`.
- **AC-3.2** Given ledger rows +250, +100 (run_credit) and −600 (redemption), when the user GETs `/profile`, then `balance` equals the arithmetic SUM of all rows, the items are ordered newest first, and the redemption row's label is the item title.
- **AC-3.3** Given 45 ledger rows, when the user GETs `/profile`, then `ledger.items` holds all 45 rows, newest first, and the response has no `next_cursor` field.
- **AC-3.4** Given an unspent earning row whose `expires_at` has passed, when the user reads `/profile`, then exactly one `expiry_adjustment` row (`source_ledger_id` = that row, `delta` = −its full amount) exists, the balance reflects it, and a second read does not add another row.
- **AC-3.4a (FIFO, partly spent)** Given earnings +250 (expires first) and +500 (expires later) and a −300 redemption, when the +250 row expires, then **no** adjustment is inserted for it (FIFO spent it fully), and the balance stays 450. When the +500 row later expires, the adjustment is −450, and the balance is 0.
- **AC-3.4b (FIFO, never negative)** Given any sequence of earnings, redemptions and expiries, the balance after every expiry pass is `>= 0`, and every adjustment's amount is `<=` its source earning's `delta`.
- **AC-3.5** Given an earning row expiring in 10 days, when the user reads `/profile`, then `expiring_soon = { total: <its unspent amount under FIFO>, earliest_expires_at: <date> }`. If that row is fully spent, `expiring_soon = null`.
- **AC-3.6** Given an onboarded user, when they PATCH `{ "weekly_goal_km": 30 }`, then they get 200 with the updated user, and GET `/profile` reflects the change.
- **AC-3.7** Given a PATCH containing `{ "email": "x@y.z" }`, then the response is 400 `VALIDATION_ERROR` and nothing changes.
- **AC-3.8** Given any ledger row, when someone executes `UPDATE point_ledger SET delta = 0 WHERE id = 1`, `DELETE FROM point_ledger WHERE id = 1` or `TRUNCATE point_ledger` directly in SQL, then PostgreSQL raises `LEDGER_APPEND_ONLY` and the row is unchanged.
- **AC-3.9** Given users A and B, when A calls `/profile`, then only A's rows are returned. There is no parameter that selects another user.

### Edge cases
- A user with no ledger rows (not yet onboarded): `balance=0` (COALESCE), `items=[]`.
- Long history: the full list is returned (D6). It must still meet the < 500 ms `/profile` target for realistic Sprint 1 volumes; QA measures this with a few hundred rows.
- An earning fully spent before it expires: no adjustment row, and it never appears in `expiring_soon` (FIFO).
- Concurrent `/profile` reads that both trigger the same expiry adjustment: exactly one row is inserted (partial unique index plus `ON CONFLICT DO NOTHING`).
- A NUMERIC weight such as `68.25`: it is rounded to one decimal place by the column type `NUMERIC(5,1)`. The UI should restrict input to one decimal **[A-3]**.
- Performance: `/profile` must respond in < 500 ms under standard load (BRD §6).

---

## Epic E4 — Atomic redemption

### User stories
- **US-04** (BRD §3): As a runner, I want to exchange my running points for a reward item so that I feel rewarded for my workouts.
- **E4-S2** (BRD §5 "Network Drop Mid-Redemption"): As a runner, I want a retried redemption never to charge me twice.
- **E4-S3** (BRD §5 "Concurrent Redemption"): As a runner competing for the last item, I want to either get it or see "Out of Stock" without losing points.
- **SA story** (BRD §3): As a System Admin, I need accurate ledger deductions and stock updates when rewards are claimed.

### Supporting scope (required to exercise redemption; BRD FR-4.1–FR-4.3)
- `reward_items` table, seeded with the **12-item** catalog (ADR-0011, PO decision D3). The seed must include, at minimum:
  - "Running Socks": cost 600, digital, stock ≥ 1 (BRD §7 Scenario 1/2; Mock).
  - "VIP Trail Race Entry Pass" with stock **1** (Mock edge case; Doc §11).
  - At least one `physical` item (e.g. "Insulated Water Bottle").
  - The remaining titles and costs come from the Mock and Doc §11 (see Q-28).
  - The seed must never insert a `welcome_bonus` row (Doc §11).
- **GET `/api/rewards/catalog`** (cookie) returns `200 { "balance": 1000, "items": [ { "id", "slug", "title", "cost", "stock", "in_stock": true, "fulfillment": "digital|physical", "image" } ] }`.
- **GET `/api/rewards/items/:id`** (cookie) returns `200 { "balance", "item": { …catalog fields…, "description", "terms", "voucher_valid_days" } }`. It returns `404 UNKNOWN_ITEM` for a missing item and `400 VALIDATION_ERROR` for a non-integer id.
- **FR-4.3 eligibility** is computed on the client from these payloads. "Redeem Now" is enabled only if `balance >= cost AND stock > 0`. Otherwise it is disabled and shows "Need {cost − balance} more points" or "Out of Stock". The server always re-validates.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R4.1 | Redeem runs in **one DB transaction**. It deducts points (one negative ledger row), decrements stock by 1, and creates a redemption with unique codes. Any failure rolls back everything with no point loss. | BRD FR-4.4; Doc §6.4; ADR-0009; Deck p.5–6 |
| R4.2 | Row locks: `users` row `FOR UPDATE` first (per-user balance serialization **[A-2]**), then `reward_items` row `FOR UPDATE` (stock). | CLAUDE.md; Doc §6.4; Deck p.5 step 9 |
| R4.3 | Idempotency: the client generates one key per redemption attempt, at the moment the user confirms, and reuses that key on retries. The unique index `(user_id, idempotency_key)` makes a replay return the **original** voucher, with HTTP 200. | CLAUDE.md; BRD §5; Doc §4.3, §6.4; Deck p.5 step 5 |
| R4.4 | Key transport: JSON body field `idempotency_key` (Doc §5) **or** the HTTP header `Idempotency-Key`. If both are present they must be equal, otherwise the server returns 400. Format: 1–128 characters matching `^[A-Za-z0-9_-]+$`. The client sends a UUID v4 (`crypto.randomUUID()`). **[A-15]**, see Q-6 | Doc §5, §6.4; Sprint request |
| R4.5 | Physical items require a shipping address with all five fields: `name`, `street`, `city`, `postal_code`, `country`. Each is trimmed and non-empty, with maximum lengths 100/200/100/20/56 **[A-3]**. Digital items store NULL address columns, and any address sent for them is ignored. | BRD §4.4 note D2; Doc §4.2; ER `address_* ×5` |
| R4.6 | Code formats: `redemption_code` = `RDM-` + 5 digits. `voucher_code` = `RUN-` + 3 characters from `[A-Z0-9]` + `-` + 4 digits. They are generated randomly and retried on a uniqueness collision, up to 5 attempts **[A-16]**. | BRD §4.4 note; ER; Mock (`RDM-48291`, `RUN-BTL-9421`) |
| R4.7 | The voucher's validity is `created_at + voucher_valid_days`. Status is computed on read and never stored (there is no status column). At redemption the status is always `Active`. | BRD §4.4 note D1; ADR-0008; ER "No status column" |
| R4.8 | Points cannot be refunded once a voucher is issued. | Mock item terms ("cannot be refunded once issued") |

### API contract — **POST `/api/rewards/redeem`** (cookie)
```http
POST /api/rewards/redeem
Content-Type: application/json
Idempotency-Key: 6f1c2a9e-1b7d-4c1e-9d8a-2f0b6c7e5a11     (optional if provided in body)
```
```json
{ "item_id": 3,
  "idempotency_key": "6f1c2a9e-1b7d-4c1e-9d8a-2f0b6c7e5a11",
  "address": { "name": "Alex Rivera", "street": "1 Main St", "city": "Heidelberg",
               "postal_code": "69117", "country": "Germany" } }      // physical items only
```
**201 Created**: a new redemption.
```json
{ "redemption": {
    "id": 17, "redemption_code": "RDM-48291", "voucher_code": "RUN-SOC-4821",
    "item": { "id": 3, "title": "Running Socks", "image": "…", "fulfillment": "digital" },
    "cost": 600, "status": "Active", "created_at": "…", "voucher_expires_at": "…",
    "used_at": null, "address": null },
  "balance": 400,
  "replayed": false }
```
**200 OK**: a replay of a committed key. The `redemption` object is identical to the original. `balance` is the *current* balance, `"replayed": true`, and the response carries the header `Idempotent-Replayed: true` **[A-17]**.

| Status | code | When | Side effects |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` | `item_id` is missing or not a positive integer | none |
| 400 | `IDEMPOTENCY_KEY_REQUIRED` | No key in either the body or the header | none |
| 400 | `IDEMPOTENCY_KEY_INVALID` | The key breaks the format rules, or the body and header keys differ | none |
| 400 | `INVALID_ADDRESS` (+ `fields`, e.g. `{"address.city":"Required"}`) | The item is physical and the address is missing or invalid | rolled back, none |
| 401 | `UNAUTHENTICATED` | No valid session (Deck p.5 step 3) | none |
| 404 | `UNKNOWN_ITEM` | No `reward_items` row with this id | rolled back, none |
| 409 | `OUT_OF_STOCK` | `stock = 0` at lock time (BRD §5 "Out of Stock alert") | rolled back, none |
| 409 | `INSUFFICIENT_POINTS` (+ `"balance"`, `"cost"`, `"points_needed"`) | `balance < cost` at lock time | rolled back, none |
| 422 | `IDEMPOTENCY_KEY_MISMATCH` | The key was already used by this user for a **different** `item_id` **[A-18]**, see Q-7 | none |
| 500 | `ROLLED_BACK` | Any unexpected DB or server error inside the transaction, or the code-generation retries are exhausted | rolled back, none |

Failed attempts (400/404/409/500) persist nothing, so the **same key may be retried** later. For example, after earning more points the user can retry with the same key and succeed.

### Exact server algorithm (`rewards.ts → redeemReward`)
1. Authenticate (401). Validate `item_id` and the key (400). Do not open a transaction yet.
2. **Fast-path replay** (outside a transaction): `SELECT … FROM redemptions WHERE user_id=$u AND idempotency_key=$k`. If a row is found and its `item_id` matches, return **200** with the replay. If it is found with a different `item_id`, return **422**.
3. `BEGIN` (READ COMMITTED).
4. `SELECT id FROM users WHERE id=$u FOR UPDATE`. This serializes every balance change for the user, including concurrent same-key retries.
5. **Re-check idempotency inside the lock**. Repeat step 2's SELECT. If a row is found, `ROLLBACK` and return 200 or 422 as in step 2. This handles the case where a racing request with the same key committed while this one waited for the lock.
6. Run the expiry pass (R3.4) within this transaction.
7. `SELECT id, cost, stock, fulfillment, voucher_valid_days, title, image FROM reward_items WHERE id=$i FOR UPDATE`. If there is no row, `ROLLBACK` and return 404 `UNKNOWN_ITEM`.
8. If `fulfillment='physical'`, validate the address. If it is invalid, `ROLLBACK` and return 400 `INVALID_ADDRESS`.
9. If `stock = 0`, `ROLLBACK` and return 409 `OUT_OF_STOCK`. (Stock is checked before balance, per Deck p.5 ALT and BRD §5.)
10. `SELECT COALESCE(SUM(delta),0) FROM point_ledger WHERE user_id=$u`. If `balance < cost`, `ROLLBACK` and return 409 `INSUFFICIENT_POINTS`.
11. `INSERT INTO point_ledger (user_id, delta, reason) VALUES ($u, -cost, 'redemption') RETURNING id`, which gives `ledger_id`.
12. `UPDATE reward_items SET stock = stock - 1 WHERE id=$i AND stock > 0`. If `rowCount !== 1`, `ROLLBACK` and return 409 `OUT_OF_STOCK`. This is a defensive guard; the CHECK `stock >= 0` backs it up.
13. `SAVEPOINT code_gen`. Then `INSERT INTO redemptions (…, ledger_id, cost, fulfillment, idempotency_key, address_*)`. On 23505 for `redemptions_redemption_code_key` or `redemptions_voucher_code_key`, run `ROLLBACK TO SAVEPOINT code_gen`, regenerate the codes and retry, up to 5 times in total. On 23505 for `idx_redemptions_user_idempotency`, `ROLLBACK` and replay (step 2). Exhausting the retries gives `ROLLBACK` and 500.
14. `COMMIT`. Return **201** with the new balance (`balance − cost`).
15. Any exception: `ROLLBACK`, release the client to the pool in `finally`, and return 500 `ROLLED_BACK`. The ledger, stock and redemptions are unchanged.

### DB tables touched (ER "reward_items", "redemptions"; also writes `point_ledger` and locks `users`)
```sql
CREATE TABLE IF NOT EXISTS reward_items (
  id                  SERIAL       PRIMARY KEY,
  slug                VARCHAR(64)  NOT NULL CONSTRAINT reward_items_slug_key UNIQUE,
  title               VARCHAR(120) NOT NULL,
  description         TEXT         NOT NULL,
  terms               TEXT         NOT NULL,
  cost                INT          NOT NULL CONSTRAINT reward_items_cost_chk  CHECK (cost > 0),
  stock               INT          NOT NULL CONSTRAINT reward_items_stock_chk CHECK (stock >= 0),
  fulfillment         VARCHAR(10)  NOT NULL CONSTRAINT reward_items_fulfillment_chk CHECK (fulfillment IN ('digital','physical')),
  image               VARCHAR(255) NULL,
  voucher_valid_days  INT          NOT NULL CONSTRAINT reward_items_valid_days_chk CHECK (voucher_valid_days > 0),
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS redemptions (
  id                   SERIAL      PRIMARY KEY,
  redemption_code      VARCHAR(9)  NOT NULL CONSTRAINT redemptions_redemption_code_key UNIQUE
                         CONSTRAINT redemptions_redemption_code_fmt CHECK (redemption_code ~ '^RDM-[0-9]{5}$'),
  voucher_code         VARCHAR(12) NOT NULL CONSTRAINT redemptions_voucher_code_key UNIQUE
                         CONSTRAINT redemptions_voucher_code_fmt CHECK (voucher_code ~ '^RUN-[A-Z0-9]{3}-[0-9]{4}$'),
  user_id              INT         NOT NULL REFERENCES users(id) ON DELETE CASCADE,          -- ER rule
  item_id              INT         NOT NULL REFERENCES reward_items(id) ON DELETE RESTRICT,
  ledger_id            INT         NOT NULL CONSTRAINT redemptions_ledger_id_key UNIQUE      -- ER "0..1 redemption per ledger row"
                         REFERENCES point_ledger(id) ON DELETE RESTRICT,
  cost                 INT         NOT NULL CONSTRAINT redemptions_cost_chk CHECK (cost > 0),   -- snapshot of item cost
  fulfillment          VARCHAR(10) NOT NULL CONSTRAINT redemptions_fulfillment_chk CHECK (fulfillment IN ('digital','physical')),
  idempotency_key      VARCHAR(128) NOT NULL CONSTRAINT redemptions_idem_fmt CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  used_at              TIMESTAMPTZ NULL,                                                       -- NULL at redeem; set once by E5 mark-as-used
  address_name         VARCHAR(100) NULL,
  address_street       VARCHAR(200) NULL,
  address_city         VARCHAR(100) NULL,
  address_postal_code  VARCHAR(20)  NULL,
  address_country      VARCHAR(56)  NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT redemptions_used_at_chk CHECK (used_at IS NULL OR used_at >= created_at),          -- E5 R5.6
  CONSTRAINT redemptions_address_chk CHECK (
       (fulfillment = 'digital'  AND num_nonnulls(address_name, address_street, address_city, address_postal_code, address_country) = 0)
    OR (fulfillment = 'physical' AND num_nonnulls(address_name, address_street, address_city, address_postal_code, address_country) = 5))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_redemptions_user_idempotency ON redemptions (user_id, idempotency_key);
CREATE INDEX        IF NOT EXISTS idx_redemptions_user             ON redemptions (user_id, created_at DESC);
```
- No `status` column (ADR-0008; ER). `cost` and `fulfillment` are snapshots taken at redemption time.
- `redemptions` also gets the E5 update guard (trigger `redemptions_guard_update`) and the `voucher_status()` function; see [E5 DB changes](#db-changes-e5). The redeem response's `status` and `voucher_expires_at` must use the same expressions as E5 (R5.1, R5.2).
- The VARCHAR lengths, the regex CHECKs and `redemptions_address_chk` are **[A-3]**/**[A-16]**. The column set and the UQ, FK and CHECK rules come from the ER.

### Acceptance criteria
- **AC-4.1** (BRD §7 Scenario 1) Given I am logged in with balance 1,000 and "Running Socks" costs 600 with stock > 0, when I confirm redemption, then I get 201 with codes matching `RDM-#####` and `RUN-XXX-####`, my balance is 400, the ledger has one new row `(delta=-600, reason='redemption')`, stock decreased by exactly 1, and `redemptions.ledger_id` references that ledger row. The voucher then appears in "My Rewards" as `Active` (AC-5.1).
- **AC-4.2** (BRD §7 Scenario 2) Given my balance is 300, when I view "Running Socks" (600), then "Redeem Now" is disabled and reads "Need 300 more points". When I force the API call anyway, I get 409 `INSUFFICIENT_POINTS` with `points_needed: 300` and nothing changes.
- **AC-4.3** Given an item with stock 0, when I redeem, then I get 409 `OUT_OF_STOCK` and my balance is unchanged.
- **AC-4.4** Given a committed redemption with key K, when I POST again with key K and the same item, then I get 200 with the identical `redemption_code` and `voucher_code` and `replayed: true`, and the ledger, stock and redemption counts are unchanged.
- **AC-4.5** Given key K was used for item 3, when I POST key K with item 5, then I get 422 `IDEMPOTENCY_KEY_MISMATCH` and nothing changes.
- **AC-4.6** Given no key in either the body or the header, when I redeem, then I get 400 `IDEMPOTENCY_KEY_REQUIRED`.
- **AC-4.7** Given a physical item and a missing `address.city`, when I redeem, then I get 400 `INVALID_ADDRESS` with `fields["address.city"]`, and the ledger and stock are unchanged.
- **AC-4.8** Given a fault is injected after the ledger INSERT (e.g. a forced error before the redemption INSERT), when I redeem, then I get 500 `ROLLED_BACK` and the ledger, stock and redemptions are unchanged (BRD FR-4.4 "no point loss").
- **AC-4.9** Given two users each with enough points and an item with stock 1, when both redeem concurrently, then exactly one gets 201, the other gets 409 `OUT_OF_STOCK`, the loser's balance is unchanged, and the stock is 0 (BRD §5).
- **AC-4.10** Given the user confirms and the network drops before the response, when the client retries automatically with the **same** key, then the user ends up with exactly one voucher and one deduction (BRD §5; Deck p.6 "same key sent 4×: one voucher, one −350 row").
- **AC-4.11** Given a redemption attempt failed with 409 `INSUFFICIENT_POINTS` using key K, when the user later has enough points and retries with K, then they get 201.

### Edge cases
- Same user, **different** items, parallel requests, and a balance that covers only one: exactly one succeeds, because of the `users` row lock (**[A-2]**, Q-8, decided). The balance can never go negative from redemption.
- Same user, same key, N parallel requests: exactly one 201 and the rest 200 replays with identical codes.
- A key reused by a different user: no conflict, because scope is per user.
- An item cost changed by seed or SQL after a redemption: the replay returns the stored `cost` snapshot.
- A double-click on Confirm: the client disables the button while in flight and reuses the same key, and the server is idempotent anyway.
- An expired-points adjustment that becomes due at redemption time: it is applied inside the transaction before the balance check (Deck p.5 step 6).
- RDM code space (100k values): collisions are retried. Capacity is a known limit (Q-18).
- Pool hygiene: the `pg` client must be released on every path. Run `ROLLBACK` before release on error.
- Performance: the redeem-confirm path responds in < 500 ms (BRD §6 as-built note).

---

## Epic E5 — My Rewards wallet

Added to Sprint 1 by PO scope change (Q-22, decided 2026-12-06). UX components already exist in `src/client/components/Wallet/`; this epic defines the API they consume.

### User stories
- **E5-S1** (BRD FR-4.5; BRD §7 Scenario 1 "a voucher code is generated in My Rewards"): As a runner, I want a "My Rewards" tab listing every reward I redeemed with its status (Active, Used, Expired), so that I can find and use my vouchers.
- **E5-S2** (BRD §4.4 note D4, D5; Doc §5 `GET /rewards/vouchers/:id`): As a runner, I want to open a voucher and see its item photo, voucher code, QR code, Redemption ID, validity and (for physical items) shipping address, so that I can redeem it at a partner store or checkout.
- **E5-S3** (Doc §5 `POST /rewards/vouchers/:id/use`, §6.4): As a runner, I want to mark an Active voucher as used once I have used it, so that my wallet shows what is still available.
- **SA story** (BRD NFR Auditability): As a System Admin, I need the voucher record to stay an audit trail: marking a voucher used must never change points or any other redemption data.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R5.1 | **Status is computed on read, never stored.** There is no `status` column. For a time `t` (the DB's `now()`): `Used` if `used_at IS NOT NULL`; else `Expired` if `t >= voucher_expires_at`; else `Active`. The derivation lives in one SQL function, `voucher_status(used_at, voucher_expires_at, t)` (DDL below), used by the wallet, the voucher detail, mark-as-used and the E4 redeem response **[A-19]**. | BRD FR-4.5, §4.4 note; Doc §6.4 ("Expired when redeemed_at + voucher_valid_days ≤ now"); ADR-0008; ER "No status column" |
| R5.2 | **Voucher expiry** `voucher_expires_at = redemptions.created_at + make_interval(days => reward_items.voucher_valid_days)`. It is computed by joining `reward_items` on `item_id`; it is not a column (the ER has none). The boundary instant itself counts as **Expired** (Doc: "≤ now"). | BRD §4.4 note D1; Doc §6.4; ER; R4.7; see Q-31 **[A-24]** |
| R5.3 | **Used wins over Expired.** A voucher with `used_at` set stays `Used` forever, even after `voucher_expires_at` passes. | Doc §6.4 (Used is checked first) |
| R5.4 | **Mark as used** is allowed only on an `Active` voucher. It sets `used_at = now()` exactly once and never clears or changes it. An `Expired` voucher can never be marked used (409 `VOUCHER_EXPIRED`); a `Used` one returns 409 `ALREADY_USED`. If both apply (used, then expired), `ALREADY_USED` wins (R5.3). | Doc §5 ("Mark an Active voucher as Used — sets used_at exactly once, never cleared"), §6.4 |
| R5.5 | **No points move.** Mark-as-used never INSERTs into `point_ledger`, never touches `reward_items.stock`, and never changes `SUM(delta)`. Points are not refunded for unused or expired vouchers (R4.8). Because it writes no ledger row, it does not take the `users` lock or run the expiry pass (§0 applies only to ledger writes). | CLAUDE.md; BRD NFR; Mock terms; R4.8 |
| R5.6 | **`redemptions` is append-only except `used_at`.** The only UPDATE allowed on `redemptions` is `used_at` going from NULL to a timestamp `>= created_at`, once. A trigger rejects every other UPDATE. `point_ledger` stays fully append-only (R3.1): `used_at` lives on `redemptions`, never on `point_ledger`. **[A-21]** | CLAUDE.md; Doc §4.2 ("Voucher audit trail"); ADR-0003, ADR-0008 |
| R5.7 | **Ownership.** Every wallet query filters `r.user_id = <session user>`. Another user's voucher is indistinguishable from a missing one: both return **404** `VOUCHER_NOT_FOUND` with an identical body (never 403). | Doc §5 ("session-scoped"), §6.1, §8; §0 Identity |
| R5.8 | **Wallet list**: all of the user's vouchers, newest first (`ORDER BY r.created_at DESC, r.id DESC`), in one response with **no pagination** and no server-side status filter. The Active/Used/Expired tabs filter on the client. **[A-22]** | Doc §4.3 (`idx_redemptions_user` "Wallet listing (newest first)"), §5; BRD D6 by analogy |
| R5.9 | **QR code (D4)**: the QR payload is exactly the `voucher_code` string (e.g. `RUN-SOC-4821`). The server returns no image and no extra QR field; the client encodes `voucher_code` (UX `VoucherQrCode value={voucher.voucher_code}`; Doc §7 `qrcode.ts`). Used and Expired vouchers still return `voucher_code`; the UI dims the QR. | BRD §4.4 note D4; Doc §7; UX `VoucherQrCode` |
| R5.10 | **Item photo (D5)**: `item.image` = `reward_items.image` (the column is `image`, VARCHAR(255) NULL, not `image_url`). `null` is passed through and the UI shows its fallback. Title and image are read live from `reward_items` (not snapshotted, see Q-31); `cost` and `fulfillment` come from the redemption snapshot. | BRD §4.4 note D3, D5; ER `reward_items.image`; UX `ItemImage` |
| R5.11 | Mark-as-used is self-service for **both** digital and physical vouchers (honor system, no partner verification). **[A-23]**, see Q-34 | Doc §5 (no fulfillment restriction); UX `VoucherDetail` |

### API contract

**Voucher object** (shared by all three endpoints and identical to the E4 `redemption` object; UX type `WalletVoucher = Redemption` in `types.ts`):
```json
{ "id": 17, "redemption_code": "RDM-48291", "voucher_code": "RUN-SOC-4821",
  "item": { "id": 3, "title": "Running Socks", "image": "/images/rewards/running-socks.jpg", "fulfillment": "digital" },
  "cost": 600, "status": "Active",
  "created_at": "2026-12-06T10:00:00.000Z", "voucher_expires_at": "2027-01-05T10:00:00.000Z",
  "used_at": null, "address": null }
```
- `status` ∈ `"Active" | "Used" | "Expired"` (capitalized, exactly as the UX `VoucherStatus`).
- `item.fulfillment` = `redemptions.fulfillment` (snapshot). `address` = `{ name, street, city, postal_code, country }` built from `address_*` for physical vouchers, else `null`.
- `cost` is a JSON number; timestamps are ISO-8601 UTC (§0).

**Shared SELECT** (one query builder; Dev reuses it for all three endpoints and the E4 redeem response):
```sql
SELECT r.id, r.redemption_code, r.voucher_code, r.cost, r.fulfillment, r.created_at, r.used_at,
       r.address_name, r.address_street, r.address_city, r.address_postal_code, r.address_country,
       ri.id AS item_id, ri.title AS item_title, ri.image AS item_image,
       r.created_at + make_interval(days => ri.voucher_valid_days)                      AS voucher_expires_at,
       voucher_status(r.used_at, r.created_at + make_interval(days => ri.voucher_valid_days), now()) AS status
FROM redemptions r
JOIN reward_items ri ON ri.id = r.item_id
WHERE r.user_id = $1                       -- always; plus AND r.id = $2 for a single voucher
ORDER BY r.created_at DESC, r.id DESC;     -- list only
```

**GET `/api/rewards/wallet`** (cookie)
```json
// 200 OK
{ "vouchers": [ { …voucher object… }, … ] }     // every voucher of the session user, newest first; [] if none
```
| Status | code | When |
|---|---|---|
| 401 | `UNAUTHENTICATED` | No valid session |
| 500 | `INTERNAL_ERROR` | Unexpected error |

**GET `/api/rewards/vouchers/:id`** (cookie)
```json
// 200 OK
{ "voucher": { …voucher object… } }
```
| Status | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | `:id` is not a positive integer `<= 2147483647` (checked before any SQL, so PG never sees an out-of-range INT) |
| 401 | `UNAUTHENTICATED` | No valid session |
| 404 | `VOUCHER_NOT_FOUND` | No row with this id **for the session user**: missing, or owned by another user (R5.7). Message: "Voucher not found." |

**POST `/api/rewards/vouchers/:id/use`** (cookie). No request body is required; any body is ignored (in particular a `user_id` or `used_at` is never read).
```json
// 200 OK: the voucher was Active and is now Used
{ "voucher": { …voucher object…, "status": "Used", "used_at": "2026-12-20T09:15:00.000Z" } }
```
| Status | code | When | Side effects |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` | `:id` is not a positive integer `<= 2147483647` | none |
| 401 | `UNAUTHENTICATED` | No valid session | none |
| 404 | `VOUCHER_NOT_FOUND` | Missing, or owned by another user (R5.7). Same body as the GET 404. | none |
| 409 | `ALREADY_USED` (+ `"voucher"`) | `used_at` is already set. Body carries the current voucher (status `Used`, the **original** `used_at`). This is also the replay result for a retried request whose first attempt committed **[A-20]**, see Q-32. Message: "This voucher has already been used." | none |
| 409 | `VOUCHER_EXPIRED` (+ `"voucher"`) | `used_at IS NULL` and `now() >= voucher_expires_at`. Body carries the current voucher (status `Expired`). Message: "This voucher has expired and can't be used." | none |
| 500 | `INTERNAL_ERROR` | Unexpected error; the transaction is rolled back | none |

Error bodies follow the §0 envelope, e.g. `{ "error": "This voucher has already been used.", "code": "ALREADY_USED", "voucher": { … } }`.

### Mark-as-used transaction (`rewards.ts → markVoucherUsed`)
1. Authenticate (401). Validate `:id` (400). Do not open a transaction yet.
2. `BEGIN` (READ COMMITTED).
3. Lock the voucher row, scoped to the user:
   ```sql
   SELECT r.id, r.used_at,
          r.created_at + make_interval(days => ri.voucher_valid_days) AS voucher_expires_at,
          now() AS at
   FROM redemptions r JOIN reward_items ri ON ri.id = r.item_id
   WHERE r.id = $1 AND r.user_id = $2
   FOR UPDATE OF r;
   ```
   `FOR UPDATE OF r` locks only the `redemptions` row, never `reward_items` (no interference with the E4 lock order users → reward_items, so no deadlock). If no row: `ROLLBACK`, 404 `VOUCHER_NOT_FOUND`.
4. If `used_at IS NOT NULL`: `ROLLBACK`, 409 `ALREADY_USED`. (A concurrent request that waited on the lock re-reads the committed row under READ COMMITTED and lands here.)
5. If `at >= voucher_expires_at`: `ROLLBACK`, 409 `VOUCHER_EXPIRED`.
6. `UPDATE redemptions SET used_at = now() WHERE id = $1 AND user_id = $2 AND used_at IS NULL`. If `rowCount !== 1`: `ROLLBACK`, 409 `ALREADY_USED` (defensive guard; the trigger also rejects a second set).
7. `COMMIT`. Re-read with the shared SELECT and return **200** with the voucher (`status = 'Used'`).
8. Any exception: `ROLLBACK`, release the client in `finally`, return 500 `INTERNAL_ERROR`. `used_at` stays NULL.

No `point_ledger` INSERT, no `users` lock, no expiry pass, no stock change (R5.5). For the 409 bodies, read the voucher with the shared SELECT after `ROLLBACK`.

<a id="db-changes-e5"></a>
### DB changes (E5)
No new tables or columns: `redemptions.used_at` already exists (ER; E4 DDL). Add to `schema.sql` after the `redemptions` table:
```sql
-- R5.1: single source of truth for voucher status (IMMUTABLE: the caller passes the time, normally now())
CREATE OR REPLACE FUNCTION voucher_status(p_used_at TIMESTAMPTZ, p_expires_at TIMESTAMPTZ, p_at TIMESTAMPTZ)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_used_at IS NOT NULL THEN 'Used'
              WHEN p_at >= p_expires_at  THEN 'Expired'
              ELSE 'Active' END
$$;

-- R5.6: redemptions is append-only except a one-time NULL -> timestamp transition of used_at
CREATE OR REPLACE FUNCTION redemptions_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'used_at') IS DISTINCT FROM (to_jsonb(OLD) - 'used_at') THEN
    RAISE EXCEPTION 'REDEMPTION_IMMUTABLE: only used_at may be updated on redemptions'
      USING ERRCODE = 'P0001';
  END IF;
  IF OLD.used_at IS NOT NULL OR NEW.used_at IS NULL THEN
    RAISE EXCEPTION 'REDEMPTION_USED_AT_ONCE: used_at can be set once and never changed or cleared'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS redemptions_guard_update ON redemptions;
CREATE TRIGGER redemptions_guard_update BEFORE UPDATE ON redemptions
  FOR EACH ROW EXECUTE FUNCTION redemptions_guard_update();
```
- `CONSTRAINT redemptions_used_at_chk CHECK (used_at IS NULL OR used_at >= created_at)` is part of the E4 `CREATE TABLE redemptions` (greenfield, so no `ALTER`).
- DELETE on `redemptions` is not blocked, because `user_id … ON DELETE CASCADE` (ER; Q-19) must keep working. No user deletion exists in Sprint 1, and no app code may DELETE or TRUNCATE `redemptions`.
- The wallet list uses the existing `idx_redemptions_user (user_id, created_at DESC)`. No new index.
- Function and trigger names, the CHECK and the error texts are **[A-19]**/**[A-21]**. If the app uses a dedicated DB role, `GRANT UPDATE (used_at) ON redemptions` only.

### Acceptance criteria
- **AC-5.1** (BRD §7 Scenario 1) Given I just redeemed "Running Socks" (201), when I GET `/rewards/wallet`, then the first voucher has the same `id`, `redemption_code` and `voucher_code` as the redeem response, `status = "Active"`, `used_at = null`, and `voucher_expires_at = created_at + voucher_valid_days`.
- **AC-5.2** Given I have 3 vouchers created at different times, when I GET `/rewards/wallet`, then all 3 are returned newest first, each with every voucher-object field, and no pagination fields.
- **AC-5.3** Given a user with no redemptions, when they GET `/rewards/wallet`, then they get 200 `{ "vouchers": [] }`.
- **AC-5.4** Given my Active voucher, when I GET `/rewards/vouchers/:id`, then I get 200 with `item.image` equal to `reward_items.image` (or `null`), and the `voucher_code` that the QR encodes.
- **AC-5.5** Given user B's voucher id V, when user A calls GET `/rewards/vouchers/V` or POST `/rewards/vouchers/V/use`, then A gets 404 `VOUCHER_NOT_FOUND` with a body byte-identical to the 404 for a non-existent id, and V's `used_at` is unchanged.
- **AC-5.6** Given my Active voucher, when I POST `/rewards/vouchers/:id/use`, then I get 200 with `status = "Used"` and `used_at ≈ now()`, and a later GET shows the same `used_at`.
- **AC-5.7** Given a Used voucher, when I POST `/use` again, then I get 409 `ALREADY_USED` whose `voucher.used_at` equals the original timestamp.
- **AC-5.8** Given an Active voucher whose `voucher_expires_at` passes, when I GET it, then `status = "Expired"`; when I POST `/use`, then I get 409 `VOUCHER_EXPIRED` and `used_at` stays NULL.
- **AC-5.9** Given a voucher marked used before its expiry, when `voucher_expires_at` passes, then GET still returns `status = "Used"`, and POST `/use` returns 409 `ALREADY_USED` (not `VOUCHER_EXPIRED`).
- **AC-5.10** Given any balance, when I mark a voucher used, then `SELECT COALESCE(SUM(delta),0) FROM point_ledger WHERE user_id = me`, the ledger row count and the item's stock are all unchanged.
- **AC-5.11** Given a redemption row, when someone executes `UPDATE redemptions SET cost = 1`, `UPDATE redemptions SET used_at = NULL` (on a Used row) or a second `UPDATE … SET used_at = now()` directly in SQL, then PostgreSQL raises `REDEMPTION_IMMUTABLE` or `REDEMPTION_USED_AT_ONCE` and the row is unchanged.
- **AC-5.12** Given `:id = "abc"`, `0`, `-1` or `99999999999`, when I call GET `/vouchers/:id` or POST `/use`, then I get 400 `VALIDATION_ERROR` with no DB error. Given no session, all three wallet endpoints return 401 `UNAUTHENTICATED`.

### Edge cases
- Two tabs (or a double-click) mark the same voucher concurrently: the row lock serializes them; exactly one 200, the other 409 `ALREADY_USED` with the same `used_at`.
- Network drop after the server committed mark-as-used: the client's retry gets 409 `ALREADY_USED` with the voucher; the client treats that as done (see [E5 field mapping](#e5-ux-mapping); Q-32).
- The voucher expires while the detail view is open: the UI still shows Active, the server returns 409 `VOUCHER_EXPIRED` with the Expired voucher, and the client re-renders from that body.
- Mark-as-used that starts just before the boundary: the decision uses the transaction's `now()` (fixed at `BEGIN`), so a request that began at `T − 1 ms` succeeds and its `used_at` is `< voucher_expires_at`.
- `voucher_valid_days` changed in `reward_items` after redemption (seed or SQL): `voucher_expires_at` and status shift for existing vouchers (Q-31). Not reachable through the app in Sprint 1 (no admin UI).
- Wallet read concurrent with a redemption: the new voucher appears only after the redeem commits; no partial row is visible.
- A replayed redeem (E4 200) creates no second voucher, so the wallet still shows exactly one.
- Physical voucher: `address` is returned only to its owner. Digital voucher: `address = null`.
- Performance: wallet, voucher detail and mark-as-used respond in < 500 ms (BRD §6 as-built note lists "wallet").

<a id="e5-ux-mapping"></a>
### E5 field mapping to the UX Wallet components
| UX prop / field (`types.ts`, `Wallet/*.tsx`) | API source | Note for Dev |
|---|---|---|
| `WalletList.vouchers: WalletVoucher[]` | `GET /rewards/wallet` → `vouchers` | Pass through as-is. Already newest first. |
| `WalletVoucherCard.onSelect(voucherId)` / `VoucherDetail.voucher` | `GET /rewards/vouchers/:id` → `voucher` | `voucherId` = `voucher.id` (the `redemptions.id`, not the RDM code). |
| `voucher.status: 'Active' \| 'Used' \| 'Expired'` | `voucher_status()` | Same strings. The client never derives status. |
| `voucher.created_at` (shown as "Redeemed") | `redemptions.created_at` | Doc §6.4 calls it `redeemed_at`; there is no such column or field (Q-33). |
| `voucher.voucher_expires_at` | computed (R5.2) | Not a column. |
| `voucher.item.image` (D5) | `reward_items.image` | Field is `image`, not `image_url`. |
| `VoucherQrCode value` (D4) | `voucher.voucher_code` | No separate QR field. `renderQrCode` encodes the code string. |
| `voucher.item.fulfillment` | `redemptions.fulfillment` | Snapshot. |
| `voucher.address` | `address_*` columns | `null` for digital. |
| `MarkUsedConfirmModal.error: WalletError` | 404 / 409 / 500 envelope | `NETWORK_ERROR` and `INTERNAL_ERROR` get fixed copy; other codes show `error`. On 409 `ALREADY_USED`, Dev should close the modal and replace the voucher with `body.voucher` (do not show it as an error, since it is the replay of a committed request). On 409 `VOUCHER_EXPIRED`, keep the modal's error message and replace the voucher with `body.voucher` so the detail re-renders as Expired. |
| `MarkUsedConfirmModal.submitting` | request in flight | Disable double submit; the server is safe anyway. |
| `VoucherDetail.status = 'error'` + `error` | GET 404 `VOUCHER_NOT_FOUND` | Shows the server message "Voucher not found." |

---

## UX notes
UX must design the following screens, with every listed state. Reuse the design tokens defined in Doc §7 (`tokens.css`).

1. **Auth: Login / Create Account (tabs)**.
   - States: idle, live password-policy checklist (8+ chars, 1 uppercase, 1 number), inline field errors, submitting (button disabled), generic "Invalid email or password", "Email already registered", **locked** (a "try again in mm:ss" countdown from `retry_after_seconds`), network or server error.
   - Do NOT include the Mock's demo controls ("Simulate Failed Login", "Unlock Account (QA Reset)", "One-Click Demo Logins").
2. **Onboarding (3 steps, with a progress indicator)**.
   - (a) Carousel: 3 slides (Track Runs, Earn Points, Claim Rewards), dots, Back/Next, "Skip".
   - (b) Profile form: display name, gender select (Prefer not to say, Female, Male, Non-binary), DOB date picker, weight (kg), height (cm), weekly goal. The Mock shows a slider with 5, 30 and 60 km markers and a default of 15. Include validation states.
   - (c) Permissions: two toggles defaulting to ON, with "Skipped — you can enable later in Settings" feedback, a +250 Welcome Bonus card, and the "Complete Setup & Claim +250 PTS" action with submitting and error states.
   - Also design the resumed-onboarding state and "already onboarded" handling.
3. **Home / Profile dashboard**.
   - Avatar initial, name, email, Weekly Goal at a 0% placeholder (with no fake progress), a prominent balance (with an "—" unavailable state), and an expiring-soon banner that is hidden when null.
   - Ledger history list: +/− styling, label, timestamp, the complete history in one scrollable list (no "Load more" or paging; D6), plus empty, loading and error states. The expiring-soon banner shows only points still unspent.
4. **Edit Profile modal**. Fields: display name, weight, height and weekly goal, with validation, saving and error states.
5. **Catalog grid + Item detail** (minimal, to support redemption). Cards show image, title, cost and stock badge (In Stock / Out of Stock). The detail shows description, terms and fulfillment type. The "Redeem Now" button has three states: enabled, disabled "Need N more points", and disabled "Out of Stock".
6. **Confirm Redemption modal**.
   - It shows the item, the current balance, the deduction and the new balance. Do **not** display the idempotency key to users; the Mock shows one, but that was a demo affordance.
   - Physical items add a shipping address form with 5 fields and per-field errors.
   - States: submitting (locked against double-submit), success (shows RDM and RUN codes), out-of-stock (the item sold out while confirming), insufficient points, rolled-back error with "Try again" (which reuses the same key), and network-retry in progress.
7. **Session expired**. Any 401 sends the user to Login with a short notice.
8. **My Rewards wallet (E5)**. Already delivered by UX (`Wallet/`, see [UX deliverables](#ux-deliverables)); listed here so the DoD covers its states: list with All/Active/Used/Expired filter, loading, error and empty; voucher detail with item photo (D5), QR (D4), copy code, Used/Expired dimmed; Mark-as-used confirm, submitting, `VOUCHER_EXPIRED` error, and network/server error.

## QA test focus
Run everything against a real PostgreSQL 16 test DB (Doc §9). Concurrency tests must fire truly parallel requests (e.g. `Promise.all` with ≥ 10 requests through separate connections) and assert DB state, not only HTTP responses.

**Double redemption / race**
- Q1: Two users, an item with stock 1, parallel redeem. Expect exactly 1 success (201) and 1 `OUT_OF_STOCK`. Stock = 0, never −1. There is exactly 1 redemption row and the loser's ledger is unchanged.
- Q2: Same user, **different keys**, same item, a balance that covers 1. Expect exactly one 201 and the rest `INSUFFICIENT_POINTS`. Final `SUM(delta) >= 0`.
- Q3: Same user, **different items**, a balance that covers only one (this targets the per-user lock, [A-2]). Expect exactly one success and a balance that never goes negative.
- Q4: Fault injection mid-transaction (after the ledger INSERT, and again after the stock UPDATE). Ledger, stock and redemptions are byte-for-byte unchanged, and the response is 500 `ROLLED_BACK`.

**Idempotency replay**
- Q5: Same user, same key, 10 parallel requests. Expect exactly one 201 and nine 200s, identical `redemption_code` and `voucher_code` everywhere, 1 ledger row, 1 redemption row, and stock −1 (mirrors Deck p.6).
- Q6: Sequential replay after commit returns 200, `replayed:true`, and the `Idempotent-Replayed` header. Same key with a different item gives 422. Same key from a different user is independent (201). A key that failed earlier (409) can be reused successfully later. A body/header key mismatch gives 400.
- Q7: Code-collision retry. Stub the generator to return an existing code twice. Expect success on the 3rd attempt, and 500 `ROLLED_BACK` with no side effects once retries are exhausted.

**Ledger immutability**
- Q8: Direct SQL `UPDATE`, `DELETE` and `TRUNCATE` on `point_ledger` each raise `LEDGER_APPEND_ONLY`. Static check: `grep -RniE "update\s+point_ledger|delete\s+from\s+point_ledger|truncate\s+point_ledger" src/` returns nothing.
- Q9: The balance shown by `/auth/me`, `/profile`, `/rewards/catalog` and the redeem response equals `SUM(delta)` checked independently in SQL after every scenario.
- Q10: Welcome bonus race. 5 parallel `/onboarding` requests give exactly one welcome_bonus row, one 200 and four 409s. Expiry race: parallel `/profile` reads give exactly one `expiry_adjustment` per expired row that still had unspent points.
- Q11: FIFO expiry. Seed earnings with back-dated `expires_at` and redemptions in several orders (fully spent, partly spent, unspent, multiple earnings expiring at once). Assert each adjustment = the FIFO unspent amount, no adjustment for fully spent rows, and `SUM(delta) >= 0` after every pass. Also redeem while an earning expires inside the redeem transaction.

**Wallet (E5)**
- Q12: Concurrent mark-as-used. 10 parallel `POST /rewards/vouchers/:id/use` for one Active voucher (same user, separate connections). Expect exactly one 200 and nine 409 `ALREADY_USED`, all carrying the same `used_at`, and the DB `used_at` equal to it.
- Q13: Mark-as-used on an expired voucher. Fixture: a redemption inserted with a back-dated `created_at` so that `voucher_expires_at < now()` (insert directly; `created_at` cannot be UPDATEd because of the guard trigger). Expect 409 `VOUCHER_EXPIRED`, `used_at` still NULL, and GET returns `status = "Expired"`. Also: a voucher used before expiry and now past expiry returns `Used` on GET and 409 `ALREADY_USED` on POST.
- Q14: Cross-user access. User A requests B's voucher via GET `/rewards/vouchers/:id` and POST `/use`. Both return 404 `VOUCHER_NOT_FOUND`, with a status and body identical to a non-existent id. B's `used_at` is unchanged, and A's `/rewards/wallet` never lists B's vouchers.
- Q15: Status boundary. (a) SQL unit tests of `voucher_status(NULL, T, t)` for `t = T − 1 µs` → `Active`, `t = T` → `Expired`, `t = T + 1 µs` → `Expired`; `voucher_status(<ts>, T, T + 1 day)` → `Used`. (b) HTTP: vouchers seeded with `voucher_expires_at = now() + 1 min` and `now() − 1 min` read as `Active` and `Expired`. (c) `voucher_expires_at` in the response equals `created_at + voucher_valid_days` exactly. (d) The E4 redeem response uses the same derivation.
- Q16: Mark-as-used never changes points. Before and after every Q12–Q15 run, `SUM(delta)`, the `point_ledger` row count for the user and `reward_items.stock` are identical. Static check: the `markVoucherUsed` code path contains no `point_ledger` write.
- Q17: `redemptions` guard. Direct SQL UPDATE of any column other than `used_at`, clearing `used_at`, or setting it a second time each raise (`REDEMPTION_IMMUTABLE` / `REDEMPTION_USED_AT_ONCE`); `used_at < created_at` violates `redemptions_used_at_chk`. Static check: the only `UPDATE redemptions` in `src/` is the mark-as-used statement.

**Also**
- Lockout under parallel failures.
- Session sliding expiry, expired-session rejection, and logout invalidation.
- `/profile` returns the complete ledger (no pagination) within the < 500 ms target.
- DOB round-trips with no timezone shift.
- `/profile` and catalog respond in < 500 ms.
- Wallet, voucher detail and mark-as-used respond in < 500 ms.

## Definition of Done
- [ ] All AC-1.x through AC-5.x pass as automated Vitest integration tests (server, real PG16) plus component tests for each UX state (client), including the Wallet components wired to the E5 API.
- [ ] The QA suite Q1–Q17 (including the E5 wallet tests Q12–Q17) is green and stable across 3 consecutive runs.
- [ ] E5: the three wallet endpoints exist exactly as specified; `voucher_status()` and the `redemptions_guard_update` trigger are installed; mark-as-used writes no `point_ledger` row.
- [ ] `schema.sql` applies idempotently at startup, twice in a row on the same DB, with no errors. Every DDL object in this handoff exists with the exact constraint and index names.
- [ ] No `UPDATE`, `DELETE` or `TRUNCATE` on `point_ledger` anywhere in `src/` (grep gate). The append-only triggers are installed.
- [ ] All SQL is parameterized. No ORM. Every error response uses the JSON envelope with no stack traces.
- [ ] The `rr_session` cookie carries `HttpOnly`, `SameSite=Lax` and `Max-Age=86400` (plus `Secure` in production). No JWT, and no raw tokens in the DB.
- [ ] `npm run lint` (`tsc --noEmit`), `npm test` and `npm run build` all pass.
- [ ] UX designs exist for every state listed in UX notes, and the implementation matches them.
- [ ] Seed script loads 12 catalog items and demo users. The seed never uses the `welcome_bonus` reason.
- [ ] QA signs off in this handoff file. Each open question is resolved or explicitly deferred by the PO.

## Out of scope for Sprint 1
- GPS run tracking, step counting, HealthKit / Google Fit integration, the run-ingest and anti-cheat pipeline, and the "+20 PTS per km" earning rule. `run_credit` rows come from seed data only. Sources: BRD §2; Doc §13; Deck p.5 "NEXT"; Mock.
- SSO, email verification, password reset or change, email change, account deletion. Sources: BRD §4.1 note; not specified elsewhere.
- Catalog filters ("Eligible Now", "In Stock Only"), an admin or back-office UI, and inventory management. Sources: Mock; ADR-0011.
- Peer-to-peer transfers, tiered memberships, payment gateway (BRD §2). Push-notification delivery.
- Scheduled jobs: periodic expiry settlement (expiry runs on read only) and a session-cleanup job (Doc §13).
- `GET /api/users/:id` legacy endpoint (Q-21).
- Telemetry, data warehouse, object storage, BI (Deck p.5 "NEXT"). Rate limiting beyond the login lockout (Doc §13).
- Real weekly-goal progress (it stays a 0% placeholder) and avatar upload (BRD FR-3.1).

## Open Questions / Assumptions

### Doc conflicts (resolved per precedence, PO to confirm)
| # | Conflict | Sources | Spec decision |
|---|---|---|---|
| Q-1 | The BRD says "Delivered (as-built)" with 202/202 tests, yet the repo has no `src/`. | BRD header & §7; git status | **Decided (PO, 2026-12-06):** rebuild from scratch in this repo, following the documented as-built design. |
| Q-2 | The Mock says "JWT + Atomic Ledger" and "JWT Session Active". The BRD and Doc require server-side sessions with no JWT. | Mock; BRD FR-1.4; Doc §8; ADR-0004 | Server-side sessions with `rr_session`. No JWT. |
| Q-3 | The Mock names the ledger table `point_transactions`. The ER and BRD say `point_ledger`. | Mock; ER; BRD NFR | `point_ledger`. |
| Q-4 | Ledger pagination: the BRD and Doc say "complete history, no pagination" (D6), but the Sprint request requires pagination. | BRD FR-3.3; Doc §13; Sprint request | **Decided (PO, 2026-12-06):** no pagination; D6 stands. `/profile` returns the complete history and there is no `/profile/ledger` endpoint. |
| Q-5 | Onboarding field optionality: the BRD lists DOB, weight/height and goal as mandatory. The Doc API lists weight, height and goal as "optional". | BRD FR-2.3; Doc §5 | Required (BRD wins). Columns stay nullable until onboarding. |
| Q-6 | Idempotency key transport and format: the Doc uses a body field `idempotency_key` with a UUID. The Deck uses `idempotencyKey` (camelCase). The Mock shows `idem_9a8f2c`. The Sprint request says `Idempotency-Key`. | Doc §5, §6.4; Deck p.5; Mock | Accept both the body field (snake_case) and the header [A-15]. |
| Q-7 | The docs don't say what happens when a key is reused with a different payload. They only say "replay returns the original voucher". | BRD §4.4 note; Doc §6.4 | 422 `IDEMPOTENCY_KEY_MISMATCH` [A-18]. Alternative: always replay the original. **Confirm.** |
| Q-8 | The Doc and Deck lock **only** `reward_items FOR UPDATE`. The same user redeeming two different items at once could pass both balance checks and double-spend. | Doc §6.4; Deck p.5 step 9 | **Decided (PO, 2026-12-06):** lock `users` FOR UPDATE first, then `reward_items` [A-2]. |
| Q-9 | An expiry adjustment deducts the **full** amount of the expired earning row. If those points were already spent, the balance can go negative. Consumption order (FIFO or not) is undefined. | Doc §6.3; BRD FR-3.4 | **Decided (PO, 2026-12-06):** FIFO. Spending uses the earliest-expiring points first, and expiry deducts only the unspent part of each earning (R3.4, R3.5). The balance can never go negative. |
| Q-10 | Redeem HTTP statuses: the Deck gives replay 200, failures 409 and success 201. The Doc lists codes without statuses. | Deck p.5; Doc §5 | 404 for UNKNOWN_ITEM, 400 for INVALID_ADDRESS and 500 for ROLLED_BACK are assumed. |
| Q-11 | The Doc cites lockout as "FR-1.5" and "423-style", and mark-as-used as "FR-4.7". The BRD has neither FR-1.3, FR-1.5 nor FR-4.7. Lockout is FR-1.2. | Doc §5; BRD §4 | Use BRD numbering. 423 `ACCOUNT_LOCKED` [A-6]. |
| Q-12 | The BRD scope table lists "Email / SSO" as in scope, but the BRD §4.1 note puts SSO out of scope. | BRD §2 vs §4.1 | SSO out of scope. |
| Q-13 | Version drift: the file is named `v1_0`, its content is v1.2, and the Doc references "BRD v1.1". | BRD; Doc header | Content v1.2 is authoritative. |
| Q-14 | Handoff location: the Doc uses `.agents/work/<JIRA-KEY>/handoff.md`, CLAUDE.md uses `.agents/work/handoff.md`. | Doc §3, §12; CLAUDE.md | CLAUDE.md path. |
| Q-15 | The Deck says the profile holds "age". The BRD and ER store `date_of_birth`. | Deck p.2; BRD FR-2.3; ER | DOB. Age is derived if ever needed. |
| Q-19 | The ER notes "user_id ON DELETE CASCADE" without saying for which tables. A cascade into `point_ledger` would conflict with append-only. | ER; Doc §4.2 | sessions and redemptions CASCADE, point_ledger RESTRICT. No user deletion in Sprint 1. |
| Q-20 | The Doc's schema backfill `UPDATE point_ledger SET expires_at …` violates append-only. | Doc §4.3 | Not needed (greenfield). Forbidden. |
| Q-21 | `GET /api/users/:id` is unauthenticated, and the BRD itself flags it for hardening. | BRD §4.3 note, §7; Doc §5 | Do not build. |
| Q-22 | BRD Scenario 1 says "voucher code is generated in My Rewards", but the wallet is not part of the four Sprint 1 epics. | BRD §7, FR-4.5 | **Decided (PO, 2026-12-06):** wallet UI and API in Sprint 1 (E5) |
| Q-24 | The Mock shows weekly progress "9.0 km of 15 km (60%)". The BRD says it is a 0% placeholder. | Mock; BRD FR-3.1 | 0% placeholder. |
| Q-26 | The Mock has demo/QA controls (unlock, simulate failure, demo logins, "Log Sample 5km Run"). | Mock | Not built. |
| Q-28 | The exact list of 12 catalog items (titles, costs, stock, validity days, images) isn't fully given. The Mock has partial costs (350/500/600/750/900/1500). | Doc §11; Mock; BRD D3 | **PO to supply the seed list.** Minimum items are defined in E4. |
| Q-31 | Voucher expiry is not snapshotted. The ER has no `voucher_expires_at` (or status) column on `redemptions`, so expiry is `created_at + reward_items.voucher_valid_days` read live; changing `voucher_valid_days` (or `title`/`image`) later would retroactively change existing vouchers. `cost` and `fulfillment` are snapshotted, validity is not. | ER; Doc §4.2, §6.4; BRD D1 | Compute from the join (ER as-built) [A-24]. Harmless in Sprint 1 (seed-only catalog, no admin UI). **Decided (PO, 2026-12-06):** compute from the join; no snapshot column in Sprint 1. Revisit (snapshot `voucher_expires_at` at redeem) before any catalog-edit feature ships. |
| Q-32 | Retrying mark-as-used: the docs say only "sets used_at exactly once". Not defined whether a repeat returns 200 (idempotent) or an error. | Doc §5, §6.4 | 409 `ALREADY_USED` with the current voucher (original `used_at`) in the body; no idempotency key [A-20]. Concurrent requests: exactly one 200. **Decided (PO, 2026-12-06):** as specified. |
| Q-33 | Doc §6.4 calls the redemption timestamp `redeemed_at`; the ER and the E4/UX field are `created_at`. | Doc §6.4; ER; `types.ts` | **Decided (PO, 2026-12-06):** `created_at` (ER wins). No `redeemed_at` field. |
| Q-34 | Can physical (shipped) vouchers be "marked as used" by the user, and what does Used mean for them? The docs put no restriction on fulfillment type. | Doc §5; BRD FR-4.5 | Allowed for both types, self-service, honor system [A-23]. **Decided (PO, 2026-12-06):** as specified. |

### Assumptions (BA-inferred; each cites its basis)
- **A-1** Error `code` and `fields` added to the documented `{ "error": "…" }` envelope. Basis: Doc §5 lists "machine-readable failure codes" for redeem.
- **A-2** Per-user `users` row lock before any ledger write. Basis: CLAUDE.md "FOR UPDATE"; Q-8.
- **A-3** Field limits and ranges are not in any doc:
  - display_name ≤ 50; password ≤ 128; email ≤ 254.
  - weight 20–300 kg, height 50–272 cm, goal 1–200 km (the Mock slider runs 5–60).
  - DOB ≥ 1900; address field lengths; strict JSON number types.
  - No minimum age is specified (Q-16: PO to decide whether a minimum age such as 13+ or 16+ applies).
- **A-4** `Secure` cookie flag in production. Basis: Doc §13 "secure cookies (Secure) behind TLS".
- **A-5** The cookie is re-issued on every authenticated request so that the cookie's lifetime tracks the sliding DB expiry. Basis: Doc §6.1.
- **A-6** Lockout returns HTTP 423 with `retry_after_seconds`. Basis: Doc §5 "423-style lockout message"; Mock 15:00 countdown.
- **A-7** Login rotates (deletes) the old session presented in the cookie. Basis: general session-fixation hygiene; not in the docs.
- **A-8** Logout is idempotent and returns 204. Basis: Doc §5 "Destroys the session row, clears the cookie".
- **A-9** Permission toggles are client-only and not persisted. Basis: the ER has no column (Q-23).
- **A-10** "Past date" for DOB is checked against server `CURRENT_DATE`. Basis: Doc §6.2.
- **A-11** Editable fields: display name, weight, height and goal (Mock Edit modal). Gender and DOB are not editable. PATCH before onboarding returns 409. Basis: Mock; Doc §5.
- **A-12** `reason` enum `welcome_bonus | run_credit | redemption | expiry_adjustment`, plus the sign/expiry CHECKs. Basis: Doc §4.2–4.3, §6.3; Deck p.5 "run_credit".
- **A-13** *(Withdrawn by the Q-4 decision: no pagination.)*
- **A-14** Append-only is enforced by triggers, and tests reset by recreating the schema. Basis: ADR-0003; CLAUDE.md.
- **A-15** Dual key transport (body or header) with a format rule. Basis: Q-6.
- **A-16** The `XXX` in `RUN-XXX-####` is 3 random `[A-Z0-9]` characters. The Mock examples (`RUN-5KM-`, `RUN-BTL-`, `RUN-GEL-`) suggest an item-derived prefix, but the ER has no column for one (Q-17: PO to confirm whether a per-item prefix is required). Collisions retry up to 5 times. Q-18: the RDM 5-digit space caps the system at 100k redemptions.
- **A-17** A replay returns 200, `replayed:true` and the `Idempotent-Replayed: true` header. Basis: Deck p.5 step 5 "replay original voucher, 200".
- **A-18** Reusing a key for a different item returns 422. Basis: Q-7.
- **A-19** Voucher status is derived by one IMMUTABLE SQL function `voucher_status(used_at, voucher_expires_at, at)` called with `now()`; the boundary instant is Expired. Basis: Doc §6.4 "Used if used_at is set; else Expired when … ≤ now"; ADR-0008.
- **A-20** Mark-as-used replay rule: 409 `ALREADY_USED` with the voucher in the body, no idempotency key (state is the natural idempotency guard). `VOUCHER_EXPIRED` is also 409. Basis: Q-32; Q-10 style (state conflicts are 409).
- **A-21** `redemptions` UPDATE guard trigger (only `used_at`, NULL → timestamp, once) and `redemptions_used_at_chk`. Basis: CLAUDE.md append-only; Doc §5 "exactly once, never cleared".
- **A-22** The wallet returns the full list with no pagination and no server-side filter. Basis: Doc §5 "User's vouchers newest first"; D6 by analogy.
- **A-23** Mark-as-used is self-service for digital and physical vouchers. Basis: Q-34.
- **A-24** `voucher_expires_at` is computed from the live `reward_items.voucher_valid_days`. Basis: ER has no column; Q-31.
- **Q-23** Should permission choices be persisted for the later "re-prompt at a natural point" (BRD §4.2 note)? Deferred.
- **Q-25** What is the production CORS origin list? Doc §8 says it must be locked down. Needed before deploy, not in Sprint 1.
- **Q-27** Which `reason` should seed earnings use? `run_credit` is assumed (Deck p.5).
- **Q-29** Should API endpoints refuse non-onboarded users (other than PATCH /profile)? Assumed no. The client routes them by `is_onboarded`.
- **Q-30** Display name is collected at registration (Doc §5) and again at onboarding (BRD FR-2.3). Assumed: it is pre-filled at onboarding and can be overwritten there.

---
*Next: UX, design the screens in "UX notes". When you're done, append the design links and decisions below this line, set Status = READY FOR DEV, and set Next role = Dev.*

## UX deliverables

**Owner:** UX · **Date:** 2026-12-06 · **Location:** `src/client/components/` (index: `index.ts`, props reference: `README.md`)

The UX deliverable is a set of presentational React 18 + TypeScript + Tailwind components. They use props and callbacks only: no fetch, no API calls, no global state, no router. Prop names and error codes are the exact field names and codes in this handoff, and error props accept the API envelope `{ code, error?, fields? }` as-is. `NETWORK_ERROR` is a client-only code for a rejected fetch. Forms are controlled, run the client validators in `shared/validation.ts` (mirrors of R1.1, R1.2, R2.3, R2.4, R3.8 and R4.5), and call their submit callback only when the values are valid.

### Components
- **shared/**: `Button`, `TextField`, `SelectField`, `Modal` (focus trap, Escape, focus restore, scroll lock, non-dismissible while busy), `Badge`, `Alert`, `Spinner`, `Toggle` (`role="switch"`), `EmptyState`, `ItemImage` (photo with fallback), `CopyButton`, `BrandMark`, `AppShell` (sidebar/top bar, balance pill, nav, logout), `useCountdown`, `validation.ts`, `format.ts`.
- **Auth/**: `AuthScreen`, `LoginForm`, `RegisterForm`, `PasswordField`, `PasswordPolicyChecklist`, `LockoutBanner`, `SessionExpiredNotice`.
- **Onboarding/**: `OnboardingLayout`, `StepProgress`, `OnboardingCarousel`, `ProfileForm`, `WeeklyGoalSlider`, `PermissionsStep`.
- **Dashboard/**: `ProfileHeader`, `WeeklyGoalProgress`, `BalanceCard`, `ExpiringSoonBanner`, `LedgerList`, `EditProfileModal`.
- **Catalog/**: `CatalogGrid`, `CatalogCard`, `StockBadge`, `ItemDetailModal`, `RedeemButton`, `AddressForm`, `ConfirmRedemptionModal`, `getRedeemEligibility`.
- **Wallet/** (My Rewards, BRD FR-4.5): `WalletList`, `WalletVoucherCard`, `VoucherStatusBadge`, `VoucherDetail`, `VoucherQrCode`, `MarkUsedConfirmModal`.
- **Tokens**: `styles/tailwind.preset.ts` (brand indigo, volt accent, Inter/JetBrains Mono, `animate-enter`) and `styles/tokens.css` (CSS variables `--rr-*`, `.rr-range` slider, reduced motion).

### Screen → component mapping
| UX note / screen | State | Component (prop) |
|---|---|---|
| 1 Auth | tabs | `AuthScreen` (`tab`, `onTabChange`) |
| 1 Auth | live password checklist | `RegisterForm` → `PasswordPolicyChecklist` |
| 1 Auth | inline field errors | `LoginForm` / `RegisterForm` (`error.fields`) |
| 1 Auth | submitting | `submitting` (button disabled, `aria-busy`) |
| 1 Auth | invalid credentials | `LoginForm` `error.code='INVALID_CREDENTIALS'` → fixed generic copy |
| 1 Auth | email already registered | `RegisterForm` `error.code='EMAIL_TAKEN'` → inline on email + "Sign in instead" |
| 1 Auth | locked mm:ss | `LoginForm` `error.code='ACCOUNT_LOCKED'` + `retry_after_seconds` → `LockoutBanner` (submit disabled until 00:00, then `onLockExpired`) |
| 1 Auth | network / server error | `error.code='NETWORK_ERROR' \| 'INTERNAL_ERROR' \| 'MALFORMED_JSON'` |
| 2a Onboarding | carousel | `OnboardingCarousel` (`slide`, `onSkip` → step 2) inside `OnboardingLayout` (`step`) |
| 2b Onboarding | profile form + validation | `ProfileForm` (`values`, `fieldErrors`), `WeeklyGoalSlider` (5–60, step 5, default 15) |
| 2c Onboarding | permissions, +250 card, complete | `PermissionsStep` (`permissions`, `submitting`, `error`) |
| 2 Onboarding | resumed | `OnboardingLayout resumed` |
| 2 Onboarding | already onboarded | `PermissionsStep error.code='ALREADY_ONBOARDED'` → "Go to dashboard" |
| 2 Onboarding | server validation | `PermissionsStep error.code='VALIDATION_ERROR'` → "Review profile" (go back to step 2 and pass `fields` to `ProfileForm.fieldErrors`) |
| 3 Dashboard | profile header | `ProfileHeader` |
| 3 Dashboard | weekly goal 0% | `WeeklyGoalProgress` (`progress_pct` = `weekly_goal_progress_pct`) |
| 3 Dashboard | balance / "—" | `BalanceCard` (`balance: null` → "—") |
| 3 Dashboard | expiring soon | `ExpiringSoonBanner` (`expiring_soon: null` → renders nothing) |
| 3 Dashboard | ledger: full list, +/−, empty, loading, error | `LedgerList` (`items`, `status`) |
| 4 Edit Profile | validation, saving, error | `EditProfileModal` (`saving`, `error` incl. `ONBOARDING_INCOMPLETE`) |
| 5 Catalog | grid + cards + stock badge | `CatalogGrid`, `CatalogCard`, `StockBadge` |
| 5 Catalog | item detail | `ItemDetailModal` (incl. `UNKNOWN_ITEM`) |
| 5 Catalog | Redeem Now, 3 states | `RedeemButton` / `getRedeemEligibility` |
| 6 Confirm Redemption | balance → deduction → new balance | `ConfirmRedemptionModal phase='confirm'` |
| 6 Confirm Redemption | shipping address | `ConfirmRedemptionModal` → `AddressForm` (physical only; `INVALID_ADDRESS` fields `address.*`) |
| 6 Confirm Redemption | submitting (double-submit locked) | `phase='submitting'` |
| 6 Confirm Redemption | network retry in progress | `phase='retrying'` (`retryAttempt`, `maxRetries`) |
| 6 Confirm Redemption | success (RDM + RUN) | `phase='success'`, `result` (incl. `replayed`) |
| 6 Confirm Redemption | out of stock / insufficient points | `phase='error'`, `error.code='OUT_OF_STOCK'` / `'INSUFFICIENT_POINTS'` (`points_needed`) |
| 6 Confirm Redemption | rolled back + Try again | `phase='error'`, `error.code='ROLLED_BACK'` → `onTryAgain` (Dev reuses the same key) |
| 6 Confirm Redemption | network error + Try again | `phase='error'`, `error.code='NETWORK_ERROR'` → `onTryAgain` (Dev reuses the same key) |
| 7 Session expired | notice | `SessionExpiredNotice` passed as `AuthScreen notice` |
| My Rewards (FR-4.5) | list with Active/Used/Expired filter, loading, error, empty | `WalletList` (`vouchers`, `status`) + `WalletVoucherCard` + `VoucherStatusBadge` |
| My Rewards (FR-4.5) | voucher detail, QR (D4), item photo (D5) | `VoucherDetail` (`renderQrCode`) + `VoucherQrCode` |
| My Rewards (FR-4.5) | Mark as used: confirm, submitting, error | `VoucherDetail onRequestMarkUsed` → `MarkUsedConfirmModal` (`submitting`, `error`) |
| App layout | nav, balance pill, logout | `AppShell` |

### Design decisions and deviations from the Mock
1. **Removed demo/QA affordances (Q-26)**:
   - "Simulate Failed Login", "Unlock Account (QA Reset)", "One-Click Demo Logins", "Log Sample 5km Run", and the QA drawer.
   - The idempotency-key row in the confirm modal.
   - The "Failed Attempts: n/5" pill: the server is enumeration-safe and never returns a count.
   - The "JWT + Atomic Ledger" / "JWT Session Active" labels (Q-2) and the `point_transactions` table label (Q-3).
2. **Brand name**: the default is "Running & Earning" (Doc §7). The Mock says "StrideRewards" and the BRD says "Running & Rewards". `appName` is a prop on `AuthScreen` / `AppShell` / `BrandMark`. **PO to confirm.**
3. **Auth marketing pills**: "+20 PTS per km" is replaced with "+250 PTS Welcome bonus", because run earning is out of scope and the pill would promise it.
4. **Password checklist** shows only on Create Account. Login does not validate policy client-side; it only checks that both fields are filled. Login errors always use the fixed generic copy, whatever the server message says (R1.8).
5. **Weekly goal**: onboarding uses the Mock slider (5–60 km, step 5, default 15). The Edit Profile modal uses a number input with the server range 1–200 km (as the Mock does), so existing values outside the slider range are not clamped.
6. **Dashboard**:
   - No fake data: the "Verified Runner" badge, "HealthKit Synced", "9.0 km of 15 km (60%)" (Q-24) and "Ready to redeem across N rewards" are removed.
   - The ledger is a single scrollable list (`max-h` with keyboard-focusable scroll). The Mock's table, Audit ID column, search box and type filter are dropped. The handoff asks for none of them, and D6 is a full list.
   - Each row shows its label, timestamp, signed delta, the RDM code for redemptions and the expiry date for earnings.
7. **Catalog**:
   - The Mock's "Eligible Now" / "In Stock Only" filters are omitted (out of scope).
   - The stock badge shows "In Stock" or "Out of Stock" rather than a count ("8 in stock"). A stock of 1 shows "In Stock · Only 1 left". The detail view shows the exact count.
   - Item photos replace the Mock's emoji (D3), with a neutral fallback.
8. **Redeem button**: adds a defensive fourth state, "Balance unavailable", disabled when `balance` is null. Out of stock takes precedence over insufficient points, matching the server order.
9. **Confirm Redemption** is a single modal with a `phase` state machine. The Mock instead closed the modal and showed toasts. Errors are shown in place and always say "No points were deducted". On success the modal shows the codes, and the user then goes to My Rewards.
10. **Wallet (FR-4.5)**:
    - Status filter tabs come from the Mock.
    - The QR code area is included because BRD D4 calls for QR codes on wallet vouchers. It uses a `renderQrCode` slot, so the components stay library-free.
    - Used and Expired vouchers show a dimmed QR with a status overlay, a struck-through code, and no Copy or Mark-as-used.
    - "Mark as used" always goes through a confirm modal, because the action is one-way.
    - The Mock's decorative barcode is replaced by the D4 QR.
11. **Mock layout and colors kept**: the dark gradient balance card, volt accent for PTS, indigo primary, amber expiry banner, and emerald/rose for +/−. Emoji icons are replaced with SVGs.

### Notes for Dev
- **Idempotency**: generate the key in `ConfirmRedemptionModal.onConfirm` (one per attempt). Reuse it for automatic retries (`phase='retrying'`) and for `onTryAgain` after `ROLLED_BACK` or `NETWORK_ERROR`. Never render it.
- **Onboarding draft (R2.8)**: `ProfileFormValues`, `PermissionChoices`, `step` and `slide` are plain JSON. Key the draft by user id. Use `toOnboardingPayload(values)` for the strict-number request body.
- **Lockout**: pass the 423 body as `error`. Each new error object restarts the countdown.
- **Wallet data**: `WalletVoucher` uses the `redemption` fields already defined in E4 (`redemption_code`, `voucher_code`, `voucher_expires_at`, `status`, `used_at`, `item.image`, `cost`, `address`). The Mark-as-used error prop is `ApiError<string>`. The UI special-cases `NETWORK_ERROR` and `INTERNAL_ERROR` and otherwise shows the server `error` message, so it works with whatever codes the Wallet API spec defines.
- **Dependencies and Tailwind setup**: see `src/client/components/README.md`. They are react/react-dom 18, tailwindcss ^3.4 (preset), qrcode.react (optional, for D4), Inter / JetBrains Mono fonts, and Vitest + Testing Library for component tests.
- **Not run**: UX had no shell access, so the components have not been type-checked or rendered. Dev's first `tsc --noEmit` will be the first compile.

---

<a id="dev-deliverables"></a>
## Dev deliverables

**Owner:** Dev · **Date:** 2026-12-06 · **Status:** READY FOR QA · Nothing has been committed to git.

### How to run
1. Requirements: Node >= 22 (verified on v26.14.0) and PostgreSQL 16.
   - Without a local install: `docker run -d --name rr-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16`, then `CREATE DATABASE running_rewards;`, or point `DATABASE_URL` at `/postgres`.
2. Run `cp .env.example .env` and set the variables:
   - `DATABASE_URL`
   - `PORT` (default 4000)
   - `NODE_ENV`
   - `CORS_ORIGIN` (comma-separated; default `http://localhost:5173`)
   - optional `PG_POOL_MAX` (default 10), `TRUST_PROXY=1`, and `VITE_API_BASE` (client build)
3. Run `npm install`.
4. Run `npm run seed`.
   - It applies the schema, inserts the 12-item **placeholder** catalog and, unless `NODE_ENV=production`, the demo user `demo.runner@example.com` / `Runner123` with +1000 `run_credit`.
   - `npm run seed -- --no-demo` inserts the catalog only.
   - The seed is idempotent: `ON CONFLICT DO NOTHING`, so stock is never reset.
5. Run `npm run dev`. It starts the API on :4000 (`tsx watch`) and Vite on :5173. The dev client calls `http://localhost:4000/api` with `credentials: 'include'`, so CORS is exercised.
6. Other scripts:
   - `npm run build`: `tsc` builds the server to `dist/server` and copies `schema.sql`; Vite builds the client to `dist/client`.
   - `npm start`: runs `node dist/server/index.js`. With `NODE_ENV=production` it also serves `dist/client` same-origin.
   - `npm run typecheck`, also available as `npm run lint`: `tsc --noEmit` for the client and the server.
   - `npm test`: `vitest run --passWithNoTests`. QA owns the suites. Test files go in `src/**/*.test.ts(x)` or `tests/**`; component tests add `// @vitest-environment jsdom`.
7. Schema: `ensureSchema()` applies `src/server/schema.sql` at every server start and seed, under a `pg_advisory_lock`.
   - To reset a test DB: `DROP SCHEMA public CASCADE; CREATE SCHEMA public;`, then `ensureSchema()` (A-14).
   - For in-process tests: `createApp()` from `src/server/app.ts` (it does not listen) and `setPool()` / `closePool()` from `src/server/db.ts`.

### File map
| Path | Purpose |
|---|---|
| `package.json`, `tsconfig.json` (client), `tsconfig.server.json` (server, NodeNext) | Scripts, deps, `engines.node >= 22` |
| `vite.config.ts`, `tailwind.config.ts` (UX preset), `postcss.config.js`, `index.html` | Client build; Vitest config |
| `.env.example`, `.gitignore` | Env template; ignores `node_modules`, `dist`, `.env` |
| `src/server/schema.sql` | Handoff DDL verbatim (E1–E5): tables, CHECKs, indexes, append-only triggers, `voucher_status()`, `redemptions_guard_update` |
| `src/server/db.ts` | `pg` pool, type parsers (1082 DATE→string, 1700 NUMERIC→number, 20 INT8→number), `withTransaction`, `ensureSchema`, `setPool`/`closePool` |
| `src/server/app.ts` / `index.ts` / `env.ts` | Express 5 app factory (CORS, JSON, routers, JSON 404 and error handler) / startup / `.env` loader (`process.loadEnvFile`) |
| `src/server/errors.ts` | `HttpError`, envelope `{ error, code, fields?, ...extra }`, global handler (`MALFORMED_JSON`, `INTERNAL_ERROR`, no stacks) |
| `src/server/validation.ts` | Server validators (R1.1, R1.2, R2.3, R2.4, R3.8, R4.4, R4.5, A-3) |
| `src/server/auth.ts` | scrypt, session tokens and cookie, `requireSession` (sliding expiry), `/api/auth/*`, lockout UPSERT |
| `src/server/ledger.ts` | `lockUser`, `getBalance` (SUM), FIFO `applyExpiryAdjustments` (R3.4), `getExpiringSoon` (R3.5), `settledBalance` |
| `src/server/onboarding.ts` | `POST /api/onboarding` (one txn, welcome bonus once) |
| `src/server/profile.ts` | `GET`/`PATCH /api/profile` (complete ledger, no pagination) |
| `src/server/rewards.ts` | Catalog, item detail, redeem (15-step algorithm), wallet, voucher detail, mark-as-used; test seams `codeGenerator`, `redeemHooks` |
| `src/server/users.ts` | Public user columns and lookup |
| `src/server/seed.ts` | Placeholder catalog and demo user |
| `src/client/main.tsx`, `index.css` | Entry: fonts (`@fontsource`), Tailwind directives, then `components/styles/tokens.css` |
| `src/client/App.tsx` | State routing: boot `/auth/me` → Auth / Onboarding (`is_onboarded=false`) / AppShell (Dashboard, Catalog, Wallet); global session-expired handler |
| `src/client/api.ts` | `fetch` wrapper (`credentials: 'include'`, timeout → `NETWORK_ERROR`, fresh error object per failure, 401 hook) |
| `src/client/onboardingDraft.ts` | R2.8 draft in `localStorage`, key `rr_onboarding_draft:<userId>` |
| `src/client/views/{Auth,Onboarding,Dashboard,Catalog,Wallet}View.tsx` | Containers that wire the UX components to the API |

### Endpoints implemented (all under `/api`; JSON envelope on every non-2xx)
| Method / path | Auth | Success | Errors |
|---|---|---|---|
| POST `/auth/register` | – | 201 `{user, balance:0}` + cookie | 400 `VALIDATION_ERROR`, 409 `EMAIL_TAKEN` (23505 on `users_email_uq`) |
| POST `/auth/login` | – | 200 `{user, balance}` + new cookie (old cookie's session rotated) | 400, 401 `INVALID_CREDENTIALS`, 423 `ACCOUNT_LOCKED` + `retry_after_seconds` |
| POST `/auth/logout` | optional | 204, cookie `Max-Age=0` | – |
| GET `/auth/me` | cookie | 200 `{user, balance}` (expiry pass first) | 401 `UNAUTHENTICATED` |
| POST `/onboarding` | cookie | 200 `{user, balance, welcome_bonus}` | 400, 401, 409 `ALREADY_ONBOARDED` |
| GET `/profile` | cookie | 200 `{user, balance, weekly_goal_progress_pct:0, expiring_soon, ledger:{items}}` | 401 |
| PATCH `/profile` | cookie | 200 `{user}` | 400, 401, 409 `ONBOARDING_INCOMPLETE` |
| GET `/rewards/catalog` | cookie | 200 `{balance, items}` | 401 |
| GET `/rewards/items/:id` | cookie | 200 `{balance, item}` | 400, 401, 404 `UNKNOWN_ITEM` |
| POST `/rewards/redeem` | cookie | 201 new / 200 replay (`replayed:true`, header `Idempotent-Replayed: true`) | 400 `VALIDATION_ERROR` / `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_INVALID` / `INVALID_ADDRESS`, 401, 404 `UNKNOWN_ITEM`, 409 `OUT_OF_STOCK` / `INSUFFICIENT_POINTS` (+`balance`,`cost`,`points_needed`), 422 `IDEMPOTENCY_KEY_MISMATCH`, 500 `ROLLED_BACK` |
| GET `/rewards/wallet` | cookie | 200 `{vouchers}` newest first | 401 |
| GET `/rewards/vouchers/:id` | cookie | 200 `{voucher}` | 400, 401, 404 `VOUCHER_NOT_FOUND` |
| POST `/rewards/vouchers/:id/use` | cookie | 200 `{voucher}` (Used) | 400, 401, 404, 409 `ALREADY_USED` / `VOUCHER_EXPIRED` (+`voucher`), 500 `INTERNAL_ERROR` |

Implementation notes for QA:
- **Locks:**
  - Every ledger-writing transaction (onboarding, redeem, the expiry pass in `/auth/me`, `/profile`, catalog and item detail) starts with `SELECT id FROM users WHERE id=$1 FOR UPDATE`.
  - Redeem then takes `reward_items … FOR UPDATE`.
  - Mark-as-used locks only the redemption (`FOR UPDATE OF r`), with no users lock and no ledger write.
- **Ledger writes:** the only `point_ledger` statements are INSERTs (`grep` gate is clean). The only `UPDATE redemptions` is the mark-as-used statement (`src/server/rewards.ts`).
- **Test seams** (in-process only):
  - Override `codeGenerator.generate` in `src/server/rewards.ts` to force code collisions (Q7).
  - Set `redeemHooks.afterLedgerInsert` / `afterStockUpdate` to a function that throws, for fault injection (AC-4.8, Q4).

### Deviations from the spec (with reasons)
1. **`requireSession` validates and slides in one statement**: `UPDATE sessions SET expires_at = now()+24h WHERE token_hash=$1 AND expires_at > now() RETURNING …`. The spec has a SELECT followed by an UPDATE; the single statement is equivalent and atomic.
2. **Welcome-bonus index name**: R2.7 mentions `point_ledger_welcome_bonus_uq`, while the DDL and ER use `idx_point_ledger_welcome_bonus`. The DDL name is used.
3. **Login with a password longer than 128 characters** returns 400 `VALIDATION_ERROR` with no scrypt call and no lockout increment. This applies the E1 edge case "no scrypt call on oversized input" to login as well.
   - Passwords containing Unicode are **accepted**. Length is counted in UTF-16 code units, the same as the client validator. The edge-case sentence "Unicode characters or longer than 128 characters: 400" reads ambiguously; **BA/PO, please confirm.**
4. **Balances on login, catalog and item detail run the expiry pass**, which takes the users lock, so every displayed balance equals the settled `SUM(delta)` (Q9 in QA focus). Onboarding also runs the pass before it returns `balance`.
5. **Additional error codes**:
   - 404 `NOT_FOUND` for unknown `/api/*` routes
   - 413 `PAYLOAD_TOO_LARGE` (JSON limit 32 kB)
   - 415 `UNSUPPORTED_MEDIA_TYPE`
   - Path-id 400s include `fields.id`.
   - PATCH with no editable field returns 400 with `fields.body`.
   - A disallowed PATCH key returns `fields.<key> = "This field cannot be edited."`
6. **Lockout UPSERT**: if a failure lands while the email is already locked (a race past step 2), `locked_until` is kept as is, not extended. `retry_after_seconds` is clamped to 1–900.
7. **Mark-as-used** computes `expired = now() >= created_at + voucher_valid_days` inside the locking SELECT, instead of returning `at` and `voucher_expires_at` and comparing in JS. The semantics are identical, including the boundary.
8. **Redeem in-lock replay (step 5)**: the server runs `ROLLBACK` and then builds the replay outside the transaction, the same way as the step-2 fast path. The replay `balance` is the current settled balance.
9. **Catalog order**: `ORDER BY cost, id`. The spec does not define an order.
10. **Cookies**: Express also emits an `Expires` attribute next to `Max-Age`. The cookie is cleared with `Max-Age=0`.
11. **Client session-expired notice**: it is shown for any **401 `UNAUTHENTICATED`** from a guarded call while signed in. It is **not** shown for:
    - login's 401 `INVALID_CREDENTIALS`, which is not a session problem;
    - the boot-time `/auth/me` probe of a signed-out visitor;
    - logout.

    This is how "any 401 shows the session-expired notice" was interpreted.
12. **Redemption key lifecycle**:
    - The key is generated at the first `onConfirm` and reused for automatic network retries (3 attempts, 15 s timeout each) and for "Try again".
    - Re-confirming after `INVALID_ADDRESS` reuses the same key, because nothing was persisted.
    - The key is cleared on success or when the modal closes, so the next redemption gets a new key.
13. **Framework and assets**:
    - Express 5 (stable) is used instead of 4, because it has native async error propagation.
    - Fonts come from `@fontsource`.
    - The QR code uses `qrcode.react` `QRCodeSVG` with `value = voucher.voucher_code` (R5.9).

### UX component fixes
**None.** All 56 files in `src/client/components/` compiled under `strict` TypeScript with zero errors on the first `tsc --noEmit`, and no component was modified.

### Verification results (actual)
| Check | Result |
|---|---|
| `npm install` | OK. npm 11 reported that the `esbuild` postinstall scripts are "not covered by allowScripts". They are not needed, because the platform binary `@esbuild/win32-x64` installed and the build works. |
| `npm run typecheck` (client + server) | **exit 0**, zero errors |
| `npm run build` | **exit 0**: server to `dist/server` (+ `schema.sql`); client to `dist/client` (JS 257 kB / 77 kB gzip; CSS 83 kB) |
| `npm test` | exit 0, "No test files found" (QA owns the suites) |
| PostgreSQL 16 via Docker | **Not available.** `docker run … postgres:16` failed with "failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine" because the Docker Desktop engine is not running. Not retried. No `psql` or `postgres` binary is installed. |
| Substitute DB | **PGlite 0.6.1 (PostgreSQL 19.0, WASM)** behind `@electric-sql/pglite-socket`, installed in a temp scratch directory and **not** a project dependency. All connections share **one** backend session, so the API ran with `PG_POOL_MAX=1` and requests were serialized. These results show that the SQL and the logic are correct. They **do not** prove PG16 behaviour or anything about locking or concurrency. |
| Schema idempotency | `ensureSchema` + seed ran twice on the same DB with no errors. Present: 3 triggers, 19 indexes with the exact handoff names, and the functions `voucher_status`, `redemptions_guard_update`, `point_ledger_append_only`. |
| Seed | 12 items inserted on run 1 and 0 on run 2. The demo user ledger is a single `run_credit:1000` row, with no `welcome_bonus`. |

Curl smoke test (46 requests, sequential, against the built server). Every status matched the spec:
- **Register:**
  - A weak password returns 400 with `fields.password`.
  - A valid registration returns 201 with `balance:0`, `is_onboarded:false` and `Set-Cookie: rr_session=…; Max-Age=86400; Path=/; HttpOnly; SameSite=Lax`.
  - Registering the same address in different case (including surrounding spaces) returns 409 `EMAIL_TAKEN`.
- **`/auth/me`:** 401 without a cookie, and 200 with one.
- **PATCH before onboarding:** 409 `ONBOARDING_INCOMPLETE`.
- **Onboarding:**
  - A future DOB together with `"68"` as a string returns 400 with `fields.date_of_birth` and `fields.weight_kg`.
  - A valid submission returns 200 with `balance:250` and `welcome_bonus.expires_at` = created + 12 months.
  - Repeating it returns 409 `ALREADY_ONBOARDED`.
- **Profile:**
  - `/profile` returns `balance:250`, a single "Welcome Bonus" item, `expiring_soon:null` and DOB `"1995-04-12"` with no shift.
  - PATCH `{email}` returns 400 with `fields.email`; PATCH `weekly_goal_km:30` returns 200.
- **Logout:** 204 with `Max-Age=0`.
- **Login:**
  - A wrong password and an unknown email both return 401 `INVALID_CREDENTIALS` with byte-identical bodies.
  - The demo login returns 200 with `balance:1000`.
- **Catalog and item detail:**
  - The catalog returns 200 with 12 items and `balance:1000`.
  - Item detail returns 200 for an existing item, 404 `UNKNOWN_ITEM` for a missing one, and 400 for `abc`.
- **Redeem, key validation:**
  - No key: 400 `IDEMPOTENCY_KEY_REQUIRED`.
  - Body and header keys differ: 400 `IDEMPOTENCY_KEY_INVALID`.
- **Redeem, Running Socks:**
  - The first request returns 201 with `RDM-42417` / `RUN-D7D-4731`, `status:"Active"`, `voucher_expires_at` = created + 30 days and `balance:400`.
  - Replaying the same key returns 200 with identical codes, `replayed:true` and the header `Idempotent-Replayed: true`.
  - The same key with a different item returns 422.
- **Redeem, other failures:**
  - VIP (1500): 409 `INSUFFICIENT_POINTS` with `balance:400, cost:1500, points_needed:1100`.
  - Physical item without a city: 400 `INVALID_ADDRESS` with `fields["address.city"]`.
  - Unknown item: 404.
- **Wallet:**
  - The wallet lists 1 voucher, and the voucher detail returns 200 with the same object.
  - Id `99999999999` returns 400.
  - Another user's voucher returns 404 `VOUCHER_NOT_FOUND` for both GET and `/use`.
- **Mark as used:**
  - With a body of `{used_at, user_id}`, which the server ignores, it returns 200 `Used`.
  - Repeating it returns 409 `ALREADY_USED` with the original `used_at`.
  - A missing id returns 404.
- **Ledger labels:** the demo `/profile` shows the redemption row labelled "Running Socks" with its `redemption_code`, and a balance of 400.
- **Error envelope:** malformed JSON returns 400 `MALFORMED_JSON`; an unknown route returns 404 JSON.
- **Lockout:** failures 1–5 each return 401, with the 5th setting the lock. A **correct** password afterwards returns 423 with `retry_after_seconds:900`. Before the lock, a correct login reset the counter (200).

DB-level checks (Node `pg` client plus HTTP):
- **Sessions:**
  - `token_hash` equals sha256 of the cookie, and the raw token is not stored.
  - After the expiry was shortened to 1 h, `/auth/me` slid it back to about 24 h and re-issued the cookie.
  - An expired session returns 401, clears the cookie and deletes the row.
  - A malformed cookie returns 401.
- **FIFO expiry:**
  - **AC-3.4a part 1** (+250 expired, +500 expiring in 20 days, −300): no adjustment, `balance 450`, `expiring_soon {total:450}`.
  - **Part 2** (both expired): a single adjustment of −450 on the +500 row, `balance 0`. A second read added no row.
  - **AC-3.4** (an unspent +100 that has expired): an adjustment of −100, balance 0.
- **Redemption state:**
  - The demo ledger holds `+1000, −600`, and `redemptions.ledger_id` points to the −600 row.
  - Running Socks stock went from 50 to 49.
  - A physical redemption stored the trimmed address.
  - The VIP item (stock 1) returned 201 and then 409 `OUT_OF_STOCK`.
  - The response balance equals `SUM(delta)` (3000).
- **Cross-user access:** GET and `/use` on another user's voucher return a body byte-identical to the one for a non-existent id. The owner's `used_at` is unchanged, and user A's wallet is `[]`.
- **Expired voucher** (redemption inserted back-dated by 60 days): GET returns `Expired`, and `/use` returns 409 `VOUCHER_EXPIRED` with an Expired voucher and `used_at` still NULL.
- **`voucher_status` boundaries:** `T − 1 µs` gives Active, `T` gives Expired, and a used voucher gives Used.
- **Triggers:**
  - UPDATE, DELETE and TRUNCATE on `point_ledger` raise `LEDGER_APPEND_ONLY`.
  - UPDATE of `cost` raises `REDEMPTION_IMMUTABLE`.
  - Clearing `used_at` or setting it a second time raises `REDEMPTION_USED_AT_ONCE`.
- **Rollback (in-process, through the seams):** each of the following returned **500 `ROLLED_BACK`** with the ledger rows, SUM, stock and redemption count unchanged:
  - a fault after the ledger INSERT
  - a fault after the stock UPDATE
  - 5 forced code collisions
- **Collision retry:** 2 forced collisions followed by a unique code returned 201 on attempt 3. That request reused the same key after the earlier failures, which also covers AC-4.11-style key reuse.
- **Static checks:**
  - `grep -RniE "update\s+point_ledger|delete\s+from\s+point_ledger|truncate\s+point_ledger" src/` returns nothing.
  - The only `UPDATE redemptions` is the mark-as-used statement.
  - The mark-as-used handler contains no `point_ledger` reference.

**Not verified**
- Anything on a real **PostgreSQL 16**.
- **Concurrency and row locks.** None of the following were run, and the PGlite single session cannot exercise them:
  - Q1–Q3 (stock and balance races)
  - Q5 (10 parallel same-key requests)
  - Q10 / AC-2.8 (parallel onboarding and the expiry race)
  - Q12 (parallel mark-as-used)
  - parallel lockout failures
- The **lockout expiry** path (AC-1.7, waiting 15 minutes or back-dating `locked_until`).
- The **client in a browser.** The React app was compiled and bundled but never rendered or clicked through. This includes the onboarding resume (AC-2.6), the 423 countdown, the retry and Try-again flows, the QR rendering and the session-expired notice.
- **Performance targets** (< 500 ms).
- **Component tests.**
- **The production static-serving path** (`NODE_ENV=production npm start`).

### Known gaps / open issues
- **Placeholder catalog (Q-28):** all 12 items in `src/server/seed.ts` are placeholders, and each description starts with "[Placeholder item pending PO catalog, Q-28]".
  - They are built from the Mock's costs (350/500/600/750/900/1500) plus filler (200/450/700/800/1200).
  - They satisfy the handoff minimums: Running Socks 600 digital; VIP Trail Race Entry Pass stock 1; physical Insulated Water Bottle, Reflective Armband and Running Cap.
  - All `image` values are `null`, so the UI shows its fallback, because there are no image assets.
  - **The PO must supply the real list.**
- **`npm audit`** reports 6 issues (3 moderate, 1 high, 2 critical), all in dev and build tooling: `vite@5` / `esbuild`, `vitest@2` / `@vitest/mocker` / `tinypool`.
  - The UX README pins `vite@^5`, so they were not upgraded.
  - None of them ship in the runtime bundle.
  - Revisit when QA picks the Vitest version.
- **Open questions:** Q-16 (minimum age), Q-17 (per-item voucher prefix; the 3 characters are currently random) and Q-18 (the RDM code space of 100k) are still open.
- **Not built:**
  - `REVOKE` and a dedicated DB role. The triggers enforce append-only regardless.
  - A session-cleanup job (out of scope; expired rows are deleted when read).
- **Express parser behaviour:**
  - A JSON body whose top level is an array or a scalar is treated as `{}`, which yields field-level `VALIDATION_ERROR`s.
  - `express.json` already rejects non-JSON as `MALFORMED_JSON`.
- **Concurrency risk to check first:** the redeem path relies on the users row lock to serialize same-key requests. The `idx_redemptions_user_idempotency` 23505 fallback (it replays) is present but was not exercised.

*Next: QA. Write and run the suites in "QA test focus" against a real PostgreSQL 16, starting with the concurrency cases listed under "Not verified". Record the results and sign-off below.*

---

<a id="qa-results"></a>
## QA results

**Owner:** QA · **Date:** 2026-12-06 · **Verdict:** **QA PASSED** for the scope below (no app bugs found). Nothing has been committed to git.

### Environment
- **PostgreSQL 16.15** (Debian 16.15-1.pgdg13+2, x86_64), the official `postgres:16` image in a disposable container started by QA:
  `docker run -d --name rr-qa-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=rr_test -p 127.0.0.1:55432:5432 postgres:16`
  - `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55432/rr_test` (test only).
  - For speed only, QA ran `ALTER SYSTEM SET fsync = off; ALTER SYSTEM SET synchronous_commit = off;` on this throwaway instance. This affects durability, not locking, isolation or constraint behaviour.
  - The container is **left running**. Remove it with `docker rm -f rr-qa-pg`.
  - The other compose stack on the host (`running-for-earning-db-1` on port 5433, from a different folder) was not touched.
- Node v26.14.0, Vitest 2.1.9, supertest 7 (new devDependencies: `supertest`, `@types/supertest`).
- Harness (`tests/integration/helpers.ts`):
  - The real `createApp()` listens on an ephemeral port (`127.0.0.1:0`). Requests go over real TCP via `supertest(baseUrl)`, so every request in a race uses its own HTTP connection and its own pg client (app pool `PG_POOL_MAX=10`).
  - Each test recreates the schema with `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` + `ensureSchema()` (A-14). Concurrency tests also reset before each iteration.
  - Fixtures (back-dated earnings, debits, back-dated vouchers) are direct INSERTs. A separate assertion pool checks DB state independently of the app.
  - Safety guard: the harness refuses to run unless the database name is `rr_test`.

### How to run
```bash
docker start rr-qa-pg            # or the docker run command above
npm run test:integration         # = vitest run --config vitest.integration.config.ts
# other DB: TEST_DATABASE_URL=postgres://…/rr_test npm run test:integration
```
- `vitest.integration.config.ts`: `fileParallelism: false`, `pool: 'forks'`, `testTimeout` 60 s, `hookTimeout` 120 s, node environment.
- `npm test` (unit/component) now excludes `tests/integration/**` (edit in `vite.config.ts`), because those suites need a DB. It still exits 0 with "No test files found".
- Runtime: about 38 s with fsync off (about 220 s with fsync on, because schema recreation dominates).
- The `[redeem] rolled back: Error: QA injected fault …` lines on stderr are expected; they come from the Q4/Q7 fault-injection tests.

### Results: 7 files, **54 passed / 0 failed / 0 skipped**
Stable across **4 consecutive full runs**, plus one earlier run of 51/51 before 3 tests were added. Races marked (x5) repeat 5 times on a fresh schema in every run.

| Suite / file | Test | AC / Q | Result |
|---|---|---|---|
| **1 Happy path** `01-happy-path.test.ts` | register → login (rotation, counter cleared) → /me slide → onboarding (+250 once, 409 repeat) → profile (45 rows, no pagination, newest first, balance = SUM) → catalog → redeem (201, RDM/RUN, −600 row, `ledger_id` link, stock −1) → profile label → wallet (Active, expiry = created + valid days, equals the redeem object) → mark-used (200, then 409 `ALREADY_USED`, same `used_at`, points/stock unchanged) → logout (204, `Max-Age=0`, row deleted, old cookie → 401) | AC-1.1, 1.4, 1.8, 1.10, 2.3, 2.7, 3.1, 3.2, 3.3, 4.1, 5.1, 5.6, 5.7, 5.10, Q9, Q15d, Q16 | PASS |
| | expired session → 401 with the cookie cleared; 8 guarded endpoints without a cookie → 401 JSON | AC-1.9, AC-1.11 | PASS |
| **2 Insufficient points** `02-insufficient-points.test.ts` | balance 300, cost 600 → 409 `INSUFFICIENT_POINTS` (`points_needed` 300), no ledger row, no redemption, stock unchanged | AC-4.2 | PASS |
| | key failed with 409, points added, same key → 201 | AC-4.11 | PASS |
| | cost == balance → 201, balance exactly 0; then cost 1 → 409, still 0 | boundary, R4.1 | PASS |
| | balance = cost − 1 → 409, `points_needed` 1 | boundary | PASS |
| | stock 0 → 409 `OUT_OF_STOCK` (before the balance check) and the balance is unchanged | AC-4.3 | PASS |
| **3 Idempotency** `03-idempotency.test.ts` | same key 4x sequentially → 201 + 3x 200 (`replayed:true`, `Idempotent-Replayed: true`, identical object); 1 ledger row, 1 redemption, stock −1 | AC-4.4, AC-4.10, Q6 | PASS |
| | same key, 4 / 10 / 20 parallel requests (x5 each; 20 exceeds the pool size) → exactly one 201, rest 200 with identical codes; 1 ledger row, 1 redemption, stock −1 | Q5 | PASS |
| | same key with a different item → 422, nothing changes | AC-4.5 | PASS |
| | key via header then via body → replay; both equal → replay; header ≠ body → 400 `IDEMPOTENCY_KEY_INVALID` | Q6, R4.4 | PASS |
| | no key → 400 `IDEMPOTENCY_KEY_REQUIRED`; malformed keys → 400 `IDEMPOTENCY_KEY_INVALID`; no side effects | AC-4.6 | PASS |
| | the same key for a different user is independent (201 + 201) | Q6 | PASS |
| | fault after the ledger INSERT → 500 `ROLLED_BACK`, ledger/stock/redemptions byte-identical; the same key then succeeds | Q4, AC-4.8 | PASS |
| | fault after the stock UPDATE → same | Q4, AC-4.8 | PASS |
| | 2 forced code collisions → 201 on attempt 3 | Q7 | PASS |
| | 5 collisions → 500 `ROLLED_BACK`, no side effects | Q7 | PASS |
| **4 Concurrency** `04-concurrency.test.ts` | two users, stock 1 → [201, 409 `OUT_OF_STOCK`], stock 0, 1 redemption, loser's ledger unchanged (x5) | Q1, AC-4.9 | PASS |
| | 10 users, stock 3 → 3x 201, 7x `OUT_OF_STOCK`, stock 0, global SUM correct (x5) | Q1 | PASS |
| | same user, 5 different keys, same item, balance covers 1 → one 201, 4x `INSUFFICIENT_POINTS`, SUM 0 (x5) | Q2 | PASS |
| | same user, 3 different items, balance covers 1 → one 201, SUM ≥ 0 and equal to the winner's balance (x5) | Q3, A-2 | PASS |
| | 5 parallel onboardings → one 200, 4x 409, one `welcome_bonus` row (x5) | Q10, AC-2.8 | PASS |
| | 10 parallel mark-used → one 200, 9x 409 `ALREADY_USED` with the same `used_at` (= DB); SUM, rows, stock unchanged (x5) | Q12, Q16 | PASS |
| | **barrier**: a test connection holds the users row lock; 6 different-key redeems were seen **simultaneously blocked** on it in `pg_stat_activity`; on release, exactly one 201 and five `INSUFFICIENT_POINTS` | Q2 (proof of true concurrency) | PASS |
| | **barrier**: the same with one key → one 201 and five 200 replays | Q5 (proof of true concurrency) | PASS |
| | two registrations race on the same email (different case) → [201, 409 `EMAIL_TAKEN`] | E1 edge case | PASS |
| **5 Expiry** `05-expiry.test.ts` | unspent expired +100 → one adjustment of −100 (`source_ledger_id`, label "Points expired"); a second read (/profile, /me) adds nothing | AC-3.4 | PASS |
| | partly spent: +500 expired, −300 → adjustment −200 only | Q11, R3.4 | PASS |
| | +250 expired (fully spent by −300), +500 live → no adjustment, balance 450, `expiring_soon` 450 | AC-3.4a | PASS |
| | +250 and +500 both expired, −300 → one adjustment of −450 on the +500 row, balance 0, idempotent | AC-3.4a | PASS |
| | fully spent +200 / −200 → no adjustment | Q11 | PASS |
| | several earnings expiring at once (fully / partly / unspent) → −50 and −300 only | Q11 | PASS |
| | 8 seeded random sequences: adjustments equal an independent JS FIFO model; each adjustment ≤ its source; SUM ≥ 0; the second pass adds nothing | AC-3.4b | PASS |
| | `expiring_soon` = unspent only (200 of 300) with the correct `earliest_expires_at`; null when fully spent | AC-3.5 | PASS |
| | expiry due at redeem time is applied inside the redeem txn before the balance check (success: balance 400 with a −600 adjustment; failure: 409 with balance 500, not 1100) | Deck p.5 step 6, Q11 | PASS |
| | 10 parallel /me, /profile and /catalog reads hitting the same expiry → exactly one adjustment row, all balances 40 (x5) | Q10 | PASS |
| | expired voucher → 409 `VOUCHER_EXPIRED` (voucher body Expired), `used_at` stays NULL, GET Expired, points/stock unchanged | Q13, AC-5.8 | PASS |
| | used before expiry, now past expiry → GET Used, POST 409 `ALREADY_USED` | AC-5.9, Q13 | PASS |
| | vouchers expiring at now+1 min / now−1 min → Active / Expired | Q15b | PASS |
| | `voucher_status()` at T−1 µs / T / T+1 µs / used → Active / Expired / Expired / Used | Q15a | PASS |
| **6 Lockout** `06-lockout.test.ts` | unknown email vs wrong password → identical 401 bodies (byte-equal) | AC-1.5, R1.8 | PASS |
| | 5 failures → each 401 (`locked_until` ≈ now + 15 min); 6th with the correct password → 423 `ACCOUNT_LOCKED`, `retry_after_seconds` in 1–900, no session cookie, counter not incremented; a case/space variant of the email is also locked | AC-1.6 | PASS |
| | an unknown email is locked the same way | R1.7 | PASS |
| | 4 failures, then success → counter row deleted; 4 more failures do not lock | AC-1.4 | PASS |
| | lock back-dated via SQL → correct login 200 and counter reset | AC-1.7 | PASS |
| | after an expired lock, the next failure restarts at count 1 with no lock | R1.7 | PASS |
| | 5 parallel failures → all 401, `failed_count` exactly 5 (no lost updates), locked (x5) | QA focus "lockout under parallel failures" | PASS |
| | 12 parallel failures → each 401 or 423, ≥ 5x 401, locked for ≤ 15 min, then correct login → 423 (x5) | same | PASS |
| **7 Immutability** `07-immutability.test.ts` | UPDATE / DELETE / TRUNCATE on `point_ledger` → `LEDGER_APPEND_ONLY`; the row is unchanged | AC-3.8, Q8 | PASS |
| | static grep gate over `src/`: no UPDATE/DELETE/TRUNCATE of `point_ledger` | Q8 | PASS |
| | `UPDATE redemptions SET cost` → `REDEMPTION_IMMUTABLE`; clearing `used_at` or setting it a second time → `REDEMPTION_USED_AT_ONCE` | AC-5.11, Q17 | PASS |
| | `used_at < created_at` → `redemptions_used_at_chk` | Q17 | PASS |

### Bugs found
**None.** No test failed in any run, so there were no app bugs, test bugs or flakes to classify. The concurrency-critical paths Dev could not verify on PGlite all held on real PG16:
- the users → reward_items lock order;
- the in-lock idempotency re-check;
- `FOR UPDATE OF r` for mark-used;
- the welcome-bonus partial unique index;
- the atomic lockout UPSERT;
- the expiry `ON CONFLICT DO NOTHING`.

Observations (not bugs; for BA/PO awareness):
1. **Lockout counter can exceed 5 under parallel failures.** The lock check (`src/server/auth.ts:208`) is a separate read before the scrypt verify, so concurrent failures that already passed the check still increment `failed_count`. The lock is set at the 5th failure and is not extended (Dev deviation 6). Behaviour matches R1.7. The only effect is that `failed_count` may read > 5, which is harmless.
2. **A failed redeem rolls back its own expiry adjustment.** When a redeem fails (e.g. 409 `INSUFFICIENT_POINTS`), the expiry adjustment computed inside that transaction (`src/server/rewards.ts:261`) is rolled back with it. The response `balance` still reflects the expiry, and the next read settles it again. This is consistent with "failed attempts persist nothing" (E4).

<a id="qa-not-covered"></a>
### Not covered (by this QA pass)
- **E1:** AC-1.2 (case-insensitive duplicate on sequential registration; only the race variant is covered) and AC-1.3 (password policy 400, no user row). Login password > 128 → 400 without a lockout increment (Dev deviation 3). Malformed cookie → 401. Multi-device sessions. `Secure` cookie under `NODE_ENV=production`.
- **E2:** AC-2.4 (onboarding validation 400, DB unchanged), the 400 edge cases for numbers-as-strings and invalid dates. AC-2.1, 2.2, 2.5, 2.6 and 2.9 are client/UI behaviour and need component or browser tests.
- **E3:** AC-3.6 and AC-3.7 (PATCH /profile), AC-3.9 (cross-user ledger scoping; covered only implicitly by per-user SUM assertions), PATCH before onboarding → 409. DOB round-trip is asserted in the happy path only through the onboarding response.
- **E4:** AC-4.7 (physical item with missing `address.city` → `INVALID_ADDRESS`) and physical redemption address storage; 404 `UNKNOWN_ITEM`; replay of a cost snapshot after a cost change.
- **E5:** AC-5.2 (3 vouchers newest first), AC-5.3 (empty wallet), AC-5.4 (voucher detail `item.image`), AC-5.5 / **Q14 (cross-user voucher access → identical 404)**, AC-5.12 (invalid ids → 400).
- **Performance targets** (< 500 ms for /profile, catalog, redeem, wallet, mark-used): not measured formally. Indicatively, the whole happy-path flow, including 45 ledger rows, completed in about 0.6 s end to end on the local Docker DB.
- **Schema idempotency** (`ensureSchema` twice on the same DB) and the exact-name check for every constraint and index (DoD).
- **Client:** component tests for the UX states, and an end-to-end browser run (React app never rendered).
- **`npm run build` / `npm run lint`:** not re-run by QA. The integration tests are not type-checked by `tsconfig*.json`; Vitest transpiles them without type-checking.

*Next: PO sign-off on the covered scope. Then QA (or Dev) adds the suites listed under "Not covered" (priority: Q14 cross-user 404, AC-4.7 address, AC-1.3 / AC-2.4 validation, PATCH /profile) and the client component tests needed for full DoD.*

## Sprint 1 sign-off
- **2026-12-06:** QA PASSED (54/54), signed off by the PO. Status set to SPRINT 1 COMPLETE.
- Carry-over to Sprint 2: QA not-covered items (cross-user voucher 404 Q14/AC-5.5, AC-4.7 address validation, validation 400s, PATCH /profile AC-3.6/3.7, wallet AC-5.2–5.4/5.12, client component and browser tests, < 500 ms performance), open questions Q-16, Q-17, Q-18, Q-28 (placeholder catalog), the product-name decision, and the npm audit findings in build/test tooling.
