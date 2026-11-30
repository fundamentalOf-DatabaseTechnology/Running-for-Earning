# Project Agent Conventions

## Stack & Commands
- Language/Runtime: <e.g., Python 3.12 / TypeScript Node 22>
- Test command: `<e.g., pytest -q or npm test>`
- Lint/Typecheck command: `<e.g., ruff check . && mypy src>`

## Git & Jira Rules
- Never commit directly to `main`.
- Branch naming: `feat/<JIRA-KEY>-<slug>` for new requirements, `fix/<JIRA-KEY>-<slug>` for bug fixes.
- Every PR title must start with `[<JIRA-KEY>]` and link the Jira issue in the PR body.

## Shared Handoff File
- All role transitions for ticket `<JIRA-KEY>` MUST read and update `.agents/work/<JIRA-KEY>/handoff.md`.
- Keep handoff notes concise, factual, and structured—never paste raw terminal dumps.