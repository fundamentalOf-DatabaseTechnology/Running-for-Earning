# Project Agent Conventions

## Stack & Commands
- Language/Runtime: TypeScript (Node 22). Monorepo layout under `src/`: Express + `pg` backend (`src/server`), React 18 + Vite frontend (`src/client`).
- Local database: PostgreSQL 16 via Docker (`.devcontainer/docker-compose.yml`, service `db`; connection string in `DATABASE_URL`, see `src/server/.env.example`).
- Test command: `cd src && npm test` (Vitest run; covers server and client).
- Lint/Typecheck command: `cd src && npm run lint` (`tsc --noEmit`).

## Git & Jira Rules
- Never commit directly to `main`.
- Branch naming: `feat/<JIRA-KEY>-<slug>` for new requirements, `fix/<JIRA-KEY>-<slug>` for bug fixes.
- Every PR title must start with `[<JIRA-KEY>]` and link the Jira issue in the PR body.

## Shared Handoff File
- All role transitions for ticket `<JIRA-KEY>` MUST read and update `.agents/work/<JIRA-KEY>/handoff.md`.
- Keep handoff notes concise, factual, and structured—never paste raw terminal dumps.