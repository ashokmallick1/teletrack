-- Migration: 007_single_org_and_join_requests.sql
-- Description:
-- 1. Enforce one organization owned per admin (ORG_OWNER / admin_email).
-- 2. Enforce one organization per user / phone number (normalized unique phone + single active membership).
-- 3. Add org_join_requests table with RLS for WhatsApp-verified users requesting org access & admin role approval.

-- ============================================================================
-- 1. SINGLE-ORG OWNERSHIP & UNIQUE PHONE CONSTRAINTS
-- ============================================================================
CREATE UNIQUE INDEX IF NOT EXISTS uq_single_org_owner_per_user
  ON organization_memberships (user_id)
  WHERE role = 'ORG_OWNER' AND is_active = TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_single_active_org_per_user
  ON organization_memberships (user_id)
  WHERE is_active = TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_organizations_admin_email_lower
  ON organizations (LOWER(admin_email))
  WHERE admin_email IS NOT NULL AND TRIM(admin_email) <> '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_phone_normalized
  ON profiles (REGEXP_REPLACE(phone, '[^0-9+]', '', 'g'))
  WHERE phone IS NOT NULL AND TRIM(phone) <> '';

-- ============================================================================
-- 2. ORGANIZATION JOIN REQUESTS (WhatsApp Auth -> Org ID -> Admin Role Approval)
-- ============================================================================
CREATE TABLE IF NOT EXISTS org_join_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  org_code TEXT NOT NULL,
  user_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  phone TEXT NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  assigned_role TEXT CHECK (assigned_role IS NULL OR assigned_role IN ('ORG_ADMIN', 'MANAGER', 'EXECUTIVE', 'EMPLOYEE')),
  reviewed_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One active PENDING join request per phone number across the entire platform
CREATE UNIQUE INDEX IF NOT EXISTS uq_org_join_requests_pending_phone
  ON org_join_requests (REGEXP_REPLACE(phone, '[^0-9+]', '', 'g'))
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_org_join_requests_org_status
  ON org_join_requests (organization_id, status, created_at DESC);

-- ============================================================================
-- 3. ROW LEVEL SECURITY ON org_join_requests
-- ============================================================================
ALTER TABLE org_join_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_join_requests_admin_access ON org_join_requests;
CREATE POLICY org_join_requests_admin_access ON org_join_requests
  FOR ALL
  USING (
    public.is_super_admin()
    OR public.user_role_in_org(organization_id) IN ('ORG_OWNER', 'ORG_ADMIN')
  );
