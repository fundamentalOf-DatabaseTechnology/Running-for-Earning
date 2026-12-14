# Running & Earning: Entity Relationship Diagram

Source: `src/server/schema.sql` (PostgreSQL 16). Column types are simplified for Mermaid, which does not allow commas in types: `NUMERIC(5,1)` is shown as `numeric` and `VARCHAR(n)` as `varchar`.

```mermaid
erDiagram
    users {
        int id PK
        text email UK "unique on lower(email)"
        text password_hash
        varchar display_name
        varchar gender "nullable"
        date date_of_birth "nullable"
        numeric weight_kg "nullable"
        numeric height_cm "nullable"
        numeric weekly_goal_km "nullable"
        boolean is_onboarded
        boolean is_admin
        timestamptz created_at
    }

    sessions {
        int id PK
        int user_id FK "ON DELETE CASCADE"
        char token_hash UK
        timestamptz expires_at
        timestamptz created_at
    }

    login_attempts {
        text email_norm PK "no FK by design"
        int failed_count
        timestamptz locked_until "nullable"
        timestamptz updated_at
    }

    point_ledger {
        int id PK
        int user_id FK
        int delta "non-zero"
        varchar reason "welcome_bonus, run_credit, redemption, expiry_adjustment"
        timestamptz expires_at "set only on earnings"
        int source_ledger_id FK "only on expiry_adjustment"
        timestamptz created_at
    }

    runs {
        int id PK
        int user_id FK
        numeric distance_km
        int duration_seconds
        timestamptz started_at
        int points_awarded
        int ledger_id FK,UK
        varchar idempotency_key
        jsonb route_data "nullable"
        timestamptz created_at
    }

    reward_items {
        int id PK
        varchar slug UK
        varchar title
        text description
        text terms
        int cost
        int stock
        varchar fulfillment "digital or physical"
        varchar image "nullable"
        varchar image_url "nullable"
        int voucher_valid_days
        timestamptz created_at
    }

    redemptions {
        int id PK
        varchar redemption_code UK
        varchar voucher_code UK
        int user_id FK "ON DELETE CASCADE"
        int item_id FK
        int ledger_id FK,UK
        int cost
        varchar fulfillment
        varchar idempotency_key
        timestamptz used_at "nullable"
        int used_by_user_id FK "nullable, staff who validated"
        varchar used_idempotency_key "nullable"
        varchar address_name "physical only"
        varchar address_street "physical only"
        varchar address_city "physical only"
        varchar address_postal_code "physical only"
        varchar address_country "physical only"
        timestamptz created_at
    }

    users ||--o{ sessions : "has"
    users ||--o{ point_ledger : "owns"
    users ||--o{ runs : "logs"
    users ||--o{ redemptions : "redeems"
    users |o--o{ redemptions : "validates (staff)"
    reward_items ||--o{ redemptions : "redeemed as"
    point_ledger ||--o| runs : "credits"
    point_ledger ||--o| redemptions : "debits"
    point_ledger ||--o| point_ledger : "expired by"
```

## Relationships

| From | To | Cardinality | Via | Notes |
|---|---|---|---|---|
| users | sessions | 1 to many | `sessions.user_id` | Deleting a user deletes their sessions (CASCADE). |
| users | point_ledger | 1 to many | `point_ledger.user_id` | RESTRICT. The ledger is append-only; balance = SUM(delta). |
| users | runs | 1 to many | `runs.user_id` | RESTRICT. Runs are immutable. |
| users | redemptions | 1 to many | `redemptions.user_id` | Deleting a user deletes their redemptions (CASCADE). |
| users (staff) | redemptions | 0..1 to many | `redemptions.used_by_user_id` | Nullable; set once when staff validate the voucher. |
| reward_items | redemptions | 1 to many | `redemptions.item_id` | RESTRICT. |
| point_ledger | runs | 1 to 0..1 | `runs.ledger_id` (unique) | Each run has exactly one `run_credit` ledger row. |
| point_ledger | redemptions | 1 to 0..1 | `redemptions.ledger_id` (unique) | Each redemption has exactly one `redemption` ledger row. |
| point_ledger | point_ledger | 1 to 0..1 | `point_ledger.source_ledger_id` (unique) | An `expiry_adjustment` row points at the earning row it expires. |

`login_attempts` has no foreign keys by design: it is keyed by the normalised email (`email_norm`), not by user id.

## Rendering

- **GitHub / VS Code:** this file renders as a diagram directly (VS Code needs the "Markdown Preview Mermaid Support" extension).
- **PNG/SVG:** `npx -p @mermaid-js/mermaid-cli mmdc -i project-docs/erd.md -o project-docs/erd.png -b white -s 2`. When the input is Markdown, mmdc renders each mermaid block and writes numbered files such as `erd-1.png`.
