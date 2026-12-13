---
name: docs-sync
description: Keep README.md, workspace.md and documents/erd.* in step with the code. Use after any endpoint, schema, script, env var or pipeline change.
tools: [read, edit, search, todo]
target: vscode
---

# Keep the docs true

This repo treats its docs as deliverables, not decoration. `workspace.md` is the
living design record and `documents/erd.md` is a verified artifact — both have
been used to answer real questions, so a stale entry is a bug.

## What goes where

| File | Owns |
| --- | --- |
| `README.md` | Setup, run commands, scripts table, API overview, design decisions, known limitations |
| `workspace.md` | Detailed behaviour: data model, per-endpoint contracts, business rules, gotchas, "why" |
| `documents/erd.md` | Mermaid ERD, every field, relationships, index catalogue, schema semantics |
| `documents/erd.dbml` | Same schema as DBML for dbdiagram.io — must not drift from `erd.md` |
| `.github/instructions/*` | Coding rules (backend, database, frontend, design) |

## Checklist after a change

- **New/changed endpoint** → a row in the `workspace.md` API table (method, role,
  exact response shape, status codes) **and** the `README.md` API overview.
- **New script** → both scripts tables.
- **New env var** → the `workspace.md` configuration table, with its default.
- **Schema field or index** → `erd.md` entity + index catalogue, plus `erd.dbml`.
  Keep the two in sync; they are read side by side.
- **Behaviour change** → `workspace.md` "known limitations" if it has a caveat,
  and the `README.md` design-decisions list if it is architectural.

## Style

- Document the **reason**, not a restatement of the code. "The schema default is
  `completed` so pre-migration rows stay visible" earns its place; "sets status"
  does not.
- Record **dead ends** that cost time — wrong package coordinates, a field that
  cannot be referenced, a driver/server mismatch. Those are the highest-value
  lines in `workspace.md`.
- Use the `edit` tool, never `Set-Content`, to preserve UTF-8. Then confirm no
  mojibake: count `\u00e2\u0080` and `\ufffd` occurrences in the touched files.
- Use relative links inside Markdown files (`./foo.md`), absolute `file:///`-free
  paths in chat replies.
