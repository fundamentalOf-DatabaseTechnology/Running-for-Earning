---
applyTo: "frontend/**/*.{ts,tsx,js,jsx}"
---

# Design instructions — Running-for-Earning app

Visual and interaction contract for every screen in `frontend/src`. Structural
rules (Expo Router, TypeScript function components, `StyleSheet.create`) live in
`frontend.instructions.md`; this file says **how it must look, feel and respond**.

If a new screen needs something that is not covered here, reuse an existing
pattern from `src/app/**` or `src/components/**` before inventing one.

---

## 1. Design principles

1. **Card-first, calm surfaces.** Content sits on `colors.card` panels separated by
   1px `colors.border` over a `colors.background` canvas. Avoid stacked shadows,
   avoid pure black/white surfaces outside the token palette.
2. **Metric-forward.** Distance, pace, points and counts are the primary content:
   they get the largest, boldest type. Labels are small, uppercase, muted.
3. **Light and dark are equal citizens.** A screen is only done when it has been
   checked in both modes. No colour is ever hardcoded in a screen.
4. **Quiet affordances.** No drop shadows on list cards, no more than one accent
   colour per screen region, no icon-only button without a label or `accessibilityLabel`.

---

## 2. Colour — tokens only

All colour comes from `useTheme()` in `src/context/ThemeContext.tsx`, backed by
`src/lib/theme.ts` (`lightColors` / `darkColors`). Never import the palettes
directly and never write a hex value inside a screen.

| Token | Use for |
| --- | --- |
| `background` | Screen canvas (`SafeAreaView` / `ScrollView`) |
| `card` | Cards, list rows, sheets, tab bar background |
| `cardMuted` | Inputs, nested blocks inside a card, skeleton rows |
| `text` | Titles, values, body copy |
| `muted` | Labels, meta text, placeholders, inactive icons |
| `border` | 1px separators, card outlines, input outlines |
| `accent` | Primary actions, active tab, links, selected chips |
| `accentSoft` | Accent backgrounds: badges, success banner, selected chip fill |
| `onAccent` | Text/icons drawn on `accent` or `accentSoft` fills that need contrast |
| `danger` | Destructive actions, inline validation errors |
| `dangerSoft` | Error banners, delete confirmation cards |
| `shadow` | `shadowColor` only |

Rules:

- **Never** use `#fff`, `#000`, `rgba(...)` or a literal palette value in a screen.
  The single exception is the auth gradient in `components/AuthShell.tsx`
  (`['#4f7df9', '#7aa2ff']` light / `['#1c2942', '#0f1522']` dark) plus white text
  on that hero.
- Role and status colouring uses the accent/danger families only — e.g. `pending`
  = `accentSoft` fill + `accent` text, `banned`/`rejected` = `dangerSoft` +
  `danger`, never a new hue.
- In dark mode borders carry the separation that shadows carry in light mode.
  Keep `shadowOpacity` on list cards at 0; reserve shadows for the FAB, the auth
  card and modal sheets.

---

## 3. Type scale

Weights: `'400'` body, `'600'` labels/buttons, `'700'` titles and values,
`'800'` only for the auth brand. Sizes below are the whole scale — do not add
intermediate sizes for one screen.

| Role | Size | Weight | Notes |
| --- | --- | --- | --- |
| Screen title / auth title | 24 | 700 | `letterSpacing: -0.3` |
| Section title | 20 | 700 | |
| Card title | 16 | 700 | |
| Large stat value | 18–20 | 700 | `lineHeight` ≈ size + 2 |
| Body | 15–16 | 400/600 | `lineHeight` 20–22 |
| Secondary body | 13–14 | 400 | `lineHeight` 18–20 |
| Meta / caption | 12–13 | 400/600 | dates, creators, helper text |
| Overline label | 10–11 | 700 | `textTransform: 'uppercase'`, `letterSpacing: 0.5` |

Always set `lineHeight` on multi-line body text. Never hardcode a font family —
the system font is intentional.

---

## 4. Spacing and layout

Base unit 4. Use only: `3, 4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 28, 32`.

- Screen horizontal padding: **20** (auth card uses `marginHorizontal: 20`).
- `content` container: `paddingHorizontal: 20, paddingTop: 16`.
- Bottom padding: **32**, or **108** when a FAB floats over the list.
- Vertical rhythm inside a card: `gap: 8–12`; between cards: `marginBottom: 12`.
- Icon + text pairs: `gap: 6–8`; icon size for inline text is 16–18.
- Two-column stat grids: `gap: 12`, each card `flex: 1`; wrap long values with
  `numberOfLines={1}` rather than shrinking the type.
- 20 is the outer gutter everywhere; the FAB sits at `right: 20, bottom: 20`.
- Keep every screen scrollable (`ScrollView`/`FlatList`) and inside a
  `SafeAreaView` from `react-native-safe-area-context`. Forms also need
  `KeyboardAvoidingView` (`behavior="padding"` on iOS) and
  `keyboardShouldPersistTaps="handled"`.

---

## 5. Radii

| Value | Applies to |
| --- | --- |
| 999 | Pills, chips, FABs, avatars-as-circles |
| 28 | Auth hero bottom corners |
| 22 | Auth card |
| 18 | List/feed/stat cards |
| 16 | Logos, empty-state icon plate, sheet handles |
| 13 | Primary button |
| 12 | Inputs, inline banners/errors |
| 10 | Small secondary buttons, retry button |

Square-ish radii (3–9) are not part of the system.

---

## 6. Components to reuse

Do not re-implement these; import or mirror them exactly.

- **`AuthShell` / `Field` / `PrimaryButton` / `FormBanner` / `FooterLink`**
  (`src/components/AuthShell.tsx`) — gradient hero + floating card, labelled
  input with inline error and show/hide toggle, busy-aware primary button
  (`ActivityIndicator` + `busyLabel`), success/error banner. Any new form screen
  uses `Field`, not a bare `TextInput`.
- **Card** — `borderRadius: 18`, `borderWidth: 1` with `colors.border`,
  `backgroundColor: colors.card`, `padding: 14`, `marginBottom: 12`.
- **Buttons**
  - Primary: `colors.accent` fill, `colors.onAccent` text, radius 13,
    `paddingVertical: 15`, 16/700 label.
  - Secondary: `colors.cardMuted` fill + `colors.border` outline, `colors.text` label.
  - Destructive: `colors.dangerSoft` fill, `colors.danger` label (confirm first).
  - Every button is a `Pressable` with `style={({ pressed }) => [...]}`,
    `pressed && { opacity: 0.85 }`, `disabled && { opacity: 0.6 }`, and a busy state
    that renders an `ActivityIndicator` plus the `busyLabel` string.
- **Badge / pill** — radius 999, `paddingVertical: 4–8`, `paddingHorizontal: 10–12`,
  `accentSoft`/`dangerSoft` fill with matching strong text, 10–12px/700 uppercase optional.
- **Points badge** — the dashboard's `pointsBadge` pattern (icon + value + overline
  label) is the canonical "balance" display; reuse its shape anywhere balance shows.
- **FAB** — radius 999, `accent` fill (secondary FAB uses `cardMuted` + border),
  `shadowOpacity: 0.3, shadowRadius: 12, shadowOffset: {0,6}, elevation: 6`,
  icon + short label, stacked in a `fabColumn` with `gap: 10`.
- **Icons** — `Ionicons` from `@expo/vector-icons` only. Filled variant when
  active/selected, `-outline` when inactive (tabs follow this). Pair with text.
- **RouteMap** — `src/components/RouteMap.tsx` (native) with a `.web.tsx`
  fallback; both must keep identical props.

---

## 7. Required states

Every data-driven screen implements all four, in this order of visual weight:

1. **Loading** — centred `ActivityIndicator` with `colors.accent` inside the
   `centered` container (`flex: 1`, `alignItems/justifyContent: 'center'`,
   `paddingHorizontal: 32`) with one muted line of text.
2. **Error** — 64×64 `dangerSoft` square (radius 24) with a `danger` icon, 20/700
   title, 13–14 muted message, then a `Retry` button.
3. **Empty** — `emptyCard` (`radius: 16`, 1px border, `padding: 28`, `gap: 8`)
   with a muted icon, 14–15 title, 13 hint, and a CTA when the user can act.
4. **Content** — pull-to-refresh via `RefreshControl` with `tintColor`/`colors`
   set to `colors.accent` on any list or dashboard.

Inline, non-blocking failures (a failed reaction, a failed comment) never replace
the screen: show a compact `dangerSoft` row with an icon and 13px text, and revert
the optimistic change.

---

## 8. Interaction rules

- **Optimistic updates are the default** for reactions and other small toggles:
  paint the new value immediately, then reconcile with the response and roll back
  on failure.
- **Confirmations**: `Alert.alert` is a no-op on React Native Web, so destructive
  actions use a themed inline confirmation card (as in the clubs/events detail and
  comments screens) with a `Cancel` action and a `danger` confirm action.
  Irreversible actions say what is lost ("This will permanently delete the user
  and their data").
- **Busy discipline**: while a request is in flight the triggering control is
  disabled and shows a spinner; do not allow double submits.
- **Loading never blanks the screen** on refresh — keep existing content and show
  the refresh spinner.
- **Navigation** uses `router.push/back` from `expo-router`; after a successful
  create, go back and let the list refetch on focus. Guard navigation with a check
  that the target exists for the current role.
- Time-relative text comes from `getTimeAgo()` (`src/lib/format.ts`) and is
  rendered through i18n (`just now` / `5m ago` / `2h ago` / `3d ago`).

---

## 9. Dark / light mode

- Read `const { colors, isDark } = useTheme()`; never call `useColorScheme()`
  in a screen — the provider already resolves the system default plus the user
  override.
- Any colour that depends on mode is passed inline **only** as a theme token
  (`{ color: colors.text }`); everything static stays in `StyleSheet.create`.
  This is the one sanctioned mix of inline and static styles.
- Gradients, map overlays and chart fills need an explicit `isDark` branch.
- Verify both modes plus the system-default path before calling a screen done.

---

## 10. Localisation

- Every user-visible string goes through `const { t } = useI18n()` and exists in
  **both** `src/i18n/locales/en.json` and `de.json`, added in the same change.
- Key shape is `namespace.section.element`, namespace = screen or feature:
  `dashboard.stats.totalDistance`, `feed.timeHours`, `admin.points`.
- Dynamic text uses placeholders (`{{count}}`, `{{name}}`); counts use plural
  sub-keys (`{ "one": ..., "other": ... }`). Never build sentences by concatenation.
- Numbers, dates and durations are formatted with `src/lib/format.ts`
  (`formatDistance`, `formatPace`, `formatDuration`, `formatRunDate`) and the active
  `language` — do not hand-roll `.toFixed()`/`toLocaleString()` in a screen.
- German strings are regularly 20–30% longer: never rely on fixed heights or
  single-line widths for interactive labels.

---

## 11. Accessibility

- Interactive elements get `accessibilityRole` (`button`, `link`, `tab`) and, when
  the visible label is missing or shortened, an `accessibilityLabel` via `t()`.
- Minimum touch target 44×44; small icons get `hitSlop={8}`.
- Text contrast: body copy on `background`/`card` uses `text`; never `muted` below
  13px for essential information.
- Icon-only actions must be self-describing for screen readers (role + label).

---

## 12. Review checklist

Before finishing any frontend change:

- [ ] No hardcoded colours; only `useTheme()` tokens (auth hero gradient excepted).
- [ ] Only scale values used for type, spacing and radii.
- [ ] All styles in `StyleSheet.create`; inline objects carry theme colours only.
- [ ] Loading, error, empty and content states present; lists pull-to-refresh.
- [ ] Buttons show busy state, block double submit, and use the pressed/disabled opacities.
- [ ] Destructive actions confirm with a themed card (not `Alert.alert`).
- [ ] Checked in light **and** dark mode.
- [ ] Every string in `en.json` **and** `de.json`; dates/numbers via `src/lib/format.ts`.
- [ ] Verified on web (`npx expo start --web`) and, when involved, on a device.
