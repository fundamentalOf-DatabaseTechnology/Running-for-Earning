---
applyTo: "frontend/**/*.{ts,tsx,js,jsx}"
---

# Design rules (if it is not here, copy an existing screen)

- **Colours** from `useTheme()` only (`src/lib/theme.ts`). No hex/rgba in screens; the auth gradient in `components/AuthShell.tsx` is the one exception.
- **Type**: 24 title / 20 section / 16 card (700), 15-16 body, 13-14 secondary, 12-13 meta, 10-11 uppercase overline (700). Set `lineHeight` on multi-line text.
- **Spacing**: multiples of 4; gutter 20, card padding 14, card gap 12, bottom padding 32 (108 under a FAB).
- **Radii**: 999 pill/FAB, 22 auth card, 18 cards, 16 logo/empty state, 13 primary button, 12 input/banner, 10 small button.
- **Cards**: `colors.card` + 1px `colors.border`, radius 18, no shadow. Shadows only on FAB, auth card and sheets.
- **Buttons**: `Pressable` (or `PressableScale` for tap feedback) with pressed 0.85 / disabled 0.6, spinner + busy label while in flight, 16/700 label, radius 13.
- **Motion**: wrap a screen's ScrollView in `PageFadeIn` and stagger list cards with `<FadeIn delay={i * 45}>`; use `PressableScale` for tappable cards and primary actions. Keep animations under ~300 ms — `FadeIn` already skips them when the OS asks for reduced motion.
- **Icons**: Ionicons only; filled when active, `-outline` when not; always with text or an `accessibilityLabel`.
- **Every data screen** ships loading, error (+ retry), empty and content states, plus pull-to-refresh.
- **Confirmations** use a themed inline card - `Alert.alert` is a no-op on React Native Web.
- **Optimistic updates** for small toggles (reactions), rolled back if the request fails.
- **Light and dark** both checked; colours from tokens, gradients branch on `isDark`.
- **i18n/a11y**: add keys to `en.json` and `de.json` together; 44x44 touch targets; `accessibilityRole` on every control.
- Reuse `AuthShell` (`Field`, `PrimaryButton`, `FormBanner`), `RouteMap`, and `lib/format.ts`.