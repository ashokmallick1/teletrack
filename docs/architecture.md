# TeleTrack System Architecture

## 1. System Overview

TeleTrack is a multi-tenant call analytics, field-force attendance/GPS tracking, and desktop productivity platform consisting of four components sharing canonical TypeScript contracts (`packages/shared-types` and `packages/api-client`).

```mermaid
flowchart LR
    Web["Web Portal (React/Vite)"] -->|"HTTPS + Bearer JWT"| Api["REST API (/api/v1)"]
    Android["Android Agent (Kotlin/SQLite/WorkManager)"] -->|"HTTPS + x-device-api-key"| Api
    Desktop["Desktop Agent (Electron: Win/Mac/Linux)"] -->|"HTTPS + x-desktop-api-key"| Api
    Api --> Store["MemoryDatabase (atomic JSON) / Ready SQL Migrations"]
    Api -->|"Optional"| OpenAI["OpenAI Whisper + GPT-4o-mini"]
    Api -->|"Optional"| Evo["Evolution API (WhatsApp)"]
    Api -->|"HMAC-SHA256 + SSRF Check"| Hooks["Tenant CRM Webhooks"]
```

## 2. Subsystems

### 2.1 Web Portal (`apps/web`)
- React 18, TypeScript, Vite, Tailwind CSS, Recharts, Leaflet, `qrcode`.
- Route-level code splitting via `React.lazy` + `Suspense`, wrapped in `ErrorBoundary`.
- Role-aware UI for `SUPER_ADMIN`, `ORG_OWNER`, `ORG_ADMIN`, `MANAGER`, and `EMPLOYEE`.
- Leaflet popups escape all user-supplied text; CSV exports use Blob downloads with spreadsheet formula neutralization.

### 2.2 Android Agent (`apps/android`)
- Kotlin, Jetpack Compose, Material 3, direct `SQLiteOpenHelper` (`AppDatabase` v2), `WorkManager`, Retrofit/OkHttp.
- Call sources: `AuthorizedCallLogDataSource` (`CallLog.Calls` when `READ_CALL_LOG` is granted) and `ManualCallDataSource` fallback.
- Duty-bound field tracking: `LocationTrackingService` runs strictly between user-initiated Check-In and Check-Out using `FOREGROUND_SERVICE_TYPE_LOCATION`, queuing pings offline in SQLite (`queued_location_pings`) and flushing batches to `/api/v1/tracking/location/pings`.
- Release builds enforce HTTPS via `network_security_config.xml`, disable HTTP body logging, and store credentials in `EncryptedSharedPreferences`.

### 2.3 Desktop Agent (`apps/desktop`)
- Electron app supporting Windows (PowerShell Win32 API via `-EncodedCommand`), macOS (`osascript` + `ioreg`), and Linux (`xdotool`/`xprintidle` on X11; Wayland limitations surfaced).
- Electron `sandbox: true`, single-instance lock, navigation/popup lockdown, `safeStorage` credential encryption, offline slot/clock queue persistence (`teletrack-desktop-queue.json`).

### 2.4 Backend API (`services/api`)
- Express + TypeScript + Zod + `bcryptjs` + HS256 JWT.
- Middleware enforces `helmet`, allowlist CORS, rate limits, tenant/header conflict rejection, and role checks.
- Device keys (`dev_...`) and desktop keys (`dsk_...`) are stored solely as SHA-256 hashes; previous sessions are revoked on re-enrollment or device revocation.
- **Persistence Status**: Currently instantiates `MemoryDatabase` with atomic temp-file + rename JSON writes (`DATABASE_JSON_PATH` / `DATA_DIR`). PostgreSQL migrations (`001`–`003`) match the full domain schema for future PostgreSQL adapter integration.

## 3. Failure Modes & Resilience
- **Offline Queuing**: Android queues call events and GPS pings in SQLite; Desktop queues activity slots and clock events on disk until connectivity returns.
- **Stuck Sync Recovery**: `CallRepository` recovers events stuck in `SYNCING`, caps retries, and clears local session credentials on HTTP `401`/`403`.
- **Composite Deduplication**: Call ingestion deduplicates on `(organization_id, device_id, source_call_id)`.
- **GPS Integrity**: Backend filters mock-location flags, low-accuracy points (>150 m), and implausible jumps (>180 km/h) from traveled distance and reports GPS integrity counts to the UI.
