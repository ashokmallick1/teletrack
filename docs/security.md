# Security Architecture & Threat Model

## 1. Authentication & Token Separation
- **Web Users (JWT)**: Signed with `HS256` (24-hour expiry) using `JWT_SECRET`. Production startup fails fast if `JWT_SECRET` is unset or weak; no password backdoors or hardcoded demo passwords exist.
- **Android Devices (`x-device-api-key`)**: Single-use enrollment tokens (`ENROLL-...`) or authenticated login exchange produce high-entropy device API keys stored as SHA-256 hashes. Previous sessions are revoked on re-enrollment or device revocation.
- **Desktop Agents (`x-desktop-api-key`)**: Separate key namespace hashed with SHA-256, revocable via `POST /api/v1/desktop/devices/:deviceId/revoke`.
- **Signed Audio Playback**: `/api/v1/call-recordings/:callId/audio` requires either a valid 5-minute HMAC-signed `?token=` minted by `/audio-url` or device/user authentication scoped to the same tenant.

## 2. Multi-Tenancy & Authorization
- Conflicting `:organizationId` route parameters and `x-organization-id` headers are rejected.
- All tenant routes (`campaigns`, `webhooks`, `whatsapp`, `call-recordings`, `tracking`, `leads`, `follow-ups`, `call-events`, `analytics`, `audit`) enforce auth and membership checks.
- Employee role scoping prevents reading or impersonating other employees' records (`resolveTargetEmployeeId`, row-level filtering on calls, devices, leads, reports, and productivity).
- Only `SUPER_ADMIN` may alter `maxDevices` or access `/api/v1/admin/*`.
- `ORG_ADMIN` cannot escalate memberships to `ORG_OWNER` or reset passwords for users outside their organization.
- Password hashes are stripped from all auth, membership, and employee API responses.

## 3. Input, Outbound & Client Defenses
- **HTTP Hardening**: `helmet`, allowlist `CORS_ORIGINS`, `trust proxy`, global and stricter auth/enrollment `express-rate-limit` limiters.
- **SSRF Protection**: `validateExternalUrl()` blocks loopback, RFC1918, link-local/metadata, CGNAT, and private IPv6 ranges for webhook registration, webhook tests, and custom Evolution API URLs/media URLs.
- **Webhook Integrity**: Outbound webhooks include HMAC-SHA256 `X-TeleTrack-Signature`. Inbound Evolution webhooks verify `EVOLUTION_WEBHOOK_SECRET` with `crypto.timingSafeEqual`.
- **Injection Defenses**: CSV exports escape formula-injection prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`); Leaflet popups escape all interpolated values; WhatsApp template substitution avoids `new RegExp`.
- **Client Hardening**: Android uses `EncryptedSharedPreferences`, HTTPS-only `network_security_config.xml`, backup exclusions, and `BuildConfig.DEBUG`-gated HTTP logging. Electron runs with `sandbox: true`, navigation guards, and `safeStorage`.

## 4. Operational Notes
- Never commit `.env`, API keys, tokens, or keystores. Run Gitleaks in CI (`.github/workflows/ci.yml`).
- Rotate any credential that was ever exposed in git history.
