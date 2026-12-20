-- Migration: 004_postgres_adapter_alignment.sql
-- Description: Align column names and check constraints in 001/002 with
-- @teletrack/shared-types DTOs used by PostgresDatabase.

ALTER TABLE call_events
  ADD COLUMN IF NOT EXISTS recording_duration_seconds INT,
  ADD COLUMN IF NOT EXISTS recording_file_size BIGINT;

ALTER TABLE desktop_devices
  ADD COLUMN IF NOT EXISTS last_contact_at TIMESTAMPTZ;

ALTER TABLE desktop_activity_slots
  ADD COLUMN IF NOT EXISTS is_idle BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE whatsapp_templates
  ADD COLUMN IF NOT EXISTS title TEXT;

ALTER TABLE attendances
  ADD COLUMN IF NOT EXISTS check_in_battery INT CHECK (check_in_battery IS NULL OR (check_in_battery >= 0 AND check_in_battery <= 100)),
  ADD COLUMN IF NOT EXISTS check_out_battery INT CHECK (check_out_battery IS NULL OR (check_out_battery >= 0 AND check_out_battery <= 100)),
  ADD COLUMN IF NOT EXISTS is_mock_detected BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE location_pings
  ADD COLUMN IF NOT EXISTS is_charging BOOLEAN,
  ADD COLUMN IF NOT EXISTS activity_type TEXT CHECK (activity_type IS NULL OR activity_type IN ('STILL', 'WALKING', 'IN_VEHICLE', 'UNKNOWN'));

ALTER TABLE client_visits
  ADD COLUMN IF NOT EXISTS photo_url TEXT;

ALTER TABLE client_visits
  DROP CONSTRAINT IF EXISTS client_visits_outcome_check;

ALTER TABLE client_visits
  ADD CONSTRAINT client_visits_outcome_check
  CHECK (outcome IN (
    'PENDING',
    'MEETING_DONE',
    'INTERESTED',
    'FOLLOW_UP',
    'FOLLOW_UP_REQUIRED',
    'NOT_AVAILABLE',
    'NOT_INTERESTED',
    'DEAL_CLOSED',
    'CLOSED_WON',
    'REJECTED'
  ));
