-- Migration: 003_rls_hardening.sql
-- Description: Enable RLS on remaining tables, tighten role-based access,
-- and make audit_logs append-only for tenant users.

CREATE OR REPLACE FUNCTION is_super_admin() RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = current_user_id()
      AND is_super_admin = TRUE
  );
$$ LANGUAGE SQL STABLE;

-- Enable RLS on previously unprotected core tables (from 001)
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE enrollment_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_records ENABLE ROW LEVEL SECURITY;

-- Enable RLS on new module tables (from 002)
ALTER TABLE desktop_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE desktop_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE desktop_activity_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE desktop_clock_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE calling_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendances ENABLE ROW LEVEL SECURITY;
ALTER TABLE location_pings ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE geofences ENABLE ROW LEVEL SECURITY;

-- Profiles: self or super admin
DROP POLICY IF EXISTS profiles_self_read ON profiles;
CREATE POLICY profiles_self_read ON profiles
  FOR SELECT
  USING (id = current_user_id() OR is_super_admin());

DROP POLICY IF EXISTS profiles_self_update ON profiles;
CREATE POLICY profiles_self_update ON profiles
  FOR UPDATE
  USING (id = current_user_id() OR is_super_admin())
  WITH CHECK (id = current_user_id() OR is_super_admin());

-- Device sessions & tokens: admin/owner only or super admin
DROP POLICY IF EXISTS device_sessions_admin ON device_sessions;
CREATE POLICY device_sessions_admin ON device_sessions
  FOR ALL
  USING (
    is_super_admin() OR EXISTS (
      SELECT 1 FROM devices d
      WHERE d.id = device_sessions.device_id
        AND user_role_in_org(d.organization_id) IN ('ORG_OWNER', 'ORG_ADMIN')
    )
  );

DROP POLICY IF EXISTS enrollment_tokens_admin ON enrollment_tokens;
CREATE POLICY enrollment_tokens_admin ON enrollment_tokens
  FOR ALL
  USING (
    is_super_admin() OR user_role_in_org(organization_id) IN ('ORG_OWNER', 'ORG_ADMIN')
  );

DROP POLICY IF EXISTS sync_batches_org ON sync_batches;
CREATE POLICY sync_batches_org ON sync_batches
  FOR SELECT
  USING (user_in_org(organization_id) OR is_super_admin());

-- Billing / plans
DROP POLICY IF EXISTS subscription_plans_read ON subscription_plans;
CREATE POLICY subscription_plans_read ON subscription_plans
  FOR SELECT
  USING (TRUE);

DROP POLICY IF EXISTS org_subscriptions_admin ON organization_subscriptions;
CREATE POLICY org_subscriptions_admin ON organization_subscriptions
  FOR SELECT
  USING (
    is_super_admin() OR user_role_in_org(organization_id) IN ('ORG_OWNER', 'ORG_ADMIN')
  );

DROP POLICY IF EXISTS usage_records_admin ON usage_records;
CREATE POLICY usage_records_admin ON usage_records
  FOR SELECT
  USING (
    is_super_admin() OR user_role_in_org(organization_id) IN ('ORG_OWNER', 'ORG_ADMIN')
  );

-- Desktop tracking
DROP POLICY IF EXISTS desktop_devices_org ON desktop_devices;
CREATE POLICY desktop_devices_org ON desktop_devices
  FOR ALL
  USING (user_in_org(organization_id) OR is_super_admin());

DROP POLICY IF EXISTS desktop_sessions_admin ON desktop_sessions;
CREATE POLICY desktop_sessions_admin ON desktop_sessions
  FOR ALL
  USING (
    is_super_admin() OR EXISTS (
      SELECT 1 FROM desktop_devices d
      WHERE d.id = desktop_sessions.device_id
        AND user_role_in_org(d.organization_id) IN ('ORG_OWNER', 'ORG_ADMIN')
    )
  );

DROP POLICY IF EXISTS desktop_slots_org ON desktop_activity_slots;
CREATE POLICY desktop_slots_org ON desktop_activity_slots
  FOR ALL
  USING (user_in_org(organization_id) OR is_super_admin());

DROP POLICY IF EXISTS desktop_clock_org ON desktop_clock_events;
CREATE POLICY desktop_clock_org ON desktop_clock_events
  FOR ALL
  USING (user_in_org(organization_id) OR is_super_admin());

-- Campaigns & WhatsApp
DROP POLICY IF EXISTS campaigns_org ON calling_campaigns;
CREATE POLICY campaigns_org ON calling_campaigns
  FOR ALL
  USING (user_in_org(organization_id) OR is_super_admin());

DROP POLICY IF EXISTS campaign_leads_org ON campaign_leads;
CREATE POLICY campaign_leads_org ON campaign_leads
  FOR ALL
  USING (user_in_org(organization_id) OR is_super_admin());

DROP POLICY IF EXISTS whatsapp_templates_org ON whatsapp_templates;
CREATE POLICY whatsapp_templates_org ON whatsapp_templates
  FOR ALL
  USING (user_in_org(organization_id) OR is_super_admin());

-- Webhooks: admin/owner only
DROP POLICY IF EXISTS webhooks_admin ON webhooks;
CREATE POLICY webhooks_admin ON webhooks
  FOR ALL
  USING (
    is_super_admin() OR user_role_in_org(organization_id) IN ('ORG_OWNER', 'ORG_ADMIN')
  );

-- Field tracking: self for employees, org scope for managers/admins/owners
DROP POLICY IF EXISTS attendances_scoped ON attendances;
CREATE POLICY attendances_scoped ON attendances
  FOR ALL
  USING (
    is_super_admin()
    OR user_role_in_org(organization_id) IN ('ORG_OWNER', 'ORG_ADMIN', 'MANAGER')
    OR EXISTS (
      SELECT 1 FROM organization_memberships m
      WHERE m.id = attendances.employee_id AND m.user_id = current_user_id()
    )
  );

DROP POLICY IF EXISTS location_pings_scoped ON location_pings;
CREATE POLICY location_pings_scoped ON location_pings
  FOR ALL
  USING (
    is_super_admin()
    OR user_role_in_org(organization_id) IN ('ORG_OWNER', 'ORG_ADMIN', 'MANAGER')
    OR EXISTS (
      SELECT 1 FROM organization_memberships m
      WHERE m.id = location_pings.employee_id AND m.user_id = current_user_id()
    )
  );

DROP POLICY IF EXISTS client_visits_scoped ON client_visits;
CREATE POLICY client_visits_scoped ON client_visits
  FOR ALL
  USING (
    is_super_admin()
    OR user_role_in_org(organization_id) IN ('ORG_OWNER', 'ORG_ADMIN', 'MANAGER')
    OR EXISTS (
      SELECT 1 FROM organization_memberships m
      WHERE m.id = client_visits.employee_id AND m.user_id = current_user_id()
    )
  );

DROP POLICY IF EXISTS geofences_org ON geofences;
CREATE POLICY geofences_org ON geofences
  FOR ALL
  USING (user_in_org(organization_id) OR is_super_admin());

-- Append-only audit logs: drop broad FOR ALL policy and replace with SELECT + INSERT only
DROP POLICY IF EXISTS audit_logs_access ON audit_logs;
CREATE POLICY audit_logs_read ON audit_logs
  FOR SELECT
  USING (
    is_super_admin()
    OR (user_in_org(organization_id) AND user_role_in_org(organization_id) IN ('ORG_OWNER', 'ORG_ADMIN'))
  );

CREATE POLICY audit_logs_insert ON audit_logs
  FOR INSERT
  WITH CHECK (is_super_admin() OR user_in_org(organization_id));
