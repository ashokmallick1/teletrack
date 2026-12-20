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

## 3. Docker & Compose
- `Dockerfile.api` and `services/api/Dockerfile` use multi-stage builds, `npm ci`, pinned Node 22.14 tags, non-root `teletrack` user, and `/health` `HEALTHCHECK`. No `.env`, `data/`, or API keys are baked into images.
- `Dockerfile.web` serves the built SPA behind hardened `nginx.conf` (`server_tokens off`, security headers repeated in static locations, safe binary MIME types).
- `docker-compose.yml` requires `POSTGRES_PASSWORD` and `JWT_SECRET` via `.env`, binds API to `127.0.0.1:4000`, omits public Postgres port exposure, and loads migrations `001`–`003` (no demo seed).
- `docker-compose.evolution.yml` pins `evoapicloud/evolution-api:v2.3.7` and requires `EVOLUTION_API_KEY` and `EVOLUTION_WEBHOOK_URL`.

## 4. Coolify Deployment
`deploy-coolify-service.cjs` reads **all** tokens, passwords, URLs, and Coolify UUIDs strictly from environment variables (`COOLIFY_API_URL`, `COOLIFY_API_TOKEN`, `COOLIFY_PROJECT_UUID`, `COOLIFY_SERVER_UUID`, `COOLIFY_DESTINATION_UUID`, `JWT_SECRET`, `CORS_ORIGINS`, `PUBLIC_WEB_URL`, `PUBLIC_API_URL`, `EVOLUTION_DB_PASSWORD`, `EVOLUTION_API_KEY`, `EVOLUTION_WEBHOOK_SECRET`, optional `CLOUDFLARE_TUNNEL_TOKEN`).

> [!IMPORTANT]
> If upgrading from an earlier revision where secrets were present in repo history, rotate the Coolify API token, Evolution API key, Postgres password, and `JWT_SECRET` immediately on the host.

## 5. Desktop & Android Packaging
- **Android**: `cd apps/android && ./gradlew testDebugUnitTest assembleDebug` (signed release APK requires keystore credentials injected via CI/local env, never committed).
- **Desktop**: Electron Builder config in `apps/desktop/electron-builder.yml` defines Windows NSIS, macOS universal DMG, and Linux AppImage/deb targets.
- **CI**: `.github/workflows/ci.yml` builds all Node workspaces, runs isolated API & web tests, builds/tests Android debug, and runs Gitleaks secret scanning.
