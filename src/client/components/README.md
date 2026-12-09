# Presentational components (Sprint 1, UX deliverable)

React 18 + TypeScript + Tailwind function components. They are **"dumb"**: they take props and callbacks only, with no `fetch`, no API calls, no global state and no router. Dev owns the data, the requests, the idempotency keys and the localStorage drafts, and passes results in.

Everything is exported from `src/client/components/index.ts`.

## Conventions

- **Field names and error codes** match `.agents/work/handoff.md` exactly (`balance`, `expiring_soon`, `ledger.items`, `retry_after_seconds`, `ACCOUNT_LOCKED`, `OUT_OF_STOCK`, `INSUFFICIENT_POINTS`, `ROLLED_BACK`, …). Error props take the API envelope `{ code, error?, fields? }` as-is. `NETWORK_ERROR` is a client-only code: use it when `fetch` rejects or no response arrives.
- **Forms are controlled** (`values` + `onChange`). Each form runs the pure validators from `shared/validation.ts` on submit and calls `onSubmit`/`onContinue`/`onSave`/`onConfirm` **only when the values are valid**. Server `fields` errors are passed back through the `error` or `fieldErrors` prop and shown inline.
- **Local UI state only**: password visibility, the lockout countdown tick, the wallet status filter tab, the "Copied" label, and client validation errors.
- **Submitting**: every action has a `submitting`/`saving`/`loading` prop that disables the button (sets `aria-busy` and prevents a double submit). Modals become non-dismissible while busy.
- **Accessibility**: labelled inputs, `aria-invalid` with `aria-describedby` errors, ARIA tabs (Auth), `role="switch"` toggles, progressbars, `role="alert"` for errors. `Modal` traps focus, closes on Escape, restores focus on close and locks body scroll.
- **Responsive and mobile-first**: modals render as bottom sheets on small screens and centered cards from `sm`. Grids use 1, 2 or 3 columns. The app shell uses a sidebar at `lg` and a top bar with pill nav below that.
- **Never displayed**: the idempotency key, and the mockup's demo/QA controls (Simulate Failed Login, Unlock Account, One-Click Demo Logins, Log Sample Run, QA drawer). Sprint 2 replaces "Log Sample Run" with the real `LogRunModal`.

## Components by area → handoff screen / state

### shared/
| Component | Key props | Covers |
|---|---|---|
| `Button` | `variant` (primary, secondary, ghost, success, danger, warning, volt, inverse, caution, muted), `size`, `loading`, `loadingText`, `fullWidth` | All actions; the submitting state |
| `TextField` / `SelectField` | `label`, `error`, `hint`, `required`, native input props | All form fields; inline errors |
| `Modal` | `open`, `onClose`, `title`, `dismissible`, `footer`, `banner`, `hideTitle`, `size` | Edit Profile, Item detail, Confirm Redemption, Mark used |
| `Badge`, `Alert`, `Spinner`, `EmptyState`, `Toggle`, `ItemImage`, `CopyButton`, `BrandMark` | see the source | Shared states |
| `AppShell` | `current`, `onNavigate(section)`, `balance` (null → "—"), `user`, `onLogout`, `loggingOut`, `activeVoucherCount` | Authenticated layout (Dashboard, Catalog, My Rewards) |
| `useCountdown(seconds, onExpire)` | | Lockout mm:ss |
| `validation.ts` | `checkPasswordPolicy`, `validateLogin`, `validateRegister`, `validateProfile`, `validateEditProfile`, `validateAddress`, `toOnboardingPayload`, `toProfilePatch`, `toAddressPayload` | Client copies of R1.1, R1.2, R2.3, R2.4, R3.8 and R4.5 |
| `format.ts` | `formatPoints`, `formatSignedPoints`, `formatDate`, `formatDateTime`, `formatCountdown`, `getInitial` | |

### Auth/ (UX note 1, note 7)
| Component | Props | States covered |
|---|---|---|
| `AuthScreen` | `tab: 'login' \| 'register'`, `onTabChange`, `notice?`, `children`, `appName?` | Brand panel and Sign In / Create Account tabs |
| `LoginForm` | `values {email,password}`, `onChange`, `onSubmit`, `submitting`, `error: AuthError`, `onLockExpired` | idle, inline errors, submitting, `INVALID_CREDENTIALS` → generic "Invalid email or password.", `ACCOUNT_LOCKED` → `LockoutBanner` countdown from `retry_after_seconds` (submit disabled until 00:00), `NETWORK_ERROR`, `INTERNAL_ERROR` |
| `RegisterForm` | `values {email,password,display_name}`, `onChange`, `onSubmit`, `submitting`, `error`, `onSwitchToLogin` | live password checklist, inline `fields`, `EMAIL_TAKEN` → "This email is already registered." plus "Sign in instead", network and server errors |
| `PasswordPolicyChecklist` | `password` | 8+ chars, 1 uppercase, 1 number (live) |
| `LockoutBanner` | `retrySeconds`, `onExpire` | Locked, "Try again in mm:ss" |
| `SessionExpiredNotice` | `onDismiss?` | Any 401: pass it as `AuthScreen notice` |

### Onboarding/ (UX note 2)
| Component | Props | States covered |
|---|---|---|
| `OnboardingLayout` | `step: 1\|2\|3`, `resumed?`, `onDismissResumed?`, `onSaveAndExit?`, `children` | Step progress indicator; resumed-draft notice (AC-2.6) |
| `StepProgress` | `current` | "Step X of 3" plus progress bar |
| `OnboardingCarousel` | `slide: 0\|1\|2`, `onSlideChange`, `onSkip`, `onContinue` | 3 slides, dots, Back/Next, Skip → profile form (AC-2.2); arrow keys |
| `ProfileForm` | `values: ProfileFormValues`, `onChange`, `onContinue`, `onBack`, `fieldErrors?`, `today?` | display name, gender, DOB, weight, height, goal slider; validation (past DOB, ≥1900, ranges, 1 decimal) |
| `WeeklyGoalSlider` | `value`, `onChange`, `error?` | 5–60 km, step 5, default 15 |
| `PermissionsStep` | `permissions {fitness_tracking, push_notifications}`, `onChange`, `onBack`, `onComplete`, `submitting`, `error: OnboardingError`, `onGoToDashboard` | two toggles (ON by default) with "Skipped — you can enable later in Settings", +250 bonus card, "Complete Setup & Claim +250 PTS", submitting, `VALIDATION_ERROR` → Review profile, `ALREADY_ONBOARDED` → Go to dashboard, `UNAUTHENTICATED`, network and server errors |

Draft (R2.8): store `{ step, slide, profile: ProfileFormValues, permissions }` under a key scoped to the user id. Every value is plain JSON. Start with `createProfileFormValues(user)`.

### Dashboard/ (UX notes 3 and 4)
| Component | Props | States covered |
|---|---|---|
| `ProfileHeader` | `user`, `weekly_goal_progress_pct`, `onEditProfile` | avatar initial, name, email, Edit Profile |
| `WeeklyGoalProgress` | `weekly_goal_km`, `progress_pct` | 0% placeholder, no fake km |
| `BalanceCard` | `balance: number \| null`, `loading?`, `onRetry?`, `onBrowseRewards?`, `onOpenWallet?` | balance, loading skeleton, "—" unavailable |
| `ExpiringSoonBanner` | `expiring_soon: ExpiringSoon \| null`, `onUsePoints?` | renders nothing when null or total is 0; shows unspent total and earliest date |
| `LedgerList` | `items: LedgerItem[] \| null`, `status: 'loading'\|'ready'\|'error'`, `onRetry?` | full history in one scrollable list (no Load more), +/− styling, label, timestamp, empty, loading and error |
| `EditProfileModal` | `open`, `values: EditProfileValues`, `onChange`, `onClose`, `onSave`, `saving`, `error: ProfileError` | validation, saving (locked), `VALIDATION_ERROR` fields, `ONBOARDING_INCOMPLETE`, network and server errors. Init with `createEditProfileValues(user)`, send `toProfilePatch(values)` |

### Catalog/ (UX notes 5 and 6)
| Component | Props | States covered |
|---|---|---|
| `CatalogGrid` | `items`, `balance`, `status`, `onSelectItem(id)`, `onRetry?` | header balance, grid, loading, error, empty |
| `CatalogCard` | `item`, `balance`, `onSelect` | image, title, cost, `StockBadge`, eligibility hint |
| `StockBadge` | `stock` | In Stock / Out of Stock (and "Only 1 left") |
| `ItemDetailModal` | `open`, `item: RewardItemDetail \| null`, `balance`, `status`, `error?`, `onClose`, `onRedeem`, `onRetry?` | description, terms, fulfillment, validity days, `UNKNOWN_ITEM`, loading |
| `RedeemButton` | `balance`, `cost`, `stock`, `onRedeem` | enabled "Redeem Now (N PTS)" / "Need N more points" / "Out of Stock" (plus "Balance unavailable" if balance is null) |
| `ConfirmRedemptionModal` | `open`, `item`, `balance`, `phase`, `error?`, `retryAttempt?`, `maxRetries?`, `address`, `onAddressChange`, `onConfirm(address\|null)`, `onTryAgain`, `onClose`, `result?`, `onViewWallet?` | balance → deduction → new balance; 5-field address for physical items; `submitting` (locked), `retrying` (network retry in progress), `success` (RDM and RUN codes, copy, valid-until, new balance, replay note), `OUT_OF_STOCK`, `INSUFFICIENT_POINTS` (points_needed), `ROLLED_BACK` → Try again, `NETWORK_ERROR` → Try again, `INVALID_ADDRESS` (per-field), `UNKNOWN_ITEM`, generic |
| `AddressForm` | `values`, `onChange`, `errors` (`address.city` …), `disabled` | R4.5 fields |
| `getRedeemEligibility(balance, cost, stock)` | | FR-4.3 logic (out of stock wins) |

`phase` contract for Dev:
- `confirm`: on `onConfirm`, generate `crypto.randomUUID()` **once**, keep it, and set `submitting`.
- On a fetch rejection or timeout, set `retrying` and resend with the **same key**. If retries run out, set `error` with `{code:'NETWORK_ERROR'}`.
- `onTryAgain` must also reuse the same key (R4.3, AC-4.10). 201/200 → `success` with `result`.
- 4xx/5xx → `error` with the parsed body.

### Wallet/ (My Rewards, BRD FR-4.5)
| Component | Props | States covered |
|---|---|---|
| `WalletList` | `vouchers: WalletVoucher[] \| null`, `status`, `onSelectVoucher(id)`, `onRetry?`, `onBrowseCatalog?`, `initialFilter?` | All / Active / Used / Expired filter with counts, loading, error, empty ("No rewards yet" → Browse), filtered-empty |
| `WalletVoucherCard` | `voucher`, `onSelect` | item photo (D5), title, redemption code and date, status badge, voucher code, validity line |
| `VoucherStatusBadge` | `status` | Active (green) / Used (grey) / Expired (red) |
| `VoucherDetail` | `voucher`, `status`, `error?`, `onBack`, `onRetry?`, `renderQrCode(value)`, `onRequestMarkUsed?` | voucher code with copy, QR (D4), redemption ID, redeemed date, points spent, valid-until / expired-on, used-on, ship-to; "Mark as used" for Active only; loading and error |
| `VoucherQrCode` | `value`, `status`, `renderQrCode` | scannable when Active; dimmed with a status overlay when Used or Expired |
| `MarkUsedConfirmModal` | `open`, `voucher`, `submitting`, `error?`, `onConfirm`, `onCancel` | confirm, submitting (locked), error with Try again |

`WalletVoucher` uses the same fields as the handoff's `redemption` object (`redemption_code`, `voucher_code`, `voucher_expires_at`, `status`, `used_at`, `item.image`, `cost`, `address`). The status is computed by the server; the UI only displays it.

### Runs/ (Sprint 2, E6: S2 UX notes 1–3)
| Component | Props | States covered |
|---|---|---|
| `RunLogForm` | `values`, `onChange`, `phase`, `error?`, `retryAttempt?`, `maxRetries?`, `result?`, `onSubmit(payload)`, `onTryAgain`, `onCancel?`, `onDone`, `onLogAnother?`, `onCompleteOnboarding?`, `now?` | idle; field errors (client + server `fields` keyed `distance_km` / `duration_seconds` / `started_at`); submitting (locked, `aria-busy`); retrying; success (+N PTS, new balance, summary; 200 replay identical); `SPEED_LIMIT_EXCEEDED` (speed, 25 km/h limit, "No points were awarded", form editable); `RUN_ALREADY_LOGGED` (banner + inline on start); `ONBOARDING_INCOMPLETE` (own view); `ROLLED_BACK` / `NETWORK_ERROR` / `INTERNAL_ERROR` / `MALFORMED_JSON` with Try again; `IDEMPOTENCY_KEY_MISMATCH` and other codes as a generic error |
| `LogRunModal` | `RunLogForm` props minus `onCancel`/`onDone`/`className`, plus `open`, `onClose` | the form in a `Modal`, locked while busy |
| `RunPreview` | `preview` (from `getRunPreview`) | avg speed, pace, "You'll earn N PTS"; > 25 km/h warning (submit stays enabled) |
| `DurationField` / `StartDateTimeField` | part values, `onChange(part, value)`, `error`, `disabled` | h / min / s group; local date + time group (picker bounds: last 30 days) |
| `RunSummary` | `run` | distance, duration, start (local), avg speed, pace |

Helpers in `shared/validation.ts`: `validateRunLog`, `toRunPayload`, `getRunPreview`, `runPointsFor`, `exceedsRunSpeedLimit`, `parseDistanceInput`, `parseDurationInput`, `parseLocalStart`, `toLocalISOWithOffset`, `RUN_ERROR_MESSAGES`. Constants: `RUN_LIMITS`, `createRunLogFormValues()`. Entry points: `AppShell onLogRun`, `ProfileHeader onLogRun` (→ `WeeklyGoalProgress`). Wiring notes for Dev are in the handoff ("S2 UX deliverables").

### LiveRun/ and Wallet scanner (Sprint 4, E9 + E11)
| Component | Props | States covered |
|---|---|---|
| `LiveRunScreen` | `phase: LiveRunPhase`, `platform`, `elapsedSeconds`, `distanceM`, `pointsPreview`, `paceSecondsPerKm`, `gpsQuality`, `accuracyM`, `startEnabled`, `weakSignalHint`, `gapNotice?`, `pendingRun?`, `retryAttempt?`, `maxRetries?`, `error?`, `result?`, `mapSlot`, callbacks (`onRequestPermission`, `onRetryPermission`, `onOpenManualLog`, `onStart`, `onFinish`, `onConfirmFinish`, `onKeepRunning`, `onClose`, `onConfirmDiscard`, `onTryAgain`, `onDiscardPending`, `onSavePending`, `onDismissGapNotice`, `onDone`, `onCompleteOnboarding?`, `onStartAnother?`) | every `LiveRunPhase` (permissions, location off, unsupported, acquiring/ready/running, confirm finish/discard, too short, submitting/retrying, success, error kinds) |
| `LiveRunMap` | `track`, `position`, `follow`, `onUserPan`, `onRecenter`, `tileUrl?`, `attribution?` | **Imports Leaflet. Load only with `React.lazy(() => import('./LiveRun/LiveRunMap'))`**; not exported as a value from `index.ts` |
| `StaffVoucherScannerModal` | `open`, `phase: StaffScanPhase`, `platform`, `scannerSlot`, `voucher`, `lastValue`, `retryAfterSeconds`, `retryAttempt`, `maxRetries`, `error`, `manualCode`, `manualError`, `onManualCodeChange`, `onSubmitManualCode(code)`, `onScanNext`, `onTryAgain`, `onRetryCamera`, `onClose` | every `StaffScanPhase`; manual code entry validated with `parseVoucherCode` |

Entry points: `AppShell`/`ProfileHeader`/`WeeklyGoalProgress` `onStartLiveRun?`, `RunLogForm`/`LogRunModal` `onSwitchToLiveRun?`, `WalletList` `onValidateVoucher?` (staff only). Full contracts are in the handoff ("S4 UX notes").

### Historical maps (Sprint 5, E12)
| Component | Props | States covered |
|---|---|---|
| `RunDetailModal` | `open`, `status: RunDetailStatus`, `run: RunDetail \| null`, `errorKind: RunDetailErrorKind \| null`, `mapSlot`, `onClose`, `onRetry` | loading (skeleton, `aria-busy`), ready + route (map slot + stats), ready + no route (stats + "No route map for this run"), error not-found (Close only), error generic (Try again + Close) |
| `RunStatsPanel` | `run` | start (local), distance, duration, avg pace (hidden < 0.1 km), "+N PTS" |
| `RunRouteMapFallback` | none | map-area spinner for the `<Suspense>` around `RunRouteMap` |
| `RunRouteMap` | `route`, `tileUrl?`, `attribution?`, `className?` | **Imports Leaflet. Load only with `React.lazy(() => import('./Runs/RunRouteMap'))`**; polyline, labelled Start/Finish markers, fit to bounds; not exported as a value from `index.ts` |

Entry point: `LedgerList onOpenRun?(runId)`: rows with `item.run` become buttons. Full contracts are in the handoff ("S5 UX notes").

## Composition sketch (Dev)

```tsx
<AuthScreen tab={tab} onTabChange={setTab} notice={expired && <SessionExpiredNotice onDismiss={...} />}>
  {tab === 'login'
    ? <LoginForm values={v} onChange={setV} onSubmit={login} submitting={busy} error={err} onLockExpired={() => setErr(null)} />
    : <RegisterForm values={r} onChange={setR} onSubmit={register} submitting={busy} error={err} onSwitchToLogin={() => setTab('login')} />}
</AuthScreen>

<AppShell current="dashboard" onNavigate={go} balance={p.balance} user={p.user} onLogout={logout}>
  <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
    <div className="lg:col-span-7"><ProfileHeader user={p.user} weekly_goal_progress_pct={p.weekly_goal_progress_pct} onEditProfile={...} /></div>
    <div className="lg:col-span-5"><BalanceCard balance={p.balance} onBrowseRewards={() => go('catalog')} onOpenWallet={() => go('wallet')} /></div>
  </div>
  <ExpiringSoonBanner expiring_soon={p.expiring_soon} onUsePoints={() => go('catalog')} />
  <LedgerList items={p.ledger.items} status="ready" />
</AppShell>

<VoucherDetail voucher={v} status="ready" onBack={...} renderQrCode={(code) => <QRCodeSVG value={code} size={176} />} onRequestMarkUsed={...} />
```

## Dependencies Dev must add

Runtime:
- `react@^18.3`, `react-dom@^18.3` (`Modal` uses `createPortal`)
- `qrcode.react@^4` for the BRD D4 voucher QR. This is optional: any renderer passed to `renderQrCode` works, including the dependency-free encoder from Doc §7.
- Fonts, either `@fontsource/inter` and `@fontsource/jetbrains-mono` (import them in `main.tsx`) or Google Fonts `<link>` tags in `index.html`.

Dev:
- `typescript@^5`, `@types/react@^18`, `@types/react-dom@^18`, `vite@^5`, `@vitejs/plugin-react`
- `tailwindcss@^3.4` (v3.4 is required: the preset API, `enabled:`, and the spacing scale on `min-h-*`/`max-w-*`), `postcss`, `autoprefixer`
- For component tests: `vitest`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`, `jsdom`

Setup:
1. `tailwind.config.ts`: `presets: [require/import('./src/client/components/styles/tailwind.preset')]`, `content: ['./index.html', './src/client/**/*.{ts,tsx}']`.
2. In `main.tsx`, import the Tailwind CSS entry and then `./components/styles/tokens.css` (CSS variables, `.rr-range` slider, reduced-motion).
3. In `tsconfig`, set `"jsx": "react-jsx"` and `"strict": true`.
