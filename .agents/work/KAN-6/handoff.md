# Ticket: KAN-6 — Implement US-03
- **Type:** Requirement (Task) — https://trungnguyenduc150195.atlassian.net/browse/KAN-6
- **Branch:** `feat/KAN-6-implement-us-03` (from `main`, includes merged KAN-4 + KAN-5)
- **Current Stage:** DEV
- **QA Retry Count:** 0 / 2

## BA Specification
- **Status:** READY
- **Summary / Expected vs. Actual:**
  US-03 (User Profile & Point Balance) covers BRD v1.0 §4.3, FR-3.1–FR-3.4. Expected: after login/onboarding, the user sees a profile/dashboard view with avatar, display name, email, weekly goal progress, an Edit Profile button (FR-3.1); a prominent real-time Available Running Points display (FR-3.2); a chronological point ledger of earnings and redemptions (FR-3.3); and a display of points expiring within 30 days per the 12-month validity rule (FR-3.4).
  **Grounding (as-built, @ feat/KAN-6 branch = main after KAN-4+KAN-5 merge):**
  - Schema: `users` (id, display_name, gender, date_of_birth nullable, weight_kg, height_cm, weekly_goal_km, is_onboarded, email, password_hash, created_at); `point_ledger` (id, user_id, delta, reason, created_at) — **no expiration column**; welcome-bonus partial unique index; sessions/login_attempts.
  - Existing endpoints: `GET /api/users/:id` (profile + `balance` = COALESCE(SUM(delta),0); **does not return email**; **no session/authorization check** — any numeric id is fetchable); `GET /api/auth/me` (session-authenticated, returns email but has the known DOB-timezone serialization bug noted in KAN-5 QA round 6); `POST /api/onboarding` (upsert + once-only +250 bonus — reusable for an Edit Profile save since a repeat submission for an already-onboarded user awards nothing).
  - Existing client: `HomeDashboard.tsx` shows initial-letter avatar, display name, gender, DOB, weight, height, weekly goal rows, a balance card (`data-testid="dashboard-point-balance"`, em dash when API unreachable), and a **labeled placeholder** for weekly goal progress (run tracking out of scope per BRD §2). **No email row, no Edit Profile button, no ledger history UI.**
  - Implication for dev: KAN-6 must add (a) email to the user payload (or consume `/me`), (b) an Edit Profile affordance + save flow (reusing `POST /api/onboarding`'s upsert semantics), (c) a ledger-history endpoint + UI, (d) an expiring-soon computation/display. Balance display and empty-API behavior already exist and must be preserved.
- **Acceptance Criteria:**
  - [ ] AC-1 (FR-3.1 — Profile information): **Given** an authenticated user with `is_onboarded = true`, **When** the profile/dashboard view loads, **Then** it displays the user's avatar (initial-letter placeholder is acceptable in MVP), display name, email, and weekly running goal, **and** an "Edit Profile" button is visible.
  - [ ] AC-2 (FR-3.1 — Email source of truth): **Given** the profile view is loaded, **When** the email is rendered, **Then** it is the email stored on the `users` row (the value used at registration, normalized), fetched from the API — never hardcoded or guessed.
  - [ ] AC-3 (FR-3.1 — Edit Profile prefill): **Given** the user taps "Edit Profile", **When** the edit form opens, **Then** all profile fields (Display Name, Gender, Date of Birth, and the optional Weight, Height, Weekly Running Goal) are pre-filled with the user's current stored values (empty optional fields stay empty).
  - [ ] AC-4 (FR-3.1 — Edit Profile save): **Given** the user modifies one or more fields in the edit form and submits with valid data (same validation rules as onboarding: mandatory Display Name/DOB valid-past-date, optional fields may be empty), **When** the save request succeeds, **Then** the updated values are persisted to the `users` row, the profile view reflects them, and **no additional welcome-bonus (or any other) ledger entry is created** (the existing `POST /api/onboarding` once-only semantics are reused and must not regress).
  - [ ] AC-5 (FR-3.2 — Balance display): **Given** the user's `point_ledger` rows sum to N, **When** the profile view loads, **Then** the available points are prominently displayed as N formatted with a thousands separator and unit (e.g. "1,250 PTS"), computed from the ledger via the API (`COALESCE(SUM(delta),0)`), never hardcoded.
  - [ ] AC-6 (FR-3.2 — Real-time balance): **Given** the user's ledger changes (e.g. a new credit row is inserted by any flow), **When** the profile view is (re)loaded or the user returns to it after a ledger-changing action in the same session, **Then** the displayed balance equals the current ledger SUM for that user (no stale caching across loads; no WebSocket/polling requirement in MVP — refetch-on-load satisfies "real time").
  - [ ] AC-7 (FR-3.3 — Ledger history): **Given** the user has ≥1 `point_ledger` rows, **When** the ledger/history view is opened, **Then** transactions are listed in reverse-chronological order (newest first) and each row shows the signed delta (e.g. "+250 PTS" / "-500 PTS"), the reason (e.g. "welcome_bonus", "run_credit"), and the transaction date.
  - [ ] AC-8 (FR-3.3 — Ledger scoped and complete): **Given** multiple users exist with ledger rows, **When** a user views their ledger history, **Then** only that user's transactions are returned/shown, and the set is complete (every ledger row for the user, subject to the pagination decision in OQ-6 — default: all rows, no pagination in MVP).
  - [ ] AC-9 (FR-3.4 — Points expiring within 30 days): **Given** the 12-month validity rule (points expire 12 months after the date earned), **When** the user's ledger contains earned amounts whose expiry date (`created_at` + 12 months, per OQ-1 default) falls within the next 30 days from today, **Then** the profile view displays a "points expiring soon" element with the total amount at risk and the expiry date (e.g. "250 PTS expire on 2025-07-15").
  - [ ] AC-10 (FR-3.4 — No expiring amounts): **Given** no earned amounts expire within the next 30 days, **When** the profile view loads, **Then** no expiring-soon warning is displayed (element hidden; per OQ-5 default).
- **Edge Cases & Non-Regression Scope:**
  - EC-1 (Empty ledger): **Given** an onboarded user with zero `point_ledger` rows, **When** the profile view loads, **Then** the balance shows "0 PTS", the ledger history shows an explicit empty state (e.g. "No transactions yet"), and no expiring-soon warning appears.
  - EC-2 (API unreachable / balance unknown): **Given** the balance API call fails, **When** the profile view renders, **Then** the balance shows an em dash (never a fabricated number) — preserving the KAN-5 data-truthfulness behavior.
  - EC-3 (Mixed ledger / negative deltas): **Given** ledger rows with both positive and negative deltas (e.g. seed data +1000/+500/-250), **Then** the balance equals the signed SUM (1,250 in the seed example) and history rows show both signs correctly.
  - EC-4 (Welcome bonus expiry): **Given** the +250 welcome bonus was earned at onboarding completion, **Then** it is subject to the same 12-month rule as any other earned amount (per OQ-3 recommended default) and appears in the expiring-soon computation when within 30 days of expiry.
  - EC-5 (Expiry boundary): **Given** an earned amount expiring exactly on the 30th day from today, **Then** it IS included in the expiring-soon display (30-day window is inclusive); amounts expiring on day 31 or later are not shown.
  - EC-6 (Unauthenticated/foreign access): **Given** a request for another user's profile or ledger, **Then** the API does not return another user's ledger data without a valid session for that user (see OQ-4 — minimum requirement: the new ledger endpoint is session-scoped; decision pending on retro-fitting `GET /api/users/:id`).
  - **Non-Regression Scope:**
    - (a) KAN-4 (US-01): login, registration, password policy, 5/15 lockout, httpOnly session cookie, logout — all unchanged and green.
    - (b) KAN-5 (US-02): onboarding gate (`is_onboarded` routing), value carousel, profile form validation, once-only +250 welcome bonus (unique-index guard untouched), computed balance — all unchanged and green.
    - (c) Existing dashboard balance display (`data-testid="dashboard-point-balance"`, em-dash fallback) and profile rows keep their behavior/test hooks unless deliberately extended for AC-1.
    - (d) `point_ledger` remains append-only (auditability, BRD §6): no UPDATE/DELETE of ledger rows introduced by KAN-6; every point change still creates an immutable ledger row.
    - (e) NFR (BRD §6): profile API (including the new ledger read) responds in < 500 ms under standard load — validated by inspection/spot timing, not a hard CI gate in MVP.
    - (f) Verification command: `cd src && npm test` (all suites green); typecheck `cd src && npm run lint`.
- **Open Questions (product-owner decisions needed; none blocking development of AC-1–AC-8 with the recommended defaults):**
  - OQ-1 (FR-3.4 expiry storage — **needs decision before AC-9/AC-10 implementation**): `point_ledger` has no expiration field. Options: (a) compute expiry on read as `created_at + INTERVAL '12 months'` (no schema change; simplest; recommended default for KAN-6 display-only), or (b) add a persisted `expires_at TIMESTAMPTZ` column set at insert time (needed later if expiry periods vary per reason/reward). **Recommended default: (a) computed-on-read for KAN-6**, with (b) deferred to the redemption/expiry-enforcement ticket; if the PO picks (b), AC-9 wording stays valid but schema work is added.
  - OQ-2 (Expiry enforcement scope): Does KAN-6 only *display* expiring points (recommended), or must expired points also be deducted from the available balance now? Deducting requires negative adjustment ledger rows and changes the balance definition (SUM(delta) would need expiry-aware filtering) and interacts with FR-4 redemption lot accounting. **Recommended default: display-only in KAN-6; actual deduction deferred** (balance remains SUM(delta) for now).
  - OQ-3 (Uniform expiry): Confirm all earned amounts — including the +250 welcome bonus and any seed/manual entries — follow the same 12-month rule from their `created_at`. **Recommended default: yes, uniform.**
  - OQ-4 (Authorization on profile/ledger reads): `GET /api/users/:id` currently has no session check (any id fetchable). Should KAN-6 scope the new ledger endpoint to the session owner only (recommended minimum) and also retro-fit a session guard on `GET /api/users/:id` (touches KAN-5 flows and their tests)? **Recommended default: guard the new ledger endpoint; guard `users/:id` too if it does not break KAN-4/KAN-5 tests** — else log as follow-up.
  - OQ-5 (Expiring-soon presentation): total amount + earliest expiry date in one element (recommended default), vs a per-lot list of every expiring entry. Also confirm the element is hidden (vs shown as "nothing expiring") when the set is empty.
  - OQ-6 (Ledger pagination/limit): show all entries in MVP (recommended default) vs latest N with "load more".
  - OQ-7 (Weekly goal progress semantics): run tracking is out of scope per BRD §2, so "weekly goal progress" (FR-3.1) cannot show real progress. Confirm the current labeled placeholder ("progress will appear here once tracking is set up", 0%) is acceptable for KAN-6. **Recommended default: keep the placeholder; real progress arrives with the tracking ticket.**
  - OQ-8 (Avatar): confirm "User Avatar" (FR-3.1) may remain the initial-letter placeholder in MVP; image upload is out of scope. **Recommended default: placeholder.**

## Dev Implementation
- **Root Cause / Design Approach:**
- **Files Changed:**
- **Tests Added & Executed:**
- **GitHub PR:**

## QA Verification
- **Verdict:** PENDING
- **AC Verification Notes:**
- **Regression Suite Status:**
- **Failure Details (if FAIL):**

## PO Decisions (product owner, KAN-6 session)
- **D1 (OQ-1/OQ-2):** Persist expiry — add an `expires_at` column to `point_ledger` (set at insert = earned_at + 12 months for earning entries; NULL for non-earning entries). Expired points MUST reduce the displayed balance via immutable adjustment ledger rows (BRD §6 auditability: every point change creates an audit record). Balance displayed = ledger SUM after adjustment rows.
- **D2 (OQ-4):** Guard ONLY the new ledger/profile endpoint with the session check. Do NOT retro-fit `GET /api/users/:id` in this ticket (no behavior change to existing KAN-5 endpoint).
- **D3 (OQ-7):** Weekly-goal progress renders as a 0% placeholder (run tracking out of scope, BRD §2).
- **D4 (OQ-8):** Avatar = initial-letter placeholder; image upload out of scope.
- **D5 (OQ-3):** Welcome bonus + seed entries follow the same uniform 12-month expiry rule.
- **D6 (OQ-6):** Ledger returns all rows (no pagination) in MVP.
- **D7 (OQ-5):** Expiring-soon widget shows total amount + earliest expiry date; hidden when nothing expires within 30 days. With D1 adjustment rows, "expiring soon" = positive earning entries whose `expires_at` is within 30 days and not yet expired/adjusted.
