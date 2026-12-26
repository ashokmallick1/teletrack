# Deployment & DevOps Guide

## 1. Prerequisites
- Node.js >= 22 (tested on Node 24) & npm >= 10
- Docker & Docker Compose (optional for containerized runs)
- OpenJDK 21 & Android SDK API 34/35 (for Android APK builds)

## 2. Local Development
Copy `.env.example` to `.env`, configure secrets (minimum 32-byte `JWT_SECRET` in production), and start services:
```bash
npm install
npm run build --workspace=@teletrack/shared-types
npm run build --workspace=@teletrack/api-client
npm run dev --workspace=@teletrack/api
npm run dev --workspace=@teletrack/web
```

## 3. Supabase & Twilio Production Configuration
Configure the following environment variables in `.env` or your Coolify service settings (never commit live keys):

| Variable | Purpose |
| :--- | :--- |
| `DATABASE_URL` | Supabase PostgreSQL connection string (`PG_SSL=true` for managed Supabase TLS) |
| `SUPABASE_URL` | Project URL (e.g. `https://<project-ref>.supabase.co`) |
| `SUPABASE_ANON_KEY` | Supabase anon / publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only service-role key for Auth Admin & Private Storage buckets |
| `SUPABASE_RECORDINGS_BUCKET` | Private bucket for call audio (default: `call-recordings`) |
| `SUPABASE_VISIT_PHOTOS_BUCKET` | Private bucket for client visit proof photos (default: `visit-photos`) |
| `TWILIO_ACCOUNT_SID` | Twilio Account SID (`AC...`) |
| `TWILIO_AUTH_TOKEN` | Twilio Auth Token |
| `TWILIO_WHATSAPP_FROM` | Approved Twilio WhatsApp Business sender (e.g. `whatsapp:+18316037224`) |
| `TWILIO_WHATSAPP_CONTENT_SID` | Approved Meta `whatsapp/authentication` Content Template SID (`HX...`) |
| `TWILIO_VERIFY_SERVICE_SID` | Optional Twilio Verify v2 Service SID (`VA...`) |
| `TWILIO_FROM_NUMBER` | Twilio SMS fallback sender number (`+1...`) |
| `TWILIO_DEFAULT_CHANNEL` | Default OTP delivery channel (`whatsapp` or `sms`) |
| `REQUIRE_TWILIO_MFA` | Set `true` in production to enforce Twilio 2FA fail-closed |
| `PREAPPROVED_ORG_ADMIN_EMAILS` | Optional comma-separated bootstrap allowlist for initial org admin emails |

Apply SQL migrations `database/migrations/001_initial_schema.sql` through `005_secure_auth_supabase_twilio.sql` in your Supabase SQL Editor (or via `psql`) before starting the API against Supabase Postgres.

## 4. Docker & Compose
- `Dockerfile.api` and `services/api/Dockerfile` use multi-stage builds, `npm ci`, pinned Node 22.14 tags, non-root `teletrack` user, and `/health` `HEALTHCHECK`. No `.env`, `data/`, or API keys are baked into images.
- `Dockerfile.web` serves the built SPA behind hardened `nginx.conf` (`server_tokens off`, security headers repeated in static locations, safe binary MIME types).
- `docker-compose.yml` requires `POSTGRES_PASSWORD` and `JWT_SECRET` via `.env`, binds API to `127.0.0.1:4000`, omits public Postgres port exposure, and loads migrations `001`–`005` (no demo seed).
- `docker-compose.evolution.yml` pins `evoapicloud/evolution-api:v2.3.7` and requires `EVOLUTION_API_KEY` and `EVOLUTION_WEBHOOK_URL`.

## 5. Coolify Deployment
`deploy-coolify-service.cjs` reads **all** tokens, passwords, URLs, and Coolify UUIDs strictly from environment variables (`COOLIFY_API_URL`, `COOLIFY_API_TOKEN`, `COOLIFY_PROJECT_UUID`, `COOLIFY_SERVER_UUID`, `COOLIFY_DESTINATION_UUID`, `JWT_SECRET`, `CORS_ORIGINS`, `PUBLIC_WEB_URL`, `PUBLIC_API_URL`, `EVOLUTION_DB_PASSWORD`, `EVOLUTION_API_KEY`, `EVOLUTION_WEBHOOK_SECRET`, optional `CLOUDFLARE_TUNNEL_TOKEN`).

> [!IMPORTANT]
> If upgrading from an earlier revision where secrets were present in repo history, rotate the Coolify API token, Evolution API key, Postgres password, and `JWT_SECRET` immediately on the host.

## 6. Desktop & Android Packaging
- **Android**: `cd apps/android && ./gradlew testDebugUnitTest assembleDebug` (signed release APK requires keystore credentials injected via CI/local env, never committed).
- **Desktop**: Electron Builder config in `apps/desktop/electron-builder.yml` defines Windows NSIS, macOS universal DMG, and Linux AppImage/deb targets.
- **CI**: `.github/workflows/ci.yml` builds all Node workspaces, runs isolated API & web tests, builds/tests Android debug, and runs Gitleaks secret scanning.
