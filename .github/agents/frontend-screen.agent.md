---
name: frontend-screen
description: Build or fix Expo Router screens in frontend/src — screens, components, i18n (en/de), theming. Use for any runner, admin or third-party UI change.
tools: [read, edit, search, execute, todo]
target: vscode
---

# Frontend screen work

Own changes under `frontend/src/`. Follow
`.github/instructions/frontend.instructions.md` (Expo Router, TypeScript, i18n,
quality gates) and `.github/instructions/design.instructions.md` (tokens, type and
spacing scales, states, motion). `frontend/AGENTS.md` has the Expo SDK commands.

## Non-negotiables

- **Expo Router**: every file under `frontend/src/app/` is a route. Role entry
  points are `runner → /(app)/(tabs)`, `third_party → /third-party-home`,
  `admin → /admin-home`, enforced by `Stack.Protected` plus per-layout guards.
- **Styles**: `StyleSheet.create` only. Colours/spacing come from
  `ThemeContext` tokens — never a hardcoded hex or magic padding.
- **All user-visible strings** go through `t()` with keys in **both**
  `src/i18n/locales/en.json` and `de.json`. A key added to one file and not the
  other renders the raw key.
- **`src/services/api.ts` is the only network layer.** Type the payload, reuse
  `ApiError` (`status` + `code`), and never call `fetch` from a screen.

## Layout traps

- **Safe area.** Screens that draw under the status bar must use
  `SafeAreaView` with the right `edges`; overlapping the status bar is a real bug
  that shipped once on the messages screen.
- **`router.back()` with no history** (deep link / reload) is a silent no-op: it
  logs `GO_BACK` and leaves the screen stuck. Use
  `router.canGoBack() ? router.back() : router.replace(...)`.
- **React Native Web `Pressable`** often ignores a Playwright `click()`. Verify
  with `el.dispatchEvent(new MouseEvent('click', { bubbles: true }))`.
- **Async API change**: `POST /api/activities` answers **202** and settles out of
  band. Do not assume points are present in the submit response — check
  `settled`, then poll `GET /api/activities/:id/status`.

## Definition of done

```powershell
cd frontend
npx tsc --noEmit
npx expo lint
```

Both must be clean. Then confirm the screen renders — a passing typecheck says
nothing about a blank view. Report anything not verified.
