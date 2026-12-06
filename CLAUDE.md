# Stack
React 18 + Vite | Express + Node 22 | PostgreSQL 16 (no ORM). 
# Rules
- Sessions: `rr_session` httpOnly cookie.
- Ledger: append-only, balance = SUM(delta).
- Redemption: atomic txn, FOR UPDATE, idempotency key.
# Workflow
- Strict BA -> UX -> Dev -> QA pipeline.
- Read `.agents/work/handoff.md` for tasks.