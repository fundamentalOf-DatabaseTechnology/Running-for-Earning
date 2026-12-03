---
applyTo: "frontend/**/*.{ts,tsx,js,jsx}"
---

- Expo Router: routes in `src/app/`, `_layout.tsx` files define navigators; non-route code outside `src/app/`.
- TypeScript function components; `StyleSheet.create` for static styles (inline objects only for theme colours).
- All network calls go through `src/services/api.ts`; all user-facing strings through `useI18n()` with keys in both `en.json` and `de.json`.
- Check the installed SDK version and read its docs before using an Expo/RN API; add packages with `npx expo install`.
- Run `npx tsc --noEmit` and `npx expo lint` before finishing.
- See `design.instructions.md` for anything visual.
