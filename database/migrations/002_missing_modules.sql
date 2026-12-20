-- Migration: 002_missing_modules.sql
-- Description: Align PostgreSQL schema with Desktop Agent, Power Dialer,
-- WhatsApp Templates, Webhooks, Field Tracking (TrackHR), and AI Speech fields.

-- ============================================================================
-- 1. MISSING COLUMNS ON EXISTING TABLES
-- ============================================================================
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS username TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_username_lower
  ON profiles (LOWER(username))
  WHERE username IS NOT NULL;

ALTER TABLE call_events
  ADD COLUMN IF NOT EXISTS has_recording BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS recording_url TEXT,
  ADD COLUMN IF NOT EXISTS ai_analysis JSONB;

ALTER TABLE devices
  ADD COLUMN IF NOT EXISTS battery_level INT,
  ADD COLUMN IF NOT EXISTS network_type TEXT;

ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS notes TEXT;

-- ============================================================================
-- 2. DESKTOP DEVICES & SESSIONS
-- ============================================================================
CREATE TABLE IF NOT EXISTS desktop_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES organization_memberships(id) ON DELETE CASCADE,
  machine_identifier TEXT NOT NULL,
  hostname TEXT NOT NULL,
  os_name TEXT NOT NULL,
  os_version TEXT NOT NULL,
  app_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'REVOKED')),
  current_status TEXT NOT NULL DEFAULT 'OFFLINE' CHECK (current_status IN ('WORKING', 'ON_BREAK', 'IDLE', 'OFFLINE')),
  current_app TEXT,
  current_window_title TEXT,
  last_sync_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_desktop_org_machine UNIQUE (organization_id, machine_identifier)
);

CREATE TABLE IF NOT EXISTS desktop_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id UUID NOT NULL REFERENCES desktop_devices(id) ON DELETE CASCADE,
  api_key_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS desktop_activity_slots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  device_id UUID NOT NULL REFERENCES desktop_devices(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES organization_memberships(id) ON DELETE CASCADE,
  slot_start TIMESTAMPTZ NOT NULL,
  slot_end TIMESTAMPTZ NOT NULL,
  app_name TEXT NOT NULL,
  window_title TEXT,
  category TEXT NOT NULL CHECK (category IN ('PRODUCTIVE', 'NEUTRAL', 'UNPRODUCTIVE')),
  active_seconds INT NOT NULL DEFAULT 0 CHECK (active_seconds >= 0 AND active_seconds <= 3600),
  idle_seconds INT NOT NULL DEFAULT 0 CHECK (idle_seconds >= 0 AND idle_seconds <= 3600),
  keystrokes INT,
  mouse_clicks INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS desktop_clock_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  device_id UUID NOT NULL REFERENCES desktop_devices(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES organization_memberships(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('CLOCK_IN', 'CLOCK_OUT', 'BREAK_START', 'BREAK_END')),
  occurred_at TIMESTAMPTZ NOT NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 3. POWER DIALER CAMPAIGNS & CAMPAIGN LEADS
-- ============================================================================
CREATE TABLE IF NOT EXISTS calling_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED')),
  assigned_employee_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
  total_leads INT NOT NULL DEFAULT 0,
  dialed_leads INT NOT NULL DEFAULT 0,
  connected_leads INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS campaign_leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES calling_campaigns(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id UUID REFERENCES leads(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  company TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DIALED', 'CONNECTED', 'BUSY', 'SKIPPED')),
  attempts INT NOT NULL DEFAULT 0,
  last_dialed_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 4. WHATSAPP TEMPLATES & WEBHOOKS
-- ============================================================================
CREATE TABLE IF NOT EXISTS whatsapp_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'GENERAL',
  body TEXT NOT NULL,
  variables TEXT[] NOT NULL DEFAULT '{}'::text[],
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webhooks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  events TEXT[] NOT NULL DEFAULT '{}'::text[],
  secret TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_triggered_at TIMESTAMPTZ,
  last_status TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 5. FIELD TRACKING (TRACKHR): ATTENDANCE, GPS PINGS, VISITS, GEOFENCES
-- ============================================================================
CREATE TABLE IF NOT EXISTS attendances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES organization_memberships(id) ON DELETE CASCADE,
  device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
  date_key TEXT NOT NULL, -- YYYY-MM-DD in org timezone
  status TEXT NOT NULL DEFAULT 'CHECKED_IN' CHECK (status IN ('CHECKED_IN', 'ON_BREAK', 'CHECKED_OUT', 'ABSENT', 'LEAVE')),
  check_in_at TIMESTAMPTZ NOT NULL,
  check_in_lat DOUBLE PRECISION,
  check_in_lng DOUBLE PRECISION,
  check_in_address TEXT,
  check_in_note TEXT,
  check_out_at TIMESTAMPTZ,
  check_out_lat DOUBLE PRECISION,
  check_out_lng DOUBLE PRECISION,
  check_out_address TEXT,
  check_out_note TEXT,
  total_duration_minutes INT,
  total_distance_km NUMERIC(10,2) NOT NULL DEFAULT 0,
  visits_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS location_pings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES organization_memberships(id) ON DELETE CASCADE,
  device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
  attendance_id UUID REFERENCES attendances(id) ON DELETE SET NULL,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
  accuracy_meters NUMERIC(8,2),
  altitude_meters NUMERIC(8,2),
  speed_kmh NUMERIC(6,2),
  heading DOUBLE PRECISION,
  battery_level INT CHECK (battery_level IS NULL OR (battery_level >= 0 AND battery_level <= 100)),
  is_mock_location BOOLEAN NOT NULL DEFAULT FALSE,
  address TEXT,
  recorded_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS client_visits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES organization_memberships(id) ON DELETE CASCADE,
  attendance_id UUID REFERENCES attendances(id) ON DELETE SET NULL,
  lead_id UUID REFERENCES leads(id) ON DELETE SET NULL,
  client_name TEXT NOT NULL,
  client_phone TEXT,
  company TEXT,
  address TEXT,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
  outcome TEXT NOT NULL DEFAULT 'PENDING' CHECK (outcome IN ('PENDING', 'MEETING_DONE', 'INTERESTED', 'FOLLOW_UP', 'NOT_AVAILABLE', 'DEAL_CLOSED', 'REJECTED')),
  notes TEXT,
  checked_in_at TIMESTAMPTZ NOT NULL,
  checked_out_at TIMESTAMPTZ,
  duration_minutes INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS geofences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
  radius_meters INT NOT NULL DEFAULT 200 CHECK (radius_meters >= 10 AND radius_meters <= 50000),
  category TEXT NOT NULL DEFAULT 'OFFICE' CHECK (category IN ('OFFICE', 'CLIENT', 'WAREHOUSE', 'TERRITORY')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 6. INDEXES
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_desktop_devices_org ON desktop_devices(organization_id);
CREATE INDEX IF NOT EXISTS idx_desktop_slots_org_emp_time ON desktop_activity_slots(organization_id, employee_id, slot_start DESC);
CREATE INDEX IF NOT EXISTS idx_desktop_clock_org_emp_time ON desktop_clock_events(organization_id, employee_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaigns_org ON calling_campaigns(organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaign_leads_campaign ON campaign_leads(campaign_id, status);
CREATE INDEX IF NOT EXISTS idx_whatsapp_templates_org ON whatsapp_templates(organization_id);
CREATE INDEX IF NOT EXISTS idx_webhooks_org ON webhooks(organization_id);
CREATE INDEX IF NOT EXISTS idx_attendances_org_emp_date ON attendances(organization_id, employee_id, date_key DESC);
CREATE INDEX IF NOT EXISTS idx_location_pings_org_emp_time ON location_pings(organization_id, employee_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_visits_org_emp_time ON client_visits(organization_id, employee_id, checked_in_at DESC);
CREATE INDEX IF NOT EXISTS idx_geofences_org ON geofences(organization_id);
