---
applyTo: "backend/{models,scripts}/**/*.js"
---

- MongoDB via Mongoose (Atlas). No Prisma, no SQL.
- Schema: `timestamps: true`, `required: true` for essential fields, `module.exports`, indexes declared on the schema.
- Do aggregation work in Mongo (`$group`, `$inc`, `$sum`), not a JS loop over documents.
- New unique index on existing data: ship a `scripts/backfill-*.js` first, or the index build fails.
- Transactions and `session` options need a replica set (Atlas), not a standalone `mongod`.
- One-off fixes live in `backend/scripts/` and must be re-runnable.
