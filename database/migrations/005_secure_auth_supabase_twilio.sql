-- Migration: 005_secure_auth_supabase_twilio.sql
-- Description: Pre-approved org admin email allowlist, human-readable Org IDs,
-- 4-tier role hierarchy (ORG_OWNER / ORG_ADMIN / MANAGER / EXECUTIVE),
-- Supabase Auth identity links, Twilio 2FA OTP challenges, and Supabase Storage paths.

-- ============================================================================
-- 1. PROFILES: SUPABASE AUTH & PHONE MFA FIELDS
-- ============================================================================
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS supabase_user_id UUID UNIQUE,
  ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS mfa_enabled BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_profiles_supabase_user_id
  ON profiles(supabase_user_id)
  WHERE supabase_user_id IS NOT NULL;

-- ============================================================================
-- 2. ORGANIZATIONS: HUMAN-READABLE ORG ID (org_code), ADMIN EMAIL & MFA POLICY
-- ============================================================================
ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS org_code TEXT,
  ADD COLUMN IF NOT EXISTS admin_email TEXT,
  ADD COLUMN IF NOT EXISTS require_mfa BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE organizations
SET org_code = 'ORG-' ||
  UPPER(COALESCE(NULLIF(LEFT(REGEXP_REPLACE(slug, '[^a-zA-Z0-9]', '', 'g'), 6), ''), 'TENANT')) ||
  '-' || UPPER(LEFT(REPLACE(id::text, '-', ''), 4))
WHERE org_code IS NULL;

ALTER TABLE organizations
  ALTER COLUMN org_code SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_organizations_org_code_upper
  ON organizations (UPPER(org_code));

-- ============================================================================
-- 3. ROLES: ADD EXECUTIVE ALONGSIDE LEGACY EMPLOYEE ALIAS
-- ============================================================================
ALTER TABLE organization_memberships
  DROP CONSTRAINT IF EXISTS organization_memberships_role_check;

ALTER TABLE organization_memberships
  ADD CONSTRAINT organization_memberships_role_check
  CHECK (role IN ('ORG_OWNER', 'ORG_ADMIN', 'MANAGER', 'EXECUTIVE', 'EMPLOYEE'));

-- ============================================================================
-- 4. PRE-APPROVED ORG ADMIN ALLOWLIST (org_authorizations)
-- ============================================================================
CREATE TABLE IF NOT EXISTS org_authorizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_email TEXT NOT NULL,
  organization_name TEXT,
  phone TEXT,
  max_devices INT NOT NULL DEFAULT 25 CHECK (max_devices >= 1 AND max_devices <= 10000),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'USED', 'REVOKED', 'EXPIRED')),
  organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
  org_code TEXT,
  authorized_by UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_org_auth_pending_email
  ON org_authorizations (LOWER(admin_email))
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_org_authorizations_status
  ON org_authorizations (status, created_at DESC);

-- ============================================================================
-- 5. TWILIO 2FA / OTP CHALLENGES (auth_otp_challenges)
-- ============================================================================
CREATE TABLE IF NOT EXISTS auth_otp_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose TEXT NOT NULL CHECK (purpose IN ('ORG_SIGNUP', 'LOGIN_2FA', 'PHONE_VERIFY')),
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
  provider TEXT NOT NULL DEFAULT 'TWILIO_VERIFY',
  code_hash TEXT,
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 5,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_otp_challenges_email_purpose
  ON auth_otp_challenges (LOWER(email), purpose, created_at DESC);

-- ============================================================================
-- 6. SUPABASE STORAGE PATHS (PRIVATE BUCKETS: call-recordings & visit-photos)
-- ============================================================================
ALTER TABLE call_events
  ADD COLUMN IF NOT EXISTS recording_storage_path TEXT;

ALTER TABLE client_visits
  ADD COLUMN IF NOT EXISTS photo_storage_path TEXT;

-- ============================================================================
-- 7. SUPABASE AUTH RLS COMPATIBILITY & NEW TABLE POLICIES
-- ============================================================================
-- Pin search_path on all RLS helper functions (satisfies Supabase Security Advisor)
CREATE OR REPLACE FUNCTION current_user_id() RETURNS UUID
LANGUAGE SQL
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.sub', true), ''),
    NULLIF(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')
  )::UUID;
$$;

-- Allow RLS functions to match either profiles.id OR profiles.supabase_user_id (Supabase auth.uid())
CREATE OR REPLACE FUNCTION current_profile_id() RETURNS UUID
LANGUAGE SQL
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT p.id
  FROM public.profiles p
  WHERE p.id = public.current_user_id()
     OR p.supabase_user_id = public.current_user_id()
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION user_in_org(org_id UUID) RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_memberships
    WHERE organization_id = org_id
      AND user_id = public.current_profile_id()
      AND is_active = TRUE
  );
$$;

CREATE OR REPLACE FUNCTION user_role_in_org(org_id UUID) RETURNS TEXT
LANGUAGE SQL
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT role FROM public.organization_memberships
  WHERE organization_id = org_id
    AND user_id = public.current_profile_id()
    AND is_active = TRUE
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION is_super_admin() RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = public.current_profile_id()
      AND is_super_admin = TRUE
  );
$$;

ALTER TABLE org_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_otp_challenges ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_authorizations_super_admin ON org_authorizations;
CREATE POLICY org_authorizations_super_admin ON org_authorizations
  FOR ALL
  USING (is_super_admin());

DROP POLICY IF EXISTS auth_otp_challenges_super_admin ON auth_otp_challenges;
CREATE POLICY auth_otp_challenges_super_admin ON auth_otp_challenges
  FOR ALL
  USING (is_super_admin());
