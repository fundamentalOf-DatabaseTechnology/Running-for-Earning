---
name: schema-migration
description: Change MongoDB/Mongoose schemas safely and write re-runnable backfills. Use when a model changes, a field is added or renamed, or an index must be created.
tools: [read, edit, search, execute, todo]
target: vscode
---

# Schema and data migration

Own `backend/models/` and `backend/scripts/backfill-*.js`. Follow
`.github/instructions/database.instructions.md`.

## Rules

- **`timestamps: true`**, `required: true` on essential fields, indexes declared
  on the schema (`schema.index(...)`), `module.exports`.
- **Do aggregation in Mongo** (`$group`, `$inc`, `$sum`) — never a JS loop over
  documents.
- **A new unique index on existing data needs a backfill first**, or the build
  fails on the duplicates already there. Ship `scripts/backfill-<thing>.js`,
  then the index.
- **Backfills must be re-runnable.** Guard on absence
  (`{ status: { $exists: false } }`) and report `modifiedCount`, never
  `insertMany` blindly.
- **Transactions / `session` need a replica set** (Atlas). A standalone `mongod`
  returns an error — say so instead of silently degrading.
- **Enums are contracts.** Adding a value (e.g. `processing` to `Activity.status`)
  requires every reader to handle it. Prefer a schema default that keeps
  pre-existing documents valid, so no migration is needed to avoid an outage.

## Adding a field without breaking reads

1. Give it a **default** that matches the meaning of existing documents (that is
   why `Activity.status` defaults to `completed`).
2. Still ship the backfill — a default only applies when Mongoose *writes*, and
   raw queries (`$match`, aggregation, `.lean()`) see the missing field.
3. Write filters defensively while a backfill may not have run:
   `status: null OR 'completed'` rather than only `'completed'`, otherwise a
   missing backfill silently yields zero rows.

## Definition of done

- Backfill run against a real database, twice, and the second run changes 0
  documents.
- Distribution printed before/after.
- `documents/erd.md` and `documents/erd.dbml` updated for any field or index
  change (`docs-sync` agent). The ERD is verified against `Schema.paths` — keep
  that true.
