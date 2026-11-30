# Ticket: KAN-5 — Implement US-02
- **Type:** Requirement (Task)
- **Branch:** `feat/KAN-5-implement-us-02`
- **Current Stage:** BA
- **QA Retry Count:** 0 / 2

## BA Specification
- **Status:** READY
- **Summary / Expected vs. Actual:**
  US-02 (Onboarding) covers FR-2.1–FR-2.5 of BRD v1.0 §4.2 plus the "Incomplete Onboarding" edge case in §5, finalized with four product-owner decisions (see Decisions below). Expected behavior: after first successful account creation (`is_onboarded = false`), the app shows a strictly-once onboarding flow — a 3-screen value-prop carousel (Track Runs / Earn Points / Claim Rewards) whose Skip advances to the profile form, a profile setup form (mandatory: Display Name, Gender, DOB; optional: Weight, Height, Weekly Running Goal; no validation in MVP beyond DOB being a valid past date), and a non-blocking HealthKit/Google Fit + Push Notification permissions prompt with a "Not now" option. Submitting sets `is_onboarded = true` and routes to the Home/Profile dashboard. Existing users (`is_onboarded = true`) bypass onboarding entirely. Abandoning mid-form leaves `is_onboarded = false`; onboarding resumes at the next login.
- **Acceptance Criteria:**
  - [ ] AC-1 (FR-2.1 — Trigger for new users): **Given** a new user has just completed account creation successfully and `is_onboarded = false`, **When** the user enters the app for the first time, **Then** the onboarding flow is displayed immediately, before any other app screen.
  - [ ] AC-2 (FR-2.1 — Existing users bypass onboarding): **Given** an existing user with `is_onboarded = true` logs in, **When** the user is routed after authentication, **Then** the onboarding flow is not displayed and the user lands directly on the Home/Profile dashboard.
  - [ ] AC-3 (FR-2.2 — Value proposition carousel): **Given** the onboarding flow has started, **When** the user is on the value proposition carousel, **Then** exactly 3 swipeable screens are shown — "Track Runs", "Earn Points", "Claim Rewards" — and a "Skip" option is visible and tappable on every screen.
  - [ ] AC-4 (FR-2.2 — Skip destination): **Given** the user is on any carousel screen, **When** the user taps "Skip", **Then** the carousel is dismissed and the user is taken directly to the profile setup form (not out of onboarding).
  - [ ] AC-5 (FR-2.3 — Profile setup form fields): **Given** the user has completed or skipped the carousel, **When** the profile setup form is displayed, **Then** it contains mandatory fields Display Name, Gender (with a "prefer not to say" option), and Date of Birth, and optional fields Weight, Height, and Weekly Running Goal, with the optional fields explicitly marked as optional.
  - [ ] AC-6 (FR-2.3 — No field validation in MVP): **Given** the user enters any syntactically valid input in the profile form (no min-age, range, or unit rules), **When** the Date of Birth is a valid past date and the mandatory fields are non-empty, **Then** the form can be submitted successfully; **And** when the optional fields (Weight, Height, Weekly Running Goal) are left empty, **Then** the form can still be submitted successfully.
  - [ ] AC-7 (FR-2.3 — Mandatory fields required): **Given** the user is on the profile setup form, **When** the user submits with any mandatory field (Display Name, Gender, Date of Birth) empty or DOB not a valid past date, **Then** onboarding cannot be completed from that submission and the user remains on the profile setup form with `is_onboarded` still `false`.
  - [ ] AC-8 (FR-2.4 — Permissions prompt shown): **Given** the user has submitted a valid profile setup form, **When** the permissions step is displayed, **Then** the app prompts the user to grant HealthKit / Google Fit access and Push Notification permission, each with a "Not now" option always available.
  - [ ] AC-9 (FR-2.4 — Permission denial is non-blocking): **Given** the user denies HealthKit/Google Fit and/or Push Notification permission, or selects "Not now" for either, **When** onboarding continues, **Then** onboarding still completes normally; **And** the app may re-prompt once at a later natural point (e.g., first run tracked) but must not block the flow.
  - [ ] AC-10 (FR-2.5 — Completion and routing): **Given** the user has completed the profile form and the permissions step (granted, denied, or "Not now"), **When** the user submits onboarding, **Then** `is_onboarded` is set to `true` and the user is routed directly to the Home/Profile dashboard.
- **Edge Cases & Non-Regression Scope:**
  - EC-1 (BRD §5 — Incomplete Onboarding): **Given** the user abandons onboarding mid-form (e.g., closes the app or backs out) while `is_onboarded = false`, **When** the user relaunches the app and logs in, **Then** onboarding resumes at the step where it was left (not restarted from screen 1, not bypassed).
  - EC-2 (Back button / abandonment during onboarding): **Given** the user presses back or leaves the app at any onboarding step before submitting the profile form, **Then** `is_onboarded` remains `false` and, per EC-1, onboarding resumes at the next login. (PO decision: abandoning mid-form never sets `is_onboarded = true`.)
  - EC-3 (Partial / invalid profile data): **Given** the user submits the profile form with optional fields empty (Weight, Height, Weekly Running Goal), **Then** onboarding completes with those values stored as empty for later completion via Edit Profile. **And given** the user enters syntactically invalid mandatory input (e.g., DOB in the future or not a valid date), **Then** the form rejects that input per AC-7; no other validation (min-age, ranges, units) applies in MVP.
  - EC-4 (Permission denial): **Given** the user denies HealthKit/Google Fit and/or Push Notifications or selects "Not now", **Then** onboarding always completes (per AC-9) and at most one re-prompt occurs later at a natural point (e.g., first run tracked).
  - **Decisions (product owner, resolving OQ-1–OQ-4):**
    1. Mandatory to complete onboarding: Display Name, Gender ("prefer not to say" allowed), Date of Birth. Optional: Weight, Height, Weekly Running Goal — may be left empty and filled later via Edit Profile.
    2. No field validation in MVP: accept any syntactically valid input; DOB must simply be a valid past date (no min-age, range, or unit rules).
    3. Permission denial is non-blocking: "Not now" is always available; the app may re-prompt once at a later natural point (e.g., first run tracked); onboarding always completes.
    4. "Skip" skips the carousel only and proceeds to the profile form; abandoning mid-form leaves `is_onboarded = false` and onboarding resumes at next login.
  - Non-Regression Scope: (a) US-01 authentication (FR-1.1, FR-1.2, FR-1.4) is unaffected — login, password rules, account lockout, and session persistence must behave as before; (b) existing users (`is_onboarded = true`) must never be re-shown onboarding after this change; (c) profile data captured during onboarding must display correctly in the Profile screen (FR-3.1), including empty optional fields, and not alter Point Balance display (FR-3.2/3.3/3.4); (d) Reward Catalog & Redemption (FR-4.1–FR-4.5) are untouched by KAN-5.
- **Open Questions:** None — all four resolved by product owner (see Decisions above).

## Dev Implementation
- **Root Cause / Design Approach:**
  New feature (no defect). Implemented US-02 onboarding as a React 18 + TypeScript + Vite client (`src/client/`) backed by a Node.js + Express + TypeScript API (`src/server/`) with PostgreSQL persistence via the `pg` driver (product-owner decisions superseding the localStorage-only approach; all application code lives under `src/` per the PO structure updates).
  - **Onboarding gate (AC-1/AC-2):** `src/client/App.tsx` decides between onboarding and the Home/Profile dashboard. The PostgreSQL `users` row is the source of truth: the client caches the DB user id (`user_id`) in localStorage, reads `GET /api/users/:id` on load, and routes to onboarding when `is_onboarded = false` or straight to the dashboard when `true`. The `is_onboarded` localStorage flag is only a session-gate fallback for when the API is unreachable.
  - **Carousel (AC-3/AC-4):** `Carousel.tsx` renders exactly 3 screens (Track Runs / Earn Points / Claim Rewards) with Next/Back navigation (web equivalent of swipe) and a "Skip" control on every screen; Skip always goes to the profile form, never out of onboarding.
  - **Profile form (AC-5/AC-6/AC-7, EC-3):** `ProfileForm.tsx` with mandatory Display Name, Gender (incl. "Prefer not to say"), Date of Birth and explicitly marked optional Weight / Height / Weekly Running Goal. MVP validation only: mandatory non-empty + DOB a valid past date (day-granularity, timezone-safe check); optional fields may be empty.
  - **Permissions (AC-8/AC-9, EC-4):** `PermissionsStep.tsx` prompts for fitness tracking and push notifications, each with an always-available "Not now"; finishing never requires a grant. **Web mapping decision (recorded):** HealthKit/Google Fit do not apply to web — the fitness prompt is a non-blocking opt-in and push notifications use the browser `Notification` API. Mirrored server-side: the API has no permission gating at all, so onboarding always completes.
  - **Completion (AC-10):** submitting onboarding POSTs the profile to `/api/onboarding`, which upserts the `users` row and sets `is_onboarded = true`; the client then routes to `HomeDashboard` and caches the returned record.
  - **Resume (EC-1/EC-2):** the last onboarding step and a profile draft are cached so a relaunch resumes where the user left off; the authoritative check remains the DB row (`is_onboarded` stays `false` until the final POST). Abandoning mid-form never completes onboarding.
  - **Schema:** `src/server/schema.sql` creates `users` and `point_ledger` exactly as specified by the product owner (SERIAL ids, TIMESTAMPTZ defaults, no seed data). Config via `src/.env.example` (`DATABASE_URL`, `PORT=4000`, `VITE_API_BASE_URL`); no secrets committed.
- **Files Changed:**
  - Added: `src/package.json` (single manifest, scripts run from `src/` prefix), `src/package-lock.json`, `src/tsconfig.json`, `src/vite.config.ts` (Vite root `client`; Vitest jsdom for `src/client`, node for `src/server`), `src/.env.example`
  - Added (client): `src/client/index.html`, `src/client/main.tsx`, `src/client/App.tsx`, `src/client/vite-env.d.ts`, `src/client/test/setup.ts`, `src/client/dashboard/HomeDashboard.tsx`, `src/client/onboarding/{OnboardingFlow,Carousel,ProfileForm,PermissionsStep}.tsx`, `src/client/onboarding/{storage,api}.ts`
  - Added (client tests): `src/client/__tests__/app.test.tsx`, `src/client/onboarding/__tests__/{carousel,profileForm,permissionsStep,onboardingFlow,storage}.test.tsx`
  - Added (server): `src/server/{app,index,db,validation}.ts`, `src/server/routes/{onboarding,users}.ts`, `src/server/schema.sql`, `src/server/README.md`, `src/server/test/onboarding.api.test.ts`
  - Modified: `.gitignore` (node_modules/dist/coverage at any depth); removed `src/.gitkeep` (src/ now has content)
  - Updated: this handoff (Dev Implementation section only)
- **Tests Added & Executed:**
  - Client (Vitest + React Testing Library, jsdom): 32 tests, all pass — gate AC-1/AC-2/AC-10, resume EC-1/EC-2 (`app.test.tsx`); carousel AC-3/AC-4; profile form AC-5/AC-6/AC-7 + EC-3 (incl. future/invalid DOB, "Prefer not to say", empty optionals); permissions AC-8/AC-9/EC-4 (incl. Notification grant/denial/"Not now"); storage/DOB-rule unit tests.
  - Server (Vitest, node, real PostgreSQL `running_rewards_test`): 14 integration tests, all pass — `POST /api/onboarding` valid/invalid payloads (AC-7/AC-10), optional fields stored as NULL (EC-3), permission-denial non-blocking (AC-9/EC-4), upsert semantics (EC-1), `GET /api/users/:id` 200/404/400.
  - Results: `npm --prefix src run lint` → PASS (tsc --noEmit, 0 errors); `npm --prefix src test` → **7 files, 46/46 tests passed**; `npm --prefix src run build` → PASS (sanity check).
  - Test DB: PostgreSQL 16 via Docker (`postgres:16-alpine`, port 54329, DBs `running_rewards` / `running_rewards_test`); setup documented in `src/server/README.md`.
- **GitHub PR:**

## QA Verification
- **Verdict:** PENDING
- **AC Verification Notes:**
- **Regression Suite Status:**
- **Failure Details (if FAIL):**
