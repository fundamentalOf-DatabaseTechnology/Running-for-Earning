# Ticket: KAN-4 — Implement US-01
- **Type:** Requirement
- **Branch:** `feat/KAN-4-implement-us-01`
- **Current Stage:** READY_FOR_MERGE
- **QA Retry Count:** 0 / 2

## Coordinator Decisions (recorded 2026-12-01, from user + stated assumptions)
1. Registration: seed accounts only for QA/Dev; sign-up is a future story.
2. Password reset: out of scope for KAN-4.
3. Session mechanism: server-side session (httpOnly cookie).
4. Session expiry: sliding, 24 hours.
5. Lockout: 5 consecutive failed attempts per email, then 15-minute lockout; counter resets on success. (ASSUMPTION — confirm at QA.)
6. Email normalization: trim surrounding whitespace, case-insensitive matching.
7. Email verification: not required (MVP).
8. Stack (from existing codebase, src/): Express + pg (server), React 18 + Vite (client), TypeScript, Vitest. Postgres 16 local DB via Docker (`.devcontainer/docker-compose.yml`, service `db`).

## BA Specification
- **Status:** READY
- **Summary / Expected vs. Actual:** Implement US-01: a runner logs in with email/password and gains secure access to their account. Expected behavior is defined by AC-1..AC-6 below; actual behavior is not yet implemented.
- **Acceptance Criteria:**
  - [ ] AC-1 (Happy path): Given a registered runner account with email E and password P, When the runner submits the login form with E and the correct P, Then login succeeds, the runner is redirected to the authenticated home view, and an authenticated session is established.
  - [ ] AC-2 (Invalid credentials): Given a registered account with email E and password P, When the runner submits E with an incorrect password, Then login fails with a single generic error message ("Invalid email or password"), no session is created, and the message does not reveal which field was wrong.
  - [ ] AC-3 (Empty fields): Given the login form, When the runner submits with an empty email and/or empty password, Then submission is rejected client-side with inline validation errors before any authentication request is made, and no session is created.
  - [ ] AC-4 (Nonexistent account): Given no account exists for email E, When the runner submits E with any password, Then login fails with the same generic error message and equivalent response time as AC-2 (no account enumeration), and no session is created.
  - [ ] AC-5 (Rate limiting / lockout): Given 5 consecutive failed login attempts for the same email within a rolling window, When another login attempt is made during the 15-minute lockout period, Then login is rejected with a lockout message and no session is created; the failure counter resets after a successful login.
  - [ ] AC-6 (Session persistence & logout): Given a successful login, When the runner closes and reopens the app within the session validity period (sliding 24h), Then the runner remains authenticated without re-entering credentials; When the runner logs out or the session expires, Then access to authenticated views is blocked and the runner is redirected to the login form.
- **Edge Cases & Non-Regression Scope:**
  - Email input is trimmed of surrounding whitespace; matching is case-insensitive.
  - Password field is masked during entry and never rendered in plain text or logs.
  - Malformed email format (no "@", invalid pattern) is rejected client-side with a validation error, distinct from invalid-credentials errors.
  - Generic error message and comparable response time for AC-2 and AC-4 (timing side-channel / user-enumeration guard).
  - Credentials are transmitted only over an encrypted channel (HTTPS) once deployment/hosting is defined.
  - Repeated rapid form submissions (double-click) do not create duplicate sessions or bypass lockout counting.
  - Non-regression: login failure paths never crash the app and always return the runner to a usable login form; existing KAN-5 onboarding flows and tests must keep passing.
- **Open Questions:** All resolved or recorded as assumptions — see "Coordinator Decisions" above.

## Dev Implementation
- **Root Cause / Design Approach:**
  - New requirement (no bug). Implemented US-01 as an Express auth module mirroring the existing KAN-5 route/validation patterns:
    - `POST /api/auth/login` — email normalized (trim + lowercase) before lookup; scrypt password verification (node:crypto, no new deps); unknown emails verify against a dummy hash so AC-2/AC-4 responses carry the same generic message and comparable work (no account enumeration).
    - Lockout (AC-5): per-email consecutive-failure counter in `login_attempts`; 5th consecutive failure sets a 15-minute lockout; the lock is checked before credential verification (even a correct password is rejected during lockout); counter resets on success. Failed attempts on unknown emails are also counted (enumeration guard).
    - Sessions (AC-6): `sessions` table stores only the SHA-256 of an opaque random token; the httpOnly `rr_session` cookie carries the raw token. Expiry slides to now+24h on every authenticated lookup (`GET /api/auth/me`); logout destroys the row and clears the cookie.
  - Client: new `LoginForm` (AC-3 inline validation for empty fields and malformed email before any request, masked password input, pending/disabled submit for double-click guard), App auth gate (fail closed to login when the session check fails), Navbar logout button. KAN-5 onboarding/dashboard gate preserved unchanged for authenticated users.
  - Schema: `users.email` + `users.password_hash` (unique index on `lower(email)`), `sessions`, `login_attempts`; all idempotent (`IF NOT EXISTS`).
  - Infra: `.devcontainer/docker-compose.yml` now publishes db on host port 54329 so `cd src && npm test` works from a normal shell; `npm run seed` seeds QA/Dev-only accounts (registration remains out of scope).
- **Files Changed:**
  - Added: `src/server/auth/password.ts`, `src/server/auth/sessions.ts`, `src/server/auth/lockout.ts`, `src/server/routes/auth.ts`, `src/server/seed.ts`, `src/server/test/auth.api.test.ts`, `src/client/auth/api.ts`, `src/client/auth/LoginForm.tsx`, `src/client/auth/__tests__/loginForm.test.tsx`
  - Modified: `src/server/schema.sql`, `src/server/app.ts`, `src/server/README.md`, `src/package.json` (seed script), `src/client/App.tsx`, `src/client/components/Navbar.tsx`, `src/client/styles/app.css`, `src/client/__tests__/app.test.tsx`, `src/server/test/onboarding.api.test.ts` (TRUNCATE now includes auth tables), `src/vite.config.ts` (`fileParallelism: false` — shared test DB), `.devcontainer/docker-compose.yml` (db host port 54329)
- **Tests Added & Executed:**
  - `src/server/test/auth.api.test.ts` (16 integration tests): AC-1 happy path + session + HttpOnly cookie, AC-2 generic message/no session, AC-4 same message + comparable timing, AC-5 lockout at 5 failures / 4 failures pass / counter reset on success, AC-6 /me persistence + sliding expiry + expiry/logout 401s, edge cases (trim + case-insensitive email, empty fields 400, malformed email, double submit, malformed body always JSON, logout idempotent).
  - `src/client/auth/__tests__/loginForm.test.tsx` (12 tests): AC-3 validation before any request (empty email/password), distinct malformed-email error, AC-2 generic error rendering, AC-5 lockout message rendering, AC-1 success callback, masked password input, double-submit guard.
  - `src/client/__tests__/app.test.tsx`: +3 auth-gate tests (login form without session, fail-closed on network error, logout returns to login); existing KAN-5 gate tests updated only to mock the new auth module.
  - Full suite: `cd src && npm test` → **81 passed (9 files)**, twice, stable. `npm run lint` (tsc --noEmit) → clean.
- **GitHub PR:** https://github.com/fundamentalOf-DatabaseTechnology/Running-for-Earning/pull/6 (Draft, `[KAN-4] Implement US-01 login`, KAN-4 linked in body)
  - Note: `gh pr create` failed 5x with `Post "https://api.github.com/graphql": net/http: TLS handshake timeout` (gh 2.101.0; `gh auth status` also shows a keyring timeout). Workaround: created the draft PR via `curl` against the GitHub REST API with the gh token — curl reaches api.github.com fine, so this is a gh/Go-TLS-specific local issue, not a repo or auth problem. Branch push via git worked normally.

### UI restyle per mockup (follow-up, same ticket)
  - No KAN-4 mockup existed; created `project-docs/ui-mockups/kan4-login.html` in the exact KAN-5 design language (identical token block: green-700 primary/#166534 hover, green-50 + radial-gradient on #F4F6F8, white --color-surface cards with --radius-card 24px / --radius-control 14px inputs, --form-max centered card, --navbar-h navbar, system font stack, --shadow-card, error palette #DC2626/#FEF2F2/#FECACA, KAN-5 type scale). Mockup shows brand + navbar, "Welcome back" headline, email + masked password fields with labels, inline validation states (empty field, malformed email), generic "Invalid email or password" banner, lockout banner, primary "Log in" button, and a disabled/pending state — switchable via a demo-only state picker (not part of the real UI).
  - Real login UI restyled to match: `LoginForm.tsx` now uses the shared KAN-5 classes already in app.css (`screen-head`, `login-wrap`, `card form-card login-card`, `field`/`is-invalid`/`field-error`, `error-banner`, `btn btn-primary`) — no token values duplicated; app.css KAN-4 block replaced with only login-specific rules (`.login-wrap`, centered head, `.login-submit` width/disabled, `.login-footnote`, `.logout-button` restyled as ghost button since the navbar is white). App.tsx renders the persistent Navbar on the login screen too (no Log out button while anonymous). No API/server changes; all testids, labels, validation messages, and behaviors unchanged.
  - Files changed: `project-docs/ui-mockups/kan4-login.html` (new), `src/client/auth/LoginForm.tsx`, `src/client/styles/app.css`, `src/client/App.tsx`, `src/client/auth/__tests__/loginForm.test.tsx` (+4 styling-fidelity tests: headline/eyebrow/card, btn-primary classes, is-invalid + field-error pattern, error-banner class).
  - Results: `cd src && npm test` → **85 passed (9 files)**; `npm run lint` → clean. No KAN-5 regressions.

## QA Verification
- **Verdict:** PASS
- **QA Executor:** Independent QA pass on branch `feat/KAN-4-implement-us-01` @ 4e876b0, 2026-12-01.
- **Suite execution:** `cd src && npm test` → **81/81 passed (9 files)**, run twice on this checkout, stable. `npm run lint` (tsc --noEmit) → clean. DB: local Postgres via `.devcontainer/docker-compose.yml` (host port 54329); `npm run seed` executed to create the QA/Dev accounts.
- **Scope check (`git diff main...HEAD`):** changes confined to auth (server `auth/`, `routes/auth.ts`, `schema.sql`, `seed.ts`), client `App.tsx` auth gate + `LoginForm` + auth `api.ts`, Navbar logout button, `vite.config.ts` (fileParallelism), docker-compose db host port, and test files. No production code changes outside the declared scope. (Uncommitted local edit to `AGENTS.md` is workspace-only, not part of the PR diff.)
- **Acceptance Criteria Matrix:**
  - **AC-1 (Happy path):** PASS — correct credentials return 200 + user, HttpOnly `rr_session` cookie set, session resolvable via `GET /api/auth/me`; redirect target gate (onboarding/dashboard) verified in `app.test.tsx`.
  - **AC-2 (Invalid credentials):** PASS — 401 with the single generic message `Invalid email or password`, no `Set-Cookie`, message does not reveal which field was wrong.
  - **AC-3 (Empty fields):** PASS — empty email and/or password rejected client-side by `validateLoginInput` before any fetch; server also 400s as defense in depth.
  - **AC-4 (Nonexistent account):** PASS — unknown email goes through the same dummy-hash scrypt path, same generic message, timing-ratio test (<10x, both paths full scrypt) passes.
  - **AC-5 (Lockout):** PASS — 5th consecutive failure sets 423 lockout with lockout message even for a subsequently correct password; lock is checked before credential verification; fewer than 5 failures does not lock; successful login resets the counter (verified: 2 failures + success + 4 further failures still not locked).
  - **AC-6 (Session persistence & logout):** PASS — sliding 24h expiry verified in DB (`expires_at` renewed on each authenticated lookup); logout destroys the session row and cleared cookie yields 401 on `/me`; expired/unknown tokens yield 401; App fails closed to the login form when the session check fails.
- **Edge cases:** trimmed + case-insensitive email login PASS; malformed email (no `@`) rejected client-side with a distinct validation error, never routed to the credential-failure path PASS; masked password input (`type="password"`) PASS; double-click guard (pending flag) + no duplicate sessions on concurrent submits PASS; failure paths always return usable JSON (error middleware added in `app.ts`) PASS.
- **Regression Check:** full KAN-5 onboarding suite (14 API tests) + carousel/profileForm/storage/permissionsStep client suites all pass unchanged; `onboarding.api.test.ts` TRUNCATE updated to include the new auth tables only.
- **Non-blocking observations:** (1) two concurrent successful logins legitimately create two session rows (server cannot dedupe); client-side double-click guard covers the UI case. (2) `login_attempts` rows for unknown emails persist until the lockout expires — by design, no account-existence signal. (3) Direct live-HTTP probes with seeded credentials were blocked by the local command-approval policy; live behavior was instead verified through the real-HTTP integration suite against the actual Postgres test DB, plus code review of `routes/auth.ts`, `auth/*`, `sessions.ts`, `password.ts`.
