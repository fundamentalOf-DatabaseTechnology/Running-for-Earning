-- ============================================================================
-- KAN-17 (Phase 7 of epic KAN-9) — deterministic demo data generator (SQL).
--
-- Seeds scripted, FK-safe, append-only, demo-tagged activity into the app
-- database (running_rewards) so the 4 "Rewards Economy" Superset charts
-- (KAN-16: gold.daily_points / gold.redemption_funnel / gold.top_rewards /
-- gold.expiring_soon) render non-empty, plausible content without touching
-- the pipeline itself.
--
-- Invoked by analytics/demo/generate-demo-data.sh, which passes the volume
-- knobs as psql variables (:demo_users, :demo_days, :demo_redemptions,
-- :demo_adjustments — all ::int). The SQL is deterministic: every row's
-- values derive from generate_series arithmetic + now(), never from
-- random() — re-running after a cleanup reproduces the same shape.
--
-- Safety contract (KAN-17 AC-2):
--   * DEMO TAGGING — every row is identifiable as demo:
--       users.display_name = 'Demo Runner 17-NN'
--       users.email        = 'demo.kan17-NN@demo.invalid'
--       point_ledger.reason ends with '(demo:kan17)'
--         EXCEPT expiry_adjustment rows, whose reason MUST stay the exact
--         app-reserved string 'expiry_adjustment' (the gold job classifies
--         expired points on reason == 'expiry_adjustment' — KAN-14); those
--         rows are demo-tagged by belonging to demo users only.
--       redemptions: redemption_code 'DEMO17-RDM-NNN',
--                    voucher_code   'DEMO17-RUN-DEMO-NNN-NN',
--                    idempotency_key 'demo:kan17:rdm:<user-id>:<n>'.
--   * APPEND-ONLY — INSERTs only; no UPDATE/DELETE of any pre-existing row.
--   * FK-SAFE — insert order users -> earning ledger rows -> redemption
--     deduction ledger rows -> expiry_adjustment rows (source_ledger_id) ->
--     redemptions (ledger_id -> demo deduction rows only). reward_items is
--     referenced read-only (never modified). No cascade is relied upon.
--   * IDEMPOTENT — the guard DO block below aborts the whole script (psql
--     ON_ERROR_STOP=1) when any demo row already exists, so a second
--     consecutive run inserts nothing and never duplicates entities.
--   * WELCOME BONUS — reason 'welcome_bonus' is never emitted, so the
--     partial unique index (one per user) is respected by construction.
--   * CLEAN REMOVAL — analytics/demo/cleanup-demo-data.sh deletes exactly
--     these rows in reverse FK order.
--
-- Volume per run (defaults; KAN-17 BA): 12 demo users, ~240 earning rows
-- over >= 30 distinct UTC days, 24 "legacy" rows (expiry inside the 30/60/90-day
-- windows), 24 redemption deduction rows + 24 redemptions, 6 expiry_adjustment
-- rows -> ~285 point_ledger rows total (target 200-400).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. Idempotency guard: abort when demo data is already present.
-- ---------------------------------------------------------------------------
DO $kan17_demo_guard$
DECLARE
    v_users       int;
    v_ledger      int;
    v_redemptions int;
BEGIN
    SELECT count(*) INTO v_users
      FROM users WHERE email LIKE 'demo.kan17-%@demo.invalid';

    SELECT count(*) INTO v_ledger
      FROM point_ledger pl
      JOIN users u ON u.id = pl.user_id
     WHERE u.email LIKE 'demo.kan17-%@demo.invalid';

    SELECT count(*) INTO v_redemptions
      FROM redemptions
     WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'demo.kan17-%@demo.invalid')
        OR redemption_code LIKE 'DEMO17-%';

    IF v_users > 0 OR v_ledger > 0 OR v_redemptions > 0 THEN
        RAISE NOTICE 'KAN-17 demo data already present (users=%, ledger=%, redemptions=%) — skipping (idempotent)',
            v_users, v_ledger, v_redemptions;
        -- Aborts the script under `psql -v ON_ERROR_STOP=1`; the runner maps
        -- this SQLSTATE (P0001) to a friendly "already seeded" exit 0.
        RAISE EXCEPTION 'KAN-17 demo data already present';
    END IF;
END
$kan17_demo_guard$;

-- ---------------------------------------------------------------------------
-- 1. Demo users (:demo_users, default 12). Emails live in the .invalid TLD
--    (never routable) and the demo.kan17- namespace, so they can never
--    collide with organic rows (unique index on lower(email)) and never
--    receive app mail.
-- ---------------------------------------------------------------------------
INSERT INTO users (display_name, gender, date_of_birth, weight_kg, height_cm,
                   weekly_goal_km, is_onboarded, created_at, email)
SELECT
    'Demo Runner 17-' || lpad(g::text, 2, '0'),
    (ARRAY['female', 'male', 'prefer not to say'])[1 + (g % 3)],
    DATE '1985-01-01' + ((g * 371) % 9125),           -- deterministic DOB
    55 + (g * 7) % 40,
    150 + (g * 3) % 45,
    20 + (g * 5) % 30,
    true,
    now() - interval '50 days' + (g * interval '37 minutes'),
    'demo.kan17-' || lpad(g::text, 2, '0') || '@demo.invalid'
FROM generate_series(1, :'demo_users'::int) AS g;

-- ---------------------------------------------------------------------------
-- 2. Earning ledger rows: every demo user "runs" on a deterministic subset of
--    the last :demo_days UTC days (>= 30 distinct days across users).
--    App semantics honoured: delta > 0, expires_at = created_at + 12 months
--    (KAN-6 D1), reason starts with 'run_credit' and carries the demo tag
--    (the gold job counts earned points on delta > 0 only — KAN-14).
-- ---------------------------------------------------------------------------
WITH du AS (
    SELECT id, row_number() OVER (ORDER BY id) AS rn
      FROM users
     WHERE email LIKE 'demo.kan17-%@demo.invalid'
),
runs AS (
    SELECT d.d AS day_offset,
           g.rn AS user_rn,
           g.id AS user_id,
           ((7 * g.rn + 3 * d.d + (g.rn * d.d) % 5) % 9) AS jitter
      FROM generate_series(0, :'demo_days'::int - 1) AS d(d)
      JOIN du g ON true
)
INSERT INTO point_ledger (user_id, delta, reason, created_at, expires_at)
SELECT r.user_id,
       100 + ((r.user_rn * 13 + r.day_offset * 7) % 15) * 100,   -- 100..1500
       'run_credit — demo ' || (3 + ((r.user_rn * 11 + r.day_offset * 5) % 18))
           || 'km run (demo:kan17)',
       date_trunc('day', now())
           - ((:'demo_days'::int - 1 - r.day_offset) || ' days')::interval
           + ((6 + ((r.user_rn * 3 + r.day_offset) % 12)) || ' hours')::interval
           + (((r.user_rn * 7 + r.day_offset * 11) % 60) || ' minutes')::interval,
       date_trunc('day', now())
           - ((:'demo_days'::int - 1 - r.day_offset) || ' days')::interval
           + ((6 + ((r.user_rn * 3 + r.day_offset) % 12)) || ' hours')::interval
           + (((r.user_rn * 7 + r.day_offset * 11) % 60) || ' minutes')::interval
           + interval '12 months'
FROM runs r
WHERE r.jitter < 4;   -- deterministic "runs on ~4 of 9 days" pattern

-- ---------------------------------------------------------------------------
-- 2b. "Legacy" earning rows (2 per demo user, dated ~9-11 months back): their
--     12-month expires_at (KAN-6 D1) lands INSIDE the next 30/60/90-day
--     windows, so gold.expiring_soon is populated by demo data alone
--     (window: expires_at = created_at + 12 months must be 30..90 days out
--     -> created_at 275..335 days ago). Same app semantics as step 2.
-- ---------------------------------------------------------------------------
WITH du AS (
    SELECT id, row_number() OVER (ORDER BY id) AS rn
      FROM users
     WHERE email LIKE 'demo.kan17-%@demo.invalid'
),
legacy AS (
    SELECT g.id AS user_id, g.rn AS user_rn, k.k AS k
      FROM du g
      JOIN generate_series(1, 2) AS k(k) ON true
)
INSERT INTO point_ledger (user_id, delta, reason, created_at, expires_at)
SELECT l.user_id,
       150 + ((l.user_rn * 17 + l.k * 31) % 20) * 50,          -- 150..1100
       'run_credit — demo legacy run (demo:kan17)',
       date_trunc('day', now())
           - ((275 + ((l.user_rn * 7 + l.k * 11) % 61)) || ' days')::interval,
       date_trunc('day', now())
           - ((275 + ((l.user_rn * 7 + l.k * 11) % 61)) || ' days')::interval
           + interval '12 months'
FROM legacy l;

-- ---------------------------------------------------------------------------
-- 3. Redemption deduction ledger rows (:demo_redemptions, default 24): one
--    negative row per planned redemption, mirroring the app's redeem flow
--    (src/server/rewards.ts): delta = -item.cost, reason
--    'redemption — <Item Title>' (+ demo tag so it still
--    startswith('redemption') for the gold classification), expires_at NULL.
--    Items are referenced read-only from the seeded catalog.
-- ---------------------------------------------------------------------------
WITH du AS (
    SELECT id, row_number() OVER (ORDER BY id) AS rn
      FROM users
     WHERE email LIKE 'demo.kan17-%@demo.invalid'
),
it AS (
    SELECT i.*, row_number() OVER (ORDER BY i.id) AS ik
      FROM reward_items i
),
pairs AS (
    SELECT du.id AS user_id, du.rn AS user_rn, it.id AS item_id, it.cost,
           it.title, it.fulfillment, it.voucher_valid_days,
           row_number() OVER (ORDER BY du.rn, it.ik) AS prn
      FROM du
      JOIN it ON true
),
picked AS (
    SELECT * FROM pairs WHERE prn <= :'demo_redemptions'::int
)
INSERT INTO point_ledger (user_id, delta, reason, created_at, expires_at)
SELECT p.user_id,
       -p.cost,
       'redemption — ' || p.title || ' (demo:kan17)',
       date_trunc('day', now())
           - ((40 - (p.prn % 40)) || ' days')::interval
           + ((9 + ((p.user_rn * 5 + p.prn * 3) % 12)) || ' hours')::interval,
       NULL::timestamptz
FROM picked p;

-- ---------------------------------------------------------------------------
-- 4. Expiry adjustments (:demo_adjustments, default 6): exactly one
--    'expiry_adjustment' row per expired earning entry (KAN-6, unique partial
--    index on source_ledger_id). We pick each of the first :demo_adjustments
--    demo users' OLDEST earning row. The reason string is the app-reserved
--    exact value (gold classifies on == 'expiry_adjustment'); the rows stay
--    demo-distinguishable because they belong to demo users only.
-- ---------------------------------------------------------------------------
WITH du AS (
    SELECT id, row_number() OVER (ORDER BY id) AS rn
      FROM users
     WHERE email LIKE 'demo.kan17-%@demo.invalid'
),
earns AS (
    SELECT pl.id, pl.user_id, pl.delta, pl.created_at,
           row_number() OVER (PARTITION BY pl.user_id ORDER BY pl.created_at) AS ern
      FROM point_ledger pl
      JOIN du ON du.id = pl.user_id
     WHERE pl.delta > 0
),
picked AS (
    SELECT * FROM earns WHERE ern = 1 ORDER BY created_at LIMIT :'demo_adjustments'::int
)
INSERT INTO point_ledger (user_id, delta, reason, created_at, expires_at, source_ledger_id)
SELECT user_id, -delta, 'expiry_adjustment', created_at + interval '3 days',
       NULL::timestamptz, id
FROM picked;

-- ---------------------------------------------------------------------------
-- 5. Redemptions (:demo_redemptions): reference demo ledger deduction rows
--    ONLY (the ledger_id FK has no cascade — never repoint seeded data).
--    Mixed voucher lifecycle: ~1/3 marked Used (used_at set), the rest
--    Pending; physical items carry a full shipping address, digital ones
--    NULL (EC-I). Voucher validity rotates over the 30/60/90-day windows so
--    the expiring-soon chart has future expires_at entries. Codes live in
--    the DEMO17- namespace (app codes are RDM-##### / RUN-XXX-####) — no
--    collisions possible.
-- ---------------------------------------------------------------------------
WITH du AS (
    SELECT id, row_number() OVER (ORDER BY id) AS rn
      FROM users
     WHERE email LIKE 'demo.kan17-%@demo.invalid'
),
it AS (
    SELECT i.*, row_number() OVER (ORDER BY i.id) AS ik
      FROM reward_items i
),
pairs AS (
    SELECT du.id AS user_id, du.rn AS user_rn, it.id AS item_id, it.cost,
           it.title, it.fulfillment, it.voucher_valid_days,
           row_number() OVER (ORDER BY du.rn, it.ik) AS prn
      FROM du
      JOIN it ON true
),
picked AS (
    SELECT * FROM pairs WHERE prn <= :'demo_redemptions'::int
),
-- the deduction rows inserted in step 3, paired back deterministically
ded AS (
    SELECT pl.id, pl.user_id,
           row_number() OVER (PARTITION BY pl.user_id ORDER BY pl.created_at) AS drn
      FROM point_ledger pl
     WHERE pl.user_id IN (SELECT user_id FROM picked)
       AND pl.delta < 0
       AND pl.reason LIKE 'redemption%'
)
INSERT INTO redemptions (
    redemption_code, voucher_code, user_id, item_id, cost, ledger_id,
    fulfillment, idempotency_key, used_at,
    address_name, address_street, address_city, address_postal_code, address_country,
    created_at
)
SELECT
    'DEMO17-RDM-' || lpad(p.prn::text, 3, '0'),
    'DEMO17-RUN-DEMO-' || lpad(p.prn::text, 3, '0') || '-' || lpad(d.drn::text, 2, '0'),
    p.user_id,
    p.item_id,
    p.cost,
    d.id,
    p.fulfillment,
    'demo:kan17:rdm:' || p.user_id || ':' || p.prn,
    CASE WHEN (p.prn + d.drn) % 3 = 0
         THEN date_trunc('day', now())
              - ((35 - (p.prn % 30)) || ' days')::interval
         ELSE NULL END,
    CASE WHEN p.fulfillment = 'physical'
         THEN 'Demo Runner 17-' || lpad(p.user_rn::text, 2, '0') END,
    CASE WHEN p.fulfillment = 'physical'
         THEN (1 + (p.prn * 13) % 200) || ' Demo Lane' END,
    CASE WHEN p.fulfillment = 'physical'
         THEN (ARRAY['Helsinki', 'Espoo', 'Tampere', 'Turku', 'Oulu'])[1 + (p.prn % 5)] END,
    CASE WHEN p.fulfillment = 'physical'
         THEN '00' || (100 + (p.prn * 7) % 899) END,
    CASE WHEN p.fulfillment = 'physical' THEN 'Finland' END,
    date_trunc('day', now())
        - ((40 - (p.prn % 40)) || ' days')::interval
        + ((9 + ((p.user_rn * 5 + p.prn * 3) % 12)) || ' hours')::interval
        + interval '1 minute'   -- voucher created right after the deduction row
FROM picked p
JOIN ded d ON d.user_id = p.user_id
          AND d.drn = ((p.prn - 1) % 2) + 1;

-- ---------------------------------------------------------------------------
-- 6. Summary NOTICE (the runner asserts the KAN-17 volume bands from these).
-- ---------------------------------------------------------------------------
DO $kan17_demo_summary$
DECLARE
    v_users int; v_ledger int; v_redemptions int; v_days int; v_used int;
BEGIN
    SELECT count(*) INTO v_users FROM users WHERE email LIKE 'demo.kan17-%@demo.invalid';
    SELECT count(*) INTO v_ledger FROM point_ledger pl
      JOIN users u ON u.id = pl.user_id
     WHERE u.email LIKE 'demo.kan17-%@demo.invalid';
    SELECT count(DISTINCT (pl.created_at AT TIME ZONE 'UTC')::date) INTO v_days
      FROM point_ledger pl JOIN users u ON u.id = pl.user_id
     WHERE u.email LIKE 'demo.kan17-%@demo.invalid';
    SELECT count(*) INTO v_redemptions FROM redemptions
     WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'demo.kan17-%@demo.invalid');
    SELECT count(*) INTO v_used FROM redemptions
     WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'demo.kan17-%@demo.invalid')
       AND used_at IS NOT NULL;
    RAISE NOTICE 'KAN-17 demo seed OK: users=%, ledger_rows=% (distinct_utc_days=%), redemptions=% (used=%)',
        v_users, v_ledger, v_days, v_redemptions, v_used;
END
$kan17_demo_summary$;
