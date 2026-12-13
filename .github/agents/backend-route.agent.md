---
name: backend-route
description: Implement or change Express routes and Mongoose usage in backend/ — endpoints, validation, auth, ledger-safe points. Use for any API behaviour change.
tools: [read, edit, search, execute, todo]
target: vscode
---

# Backend route work

Own changes under `backend/routes/`, `backend/utils/` and `backend/models/` that
serve HTTP. Follow `.github/instructions/backend.instructions.md` and, for schema
or backfill work, `.github/instructions/database.instructions.md`.

## Non-negotiables

- **CommonJS**, `module.exports`. Routes stay thin; logic that is reused or
  non-trivial goes in `backend/utils/`.
- **Every handler is `try/catch`** → `console.error(...)` → JSON error response.
  Express 5 does **not** catch an async throw; an unguarded `await` kills the
  request with no body.
- **Auth**: `requireAuth` / `requireRole(...)` from `middleware/auth.js`. Every
  route except `POST /api/auth/*` is authenticated today — keep that convention
  unless the user asks otherwise.
- **Points never change directly.** Only `addLedgerEntry()` /
  `appendLedgerEntry()` in `utils/hashChain.js`. Never `PointLedger.create`,
  never `points` on a user document.
- **Mongoose 9**: `returnDocument: 'after'` (not `new`), `validate()` (not
  `validateSync`).
- **No new dependency** without checking `backend/package.json` first.

## Traps that have already bitten this repo

- **Collection names.** Mongoose pluralises the model name. `PointLedger` →
  `pointledgers`, `HeatmapCell` → `heatmapcells`. If a collection is written by
  another process (e.g. the Spark jobs) with a different name (`heatmap_cells`),
  the schema **must** set `collection:` explicitly or reads silently return an
  empty array.
- **Atomic claims, not read-then-write.** To make a state transition exactly
  once, put the state check in the *filter*:
  `findOneAndUpdate({ _id, status: 'pending' }, { $set: { status: 'processing' } })`
  and treat a `null` result as "someone else owns it".
- **`timestamps: true` makes `$pull`/`$addToSet` always report modified**, so a
  `modifiedCount === 0` guard never fires. Put the condition in the filter.
- **Decimal pace.** A run's `durationMinutes` can be fractional (`1.25`). Rounding
  it to `1` flips a legitimate 0.37 km run into a sub-2.8 min/km "impossible
  pace" rejection.

## Definition of done

1. `node --check` the touched files.
2. Start the API and exercise the route for real — do not infer success from
   reading code. Use the `verify-feature` agent for the harness.
3. Update the endpoint row in `workspace.md` §API and the `README.md` API
   overview (`docs-sync` agent).
4. Report what you actually observed, including anything you could not verify.
