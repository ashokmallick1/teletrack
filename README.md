# TeleTrack — Multi-Tenant Call Analytics, Field Tracking & Desktop Productivity Platform

[![Platform](https://img.shields.io/badge/Platform-Web%20%7C%20Android%20%7C%20Windows%20%7C%20macOS%20%7C%20Linux-blue)](https://teletrack.bhashaai.in)

> **GitHub Repository**: [https://github.com/ashokmallick1/teletrack](https://github.com/ashokmallick1/teletrack)  
> **Web Portal**: [https://teletrack.bhashaai.in](https://teletrack.bhashaai.in)  
> **API Server**: [https://teletrack-api.bhashaai.in](https://teletrack-api.bhashaai.in)

---

## 1. Product Description

**TeleTrack** is a multi-tenant telecalling analytics, field-force attendance/GPS tracking, and desktop productivity platform for inside-sales teams, field reps, and customer support organizations.

### Capabilities

1. **Android Agent (`apps/android`)**
   - Native SIM call-log telemetry via `CallLog.Calls` ContentProvider (authorized enterprise/sideload deployments) with manual call logging fallback.
   - Local SQLite persistence (`AppDatabase`, schema v2) with offline queues for both call events and duty-bound GPS pings, synced via `WorkManager` using `x-device-api-key` authentication.
   - **Duty-bound Field Tracking (TrackHR)**: Foreground location service (`FOREGROUND_SERVICE_TYPE_LOCATION`) runs strictly between user-initiated **Check-In** and **Check-Out**, with an in-app prominent disclosure prompt before requesting location permission.
   - **No microphone/call audio recording**: `RECORD_AUDIO` and broad storage permissions are intentionally removed from the manifest.
   - Encrypted token storage (`EncryptedSharedPreferences` + Android Keystore `MasterKey`), HTTPS-only release network security config, and release logging disabled.

2. **Cross-Platform Desktop Agent (`apps/desktop`)**
   - Electron agent supporting **Windows** (PowerShell Win32 foreground window & idle check), **macOS** (`osascript` + `ioreg`), and **Linux** (`xdotool`/`xprintidle` on X11, with Wayland limitations surfaced).
   - Tracks 5-minute active/idle/application slots with offline disk queue persistence and OS-encrypted credential storage (`safeStorage`).
   - Packaging configuration for Windows NSIS, macOS universal DMG, and Linux AppImage/deb is defined in `apps/desktop/electron-builder.yml`.

3. **Backend REST API (`services/api`)**
   - Node.js + Express + TypeScript (`v1` namespace under `/api/v1`).
   - Security hardening: `helmet`, allowlist CORS, rate limiting, HS256 JWTs with fail-fast secret enforcement in production, device-scoped API key hashes, SSRF protection on outbound webhook/Evolution URLs, HMAC-SHA256 webhook signatures, timing-safe Evolution webhook secret verification, CSV formula-injection escaping, and signed 5-minute playback tokens for uploaded call audio.
   - **Persistence**: Uses `PostgresDatabase` (`services/api/src/db/postgres-database.ts`) automatically whenever `DATABASE_URL` is set (and `USE_MEMORY_DB !== 'true'`), matching migrations `001`–`004` in `database/migrations/`. Falls back to `MemoryDatabase` with atomic JSON file persistence (`DATA_DIR`/`DATABASE_JSON_PATH`) when `DATABASE_URL` is unset.
   - **Optional AI Call Analysis**: Uses OpenAI Whisper (`whisper-1`) + `gpt-4o-mini` when `OPENAI_API_KEY` is configured and an audio file exists; otherwise returns a clearly labeled heuristic placeholder.
   - **Optional WhatsApp Gateway (Evolution API)**: Per-tenant configuration driven by env vars or admin settings; no hardcoded keys or simulated delivery success.

4. **Web Portal (`apps/web`)**
   - React 18 + TypeScript + Vite + Tailwind CSS + Recharts + Leaflet + `qrcode`.
   - Route-level code splitting, `ErrorBoundary`, responsive mobile drawer, real QR code rendering, live map & route playback (with GPS mock/accuracy diagnostics and HTML-escaped popups), Power Dialer, Lead CRM, Reports, Settings (admin-gated), Downloads, and Sales Floor TV Leaderboard.

---

## 2. Repository Structure

```text
teletrack/
├── apps/
│   ├── web/            # React 18 + Vite + Tailwind SaaS Portal
│   ├── android/        # Kotlin + Jetpack Compose + SQLite + WorkManager Agent
│   └── desktop/        # Electron cross-platform Desktop Productivity Agent
├── services/
│   └── api/            # Node.js + Express REST API (/api/v1)
├── packages/
│   ├── shared-types/   # Shared TypeScript interfaces and DTOs
│   └── api-client/     # Typed HTTP SDK (@teletrack/api-client)
├── database/
│   ├── migrations/     # 001_initial_schema, 002_missing_modules, 003_rls_hardening
│   └── seed/           # Dev/demo-only SQL seed script
├── docs/               # Architecture, DB, deployment, security, privacy, testing docs
├── .github/workflows/  # CI pipeline (build, tests, Android debug, Gitleaks)
├── Dockerfile.api      # Multi-stage non-root API image with healthcheck
├── Dockerfile.web      # Nginx Alpine SPA + reverse proxy image
├── nginx.conf          # Hardened Nginx headers & download MIME config
└── docker-compose.yml  # Env-driven local Postgres + API stack
```

---

## 3. Quickstart & Local Development

### Prerequisites
- Node.js >= 22 (tested on Node 24) & npm >= 10
- Java JDK 21 & Android SDK (only needed for Android builds)

### Install & Build
```bash
npm install
npm run build --workspace=@teletrack/shared-types
npm run build --workspace=@teletrack/api-client
npm run build --workspace=@teletrack/api
npm run build --workspace=@teletrack/web
npm run build --workspace=@teletrack/desktop
```

### Run Locally
Copy `.env.example` to `.env` and fill in your values (never commit `.env`), then:
```bash
# Terminal 1: Backend API
npm run dev --workspace=@teletrack/api

# Terminal 2: Web Portal
npm run dev --workspace=@teletrack/web
```

In non-production environments (or when `SEED_DEMO_DATA=true` on a fresh database), demo accounts are seeded using `SEED_DEMO_PASSWORD` (default dev password: `Password123!`). Production startup with an empty DB skips demo user seeding unless explicitly opted in.

---

## 4. Verification & Testing

```bash
# API tests (uses an isolated temporary DB file so local data is untouched)
npm test --workspace=@teletrack/api

# Web utility unit tests
npm test --workspace=@teletrack/web

# Android unit tests & debug APK
cd apps/android
./gradlew testDebugUnitTest assembleDebug
```

See [docs/deployment.md](docs/deployment.md), [docs/security.md](docs/security.md), and [docs/privacy.md](docs/privacy.md) for deployment, secret management, and compliance details.
