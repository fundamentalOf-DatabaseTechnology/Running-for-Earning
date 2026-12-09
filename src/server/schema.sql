-- Running & Earning: Sprint 1 + Sprint 2 + Sprint 3 + Sprint 4 schema (PostgreSQL 16).
-- Source of truth: .agents/work/handoff.md (E1-E6 DDL). Idempotent: applied at every server start by ensureSchema().
-- Greenfield: no backfill statements. point_ledger is append-only (never UPDATE/DELETE/TRUNCATE it).

-- ---------------------------------------------------------------- E1: users, sessions, login_attempts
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

-- ---------------------------------------------------------------- E7 (Sprint 3): admin flag
-- R7.9: admins are made via SQL only; existing users become false.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT false;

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

-- ---------------------------------------------------------------- E3: point_ledger (append-only)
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

-- ---------------------------------------------------------------- E6 (Sprint 2): runs (immutable; 1:1 with its run_credit ledger row)
CREATE TABLE IF NOT EXISTS runs (
  id                SERIAL       PRIMARY KEY,
  user_id           INT          NOT NULL REFERENCES users(id) ON DELETE RESTRICT,           -- as point_ledger (Q-19)
  distance_km       NUMERIC(6,3) NOT NULL
                      CONSTRAINT runs_distance_chk CHECK (distance_km >= 0.1 AND distance_km <= 250), -- positive (R6.1)
  duration_seconds  INT          NOT NULL
                      CONSTRAINT runs_duration_chk CHECK (duration_seconds > 0 AND duration_seconds <= 86400),
  started_at        TIMESTAMPTZ  NOT NULL,
  points_awarded    INT          NOT NULL
                      CONSTRAINT runs_points_chk CHECK (points_awarded > 0 AND points_awarded = FLOOR(distance_km * 20)),
  ledger_id         INT          NOT NULL CONSTRAINT runs_ledger_id_key UNIQUE
                      REFERENCES point_ledger(id) ON DELETE RESTRICT,
  idempotency_key   VARCHAR(128) NOT NULL
                      CONSTRAINT runs_idem_fmt CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
  -- R6.3 anti-cheat, defence in depth: average speed <= 25 km/h  <=>  distance_km * 144 <= duration_seconds
  CONSTRAINT runs_speed_chk CHECK (distance_km * 144 <= duration_seconds)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_user_idempotency ON runs (user_id, idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_user_started_at  ON runs (user_id, started_at);   -- R6.9; also serves per-user history by start time

-- R6.12: runs are immutable
CREATE OR REPLACE FUNCTION runs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'RUN_IMMUTABLE: % on runs is not allowed', TG_OP
    USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS runs_no_update_delete ON runs;
CREATE TRIGGER runs_no_update_delete BEFORE UPDATE OR DELETE ON runs
  FOR EACH ROW EXECUTE FUNCTION runs_immutable();
DROP TRIGGER IF EXISTS runs_no_truncate ON runs;
CREATE TRIGGER runs_no_truncate BEFORE TRUNCATE ON runs
  FOR EACH STATEMENT EXECUTE FUNCTION runs_immutable();

-- ---------------------------------------------------------------- E12 (Sprint 5): run routes
-- E12 (Sprint 5): R12.1. Nullable, no default, no backfill (runs are immutable).
-- ADD COLUMN fires no row triggers, so runs_no_update_delete does not block it. Re-running is a no-op.
-- The CASE is required: PostgreSQL does not guarantee short-circuit AND, and jsonb_array_length raises on a
-- scalar/object instead of failing the CHECK. No index (route_data is only read by primary key).
ALTER TABLE runs ADD COLUMN IF NOT EXISTS route_data JSONB NULL
  CONSTRAINT runs_route_data_chk CHECK (
    route_data IS NULL OR
    CASE WHEN jsonb_typeof(route_data) = 'array'
         THEN jsonb_array_length(route_data) BETWEEN 2 AND 2000
         ELSE false END);

-- ---------------------------------------------------------------- E4: reward_items, redemptions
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

-- ---------------------------------------------------------------- E7 (Sprint 3): reward images on object storage, admin flag
-- R7.1/R7.2: nullable, no default, no backfill (existing rows stay NULL). Re-running is a no-op (IF NOT EXISTS skips the whole clause).
ALTER TABLE reward_items ADD COLUMN IF NOT EXISTS image_url VARCHAR(512) NULL
  CONSTRAINT reward_items_image_url_chk CHECK (image_url IS NULL OR image_url ~ '^https?://[^[:space:]]+$');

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

-- ---------------------------------------------------------------- E11 (Sprint 4): staff voucher validation
-- R11.10: who validated + the staff idempotency key. Existing rows stay NULL (no backfill).
ALTER TABLE redemptions ADD COLUMN IF NOT EXISTS used_by_user_id INT NULL
  CONSTRAINT redemptions_used_by_user_id_fkey REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE redemptions ADD COLUMN IF NOT EXISTS used_idempotency_key VARCHAR(128) NULL
  CONSTRAINT redemptions_used_idem_fmt CHECK (used_idempotency_key IS NULL OR used_idempotency_key ~ '^[A-Za-z0-9_-]{1,128}$');
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'redemptions_used_by_chk' AND conrelid = 'redemptions'::regclass) THEN
    ALTER TABLE redemptions ADD CONSTRAINT redemptions_used_by_chk CHECK (
          (used_by_user_id IS NULL) = (used_idempotency_key IS NULL)
      AND (used_by_user_id IS NULL OR used_at IS NOT NULL));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_redemptions_used_by_idempotency
  ON redemptions (used_by_user_id, used_idempotency_key) WHERE used_by_user_id IS NOT NULL;

-- ---------------------------------------------------------------- E5: voucher status + redemptions update guard
-- R5.1: single source of truth for voucher status (IMMUTABLE: the caller passes the time, normally now())
CREATE OR REPLACE FUNCTION voucher_status(p_used_at TIMESTAMPTZ, p_expires_at TIMESTAMPTZ, p_at TIMESTAMPTZ)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_used_at IS NOT NULL THEN 'Used'
              WHEN p_at >= p_expires_at  THEN 'Expired'
              ELSE 'Active' END
$$;

-- R5.6 + R11.11: redemptions is append-only except ONE NULL -> value transition of used_at
-- (optionally with used_by_user_id + used_idempotency_key in the same statement).
CREATE OR REPLACE FUNCTION redemptions_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'used_at' - 'used_by_user_id' - 'used_idempotency_key')
     IS DISTINCT FROM (to_jsonb(OLD) - 'used_at' - 'used_by_user_id' - 'used_idempotency_key') THEN
    RAISE EXCEPTION 'REDEMPTION_IMMUTABLE: only used_at, used_by_user_id and used_idempotency_key may be updated on redemptions'
      USING ERRCODE = 'P0001';
  END IF;
  IF OLD.used_at IS NOT NULL OR NEW.used_at IS NULL THEN
    RAISE EXCEPTION 'REDEMPTION_USED_AT_ONCE: used_at (and who validated) can be set once and never changed or cleared'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS redemptions_guard_update ON redemptions;
CREATE TRIGGER redemptions_guard_update BEFORE UPDATE ON redemptions
  FOR EACH ROW EXECUTE FUNCTION redemptions_guard_update();
