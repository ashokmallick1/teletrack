import crypto from 'crypto';
import { getJwtSecret, maskPhoneNumber, normalizeE164Phone } from '../utils/security';

/**
 * Zero-dependency Twilio SMS OTP service supporting:
 * 1. Twilio Verify v2 API (recommended when TWILIO_VERIFY_SERVICE_SID is set)
 * 2. Twilio Programmable SMS API (when TWILIO_FROM_NUMBER is set, using server-side CSPRNG OTP + HMAC hash)
 */

export type TwilioMode = 'TWILIO_VERIFY' | 'TWILIO_SMS' | 'DISABLED';

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  verifyServiceSid: string;
  fromNumber: string;
  requireMfa: boolean;
}

export function getTwilioConfig(): TwilioConfig {
  return {
    accountSid: (process.env.TWILIO_ACCOUNT_SID || '').trim(),
    authToken: (process.env.TWILIO_AUTH_TOKEN || '').trim(),
    verifyServiceSid: (process.env.TWILIO_VERIFY_SERVICE_SID || '').trim(),
    fromNumber: (process.env.TWILIO_FROM_NUMBER || '').trim(),
    requireMfa: process.env.REQUIRE_TWILIO_MFA === 'true'
  };
}

export function getTwilioMode(): TwilioMode {
  const { accountSid, authToken, verifyServiceSid, fromNumber } = getTwilioConfig();
  if (accountSid && authToken && verifyServiceSid) {
    return 'TWILIO_VERIFY';
  }
  if (accountSid && authToken && fromNumber) {
    return 'TWILIO_SMS';
  }
  return 'DISABLED';
}

export function isTwilioConfigured(): boolean {
  return getTwilioMode() !== 'DISABLED';
}

export function isTwilioMfaRequired(): boolean {
  return isTwilioConfigured() || getTwilioConfig().requireMfa;
}

export function maskPhone(phone: string): string {
  return maskPhoneNumber(phone);
}

export function hashOtpCode(code: string, normalizedPhone: string): string {
  return crypto
    .createHmac('sha256', getJwtSecret())
    .update(`otp:${normalizedPhone}:${code.trim()}`)
    .digest('hex');
}

function generateSixDigitOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

function buildBasicAuthHeader(accountSid: string, authToken: string): string {
  return `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`;
}

async function safeJson(res: Response): Promise<any> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

export interface SendOtpResult {
  ok: boolean;
  provider?: 'TWILIO_VERIFY' | 'TWILIO_SMS';
  sid?: string;
  normalizedPhone?: string;
  maskedPhone?: string;
  codeHash?: string;
  error?: string;
}

export async function sendVerificationOtp(
  rawPhone: string,
  purposeLabel = 'verification'
): Promise<SendOtpResult> {
  const normalizedPhone = normalizeE164Phone(rawPhone);
  if (!normalizedPhone) {
    return {
      ok: false,
      error: 'Phone number must be a valid E.164 mobile number (e.g. +919876543210)'
    };
  }

  const mode = getTwilioMode();
  const { accountSid, authToken, verifyServiceSid, fromNumber } = getTwilioConfig();

  if (mode === 'DISABLED') {
    return {
      ok: false,
      error: 'Twilio SMS verification is not configured on the server. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_VERIFY_SERVICE_SID (or TWILIO_FROM_NUMBER).'
    };
  }

  if (mode === 'TWILIO_VERIFY') {
    try {
      const form = new URLSearchParams({
        To: normalizedPhone,
        Channel: 'sms'
      });
      const res = await fetch(
        `https://verify.twilio.com/v2/Services/${encodeURIComponent(verifyServiceSid)}/Verifications`,
        {
          method: 'POST',
          headers: {
            Authorization: buildBasicAuthHeader(accountSid, authToken),
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: form.toString(),
          signal: AbortSignal.timeout(15000)
        }
      );
      const data = await safeJson(res);
      if (res.ok && (data?.status === 'pending' || data?.sid)) {
        return {
          ok: true,
          provider: 'TWILIO_VERIFY',
          sid: data.sid ? String(data.sid) : undefined,
          normalizedPhone,
          maskedPhone: maskPhone(normalizedPhone)
        };
      }
      return {
        ok: false,
        error: String(data?.message || `Twilio Verify send failed (${res.status})`)
      };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Twilio Verify request failed' };
    }
  }

  // Programmable SMS mode
  const code = generateSixDigitOtp();
  const codeHash = hashOtpCode(code, normalizedPhone);

  try {
    const form = new URLSearchParams({
      To: normalizedPhone,
      From: fromNumber,
      Body: `Your TeleTrack ${purposeLabel} OTP is ${code}. Valid for 5 minutes. Do not share this code.`
    });
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: buildBasicAuthHeader(accountSid, authToken),
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: form.toString(),
        signal: AbortSignal.timeout(15000)
      }
    );
    const data = await safeJson(res);
    if (res.ok && data?.sid) {
      return {
        ok: true,
        provider: 'TWILIO_SMS',
        sid: String(data.sid),
        normalizedPhone,
        maskedPhone: maskPhone(normalizedPhone),
        codeHash
      };
    }
    return {
      ok: false,
      error: String(data?.message || `Twilio SMS send failed (${res.status})`)
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Twilio SMS request failed' };
  }
}

export interface CheckOtpResult {
  valid: boolean;
  error?: string;
}

export async function checkVerificationOtp(params: {
  phone: string;
  code: string;
  provider: string;
  storedCodeHash?: string;
}): Promise<CheckOtpResult> {
  const normalizedPhone = normalizeE164Phone(params.phone);
  const cleanCode = (params.code || '').trim();
  if (!normalizedPhone) {
    return { valid: false, error: 'Invalid phone number' };
  }
  if (!/^\d{4,10}$/.test(cleanCode)) {
    return { valid: false, error: 'OTP code must be 4 to 10 digits' };
  }

  if (params.provider === 'TWILIO_VERIFY') {
    const { accountSid, authToken, verifyServiceSid } = getTwilioConfig();
    if (!accountSid || !authToken || !verifyServiceSid) {
      return { valid: false, error: 'Twilio Verify is not configured' };
    }
    try {
      const form = new URLSearchParams({
        To: normalizedPhone,
        Code: cleanCode
      });
      const res = await fetch(
        `https://verify.twilio.com/v2/Services/${encodeURIComponent(verifyServiceSid)}/VerificationCheck`,
        {
          method: 'POST',
          headers: {
            Authorization: buildBasicAuthHeader(accountSid, authToken),
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: form.toString(),
          signal: AbortSignal.timeout(15000)
        }
      );
      const data = await safeJson(res);
      if (res.ok && data?.status === 'approved') {
        return { valid: true };
      }
      return {
        valid: false,
        error: String(data?.message || 'Invalid or expired verification code')
      };
    } catch (err: any) {
      return { valid: false, error: err?.message || 'Twilio Verify check failed' };
    }
  }

  if (params.provider === 'TWILIO_SMS') {
    if (!params.storedCodeHash) {
      return { valid: false, error: 'No verification challenge hash found' };
    }
    const candidateHash = hashOtpCode(cleanCode, normalizedPhone);
    const a = Buffer.from(candidateHash, 'utf8');
    const b = Buffer.from(params.storedCodeHash, 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { valid: true };
    }
    return { valid: false, error: 'Invalid verification code' };
  }

  return { valid: false, error: 'Unsupported verification provider' };
}
