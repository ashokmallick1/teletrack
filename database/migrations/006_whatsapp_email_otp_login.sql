-- Migration: 006_whatsapp_email_otp_login.sql
-- Description: Support passwordless WhatsApp (Twilio) and Email OTP logins,
-- store OTP delivery channel, and index profiles.phone for fast WhatsApp login lookup.

ALTER TABLE auth_otp_challenges
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'whatsapp'
  CHECK (channel IN ('whatsapp', 'sms', 'email'));

ALTER TABLE auth_otp_challenges
  DROP CONSTRAINT IF EXISTS auth_otp_challenges_purpose_check;

ALTER TABLE auth_otp_challenges
  ADD CONSTRAINT auth_otp_challenges_purpose_check
  CHECK (purpose IN ('ORG_SIGNUP', 'LOGIN_2FA', 'LOGIN_OTP', 'PHONE_VERIFY'));

CREATE INDEX IF NOT EXISTS idx_profiles_phone
  ON profiles (phone)
  WHERE phone IS NOT NULL;
