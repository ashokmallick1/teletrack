# Quality Assurance & Testing Guide

## 1. Automated Test Suites
- **Backend API (`services/api/test/`)**:
  - `api.test.ts`: Auth, multi-tenant isolation, enrollment, call batch ingestion & deduplication, lead matching, notes, follow-ups, analytics, CSV export, and security regressions (401 on protected routes, passwordHash stripping, SSRF denial).
  - `tracking.test.ts`: Field-tracking check-in/out, GPS ping ingestion (device & user auth), employee impersonation blocking, mock-location filtering, visits, and attendance summaries.
  - Both suites set `process.env.DATABASE_JSON_PATH` to an isolated temporary file in `os.tmpdir()` so developer/production `services/api/data/database.json` is never modified.
- **Web Utilities (`apps/web/test/web.test.ts`)**:
  - Unit tests importing `escapeHtml`, `safeCsvCell`, and `generateSecureTempPassword` directly from `apps/web/src/utils/sanitize.ts`.
- **Android Local Tests (`apps/android/app/src/test/`)**:
  - JVM unit tests covering data sources and local SQLite persistence.

## 2. Running Tests
```bash
npm test --workspace=@teletrack/api
npm test --workspace=@teletrack/web

cd apps/android
./gradlew testDebugUnitTest assembleDebug
```

## 3. End-to-End Playwright Smoke Scripts
`test-cloudflare-suite.cjs` and `test-coolify-deployment-playwright.cjs` accept target URLs and credentials strictly via environment variables (`TELETRACK_WEB_URL`, `TELETRACK_API_URL`, `TEST_USER_EMAIL`, `TEST_USER_PASSWORD`, optional Coolify/Evolution vars) and exit non-zero when any check fails.

## 4. CI Enforcement
`.github/workflows/ci.yml` runs on pushes and PRs to `main`:
1. Workspace builds (`shared-types`, `api-client`, `api`, `web`, `desktop`).
2. Isolated API & Web unit/integration tests.
3. Android `testDebugUnitTest assembleDebug`.
4. Gitleaks secret scanning.
