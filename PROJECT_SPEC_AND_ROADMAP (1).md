# Running & Earning — Rewards Database App

## 1. Plain-English Overview
Synced with github.com/fundamentalOf-DatabaseTechnology/Running-for-Earning. Runners sign up, complete onboarding once for +250 welcome points, track an immutable point ledger with 12-month expiration, and redeem points atomically for digital vouchers or shipped gear.

## 2. Database Schema (6 Relational Tables)

### `users` — Runners (Accounts & Profiles)
- **Purpose:** Stores login credentials (email + password_hash) alongside the runner’s onboarding fitness profile (gender, date of birth, weight, height, weekly km goal, and is_onboarded flag).
- **Analogy:** Like a gym membership card + fitness intake form kept together in one numbered folder.
- **Columns:**
  - `id` (`SERIAL`) [PK]: Unique member number assigned automatically (1, 2, 3...).
  - `email` (`TEXT`) [UQ]: Normalized lowercase login email; unique index users_email_uq prevents duplicates.
  - `password_hash` (`TEXT`): Salted scrypt hash (ADR-0005) so real passwords are never stored.
  - `display_name` (`VARCHAR`): Runner name displayed on the dashboard and sidebar.
  - `gender` (`VARCHAR`): Optional gender preference collected during onboarding.
  - `date_of_birth` (`DATE`): Nullable until onboarding completes (KAN-4 scope expansion AC-9).
  - `weight_kg` (`NUMERIC`): Runner weight in kilograms for calorie/pace calibration.
  - `height_cm` (`NUMERIC`): Runner height in centimeters.
  - `weekly_goal_km` (`NUMERIC`): Target kilometers per week (e.g. 15 km/week).
  - `is_onboarded` (`BOOLEAN`): Ensures first-time onboarding + welcome bonus only trigger once.
  - `created_at` (`TIMESTAMPTZ`): Exact date and time the account was created.

### `point_ledger` — Point Ledger (Append-Only Audit Trail)
- **Purpose:** Records every point addition (+250 welcome_bonus, +100 run) and subtraction (-600 redemption, -200 expiry_adjustment). Balances are always computed by summing delta—rows are never updated or deleted (ADR-0003 / ADR-0007).
- **Analogy:** Like a paper bank passbook: you never erase old lines, you only write new + or - lines.
- **Columns:**
  - `id` (`SERIAL`) [PK]: Unique receipt number for this point event.
  - `user_id` (`INT`) [FK -> users.id]: Connects this transaction to the specific runner who owns the points.
  - `delta` (`INT`): Points gained (+250) or spent/expired (-600).
  - `reason` (`VARCHAR`): Reason label (welcome_bonus, run credit, redemption, expiry_adjustment).
  - `expires_at` (`TIMESTAMPTZ`): Set to created_at + 12 months on earning rows (delta > 0); NULL on deductions.
  - `source_ledger_id` (`INT`) [FK -> point_ledger.id]: Self-link from an expiry_adjustment row back to the expired earning row (unique index prevents double-expiry).
  - `created_at` (`TIMESTAMPTZ`): Exact timestamp when the ledger line was inserted.

### `reward_items` — Reward Catalog (Inventory & Rules)
- **Purpose:** Holds all redeemable rewards (title, description, T&Cs, image, cost, stock, digital vs. physical fulfillment, and voucher validity window). Database CHECK rules block negative stock or zero cost.
- **Analogy:** Like the shelf labels, terms card, and stockroom count inside a reward shop.
- **Columns:**
  - `id` (`SERIAL`) [PK]: Unique catalog item ID.
  - `slug` (`VARCHAR`) [UQ]: Clean URL-friendly unique item identifier like "running-socks".
  - `title` (`VARCHAR`): Reward name shown in the catalog grid.
  - `description` (`TEXT`): Full product description shown on the detail modal.
  - `terms` (`TEXT`): Redemption instructions and terms & conditions (FR-4.2).
  - `cost` (`INT`): Point cost (database CHECK cost > 0).
  - `stock` (`INT`): Remaining inventory (database CHECK stock >= 0).
  - `fulfillment` (`VARCHAR`): Either "digital" (instant code) or "physical" (requires shipping address).
  - `image` (`VARCHAR`): Path to the reward thumbnail image.
  - `voucher_valid_days` (`INT`): Days a claimed voucher remains Active before computing as Expired (ADR-0008).

### `redemptions` — Claimed Vouchers (My Rewards Wallet)
- **Purpose:** Stores proof of every reward claimed, unique RDM/RUN codes, idempotency_key (to stop double-charging on retries), shipping address for physical items, and used_at timestamp. Status (Active/Used/Expired) is computed on read (ADR-0008).
- **Analogy:** Like a digital ticket stub in your wallet proving you paid for a prize.
- **Columns:**
  - `id` (`SERIAL`) [PK]: Unique redemption record ID.
  - `redemption_code` (`VARCHAR`) [UQ]: Human-readable receipt number like RDM-48291.
  - `voucher_code` (`VARCHAR`) [UQ]: Unique checkout code like RUN-SCK-9421.
  - `user_id` (`INT`) [FK -> users.id]: Which runner owns this voucher.
  - `item_id` (`INT`) [FK -> reward_items.id]: Which catalog prize was claimed.
  - `cost` (`INT`): Point cost at the moment of purchase (stays accurate even if catalog price changes later).
  - `ledger_id` (`INT`) [FK -> point_ledger.id]: Links to the exact negative point deduction row in point_ledger.
  - `idempotency_key` (`VARCHAR`) [UQ]: Unique per user so network retries replay the original voucher instead of double-charging (ADR-0009).
  - `used_at` (`TIMESTAMPTZ`): Set once when marked Used; never cleared.
  - `address_street` (`VARCHAR`): Shipping fields (name, street, city, postal_code, country) filled only for physical items.

### `sessions` — Active Login Sessions
- **Purpose:** Persists logins securely in PostgreSQL using SHA-256 hashes of opaque httpOnly cookie tokens (ADR-0004), sliding +24 hours on active use.
- **Analogy:** Like a hotel keycard checked at the front desk every time you open a door.
- **Columns:**
  - `id` (`SERIAL`) [PK]: Session record number.
  - `user_id` (`INT`) [FK -> users.id]: Which runner this login session belongs to (CASCADE deletes on user removal).
  - `token_hash` (`CHAR(64)`) [UQ]: SHA-256 hash of the browser cookie token so DB backups cannot hijack sessions.
  - `expires_at` (`TIMESTAMPTZ`): Automatically extends +24 hours on authenticated requests.

### `login_attempts` — Security Lockout Counter
- **Purpose:** Tracks consecutive failed login attempts per normalized email and locks the account for 15 minutes after 5 failures (ADR-0006).
- **Analogy:** Like a phone lock screen that makes you wait after 5 wrong passcodes.
- **Columns:**
  - `email_norm` (`TEXT`) [PK]: Lowercase trimmed email used as the lookup key (covers unknown emails without revealing existence).
  - `failed_count` (`INT`): Consecutive failed login attempts (0 to 5).
  - `locked_until` (`TIMESTAMPTZ`): Timestamp when the 15-minute cooldown expires.

## 3. Table Relationships
- **users -> point_ledger** (1 : Many): One runner accumulates many immutable + and - ledger rows over time.
- **point_ledger -> point_ledger** (1 : 1 (Expiry)): An expiry_adjustment row points back via source_ledger_id to the exact earning row that expired.
- **users -> redemptions** (1 : Many): One runner can claim multiple reward vouchers into their wallet.
- **reward_items -> redemptions** (1 : Many): One catalog item can be redeemed by many runners until stock hits 0.
- **point_ledger -> redemptions** (1 : 1): Every claimed voucher links via ledger_id to the negative point deduction row that paid for it.
- **users -> sessions** (1 : Many): A runner can have active sessions across multiple browsers or devices.

## 4. Functional Roadmap
### Phase 1: KAN-4 · Database Foundation & Secure Login (Phase 1 · MVP Ticket KAN-4)
Set up the relational database tables and let runners register or log in safely with scrypt hashing, session cookies, and 5-strike lockout.
Tables involved: `users`, `sessions`, `login_attempts`
- **[US-01A] Registration & Password Policy** (Done): As a runner, I want to register with email and a strong password (8+ chars, 1 uppercase, 1 number) so my account is protected.
  - *Acceptance check:* Case-insensitive unique email index (users_email_uq); stores salted scrypt hash (ADR-0005).
- **[US-01B] 5-Strike Lockout & httpOnly Sessions** (Done): As a runner, I want my session restored on reload while locking out brute-force guesses for 15 minutes.
  - *Acceptance check:* 5 consecutive failures set locked_until = now + 15m; sessions store SHA-256 token hashes.

### Phase 2: KAN-5 · Guided Onboarding & Welcome Bonus (Phase 2 · MVP Ticket KAN-5)
Guide first-time users through their fitness profile once and safely credit a one-time +250 welcome bonus.
Tables involved: `users`, `point_ledger`
- **[US-02A] One-Time Profile Setup & Resume** (Done): As a new user, I want to enter my display name, gender, DOB, weight/height, and weekly km goal once.
  - *Acceptance check:* Validates past DOB; flips is_onboarded = true; saves draft if refreshed mid-flow.
- **[US-02B] Race-Safe Single Welcome Bonus** (Done): As a new user, I want +250 PTS added once to my ledger when I finish onboarding.
  - *Acceptance check:* Partial unique index idx_point_ledger_welcome_bonus blocks duplicate bonuses even under concurrent submits.

### Phase 3: KAN-6 & KAN-7 · Ledger Expiry & Atomic Rewards (Phase 3 · MVP Tickets KAN-6 & KAN-7)
Display computed balances with 12-month expiration warnings and execute atomic, idempotent reward checkouts.
Tables involved: `point_ledger`, `reward_items`, `redemptions`
- **[US-03] KAN-6: Balance, Ledger History & 12-Month Expiry** (Done): As a runner, I want to view my real-time balance, chronological history, and points expiring within 30 days.
  - *Acceptance check:* Expired earnings append negative expiry_adjustment rows linked via source_ledger_id (ADR-0007).
- **[US-04] KAN-7: Atomic Catalog Redemption & My Rewards Wallet** (Done): As a runner, I want to trade points for an in-stock reward and get a QR/voucher code without losing points on errors.
  - *Acceptance check:* SELECT ... FOR UPDATE locks stock, idempotency_key stops double charges, voucher status computes on read (ADR-0008 / ADR-0009).

### Phase 4: Future Phases · Run Sync & Growth (Phase 4 · Post-MVP Roadmap)
Expand the database cleanly beyond the MVP for automatic GPS run tracking, loyalty tiers, and friend point gifts.
Tables involved: `run_activities`, `loyalty_tiers`, `peer_transfers`
- **[FUT-01] GPS Run Tracking & Automatic Point Earning** (Planned): As a runner, I want my HealthKit / Google Fit runs stored in run_activities so points credit automatically.
  - *Acceptance check:* Each verified run creates one earning row in point_ledger and updates weekly goal progress.
- **[FUT-02] Gold / Silver Tiers, Friend Transfers & Cleanup Jobs** (Planned): As an active runner, I want tiered multipliers, friend point gifting, and paginated ledger history.
  - *Acceptance check:* Peer transfers execute debit + credit in one ACID transaction; expired sessions are pruned periodically.

## 5. Architecture Decision Records (ADRs)
### ADR-0001: Adopt PostgreSQL 16 as the Relational DBMS
- **Problem:** Point balances, inventory counts, and voucher claims require strict integrity when multiple users act simultaneously.
- **Solution:** Use PostgreSQL 16 with normalized relational tables, Foreign Keys, CHECK constraints, and ACID transactions.
- **Reasoning:** Guarantees "All-or-Nothing" updates: points, stock, and vouchers stay 100% consistent and auditable.

### ADR-0003: Append-Only Point Ledger as Single Source of Truth
- **Problem:** Overwriting a single balance number loses history and makes point expiration rules impossible to verify.
- **Solution:** Only INSERT rows into point_ledger (+ for earnings, - for redemptions/expiries) and calculate balance with SUM(delta).
- **Reasoning:** Creates an immutable bank-style audit trail required by BRD §6 and prevents silent balance bugs.

### ADR-0004: Server-Side Sessions with SHA-256 Hashed Tokens
- **Problem:** Browser localStorage tokens or raw DB session tokens risk hijacking if a database backup leaks.
- **Solution:** Send an opaque random token in an httpOnly cookie and store only its SHA-256 hash in the sessions table.
- **Reasoning:** Even if someone reads the sessions table, they cannot impersonate a logged-in runner, and logout deletes the row immediately.

### ADR-0005: scrypt Password Hashing with Self-Describing Format
- **Problem:** Weak hashes or hardcoded algorithm settings make future security upgrades break existing user accounts.
- **Solution:** Hash passwords with Node crypto scrypt + random 16-byte salt stored as scrypt$N$r$p$salt$hash.
- **Reasoning:** Zero external auth vendor lock-in and parameters can be upgraded smoothly without invalidating older passwords.

### ADR-0006: Database-Backed Per-Email Login Lockout (5 Strikes -> 15 Min)
- **Problem:** In-memory counters reset on server restart and fail to protect across multiple server instances.
- **Solution:** Store failed_count and locked_until in login_attempts keyed by lowercase email.
- **Reasoning:** Enforces FR-1.2 reliably across restarts without revealing whether an email exists in the users table.

### ADR-0007: Point Expiry as Immutable Adjustment Rows (12-Month Rule)
- **Problem:** Deleting or editing expired point rows would destroy the audit trail and break historical reports.
- **Solution:** Stamp expires_at on earning rows and append negative expiry_adjustment rows linked via source_ledger_id with a unique index.
- **Reasoning:** Keeps point_ledger strictly append-only while ensuring the computed balance automatically subtracts expired points.

### ADR-0008: Compute Voucher Status (Active / Used / Expired) on Read
- **Problem:** Saving a fixed "status" text column goes stale once a voucher passes its expiration date unless a background job updates every row.
- **Solution:** Persist only used_at (when marked Used) and compute status dynamically from used_at and created_at + voucher_valid_days.
- **Reasoning:** Eliminates stale status bugs and removes the need for background cron jobs in the MVP.

### ADR-0009: Atomic Redemption via Row Locking + Idempotency Key
- **Problem:** Concurrent clicks on the last item can oversell stock, and flaky mobile networks can trigger accidental double-charges.
- **Solution:** Lock the reward_items row (SELECT ... FOR UPDATE) inside a single transaction and enforce a unique (user_id, idempotency_key) index.
- **Reasoning:** The second runner cleanly gets "Out of Stock" without losing points, and retries safely return the original voucher.

### ADR-0010: Idempotent Startup Schema Bootstrap (ensureSchema)
- **Problem:** New teammates or fresh environments need the database tables ready automatically without complex manual migration steps.
- **Solution:** Write schema.sql using IF NOT EXISTS, safe ALTER TABLE additions, and idempotent backfills run automatically at server start.
- **Reasoning:** Any database upgrades itself safely on startup without risking duplicate tables or lost data.

### ADR-0002: Full-Stack TypeScript Monorepo without Heavy ORM
- **Problem:** Object-Relational Mappers (ORMs) often hide SQL locks and complex partial indexes needed for ledger integrity.
- **Solution:** Keep React client and Express API in one TypeScript project using parameterized pg SQL queries directly.
- **Reasoning:** Full control over row-level locks (FOR UPDATE) and partial unique indexes while staying lightweight and easy to understand.

### ADR-0011: Docker Compose + Devcontainer Test Deployment
- **Problem:** Database apps often break across different laptops because PostgreSQL versions or ports differ.
- **Solution:** Package Node 22 + PostgreSQL 16 in a standard devcontainer and Docker Compose file.
- **Reasoning:** Every developer and reviewer gets the exact same reproducible database environment in one command.

### ADR-0012: Jira-Driven Stage Gates & Per-Ticket Handoff Files
- **Problem:** Building directly without checkpoints leads to missed edge cases and undocumented AI choices.
- **Solution:** Track each story (KAN-4..KAN-7) through BA specs -> Dev build -> QA verification with handoff.md records.
- **Reasoning:** Produces clear auditability for course assessments and matches real-world software team workflows.
