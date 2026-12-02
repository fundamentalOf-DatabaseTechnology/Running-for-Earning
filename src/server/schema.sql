-- KAN-5 (US-02 Onboarding) + KAN-4 (US-01 Login/Registration) — union schema.
-- Onboarding/profile data lives in PostgreSQL (product-owner decision);
-- credentials/sessions/lockout added by KAN-4.
--
-- Idempotent (IF NOT EXISTS everywhere). Applied automatically at server
-- startup (ensureSchema, src/server/index.ts) or manually:
--   psql "$DATABASE_URL" -f server/schema.sql

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  display_name VARCHAR NOT NULL,
  gender VARCHAR,
  date_of_birth DATE NOT NULL,
  weight_kg NUMERIC,
  height_cm NUMERIC,
  weekly_goal_km NUMERIC,
  is_onboarded BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS point_ledger (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id),
  delta INT NOT NULL,
  reason VARCHAR NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- AC-11: the first-time welcome bonus is granted at most once per user.
-- The onboarding route also checks the is_onboarded transition; this partial
-- unique index makes the guard race-safe.
CREATE UNIQUE INDEX IF NOT EXISTS idx_point_ledger_welcome_bonus
  ON point_ledger (user_id)
  WHERE reason = 'welcome_bonus';

-- KAN-4 (US-01 Login): credentials live on the users row; email is stored
-- normalized (trimmed + lowercased) and looked up case-insensitively.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;

-- KAN-4 scope expansion (AC-9): a freshly registered user has no profile
-- yet — date_of_birth is collected during KAN-5 onboarding, so the column
-- must accept NULL until onboarding completes (idempotent no-op afterwards).
ALTER TABLE users ALTER COLUMN date_of_birth DROP NOT NULL;

-- NULLs are distinct, so onboarding-only rows (no email yet) are unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS users_email_uq ON users (lower(email));

-- Server-side sessions (httpOnly cookie holds only the opaque token).
CREATE TABLE IF NOT EXISTS sessions (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sessions_token_hash_idx ON sessions (token_hash);

-- ============================================================
-- KAN-6 (US-03): point expiry (PO decision D1) — 12-month validity.
-- `expires_at` is set at INSERT time for EARNING entries (delta > 0):
-- earned_at + 12 months. Non-earning entries (redemptions, adjustments)
-- keep expires_at NULL. Expired points reduce the displayed balance via
-- immutable 'expiry_adjustment' ledger rows (BRD §6 auditability) that
-- reference the expired earning entry through `source_ledger_id`;
-- point_ledger stays append-only (no UPDATE/DELETE of point rows).
-- ============================================================
ALTER TABLE point_ledger ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE point_ledger ADD COLUMN IF NOT EXISTS source_ledger_id INT REFERENCES point_ledger(id);

-- Backfill-safe bootstrap for databases created before KAN-6: earning rows
-- inserted earlier get expires_at = created_at + 12 months. Idempotent:
-- only rows that have no expiry yet are touched (adjustment rows have
-- delta < 0, so they are never backfilled).
UPDATE point_ledger
   SET expires_at = created_at + INTERVAL '12 months'
 WHERE delta > 0
   AND expires_at IS NULL;

-- Serves the expiring-soon query and expiry-adjustment scan.
CREATE INDEX IF NOT EXISTS idx_point_ledger_user_expires
  ON point_ledger (user_id, expires_at);

-- Exactly one 'expiry_adjustment' row per expired earning entry, race-safe.
CREATE UNIQUE INDEX IF NOT EXISTS idx_point_ledger_expiry_adjustment
  ON point_ledger (source_ledger_id)
  WHERE source_ledger_id IS NOT NULL;

-- KAN-4: per-email failed-login counter for lockout (5 failures -> 15 min).
CREATE TABLE IF NOT EXISTS login_attempts (
  email_norm TEXT PRIMARY KEY,
  failed_count INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
