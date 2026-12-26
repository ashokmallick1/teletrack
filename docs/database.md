# Database Architecture & Migrations

## 1. Runtime Persistence

- **PostgreSQL / Supabase Postgres Adapter (Recommended for Production)**: `services/api/src/db/postgres-database.ts` (`PostgresDatabase`) implements the full `IDatabase` interface using `pg.Pool`. When `DATABASE_URL` is configured (and `USE_MEMORY_DB !== 'true'`), `getDatabase()` automatically selects `PostgresDatabase` and closes the pool cleanly on `SIGTERM`/`SIGINT`.
- **MemoryDatabase Fallback (Local Dev / JSON Store)**: When `DATABASE_URL` is unset (or `USE_MEMORY_DB=true`), `services/api/src/db/memory-database.ts` persists state atomically to `DATABASE_JSON_PATH` (or `${DATA_DIR}/database.json`, defaulting to `services/api/data/database.json`).

## 2. Migrations

| File | Purpose |
| :--- | :--- |
| `database/migrations/001_initial_schema.sql` | Core SaaS tables (`profiles`, `organizations`, `teams`, `organization_memberships`, `devices`, `device_sessions`, `enrollment_tokens`, `sync_batches`, `leads`, `call_events`, `lead_notes`, `follow_ups`, `audit_logs`, billing tables) and initial RLS policies. |
| `database/migrations/002_missing_modules.sql` | Missing columns (`profiles.username`, `call_events.has_recording/recording_url/ai_analysis`, `devices.battery_level/network_type`, `leads.notes`) plus tables for `desktop_devices`, `desktop_sessions`, `desktop_activity_slots`, `desktop_clock_events`, `calling_campaigns`, `campaign_leads`, `whatsapp_templates`, `webhooks`, `attendances`, `location_pings`, `client_visits`, and `geofences`. |
| `database/migrations/003_rls_hardening.sql` | Enables RLS on all remaining tables, adds role-scoped policies for webhooks, sessions, billing, and field tracking, and replaces the broad `audit_logs` policy with append-only `SELECT` + `INSERT`. |
| `database/migrations/004_postgres_adapter_alignment.sql` | Adds DTO alignment columns (`call_events.recording_*`, `desktop_devices.last_contact_at`, `desktop_activity_slots.is_idle`, `whatsapp_templates.title`, `attendances.*_battery`/`is_mock_detected`, `location_pings.is_charging`/`activity_type`, `client_visits.photo_url`) and extends `client_visits_outcome_check`. |
| `database/migrations/005_secure_auth_supabase_twilio.sql` | Adds Supabase Auth linking (`profiles.supabase_user_id`, `phone_verified`, `mfa_enabled`), unique human-readable Organization IDs (`organizations.org_code`, `admin_email`, `require_mfa`), 4-tier `EXECUTIVE` role support, `org_authorizations` allowlist & `auth_otp_challenges` tables with RLS, Supabase Storage object paths (`recording_storage_path`, `photo_storage_path`), and `auth.uid()`-compatible RLS helper functions. |

## 3. Core Multi-Tenant Keys
- Every tenant-owned table references `organizations(id) ON DELETE CASCADE`.
- `organizations.org_code` enforces a case-insensitive unique index (`ORG-XXXX-YYYY`).
- `org_authorizations` enforces a partial unique index preventing duplicate active `PENDING` authorizations per email.
- `call_events` enforces `UNIQUE (organization_id, device_id, source_call_id)` for idempotent ingestion.
- `devices` enforces `UNIQUE (organization_id, device_identifier)`.
- `desktop_devices` enforces `UNIQUE (organization_id, machine_identifier)`.
- `profiles.username` and `profiles.supabase_user_id` enforce unique partial indexes where non-null.

## 4. Migrating Existing JSON Data to PostgreSQL / Supabase

Use `services/api/src/db/migrate-json-to-postgres.ts` to import an existing `database.json` into PostgreSQL or Supabase **after** applying migrations `001`–`005`:

```bash
# 1. Inspect counts and legacy non-UUID mappings (read-only)
npm run migrate:postgres --workspace=@teletrack/api -- --dry-run

# 2. Import into Supabase / PostgreSQL (single transaction, ON CONFLICT DO NOTHING)
DATABASE_URL="postgresql://postgres.<ref>:<password>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres" \
  PG_SSL=true \
  npm run migrate:postgres --workspace=@teletrack/api -- --input services/api/data/database.json
```

Legacy string IDs (e.g. `tmpl-quotation`, `att-rahul-today`) are deterministically mapped to RFC-shaped UUIDs via SHA-256 so all foreign keys remain consistent and repeated runs stay idempotent.

## 5. Seed Data (Dev/Demo Only)
`database/seed/seed.sql` uses PostgreSQL `pgcrypto` (`crypt(..., gen_salt('bf', 10))`) to generate real bcrypt hashes for dev/demo accounts. Do **not** execute `seed.sql` against production databases; `docker-compose.yml` mounts only the five migration files.
