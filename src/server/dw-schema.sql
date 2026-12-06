-- Running & Earning warehouse (Sprint 3, E8). Star schema in schema "dw". Applied by ensureDwSchema() at the start of every ETL run.
-- No FKs into public. Re-runnable. A full rebuild = DROP SCHEMA dw CASCADE, then run the ETL (watermark restarts at 0).
CREATE SCHEMA IF NOT EXISTS dw;

CREATE TABLE IF NOT EXISTS dw.etl_runs (
  id               BIGSERIAL    PRIMARY KEY,
  job              VARCHAR(32)  NOT NULL DEFAULT 'points' CONSTRAINT etl_runs_job_chk CHECK (job IN ('points')),
  status           VARCHAR(10)  NOT NULL CONSTRAINT etl_runs_status_chk CHECK (status IN ('succeeded','failed')),
  started_at       TIMESTAMPTZ  NOT NULL,
  finished_at      TIMESTAMPTZ  NOT NULL DEFAULT clock_timestamp(),
  watermark_from   INT          NOT NULL CONSTRAINT etl_runs_from_chk CHECK (watermark_from >= 0),
  watermark_to     INT          NOT NULL,
  rows_read        INT          NOT NULL DEFAULT 0,
  facts_inserted   INT          NOT NULL DEFAULT 0,
  users_upserted   INT          NOT NULL DEFAULT 0,
  dates_inserted   INT          NOT NULL DEFAULT 0,
  error            VARCHAR(1000) NULL,
  CONSTRAINT etl_runs_window_chk CHECK (watermark_to >= watermark_from),
  CONSTRAINT etl_runs_error_chk  CHECK ((status = 'failed') = (error IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_etl_runs_job_status_to ON dw.etl_runs (job, status, watermark_to DESC);

-- Grain: one row per UTC calendar date.
CREATE TABLE IF NOT EXISTS dw.dim_date (
  date_key      INT       PRIMARY KEY,                     -- YYYYMMDD, e.g. 20261206
  full_date     DATE      NOT NULL CONSTRAINT dim_date_full_date_key UNIQUE,
  year          SMALLINT  NOT NULL,
  quarter       SMALLINT  NOT NULL CONSTRAINT dim_date_quarter_chk CHECK (quarter BETWEEN 1 AND 4),
  month         SMALLINT  NOT NULL CONSTRAINT dim_date_month_chk   CHECK (month BETWEEN 1 AND 12),
  day_of_month  SMALLINT  NOT NULL,
  iso_year      SMALLINT  NOT NULL,
  iso_week      SMALLINT  NOT NULL CONSTRAINT dim_date_iso_week_chk CHECK (iso_week BETWEEN 1 AND 53),
  iso_dow       SMALLINT  NOT NULL CONSTRAINT dim_date_iso_dow_chk  CHECK (iso_dow BETWEEN 1 AND 7),   -- 1 = Monday
  is_weekend    BOOLEAN   NOT NULL,
  CONSTRAINT dim_date_key_matches_chk CHECK (date_key = (to_char(full_date, 'YYYYMMDD'))::int)
);

-- Grain: one row per users.id (SCD type 1). No PII beyond the listed attributes (R8.4).
CREATE TABLE IF NOT EXISTS dw.dim_user (
  user_id           INT          PRIMARY KEY,               -- = public.users.id (durable natural key)
  signup_date_key   INT          NOT NULL REFERENCES dw.dim_date(date_key),
  gender            VARCHAR(20)  NULL,
  birth_year        SMALLINT     NULL,
  weekly_goal_km    NUMERIC(5,1) NULL,
  is_onboarded      BOOLEAN      NOT NULL,
  etl_updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Grain: one row per public.point_ledger row. ledger_id PK = the idempotency key of the load.
CREATE TABLE IF NOT EXISTS dw.fact_points (
  ledger_id          INT          PRIMARY KEY,              -- = public.point_ledger.id (degenerate dimension)
  user_id            INT          NOT NULL REFERENCES dw.dim_user(user_id),
  date_key           INT          NOT NULL REFERENCES dw.dim_date(date_key),   -- UTC date of ledger created_at
  points             INT          NOT NULL CONSTRAINT fact_points_points_chk CHECK (points <> 0),   -- = delta (signed)
  reason             VARCHAR(32)  NOT NULL CONSTRAINT fact_points_reason_chk
                       CHECK (reason IN ('welcome_bonus','run_credit','redemption','expiry_adjustment')),
  source_ledger_id   INT          NULL,                     -- expiry_adjustment → the earning row
  expires_at         TIMESTAMPTZ  NULL,
  ledger_created_at  TIMESTAMPTZ  NOT NULL,
  etl_run_id         BIGINT       NOT NULL REFERENCES dw.etl_runs(id),
  loaded_at          TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fact_points_user_date ON dw.fact_points (user_id, date_key);
CREATE INDEX IF NOT EXISTS idx_fact_points_date      ON dw.fact_points (date_key);
