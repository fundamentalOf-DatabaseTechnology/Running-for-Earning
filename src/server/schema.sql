-- KAN-5 (US-02 Onboarding) — minimal MVP schema (product-owner decision:
-- onboarding/profile data lives in PostgreSQL, not only in localStorage).
--
-- Apply with:  psql "$DATABASE_URL" -f server/schema.sql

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
