---
applyTo: "backend/**/*.js"
---

- CommonJS + `module.exports`; keep routes thin, put logic in `utils/` or the model.
- Every handler: `try/catch`, `console.error`, JSON error response. Express 5 won't catch async throws.
- Protect routes with `requireAuth` / `requireRole(...)` from `middleware/auth.js`.
- Mongoose 9: `returnDocument: 'after'` (not `new`), `validate()` (not `validateSync`).
- Points only change through `addLedgerEntry()` / `appendLedgerEntry()` in `utils/hashChain.js` - never `PointLedger.create`.
- No new dependencies without checking `package.json` first.