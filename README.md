# StrideRewards — Running & Rewards App

Full-stack Running & Rewards application backed by PostgreSQL (Drizzle ORM), Firebase Authentication, Live GPS & Smartwatch GPX verification, and Strava OAuth sync.

## Database Tables
- `users` — Runner profile, weekly distance goal, and onboarding state
- `point_ledger` — Immutable ledger tracking welcome bonus (+250 PTS), verified run rewards (20 PTS/km), redemptions, and 12-month expirations
- `run_activities` — Verified runs from Live GPS, `.GPX` smartwatch files, or Strava sync with anti-cheat pace, overlap, and duplicate checks
- `reward_items` — Reward catalog inventory and stock counts
- `redemptions` — Claimed vouchers with idempotency keys and shipping details
- `connected_devices` — Linked smartwatch platform connections

## Setup
1. Run `npm install`
2. Copy `.env.example` to `.env` and configure your environment secrets
3. Run `npm run dev`
