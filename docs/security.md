# Security Architecture & Threat Model

## 1. Pre-Approved Organization Onboarding & Org IDs
- **Org Admin Email Allowlist**: Public organization signup is disabled. Before an organization can be created, a Platform `SUPER_ADMIN` must pre-approve the company's admin email in `org_authorizations` (`POST /api/v1/admin/org-authorizations` or via `PREAPPROVED_ORG_ADMIN_EMAILS` for bootstrap).
- **Unique Human-Readable Org ID**: When the pre-approved email completes signup (`POST /api/v1/auth/register`), the API generates a unique `org_code` (e.g. `ORG-ACME-4F92`), binds `admin_email`, assigns the creator `ORG_OWNER`, and marks the authorization single-use (`USED`). Unapproved calls to `/api/v1/auth/register`, `/api/v1/organizations`, or `/api/v1/devices/enroll-register` are rejected with `403`.
- **Single-Org Ownership & Unique Phone Enforcement** (`007_single_org_and_join_requests.sql`):
  - One organization admin (`ORG_OWNER` / `admin_email`) can own **at most one** organization (enforced by partial unique DB indexes and route checks).
  - One mobile phone number / user can belong to **at most one** organization (enforced by unique normalized phone index + single active membership constraint).
- **WhatsApp Auth → Org ID → Admin Role Authorization**:
  - After verifying WhatsApp OTP, users enter their **Org ID**. Approved members of that organization sign in immediately; new users enter a `PENDING` queue (`org_join_requests`) backed by an isolated `org_onboarding` token (rejected by `requireUserAuth`) until an `ORG_OWNER` or `ORG_ADMIN` authorizes them and assigns a role (`EXECUTIVE`, `MANAGER`, or Owner-only `ORG_ADMIN`).
- **Supabase Auth Integration**: When `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are configured, user creation, sign-in password verification, password resets, and Bearer JWT validation integrate with Supabase Auth (GoTrue), linking `profiles.supabase_user_id` to `auth.users(id)` for Postgres RLS compatibility.

## 2. Multi-Channel Authentication (Email OTP & Twilio WhatsApp / SMS)
- **Email Login**: Supports both Email + Password (Supabase Auth / bcrypt) and passwordless **Email OTP** (`POST /api/v1/auth/email/send-otp` via Supabase Auth 6-digit email verification code).
- **WhatsApp Login & 2FA via Twilio**: Supports passwordless **WhatsApp Login** (`POST /api/v1/auth/whatsapp/send-otp`) and 2FA OTP delivery over WhatsApp using Twilio's approved Meta `whatsapp/authentication` Content Template (`TWILIO_WHATSAPP_FROM` + `TWILIO_WHATSAPP_CONTENT_SID`), with automatic fallback/switching to Twilio Verify v2 or Programmable SMS (`TWILIO_FROM_NUMBER`). All OTP challenges (`auth_otp_challenges`) use CSPRNG 6-digit codes stored as HMAC-SHA256 hashes with 5-minute TTL, single-use consumption, and max 5 verification attempts.
- **MFA Token Isolation**: Step 1 challenges return a short-lived `purpose: 'mfa_challenge'` JWT that `requireUserAuth` explicitly rejects (`401`) on every protected API endpoint until `POST /api/v1/auth/verify-otp` completes and mints a full `purpose: 'access'` token.
- **Fail-Closed Policy**: Setting `REQUIRE_TWILIO_MFA=true` prevents login or org signup from bypassing 2FA if Twilio credentials are misconfigured or missing.

## 3. Token Separation & Private Media Storage
- **Web Users (JWT)**: Signed with `HS256` (24-hour expiry) using `JWT_SECRET` (or verified via Supabase Auth when enabled). Production startup fails fast if `JWT_SECRET` is unset or weak.
- **Android Devices (`x-device-api-key`)**: Single-use enrollment tokens (`ENROLL-...`) or authenticated Org ID login exchange produce high-entropy device API keys stored as SHA-256 hashes. Previous sessions are revoked on re-enrollment or device revocation.
- **Desktop Agents (`x-desktop-api-key`)**: Separate key namespace hashed with SHA-256, revocable via `POST /api/v1/desktop/devices/:deviceId/revoke`.
- **Supabase Private Storage Buckets**: When `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` are configured, call recordings (`call-recordings`) and field visit proof photos (`visit-photos`) are stored in private buckets and served exclusively via short-lived (5-minute) signed URLs. Local fallback streams recordings via 5-minute HMAC-signed `?token=` URLs and tenant-checked photo paths.

## 4. Multi-Tenancy & 4-Tier Role Hierarchy
- **Organization Roles**: `ORG_OWNER` (Owner) > `ORG_ADMIN` (Admin) > `MANAGER` (Manager) > `EXECUTIVE` (Executive; legacy `EMPLOYEE` accepted as alias).
- **Strict Privilege Boundaries**:
  - Only `SUPER_ADMIN` may manage `org_authorizations`, alter `maxDevices`, or access `/api/v1/admin/*`.
  - Only `ORG_OWNER` (or `SUPER_ADMIN`) can create, modify, promote, or reset passwords for `ORG_ADMIN` or `ORG_OWNER` accounts.
  - `ORG_ADMIN` can manage `MANAGER` and `EXECUTIVE` members and organization settings.
  - `MANAGER` has team-wide reporting/monitoring visibility but cannot create users or alter organization security policies.
  - `EXECUTIVE` (and `EMPLOYEE`) is strictly scoped to their own calls, devices, leads, and field tracking routes.
- Conflicting `:organizationId` route parameters and `x-organization-id` headers are rejected; password hashes are stripped from every API response.

## 5. Input, Outbound & Client Defenses
- **HTTP Hardening**: `helmet`, allowlist `CORS_ORIGINS`, `trust proxy`, global and stricter auth/enrollment `express-rate-limit` limiters.
- **SSRF Protection**: `validateExternalUrl()` blocks loopback, RFC1918, link-local/metadata, CGNAT, and private IPv6 ranges for webhook registration, webhook tests, and custom Evolution API URLs/media URLs.
- **Webhook Integrity**: Outbound webhooks include HMAC-SHA256 `X-TeleTrack-Signature`. Inbound Evolution webhooks verify `EVOLUTION_WEBHOOK_SECRET` with `crypto.timingSafeEqual`.
- **Injection Defenses**: CSV exports escape formula-injection prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`); Leaflet popups escape all interpolated values; WhatsApp template substitution avoids `new RegExp`.
- **Client Hardening**: Android uses `EncryptedSharedPreferences`, HTTPS-only `network_security_config.xml`, backup exclusions, and `BuildConfig.DEBUG`-gated HTTP logging. Electron runs with `sandbox: true`, navigation guards, and `safeStorage`.

## 6. Operational Notes
- Never commit `.env`, Supabase service-role keys, Twilio auth tokens, or keystores. Run Gitleaks in CI (`.github/workflows/ci.yml`).
- Rotate any credential that was ever exposed in git history or chat logs.
